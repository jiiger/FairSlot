"use client";

import * as echarts from "echarts";
import type { ECharts, EChartsOption } from "echarts";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

interface EChartCanvasProps {
  option: EChartsOption;
  className?: string;
  heightClassName?: string;
  ariaLabel?: string;
}

export function EChartCanvas({
  option,
  className,
  heightClassName = "h-72",
  ariaLabel,
}: EChartCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = echarts.init(el);
    chartRef.current = chart;

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      className={cn("w-full min-w-0", heightClassName, className)}
    />
  );
}
