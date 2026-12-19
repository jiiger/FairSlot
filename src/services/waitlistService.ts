import type { Prisma } from "@prisma/client";
import type { SlotReleasedEvent } from "@/domain/events";
import { validateAndCostQuota } from "@/domain/quota/quotaStrategy";
import { evaluateConfirmHolding } from "@/domain/state-machine/reservationStateMachine";
import { MS_PER_MINUTE, slotSpanToRange } from "@/domain/time/shanghaiTime";
import {
  JoinWaitlistRequestSchema,
  VenuePolicySchema,
  type CancelWaitlistData,
  type ConfirmHoldingData,
  type JoinWaitlistData,
  type ReservationStatus,
  type WaitlistEntryDto,
  type WaitlistListData,
  type WaitlistStatus,
} from "@/lib/contracts";
import {
  runInSavepoint,
  SavepointEventBus,
  type SavepointDispatchSummary,
} from "@/lib/eventBus";
import { prisma } from "@/lib/prisma";
import { generateCheckinCode } from "./checkinCode";
import { ServiceError, toServiceError } from "./errors";
import {
  fetchUserVenueQuotaReservations,
  formatMinuteLabel,
  isCheckinCodeUniqueError,
  isWaitlistUniqueError,
  MAX_CHECKIN_CODE_RETRIES,
  parsePolicySnapshot,
  RESERVATION_DETAIL_SELECT,
  RESERVATION_TX_OPTIONS,
  resolveResourceContext,
  sweepUserExpiredStateInTx,
  toReservationListItemDto,
  type LockedUserRow,
  type ReservationDetailRow,
} from "./reservationHelpers";

type TxOutcome<T> = { ok: true; data: T } | { ok: false; error: ServiceError };

interface WaitlistCandidateRow {
  id: string;
  userId: string;
  resourceId: string;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  expiresAt: Date;
  createdAt: Date;
}

interface WaitlistDetailRow {
  id: string;
  userId: string;
  resourceId: string;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  status: WaitlistStatus;
  expiresAt: Date;
  createdAt: Date;
  resource: {
    id: string;
    code: string;
    name: string;
    venueId: string;
    venue: {
      id: string;
      slug: string;
      name: string;
      defaultPolicy: Prisma.JsonValue;
    };
  };
  offeredReservation: {
    id: string;
    status: ReservationStatus;
    holdExpiresAt: Date | null;
    checkinDeadlineAt: Date;
    checkinCode: string;
    quotaCost: number;
  } | null;
}

const WAITLIST_DETAIL_SELECT = {
  id: true,
  userId: true,
  resourceId: true,
  bookingDate: true,
  startSlot: true,
  endSlot: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  resource: {
    select: {
      id: true,
      code: true,
      name: true,
      venueId: true,
      venue: {
        select: {
          id: true,
          slug: true,
          name: true,
          defaultPolicy: true,
        },
      },
    },
  },
  offeredReservation: {
    select: {
      id: true,
      status: true,
      holdExpiresAt: true,
      checkinDeadlineAt: true,
      checkinCode: true,
      quotaCost: true,
    },
  },
} as const;

export interface SlotReleasedDispatchResult extends SavepointDispatchSummary {
  offersCreated: number;
}

function toWaitlistEntryDto(
  row: WaitlistDetailRow,
  queuePosition: number | null,
): WaitlistEntryDto {
  const parsedPolicy = VenuePolicySchema.safeParse(row.resource.venue.defaultPolicy);
  const slotDuration = parsedPolicy.success ? parsedPolicy.data.slotDurationMinutes : 60;
  const { startAt, endAt } = slotSpanToRange(
    row.bookingDate,
    row.startSlot,
    row.endSlot,
    slotDuration,
  );

  return {
    id: row.id,
    userId: row.userId,
    venueId: row.resource.venue.id,
    venueSlug: row.resource.venue.slug,
    venueName: row.resource.venue.name,
    resourceId: row.resource.id,
    resourceCode: row.resource.code,
    resourceName: row.resource.name,
    bookingDate: row.bookingDate,
    startSlot: row.startSlot,
    endSlot: row.endSlot,
    startLabel: formatMinuteLabel(row.startSlot * slotDuration),
    endLabel: formatMinuteLabel((row.endSlot + 1) * slotDuration),
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    queuePosition,
    offeredReservation: row.offeredReservation
      ? {
          id: row.offeredReservation.id,
          status: row.offeredReservation.status,
          holdExpiresAt: row.offeredReservation.holdExpiresAt
            ? row.offeredReservation.holdExpiresAt.toISOString()
            : null,
          checkinDeadlineAt: row.offeredReservation.checkinDeadlineAt.toISOString(),
          checkinCode: row.offeredReservation.checkinCode,
          quotaCost: row.offeredReservation.quotaCost,
        }
      : null,
  };
}

