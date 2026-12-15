import { z } from "zod";
import type { AttributeSchemaDef } from "./attribute";
import type { SpaceNodePolicyOverride, VenuePolicy } from "./policy";

export const MATERIALIZED_PATH_REGEX = /^\/(?:[a-z0-9-]+\/)+$/;

export const MaterializedPathSchema = z
  .string()
  .min(3, "空间路径不能为空")
  .max(512, "空间路径长度不能超过 512")
  .regex(MATERIALIZED_PATH_REGEX, "空间路径必须以 / 开头和结尾，且每段仅允许小写字母、数字和连字符");

export type AttributePrimitiveValue = boolean | string | number;

export interface NumberRangeFilter {
  min?: number;
  max?: number;
}

export type AttributeFilterValue = boolean | string | NumberRangeFilter;
export type AttributeFilterMap = Record<string, AttributeFilterValue>;

export type NodeUnavailableReason =
  | "VENUE_INACTIVE"
  | "ANCESTOR_INACTIVE"
  | "NODE_INACTIVE"
  | "RESOURCE_UNAVAILABLE"
  | null;

export interface VenueSummaryDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  scenarioType: string;
  isActive: boolean;
  defaultPolicy: VenuePolicy;
  attributeSchema: AttributeSchemaDef;
  resourceCount: number;
  spaceNodeCount: number;
}

export interface SpaceTreeNodeDto {
  id: string;
  parentId: string | null;
  slug: string;
  name: string;
  nodeType: string;
  path: string;
  depth: number;
  isActive: boolean;
  isEffectiveActive: boolean;
  inactiveReason: NodeUnavailableReason;
  policyOverride: SpaceNodePolicyOverride | null;
  hasPolicyOverride: boolean;
  effectivePolicy: VenuePolicy;
  directResourceCount: number;
  totalResourceCount: number;
  children: SpaceTreeNodeDto[];
}

export interface ResourceEffectivePolicySummary {
  slotDurationMinutes: 30 | 60;
  openStartMinute: number;
  openEndMinute: number;
  quotaMode: VenuePolicy["quota"]["mode"];
  defaultWeight: number | null;
  allowTempLeave: boolean;
  maxTempLeaveCount: number;
  minScoreToBook: number;
}

export interface ResourceItemDto {
  id: string;
  code: string;
  name: string;
  spaceNodeId: string;
  spaceNodeName: string;
  spacePath: string;
  spaceBreadcrumb: string[];
  attributes: Record<string, AttributePrimitiveValue>;
  isAvailable: boolean;
  isEffectiveAvailable: boolean;
  unavailableReason: NodeUnavailableReason;
  effectivePolicySummary: ResourceEffectivePolicySummary;
}

export interface VenuesListData {
  venues: VenueSummaryDto[];
}

export interface VenueTreeData {
  venue: VenueSummaryDto;
  tree: SpaceTreeNodeDto[];
}

export interface VenueResourcesData {
  venueSlug: string;
  appliedNodePath: string | null;
  total: number;
  resources: ResourceItemDto[];
}
