import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttributeSchemaDef, VenuePolicy } from "@/lib/contracts";

const mockTx = vi.hoisted(() => ({
  venue: { create: vi.fn() },
  spaceNode: { create: vi.fn(), update: vi.fn() },
  resource: { create: vi.fn(), update: vi.fn() },
  reservation: { findMany: vi.fn(), updateMany: vi.fn() },
  slotOccupancy: { deleteMany: vi.fn() },
  waitlistEntry: { updateMany: vi.fn() },
  $queryRaw: vi.fn(),
}));

const mockPrisma = vi.hoisted(() => ({
  venue: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  spaceNode: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  resource: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  reservation: {
    findMany: vi.fn(),
  },
  waitlistEntry: {
    count: vi.fn(),
  },
  $transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
}));

const mockSweepUserInTx = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("../reservationHelpers", async () => {
  const actual = await vi.importActual<typeof import("../reservationHelpers")>(
    "../reservationHelpers",
  );
  return {
    ...actual,
    sweepUserExpiredStateInTx: mockSweepUserInTx,
  };
});

import {
  createResource,
  createSpaceNode,
  createVenue,
  executeResourceMaintenance,
  executeSpaceNodeMaintenance,
  updateSpaceNode,
  updateVenue,
} from "../adminVenueService";
import { ServiceError } from "../errors";

const NOW = new Date("2026-12-17T06:00:00.000Z");

