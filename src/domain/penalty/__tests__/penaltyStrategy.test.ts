import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import {
  applyCreditPenalty,
  CANCEL_2H_MS,
  CANCEL_OVER_24H_MS,
  COOLDOWN_MS,
  evaluateCancelPenalty,
  evaluateCompletedReward,
  evaluateCooldownRecovery,
  evaluateNoShowPenalty,
} from "@/domain/penalty/penaltyStrategy";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import type { VenuePolicy } from "@/lib/contracts";

function createTestPolicy(overrides?: Partial<VenuePolicy>): VenuePolicy {
  return {
    timezone: "Asia/Shanghai",
    slotDurationMinutes: 60,
    openStartMinute: 480,
    openEndMinute: 1320,
    maxAdvanceDays: 7,
    minPickupRemainingMinutes: 15,
    quota: {
      mode: "WEIGHTED_QUOTA",
      weeklyPointLimit: 10,
      maxActiveReservations: 3,
      defaultWeight: 1,
    },
    fulfillment: {
      checkinEarlyMinutes: 15,
      checkinGraceMinutes: 15,
      allowTempLeave: true,
      tempLeaveMaxMinutes: 30,
      maxTempLeaveCount: 2,
      minRewardFulfillMinutes: 15,
      waitlistHoldMinutes: 10,
      waitlistCutoffMinutes: 30,
    },
    credit: {
      minScoreToBook: 60,
      completedReward: 2,
      cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
      noShowPenalty: 30,
      tempLeaveTimeoutPenalty: 20,
    },
    ...overrides,
  };
}

function expectDomainError(fn: () => unknown, code: DomainError["code"]): DomainError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(code);
    return error as DomainError;
  }
  throw new Error(`Expected DomainError(${code}) but no error was thrown`);
}

