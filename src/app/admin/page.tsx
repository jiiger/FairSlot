"use client";

import { ArrowLeft, LogIn, Shield, ShieldAlert } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuthUser } from "@/hooks/useAuthUser";
import { useAppStore } from "@/stores/useAppStore";

export default function AdminPage() {
  const { data: user, isLoading } = useAuthUser();
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-blue-600" />
              场馆管理与核销工作台
            </CardTitle>
            <Badge variant="outline">Day 4–6 接入</Badge>
          </div>
          <CardDescription>
            此后台仅对 ADMIN 角色开放，后续将依次接入本场馆核销台、动态属性 Schema 构建器、空间树策略白名单配置、故障免责清退与 ECharts 双口径经营看板。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!isLoading && !user ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">请使用管理员账号登录</p>
              <p className="mt-1 text-xs text-amber-800">
                场馆核销、策略配置与看板功能仅对管理员（ADMIN）开放。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setLoginDialogOpen(true)}>
                  <LogIn className="h-3.5 w-3.5" />
                  登录管理员账号
                </Button>
                <Link href="/">
                  <Button variant="outline" size="sm">
                    <ArrowLeft className="h-3.5 w-3.5" />
                    返回场馆选座首页
                  </Button>
                </Link>
              </div>
            </div>
          ) : !isLoading && user && user.role !== "ADMIN" ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              <div className="flex items-center gap-2 font-medium">
                <ShieldAlert className="h-4 w-4" />
                需要管理员权限
              </div>
              <p className="mt-1 text-xs text-rose-700">
                当前登录账号（{user.name}）为普通用户（USER），无权访问场馆管理后台。如需演示后台能力，请切换至场馆管理员账号。
              </p>
              <div className="mt-3">
                <Link href="/">
                  <Button variant="outline" size="sm">
                    <ArrowLeft className="h-3.5 w-3.5" />
                    返回场馆选座首页
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {user && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
                  已通过管理员身份核验：<span className="font-semibold">{user.name}</span>（
                  {user.email}）。
                </div>
              )}
              <Link href="/">
                <Button variant="outline" size="sm">
                  <ArrowLeft className="h-3.5 w-3.5" />
                  返回场馆选座首页
                </Button>
              </Link>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
