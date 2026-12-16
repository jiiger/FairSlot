import type { Prisma } from "@prisma/client";
import {
  evaluateCancelPenalty,
  evaluateCompletedReward,
} from "@/domain/penalty/penaltyStrategy";
import type { QuotaUserSnapshot } from "@/domain/quota/quotaStrategy";
import {
  evaluateCheckIn,
  evaluateEarlyCheckout,
  evaluateResumeFromTempLeave,
  evaluateTempLeave,
} from "@/domain/state-machine/reservationStateMachine";
import {
  ACTIVE_RESERVATION_STATUSES,
  AdminCheckInRequestSchema,
  CancelReservationRequestSchema,
  CreditLedgerReasonSchema,
  GLOBAL_CREDIT_BASELINE,
  VenuePolicySchema,
  type CancelMutationData,
  type CancelPreviewDto,
  type CheckInMutationData,
  type CheckoutMutationData,
  type CreditLedgerEntryDto,
  type CreditLedgerResponseData,
  type ReservationListItemDto,
  type ReservationsListData,
  type ReservationStatus,
  type RewardSkipReason,
  type UserRole,
  type VenuePolicy,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import {
  applyPenaltyInTx,
  applyRewardInTx,
  queryTodayRewardedInTx,
} from "./creditMutation";
import { ServiceError, toServiceError } from "./errors";
import {
  formatMinuteLabel,
  projectReadTimeStatus,
  RESERVATION_TX_OPTIONS,
  sweepUserExpiredStateInTx,
} from "./reservationService";

type TxOutcome<T> = { ok: true; data: T } | { ok: false; error: ServiceError };
const ACTIVE_STATUS_SET = new Set<ReservationStatus>(ACTIVE_RESERVATION_STATUSES);

interface LockedUserRow {
  id: string;
  creditScore: number;
  bannedUntil: Date | null;
}

const RESERVATION_DETAIL_SELECT = {
  id: true,
  userId: true,
  venueId: true,
  resourceId: true,
  bookingDate: true,
  startSlot: true,
  endSlot: true,
  startAt: true,
  endAt: true,
  checkinDeadlineAt: true,
  quotaCost: true,
  tempLeaveCount: true,
  status: true,
  checkinCode: true,
  cancelReason: true,
  policySnapshot: true,
  holdExpiresAt: true,
  tempLeaveUntil: true,
  checkedInAt: true,
  completedAt: true,
  cancelledAt: true,
  createdAt: true,
  user: {
    select: {
      name: true,
      email: true,
    },
  },
  venue: {
    select: {
      slug: true,
      name: true,
    },
  },
  resource: {
    select: {
      code: true,
      name: true,
    },
  },
} as const;

type ReservationDetailRow = {
  id: string;
  userId: string;
  venueId: string;
  resourceId: string;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  startAt: Date;
  endAt: Date;
  checkinDeadlineAt: Date;
  quotaCost: number;
  tempLeaveCount: number;
  status: ReservationStatus;
  checkinCode: string;
  cancelReason: string | null;
  policySnapshot: Prisma.JsonValue;
  holdExpiresAt: Date | null;
  tempLeaveUntil: Date | null;
  checkedInAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  user: {
    name: string;
    email: string;
  };
  venue: {
    slug: string;
    name: string;
  };
  resource: {
    code: string;
    name: string;
  };
};

function parsePolicySnapshot(raw: Prisma.JsonValue): VenuePolicy {
  const parsed = VenuePolicySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ServiceError(500, "INTERNAL_ERROR", "订单策略快照损坏，无法解析");
  }
  return parsed.data;
}

