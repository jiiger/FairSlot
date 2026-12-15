import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import {
  assertValidMaterializedPath,
  buildMaterializedPath,
  mergeSinglePolicyOverride,
  resolveEffectivePolicy,
  resolveNodeAvailability,
} from "@/domain/policy/policyResolver";
import type { VenuePolicy } from "@/lib/contracts";

function createBaseLibraryPolicy(): VenuePolicy {
  return {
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
      defaultWeight: 1,
      weightRules: [
        { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 1080, endMinute: 1320, weight: 2 },
      ],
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
      cancelPenalty: {
        over24h: 0,
        between2hAnd24h: 5,
        under2h: 10,
      },
      noShowPenalty: 20,
      tempLeaveTimeoutPenalty: 20,
    },
  };
}

describe("PolicyResolver - 物化路径与 slug 防注入 (BR-SPACE-01)", () => {
  it("应正确构造根节点与多层级子节点物化路径", () => {
    const root = buildMaterializedPath(null, "lib");
    const floor = buildMaterializedPath(root, "3f");
    const zone = buildMaterializedPath(floor, "exam-zone-1");

    expect(root).toBe("/lib/");
    expect(floor).toBe("/lib/3f/");
    expect(zone).toBe("/lib/3f/exam-zone-1/");
  });

  it("应拦截非法 slug（大写、下划线、斜杠、LIKE 通配符、空串）", () => {
    for (const badSlug of ["", "3F", "zone_a", "a/b", "a%b", "a b", "a".repeat(65)]) {
      expect(() => buildMaterializedPath("/lib/", badSlug)).toThrowError(DomainError);
    }
  });

  it("应拦截非法父路径格式", () => {
    for (const badPath of ["", "lib/", "/lib", "//", "/lib/3F/", "/lib/%/"]) {
      expect(() => assertValidMaterializedPath(badPath)).toThrowError(DomainError);
      expect(() => buildMaterializedPath(badPath, "quiet")).toThrowError(DomainError);
    }
  });
});

