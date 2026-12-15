import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "@/domain/errors";
import type { AttributeSchemaDef, VenuePolicy } from "@/lib/contracts";

const mockPrisma = vi.hoisted(() => ({
  venue: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  spaceNode: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  $queryRaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  getVenueTree,
  listVenues,
  searchVenueResources,
  ServiceError,
  toServiceError,
} from "../venueTreeService";

const BASE_POLICY: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 30,
  openStartMinute: 480,
  openEndMinute: 1320,
  maxAdvanceDays: 7,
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
    minRewardFulfillMinutes: 15,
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
};

const LIB_SCHEMA: AttributeSchemaDef = [
  { key: "hasPower", label: "电源插座", type: "boolean", required: true, defaultValue: true },
  { key: "nearWindow", label: "靠窗", type: "boolean", required: true, defaultValue: false },
];

describe("VenueTreeService 应用编排层单测", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("toServiceError 应正确映射 DomainError、透传 ServiceError 并重抛未知异常", () => {
    const valErr = toServiceError(new DomainError("VALIDATION_ERROR", "字段非法", "slug"));
    expect(valErr).toBeInstanceOf(ServiceError);
    expect(valErr.status).toBe(400);
    expect(valErr.code).toBe("VALIDATION_ERROR");

    const polErr = toServiceError(new DomainError("POLICY_VIOLATION", "禁止覆盖"));
    expect(polErr.status).toBe(422);
    expect(polErr.code).toBe("POLICY_VIOLATION");

    const existing = new ServiceError(404, "NOT_FOUND", "不存在");
    expect(toServiceError(existing)).toBe(existing);

    expect(() => toServiceError(new Error("boom"))).toThrow("boom");
  });

  it("listVenues 默认过滤停用场馆并返回解析后的策略与计数", async () => {
    mockPrisma.venue.findMany.mockResolvedValue([
      {
        id: "v_lib",
        slug: "central-library",
        name: "中心图书馆",
        description: null,
        scenarioType: "LIBRARY",
        isActive: true,
        defaultPolicy: BASE_POLICY,
        attributeSchema: LIB_SCHEMA,
        _count: { resources: 10, spaceNodes: 4 },
      },
    ]);

    const res = await listVenues();
    expect(mockPrisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true } }),
    );
    expect(res.venues).toHaveLength(1);
    expect(res.venues[0].resourceCount).toBe(10);
  });

  it("getVenueTree 应组装嵌套空间树、汇总子孙资源数并穿透祖先停用态", async () => {
    mockPrisma.venue.findUnique.mockResolvedValue({
      id: "v_lib",
      slug: "central-library",
      name: "中心图书馆",
      description: null,
      scenarioType: "LIBRARY",
      isActive: true,
      defaultPolicy: BASE_POLICY,
      attributeSchema: LIB_SCHEMA,
      _count: { resources: 3, spaceNodes: 2 },
    });
    mockPrisma.spaceNode.findMany.mockResolvedValue([
      {
        id: "n_root",
        parentId: null,
        slug: "lib",
        name: "中心图书馆",
        nodeType: "BUILDING",
        path: "/lib/",
        depth: 0,
        policyOverride: null,
        isActive: false,
        _count: { resources: 0 },
      },
      {
        id: "n_3f",
        parentId: "n_root",
        slug: "3f",
        name: "3 楼",
        nodeType: "FLOOR",
        path: "/lib/3f/",
        depth: 1,
        policyOverride: { credit: { minScoreToBook: 80 } },
        isActive: true,
        _count: { resources: 3 },
      },
    ]);

    const result = await getVenueTree("central-library");
    expect(result.tree).toHaveLength(1);
    expect(result.tree[0].totalResourceCount).toBe(3);
    expect(result.tree[0].children[0].effectivePolicy.credit.minScoreToBook).toBe(80);
    expect(result.tree[0].children[0].isEffectiveActive).toBe(false);
    expect(result.tree[0].children[0].inactiveReason).toBe("ANCESTOR_INACTIVE");
  });

  it("searchVenueResources 应支持历史缺失默认字段筛选召回、拦截跨场馆路径 404 与 onlyAvailable 过滤", async () => {
    mockPrisma.venue.findUnique.mockResolvedValue({
      id: "v_lib",
      slug: "central-library",
      name: "中心图书馆",
      description: null,
      scenarioType: "LIBRARY",
      isActive: true,
      defaultPolicy: BASE_POLICY,
      attributeSchema: LIB_SCHEMA,
    });

    // 跨场馆或不存在的 nodePath -> 404
    mockPrisma.spaceNode.findUnique.mockResolvedValueOnce(null);
    await expect(
      searchVenueResources({ venueSlug: "central-library", nodePath: "/other/zone/" }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // 历史资源缺失后增的 hasPower（defaultValue: true），按 hasPower: true 筛选时应通过渐进兼容成功召回
    mockPrisma.spaceNode.findUnique.mockResolvedValueOnce({ id: "n_3f" });
    mockPrisma.spaceNode.findMany.mockResolvedValue([
      {
        id: "n_3f",
        parentId: null,
        slug: "3f",
        name: "3 楼",
        nodeType: "FLOOR",
        path: "/lib/3f/",
        depth: 0,
        policyOverride: null,
        isActive: true,
      },
    ]);
    mockPrisma.$queryRaw.mockResolvedValue([
      {
        id: "r_legacy",
        code: "LIB-LEGACY",
        name: "历史老座位",
        spaceNodeId: "n_3f",
        attributes: { nearWindow: true }, // 历史数据缺失 hasPower 键
        isAvailable: true,
      },
      {
        id: "r_maint",
        code: "LIB-MAINT",
        name: "维护中座位",
        spaceNodeId: "n_3f",
        attributes: { hasPower: true, nearWindow: true },
        isAvailable: false,
      },
    ]);

    const result = await searchVenueResources({
      venueSlug: "central-library",
      nodePath: "/lib/3f/",
      rawFilters: { hasPower: true, nearWindow: true },
      onlyAvailable: true,
    });

    expect(result.total).toBe(1);
    expect(result.resources[0].code).toBe("LIB-LEGACY");
    expect(result.resources[0].attributes).toEqual({ hasPower: true, nearWindow: true });
  });
});