function isRangeCompletelyFree(
  occupiedSlots: ReadonlySet<number>,
  startSlot: number,
  endSlot: number,
): boolean {
  for (let slot = startSlot; slot <= endSlot; slot += 1) {
    if (occupiedSlots.has(slot)) {
      return false;
    }
  }
  return true;
}

async function createHoldingReservationWithCodeRetry(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    venueId: string;
    resourceId: string;
    waitlistEntryId: string;
    bookingDate: string;
    startSlot: number;
    endSlot: number;
    startAt: Date;
    endAt: Date;
    checkinDeadlineAt: Date;
    quotaCost: number;
    holdExpiresAt: Date;
    policySnapshot: Prisma.InputJsonValue;
    now: Date;
    codeGenerator: () => string;
  },
): Promise<{ id: string; checkinCode: string }> {
  for (let attempt = 0; attempt < MAX_CHECKIN_CODE_RETRIES; attempt += 1) {
    const candidateCode = input.codeGenerator();
    const res = await runInSavepoint(tx, `wl_hold_code_${attempt}`, () =>
      tx.reservation.create({
        data: {
          userId: input.userId,
          venueId: input.venueId,
          resourceId: input.resourceId,
          waitlistEntryId: input.waitlistEntryId,
          bookingDate: input.bookingDate,
          startSlot: input.startSlot,
          endSlot: input.endSlot,
          startAt: input.startAt,
          endAt: input.endAt,
          checkinDeadlineAt: input.checkinDeadlineAt,
          quotaCost: input.quotaCost,
          tempLeaveCount: 0,
          status: "HOLDING",
          checkinCode: candidateCode,
          holdExpiresAt: input.holdExpiresAt,
          policySnapshot: input.policySnapshot,
          createdAt: input.now,
          updatedAt: input.now,
        },
        select: {
          id: true,
          checkinCode: true,
        },
      }),
    );

    if (res.ok) {
      return res.value;
    }
    if (!isCheckinCodeUniqueError(res.error) || attempt === MAX_CHECKIN_CODE_RETRIES - 1) {
      throw res.error;
    }
  }

  throw new ServiceError(500, "INTERNAL_ERROR", "候补预锁单核销码生成冲突");
}

/**
 * 事务内跨空槽重叠检索与 10 分钟 HOLDING 预锁交接核心处理器（BR-WL-02）：
 * - 在外层释放 SlotOccupancy 后的同一事务 SAVEPOINT 内同步执行；
 * - 使用 FOR UPDATE SKIP LOCKED 锁定与释放区间存在交集的 WAITING 候补；
 * - 结合目标资源当日全量剩余 SlotOccupancy 判定跨空槽是否已完全空闲；
 * - 对每个候选用户采用 FOR UPDATE SKIP LOCKED 锁行防交叉死锁，复检信用/配额/防重叠，
 *   通过后原子置 OFFERED + 创建 10m HOLDING 预锁单 + 写入 SlotOccupancy。
 */
