"use client";

import { useQuery } from "@tanstack/react-query";
import type {
  ApiResponse,
  AttributeFilterMap,
  VenueResourcesData,
  VenuesListData,
  VenueTreeData,
} from "@/lib/contracts";

export const VENUES_QUERY_KEY = ["venues"] as const;

async function fetchJsonOrThrow<T>(url: string, fallbackMessage: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  const payload = (await res.json()) as ApiResponse<T>;
  if (!res.ok || !payload.ok) {
    throw new Error(!payload.ok ? payload.error.message : fallbackMessage);
  }
  return payload.data;
}

export function useVenues() {
  return useQuery({
    queryKey: VENUES_QUERY_KEY,
    queryFn: () => fetchJsonOrThrow<VenuesListData>("/api/venues", "获取场馆列表失败"),
    staleTime: 60_000,
  });
}

export function useVenueTree(venueSlug: string) {
  return useQuery({
    queryKey: ["venues", venueSlug, "tree"] as const,
    queryFn: () =>
      fetchJsonOrThrow<VenueTreeData>(
        `/api/venues/${encodeURIComponent(venueSlug)}/tree`,
        "获取场馆空间树失败",
      ),
    enabled: Boolean(venueSlug),
    staleTime: 30_000,
  });
}

export function useVenueResources(
  venueSlug: string,
  nodePath: string | null,
  filters: AttributeFilterMap,
) {
  const hasFilters = Object.keys(filters).length > 0;
  const serializedFilters = hasFilters ? JSON.stringify(filters) : "";

  return useQuery({
    queryKey: ["venues", venueSlug, "resources", nodePath ?? "", serializedFilters] as const,
    queryFn: () => {
      const params = new URLSearchParams();
      if (nodePath) {
        params.set("nodePath", nodePath);
      }
      if (serializedFilters) {
        params.set("filters", serializedFilters);
      }
      const query = params.toString();
      const url = `/api/venues/${encodeURIComponent(venueSlug)}/resources${query ? `?${query}` : ""}`;
      return fetchJsonOrThrow<VenueResourcesData>(url, "检索场馆资源失败");
    },
    enabled: Boolean(venueSlug),
  });
}
