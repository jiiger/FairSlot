import { z } from "zod";
import { GLOBAL_CREDIT_BASELINE } from "./credit";

export const SlotDurationMinutesSchema = z.union([z.literal(30), z.literal(60)]);
export type SlotDurationMinutes = z.infer<typeof SlotDurationMinutesSchema>;

export const QuotaModeSchema = z.enum(["WEIGHTED_QUOTA", "DURATION_QUOTA"]);
export type QuotaMode = z.infer<typeof QuotaModeSchema>;

export const WeightRuleSchema = z
  .object({
    /** ISO 1..7（周一=1，周日=7）；多规则重叠时取 max(weight) */
    daysOfWeek: z.array(z.number().int().min(1).max(7)).min(1),
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(1440),
    weight: z.number().int().min(1).max(100),
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (rule.endMinute <= rule.startMinute) {
      ctx.addIssue({
        code: "custom",
        path: ["endMinute"],
        message: "分时规则 endMinute 必须大于 startMinute",
      });
    }
  });

export type WeightRule = z.infer<typeof WeightRuleSchema>;

export const CancelPenaltySchema = z
  .object({
    over24h: z.number().int().min(0).max(100),
    between2hAnd24h: z.number().int().min(0).max(100),
    under2h: z.number().int().min(0).max(100),
  })
  .strict();

export type CancelPenalty = z.infer<typeof CancelPenaltySchema>;

export const VenueQuotaPolicySchema = z
  .object({
    mode: QuotaModeSchema,
    weeklyPointLimit: z.number().int().min(1).optional(),
    dailyMaxMinutes: z.number().int().min(30).max(1440).optional(),
    maxActiveReservations: z.number().int().min(1).max(20),
    defaultWeight: z.number().int().min(1).max(100).optional(),
    weightRules: z.array(WeightRuleSchema).optional(),
  })
  .strict();

export const VenueFulfillmentPolicySchema = z
  .object({
    checkinEarlyMinutes: z.number().int().min(0).max(120),
    checkinGraceMinutes: z.number().int().min(1).max(120),
    allowTempLeave: z.boolean(),
    tempLeaveMaxMinutes: z.number().int().min(1).max(240),
    maxTempLeaveCount: z.number().int().min(0).max(10),
    minRewardFulfillMinutes: z.number().int().min(0).max(240),
    waitlistHoldMinutes: z.number().int().min(1).max(60),
    waitlistCutoffMinutes: z.number().int().min(11).max(240),
  })
  .strict();

export const VenueCreditPolicySchema = z
  .object({
    minScoreToBook: z
      .number()
      .int()
      .min(GLOBAL_CREDIT_BASELINE.banThreshold)
      .max(GLOBAL_CREDIT_BASELINE.maxScore),
    completedReward: z.number().int().min(0).max(GLOBAL_CREDIT_BASELINE.dailyRewardCap),
    cancelPenalty: CancelPenaltySchema,
    noShowPenalty: z.number().int().min(0).max(100),
    tempLeaveTimeoutPenalty: z.number().int().min(0).max(100),
  })
  .strict();

/**
 * Venue.defaultPolicy 完整策略契约
 */
