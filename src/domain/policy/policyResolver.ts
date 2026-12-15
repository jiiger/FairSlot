import {
  GLOBAL_CREDIT_BASELINE,
  MaterializedPathSchema,
  SpaceNodePolicyOverrideSchema,
  SpaceNodeSlugSchema,
  VenuePolicySchema,
  type NodeUnavailableReason,
  type SpaceNodePolicyOverride,
  type VenuePolicy,
} from "@/lib/contracts";
import { DomainError } from "@/domain/errors";

export interface NodeAvailabilityInput {
  venueIsActive: boolean;
  ancestorActiveFlags: ReadonlyArray<boolean>;
  nodeIsActive: boolean;
  resourceIsAvailable?: boolean;
}

export interface NodeAvailabilityResult {
  isEffectiveActive: boolean;
  isEffectiveAvailable: boolean;
  unavailableReason: NodeUnavailableReason;
}

function formatZodIssuePath(path: PropertyKey[]): string | undefined {
  if (path.length === 0) return undefined;
  return path.map(String).join(".");
}

function cloneVenuePolicy(policy: VenuePolicy): VenuePolicy {
  return {
    ...policy,
    quota: {
      ...policy.quota,
      weightRules: policy.quota.weightRules?.map((rule) => ({
        ...rule,
        daysOfWeek: [...rule.daysOfWeek],
      })),
    },
    fulfillment: { ...policy.fulfillment },
    credit: {
      ...policy.credit,
      cancelPenalty: { ...policy.credit.cancelPenalty },
    },
  };
}

/**
 * 校验物化路径格式（固定以 / 开头和结尾，每段符合 /^[a-z0-9-]+$/，防 LIKE 通配符与路径注入）
 */
export function assertValidMaterializedPath(path: string): string {
  const parsed = MaterializedPathSchema.safeParse(path);
  if (!parsed.success) {
    throw new DomainError("VALIDATION_ERROR", parsed.error.issues[0].message, "path");
  }
  return parsed.data;
}

/**
 * 构造空间节点物化路径（BR-SPACE-01）
 */
export function buildMaterializedPath(parentPath: string | null, slug: string): string {
  const parsedSlug = SpaceNodeSlugSchema.safeParse(slug);
  if (!parsedSlug.success) {
    throw new DomainError("VALIDATION_ERROR", parsedSlug.error.issues[0].message, "slug");
  }
  if (parentPath === null) {
    return `/${parsedSlug.data}/`;
  }
  const normalizedParent = assertValidMaterializedPath(parentPath);
  return `${normalizedParent}${parsedSlug.data}/`;
}

function validateBasePolicy(rawBasePolicy: unknown): VenuePolicy {
  const parsed = VenuePolicySchema.safeParse(rawBasePolicy);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DomainError(
      "VALIDATION_ERROR",
      issue.message,
      formatZodIssuePath(issue.path),
    );
  }
  return cloneVenuePolicy(parsed.data);
}

function parseOverrideOrThrow(rawOverride: unknown): SpaceNodePolicyOverride {
  const parsed = SpaceNodePolicyOverrideSchema.safeParse(rawOverride);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const isUnrecognizedKey = issue.code === "unrecognized_keys";
    throw new DomainError(
      isUnrecognizedKey ? "POLICY_VIOLATION" : "VALIDATION_ERROR",
      isUnrecognizedKey
        ? `禁止子节点覆盖受保护策略字段: ${issue.keys.join(", ")}`
        : issue.message,
      formatZodIssuePath(issue.path),
    );
  }
  return parsed.data;
}

function mergeQuotaOverride(
  current: VenuePolicy["quota"],
  overrideQuota: SpaceNodePolicyOverride["quota"],
): VenuePolicy["quota"] {
  if (!overrideQuota) return current;
  return {
    ...current,
    defaultWeight: overrideQuota.defaultWeight ?? current.defaultWeight,
    weightRules:
      overrideQuota.weightRules !== undefined
        ? overrideQuota.weightRules.map((rule) => ({
            ...rule,
            daysOfWeek: [...rule.daysOfWeek],
          }))
        : current.weightRules,
  };
}

function mergeFulfillmentOverride(
  current: VenuePolicy["fulfillment"],
  overrideFulfillment: SpaceNodePolicyOverride["fulfillment"],
): VenuePolicy["fulfillment"] {
  if (!overrideFulfillment) return current;
  return {
    ...current,
    checkinEarlyMinutes:
      overrideFulfillment.checkinEarlyMinutes ?? current.checkinEarlyMinutes,
    checkinGraceMinutes:
      overrideFulfillment.checkinGraceMinutes ?? current.checkinGraceMinutes,
    allowTempLeave:
      overrideFulfillment.allowTempLeave ?? current.allowTempLeave,
    tempLeaveMaxMinutes:
      overrideFulfillment.tempLeaveMaxMinutes ?? current.tempLeaveMaxMinutes,
    maxTempLeaveCount:
      overrideFulfillment.maxTempLeaveCount ?? current.maxTempLeaveCount,
  };
}

