"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Lock, Mail, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AUTH_ME_QUERY_KEY, type AuthSessionState } from "@/hooks/useAuthUser";
import { LoginInputSchema, type ApiResponse, type AuthUserData, type LoginInput } from "@/lib/contracts";
import { useAppStore } from "@/stores/useAppStore";

export function LoginDialog() {
  const open = useAppStore((s) => s.loginDialogOpen);
  const setOpen = useAppStore((s) => s.setLoginDialogOpen);
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(LoginInputSchema),
    defaultValues: { email: "", password: "" },
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, setOpen]);

  if (!open) {
    return null;
  }

  const onSubmit = async (values: LoginInput) => {
    setServerError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(values),
      });
      const payload = (await res.json()) as ApiResponse<AuthUserData>;
      if (!res.ok || !payload.ok) {
        setServerError(!payload.ok ? payload.error.message : "登录失败，请稍后重试");
        return;
      }
      queryClient.setQueryData<AuthSessionState>(AUTH_ME_QUERY_KEY, (prev) => ({
        user: payload.data.user,
        serverNow: payload.data.serverNow ?? prev?.serverNow ?? null,
      }));
      void queryClient.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
      void queryClient.invalidateQueries({
        predicate: (q) =>
          (q.queryKey[0] === "venues" && q.queryKey[2] === "layout") ||
          q.queryKey[0] === "admin" ||
          q.queryKey[0] === "analytics",
      });
      reset();
      setOpen(false);
    } catch {
      setServerError("网络异常，无法连接服务器");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-dialog-title"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 id="login-dialog-title" className="text-lg font-semibold text-slate-900">
              登录 FairSlot
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              使用账号邮箱与密码登录，查看实时信用分并发起预约。
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭登录弹窗"
            onClick={() => setOpen(false)}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="login-email" className="text-xs font-medium text-slate-700">
              邮箱
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
              <Input
                id="login-email"
                type="email"
                autoComplete="email"
                placeholder="alice@fairslot.dev"
                className="pl-9"
                {...register("email")}
              />
            </div>
            {errors.email && (
              <p className="text-xs text-rose-600">{errors.email.message}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="login-password" className="text-xs font-medium text-slate-700">
              密码
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
              <Input
                id="login-password"
                type="password"
                autoComplete="current-password"
                placeholder="请输入密码（6~72 位）"
                className="pl-9"
                {...register("password")}
              />
            </div>
            {errors.password && (
              <p className="text-xs text-rose-600">{errors.password.message}</p>
            )}
          </div>

          {serverError && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {serverError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setOpen(false)} disabled={isSubmitting}>
              取消
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? "登录中..." : "立即登录"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
