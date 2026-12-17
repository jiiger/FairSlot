import { describe, expect, it } from "vitest";
import {
  ACTIVE_RESERVATION_STATUSES,
  AnalyticsQuerySchema,
  AttributeSchemaDefSchema,
  DemoClockAdvanceRequestSchema,
  GLOBAL_CREDIT_BASELINE,
  QUOTA_COUNTING_STATUSES,
  SpaceNodeLayoutConfigSchema,
  SpaceNodePolicyOverrideSchema,
  SpaceNodeSlugSchema,
  VenuePolicySchema,
  createApiError,
  createApiSuccess,
  type VenuePolicy,
} from "../index";

const validWeightedVenuePolicy: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 60,
  openStartMinute: 480,
  openEndMinute: 1320,
  maxAdvanceDays: 7,
  minPickupRemainingMinutes: 15,
  quota: {
    mode: "WEIGHTED_QUOTA",
    weeklyPointLimit: 8,
    maxActiveReservations: 2,
    defaultWeight: 1,
    weightRules: [{ daysOfWeek: [1, 2, 3, 4, 5], startMinute: 1080, endMinute: 1320, weight: 2 }],
  },
  fulfillment: {
    checkinEarlyMinutes: 15,
    checkinGraceMinutes: 15,
    allowTempLeave: false,
    tempLeaveMaxMinutes: 30,
    maxTempLeaveCount: 0,
    minRewardFulfillMinutes: 15,
    waitlistHoldMinutes: 10,
    waitlistCutoffMinutes: 30,
  },
  credit: {
    minScoreToBook: 60,
    completedReward: 2,
    cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 10 },
    noShowPenalty: 20,
    tempLeaveTimeoutPenalty: 15,
  },
};