export async function handleSlotReleasedInTx(
  tx: Prisma.TransactionClient,
  event: SlotReleasedEvent,
  options?: { codeGenerator?: () => string },
): Promise<number> {
  const codeGenerator = options?.codeGenerator ?? generateCheckinCode;
  const ctx = await resolveResourceContext(tx, event.resourceId);
  if (!ctx.isEffectiveAvailable) {
    return 0;
  }

  const currentOccupancies = await tx.slotOccupancy.findMany({
    where: {
      resourceId: event.resourceId,
      bookingDate: event.bookingDate,
    },
    select: {
      slotIndex: true,
    },
  });
  const occupiedSlots = new Set(currentOccupancies.map((row) => row.slotIndex));

  const candidates = await tx.$queryRaw<WaitlistCandidateRow[]>`
    SELECT "id", "userId", "resourceId", "bookingDate", "startSlot", "endSlot", "expiresAt", "createdAt"
    FROM "WaitlistEntry"
    WHERE "resourceId" = ${event.resourceId}
      AND "bookingDate" = ${event.bookingDate}
      AND "status" = 'WAITING'
      AND "expiresAt" > ${event.occurredAt}
      AND "startSlot" <= ${event.releasedEndSlot}
      AND "endSlot" >= ${event.releasedStartSlot}
    ORDER BY "createdAt" ASC, "id" ASC
    FOR UPDATE SKIP LOCKED
  `;

  if (candidates.length === 0) {
    return 0;
  }

  const cutoffMs = ctx.effectivePolicy.fulfillment.waitlistCutoffMinutes * MS_PER_MINUTE;
  const holdMs = ctx.effectivePolicy.fulfillment.waitlistHoldMinutes * MS_PER_MINUTE;
  let offersCreated = 0;

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];

    // 1. 检查候补所需连续区间（可跨原有空槽）是否已全部空闲
    if (!isRangeCompletelyFree(occupiedSlots, candidate.startSlot, candidate.endSlot)) {
      continue;
    }

    // 2. 校验候补安全截止窗口（startAt - now >= waitlistCutoffMinutes）
    const { startAt } = slotSpanToRange(
      candidate.bookingDate,
      candidate.startSlot,
      candidate.endSlot,
      ctx.effectivePolicy.slotDurationMinutes,
    );
    if (startAt.getTime() - event.occurredAt.getTime() < cutoffMs) {
      continue;
    }

    // 3. 在独立候选 SAVEPOINT 内完成锁行、资格复检与原子建 HOLDING 单
    const attempt = await runInSavepoint(tx, `wl_cand_${i}`, async () => {
      const lockedUsers = await tx.$queryRaw<LockedUserRow[]>`
        SELECT "id", "creditScore", "bannedUntil"
        FROM "User"
        WHERE "id" = ${candidate.userId}
        FOR UPDATE SKIP LOCKED
      `;
      const lockedUser = lockedUsers[0];
      if (!lockedUser) {
        return false;
      }

      // 候选人预清扫（不传 onSlotReleased，防止嵌套递归事件）
      const effectiveUser = await sweepUserExpiredStateInTx(tx, lockedUser, event.occurredAt);
      const existingReservations = await fetchUserVenueQuotaReservations(
        tx,
        candidate.userId,
        ctx.venue.id,
        candidate.bookingDate,
      );

      const quotaResult = validateAndCostQuota({
        user: effectiveUser,
        venueId: ctx.venue.id,
        bookingDate: candidate.bookingDate,
        startSlot: candidate.startSlot,
        endSlot: candidate.endSlot,
        policy: ctx.effectivePolicy,
        existingReservations,
        now: event.occurredAt,
      });

      const offered = await tx.waitlistEntry.updateMany({
        where: { id: candidate.id, status: "WAITING" },
        data: { status: "OFFERED" },
      });
      if (offered.count === 0) {
        return false;
      }

      const holdExpiresAt = new Date(event.occurredAt.getTime() + holdMs);
      const createdHolding = await createHoldingReservationWithCodeRetry(tx, {
        userId: candidate.userId,
        venueId: ctx.venue.id,
        resourceId: ctx.resource.id,
        waitlistEntryId: candidate.id,
        bookingDate: candidate.bookingDate,
        startSlot: candidate.startSlot,
        endSlot: candidate.endSlot,
        startAt: quotaResult.startAt,
        endAt: quotaResult.endAt,
        checkinDeadlineAt: quotaResult.checkinDeadlineAt,
        quotaCost: quotaResult.quotaCost,
        holdExpiresAt,
        policySnapshot: ctx.effectivePolicy as unknown as Prisma.InputJsonValue,
        now: event.occurredAt,
        codeGenerator,
      });

      const occupancyData: Array<{
        resourceId: string;
        reservationId: string;
        bookingDate: string;
        slotIndex: number;
      }> = [];
      for (let slot = candidate.startSlot; slot <= candidate.endSlot; slot += 1) {
        occupancyData.push({
          resourceId: ctx.resource.id,
          reservationId: createdHolding.id,
          bookingDate: candidate.bookingDate,
          slotIndex: slot,
        });
      }

      await tx.slotOccupancy.createMany({ data: occupancyData });
      return true;
    });

    if (attempt.ok && attempt.value) {
      offersCreated += 1;
      for (let slot = candidate.startSlot; slot <= candidate.endSlot; slot += 1) {
        occupiedSlots.add(slot);
      }
    }
  }

  return offersCreated;
}

