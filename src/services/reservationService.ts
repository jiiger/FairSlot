import { Prisma, type PrismaClient } from "@prisma/client";
import {
  evaluateCompletedReward,
  evaluateNoShowPenalty,
} from "@/domain/penalty/penaltyStrategy";
import { resolveEffectivePolicy, resolveNodeAvailability } from "@/domain/policy/policyResolver";
import {
  calculateSlotCost,
  getPolicyQuotaLimit,
  summarizeQuotaUsage,
  validateAndCostQuota,
  type QuotaReservationSnapshot,
  type QuotaUserSnapshot,
} from "@/domain/quota/quotaStrategy";
import { evaluateTempLeaveTimeout } from "@/domain/state-machine/reservationStateMachine";
import {
  addShanghaiDays,
  diffShanghaiDays,
  formatShanghaiDate,
  getShanghaiWeekRange,
  MS_PER_MINUTE,
  parseShanghaiDate,
  slotIndexToRange,
} from "@/domain/time/shanghaiTime";
import {
  ACTIVE_RESERVATION_STATUSES,
  BookingDateSchema,
  CreateReservationRequestSchema,
  GLOBAL_CREDIT_BASELINE,
  QUOTA_COUNTING_STATUSES,
  SpaceNodePolicyOverrideSchema,
  VenuePolicySchema,
  type CreateReservationData,
  type NodeUnavailableReason,
  type ReservationDto,
  type ResourceDayGridData,
  type ResourceSlotItemDto,
  type SlotGridStatus,
  type SpaceNodePolicyOverride,
  type UserVenueQuotaSummaryDto,
  type VenuePolicy,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import { generateCheckinCode } from "./checkinCode";
import {
  applyCooldownRecoveryInTx,
  applyPenaltyInTx,
  applyRewardInTx,
  queryTodayRewardedInTx,
} from "./creditMutation";
import { ServiceError, toServiceError } from "./errors";

export const RESERVATION_TX_OPTIONS = {
  maxWait: 10_000,
  timeout: 15_000,
} as const;

const MAX_CHECKIN_CODE_RETRIES = 5;

type DbClient = PrismaClient | Prisma.TransactionClient;

interface LockedUserRow {
  id: string;
  creditScore: number;
  bannedUntil: Date | null;
}

interface ResolvedResourceContext {
  resource: {
    id: string;
    venueId: string;
    spaceNodeId: string;
    code: string;
    name: string;
    isAvailable: boolean;
  };
  venue: {
    id: string;
    slug: string;
    name: string;
    isActive: boolean;
  };
  effectivePolicy: VenuePolicy;
  spacePath: string;
  spaceBreadcrumb: string[];
  isEffectiveAvailable: boolean;
  unavailableReason: NodeUnavailableReason;
}

export function formatMinuteLabel(minuteOfDay: number): string {
  const hours = Math.floor(minuteOfDay / 60);
  const minutes = minuteOfDay % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function parseOptionalOverride(raw: Prisma.JsonValue | null): SpaceNodePolicyOverride | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const parsed = SpaceNodePolicyOverrideSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

function isCheckinCodeUniqueError(error: unknown): boolean {
  if (!isUniqueConstraintError(error)) {
    return false;
  }
  const meta = (error as { meta?: { target?: unknown }; message?: string }).meta;
  const target = meta?.target;
  const message = typeof (error as { message?: unknown }).message === "string"
    ? (error as { message: string }).message
    : "";
  if (Array.isArray(target)) {
    return target.includes("checkinCode");
  }
  if (typeof target === "string") {
    return target.includes("checkinCode") || target.includes("Reservation_active_code_uniq");
  }
  return message.includes("checkinCode") || message.includes("Reservation_active_code_uniq");
}

async function resolveResourceContext(
  db: DbClient,
  resourceId: string,
): Promise<ResolvedResourceContext> {
  const resource = await db.resource.findUnique({
    where: { id: resourceId },
    select: {
      id: true,
      venueId: true,
      spaceNodeId: true,
      code: true,
      name: true,
      isAvailable: true,
      venue: {
        select: {
          id: true,
          slug: true,
          name: true,
          isActive: true,
          defaultPolicy: true,
        },
      },
    },
  });

  if (!resource) {
    throw new ServiceError(404, "NOT_FOUND", `资源不存在: ${resourceId}`);
  }

  const venueNodes = await db.spaceNode.findMany({
    where: { venueId: resource.venueId },
    select: {
      id: true,
      parentId: true,
      name: true,
      path: true,
      policyOverride: true,
      isActive: true,
    },
  });

  const nodeById = new Map(venueNodes.map((n) => [n.id, n]));
  const leafNode = nodeById.get(resource.spaceNodeId);
  if (!leafNode) {
    throw new ServiceError(422, "RESOURCE_UNAVAILABLE", "资源关联的空间节点数据不一致");
  }

  const ancestors: typeof venueNodes = [];
  let cursorParentId = leafNode.parentId;
  while (cursorParentId) {
    const parent = nodeById.get(cursorParentId);
    if (!parent) {
      break;
    }
    ancestors.unshift(parent);
    cursorParentId = parent.parentId;
  }

  const defaultPolicy = VenuePolicySchema.parse(resource.venue.defaultPolicy);
  const overrideChain = [
    ...ancestors.map((a) => parseOptionalOverride(a.policyOverride)),
    parseOptionalOverride(leafNode.policyOverride),
  ];

  const effectivePolicy = resolveEffectivePolicy(defaultPolicy, overrideChain);
  const availability = resolveNodeAvailability({
    venueIsActive: resource.venue.isActive,
    ancestorActiveFlags: ancestors.map((a) => a.isActive),
    nodeIsActive: leafNode.isActive,
    resourceIsAvailable: resource.isAvailable,
  });

  return {
    resource: {
      id: resource.id,
      venueId: resource.venueId,
      spaceNodeId: resource.spaceNodeId,
      code: resource.code,
      name: resource.name,
      isAvailable: resource.isAvailable,
    },
    venue: {
      id: resource.venue.id,
      slug: resource.venue.slug,
      name: resource.venue.name,
      isActive: resource.venue.isActive,
    },
    effectivePolicy,
    spacePath: leafNode.path,
    spaceBreadcrumb: [...ancestors.map((a) => a.name), leafNode.name],
    isEffectiveAvailable: availability.isEffectiveAvailable,
    unavailableReason: availability.unavailableReason,
  };
}

/**
 * 事务内前置单用户懒清扫（在 User FOR UPDATE 行锁后立即执行）：
 * 1. 冷却期满解封恢复 60 分；
 * 2. 释放超时 HOLDING；
 * 3. 自然完工到期 CHECKED_IN（达标限额回血）；
 * 4. 结算到期 TEMP_LEAVE（触达 endAt 转 COMPLETED 并达标回血；中途超时转 NO_SHOW 扣分封禁并释座）；
 * 5. 结算逾期未签到 CONFIRMED（转 NO_SHOW、按 policySnapshot 扣分封禁清退 WAITING 候补并释座）。
 */
export async function sweepUserExpiredStateInTx(
  tx: Prisma.TransactionClient,
  lockedUser: LockedUserRow,
  now: Date,
): Promise<QuotaUserSnapshot> {
  const recovered = await applyCooldownRecoveryInTx(tx, lockedUser, now);
  let creditScore = recovered.creditScore;
  let bannedUntil = recovered.bannedUntil;
  let cachedTodayRewarded: number | null = null;

  const getTodayRewarded = async (): Promise<number> => {
    if (cachedTodayRewarded === null) {
      cachedTodayRewarded = await queryTodayRewardedInTx(tx, lockedUser.id, now);
    }
    return cachedTodayRewarded;
  };

  const settleCompletedReward = async (
    reservationId: string,
    checkedInAt: Date | null,
    completedAt: Date,
    rawPolicySnapshot: Prisma.JsonValue,
  ): Promise<void> => {
    if (checkedInAt === null) {
      return;
    }
    const parsedPolicy = VenuePolicySchema.safeParse(rawPolicySnapshot);
    if (!parsedPolicy.success) {
      return;
    }
    const todayRewarded = await getTodayRewarded();
    const rewardEval = evaluateCompletedReward({
      checkedInAt,
      completedAt,
      currentScore: creditScore,
      todayRewarded,
      policy: parsedPolicy.data,
    });
    if (rewardEval.shouldWriteLedger) {
      await applyRewardInTx(tx, {
        userId: lockedUser.id,
        reservationId,
        evaluation: rewardEval,
        now,
      });
      creditScore = rewardEval.nextScore;
      cachedTodayRewarded = todayRewarded + rewardEval.delta;
    }
  };

  const settleNoShowPenalty = async (
    reservationId: string,
    noShowType: "CHECKIN_TIMEOUT" | "TEMP_LEAVE_TIMEOUT",
    rawPolicySnapshot: Prisma.JsonValue,
  ): Promise<void> => {
    const parsedPolicy = VenuePolicySchema.safeParse(rawPolicySnapshot);
    if (!parsedPolicy.success) {
      return;
    }
    const penaltyEval = evaluateNoShowPenalty({
      noShowType,
      currentScore: creditScore,
      existingBannedUntil: bannedUntil,
      policy: parsedPolicy.data,
      now,
    });
    await applyPenaltyInTx(tx, {
      userId: lockedUser.id,
      reservationId,
      evaluation: penaltyEval,
      now,
    });
    creditScore = penaltyEval.nextScore;
    bannedUntil = penaltyEval.nextBannedUntil;
  };

  // 2. 清理过期 HOLDING（免扣分）
  const expiredHoldings = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "HOLDING",
      holdExpiresAt: { lte: now },
    },
    select: { id: true },
  });
  for (const item of expiredHoldings) {
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "HOLDING" },
      data: { status: "EXPIRED", updatedAt: now },
    });
    if (updated.count > 0) {
      await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
    }
  }

  // 3. 自然完工已到 endAt 的 CHECKED_IN（CAS 成功才发放达标回血）
  const endedCheckIns = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "CHECKED_IN",
      endAt: { lte: now },
    },
    select: { id: true, checkedInAt: true, endAt: true, policySnapshot: true },
  });
  for (const item of endedCheckIns) {
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "CHECKED_IN" },
      data: {
        status: "COMPLETED",
        completedAt: item.endAt,
        updatedAt: now,
      },
    });
    if (updated.count > 0) {
      await settleCompletedReward(item.id, item.checkedInAt, item.endAt, item.policySnapshot);
    }
  }

  // 4. 结算到期 TEMP_LEAVE（触达 endAt 转 COMPLETED 免扣分并回血；中途超时转 NO_SHOW 扣分并释座）
  const expiredTempLeaves = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "TEMP_LEAVE",
      tempLeaveUntil: { lte: now },
    },
    select: {
      id: true,
      checkedInAt: true,
      endAt: true,
      tempLeaveUntil: true,
      policySnapshot: true,
    },
  });
  for (const item of expiredTempLeaves) {
    const decision = evaluateTempLeaveTimeout({
      status: "TEMP_LEAVE",
      endAt: item.endAt,
      tempLeaveUntil: item.tempLeaveUntil,
      now,
    });
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "TEMP_LEAVE" },
      data: {
        status: decision.nextStatus,
        completedAt: decision.completedAt,
        tempLeaveUntil: null,
        updatedAt: now,
      },
    });
    if (updated.count > 0) {
      if (decision.nextStatus === "NO_SHOW") {
        await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
        await settleNoShowPenalty(item.id, "TEMP_LEAVE_TIMEOUT", item.policySnapshot);
      } else if (decision.completedAt) {
        await settleCompletedReward(
          item.id,
          item.checkedInAt,
          decision.completedAt,
          item.policySnapshot,
        );
      }
    }
  }

  // 5. 结算逾期未签到 CONFIRMED（转 NO_SHOW、扣分封禁清退候补并释座）
  const overdueConfirmed = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "CONFIRMED",
      checkinDeadlineAt: { lt: now },
    },
    select: { id: true, policySnapshot: true },
  });
  for (const item of overdueConfirmed) {
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "CONFIRMED" },
      data: {
        status: "NO_SHOW",
        updatedAt: now,
      },
    });
    if (updated.count > 0) {
      await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
      await settleNoShowPenalty(item.id, "CHECKIN_TIMEOUT", item.policySnapshot);
    }
  }

  return { creditScore, bannedUntil };
}

