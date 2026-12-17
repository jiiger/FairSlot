"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AdminResourceMutationData,
  AdminSpaceNodeMutationData,
  AdminVenueMutationData,
  ApiResponse,
  CreateResourceRequest,
  CreateSpaceNodeRequest,
  CreateVenueRequest,
  MaintenanceActionData,
  MaintenanceActionRequest,
  SaveSpaceNodeLayoutData,
  SpaceNodeLayoutConfig,
  UpdateResourceRequest,
  UpdateSpaceNodeRequest,
  UpdateVenueRequest,
  VenuesListData,
} from "@/lib/contracts";
import { VENUES_QUERY_KEY } from "./useVenues";

async function mutateJsonOrThrow<T>(
  url: string,
  method: "POST" | "PATCH" | "PUT",
  body: unknown,
  fallbackMessage: string,
): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await res.json()) as ApiResponse<T>;
  if (!res.ok || !payload.ok) {
    throw new Error(!payload.ok ? payload.error.message : fallbackMessage);
  }
  return payload.data;
}

export const ADMIN_VENUES_QUERY_KEY = ["admin", "venues"] as const;

export function useAdminVenues(enabled = true) {
  return useQuery({
    queryKey: ADMIN_VENUES_QUERY_KEY,
    queryFn: async () => {
      const res = await fetch("/api/venues?includeInactive=true", { credentials: "include" });
      const payload = (await res.json()) as ApiResponse<VenuesListData>;
      if (!res.ok || !payload.ok) {
        throw new Error(!payload.ok ? payload.error.message : "获取场馆列表失败");
      }
      return payload.data;
    },
    enabled,
  });
}

function useInvalidateVenueQueries() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: VENUES_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ADMIN_VENUES_QUERY_KEY });
    void queryClient.invalidateQueries({ queryKey: ["reservations"] });
    void queryClient.invalidateQueries({ queryKey: ["waitlists"] });
  };
}

export function useCreateVenue() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: (body: CreateVenueRequest) =>
      mutateJsonOrThrow<AdminVenueMutationData>(
        "/api/admin/venues",
        "POST",
        body,
        "新建场馆失败",
      ),
    onSuccess: invalidate,
  });
}

export function useUpdateVenue() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({ venueId, body }: { venueId: string; body: UpdateVenueRequest }) =>
      mutateJsonOrThrow<AdminVenueMutationData>(
        `/api/admin/venues/${encodeURIComponent(venueId)}`,
        "PATCH",
        body,
        "更新场馆配置失败",
      ),
    onSuccess: invalidate,
  });
}

export function useCreateSpaceNode() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({ venueId, body }: { venueId: string; body: CreateSpaceNodeRequest }) =>
      mutateJsonOrThrow<AdminSpaceNodeMutationData>(
        `/api/admin/venues/${encodeURIComponent(venueId)}/nodes`,
        "POST",
        body,
        "新建空间节点失败",
      ),
    onSuccess: invalidate,
  });
}

export function useUpdateSpaceNode() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({
      spaceNodeId,
      body,
    }: {
      spaceNodeId: string;
      body: UpdateSpaceNodeRequest;
    }) =>
      mutateJsonOrThrow<AdminSpaceNodeMutationData>(
        `/api/admin/space-nodes/${encodeURIComponent(spaceNodeId)}`,
        "PATCH",
        body,
        "更新空间节点策略失败",
      ),
    onSuccess: invalidate,
  });
}

export function useSpaceNodeMaintenance() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({
      spaceNodeId,
      body,
    }: {
      spaceNodeId: string;
      body: MaintenanceActionRequest;
    }) =>
      mutateJsonOrThrow<MaintenanceActionData>(
        `/api/admin/space-nodes/${encodeURIComponent(spaceNodeId)}/maintenance`,
        "POST",
        body,
        "执行空间节点维护操作失败",
      ),
    onSuccess: (data) => {
      if (!data.dryRun) {
        invalidate();
      }
    },
  });
}

export function useSaveSpaceNodeLayout() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({
      spaceNodeId,
      layout,
    }: {
      spaceNodeId: string;
      layout: SpaceNodeLayoutConfig;
    }) =>
      mutateJsonOrThrow<SaveSpaceNodeLayoutData>(
        `/api/admin/space-nodes/${encodeURIComponent(spaceNodeId)}/layout`,
        "PUT",
        layout,
        "保存平面图布局失败",
      ),
    onSuccess: invalidate,
  });
}

export function useCreateResource() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({ venueId, body }: { venueId: string; body: CreateResourceRequest }) =>
      mutateJsonOrThrow<AdminResourceMutationData>(
        `/api/admin/venues/${encodeURIComponent(venueId)}/resources`,
        "POST",
        body,
        "新建资源失败",
      ),
    onSuccess: invalidate,
  });
}

export function useUpdateResource() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({
      resourceId,
      body,
    }: {
      resourceId: string;
      body: UpdateResourceRequest;
    }) =>
      mutateJsonOrThrow<AdminResourceMutationData>(
        `/api/admin/resources/${encodeURIComponent(resourceId)}`,
        "PATCH",
        body,
        "更新资源信息失败",
      ),
    onSuccess: invalidate,
  });
}

export function useResourceMaintenance() {
  const invalidate = useInvalidateVenueQueries();
  return useMutation({
    mutationFn: ({
      resourceId,
      body,
    }: {
      resourceId: string;
      body: MaintenanceActionRequest;
    }) =>
      mutateJsonOrThrow<MaintenanceActionData>(
        `/api/admin/resources/${encodeURIComponent(resourceId)}/maintenance`,
        "POST",
        body,
        "执行资源维护操作失败",
      ),
    onSuccess: (data) => {
      if (!data.dryRun) {
        invalidate();
      }
    },
  });
}