describe("src/lib/contracts 共享 Zod 契约测试", () => {
  it("全局信用基线与配额/活跃状态集与总设计 4.5 节一致", () => {
    expect(GLOBAL_CREDIT_BASELINE).toEqual({
      initialScore: 100,
      minScore: 0,
      maxScore: 100,
      banThreshold: 60,
      cooldownDays: 7,
      cooldownRecoveryScore: 60,
      dailyRewardCap: 4,
    });
    expect(QUOTA_COUNTING_STATUSES).toHaveLength(6);
    expect(ACTIVE_RESERVATION_STATUSES).toHaveLength(4);
  });

  it("VenuePolicySchema 放行合法权重与时长策略，并拦截跨字段违例", () => {
    expect(VenuePolicySchema.safeParse(validWeightedVenuePolicy).success).toBe(true);

    // DURATION_QUOTA 合法配置（图书馆 30m 槽）
    const durationPolicy = {
      ...validWeightedVenuePolicy,
      slotDurationMinutes: 30 as const,
      quota: {
        mode: "DURATION_QUOTA" as const,
        dailyMaxMinutes: 480,
        maxActiveReservations: 2,
      },
    };
    expect(VenuePolicySchema.safeParse(durationPolicy).success).toBe(true);

    // openStartMinute 不整除 slotDurationMinutes
    expect(
      VenuePolicySchema.safeParse({ ...validWeightedVenuePolicy, openStartMinute: 495 }).success,
    ).toBe(false);

    // waitlistCutoffMinutes < waitlistHoldMinutes + 10
    expect(
      VenuePolicySchema.safeParse({
        ...validWeightedVenuePolicy,
        fulfillment: { ...validWeightedVenuePolicy.fulfillment, waitlistCutoffMinutes: 19 },
      }).success,
    ).toBe(false);

    // minScoreToBook 低于 60
    expect(
      VenuePolicySchema.safeParse({
        ...validWeightedVenuePolicy,
        credit: { ...validWeightedVenuePolicy.credit, minScoreToBook: 55 },
      }).success,
    ).toBe(false);
  });

  it("SpaceNodePolicyOverrideSchema 严格按白名单拒绝篡改槽粒度与计费模式", () => {
    expect(
      SpaceNodePolicyOverrideSchema.safeParse({
        openStartMinute: 0,
        openEndMinute: 1440,
        credit: { minScoreToBook: 80 },
      }).success,
    ).toBe(true);

    // 禁止覆盖 slotDurationMinutes
    expect(
      SpaceNodePolicyOverrideSchema.safeParse({
        slotDurationMinutes: 30,
      }).success,
    ).toBe(false);

    // 禁止覆盖 quota.mode 或 weeklyPointLimit
    expect(
      SpaceNodePolicyOverrideSchema.safeParse({
        quota: { mode: "DURATION_QUOTA" },
      }).success,
    ).toBe(false);
  });

  it("AttributeSchemaDefSchema 与 SpaceNodeSlugSchema 拦截非法配置", () => {
    expect(SpaceNodeSlugSchema.safeParse("floor-3-quiet").success).toBe(true);
    expect(SpaceNodeSlugSchema.safeParse("Floor_3/bad").success).toBe(false);

    const validSchema = [
      { key: "hasWindow", label: "靠窗", type: "boolean", required: false, defaultValue: true },
      {
        key: "floorType",
        label: "地板材质",
        type: "select",
        required: true,
        options: ["木地板", "塑胶"],
        defaultValue: "塑胶",
      },
      { key: "powerKw", label: "功率", type: "number", required: true, min: 7, max: 120, unit: "kW" },
    ];
    expect(AttributeSchemaDefSchema.safeParse(validSchema).success).toBe(true);

    // 重复 key 拦截
    expect(
      AttributeSchemaDefSchema.safeParse([
        { key: "dup", label: "A", type: "boolean", required: false },
        { key: "dup", label: "B", type: "boolean", required: false },
      ]).success,
    ).toBe(false);

    // select defaultValue 不在 options 中
    expect(
      AttributeSchemaDefSchema.safeParse([
        { key: "floorType", label: "地板", type: "select", required: true, options: ["木地板"], defaultValue: "塑胶" },
      ]).success,
    ).toBe(false);
  });

  it("SpaceNodeLayoutConfigSchema 校验行列边界、无重复与无格位重叠", () => {
    expect(
      SpaceNodeLayoutConfigSchema.safeParse({
        rows: 4,
        cols: 6,
        landmarks: [{ id: "lm-1", row: 0, col: 0, type: "ENTRANCE", label: "主入口" }],
        placements: [{ resourceId: "res-1", row: 1, col: 2 }],
      }).success,
    ).toBe(true);

    // 坐标越界拦截
    expect(
      SpaceNodeLayoutConfigSchema.safeParse({
        rows: 4,
        cols: 4,
        landmarks: [{ id: "lm-1", row: 4, col: 0, type: "WINDOW", label: "窗" }],
        placements: [],
      }).success,
    ).toBe(false);

    // 资源与地标格位重叠拦截
    expect(
      SpaceNodeLayoutConfigSchema.safeParse({
        rows: 4,
        cols: 4,
        landmarks: [{ id: "lm-1", row: 1, col: 1, type: "PILLAR", label: "柱" }],
        placements: [{ resourceId: "res-1", row: 1, col: 1 }],
      }).success,
    ).toBe(false);

    // 同一资源重复摆位拦截
    expect(
      SpaceNodeLayoutConfigSchema.safeParse({
        rows: 4,
        cols: 4,
        landmarks: [],
        placements: [
          { resourceId: "res-1", row: 0, col: 0 },
          { resourceId: "res-1", row: 0, col: 1 },
        ],
      }).success,
    ).toBe(false);
  });

  it("AnalyticsQuerySchema 与 DemoClockAdvanceRequestSchema 拦截非法范围", () => {
    expect(AnalyticsQuerySchema.safeParse({ days: "7", venueSlug: "badminton-west" }).success).toBe(true);
    expect(AnalyticsQuerySchema.safeParse({ days: "0" }).success).toBe(false);
    expect(AnalyticsQuerySchema.safeParse({ days: "31" }).success).toBe(false);

    expect(DemoClockAdvanceRequestSchema.safeParse({ deltaMinutes: 30 }).success).toBe(true);
    expect(DemoClockAdvanceRequestSchema.safeParse({ deltaMinutes: 0 }).success).toBe(false);
    expect(DemoClockAdvanceRequestSchema.safeParse({ deltaMinutes: -15 }).success).toBe(false);
    expect(DemoClockAdvanceRequestSchema.safeParse({ deltaMinutes: 43201 }).success).toBe(false);
  });

  it("API 统一响应辅助函数输出规范结构", () => {
    expect(createApiSuccess({ id: "res_1" })).toEqual({ ok: true, data: { id: "res_1" } });
    expect(createApiError("SLOT_CONFLICT", "时段已被占用")).toEqual({
      ok: false,
      error: { code: "SLOT_CONFLICT", message: "时段已被占用" },
    });
  });
});
