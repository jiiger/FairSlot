import { DomainError } from "@/domain/errors";
import { assertValidDate, MS_PER_DAY, MS_PER_MINUTE } from "@/domain/time/shanghaiTime";
import {
  GLOBAL_CREDIT_BASELINE,
  type CancelPenaltyTier,
  type CreditLedgerReason,
  type ReservationStatus,
  type RewardSkipReason,
  type VenuePolicy,
} from "@/lib/contracts";

export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const CANCEL_OVER_24H_MS = 24 * MS_PER_HOUR;
export const CANCEL_2H_MS = 2 * MS_PER_HOUR;
export const COOLDOWN_MS = GLOBAL_CREDIT_BASELINE.cooldownDays * MS_PER_DAY;

export type PenaltyLedgerReason =
  | "CANCEL_PENALTY"
  | "NO_SHOW_PENALTY"
  | "TEMP_LEAVE_TIMEOUT_PENALTY";

export type CancelSource = "USER" | "ADMIN_MAINTENANCE";
export type NoShowPenaltyType = "CHECKIN_TIMEOUT" | "TEMP_LEAVE_TIMEOUT";

export interface ApplyPenaltyInput {
  currentScore: number;
  existingBannedUntil: Date | null;
  penalty: number;
  reason: PenaltyLedgerReason;
  now: Date;
}

export interface PenaltyEvaluationResult {
  penalty: number;
  delta: number;
  nextScore: number;
  nextBannedUntil: Date | null;
  isBanTriggeredOrExtended: boolean;
  shouldCancelWaitingWaitlists: boolean;
  shouldWriteLedger: boolean;
  ledgerReason: PenaltyLedgerReason;
}

export interface CancelPenaltyInput {
  reservationStatus: ReservationStatus;
  cancelSource: CancelSource;
  startAt: Date;
  now: Date;
  currentScore: number;
  existingBannedUntil: Date | null;
  policy: VenuePolicy;
}

export interface CancelPenaltyResult extends PenaltyEvaluationResult {
  tier: CancelPenaltyTier;
}

export interface NoShowPenaltyInput {
  noShowType: NoShowPenaltyType;
  currentScore: number;
  existingBannedUntil: Date | null;
  policy: VenuePolicy;
  now: Date;
}

export interface CompletedRewardInput {
  checkedInAt: Date;
  completedAt: Date;
  currentScore: number;
  todayRewarded: number;
  policy: VenuePolicy;
}

export interface RewardEvaluationResult {
  fulfilledMinutes: number;
  delta: number;
  nextScore: number;
  shouldWriteLedger: boolean;
  ledgerReason: Extract<CreditLedgerReason, "COMPLETED_REWARD">;
  skippedReason: RewardSkipReason | null;
}

export interface CooldownRecoveryInput {
  currentScore: number;
  bannedUntil: Date | null;
  now: Date;
}

export interface CooldownRecoveryResult {
  recovered: boolean;
  delta: number;
  nextScore: number;
  nextBannedUntil: Date | null;
  shouldWriteLedger: boolean;
  ledgerReason: Extract<CreditLedgerReason, "COOLDOWN_RECOVERY">;
}

function assertValidCreditScore(score: number, field = "currentScore"): void {
  if (
    !Number.isInteger(score) ||
    score < GLOBAL_CREDIT_BASELINE.minScore ||
    score > GLOBAL_CREDIT_BASELINE.maxScore
  ) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `信用分必须为 [${GLOBAL_CREDIT_BASELINE.minScore}, ${GLOBAL_CREDIT_BASELINE.maxScore}] 范围内的整数`,
      field,
    );
  }
}

function assertNonNegativeInteger(value: number, field: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new DomainError("VALIDATION_ERROR", `${field} 必须为非负整数`, field);
  }
}

function assertOptionalValidDate(date: Date | null, label: string): void {
  if (date !== null) {
    assertValidDate(date, label);
  }
}

