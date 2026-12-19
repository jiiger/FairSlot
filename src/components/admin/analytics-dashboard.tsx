"use client";

import {
  Activity,
  AlertTriangle,
  BarChart3,
  Clock3,
  Flame,
  Layers,
  RefreshCw,
  ShieldCheck,
  TrendingDown,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import { EChartCanvas } from "@/components/charts/echart-canvas";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useVenueAnalytics } from "@/hooks/useAnalytics";
import {
  buildCreditDistributionOption,
  buildHeatmapOption,
  buildHourlyComparisonOption,
  buildSpaceBreakdownOption,
  formatMinutesAsReadable,
  formatPercent,
  summarizeSweepResult,
  type HeatmapMetricMode,
} from "@/lib/analyticsHelpers";
import type { VenueSummaryDto } from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface AnalyticsDashboardProps {
  venue: VenueSummaryDto;
}

const DAY_OPTIONS = [1, 3, 7, 14, 30] as const;

const HEATMAP_MODE_OPTIONS: ReadonlyArray<{
  mode: HeatmapMetricMode;
  label: string;
  desc: string;
}> = [
  { mode: "booking", label: "预约率热力图", desc: "按已预约占用时长 / 总可售容量统计" },
  {
    mode: "actual",
    label: "实际到场上座率",
    desc: "按已签到 [startAt, coalesce(completedAt, endAt)) 精确交集统计",
  },
  {
    mode: "gap",
    label: "虚高剪刀差",
    desc: "预约率 − 实际到场率，精准暴露爽约空占与早退释放热点",
  },
];

