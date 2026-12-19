import type { EChartsOption } from "echarts";
import type {
  AnalyticsCreditBucketDto,
  AnalyticsHeatmapCellDto,
  AnalyticsHourlyComparisonDto,
  AnalyticsSpaceNodeBreakdownDto,
  SweepSummaryDto,
} from "@/lib/contracts";

export type HeatmapMetricMode = "booking" | "actual" | "gap";

export function formatPercent(rate: number, digits = 1): string {
  const safe = Number.isFinite(rate) ? Math.max(0, Math.min(1, rate)) : 0;
  return `${(safe * 100).toFixed(digits)}%`;
}

export function formatMinutesAsReadable(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe} 分钟`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`;
}

export function formatClockOffsetLabel(offsetMinutes: number): string {
  if (!Number.isFinite(offsetMinutes) || offsetMinutes <= 0) {
    return "实时基准";
  }
  const rounded = Math.round(offsetMinutes);
  const days = Math.floor(rounded / 1440);
  const remAfterDays = rounded % 1440;
  const hours = Math.floor(remAfterDays / 60);
  const mins = remAfterDays % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}天`);
  if (hours > 0) parts.push(`${hours}小时`);
  if (mins > 0) parts.push(`${mins}分`);
  return `+${parts.join("")}`;
}

export function summarizeSweepResult(summary: SweepSummaryDto | null | undefined): string {
  if (!summary) return "未执行清扫";
  const parts: string[] = [];
  if (summary.noShowConfirmed > 0) parts.push(`爽约结算 ${summary.noShowConfirmed}`);
  if (summary.noShowTempLeaves > 0) parts.push(`暂离超时 ${summary.noShowTempLeaves}`);
  const naturalCompleted = summary.completedCheckIns + summary.completedTempLeaves;
  if (naturalCompleted > 0) parts.push(`自然完工 ${naturalCompleted}`);
  if (summary.expiredHoldings > 0) parts.push(`预锁超时 ${summary.expiredHoldings}`);
  if (summary.waitlistOffersCreated > 0) parts.push(`候补递补 ${summary.waitlistOffersCreated}`);
  if (summary.expiredWaitlists > 0) parts.push(`候补过期 ${summary.expiredWaitlists}`);
  if (summary.cooldownRecoveredUsers > 0) parts.push(`冷却解封 ${summary.cooldownRecoveredUsers}`);
  return parts.length > 0 ? parts.join(" · ") : "无新增逾期状态变更";
}

export function computeHeatmapMetricPercent(
  cell: Pick<AnalyticsHeatmapCellDto, "bookingRate" | "actualAttendanceRate">,
  mode: HeatmapMetricMode,
): number {
  const raw =
    mode === "booking"
      ? cell.bookingRate
      : mode === "actual"
        ? cell.actualAttendanceRate
        : Math.max(0, cell.bookingRate - cell.actualAttendanceRate);
  return Math.round(Math.max(0, Math.min(1, raw)) * 1000) / 10;
}

export function buildHeatmapOption(
  dates: string[],
  slotLabels: string[],
  cells: AnalyticsHeatmapCellDto[],
  mode: HeatmapMetricMode,
): EChartsOption {
  const modeMeta: Record<
    HeatmapMetricMode,
    { label: string; colors: string[] }
  > = {
    booking: {
      label: "预约率",
      colors: ["#f1f5f9", "#bfdbfe", "#60a5fa", "#2563eb", "#1d4ed8"],
    },
    actual: {
      label: "实际到场上座率",
      colors: ["#f1f5f9", "#a7f3d0", "#34d399", "#059669", "#047857"],
    },
    gap: {
      label: "虚高落差（预约 − 到场）",
      colors: ["#f8fafc", "#fef3c7", "#fbbf24", "#f97316", "#e11d48"],
    },
  };

  const meta = modeMeta[mode];
  const cellMap = new Map<string, AnalyticsHeatmapCellDto>();
  const seriesData: Array<[number, number, number]> = cells.map((cell) => {
    cellMap.set(`${cell.slotPosition}:${cell.dateIndex}`, cell);
    return [cell.slotPosition, cell.dateIndex, computeHeatmapMetricPercent(cell, mode)];
  });

  const shortDates = dates.map((d) => d.slice(5));

  return {
    animationDuration: 300,
    tooltip: {
      position: "top",
      backgroundColor: "rgba(15, 23, 42, 0.94)",
      borderWidth: 0,
      textStyle: { color: "#f8fafc", fontSize: 12 },
      formatter: (params: unknown) => {
        const p = params as { value?: [number, number, number] };
        const value = p.value;
        if (!value) return "";
        const cell = cellMap.get(`${value[0]}:${value[1]}`);
        if (!cell) return "";
        const gap = Math.max(0, cell.bookingRate - cell.actualAttendanceRate);
        return [
          `<div style="font-weight:600;margin-bottom:4px">${cell.date} · ${cell.slotLabel}</div>`,
          `<div>当前口径（${meta.label}）：<b>${value[2].toFixed(1)}%</b></div>`,
          `<div>预约率：${formatPercent(cell.bookingRate)}（${cell.bookedCount}/${cell.capacity} 槽 · ${Math.round(cell.bookedMinutes)}m）</div>`,
          `<div>实际到场率：${formatPercent(cell.actualAttendanceRate)}（有效在场 ${Math.round(cell.attendedMinutes)}m）</div>`,
          `<div>落差剪刀差：${formatPercent(gap)}</div>`,
        ].join("");
      },
    },
    grid: {
      top: 16,
      left: 56,
      right: 16,
      bottom: 64,
    },
    xAxis: {
      type: "category",
      data: slotLabels,
      splitArea: { show: true },
      axisLabel: {
        fontSize: 10,
        color: "#64748b",
        rotate: slotLabels.length > 16 ? 45 : 0,
      },
      axisLine: { lineStyle: { color: "#e2e8f0" } },
    },
    yAxis: {
      type: "category",
      data: shortDates,
      splitArea: { show: true },
      axisLabel: { fontSize: 11, color: "#475569" },
      axisLine: { lineStyle: { color: "#e2e8f0" } },
    },
    visualMap: {
      min: 0,
      max: 100,
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 4,
      itemWidth: 12,
      itemHeight: 110,
      text: ["100%", "0%"],
      textStyle: { fontSize: 11, color: "#64748b" },
      inRange: { color: meta.colors },
    },
    series: [
      {
        name: meta.label,
        type: "heatmap",
        data: seriesData,
        label: {
          show: dates.length <= 7 && slotLabels.length <= 16,
          fontSize: 9,
          color: "#0f172a",
          formatter: (params: unknown) => {
            const p = params as { value?: [number, number, number] };
            const v = p.value?.[2] ?? 0;
            return v > 0 ? `${Math.round(v)}` : "";
          },
        },
        emphasis: {
          itemStyle: {
            shadowBlur: 6,
            shadowColor: "rgba(15, 23, 42, 0.25)",
          },
        },
      },
    ],
  };
}

export function buildHourlyComparisonOption(
  rows: AnalyticsHourlyComparisonDto[],
): EChartsOption {
  const labels = rows.map((r) => r.slotLabel);
  const bookingSeries = rows.map((r) => Math.round(r.bookingRate * 1000) / 10);
  const actualSeries = rows.map((r) => Math.round(r.actualAttendanceRate * 1000) / 10);
  const noShowSeries = rows.map((r) => r.noShowCount);

  return {
    animationDuration: 300,
    tooltip: {
      trigger: "axis",
      backgroundColor: "rgba(15, 23, 42, 0.94)",
      borderWidth: 0,
      textStyle: { color: "#f8fafc", fontSize: 12 },
    },
    legend: {
      top: 0,
      textStyle: { fontSize: 11, color: "#475569" },
    },
    grid: {
      top: 38,
      left: 44,
      right: 44,
      bottom: rows.length > 14 ? 52 : 32,
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLabel: {
        fontSize: 10,
        color: "#64748b",
        rotate: rows.length > 14 ? 45 : 0,
      },
    },
    yAxis: [
      {
        type: "value",
        name: "比率(%)",
        min: 0,
        max: 100,
        axisLabel: { fontSize: 10, color: "#64748b", formatter: "{value}%" },
        splitLine: { lineStyle: { color: "#f1f5f9" } },
      },
      {
        type: "value",
        name: "爽约(笔)",
        min: 0,
        minInterval: 1,
        axisLabel: { fontSize: 10, color: "#e11d48" },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: "预约率",
        type: "bar",
        barMaxWidth: 16,
        itemStyle: { color: "#3b82f6", borderRadius: [3, 3, 0, 0] },
        data: bookingSeries,
      },
      {
        name: "实际到场率",
        type: "bar",
        barMaxWidth: 16,
        itemStyle: { color: "#10b981", borderRadius: [3, 3, 0, 0] },
        data: actualSeries,
      },
      {
        name: "爽约笔数",
        type: "line",
        yAxisIndex: 1,
        smooth: true,
        symbolSize: 6,
        itemStyle: { color: "#e11d48" },
        lineStyle: { width: 2, color: "#e11d48" },
        data: noShowSeries,
      },
    ],
  };
}

export function buildSpaceBreakdownOption(
  nodes: AnalyticsSpaceNodeBreakdownDto[],
): EChartsOption {
  const labels = nodes.map((n) => n.spaceNodeName);
  const bookingData = nodes.map((n) => Math.round(n.bookingRate * 1000) / 10);
  const actualData = nodes.map((n) => Math.round(n.actualAttendanceRate * 1000) / 10);

  return {
    animationDuration: 300,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: "rgba(15, 23, 42, 0.94)",
      borderWidth: 0,
      textStyle: { color: "#f8fafc", fontSize: 12 },
    },
    legend: {
      top: 0,
      textStyle: { fontSize: 11, color: "#475569" },
    },
    grid: {
      top: 34,
      left: 16,
      right: 24,
      bottom: 16,
      containLabel: true,
    },
    xAxis: {
      type: "value",
      min: 0,
      max: 100,
      axisLabel: { fontSize: 10, color: "#64748b", formatter: "{value}%" },
      splitLine: { lineStyle: { color: "#f1f5f9" } },
    },
    yAxis: {
      type: "category",
      data: labels,
      axisLabel: { fontSize: 11, color: "#334155" },
    },
    series: [
      {
        name: "预约率",
        type: "bar",
        barMaxWidth: 14,
        itemStyle: { color: "#3b82f6", borderRadius: [0, 3, 3, 0] },
        data: bookingData,
      },
      {
        name: "实际到场率",
        type: "bar",
        barMaxWidth: 14,
        itemStyle: { color: "#10b981", borderRadius: [0, 3, 3, 0] },
        data: actualData,
      },
    ],
  };
}

export function buildCreditDistributionOption(
  buckets: AnalyticsCreditBucketDto[],
): EChartsOption {
  const colorByBucket: Record<AnalyticsCreditBucketDto["bucket"], string> = {
    "90-100": "#10b981",
    "75-89": "#3b82f6",
    "60-74": "#f59e0b",
    "<60": "#e11d48",
  };

  return {
    animationDuration: 300,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: "rgba(15, 23, 42, 0.94)",
      borderWidth: 0,
      textStyle: { color: "#f8fafc", fontSize: 12 },
    },
    grid: {
      top: 24,
      left: 36,
      right: 16,
      bottom: 32,
    },
    xAxis: {
      type: "category",
      data: buckets.map((b) => b.label),
      axisLabel: { fontSize: 10, color: "#475569" },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLabel: { fontSize: 10, color: "#64748b" },
      splitLine: { lineStyle: { color: "#f1f5f9" } },
    },
    series: [
      {
        name: "用户数",
        type: "bar",
        barMaxWidth: 36,
        data: buckets.map((b) => ({
          value: b.count,
          itemStyle: {
            color: colorByBucket[b.bucket],
            borderRadius: [4, 4, 0, 0],
          },
        })),
        label: {
          show: true,
          position: "top",
          fontSize: 11,
          color: "#334155",
        },
      },
    ],
  };
}
