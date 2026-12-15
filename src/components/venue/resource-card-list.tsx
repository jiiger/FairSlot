"use client";

import {
  Ban,
  CalendarRange,
  CheckCircle2,
  Clock3,
  MapPin,
  RotateCcw,
  SearchX,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  AttributeFieldDef,
  AttributePrimitiveValue,
  AttributeSchemaDef,
  NodeUnavailableReason,
  ResourceItemDto,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface ResourceCardListProps {
  resources: ResourceItemDto[];
  attributeSchema: AttributeSchemaDef;
  selectedResourceId: string | null;
  onSelectResource: (resourceId: string) => void;
  onClearAllFilters: () => void;
  hasActiveFilters: boolean;
  isLoading?: boolean;
  errorMessage?: string | null;
}

function formatMinuteRange(startMinute: number, endMinute: number): string {
  const fmt = (m: number) => {
    const hh = String(Math.floor(m / 60)).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  };
  return `${fmt(startMinute)}–${fmt(endMinute)}`;
}

function formatUnavailableLabel(reason: NodeUnavailableReason): string {
  switch (reason) {
    case "VENUE_INACTIVE":
      return "场馆已暂停开放";
    case "ANCESTOR_INACTIVE":
    case "NODE_INACTIVE":
      return "所属区域已暂停开放";
    case "RESOURCE_UNAVAILABLE":
      return "资源维护中";
    default:
      return "暂不可预约";
  }
}

function formatAttributeBadgeText(
  field: AttributeFieldDef,
  value: AttributePrimitiveValue | undefined,
): string | null {
  if (value === undefined) return null;
  if (field.type === "boolean") {
    return value ? `有${field.label}` : `无${field.label}`;
  }
  if (field.type === "number") {
    return `${field.label} ${value}${field.unit ?? ""}`;
  }
  return `${field.label}: ${value}`;
}

export function ResourceCardList({
  resources,
  attributeSchema,
  selectedResourceId,
  onSelectResource,
  onClearAllFilters,
  hasActiveFilters,
  isLoading,
  errorMessage,
}: ResourceCardListProps) {
  if (isLoading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="h-36 animate-pulse rounded-xl border border-slate-200 bg-slate-100/80"
          />
        ))}
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-700">
        <p className="font-medium">检索资源失败</p>
        <p className="mt-1 text-xs">{errorMessage}</p>
      </div>
    );
  }

  if (resources.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-6 py-12 text-center">
        <SearchX className="h-8 w-8 text-slate-400" />
        <p className="mt-3 text-sm font-medium text-slate-800">当前筛选条件下暂无匹配资源</p>
        <p className="mt-1 text-xs text-slate-500">
          可以尝试切换到更上层空间区域，或放宽动态属性筛选条件。
        </p>
        {hasActiveFilters && (
          <Button variant="outline" size="sm" className="mt-4" onClick={onClearAllFilters}>
            <RotateCcw className="h-3.5 w-3.5" />
            清空筛选并查看全部
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {resources.map((resource) => {
        const isSelected = selectedResourceId === resource.id;
        const policy = resource.effectivePolicySummary;

        return (
          <button
            key={resource.id}
            type="button"
            disabled={!resource.isEffectiveAvailable}
            onClick={() => onSelectResource(resource.id)}
            className={cn(
              "flex flex-col justify-between rounded-xl border bg-white p-4 text-left transition-all",
              resource.isEffectiveAvailable
                ? "cursor-pointer hover:border-blue-300 hover:shadow-xs"
                : "cursor-not-allowed border-slate-200 bg-slate-50 opacity-70",
              isSelected && "border-blue-600 ring-2 ring-blue-100",
            )}
          >
            <div className="space-y-2.5">
              {/* 顶部：编码名称 + 可用状态 */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                      {resource.code}
                    </span>
                    <h3 className="truncate text-sm font-semibold text-slate-900">
                      {resource.name}
                    </h3>
                  </div>
                  <p className="mt-1 flex items-center gap-1 truncate text-xs text-slate-500">
                    <MapPin className="h-3 w-3 shrink-0 text-slate-400" />
                    {resource.spaceBreadcrumb.join(" / ")}
                  </p>
                </div>

                {resource.isEffectiveAvailable ? (
                  isSelected ? (
                    <Badge variant="default">
                      <CheckCircle2 className="h-3 w-3" />
                      已选中
                    </Badge>
                  ) : (
                    <Badge variant="success">可预约</Badge>
                  )
                ) : (
                  <Badge variant="danger">
                    <Ban className="h-3 w-3" />
                    {formatUnavailableLabel(resource.unavailableReason)}
                  </Badge>
                )}
              </div>

              {/* 动态属性徽章（按场馆 attributeSchema 渲染） */}
              <div className="flex flex-wrap gap-1.5">
                {attributeSchema.map((field) => {
                  const rawVal = resource.attributes[field.key];
                  const label = formatAttributeBadgeText(field, rawVal);
                  if (!label) return null;
                  const isNegativeBool = field.type === "boolean" && rawVal === false;
                  return (
                    <Badge
                      key={field.key}
                      variant={isNegativeBool ? "outline" : "secondary"}
                      className={cn(isNegativeBool && "text-slate-400")}
                    >
                      {label}
                    </Badge>
                  );
                })}
              </div>
            </div>

            {/* 底部：合并后的有效节点策略摘要 */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1">
                  <Clock3 className="h-3 w-3 text-slate-400" />
                  {formatMinuteRange(policy.openStartMinute, policy.openEndMinute)} ·{" "}
                  {policy.slotDurationMinutes}m/槽
                </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-1 font-medium",
                    policy.minScoreToBook > 60 ? "text-amber-700" : "text-slate-600",
                  )}
                >
                  <ShieldCheck className="h-3 w-3" />
                  信用≥{policy.minScoreToBook}
                </span>
                {policy.allowTempLeave ? (
                  <span className="text-emerald-700">支持暂离({policy.maxTempLeaveCount}次)</span>
                ) : (
                  <span className="text-slate-400">不可暂离</span>
                )}
              </div>
              {isSelected && (
                <span className="inline-flex items-center gap-1 font-medium text-blue-600">
                  <CalendarRange className="h-3 w-3" />
                  Day 3 选座就绪
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}
