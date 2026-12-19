"use client";

import { useQuery } from "@tanstack/react-query";
import type { ApiResponse, VenueFloorLayoutData } from "@/lib/contracts";

async function fetchJsonOrThrow<T>(url: string, fallbackMessage: string): Promise<T> {
  const res = await fetch(url, { credentials: "include" });
  const payload = (await res.json()) as ApiResponse<T>;
  if (!res.ok || !payload.ok) {
    throw new Error(!payload.ok ? payload.error.message : fallbackMessage);
  }
  return payload.data;
}

export function useVenueFloorLayout(params: {
  venueSlug: string;
  spaceNodeId?: string | null;
  nodePath?: string | null;
  date?: string | null;
  startSlot?: number | null;
  endSlot?: number | null;
  userId?: string | null;
  enabled?: boolean;
}) {
  const {
    venueSlug,
    spaceNodeId,
    nodePath,
    date,
    startSlot,
    endSlot,
    userId,
    enabled = true,
  } = params;

  return useQuery({
    queryKey: [
      "venues",
      venueSlug,
      "layout",
      spaceNodeId ?? "",
      nodePath ?? "",
      date ?? "",
      startSlot ?? "",
      endSlot ?? "",
      userId ?? "guest",
    ] as const,
    queryFn: () => {
      const qs = new URLSearchParams();
      if (spaceNodeId) qs.set("spaceNodeId", spaceNodeId);
      else if (nodePath) qs.set("nodePath", nodePath);
      if (date) qs.set("date", date);
      if (startSlot !== undefined && startSlot !== null) {
        qs.set("startSlot", String(startSlot));
      }
      if (endSlot !== undefined && endSlot !== null) {
        qs.set("endSlot", String(endSlot));
      }
      const query = qs.toString();
      const url = `/api/venues/${encodeURIComponent(venueSlug)}/layout${query ? `?${query}` : ""}`;
      return fetchJsonOrThrow<VenueFloorLayoutData>(url, "加载场馆平面图失败");
    },
    enabled: Boolean(venueSlug) && enabled,
  });
}
