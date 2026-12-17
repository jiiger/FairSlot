import { beforeEach, describe, expect, it, vi } from "vitest";
import type { VenuePolicy } from "@/lib/contracts";

const mockPrisma = vi.hoisted(() => ({
  venue: { findUnique: vi.fn(), findFirst: vi.fn() },
  spaceNode: { findMany: vi.fn() },
  resource: { findMany: vi.fn() },
  reservation: { findMany: vi.fn() },
  waitlistEntry: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
}));

const mockSweepExpired = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("../sweepService", () => ({
  sweepExpiredEntities: mockSweepExpired,
}));

import { getVenueAnalytics } from "../analyticsService";

// 2026-12-17 13:30:00+08:00
const NOW = new Date("2026-12-17T05:30:00.000Z");

const BM_POLICY: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 60,
  openStartMinute: 480, // 08:00 (slot 8)
  openEndMinute: 1080, // 18:00 (slot 17) -> 10 slots/day
  maxAdvanceDays: 7,
  minPickupRemainingMinutes: 15,
  quota: {
    mode: "WEIGHTED_QUOTA",
    weeklyPointLimit: 10,
    maxActiveReservations: 2,
    defaultWeight: 1,
  },
  fulfillment: {
    checkinEarlyMinutes: 15,
    checkinGraceMinutes: 15,
    allowTempLeave: false,
    tempLeaveMaxMinutes: 15,
    maxTempLeaveCount: 0,
    minRewardFulfillMinutes: 15,
    waitlistHoldMinutes: 10,
    waitlistCutoffMinutes: 30,
  },
  credit: {
    minScoreToBook: 60,
    completedReward: 2,
    cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
    noShowPenalty: 30,
    tempLeaveTimeoutPenalty: 30,
  },
};

const EMPTY_SWEEP = {
  serverNow: NOW.toISOString(),
  cooldownRecoveredUsers: 0,
  expiredHoldings: 0,
  completedCheckIns: 0,
  completedTempLeaves: 0,
  noShowTempLeaves: 0,
  noShowConfirmed: 0,
  expiredWaitlists: 0,
  waitlistOffersCreated: 0,
};

