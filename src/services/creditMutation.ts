import type { Prisma } from "@prisma/client";
import {
  evaluateCooldownRecovery,
  type PenaltyEvaluationResult,
  type RewardEvaluationResult,
} from "@/domain/penalty/penaltyStrategy";
import { formatShanghaiDate, shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";

export interface TxCreditUserState {
  id: string;
  creditScore: number;
  bannedUntil: Date | null;
}

/**
 * 在 User FOR UPDATE 行锁事务内执行冷却期满解封与保底恢复 60 分
 */
export async function applyCooldownRecoveryInTx(
  tx: Prisma.TransactionClient,
  user: TxCreditUserState,
  now: Date,
): Promise<{ creditScore: number; bannedUntil: Date | null; recovered: boolean }> {
  const recovery = evaluateCooldownRecovery({
    currentScore: user.creditScore,
    bannedUntil: user.bannedUntil,
    now,
  });

  if (!recovery.recovered) {
    return {
      creditScore: user.creditScore,
      bannedUntil: user.bannedUntil,
      recovered: false,
    };
  }

  await tx.user.update({
    where: { id: user.id },
    data: {
      bannedUntil: null,
      creditScore: recovery.nextScore,
    },
  });

  if (recovery.shouldWriteLedger) {
    await tx.creditLedger.create({
      data: {
        userId: user.id,
        reservationId: null,
        delta: recovery.delta,
        balanceAfter: recovery.nextScore,
        reason: recovery.ledgerReason,
        createdAt: now,
      },
    });
  }

  return {
    creditScore: recovery.nextScore,
    bannedUntil: null,
    recovered: true,
  };
}

/**
 * 在 User FOR UPDATE 行锁事务内落库违约扣分、封禁顺延、信用流水及清退 WAITING 候补单
 */
export async function applyPenaltyInTx(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    reservationId: string;
    evaluation: PenaltyEvaluationResult;
    now: Date;
  },
): Promise<void> {
  const { userId, reservationId, evaluation, now } = input;

  if (evaluation.delta !== 0 || evaluation.isBanTriggeredOrExtended) {
    await tx.user.update({
      where: { id: userId },
      data: {
        creditScore: evaluation.nextScore,
        bannedUntil: evaluation.nextBannedUntil,
      },
    });
  }

  if (evaluation.shouldWriteLedger) {
    await tx.creditLedger.create({
      data: {
        userId,
        reservationId,
        delta: evaluation.delta,
        balanceAfter: evaluation.nextScore,
        reason: evaluation.ledgerReason,
        createdAt: now,
      },
    });
  }

  if (evaluation.shouldCancelWaitingWaitlists) {
    await tx.waitlistEntry.updateMany({
      where: {
        userId,
        status: "WAITING",
      },
      data: {
        status: "CANCELLED",
      },
    });
  }
}

/**
 * 查询用户在当前北京自然日 [00:00, 24:00) 全平台已累计的履约回血总分（用于 dailyRewardCap=4 限额）
 */
export async function queryTodayRewardedInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  now: Date,
): Promise<number> {
  const today = formatShanghaiDate(now);
  const dayStartUtc = shanghaiDateMinuteToUtcDate(today, 0);
  const dayEndUtc = shanghaiDateMinuteToUtcDate(today, 1440);

  const agg = await tx.creditLedger.aggregate({
    _sum: { delta: true },
    where: {
      userId,
      reason: "COMPLETED_REWARD",
      createdAt: {
        gte: dayStartUtc,
        lt: dayEndUtc,
      },
    },
  });

  return Math.max(0, agg._sum.delta ?? 0);
}

/**
 * 在 User FOR UPDATE 行锁事务内落库达标履约回血与信用流水
 */
export async function applyRewardInTx(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    reservationId: string;
    evaluation: RewardEvaluationResult;
    now: Date;
  },
): Promise<void> {
  const { userId, reservationId, evaluation, now } = input;
  if (!evaluation.shouldWriteLedger) {
    return;
  }

  await tx.user.update({
    where: { id: userId },
    data: {
      creditScore: evaluation.nextScore,
    },
  });

  await tx.creditLedger.create({
    data: {
      userId,
      reservationId,
      delta: evaluation.delta,
      balanceAfter: evaluation.nextScore,
      reason: evaluation.ledgerReason,
      createdAt: now,
    },
  });
}
