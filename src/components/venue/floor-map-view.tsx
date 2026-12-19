"use client";

import { useMemo, useState } from "react";
import {
  ArrowUpDown,
  Bath,
  Calendar,
  CheckCircle2,
  Clock3,
  Columns3,
  DoorOpen,
  Headset,
  Map as MapIcon,
  MoveHorizontal,
  RefreshCw,
  Sun,
  Tag,
} from "lucide-react";
import { addShanghaiDays } from "@/domain/time/shanghaiTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuthUser } from "@/hooks/useAuthUser";
import { useVenueFloorLayout } from "@/hooks/useVenueLayout";
import type {
  FloorLandmark,
  FloorMapResourceItemDto,
  LandmarkType,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface FloorMapViewProps {
  venueSlug: string;
  selectedNodePath: string | null;
  selectedResourceId: string | null;
  onSelectResource: (resourceId: string) => void;
}

export const LANDMARK_META: Record<
  LandmarkType,
  { label: string; colorClass: string }
> = {
  ENTRANCE: {
    label: "入口",
    colorClass: "border-amber-200 bg-amber-50 text-amber-800",
  },
  WINDOW: {
    label: "窗户",
    colorClass: "border-sky-200 bg-sky-50 text-sky-800",
  },
  PILLAR: {
    label: "立柱",
    colorClass: "border-slate-300 bg-slate-200 text-slate-700",
  },
  DESK: {
    label: "服务台",
    colorClass: "border-indigo-200 bg-indigo-50 text-indigo-800",
  },
  ELEVATOR: {
    label: "电梯",
    colorClass: "border-violet-200 bg-violet-50 text-violet-800",
  },
  RESTROOM: {
    label: "卫生间",
    colorClass: "border-teal-200 bg-teal-50 text-teal-800",
  },
  AISLE: {
    label: "通道",
    colorClass: "border-dashed border-slate-300 bg-slate-100/70 text-slate-500",
  },
  LABEL: {
    label: "标注",
    colorClass: "border-slate-200 bg-slate-50 text-slate-600",
  },
};

export function renderLandmarkIcon(type: LandmarkType, className = "h-3.5 w-3.5") {
  switch (type) {
    case "ENTRANCE":
      return <DoorOpen className={className} />;
    case "WINDOW":
      return <Sun className={className} />;
    case "PILLAR":
      return <Columns3 className={className} />;
    case "DESK":
      return <Headset className={className} />;
    case "ELEVATOR":
      return <ArrowUpDown className={className} />;
    case "RESTROOM":
      return <Bath className={className} />;
    case "AISLE":
      return <MoveHorizontal className={className} />;
    case "LABEL":
      return <Tag className={className} />;
  }
}

function getResourceStatusClasses(
  resource: FloorMapResourceItemDto,
  isSelected: boolean,
): string {
  const ring = isSelected ? "ring-2 ring-blue-600 ring-offset-1" : "";
  if (resource.mapStatus === "AVAILABLE") {
    return cn(
      "border-emerald-400 bg-emerald-50 text-emerald-950 hover:border-emerald-500 hover:bg-emerald-100/80 cursor-pointer",
      ring,
    );
  }
  if (resource.mapStatus === "OCCUPIED" || resource.mapStatus === "PARTIAL_OCCUPIED") {
    return cn(
      "border-amber-400 bg-amber-50 text-amber-950 hover:border-amber-500 hover:bg-amber-100/80 cursor-pointer",
      ring,
    );
  }
  return cn(
    "border-slate-300 bg-slate-100 text-slate-500 cursor-not-allowed opacity-80",
    ring,
  );
}

function getStatusDotClass(status: FloorMapResourceItemDto["mapStatus"]): string {
  if (status === "AVAILABLE") return "bg-emerald-500";
  if (status === "OCCUPIED" || status === "PARTIAL_OCCUPIED") return "bg-amber-500";
  return "bg-slate-400";
}

export function FloorMapView({
  venueSlug,
  selectedNodePath,
  selectedResourceId,
  onSelectResource,
}: FloorMapViewProps) {
  const { data: authUser } = useAuthUser();
  const [explicitNodeId, setExplicitNodeId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [slotRange, setSlotRange] = useState<{ start: number; end: number } | null>(null);

  const { data, isLoading, isFetching, error, refetch } = useVenueFloorLayout({
    venueSlug,
    spaceNodeId: explicitNodeId,
    nodePath: explicitNodeId ? null : selectedNodePath,
    date: selectedDate,
    startSlot: slotRange?.start ?? null,
    endSlot: slotRange?.end ?? null,
    userId: authUser?.id ?? null,
  });

  const dateTabs = useMemo(() => {
    if (!data) return [];
    const count = Math.min(7, data.maxAdvanceDays + 1);
    return Array.from({ length: count }).map((_, offset) => {
      const value = addShanghaiDays(data.todayDate, offset);
      const label = offset === 0 ? "今日" : offset === 1 ? "明日" : value.slice(5);
      return { value, label };
    });
  }, [data]);

  const landmarkByCell = useMemo(() => {
    const map = new Map<string, FloorLandmark>();
    if (!data) return map;
    for (const lm of data.layout.landmarks) {
      map.set(`${lm.row}:${lm.col}`, lm);
    }
    return map;
  }, [data]);

  const resourceByCell = useMemo(() => {
    const map = new Map<string, FloorMapResourceItemDto>();
    if (!data) return map;
    for (const res of data.resources) {
      if (res.placement) {
        map.set(`${res.placement.row}:${res.placement.col}`, res);
      }
    }
    return map;
  }, [data]);

  const unplacedResources = useMemo(() => {
    if (!data) return [];
    return data.resources.filter((res) => res.placement === null);
  }, [data]);

  const handleClickSlot = (slotIndex: number) => {
    if (!data) return;
    const currentStart = slotRange?.start ?? data.selectedStartSlot;
    const currentEnd = slotRange?.end ?? data.selectedEndSlot;

    // 若当前是单槽且点击了右侧邻近槽位（最多连看 4 槽），扩展为区间；否则重置为新的单槽
    if (currentStart === currentEnd && slotIndex > currentStart && slotIndex - currentStart <= 3) {
      setSlotRange({ start: currentStart, end: slotIndex });
    } else {
      setSlotRange({ start: slotIndex, end: slotIndex });
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-3">
        <div className="h-10 animate-pulse rounded-xl bg-slate-100" />
        <div className="h-72 animate-pulse rounded-xl bg-slate-100" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
        {error instanceof Error ? error.message : "加载轻量平面图失败"}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 顶部控制条：分区平面图切换 + 日期切换 + 刷新 */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
            <MapIcon className="h-3.5 w-3.5 text-blue-600" />
            分区平面图：
          </span>
          {data.availableNodes.map((node) => {
            const active = data.targetNode?.id === node.id;
            return (
              <Button
                key={node.id}
                size="sm"
                variant={active ? "primary" : "outline"}
                onClick={() => {
                  setExplicitNodeId(node.id);
                  setSlotRange(null);
                }}
              >
                {node.name}
                {node.hasCustomLayout && (
                  <span
                    className={cn(
                      "ml-1 rounded px-1 text-[10px]",
                      active ? "bg-white/20 text-white" : "bg-blue-50 text-blue-700",
                    )}
                  >
                    已绘
                  </span>
                )}
              </Button>
            );
          })}
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={() => void refetch()}
          disabled={isFetching}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
          刷新亮灯
        </Button>
      </div>

      {/* 日期与联动时段选择器 */}
      <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600">
              <Calendar className="h-3.5 w-3.5 text-slate-400" />
              日期：
            </span>
            {dateTabs.map((tab) => (
              <Button
                key={tab.value}
                size="sm"
                variant={data.bookingDate === tab.value ? "primary" : "outline"}
                onClick={() => {
                  setSelectedDate(tab.value);
                  setSlotRange(null);
                }}
              >
                {tab.label}
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="default" className="font-mono">
              <Clock3 className="h-3 w-3" />
              联动时段：{data.bookingDate} {data.selectedTimeRangeLabel}
            </Badge>
          </div>
        </div>

        {/* 营业槽位条（单击切换单槽，再点后续槽位可连看多槽） */}
        <div className="flex flex-wrap gap-1">
          {data.slotOptions.map((slot) => {
            const isSelected =
              slot.slotIndex >= data.selectedStartSlot &&
              slot.slotIndex <= data.selectedEndSlot;
            return (
              <button
                key={slot.slotIndex}
                type="button"
                onClick={() => handleClickSlot(slot.slotIndex)}
                className={cn(
                  "rounded-md border px-2 py-1 font-mono text-[11px] transition-colors",
                  isSelected
                    ? "border-blue-600 bg-blue-600 font-semibold text-white"
                    : slot.isPast
                      ? "border-slate-200 bg-slate-100 text-slate-400 hover:border-slate-300"
                      : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50",
                )}
              >
                {slot.startLabel}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-slate-500">
          提示：点击任意时段单槽查看该槽亮灯；连续点击后续槽位可同时查看多槽连续占用情况。
        </p>
      </div>

      {/* 三态亮灯图例与实时统计 */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-emerald-700">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
            空闲可约 ({data.summary.available})
          </span>
          <span className="inline-flex items-center gap-1.5 text-amber-700">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
            已占 / 可候补 ({data.summary.occupied})
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-500">
            <span className="h-2.5 w-2.5 rounded-full bg-slate-400" />
            维护 / 不可约 ({data.summary.unavailable})
          </span>
        </div>
        <span className="text-[11px] text-slate-500">
          网格尺寸：{data.layout.rows} 行 × {data.layout.cols} 列 · 已摆位 {data.summary.placed}/
          {data.summary.total}
        </span>
      </div>

      {/* 轻量网格平面图画布 */}
      {data.summary.placed === 0 && data.layout.landmarks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
          该分区尚未由管理员配置平面图摆位，您可在下方直接点选未摆位资源或前往「管理员控制台 → 网格平面图摆位」点选绘制。
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-50/50 p-3">
          <div
            className="grid min-w-[520px] gap-2"
            style={{
              gridTemplateColumns: `repeat(${data.layout.cols}, minmax(76px, 1fr))`,
            }}
          >
            {Array.from({ length: data.layout.rows }).map((_, row) =>
              Array.from({ length: data.layout.cols }).map((__, col) => {
                const cellKey = `${row}:${col}`;
                const landmark = landmarkByCell.get(cellKey);
                const resource = resourceByCell.get(cellKey);

                if (landmark) {
                  const meta = LANDMARK_META[landmark.type];
                  return (
                    <div
                      key={cellKey}
                      className={cn(
                        "flex min-h-[72px] flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-center text-[11px] font-medium",
                        meta.colorClass,
                      )}
                    >
                      {renderLandmarkIcon(landmark.type)}
                      <span className="line-clamp-2 leading-tight">{landmark.label}</span>
                    </div>
                  );
                }

                if (resource) {
                  const isSelected = selectedResourceId === resource.id;
                  const canClick = resource.isEffectiveAvailable;
                  return (
                    <button
                      key={cellKey}
                      type="button"
                      disabled={!canClick}
                      onClick={() => onSelectResource(resource.id)}
                      title={`${resource.name}（${resource.code}）- ${resource.statusLabel}`}
                      className={cn(
                        "flex min-h-[72px] flex-col justify-between rounded-lg border p-2 text-left transition-all",
                        getResourceStatusClasses(resource, isSelected),
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-mono text-[11px] font-bold">
                          {resource.code}
                        </span>
                        <span
                          className={cn(
                            "h-2 w-2 shrink-0 rounded-full",
                            getStatusDotClass(resource.mapStatus),
                          )}
                        />
                      </div>
                      <span className="line-clamp-1 text-[11px] font-medium">
                        {resource.name}
                      </span>
                      <div className="flex items-center justify-between gap-1 text-[10px]">
                        <span className="truncate">{resource.statusLabel}</span>
                        {isSelected && <CheckCircle2 className="h-3 w-3 shrink-0 text-blue-600" />}
                      </div>
                    </button>
                  );
                }

                return (
                  <div
                    key={cellKey}
                    className="min-h-[72px] rounded-lg border border-dashed border-slate-200/70 bg-white/40"
                  />
                );
              }),
            )}
          </div>
        </div>
      )}

      {/* 未摆位资源降级展示区（确保任何新建资源都不丢失入口） */}
      {unplacedResources.length > 0 && (
        <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-xs font-semibold text-slate-700">
            未在平面图摆位的同区资源（{unplacedResources.length}）
          </p>
          <div className="flex flex-wrap gap-2">
            {unplacedResources.map((res) => {
              const isSelected = selectedResourceId === res.id;
              return (
                <button
                  key={res.id}
                  type="button"
                  disabled={!res.isEffectiveAvailable}
                  onClick={() => onSelectResource(res.id)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-all",
                    getResourceStatusClasses(res, isSelected),
                  )}
                >
                  <span
                    className={cn("h-2 w-2 rounded-full", getStatusDotClass(res.mapStatus))}
                  />
                  <span className="font-mono font-semibold">{res.code}</span>
                  <span>{res.name}</span>
                  <span className="text-[10px] opacity-80">· {res.statusLabel}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