describe("PenaltyStrategy 白盒测试（BR-PEN-01 ~ BR-PEN-07）", () => {
  const policy = createTestPolicy();

  describe("evaluateCancelPenalty（BR-PEN-01 / BR-PEN-02 三段阶梯与免责 0 扣分）", () => {
    const startAt = shanghaiDateMinuteToUtcDate("2026-12-18", 1080); // 18:00

    it("AC-PEN-01: 精准验证 24h+1ms / 24h / 2h / 2h-1ms / 开场后五点临界阶梯", () => {
      const over24h = evaluateCancelPenalty({
        reservationStatus: "CONFIRMED",
        cancelSource: "USER",
        startAt,
        now: new Date(startAt.getTime() - CANCEL_OVER_24H_MS - 1),
        currentScore: 100,
        existingBannedUntil: null,
        policy,
      });
      expect(over24h.tier).toBe("OVER_24H");
      expect(over24h.penalty).toBe(0);
      expect(over24h.delta).toBe(0);
      expect(over24h.shouldWriteLedger).toBe(false);

      const exact24h = evaluateCancelPenalty({
        reservationStatus: "CONFIRMED",
        cancelSource: "USER",
        startAt,
        now: new Date(startAt.getTime() - CANCEL_OVER_24H_MS),
        currentScore: 100,
        existingBannedUntil: null,
        policy,
      });
      expect(exact24h.tier).toBe("BETWEEN_2H_AND_24H");
      expect(exact24h.penalty).toBe(5);
      expect(exact24h.delta).toBe(-5);
      expect(exact24h.nextScore).toBe(95);
      expect(exact24h.shouldWriteLedger).toBe(true);

      const exact2h = evaluateCancelPenalty({
        reservationStatus: "CONFIRMED",
        cancelSource: "USER",
        startAt,
        now: new Date(startAt.getTime() - CANCEL_2H_MS),
        currentScore: 95,
        existingBannedUntil: null,
        policy,
      });
      expect(exact2h.tier).toBe("BETWEEN_2H_AND_24H");
      expect(exact2h.penalty).toBe(5);

      const under2h = evaluateCancelPenalty({
        reservationStatus: "CONFIRMED",
        cancelSource: "USER",
        startAt,
        now: new Date(startAt.getTime() - CANCEL_2H_MS + 1),
        currentScore: 90,
        existingBannedUntil: null,
        policy,
      });
      expect(under2h.tier).toBe("UNDER_2H");
      expect(under2h.penalty).toBe(15);
      expect(under2h.nextScore).toBe(75);

      const postStart = evaluateCancelPenalty({
        reservationStatus: "CONFIRMED",
        cancelSource: "USER",
        startAt,
        now: new Date(startAt.getTime() + 60_000),
        currentScore: 75,
        existingBannedUntil: null,
        policy,
      });
      expect(postStart.tier).toBe("UNDER_2H");
      expect(postStart.penalty).toBe(15);
      expect(postStart.nextScore).toBe(60);
    });

    it("AC-PEN-02: HOLDING 主动放弃与 ADMIN_MAINTENANCE 一律免责 0 扣分且绝不顺延封禁", () => {
      const now = new Date(startAt.getTime() - 60_000);
      const existingBan = new Date(now.getTime() + 3 * 86_400_000);

      const holdingCancel = evaluateCancelPenalty({
        reservationStatus: "HOLDING",
        cancelSource: "USER",
        startAt,
        now,
        currentScore: 55,
        existingBannedUntil: existingBan,
        policy,
      });
      expect(holdingCancel.tier).toBe("EXEMPT");
      expect(holdingCancel.penalty).toBe(0);
      expect(holdingCancel.nextScore).toBe(55);
      expect(holdingCancel.nextBannedUntil?.getTime()).toBe(existingBan.getTime());
      expect(holdingCancel.isBanTriggeredOrExtended).toBe(false);
      expect(holdingCancel.shouldCancelWaitingWaitlists).toBe(false);
      expect(holdingCancel.shouldWriteLedger).toBe(false);

      const adminCancel = evaluateCancelPenalty({
        reservationStatus: "CONFIRMED",
        cancelSource: "ADMIN_MAINTENANCE",
        startAt,
        now,
        currentScore: 55,
        existingBannedUntil: existingBan,
        policy,
      });
      expect(adminCancel.tier).toBe("EXEMPT");
      expect(adminCancel.penalty).toBe(0);
      expect(adminCancel.nextBannedUntil?.getTime()).toBe(existingBan.getTime());
      expect(adminCancel.isBanTriggeredOrExtended).toBe(false);
    });

    it("非 HOLDING/CONFIRMED 状态调用取消评估抛出 STATE_TRANSITION_INVALID", () => {
      expectDomainError(
        () =>
          evaluateCancelPenalty({
            reservationStatus: "CHECKED_IN",
            cancelSource: "USER",
            startAt,
            now: startAt,
            currentScore: 90,
            existingBannedUntil: null,
            policy,
          }),
        "STATE_TRANSITION_INVALID",
      );
    });
  });

  describe("evaluateNoShowPenalty & applyCreditPenalty（BR-PEN-03 / BR-PEN-04 0分截断与封禁顺延）", () => {
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 900); // 15:00

    it("AC-PEN-03: 扣后 60 分不封禁、扣后 59 分立即封禁 7 天；低分扣分截断至 0", () => {
      // 70 - 10 = 60 -> 不封禁
      const atThreshold = applyCreditPenalty({
        currentScore: 70,
        existingBannedUntil: null,
        penalty: 10,
        reason: "CANCEL_PENALTY",
        now,
      });
      expect(atThreshold.nextScore).toBe(60);
      expect(atThreshold.isBanTriggeredOrExtended).toBe(false);
      expect(atThreshold.shouldCancelWaitingWaitlists).toBe(false);
      expect(atThreshold.nextBannedUntil).toBeNull();

      // 70 - 11 = 59 -> 触发 7 天封禁 + 清退候补
      const belowThreshold = applyCreditPenalty({
        currentScore: 70,
        existingBannedUntil: null,
        penalty: 11,
        reason: "CANCEL_PENALTY",
        now,
      });
      expect(belowThreshold.nextScore).toBe(59);
      expect(belowThreshold.isBanTriggeredOrExtended).toBe(true);
      expect(belowThreshold.shouldCancelWaitingWaitlists).toBe(true);
      expect(belowThreshold.nextBannedUntil?.getTime()).toBe(now.getTime() + COOLDOWN_MS);

      // 爽约：15 - 30 截断至 0（delta = -15）
      const clampedZero = evaluateNoShowPenalty({
        noShowType: "CHECKIN_TIMEOUT",
        currentScore: 15,
        existingBannedUntil: null,
        policy,
        now,
      });
      expect(clampedZero.nextScore).toBe(0);
      expect(clampedZero.delta).toBe(-15);
      expect(clampedZero.ledgerReason).toBe("NO_SHOW_PENALTY");
      expect(clampedZero.shouldWriteLedger).toBe(true);
      expect(clampedZero.isBanTriggeredOrExtended).toBe(true);
    });

    it("AC-PEN-04: 封禁期内再次违约按 max(existingBannedUntil, now) + 7d 顺延；0 分再违约仍顺延封禁", () => {
      const existingFutureBan = new Date(now.getTime() + 3 * 86_400_000);

      const extended = evaluateNoShowPenalty({
        noShowType: "TEMP_LEAVE_TIMEOUT",
        currentScore: 40,
        existingBannedUntil: existingFutureBan,
        policy,
        now,
      });
      expect(extended.nextScore).toBe(20);
      expect(extended.delta).toBe(-20);
      expect(extended.ledgerReason).toBe("TEMP_LEAVE_TIMEOUT_PENALTY");
      expect(extended.nextBannedUntil?.getTime()).toBe(existingFutureBan.getTime() + COOLDOWN_MS);
      expect(extended.shouldCancelWaitingWaitlists).toBe(true);

      // 已有过期的旧 bannedUntil 且当前 0 分再次违约 -> 从 now 起顺延 7d，delta=0 不写无意义 0 分流水
      const pastBan = new Date(now.getTime() - 86_400_000);
      const zeroScoreAgain = applyCreditPenalty({
        currentScore: 0,
        existingBannedUntil: pastBan,
        penalty: 20,
        reason: "NO_SHOW_PENALTY",
        now,
      });
      expect(zeroScoreAgain.nextScore).toBe(0);
      expect(zeroScoreAgain.delta).toBe(0);
      expect(zeroScoreAgain.shouldWriteLedger).toBe(false);
      expect(zeroScoreAgain.isBanTriggeredOrExtended).toBe(true);
      expect(zeroScoreAgain.nextBannedUntil?.getTime()).toBe(now.getTime() + COOLDOWN_MS);
    });
  });

  describe("evaluateCompletedReward（BR-PEN-05 最低时长与单日 4 分 / 满分 100 双封顶）", () => {
    const checkedInAt = shanghaiDateMinuteToUtcDate("2026-12-16", 840); // 14:00

    it("AC-PEN-05 & AC-PEN-06: 覆盖时长临界、单日第 3 单防刷封顶、99->100 截断与策略 0 回血", () => {
      // 策略回血配置为 0
      const zeroPolicy = createTestPolicy({
        credit: { ...policy.credit, completedReward: 0 },
      });
      const zeroRes = evaluateCompletedReward({
        checkedInAt,
        completedAt: shanghaiDateMinuteToUtcDate("2026-12-16", 900),
        currentScore: 80,
        todayRewarded: 0,
        policy: zeroPolicy,
      });
      expect(zeroRes.delta).toBe(0);
      expect(zeroRes.skippedReason).toBe("ZERO_POLICY_REWARD");

      // 在场 14m59.999s < 15m -> 未达时长
      const underMin = evaluateCompletedReward({
        checkedInAt,
        completedAt: new Date(checkedInAt.getTime() + 15 * 60_000 - 1),
        currentScore: 90,
        todayRewarded: 0,
        policy,
      });
      expect(underMin.delta).toBe(0);
      expect(underMin.skippedReason).toBe("UNDER_MIN_FULFILL_DURATION");

      // 刚好 15m 达标，当日第 1 单 +2
      const firstReward = evaluateCompletedReward({
        checkedInAt,
        completedAt: new Date(checkedInAt.getTime() + 15 * 60_000),
        currentScore: 90,
        todayRewarded: 0,
        policy,
      });
      expect(firstReward.delta).toBe(2);
      expect(firstReward.nextScore).toBe(92);
      expect(firstReward.shouldWriteLedger).toBe(true);
      expect(firstReward.skippedReason).toBeNull();

      // 当日已回血 4 分（第 3 单拆单防刷）-> DAILY_CAP_REACHED
      const cappedDaily = evaluateCompletedReward({
        checkedInAt,
        completedAt: shanghaiDateMinuteToUtcDate("2026-12-16", 900),
        currentScore: 94,
        todayRewarded: 4,
        policy,
      });
      expect(cappedDaily.delta).toBe(0);
      expect(cappedDaily.skippedReason).toBe("DAILY_CAP_REACHED");

      // 当前已满分 100 -> MAX_SCORE_REACHED
      const alreadyFull = evaluateCompletedReward({
        checkedInAt,
        completedAt: shanghaiDateMinuteToUtcDate("2026-12-16", 900),
        currentScore: 100,
        todayRewarded: 0,
        policy,
      });
      expect(alreadyFull.delta).toBe(0);
      expect(alreadyFull.skippedReason).toBe("MAX_SCORE_REACHED");

      // 当前 99 分，本单 +2 被截断为 +1 -> 100
      const clampedMax = evaluateCompletedReward({
        checkedInAt,
        completedAt: shanghaiDateMinuteToUtcDate("2026-12-16", 900),
        currentScore: 99,
        todayRewarded: 0,
        policy,
      });
      expect(clampedMax.delta).toBe(1);
      expect(clampedMax.nextScore).toBe(100);
      expect(clampedMax.shouldWriteLedger).toBe(true);
    });
  });

  describe("evaluateCooldownRecovery（BR-PEN-06 冷却期满保底恢复 60 分）", () => {
    const banTime = shanghaiDateMinuteToUtcDate("2026-12-23", 600);

    it("AC-PEN-07: 未封禁或差 1ms 未届满不恢复；届满恢复至 60 分；原分已 >=60 仅解封不写 0 分流水", () => {
      const notBanned = evaluateCooldownRecovery({
        currentScore: 80,
        bannedUntil: null,
        now: banTime,
      });
      expect(notBanned.recovered).toBe(false);
      expect(notBanned.nextBannedUntil).toBeNull();

      const oneMsBefore = evaluateCooldownRecovery({
        currentScore: 42,
        bannedUntil: banTime,
        now: new Date(banTime.getTime() - 1),
      });
      expect(oneMsBefore.recovered).toBe(false);
      expect(oneMsBefore.nextScore).toBe(42);
      expect(oneMsBefore.nextBannedUntil?.getTime()).toBe(banTime.getTime());

      const exactRecovery = evaluateCooldownRecovery({
        currentScore: 42,
        bannedUntil: banTime,
        now: banTime,
      });
      expect(exactRecovery.recovered).toBe(true);
      expect(exactRecovery.nextScore).toBe(60);
      expect(exactRecovery.delta).toBe(18);
      expect(exactRecovery.nextBannedUntil).toBeNull();
      expect(exactRecovery.shouldWriteLedger).toBe(true);
      expect(exactRecovery.ledgerReason).toBe("COOLDOWN_RECOVERY");

      const alreadyAbove60 = evaluateCooldownRecovery({
        currentScore: 65,
        bannedUntil: banTime,
        now: banTime,
      });
      expect(alreadyAbove60.recovered).toBe(true);
      expect(alreadyAbove60.nextScore).toBe(65);
      expect(alreadyAbove60.delta).toBe(0);
      expect(alreadyAbove60.shouldWriteLedger).toBe(false);
    });
  });

  describe("BR-PEN-07 非法入参防御校验", () => {
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 600);

    it("拦截越界信用分、负惩罚/负今日回血与 completedAt < checkedInAt", () => {
      expectDomainError(
        () =>
          applyCreditPenalty({
            currentScore: -1,
            existingBannedUntil: null,
            penalty: 10,
            reason: "NO_SHOW_PENALTY",
            now,
          }),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () =>
          applyCreditPenalty({
            currentScore: 101,
            existingBannedUntil: null,
            penalty: 10,
            reason: "NO_SHOW_PENALTY",
            now,
          }),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () =>
          applyCreditPenalty({
            currentScore: 80,
            existingBannedUntil: null,
            penalty: -5,
            reason: "NO_SHOW_PENALTY",
            now,
          }),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () =>
          applyCreditPenalty({
            currentScore: 80.5,
            existingBannedUntil: null,
            penalty: 5,
            reason: "NO_SHOW_PENALTY",
            now,
          }),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () =>
          applyCreditPenalty({
            currentScore: 80,
            existingBannedUntil: null,
            penalty: 1.5,
            reason: "NO_SHOW_PENALTY",
            now,
          }),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () =>
          evaluateCompletedReward({
            checkedInAt: now,
            completedAt: new Date(now.getTime() - 1),
            currentScore: 80,
            todayRewarded: 0,
            policy,
          }),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () =>
          evaluateCompletedReward({
            checkedInAt: now,
            completedAt: now,
            currentScore: 80,
            todayRewarded: -1,
            policy,
          }),
        "VALIDATION_ERROR",
      );
    });
  });
});
