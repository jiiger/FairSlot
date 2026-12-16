import { DomainError } from "@/domain/errors";
import {
  assertValidDate,
  computeCheckinDeadline,
  MS_PER_MINUTE,
  slotIndexToRange,
  type SlotDurationMinutes,
} from "@/domain/time/shanghaiTime";
import type { ReservationStatus } from "@/lib/contracts";

/**
 * 预约订单 8 状态显式合法迁移矩阵（BR-FSM-01）
 */
export const ALLOWED_RESERVATION_TRANSITIONS: Readonly<
  Record<ReservationStatus, readonly ReservationStatus[]>
> = {
  HOLDING: ["CONFIRMED", "EXPIRED", "CANCELLED"],
  CONFIRMED: ["CHECKED_IN", "CANCELLED", "NO_SHOW"],
  CHECKED_IN: ["TEMP_LEAVE", "COMPLETED"],
  TEMP_LEAVE: ["CHECKED_IN", "COMPLETED", "NO_SHOW"],
  COMPLETED: [],
  CANCELLED: [],
  NO_SHOW: [],
  EXPIRED: [],
};

export const TERMINAL_RESERVATION_STATUSES = [
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
  "EXPIRED",
] as const satisfies readonly ReservationStatus[];

const TERMINAL_STATUS_SET = new Set<ReservationStatus>(TERMINAL_RESERVATION_STATUSES);

export function isTerminalReservationStatus(status: ReservationStatus): boolean {
  return TERMINAL_STATUS_SET.has(status);
}

export function canTransitionReservation(
  from: ReservationStatus,
  to: ReservationStatus,
): boolean {
  return ALLOWED_RESERVATION_TRANSITIONS[from].includes(to);
}

export function assertValidTransition(
  from: ReservationStatus,
  to: ReservationStatus,
): void {
  if (!canTransitionReservation(from, to)) {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      `不允许预约状态从 ${from} 迁移至 ${to}`,
      "status",
      { from, to },
    );
  }
}

export interface ConfirmHoldingInput {
  status: ReservationStatus;
  startAt: Date;
  endAt: Date;
  holdExpiresAt: Date | null;
  checkinGraceMinutes: number;
  now: Date;
}

export interface ConfirmHoldingResult {
  nextStatus: "CONFIRMED";
  checkinDeadlineAt: Date;
}

/**
 * 候补预锁确认（HOLDING -> CONFIRMED，刷新动态签到截止线，BR-FSM-02）
 */
export function evaluateConfirmHolding(input: ConfirmHoldingInput): ConfirmHoldingResult {
  assertValidTransition(input.status, "CONFIRMED");
  assertValidDate(input.now, "now");

  if (input.holdExpiresAt === null) {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      "预锁订单缺少 holdExpiresAt，无法确认",
      "holdExpiresAt",
    );
  }
  assertValidDate(input.holdExpiresAt, "holdExpiresAt");

  if (input.now.getTime() > input.holdExpiresAt.getTime()) {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      "候补预锁已过期，无法确认预约",
      "holdExpiresAt",
      { holdExpiresAt: input.holdExpiresAt.toISOString() },
    );
  }

  const checkinDeadlineAt = computeCheckinDeadline({
    startAt: input.startAt,
    endAt: input.endAt,
    confirmedOrCreatedAt: input.now,
    checkinGraceMinutes: input.checkinGraceMinutes,
  });

  return {
    nextStatus: "CONFIRMED",
    checkinDeadlineAt,
  };
}

export interface CheckInTransitionInput {
  status: ReservationStatus;
  startAt: Date;
  checkinDeadlineAt: Date;
  checkinEarlyMinutes: number;
  now: Date;
}

export interface CheckInTransitionResult {
  nextStatus: "CHECKED_IN";
  checkedInAt: Date;
}

/**
 * 核销签到窗口校验（CONFIRMED -> CHECKED_IN，BR-FSM-02）
 */
