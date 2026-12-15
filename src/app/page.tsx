"use client";

import {
  Building2,
  CalendarRange,
  Layers,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { formatVenueQuotaBadge } from "@/components/layout/app-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AttributeFilterBar } from "@/components/venue/attribute-filter-bar";
import { ResourceCardList } from "@/components/venue/resource-card-list";
import { SpaceTreeNav } from "@/components/venue/space-tree-nav";
import { useAuthUser } from "@/hooks/useAuthUser";
import { useVenueResources, useVenues, useVenueTree } from "@/hooks/useVenues";
import { useAppStore } from "@/stores/useAppStore";

const SCENARIO_LABELS: Record<string, string> = {
  BADMINTON: "分时权重 · 2 层球馆",
  LIBRARY: "日时长配额 · 4 层空间树",
  PARKING: "24h 预约 · 5 层车库",
};

function formatOpenHours(startMinute: number, endMinute: number): string {
  const fmt = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  return `${fmt(startMinute)}–${fmt(endMinute)}`;
}

export default function HomePage() {
  const activeVenueSlug = useAppStore((s) => s.activeVenueSlug);
  const selectedNodePath = useAppStore((s) => s.selectedNodePath);
  const attributeFilters = useAppStore((s) => s.attributeFilters);
  const selectedResourceId = useAppStore((s) => s.selectedResourceId);
  const setActiveVenueSlug = useAppStore((s) => s.setActiveVenueSlug);
  const setSelectedNodePath = useAppStore((s) => s.setSelectedNodePath);
  const setAttributeFilter = useAppStore((s) => s.setAttributeFilter);
  const clearAttributeFilters = useAppStore((s) => s.clearAttributeFilters);
  const clearAllVenueFilters = useAppStore((s) => s.clearAllVenueFilters);
  const setSelectedResourceId = useAppStore((s) => s.setSelectedResourceId);
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);

  const { data: user } = useAuthUser();
  const { data: venuesData, isLoading: venuesLoading } = useVenues();

  const venues = venuesData?.venues ?? [];
  const activeVenue =
    venues.find((v) => v.slug === activeVenueSlug) ?? venues[0] ?? null;
  const effectiveSlug = activeVenue?.slug ?? activeVenueSlug;

  const { data: treeData, isLoading: treeLoading } = useVenueTree(effectiveSlug);
  const {
    data: resourcesData,
    isLoading: resourcesLoading,
    error: resourcesError,
  } = useVenueResources(effectiveSlug, selectedNodePath, attributeFilters);

  const resources = resourcesData?.resources ?? [];
  const selectedResource = resources.find((r) => r.id === selectedResourceId) ?? null;
  const hasActiveFilters =
    selectedNodePath !== null || Object.keys(attributeFilters).length > 0;

  return (
    <div className="space-y-6">
      {/* 顶部真实场馆上下文横幅 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="default">当前场馆</Badge>
              {activeVenue && (
                <>
                  <Badge variant="secondary">
                    {SCENARIO_LABELS[activeVenue.scenarioType] ?? activeVenue.scenarioType}
                  </Badge>
                  <Badge variant="outline">{formatVenueQuotaBadge(activeVenue)}</Badge>
                  <Badge variant="outline">
                    开放 {formatOpenHours(
                      activeVenue.defaultPolicy.openStartMinute,
                      activeVenue.defaultPolicy.openEndMinute,
                    )}
                  </Badge>
                </>
              )}
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              {activeVenue?.name ?? (venuesLoading ? "加载场馆中..." : "FairSlot 场馆调度中心")}
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-slate-500">
              {activeVenue?.description ??
                "无需支付押金或费用，基于配额权重与信用声誉机制实现公共资源的公平预约、准时核销与动态候补递补。"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!user && (
              <Button onClick={() => setLoginDialogOpen(true)}>登录查看个人信用与配额</Button>
            )}
            <div className="flex flex-wrap gap-1.5">
              {venues.map((venue) => (
                <Button
                  key={venue.slug}
                  size="sm"
                  variant={venue.slug === effectiveSlug ? "primary" : "outline"}
                  onClick={() => setActiveVenueSlug(venue.slug)}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  {venue.name}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 主工作区：左侧无限层级空间树（4列） + 右侧动态属性筛选与资源列表（8列） */}
      <section className="grid gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-4 lg:self-start">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-blue-600" />
                空间层级树
              </CardTitle>
              <Badge variant="secondary">
                {activeVenue ? `${activeVenue.spaceNodeCount} 节点` : "..."}
              </Badge>
            </div>
            <CardDescription>
              点击任意楼层、片区或排组钻取子树资源，节点徽章实时展示白名单策略覆写。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <SpaceTreeNav
              tree={treeData?.tree ?? []}
              selectedNodePath={selectedNodePath}
              onSelectNodePath={setSelectedNodePath}
              isLoading={treeLoading}
            />
          </CardContent>
        </Card>

        <div className="space-y-4 lg:col-span-8">
          {/* 动态属性筛选面板（按当前场馆 attributeSchema 自动生成） */}
          <AttributeFilterBar
            key={effectiveSlug}
            schema={activeVenue?.attributeSchema ?? []}
            filters={attributeFilters}
            onChangeFilter={setAttributeFilter}
            onClearFilters={clearAttributeFilters}
          />

          {/* 检索结果卡片列表 */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-blue-600" />
                  可预约资源列表
                </CardTitle>
                <div className="flex items-center gap-2">
                  {selectedNodePath && (
                    <Badge variant="outline" className="font-mono text-[11px]">
                      {selectedNodePath}
                    </Badge>
                  )}
                  <Badge variant="secondary">共 {resourcesData?.total ?? 0} 项</Badge>
                </div>
              </div>
              <CardDescription>
                支持按空间子树前缀（text_pattern_ops）与动态属性（JSONB GIN）组合实时检索；点击资源卡片选中目标后将对接时间网格选座。
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ResourceCardList
                resources={resources}
                attributeSchema={activeVenue?.attributeSchema ?? []}
                selectedResourceId={selectedResourceId}
                onSelectResource={setSelectedResourceId}
                onClearAllFilters={clearAllVenueFilters}
                hasActiveFilters={hasActiveFilters}
                isLoading={resourcesLoading}
                errorMessage={resourcesError instanceof Error ? resourcesError.message : null}
              />
            </CardContent>
          </Card>

          {/* Day 3 时间网格选座承接栏 */}
          <Card className="border-dashed">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <CalendarRange className="h-4 w-4 text-blue-600" />
                  00:00 锚定单日时间网格选座矩阵
                </CardTitle>
                <Badge variant="outline">Day 3 接入</Badge>
              </div>
              <CardDescription>
                {selectedResource ? (
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-slate-700">
                    已锁定目标资源：
                    <strong className="font-semibold text-blue-700">
                      {selectedResource.name} ({selectedResource.code})
                    </strong>
                    · 准入信用 ≥ {selectedResource.effectivePolicySummary.minScoreToBook} 分 ·
                    单槽 {selectedResource.effectivePolicySummary.slotDurationMinutes} 分钟
                  </span>
                ) : (
                  "点击上方任一可用资源卡片即可选中目标；Day 3 将在此挂载连续多槽框选、实时配额预览与 409 转候补。"
                )}
              </CardDescription>
            </CardHeader>
          </Card>
        </div>
      </section>

      {/* 底部机制说明条 */}
      <section className="grid gap-3 md:grid-cols-3">
        <div className="flex items-start gap-3 rounded-xl border border-slate-200/80 bg-white p-4">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
          <div className="text-xs leading-relaxed text-slate-600">
            <p className="font-semibold text-slate-900">无货币配额调节</p>
            分时权重积分与单日时长上限双模式并存，子节点可按白名单覆写局部权重引导错峰。
          </div>
        </div>
        <div className="flex items-start gap-3 rounded-xl border border-slate-200/80 bg-white p-4">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <div className="text-xs leading-relaxed text-slate-600">
            <p className="font-semibold text-slate-900">信用准入只紧不松</p>
            全平台 0–100 分声誉账本，特殊专区可向上收紧准入分（如考研专区 ≥ 80 分），杜绝规则越权。
          </div>
        </div>
        <div className="flex items-start gap-3 rounded-xl border border-slate-200/80 bg-white p-4">
          <Layers className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
          <div className="text-xs leading-relaxed text-slate-600">
            <p className="font-semibold text-slate-900">多场景零代码扩展</p>
            2 层球馆、4 层图书馆、5 层地下车库共用一套空间树与动态属性引擎，Day 5 将开放可视化新建场馆。
          </div>
        </div>
      </section>
    </div>
  );
}
