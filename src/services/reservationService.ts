import type { Prisma } from "@prisma/client";
import {
  calculateSlotCost,
  getPolicyQuotaLimit,
  summarizeQuotaUsage,
  validateAndCostQuota,
  type QuotaReservationSnapshot,
} from "@/domain/quota/quotaStrategy";
import {
  addShanghaiDays,
  diffShanghaiDays,
  formatShanghaiDate,
  MS_PER_MINUTE,
  parseShanghaiDate,
  slotIndexToRange,
} from "@/domain/time/shanghaiTime";
import {
  ACTIVE_RESERVATION_STATUSES,
  BookingDateSchema,
  CreateReservationRequestSchema,
  GLOBAL_CREDIT_BASELINE,
  type CreateReservationData,
  type ReservationDto,
  type ReservationStatus,
  type ResourceDayGridData,
  type ResourceSlotItemDto,
  type SlotGridStatus,
  type UserVenueQuotaSummaryDto,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import { generateCheckinCode } from "./checkinCode";
import { ServiceError, toServiceError } from "./errors";
import {
  fetchUserVenueQuotaReservations,
  formatMinuteLabel,
  isCheckinCodeUniqueError,
  isUniqueConstraintError,
  MAX_CHECKIN_CODE_RETRIES,
  projectReadTimeStatus,
  RESERVATION_TX_OPTIONS,
  resolveResourceContext,
  sweepUserExpiredStateInTx,
  type LockedUserRow,
  type ReadTimeStatusRow,
  type ResolvedResourceContext,
} from "./reservationHelpers";
import { sweepResourceExpiredState } from "./sweepService";
import { dispatchSlotReleasedInTx } from "./waitlistService";

export {
  formatMinuteLabel,
  projectReadTimeStatus,
  RESERVATION_TX_OPTIONS,
  sweepUserExpiredStateInTx,
  type ReadTimeStatusRow,
};

const ACTIVE_STATUS_SET = new Set<ReservationStatus>(ACTIVE_RESERVATION_STATUSES);

interface GridOccupancyRow {
  slotIndex: number;
  reservation: {
    id: string;
    userId: string;
    status?: ReservationStatus;
    endAt?: Date;
    holdExpiresAt?: Date | null;
    checkinDeadlineAt?: Date;
    tempLeaveUntil?: Date | null;
  };
}

function hasStaleOccupancy(rows: readonly GridOccupancyRow[], now: Date): boolean {
  return rows.some((occ) => {
    const r = occ.reservation;
    if (!r.status || !r.endAt || !r.checkinDeadlineAt) {
      return false;
    }
    const projected = projectReadTimeStatus(
      {
        status: r.status,
        endAt: r.endAt,
        holdExpiresAt: r.holdExpiresAt ?? null,
        checkinDeadlineAt: r.checkinDeadlineAt,
        tempLeaveUntil: r.tempLeaveUntil ?? null,
      },
      now,
    );
    return !ACTIVE_STATUS_SET.has(projected);
  });
}

export interface GetResourceDayGridInput {
  resourceId: string;
  bookingDate?: string | null;
  userId?: string | null;
  now: Date;
}

/**
 * 查询某资源单日 00:00 锚定时间网格与登录用户实时配额摘要（若检测到过期占用则触发读时懒清扫与候补递补）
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
      throw new ServiceError(
        400,
        "VALIDATION_ERROR",
        dateCheck.error.issues[0]?.message ?? "日期格式非法",
      );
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

    const queryOccupancies = () =>
      prisma.slotOccupancy.findMany({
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
              status: true,
              endAt: true,
              holdExpiresAt: true,
              checkinDeadlineAt: true,
              tempLeaveUntil: true,
            },
          },
        },
      }) as Promise<GridOccupancyRow[]>;

    let occupancies = await queryOccupancies();
    if (hasStaleOccupancy(occupancies, input.now)) {
      await sweepResourceExpiredState({
        resourceId: ctx.resource.id,
        bookingDate,
        now: input.now,
      });
      occupancies = await queryOccupancies();
    }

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
        occupiedBySelf =
          input.userId !== null &&
          input.userId !== undefined &&
          occ.reservation.userId === input.userId;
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
        const usage = summarizeQuotaUsage(
          userReservations,
          ctx.venue.id,
          bookingDate,
          effectivePolicy,
        );
        const cooldownExpired =
          user.bannedUntil !== null && user.bannedUntil.getTime() <= nowMs;
        const effectiveCreditScore = cooldownExpired
          ? Math.max(user.creditScore, GLOBAL_CREDIT_BASELINE.cooldownRecoveryScore)
          : user.creditScore;
        const effectiveBannedUntil = cooldownExpired ? null : user.bannedUntil;
        const isBanned = effectiveBannedUntil !== null && effectiveBannedUntil.getTime() > nowMs;

        const activeSameVenueRanges = userReservations
          .filter((r) => ACTIVE_STATUS_SET.has(r.status))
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
        const effectiveUser = await sweepUserExpiredStateInTx(tx, lockedUser, input.now, {
          onSlotReleased: async (event) => {
            await dispatchSlotReleasedInTx(tx, event);
          },
        });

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
