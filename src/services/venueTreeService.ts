import { Prisma } from "@prisma/client";
import {
  matchesAttributeFilters,
  normalizeHistoricalAttributes,
  parseAttributeFilters,
  validateAttributeSchema,
} from "@/domain/attribute/attributeSchemaValidator";
import { DomainError } from "@/domain/errors";
import {
  assertValidMaterializedPath,
  resolveEffectivePolicy,
  resolveNodeAvailability,
} from "@/domain/policy/policyResolver";
import {
  SpaceNodePolicyOverrideSchema,
  type ApiErrorCode,
  type AttributeSchemaDef,
  type ResourceEffectivePolicySummary,
  type ResourceItemDto,
  type SpaceNodePolicyOverride,
  type SpaceTreeNodeDto,
  type VenuePolicy,
  type VenueResourcesData,
  type VenuesListData,
  type VenueSummaryDto,
  type VenueTreeData,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";

export class ServiceError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ServiceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function toServiceError(error: unknown): ServiceError {
  if (error instanceof ServiceError) {
    return error;
  }
  if (error instanceof DomainError) {
    return new ServiceError(
      error.code === "POLICY_VIOLATION" ? 422 : 400,
      error.code,
      error.message,
      error.field ? { field: error.field } : undefined,
    );
  }
  throw error;
}

interface RawSpaceNodeRow {
  id: string;
  parentId: string | null;
  slug: string;
  name: string;
  nodeType: string;
  path: string;
  depth: number;
  policyOverride: Prisma.JsonValue | null;
  isActive: boolean;
  directResourceCount: number;
}

interface ResolvedSpaceNodeMeta {
  node: RawSpaceNodeRow;
  breadcrumb: string[];
  policyOverride: SpaceNodePolicyOverride | null;
  effectivePolicy: VenuePolicy;
  isEffectiveActive: boolean;
  inactiveReason: ReturnType<typeof resolveNodeAvailability>["unavailableReason"];
}

function parseOptionalOverride(raw: Prisma.JsonValue | null): SpaceNodePolicyOverride | null {
  if (raw === null || raw === undefined) return null;
  const parsed = SpaceNodePolicyOverrideSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function toEffectivePolicySummary(policy: VenuePolicy): ResourceEffectivePolicySummary {
  return {
    slotDurationMinutes: policy.slotDurationMinutes,
    openStartMinute: policy.openStartMinute,
    openEndMinute: policy.openEndMinute,
    quotaMode: policy.quota.mode,
    defaultWeight: policy.quota.defaultWeight ?? null,
    allowTempLeave: policy.fulfillment.allowTempLeave,
    maxTempLeaveCount: policy.fulfillment.maxTempLeaveCount,
    minScoreToBook: policy.credit.minScoreToBook,
  };
}

function resolveVenueSpaceNodes(
  venueIsActive: boolean,
  defaultPolicy: VenuePolicy,
  rows: RawSpaceNodeRow[],
): {
  metaById: Map<string, ResolvedSpaceNodeMeta>;
  tree: SpaceTreeNodeDto[];
} {
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const metaById = new Map<string, ResolvedSpaceNodeMeta>();

  const getAncestors = (row: RawSpaceNodeRow): RawSpaceNodeRow[] => {
    const chain: RawSpaceNodeRow[] = [];
    let currentParentId = row.parentId;
    while (currentParentId) {
      const parent = rowById.get(currentParentId);
      if (!parent) break;
      chain.unshift(parent);
      currentParentId = parent.parentId;
    }
    return chain;
  };

  for (const row of rows) {
    const ancestors = getAncestors(row);
    const overrideChain = [
      ...ancestors.map((a) => a.policyOverride),
      row.policyOverride,
    ];
    const effectivePolicy = resolveEffectivePolicy(defaultPolicy, overrideChain);
    const availability = resolveNodeAvailability({
      venueIsActive,
      ancestorActiveFlags: ancestors.map((a) => a.isActive),
      nodeIsActive: row.isActive,
    });
    metaById.set(row.id, {
      node: row,
      breadcrumb: [...ancestors.map((a) => a.name), row.name],
      policyOverride: parseOptionalOverride(row.policyOverride),
      effectivePolicy,
      isEffectiveActive: availability.isEffectiveActive,
      inactiveReason: availability.unavailableReason,
    });
  }

  const dtoById = new Map<string, SpaceTreeNodeDto>();
  const roots: SpaceTreeNodeDto[] = [];

  for (const row of rows) {
    const meta = metaById.get(row.id)!;
    dtoById.set(row.id, {
      id: row.id,
      parentId: row.parentId,
      slug: row.slug,
      name: row.name,
      nodeType: row.nodeType,
      path: row.path,
      depth: row.depth,
      isActive: row.isActive,
      isEffectiveActive: meta.isEffectiveActive,
      inactiveReason: meta.inactiveReason,
      policyOverride: meta.policyOverride,
      hasPolicyOverride: meta.policyOverride !== null && Object.keys(meta.policyOverride).length > 0,
      effectivePolicy: meta.effectivePolicy,
      directResourceCount: row.directResourceCount,
      totalResourceCount: row.directResourceCount,
      children: [],
    });
  }

  for (const row of rows) {
    const dto = dtoById.get(row.id)!;
    if (row.parentId && dtoById.has(row.parentId)) {
      dtoById.get(row.parentId)!.children.push(dto);
    } else {
      roots.push(dto);
    }
  }

  const accumulateCounts = (node: SpaceTreeNodeDto): number => {
    let total = node.directResourceCount;
    for (const child of node.children) {
      total += accumulateCounts(child);
    }
    node.totalResourceCount = total;
    return total;
  };
  for (const root of roots) {
    accumulateCounts(root);
  }

  return { metaById, tree: roots };
}

function buildVenueSummary(venue: {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  scenarioType: string;
  isActive: boolean;
  defaultPolicy: Prisma.JsonValue;
  attributeSchema: Prisma.JsonValue;
  _count: { resources: number; spaceNodes: number };
}): VenueSummaryDto {
  const defaultPolicy = resolveEffectivePolicy(venue.defaultPolicy, []);
  const attributeSchema: AttributeSchemaDef = validateAttributeSchema(venue.attributeSchema);
  return {
    id: venue.id,
    slug: venue.slug,
    name: venue.name,
    description: venue.description,
    scenarioType: venue.scenarioType,
    isActive: venue.isActive,
    defaultPolicy,
    attributeSchema,
    resourceCount: venue._count.resources,
    spaceNodeCount: venue._count.spaceNodes,
  };
}

/**
 * 获取场馆列表（默认仅启用场馆）
 */
export async function listVenues(options?: {
  includeInactive?: boolean;
}): Promise<VenuesListData> {
  const venues = await prisma.venue.findMany({
    where: options?.includeInactive ? undefined : { isActive: true },
    orderBy: [{ createdAt: "asc" }, { slug: "asc" }],
    include: {
      _count: {
        select: {
          resources: true,
          spaceNodes: true,
        },
      },
    },
  });

  return {
    venues: venues.map(buildVenueSummary),
  };
}

/**
 * 获取指定场馆完整空间树与各节点有效策略（2 次查询无 N+1）
 */
export async function getVenueTree(venueSlug: string): Promise<VenueTreeData> {
  const venue = await prisma.venue.findUnique({
    where: { slug: venueSlug },
    include: {
      _count: {
        select: {
          resources: true,
          spaceNodes: true,
        },
      },
    },
  });

  if (!venue) {
    throw new ServiceError(404, "NOT_FOUND", `未找到场馆 "${venueSlug}"`);
  }

  const summary = buildVenueSummary(venue);
  const rawNodes = await prisma.spaceNode.findMany({
    where: { venueId: venue.id },
    orderBy: [{ depth: "asc" }, { path: "asc" }],
    include: {
      _count: {
        select: { resources: true },
      },
    },
  });

  const rows: RawSpaceNodeRow[] = rawNodes.map((n) => ({
    id: n.id,
    parentId: n.parentId,
    slug: n.slug,
    name: n.name,
    nodeType: n.nodeType,
    path: n.path,
    depth: n.depth,
    policyOverride: n.policyOverride,
    isActive: n.isActive,
    directResourceCount: n._count.resources,
  }));

  const { tree } = resolveVenueSpaceNodes(summary.isActive, summary.defaultPolicy, rows);
  return { venue: summary, tree };
}

interface RawResourceQueryRow {
  id: string;
  code: string;
  name: string;
  spaceNodeId: string;
  attributes: Prisma.JsonValue;
  isAvailable: boolean;
}

/**
 * 子树前缀（text_pattern_ops） + JSONB 动态属性（GIN @>）组合检索资源（BR-SPACE-07 / BR-SPACE-08）
 */
export async function searchVenueResources(input: {
  venueSlug: string;
  nodePath?: string | null;
  rawFilters?: unknown;
  onlyAvailable?: boolean;
}): Promise<VenueResourcesData> {
  try {
    const venue = await prisma.venue.findUnique({
      where: { slug: input.venueSlug },
    });

    if (!venue) {
      throw new ServiceError(404, "NOT_FOUND", `未找到场馆 "${input.venueSlug}"`);
    }

    const defaultPolicy = resolveEffectivePolicy(venue.defaultPolicy, []);
    const attributeSchema = validateAttributeSchema(venue.attributeSchema);
    const parsedFilters = parseAttributeFilters(attributeSchema, input.rawFilters);

    let appliedNodePath: string | null = null;
    if (input.nodePath !== undefined && input.nodePath !== null && input.nodePath.trim() !== "") {
      appliedNodePath = assertValidMaterializedPath(input.nodePath.trim());
      const targetNode = await prisma.spaceNode.findUnique({
        where: {
          venueId_path: {
            venueId: venue.id,
            path: appliedNodePath,
          },
        },
        select: { id: true },
      });
      if (!targetNode) {
        throw new ServiceError(
          404,
          "NOT_FOUND",
          `场馆 "${input.venueSlug}" 下不存在空间节点 "${appliedNodePath}"`,
        );
      }
    }

    const rawNodes = await prisma.spaceNode.findMany({
      where: { venueId: venue.id },
      orderBy: [{ depth: "asc" }, { path: "asc" }],
    });
    const nodeRows: RawSpaceNodeRow[] = rawNodes.map((n) => ({
      id: n.id,
      parentId: n.parentId,
      slug: n.slug,
      name: n.name,
      nodeType: n.nodeType,
      path: n.path,
      depth: n.depth,
      policyOverride: n.policyOverride,
      isActive: n.isActive,
      directResourceCount: 0,
    }));
    const { metaById } = resolveVenueSpaceNodes(venue.isActive, defaultPolicy, nodeRows);

    // 组合 SQL：使用 LIKE 'path%' 命中 SpaceNode_venueId_path_prefix_idx (text_pattern_ops)，
    // 仅将与 defaultValue 不同的精确等值项下推 attributes @> $json::jsonb 命中 GIN 索引，
    // 等于 defaultValue 的筛选项交由 normalizeHistoricalAttributes + matchesAttributeFilters 兜底，避免漏召回历史缺失键资源
    const conditions: Prisma.Sql[] = [Prisma.sql`r."venueId" = ${venue.id}`];
    if (appliedNodePath) {
      const likePattern = `${appliedNodePath}%`;
      conditions.push(Prisma.sql`sn."path" LIKE ${likePattern}`);
    }
    if (Object.keys(parsedFilters.ginPushdownMatches).length > 0) {
      const exactJson = JSON.stringify(parsedFilters.ginPushdownMatches);
      conditions.push(Prisma.sql`r."attributes" @> ${exactJson}::jsonb`);
    }

    const whereClause = Prisma.join(conditions, " AND ");
    const candidateRows = await prisma.$queryRaw<RawResourceQueryRow[]>(Prisma.sql`
      SELECT
        r."id",
        r."code",
        r."name",
        r."spaceNodeId",
        r."attributes",
        r."isAvailable"
      FROM "Resource" r
      INNER JOIN "SpaceNode" sn ON sn."id" = r."spaceNodeId"
      WHERE ${whereClause}
      ORDER BY sn."path" ASC, r."code" ASC
    `);

    const resources: ResourceItemDto[] = [];
    for (const row of candidateRows) {
      const nodeMeta = metaById.get(row.spaceNodeId);
      if (!nodeMeta) continue;

      const normalizedAttrs = normalizeHistoricalAttributes(attributeSchema, row.attributes);
      if (!matchesAttributeFilters(normalizedAttrs, parsedFilters)) {
        continue;
      }

      const isEffectiveAvailable = nodeMeta.isEffectiveActive && row.isAvailable;
      const unavailableReason = !nodeMeta.isEffectiveActive
        ? nodeMeta.inactiveReason
        : row.isAvailable
          ? null
          : "RESOURCE_UNAVAILABLE";

      if (input.onlyAvailable && !isEffectiveAvailable) {
        continue;
      }

      resources.push({
        id: row.id,
        code: row.code,
        name: row.name,
        spaceNodeId: row.spaceNodeId,
        spaceNodeName: nodeMeta.node.name,
        spacePath: nodeMeta.node.path,
        spaceBreadcrumb: nodeMeta.breadcrumb,
        attributes: normalizedAttrs,
        isAvailable: row.isAvailable,
        isEffectiveAvailable,
        unavailableReason,
        effectivePolicySummary: toEffectivePolicySummary(nodeMeta.effectivePolicy),
      });
    }

    return {
      venueSlug: venue.slug,
      appliedNodePath,
      total: resources.length,
      resources,
    };
  } catch (error) {
    throw toServiceError(error);
  }
}
