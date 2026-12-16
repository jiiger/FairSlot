import { z } from "zod";

/**
 * 平台全局信用基线常量（与 User.creditScore / bannedUntil 全局作用域严格对齐）
 */
export const GLOBAL_CREDIT_BASELINE = {
  initialScore: 100,
  minScore: 0,
  maxScore: 100,
  banThreshold: 60,
  cooldownDays: 7,
  cooldownRecoveryScore: 60,
  dailyRewardCap: 4,
} as const;

export const UserRoleSchema = z.enum(["USER", "ADMIN"]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const ReservationStatusSchema = z.enum([
  "HOLDING",
  "CONFIRMED",
  "CHECKED_IN",
  "TEMP_LEAVE",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
  "EXPIRED",
]);
export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;

export const WaitlistStatusSchema = z.enum([
  "WAITING",
  "OFFERED",
  "FULFILLED",
  "EXPIRED",
  "CANCELLED",
]);
export type WaitlistStatus = z.infer<typeof WaitlistStatusSchema>;

/** 周期累计配额计入状态集（6 种） */
export const QUOTA_COUNTING_STATUSES = [
  "HOLDING",
  "CONFIRMED",
  "CHECKED_IN",
  "TEMP_LEAVE",
  "COMPLETED",
  "NO_SHOW",
] as const satisfies readonly ReservationStatus[];

/** 同时持有未终结活跃单状态集（4 种，用于 maxActiveReservations 与同场馆防重叠） */
export const ACTIVE_RESERVATION_STATUSES = [
  "HOLDING",
  "CONFIRMED",
  "CHECKED_IN",
  "TEMP_LEAVE",
] as const satisfies readonly ReservationStatus[];

/** 信用分流水账本标准原因码（CreditLedger.reason） */
export const CreditLedgerReasonSchema = z.enum([
  "CANCEL_PENALTY",
  "NO_SHOW_PENALTY",
  "TEMP_LEAVE_TIMEOUT_PENALTY",
  "COMPLETED_REWARD",
  "COOLDOWN_RECOVERY",
]);
export type CreditLedgerReason = z.infer<typeof CreditLedgerReasonSchema>;

/** 取消扣分阶梯档位 */
export const CancelPenaltyTierSchema = z.enum([
  "EXEMPT",
  "OVER_24H",
  "BETWEEN_2H_AND_24H",
  "UNDER_2H",
]);
export type CancelPenaltyTier = z.infer<typeof CancelPenaltyTierSchema>;

/** 履约回血跳过原因（delta === 0 时的审计说明） */
export const RewardSkipReasonSchema = z.enum([
  "ZERO_POLICY_REWARD",
  "UNDER_MIN_FULFILL_DURATION",
  "DAILY_CAP_REACHED",
  "MAX_SCORE_REACHED",
]);
export type RewardSkipReason = z.infer<typeof RewardSkipReasonSchema>;

/** 信用分流水账本 DTO（供 M4-2 /api/credit-ledger 与账本页复用） */
export interface CreditLedgerItemDto {
  id: string;
  reservationId: string | null;
  delta: number;
  balanceAfter: number;
  reason: CreditLedgerReason;
  createdAt: string;
}