const offersCreatedByTx = new WeakMap<Prisma.TransactionClient, number>();

/**
 * 全局默认 Savepoint 同步领域事件总线（预挂载 WaitlistService 释槽递补处理器）
 */
export const waitlistEventBus = new SavepointEventBus();
waitlistEventBus.subscribe("SLOT_RELEASED", async (tx, event) => {
  const created = await handleSlotReleasedInTx(tx, event);
  offersCreatedByTx.set(tx, (offersCreatedByTx.get(tx) ?? 0) + created);
});

/**
 * 在当前数据库事务内经由 SavepointEventBus 同步分发释槽事件，异常隔离不回滚主事务
 */
export async function dispatchSlotReleasedInTx(
  tx: Prisma.TransactionClient,
  event: SlotReleasedEvent,
): Promise<SlotReleasedDispatchResult> {
  offersCreatedByTx.set(tx, 0);
  const summary = await waitlistEventBus.dispatch(tx, event);
  const offersCreated = offersCreatedByTx.get(tx) ?? 0;
  offersCreatedByTx.delete(tx);
  return {
    ...summary,
    offersCreated,
  };
}

/**
 * 1. 加入候补队列（BR-WL-01）
 */
export async function joinWaitlist(input: {
  userId: string;
  rawBody: unknown;
  now: Date;
}): Promise<JoinWaitlistData> {
  const parsed = JoinWaitlistRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "候补参数不合法",
      parsed.error.issues,
    );
  }

  const { resourceId, bookingDate, startSlot, endSlot } = parsed.data;

  try {
    const outcome = await prisma.$transaction<TxOutcome<JoinWaitlistData>>(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedUserRow[]>`
          SELECT "id", "creditScore", "bannedUntil"
          FROM "User"
          WHERE "id" = ${input.userId}
          FOR UPDATE
        `;
        const lockedUser = lockedRows[0];
        if (!lockedUser) {
          return {
            ok: false,
            error: new ServiceError(401, "UNAUTHORIZED", "账号不存在或登录态已失效"),
          };
        }

        const effectiveUser = await sweepUserExpiredStateInTx(tx, lockedUser, input.now, {
          onSlotReleased: async (event) => {
            await dispatchSlotReleasedInTx(tx, event);
          },
        });

        let ctx: Awaited<ReturnType<typeof resolveResourceContext>>;
        let quotaResult: ReturnType<typeof validateAndCostQuota>;
        try {
          ctx = await resolveResourceContext(tx, resourceId);
          if (!ctx.isEffectiveAvailable) {
            return {
              ok: false,
              error: new ServiceError(422, "RESOURCE_UNAVAILABLE", "该资源或所属区域已暂停开放", {
                unavailableReason: ctx.unavailableReason,
              }),
            };
          }

          const existingReservations = await fetchUserVenueQuotaReservations(
            tx,
            input.userId,
            ctx.venue.id,
            bookingDate,
          );

          quotaResult = validateAndCostQuota({
            user: effectiveUser,
            venueId: ctx.venue.id,
            bookingDate,
            startSlot,
            endSlot,
            policy: ctx.effectivePolicy,
            existingReservations,
            now: input.now,
          });
        } catch (error) {
          return { ok: false, error: toServiceError(error) };
        }

        // 校验候补安全截止线：startAt - now >= waitlistCutoffMinutes
        const cutoffMinutes = ctx.effectivePolicy.fulfillment.waitlistCutoffMinutes;
        const cutoffMs = cutoffMinutes * MS_PER_MINUTE;
        if (quotaResult.startAt.getTime() - input.now.getTime() < cutoffMs) {
          return {
            ok: false,
            error: new ServiceError(
              422,
              "POLICY_VIOLATION",
              `距首槽开场不足 ${cutoffMinutes} 分钟，已过候补截止线`,
              { waitlistCutoffMinutes: cutoffMinutes },
            ),
          };
        }

        // 校验所选区间至少存在 1 个已占用槽位（全空闲则引导直接预约）
        const occupancies = await tx.slotOccupancy.findMany({
          where: {
            resourceId: ctx.resource.id,
            bookingDate,
            slotIndex: { gte: startSlot, lte: endSlot },
          },
          select: { slotIndex: true },
        });
        if (occupancies.length === 0) {
          return {
            ok: false,
            error: new ServiceError(
              422,
              "POLICY_VIOLATION",
              "所选时段当前已全部空闲，请直接提交预约锁座",
            ),
          };
        }

        const expiresAt = new Date(quotaResult.startAt.getTime() - cutoffMs);

        const createRes = await runInSavepoint(tx, "wl_join_insert", () =>
          tx.waitlistEntry.create({
            data: {
              userId: input.userId,
              resourceId: ctx.resource.id,
              bookingDate,
              startSlot,
              endSlot,
              status: "WAITING",
              expiresAt,
              createdAt: input.now,
            },
            select: WAITLIST_DETAIL_SELECT,
          }),
        );

        if (!createRes.ok) {
          if (isWaitlistUniqueError(createRes.error)) {
            return {
              ok: false,
              error: new ServiceError(
                409,
                "DUPLICATE_WAITLIST",
                "您已在该时段候补队列中，请勿重复排队",
              ),
            };
          }
          throw createRes.error;
        }

        const created = createRes.value as unknown as WaitlistDetailRow;
        const aheadCount = await tx.waitlistEntry.count({
          where: {
            resourceId: ctx.resource.id,
            bookingDate,
            status: "WAITING",
            expiresAt: { gt: input.now },
            startSlot: { lte: endSlot },
            endSlot: { gte: startSlot },
            OR: [
              { createdAt: { lt: created.createdAt } },
              { createdAt: created.createdAt, id: { lt: created.id } },
            ],
          },
        });

        return {
          ok: true,
          data: {
            waitlist: toWaitlistEntryDto(created, aheadCount + 1),
          },
        };
      },
      RESERVATION_TX_OPTIONS,
    );

    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.data;
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 2. 查询当前用户候补队列（附实时排队顺位与关联 HOLDING 预锁摘要）
 */