function toReservationListItemDto(
  row: ReservationDetailRow,
  ownerCredit: QuotaUserSnapshot | null,
  now: Date,
): ReservationListItemDto {
  const policy = parsePolicySnapshot(row.policySnapshot);
  const slotDuration = policy.slotDurationMinutes;

  let cancelPreview: CancelPreviewDto | null = null;
  if (ownerCredit && (row.status === "HOLDING" || row.status === "CONFIRMED")) {
    const evaluated = evaluateCancelPenalty({
      reservationStatus: row.status,
      cancelSource: "USER",
      startAt: row.startAt,
      now,
      currentScore: ownerCredit.creditScore,
      existingBannedUntil: ownerCredit.bannedUntil,
      policy,
    });
    cancelPreview = {
      tier: evaluated.tier,
      penalty: evaluated.penalty,
      nextScore: evaluated.nextScore,
      willTriggerBan: evaluated.isBanTriggeredOrExtended,
    };
  }

  return {
    id: row.id,
    userId: row.userId,
    userName: row.user.name,
    userEmail: row.user.email,
    venueId: row.venueId,
    venueSlug: row.venue.slug,
    venueName: row.venue.name,
    resourceId: row.resourceId,
    resourceCode: row.resource.code,
    resourceName: row.resource.name,
    bookingDate: row.bookingDate,
    startSlot: row.startSlot,
    endSlot: row.endSlot,
    startLabel: formatMinuteLabel(row.startSlot * slotDuration),
    endLabel: formatMinuteLabel((row.endSlot + 1) * slotDuration),
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    checkinDeadlineAt: row.checkinDeadlineAt.toISOString(),
    quotaCost: row.quotaCost,
    quotaMode: policy.quota.mode,
    status: row.status,
    checkinCode: row.checkinCode,
    isPickup: row.createdAt.getTime() >= row.startAt.getTime(),
    tempLeaveCount: row.tempLeaveCount,
    maxTempLeaveCount: policy.fulfillment.maxTempLeaveCount,
    allowTempLeave: policy.fulfillment.allowTempLeave,
    tempLeaveMaxMinutes: policy.fulfillment.tempLeaveMaxMinutes,
    tempLeaveUntil: row.tempLeaveUntil ? row.tempLeaveUntil.toISOString() : null,
    checkedInAt: row.checkedInAt ? row.checkedInAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    cancelReason: row.cancelReason,
    minRewardFulfillMinutes: policy.fulfillment.minRewardFulfillMinutes,
    completedReward: policy.credit.completedReward,
    cancelPreview,
    createdAt: row.createdAt.toISOString(),
  };
}

async function lockAndSweepUserInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  now: Date,
): Promise<QuotaUserSnapshot> {
  const lockedRows = await tx.$queryRaw<LockedUserRow[]>`
    SELECT "id", "creditScore", "bannedUntil"
    FROM "User"
    WHERE "id" = ${userId}
    FOR UPDATE
  `;
  const lockedUser = lockedRows[0];
  if (!lockedUser) {
    throw new ServiceError(404, "NOT_FOUND", "预约归属用户不存在");
  }
  return sweepUserExpiredStateInTx(tx, lockedUser, now);
}

/**
 * 1. 查询当前用户预约列表（先执行单用户懒清扫，实时附带取消扣分预览）
 */
export async function listUserReservations(input: {
  userId: string;
  now: Date;
  demoSelfCheckInEnabled: boolean;
}): Promise<ReservationsListData> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const effectiveUser = await lockAndSweepUserInTx(tx, input.userId, input.now);
        const rows = (await tx.reservation.findMany({
          where: { userId: input.userId },
          orderBy: [{ createdAt: "desc" }],
          take: 50,
          select: RESERVATION_DETAIL_SELECT,
        })) as unknown as ReservationDetailRow[];

        return {
          serverNow: input.now.toISOString(),
          demoSelfCheckInEnabled: input.demoSelfCheckInEnabled,
          reservations: rows.map((row) =>
            toReservationListItemDto(row, effectiveUser, input.now),
          ),
        };
      },
      RESERVATION_TX_OPTIONS,
    );
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 2. 管理员查询指定场馆当前活跃与待核销预约列表（供前台核销台与故障免责清退使用）
 */
