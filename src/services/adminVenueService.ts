import { Prisma } from "@prisma/client";
import {
  normalizeHistoricalAttributes,
  validateAttributeSchema,
  validateResourceAttributes,
  validateSchemaEvolution,
} from "@/domain/attribute/attributeSchemaValidator";
import {
  buildMaterializedPath,
  resolveEffectivePolicy,
  resolveNodeAvailability,
} from "@/domain/policy/policyResolver";
import {
  ACTIVE_RESERVATION_STATUSES,
  CreateResourceRequestSchema,
  CreateSpaceNodeRequestSchema,
  CreateVenueRequestSchema,
  MaintenanceActionRequestSchema,
  SpaceNodePolicyOverrideSchema,
  UpdateResourceRequestSchema,
  UpdateVenueRequestSchema,
  type AdminResourceMutationData,
  type AdminSpaceNodeMutationData,
  type AdminVenueMutationData,
  type AttributeSchemaDef,
  type MaintenanceActionData,
  type ResourceEffectivePolicySummary,
  type ResourceItemDto,
  type SpaceNodePolicyOverride,
  type SpaceTreeNodeDto,
  type VenuePolicy,
  type VenueSummaryDto,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import { ServiceError, toServiceError } from "./errors";
import {
  isUniqueConstraintError,
  RESERVATION_TX_OPTIONS,
  sweepUserExpiredStateInTx,
  type LockedUserRow,
} from "./reservationHelpers";

interface RawNodeRecord {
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function getAncestors(
  row: RawNodeRecord,
  rowById: Map<string, RawNodeRecord>,
): RawNodeRecord[] {
  const chain: RawNodeRecord[] = [];
  let currentParentId = row.parentId;
  while (currentParentId) {
    const parent = rowById.get(currentParentId);
    if (!parent) break;
    chain.unshift(parent);
    currentParentId = parent.parentId;
  }
  return chain;
}

/**
 * 递归校验整棵或指定子树中所有节点的策略继承链，确保没有任何后代违反白名单或信用分只紧不松约束
 */
function assertNodePoliciesConsistent(
  defaultPolicy: VenuePolicy,
  nodes: RawNodeRecord[],
  overrideReplacements?: Map<string, unknown>,
): Map<string, VenuePolicy> {
  const rowById = new Map(nodes.map((n) => [n.id, n]));
  const effectiveById = new Map<string, VenuePolicy>();

  for (const node of nodes) {
    const ancestors = getAncestors(node, rowById);
    const chain = [...ancestors, node].map((n) =>
      overrideReplacements && overrideReplacements.has(n.id)
        ? overrideReplacements.get(n.id)
        : n.policyOverride,
    );
    const effective = resolveEffectivePolicy(defaultPolicy, chain);
    effectiveById.set(node.id, effective);
  }

  return effectiveById;
}

function buildSingleNodeDto(
  venueIsActive: boolean,
  defaultPolicy: VenuePolicy,
  allNodes: RawNodeRecord[],
  targetId: string,
): SpaceTreeNodeDto {
  const rowById = new Map(allNodes.map((n) => [n.id, n]));
  const target = rowById.get(targetId);
  if (!target) {
    throw new ServiceError(404, "NOT_FOUND", "空间节点不存在");
  }
  const ancestors = getAncestors(target, rowById);
  const overrideChain = [...ancestors.map((a) => a.policyOverride), target.policyOverride];
  const effectivePolicy = resolveEffectivePolicy(defaultPolicy, overrideChain);
  const availability = resolveNodeAvailability({
    venueIsActive,
    ancestorActiveFlags: ancestors.map((a) => a.isActive),
    nodeIsActive: target.isActive,
  });
  const parsedOverride = parseOptionalOverride(target.policyOverride);
  const subtreeResources = allNodes
    .filter((n) => n.path.startsWith(target.path))
    .reduce((sum, n) => sum + n.directResourceCount, 0);

  return {
    id: target.id,
    parentId: target.parentId,
    slug: target.slug,
    name: target.name,
    nodeType: target.nodeType,
    path: target.path,
    depth: target.depth,
    isActive: target.isActive,
    isEffectiveActive: availability.isEffectiveActive,
    inactiveReason: availability.unavailableReason,
    policyOverride: parsedOverride,
    hasPolicyOverride: parsedOverride !== null && Object.keys(parsedOverride).length > 0,
    effectivePolicy,
    directResourceCount: target.directResourceCount,
    totalResourceCount: subtreeResources,
    children: [],
  };
}

function buildResourceItemDto(input: {
  venueIsActive: boolean;
  defaultPolicy: VenuePolicy;
  attributeSchema: AttributeSchemaDef;
  allNodes: RawNodeRecord[];
  resource: {
    id: string;
    code: string;
    name: string;
    spaceNodeId: string;
    attributes: Prisma.JsonValue;
    isAvailable: boolean;
  };
}): ResourceItemDto {
  const rowById = new Map(input.allNodes.map((n) => [n.id, n]));
  const node = rowById.get(input.resource.spaceNodeId);
  if (!node) {
    throw new ServiceError(404, "NOT_FOUND", "资源所属空间节点不存在");
  }
  const ancestors = getAncestors(node, rowById);
  const effectivePolicy = resolveEffectivePolicy(input.defaultPolicy, [
    ...ancestors.map((a) => a.policyOverride),
    node.policyOverride,
  ]);
  const availability = resolveNodeAvailability({
    venueIsActive: input.venueIsActive,
    ancestorActiveFlags: ancestors.map((a) => a.isActive),
    nodeIsActive: node.isActive,
    resourceIsAvailable: input.resource.isAvailable,
  });
  const normalizedAttrs = normalizeHistoricalAttributes(
    input.attributeSchema,
    input.resource.attributes,
  );

  return {
    id: input.resource.id,
    code: input.resource.code,
    name: input.resource.name,
    spaceNodeId: input.resource.spaceNodeId,
    spaceNodeName: node.name,
    spacePath: node.path,
    spaceBreadcrumb: [...ancestors.map((a) => a.name), node.name],
    attributes: normalizedAttrs,
    isAvailable: input.resource.isAvailable,
    isEffectiveAvailable: availability.isEffectiveAvailable,
    unavailableReason: availability.unavailableReason,
    effectivePolicySummary: toEffectivePolicySummary(effectivePolicy),
  };
}

function normalizeOverrideInput(raw: unknown): SpaceNodePolicyOverride | null {
  if (raw === null || raw === undefined) return null;
  if (isPlainRecord(raw) && Object.keys(raw).length === 0) return null;
  // 先交由 Domain 层检查未识别受保护字段（精准抛出 POLICY_VIOLATION）
  const parsed = SpaceNodePolicyOverrideSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (issue?.code === "unrecognized_keys") {
      throw new ServiceError(
        422,
        "POLICY_VIOLATION",
        `禁止子节点覆盖受保护策略字段: ${issue.keys.join(", ")}`,
      );
    }
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      issue?.message ?? "节点策略覆盖配置不合法",
      parsed.error.issues,
    );
  }
  return Object.keys(parsed.data).length === 0 ? null : parsed.data;
}