export async function listUserWaitlists(input: {
  userId: string;
  now: Date;
}): Promise<WaitlistListData> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<LockedUserRow[]>`
          SELECT "id", "creditScore", "bannedUntil"
          FROM "User"
          WHERE "id" = ${input.userId}
          FOR UPDATE
        `;
        const lockedUser = lockedRows[0];
        if (!lockedUser) {
          throw new ServiceError(401, "UNAUTHORIZED", "账号不存在或登录态已失效");
        }

        await sweepUserExpiredStateInTx(tx, lockedUser, input.now, {
          onSlotReleased: async (event) => {
            await dispatchSlotReleasedInTx(tx, event);
          },
        });

        const rows = (await tx.waitlistEntry.findMany({
          where: { userId: input.userId },
          orderBy: [{ createdAt: "desc" }],
          take: 50,
          select: WAITLIST_DETAIL_SELECT,
        })) as unknown as WaitlistDetailRow[];

        const items: WaitlistEntryDto[] = [];
        for (const row of rows) {
          let queuePosition: number | null = null;
          if (row.status === "WAITING" && row.expiresAt.getTime() > input.now.getTime()) {
            const aheadCount = await tx.waitlistEntry.count({
              where: {
                resourceId: row.resourceId,
                bookingDate: row.bookingDate,
                status: "WAITING",
                expiresAt: { gt: input.now },
                startSlot: { lte: row.endSlot },
                endSlot: { gte: row.startSlot },
                OR: [
                  { createdAt: { lt: row.createdAt } },
                  { createdAt: row.createdAt, id: { lt: row.id } },
                ],
              },
            });
            queuePosition = aheadCount + 1;
          }
          items.push(toWaitlistEntryDto(row, queuePosition));
        }

        return {
          serverNow: input.now.toISOString(),
          items,
        };
      },
      RESERVATION_TX_OPTIONS,
    );
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 3. 主动取消本人 WAITING 候补记录（BR-WL-05）
 */