export async function listVenueActiveReservations(input: {
  venueId: string;
  now: Date;
  demoSelfCheckInEnabled: boolean;
}): Promise<ReservationsListData> {
  try {
    const venue = await prisma.venue.findUnique({
      where: { id: input.venueId },
      select: { id: true },
    });
    if (!venue) {
      throw new ServiceError(404, "NOT_FOUND", `场馆不存在: ${input.venueId}`);
    }

    const rows = (await prisma.reservation.findMany({
      where: {
        venueId: input.venueId,
        status: { in: [...ACTIVE_RESERVATION_STATUSES] },
      },
      orderBy: [{ startAt: "asc" }, { createdAt: "asc" }],
      take: 100,
      select: RESERVATION_DETAIL_SELECT,
    })) as unknown as ReservationDetailRow[];

    const activeRows = rows.filter((row) =>
      ACTIVE_STATUS_SET.has(projectReadTimeStatus(row, input.now)),
    );

    return {
      serverNow: input.now.toISOString(),
      demoSelfCheckInEnabled: input.demoSelfCheckInEnabled,
      reservations: activeRows.map((row) => toReservationListItemDto(row, null, input.now)),
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 3. 查询当前用户信用分概览、今日履约回血进度与 CreditLedger 流水账本
 */
export async function getUserCreditLedger(input: {
  userId: string;
  now: Date;
}): Promise<CreditLedgerResponseData> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        const effectiveUser = await lockAndSweepUserInTx(tx, input.userId, input.now);
        const todayRewarded = await queryTodayRewardedInTx(tx, input.userId, input.now);

        const logs = await tx.creditLedger.findMany({
          where: { userId: input.userId },
          orderBy: [{ createdAt: "desc" }],
          take: 50,
          select: {
            id: true,
            reservationId: true,
            delta: true,
            balanceAfter: true,
            reason: true,
            createdAt: true,
            reservation: {
              select: {
                id: true,
                bookingDate: true,
                startSlot: true,
                endSlot: true,
                policySnapshot: true,
                venue: { select: { name: true } },
                resource: { select: { name: true } },
              },
            },
          },
        });

        const items: CreditLedgerEntryDto[] = logs.map((log) => {
          const parsedReason = CreditLedgerReasonSchema.safeParse(log.reason);
          const reason = parsedReason.success ? parsedReason.data : "CANCEL_PENALTY";
          let reservationSummary: CreditLedgerEntryDto["reservationSummary"] = null;
          if (log.reservation) {
            const parsedPolicy = VenuePolicySchema.safeParse(log.reservation.policySnapshot);
            const slotDuration = parsedPolicy.success ? parsedPolicy.data.slotDurationMinutes : 60;
            reservationSummary = {
              id: log.reservation.id,
              venueName: log.reservation.venue.name,
              resourceName: log.reservation.resource.name,
              bookingDate: log.reservation.bookingDate,
              startLabel: formatMinuteLabel(log.reservation.startSlot * slotDuration),
              endLabel: formatMinuteLabel((log.reservation.endSlot + 1) * slotDuration),
            };
          }
          return {
            id: log.id,
            reservationId: log.reservationId,
            delta: log.delta,
            balanceAfter: log.balanceAfter,
            reason,
            createdAt: log.createdAt.toISOString(),
            reservationSummary,
          };
        });

        const isBanned =
          effectiveUser.bannedUntil !== null &&
          effectiveUser.bannedUntil.getTime() > input.now.getTime();

        return {
          serverNow: input.now.toISOString(),
          user: {
            id: input.userId,
            creditScore: effectiveUser.creditScore,
            bannedUntil: effectiveUser.bannedUntil
              ? effectiveUser.bannedUntil.toISOString()
              : null,
            isBanned,
          },
          todayRewarded,
          dailyRewardCap: GLOBAL_CREDIT_BASELINE.dailyRewardCap,
          items,
        };
      },
      RESERVATION_TX_OPTIONS,
    );
  } catch (error) {
    throw toServiceError(error);
  }
}