/**
 * 管理员零代码新建场馆（可选同步创建初始分区与示例资源）
 */
export async function createVenue(input: {
  rawBody: unknown;
  now: Date;
}): Promise<AdminVenueMutationData> {
  const parsed = CreateVenueRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "新建场馆参数不合法",
      parsed.error.issues,
    );
  }

  const data = parsed.data;
  try {
    const validatedSchema = validateAttributeSchema(data.attributeSchema);
    const validatedPolicy = resolveEffectivePolicy(data.defaultPolicy, []);

    const rootPath = buildMaterializedPath(null, data.slug);
    const preparedZones: Array<{
      slug: string;
      name: string;
      nodeType: string;
      path: string;
      policyOverride: SpaceNodePolicyOverride | null;
      resources: Array<{
        code: string;
        name: string;
        attributes: Record<string, boolean | string | number>;
      }>;
    }> = [];

    const seenZoneSlugs = new Set<string>();
    const seenResourceCodes = new Set<string>();

    for (const zone of data.initialZones ?? []) {
      if (seenZoneSlugs.has(zone.slug)) {
        throw new ServiceError(400, "VALIDATION_ERROR", `初始分区 slug "${zone.slug}" 重复`);
      }
      seenZoneSlugs.add(zone.slug);

      const zonePath = buildMaterializedPath(rootPath, zone.slug);
      const zoneOverride = normalizeOverrideInput(zone.policyOverride);
      resolveEffectivePolicy(validatedPolicy, [zoneOverride]);

      const validatedResources = (zone.resources ?? []).map((res) => {
        if (seenResourceCodes.has(res.code)) {
          throw new ServiceError(400, "VALIDATION_ERROR", `初始资源编码 "${res.code}" 重复`);
        }
        seenResourceCodes.add(res.code);
        return {
          code: res.code,
          name: res.name,
          attributes: validateResourceAttributes(validatedSchema, res.attributes),
        };
      });

      preparedZones.push({
        slug: zone.slug,
        name: zone.name,
        nodeType: zone.nodeType,
        path: zonePath,
        policyOverride: zoneOverride,
        resources: validatedResources,
      });
    }

    const result = await prisma.$transaction(
      async (tx) => {
        const venue = await tx.venue.create({
          data: {
            slug: data.slug,
            name: data.name,
            description: data.description ?? null,
            scenarioType: data.scenarioType,
            attributeSchema: validatedSchema as unknown as Prisma.InputJsonValue,
            defaultPolicy: validatedPolicy as unknown as Prisma.InputJsonValue,
            isActive: true,
            createdAt: input.now,
          },
        });

        const rootNode = await tx.spaceNode.create({
          data: {
            venueId: venue.id,
            parentId: null,
            slug: data.slug,
            name: data.rootNodeName ?? data.name,
            nodeType: "VENUE_ROOT",
            path: rootPath,
            depth: 0,
            isActive: true,
            createdAt: input.now,
          },
        });

        let createdNodeCount = 1;
        let createdResourceCount = 0;

        for (const zone of preparedZones) {
          const createdZone = await tx.spaceNode.create({
            data: {
              venueId: venue.id,
              parentId: rootNode.id,
              slug: zone.slug,
              name: zone.name,
              nodeType: zone.nodeType,
              path: zone.path,
              depth: 1,
              policyOverride:
                zone.policyOverride === null
                  ? Prisma.DbNull
                  : (zone.policyOverride as unknown as Prisma.InputJsonValue),
              isActive: true,
              createdAt: input.now,
            },
          });
          createdNodeCount += 1;

          for (const res of zone.resources) {
            await tx.resource.create({
              data: {
                venueId: venue.id,
                spaceNodeId: createdZone.id,
                code: res.code,
                name: res.name,
                attributes: res.attributes as unknown as Prisma.InputJsonValue,
                isAvailable: true,
                createdAt: input.now,
              },
            });
            createdResourceCount += 1;
          }
        }

        return {
          venue: buildVenueSummary({
            ...venue,
            _count: {
              spaceNodes: createdNodeCount,
              resources: createdResourceCount,
            },
          }),
          createdNodeCount,
          createdResourceCount,
        };
      },
      RESERVATION_TX_OPTIONS,
    );

    return result;
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ServiceError(
        409,
        "CONCURRENT_MODIFICATION",
        `场馆标识 "${data.slug}" 或资源编码已存在，请更换后重试`,
      );
    }
    throw toServiceError(error);
  }
}