export async function cancelWaitlistEntry(input: {
  waitlistId: string;
  userId: string;
  now: Date;
}): Promise<CancelWaitlistData> {
  try {
    const outcome = await prisma.$transaction<TxOutcome<CancelWaitlistData>>(
      async (tx) => {
        const target = await tx.waitlistEntry.findUnique({
          where: { id: input.waitlistId },
          select: { id: true, userId: true },
        });
        if (!target) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "候补记录不存在") };
        }
        if (target.userId !== input.userId) {
          return {
            ok: false,
            error: new ServiceError(403, "FORBIDDEN", "仅允许取消本人的候补排队"),
          };
        }

        const lockedRows = await tx.$queryRaw<LockedUserRow[]>`
          SELECT "id", "creditScore", "bannedUntil"
          FROM "User"
          WHERE "id" = ${target.userId}
          FOR UPDATE
        `;
        if (lockedRows[0]) {
          await sweepUserExpiredStateInTx(tx, lockedRows[0], input.now, {
            onSlotReleased: async (event) => {
              await dispatchSlotReleasedInTx(tx, event);
            },
          });
        }

        const fresh = (await tx.waitlistEntry.findUnique({
          where: { id: target.id },
          select: WAITLIST_DETAIL_SELECT,
        })) as unknown as WaitlistDetailRow | null;
        if (!fresh) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "候补记录不存在") };
        }

        if (fresh.status === "OFFERED") {
          return {
            ok: false,
            error: new ServiceError(
              409,
              "STATE_TRANSITION_INVALID",
              "该候补已为您生成 10 分钟预锁订单，请在预约列表中操作确认或放弃预锁",
            ),
          };
        }
        if (fresh.status !== "WAITING") {
          return {
            ok: false,
            error: new ServiceError(
              409,
              "STATE_TRANSITION_INVALID",
              `当前候补状态为 ${fresh.status}，无法取消`,
            ),
          };
        }

        const updated = await tx.waitlistEntry.updateMany({
          where: { id: fresh.id, status: "WAITING" },
          data: { status: "CANCELLED" },
        });
        if (updated.count === 0) {
          return {
            ok: false,
            error: new ServiceError(409, "CONCURRENT_MODIFICATION", "候补状态已变更，请刷新重试"),
          };
        }

        return {
          ok: true,
          data: {
            waitlist: toWaitlistEntryDto({ ...fresh, status: "CANCELLED" }, null),
          },
        };
      },
      RESERVATION_TX_OPTIONS,
    );

    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.data;
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 4. 确认 10 分钟 HOLDING 候补预锁单转正式 CONFIRMED（刷新 checkinDeadlineAt，BR-WL-03）
 */
