"use client";

import { Building2, CalendarRange, Layers, ShieldCheck, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuthUser } from "@/hooks/useAuthUser";
import { PRESET_VENUE_OPTIONS, useAppStore } from "@/stores/useAppStore";

const MECHANISM_PILLARS = [
  {
    title: "无货币配额调节",
    desc: "支持分时权重积分（WEIGHTED_QUOTA）与单日时长上限（DURATION_QUOTA），高峰高权、平峰低权引导错峰。",
    icon: Sparkles,
  },
  {
    title: "信用分声誉防爽约",
    desc: "0–100 分信用账本，履约回血、迟到/爽约阶梯扣分，跌破 60 分冷却 7 天并自动清理候补排队。",
    icon: ShieldCheck,
  },
  {
    title: "00:00 锚定并发锁座",
    desc: "SlotOccupancy 联合唯一锁防超卖，退订与提前签退在同事务 Savepoint 内自动顺延预锁候补队首 10 分钟。",
    icon: CalendarRange,
  },
] as const;

export default function HomePage() {
  const activeVenueSlug = useAppStore((s) => s.activeVenueSlug);
  const setActiveVenueSlug = useAppStore((s) => s.setActiveVenueSlug);
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);
  const { data: user } = useAuthUser();

  const activeVenue =
    PRESET_VENUE_OPTIONS.find((v) => v.slug === activeVenueSlug) ?? PRESET_VENUE_OPTIONS[0];

  return (
    <div className="space-y-6">
      {/* 顶部场馆上下文横幅 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="default">当前场馆</Badge>
              <Badge variant="secondary">{activeVenue.scenarioLabel}</Badge>
              <Badge variant="outline">{activeVenue.quotaBadge}</Badge>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              {activeVenue.name}
            </h1>
            <p className="max-w-2xl text-sm text-slate-500 leading-relaxed">
              无需支付押金或费用，基于配额权重与信用声誉机制实现公共资源的公平预约、准时核销与动态候补递补。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!user && (
              <Button onClick={() => setLoginDialogOpen(true)}>登录查看个人信用与配额</Button>
            )}
            <div className="flex flex-wrap gap-1.5">
              {PRESET_VENUE_OPTIONS.map((venue) => (
                <Button
                  key={venue.slug}
                  size="sm"
                  variant={venue.slug === activeVenueSlug ? "primary" : "outline"}
                  onClick={() => setActiveVenueSlug(venue.slug)}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  {venue.name}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 核心机制三卡片 */}
      <section className="grid gap-4 md:grid-cols-3">
        {MECHANISM_PILLARS.map((pillar) => {
          const Icon = pillar.icon;
          return (
            <Card key={pillar.title}>
              <CardHeader>
                <div className="mb-1 flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                  <Icon className="h-5 w-5" />
                </div>
                <CardTitle>{pillar.title}</CardTitle>
                <CardDescription>{pillar.desc}</CardDescription>
              </CardHeader>
            </Card>
          );
        })}
      </section>

      {/* 空间树与时间选座矩阵占位栅格（Day 2–3 直接挂载真实业务组件） */}
      <section className="grid gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-4">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-blue-600" />
                空间树与动态属性筛选
              </CardTitle>
              <Badge variant="outline">Day 2 接入</Badge>
            </div>
            <CardDescription>
              将在此挂载无限层级 SpaceNode 空间树导航与基于 attributeSchema 的动态属性筛选面板。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
              当前场馆：<span className="font-medium text-slate-700">{activeVenue.name}</span>
              <br />
              待接入种子库与子树检索接口
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-8">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                <CalendarRange className="h-4 w-4 text-blue-600" />
                00:00 锚定单日时间网格选座矩阵
              </CardTitle>
              <Badge variant="outline">Day 3 接入</Badge>
            </div>
            <CardDescription>
              支持连续多槽框选、实时配额预览、首槽开场捡漏提示，以及 409 冲突一键转候补。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-10 text-center text-xs text-slate-500">
              时间网格骨架已就绪（桌面端宽屏展示 / 手机端横向滚动适配）
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
