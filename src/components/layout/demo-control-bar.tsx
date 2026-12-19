"use client";

import {
  CheckCircle2,
  Clock3,
  FastForward,
  KeyRound,
  Loader2,
  Lock,
  RotateCcw,
  ShieldAlert,
  Unlock,
} from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  useAdvanceDemoClock,
  useDemoClockStatus,
  useResetDemoEnvironment,
} from "@/hooks/useDemoControl";
import {
  formatClockOffsetLabel,
  summarizeSweepResult,
} from "@/lib/analyticsHelpers";
import { DEMO_MAX_ADVANCE_MINUTES } from "@/lib/contracts";
import { cn } from "@/lib/utils";

const SESSION_PIN_KEY = "fairslot_demo_pin";

const QUICK_ADVANCE_PRESETS: ReadonlyArray<{ label: string; minutes: number }> = [
  { label: "+15m", minutes: 15 },
  { label: "+30m", minutes: 30 },
  { label: "+1h", minutes: 60 },
  { label: "+1天", minutes: 1440 },
  { label: "+7天", minutes: 10080 },
];

const pinListeners = new Set<() => void>();

function subscribePinStore(listener: () => void): () => void {
  pinListeners.add(listener);
  return () => {
    pinListeners.delete(listener);
  };
}

function getPinSnapshot(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.sessionStorage.getItem(SESSION_PIN_KEY) ?? "";
  } catch {
    return "";
  }
}

function getServerPinSnapshot(): string {
  return "";
}

function writeSessionPin(value: string): void {
  if (typeof window !== "undefined") {
    try {
      if (value) {
        window.sessionStorage.setItem(SESSION_PIN_KEY, value);
      } else {
        window.sessionStorage.removeItem(SESSION_PIN_KEY);
      }
    } catch {
      // 忽略无痕模式存储限制
    }
  }
  pinListeners.forEach((listener) => listener());
}

interface DemoControlBarProps {
  expanded: boolean;
}

