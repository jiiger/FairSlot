import { z } from "zod";
import { AttributeSchemaDefSchema, SpaceNodeSlugSchema } from "./attribute";
import { SpaceNodePolicyOverrideSchema, VenuePolicySchema } from "./policy";
import type { ResourceItemDto, SpaceTreeNodeDto, VenueSummaryDto } from "./venue";

const ResourceCodeSchema = z
  .string()
  .trim()
  .min(1, "资源编码不能为空")
  .max(32, "资源编码不能超过 32 位")
  .regex(/^[A-Za-z0-9_-]+$/, "资源编码仅允许字母、数字、下划线和连字符");

export const InitialZoneResourceDraftSchema = z
  .object({
    code: ResourceCodeSchema,
    name: z.string().trim().min(1, "资源名称不能为空").max(64),
    attributes: z.record(z.string(), z.unknown()),
  })
  .strict();

export const InitialZoneDraftSchema = z
  .object({
    slug: SpaceNodeSlugSchema,
    name: z.string().trim().min(1, "分区名称不能为空").max(64),
    nodeType: z.string().trim().min(1).max(32).default("ZONE"),
    policyOverride: SpaceNodePolicyOverrideSchema.optional(),
    resources: z.array(InitialZoneResourceDraftSchema).max(50).optional(),
  })
  .strict();

export const CreateVenueRequestSchema = z
  .object({
    slug: SpaceNodeSlugSchema,
    name: z.string().trim().min(1, "场馆名称不能为空").max(64),
    description: z.string().trim().max(300).optional().nullable(),
    scenarioType: z
      .string()
      .trim()
      .min(1, "场景类型不能为空")
      .max(32)
      .regex(/^[A-Z0-9_]+$/, "场景类型标识仅允许大写字母、数字与下划线"),
    defaultPolicy: VenuePolicySchema,
    attributeSchema: AttributeSchemaDefSchema,
    rootNodeName: z.string().trim().min(1).max(64).optional(),
    initialZones: z.array(InitialZoneDraftSchema).max(20).optional(),
  })
  .strict();

export type CreateVenueRequest = z.infer<typeof CreateVenueRequestSchema>;

export const UpdateVenueRequestSchema = z
  .object({
    name: z.string().trim().min(1, "场馆名称不能为空").max(64).optional(),
    description: z.string().trim().max(300).nullable().optional(),
    scenarioType: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[A-Z0-9_]+$/, "场景类型标识仅允许大写字母、数字与下划线")
      .optional(),
    isActive: z.boolean().optional(),
    defaultPolicy: VenuePolicySchema.optional(),
    attributeSchema: AttributeSchemaDefSchema.optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    message: "至少需要提供一个要更新的场馆字段",
  });

export type UpdateVenueRequest = z.infer<typeof UpdateVenueRequestSchema>;

export const CreateSpaceNodeRequestSchema = z
  .object({
    parentId: z.string().trim().min(1).nullable().optional(),
    slug: SpaceNodeSlugSchema,
    name: z.string().trim().min(1, "节点名称不能为空").max(64),
    nodeType: z.string().trim().min(1, "节点类型不能为空").max(32),
    policyOverride: SpaceNodePolicyOverrideSchema.nullable().optional(),
  })
  .strict();

export type CreateSpaceNodeRequest = z.infer<typeof CreateSpaceNodeRequestSchema>;

export const UpdateSpaceNodeRequestSchema = z
  .object({
    name: z.string().trim().min(1, "节点名称不能为空").max(64).optional(),
    nodeType: z.string().trim().min(1, "节点类型不能为空").max(32).optional(),
    policyOverride: SpaceNodePolicyOverrideSchema.nullable().optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    message: "至少需要提供一个要更新的空间节点字段",
  });

export type UpdateSpaceNodeRequest = z.infer<typeof UpdateSpaceNodeRequestSchema>;

export const CreateResourceRequestSchema = z
  .object({
    spaceNodeId: z.string().trim().min(1, "所属空间节点不能为空"),
    code: ResourceCodeSchema,
    name: z.string().trim().min(1, "资源名称不能为空").max(64),
    attributes: z.record(z.string(), z.unknown()),
  })
  .strict();

export type CreateResourceRequest = z.infer<typeof CreateResourceRequestSchema>;

export const UpdateResourceRequestSchema = z
  .object({
    name: z.string().trim().min(1, "资源名称不能为空").max(64).optional(),
    spaceNodeId: z.string().trim().min(1, "所属空间节点不能为空").optional(),
    attributes: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, {
    message: "至少需要提供一个要更新的资源字段",
  });

export type UpdateResourceRequest = z.infer<typeof UpdateResourceRequestSchema>;

export const MaintenanceActionRequestSchema = z
  .object({
    action: z.enum(["DISABLE", "ENABLE"]),
    evictActiveReservations: z.boolean().default(true),
    dryRun: z.boolean().default(false),
  })
  .strict();

export type MaintenanceActionRequest = z.infer<typeof MaintenanceActionRequestSchema>;

export interface AdminVenueMutationData {
  venue: VenueSummaryDto;
  createdNodeCount?: number;
  createdResourceCount?: number;
}

export interface AdminSpaceNodeMutationData {
  node: SpaceTreeNodeDto;
}

export interface AdminResourceMutationData {
  resource: ResourceItemDto;
}

export interface MaintenanceAffectedReservationSummary {
  id: string;
  resourceCode: string;
  resourceName: string;
  userName: string;
  bookingDate: string;
  status: string;
}

export interface MaintenanceActionData {
  targetType: "RESOURCE" | "SPACE_NODE";
  targetId: string;
  targetName: string;
  action: "DISABLE" | "ENABLE";
  dryRun: boolean;
  isEffectiveActiveAfter: boolean;
  affectedResourceCount: number;
  activeReservationCount: number;
  activeWaitlistCount: number;
  evictedReservationCount: number;
  cancelledWaitlistCount: number;
  affectedReservations: MaintenanceAffectedReservationSummary[];
}