export function AnalyticsDashboard({ venue }: AnalyticsDashboardProps) {
  const [days, setDays] = useState<number>(7);
  const [heatmapMode, setHeatmapMode] = useState<HeatmapMetricMode>("booking");

  const { data, isLoading, isFetching, error, refetch } = useVenueAnalytics(
    venue.id,
    days,
    true,
  );

  const heatmapOption = useMemo(() => {
    if (!data) return null;
    return buildHeatmapOption(
      data.heatmap.dates,
      data.heatmap.slotLabels,
      data.heatmap.cells,
      heatmapMode,
    );
  }, [data, heatmapMode]);

  const hourlyOption = useMemo(() => {
    if (!data) return null;
    return buildHourlyComparisonOption(data.hourlyComparison);
  }, [data]);

  const spaceOption = useMemo(() => {
    if (!data) return null;
    return buildSpaceBreakdownOption(data.spaceNodeBreakdown);
  }, [data]);

  const creditOption = useMemo(() => {
    if (!data) return null;
    return buildCreditDistributionOption(data.creditDistribution.buckets);
  }, [data]);

  return (
    <div className="space-y-5">
      {/* 顶部周期切换与清扫摘要控制栏 */}
      <Card>
        <CardContent className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
                <BarChart3 className="h-4 w-4 text-blue-600" />
                {venue.name} · 双口径经营分析看板
              </h2>
              {data && (
                <Badge variant="outline">
                  窗口：{data.window.startDate} 至 {data.window.endDate}
                </Badge>
              )}
              {data && (
                <Badge variant="secondary">
                  活跃资源 {data.venue.activeResourceCount}/{data.venue.totalResourceCount}
                </Badge>
              )}
            </div>
            <p className="text-xs text-slate-500">
              读前已自动执行微批懒清扫（limit=30）：
              <span className="font-medium text-slate-700">
                {data ? summarizeSweepResult(data.sweepApplied) : "加载中..."}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              {DAY_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    days === d
                      ? "bg-blue-600 text-white shadow-xs"
                      : "text-slate-600 hover:text-slate-900",
                  )}
                >
                  近 {d} 天
                </button>
              ))}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void refetch()}
              disabled={isFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              刷新看板
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          {error instanceof Error ? error.message : "加载经营看板失败"}
        </div>
      )}

      {isLoading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
            />
          ))}
        </div>
      ) : (
        <>
          {/* 6 项核心 KPI 指标卡 */}
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Card>
              <CardContent className="p-4">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>口径一 · 预约率（Booking Rate）</span>
                  <Activity className="h-4 w-4 text-blue-500" />
                </div>
                <p className="mt-2 text-2xl font-bold text-slate-900">
                  {formatPercent(data.kpi.bookingRate)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  已约 {formatMinutesAsReadable(data.kpi.totalBookedMinutes)} / 可售{" "}
                  {formatMinutesAsReadable(data.kpi.totalSellableMinutes)}（有效单{" "}
                  {data.kpi.totalReservations}）
                </p>
              </CardContent>
            </Card>

            <Card className="border-emerald-200/80">
              <CardContent className="p-4">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>口径二 · 实际到场上座率（Actual）</span>
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                </div>
                <p className="mt-2 text-2xl font-bold text-emerald-700">
                  {formatPercent(data.kpi.actualAttendanceRate)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  实际在场 {formatMinutesAsReadable(data.kpi.totalAttendedMinutes)}（已完工{" "}
                  {data.kpi.completedCount} · 进行中 {data.kpi.activeCount}）
                </p>
              </CardContent>
            </Card>

            <Card
              className={cn(
                data.kpi.attendanceGap >= 0.1
                  ? "border-amber-300 bg-amber-50/40"
                  : "border-slate-200",
              )}
            >
              <CardContent className="p-4">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>虚高落差剪刀差（Gap）</span>
                  <TrendingDown className="h-4 w-4 text-amber-600" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <p className="text-2xl font-bold text-amber-700">
                    {formatPercent(data.kpi.attendanceGap)}
                  </p>
                  {data.kpi.attendanceGap >= 0.1 && (
                    <Badge variant="warning">存在虚高空占</Badge>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  预约率与实际到场率差值，量化爽约空占及提前离场差异
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>逾期爽约率（No-Show Rate）</span>
                  <AlertTriangle className="h-4 w-4 text-rose-500" />
                </div>
                <p className="mt-2 text-2xl font-bold text-rose-700">
                  {formatPercent(data.kpi.noShowRate)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  爽约 {data.kpi.noShowCount} 笔 · 主动取消 {data.kpi.cancelledCount} 笔
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>提前签退回收产能</span>
                  <Clock3 className="h-4 w-4 text-indigo-500" />
                </div>
                <p className="mt-2 text-2xl font-bold text-slate-900">
                  {formatMinutesAsReadable(data.kpi.earlyCheckoutReleasedMinutes)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  累计主动提前签退 {data.kpi.earlyCheckoutCount} 笔（未开始槽位已即时释放回池）
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span>候补递补转化率</span>
                  <Users className="h-4 w-4 text-cyan-600" />
                </div>
                <p className="mt-2 text-2xl font-bold text-slate-900">
                  {formatPercent(data.kpi.waitlistConversionRate)}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  候补总数 {data.kpi.waitlistTotal} · 获预锁 {data.kpi.waitlistOfferedCount} ·
                  成功转正 {data.kpi.waitlistFulfilledCount}
                </p>
              </CardContent>
            </Card>
          </section>

          {/* 图表 1：双口径日期 × 营业时段热力图 */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
                <div>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Flame className="h-4 w-4 text-orange-500" />
                    日期 × 营业时段双口径热力图
                  </CardTitle>
                  <CardDescription>
                    {HEATMAP_MODE_OPTIONS.find((m) => m.mode === heatmapMode)?.desc}
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {HEATMAP_MODE_OPTIONS.map((item) => (
                    <Button
                      key={item.mode}
                      size="sm"
                      variant={heatmapMode === item.mode ? "primary" : "outline"}
                      onClick={() => setHeatmapMode(item.mode)}
                    >
                      {item.label}
                    </Button>
                  ))}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {heatmapOption ? (
                <EChartCanvas
                  option={heatmapOption}
                  heightClassName={days > 14 ? "h-96" : "h-72"}
                  ariaLabel="双口径日期时段热力图"
                />
              ) : null}
            </CardContent>
          </Card>

          {/* 图表 2：分时段双口径对比 + 爽约数双轴柱折图 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                各营业时段：预约率 vs 实际到场率 & 爽约峰值
              </CardTitle>
              <CardDescription>
                同轴并排对比每个营业时间槽的预约率、实际到场率及爽约笔数，辅助识别黄金时段虚高现象。
              </CardDescription>
            </CardHeader>
            <CardContent>
              {hourlyOption ? (
                <EChartCanvas
                  option={hourlyOption}
                  heightClassName="h-72"
                  ariaLabel="分时段预约率与实际到场率对比图"
                />
              ) : null}
            </CardContent>
          </Card>

          {/* 图表 3 & 4：空间分区拆解 + 用户信用分健康分布 */}
          <section className="grid gap-5 lg:grid-cols-12">
            <Card className="min-w-0 lg:col-span-7">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Layers className="h-4 w-4 text-blue-600" />
                  一级空间分区双口径拆解
                </CardTitle>
                <CardDescription>
                  按场馆顶层空间树分区统计预约率、实际到场率、爽约笔数与活跃资源比。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {data.spaceNodeBreakdown.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 py-8 text-center text-xs text-slate-500">
                    当前场馆暂无一级空间节点数据。
                  </p>
                ) : (
                  <>
                    {spaceOption && (
                      <EChartCanvas
                        option={spaceOption}
                        heightClassName="h-56"
                        ariaLabel="空间分区双口径对比图"
                      />
                    )}
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[440px] border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500">
                            <th className="py-2 pr-3 font-medium">空间分区</th>
                            <th className="py-2 pr-3 font-medium">活跃/总资源</th>
                            <th className="py-2 pr-3 font-medium">有效单/爽约</th>
                            <th className="py-2 pr-3 font-medium">预约率</th>
                            <th className="py-2 font-medium">实际到场率</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {data.spaceNodeBreakdown.map((node) => (
                            <tr key={node.spaceNodeId}>
                              <td className="py-2 pr-3 font-medium text-slate-900">
                                {node.spaceNodeName}
                              </td>
                              <td className="py-2 pr-3 font-mono text-slate-600">
                                {node.activeResourceCount}/{node.resourceCount}
                              </td>
                              <td className="py-2 pr-3 font-mono text-slate-600">
                                {node.reservationCount} /{" "}
                                <span className={node.noShowCount > 0 ? "text-rose-600 font-semibold" : ""}>
                                  {node.noShowCount}
                                </span>
                              </td>
                              <td className="py-2 pr-3 font-mono text-blue-700">
                                {formatPercent(node.bookingRate)}
                              </td>
                              <td className="py-2 font-mono text-emerald-700">
                                {formatPercent(node.actualAttendanceRate)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <Card className="min-w-0 lg:col-span-5">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <ShieldCheck className="h-4 w-4 text-emerald-600" />
                      全平台信用分健康分布
                    </CardTitle>
                    <CardDescription>
                      共 {data.creditDistribution.totalUsers} 名普通用户，当前冷却封禁{" "}
                      <strong className="text-rose-600">
                        {data.creditDistribution.bannedUsers}
                      </strong>{" "}
                      人
                    </CardDescription>
                  </div>
                  {data.creditDistribution.bannedUsers > 0 && (
                    <Badge variant="danger">
                      封禁 {data.creditDistribution.bannedUsers} 人
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {creditOption ? (
                  <EChartCanvas
                    option={creditOption}
                    heightClassName="h-64"
                    ariaLabel="用户信用分健康分布图"
                  />
                ) : null}
              </CardContent>
            </Card>
          </section>
        </>
      )}
    </div>
  );
}
