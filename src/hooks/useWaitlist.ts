"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApiResponse,
  CancelWaitlistData,
  ConfirmHoldingData,
  JoinWaitlistData,
  JoinWaitlistRequest,
  WaitlistListData,
} from "@/lib/contracts";
import { AUTH_ME_QUERY_KEY } from "./useAuthUser";
import { ApiRequestError } from "./useReservationGrid";

async function fetchWaitlistJson<T>(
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

function useInvalidateWaitlistAndBookings() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["waitlists"] });
    void queryClient.invalidateQueries({ queryKey: ["reservations"] });
    void queryClient.invalidateQueries({ queryKey: ["credit-ledger"] });
    void queryClient.invalidateQueries({ queryKey: ["resource-slots"] });
    void queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] === "venues" && q.queryKey[2] === "layout",
    });
    void queryClient.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
  };
}

export function useMyWaitlists(userId: string | null) {
  return useQuery({
    queryKey: ["waitlists", "mine", userId ?? "guest"] as const,
    queryFn: () =>
      fetchWaitlistJson<WaitlistListData>("/api/waitlists", undefined, "获取候补队列失败"),
    enabled: Boolean(userId),
    staleTime: 10_000,
  });
}

export function useJoinWaitlist() {
  const invalidate = useInvalidateWaitlistAndBookings();
  return useMutation({
    mutationFn: (payload: JoinWaitlistRequest) =>
      fetchWaitlistJson<JoinWaitlistData>(
        "/api/waitlists",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        "加入候补队列失败",
      ),
    onSuccess: invalidate,
  });
}

export function useCancelWaitlist() {
  const invalidate = useInvalidateWaitlistAndBookings();
  return useMutation({
    mutationFn: (waitlistId: string) =>
      fetchWaitlistJson<CancelWaitlistData>(
        `/api/waitlists/${encodeURIComponent(waitlistId)}/cancel`,
        { method: "POST" },
        "取消候补排队失败",
      ),
    onSuccess: invalidate,
  });
}

export function useConfirmHolding() {
  const invalidate = useInvalidateWaitlistAndBookings();
  return useMutation({
    mutationFn: (reservationId: string) =>
      fetchWaitlistJson<ConfirmHoldingData>(
        `/api/reservations/${encodeURIComponent(reservationId)}/confirm`,
        { method: "POST" },
        "确认候补预锁失败",
      ),
    onSuccess: invalidate,
  });
}
