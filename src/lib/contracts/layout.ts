import { z } from "zod";
import type { AttributePrimitiveValue, NodeUnavailableReason } from "./venue";

export const SPACE_LAYOUT_CONFIG_PREFIX = "space_layout:";

export function buildSpaceLayoutConfigKey(spaceNodeId: string): string {
  return `${SPACE_LAYOUT_CONFIG_PREFIX}${spaceNodeId}`;
}

export const LandmarkTypeSchema = z.enum([
  "ENTRANCE",
  "WINDOW",
  "PILLAR",
  "DESK",
  "ELEVATOR",
  "RESTROOM",
  "AISLE",
  "LABEL",
]);

export type LandmarkType = z.infer<typeof LandmarkTypeSchema>;

export const FloorLandmarkSchema = z
  .object({
    id: z.string().trim().min(1, "地标 ID 不能为空").max(64),
    row: z.number().int().min(0).max(15),
    col: z.number().int().min(0).max(19),
    type: LandmarkTypeSchema,
    label: z.string().trim().min(1, "地标名称不能为空").max(16, "地标名称不能超过 16 字"),
  })
  .strict();

export type FloorLandmark = z.infer<typeof FloorLandmarkSchema>;

export const ResourcePlacementSchema = z
  .object({
    resourceId: z.string().trim().min(1, "资源 ID 不能为空"),
    row: z.number().int().min(0).max(15),
    col: z.number().int().min(0).max(19),
  })
  .strict();

export type ResourcePlacement = z.infer<typeof ResourcePlacementSchema>;

/**
 * 轻量网格平面图配置契约（存入 SystemConfig: space_layout:<spaceNodeId>）
 * 严格校验行列范围、坐标边界、无重复资源/地标与无格位重叠
 */
export const SpaceNodeLayoutConfigSchema = z
  .object({
    rows: z.number().int().min(2, "网格行数最少为 2").max(16, "网格行数最多为 16"),
    cols: z.number().int().min(2, "网格列数最少为 2").max(20, "网格列数最多为 20"),
    landmarks: z.array(FloorLandmarkSchema).max(120, "方位地标最多 120 个"),
    placements: z.array(ResourcePlacementSchema).max(200, "单图资源摆位最多 200 个"),
  })
  .strict()
  .superRefine((layout, ctx) => {
    const occupiedCells = new Map<string, string>();
    const seenLandmarkIds = new Set<string>();
    const seenResourceIds = new Set<string>();

    layout.landmarks.forEach((lm, index) => {
      if (seenLandmarkIds.has(lm.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["landmarks", index, "id"],
          message: `地标 ID "${lm.id}" 重复`,
        });
      }
      seenLandmarkIds.add(lm.id);

      if (lm.row >= layout.rows || lm.col >= layout.cols) {
        ctx.addIssue({
          code: "custom",
          path: ["landmarks", index],
          message: `地标 "${lm.label}" 坐标 (${lm.row}, ${lm.col}) 超出 ${layout.rows}×${layout.cols} 网格范围`,
        });
        return;
      }

      const cellKey = `${lm.row}:${lm.col}`;
      const existing = occupiedCells.get(cellKey);
      if (existing) {
        ctx.addIssue({
          code: "custom",
          path: ["landmarks", index],
          message: `坐标 (${lm.row}, ${lm.col}) 与 ${existing} 重叠`,
        });
      } else {
        occupiedCells.set(cellKey, `地标 "${lm.label}"`);
      }
    });

    layout.placements.forEach((placement, index) => {
      if (seenResourceIds.has(placement.resourceId)) {
        ctx.addIssue({
          code: "custom",
          path: ["placements", index, "resourceId"],
          message: `资源 "${placement.resourceId}" 不能在同一平面图重复摆位`,
        });
      }
      seenResourceIds.add(placement.resourceId);

      if (placement.row >= layout.rows || placement.col >= layout.cols) {
        ctx.addIssue({
          code: "custom",
          path: ["placements", index],
          message: `资源摆位坐标 (${placement.row}, ${placement.col}) 超出 ${layout.rows}×${layout.cols} 网格范围`,
        });
        return;
      }

      const cellKey = `${placement.row}:${placement.col}`;
      const existing = occupiedCells.get(cellKey);
      if (existing) {
        ctx.addIssue({
          code: "custom",
          path: ["placements", index],
          message: `坐标 (${placement.row}, ${placement.col}) 与 ${existing} 重叠`,
        });
      } else {
        occupiedCells.set(cellKey, `资源 "${placement.resourceId}"`);
      }
    });
  });

export type SpaceNodeLayoutConfig = z.infer<typeof SpaceNodeLayoutConfigSchema>;

export type FloorMapResourceStatus =
  | "AVAILABLE"
  | "OCCUPIED"
  | "PARTIAL_OCCUPIED"
  | "UNAVAILABLE"
  | "PAST";

export interface FloorMapNodeOptionDto {
  id: string;
  name: string;
  path: string;
  nodeType: string;
  depth: number;
  directResourceCount: number;
  totalResourceCount: number;
  hasCustomLayout: boolean;
  isEffectiveActive: boolean;
}

export interface FloorMapSlotOptionDto {
  slotIndex: number;
  startLabel: string;
  endLabel: string;
  isPast: boolean;
}

export interface FloorMapResourceItemDto {
  id: string;
  code: string;
  name: string;
  spaceNodeId: string;
  spaceNodeName: string;
  spaceBreadcrumb: string[];
  attributes: Record<string, AttributePrimitiveValue>;
  isAvailable: boolean;
  isEffectiveAvailable: boolean;
  unavailableReason: NodeUnavailableReason;
  minScoreToBook: number;
  placement: { row: number; col: number } | null;
  mapStatus: FloorMapResourceStatus;
  statusLabel: string;
  occupiedSlotCount: number;
  totalSelectedSlotCount: number;
  canWaitlist: boolean;
  isOccupiedByCurrentUser: boolean;
}

export interface VenueFloorLayoutData {
  venueSlug: string;
  venueName: string;
  bookingDate: string;
  serverNow: string;
  todayDate: string;
  maxAdvanceDays: number;
  slotDurationMinutes: 30 | 60;
  selectedStartSlot: number;
  selectedEndSlot: number;
  selectedTimeRangeLabel: string;
  targetNode: FloorMapNodeOptionDto | null;
  availableNodes: FloorMapNodeOptionDto[];
  slotOptions: FloorMapSlotOptionDto[];
  layout: SpaceNodeLayoutConfig;
  hasCustomLayout: boolean;
  resources: FloorMapResourceItemDto[];
  summary: {
    total: number;
    placed: number;
    available: number;
    occupied: number;
    unavailable: number;
  };
}

export interface SaveSpaceNodeLayoutData {
  spaceNodeId: string;
  spaceNodeName: string;
  layout: SpaceNodeLayoutConfig;
  updatedAt: string;
}
