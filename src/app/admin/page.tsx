"use client";

import { useState } from "react";
import {
  ArrowLeft,
  BarChart3,
  Building2,
  CheckCircle2,
  Clock3,
  Grid2X2,
  KeyRound,
  Layers,
  Loader2,
  LogIn,
  RefreshCw,
  Shield,
  ShieldAlert,
  Sparkles,
  UserCheck,
  Wrench,
} from "lucide-react";
import Link from "next/link";
import { AnalyticsDashboard } from "@/components/admin/analytics-dashboard";
import { FloorLayoutEditor } from "@/components/admin/floor-layout-editor";
import { SpacePolicyMaintenancePanel } from "@/components/admin/space-policy-maintenance-panel";
import { VenueSchemaBuilder } from "@/components/admin/venue-schema-builder";
import { formatShanghaiDate, getShanghaiMinuteOfDay } from "@/domain/time/shanghaiTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAdminVenues } from "@/hooks/useAdminConfig";
import { useAuthUser } from "@/hooks/useAuthUser";
import {
  useAdminCheckIn,
  useCancelReservation,
  useVenueActiveReservations,
} from "@/hooks/useFulfillment";
import type { ReservationListItemDto, ReservationStatus, SafeUserDto } from "@/lib/contracts";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";

function formatShanghaiDateTime(iso: string): string {
  const d = new Date(iso);
  const dateStr = formatShanghaiDate(d);
  const min = getShanghaiMinuteOfDay(d);
  return `${dateStr} ${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

const ACTIVE_STATUS_LABEL: Record<
  ReservationStatus,
  { label: string; variant: "default" | "success" | "warning" | "outline" }
> = {
  HOLDING: { label: "候补预锁", variant: "warning" },
  CONFIRMED: { label: "待核销", variant: "default" },
  CHECKED_IN: { label: "已签到", variant: "success" },
  TEMP_LEAVE: { label: "暂离中", variant: "warning" },
  COMPLETED: { label: "已完工", variant: "outline" },
  CANCELLED: { label: "已取消", variant: "outline" },
  NO_SHOW: { label: "已爽约", variant: "outline" },
  EXPIRED: { label: "已过期", variant: "outline" },
};

export default function AdminPage() {
  const { data: user, isLoading: authLoading } = useAuthUser();
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);

  if (!authLoading && !user) {
    return (
      <div className="mx-auto max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-blue-600" />
              管理员本场馆前台核销台
            </CardTitle>
            <CardDescription>
              场馆核销签到、故障免责退订与后台策略配置仅对管理员（ADMIN）开放。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">请使用管理员账号登录</p>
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
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!authLoading && user && user.role !== "ADMIN") {
    return (
      <div className="mx-auto max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-blue-600" />
              管理员本场馆前台核销台
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
              <div className="flex items-center gap-2 font-medium">
                <ShieldAlert className="h-4 w-4" />
                需要管理员权限
              </div>
              <p className="mt-1 text-xs text-rose-700">
                当前登录账号（{user.name}）为普通用户（USER），无权访问前台核销与故障清退控制台。可在顶部演示切换栏一键切至「场馆管理员」。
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
          </CardContent>
        </Card>
      </div>
    );
  }

  return <AdminWorkbench key={user?.id ?? "loading"} user={user} />;
}

type AdminTab = "desk" | "analytics" | "builder" | "policy" | "layout";

function AdminWorkbench({ user }: { user: SafeUserDto | null }) {
  const isAdmin = user?.role === "ADMIN";
  const { data: venuesData } = useAdminVenues(isAdmin);
  const venues = venuesData?.venues ?? [];

  const [activeTab, setActiveTab] = useState<AdminTab>("desk");
  const [selectedVenueId, setSelectedVenueId] = useState<string | null>(null);
  const effectiveVenueId = selectedVenueId ?? venues[0]?.id ?? null;
  const activeVenue = venues.find((v) => v.id === effectiveVenueId) ?? null;

  const [checkinCode, setCheckinCode] = useState("");
  const [confirmMaintenanceId, setConfirmMaintenanceId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null,
  );

  const {
    data: venueReservationsData,
    isLoading: listLoading,
    isFetching: listFetching,
    refetch,
  } = useVenueActiveReservations(effectiveVenueId, isAdmin && activeTab === "desk");

  const adminCheckIn = useAdminCheckIn();
  const cancelRes = useCancelReservation();

  const handleSubmitCheckIn = async (e?: React.FormEvent, explicitCode?: string) => {
    e?.preventDefault();
    if (!effectiveVenueId) return;
    const code = (explicitCode ?? checkinCode).trim().toUpperCase();
    if (code.length !== 6) {
      setFeedback({ type: "error", text: "请输入完整的 6 位核销码（不含 0/O/1/I）。" });
      return;
    }

    setFeedback(null);
    try {
      const result = await adminCheckIn.mutateAsync({
        venueId: effectiveVenueId,
        checkinCode: code,
      });
      setCheckinCode("");
      setFeedback({
        type: "success",
        text: `核销签到成功！${result.reservation.userName} · ${result.reservation.resourceName}（${result.reservation.bookingDate} ${result.reservation.startLabel}–${result.reservation.endLabel}）已于 ${result.reservation.checkedInAt ? formatShanghaiDateTime(result.reservation.checkedInAt) : "刚刚"} 核销入场。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "核销签到失败",
      });
    }
  };

  const handleMaintenanceCancel = async (item: ReservationListItemDto) => {
    setFeedback(null);
    try {
      await cancelRes.mutateAsync({
        reservationId: item.id,
        body: {
          reason: "ADMIN_MAINTENANCE",
          ...(effectiveVenueId ? { venueId: effectiveVenueId } : {}),
        },
      });
      setConfirmMaintenanceId(null);
      setFeedback({
        type: "success",
        text: `已对 ${item.userName} 的 ${item.resourceName}（${item.bookingDate} ${item.startLabel}–${item.endLabel}）执行故障免责退订：0 扣分、全额退还配额并立即释放时段。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "故障免责退订失败",
      });
    }
  };

  const venueReservations = venueReservationsData?.reservations ?? [];

  return (
    <div className="space-y-6">
      {/* 顶部管理员值守场馆切换横幅 + 四模块功能导航 */}
      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
                <Shield className="h-6 w-6 text-blue-600" />
                场馆管理与调度控制台
              </h1>
              <Badge variant="success">ADMIN 已认证</Badge>
              {activeVenue && <Badge variant="default">值守：{activeVenue.name}</Badge>}
            </div>
            <p className="text-xs text-slate-500">
              集成前台核销、ECharts 双口径经营看板、零代码动态场景/Schema 构建器、节点白名单策略与故障免责软停用、轻量网格平面图摆位五大能力。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {venues.map((venue) => (
              <Button
                key={venue.id}
                size="sm"
                variant={venue.id === effectiveVenueId ? "primary" : "outline"}
                onClick={() => {
                  setSelectedVenueId(venue.id);
                  setFeedback(null);
                  setConfirmMaintenanceId(null);
                }}
              >
                <Building2 className="h-3.5 w-3.5" />
                {venue.name}
                {!venue.isActive && <span className="ml-1 text-[10px] opacity-75">(停)</span>}
              </Button>
            ))}
          </div>
        </div>

        {/* 5-Tab 功能导航 */}
        <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
          <Button
            size="sm"
            variant={activeTab === "desk" ? "primary" : "outline"}
            onClick={() => setActiveTab("desk")}
          >
            <KeyRound className="h-3.5 w-3.5" />
            前台核销与活跃单
          </Button>
          <Button
            size="sm"
            variant={activeTab === "analytics" ? "primary" : "outline"}
            onClick={() => setActiveTab("analytics")}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            双口径经营看板
          </Button>
          <Button
            size="sm"
            variant={activeTab === "builder" ? "primary" : "outline"}
            onClick={() => setActiveTab("builder")}
          >
            <Sparkles className="h-3.5 w-3.5" />
            场景与属性 Schema 构建器
          </Button>
          <Button
            size="sm"
            variant={activeTab === "policy" ? "primary" : "outline"}
            onClick={() => setActiveTab("policy")}
          >
            <Layers className="h-3.5 w-3.5" />
            空间树策略台与故障软停用
          </Button>
          <Button
            size="sm"
            variant={activeTab === "layout" ? "primary" : "outline"}
            onClick={() => setActiveTab("layout")}
          >
            <Grid2X2 className="h-3.5 w-3.5" />
            轻量网格平面图摆位
          </Button>
        </div>
      </section>

      {activeTab === "analytics" && activeVenue && (
        <AnalyticsDashboard key={activeVenue.id} venue={activeVenue} />
      )}

      {activeTab === "builder" && (
        <VenueSchemaBuilder
          key={activeVenue?.id ?? "new-venue"}
          activeVenue={activeVenue}
          onVenueCreated={(created) => {
            setSelectedVenueId(created.id);
          }}
        />
      )}

      {activeTab === "policy" && activeVenue && (
        <SpacePolicyMaintenancePanel key={activeVenue.id} venue={activeVenue} />
      )}

      {activeTab === "layout" && activeVenue && (
        <FloorLayoutEditor key={activeVenue.id} venue={activeVenue} />
      )}

      {activeTab === "desk" && (
        <>

      {feedback && (
        <div
          className={cn(
            "flex items-start gap-2 rounded-xl border px-4 py-3 text-xs",
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800",
          )}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          ) : (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 6 位去混淆核销码输入核销区 */}
      <Card className="border-blue-200/80">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-4 w-4 text-blue-600" />
            本场馆 6 位核销码验码签到
          </CardTitle>
          <CardDescription>
            请输入用户出示的 6 位去混淆核销码（自动转大写，排除 0/O/1/I），仅核销当前值守场馆「
            {activeVenue?.name ?? "..."}」的有效预约。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(e) => void handleSubmitCheckIn(e)}
            className="flex flex-col gap-3 sm:flex-row sm:items-center"
          >
            <Input
              value={checkinCode}
              onChange={(e) =>
                setCheckinCode(e.target.value.toUpperCase().replace(/[^2-9A-HJ-NP-Z]/g, "").slice(0, 6))
              }
              placeholder="输入 6 位核销码（如 7K9M2P）"
              maxLength={6}
              className="h-11 max-w-xs font-mono text-lg font-bold tracking-[0.25em] uppercase placeholder:font-sans placeholder:text-xs placeholder:font-normal placeholder:tracking-normal placeholder:normal-case"
            />
            <Button
              type="submit"
              disabled={!effectiveVenueId || checkinCode.length !== 6 || adminCheckIn.isPending}
              className="h-11 px-6"
            >
              {adminCheckIn.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  验码核销中...
                </>
              ) : (
                <>
                  <UserCheck className="h-4 w-4" />
                  确认核销签到
                </>
              )}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* 本场馆当前活跃与待核销订单列表 */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                {activeVenue?.name ?? "当前场馆"} · 活跃与待核销预约（{venueReservations.length}）
              </CardTitle>
              <CardDescription>
                支持前台快捷核销，以及在设备或场地突发故障时发起 <code>ADMIN_MAINTENANCE</code>{" "}
                免责强制退订。
              </CardDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void refetch()}
              disabled={listFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", listFetching && "animate-spin")} />
              刷新列表
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          {listLoading ? (
            <div className="space-y-2.5">
              {Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={i}
                  className="h-24 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
                />
              ))}
            </div>
          ) : venueReservations.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-6 py-10 text-center text-xs text-slate-500">
              当前场馆暂无待核销或进行中的预约订单。
            </p>
          ) : (
            venueReservations.map((item) => {
              const badge = ACTIVE_STATUS_LABEL[item.status];
              return (
                <div
                  key={item.id}
                  className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                        <span className="text-sm font-semibold text-slate-900">
                          {item.resourceName}（{item.resourceCode}）
                        </span>
                        <span className="text-xs text-slate-600">
                          预约人：{item.userName}（{item.userEmail}）
                        </span>
                      </div>
                      <p className="flex flex-wrap items-center gap-x-2 text-xs text-slate-600">
                        <span className="inline-flex items-center gap-1 font-mono font-medium text-slate-900">
                          <Clock3 className="h-3.5 w-3.5 text-slate-400" />
                          {item.bookingDate} {item.startLabel}–{item.endLabel}
                        </span>
                        <span>·</span>
                        <span>
                          核销码：<strong className="font-mono text-blue-700">{item.checkinCode}</strong>
                        </span>
                        <span>·</span>
                        <span>截止 {formatShanghaiDateTime(item.checkinDeadlineAt)}</span>
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {item.status === "CONFIRMED" && (
                        <Button
                          size="sm"
                          disabled={adminCheckIn.isPending || cancelRes.isPending}
                          onClick={() => void handleSubmitCheckIn(undefined, item.checkinCode)}
                        >
                          <UserCheck className="h-3.5 w-3.5" />
                          一键核销
                        </Button>
                      )}
                      {(item.status === "CONFIRMED" || item.status === "HOLDING") && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={adminCheckIn.isPending || cancelRes.isPending}
                          onClick={() =>
                            setConfirmMaintenanceId(
                              confirmMaintenanceId === item.id ? null : item.id,
                            )
                          }
                        >
                          <Wrench className="h-3.5 w-3.5 text-amber-600" />
                          故障免责退订
                        </Button>
                      )}
                    </div>
                  </div>

                  {confirmMaintenanceId === item.id && (
                    <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
                      <p className="font-semibold">
                        确认执行 <code>ADMIN_MAINTENANCE</code> 故障维护免责退订？
                      </p>
                      <p className="text-amber-800">
                        将立即取消 {item.userName} 的该笔预约、释放所有时间槽，且
                        <strong> 0 扣分、不顺延封禁、全额退还配额</strong>。
                      </p>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="destructive"
                          disabled={cancelRes.isPending}
                          onClick={() => void handleMaintenanceCancel(item)}
                        >
                          {cancelRes.isPending ? "清退中..." : "确认免责退订"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmMaintenanceId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
        </>
      )}
    </div>
  );
}
