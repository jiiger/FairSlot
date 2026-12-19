"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApiErrorCode,
  ApiResponse,
  CreateReservationData,
  CreateReservationRequest,
  ResourceDayGridData,
} from "@/lib/contracts";
import { AUTH_ME_QUERY_KEY } from "./useAuthUser";

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function fetchApiJson<T>(
  url: string,
  init: RequestInit | undefined,
  fallbackMessage: string,
): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...init,
  });
  const payload = (await res.json()) as ApiResponse<T>;
  if (!res.ok || !payload.ok) {
    if (!payload.ok) {
      throw new ApiRequestError(
        res.status,
        payload.error.code,
        payload.error.message,
        payload.error.details,
      );
    }
    throw new ApiRequestError(res.status, "INTERNAL_ERROR", fallbackMessage);
  }
  return payload.data;
}

export function useResourceDayGrid(
  resourceId: string | null,
  bookingDate: string | null,
  userId: string | null,
) {
  return useQuery({
    queryKey: ["resource-slots", resourceId ?? "", bookingDate ?? "today", userId ?? "guest"] as const,
    queryFn: () => {
      const params = new URLSearchParams();
      if (bookingDate) {
        params.set("date", bookingDate);
      }
      const query = params.toString();
      const url = `/api/resources/${encodeURIComponent(resourceId ?? "")}/slots${query ? `?${query}` : ""}`;
      return fetchApiJson<ResourceDayGridData>(url, undefined, "读取资源时间网格失败");
    },
    enabled: Boolean(resourceId),
    staleTime: 10_000,
  });
}

export function useCreateReservation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload: CreateReservationRequest) =>
      fetchApiJson<CreateReservationData>(
        "/api/reservations",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        "创建预约失败",
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["resource-slots"] });
      void queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === "venues" && q.queryKey[2] === "layout",
      });
      void queryClient.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
    },
    onError: (error) => {
      if (error instanceof ApiRequestError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: ["resource-slots"] });
        void queryClient.invalidateQueries({
          predicate: (q) => q.queryKey[0] === "venues" && q.queryKey[2] === "layout",
        });
      }
    },
  });
}
