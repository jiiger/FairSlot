import type { Prisma } from "@prisma/client";
import type { SlotReleasedEvent } from "@/domain/events";
import {
  evaluateCompletedReward,
  evaluateNoShowPenalty,
} from "@/domain/penalty/penaltyStrategy";
import { evaluateTempLeaveTimeout } from "@/domain/state-machine/reservationStateMachine";
import { VenuePolicySchema, type SweepSummaryDto } from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import {
  applyCooldownRecoveryInTx,
  applyPenaltyInTx,
  applyRewardInTx,
  queryTodayRewardedInTx,
} from "./creditMutation";
import {
  RESERVATION_TX_OPTIONS,
  type LockedUserRow,
} from "./reservationHelpers";
import { dispatchSlotReleasedInTx } from "./waitlistService";

export interface SweepExpiredEntitiesInput {
  now: Date;
  venueId?: string;
  resourceId?: string;
  bookingDate?: string;
  userId?: string;
  limit?: number;
}

const DEFAULT_SWEEP_BATCH_LIMIT = 50;

function buildReservationScopeWhere(input: SweepExpiredEntitiesInput): Prisma.ReservationWhereInput {
  return {
    ...(input.venueId ? { venueId: input.venueId } : {}),
    ...(input.resourceId ? { resourceId: input.resourceId } : {}),
    ...(input.bookingDate ? { bookingDate: input.bookingDate } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
  };
}

function buildWaitlistScopeWhere(input: SweepExpiredEntitiesInput): Prisma.WaitlistEntryWhereInput {
  return {
    ...(input.resourceId ? { resourceId: input.resourceId } : {}),
    ...(input.bookingDate ? { bookingDate: input.bookingDate } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.venueId && !input.resourceId ? { resource: { venueId: input.venueId } } : {}),
  };
}

async function lockUserForSweepInTx(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<LockedUserRow | null> {
  const rows = await tx.$queryRaw<LockedUserRow[]>`
    SELECT "id", "creditScore", "bannedUntil"
    FROM "User"
    WHERE "id" = ${userId}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

/**
 * 全局或按作用域（场馆/资源单日/单用户）的 CAS 幂等清扫引擎（BR-SWEEP-01 ~ BR-SWEEP-03）：
 * - 每条待结算预约在独立短事务内遵循「User FOR UPDATE -> 冷却解封 -> CAS 状态更新 -> 奖惩流水/释槽 -> SAVEPOINT 候补递补」固定锁序；
 * - 即使多入口懒清扫与 /api/cron/sweep 并发撞车，CAS count===0 保证零重复扣分、零重复回血、零重复释槽。
 */
export async function sweepExpiredEntities(
  input: SweepExpiredEntitiesInput,
): Promise<SweepSummaryDto> {
  const limit = Math.max(1, Math.min(200, input.limit ?? DEFAULT_SWEEP_BATCH_LIMIT));
  const resScope = buildReservationScopeWhere(input);
  const wlScope = buildWaitlistScopeWhere(input);

  const summary: SweepSummaryDto = {
    serverNow: input.now.toISOString(),
    cooldownRecoveredUsers: 0,
    expiredHoldings: 0,
    completedCheckIns: 0,
    completedTempLeaves: 0,
    noShowTempLeaves: 0,
    noShowConfirmed: 0,
    expiredWaitlists: 0,
    waitlistOffersCreated: 0,
  };

  // 1. 清扫过期 HOLDING（0 扣分、关联 WaitlistEntry 置 EXPIRED、释槽并顺延下一位候补）
  const expiredHoldings = await prisma.reservation.findMany({
    where: {
      ...resScope,
      status: "HOLDING",
      holdExpiresAt: { lte: input.now },
    },
    orderBy: [{ holdExpiresAt: "asc" }],
    take: limit,
    select: {
      id: true,
      userId: true,
      venueId: true,
      resourceId: true,
      bookingDate: true,
      startSlot: true,
      endSlot: true,
      waitlistEntryId: true,
    },
  });

  for (const item of expiredHoldings) {
    await prisma.$transaction(async (tx) => {
      const lockedUser = await lockUserForSweepInTx(tx, item.userId);
      if (lockedUser) {
        const rec = await applyCooldownRecoveryInTx(tx, lockedUser, input.now);
        if (rec.recovered) {
          summary.cooldownRecoveredUsers += 1;
        }
      }

      const updated = await tx.reservation.updateMany({
        where: { id: item.id, status: "HOLDING" },
        data: { status: "EXPIRED", updatedAt: input.now },
      });
      if (updated.count === 0) {
        return;
      }

      summary.expiredHoldings += 1;
      await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
      if (item.waitlistEntryId) {
        await tx.waitlistEntry.updateMany({
          where: { id: item.waitlistEntryId, status: "OFFERED" },
          data: { status: "EXPIRED" },
        });
      }

      const event: SlotReleasedEvent = {
        type: "SLOT_RELEASED",
        venueId: item.venueId,
        resourceId: item.resourceId,
        bookingDate: item.bookingDate,
        releasedStartSlot: item.startSlot,
        releasedEndSlot: item.endSlot,
        occurredAt: input.now,
      };
      const dispatched = await dispatchSlotReleasedInTx(tx, event);
      summary.waitlistOffersCreated += dispatched.offersCreated;
    }, RESERVATION_TX_OPTIONS);
  }

  // 2. 自然完工到期 CHECKED_IN（CAS 成功才按在场时长与单日 4 分上限回血）
  const endedCheckIns = await prisma.reservation.findMany({
    where: {
      ...resScope,
      status: "CHECKED_IN",
      endAt: { lte: input.now },
    },
    orderBy: [{ endAt: "asc" }],
    take: limit,
    select: {
      id: true,
      userId: true,
      checkedInAt: true,
      endAt: true,
      policySnapshot: true,
    },
  });

  for (const item of endedCheckIns) {
    await prisma.$transaction(async (tx) => {
      const lockedUser = await lockUserForSweepInTx(tx, item.userId);
      if (!lockedUser) {
        return;
      }
      const recovered = await applyCooldownRecoveryInTx(tx, lockedUser, input.now);
      if (recovered.recovered) {
        summary.cooldownRecoveredUsers += 1;
      }

      const updated = await tx.reservation.updateMany({
        where: { id: item.id, status: "CHECKED_IN" },
        data: {
          status: "COMPLETED",
          completedAt: item.endAt,
          updatedAt: input.now,
        },
      });
      if (updated.count === 0) {
        return;
      }

      summary.completedCheckIns += 1;
      if (item.checkedInAt) {
        const parsedPolicy = VenuePolicySchema.safeParse(item.policySnapshot);
        if (parsedPolicy.success) {
          const todayRewarded = await queryTodayRewardedInTx(tx, item.userId, input.now);
          const rewardEval = evaluateCompletedReward({
            checkedInAt: item.checkedInAt,
            completedAt: item.endAt,
            currentScore: recovered.creditScore,
            todayRewarded,
            policy: parsedPolicy.data,
          });
          await applyRewardInTx(tx, {
            userId: item.userId,
            reservationId: item.id,
            evaluation: rewardEval,
            now: input.now,
          });
        }
      }
    }, RESERVATION_TX_OPTIONS);
  }

  // 3. 结算到期 TEMP_LEAVE（触达 endAt 转 COMPLETED 免误判爽约；中途超时转 NO_SHOW 扣分释槽触发候补）
  const expiredTempLeaves = await prisma.reservation.findMany({
    where: {
      ...resScope,
      status: "TEMP_LEAVE",
      tempLeaveUntil: { lte: input.now },
    },
    orderBy: [{ tempLeaveUntil: "asc" }],
    take: limit,
    select: {
      id: true,
      userId: true,
      venueId: true,
      resourceId: true,
      bookingDate: true,
      startSlot: true,
      endSlot: true,
      checkedInAt: true,
      endAt: true,
      tempLeaveUntil: true,
      policySnapshot: true,
    },
  });

  for (const item of expiredTempLeaves) {
    await prisma.$transaction(async (tx) => {
      const lockedUser = await lockUserForSweepInTx(tx, item.userId);
      if (!lockedUser) {
        return;
      }
      const recovered = await applyCooldownRecoveryInTx(tx, lockedUser, input.now);
      if (recovered.recovered) {
        summary.cooldownRecoveredUsers += 1;
      }

      const decision = evaluateTempLeaveTimeout({
        status: "TEMP_LEAVE",
        endAt: item.endAt,
        tempLeaveUntil: item.tempLeaveUntil,
        now: input.now,
      });

      const updated = await tx.reservation.updateMany({
        where: { id: item.id, status: "TEMP_LEAVE" },
        data: {
          status: decision.nextStatus,
          completedAt: decision.completedAt,
          tempLeaveUntil: null,
          updatedAt: input.now,
        },
      });
      if (updated.count === 0) {
        return;
      }

      const parsedPolicy = VenuePolicySchema.safeParse(item.policySnapshot);

      if (decision.nextStatus === "NO_SHOW") {
        summary.noShowTempLeaves += 1;
        await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
        if (parsedPolicy.success) {
          const penaltyEval = evaluateNoShowPenalty({
            noShowType: "TEMP_LEAVE_TIMEOUT",
            currentScore: recovered.creditScore,
            existingBannedUntil: recovered.bannedUntil,
            policy: parsedPolicy.data,
            now: input.now,
          });
          await applyPenaltyInTx(tx, {
            userId: item.userId,
            reservationId: item.id,
            evaluation: penaltyEval,
            now: input.now,
          });
        }
        const dispatched = await dispatchSlotReleasedInTx(tx, {
          type: "SLOT_RELEASED",
          venueId: item.venueId,
          resourceId: item.resourceId,
          bookingDate: item.bookingDate,
          releasedStartSlot: item.startSlot,
          releasedEndSlot: item.endSlot,
          occurredAt: input.now,
        });
        summary.waitlistOffersCreated += dispatched.offersCreated;
      } else {
        summary.completedTempLeaves += 1;
        if (item.checkedInAt && decision.completedAt && parsedPolicy.success) {
          const todayRewarded = await queryTodayRewardedInTx(tx, item.userId, input.now);
          const rewardEval = evaluateCompletedReward({
            checkedInAt: item.checkedInAt,
            completedAt: decision.completedAt,
            currentScore: recovered.creditScore,
            todayRewarded,
            policy: parsedPolicy.data,
          });
          await applyRewardInTx(tx, {
            userId: item.userId,
            reservationId: item.id,
            evaluation: rewardEval,
            now: input.now,
          });
        }
      }
    }, RESERVATION_TX_OPTIONS);
  }

  // 4. 结算逾期未签到 CONFIRMED（转 NO_SHOW 扣分清退候补、释槽并触发候补递补）
  const overdueConfirmed = await prisma.reservation.findMany({
    where: {
      ...resScope,
      status: "CONFIRMED",
      checkinDeadlineAt: { lt: input.now },
    },
    orderBy: [{ checkinDeadlineAt: "asc" }],
    take: limit,
    select: {
      id: true,
      userId: true,
      venueId: true,
      resourceId: true,
      bookingDate: true,
      startSlot: true,
      endSlot: true,
      policySnapshot: true,
    },
  });

  for (const item of overdueConfirmed) {
    await prisma.$transaction(async (tx) => {
      const lockedUser = await lockUserForSweepInTx(tx, item.userId);
      if (!lockedUser) {
        return;
      }
      const recovered = await applyCooldownRecoveryInTx(tx, lockedUser, input.now);
      if (recovered.recovered) {
        summary.cooldownRecoveredUsers += 1;
      }

      const updated = await tx.reservation.updateMany({
        where: { id: item.id, status: "CONFIRMED" },
        data: {
          status: "NO_SHOW",
          updatedAt: input.now,
        },
      });
      if (updated.count === 0) {
        return;
      }

      summary.noShowConfirmed += 1;
      await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
      const parsedPolicy = VenuePolicySchema.safeParse(item.policySnapshot);
      if (parsedPolicy.success) {
        const penaltyEval = evaluateNoShowPenalty({
          noShowType: "CHECKIN_TIMEOUT",
          currentScore: recovered.creditScore,
          existingBannedUntil: recovered.bannedUntil,
          policy: parsedPolicy.data,
          now: input.now,
        });
        await applyPenaltyInTx(tx, {
          userId: item.userId,
          reservationId: item.id,
          evaluation: penaltyEval,
          now: input.now,
        });
      }

      const dispatched = await dispatchSlotReleasedInTx(tx, {
        type: "SLOT_RELEASED",
        venueId: item.venueId,
        resourceId: item.resourceId,
        bookingDate: item.bookingDate,
        releasedStartSlot: item.startSlot,
        releasedEndSlot: item.endSlot,
        occurredAt: input.now,
      });
      summary.waitlistOffersCreated += dispatched.offersCreated;
    }, RESERVATION_TX_OPTIONS);
  }

  // 5. 清理已过截止线的 WAITING 候补记录
  const expiredWaitlists = await prisma.waitlistEntry.updateMany({
    where: {
      ...wlScope,
      status: "WAITING",
      expiresAt: { lte: input.now },
    },
    data: {
      status: "EXPIRED",
    },
  });
  summary.expiredWaitlists = expiredWaitlists.count;

  // 6. 全局/单用户清扫时结算冷却期满解封恢复 60 分
  if (!input.venueId && !input.resourceId) {
    const expiredBans = await prisma.user.findMany({
      where: {
        ...(input.userId ? { id: input.userId } : {}),
        bannedUntil: { lte: input.now },
      },
      take: limit,
      select: { id: true },
    });

    for (const u of expiredBans) {
      await prisma.$transaction(async (tx) => {
        const lockedUser = await lockUserForSweepInTx(tx, u.id);
        if (!lockedUser) {
          return;
        }
        const rec = await applyCooldownRecoveryInTx(tx, lockedUser, input.now);
        if (rec.recovered) {
          summary.cooldownRecoveredUsers += 1;
        }
      }, RESERVATION_TX_OPTIONS);
    }
  }

  return summary;
}

/**
 * 资源单日维度懒清扫（供选座网格读时触发）
 */
export async function sweepResourceExpiredState(input: {
  resourceId: string;
  bookingDate: string;
  now: Date;
}): Promise<SweepSummaryDto> {
  return sweepExpiredEntities({
    resourceId: input.resourceId,
    bookingDate: input.bookingDate,
    now: input.now,
    limit: 30,
  });
}

/**
 * 场馆维度微批懒清扫（供管理员活跃预约与看板读时触发）
 */
export async function sweepVenueExpiredState(input: {
  venueId: string;
  now: Date;
  limit?: number;
}): Promise<SweepSummaryDto> {
  return sweepExpiredEntities({
    venueId: input.venueId,
    now: input.now,
    limit: input.limit ?? 30,
  });
}
