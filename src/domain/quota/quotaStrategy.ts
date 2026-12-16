import { DomainError } from "@/domain/errors";
import {
  assertValidDate,
  computeCheckinDeadline,
  diffShanghaiDays,
  formatShanghaiDate,
  getMaxSlotCount,
  getShanghaiIsoWeekday,
  getShanghaiWeekRange,
  MS_PER_MINUTE,
  parseShanghaiDate,
  slotIndexToRange,
  slotSpanToRange,
  type ShanghaiWeekRange,
} from "@/domain/time/shanghaiTime";
import {
  ACTIVE_RESERVATION_STATUSES,
  QUOTA_COUNTING_STATUSES,
  type QuotaMode,
  type ReservationStatus,
  type VenuePolicy,
} from "@/lib/contracts";

const QUOTA_COUNTING_SET = new Set<ReservationStatus>(QUOTA_COUNTING_STATUSES);
const ACTIVE_STATUS_SET = new Set<ReservationStatus>(ACTIVE_RESERVATION_STATUSES);

export interface QuotaUserSnapshot {
  creditScore: number;
  bannedUntil: Date | null;
}

export interface QuotaReservationSnapshot {
  id: string;
  venueId: string;
  bookingDate: string;
  startAt: Date;
  endAt: Date;
  quotaCost: number;
  status: ReservationStatus;
}

export interface QuotaValidationInput {
  user: QuotaUserSnapshot;
  venueId: string;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  policy: VenuePolicy;
  existingReservations: readonly QuotaReservationSnapshot[];
  now: Date;
  excludeReservationId?: string;
}

export interface BookingWindowEvaluation {
  startAt: Date;
  endAt: Date;
  checkinDeadlineAt: Date;
  isPickup: boolean;
}

export interface QuotaUsageSummary {
  mode: QuotaMode;
  periodLabel: string;
  used: number;
  limit: number;
  remaining: number;
  activeCount: number;
  maxActiveReservations: number;
}

export interface QuotaValidationResult {
  startAt: Date;
  endAt: Date;
  checkinDeadlineAt: Date;
  quotaCost: number;
  isPickup: boolean;
  usageBefore: QuotaUsageSummary;
  usageAfter: QuotaUsageSummary;
}

/**
 * 1. 用户封禁态与信用分准入校验（BR-BOOK-01）
 */
export function assertUserEligibility(
  user: QuotaUserSnapshot,
  policy: VenuePolicy,
  now: Date,
): void {
  assertValidDate(now, "now");

  if (user.bannedUntil !== null) {
    assertValidDate(user.bannedUntil, "bannedUntil");
    if (user.bannedUntil.getTime() > now.getTime()) {
      throw new DomainError(
        "USER_BANNED",
        "账号处于信用封禁冷却期内，暂不可预约",
        "bannedUntil",
        { bannedUntil: user.bannedUntil.toISOString() },
      );
    }
  }

  if (user.creditScore < policy.credit.minScoreToBook) {
    throw new DomainError(
      "CREDIT_INSUFFICIENT",
      `当前信用分 ${user.creditScore} 低于该区域准入门槛 ${policy.credit.minScoreToBook}`,
      "creditScore",
      {
        creditScore: user.creditScore,
        minScoreToBook: policy.credit.minScoreToBook,
      },
    );
  }
}

/**
 * 2. 00:00 槽位合法性、提前预约窗口、营业时间与首槽捡漏边界校验（BR-BOOK-03）
 */