function mergeCreditOverride(
  current: VenuePolicy["credit"],
  overrideCredit: SpaceNodePolicyOverride["credit"],
): VenuePolicy["credit"] {
  if (!overrideCredit) return current;
  const floorScore = Math.max(
    current.minScoreToBook,
    GLOBAL_CREDIT_BASELINE.banThreshold,
  );
  if (
    overrideCredit.minScoreToBook !== undefined &&
    overrideCredit.minScoreToBook < floorScore
  ) {
    throw new DomainError(
      "POLICY_VIOLATION",
      `子节点准入信用分不能低于父级或平台底线 (${floorScore})`,
      "credit.minScoreToBook",
    );
  }
  return {
    ...current,
    minScoreToBook: overrideCredit.minScoreToBook ?? current.minScoreToBook,
    completedReward: overrideCredit.completedReward ?? current.completedReward,
    cancelPenalty: overrideCredit.cancelPenalty
      ? { ...overrideCredit.cancelPenalty }
      : current.cancelPenalty,
    noShowPenalty: overrideCredit.noShowPenalty ?? current.noShowPenalty,
    tempLeaveTimeoutPenalty:
      overrideCredit.tempLeaveTimeoutPenalty ?? current.tempLeaveTimeoutPenalty,
  };
}

function assertMergedTimeWindow(policy: VenuePolicy): void {
  const { openStartMinute, openEndMinute, slotDurationMinutes } = policy;
  if (openEndMinute <= openStartMinute) {
    throw new DomainError(
      "POLICY_VIOLATION",
      "合并后营业结束时间 openEndMinute 必须大于 openStartMinute",
      "openEndMinute",
    );
  }
  if (openStartMinute % slotDurationMinutes !== 0) {
    throw new DomainError(
      "POLICY_VIOLATION",
      `合并后 openStartMinute 必须整除槽粒度 ${slotDurationMinutes}`,
      "openStartMinute",
    );
  }
  if (openEndMinute % slotDurationMinutes !== 0) {
    throw new DomainError(
      "POLICY_VIOLATION",
      `合并后 openEndMinute 必须整除槽粒度 ${slotDurationMinutes}`,
      "openEndMinute",
    );
  }
}

/**
 * 执行单层白名单深合并（BR-SPACE-02 / BR-SPACE-03）
 */
export function mergeSinglePolicyOverride(
  current: VenuePolicy,
  rawOverride: unknown,
): VenuePolicy {
  if (rawOverride === null || rawOverride === undefined) {
    return current;
  }
  const override = parseOverrideOrThrow(rawOverride);
  const merged: VenuePolicy = {
    ...current,
    openStartMinute: override.openStartMinute ?? current.openStartMinute,
    openEndMinute: override.openEndMinute ?? current.openEndMinute,
    quota: mergeQuotaOverride(current.quota, override.quota),
    fulfillment: mergeFulfillmentOverride(current.fulfillment, override.fulfillment),
    credit: mergeCreditOverride(current.credit, override.credit),
  };
  assertMergedTimeWindow(merged);
  return merged;
}

/**
 * 沿 [场馆默认策略, ...祖先节点覆盖链] 递归解析节点有效策略（BR-SPACE-02 / BR-SPACE-03）
 */
export function resolveEffectivePolicy(
  rawBasePolicy: unknown,
  overrideChain: ReadonlyArray<unknown> = [],
): VenuePolicy {
  let effective = validateBasePolicy(rawBasePolicy);
  for (const rawOverride of overrideChain) {
    effective = mergeSinglePolicyOverride(effective, rawOverride);
  }
  return effective;
}

/**
 * 祖先链软停用穿透判定（BR-SPACE-04）
 */
export function resolveNodeAvailability(
  input: NodeAvailabilityInput,
): NodeAvailabilityResult {
  if (!input.venueIsActive) {
    return {
      isEffectiveActive: false,
      isEffectiveAvailable: false,
      unavailableReason: "VENUE_INACTIVE",
    };
  }
  if (input.ancestorActiveFlags.some((active) => !active)) {
    return {
      isEffectiveActive: false,
      isEffectiveAvailable: false,
      unavailableReason: "ANCESTOR_INACTIVE",
    };
  }
  if (!input.nodeIsActive) {
    return {
      isEffectiveActive: false,
      isEffectiveAvailable: false,
      unavailableReason: "NODE_INACTIVE",
    };
  }
  if (input.resourceIsAvailable === false) {
    return {
      isEffectiveActive: true,
      isEffectiveAvailable: false,
      unavailableReason: "RESOURCE_UNAVAILABLE",
    };
  }
  return {
    isEffectiveActive: true,
    isEffectiveAvailable: true,
    unavailableReason: null,
  };
}
