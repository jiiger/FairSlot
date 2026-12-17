"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Eraser,
  Grid2X2,
  MapPin,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LANDMARK_META, renderLandmarkIcon } from "@/components/venue/floor-map-view";
import { useSaveSpaceNodeLayout } from "@/hooks/useAdminConfig";
import { useVenueFloorLayout } from "@/hooks/useVenueLayout";
import type {
  FloorLandmark,
  LandmarkType,
  ResourcePlacement,
  SpaceNodeLayoutConfig,
  VenueSummaryDto,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface FloorLayoutEditorProps {
  venue: VenueSummaryDto;
}

const LANDMARK_TYPES: LandmarkType[] = [
  "ENTRANCE",
  "WINDOW",
  "DESK",
  "ELEVATOR",
  "PILLAR",
  "AISLE",
  "RESTROOM",
  "LABEL",
];

export function FloorLayoutEditor({ venue }: FloorLayoutEditorProps) {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [draftState, setDraftState] = useState<{
    nodeId: string;
    layout: SpaceNodeLayoutConfig;
  } | null>(null);

  const [toolMode, setToolMode] = useState<"resource" | "landmark" | "erase">("resource");
  const [activeResourceId, setActiveResourceId] = useState<string | null>(null);
  const [activeLandmarkType, setActiveLandmarkType] = useState<LandmarkType>("ENTRANCE");
  const [landmarkLabel, setLandmarkLabel] = useState("主入口");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null,
  );

  const { data: layoutData, isLoading } = useVenueFloorLayout({
    venueSlug: venue.slug,
    spaceNodeId: selectedNodeId,
  });
  const saveLayout = useSaveSpaceNodeLayout();

  const effectiveNodeId = layoutData?.targetNode?.id ?? selectedNodeId;
  const activeLayout: SpaceNodeLayoutConfig =
    draftState && effectiveNodeId && draftState.nodeId === effectiveNodeId
      ? draftState.layout
      : (layoutData?.layout ?? { rows: 5, cols: 6, landmarks: [], placements: [] });

  const { rows, cols, landmarks, placements } = activeLayout;

  const updateDraftLayout = (
    updater: (prev: SpaceNodeLayoutConfig) => SpaceNodeLayoutConfig,
  ) => {
    if (!effectiveNodeId) return;
    setDraftState((prev) => {
      const base =
        prev && prev.nodeId === effectiveNodeId
          ? prev.layout
          : (layoutData?.layout ?? { rows: 5, cols: 6, landmarks: [], placements: [] });
      return {
        nodeId: effectiveNodeId,
        layout: updater(base),
      };
    });
  };

  const resourceById = useMemo(() => {
    return new Map((layoutData?.resources ?? []).map((r) => [r.id, r]));
  }, [layoutData]);

  const placedResourceIds = useMemo(
    () => new Set(placements.map((p) => p.resourceId)),
    [placements],
  );

  const unplacedResources = useMemo(
    () => (layoutData?.resources ?? []).filter((r) => !placedResourceIds.has(r.id)),
    [layoutData, placedResourceIds],
  );

  const landmarkByCell = useMemo(() => {
    const map = new Map<string, FloorLandmark>();
    for (const lm of landmarks) {
      map.set(`${lm.row}:${lm.col}`, lm);
    }
    return map;
  }, [landmarks]);

  const placementByCell = useMemo(() => {
    const map = new Map<string, ResourcePlacement>();
    for (const p of placements) {
      map.set(`${p.row}:${p.col}`, p);
    }
    return map;
  }, [placements]);

  const handleResizeGrid = (nextRows: number, nextCols: number) => {
    const clampedRows = Math.max(2, Math.min(16, nextRows));
    const clampedCols = Math.max(2, Math.min(20, nextCols));
    updateDraftLayout((prev) => ({
      rows: clampedRows,
      cols: clampedCols,
      landmarks: prev.landmarks.filter((lm) => lm.row < clampedRows && lm.col < clampedCols),
      placements: prev.placements.filter((p) => p.row < clampedRows && p.col < clampedCols),
    }));
  };

  const handleCellClick = (row: number, col: number) => {
    const cellKey = `${row}:${col}`;
    const existingLandmark = landmarkByCell.get(cellKey);
    const existingPlacement = placementByCell.get(cellKey);

    if (toolMode === "erase") {
      updateDraftLayout((prev) => ({
        ...prev,
        landmarks: existingLandmark
          ? prev.landmarks.filter((lm) => lm.id !== existingLandmark.id)
          : prev.landmarks,
        placements: existingPlacement
          ? prev.placements.filter((p) => p.resourceId !== existingPlacement.resourceId)
          : prev.placements,
      }));
      return;
    }

    if (toolMode === "resource") {
      if (existingPlacement) {
        updateDraftLayout((prev) => ({
          ...prev,
          placements: prev.placements.filter(
            (p) => p.resourceId !== existingPlacement.resourceId,
          ),
        }));
        setActiveResourceId(existingPlacement.resourceId);
        return;
      }
      if (existingLandmark) {
        setFeedback({ type: "error", text: "该格位已有方位地标，请先切换擦除工具移除或选择空白格。" });
        return;
      }
      const targetResId = activeResourceId ?? unplacedResources[0]?.id ?? null;
      if (!targetResId) {
        setFeedback({ type: "error", text: "当前分区已无待摆位资源，可点击已有资源移位。" });
        return;
      }
      updateDraftLayout((prev) => ({
        ...prev,
        placements: [
          ...prev.placements.filter((p) => p.resourceId !== targetResId),
          { resourceId: targetResId, row, col },
        ],
      }));
      const nextUnplaced = unplacedResources.find((r) => r.id !== targetResId);
      setActiveResourceId(nextUnplaced?.id ?? null);
      setFeedback(null);
      return;
    }

    if (toolMode === "landmark") {
      if (existingLandmark) {
        updateDraftLayout((prev) => ({
          ...prev,
          landmarks: prev.landmarks.filter((lm) => lm.id !== existingLandmark.id),
        }));
        return;
      }
      if (existingPlacement) {
        setFeedback({ type: "error", text: "该格位已摆位资源，请先移除资源或选择空白格。" });
        return;
      }
      const label = landmarkLabel.trim() || LANDMARK_META[activeLandmarkType].label;
      updateDraftLayout((prev) => ({
        ...prev,
        landmarks: [
          ...prev.landmarks,
          {
            id: `lm-${row}-${col}-${Date.now()}`,
            row,
            col,
            type: activeLandmarkType,
            label,
          },
        ],
      }));
      setFeedback(null);
    }
  };

  const handleAutoArrange = () => {
    if (!layoutData) return;
    const occupied = new Set<string>([
      ...landmarks.map((l) => `${l.row}:${l.col}`),
      ...placements.map((p) => `${p.row}:${p.col}`),
    ]);
    const added: ResourcePlacement[] = [];
    const queue = [...unplacedResources];

    for (let r = 0; r < rows && queue.length > 0; r += 1) {
      for (let c = 0; c < cols && queue.length > 0; c += 1) {
        const key = `${r}:${c}`;
        if (occupied.has(key)) continue;
        const nextRes = queue.shift()!;
        added.push({ resourceId: nextRes.id, row: r, col: c });
        occupied.add(key);
      }
    }

    if (added.length > 0) {
      updateDraftLayout((prev) => ({
        ...prev,
        placements: [...prev.placements, ...added],
      }));
      setFeedback({ type: "success", text: `已自动排布 ${added.length} 项未摆位资源，记得点击「保存平面图」。` });
    }
  };

  const handleSave = async () => {
    if (!effectiveNodeId) return;
    setFeedback(null);
    const payload: SpaceNodeLayoutConfig = {
      rows,
      cols,
      landmarks,
      placements,
    };
    try {
      const res = await saveLayout.mutateAsync({
        spaceNodeId: effectiveNodeId,
        layout: payload,
      });
      setDraftState(null);
      setFeedback({
        type: "success",
        text: `已保存「${res.spaceNodeName}」轻量网格平面图（${rows}×${cols}，${placements.length} 项资源摆位，${landmarks.length} 个方位地标），用户端平面图视图已即时同步！`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "保存平面图失败",
      });
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Grid2X2 className="h-4 w-4 text-blue-600" />
                轻量网格平面图摆位与地标编辑器
              </CardTitle>
              <CardDescription>
                选择当前场馆「{venue.name}」的楼层或分区节点，点选网格摆放资源坐标与窗户/入口/前台等方位地标。
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={handleAutoArrange}>
                <Sparkles className="h-3.5 w-3.5" />
                一键排布未摆位资源
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  updateDraftLayout((prev) => ({ ...prev, landmarks: [], placements: [] }));
                }}
              >
                <Trash2 className="h-3.5 w-3.5 text-rose-500" />
                清空画布
              </Button>
              <Button
                size="sm"
                onClick={() => void handleSave()}
                disabled={!effectiveNodeId || saveLayout.isPending}
              >
                <Save className="h-3.5 w-3.5" />
                {saveLayout.isPending ? "保存中..." : "保存平面图"}
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* 节点切换 + 行列尺寸控制 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs font-semibold text-slate-700">目标空间节点：</span>
              {(layoutData?.availableNodes ?? []).map((node) => (
                <Button
                  key={node.id}
                  size="sm"
                  variant={effectiveNodeId === node.id ? "primary" : "outline"}
                  onClick={() => {
                    setSelectedNodeId(node.id);
                    setDraftState(null);
                    setFeedback(null);
                  }}
                >
                  {node.name} ({node.totalResourceCount})
                </Button>
              ))}
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-600">行数</span>
              <Input
                type="number"
                min={2}
                max={16}
                value={rows}
                onChange={(e) => handleResizeGrid(Number(e.target.value) || 2, cols)}
                className="h-8 w-16 text-center font-mono text-xs"
              />
              <span className="text-slate-600">列数</span>
              <Input
                type="number"
                min={2}
                max={20}
                value={cols}
                onChange={(e) => handleResizeGrid(rows, Number(e.target.value) || 2)}
                className="h-8 w-16 text-center font-mono text-xs"
              />
            </div>
          </div>

          {feedback && (
            <div
              className={cn(
                "flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs",
                feedback.type === "success"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-rose-200 bg-rose-50 text-rose-800",
              )}
            >
              {feedback.type === "success" ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              ) : (
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {isLoading ? (
            <div className="h-72 animate-pulse rounded-xl bg-slate-100" />
          ) : (
            <div className="grid gap-4 lg:grid-cols-12">
              {/* 左侧画笔与待摆位池 */}
              <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 lg:col-span-4">
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant={toolMode === "resource" ? "primary" : "outline"}
                    onClick={() => setToolMode("resource")}
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    摆位资源
                  </Button>
                  <Button
                    size="sm"
                    variant={toolMode === "landmark" ? "primary" : "outline"}
                    onClick={() => setToolMode("landmark")}
                  >
                    放置地标
                  </Button>
                  <Button
                    size="sm"
                    variant={toolMode === "erase" ? "destructive" : "outline"}
                    onClick={() => setToolMode("erase")}
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    擦除
                  </Button>
                </div>

                {toolMode === "resource" && (
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-slate-700">
                      待摆位资源（{unplacedResources.length}）
                    </p>
                    <p className="text-[11px] text-slate-500">
                      选中下方资源后点击右侧空白格落位；点击已摆位资源可移回池中换位。
                    </p>
                    {unplacedResources.length === 0 ? (
                      <p className="rounded-lg bg-emerald-50 p-2.5 text-xs text-emerald-800">
                        当前节点资源已全部摆位完成！
                      </p>
                    ) : (
                      <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                        {unplacedResources.map((res) => {
                          const selected =
                            (activeResourceId ?? unplacedResources[0]?.id) === res.id;
                          return (
                            <button
                              key={res.id}
                              type="button"
                              onClick={() => setActiveResourceId(res.id)}
                              className={cn(
                                "flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                                selected
                                  ? "border-blue-600 bg-blue-50 text-blue-900"
                                  : "border-slate-200 bg-white hover:border-blue-300",
                              )}
                            >
                              <span className="truncate font-medium">{res.name}</span>
                              <Badge variant="outline" className="ml-2 shrink-0 font-mono text-[10px]">
                                {res.code}
                              </Badge>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {toolMode === "landmark" && (
                  <div className="space-y-2.5">
                    <p className="text-xs font-semibold text-slate-700">选择方位地标类型</p>
                    <div className="grid grid-cols-2 gap-1.5">
                      {LANDMARK_TYPES.map((type) => {
                        const meta = LANDMARK_META[type];
                        return (
                          <button
                            key={type}
                            type="button"
                            onClick={() => {
                              setActiveLandmarkType(type);
                              setLandmarkLabel(meta.label);
                            }}
                            className={cn(
                              "flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium",
                              activeLandmarkType === type
                                ? "border-blue-600 ring-1 ring-blue-500"
                                : "border-slate-200",
                              meta.colorClass,
                            )}
                          >
                            {renderLandmarkIcon(type)}
                            {meta.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-600">
                        地标自定义标注文字
                      </label>
                      <Input
                        value={landmarkLabel}
                        onChange={(e) => setLandmarkLabel(e.target.value)}
                        maxLength={16}
                        placeholder="如 北侧落地窗 / 东门入口"
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>
                )}

                {toolMode === "erase" && (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                    擦除模式：点击右侧画布任意资源或地标格位即可移除。
                  </p>
                )}
              </div>

              {/* 右侧交互网格画布 */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-50/70 p-3 lg:col-span-8">
                <div
                  className="grid min-w-[480px] gap-1.5"
                  style={{
                    gridTemplateColumns: `repeat(${cols}, minmax(68px, 1fr))`,
                  }}
                >
                  {Array.from({ length: rows }).map((_, row) =>
                    Array.from({ length: cols }).map((__, col) => {
                      const cellKey = `${row}:${col}`;
                      const lm = landmarkByCell.get(cellKey);
                      const pl = placementByCell.get(cellKey);
                      const res = pl ? resourceById.get(pl.resourceId) : null;

                      if (lm) {
                        const meta = LANDMARK_META[lm.type];
                        return (
                          <button
                            key={cellKey}
                            type="button"
                            onClick={() => handleCellClick(row, col)}
                            className={cn(
                              "flex min-h-[64px] flex-col items-center justify-center gap-1 rounded-lg border px-1 py-1.5 text-center text-[11px] font-medium transition hover:opacity-80",
                              meta.colorClass,
                            )}
                          >
                            {renderLandmarkIcon(lm.type)}
                            <span className="line-clamp-2 leading-tight">{lm.label}</span>
                          </button>
                        );
                      }

                      if (res) {
                        return (
                          <button
                            key={cellKey}
                            type="button"
                            onClick={() => handleCellClick(row, col)}
                            className="flex min-h-[64px] flex-col justify-between rounded-lg border border-emerald-400 bg-emerald-50 p-1.5 text-left text-emerald-950 transition hover:border-blue-500 hover:bg-blue-50"
                          >
                            <span className="truncate font-mono text-[10px] font-bold">
                              {res.code}
                            </span>
                            <span className="line-clamp-2 text-[10px] leading-tight">
                              {res.name}
                            </span>
                          </button>
                        );
                      }

                      return (
                        <button
                          key={cellKey}
                          type="button"
                          onClick={() => handleCellClick(row, col)}
                          className="flex min-h-[64px] items-center justify-center rounded-lg border border-dashed border-slate-300 bg-white/80 font-mono text-[10px] text-slate-300 transition hover:border-blue-400 hover:bg-blue-50/50 hover:text-blue-500"
                        >
                          {row},{col}
                        </button>
                      );
                    }),
                  )}
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