export function evaluateCheckIn(input: CheckInTransitionInput): CheckInTransitionResult {
  assertValidTransition(input.status, "CHECKED_IN");
  assertValidDate(input.startAt, "startAt");
  assertValidDate(input.checkinDeadlineAt, "checkinDeadlineAt");
  assertValidDate(input.now, "now");

  const earliestCheckInMs =
    input.startAt.getTime() - input.checkinEarlyMinutes * MS_PER_MINUTE;
  const nowMs = input.now.getTime();

  if (nowMs < earliestCheckInMs) {
    throw new DomainError(
      "POLICY_VIOLATION",
      `尚未到达可签到时间（最早提前 ${input.checkinEarlyMinutes} 分钟签到）`,
      "now",
      { earliestCheckInAt: new Date(earliestCheckInMs).toISOString() },
    );
  }

  if (nowMs > input.checkinDeadlineAt.getTime()) {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      "已超过签到截止时间，订单即将计为爽约",
      "checkinDeadlineAt",
      { checkinDeadlineAt: input.checkinDeadlineAt.toISOString() },
    );
  }

  return {
    nextStatus: "CHECKED_IN",
    checkedInAt: new Date(nowMs),
  };
}

export interface TempLeaveTransitionInput {
  status: ReservationStatus;
  endAt: Date;
  tempLeaveCount: number;
  allowTempLeave: boolean;
  maxTempLeaveCount: number;
  tempLeaveMaxMinutes: number;
  now: Date;
}

export interface TempLeaveTransitionResult {
  nextStatus: "TEMP_LEAVE";
  nextTempLeaveCount: number;
  tempLeaveUntil: Date;
}

/**
 * 限次暂离申请（CHECKED_IN -> TEMP_LEAVE，截止时间截断至 endAt，BR-FSM-03）
 */
export function evaluateTempLeave(input: TempLeaveTransitionInput): TempLeaveTransitionResult {
  assertValidTransition(input.status, "TEMP_LEAVE");
  assertValidDate(input.endAt, "endAt");
  assertValidDate(input.now, "now");

  if (!input.allowTempLeave) {
    throw new DomainError("POLICY_VIOLATION", "当前区域不支持暂离操作", "allowTempLeave");
  }

  if (input.tempLeaveCount >= input.maxTempLeaveCount) {
    throw new DomainError(
      "POLICY_VIOLATION",
      `暂离次数已达本单上限（最多 ${input.maxTempLeaveCount} 次）`,
      "tempLeaveCount",
      {
        tempLeaveCount: input.tempLeaveCount,
        maxTempLeaveCount: input.maxTempLeaveCount,
      },
    );
  }

  if (input.now.getTime() >= input.endAt.getTime()) {
    throw new DomainError("STATE_TRANSITION_INVALID", "预约时段已结束，无需发起暂离", "endAt");
  }

  const rawUntilMs = input.now.getTime() + input.tempLeaveMaxMinutes * MS_PER_MINUTE;
  const clampedUntilMs = Math.min(rawUntilMs, input.endAt.getTime());

  return {
    nextStatus: "TEMP_LEAVE",
    nextTempLeaveCount: input.tempLeaveCount + 1,
    tempLeaveUntil: new Date(clampedUntilMs),
  };
}

export interface ResumeTempLeaveInput {
  status: ReservationStatus;
  endAt: Date;
  tempLeaveUntil: Date | null;
  now: Date;
}

export interface ResumeTempLeaveResult {
  nextStatus: "CHECKED_IN";
  tempLeaveUntil: null;
}

/**
 * 暂离归来恢复签到（TEMP_LEAVE -> CHECKED_IN，BR-FSM-03）
 */
