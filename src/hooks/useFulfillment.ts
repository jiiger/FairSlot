"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminCheckInRequest,
  ApiResponse,
  CancelMutationData,
  CancelReservationRequest,
  CheckInMutationData,
  CheckoutMutationData,
  CreditLedgerResponseData,
  ReservationsListData,
} from "@/lib/contracts";
import { AUTH_ME_QUERY_KEY } from "./useAuthUser";
import { ApiRequestError } from "./useReservationGrid";

async function fetchFulfillmentJson<T>(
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

function useInvalidateFulfillment() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ["reservations"] });
    void queryClient.invalidateQueries({ queryKey: ["waitlists"] });
    void queryClient.invalidateQueries({ queryKey: ["credit-ledger"] });
    void queryClient.invalidateQueries({ queryKey: ["resource-slots"] });
    void queryClient.invalidateQueries({
      predicate: (q) => q.queryKey[0] === "venues" && q.queryKey[2] === "layout",
    });
    void queryClient.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
  };
}

export function useMyReservations(userId: string | null) {
  return useQuery({
    queryKey: ["reservations", "mine", userId ?? "guest"] as const,
    queryFn: () =>
      fetchFulfillmentJson<ReservationsListData>(
        "/api/reservations?scope=mine",
        undefined,
        "获取我的预约列表失败",
      ),
    enabled: Boolean(userId),
    staleTime: 10_000,
  });
}

export function useVenueActiveReservations(venueId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["reservations", "venue", venueId ?? "none"] as const,
    queryFn: () =>
      fetchFulfillmentJson<ReservationsListData>(
        `/api/reservations?scope=venue&venueId=${encodeURIComponent(venueId ?? "")}`,
        undefined,
        "获取场馆活跃预约列表失败",
      ),
    enabled: Boolean(venueId) && enabled,
    staleTime: 10_000,
  });
}

export function useCreditLedger(userId: string | null) {
  return useQuery({
    queryKey: ["credit-ledger", userId ?? "guest"] as const,
    queryFn: () =>
      fetchFulfillmentJson<CreditLedgerResponseData>(
        "/api/credit-ledger",
        undefined,
        "获取信用账本失败",
      ),
    enabled: Boolean(userId),
    staleTime: 10_000,
  });
}

export function useAdminCheckIn() {
  const invalidate = useInvalidateFulfillment();
  return useMutation({
    mutationFn: (payload: AdminCheckInRequest) =>
      fetchFulfillmentJson<CheckInMutationData>(
        "/api/admin/checkin",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        "前台核销签到失败",
      ),
    onSuccess: invalidate,
  });
}

export function useSelfCheckIn() {
  const invalidate = useInvalidateFulfillment();
  return useMutation({
    mutationFn: (reservationId: string) =>
      fetchFulfillmentJson<CheckInMutationData>(
        `/api/reservations/${encodeURIComponent(reservationId)}/checkin`,
        { method: "POST" },
        "自助核销签到失败",
      ),
    onSuccess: invalidate,
  });
}

export function useTempLeave() {
  const invalidate = useInvalidateFulfillment();
  return useMutation({
    mutationFn: (reservationId: string) =>
      fetchFulfillmentJson<CheckInMutationData>(
        `/api/reservations/${encodeURIComponent(reservationId)}/temp-leave`,
        { method: "POST" },
        "申请暂离失败",
      ),
    onSuccess: invalidate,
  });
}

export function useResumeTempLeave() {
  const invalidate = useInvalidateFulfillment();
  return useMutation({
    mutationFn: (reservationId: string) =>
      fetchFulfillmentJson<CheckInMutationData>(
        `/api/reservations/${encodeURIComponent(reservationId)}/resume`,
        { method: "POST" },
        "恢复签到失败",
      ),
    onSuccess: invalidate,
  });
}

export function useEarlyCheckout() {
  const invalidate = useInvalidateFulfillment();
  return useMutation({
    mutationFn: (reservationId: string) =>
      fetchFulfillmentJson<CheckoutMutationData>(
        `/api/reservations/${encodeURIComponent(reservationId)}/checkout`,
        { method: "POST" },
        "主动提前签退失败",
      ),
    onSuccess: invalidate,
  });
}

export function useCancelReservation() {
  const invalidate = useInvalidateFulfillment();
  return useMutation({
    mutationFn: (input: { reservationId: string; body?: Partial<CancelReservationRequest> }) =>
      fetchFulfillmentJson<CancelMutationData>(
        `/api/reservations/${encodeURIComponent(input.reservationId)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input.body ?? { reason: "USER_CANCELLED" }),
        },
        "取消预约失败",
      ),
    onSuccess: invalidate,
  });
}