/**
 * 管理员更新场馆基础信息、动态属性 Schema（遵守不可改类型演进护栏）与默认策略（递归校验全树）
 */
export async function updateVenue(input: {
  venueId: string;
  rawBody: unknown;
}): Promise<AdminVenueMutationData> {
  const parsed = UpdateVenueRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "更新场馆参数不合法",
      parsed.error.issues,
    );
  }

  const data = parsed.data;
  try {
    const existing = await prisma.venue.findUnique({
      where: { id: input.venueId },
      include: {
        spaceNodes: {
          orderBy: [{ depth: "asc" }, { path: "asc" }],
          include: { _count: { select: { resources: true } } },
        },
        _count: { select: { resources: true, spaceNodes: true } },
      },
    });
    if (!existing) {
      throw new ServiceError(404, "NOT_FOUND", "目标场馆不存在");
    }

    const oldSchema = validateAttributeSchema(existing.attributeSchema);
    const nextSchema =
      data.attributeSchema !== undefined
        ? validateSchemaEvolution(oldSchema, data.attributeSchema)
        : oldSchema;

    const nextPolicy =
      data.defaultPolicy !== undefined
        ? resolveEffectivePolicy(data.defaultPolicy, [])
        : resolveEffectivePolicy(existing.defaultPolicy, []);

    if (data.defaultPolicy !== undefined) {
      const nodeRows: RawNodeRecord[] = existing.spaceNodes.map((n) => ({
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
      assertNodePoliciesConsistent(nextPolicy, nodeRows);
    }

    const updated = await prisma.venue.update({
      where: { id: existing.id },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.description !== undefined ? { description: data.description } : {}),
        ...(data.scenarioType !== undefined ? { scenarioType: data.scenarioType } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        ...(data.defaultPolicy !== undefined
          ? { defaultPolicy: nextPolicy as unknown as Prisma.InputJsonValue }
          : {}),
        ...(data.attributeSchema !== undefined
          ? { attributeSchema: nextSchema as unknown as Prisma.InputJsonValue }
          : {}),
      },
      include: {
        _count: { select: { resources: true, spaceNodes: true } },
      },
    });

    return { venue: buildVenueSummary(updated) };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 管理员在指定场馆下新增空间树节点（自动生成物化路径、校验白名单策略覆写）
 */
export async function createSpaceNode(input: {
  venueId: string;
  rawBody: unknown;
  now: Date;
}): Promise<AdminSpaceNodeMutationData> {
  if (!isPlainRecord(input.rawBody)) {
    throw new ServiceError(400, "VALIDATION_ERROR", "请求体必须为 JSON 对象");
  }
  const { policyOverride: rawPolicyOverride, ...restBody } = input.rawBody;
  const parsed = CreateSpaceNodeRequestSchema.safeParse(restBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "新建空间节点参数不合法",
      parsed.error.issues,
    );
  }

  try {
    const validatedOverride = normalizeOverrideInput(rawPolicyOverride);
    const venue = await prisma.venue.findUnique({
      where: { id: input.venueId },
      include: {
        spaceNodes: {
          orderBy: [{ depth: "asc" }, { path: "asc" }],
          include: { _count: { select: { resources: true } } },
        },
      },
    });
    if (!venue) {
      throw new ServiceError(404, "NOT_FOUND", "目标场馆不存在");
    }

    const defaultPolicy = resolveEffectivePolicy(venue.defaultPolicy, []);
    const allNodes: RawNodeRecord[] = venue.spaceNodes.map((n) => ({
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
    const rowById = new Map(allNodes.map((n) => [n.id, n]));

    let parent: RawNodeRecord | null = null;
    if (parsed.data.parentId) {
      parent = rowById.get(parsed.data.parentId) ?? null;
      if (!parent) {
        throw new ServiceError(404, "NOT_FOUND", "父空间节点不存在或不属于当前场馆");
      }
    }

    const nextPath = buildMaterializedPath(parent ? parent.path : null, parsed.data.slug);
    const nextDepth = parent ? parent.depth + 1 : 0;

    if (allNodes.some((n) => n.path === nextPath)) {
      throw new ServiceError(
        409,
        "CONCURRENT_MODIFICATION",
        `空间路径 "${nextPath}" 在当前场馆已存在，请更换节点 slug`,
      );
    }

    const ancestorChain = parent ? [...getAncestors(parent, rowById), parent] : [];
    resolveEffectivePolicy(defaultPolicy, [
      ...ancestorChain.map((a) => a.policyOverride),
      validatedOverride,
    ]);

    const created = await prisma.spaceNode.create({
      data: {
        venueId: venue.id,
        parentId: parent ? parent.id : null,
        slug: parsed.data.slug,
        name: parsed.data.name,
        nodeType: parsed.data.nodeType,
        path: nextPath,
        depth: nextDepth,
        policyOverride:
          validatedOverride === null
            ? Prisma.DbNull
            : (validatedOverride as unknown as Prisma.InputJsonValue),
        isActive: true,
        createdAt: input.now,
      },
    });

    const nextNodes: RawNodeRecord[] = [
      ...allNodes,
      {
        id: created.id,
        parentId: created.parentId,
        slug: created.slug,
        name: created.name,
        nodeType: created.nodeType,
        path: created.path,
        depth: created.depth,
        policyOverride: created.policyOverride,
        isActive: created.isActive,
        directResourceCount: 0,
      },
    ];

    return {
      node: buildSingleNodeDto(venue.isActive, defaultPolicy, nextNodes, created.id),
    };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ServiceError(409, "CONCURRENT_MODIFICATION", "同路径空间节点已存在");
    }
    throw toServiceError(error);
  }
}

/**
 * 管理员更新空间节点名称或白名单 policyOverride（递归校验整个子树，拦截受保护字段与放松信用分）
 */
export async function updateSpaceNode(input: {
  spaceNodeId: string;
  rawBody: unknown;
}): Promise<AdminSpaceNodeMutationData> {
  if (!isPlainRecord(input.rawBody)) {
    throw new ServiceError(400, "VALIDATION_ERROR", "请求体必须为 JSON 对象");
  }

  const hasPolicyOverrideField = Object.prototype.hasOwnProperty.call(
    input.rawBody,
    "policyOverride",
  );
  const { policyOverride: rawPolicyOverride, ...restBody } = input.rawBody;

  if (Object.keys(restBody).length === 0 && !hasPolicyOverrideField) {
    throw new ServiceError(400, "VALIDATION_ERROR", "至少需要提供一个要更新的空间节点字段");
  }

  const parsedRest =
    Object.keys(restBody).length > 0
      ? CreateSpaceNodeRequestSchema.pick({ name: true, nodeType: true })
          .partial()
          .strict()
          .safeParse(restBody)
      : { success: true as const, data: {} as { name?: string; nodeType?: string } };

  if (!parsedRest.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsedRest.error.issues[0]?.message ?? "更新空间节点参数不合法",
      parsedRest.error.issues,
    );
  }

  try {
    const validatedOverride = hasPolicyOverrideField
      ? normalizeOverrideInput(rawPolicyOverride)
      : undefined;

    const targetNode = await prisma.spaceNode.findUnique({
      where: { id: input.spaceNodeId },
      include: {
        venue: {
          include: {
            spaceNodes: {
              orderBy: [{ depth: "asc" }, { path: "asc" }],
              include: { _count: { select: { resources: true } } },
            },
          },
        },
      },
    });
    if (!targetNode) {
      throw new ServiceError(404, "NOT_FOUND", "目标空间节点不存在");
    }

    const defaultPolicy = resolveEffectivePolicy(targetNode.venue.defaultPolicy, []);
    const allNodes: RawNodeRecord[] = targetNode.venue.spaceNodes.map((n) => ({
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

    if (hasPolicyOverrideField) {
      const replacements = new Map<string, unknown>([[targetNode.id, validatedOverride]]);
      assertNodePoliciesConsistent(defaultPolicy, allNodes, replacements);
    }

    const updated = await prisma.spaceNode.update({
      where: { id: targetNode.id },
      data: {
        ...(parsedRest.data.name !== undefined ? { name: parsedRest.data.name } : {}),
        ...(parsedRest.data.nodeType !== undefined ? { nodeType: parsedRest.data.nodeType } : {}),
        ...(hasPolicyOverrideField
          ? {
              policyOverride:
                validatedOverride === null
                  ? Prisma.DbNull
                  : (validatedOverride as unknown as Prisma.InputJsonValue),
            }
          : {}),
      },
    });

    const refreshedNodes = allNodes.map((n) =>
      n.id === updated.id
        ? {
            ...n,
            name: updated.name,
            nodeType: updated.nodeType,
            policyOverride: updated.policyOverride,
          }
        : n,
    );

    return {
      node: buildSingleNodeDto(
        targetNode.venue.isActive,
        defaultPolicy,
        refreshedNodes,
        updated.id,
      ),
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 管理员按场馆 attributeSchema 严格校验并新增资源
 */
export async function createResource(input: {
  venueId: string;
  rawBody: unknown;
  now: Date;
}): Promise<AdminResourceMutationData> {
  const parsed = CreateResourceRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "新建资源参数不合法",
      parsed.error.issues,
    );
  }

  try {
    const venue = await prisma.venue.findUnique({
      where: { id: input.venueId },
      include: {
        spaceNodes: {
          orderBy: [{ depth: "asc" }, { path: "asc" }],
          include: { _count: { select: { resources: true } } },
        },
      },
    });
    if (!venue) {
      throw new ServiceError(404, "NOT_FOUND", "目标场馆不存在");
    }

    const targetNode = venue.spaceNodes.find((n) => n.id === parsed.data.spaceNodeId);
    if (!targetNode) {
      throw new ServiceError(404, "NOT_FOUND", "所选空间节点不存在或不属于当前场馆");
    }

    const attributeSchema = validateAttributeSchema(venue.attributeSchema);
    const defaultPolicy = resolveEffectivePolicy(venue.defaultPolicy, []);
    const validatedAttrs = validateResourceAttributes(attributeSchema, parsed.data.attributes);

    const created = await prisma.resource.create({
      data: {
        venueId: venue.id,
        spaceNodeId: targetNode.id,
        code: parsed.data.code,
        name: parsed.data.name,
        attributes: validatedAttrs as unknown as Prisma.InputJsonValue,
        isAvailable: true,
        createdAt: input.now,
      },
    });

    const allNodes: RawNodeRecord[] = venue.spaceNodes.map((n) => ({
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

    return {
      resource: buildResourceItemDto({
        venueIsActive: venue.isActive,
        defaultPolicy,
        attributeSchema,
        allNodes,
        resource: created,
      }),
    };
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ServiceError(
        409,
        "CONCURRENT_MODIFICATION",
        `资源编码 "${parsed.data.code}" 在当前场馆已存在`,
      );
    }
    throw toServiceError(error);
  }
}

/**
 * 管理员更新资源名称、所属空间节点或动态属性（严格 Schema 校验）
 */
export async function updateResource(input: {
  resourceId: string;
  rawBody: unknown;
}): Promise<AdminResourceMutationData> {
  const parsed = UpdateResourceRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "更新资源参数不合法",
      parsed.error.issues,
    );
  }

  try {
    const existing = await prisma.resource.findUnique({
      where: { id: input.resourceId },
      include: {
        venue: {
          include: {
            spaceNodes: {
              orderBy: [{ depth: "asc" }, { path: "asc" }],
              include: { _count: { select: { resources: true } } },
            },
          },
        },
      },
    });
    if (!existing) {
      throw new ServiceError(404, "NOT_FOUND", "目标资源不存在");
    }

    if (
      parsed.data.spaceNodeId !== undefined &&
      !existing.venue.spaceNodes.some((n) => n.id === parsed.data.spaceNodeId)
    ) {
      throw new ServiceError(404, "NOT_FOUND", "目标空间节点不存在或不属于该场馆");
    }

    const attributeSchema = validateAttributeSchema(existing.venue.attributeSchema);
    const defaultPolicy = resolveEffectivePolicy(existing.venue.defaultPolicy, []);
    const validatedAttrs =
      parsed.data.attributes !== undefined
        ? validateResourceAttributes(attributeSchema, parsed.data.attributes)
        : undefined;

    const updated = await prisma.resource.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.spaceNodeId !== undefined ? { spaceNodeId: parsed.data.spaceNodeId } : {}),
        ...(validatedAttrs !== undefined
          ? { attributes: validatedAttrs as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });

    const allNodes: RawNodeRecord[] = existing.venue.spaceNodes.map((n) => ({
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

    return {
      resource: buildResourceItemDto({
        venueIsActive: existing.venue.isActive,
        defaultPolicy,
        attributeSchema,
        allNodes,
        resource: updated,
      }),
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

async function executeMaintenanceCore(input: {
  targetType: "RESOURCE" | "SPACE_NODE";
  targetId: string;
  targetName: string;
  resourceIds: string[];
  rawBody: unknown;
  now: Date;
}): Promise<MaintenanceActionData> {
  const parsed = MaintenanceActionRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "维护操作参数不合法",
      parsed.error.issues,
    );
  }

  const { action, evictActiveReservations, dryRun } = parsed.data;

  if (action === "ENABLE") {
    if (!dryRun) {
      if (input.targetType === "RESOURCE") {
        await prisma.resource.update({
          where: { id: input.targetId },
          data: { isAvailable: true },
        });
      } else {
        await prisma.spaceNode.update({
          where: { id: input.targetId },
          data: { isActive: true },
        });
      }
    }
    return {
      targetType: input.targetType,
      targetId: input.targetId,
      targetName: input.targetName,
      action: "ENABLE",
      dryRun,
      isEffectiveActiveAfter: true,
      affectedResourceCount: input.resourceIds.length,
      activeReservationCount: 0,
      activeWaitlistCount: 0,
      evictedReservationCount: 0,
      cancelledWaitlistCount: 0,
      affectedReservations: [],
    };
  }

  // DISABLE：先查受影响活跃单与候补（支持 dryRun 预检）
  const activeReservations =
    input.resourceIds.length > 0
      ? await prisma.reservation.findMany({
          where: {
            resourceId: { in: input.resourceIds },
            status: { in: [...ACTIVE_RESERVATION_STATUSES] },
            endAt: { gt: input.now },
          },
          select: {
            id: true,
            userId: true,
            bookingDate: true,
            status: true,
            resource: { select: { code: true, name: true } },
            user: { select: { name: true } },
          },
          orderBy: [{ bookingDate: "asc" }, { startSlot: "asc" }],
        })
      : [];

  const activeWaitlistCount =
    input.resourceIds.length > 0
      ? await prisma.waitlistEntry.count({
          where: {
            resourceId: { in: input.resourceIds },
            status: { in: ["WAITING", "OFFERED"] },
          },
        })
      : 0;

  const summaries = activeReservations.map((r) => ({
    id: r.id,
    resourceCode: r.resource.code,
    resourceName: r.resource.name,
    userName: r.user.name,
    bookingDate: r.bookingDate,
    status: r.status,
  }));

  if (dryRun) {
    return {
      targetType: input.targetType,
      targetId: input.targetId,
      targetName: input.targetName,
      action: "DISABLE",
      dryRun: true,
      isEffectiveActiveAfter: false,
      affectedResourceCount: input.resourceIds.length,
      activeReservationCount: activeReservations.length,
      activeWaitlistCount,
      evictedReservationCount: 0,
      cancelledWaitlistCount: 0,
      affectedReservations: summaries,
    };
  }

  // 正式执行：同事务按 userId ASC 固定锁序 -> 懒清扫 -> ADMIN_MAINTENANCE 0扣分免责清退 -> 取消候补 -> 软停用
  const result = await prisma.$transaction(
    async (tx) => {
      let evictedReservationCount = 0;
      let cancelledWaitlistCount = 0;
      const evictedSummaries: MaintenanceActionData["affectedReservations"] = [];

      if (evictActiveReservations && input.resourceIds.length > 0) {
        const initialRows = await tx.reservation.findMany({
          where: {
            resourceId: { in: input.resourceIds },
            status: { in: [...ACTIVE_RESERVATION_STATUSES] },
            endAt: { gt: input.now },
          },
          select: { userId: true },
        });
        const sortedUserIds = Array.from(new Set(initialRows.map((r) => r.userId))).sort();

        for (const uid of sortedUserIds) {
          const lockedUsers = await tx.$queryRaw<LockedUserRow[]>`
            SELECT "id", "creditScore", "bannedUntil"
            FROM "User"
            WHERE "id" = ${uid}
            FOR UPDATE
          `;
          if (lockedUsers[0]) {
            await sweepUserExpiredStateInTx(tx, lockedUsers[0], input.now);
          }
        }

        // 懒清扫后再查仍然活跃且未结束的订单（避免把已自然爽约的订单误免责）
        const freshTargets = await tx.reservation.findMany({
          where: {
            resourceId: { in: input.resourceIds },
            status: { in: [...ACTIVE_RESERVATION_STATUSES] },
            endAt: { gt: input.now },
          },
          select: {
            id: true,
            status: true,
            bookingDate: true,
            waitlistEntryId: true,
            resource: { select: { code: true, name: true } },
            user: { select: { name: true } },
          },
        });

        for (const res of freshTargets) {
          const updated = await tx.reservation.updateMany({
            where: { id: res.id, status: res.status },
            data: {
              status: "CANCELLED",
              cancelReason: "ADMIN_MAINTENANCE",
              cancelledAt: input.now,
              updatedAt: input.now,
            },
          });
          if (updated.count === 0) continue;

          await tx.slotOccupancy.deleteMany({
            where: { reservationId: res.id },
          });
          evictedReservationCount += 1;
          evictedSummaries.push({
            id: res.id,
            resourceCode: res.resource.code,
            resourceName: res.resource.name,
            userName: res.user.name,
            bookingDate: res.bookingDate,
            status: res.status,
          });
        }

        const cancelledWaitlists = await tx.waitlistEntry.updateMany({
          where: {
            resourceId: { in: input.resourceIds },
            status: { in: ["WAITING", "OFFERED"] },
          },
          data: { status: "CANCELLED" },
        });
        cancelledWaitlistCount = cancelledWaitlists.count;
      }

      if (input.targetType === "RESOURCE") {
        await tx.resource.update({
          where: { id: input.targetId },
          data: { isAvailable: false },
        });
      } else {
        await tx.spaceNode.update({
          where: { id: input.targetId },
          data: { isActive: false },
        });
      }

      return {
        evictedReservationCount,
        cancelledWaitlistCount,
        evictedSummaries,
      };
    },
    RESERVATION_TX_OPTIONS,
  );

  return {
    targetType: input.targetType,
    targetId: input.targetId,
    targetName: input.targetName,
    action: "DISABLE",
    dryRun: false,
    isEffectiveActiveAfter: false,
    affectedResourceCount: input.resourceIds.length,
    activeReservationCount: activeReservations.length,
    activeWaitlistCount,
    evictedReservationCount: result.evictedReservationCount,
    cancelledWaitlistCount: result.cancelledWaitlistCount,
    affectedReservations: result.evictedSummaries,
  };
}

/**
 * 管理员对单个资源执行故障免责清退并软停用 / 恢复启用
 */
export async function executeResourceMaintenance(input: {
  resourceId: string;
  rawBody: unknown;
  now: Date;
}): Promise<MaintenanceActionData> {
  try {
    const resource = await prisma.resource.findUnique({
      where: { id: input.resourceId },
      select: { id: true, code: true, name: true },
    });
    if (!resource) {
      throw new ServiceError(404, "NOT_FOUND", "目标资源不存在");
    }

    return await executeMaintenanceCore({
      targetType: "RESOURCE",
      targetId: resource.id,
      targetName: `${resource.name}（${resource.code}）`,
      resourceIds: [resource.id],
      rawBody: input.rawBody,
      now: input.now,
    });
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 管理员对整个空间节点及其子树执行故障免责清退并软停用 / 恢复启用
 */
export async function executeSpaceNodeMaintenance(input: {
  spaceNodeId: string;
  rawBody: unknown;
  now: Date;
}): Promise<MaintenanceActionData> {
  try {
    const node = await prisma.spaceNode.findUnique({
      where: { id: input.spaceNodeId },
      select: { id: true, venueId: true, name: true, path: true },
    });
    if (!node) {
      throw new ServiceError(404, "NOT_FOUND", "目标空间节点不存在");
    }

    const subtreeNodes = await prisma.spaceNode.findMany({
      where: {
        venueId: node.venueId,
        path: { startsWith: node.path },
      },
      select: { id: true },
    });
    const subtreeResources = await prisma.resource.findMany({
      where: {
        venueId: node.venueId,
        spaceNodeId: { in: subtreeNodes.map((n) => n.id) },
      },
      select: { id: true },
    });

    return await executeMaintenanceCore({
      targetType: "SPACE_NODE",
      targetId: node.id,
      targetName: node.name,
      resourceIds: subtreeResources.map((r) => r.id),
      rawBody: input.rawBody,
      now: input.now,
    });
  } catch (error) {
    throw toServiceError(error);
  }
}
