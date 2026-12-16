"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Ban,
  CalendarRange,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  Flame,
  Hourglass,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  TicketCheck,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  addShanghaiDays,
  formatShanghaiDate,
  getShanghaiIsoWeekday,
  getShanghaiMinuteOfDay,
} from "@/domain/time/shanghaiTime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ApiRequestError,
  useCreateReservation,
  useResourceDayGrid,
} from "@/hooks/useReservationGrid";
import { useJoinWaitlist } from "@/hooks/useWaitlist";
import type {
  ReservationDto,
  ResourceItemDto,
  ResourceSlotItemDto,
  SafeUserDto,
  WaitlistEntryDto,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface SlotGridMatrixProps {
  resourceId: string | null;
  resourceFallback: ResourceItemDto | null;
  user: SafeUserDto | null;
  onRequireLogin: () => void;
}

const WEEKDAY_LABELS = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;

function formatShanghaiDateTime(iso: string): string {
  const date = new Date(iso);
  const dateStr = formatShanghaiDate(date);
  const min = getShanghaiMinuteOfDay(date);
  const hh = String(Math.floor(min / 60)).padStart(2, "0");
  const mm = String(min % 60).padStart(2, "0");
  return `${dateStr} ${hh}:${mm}`;
}

function isBookableSlot(slot: ResourceSlotItemDto): boolean {
  return slot.status === "AVAILABLE" || slot.status === "PICKUP";
}

function isWaitlistableOccupiedSlot(slot: ResourceSlotItemDto): boolean {
  return slot.status === "OCCUPIED" && !slot.occupiedBySelf && slot.canWaitlist;
}

function isInteractiveSlot(slot: ResourceSlotItemDto): boolean {
  return isBookableSlot(slot) || isWaitlistableOccupiedSlot(slot);
}

function buildDateTabs(today: string, maxAdvanceDays: number): string[] {
  const dates: string[] = [];
  for (let offset = 0; offset <= maxAdvanceDays; offset += 1) {
    dates.push(addShanghaiDays(today, offset));
  }
  return dates;
}

interface ConflictFeedback {
  message: string;
  canWaitlist: boolean;
  resourceId: string;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  startLabel: string;
  endLabel: string;
}

export function SlotGridMatrix({
  resourceId,
  resourceFallback,
  user,
  onRequireLogin,
}: SlotGridMatrixProps) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectionRange, setSelectionRange] = useState<[number, number] | null>(null);
  const [selectionHint, setSelectionHint] = useState<string | null>(null);
  const [createdReservation, setCreatedReservation] = useState<ReservationDto | null>(null);
  const [joinedWaitlist, setJoinedWaitlist] = useState<WaitlistEntryDto | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [conflictFeedback, setConflictFeedback] = useState<ConflictFeedback | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const {
    data: gridData,
    isLoading,
    isFetching,
    error: gridError,
    refetch,
  } = useResourceDayGrid(resourceId, selectedDate, user?.id ?? null);

  const createMutation = useCreateReservation();
  const joinWaitlistMutation = useJoinWaitlist();

  const slots = gridData?.slots ?? [];
  const slotByIndex = new Map(slots.map((s) => [s.slotIndex, s]));
  const dateTabs = gridData
    ? buildDateTabs(gridData.today, gridData.effectivePolicy.maxAdvanceDays)
    : [];

  // 当前有效连续选中槽位列表（全空闲/捡漏 -> 预约模式；含他人已占用可候补槽 -> 候补模式，支持跨相邻空槽连选）
  const selectedSlots: ResourceSlotItemDto[] = [];
  if (selectionRange) {
    const [start, end] = selectionRange;
    let allValid = true;
    for (let idx = start; idx <= end; idx += 1) {
      const slot = slotByIndex.get(idx);
      if (!slot || !isInteractiveSlot(slot)) {
        allValid = false;
        break;
      }
      selectedSlots.push(slot);
    }
    if (!allValid) {
      selectedSlots.length = 0;
    }
  }

  const isWaitlistMode = selectedSlots.some((s) => s.status === "OCCUPIED");
  const selectedCost = selectedSlots.reduce((sum, s) => sum + s.cost, 0);
  const hasPickupInSelection =
    !isWaitlistMode && selectedSlots.length > 0 && selectedSlots[0].status === "PICKUP";

  // 检测是否与当前用户同场馆活跃预约重叠
  const hasSameVenueOverlap = (() => {
    if (selectedSlots.length === 0 || !gridData?.quotaSummary) return false;
    const targetStartMs = new Date(selectedSlots[0].startAt).getTime();
    const targetEndMs = new Date(selectedSlots[selectedSlots.length - 1].endAt).getTime();
    return gridData.quotaSummary.activeSameVenueRanges.some((range) => {
      const s = new Date(range.startAt).getTime();
      const e = new Date(range.endAt).getTime();
      return s < targetEndMs && targetStartMs < e;
    });
  })();

  // 前端实时预检阻断提示（后端仍会强校验）
  const precheckBlocker = (() => {
    if (!gridData || selectedSlots.length === 0) return null;
    if (isWaitlistMode && !selectedSlots[0].canWaitlist) {
      return `首槽距开场不足 ${gridData.effectivePolicy.waitlistCutoffMinutes} 分钟，已过候补截止线`;
    }
    if (!gridData.quotaSummary) return null;
    const q = gridData.quotaSummary;
    if (q.isBanned) {
      return `当前账号处于封禁冷却期（解封时间：${q.bannedUntil ? formatShanghaiDateTime(q.bannedUntil) : "未知"}）`;
    }
    if (q.creditScore < q.minScoreToBook) {
      return `当前信用分 ${q.creditScore} 低于该区域准入门槛 ${q.minScoreToBook} 分`;
    }
    if (hasSameVenueOverlap) {
      return "您在该场馆同一时段已有其他活跃预约，不可同场馆重叠";
    }
    if (q.activeCount + 1 > q.maxActiveReservations) {
      return `已达到本场馆最大同时预约单数上限（${q.maxActiveReservations} 单）`;
    }
    if (q.used + selectedCost > q.limit) {
      const unit = q.mode === "WEIGHTED_QUOTA" ? "点" : "分钟";
      return `超出本周期配额上限（已用 ${q.used}${unit} + 本次 ${selectedCost}${unit} > 上限 ${q.limit}${unit}）`;
    }
    return null;
  })();

  const handleSelectDate = (date: string) => {
    setSelectedDate(date);
    setSelectionRange(null);
    setSelectionHint(null);
    setConflictFeedback(null);
    setJoinedWaitlist(null);
    setSubmitError(null);
  };

  const handleClickSlot = (slot: ResourceSlotItemDto) => {
    if (!isInteractiveSlot(slot)) return;
    setSelectionHint(null);
    setConflictFeedback(null);
    setSubmitError(null);

    if (!selectionRange) {
      setSelectionRange([slot.slotIndex, slot.slotIndex]);
      if (isWaitlistableOccupiedSlot(slot)) {
        setSelectionHint("已进入候补框选模式：可继续点击相邻空闲或可候补槽位连选跨空槽候补区间。");
      }
      return;
    }

    const [anchorStart, anchorEnd] = selectionRange;
    if (anchorStart === slot.slotIndex && anchorEnd === slot.slotIndex) {
      setSelectionRange(null);
      return;
    }

    const nextStart = Math.min(anchorStart, slot.slotIndex);
    const nextEnd = Math.max(anchorStart, slot.slotIndex);

    for (let idx = nextStart; idx <= nextEnd; idx += 1) {
      const candidate = slotByIndex.get(idx);
      if (!candidate || !isInteractiveSlot(candidate)) {
        setSelectionRange([slot.slotIndex, slot.slotIndex]);
        setSelectionHint("仅支持选择连续时段，无法跨越已结束、停用或本人已约槽位，已改为选中该单槽。");
        return;
      }
    }

    setSelectionRange([nextStart, nextEnd]);
  };

  const handleSubmitJoinWaitlist = async (payload: {
    resourceId: string;
    bookingDate: string;
    startSlot: number;
    endSlot: number;
  }) => {
    if (!user) {
      onRequireLogin();
      return;
    }
    setSubmitError(null);
    setJoinedWaitlist(null);
    try {
      const res = await joinWaitlistMutation.mutateAsync(payload);
      setJoinedWaitlist(res.waitlist);
      setConflictFeedback(null);
      setSelectionRange(null);
      setSelectionHint(null);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "加入候补队列失败，请稍后重试");
    }
  };

  const handleSubmitBooking = async () => {
    if (!user) {
      onRequireLogin();
      return;
    }
    if (!gridData || selectedSlots.length === 0) return;

    const startSlot = selectedSlots[0].slotIndex;
    const endSlot = selectedSlots[selectedSlots.length - 1].slotIndex;
    const startLabel = selectedSlots[0].startLabel;
    const endLabel = selectedSlots[selectedSlots.length - 1].endLabel;

    if (isWaitlistMode) {
      await handleSubmitJoinWaitlist({
        resourceId: gridData.resource.id,
        bookingDate: gridData.bookingDate,
        startSlot,
        endSlot,
      });
      return;
    }

    setSubmitError(null);
    setConflictFeedback(null);
    setJoinedWaitlist(null);

    try {
      const result = await createMutation.mutateAsync({
        resourceId: gridData.resource.id,
        bookingDate: gridData.bookingDate,
        startSlot,
        endSlot,
      });
      setCreatedReservation(result.reservation);
      setCopiedCode(false);
      setSelectionRange(null);
      setSelectionHint(null);
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "SLOT_CONFLICT") {
        const details = error.details as { canWaitlist?: boolean } | undefined;
        setConflictFeedback({
          message: error.message,
          canWaitlist: Boolean(details?.canWaitlist),
          resourceId: gridData.resource.id,
          bookingDate: gridData.bookingDate,
          startSlot,
          endSlot,
          startLabel,
          endLabel,
        });
        setSelectionRange(null);
        return;
      }
      setSubmitError(error instanceof Error ? error.message : "提交锁座失败，请稍后重试");
    }
  };

  const handleCopyCheckinCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setCopiedCode(false);
    }
  };

  // 未选中资源空态
  if (!resourceId) {
    return (
      <Card className="border-dashed">
        <CardHeader className="pb-4">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-sm">
              <CalendarRange className="h-4 w-4 text-blue-600" />
              00:00 锚定单日时间网格选座矩阵
            </CardTitle>
            <Badge variant="secondary">待选资源</Badge>
          </div>
          <CardDescription>
            点击上方任一可用资源卡片，即可展开该资源的单日连续时间网格、实时配额计算与原子锁座面板。
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const quotaUnit = gridData?.effectivePolicy.quotaMode === "WEIGHTED_QUOTA" ? "点" : "分钟";

  return (
    <Card className="border-blue-200/80 shadow-xs">
      <CardHeader className="space-y-3 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <CalendarRange className="h-4 w-4 text-blue-600" />
                00:00 锚定单日时间网格选座矩阵
              </CardTitle>
              <Badge variant="default">
                {gridData?.resource.code ?? resourceFallback?.code} ·{" "}
                {gridData?.resource.name ?? resourceFallback?.name}
              </Badge>
            </div>
            <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                {(gridData?.resource.spaceBreadcrumb ?? resourceFallback?.spaceBreadcrumb ?? []).join(" / ")}
              </span>
              {gridData && (
                <>
                  <span>·</span>
                  <span>单槽 {gridData.effectivePolicy.slotDurationMinutes} 分钟</span>
                  <span>·</span>
                  <span>准入信用 ≥ {gridData.effectivePolicy.minScoreToBook} 分</span>
                  <span>·</span>
                  <span>
                    捡漏门限 ≥ {gridData.effectivePolicy.minPickupRemainingMinutes} 分钟
                  </span>
                </>
              )}
            </CardDescription>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
            刷新网格
          </Button>
        </div>

        {/* 日期快选条（严格锁定 [today, today + maxAdvanceDays]） */}
        {dateTabs.length > 0 && gridData && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {dateTabs.map((dateStr, idx) => {
              const weekday = WEEKDAY_LABELS[getShanghaiIsoWeekday(dateStr)];
              const shortLabel = dateStr.slice(5);
              const isSelected = dateStr === gridData.bookingDate;
              return (
                <button
                  key={dateStr}
                  type="button"
                  onClick={() => handleSelectDate(dateStr)}
                  className={cn(
                    "flex shrink-0 cursor-pointer flex-col items-center rounded-lg border px-3 py-1.5 text-xs transition-colors",
                    isSelected
                      ? "border-blue-600 bg-blue-600 text-white shadow-xs"
                      : "border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/50",
                  )}
                >
                  <span className="font-medium">
                    {idx === 0 ? "今天" : idx === 1 ? "明天" : weekday}
                  </span>
                  <span
                    className={cn(
                      "font-mono text-[11px]",
                      isSelected ? "text-blue-100" : "text-slate-500",
                    )}
                  >
                    {shortLabel}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </CardHeader>

      <CardContent className="space-y-4">
        {/* 锁座成功 6 位去混淆核销码卡片 */}
        {createdReservation && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 p-4 text-emerald-950">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <TicketCheck className="h-4 w-4 text-emerald-600" />
                  <span className="text-sm font-semibold">锁座成功！请凭核销码按时到场签到</span>
                  {createdReservation.isPickup && (
                    <Badge variant="warning">开场捡漏</Badge>
                  )}
                </div>
                <p className="text-xs text-emerald-800">
                  {createdReservation.venueName} · {createdReservation.resourceName}（
                  {createdReservation.resourceCode}） · {createdReservation.bookingDate}{" "}
                  {createdReservation.startLabel}–{createdReservation.endLabel} · 消耗{" "}
                  <strong>
                    {createdReservation.quotaCost}
                    {createdReservation.quotaMode === "WEIGHTED_QUOTA" ? " 点" : " 分钟"}
                  </strong>
                </p>
                <p className="text-xs text-emerald-700">
                  签到截止时间：
                  <strong className="font-mono">
                    {formatShanghaiDateTime(createdReservation.checkinDeadlineAt)}
                  </strong>
                  （逾期未签到将触发爽约释座）
                </p>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-white px-3 py-1.5 shadow-2xs">
                  <span className="text-[11px] text-slate-500">核销码</span>
                  <span className="font-mono text-lg font-bold tracking-widest text-emerald-700">
                    {createdReservation.checkinCode}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCheckinCode(createdReservation.checkinCode)}
                    className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    title="复制核销码"
                  >
                    {copiedCode ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setCreatedReservation(null)}
                  className="cursor-pointer rounded p-1 text-emerald-700 hover:bg-emerald-100"
                  aria-label="关闭成功提示"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 候补入队成功提示卡片 */}
        {joinedWaitlist && (
          <div className="rounded-xl border border-amber-300 bg-amber-50/90 p-4 text-amber-950">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Hourglass className="h-4 w-4 text-amber-600" />
                  <span className="text-sm font-semibold">
                    已加入候补队列（当前第 {joinedWaitlist.queuePosition ?? 1} 位）
                  </span>
                  <Badge variant="warning">10 分钟预锁递补</Badge>
                </div>
                <p className="text-xs text-amber-800">
                  {joinedWaitlist.venueName} · {joinedWaitlist.resourceName} ·{" "}
                  {joinedWaitlist.bookingDate} {joinedWaitlist.startLabel}–{joinedWaitlist.endLabel}
                  ；若他人退订、提前签退或逾期爽约释放空槽，系统将在同事务内为您自动创建 10 分钟预锁单。
                </p>
                <p className="text-xs text-amber-700">
                  候补有效截止：
                  <strong className="font-mono">
                    {formatShanghaiDateTime(joinedWaitlist.expiresAt)}
                  </strong>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Link href="/reservations">
                  <Button size="sm" variant="outline">
                    查看候补与预锁
                  </Button>
                </Link>
                <button
                  type="button"
                  onClick={() => setJoinedWaitlist(null)}
                  className="cursor-pointer rounded p-1 text-amber-700 hover:bg-amber-100"
                  aria-label="关闭候补提示"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 409 SLOT_CONFLICT 撞单与候补引导卡片 */}
        {conflictFeedback && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  <span className="text-sm font-semibold">
                    时段刚被抢先锁定（409 并发冲突）
                  </span>
                </div>
                <p className="text-xs text-amber-800">
                  {conflictFeedback.bookingDate} {conflictFeedback.startLabel}–
                  {conflictFeedback.endLabel} 已更新为最新占用态。
                  {conflictFeedback.canWaitlist
                    ? "该时段距开场仍满足候补安全窗口，可立即加入候补队列，等待退订或提前签退后自动 10 分钟预锁递补。"
                    : "该时段已过候补截止线，建议直接改选下方其他空闲或可捡漏时段。"}
                </p>
                {conflictFeedback.canWaitlist && (
                  <div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={joinWaitlistMutation.isPending}
                      onClick={() =>
                        void handleSubmitJoinWaitlist({
                          resourceId: conflictFeedback.resourceId,
                          bookingDate: conflictFeedback.bookingDate,
                          startSlot: conflictFeedback.startSlot,
                          endSlot: conflictFeedback.endSlot,
                        })
                      }
                    >
                      {joinWaitlistMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Hourglass className="h-3.5 w-3.5" />
                      )}
                      一键加入候补队列
                    </Button>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setConflictFeedback(null)}
                className="cursor-pointer rounded p-1 text-amber-700 hover:bg-amber-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* 普通业务错误提示 */}
        {submitError && (
          <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{submitError}</span>
          </div>
        )}

        {/* 网格加载/报错态 */}
        {isLoading ? (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div
                key={idx}
                className="h-16 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
              />
            ))}
          </div>
        ) : gridError ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
            读取时间网格失败：{gridError instanceof Error ? gridError.message : "未知错误"}
          </div>
        ) : gridData ? (
          <>
            {/* 不可用停用横幅 */}
            {!gridData.resource.isEffectiveAvailable && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                <Ban className="h-4 w-4 shrink-0" />
                <span>该资源或所属空间区域当前处于暂停开放状态，暂不可选座预约。</span>
              </div>
            )}

            {/* 状态图例 */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs border border-emerald-300 bg-emerald-50" />
                空闲可约
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs border border-dashed border-amber-400 bg-amber-50" />
                开场可捡漏
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs border border-blue-600 bg-blue-600" />
                已选中
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs border border-amber-500 bg-amber-500" />
                候补选中
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs border border-indigo-200 bg-indigo-50" />
                我的预约
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs border border-slate-200 bg-slate-100" />
                已被占用（点选可候补） / 已结束
              </span>
            </div>

            {/* 单日 00:00 槽位网格 */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
              {slots.map((slot) => {
                const interactive = isInteractiveSlot(slot);
                const waitlistable = isWaitlistableOccupiedSlot(slot);
                const isSelected =
                  selectionRange !== null &&
                  slot.slotIndex >= selectionRange[0] &&
                  slot.slotIndex <= selectionRange[1] &&
                  interactive;
                const isStart = isSelected && selectionRange[0] === slot.slotIndex;
                const isEnd = isSelected && selectionRange[1] === slot.slotIndex;

                return (
                  <button
                    key={slot.slotIndex}
                    type="button"
                    disabled={!interactive}
                    onClick={() => handleClickSlot(slot)}
                    className={cn(
                      "relative flex flex-col justify-between rounded-xl border p-2.5 text-left transition-all",
                      isSelected &&
                        !isWaitlistMode &&
                        "cursor-pointer border-blue-600 bg-blue-600 text-white shadow-xs ring-2 ring-blue-100",
                      isSelected &&
                        isWaitlistMode &&
                        "cursor-pointer border-amber-500 bg-amber-500 text-white shadow-xs ring-2 ring-amber-100",
                      !isSelected &&
                        slot.status === "AVAILABLE" &&
                        "cursor-pointer border-emerald-200 bg-emerald-50/50 text-slate-900 hover:border-blue-400 hover:bg-blue-50/50",
                      !isSelected &&
                        slot.status === "PICKUP" &&
                        "cursor-pointer border-dashed border-amber-400 bg-amber-50/80 text-amber-950 hover:border-amber-500",
                      !isSelected &&
                        slot.status === "OCCUPIED" &&
                        slot.occupiedBySelf &&
                        "cursor-not-allowed border-indigo-200 bg-indigo-50/80 text-indigo-900",
                      !isSelected &&
                        waitlistable &&
                        "cursor-pointer border-amber-200/80 bg-slate-100/90 text-slate-600 hover:border-amber-400 hover:bg-amber-50/60",
                      !isSelected &&
                        slot.status === "OCCUPIED" &&
                        !slot.occupiedBySelf &&
                        !waitlistable &&
                        "cursor-not-allowed border-slate-200 bg-slate-100/90 text-slate-400",
                      !isSelected &&
                        (slot.status === "PAST" || slot.status === "UNAVAILABLE") &&
                        "cursor-not-allowed border-slate-200/70 bg-slate-50 text-slate-400 opacity-65",
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-xs font-semibold">
                        {slot.startLabel}–{slot.endLabel}
                      </span>
                      {isSelected ? (
                        <span className="rounded bg-white/20 px-1 text-[10px] font-semibold">
                          {isWaitlistMode
                            ? isStart && isEnd
                              ? "候补"
                              : isStart
                                ? "候起"
                                : isEnd
                                  ? "候止"
                                  : "候连"
                            : isStart && isEnd
                              ? "已选"
                              : isStart
                                ? "起"
                                : isEnd
                                  ? "止"
                                  : "连"}
                        </span>
                      ) : slot.status === "PICKUP" ? (
                        <span className="inline-flex items-center gap-0.5 rounded bg-amber-200/80 px-1 py-0.5 text-[10px] font-semibold text-amber-900">
                          <Flame className="h-2.5 w-2.5" />
                          捡漏
                        </span>
                      ) : slot.status === "OCCUPIED" ? (
                        <span className="text-[10px] font-medium">
                          {slot.occupiedBySelf ? "我的" : "已占"}
                        </span>
                      ) : slot.status === "PAST" ? (
                        <span className="text-[10px]">已过</span>
                      ) : slot.status === "UNAVAILABLE" ? (
                        <span className="text-[10px]">停用</span>
                      ) : null}
                    </div>

                    <div
                      className={cn(
                        "mt-1.5 flex items-center justify-between text-[11px]",
                        isSelected
                          ? isWaitlistMode
                            ? "text-amber-50"
                            : "text-blue-100"
                          : "text-slate-500",
                      )}
                    >
                      <span>
                        #{slot.slotIndex} · {slot.cost} {quotaUnit}
                      </span>
                      {!isSelected && waitlistable && (
                        <span className="font-medium text-amber-600">点选候补</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {selectionHint && (
              <p className="flex items-center gap-1.5 text-xs text-amber-700">
                <Info className="h-3.5 w-3.5 shrink-0" />
                {selectionHint}
              </p>
            )}

            {/* 实时配额消耗预览与提交栏 */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div className="space-y-1.5 text-xs">
                  {selectedSlots.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {isWaitlistMode ? "候补区间" : "已选"} {gridData.bookingDate}{" "}
                        {selectedSlots[0].startLabel}–
                        {selectedSlots[selectedSlots.length - 1].endLabel}（{selectedSlots.length}{" "}
                        槽）
                      </span>
                      <Badge variant={isWaitlistMode ? "warning" : "default"}>
                        <Sparkles className="h-3 w-3" />
                        {isWaitlistMode ? "递补预计消耗" : "本次消耗"} {selectedCost} {quotaUnit}
                      </Badge>
                      {isWaitlistMode && (
                        <Badge variant="outline">支持跨相邻空槽匹配 · 10 分钟预锁</Badge>
                      )}
                      {hasPickupInSelection && (
                        <Badge variant="warning">
                          <Flame className="h-3 w-3" />
                          含开场捡漏
                        </Badge>
                      )}
                    </div>
                  ) : (
                    <p className="text-slate-600">
                      点击空闲或捡漏槽位可连续框选锁座；点击他人已占用且标注「点选候补」的槽位可发起候补排队（支持跨相邻空槽连选）。
                    </p>
                  )}

                  {gridData.quotaSummary ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
                      <span className="inline-flex items-center gap-1">
                        <Clock3 className="h-3.5 w-3.5 text-slate-400" />
                        周期（{gridData.quotaSummary.periodLabel}）：已用{" "}
                        <strong className="text-slate-900">
                          {gridData.quotaSummary.used}
                        </strong>{" "}
                        / {gridData.quotaSummary.limit} {quotaUnit}
                        {selectedSlots.length > 0 && (
                          <span className="text-blue-700">
                            （锁座后 {gridData.quotaSummary.used + selectedCost} /{" "}
                            {gridData.quotaSummary.limit} {quotaUnit}）
                          </span>
                        )}
                      </span>
                      <span>
                        活跃单：
                        <strong className="text-slate-900">
                          {gridData.quotaSummary.activeCount}
                        </strong>{" "}
                        / {gridData.quotaSummary.maxActiveReservations}
                      </span>
                      <span>
                        信用分：
                        <strong className="text-slate-900">
                          {gridData.quotaSummary.creditScore}
                        </strong>
                      </span>
                    </div>
                  ) : (
                    <p className="text-slate-500">
                      登录后可实时查看您的本周期剩余配额、活跃单上限并一键锁座。
                    </p>
                  )}

                  {precheckBlocker && (
                    <p className="flex items-center gap-1.5 font-medium text-rose-600">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                      {precheckBlocker}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {selectedSlots.length > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setSelectionRange(null);
                        setSelectionHint(null);
                      }}
                    >
                      清空选择
                    </Button>
                  )}

                  {!user ? (
                    <Button type="button" onClick={onRequireLogin}>
                      {isWaitlistMode ? "登录后加入候补" : "登录后锁座"}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      disabled={
                        selectedSlots.length === 0 ||
                        Boolean(precheckBlocker) ||
                        createMutation.isPending ||
                        joinWaitlistMutation.isPending ||
                        !gridData.resource.isEffectiveAvailable
                      }
                      onClick={() => void handleSubmitBooking()}
                    >
                      {createMutation.isPending || joinWaitlistMutation.isPending ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {isWaitlistMode ? "加入候补中..." : "原子锁座中..."}
                        </>
                      ) : isWaitlistMode ? (
                        <>
                          <Hourglass className="h-4 w-4" />
                          加入候补队列
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="h-4 w-4" />
                          立即锁座
                        </>
                      )}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
