"use client";

import { useQuery } from "@tanstack/react-query";
import type { ApiResponse, VenueAnalyticsData } from "@/lib/contracts";

export function useVenueAnalytics(
  venueId: string | null,
  days: number,
  enabled = true,
) {
  return useQuery({
    queryKey: ["analytics", venueId, days],
    queryFn: async (): Promise<VenueAnalyticsData> => {
      const params = new URLSearchParams();
      if (venueId) params.set("venueId", venueId);
      params.set("days", String(days));
      const res = await fetch(`/api/admin/analytics?${params.toString()}`, {
        method: "GET",
        credentials: "include",
      });
      const payload = (await res.json()) as ApiResponse<VenueAnalyticsData>;
      if (!res.ok || !payload.ok) {
        throw new Error(!payload.ok ? payload.error.message : "加载双口径经营分析失败");
      }
      return payload.data;
    },
    enabled: enabled && Boolean(venueId),
  });
}