const PIANO_POLICY: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 30,
  openStartMinute: 480,
  openEndMinute: 1320,
  maxAdvanceDays: 5,
  minPickupRemainingMinutes: 15,
  quota: {
    mode: "DURATION_QUOTA",
    dailyMaxMinutes: 180,
    maxActiveReservations: 2,
  },
  fulfillment: {
    checkinEarlyMinutes: 10,
    checkinGraceMinutes: 15,
    allowTempLeave: true,
    tempLeaveMaxMinutes: 15,
    maxTempLeaveCount: 1,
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

const PIANO_SCHEMA: AttributeSchemaDef = [
  {
    key: "pianoType",
    label: "钢琴类型",
    type: "select",
    required: true,
    options: ["三角钢琴", "立式钢琴", "电钢琴"],
    defaultValue: "立式钢琴",
  },
  {
    key: "soundproofLevel",
    label: "隔音等级",
    type: "number",
    required: true,
    min: 1,
    max: 5,
    unit: "级",
  },
  {
    key: "hasMetronome",
    label: "配节拍器",
    type: "boolean",
    required: true,
    defaultValue: true,
  },
];

describe("AdminVenueService 动态场景构建、白名单策略台与故障软停用单测", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("createVenue 支持零代码新建第 4 场景“琴房”并附带初始分区与琴房资源", async () => {
    mockTx.venue.create.mockResolvedValue({
      id: "venue_piano",
      slug: "music-piano-hall",
      name: "音乐学院琴房",
      description: "零代码琴房",
      scenarioType: "PIANO_ROOM",
      attributeSchema: PIANO_SCHEMA,
      defaultPolicy: PIANO_POLICY,
      isActive: true,
      createdAt: NOW,
    });
    mockTx.spaceNode.create
      .mockResolvedValueOnce({ id: "node_piano_root" })
      .mockResolvedValueOnce({ id: "node_piano_grand" });
    mockTx.resource.create.mockResolvedValue({ id: "res_pf_101" });

    const res = await createVenue({
      now: NOW,
      rawBody: {
        slug: "music-piano-hall",
        name: "音乐学院琴房",
        description: "零代码琴房",
        scenarioType: "PIANO_ROOM",
        defaultPolicy: PIANO_POLICY,
        attributeSchema: PIANO_SCHEMA,
        initialZones: [
          {
            slug: "grand-hall",
            name: "1F 三角钢琴区",
            nodeType: "ZONE",
            policyOverride: { credit: { minScoreToBook: 75 } },
            resources: [
              {
                code: "PF-101",
                name: "101 施坦威琴房",
                attributes: { pianoType: "三角钢琴", soundproofLevel: 5 },
              },
            ],
          },
        ],
      },
    });

    expect(res.venue.slug).toBe("music-piano-hall");
    expect(res.createdNodeCount).toBe(2);
    expect(res.createdResourceCount).toBe(1);
    // 校验缺失且有 defaultValue 的 hasMetronome 被自动回填为 true
    expect(mockTx.resource.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: "PF-101",
          attributes: { pianoType: "三角钢琴", soundproofLevel: 5, hasMetronome: true },
        }),
      }),
    );
  });

  it("updateVenue 强制 Schema 演进护栏，禁止修改已有属性字段 type", async () => {
    mockPrisma.venue.findUnique.mockResolvedValue({
      id: "venue_piano",
      slug: "music-piano-hall",
      name: "音乐学院琴房",
      description: null,
      scenarioType: "PIANO_ROOM",
      isActive: true,
      attributeSchema: PIANO_SCHEMA,
      defaultPolicy: PIANO_POLICY,
      spaceNodes: [],
      _count: { resources: 1, spaceNodes: 1 },
    });

    await expect(
      updateVenue({
        venueId: "venue_piano",
        rawBody: {
          attributeSchema: [
            { key: "hasMetronome", label: "配节拍器", type: "number", required: false, min: 0, max: 1 },
          ],
        },
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: "POLICY_VIOLATION",
    });
  });

  it("updateSpaceNode 拦截受保护字段（slotDurationMinutes）与下调信用分低于父级，均返回 422 POLICY_VIOLATION", async () => {
    mockPrisma.spaceNode.findUnique.mockResolvedValue({
      id: "node_child",
      venueId: "venue_piano",
      parentId: "node_parent",
      slug: "row-a",
      name: "A 排",
      nodeType: "ROW",
      path: "/music-piano-hall/grand-hall/row-a/",
      depth: 2,
      policyOverride: null,
      isActive: true,
      venue: {
        id: "venue_piano",
        isActive: true,
        defaultPolicy: PIANO_POLICY,
        spaceNodes: [
          {
            id: "node_root",
            parentId: null,
            slug: "music-piano-hall",
            name: "琴房",
            nodeType: "VENUE_ROOT",
            path: "/music-piano-hall/",
            depth: 0,
            policyOverride: null,
            isActive: true,
            _count: { resources: 0 },
          },
          {
            id: "node_parent",
            parentId: "node_root",
            slug: "grand-hall",
            name: "三角钢琴区",
            nodeType: "ZONE",
            path: "/music-piano-hall/grand-hall/",
            depth: 1,
            policyOverride: { credit: { minScoreToBook: 80 } },
            isActive: true,
            _count: { resources: 0 },
          },
          {
            id: "node_child",
            parentId: "node_parent",
            slug: "row-a",
            name: "A 排",
            nodeType: "ROW",
            path: "/music-piano-hall/grand-hall/row-a/",
            depth: 2,
            policyOverride: null,
            isActive: true,
            _count: { resources: 2 },
          },
        ],
      },
    });

    // 1. 尝试覆写受保护字段 slotDurationMinutes
    await expect(
      updateSpaceNode({
        spaceNodeId: "node_child",
        rawBody: { policyOverride: { slotDurationMinutes: 60 } },
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: "POLICY_VIOLATION",
    });

    // 2. 尝试把信用准入分下调至 70（低于父级 80）
    await expect(
      updateSpaceNode({
        spaceNodeId: "node_child",
        rawBody: { policyOverride: { credit: { minScoreToBook: 70 } } },
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: "POLICY_VIOLATION",
    });

    // 3. 合法向上收紧至 85 应放行
    mockPrisma.spaceNode.update.mockResolvedValue({
      id: "node_child",
      name: "A 排",
      nodeType: "ROW",
      policyOverride: { credit: { minScoreToBook: 85 } },
    });
    const updated = await updateSpaceNode({
      spaceNodeId: "node_child",
      rawBody: { policyOverride: { credit: { minScoreToBook: 85 } } },
    });
    expect(updated.node.effectivePolicy.credit.minScoreToBook).toBe(85);
  });

  it("createSpaceNode 与 createResource 自动校验路径与动态属性并回填默认值", async () => {
    mockPrisma.venue.findUnique.mockResolvedValue({
      id: "venue_piano",
      isActive: true,
      defaultPolicy: PIANO_POLICY,
      attributeSchema: PIANO_SCHEMA,
      spaceNodes: [
        {
          id: "node_root",
          parentId: null,
          slug: "music-piano-hall",
          name: "琴房",
          nodeType: "VENUE_ROOT",
          path: "/music-piano-hall/",
          depth: 0,
          policyOverride: null,
          isActive: true,
          _count: { resources: 0 },
        },
      ],
    });
    mockPrisma.spaceNode.create.mockResolvedValue({
      id: "node_2f",
      parentId: "node_root",
      slug: "2f",
      name: "2F 练琴区",
      nodeType: "FLOOR",
      path: "/music-piano-hall/2f/",
      depth: 1,
      policyOverride: null,
      isActive: true,
    });

    const nodeRes = await createSpaceNode({
      venueId: "venue_piano",
      now: NOW,
      rawBody: { parentId: "node_root", slug: "2f", name: "2F 练琴区", nodeType: "FLOOR" },
    });
    expect(nodeRes.node.path).toBe("/music-piano-hall/2f/");
    expect(nodeRes.node.depth).toBe(1);

    // 测 createResource 拒绝非法属性范围
    await expect(
      createResource({
        venueId: "venue_piano",
        now: NOW,
        rawBody: {
          spaceNodeId: "node_root",
          code: "PF-999",
          name: "非法琴房",
          attributes: { pianoType: "立式钢琴", soundproofLevel: 99 },
        },
      }),
    ).rejects.toBeInstanceOf(ServiceError);
  });

  it("executeResourceMaintenance 支持 dryRun 预检及按 userId ASC 锁序原子免责清退并软停用", async () => {
    mockPrisma.resource.findUnique.mockResolvedValue({
      id: "res_1",
      code: "BM-A1",
      name: "1号塑胶场",
    });
    mockPrisma.reservation.findMany.mockResolvedValue([
      {
        id: "r_b",
        userId: "user_b",
        bookingDate: "2026-12-17",
        status: "CONFIRMED",
        resource: { code: "BM-A1", name: "1号塑胶场" },
        user: { name: "用户B" },
      },
      {
        id: "r_a",
        userId: "user_a",
        bookingDate: "2026-12-17",
        status: "HOLDING",
        resource: { code: "BM-A1", name: "1号塑胶场" },
        user: { name: "用户A" },
      },
    ]);
    mockPrisma.waitlistEntry.count.mockResolvedValue(2);

    // 1. dryRun 只预览不写库
    const preview = await executeResourceMaintenance({
      resourceId: "res_1",
      now: NOW,
      rawBody: { action: "DISABLE", evictActiveReservations: true, dryRun: true },
    });
    expect(preview.dryRun).toBe(true);
    expect(preview.activeReservationCount).toBe(2);
    expect(preview.activeWaitlistCount).toBe(2);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();

    // 2. 正式执行：验证 user_a 先于 user_b 加行锁（防死锁），订单置 ADMIN_MAINTENANCE，清空 SlotOccupancy，取消候补，软停用资源
    mockTx.reservation.findMany
      .mockResolvedValueOnce([{ userId: "user_b" }, { userId: "user_a" }])
      .mockResolvedValueOnce([
        {
          id: "r_a",
          status: "HOLDING",
          bookingDate: "2026-12-17",
          waitlistEntryId: "wl_1",
          resource: { code: "BM-A1", name: "1号塑胶场" },
          user: { name: "用户A" },
        },
        {
          id: "r_b",
          status: "CONFIRMED",
          bookingDate: "2026-12-17",
          waitlistEntryId: null,
          resource: { code: "BM-A1", name: "1号塑胶场" },
          user: { name: "用户B" },
        },
      ]);
    mockTx.$queryRaw
      .mockResolvedValueOnce([{ id: "user_a", creditScore: 100, bannedUntil: null }])
      .mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    mockTx.reservation.updateMany.mockResolvedValue({ count: 1 });
    mockTx.slotOccupancy.deleteMany.mockResolvedValue({ count: 2 });
    mockTx.waitlistEntry.updateMany.mockResolvedValue({ count: 2 });
    mockTx.resource.update.mockResolvedValue({ id: "res_1", isAvailable: false });

    const res = await executeResourceMaintenance({
      resourceId: "res_1",
      now: NOW,
      rawBody: { action: "DISABLE", evictActiveReservations: true, dryRun: false },
    });

    expect(res.evictedReservationCount).toBe(2);
    expect(res.cancelledWaitlistCount).toBe(2);
    expect(mockSweepUserInTx).toHaveBeenCalledTimes(2);
    // 验证 user_a 在 user_b 之前被锁定和清扫
    expect(mockSweepUserInTx.mock.calls[0][1].id).toBe("user_a");
    expect(mockSweepUserInTx.mock.calls[1][1].id).toBe("user_b");
    expect(mockTx.reservation.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "CANCELLED",
          cancelReason: "ADMIN_MAINTENANCE",
          updatedAt: NOW,
        }),
      }),
    );
    expect(mockTx.slotOccupancy.deleteMany).toHaveBeenCalledTimes(2);
    expect(mockTx.resource.update).toHaveBeenCalledWith({
      where: { id: "res_1" },
      data: { isAvailable: false },
    });
  });

  it("executeSpaceNodeMaintenance 支持整片区恢复启用", async () => {
    mockPrisma.spaceNode.findUnique.mockResolvedValue({
      id: "node_a",
      venueId: "v_1",
      name: "A区",
      path: "/v/a/",
    });
    mockPrisma.spaceNode.findMany.mockResolvedValue([{ id: "node_a" }]);
    mockPrisma.resource.findMany.mockResolvedValue([{ id: "res_1" }, { id: "res_2" }]);
    mockPrisma.spaceNode.update.mockResolvedValue({ id: "node_a", isActive: true });

    const res = await executeSpaceNodeMaintenance({
      spaceNodeId: "node_a",
      now: NOW,
      rawBody: { action: "ENABLE", evictActiveReservations: false, dryRun: false },
    });
    expect(res.isEffectiveActiveAfter).toBe(true);
    expect(res.affectedResourceCount).toBe(2);
    expect(mockPrisma.spaceNode.update).toHaveBeenCalledWith({
      where: { id: "node_a" },
      data: { isActive: true },
    });
  });
});