/**
 * 1. 通用违约扣分、下限 0 截断、跌破 60 封禁 7 天与顺延引擎（BR-PEN-03 / BR-PEN-04）
 */
export function applyCreditPenalty(input: ApplyPenaltyInput): PenaltyEvaluationResult {
  assertValidCreditScore(input.currentScore);
  assertNonNegativeInteger(input.penalty, "penalty");
  assertValidDate(input.now, "now");
  assertOptionalValidDate(input.existingBannedUntil, "existingBannedUntil");

  const nextScore = Math.max(GLOBAL_CREDIT_BASELINE.minScore, input.currentScore - input.penalty);
  const delta = nextScore - input.currentScore;

  const shouldBan = input.penalty > 0 && nextScore < GLOBAL_CREDIT_BASELINE.banThreshold;
  if (!shouldBan) {
    return {
      penalty: input.penalty,
      delta,
      nextScore,
      nextBannedUntil: input.existingBannedUntil
        ? new Date(input.existingBannedUntil.getTime())
        : null,
      isBanTriggeredOrExtended: false,
      shouldCancelWaitingWaitlists: false,
      shouldWriteLedger: delta < 0,
      ledgerReason: input.reason,
    };
  }

  const nowMs = input.now.getTime();
  const anchorMs =
    input.existingBannedUntil !== null && input.existingBannedUntil.getTime() > nowMs
      ? input.existingBannedUntil.getTime()
      : nowMs;

  return {
    penalty: input.penalty,
    delta,
    nextScore,
    nextBannedUntil: new Date(anchorMs + COOLDOWN_MS),
    isBanTriggeredOrExtended: true,
    shouldCancelWaitingWaitlists: true,
    shouldWriteLedger: delta < 0,
    ledgerReason: input.reason,
  };
}

/**
 * 2. 三段取消阶梯扣分与免责 0 扣分判定（BR-PEN-01 / BR-PEN-02）
 */
export function evaluateCancelPenalty(input: CancelPenaltyInput): CancelPenaltyResult {
  if (input.reservationStatus !== "HOLDING" && input.reservationStatus !== "CONFIRMED") {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      `当前状态 ${input.reservationStatus} 不可执行取消扣分评估`,
      "reservationStatus",
    );
  }
  assertValidDate(input.startAt, "startAt");
  assertValidDate(input.now, "now");

  let tier: CancelPenaltyTier;
  let penalty: number;

  if (input.reservationStatus === "HOLDING" || input.cancelSource === "ADMIN_MAINTENANCE") {
    tier = "EXEMPT";
    penalty = 0;
  } else {
    const leadMs = input.startAt.getTime() - input.now.getTime();
    if (leadMs > CANCEL_OVER_24H_MS) {
      tier = "OVER_24H";
      penalty = input.policy.credit.cancelPenalty.over24h;
    } else if (leadMs >= CANCEL_2H_MS) {
      tier = "BETWEEN_2H_AND_24H";
      penalty = input.policy.credit.cancelPenalty.between2hAnd24h;
    } else {
      tier = "UNDER_2H";
      penalty = input.policy.credit.cancelPenalty.under2h;
    }
  }

  const evaluated = applyCreditPenalty({
    currentScore: input.currentScore,
    existingBannedUntil: input.existingBannedUntil,
    penalty,
    reason: "CANCEL_PENALTY",
    now: input.now,
  });

  return {
    ...evaluated,
    tier,
  };
}

/**
 * 3. 爽约（逾期未签到）与中途暂离超时扣分判定（BR-PEN-03）
 */
export function evaluateNoShowPenalty(input: NoShowPenaltyInput): PenaltyEvaluationResult {
  const isCheckinTimeout = input.noShowType === "CHECKIN_TIMEOUT";
  const penalty = isCheckinTimeout
    ? input.policy.credit.noShowPenalty
    : input.policy.credit.tempLeaveTimeoutPenalty;
  const reason: PenaltyLedgerReason = isCheckinTimeout
    ? "NO_SHOW_PENALTY"
    : "TEMP_LEAVE_TIMEOUT_PENALTY";

  return applyCreditPenalty({
    currentScore: input.currentScore,
    existingBannedUntil: input.existingBannedUntil,
    penalty,
    reason,
    now: input.now,
  });
}