describe("PolicyResolver - 白名单递归深合并与不变量校验 (BR-SPACE-02 / BR-SPACE-03)", () => {
  it("无覆盖或覆盖为 null/undefined/{} 时应返回隔离深拷贝的基础策略", () => {
    const base = createBaseLibraryPolicy();
    const resolved = resolveEffectivePolicy(base, [null, undefined, {}]);

    expect(resolved).toEqual(base);
    // 验证深拷贝隔离，不污染原始入参
    resolved.credit.cancelPenalty.under2h = 99;
    expect(base.credit.cancelPenalty.under2h).toBe(10);
  });

  it("应支持沿祖先链逐层白名单深合并，嵌套字段局部覆盖且 weightRules 整体替换", () => {
    const base = createBaseLibraryPolicy();
    const resolved = resolveEffectivePolicy(base, [
      {
        openStartMinute: 540,
        fulfillment: {
          checkinEarlyMinutes: 10,
          checkinGraceMinutes: 20,
          tempLeaveMaxMinutes: 20,
          maxTempLeaveCount: 1,
        },
        credit: {
          minScoreToBook: 70,
          completedReward: 3,
          noShowPenalty: 25,
          tempLeaveTimeoutPenalty: 25,
        },
      },
      {
        openEndMinute: 1260,
        quota: {
          defaultWeight: 2,
          weightRules: [{ daysOfWeek: [6, 7], startMinute: 540, endMinute: 1260, weight: 3 }],
        },
        fulfillment: {
          allowTempLeave: false,
        },
        credit: {
          minScoreToBook: 80,
          cancelPenalty: { over24h: 0, between2hAnd24h: 8, under2h: 15 },
        },
      },
    ]);

    expect(resolved.openStartMinute).toBe(540);
    expect(resolved.openEndMinute).toBe(1260);
    expect(resolved.slotDurationMinutes).toBe(30);
    expect(resolved.quota.mode).toBe("DURATION_QUOTA");
    expect(resolved.quota.defaultWeight).toBe(2);
    expect(resolved.quota.weightRules).toEqual([
      { daysOfWeek: [6, 7], startMinute: 540, endMinute: 1260, weight: 3 },
    ]);
    expect(resolved.fulfillment.allowTempLeave).toBe(false);
    expect(resolved.fulfillment.checkinEarlyMinutes).toBe(10);
    expect(resolved.fulfillment.checkinGraceMinutes).toBe(20);
    expect(resolved.fulfillment.tempLeaveMaxMinutes).toBe(20);
    expect(resolved.fulfillment.maxTempLeaveCount).toBe(1);
    expect(resolved.credit.minScoreToBook).toBe(80);
    expect(resolved.credit.completedReward).toBe(3);
    expect(resolved.credit.cancelPenalty).toEqual({
      over24h: 0,
      between2hAnd24h: 8,
      under2h: 15,
    });
    expect(resolved.credit.noShowPenalty).toBe(25);
    expect(resolved.credit.tempLeaveTimeoutPenalty).toBe(25);
  });

  it("在 quota/fulfillment/credit 仅覆盖部分字段时应保留父级其余字段", () => {
    const base = createBaseLibraryPolicy();
    const resolved = mergeSinglePolicyOverride(base, {
      quota: { defaultWeight: 3 },
      fulfillment: { allowTempLeave: false },
      credit: { minScoreToBook: 60 },
    });

    expect(resolved.quota.weightRules).toEqual(base.quota.weightRules);
    expect(resolved.fulfillment.checkinGraceMinutes).toBe(15);
    expect(resolved.credit.minScoreToBook).toBe(60);
    expect(resolved.credit.cancelPenalty).toEqual(base.credit.cancelPenalty);

    // 反向局部覆盖：仅覆盖 weightRules 与 noShowPenalty，沿用父级 defaultWeight 与 minScoreToBook
    const resolvedReverse = mergeSinglePolicyOverride(base, {
      quota: {
        weightRules: [{ daysOfWeek: [7], startMinute: 600, endMinute: 720, weight: 4 }],
      },
      credit: { noShowPenalty: 35 },
    });
    expect(resolvedReverse.quota.defaultWeight).toBe(base.quota.defaultWeight);
    expect(resolvedReverse.credit.minScoreToBook).toBe(base.credit.minScoreToBook);
    expect(resolvedReverse.credit.noShowPenalty).toBe(35);
  });

  it("应物理拒绝子节点覆写白名单外受保护字段（slotDurationMinutes / quota.mode / 总额上限 / 候补窗口）", () => {
    const base = createBaseLibraryPolicy();
    const forbiddenOverrides = [
      { slotDurationMinutes: 60 },
      { timezone: "UTC" },
      { quota: { mode: "WEIGHTED_QUOTA" } },
      { quota: { dailyMaxMinutes: 600 } },
      { quota: { maxActiveReservations: 5 } },
      { fulfillment: { waitlistHoldMinutes: 5 } },
      { fulfillment: { waitlistCutoffMinutes: 15 } },
    ];

    for (const override of forbiddenOverrides) {
      try {
        resolveEffectivePolicy(base, [override]);
        expect.unreachable("应抛出 POLICY_VIOLATION");
      } catch (err) {
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe("POLICY_VIOLATION");
      }
    }
  });

  it("应拦截无效基础策略与无效覆写类型（VALIDATION_ERROR）", () => {
    expect(() => resolveEffectivePolicy("not-an-object", [])).toThrowError(DomainError);
    expect(() => resolveEffectivePolicy({ invalid: true }, [])).toThrowError(DomainError);

    const base = createBaseLibraryPolicy();
    delete base.quota.weightRules;
    const resolvedNoRules = resolveEffectivePolicy(base);
    expect(resolvedNoRules.quota.weightRules).toBeUndefined();

    try {
      resolveEffectivePolicy(base, [{ credit: { minScoreToBook: 50 } }]);
      expect.unreachable("低于 60 应抛出 VALIDATION_ERROR");
    } catch (err) {
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe("VALIDATION_ERROR");
    }
  });

  it("应执行信用门槛只紧不松：允许等于父级，严禁低于父级", () => {
    const base = createBaseLibraryPolicy();
    const equalResolved = resolveEffectivePolicy(base, [
      { credit: { minScoreToBook: 80 } },
      { credit: { minScoreToBook: 80 } },
    ]);
    expect(equalResolved.credit.minScoreToBook).toBe(80);

    try {
      resolveEffectivePolicy(base, [
        { credit: { minScoreToBook: 80 } },
        { credit: { minScoreToBook: 79 } },
      ]);
      expect.unreachable("下调准入分应抛出 POLICY_VIOLATION");
    } catch (err) {
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe("POLICY_VIOLATION");
      expect((err as DomainError).field).toBe("credit.minScoreToBook");
    }
  });

  it("应校验合并后营业时间窗反转与槽粒度整除不变量", () => {
    const base = createBaseLibraryPolicy();

    // 仅覆盖 openStartMinute 导致 openStart >= openEnd
    expect(() =>
      resolveEffectivePolicy(base, [{ openStartMinute: 1320 }]),
    ).toThrowError(DomainError);

    // openStartMinute 未整除 30
    expect(() =>
      resolveEffectivePolicy(base, [{ openStartMinute: 495 }]),
    ).toThrowError(DomainError);

    // openEndMinute 未整除 30
    expect(() =>
      resolveEffectivePolicy(base, [{ openEndMinute: 1305 }]),
    ).toThrowError(DomainError);
  });
});