export async function confirmHoldingReservation(input: {
  reservationId: string;
  userId: string;
  now: Date;
  codeGenerator?: () => string;
}): Promise<ConfirmHoldingData> {
  const codeGenerator = input.codeGenerator ?? generateCheckinCode;

  try {
    const outcome = await prisma.$transaction<TxOutcome<ConfirmHoldingData>>(
      async (tx) => {
        const target = await tx.reservation.findUnique({
          where: { id: input.reservationId },
          select: { id: true, userId: true },
        });
        if (!target) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
        }
        if (target.userId !== input.userId) {
          return {
            ok: false,
            error: new ServiceError(403, "FORBIDDEN", "仅允许确认本人的候补预锁订单"),
          };
        }

        const lockedRows = await tx.$queryRaw<LockedUserRow[]>`
          SELECT "id", "creditScore", "bannedUntil"
          FROM "User"
          WHERE "id" = ${target.userId}
          FOR UPDATE
        `;
        const lockedUser = lockedRows[0];
        if (!lockedUser) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约归属用户不存在") };
        }

        // 先执行单用户懒清扫（若 HOLDING 已过期，将在此转 EXPIRED 并顺延下一位，随后返回 ok:false 让清扫提交）
        const effectiveUser = await sweepUserExpiredStateInTx(tx, lockedUser, input.now, {
          onSlotReleased: async (event) => {
            await dispatchSlotReleasedInTx(tx, event);
          },
        });

        const fresh = (await tx.reservation.findUnique({
          where: { id: target.id },
          select: RESERVATION_DETAIL_SELECT,
        })) as unknown as ReservationDetailRow | null;
        if (!fresh) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
        }

        let confirmEval: ReturnType<typeof evaluateConfirmHolding>;
        try {
          const policy = parsePolicySnapshot(fresh.policySnapshot);
          confirmEval = evaluateConfirmHolding({
            status: fresh.status,
            startAt: fresh.startAt,
            endAt: fresh.endAt,
            holdExpiresAt: fresh.holdExpiresAt,
            checkinGraceMinutes: policy.fulfillment.checkinGraceMinutes,
            now: input.now,
          });

          // 复检用户信用分与封禁态及配额（excludeReservationId 排除自身 HOLDING 订单）
          const existingReservations = await fetchUserVenueQuotaReservations(
            tx,
            fresh.userId,
            fresh.venueId,
            fresh.bookingDate,
          );
          validateAndCostQuota({
            user: effectiveUser,
            venueId: fresh.venueId,
            bookingDate: fresh.bookingDate,
            startSlot: fresh.startSlot,
            endSlot: fresh.endSlot,
            policy,
            existingReservations,
            now: input.now,
            excludeReservationId: fresh.id,
          });
        } catch (error) {
          return { ok: false, error: toServiceError(error) };
        }

        // CAS 更新 HOLDING -> CONFIRMED（若与 Reservation_active_code_uniq 碰撞则 SAVEPOINT 内重生成核销码）
        let finalCheckinCode = fresh.checkinCode;
        let updatedCount = 0;

        for (let attempt = 0; attempt < MAX_CHECKIN_CODE_RETRIES; attempt += 1) {
          const candidateCode = attempt === 0 ? fresh.checkinCode : codeGenerator();
          const updateRes = await runInSavepoint(tx, `wl_confirm_code_${attempt}`, () =>
            tx.reservation.updateMany({
              where: { id: fresh.id, status: "HOLDING" },
              data: {
                status: confirmEval.nextStatus,
                checkinDeadlineAt: confirmEval.checkinDeadlineAt,
                holdExpiresAt: null,
                checkinCode: candidateCode,
                updatedAt: input.now,
              },
            }),
          );

          if (updateRes.ok) {
            updatedCount = updateRes.value.count;
            finalCheckinCode = candidateCode;
            break;
          }
          if (!isCheckinCodeUniqueError(updateRes.error) || attempt === MAX_CHECKIN_CODE_RETRIES - 1) {
            throw updateRes.error;
          }
        }

        if (updatedCount === 0) {
          return {
            ok: false,
            error: new ServiceError(409, "CONCURRENT_MODIFICATION", "预约状态已变更，请刷新重试"),
          };
        }

        const waitlistEntryId = fresh.waitlistEntryId ?? null;
        if (waitlistEntryId) {
          await tx.waitlistEntry.updateMany({
            where: { id: waitlistEntryId, status: "OFFERED" },
            data: { status: "FULFILLED" },
          });
        }

        return {
          ok: true,
          data: {
            reservation: toReservationListItemDto(
              {
                ...fresh,
                status: confirmEval.nextStatus,
                checkinDeadlineAt: confirmEval.checkinDeadlineAt,
                holdExpiresAt: null,
                checkinCode: finalCheckinCode,
              },
              effectiveUser,
              input.now,
            ),
            waitlistEntryId,
          },
        };
      },
      RESERVATION_TX_OPTIONS,
    );

    if (!outcome.ok) {
      throw outcome.error;
    }
    return outcome.data;
  } catch (error) {
    throw toServiceError(error);
  }
}
