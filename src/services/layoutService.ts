import type { Prisma } from "@prisma/client";
import {
  normalizeHistoricalAttributes,
  validateAttributeSchema,
} from "@/domain/attribute/attributeSchemaValidator";
import {
  resolveEffectivePolicy,
  resolveNodeAvailability,
} from "@/domain/policy/policyResolver";
import {
  addShanghaiDays,
  formatShanghaiDate,
  parseShanghaiDate,
  slotIndexToRange,
} from "@/domain/time/shanghaiTime";
import {
  buildSpaceLayoutConfigKey,
  SpaceNodeLayoutConfigSchema,
  type FloorMapNodeOptionDto,
  type FloorMapResourceItemDto,
  type FloorMapResourceStatus,
  type FloorMapSlotOptionDto,
  type SaveSpaceNodeLayoutData,
  type SpaceNodeLayoutConfig,
  type VenueFloorLayoutData,
  type VenuePolicy,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import { ServiceError, toServiceError } from "./errors";
import { formatMinuteLabel } from "./reservationHelpers";
import { sweepExpiredEntities } from "./sweepService";

const MS_PER_MINUTE = 60_000;

interface RawNodeWithCount {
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

function getAncestors(
  row: RawNodeWithCount,
  rowById: Map<string, RawNodeWithCount>,
): RawNodeWithCount[] {
  const chain: RawNodeWithCount[] = [];
  let parentId = row.parentId;
  while (parentId) {
    const parent = rowById.get(parentId);
    if (!parent) break;
    chain.unshift(parent);
    parentId = parent.parentId;
  }
  return chain;
}

function parseStoredLayout(rawValue: string | undefined): SpaceNodeLayoutConfig | null {
  if (!rawValue) return null;
  try {
    const parsedJson: unknown = JSON.parse(rawValue);
    const parsed = SpaceNodeLayoutConfigSchema.safeParse(parsedJson);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function buildDefaultEmptyLayout(resourceCount: number): SpaceNodeLayoutConfig {
  const cols = resourceCount <= 6 ? 6 : 8;
  const rows = Math.max(4, Math.min(10, Math.ceil(resourceCount / Math.max(1, cols - 2)) + 2));
  return {
    rows,
    cols,
    landmarks: [],
    placements: [],
  };
}

function buildSlotOptions(
  bookingDate: string,
  policy: VenuePolicy,
  now: Date,
): FloorMapSlotOptionDto[] {
  const firstSlot = Math.floor(policy.openStartMinute / policy.slotDurationMinutes);
  const lastSlot = Math.floor(policy.openEndMinute / policy.slotDurationMinutes) - 1;
  const options: FloorMapSlotOptionDto[] = [];

  for (let slotIndex = firstSlot; slotIndex <= lastSlot; slotIndex += 1) {
    const startMinute = slotIndex * policy.slotDurationMinutes;
    const endMinute = startMinute + policy.slotDurationMinutes;
    const { endAt: slotEndAt } = slotIndexToRange(
      bookingDate,
      slotIndex,
      policy.slotDurationMinutes,
    );
    const remainingMinutes = (slotEndAt.getTime() - now.getTime()) / MS_PER_MINUTE;
    const isPast = remainingMinutes < policy.minPickupRemainingMinutes;

    options.push({
      slotIndex,
      startLabel: formatMinuteLabel(startMinute),
      endLabel: formatMinuteLabel(endMinute),
      isPast,
    });
  }
  return options;
}

/**
 * 管理员保存指定空间节点的轻量网格平面图配置（行列尺寸、方位地标、资源坐标摆位）
 */
export async function saveSpaceNodeLayout(input: {
  spaceNodeId: string;
  rawBody: unknown;
  now: Date;
}): Promise<SaveSpaceNodeLayoutData> {
  const parsed = SpaceNodeLayoutConfigSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "平面图布局配置不合法",
      parsed.error.issues,
    );
  }

  try {
    const node = await prisma.spaceNode.findUnique({
      where: { id: input.spaceNodeId },
      select: { id: true, venueId: true, name: true, path: true },
    });
    if (!node) {
      throw new ServiceError(404, "NOT_FOUND", "目标空间节点不存在");
    }

    // 校验所有已摆位 resourceId 归属于该空间节点或其子树
    const subtreeNodes = await prisma.spaceNode.findMany({
      where: { venueId: node.venueId, path: { startsWith: node.path } },
      select: { id: true },
    });
    const validResources = await prisma.resource.findMany({
      where: {
        venueId: node.venueId,
        spaceNodeId: { in: subtreeNodes.map((n) => n.id) },
      },
      select: { id: true },
    });
    const validResourceIds = new Set(validResources.map((r) => r.id));

    for (const placement of parsed.data.placements) {
      if (!validResourceIds.has(placement.resourceId)) {
        throw new ServiceError(
          400,
          "VALIDATION_ERROR",
          `资源 "${placement.resourceId}" 不属于空间节点 "${node.name}"，无法在此平面图摆位`,
        );
      }
    }

    const key = buildSpaceLayoutConfigKey(node.id);
    const saved = await prisma.systemConfig.upsert({
      where: { key },
      update: {
        value: JSON.stringify(parsed.data),
        updatedAt: input.now,
      },
      create: {
        key,
        value: JSON.stringify(parsed.data),
        updatedAt: input.now,
      },
    });

    return {
      spaceNodeId: node.id,
      spaceNodeName: node.name,
      layout: parsed.data,
      updatedAt: saved.updatedAt.toISOString(),
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 获取场馆轻量网格平面图与选定时段的绿/橙/灰三态亮灯状态
 */
export async function getVenueFloorLayout(input: {
  venueSlug: string;
  spaceNodeId?: string | null;
  nodePath?: string | null;
  date?: string | null;
  startSlot?: number | null;
  endSlot?: number | null;
  currentUserId?: string | null;
  now: Date;
}): Promise<VenueFloorLayoutData> {
  try {
    const venue = await prisma.venue.findUnique({
      where: { slug: input.venueSlug },
    });
    if (!venue) {
      throw new ServiceError(404, "NOT_FOUND", `未找到场馆 "${input.venueSlug}"`);
    }

    const defaultPolicy = resolveEffectivePolicy(venue.defaultPolicy, []);
    const attributeSchema = validateAttributeSchema(venue.attributeSchema);

    const todayDate = formatShanghaiDate(input.now);
    const bookingDate =
      input.date && input.date.trim() !== "" ? input.date.trim() : todayDate;
    try {
      parseShanghaiDate(bookingDate);
    } catch {
      throw new ServiceError(400, "VALIDATION_ERROR", "日期格式必须为合法的 YYYY-MM-DD");
    }

    const maxDate = addShanghaiDays(todayDate, defaultPolicy.maxAdvanceDays);
    if (bookingDate < todayDate || bookingDate > maxDate) {
      throw new ServiceError(
        422,
        "POLICY_VIOLATION",
        `查询日期超出当前场馆可预约窗口（${todayDate} 至 ${maxDate}）`,
      );
    }

    const rawNodes = await prisma.spaceNode.findMany({
      where: { venueId: venue.id },
      orderBy: [{ depth: "asc" }, { path: "asc" }],
      include: { _count: { select: { resources: true } } },
    });

    const nodeRows: RawNodeWithCount[] = rawNodes.map((n) => ({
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
    const rowById = new Map(nodeRows.map((n) => [n.id, n]));

    // 批量查出该场馆所有节点对应的平面图配置（无 N+1）
    const layoutKeys = nodeRows.map((n) => buildSpaceLayoutConfigKey(n.id));
    const configRows =
      layoutKeys.length > 0
        ? await prisma.systemConfig.findMany({
            where: { key: { in: layoutKeys } },
          })
        : [];
    const layoutByNodeId = new Map<string, SpaceNodeLayoutConfig>();
    for (const cfg of configRows) {
      const nodeId = cfg.key.slice("space_layout:".length);
      const parsed = parseStoredLayout(cfg.value);
      if (parsed) {
        layoutByNodeId.set(nodeId, parsed);
      }
    }

    const nodeMetaById = new Map<
      string,
      {
        breadcrumb: string[];
        effectivePolicy: VenuePolicy;
        isEffectiveActive: boolean;
        unavailableReason: ReturnType<typeof resolveNodeAvailability>["unavailableReason"];
      }
    >();

    for (const node of nodeRows) {
      const ancestors = getAncestors(node, rowById);
      const effectivePolicy = resolveEffectivePolicy(defaultPolicy, [
        ...ancestors.map((a) => a.policyOverride),
        node.policyOverride,
      ]);
      const availability = resolveNodeAvailability({
        venueIsActive: venue.isActive,
        ancestorActiveFlags: ancestors.map((a) => a.isActive),
        nodeIsActive: node.isActive,
      });
      nodeMetaById.set(node.id, {
        breadcrumb: [...ancestors.map((a) => a.name), node.name],
        effectivePolicy,
        isEffectiveActive: availability.isEffectiveActive,
        unavailableReason: availability.unavailableReason,
      });
    }

    const availableNodes: FloorMapNodeOptionDto[] = nodeRows
      .map((n) => {
        const totalResourceCount = nodeRows
          .filter((other) => other.path.startsWith(n.path))
          .reduce((sum, other) => sum + other.directResourceCount, 0);
        const meta = nodeMetaById.get(n.id)!;
        return {
          id: n.id,
          name: n.name,
          path: n.path,
          nodeType: n.nodeType,
          depth: n.depth,
          directResourceCount: n.directResourceCount,
          totalResourceCount,
          hasCustomLayout: layoutByNodeId.has(n.id),
          isEffectiveActive: meta.isEffectiveActive,
        };
      })
      .filter((n) => n.hasCustomLayout || n.directResourceCount > 0 || n.depth === 0);

    // 确定目标平面图节点：优先 spaceNodeId -> nodePath -> 首个有自定义布局的节点 -> 首个有直接资源的节点
    let targetNodeRow: RawNodeWithCount | null = null;
    if (input.spaceNodeId) {
      targetNodeRow = rowById.get(input.spaceNodeId) ?? null;
      if (!targetNodeRow) {
        throw new ServiceError(404, "NOT_FOUND", "指定的空间节点不存在");
      }
    } else if (input.nodePath) {
      const matched = nodeRows.find((n) => n.path === input.nodePath) ?? null;
      if (matched) {
        if (layoutByNodeId.has(matched.id) || matched.directResourceCount > 0) {
          targetNodeRow = matched;
        } else {
          targetNodeRow =
            nodeRows.find(
              (n) => n.path.startsWith(matched.path) && layoutByNodeId.has(n.id),
            ) ??
            nodeRows.find(
              (n) => n.path.startsWith(matched.path) && n.directResourceCount > 0,
            ) ??
            matched;
        }
      }
    }

    if (!targetNodeRow) {
      targetNodeRow =
        nodeRows.find((n) => layoutByNodeId.has(n.id)) ??
        nodeRows.find((n) => n.directResourceCount > 0) ??
        nodeRows[0] ??
        null;
    }

    if (!targetNodeRow) {
      const fallbackSlots = buildSlotOptions(bookingDate, defaultPolicy, input.now);
      const firstOpt = fallbackSlots.find((s) => !s.isPast) ?? fallbackSlots[0];
      const slotIdx = firstOpt?.slotIndex ?? 0;
      return {
        venueSlug: venue.slug,
        venueName: venue.name,
        bookingDate,
        serverNow: input.now.toISOString(),
        todayDate,
        maxAdvanceDays: defaultPolicy.maxAdvanceDays,
        slotDurationMinutes: defaultPolicy.slotDurationMinutes,
        selectedStartSlot: slotIdx,
        selectedEndSlot: slotIdx,
        selectedTimeRangeLabel: firstOpt ? `${firstOpt.startLabel}–${firstOpt.endLabel}` : "--",
        targetNode: null,
        availableNodes: [],
        slotOptions: fallbackSlots,
        layout: buildDefaultEmptyLayout(0),
        hasCustomLayout: false,
        resources: [],
        summary: { total: 0, placed: 0, available: 0, occupied: 0, unavailable: 0 },
      };
    }

    const targetMeta = nodeMetaById.get(targetNodeRow.id)!;
    const targetPolicy = targetMeta.effectivePolicy;
    const slotOptions = buildSlotOptions(bookingDate, targetPolicy, input.now);

    const firstBookable = slotOptions.find((s) => !s.isPast) ?? slotOptions[0];
    const minSlot = slotOptions[0]?.slotIndex ?? 0;
    const maxSlot = slotOptions[slotOptions.length - 1]?.slotIndex ?? minSlot;

    const rawStart =
      input.startSlot !== undefined && input.startSlot !== null
        ? input.startSlot
        : (firstBookable?.slotIndex ?? minSlot);
    const rawEnd =
      input.endSlot !== undefined && input.endSlot !== null ? input.endSlot : rawStart;

    const selectedStartSlot = Math.max(minSlot, Math.min(maxSlot, Math.min(rawStart, rawEnd)));
    const selectedEndSlot = Math.max(
      selectedStartSlot,
      Math.min(maxSlot, Math.max(rawStart, rawEnd)),
    );
    const selectedSlotCount = selectedEndSlot - selectedStartSlot + 1;

    const startMinute = selectedStartSlot * targetPolicy.slotDurationMinutes;
    const endMinute = (selectedEndSlot + 1) * targetPolicy.slotDurationMinutes;
    const selectedTimeRangeLabel = `${formatMinuteLabel(startMinute)}–${formatMinuteLabel(endMinute)}`;

    // 读时对当前场馆当日执行轻量懒清扫，确保平面图亮灯与真实占用强一致
    await sweepExpiredEntities({
      now: input.now,
      venueId: venue.id,
      bookingDate,
      limit: 50,
    });

    // 查出目标节点子树下的全部资源
    const subtreeNodeIds = nodeRows
      .filter((n) => n.path.startsWith(targetNodeRow.path))
      .map((n) => n.id);
    const resources = await prisma.resource.findMany({
      where: {
        venueId: venue.id,
        spaceNodeId: { in: subtreeNodeIds },
      },
      orderBy: [{ code: "asc" }],
    });

    const storedLayout = layoutByNodeId.get(targetNodeRow.id);
    const validResourceIds = new Set(resources.map((r) => r.id));
    const layout: SpaceNodeLayoutConfig = storedLayout
      ? {
          ...storedLayout,
          placements: storedLayout.placements.filter((p) => validResourceIds.has(p.resourceId)),
        }
      : buildDefaultEmptyLayout(resources.length);
    const placementByResourceId = new Map(
      layout.placements.map((p) => [p.resourceId, { row: p.row, col: p.col }]),
    );

    const occupancies =
      resources.length > 0
        ? await prisma.slotOccupancy.findMany({
            where: {
              resourceId: { in: resources.map((r) => r.id) },
              bookingDate,
              slotIndex: { gte: selectedStartSlot, lte: selectedEndSlot },
            },
            select: {
              resourceId: true,
              slotIndex: true,
              reservation: {
                select: { userId: true },
              },
            },
          })
        : [];

    const occByResource = new Map<
      string,
      Array<{ slotIndex: number; userId: string }>
    >();
    for (const occ of occupancies) {
      const list = occByResource.get(occ.resourceId) ?? [];
      list.push({ slotIndex: occ.slotIndex, userId: occ.reservation.userId });
      occByResource.set(occ.resourceId, list);
    }

    const { startAt: rangeStartAt, endAt: firstSlotEndAt } = slotIndexToRange(
      bookingDate,
      selectedStartSlot,
      targetPolicy.slotDurationMinutes,
    );

    const summary = {
      total: resources.length,
      placed: 0,
      available: 0,
      occupied: 0,
      unavailable: 0,
    };

    const resourceDtos: FloorMapResourceItemDto[] = resources.map((res) => {
      const resNodeMeta = nodeMetaById.get(res.spaceNodeId)!;
      const resPolicy = resNodeMeta.effectivePolicy;
      const isEffectiveAvailable = resNodeMeta.isEffectiveActive && res.isAvailable;
      const unavailableReason = !resNodeMeta.isEffectiveActive
        ? resNodeMeta.unavailableReason
        : res.isAvailable
          ? null
          : "RESOURCE_UNAVAILABLE";

      const resOccs = occByResource.get(res.id) ?? [];
      const occupiedSlotCount = resOccs.length;
      const isOccupiedByCurrentUser =
        Boolean(input.currentUserId) &&
        resOccs.some((o) => o.userId === input.currentUserId);

      const outsideOpenWindow =
        startMinute < resPolicy.openStartMinute || endMinute > resPolicy.openEndMinute;
      const remainingMinutes = (firstSlotEndAt.getTime() - input.now.getTime()) / MS_PER_MINUTE;
      const isPast = remainingMinutes < resPolicy.minPickupRemainingMinutes;

      const minutesUntilStart = (rangeStartAt.getTime() - input.now.getTime()) / MS_PER_MINUTE;
      const canWaitlist =
        isEffectiveAvailable &&
        !outsideOpenWindow &&
        !isPast &&
        occupiedSlotCount > 0 &&
        !isOccupiedByCurrentUser &&
        minutesUntilStart >= resPolicy.fulfillment.waitlistCutoffMinutes;

      let mapStatus: FloorMapResourceStatus;
      let statusLabel: string;

      if (!isEffectiveAvailable) {
        mapStatus = "UNAVAILABLE";
        statusLabel =
          unavailableReason === "RESOURCE_UNAVAILABLE" ? "维护停用" : "区域停用";
        summary.unavailable += 1;
      } else if (outsideOpenWindow) {
        mapStatus = "PAST";
        statusLabel = "非营业时段";
        summary.unavailable += 1;
      } else if (isPast) {
        mapStatus = "PAST";
        statusLabel = "时段已过";
        summary.unavailable += 1;
      } else if (occupiedSlotCount >= selectedSlotCount) {
        mapStatus = "OCCUPIED";
        statusLabel = isOccupiedByCurrentUser
          ? "本人已约"
          : canWaitlist
            ? "已占 · 可候补"
            : "已占用";
        summary.occupied += 1;
      } else if (occupiedSlotCount > 0) {
        mapStatus = "PARTIAL_OCCUPIED";
        statusLabel = isOccupiedByCurrentUser
          ? "本人部分占用"
          : canWaitlist
            ? `部分占用(${occupiedSlotCount}/${selectedSlotCount}) · 可候补`
            : `部分占用(${occupiedSlotCount}/${selectedSlotCount})`;
        summary.occupied += 1;
      } else {
        mapStatus = "AVAILABLE";
        statusLabel = "空闲可约";
        summary.available += 1;
      }

      const placement = placementByResourceId.get(res.id) ?? null;
      if (placement) {
        summary.placed += 1;
      }

      return {
        id: res.id,
        code: res.code,
        name: res.name,
        spaceNodeId: res.spaceNodeId,
        spaceNodeName: rowById.get(res.spaceNodeId)?.name ?? "",
        spaceBreadcrumb: resNodeMeta.breadcrumb,
        attributes: normalizeHistoricalAttributes(attributeSchema, res.attributes),
        isAvailable: res.isAvailable,
        isEffectiveAvailable,
        unavailableReason,
        minScoreToBook: resPolicy.credit.minScoreToBook,
        placement,
        mapStatus,
        statusLabel,
        occupiedSlotCount,
        totalSelectedSlotCount: selectedSlotCount,
        canWaitlist,
        isOccupiedByCurrentUser,
      };
    });

    const targetNodeOption = availableNodes.find((n) => n.id === targetNodeRow.id) ?? {
      id: targetNodeRow.id,
      name: targetNodeRow.name,
      path: targetNodeRow.path,
      nodeType: targetNodeRow.nodeType,
      depth: targetNodeRow.depth,
      directResourceCount: targetNodeRow.directResourceCount,
      totalResourceCount: resources.length,
      hasCustomLayout: Boolean(storedLayout),
      isEffectiveActive: targetMeta.isEffectiveActive,
    };

    return {
      venueSlug: venue.slug,
      venueName: venue.name,
      bookingDate,
      serverNow: input.now.toISOString(),
      todayDate,
      maxAdvanceDays: defaultPolicy.maxAdvanceDays,
      slotDurationMinutes: targetPolicy.slotDurationMinutes,
      selectedStartSlot,
      selectedEndSlot,
      selectedTimeRangeLabel,
      targetNode: targetNodeOption,
      availableNodes,
      slotOptions,
      layout,
      hasCustomLayout: Boolean(storedLayout),
      resources: resourceDtos,
      summary,
    };
  } catch (error) {
    throw toServiceError(error);
  }
}
