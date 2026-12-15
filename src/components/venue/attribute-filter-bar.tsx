"use client";

import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  AttributeFieldDef,
  AttributeFilterMap,
  AttributeFilterValue,
  AttributeSchemaDef,
  NumberRangeFilter,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface AttributeFilterBarProps {
  schema: AttributeSchemaDef;
  filters: AttributeFilterMap;
  onChangeFilter: (key: string, value: AttributeFilterValue | undefined) => void;
  onClearFilters: () => void;
}

function NumberRangeFieldControl({
  field,
  currentRange,
  onChange,
}: {
  field: Extract<AttributeFieldDef, { type: "number" }>;
  currentRange: NumberRangeFilter | undefined;
  onChange: (value: NumberRangeFilter | undefined) => void;
}) {
  const [minText, setMinText] = useState(
    currentRange?.min !== undefined ? String(currentRange.min) : "",
  );
  const [maxText, setMaxText] = useState(
    currentRange?.max !== undefined ? String(currentRange.max) : "",
  );
  const [rangeError, setRangeError] = useState<string | null>(null);

  const commit = (nextMinText: string, nextMaxText: string) => {
    const trimmedMin = nextMinText.trim();
    const trimmedMax = nextMaxText.trim();
    const parsedMin = trimmedMin === "" ? undefined : Number(trimmedMin);
    const parsedMax = trimmedMax === "" ? undefined : Number(trimmedMax);

    if (
      (parsedMin !== undefined && !Number.isFinite(parsedMin)) ||
      (parsedMax !== undefined && !Number.isFinite(parsedMax))
    ) {
      setRangeError("请输入有效数字");
      return;
    }
    if (parsedMin !== undefined && parsedMax !== undefined && parsedMin > parsedMax) {
      setRangeError("最小值不能大于最大值");
      return;
    }
    setRangeError(null);
    if (parsedMin === undefined && parsedMax === undefined) {
      onChange(undefined);
    } else {
      const next: NumberRangeFilter = {};
      if (parsedMin !== undefined) next.min = parsedMin;
      if (parsedMax !== undefined) next.max = parsedMax;
      onChange(next);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-xs font-medium text-slate-700">
        <span>
          {field.label}
          {field.unit ? <span className="ml-1 text-slate-400">({field.unit})</span> : null}
        </span>
        {field.min !== undefined && field.max !== undefined && (
          <span className="text-[11px] font-normal text-slate-400">
            范围 {field.min}–{field.max}
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Input
          type="number"
          step="any"
          aria-label={`${field.label}最小值`}
          placeholder={field.min !== undefined ? `≥ ${field.min}` : "最小值"}
          value={minText}
          onChange={(e) => {
            setMinText(e.target.value);
            commit(e.target.value, maxText);
          }}
          className="h-8 text-xs"
        />
        <span className="text-xs text-slate-400">~</span>
        <Input
          type="number"
          step="any"
          aria-label={`${field.label}最大值`}
          placeholder={field.max !== undefined ? `≤ ${field.max}` : "最大值"}
          value={maxText}
          onChange={(e) => {
            setMaxText(e.target.value);
            commit(minText, e.target.value);
          }}
          className="h-8 text-xs"
        />
      </div>
      {rangeError && <p className="text-[11px] text-rose-600">{rangeError}</p>}
    </div>
  );
}

export function AttributeFilterBar({
  schema,
  filters,
  onChangeFilter,
  onClearFilters,
}: AttributeFilterBarProps) {
  const [clearCount, setClearCount] = useState(0);

  if (schema.length === 0) {
    return null;
  }

  const activeCount = Object.keys(filters).length;

  const handleClear = () => {
    setClearCount((c) => c + 1);
    onClearFilters();
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-blue-600" />
          <span className="text-sm font-semibold text-slate-900">动态属性筛选</span>
          {activeCount > 0 && (
            <Badge variant="default">已选 {activeCount} 项</Badge>
          )}
        </div>
        {activeCount > 0 && (
          <Button variant="ghost" size="sm" onClick={handleClear} className="h-7 px-2 text-xs">
            <RotateCcw className="h-3 w-3" />
            清空属性筛选
          </Button>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {schema.map((field) => {
          if (field.type === "boolean") {
            const current = filters[field.key] as boolean | undefined;
            return (
              <div key={field.key} className="space-y-1.5">
                <span className="block text-xs font-medium text-slate-700">{field.label}</span>
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  {(
                    [
                      { label: "不限", value: undefined },
                      { label: "有 / 是", value: true },
                      { label: "无 / 否", value: false },
                    ] as const
                  ).map((opt) => {
                    const active = current === opt.value;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => onChangeFilter(field.key, opt.value)}
                        className={cn(
                          "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                          active
                            ? "bg-white text-blue-700 shadow-2xs"
                            : "text-slate-600 hover:text-slate-900",
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          }

          if (field.type === "select") {
            const current = filters[field.key] as string | undefined;
            return (
              <div key={field.key} className="space-y-1.5">
                <span className="block text-xs font-medium text-slate-700">{field.label}</span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => onChangeFilter(field.key, undefined)}
                    className={cn(
                      "cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                      current === undefined
                        ? "border-blue-500 bg-blue-50 text-blue-700"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
                    )}
                  >
                    不限
                  </button>
                  {field.options.map((option) => {
                    const active = current === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        onClick={() => onChangeFilter(field.key, active ? undefined : option)}
                        className={cn(
                          "cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors",
                          active
                            ? "border-blue-500 bg-blue-50 text-blue-700"
                            : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
                        )}
                      >
                        {option}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          }

          const currentRange = filters[field.key] as NumberRangeFilter | undefined;
          return (
            <NumberRangeFieldControl
              key={`${field.key}-${clearCount}`}
              field={field}
              currentRange={currentRange}
              onChange={(range) => onChangeFilter(field.key, range)}
            />
          );
        })}
      </div>
    </div>
  );
}