export function validateBookingWindowAndPickup(
  bookingDate: string,
  startSlot: number,
  endSlot: number,
  policy: VenuePolicy,
  now: Date,
): BookingWindowEvaluation {
  assertValidDate(now, "now");

  try {
    parseShanghaiDate(bookingDate);
  } catch {
    throw new DomainError("VALIDATION_ERROR", `预约日期格式非法: ${bookingDate}`, "bookingDate");
  }

  const today = formatShanghaiDate(now);
  const dayDiff = diffShanghaiDays(today, bookingDate);
  if (dayDiff < 0 || dayDiff > policy.maxAdvanceDays) {
    throw new DomainError(
      "POLICY_VIOLATION",
      `预约日期须在今日起 ${policy.maxAdvanceDays} 天内`,
      "bookingDate",
      { today, bookingDate, maxAdvanceDays: policy.maxAdvanceDays },
    );
  }

  const maxSlots = getMaxSlotCount(policy.slotDurationMinutes);
  if (
    !Number.isInteger(startSlot) ||
    !Number.isInteger(endSlot) ||
    startSlot < 0 ||
    endSlot < startSlot ||
    endSlot >= maxSlots
  ) {
    throw new DomainError("VALIDATION_ERROR", "所选时间槽索引范围非法", "slotRange", {
      startSlot,
      endSlot,
      maxSlotIndex: maxSlots - 1,
    });
  }

  const startMinute = startSlot * policy.slotDurationMinutes;
  const endMinute = (endSlot + 1) * policy.slotDurationMinutes;
  if (startMinute < policy.openStartMinute || endMinute > policy.openEndMinute) {
    throw new DomainError("POLICY_VIOLATION", "所选时段超出该区域营业时间范围", "slotRange", {
      openStartMinute: policy.openStartMinute,
      openEndMinute: policy.openEndMinute,
    });
  }

  const firstSlotRange = slotIndexToRange(bookingDate, startSlot, policy.slotDurationMinutes);
  const remainingMs = firstSlotRange.endAt.getTime() - now.getTime();
  const minPickupMs = policy.minPickupRemainingMinutes * MS_PER_MINUTE;
  if (remainingMs < minPickupMs) {
    throw new DomainError(
      "POLICY_VIOLATION",
      `首槽剩余时长不足 ${policy.minPickupRemainingMinutes} 分钟，不可预约或捡漏`,
      "startSlot",
      {
        minPickupRemainingMinutes: policy.minPickupRemainingMinutes,
        remainingMinutes: Math.floor(remainingMs / MS_PER_MINUTE),
      },
    );
  }

  const { startAt, endAt } = slotSpanToRange(
    bookingDate,
    startSlot,
    endSlot,
    policy.slotDurationMinutes,
  );
  const checkinDeadlineAt = computeCheckinDeadline({
    startAt,
    endAt,
    confirmedOrCreatedAt: now,
    checkinGraceMinutes: policy.fulfillment.checkinGraceMinutes,
  });

  return {
    startAt,
    endAt,
    checkinDeadlineAt,
    isPickup: firstSlotRange.startAt.getTime() <= now.getTime(),
  };
}

/**
 * 3. 单槽权重计算（ISO 1..7 星期匹配；多规则重叠取 max；无规则命中取 defaultWeight ?? 1）
 */
export function calculateSlotWeight(
  bookingDate: string,
  slotIndex: number,
  policy: VenuePolicy,
): number {
  const weekday = getShanghaiIsoWeekday(bookingDate);
  const slotStartMinute = slotIndex * policy.slotDurationMinutes;
  const slotEndMinute = (slotIndex + 1) * policy.slotDurationMinutes;
  const rules = policy.quota.weightRules ?? [];

  let matchedMaxWeight: number | null = null;
  for (const rule of rules) {
    const isHit =
      rule.daysOfWeek.includes(weekday) &&
      rule.startMinute < slotEndMinute &&
      slotStartMinute < rule.endMinute;
    if (isHit) {
      matchedMaxWeight =
        matchedMaxWeight === null ? rule.weight : Math.max(matchedMaxWeight, rule.weight);
    }
  }

  return matchedMaxWeight ?? policy.quota.defaultWeight ?? 1;
}

/**
 * 4. 整单配额消耗计算（WEIGHTED_QUOTA 存权重积分；DURATION_QUOTA 存分钟数）
 */
export function calculateSlotCost(
  bookingDate: string,
  startSlot: number,
  endSlot: number,
  policy: VenuePolicy,
): number {
  if (policy.quota.mode === "DURATION_QUOTA") {
    return (endSlot - startSlot + 1) * policy.slotDurationMinutes;
  }

  let totalWeight = 0;
  for (let slot = startSlot; slot <= endSlot; slot += 1) {
    totalWeight += calculateSlotWeight(bookingDate, slot, policy);
  }
  return totalWeight;
}

/**
 * 读取当前模式对应的周期配额上限
 */
export function getPolicyQuotaLimit(policy: VenuePolicy): number {
  if (policy.quota.mode === "WEIGHTED_QUOTA") {
    if (policy.quota.weeklyPointLimit === undefined) {
      throw new DomainError("VALIDATION_ERROR", "WEIGHTED_QUOTA 模式缺少 weeklyPointLimit", "quota");
    }
    return policy.quota.weeklyPointLimit;
  }

  if (policy.quota.dailyMaxMinutes === undefined) {
    throw new DomainError("VALIDATION_ERROR", "DURATION_QUOTA 模式缺少 dailyMaxMinutes", "quota");
  }
  return policy.quota.dailyMaxMinutes;
}

function isInQuotaPeriod(
  reservationBookingDate: string,
  targetBookingDate: string,
  mode: QuotaMode,
  targetWeekRange: ShanghaiWeekRange,
): boolean {
  if (mode === "DURATION_QUOTA") {
    return reservationBookingDate === targetBookingDate;
  }
  return (
    reservationBookingDate >= targetWeekRange.weekStart &&
    reservationBookingDate <= targetWeekRange.weekEnd
  );
}

/**
 * 5. 汇总同场馆双状态集用量（6 状态周期累计配额 vs 4 状态同时持有活跃单，支持 excludeReservationId）
 */