export function DemoControlBar({ expanded }: DemoControlBarProps) {
  const savedPin = useSyncExternalStore(
    subscribePinStore,
    getPinSnapshot,
    getServerPinSnapshot,
  );
  const [pinInput, setPinInput] = useState("");
  const [showPinForm, setShowPinForm] = useState(false);
  const [customMinutes, setCustomMinutes] = useState("20");
  const [confirmReset, setConfirmReset] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const { data: clockData, isLoading: clockLoading } = useDemoClockStatus(expanded);
  const advanceClock = useAdvanceDemoClock();
  const resetDemo = useResetDemoEnvironment();

  const isUnlocked = savedPin.trim().length > 0;
  const isBusy = advanceClock.isPending || resetDemo.isPending;

  const handleSavePin = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    if (!cleaned) {
      setFeedback({ type: "error", text: "请输入有效的 DEMO_PIN 口令。" });
      return;
    }
    writeSessionPin(cleaned);
    setPinInput("");
    setShowPinForm(false);
    setFeedback(null);
  };

  const handleLockPin = () => {
    writeSessionPin("");
    setPinInput("");
    setShowPinForm(false);
    setConfirmReset(false);
    setFeedback(null);
  };

  const handleAdvance = async (minutes: number) => {
    if (!isUnlocked) {
      setShowPinForm(true);
      setFeedback({ type: "error", text: "请先输入 DEMO_PIN 解锁高危虚拟时钟控制。" });
      return;
    }
    if (
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > DEMO_MAX_ADVANCE_MINUTES
    ) {
      setFeedback({
        type: "error",
        text: `快进分钟数必须为 1 至 ${DEMO_MAX_ADVANCE_MINUTES} 的正整数（仅允许单调正向推进）。`,
      });
      return;
    }

    setFeedback(null);
    setConfirmReset(false);
    try {
      const res = await advanceClock.mutateAsync({
        deltaMinutes: minutes,
        runSweep: true,
        demoPin: savedPin,
      });
      setFeedback({
        type: "success",
        text: `虚拟时钟已推进 +${minutes} 分钟 → ${res.shanghaiDate} ${res.shanghaiTime}（清扫：${summarizeSweepResult(res.sweepSummary)}）`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "虚拟时钟快进失败",
      });
    }
  };

  const handleReset = async () => {
    if (!isUnlocked) {
      setShowPinForm(true);
      setFeedback({ type: "error", text: "请先输入 DEMO_PIN 解锁一键重置。" });
      return;
    }
    setFeedback(null);
    try {
      const res = await resetDemo.mutateAsync({ demoPin: savedPin });
      setConfirmReset(false);
      setFeedback({
        type: "success",
        text: `演示环境已重置并归零时钟偏移 → ${res.shanghaiDate} ${res.shanghaiTime}（恢复 ${res.seeded.venues} 场馆 / ${res.seeded.resources} 资源 / ${res.seeded.users} 预设账号满分态）`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "一键重置失败",
      });
    }
  };

  return (
    <div className="space-y-2.5 border-t border-amber-200/70 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* 当前虚拟时钟状态 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 font-medium text-amber-950">
            <Clock3 className="h-3.5 w-3.5 text-amber-700" />
            系统时钟（上海）：
          </span>
          {clockLoading || !clockData ? (
            <Badge variant="outline">读取时钟中...</Badge>
          ) : (
            <>
              <Badge variant="outline" className="bg-white font-mono text-slate-800">
                {clockData.shanghaiDate} {clockData.shanghaiTime}
              </Badge>
              <Badge variant={clockData.offsetMinutes > 0 ? "warning" : "success"}>
                {formatClockOffsetLabel(clockData.offsetMinutes)}
              </Badge>
            </>
          )}
        </div>

        {/* DEMO_PIN 锁状态与快捷控制 */}
        <div className="flex flex-wrap items-center gap-1.5">
          {!isUnlocked ? (
            showPinForm ? (
              <form onSubmit={handleSavePin} className="flex flex-wrap items-center gap-1.5">
                <Input
                  type="password"
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="输入 DEMO_PIN"
                  aria-label="输入 DEMO_PIN"
                  className="h-7 w-32 bg-white text-xs"
                  autoComplete="off"
                />
                <Button type="submit" size="sm" className="h-7 px-2.5 text-xs">
                  <Unlock className="h-3 w-3" />
                  解锁
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setShowPinForm(false);
                    setPinInput("");
                  }}
                >
                  取消
                </Button>
              </form>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="h-7 border-amber-300 bg-white px-2.5 text-xs text-amber-900 hover:bg-amber-100"
                onClick={() => setShowPinForm(true)}
              >
                <KeyRound className="h-3 w-3" />
                输入 DEMO_PIN 解锁时钟快进与一键重置
              </Button>
            )
          ) : (
            <>
              <Badge variant="success" className="gap-1">
                <Unlock className="h-3 w-3" />
                PIN 已解锁
              </Badge>
              {QUICK_ADVANCE_PRESETS.map((preset) => (
                <Button
                  key={preset.minutes}
                  size="sm"
                  variant="outline"
                  disabled={isBusy}
                  onClick={() => void handleAdvance(preset.minutes)}
                  className="h-7 bg-white px-2 text-xs"
                >
                  <FastForward className="h-3 w-3 text-blue-600" />
                  {preset.label}
                </Button>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAdvance(Number(customMinutes));
                }}
                className="inline-flex items-center gap-1"
              >
                <Input
                  type="number"
                  min={1}
                  max={DEMO_MAX_ADVANCE_MINUTES}
                  value={customMinutes}
                  onChange={(e) => setCustomMinutes(e.target.value)}
                  aria-label="自定义快进分钟数"
                  className="h-7 w-18 bg-white px-2 font-mono text-xs"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={isBusy}
                  className="h-7 bg-white px-2 text-xs"
                >
                  {advanceClock.isPending ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    "快进(分)"
                  )}
                </Button>
              </form>
              <Button
                size="sm"
                variant="destructive"
                disabled={isBusy}
                onClick={() => setConfirmReset((prev) => !prev)}
                className="h-7 px-2.5 text-xs"
              >
                <RotateCcw className="h-3 w-3" />
                一键重置
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={isBusy}
                onClick={handleLockPin}
                className="h-7 px-2 text-xs text-amber-900"
                title="清空当前会话中的 DEMO_PIN"
              >
                <Lock className="h-3 w-3" />
                锁定
              </Button>
            </>
          )}
        </div>
      </div>

      {/* 一键重置二次确认条 */}
      {confirmReset && isUnlocked && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
          <span>
            <strong>高危确认：</strong>将清空所有临时预约、候补、信用流水与非预设场馆，恢复 3 个预设账号为
            100 分并将虚拟时钟偏移归零。
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="destructive"
              disabled={resetDemo.isPending}
              onClick={() => void handleReset()}
              className="h-7 px-2.5 text-xs"
            >
              {resetDemo.isPending ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  重置中...
                </>
              ) : (
                "确认执行重置"
              )}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={resetDemo.isPending}
              onClick={() => setConfirmReset(false)}
              className="h-7 px-2 text-xs"
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {/* 操作反馈消息 */}
      {feedback && (
        <div
          className={cn(
            "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs",
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800",
          )}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
          ) : (
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-600" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}
    </div>
  );
}
