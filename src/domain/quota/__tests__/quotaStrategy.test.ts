import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import {
  assertNoSameVenueOverlap,
  assertUserEligibility,
  calculateSlotCost,
  calculateSlotWeight,
  getPolicyQuotaLimit,
  summarizeQuotaUsage,
  validateAndCostQuota,
  validateBookingWindowAndPickup,
  type QuotaReservationSnapshot,
} from "@/domain/quota/quotaStrategy";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import type { ReservationStatus, VenuePolicy } from "@/lib/contracts";

function createWeightedPolicy(overrides?: Partial<VenuePolicy>): VenuePolicy {
  return {
    timezone: "Asia/Shanghai",
    slotDurationMinutes: 60,
    openStartMinute: 480, // 08:00
    openEndMinute: 1320, // 22:00
    maxAdvanceDays: 7,
    minPickupRemainingMinutes: 15,
    quota: {
      mode: "WEIGHTED_QUOTA",
      weeklyPointLimit: 10,
      maxActiveReservations: 3,
      defaultWeight: 1,
      weightRules: [
        { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 1080, endMinute: 1320, weight: 2 },
        { daysOfWeek: [6, 7], startMinute: 480, endMinute: 1320, weight: 2 },
        { daysOfWeek: [6, 7], startMinute: 1080, endMinute: 1320, weight: 3 },
      ],
    },
    fulfillment: {
      checkinEarlyMinutes: 15,
      checkinGraceMinutes: 15,
      allowTempLeave: false,
      tempLeaveMaxMinutes: 30,
      maxTempLeaveCount: 0,
      minRewardFulfillMinutes: 30,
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

function createDurationPolicy(overrides?: Partial<VenuePolicy>): VenuePolicy {
  return {
    timezone: "Asia/Shanghai",
    slotDurationMinutes: 30,
    openStartMinute: 480, // 08:00
    openEndMinute: 1320, // 22:00
    maxAdvanceDays: 3,
    minPickupRemainingMinutes: 15,
    quota: {
      mode: "DURATION_QUOTA",
      dailyMaxMinutes: 480,
      maxActiveReservations: 1,
    },
    fulfillment: {
      checkinEarlyMinutes: 15,
      checkinGraceMinutes: 15,
      allowTempLeave: true,
      tempLeaveMaxMinutes: 30,
      maxTempLeaveCount: 2,
      minRewardFulfillMinutes: 30,
      waitlistHoldMinutes: 10,
      waitlistCutoffMinutes: 30,
    },
    credit: {
      minScoreToBook: 60,
      completedReward: 2,
      cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 10 },
      noShowPenalty: 20,
      tempLeaveTimeoutPenalty: 20,
    },
    ...overrides,
  };
}

function makeExisting(
  id: string,
  venueId: string,
  bookingDate: string,
  startMinute: number,
  endMinute: number,
  quotaCost: number,
  status: ReservationStatus,
): QuotaReservationSnapshot {
  return {
    id,
    venueId,
    bookingDate,
    startAt: shanghaiDateMinuteToUtcDate(bookingDate, startMinute),
    endAt: shanghaiDateMinuteToUtcDate(bookingDate, endMinute),
    quotaCost,
    status,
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

describe("QuotaStrategy 白盒测试", () => {
  describe("assertUserEligibility（BR-BOOK-01 封禁与信用准入边界）", () => {
    const policy = createWeightedPolicy();
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 600); // 10:00

    it("拦截 bannedUntil > now 的封禁用户", () => {
      const bannedUntil = new Date(now.getTime() + 1);
      expectDomainError(
        () => assertUserEligibility({ creditScore: 100, bannedUntil }, policy, now),
        "USER_BANNED",
      );
    });

    it("放行 bannedUntil === now（冷却期刚好届满）且信用分达到 60 的用户", () => {
      expect(() =>
        assertUserEligibility({ creditScore: 60, bannedUntil: new Date(now.getTime()) }, policy, now),
      ).not.toThrow();
    });

    it("信用分 59 拦截、60 放行；考研区门槛 80 时 79 拦截、80 放行", () => {
      expectDomainError(
        () => assertUserEligibility({ creditScore: 59, bannedUntil: null }, policy, now),
        "CREDIT_INSUFFICIENT",
      );
      expect(() =>
        assertUserEligibility({ creditScore: 60, bannedUntil: null }, policy, now),
      ).not.toThrow();

      const examPolicy = createDurationPolicy({
        credit: { ...createDurationPolicy().credit, minScoreToBook: 80 },
      });
      expectDomainError(
        () => assertUserEligibility({ creditScore: 79, bannedUntil: null }, examPolicy, now),
        "CREDIT_INSUFFICIENT",
      );
      expect(() =>
        assertUserEligibility({ creditScore: 80, bannedUntil: null }, examPolicy, now),
      ).not.toThrow();
    });
  });

  describe("validateBookingWindowAndPickup（BR-BOOK-03 日期窗口、营业范围与首槽捡漏临界）", () => {
    const policy = createWeightedPolicy(); // 60m/槽, 08:00-22:00, maxAdvanceDays=7, minPickup=15

    it("校验非法日期格式与提前预约边界（-1 / 0 / max / max+1）", () => {
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540); // 09:00

      expectDomainError(
        () => validateBookingWindowAndPickup("2026-02-30", 10, 10, policy, now),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-15", 10, 10, policy, now),
        "POLICY_VIOLATION",
      );
      expect(() => validateBookingWindowAndPickup("2026-12-16", 10, 10, policy, now)).not.toThrow();
      expect(() => validateBookingWindowAndPickup("2026-12-23", 10, 10, policy, now)).not.toThrow();
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-24", 10, 10, policy, now),
        "POLICY_VIOLATION",
      );
    });

    it("拦截非法槽位索引与超出营业窗口的预约", () => {
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 420); // 07:00

      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-16", 10.5, 11, policy, now),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-16", -1, 10, policy, now),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-16", 12, 11, policy, now),
        "VALIDATION_ERROR",
      );
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-16", 10, 24, policy, now),
        "VALIDATION_ERROR",
      );
      // 07:00-08:00 早于 openStartMinute=08:00
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-16", 7, 8, policy, now),
        "POLICY_VIOLATION",
      );
      // 22:00-23:00 晚于 openEndMinute=22:00
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-16", 21, 22, policy, now),
        "POLICY_VIOLATION",
      );
    });

    it("首槽捡漏边界：剩余 15m 允许且动态冻结 checkinDeadlineAt；剩余 14m 拒绝（即使连选后续槽）", () => {
      // 槽 10 = 10:00-11:00
      const nowAt1045 = shanghaiDateMinuteToUtcDate("2026-12-16", 645); // 10:45，剩 15m
      const okPickup = validateBookingWindowAndPickup("2026-12-16", 10, 10, policy, nowAt1045);
      expect(okPickup.isPickup).toBe(true);
      expect(okPickup.checkinDeadlineAt.getTime()).toBe(
        shanghaiDateMinuteToUtcDate("2026-12-16", 660).getTime(), // 11:00 (min(endAt, 10:45+15m))
      );

      // 提前开场前 10:00 正常预约不算捡漏
      const nowAt0950 = shanghaiDateMinuteToUtcDate("2026-12-16", 590);
      const normalBooking = validateBookingWindowAndPickup("2026-12-16", 10, 11, policy, nowAt0950);
      expect(normalBooking.isPickup).toBe(false);
      expect(normalBooking.checkinDeadlineAt.getTime()).toBe(
        shanghaiDateMinuteToUtcDate("2026-12-16", 615).getTime(), // 10:15
      );

      // 10:46 剩 14m：哪怕连选 [10, 11]，首槽剩余不足 15m 必须拦截
      const nowAt1046 = shanghaiDateMinuteToUtcDate("2026-12-16", 646);
      expectDomainError(
        () => validateBookingWindowAndPickup("2026-12-16", 10, 11, policy, nowAt1046),
        "POLICY_VIOLATION",
      );
    });
  });

  describe("calculateSlotWeight & calculateSlotCost（BR-BOOK-04 双配额模式与多规则取 max）", () => {
    it("权重模式：工作日闲时取 defaultWeight、晚间黄金档取规则值、周末多规则重叠取 max(weight)", () => {
      const policy = createWeightedPolicy();
      // 2026-12-16 为周三（ISO 3）
      expect(calculateSlotWeight("2026-12-16", 10, policy)).toBe(1); // 10:00-11:00 无命中 -> defaultWeight=1
      expect(calculateSlotWeight("2026-12-16", 18, policy)).toBe(2); // 18:00-19:00 命中工作日黄金档=2
      // 2026-12-19 为周六（ISO 6）：18:00-19:00 同时命中 weight=2 与 weight=3 -> 取 max=3
      expect(calculateSlotWeight("2026-12-19", 10, policy)).toBe(2);
      expect(calculateSlotWeight("2026-12-19", 18, policy)).toBe(3);
      // 跨 17:00-19:00（周三：1+2=3；周六：2+3=5）
      expect(calculateSlotCost("2026-12-16", 17, 18, policy)).toBe(3);
      expect(calculateSlotCost("2026-12-19", 17, 18, policy)).toBe(5);
    });

    it("权重规则未配置且 defaultWeight 缺省时回退为 1", () => {
      const bareWeighted = createWeightedPolicy({
        quota: {
          mode: "WEIGHTED_QUOTA",
          weeklyPointLimit: 10,
          maxActiveReservations: 2,
        },
      });
      expect(calculateSlotWeight("2026-12-16", 10, bareWeighted)).toBe(1);
    });

    it("时长模式：按连续槽数 × slotDurationMinutes 精确计算分钟数", () => {
      const policy = createDurationPolicy(); // 30m/槽
      expect(calculateSlotCost("2026-12-16", 16, 19, policy)).toBe(120); // 4 槽 = 120m
    });

    it("配额上限缺失时抛出 VALIDATION_ERROR", () => {
      const badWeighted = createWeightedPolicy({
        quota: { mode: "WEIGHTED_QUOTA", maxActiveReservations: 2 },
      });
      const badDuration = createDurationPolicy({
        quota: { mode: "DURATION_QUOTA", maxActiveReservations: 1 },
      });
      expectDomainError(() => getPolicyQuotaLimit(badWeighted), "VALIDATION_ERROR");
      expectDomainError(() => getPolicyQuotaLimit(badDuration), "VALIDATION_ERROR");
    });
  });

  describe("summarizeQuotaUsage & assertNoSameVenueOverlap（BR-BOOK-05/06 双状态集、防重叠与自排他）", () => {
    it("精确区分 6 种配额累计态 vs 4 种同时持有活跃态，排除 CANCELLED/EXPIRED 与跨场馆/跨周期订单", () => {
      const policy = createWeightedPolicy();
      // 2026-12-16（周三）所在自然周：2026-12-14（周一）~ 2026-12-20（周日）
      const existing: QuotaReservationSnapshot[] = [
        makeExisting("r1", "v1", "2026-12-14", 600, 660, 1, "COMPLETED"), // 计配额，不计活跃
        makeExisting("r2", "v1", "2026-12-15", 600, 660, 2, "NO_SHOW"), // 计配额，不计活跃
        makeExisting("r3", "v1", "2026-12-16", 600, 660, 2, "CONFIRMED"), // 计配额 + 活跃
        makeExisting("r4", "v1", "2026-12-20", 600, 660, 1, "HOLDING"), // 计配额 + 活跃
        makeExisting("r5", "v1", "2026-12-16", 720, 780, 3, "CANCELLED"), // 均不计
        makeExisting("r6", "v1", "2026-12-16", 780, 840, 3, "EXPIRED"), // 均不计
        makeExisting("r7", "v1", "2026-12-21", 600, 660, 4, "CONFIRMED"), // 下周一：不计本周配额，但计同时持有活跃单
        makeExisting("r8", "v2", "2026-12-16", 600, 660, 5, "CHECKED_IN"), // 其他场馆：均不计
      ];

      const summary = summarizeQuotaUsage(existing, "v1", "2026-12-16", policy);
      expect(summary.used).toBe(6); // 1 + 2 + 2 + 1
      expect(summary.remaining).toBe(4);
      expect(summary.activeCount).toBe(3); // r3 + r4 + r7
      expect(summary.periodLabel).toBe("2026-12-14 ~ 2026-12-20");

      // 传入 excludeReservationId 排除 r4
      const excluded = summarizeQuotaUsage(existing, "v1", "2026-12-16", policy, "r4");
      expect(excluded.used).toBe(5);
      expect(excluded.activeCount).toBe(2);
    });

    it("同场馆半开区间重叠拦截、首尾相接放行、跨场馆真重叠放行、excludeReservationId 自排他放行", () => {
      const existing: QuotaReservationSnapshot[] = [
        makeExisting("res_active", "v1", "2026-12-16", 1080, 1140, 2, "CONFIRMED"), // 18:00-19:00
        makeExisting("res_done", "v1", "2026-12-16", 960, 1020, 1, "COMPLETED"), // 16:00-17:00
        makeExisting("res_other_venue", "v2", "2026-12-16", 1080, 1140, 2, "CHECKED_IN"), // 18:00-19:00
      ];

      // 同场馆 18:00-19:00 冲突
      expectDomainError(
        () =>
          assertNoSameVenueOverlap(
            existing,
            "v1",
            shanghaiDateMinuteToUtcDate("2026-12-16", 1080),
            shanghaiDateMinuteToUtcDate("2026-12-16", 1140),
          ),
        "RESERVATION_OVERLAP",
      );

      // 首尾相接 19:00-20:00 放行
      expect(() =>
        assertNoSameVenueOverlap(
          existing,
          "v1",
          shanghaiDateMinuteToUtcDate("2026-12-16", 1140),
          shanghaiDateMinuteToUtcDate("2026-12-16", 1200),
        ),
      ).not.toThrow();

      // 已完成订单同时间 16:00-17:00 放行
      expect(() =>
        assertNoSameVenueOverlap(
          existing,
          "v1",
          shanghaiDateMinuteToUtcDate("2026-12-16", 960),
          shanghaiDateMinuteToUtcDate("2026-12-16", 1020),
        ),
      ).not.toThrow();

      // 跨场馆 v3 预约 18:00-19:00 放行
      expect(() =>
        assertNoSameVenueOverlap(
          existing,
          "v3",
          shanghaiDateMinuteToUtcDate("2026-12-16", 1080),
          shanghaiDateMinuteToUtcDate("2026-12-16", 1140),
        ),
      ).not.toThrow();

      // 排除自身 res_active 后 18:00-19:00 放行
      expect(() =>
        assertNoSameVenueOverlap(
          existing,
          "v1",
          shanghaiDateMinuteToUtcDate("2026-12-16", 1080),
          shanghaiDateMinuteToUtcDate("2026-12-16", 1140),
          "res_active",
        ),
      ).not.toThrow();
    });
  });

  describe("validateAndCostQuota（端到端门面集成校验）", () => {
    it("AC-BOOK-03: 权重模式刚好压线放行、超 1 点拦截 QUOTA_EXCEEDED", () => {
      const policy = createWeightedPolicy(); // 周上限 10
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540);
      const existing = [
        makeExisting("r1", "v1", "2026-12-15", 1080, 1200, 8, "COMPLETED"),
      ];

      // 周六 18:00-19:00 权重=3，8+3=11 > 10 拦截
      expectDomainError(
        () =>
          validateAndCostQuota({
            user: { creditScore: 100, bannedUntil: null },
            venueId: "v1",
            bookingDate: "2026-12-19",
            startSlot: 18,
            endSlot: 18,
            policy,
            existingReservations: existing,
            now,
          }),
        "QUOTA_EXCEEDED",
      );

      // 周六 10:00-11:00 权重=2，8+2=10 压线放行
      const res = validateAndCostQuota({
        user: { creditScore: 100, bannedUntil: null },
        venueId: "v1",
        bookingDate: "2026-12-19",
        startSlot: 10,
        endSlot: 10,
        policy,
        existingReservations: existing,
        now,
      });
      expect(res.quotaCost).toBe(2);
      expect(res.usageAfter.used).toBe(10);
      expect(res.usageAfter.remaining).toBe(0);
    });

    it("AC-BOOK-04 & AC-BOOK-06: 图书馆时长模式活跃单拦截、超分钟拦截与 excludeReservationId 候补自排他", () => {
      const policy = createDurationPolicy(); // 日上限 480m, maxActive=1
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540); // 09:00

      // 已有 1 笔 HOLDING 单（res_hold_1, 14:00-15:00 = 60m）
      const existing = [
        makeExisting("res_hold_1", "lib", "2026-12-16", 840, 900, 60, "HOLDING"),
        makeExisting("res_done", "lib", "2026-12-16", 480, 720, 240, "COMPLETED"),
        makeExisting("res_cancel", "lib", "2026-12-16", 720, 840, 120, "CANCELLED"),
      ];

      // 未排除自身时，先触发同场馆重叠或活跃单超限
      expectDomainError(
        () =>
          validateAndCostQuota({
            user: { creditScore: 95, bannedUntil: null },
            venueId: "lib",
            bookingDate: "2026-12-16",
            startSlot: 32, // 16:00-17:00（不重叠，但触发 maxActiveReservations=1）
            endSlot: 33,
            policy,
            existingReservations: existing,
            now,
          }),
        "QUOTA_EXCEEDED",
      );

      // 传入 excludeReservationId="res_hold_1" 执行 HOLDING -> CONFIRMED 复检：通过！
      const confirmed = validateAndCostQuota({
        user: { creditScore: 95, bannedUntil: null },
        venueId: "lib",
        bookingDate: "2026-12-16",
        startSlot: 28, // 14:00-15:00
        endSlot: 29,
        policy,
        existingReservations: existing,
        now,
        excludeReservationId: "res_hold_1",
      });
      expect(confirmed.quotaCost).toBe(60);
      expect(confirmed.usageBefore.used).toBe(240); // COMPLETED 计入，CANCELLED 与自身 HOLDING 不计入
      expect(confirmed.usageBefore.activeCount).toBe(0);
      expect(confirmed.usageAfter.used).toBe(300);
      expect(confirmed.usageAfter.activeCount).toBe(1);

      // 时长超限（已用 240m + 270m = 510m > 480m）
      expectDomainError(
        () =>
          validateAndCostQuota({
            user: { creditScore: 95, bannedUntil: null },
            venueId: "lib",
            bookingDate: "2026-12-16",
            startSlot: 28, // 14:00-18:30 (9 slots = 270m)
            endSlot: 36,
            policy,
            existingReservations: [existing[1]],
            now,
          }),
        "QUOTA_EXCEEDED",
      );
    });
  });
});