export function summarizeQuotaUsage(
  existingReservations: readonly QuotaReservationSnapshot[],
  venueId: string,
  bookingDate: string,
  policy: VenuePolicy,
  excludeReservationId?: string,
): QuotaUsageSummary {
  const limit = getPolicyQuotaLimit(policy);
  const weekRange = getShanghaiWeekRange(bookingDate);
  let used = 0;
  let activeCount = 0;

  for (const reservation of existingReservations) {
    if (excludeReservationId !== undefined && reservation.id === excludeReservationId) {
      continue;
    }
    if (reservation.venueId !== venueId) {
      continue;
    }
    if (ACTIVE_STATUS_SET.has(reservation.status)) {
      activeCount += 1;
    }
    if (
      QUOTA_COUNTING_SET.has(reservation.status) &&
      isInQuotaPeriod(reservation.bookingDate, bookingDate, policy.quota.mode, weekRange)
    ) {
      used += reservation.quotaCost;
    }
  }

  const periodLabel =
    policy.quota.mode === "WEIGHTED_QUOTA"
      ? `${weekRange.weekStart} ~ ${weekRange.weekEnd}`
      : bookingDate;

  return {
    mode: policy.quota.mode,
    periodLabel,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    activeCount,
    maxActiveReservations: policy.quota.maxActiveReservations,
  };
}

/**
 * 6. 同场馆半开区间 [startAt, endAt) 防重叠校验（跨场馆放行，支持 excludeReservationId 自排他）
 */
export function assertNoSameVenueOverlap(
  existingReservations: readonly QuotaReservationSnapshot[],
  venueId: string,
  targetStartAt: Date,
  targetEndAt: Date,
  excludeReservationId?: string,
): void {
  const targetStartMs = targetStartAt.getTime();
  const targetEndMs = targetEndAt.getTime();

  for (const reservation of existingReservations) {
    if (excludeReservationId !== undefined && reservation.id === excludeReservationId) {
      continue;
    }
    if (reservation.venueId !== venueId || !ACTIVE_STATUS_SET.has(reservation.status)) {
      continue;
    }
    if (
      reservation.startAt.getTime() < targetEndMs &&
      targetStartMs < reservation.endAt.getTime()
    ) {
      throw new DomainError(
        "RESERVATION_OVERLAP",
        "您在该场馆同一时段已有其他活跃预约",
        "slotRange",
        { conflictReservationId: reservation.id },
      );
    }
  }
}

/**
 * 7. 配额与预约准入门面入口（单事务内调用）
 */
export function validateAndCostQuota(input: QuotaValidationInput): QuotaValidationResult {
  assertUserEligibility(input.user, input.policy, input.now);

  const windowEval = validateBookingWindowAndPickup(
    input.bookingDate,
    input.startSlot,
    input.endSlot,
    input.policy,
    input.now,
  );

  assertNoSameVenueOverlap(
    input.existingReservations,
    input.venueId,
    windowEval.startAt,
    windowEval.endAt,
    input.excludeReservationId,
  );

  const quotaCost = calculateSlotCost(
    input.bookingDate,
    input.startSlot,
    input.endSlot,
    input.policy,
  );

  const usageBefore = summarizeQuotaUsage(
    input.existingReservations,
    input.venueId,
    input.bookingDate,
    input.policy,
    input.excludeReservationId,
  );

  if (usageBefore.activeCount + 1 > input.policy.quota.maxActiveReservations) {
    throw new DomainError(
      "QUOTA_EXCEEDED",
      `已达到本场馆最大同时预约单数上限（${input.policy.quota.maxActiveReservations} 单）`,
      "maxActiveReservations",
      {
        activeCount: usageBefore.activeCount,
        maxActiveReservations: input.policy.quota.maxActiveReservations,
      },
    );
  }

  const nextUsed = usageBefore.used + quotaCost;
  if (nextUsed > usageBefore.limit) {
    const unit = input.policy.quota.mode === "WEIGHTED_QUOTA" ? "点" : "分钟";
    throw new DomainError(
      "QUOTA_EXCEEDED",
      `超出本周期配额上限：已用 ${usageBefore.used}${unit}，本次需 ${quotaCost}${unit}，上限 ${usageBefore.limit}${unit}`,
      "quotaCost",
      {
        mode: input.policy.quota.mode,
        used: usageBefore.used,
        requested: quotaCost,
        limit: usageBefore.limit,
      },
    );
  }

  return {
    startAt: windowEval.startAt,
    endAt: windowEval.endAt,
    checkinDeadlineAt: windowEval.checkinDeadlineAt,
    quotaCost,
    isPickup: windowEval.isPickup,
    usageBefore,
    usageAfter: {
      ...usageBefore,
      used: nextUsed,
      remaining: usageBefore.limit - nextUsed,
      activeCount: usageBefore.activeCount + 1,
    },
  };
}
