"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarCheck2,
  Check,
  CheckCircle2,
  Clock3,
  Coffee,
  Copy,
  History,
  Hourglass,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TicketCheck,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { formatShanghaiDate, getShanghaiMinuteOfDay } from "@/domain/time/shanghaiTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuthUser } from "@/hooks/useAuthUser";
import {
  useCancelReservation,
  useCreditLedger,
  useEarlyCheckout,
  useMyReservations,
  useResumeTempLeave,
  useSelfCheckIn,
  useTempLeave,
} from "@/hooks/useFulfillment";
import { useCancelWaitlist, useConfirmHolding, useMyWaitlists } from "@/hooks/useWaitlist";
import type {
  CancelPenaltyTier,
  CreditLedgerReason,
  ReservationListItemDto,
  ReservationStatus,
  RewardSkipReason,
  SafeUserDto,
  WaitlistEntryDto,
  WaitlistStatus,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/useAppStore";

function formatShanghaiDateTime(iso: string): string {
  const d = new Date(iso);
  const dateStr = formatShanghaiDate(d);
  const min = getShanghaiMinuteOfDay(d);
  return `${dateStr} ${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

const STATUS_BADGE: Record<
  ReservationStatus,
  { label: string; variant: "default" | "secondary" | "success" | "warning" | "danger" | "outline" }
> = {
  HOLDING: { label: "候补预锁", variant: "warning" },
  CONFIRMED: { label: "待核销签到", variant: "default" },
  CHECKED_IN: { label: "已签到使用中", variant: "success" },
  TEMP_LEAVE: { label: "暂离中", variant: "warning" },
  COMPLETED: { label: "已履约完工", variant: "secondary" },
  CANCELLED: { label: "已取消", variant: "outline" },
  NO_SHOW: { label: "逾期爽约", variant: "danger" },
  EXPIRED: { label: "预锁过期", variant: "outline" },
};

const TIER_LABELS: Record<CancelPenaltyTier, string> = {
  EXEMPT: "免责 0 扣分",
  OVER_24H: "距开场超过 24 小时",
  BETWEEN_2H_AND_24H: "距开场 2–24 小时",
  UNDER_2H: "距开场不足 2 小时",
};

const LEDGER_REASON_LABELS: Record<CreditLedgerReason, string> = {
  CANCEL_PENALTY: "临近取消扣分",
  NO_SHOW_PENALTY: "逾期爽约扣分",
  TEMP_LEAVE_TIMEOUT_PENALTY: "暂离超时扣分",
  COMPLETED_REWARD: "达标履约回血",
  COOLDOWN_RECOVERY: "冷却期满保底恢复",
};

const REWARD_SKIP_LABELS: Record<RewardSkipReason, string> = {
  ZERO_POLICY_REWARD: "当前场馆未配置履约回血奖励",
  UNDER_MIN_FULFILL_DURATION: "本次实际在场时长未达到最低回血要求",
  DAILY_CAP_REACHED: "今日全平台履约回血已达 4 分上限（防拆单刷分）",
  MAX_SCORE_REACHED: "当前信用分已达满分 100 分",
};

const WAITLIST_STATUS_BADGE: Record<
  WaitlistStatus,
  { label: string; variant: "default" | "secondary" | "success" | "warning" | "danger" | "outline" }
> = {
  WAITING: { label: "排队候补中", variant: "default" },
  OFFERED: { label: "已获 10 分钟预锁", variant: "warning" },
  FULFILLED: { label: "已转正式预约", variant: "success" },
  EXPIRED: { label: "候补已过期", variant: "outline" },
  CANCELLED: { label: "已取消排队", variant: "outline" },
};

const ACTIVE_SET = new Set<ReservationStatus>(["HOLDING", "CONFIRMED", "CHECKED_IN", "TEMP_LEAVE"]);

export default function ReservationsPage() {
  const { data: user, isLoading: authLoading } = useAuthUser();
  const setLoginDialogOpen = useAppStore((s) => s.setLoginDialogOpen);

  if (!authLoading && !user) {
    return (
      <div className="mx-auto max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarCheck2 className="h-5 w-5 text-blue-600" />
              我的预约与信用账本
            </CardTitle>
            <CardDescription>
              登录后可查看个人预约、6 位去混淆核销码、暂离/提前签退、取消扣分试算与信用分流水。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">请先登录以查看个人预约与信用流水</p>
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
          </CardContent>
        </Card>
      </div>
    );
  }

  return <ReservationsWorkbench key={user?.id ?? "loading"} user={user} />;
}

function ReservationsWorkbench({ user }: { user: SafeUserDto | null }) {
  const [tab, setTab] = useState<"active" | "waitlists" | "all">("active");
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [confirmCheckoutId, setConfirmCheckoutId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null,
  );

  const {
    data: reservationsData,
    isLoading: resLoading,
    isFetching: resFetching,
    refetch: refetchReservations,
  } = useMyReservations(user?.id ?? null);
  const {
    data: waitlistData,
    isLoading: wlLoading,
    refetch: refetchWaitlists,
  } = useMyWaitlists(user?.id ?? null);
  const {
    data: ledgerData,
    isLoading: ledgerLoading,
    refetch: refetchLedger,
  } = useCreditLedger(user?.id ?? null);

  const selfCheckIn = useSelfCheckIn();
  const tempLeave = useTempLeave();
  const resumeTempLeave = useResumeTempLeave();
  const earlyCheckout = useEarlyCheckout();
  const cancelRes = useCancelReservation();
  const confirmHolding = useConfirmHolding();
  const cancelWaitlist = useCancelWaitlist();

  const isMutating =
    selfCheckIn.isPending ||
    tempLeave.isPending ||
    resumeTempLeave.isPending ||
    earlyCheckout.isPending ||
    cancelRes.isPending ||
    confirmHolding.isPending ||
    cancelWaitlist.isPending;

  const handleCopyCode = async (id: string, code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  const handleSelfCheckIn = async (item: ReservationListItemDto) => {
    setFeedback(null);
    try {
      await selfCheckIn.mutateAsync(item.id);
      setFeedback({
        type: "success",
        text: `自助核销签到成功！${item.resourceName} 已进入「使用中」状态。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "自助核销失败",
      });
    }
  };

  const handleTempLeave = async (item: ReservationListItemDto) => {
    setFeedback(null);
    try {
      const res = await tempLeave.mutateAsync(item.id);
      setFeedback({
        type: "success",
        text: `已进入暂离状态（第 ${res.reservation.tempLeaveCount}/${res.reservation.maxTempLeaveCount} 次），请在 ${res.reservation.tempLeaveUntil ? formatShanghaiDateTime(res.reservation.tempLeaveUntil) : "截止时间"} 前归来恢复签到。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "申请暂离失败",
      });
    }
  };

  const handleResume = async (item: ReservationListItemDto) => {
    setFeedback(null);
    try {
      await resumeTempLeave.mutateAsync(item.id);
      setFeedback({
        type: "success",
        text: `已恢复签到！欢迎回到 ${item.resourceName}。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "恢复签到失败",
      });
    }
  };

  const handleConfirmCheckout = async (item: ReservationListItemDto) => {
    setFeedback(null);
    try {
      const res = await earlyCheckout.mutateAsync(item.id);
      setConfirmCheckoutId(null);
      const slotInfo =
        res.releasedSlots.length > 0
          ? `已释放未开始槽位 #${res.releasedSlots.join(", #")}`
          : "当前无未开始槽位可释放";
      const rewardInfo =
        res.rewardDelta > 0
          ? `获得履约回血 +${res.rewardDelta} 分（最新信用 ${res.nextCreditScore} 分）`
          : res.rewardSkippedReason
            ? `本次未加分（${REWARD_SKIP_LABELS[res.rewardSkippedReason]}）`
            : "本次未额外加分";
      setFeedback({
        type: "success",
        text: `提前签退完成！${slotInfo}；${rewardInfo}。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "提前签退失败",
      });
    }
  };

  const handleConfirmCancel = async (item: ReservationListItemDto) => {
    setFeedback(null);
    try {
      const res = await cancelRes.mutateAsync({
        reservationId: item.id,
        body: { reason: "USER_CANCELLED" },
      });
      setConfirmCancelId(null);
      const banTip = res.isBanTriggeredOrExtended
        ? `信用分已跌破 60，账号封禁至 ${res.bannedUntil ? formatShanghaiDateTime(res.bannedUntil) : "7 天后"} 并已清退排队候补。`
        : "预约配额已自动退还。";
      setFeedback({
        type: "success",
        text: `预约已取消（${TIER_LABELS[res.cancelTier]}，扣分 ${res.penaltyDelta}，最新信用 ${res.nextCreditScore} 分）。${banTip}`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "取消预约失败",
      });
    }
  };

  const handleConfirmHolding = async (item: ReservationListItemDto) => {
    setFeedback(null);
    try {
      const res = await confirmHolding.mutateAsync(item.id);
      setFeedback({
        type: "success",
        text: `候补预锁已确认转为正式预约！核销码 ${res.reservation.checkinCode}，最新签到截止时间 ${formatShanghaiDateTime(res.reservation.checkinDeadlineAt)}。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "确认候补预锁失败",
      });
    }
  };

  const handleCancelWaitlist = async (entry: WaitlistEntryDto) => {
    setFeedback(null);
    try {
      await cancelWaitlist.mutateAsync(entry.id);
      setFeedback({
        type: "success",
        text: `已退出 ${entry.resourceName}（${entry.bookingDate} ${entry.startLabel}–${entry.endLabel}）的候补队列。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "取消候补排队失败",
      });
    }
  };

  const allReservations = reservationsData?.reservations ?? [];
  const activeReservations = allReservations.filter((r) => ACTIVE_SET.has(r.status));
  const visibleReservations = tab === "active" ? activeReservations : allReservations;
  const waitlistItems = waitlistData?.items ?? [];
  const activeWaitlistCount = waitlistItems.filter(
    (w) => w.status === "WAITING" || w.status === "OFFERED",
  ).length;
  const liveScore = ledgerData?.user.creditScore ?? user?.creditScore ?? 100;
  const isBanned = ledgerData?.user.isBanned ?? false;
  const todayRewarded = ledgerData?.todayRewarded ?? 0;
  const dailyRewardCap = ledgerData?.dailyRewardCap ?? 4;

  return (
    <div className="space-y-6">
      {/* 顶部个人信用与履约回血概览 */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-slate-900">
                <CalendarCheck2 className="h-6 w-6 text-blue-600" />
                我的预约与信用账本
              </h1>
              <Badge
                variant={liveScore >= 80 ? "success" : liveScore >= 60 ? "warning" : "danger"}
              >
                <ShieldCheck className="h-3 w-3" />
                实时信用分：{liveScore} / 100
              </Badge>
              <Badge variant="outline">
                <Sparkles className="h-3 w-3 text-emerald-600" />
                今日履约回血：{todayRewarded} / {dailyRewardCap} 分
              </Badge>
            </div>
            <p className="text-xs text-slate-500">
              当前账号：{user?.name}（{user?.email}） · 单日全平台履约回血上限 {dailyRewardCap}{" "}
              分防拆单刷分，信用跌破 60 分将全局封禁 7 天并在期满保底恢复至 60 分。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void refetchReservations();
                void refetchWaitlists();
                void refetchLedger();
              }}
              disabled={resFetching}
            >
              <RefreshCw className={cn("h-3.5 w-3.5", resFetching && "animate-spin")} />
              刷新状态
            </Button>
            <Link href="/">
              <Button size="sm">
                <ArrowLeft className="h-3.5 w-3.5" />
                去选座预约
              </Button>
            </Link>
          </div>
        </div>

        {isBanned && ledgerData?.user.bannedUntil && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600" />
            <span>
              当前账号处于信用封禁冷却期，解封时间：
              <strong className="font-mono">
                {formatShanghaiDateTime(ledgerData.user.bannedUntil)}
              </strong>
              （期满自动恢复至 60 分并恢复基础预约权限）。
            </span>
          </div>
        )}
      </section>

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

      {/* 主内容区：左侧我的预约（8列） + 右侧信用分账本（4列） */}
      <section className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 space-y-4 lg:col-span-8">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <TicketCheck className="h-4 w-4 text-blue-600" />
                  预约订单管理
                </CardTitle>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant={tab === "active" ? "primary" : "outline"}
                    onClick={() => setTab("active")}
                  >
                    待核销与进行中 ({activeReservations.length})
                  </Button>
                  <Button
                    size="sm"
                    variant={tab === "waitlists" ? "primary" : "outline"}
                    onClick={() => setTab("waitlists")}
                  >
                    <Hourglass className="h-3.5 w-3.5" />
                    我的候补队列 ({activeWaitlistCount})
                  </Button>
                  <Button
                    size="sm"
                    variant={tab === "all" ? "primary" : "outline"}
                    onClick={() => setTab("all")}
                  >
                    全部历史 ({allReservations.length})
                  </Button>
                </div>
              </div>
              <CardDescription>
                支持候补 10 分钟预锁一键确认转正、核销签到后限次暂离/主动提前签退释放未开始槽位；取消预约前会精确试算当前扣分梯度。
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-3">
              {tab === "waitlists" ? (
                wlLoading ? (
                  <div className="space-y-3">
                    {Array.from({ length: 3 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-24 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
                      />
                    ))}
                  </div>
                ) : waitlistItems.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-6 py-10 text-center text-xs text-slate-500">
                    暂无候补排队记录。在选座网格中点击他人已占用的「点选候补」时段即可排队。
                  </div>
                ) : (
                  waitlistItems.map((entry) => {
                    const wlBadge = WAITLIST_STATUS_BADGE[entry.status];
                    return (
                      <div
                        key={entry.id}
                        className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-4 shadow-2xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant={wlBadge.variant}>{wlBadge.label}</Badge>
                              {entry.status === "WAITING" && entry.queuePosition !== null && (
                                <Badge variant="outline">当前排第 {entry.queuePosition} 位</Badge>
                              )}
                              <span className="text-sm font-semibold text-slate-900">
                                {entry.venueName} · {entry.resourceName}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                                {entry.resourceCode}
                              </span>
                            </div>
                            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                              <span className="inline-flex items-center gap-1 font-mono font-medium text-slate-900">
                                <Clock3 className="h-3.5 w-3.5 text-slate-400" />
                                {entry.bookingDate} {entry.startLabel}–{entry.endLabel}
                              </span>
                              <span>·</span>
                              <span>候补截止 {formatShanghaiDateTime(entry.expiresAt)}</span>
                            </p>
                            {entry.offeredReservation && (
                              <p className="text-xs text-amber-800">
                                关联预锁单：{entry.offeredReservation.status}
                                {entry.offeredReservation.holdExpiresAt
                                  ? ` · 预锁截止 ${formatShanghaiDateTime(entry.offeredReservation.holdExpiresAt)}`
                                  : ""}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            {entry.status === "OFFERED" && (
                              <Button
                                size="sm"
                                onClick={() => setTab("active")}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                前往确认预锁
                              </Button>
                            )}
                            {entry.status === "WAITING" && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={isMutating}
                                onClick={() => void handleCancelWaitlist(entry)}
                              >
                                <XCircle className="h-3.5 w-3.5 text-rose-500" />
                                取消排队
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )
              ) : resLoading ? (
                <div className="space-y-3">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-32 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
                    />
                  ))}
                </div>
              ) : visibleReservations.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-6 py-10 text-center text-xs text-slate-500">
                  {tab === "active"
                    ? "当前暂无待核销或进行中的预约，去首页挑选球场、座位或车位吧。"
                    : "暂无历史预约记录。"}
                </div>
              ) : (
                visibleReservations.map((item) => {
                  const statusMeta = STATUS_BADGE[item.status];
                  const quotaUnit = item.quotaMode === "WEIGHTED_QUOTA" ? "点" : "分钟";
                  const canTempLeave =
                    item.status === "CHECKED_IN" &&
                    item.allowTempLeave &&
                    item.tempLeaveCount < item.maxTempLeaveCount;

                  return (
                    <div
                      key={item.id}
                      className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-2xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                            <span className="text-sm font-semibold text-slate-900">
                              {item.venueName} · {item.resourceName}
                            </span>
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                              {item.resourceCode}
                            </span>
                            {item.isPickup && <Badge variant="warning">开场捡漏</Badge>}
                          </div>
                          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
                            <span className="inline-flex items-center gap-1 font-mono font-medium text-slate-900">
                              <Clock3 className="h-3.5 w-3.5 text-slate-400" />
                              {item.bookingDate} {item.startLabel}–{item.endLabel}
                            </span>
                            <span>·</span>
                            <span>
                              消耗配额 {item.quotaCost} {quotaUnit}
                            </span>
                            <span>·</span>
                            <span>
                              签到截止 {formatShanghaiDateTime(item.checkinDeadlineAt)}
                            </span>
                          </p>
                          {item.cancelReason === "ADMIN_MAINTENANCE" && (
                            <p className="text-xs text-emerald-700">
                              管理员故障维护免责退订（0 扣分，配额已全额退还）
                            </p>
                          )}
                        </div>

                        {/* CONFIRMED 订单大号展示 6 位去混淆核销码 */}
                        {item.status === "CONFIRMED" && (
                          <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-1.5">
                            <span className="text-[11px] text-blue-700">核销码</span>
                            <span className="font-mono text-base font-bold tracking-widest text-blue-900">
                              {item.checkinCode}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopyCode(item.id, item.checkinCode)}
                              className="cursor-pointer rounded p-1 text-blue-700 hover:bg-blue-100"
                              title="复制核销码"
                            >
                              {copiedId === item.id ? (
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* 候补 10 分钟 HOLDING 预锁确认横幅 */}
                      {item.status === "HOLDING" && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                          <span className="inline-flex items-center gap-1.5">
                            <Hourglass className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                            <span>
                              候补递补已为您预锁 10 分钟，请在{" "}
                              <strong className="font-mono">
                                {item.holdExpiresAt
                                  ? formatShanghaiDateTime(item.holdExpiresAt)
                                  : "截止时间"}
                              </strong>{" "}
                              前确认转正（确认后动态刷新签到截止线；超时免扣分释放并顺延下一位）
                            </span>
                          </span>
                          <Button
                            size="sm"
                            disabled={isMutating}
                            onClick={() => void handleConfirmHolding(item)}
                          >
                            {confirmHolding.isPending ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            确认候补预锁
                          </Button>
                        </div>
                      )}

                      {/* 暂离倒计时提示 */}
                      {item.status === "TEMP_LEAVE" && item.tempLeaveUntil && (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                          <span className="inline-flex items-center gap-1.5">
                            <Coffee className="h-3.5 w-3.5 text-amber-600" />
                            当前暂离中（已用 {item.tempLeaveCount}/{item.maxTempLeaveCount}{" "}
                            次），请在{" "}
                            <strong className="font-mono">
                              {formatShanghaiDateTime(item.tempLeaveUntil)}
                            </strong>{" "}
                            前恢复签到
                          </span>
                          <Button
                            size="sm"
                            disabled={isMutating}
                            onClick={() => void handleResume(item)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            恢复签到
                          </Button>
                        </div>
                      )}

                      {/* 操作按钮行 */}
                      {ACTIVE_SET.has(item.status) && item.status !== "TEMP_LEAVE" && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {item.status === "CONFIRMED" &&
                            reservationsData?.demoSelfCheckInEnabled && (
                              <Button
                                size="sm"
                                disabled={isMutating}
                                onClick={() => void handleSelfCheckIn(item)}
                              >
                                {selfCheckIn.isPending ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                )}
                                演示自助核销签到
                              </Button>
                            )}

                          {(item.status === "CONFIRMED" || item.status === "HOLDING") && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isMutating}
                              onClick={() =>
                                setConfirmCancelId(confirmCancelId === item.id ? null : item.id)
                              }
                            >
                              <XCircle className="h-3.5 w-3.5 text-rose-500" />
                              取消预约
                            </Button>
                          )}

                          {canTempLeave && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isMutating}
                              onClick={() => void handleTempLeave(item)}
                            >
                              <Coffee className="h-3.5 w-3.5 text-amber-600" />
                              申请暂离（余 {item.maxTempLeaveCount - item.tempLeaveCount} 次 · ≤
                              {item.tempLeaveMaxMinutes}m）
                            </Button>
                          )}

                          {item.status === "CHECKED_IN" && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isMutating}
                              onClick={() =>
                                setConfirmCheckoutId(
                                  confirmCheckoutId === item.id ? null : item.id,
                                )
                              }
                            >
                              <LogOut className="h-3.5 w-3.5 text-emerald-600" />
                              主动提前签退
                            </Button>
                          )}
                        </div>
                      )}

                      {/* 取消扣分二次确认面板 */}
                      {confirmCancelId === item.id && item.cancelPreview && (
                        <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50/80 p-3.5 text-xs text-rose-950">
                          <div className="flex items-center gap-1.5 font-semibold text-rose-800">
                            <AlertTriangle className="h-4 w-4" />
                            确认取消预约？（{TIER_LABELS[item.cancelPreview.tier]}）
                          </div>
                          <p className="leading-relaxed text-rose-900">
                            本次取消将扣除信用分{" "}
                            <strong>-{item.cancelPreview.penalty} 分</strong>（预计余额{" "}
                            <strong>{item.cancelPreview.nextScore} 分</strong>
                            ），已消耗的 {item.quotaCost} {quotaUnit} 配额将全额退还。
                            {item.cancelPreview.willTriggerBan && (
                              <span className="font-semibold text-rose-700">
                                {" "}
                                注意：扣分后将跌破 60 分并触发 7 天全局封禁！
                              </span>
                            )}
                          </p>
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={cancelRes.isPending}
                              onClick={() => void handleConfirmCancel(item)}
                            >
                              {cancelRes.isPending ? "取消中..." : "确认取消并结算"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmCancelId(null)}
                            >
                              暂不取消
                            </Button>
                          </div>
                        </div>
                      )}

                      {/* 提前签退确认面板 */}
                      {confirmCheckoutId === item.id && (
                        <div className="space-y-2.5 rounded-xl border border-emerald-200 bg-emerald-50/80 p-3.5 text-xs text-emerald-950">
                          <div className="font-semibold text-emerald-900">确认主动提前签退？</div>
                          <p className="leading-relaxed text-emerald-800">
                            签退后将立即释放尚未开始的后续时间槽供他人预约或候补，但
                            <strong>本单已消耗配额（{item.quotaCost} {quotaUnit}）不予退还</strong>
                            以防长锁短用。实际在场满 {item.minRewardFulfillMinutes} 分钟将自动触发
                            +{item.completedReward} 分回血（受每日 4 分上限约束）。
                          </p>
                          <div className="flex items-center gap-2">
                            <Button
                              size="sm"
                              disabled={earlyCheckout.isPending}
                              onClick={() => void handleConfirmCheckout(item)}
                            >
                              {earlyCheckout.isPending ? "签退中..." : "确认提前签退"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmCheckoutId(null)}
                            >
                              继续使用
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
        </div>

        {/* 右侧：个人信用分流水账本（CreditLedger） */}
        <Card className="min-w-0 lg:col-span-4 lg:self-start">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4 text-blue-600" />
              信用分流水账本
            </CardTitle>
            <CardDescription>
              全量可审计声誉记录（违约扣分、单日限额回血与冷却恢复）。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {ledgerLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-14 animate-pulse rounded-lg border border-slate-200 bg-slate-100"
                  />
                ))}
              </div>
            ) : (ledgerData?.items.length ?? 0) === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
                暂无信用分变动记录，继续保持良好履约记录！
              </p>
            ) : (
              ledgerData?.items.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/60 p-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-semibold text-slate-900">
                      {LEDGER_REASON_LABELS[entry.reason]}
                    </p>
                    {entry.reservationSummary && (
                      <p className="truncate text-[11px] text-slate-600">
                        {entry.reservationSummary.venueName} ·{" "}
                        {entry.reservationSummary.resourceName}（
                        {entry.reservationSummary.bookingDate}{" "}
                        {entry.reservationSummary.startLabel}–{entry.reservationSummary.endLabel}）
                      </p>
                    )}
                    <p className="font-mono text-[10px] text-slate-400">
                      {formatShanghaiDateTime(entry.createdAt)}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    <span
                      className={cn(
                        "font-mono text-sm font-bold",
                        entry.delta > 0 ? "text-emerald-600" : "text-rose-600",
                      )}
                    >
                      {entry.delta > 0 ? `+${entry.delta}` : entry.delta}
                    </span>
                    <p className="text-[10px] text-slate-500">余 {entry.balanceAfter} 分</p>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
