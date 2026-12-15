"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiResponse, AuthUserData, DemoUserId, SafeUserDto } from "@/lib/contracts";

export const AUTH_ME_QUERY_KEY = ["auth", "me"] as const;

async function fetchCurrentUser(): Promise<SafeUserDto | null> {
  const res = await fetch("/api/auth/me", {
    method: "GET",
    credentials: "include",
  });
  if (res.status === 401) {
    return null;
  }
  if (!res.ok) {
    throw new Error("获取当前登录态失败");
  }
  const payload = (await res.json()) as ApiResponse<AuthUserData>;
  return payload.ok ? payload.data.user : null;
}

export function useAuthUser() {
  return useQuery({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: fetchCurrentUser,
    retry: false,
  });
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
      queryClient.setQueryData(AUTH_ME_QUERY_KEY, null);
    },
  });
}

export function useDemoSwitch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (userId: DemoUserId): Promise<SafeUserDto> => {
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
      return payload.data.user;
    },
    onSuccess: (user) => {
      queryClient.setQueryData(AUTH_ME_QUERY_KEY, user);
    },
  });
}