describe("AnalyticsService 双口径经营分析聚合单测 (AC-ANA-01)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSweepExpired.mockResolvedValue(EMPTY_SWEEP);
  });

  it("精确区分预约率与实际到场上座率（含爽约0到场、提前签退截断、进行中按now截断与微批懒清扫）", async () => {
    mockPrisma.venue.findUnique.mockResolvedValue({
      id: "v_bm",
      slug: "badminton-west",
      name: "西区羽毛球馆",
      scenarioType: "BADMINTON",
      isActive: true,
      defaultPolicy: BM_POLICY,
    });

    mockPrisma.spaceNode.findMany.mockResolvedValue([
      { id: "n_root", parentId: null, name: "西区羽毛球馆", path: "/bm/", depth: 0, isActive: true },
      { id: "n_a", parentId: "n_root", name: "A 区", path: "/bm/a/", depth: 1, isActive: true },
    ]);

    // 1 个有效资源 + 1 个停用资源 -> 分母 capacityPerSlot = 1，1 天 10 槽 = 600 可售分钟
    mockPrisma.resource.findMany.mockResolvedValue([
      { id: "res_1", spaceNodeId: "n_a", isAvailable: true },
      { id: "res_2", spaceNodeId: "n_a", isAvailable: false },
    ]);

    mockPrisma.reservation.findMany.mockResolvedValue([
      // 1) 08:00-10:00 (slots 8,9) NO_SHOW 爽约：预约 120m，实际到场 0m
      {
        id: "r_noshow",
        resourceId: "res_1",
        bookingDate: "2026-12-17",
        startSlot: 8,
        endSlot: 9,
        startAt: new Date("2026-12-17T00:00:00.000Z"),
        endAt: new Date("2026-12-17T02:00:00.000Z"),
        status: "NO_SHOW",
        checkedInAt: null,
        completedAt: null,
      },
      // 2) 10:00-12:00 (slots 10,11) 提前签退（11:00 completedAt）：预约 120m，实际到场 60m，释放 60m
      {
        id: "r_early",
        resourceId: "res_1",
        bookingDate: "2026-12-17",
        startSlot: 10,
        endSlot: 11,
        startAt: new Date("2026-12-17T02:00:00.000Z"),
        endAt: new Date("2026-12-17T04:00:00.000Z"),
        status: "COMPLETED",
        checkedInAt: new Date("2026-12-17T02:02:00.000Z"),
        completedAt: new Date("2026-12-17T03:00:00.000Z"),
      },
      // 3) 13:00-15:00 (slots 13,14) 正在进行中 CHECKED_IN（now=13:30）：预约 120m，实际到场 30m
      {
        id: "r_live",
        resourceId: "res_1",
        bookingDate: "2026-12-17",
        startSlot: 13,
        endSlot: 14,
        startAt: new Date("2026-12-17T05:00:00.000Z"),
        endAt: new Date("2026-12-17T07:00:00.000Z"),
        status: "CHECKED_IN",
        checkedInAt: new Date("2026-12-17T05:01:00.000Z"),
        completedAt: null,
      },
      // 4) CANCELLED 与 HOLDING 不计入预约率与实际到场率
      {
        id: "r_cancelled",
        resourceId: "res_1",
        bookingDate: "2026-12-17",
        startSlot: 15,
        endSlot: 15,
        startAt: new Date("2026-12-17T07:00:00.000Z"),
        endAt: new Date("2026-12-17T08:00:00.000Z"),
        status: "CANCELLED",
        checkedInAt: null,
        completedAt: null,
      },
      {
        id: "r_holding",
        resourceId: "res_1",
        bookingDate: "2026-12-17",
        startSlot: 16,
        endSlot: 16,
        startAt: new Date("2026-12-17T08:00:00.000Z"),
        endAt: new Date("2026-12-17T09:00:00.000Z"),
        status: "HOLDING",
        checkedInAt: null,
        completedAt: null,
      },
    ]);

    mockPrisma.waitlistEntry.findMany.mockResolvedValue([
      { id: "w1", status: "FULFILLED" },
      { id: "w2", status: "OFFERED" },
      { id: "w3", status: "EXPIRED" },
      { id: "w4", status: "WAITING" },
    ]);

    mockPrisma.user.findMany.mockResolvedValue([
      { creditScore: 100, bannedUntil: null },
      { creditScore: 80, bannedUntil: null },
      { creditScore: 65, bannedUntil: null },
      { creditScore: 45, bannedUntil: new Date("2026-12-24T00:00:00.000Z") },
    ]);

    const res = await getVenueAnalytics({
      rawQuery: { venueSlug: "badminton-west", days: "1" },
      now: NOW,
    });

    // 验证微批限流懒清扫（limit: 30）
    expect(mockSweepExpired).toHaveBeenCalledWith({
      now: NOW,
      venueId: "v_bm",
      limit: 30,
    });

    // 总可售 = 10 槽 * 60m = 600m
    // 总预约 = 120 + 120 + 120 = 360m (60%)
    // 实际到场 = 0 + 60 + 30 = 90m (15%)
    expect(res.kpi.totalSellableMinutes).toBe(600);
    expect(res.kpi.totalBookedMinutes).toBe(360);
    expect(res.kpi.totalAttendedMinutes).toBe(90);
    expect(res.kpi.bookingRate).toBe(0.6);
    expect(res.kpi.actualAttendanceRate).toBe(0.15);
    expect(res.kpi.attendanceGap).toBe(0.45);
    expect(res.kpi.noShowCount).toBe(1);
    expect(res.kpi.completedCount).toBe(1);
    expect(res.kpi.noShowRate).toBe(0.5);
    expect(res.kpi.cancelledCount).toBe(1);
    expect(res.kpi.earlyCheckoutCount).toBe(1);
    expect(res.kpi.earlyCheckoutReleasedMinutes).toBe(60);

    // 候补转化：4 总量、2 offered/fulfilled、1 fulfilled => 25%
    expect(res.kpi.waitlistTotal).toBe(4);
    expect(res.kpi.waitlistOfferedCount).toBe(2);
    expect(res.kpi.waitlistFulfilledCount).toBe(1);
    expect(res.kpi.waitlistConversionRate).toBe(0.25);

    // 热力图：1 天 * 10 槽 = 10 格，其中 slot 13（13:00-14:00）预约 100%、实际到场 50%
    expect(res.heatmap.cells).toHaveLength(10);
    const slot13Cell = res.heatmap.cells.find((c) => c.slotIndex === 13)!;
    expect(slot13Cell.bookingRate).toBe(1);
    expect(slot13Cell.actualAttendanceRate).toBe(0.5);

    // slot 11（提前签退释放的 11:00-12:00）预约 100%、实际到场 0%
    const slot11Cell = res.heatmap.cells.find((c) => c.slotIndex === 11)!;
    expect(slot11Cell.bookingRate).toBe(1);
    expect(slot11Cell.actualAttendanceRate).toBe(0);

    // 空间分区拆解与信用分桶
    expect(res.spaceNodeBreakdown).toHaveLength(1);
    expect(res.spaceNodeBreakdown[0].bookingRate).toBe(0.6);
    expect(res.spaceNodeBreakdown[0].actualAttendanceRate).toBe(0.15);
    expect(res.creditDistribution.totalUsers).toBe(4);
    expect(res.creditDistribution.bannedUsers).toBe(1);
  });

  it("非法天数参数返回 400，不存在场馆返回 404", async () => {
    await expect(
      getVenueAnalytics({ rawQuery: { days: "99" }, now: NOW }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    mockPrisma.venue.findUnique.mockResolvedValue(null);
    await expect(
      getVenueAnalytics({ rawQuery: { venueSlug: "not-exist", days: "7" }, now: NOW }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });
});
