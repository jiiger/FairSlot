import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSpaceLayoutConfigKey, type VenuePolicy } from "@/lib/contracts";

const mockPrisma = vi.hoisted(() => ({
  venue: { findUnique: vi.fn() },
  spaceNode: { findUnique: vi.fn(), findMany: vi.fn() },
  resource: { findMany: vi.fn() },
  systemConfig: { findMany: vi.fn(), upsert: vi.fn() },
  slotOccupancy: { findMany: vi.fn() },
}));

const mockSweepExpired = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("../sweepService", () => ({
  sweepExpiredEntities: mockSweepExpired,
}));

import { getVenueFloorLayout, saveSpaceNodeLayout } from "../layoutService";

// 2026-12-17 10:00:00+08:00
const NOW = new Date("2026-12-17T02:00:00.000Z");

const BM_POLICY: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 60,
  openStartMinute: 480,
  openEndMinute: 1320,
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

describe("LayoutService 轻量网格平面图与时段三态亮灯单测", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSweepExpired.mockResolvedValue({});
  });

  it("saveSpaceNodeLayout 拒绝非本节点资源摆位，合法配置持久化至 SystemConfig", async () => {
    mockPrisma.spaceNode.findUnique.mockResolvedValue({
      id: "node_bm_hall_a",
      venueId: "v_bm",
      name: "A 区塑胶主场",
      path: "/badminton-w/hall-a/",
    });
    mockPrisma.spaceNode.findMany.mockResolvedValue([{ id: "node_bm_hall_a" }]);
    mockPrisma.resource.findMany.mockResolvedValue([{ id: "res_a1" }, { id: "res_a2" }]);

    // 越界归属资源应拦截 400
    await expect(
      saveSpaceNodeLayout({
        spaceNodeId: "node_bm_hall_a",
        now: NOW,
        rawBody: {
          rows: 4,
          cols: 6,
          landmarks: [],
          placements: [{ resourceId: "res_other_zone", row: 1, col: 1 }],
        },
      }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    // 合法配置应 upsert SystemConfig 并传入 Clock.now()
    mockPrisma.systemConfig.upsert.mockResolvedValue({
      key: buildSpaceLayoutConfigKey("node_bm_hall_a"),
      value: "{}",
      updatedAt: NOW,
    });
    const saved = await saveSpaceNodeLayout({
      spaceNodeId: "node_bm_hall_a",
      now: NOW,
      rawBody: {
        rows: 4,
        cols: 6,
        landmarks: [{ id: "lm-ent", row: 3, col: 0, type: "ENTRANCE", label: "入口" }],
        placements: [{ resourceId: "res_a1", row: 1, col: 1 }],
      },
    });
    expect(saved.spaceNodeId).toBe("node_bm_hall_a");
    expect(mockPrisma.systemConfig.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "space_layout:node_bm_hall_a" },
        update: expect.objectContaining({ updatedAt: NOW }),
      }),
    );
  });

  it("getVenueFloorLayout 应按所选时段准确映射绿（空闲）/橙（已占可候补）/灰（维护停用）三态亮灯", async () => {
    mockPrisma.venue.findUnique.mockResolvedValue({
      id: "v_bm",
      slug: "badminton-west",
      name: "西区羽毛球馆",
      isActive: true,
      defaultPolicy: BM_POLICY,
      attributeSchema: [],
    });
    mockPrisma.spaceNode.findMany.mockResolvedValue([
      {
        id: "node_root",
        parentId: null,
        slug: "badminton-w",
        name: "西区羽毛球馆",
        nodeType: "VENUE_ROOT",
        path: "/badminton-w/",
        depth: 0,
        policyOverride: null,
        isActive: true,
        _count: { resources: 0 },
      },
      {
        id: "node_a",
        parentId: "node_root",
        slug: "hall-a",
        name: "A 区",
        nodeType: "HALL",
        path: "/badminton-w/hall-a/",
        depth: 1,
        policyOverride: null,
        isActive: true,
        _count: { resources: 3 },
      },
    ]);
    mockPrisma.systemConfig.findMany.mockResolvedValue([
      {
        key: buildSpaceLayoutConfigKey("node_a"),
        value: JSON.stringify({
          rows: 4,
          cols: 6,
          landmarks: [{ id: "lm1", row: 0, col: 0, type: "ENTRANCE", label: "主入口" }],
          placements: [
            { resourceId: "res_a1", row: 1, col: 1 },
            { resourceId: "res_a2", row: 1, col: 2 },
            { resourceId: "res_a3", row: 1, col: 3 },
          ],
        }),
      },
    ]);
    mockPrisma.resource.findMany.mockResolvedValue([
      { id: "res_a1", code: "BM-A1", name: "1号场", spaceNodeId: "node_a", attributes: {}, isAvailable: true },
      { id: "res_a2", code: "BM-A2", name: "2号场", spaceNodeId: "node_a", attributes: {}, isAvailable: true },
      { id: "res_a3", code: "BM-A3", name: "3号场", spaceNodeId: "node_a", attributes: {}, isAvailable: false },
    ]);
    // 19:00-20:00 (slot 19)：res_a1 被他人占用
    mockPrisma.slotOccupancy.findMany.mockResolvedValue([
      { resourceId: "res_a1", slotIndex: 19, reservation: { userId: "user_other" } },
    ]);

    const res = await getVenueFloorLayout({
      venueSlug: "badminton-west",
      date: "2026-12-17",
      startSlot: 19,
      endSlot: 19,
      currentUserId: "user_me",
      now: NOW,
    });

    expect(mockSweepExpired).toHaveBeenCalledWith(
      expect.objectContaining({ venueId: "v_bm", bookingDate: "2026-12-17" }),
    );
    expect(res.selectedTimeRangeLabel).toBe("19:00–20:00");
    expect(res.summary).toEqual({
      total: 3,
      placed: 3,
      available: 1,
      occupied: 1,
      unavailable: 1,
    });

    const a1 = res.resources.find((r) => r.id === "res_a1")!;
    const a2 = res.resources.find((r) => r.id === "res_a2")!;
    const a3 = res.resources.find((r) => r.id === "res_a3")!;
    expect(a1.mapStatus).toBe("OCCUPIED");
    expect(a1.canWaitlist).toBe(true);
    expect(a2.mapStatus).toBe("AVAILABLE");
    expect(a3.mapStatus).toBe("UNAVAILABLE");
  });
});
