"use client";

import {
  AlertTriangle,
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
  UserCheck,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatShanghaiDate, getShanghaiMinuteOfDay } from "@/domain/time/shanghaiTime";
import { useAuthUser, useDemoSwitch, useLogout } from "@/hooks/useAuthUser";
import { useVenues } from "@/hooks/useVenues";
import {
  GLOBAL_CREDIT_BASELINE,
  type DemoUserId,
  type VenueSummaryDto,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";

interface AppHeaderProps {
  demoSwitchEnabled: boolean;
}

const NAV_ITEMS = [
  { href: "/", label: "场馆选座", icon: CalendarClock },
  { href: "/reservations", label: "我的预约", icon: Clock3 },
  { href: "/admin", label: "管理后台", icon: LayoutDashboard, adminOnly: true },
] as const;

const DEMO_ACCOUNT_OPTIONS: ReadonlyArray<{
  id: DemoUserId;
  label: string;
  roleTag: string;
}> = [
  { id: "user_demo_a", label: "演示用户 A", roleTag: "USER" },
  { id: "user_demo_b", label: "演示用户 B", roleTag: "USER" },
  { id: "user_demo_admin", label: "场馆管理员", roleTag: "ADMIN" },
];

function getCreditBadgeVariant(score: number): "success" | "warning" | "danger" {
  if (score >= 80) return "success";
  if (score >= GLOBAL_CREDIT_BASELINE.banThreshold) return "warning";
  return "danger";
}

function formatShanghaiDateTime(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  const dateStr = formatShanghaiDate(date);
  const minuteOfDay = getShanghaiMinuteOfDay(date);
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const mm = String(minuteOfDay % 60).padStart(2, "0");
  return `${dateStr} ${hh}:${mm}`;
}

export function formatVenueQuotaBadge(venue: VenueSummaryDto): string {
  const { slotDurationMinutes, quota } = venue.defaultPolicy;
  if (quota.mode === "WEIGHTED_QUOTA") {
    return `${slotDurationMinutes}m/槽 · 周限 ${quota.weeklyPointLimit ?? 0} 点`;
  }
  const hours = Math.round(((quota.dailyMaxMinutes ?? 0) / 60) * 10) / 10;
  return `${slotDurationMinutes}m/槽 · 日限 ${hours}h`;
}

export function AppHeader({ demoSwitchEnabled }: AppHeaderProps) {
  const pathname = usePathname();
  const activeVenueSlug = useAppStore((s) => s.activeVenueSlug);
  const setActiveVenueSlug = useAppStore((s) => s.setActiveVenueSlug);
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);

  const { data: user, serverNow, isLoading } = useAuthUser();
  const { data: venuesData } = useVenues();
  const logout = useLogout();
  const demoSwitch = useDemoSwitch();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [demoBarExpanded, setDemoBarExpanded] = useState(false);

  const venues = venuesData?.venues ?? [];
  const activeVenue =
    venues.find((v) => v.slug === activeVenueSlug) ?? venues[0] ?? null;

  const isUserBanned = Boolean(
    user?.bannedUntil &&
      (serverNow === null ||
        new Date(user.bannedUntil).getTime() > new Date(serverNow).getTime()),
  );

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
          {/* 场馆切换器（接入真实 GET /api/venues） */}
          <div className="relative hidden items-center sm:flex">
            <Building2 className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
            <select
              aria-label="切换当前场馆"
              value={activeVenue?.slug ?? activeVenueSlug}
              onChange={(e) => setActiveVenueSlug(e.target.value)}
              disabled={venues.length === 0}
              className="h-8 rounded-lg border border-slate-200 bg-slate-50 pr-7 pl-8 text-xs font-medium text-slate-700 transition-colors hover:bg-white focus:border-blue-500 focus:outline-none disabled:opacity-60"
            >
              {venues.length === 0 ? (
                <option value={activeVenueSlug}>加载场馆中...</option>
              ) : (
                venues.map((venue) => (
                  <option key={venue.slug} value={venue.slug}>
                    {venue.name}
                  </option>
                ))
              )}
            </select>
          </div>

          {/* 信用分与登录态胶囊 */}
          {isLoading ? (
            <div className="h-8 w-24 animate-pulse rounded-full bg-slate-100" />
          ) : user ? (
            <div className="flex items-center gap-2">
              <Badge variant={getCreditBadgeVariant(user.creditScore)}>
                {isUserBanned ? (
                  <ShieldAlert className="h-3.5 w-3.5" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                信用 {user.creditScore}
              </Badge>
              {activeVenue && (
                <Badge variant="secondary" className="hidden lg:inline-flex">
                  {formatVenueQuotaBadge(activeVenue)}
                </Badge>
              )}
              <span className="hidden max-w-[110px] truncate text-xs font-medium text-slate-700 md:inline">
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

      {/* BR-AUTH-03：封禁冷却期醒目提示栏 */}
      {isUserBanned && user?.bannedUntil && (
        <div className="border-t border-rose-200 bg-rose-50 px-4 py-1.5 text-center text-xs font-medium text-rose-700">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" />
            信用冷却中，预计 {formatShanghaiDateTime(user.bannedUntil)} 恢复（冷却期仅限自查信用流水，暂不可新发起预约或候补）
          </span>
        </div>
      )}

      {/* 移动端折叠菜单 */}
      {mobileMenuOpen && (
        <div className="border-t border-slate-200 bg-white px-4 py-3 md:hidden">
          <div className="mb-3">
            <label htmlFor="mobile-venue-select" className="mb-1 block text-xs text-slate-500">
              当前场馆
            </label>
            <select
              id="mobile-venue-select"
              value={activeVenue?.slug ?? activeVenueSlug}
              onChange={(e) => setActiveVenueSlug(e.target.value)}
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 text-sm font-medium text-slate-700"
            >
              {venues.map((venue) => (
                <option key={venue.slug} value={venue.slug}>
                  {venue.name}（{formatVenueQuotaBadge(venue)}）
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

      {/* 可折叠演示控制栏（仅 ENABLE_DEMO_SWITCH=true 时显示，默认折叠防手机扫码误触） */}
      {demoSwitchEnabled && (
        <div className="border-t border-amber-200/80 bg-amber-50/70">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <button
              type="button"
              onClick={() => setDemoBarExpanded((prev) => !prev)}
              className="flex w-full cursor-pointer items-center justify-between py-1.5 text-xs font-medium text-amber-900"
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
                  <span className="font-medium">预设角色一键切换：</span>
                  {DEMO_ACCOUNT_OPTIONS.map((account) => {
                    const isCurrent = user?.id === account.id;
                    return (
                      <Button
                        key={account.id}
                        size="sm"
                        variant={isCurrent ? "primary" : "outline"}
                        disabled={demoSwitch.isPending}
                        onClick={() => demoSwitch.mutate(account.id)}
                        className="h-7 px-2.5 text-xs"
                      >
                        {isCurrent && <UserCheck className="h-3 w-3" />}
                        {account.label}
                        <span className="opacity-70">({account.roleTag})</span>
                      </Button>
                    );
                  })}
                  {demoSwitch.isError && (
                    <span className="text-rose-600">{demoSwitch.error.message}</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="warning">虚拟时钟 +15m / +1h / 一键重置（Day 6 接入 DEMO_PIN）</Badge>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