export interface ReadTimeStatusRow {
  status: QuotaReservationSnapshot["status"];
  endAt: Date;
  holdExpiresAt: Date | null;
  checkinDeadlineAt: Date;
  tempLeaveUntil: Date | null;
}

interface UserVenueReservationRow extends QuotaReservationSnapshot, ReadTimeStatusRow {}

export function projectReadTimeStatus(
  row: ReadTimeStatusRow,
  now: Date,
): QuotaReservationSnapshot["status"] {
  const nowMs = now.getTime();
  if (row.status === "HOLDING" && row.holdExpiresAt !== null && row.holdExpiresAt.getTime() <= nowMs) {
    return "EXPIRED";
  }
  if (row.status === "CHECKED_IN" && row.endAt.getTime() <= nowMs) {
    return "COMPLETED";
  }
  if (
    row.status === "TEMP_LEAVE" &&
    row.tempLeaveUntil !== null &&
    row.tempLeaveUntil.getTime() <= nowMs
  ) {
    return row.tempLeaveUntil.getTime() >= row.endAt.getTime() ? "COMPLETED" : "NO_SHOW";
  }
  if (row.status === "CONFIRMED" && row.checkinDeadlineAt.getTime() < nowMs) {
    return "NO_SHOW";
  }
  return row.status;
}