describe("PolicyResolver - 祖先链软停用穿透判定 (BR-SPACE-04)", () => {
  it("当场馆、祖先、当前节点与资源全部启用时返回可用", () => {
    expect(
      resolveNodeAvailability({
        venueIsActive: true,
        ancestorActiveFlags: [true, true],
        nodeIsActive: true,
        resourceIsAvailable: true,
      }),
    ).toEqual({
      isEffectiveActive: true,
      isEffectiveAvailable: true,
      unavailableReason: null,
    });
  });

  it("应按优先级短路判定 VENUE_INACTIVE / ANCESTOR_INACTIVE / NODE_INACTIVE / RESOURCE_UNAVAILABLE", () => {
    expect(
      resolveNodeAvailability({
        venueIsActive: false,
        ancestorActiveFlags: [false],
        nodeIsActive: false,
        resourceIsAvailable: false,
      }),
    ).toEqual({
      isEffectiveActive: false,
      isEffectiveAvailable: false,
      unavailableReason: "VENUE_INACTIVE",
    });

    expect(
      resolveNodeAvailability({
        venueIsActive: true,
        ancestorActiveFlags: [true, false],
        nodeIsActive: true,
        resourceIsAvailable: true,
      }),
    ).toEqual({
      isEffectiveActive: false,
      isEffectiveAvailable: false,
      unavailableReason: "ANCESTOR_INACTIVE",
    });

    expect(
      resolveNodeAvailability({
        venueIsActive: true,
        ancestorActiveFlags: [true],
        nodeIsActive: false,
        resourceIsAvailable: true,
      }),
    ).toEqual({
      isEffectiveActive: false,
      isEffectiveAvailable: false,
      unavailableReason: "NODE_INACTIVE",
    });

    expect(
      resolveNodeAvailability({
        venueIsActive: true,
        ancestorActiveFlags: [true],
        nodeIsActive: true,
        resourceIsAvailable: false,
      }),
    ).toEqual({
      isEffectiveActive: true,
      isEffectiveAvailable: false,
      unavailableReason: "RESOURCE_UNAVAILABLE",
    });
  });
});