/**
 * 4. 达标履约双封顶回血（单日上限 dailyRewardCap=4 + 满分 100，防拆单刷分，BR-PEN-05）
 */
export function evaluateCompletedReward(input: CompletedRewardInput): RewardEvaluationResult {
  assertValidDate(input.checkedInAt, "checkedInAt");
  assertValidDate(input.completedAt, "completedAt");
  assertValidCreditScore(input.currentScore);
  assertNonNegativeInteger(input.todayRewarded, "todayRewarded");

  const fulfilledMs = input.completedAt.getTime() - input.checkedInAt.getTime();
  if (fulfilledMs < 0) {
    throw new DomainError("VALIDATION_ERROR", "completedAt 不能早于 checkedInAt", "completedAt");
  }

  const fulfilledMinutes = Math.floor(fulfilledMs / MS_PER_MINUTE);
  const policyReward = input.policy.credit.completedReward;
  const minFulfillMs = input.policy.fulfillment.minRewardFulfillMinutes * MS_PER_MINUTE;

  const skippedResult = (skippedReason: RewardSkipReason): RewardEvaluationResult => ({
    fulfilledMinutes,
    delta: 0,
    nextScore: input.currentScore,
    shouldWriteLedger: false,
    ledgerReason: "COMPLETED_REWARD",
    skippedReason,
  });

  if (policyReward <= 0) {
    return skippedResult("ZERO_POLICY_REWARD");
  }
  if (fulfilledMs < minFulfillMs) {
    return skippedResult("UNDER_MIN_FULFILL_DURATION");
  }
  if (input.todayRewarded >= GLOBAL_CREDIT_BASELINE.dailyRewardCap) {
    return skippedResult("DAILY_CAP_REACHED");
  }
  if (input.currentScore >= GLOBAL_CREDIT_BASELINE.maxScore) {
    return skippedResult("MAX_SCORE_REACHED");
  }

  const dailyRemaining = GLOBAL_CREDIT_BASELINE.dailyRewardCap - input.todayRewarded;
  const scoreRoom = GLOBAL_CREDIT_BASELINE.maxScore - input.currentScore;
  const delta = Math.min(policyReward, dailyRemaining, scoreRoom);

  return {
    fulfilledMinutes,
    delta,
    nextScore: input.currentScore + delta,
    shouldWriteLedger: true,
    ledgerReason: "COMPLETED_REWARD",
    skippedReason: null,
  };
}

/**
 * 5. 全局冷却期满保底恢复 60 分判定（BR-PEN-06）
 */
export function evaluateCooldownRecovery(
  input: CooldownRecoveryInput,
): CooldownRecoveryResult {
  assertValidCreditScore(input.currentScore);
  assertValidDate(input.now, "now");
  assertOptionalValidDate(input.bannedUntil, "bannedUntil");

  if (input.bannedUntil === null || input.bannedUntil.getTime() > input.now.getTime()) {
    return {
      recovered: false,
      delta: 0,
      nextScore: input.currentScore,
      nextBannedUntil: input.bannedUntil ? new Date(input.bannedUntil.getTime()) : null,
      shouldWriteLedger: false,
      ledgerReason: "COOLDOWN_RECOVERY",
    };
  }

  const nextScore = Math.max(input.currentScore, GLOBAL_CREDIT_BASELINE.cooldownRecoveryScore);
  const delta = nextScore - input.currentScore;

  return {
    recovered: true,
    delta,
    nextScore,
    nextBannedUntil: null,
    shouldWriteLedger: delta > 0,
    ledgerReason: "COOLDOWN_RECOVERY",
  };
}