async function performCheckInInTx(
  tx: Prisma.TransactionClient,
  reservationId: string,
  ownerUserId: string,
  now: Date,
): Promise<TxOutcome<CheckInMutationData>> {
  const effectiveUser = await lockAndSweepUserInTx(tx, ownerUserId, now);

  const fresh = (await tx.reservation.findUnique({
    where: { id: reservationId },
    select: RESERVATION_DETAIL_SELECT,
  })) as unknown as ReservationDetailRow | null;
  if (!fresh) {
    return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
  }

  let evaluation: ReturnType<typeof evaluateCheckIn>;
  try {
    const policy = parsePolicySnapshot(fresh.policySnapshot);
    evaluation = evaluateCheckIn({
      status: fresh.status,
      startAt: fresh.startAt,
      checkinDeadlineAt: fresh.checkinDeadlineAt,
      checkinEarlyMinutes: policy.fulfillment.checkinEarlyMinutes,
      now,
    });
  } catch (error) {
    return { ok: false, error: toServiceError(error) };
  }

  const updated = await tx.reservation.updateMany({
    where: { id: fresh.id, status: "CONFIRMED" },
    data: {
      status: evaluation.nextStatus,
      checkedInAt: evaluation.checkedInAt,
      updatedAt: now,
    },
  });
  if (updated.count === 0) {
    return {
      ok: false,
      error: new ServiceError(409, "CONCURRENT_MODIFICATION", "预约状态已被其他操作变更，请刷新重试"),
    };
  }

  return {
    ok: true,
    data: {
      reservation: toReservationListItemDto(
        { ...fresh, status: evaluation.nextStatus, checkedInAt: evaluation.checkedInAt },
        effectiveUser,
        now,
      ),
    },
  };
}

/**
 * 4. 管理员本场馆作用域 6 位核销码验码签到（BR-FUL-01）
 */
