"use client";

import {
  Building2,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock3,
  LayoutDashboard,
  LogIn,
  LogOut,
  Menu,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuthUser, useLogout } from "@/hooks/useAuthUser";
import { GLOBAL_CREDIT_BASELINE } from "@/lib/contracts";
import { cn } from "@/lib/utils";
import { PRESET_VENUE_OPTIONS, useAppStore } from "@/stores/useAppStore";

interface AppHeaderProps {
  demoSwitchEnabled: boolean;
}

const NAV_ITEMS = [
  { href: "/", label: "场馆选座", icon: CalendarClock },
  { href: "/reservations", label: "我的预约", icon: Clock3 },
  { href: "/admin", label: "管理后台", icon: LayoutDashboard, adminOnly: true },
] as const;

function getCreditBadgeVariant(score: number): "success" | "warning" | "danger" {
  if (score >= 80) return "success";
  if (score >= GLOBAL_CREDIT_BASELINE.banThreshold) return "warning";
  return "danger";
}

export function AppHeader({ demoSwitchEnabled }: AppHeaderProps) {
  const pathname = usePathname();
  const activeVenueSlug = useAppStore((s) => s.activeVenueSlug);
  const setActiveVenueSlug = useAppStore((s) => s.setActiveVenueSlug);
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);

  const { data: user, isLoading } = useAuthUser();
  const logout = useLogout();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [demoBarExpanded, setDemoBarExpanded] = useState(false);

  const activeVenue =
    PRESET_VENUE_OPTIONS.find((v) => v.slug === activeVenueSlug) ?? PRESET_VENUE_OPTIONS[0];

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        {/* 左侧：品牌与主导航 */}
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white shadow-xs">
              FS
            </span>
            <div className="leading-tight">
              <span className="block text-sm font-bold tracking-tight text-slate-900">
                FairSlot
              </span>
              <span className="hidden text-[11px] text-slate-500 sm:block">
                无货币公平时空调度
              </span>
            </div>
          </Link>

          <nav className="hidden items-center gap-1 md:flex" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = pathname === item.href;
              const isMutedAdmin = "adminOnly" in item && item.adminOnly && user?.role !== "ADMIN";
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
                    isActive
                      ? "bg-blue-50 text-blue-700"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
                    isMutedAdmin && "opacity-60",
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* 右侧：场馆切换 + 信用分/配额胶囊 + 登录态 */}
        <div className="flex items-center gap-2 sm:gap-3">
          {/* 场馆切换器 */}
          <div className="relative hidden items-center sm:flex">
            <Building2 className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
            <select
              aria-label="切换当前场馆"
              value={activeVenueSlug}
              onChange={(e) => setActiveVenueSlug(e.target.value)}
              className="h-8 rounded-lg border border-slate-200 bg-slate-50 pr-7 pl-8 text-xs font-medium text-slate-700 transition-colors hover:bg-white focus:border-blue-500 focus:outline-none"
            >
              {PRESET_VENUE_OPTIONS.map((venue) => (
                <option key={venue.slug} value={venue.slug}>
                  {venue.name}
                </option>
              ))}
            </select>
          </div>

          {/* 信用分与登录态胶囊 */}
          {isLoading ? (
            <div className="h-8 w-24 animate-pulse rounded-full bg-slate-100" />
          ) : user ? (
            <div className="flex items-center gap-2">
              <Badge variant={getCreditBadgeVariant(user.creditScore)}>
                {user.bannedUntil ? (
                  <ShieldAlert className="h-3.5 w-3.5" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                信用 {user.creditScore}
              </Badge>
              <Badge variant="secondary" className="hidden lg:inline-flex">
                {activeVenue.quotaBadge}
              </Badge>
              <span className="hidden max-w-[100px] truncate text-xs font-medium text-slate-700 md:inline">
                {user.name}
                {user.role === "ADMIN" ? " · 管理员" : ""}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => logout.mutate()}
                disabled={logout.isPending}
                aria-label="退出登录"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">退出</span>
              </Button>
            </div>
          ) : (
            <Button size="sm" onClick={() => setLoginDialogOpen(true)}>
              <LogIn className="h-3.5 w-3.5" />
              登录
            </Button>
          )}

          {/* 移动端菜单按钮 */}
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="展开导航菜单"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>

      {/* 移动端折叠菜单 */}
      {mobileMenuOpen && (
        <div className="border-t border-slate-200 bg-white px-4 py-3 md:hidden">
          <div className="mb-3">
            <label htmlFor="mobile-venue-select" className="mb-1 block text-xs text-slate-500">
              当前场馆
            </label>
            <select
              id="mobile-venue-select"
              value={activeVenueSlug}
              onChange={(e) => setActiveVenueSlug(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-medium text-slate-700"
            >
              {PRESET_VENUE_OPTIONS.map((venue) => (
                <option key={venue.slug} value={venue.slug}>
                  {venue.name}（{venue.scenarioLabel}）
                </option>
              ))}
            </select>
          </div>
          <nav className="flex flex-col gap-1" aria-label="移动端导航">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={cn(
                    "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium",
                    isActive ? "bg-blue-50 text-blue-700" : "text-slate-700 hover:bg-slate-100",
                  )}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>
      )}

      {/* 可折叠演示控制栏骨架（仅 ENABLE_DEMO_SWITCH=true 时显示，默认折叠防手机扫码误触） */}
      {demoSwitchEnabled && (
        <div className="border-t border-amber-200/80 bg-amber-50/70">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setDemoBarExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between py-1.5 text-xs font-medium text-amber-900 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                答辩演示模式已开启（默认折叠，高危时钟快进与数据重置受 DEMO_PIN 保护）
              </span>
              {demoBarExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>

            {demoBarExpanded && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-amber-200/60 py-2.5 text-xs text-amber-900">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">预设角色快捷切换：</span>
                  <Badge variant="outline">演示用户 A（Day 2 接入种子库）</Badge>
                  <Badge variant="outline">演示用户 B</Badge>
                  <Badge variant="outline">场馆管理员</Badge>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="warning">虚拟时钟 +15m / +1h / 一键重置（需 DEMO_PIN）</Badge>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
