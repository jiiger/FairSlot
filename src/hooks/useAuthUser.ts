"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiResponse, AuthUserData, DemoUserId, SafeUserDto } from "@/lib/contracts";

export const AUTH_ME_QUERY_KEY = ["auth", "me"] as const;

export interface AuthSessionState {
  user: SafeUserDto | null;
  serverNow: string | null;
}

async function fetchCurrentSession(): Promise<AuthSessionState> {
  const res = await fetch("/api/auth/me", {
    method: "GET",
    credentials: "include",
  });
  if (res.status === 401) {
    return { user: null, serverNow: null };
  }
  if (!res.ok) {
    throw new Error("获取当前登录态失败");
  }
  const payload = (await res.json()) as ApiResponse<AuthUserData>;
  if (!payload.ok) {
    return { user: null, serverNow: null };
  }
  return {
    user: payload.data.user,
    serverNow: payload.data.serverNow ?? null,
  };
}

export function useAuthSession() {
  return useQuery({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: fetchCurrentSession,
    retry: false,
  });
}

export function useAuthUser() {
  const query = useAuthSession();
  return {
    ...query,
    data: query.data?.user ?? null,
    serverNow: query.data?.serverNow ?? null,
  };
}

export function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    },
    onSuccess: () => {
      queryClient.setQueryData<AuthSessionState>(AUTH_ME_QUERY_KEY, {
        user: null,
        serverNow: null,
      });
      void queryClient.invalidateQueries({
        predicate: (q) =>
          (q.queryKey[0] === "venues" && q.queryKey[2] === "layout") ||
          q.queryKey[0] === "admin" ||
          q.queryKey[0] === "analytics",
      });
    },
  });
}

export function useDemoSwitch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: DemoUserId): Promise<AuthUserData> => {
      const res = await fetch("/api/auth/demo-switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ userId }),
      });
      const payload = (await res.json()) as ApiResponse<AuthUserData>;
      if (!res.ok || !payload.ok) {
        throw new Error(!payload.ok ? payload.error.message : "演示角色切换失败");
      }
      return payload.data;
    },
    onSuccess: (data) => {
      queryClient.setQueryData<AuthSessionState>(AUTH_ME_QUERY_KEY, {
        user: data.user,
        serverNow: data.serverNow ?? null,
      });
      void queryClient.invalidateQueries({
        predicate: (q) =>
          (q.queryKey[0] === "venues" && q.queryKey[2] === "layout") ||
          q.queryKey[0] === "admin" ||
          q.queryKey[0] === "analytics",
      });
    },
  });
}
