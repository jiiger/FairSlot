"use client";

import { ArrowLeft, CalendarCheck2, LogIn } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuthUser } from "@/hooks/useAuthUser";
import { useAppStore } from "@/stores/useAppStore";

export default function ReservationsPage() {
  const { data: user, isLoading } = useAuthUser();
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <CalendarCheck2 className="h-5 w-5 text-blue-600" />
              我的预约与信用账本
            </CardTitle>
            <Badge variant="outline">Day 4 接入</Badge>
          </div>
          <CardDescription>
            此页面将展示个人生效预约、6 位去混淆核销码、限次暂离/主动提前签退、整单取消扣分预览以及 0–100 分信用流水账本。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!isLoading && !user ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">请先登录以查看个人预约与信用流水</p>
              <p className="mt-1 text-xs text-amber-800">
                登录后可查看实时信用分、当前有效预约订单及核销码。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setLoginDialogOpen(true)}>
                  <LogIn className="h-3.5 w-3.5" />
                  立即登录
                </Button>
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
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                  当前登录：<span className="font-semibold text-slate-900">{user.name}</span>（
                  {user.email}），实时信用分{" "}
                  <span className="font-semibold text-slate-900">{user.creditScore}</span> 分。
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