export function evaluateResumeFromTempLeave(
  input: ResumeTempLeaveInput,
): ResumeTempLeaveResult {
  assertValidTransition(input.status, "CHECKED_IN");
  assertValidDate(input.endAt, "endAt");
  assertValidDate(input.now, "now");

  if (input.tempLeaveUntil === null) {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      "暂离订单缺少 tempLeaveUntil，无法恢复签到",
      "tempLeaveUntil",
    );
  }
  assertValidDate(input.tempLeaveUntil, "tempLeaveUntil");

  const nowMs = input.now.getTime();
  if (nowMs > input.tempLeaveUntil.getTime() || nowMs >= input.endAt.getTime()) {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      "暂离已超时或预约时段已结束，无法恢复签到",
      "tempLeaveUntil",
    );
  }

  return {
    nextStatus: "CHECKED_IN",
    tempLeaveUntil: null,
  };
}

export interface TempLeaveTimeoutInput {
  status: ReservationStatus;
  endAt: Date;
  tempLeaveUntil: Date | null;
  now: Date;
}

export interface TempLeaveTimeoutResult {
  nextStatus: "COMPLETED" | "NO_SHOW";
  completedAt: Date | null;
  isPenaltyTriggered: boolean;
}

/**
 * 暂离到期结算：触达 endAt 自然转 COMPLETED（免误判爽约），中途超时转 NO_SHOW（BR-FSM-03）
 */
export function evaluateTempLeaveTimeout(
  input: TempLeaveTimeoutInput,
): TempLeaveTimeoutResult {
  if (input.status !== "TEMP_LEAVE") {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      `仅 TEMP_LEAVE 状态支持暂离到期结算，当前状态为 ${input.status}`,
      "status",
    );
  }
  assertValidDate(input.endAt, "endAt");
  assertValidDate(input.now, "now");

  if (input.tempLeaveUntil === null) {
    throw new DomainError(
      "STATE_TRANSITION_INVALID",
      "暂离订单缺少 tempLeaveUntil，无法结算",
      "tempLeaveUntil",
    );
  }
  assertValidDate(input.tempLeaveUntil, "tempLeaveUntil");

  if (input.now.getTime() < input.tempLeaveUntil.getTime()) {
    throw new DomainError("POLICY_VIOLATION", "尚未到达暂离截止时间，不可提前结算", "now");
  }

  if (input.tempLeaveUntil.getTime() >= input.endAt.getTime()) {
    return {
      nextStatus: "COMPLETED",
      completedAt: new Date(input.endAt.getTime()),
      isPenaltyTriggered: false,
    };
  }

  return {
    nextStatus: "NO_SHOW",
    completedAt: null,
    isPenaltyTriggered: true,
  };
}

export interface EarlyCheckoutInput {
  status: ReservationStatus;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  endAt: Date;
  slotDurationMinutes: SlotDurationMinutes;
  now: Date;
}

export interface EarlyCheckoutResult {
  nextStatus: "COMPLETED";
  completedAt: Date;
  releasedSlots: number[];
  isEarlyCheckout: boolean;
}

/**
 * 主动提前签退或自然到期完工（CHECKED_IN -> COMPLETED，仅释放 slotStartAt > now 的未开始槽位，BR-FSM-04）
 */
export function evaluateEarlyCheckout(input: EarlyCheckoutInput): EarlyCheckoutResult {
  assertValidTransition(input.status, "COMPLETED");
  assertValidDate(input.endAt, "endAt");
  assertValidDate(input.now, "now");

  const nowMs = input.now.getTime();
  const endMs = input.endAt.getTime();

  if (nowMs >= endMs) {
    return {
      nextStatus: "COMPLETED",
      completedAt: new Date(endMs),
      releasedSlots: [],
      isEarlyCheckout: false,
    };
  }

  const releasedSlots: number[] = [];
  for (let slot = input.startSlot; slot <= input.endSlot; slot += 1) {
    const slotRange = slotIndexToRange(input.bookingDate, slot, input.slotDurationMinutes);
    if (slotRange.startAt.getTime() > nowMs) {
      releasedSlots.push(slot);
    }
  }

  return {
    nextStatus: "COMPLETED",
    completedAt: new Date(nowMs),
    releasedSlots,
    isEarlyCheckout: true,
  };
}