export async function adminCheckInByCode(input: {
  rawBody: unknown;
  now: Date;
}): Promise<CheckInMutationData> {
  const parsed = AdminCheckInRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "核销参数不合法",
      parsed.error.issues,
    );
  }

  const { venueId, checkinCode } = parsed.data;

  try {
    const outcome = await prisma.$transaction<TxOutcome<CheckInMutationData>>(
      async (tx) => {
        const matched = await tx.reservation.findFirst({
          where: {
            venueId,
            checkinCode,
            status: { in: ["CONFIRMED", "CHECKED_IN", "TEMP_LEAVE"] },
          },
          select: { id: true, userId: true },
        });
        if (!matched) {
          return {
            ok: false,
            error: new ServiceError(404, "NOT_FOUND", "本场馆未找到该有效核销码对应的待核销预约"),
          };
        }
        return performCheckInInTx(tx, matched.id, matched.userId, input.now);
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
 * 5. 演示模式本人自助核销签到（BR-FUL-02，受 ENABLE_DEMO_SWITCH=true 保护）
 */
export async function selfCheckInReservation(input: {
  reservationId: string;
  userId: string;
  now: Date;
  demoSwitchEnabled: boolean;
}): Promise<CheckInMutationData> {
  if (!input.demoSwitchEnabled) {
    throw new ServiceError(403, "FORBIDDEN", "当前未开启演示自助核销，请前往场馆前台出示核销码签到");
  }

  try {
    const outcome = await prisma.$transaction<TxOutcome<CheckInMutationData>>(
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
            error: new ServiceError(403, "FORBIDDEN", "仅允许核销本人的预约订单"),
          };
        }
        return performCheckInInTx(tx, target.id, target.userId, input.now);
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
 * 6. 限次暂离（CHECKED_IN -> TEMP_LEAVE，BR-FUL-03）
 */
export async function requestTempLeave(input: {
  reservationId: string;
  userId: string;
  now: Date;
}): Promise<CheckInMutationData> {
  try {
    const outcome = await prisma.$transaction<TxOutcome<CheckInMutationData>>(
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
            error: new ServiceError(403, "FORBIDDEN", "仅允许操作本人的预约订单"),
          };
        }

        const effectiveUser = await lockAndSweepUserInTx(tx, target.userId, input.now);
        const fresh = (await tx.reservation.findUnique({
          where: { id: target.id },
          select: RESERVATION_DETAIL_SELECT,
        })) as unknown as ReservationDetailRow | null;
        if (!fresh) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
        }

        let evalRes: ReturnType<typeof evaluateTempLeave>;
        try {
          const policy = parsePolicySnapshot(fresh.policySnapshot);
          evalRes = evaluateTempLeave({
            status: fresh.status,
            endAt: fresh.endAt,
            tempLeaveCount: fresh.tempLeaveCount,
            allowTempLeave: policy.fulfillment.allowTempLeave,
            maxTempLeaveCount: policy.fulfillment.maxTempLeaveCount,
            tempLeaveMaxMinutes: policy.fulfillment.tempLeaveMaxMinutes,
            now: input.now,
          });
        } catch (error) {
          return { ok: false, error: toServiceError(error) };
        }

        const updated = await tx.reservation.updateMany({
          where: { id: fresh.id, status: "CHECKED_IN" },
          data: {
            status: evalRes.nextStatus,
            tempLeaveCount: evalRes.nextTempLeaveCount,
            tempLeaveUntil: evalRes.tempLeaveUntil,
            updatedAt: input.now,
          },
        });
        if (updated.count === 0) {
          return {
            ok: false,
            error: new ServiceError(409, "CONCURRENT_MODIFICATION", "预约状态已变更，请刷新重试"),
          };
        }

        return {
          ok: true,
          data: {
            reservation: toReservationListItemDto(
              {
                ...fresh,
                status: evalRes.nextStatus,
                tempLeaveCount: evalRes.nextTempLeaveCount,
                tempLeaveUntil: evalRes.tempLeaveUntil,
              },
              effectiveUser,
              input.now,
            ),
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
 * 7. 暂离归来恢复签到（TEMP_LEAVE -> CHECKED_IN，BR-FUL-03）
 */
export async function resumeFromTempLeave(input: {
  reservationId: string;
  userId: string;
  now: Date;
}): Promise<CheckInMutationData> {
  try {
    const outcome = await prisma.$transaction<TxOutcome<CheckInMutationData>>(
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
            error: new ServiceError(403, "FORBIDDEN", "仅允许操作本人的预约订单"),
          };
        }

        const effectiveUser = await lockAndSweepUserInTx(tx, target.userId, input.now);
        const fresh = (await tx.reservation.findUnique({
          where: { id: target.id },
          select: RESERVATION_DETAIL_SELECT,
        })) as unknown as ReservationDetailRow | null;
        if (!fresh) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
        }

        let evalRes: ReturnType<typeof evaluateResumeFromTempLeave>;
        try {
          evalRes = evaluateResumeFromTempLeave({
            status: fresh.status,
            endAt: fresh.endAt,
            tempLeaveUntil: fresh.tempLeaveUntil,
            now: input.now,
          });
        } catch (error) {
          return { ok: false, error: toServiceError(error) };
        }

        const updated = await tx.reservation.updateMany({
          where: { id: fresh.id, status: "TEMP_LEAVE" },
          data: {
            status: evalRes.nextStatus,
            tempLeaveUntil: null,
            updatedAt: input.now,
          },
        });
        if (updated.count === 0) {
          return {
            ok: false,
            error: new ServiceError(409, "CONCURRENT_MODIFICATION", "预约状态已变更，请刷新重试"),
          };
        }

        return {
          ok: true,
          data: {
            reservation: toReservationListItemDto(
              { ...fresh, status: evalRes.nextStatus, tempLeaveUntil: null },
              effectiveUser,
              input.now,
            ),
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
 * 8. 主动提前签退（释放 slotStartAt > now 的未开始槽位、保留 quotaCost 不退、达标限额回血，BR-FUL-04）
 */
export async function earlyCheckoutReservation(input: {
  reservationId: string;
  userId: string;
  now: Date;
}): Promise<CheckoutMutationData> {
  try {
    const outcome = await prisma.$transaction<TxOutcome<CheckoutMutationData>>(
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
            error: new ServiceError(403, "FORBIDDEN", "仅允许签退本人的预约订单"),
          };
        }

        const effectiveUser = await lockAndSweepUserInTx(tx, target.userId, input.now);
        const fresh = (await tx.reservation.findUnique({
          where: { id: target.id },
          select: RESERVATION_DETAIL_SELECT,
        })) as unknown as ReservationDetailRow | null;
        if (!fresh) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
        }

        let policy: VenuePolicy;
        let checkoutEval: ReturnType<typeof evaluateEarlyCheckout>;
        try {
          policy = parsePolicySnapshot(fresh.policySnapshot);
          checkoutEval = evaluateEarlyCheckout({
            status: fresh.status,
            bookingDate: fresh.bookingDate,
            startSlot: fresh.startSlot,
            endSlot: fresh.endSlot,
            endAt: fresh.endAt,
            slotDurationMinutes: policy.slotDurationMinutes,
            now: input.now,
          });
        } catch (error) {
          return { ok: false, error: toServiceError(error) };
        }

        const updated = await tx.reservation.updateMany({
          where: { id: fresh.id, status: "CHECKED_IN" },
          data: {
            status: checkoutEval.nextStatus,
            completedAt: checkoutEval.completedAt,
            updatedAt: input.now,
          },
        });
        if (updated.count === 0) {
          return {
            ok: false,
            error: new ServiceError(409, "CONCURRENT_MODIFICATION", "预约状态已变更，请刷新重试"),
          };
        }

        // 仅释放未开始槽位（保留原 quotaCost 不退还以防长锁短用）
        if (checkoutEval.releasedSlots.length > 0) {
          await tx.slotOccupancy.deleteMany({
            where: {
              reservationId: fresh.id,
              slotIndex: { in: checkoutEval.releasedSlots },
            },
          });
          // [Day 5 Waitlist EventBus seam]: 同事务 SAVEPOINT 唤醒 WaitlistService 跨空槽交接
        }

        let rewardDelta = 0;
        let nextCreditScore = effectiveUser.creditScore;
        let rewardSkippedReason: RewardSkipReason | null = null;

        if (fresh.checkedInAt) {
          const todayRewarded = await queryTodayRewardedInTx(tx, fresh.userId, input.now);
          const rewardEval = evaluateCompletedReward({
            checkedInAt: fresh.checkedInAt,
            completedAt: checkoutEval.completedAt,
            currentScore: effectiveUser.creditScore,
            todayRewarded,
            policy,
          });
          await applyRewardInTx(tx, {
            userId: fresh.userId,
            reservationId: fresh.id,
            evaluation: rewardEval,
            now: input.now,
          });
          rewardDelta = rewardEval.delta;
          nextCreditScore = rewardEval.nextScore;
          rewardSkippedReason = rewardEval.skippedReason;
        }

        return {
          ok: true,
          data: {
            reservation: toReservationListItemDto(
              {
                ...fresh,
                status: checkoutEval.nextStatus,
                completedAt: checkoutEval.completedAt,
              },
              { creditScore: nextCreditScore, bannedUntil: effectiveUser.bannedUntil },
              input.now,
            ),
            releasedSlots: checkoutEval.releasedSlots,
            rewardDelta,
            nextCreditScore,
            rewardSkippedReason,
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
 * 9. CAS 整单取消（用户三段阶梯扣分 / 管理员 ADMIN_MAINTENANCE 0 扣分免责清退，BR-FUL-05 / BR-FUL-06）
 */
export async function cancelReservation(input: {
  reservationId: string;
  actorUserId: string;
  actorRole: UserRole;
  rawBody?: unknown;
  now: Date;
}): Promise<CancelMutationData> {
  const parsed = CancelReservationRequestSchema.safeParse(input.rawBody ?? {});
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "取消参数不合法",
      parsed.error.issues,
    );
  }

  const { reason, venueId: targetVenueId } = parsed.data;
  const isAdminMaintenance = reason === "ADMIN_MAINTENANCE";

  if (isAdminMaintenance && input.actorRole !== "ADMIN") {
    throw new ServiceError(403, "FORBIDDEN", "仅管理员可执行故障维护免责退订");
  }

  try {
    const outcome = await prisma.$transaction<TxOutcome<CancelMutationData>>(
      async (tx) => {
        const target = await tx.reservation.findUnique({
          where: { id: input.reservationId },
          select: { id: true, userId: true, venueId: true },
        });
        if (!target) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
        }
        if (targetVenueId && target.venueId !== targetVenueId) {
          return {
            ok: false,
            error: new ServiceError(404, "NOT_FOUND", "目标场馆不存在该预约记录"),
          };
        }
        if (!isAdminMaintenance && target.userId !== input.actorUserId) {
          return {
            ok: false,
            error: new ServiceError(403, "FORBIDDEN", "仅允许取消本人的预约订单"),
          };
        }

        // 永远锁定订单归属人 User 行，先执行前置懒清扫（防止逾期单假取消逃避爽约重罚；若拒单则返回 ok:false 确保懒清扫持久化不回滚）
        const effectiveUser = await lockAndSweepUserInTx(tx, target.userId, input.now);

        const fresh = (await tx.reservation.findUnique({
          where: { id: target.id },
          select: RESERVATION_DETAIL_SELECT,
        })) as unknown as ReservationDetailRow | null;
        if (!fresh) {
          return { ok: false, error: new ServiceError(404, "NOT_FOUND", "预约记录不存在") };
        }

        let penaltyEval: ReturnType<typeof evaluateCancelPenalty>;
        try {
          const policy = parsePolicySnapshot(fresh.policySnapshot);
          penaltyEval = evaluateCancelPenalty({
            reservationStatus: fresh.status,
            cancelSource: isAdminMaintenance ? "ADMIN_MAINTENANCE" : "USER",
            startAt: fresh.startAt,
            now: input.now,
            currentScore: effectiveUser.creditScore,
            existingBannedUntil: effectiveUser.bannedUntil,
            policy,
          });
        } catch (error) {
          return { ok: false, error: toServiceError(error) };
        }

        const updated = await tx.reservation.updateMany({
          where: { id: fresh.id, status: fresh.status },
          data: {
            status: "CANCELLED",
            cancelledAt: input.now,
            cancelReason: reason,
            updatedAt: input.now,
          },
        });
        if (updated.count === 0) {
          return {
            ok: false,
            error: new ServiceError(409, "CONCURRENT_MODIFICATION", "预约状态已变更，请刷新重试"),
          };
        }

        // 释放该订单全部 SlotOccupancy（CANCELLED 不在 6 状态集，配额自动全额退还）
        await tx.slotOccupancy.deleteMany({
          where: { reservationId: fresh.id },
        });
        // [Day 5 Waitlist EventBus seam]: 同事务 SAVEPOINT 唤醒 WaitlistService 跨空槽交接

        await applyPenaltyInTx(tx, {
          userId: fresh.userId,
          reservationId: fresh.id,
          evaluation: penaltyEval,
          now: input.now,
        });

        return {
          ok: true,
          data: {
            reservation: toReservationListItemDto(
              {
                ...fresh,
                status: "CANCELLED",
                cancelledAt: input.now,
                cancelReason: reason,
              },
              {
                creditScore: penaltyEval.nextScore,
                bannedUntil: penaltyEval.nextBannedUntil,
              },
              input.now,
            ),
            cancelTier: penaltyEval.tier,
            penaltyDelta: penaltyEval.delta,
            nextCreditScore: penaltyEval.nextScore,
            isBanTriggeredOrExtended: penaltyEval.isBanTriggeredOrExtended,
            bannedUntil: penaltyEval.nextBannedUntil
              ? penaltyEval.nextBannedUntil.toISOString()
              : null,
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