async function fetchUserVenueQuotaReservations(
  db: DbClient,
  userId: string,
  venueId: string,
  bookingDate: string,
): Promise<UserVenueReservationRow[]> {
  const { weekStart, weekEnd } = getShanghaiWeekRange(bookingDate);
  const rows = await db.reservation.findMany({
    where: {
      userId,
      venueId,
      OR: [
        { status: { in: [...ACTIVE_RESERVATION_STATUSES] } },
        {
          bookingDate: { gte: weekStart, lte: weekEnd },
          status: { in: [...QUOTA_COUNTING_STATUSES] },
        },
      ],
    },
    select: {
      id: true,
      venueId: true,
      bookingDate: true,
      startAt: true,
      endAt: true,
      quotaCost: true,
      status: true,
      holdExpiresAt: true,
      checkinDeadlineAt: true,
      tempLeaveUntil: true,
    },
  });
  return rows;
}

export interface GetResourceDayGridInput {
  resourceId: string;
  bookingDate?: string | null;
  userId?: string | null;
  now: Date;
}

/**
 * 查询某资源单日 00:00 锚定时间网格与登录用户实时配额摘要
 */
export async function getResourceDayGrid(
  input: GetResourceDayGridInput,
): Promise<ResourceDayGridData> {
  try {
    const today = formatShanghaiDate(input.now);
    const bookingDate =
      input.bookingDate && input.bookingDate.trim() !== "" ? input.bookingDate.trim() : today;

    const dateCheck = BookingDateSchema.safeParse(bookingDate);
    if (!dateCheck.success) {
      throw new ServiceError(400, "VALIDATION_ERROR", dateCheck.error.issues[0]?.message ?? "日期格式非法");
    }
    try {
      parseShanghaiDate(bookingDate);
    } catch {
      throw new ServiceError(400, "VALIDATION_ERROR", `无效的日历日期: ${bookingDate}`);
    }

    const ctx = await resolveResourceContext(prisma, input.resourceId);
    const { effectivePolicy } = ctx;

    const dayDiff = diffShanghaiDays(today, bookingDate);
    if (dayDiff < 0 || dayDiff > effectivePolicy.maxAdvanceDays) {
      throw new ServiceError(
        422,
        "POLICY_VIOLATION",
        `预约日期须在今日起 ${effectivePolicy.maxAdvanceDays} 天内`,
        { today, bookingDate, maxAdvanceDays: effectivePolicy.maxAdvanceDays },
      );
    }

    const occupancies = await prisma.slotOccupancy.findMany({
      where: {
        resourceId: ctx.resource.id,
        bookingDate,
      },
      select: {
        slotIndex: true,
        reservation: {
          select: {
            id: true,
            userId: true,
          },
        },
      },
    });

    const occupancyMap = new Map(occupancies.map((occ) => [occ.slotIndex, occ]));
    const firstSlotIndex = effectivePolicy.openStartMinute / effectivePolicy.slotDurationMinutes;
    const endSlotExclusive = effectivePolicy.openEndMinute / effectivePolicy.slotDurationMinutes;
    const nowMs = input.now.getTime();
    const minPickupMs = effectivePolicy.minPickupRemainingMinutes * MS_PER_MINUTE;
    const cutoffMs = effectivePolicy.fulfillment.waitlistCutoffMinutes * MS_PER_MINUTE;

    const slots: ResourceSlotItemDto[] = [];
    for (let slotIndex = firstSlotIndex; slotIndex < endSlotExclusive; slotIndex += 1) {
      const { startAt, endAt } = slotIndexToRange(
        bookingDate,
        slotIndex,
        effectivePolicy.slotDurationMinutes,
      );
      const occ = occupancyMap.get(slotIndex);
      const cost = calculateSlotCost(bookingDate, slotIndex, slotIndex, effectivePolicy);
      const canWaitlist = startAt.getTime() - nowMs >= cutoffMs;

      let status: SlotGridStatus;
      let occupiedBySelf = false;
      if (!ctx.isEffectiveAvailable) {
        status = "UNAVAILABLE";
      } else if (occ) {
        status = "OCCUPIED";
        occupiedBySelf = input.userId !== null && input.userId !== undefined && occ.reservation.userId === input.userId;
      } else if (endAt.getTime() - nowMs < minPickupMs) {
        status = "PAST";
      } else if (startAt.getTime() <= nowMs) {
        status = "PICKUP";
      } else {
        status = "AVAILABLE";
      }

      slots.push({
        slotIndex,
        startLabel: formatMinuteLabel(slotIndex * effectivePolicy.slotDurationMinutes),
        endLabel: formatMinuteLabel((slotIndex + 1) * effectivePolicy.slotDurationMinutes),
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        cost,
        status,
        occupiedBySelf,
        canWaitlist,
      });
    }

    let quotaSummary: UserVenueQuotaSummaryDto | null = null;
    if (input.userId) {
      const user = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { id: true, creditScore: true, bannedUntil: true },
      });

      if (user) {
        const rawUserReservations = await fetchUserVenueQuotaReservations(
          prisma,
          user.id,
          ctx.venue.id,
          bookingDate,
        );
        const userReservations: QuotaReservationSnapshot[] = rawUserReservations.map((r) => ({
          ...r,
          status: projectReadTimeStatus(r, input.now),
        }));
        const usage = summarizeQuotaUsage(userReservations, ctx.venue.id, bookingDate, effectivePolicy);
        const cooldownExpired =
          user.bannedUntil !== null && user.bannedUntil.getTime() <= nowMs;
        const effectiveCreditScore = cooldownExpired
          ? Math.max(user.creditScore, GLOBAL_CREDIT_BASELINE.cooldownRecoveryScore)
          : user.creditScore;
        const effectiveBannedUntil = cooldownExpired ? null : user.bannedUntil;
        const isBanned = effectiveBannedUntil !== null && effectiveBannedUntil.getTime() > nowMs;

        const activeSet = new Set<string>(ACTIVE_RESERVATION_STATUSES);
        const activeSameVenueRanges = userReservations
          .filter((r) => activeSet.has(r.status))
          .map((r) => ({
            reservationId: r.id,
            startAt: r.startAt.toISOString(),
            endAt: r.endAt.toISOString(),
          }));

        quotaSummary = {
          ...usage,
          creditScore: effectiveCreditScore,
          minScoreToBook: effectivePolicy.credit.minScoreToBook,
          isBanned,
          bannedUntil: effectiveBannedUntil ? effectiveBannedUntil.toISOString() : null,
          activeSameVenueRanges,
        };
      }
    }

    return {
      serverNow: input.now.toISOString(),
      today,
      bookingDate,
      minBookingDate: today,
      maxBookingDate: addShanghaiDays(today, effectivePolicy.maxAdvanceDays),
      resource: {
        id: ctx.resource.id,
        venueId: ctx.venue.id,
        venueSlug: ctx.venue.slug,
        venueName: ctx.venue.name,
        code: ctx.resource.code,
        name: ctx.resource.name,
        spacePath: ctx.spacePath,
        spaceBreadcrumb: ctx.spaceBreadcrumb,
        isEffectiveAvailable: ctx.isEffectiveAvailable,
        unavailableReason: ctx.unavailableReason,
      },
      effectivePolicy: {
        slotDurationMinutes: effectivePolicy.slotDurationMinutes,
        openStartMinute: effectivePolicy.openStartMinute,
        openEndMinute: effectivePolicy.openEndMinute,
        maxAdvanceDays: effectivePolicy.maxAdvanceDays,
        minPickupRemainingMinutes: effectivePolicy.minPickupRemainingMinutes,
        waitlistCutoffMinutes: effectivePolicy.fulfillment.waitlistCutoffMinutes,
        quotaMode: effectivePolicy.quota.mode,
        quotaLimit: getPolicyQuotaLimit(effectivePolicy),
        maxActiveReservations: effectivePolicy.quota.maxActiveReservations,
        minScoreToBook: effectivePolicy.credit.minScoreToBook,
        checkinEarlyMinutes: effectivePolicy.fulfillment.checkinEarlyMinutes,
        checkinGraceMinutes: effectivePolicy.fulfillment.checkinGraceMinutes,
        allowTempLeave: effectivePolicy.fulfillment.allowTempLeave,
      },
      slots,
      quotaSummary,
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

export interface CreateReservationInput {
  userId: string;
  rawBody: unknown;
  now: Date;
  codeGenerator?: () => string;
}

/**
 * 高并发原子锁座：
 * $transaction(maxWait:10s, timeout:15s) -> User FOR UPDATE -> 前置单用户懒清扫
 * -> PolicyResolver + QuotaStrategy -> 先插 Reservation 快照 -> 再插 SlotOccupancy 联合唯一锁
 */
export async function createReservation(
  input: CreateReservationInput,
): Promise<CreateReservationData> {
  const parsed = CreateReservationRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "预约参数不合法",
      parsed.error.issues,
    );
  }

  const { resourceId, bookingDate, startSlot, endSlot } = parsed.data;
  const generateCode = input.codeGenerator ?? generateCheckinCode;

  type TxOutcome<T> = { ok: true; data: T } | { ok: false; error: ServiceError };

  try {
    const outcome = await prisma.$transaction<TxOutcome<CreateReservationData>>(
      async (tx) => {
        // 1. User FOR UPDATE 行锁，串行化同一用户跨资源并发写操作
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

        // 2. 前置单用户懒清扫（以下前置校验若拒单将返回 ok:false 让事务先提交懒清扫成果，避免 PG 回滚清扫）
        const effectiveUser = await sweepUserExpiredStateInTx(tx, lockedUser, input.now);

        let ctx: ResolvedResourceContext;
        let quotaResult: ReturnType<typeof validateAndCostQuota>;
        try {
          // 3. 解析资源、祖先空间树与有效策略，校验软停用穿透
          ctx = await resolveResourceContext(tx, resourceId);
          if (!ctx.isEffectiveAvailable) {
            return {
              ok: false,
              error: new ServiceError(
                422,
                "RESOURCE_UNAVAILABLE",
                "该资源或所属区域已暂停开放",
                { unavailableReason: ctx.unavailableReason },
              ),
            };
          }

          // 4. 拉取同场馆周期与活跃订单并执行 QuotaStrategy 领域校验与计费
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

        // 5. 先插入 Reservation 快照（使用 SAVEPOINT 隔离 6 位去混淆核销码碰撞重试，避免 PG 25P02 中止事务）
        let createdReservation: {
          id: string;
          checkinCode: string;
          createdAt: Date;
        } | null = null;

        for (let attempt = 0; attempt < MAX_CHECKIN_CODE_RETRIES; attempt += 1) {
          const candidateCode = generateCode();
          const savepointName = `sp_checkin_code_${attempt}`;
          await tx.$executeRawUnsafe(`SAVEPOINT ${savepointName}`);
          try {
            createdReservation = await tx.reservation.create({
              data: {
                userId: input.userId,
                venueId: ctx.venue.id,
                resourceId: ctx.resource.id,
                bookingDate,
                startSlot,
                endSlot,
                startAt: quotaResult.startAt,
                endAt: quotaResult.endAt,
                checkinDeadlineAt: quotaResult.checkinDeadlineAt,
                quotaCost: quotaResult.quotaCost,
                tempLeaveCount: 0,
                status: "CONFIRMED",
                checkinCode: candidateCode,
                policySnapshot: ctx.effectivePolicy as unknown as Prisma.InputJsonValue,
                createdAt: input.now,
                updatedAt: input.now,
              },
              select: {
                id: true,
                checkinCode: true,
                createdAt: true,
              },
            });
            await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepointName}`);
            break;
          } catch (error) {
            await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepointName}`);
            await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepointName}`);
            if (isCheckinCodeUniqueError(error) && attempt < MAX_CHECKIN_CODE_RETRIES - 1) {
              continue;
            }
            throw error;
          }
        }

        if (!createdReservation) {
          throw new ServiceError(500, "INTERNAL_ERROR", "核销码生成冲突，请稍后重试");
        }

        // 6. 再按 slotIndex 升序批量插入 SlotOccupancy（联合唯一约束原子抢锁）
        const occupancyData: Array<{
          resourceId: string;
          reservationId: string;
          bookingDate: string;
          slotIndex: number;
        }> = [];
        for (let slot = startSlot; slot <= endSlot; slot += 1) {
          occupancyData.push({
            resourceId: ctx.resource.id,
            reservationId: createdReservation.id,
            bookingDate,
            slotIndex: slot,
          });
        }

        try {
          await tx.slotOccupancy.createMany({
            data: occupancyData,
          });
        } catch (error) {
          if (isUniqueConstraintError(error)) {
            const canWaitlist =
              quotaResult.startAt.getTime() - input.now.getTime() >=
              ctx.effectivePolicy.fulfillment.waitlistCutoffMinutes * MS_PER_MINUTE;
            throw new ServiceError(
              409,
              "SLOT_CONFLICT",
              "所选时段已被其他用户抢先锁定",
              {
                canWaitlist,
                bookingDate,
                startSlot,
                endSlot,
                resourceId: ctx.resource.id,
              },
            );
          }
          throw error;
        }

        const slotDuration = ctx.effectivePolicy.slotDurationMinutes;
        const dto: ReservationDto = {
          id: createdReservation.id,
          venueId: ctx.venue.id,
          venueSlug: ctx.venue.slug,
          venueName: ctx.venue.name,
          resourceId: ctx.resource.id,
          resourceCode: ctx.resource.code,
          resourceName: ctx.resource.name,
          bookingDate,
          startSlot,
          endSlot,
          startLabel: formatMinuteLabel(startSlot * slotDuration),
          endLabel: formatMinuteLabel((endSlot + 1) * slotDuration),
          startAt: quotaResult.startAt.toISOString(),
          endAt: quotaResult.endAt.toISOString(),
          checkinDeadlineAt: quotaResult.checkinDeadlineAt.toISOString(),
          quotaCost: quotaResult.quotaCost,
          quotaMode: ctx.effectivePolicy.quota.mode,
          status: "CONFIRMED",
          checkinCode: createdReservation.checkinCode,
          isPickup: quotaResult.isPickup,
          createdAt: createdReservation.createdAt.toISOString(),
        };

        return { ok: true, data: { reservation: dto } };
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