export const VenuePolicySchema = z
  .object({
    timezone: z.literal("Asia/Shanghai"),
    slotDurationMinutes: SlotDurationMinutesSchema,
    openStartMinute: z.number().int().min(0).max(1410),
    openEndMinute: z.number().int().min(30).max(1440),
    maxAdvanceDays: z.number().int().min(0).max(30),
    minPickupRemainingMinutes: z.number().int().min(1).max(60),
    quota: VenueQuotaPolicySchema,
    fulfillment: VenueFulfillmentPolicySchema,
    credit: VenueCreditPolicySchema,
  })
  .strict()
  .superRefine((policy, ctx) => {
    const { slotDurationMinutes, openStartMinute, openEndMinute } = policy;

    if (openEndMinute <= openStartMinute) {
      ctx.addIssue({
        code: "custom",
        path: ["openEndMinute"],
        message: "营业结束时间 openEndMinute 必须大于 openStartMinute",
      });
    }
    if (openStartMinute % slotDurationMinutes !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["openStartMinute"],
        message: `openStartMinute 必须整除 slotDurationMinutes (${slotDurationMinutes})`,
      });
    }
    if (openEndMinute % slotDurationMinutes !== 0) {
      ctx.addIssue({
        code: "custom",
        path: ["openEndMinute"],
        message: `openEndMinute 必须整除 slotDurationMinutes (${slotDurationMinutes})`,
      });
    }
    if (policy.minPickupRemainingMinutes > slotDurationMinutes) {
      ctx.addIssue({
        code: "custom",
        path: ["minPickupRemainingMinutes"],
        message: "首槽捡漏最少剩余时长不能超过单槽时长 slotDurationMinutes",
      });
    }
    if (policy.quota.mode === "WEIGHTED_QUOTA" && policy.quota.weeklyPointLimit === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["quota", "weeklyPointLimit"],
        message: "WEIGHTED_QUOTA 模式下必须配置 weeklyPointLimit",
      });
    }
    if (policy.quota.mode === "DURATION_QUOTA") {
      if (policy.quota.dailyMaxMinutes === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["quota", "dailyMaxMinutes"],
          message: "DURATION_QUOTA 模式下必须配置 dailyMaxMinutes",
        });
      } else if (policy.quota.dailyMaxMinutes < slotDurationMinutes) {
        ctx.addIssue({
          code: "custom",
          path: ["quota", "dailyMaxMinutes"],
          message: "dailyMaxMinutes 不能小于单槽时长 slotDurationMinutes",
        });
      }
    }
    if (policy.fulfillment.waitlistCutoffMinutes < policy.fulfillment.waitlistHoldMinutes + 10) {
      ctx.addIssue({
        code: "custom",
        path: ["fulfillment", "waitlistCutoffMinutes"],
        message: "waitlistCutoffMinutes 必须 >= waitlistHoldMinutes + 10",
      });
    }
  });

export type VenuePolicy = z.infer<typeof VenuePolicySchema>;

/**
 * SpaceNode.policyOverride 显式受控白名单契约
 * 严禁子节点覆盖 slotDurationMinutes、quota.mode、场馆配额总额上限或候补窗口参数
 */
export const SpaceNodePolicyOverrideSchema = z
  .object({
    openStartMinute: z.number().int().min(0).max(1410).optional(),
    openEndMinute: z.number().int().min(30).max(1440).optional(),
    quota: z
      .object({
        defaultWeight: z.number().int().min(1).max(100).optional(),
        weightRules: z.array(WeightRuleSchema).optional(),
      })
      .strict()
      .optional(),
    fulfillment: z
      .object({
        checkinEarlyMinutes: z.number().int().min(0).max(120).optional(),
        checkinGraceMinutes: z.number().int().min(1).max(120).optional(),
        allowTempLeave: z.boolean().optional(),
        tempLeaveMaxMinutes: z.number().int().min(1).max(240).optional(),
        maxTempLeaveCount: z.number().int().min(0).max(10).optional(),
      })
      .strict()
      .optional(),
    credit: z
      .object({
        minScoreToBook: z
          .number()
          .int()
          .min(GLOBAL_CREDIT_BASELINE.banThreshold)
          .max(GLOBAL_CREDIT_BASELINE.maxScore)
          .optional(),
        completedReward: z.number().int().min(0).max(GLOBAL_CREDIT_BASELINE.dailyRewardCap).optional(),
        cancelPenalty: CancelPenaltySchema.optional(),
        noShowPenalty: z.number().int().min(0).max(100).optional(),
        tempLeaveTimeoutPenalty: z.number().int().min(0).max(100).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((override, ctx) => {
    if (
      override.openStartMinute !== undefined &&
      override.openEndMinute !== undefined &&
      override.openEndMinute <= override.openStartMinute
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["openEndMinute"],
        message: "覆盖配置中 openEndMinute 必须大于 openStartMinute",
      });
    }
  });

export type SpaceNodePolicyOverride = z.infer<typeof SpaceNodePolicyOverrideSchema>;
