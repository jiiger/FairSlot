"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApiResponse,
  DemoClockAdvanceData,
  DemoClockStatusData,
  DemoResetData,
} from "@/lib/contracts";
import { DEFAULT_VENUE_SLUG, useAppStore } from "@/stores/useAppStore";

export const DEMO_CLOCK_QUERY_KEY = ["demo", "clock"] as const;

const PRESET_VENUE_SLUGS = new Set([
  "badminton-west",
  "central-library",
  "south-garage",
]);

export function useDemoClockStatus(enabled: boolean) {
  return useQuery({
    queryKey: DEMO_CLOCK_QUERY_KEY,
    queryFn: async (): Promise<DemoClockStatusData> => {
      const res = await fetch("/api/demo/clock", {
        method: "GET",
        credentials: "include",
      });
      const payload = (await res.json()) as ApiResponse<DemoClockStatusData>;
      if (!res.ok || !payload.ok) {
        throw new Error(!payload.ok ? payload.error.message : "读取虚拟时钟状态失败");
      }
      return payload.data;
    },
    enabled,
    refetchInterval: enabled ? 30_000 : false,
    retry: false,
  });
}

export function useAdvanceDemoClock() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      deltaMinutes: number;
      runSweep?: boolean;
      demoPin: string;
    }): Promise<DemoClockAdvanceData> => {
      const res = await fetch("/api/demo/clock/advance", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-demo-pin": input.demoPin,
        },
        body: JSON.stringify({
          deltaMinutes: input.deltaMinutes,
          runSweep: input.runSweep ?? true,
        }),
      });
      const payload = (await res.json()) as ApiResponse<DemoClockAdvanceData>;
      if (!res.ok || !payload.ok) {
        throw new Error(!payload.ok ? payload.error.message : "虚拟时钟快进失败");
      }
      return payload.data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData<DemoClockStatusData>(DEMO_CLOCK_QUERY_KEY, {
        serverNow: data.serverNow,
        shanghaiDate: data.shanghaiDate,
        shanghaiTime: data.shanghaiTime,
        offsetMs: data.offsetMs,
        offsetMinutes: data.offsetMinutes,
        demoPinRequired: true,
      });
      void queryClient.invalidateQueries();
    },
  });
}

export function useResetDemoEnvironment() {
  const queryClient = useQueryClient();
  const activeVenueSlug = useAppStore((s) => s.activeVenueSlug);
  const setActiveVenueSlug = useAppStore((s) => s.setActiveVenueSlug);
  const clearAllVenueFilters = useAppStore((s) => s.clearAllVenueFilters);

  return useMutation({
    mutationFn: async (input: { demoPin: string }): Promise<DemoResetData> => {
      const res = await fetch("/api/demo/reset", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-demo-pin": input.demoPin,
        },
        body: JSON.stringify({ confirm: true }),
      });
      const payload = (await res.json()) as ApiResponse<DemoResetData>;
      if (!res.ok || !payload.ok) {
        throw new Error(!payload.ok ? payload.error.message : "一键重置演示环境失败");
      }
      return payload.data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData<DemoClockStatusData>(DEMO_CLOCK_QUERY_KEY, {
        serverNow: data.serverNow,
        shanghaiDate: data.shanghaiDate,
        shanghaiTime: data.shanghaiTime,
        offsetMs: 0,
        offsetMinutes: 0,
        demoPinRequired: true,
      });
      if (!PRESET_VENUE_SLUGS.has(activeVenueSlug)) {
        setActiveVenueSlug(DEFAULT_VENUE_SLUG);
      } else {
        clearAllVenueFilters();
      }
      void queryClient.invalidateQueries();
    },
  });
}
