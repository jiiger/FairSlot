import { describe, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import {
  ALLOWED_RESERVATION_TRANSITIONS,
  assertValidTransition,
  canTransitionReservation,
  evaluateCheckIn,
  evaluateConfirmHolding,
  evaluateEarlyCheckout,
  evaluateResumeFromTempLeave,
  evaluateTempLeave,
  evaluateTempLeaveTimeout,
  isTerminalReservationStatus,
  TERMINAL_RESERVATION_STATUSES,
} from "@/domain/state-machine/reservationStateMachine";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import { ReservationStatusSchema, type ReservationStatus } from "@/lib/contracts";

function expectDomainError(fn: () => unknown, code: DomainError["code"]): DomainError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe(code);
    return error as DomainError;
  }
  throw new Error(`Expected DomainError(${code}) but no error was thrown`);
}

describe("ReservationStateMachine 白盒测试", () => {
  const allStatuses = ReservationStatusSchema.options;

  describe("8×8 状态合法/非法迁移矩阵（BR-FSM-01）", () => {
    it("验证全部 64 条有向边：11 条合法迁移放行，53 条非法迁移拦截 STATE_TRANSITION_INVALID", () => {
      let allowedCount = 0;

      for (const from of allStatuses) {
        for (const to of allStatuses) {
          const expected = ALLOWED_RESERVATION_TRANSITIONS[from].includes(to);
          expect(canTransitionReservation(from, to)).toBe(expected);
          if (expected) {
            allowedCount += 1;
            expect(() => assertValidTransition(from, to)).not.toThrow();
          } else {
            expectDomainError(() => assertValidTransition(from, to), "STATE_TRANSITION_INVALID");
          }
        }
      }

      expect(allowedCount).toBe(11);
    });

    it("准确识别 4 个终态与 4 个非终态", () => {
      for (const status of allStatuses) {
        const expectedTerminal = (TERMINAL_RESERVATION_STATUSES as readonly string[]).includes(
          status,
        );
        expect(isTerminalReservationStatus(status)).toBe(expectedTerminal);
      }
    });
  });

  describe("evaluateConfirmHolding（BR-FSM-02 候补预锁确认与签到截止刷新）", () => {
    const startAt = shanghaiDateMinuteToUtcDate("2026-12-16", 840); // 14:00
    const endAt = shanghaiDateMinuteToUtcDate("2026-12-16", 900); // 15:00
    const holdExpiresAt = shanghaiDateMinuteToUtcDate("2026-12-16", 830); // 13:50

    it("在 holdExpiresAt 当刻或之前确认成功，并按 min(endAt, max(startAt, now)+grace) 刷新截止线", () => {
      const ok = evaluateConfirmHolding({
        status: "HOLDING",
        startAt,
        endAt,
        holdExpiresAt,
        checkinGraceMinutes: 15,
        now: holdExpiresAt,
      });
      expect(ok.nextStatus).toBe("CONFIRMED");
      expect(ok.checkinDeadlineAt.getTime()).toBe(
        shanghaiDateMinuteToUtcDate("2026-12-16", 855).getTime(), // 14:15
      );
    });

    it("缺失 holdExpiresAt、超时 1ms 或非 HOLDING 状态一律抛出 STATE_TRANSITION_INVALID", () => {
      expectDomainError(
        () =>
          evaluateConfirmHolding({
            status: "HOLDING",
            startAt,
            endAt,
            holdExpiresAt: null,
            checkinGraceMinutes: 15,
            now: holdExpiresAt,
          }),
        "STATE_TRANSITION_INVALID",
      );

      expectDomainError(
        () =>
          evaluateConfirmHolding({
            status: "HOLDING",
            startAt,
            endAt,
            holdExpiresAt,
            checkinGraceMinutes: 15,
            now: new Date(holdExpiresAt.getTime() + 1),
          }),
        "STATE_TRANSITION_INVALID",
      );

      expectDomainError(
        () =>
          evaluateConfirmHolding({
            status: "CONFIRMED",
            startAt,
            endAt,
            holdExpiresAt,
            checkinGraceMinutes: 15,
            now: holdExpiresAt,
          }),
        "STATE_TRANSITION_INVALID",
      );
    });
  });

  describe("evaluateCheckIn（BR-FSM-02 签到窗口双侧边界）", () => {
    const startAt = shanghaiDateMinuteToUtcDate("2026-12-16", 840); // 14:00
    const checkinDeadlineAt = shanghaiDateMinuteToUtcDate("2026-12-16", 855); // 14:15

    it("提前 15m 临界允许、早 1ms 拦截 POLICY_VIOLATION；卡点 deadline 允许、晚 1ms 拦截 STATE_TRANSITION_INVALID", () => {
      const earliest = shanghaiDateMinuteToUtcDate("2026-12-16", 825); // 13:45

      expectDomainError(
        () =>
          evaluateCheckIn({
            status: "CONFIRMED",
            startAt,
            checkinDeadlineAt,
            checkinEarlyMinutes: 15,
            now: new Date(earliest.getTime() - 1),
          }),
        "POLICY_VIOLATION",
      );

      const okEarly = evaluateCheckIn({
        status: "CONFIRMED",
        startAt,
        checkinDeadlineAt,
        checkinEarlyMinutes: 15,
        now: earliest,
      });
      expect(okEarly.nextStatus).toBe("CHECKED_IN");
      expect(okEarly.checkedInAt.getTime()).toBe(earliest.getTime());

      const okDeadline = evaluateCheckIn({
        status: "CONFIRMED",
        startAt,
        checkinDeadlineAt,
        checkinEarlyMinutes: 15,
        now: checkinDeadlineAt,
      });
      expect(okDeadline.nextStatus).toBe("CHECKED_IN");

      expectDomainError(
        () =>
          evaluateCheckIn({
            status: "CONFIRMED",
            startAt,
            checkinDeadlineAt,
            checkinEarlyMinutes: 15,
            now: new Date(checkinDeadlineAt.getTime() + 1),
          }),
        "STATE_TRANSITION_INVALID",
      );
    });
  });

  describe("evaluateTempLeave / evaluateResumeFromTempLeave / evaluateTempLeaveTimeout（BR-FSM-03）", () => {
    const endAt = shanghaiDateMinuteToUtcDate("2026-12-16", 960); // 16:00

    it("暂离开关关闭、次数超限或已到 endAt 时拦截；临结束发起暂离截止时间截断至 endAt", () => {
      const nowMid = shanghaiDateMinuteToUtcDate("2026-12-16", 870); // 14:30
      const nowLate = shanghaiDateMinuteToUtcDate("2026-12-16", 945); // 15:45

      expectDomainError(
        () =>
          evaluateTempLeave({
            status: "CHECKED_IN",
            endAt,
            tempLeaveCount: 0,
            allowTempLeave: false,
            maxTempLeaveCount: 2,
            tempLeaveMaxMinutes: 30,
            now: nowMid,
          }),
        "POLICY_VIOLATION",
      );

      expectDomainError(
        () =>
          evaluateTempLeave({
            status: "CHECKED_IN",
            endAt,
            tempLeaveCount: 2,
            allowTempLeave: true,
            maxTempLeaveCount: 2,
            tempLeaveMaxMinutes: 30,
            now: nowMid,
          }),
        "POLICY_VIOLATION",
      );

      expectDomainError(
        () =>
          evaluateTempLeave({
            status: "CHECKED_IN",
            endAt,
            tempLeaveCount: 0,
            allowTempLeave: true,
            maxTempLeaveCount: 2,
            tempLeaveMaxMinutes: 30,
            now: endAt,
          }),
        "STATE_TRANSITION_INVALID",
      );

      // 中途暂离：14:30 + 30m = 15:00
      const midLeave = evaluateTempLeave({
        status: "CHECKED_IN",
        endAt,
        tempLeaveCount: 0,
        allowTempLeave: true,
        maxTempLeaveCount: 2,
        tempLeaveMaxMinutes: 30,
        now: nowMid,
      });
      expect(midLeave.nextTempLeaveCount).toBe(1);
      expect(midLeave.tempLeaveUntil.getTime()).toBe(
        shanghaiDateMinuteToUtcDate("2026-12-16", 900).getTime(),
      );

      // 临结束暂离：15:45 + 30m 截断至 16:00（endAt）
      const clampedLeave = evaluateTempLeave({
        status: "CHECKED_IN",
        endAt,
        tempLeaveCount: 1,
        allowTempLeave: true,
        maxTempLeaveCount: 2,
        tempLeaveMaxMinutes: 30,
        now: nowLate,
      });
      expect(clampedLeave.nextTempLeaveCount).toBe(2);
      expect(clampedLeave.tempLeaveUntil.getTime()).toBe(endAt.getTime());
    });

    it("暂离恢复签到：未超 tempLeaveUntil 且未到 endAt 放行；缺字段/超时/触达 endAt 拦截", () => {
      const midUntil = shanghaiDateMinuteToUtcDate("2026-12-16", 900); // 15:00

      const resumed = evaluateResumeFromTempLeave({
        status: "TEMP_LEAVE",
        endAt,
        tempLeaveUntil: midUntil,
        now: midUntil,
      });
      expect(resumed).toEqual({ nextStatus: "CHECKED_IN", tempLeaveUntil: null });

      expectDomainError(
        () =>
          evaluateResumeFromTempLeave({
            status: "TEMP_LEAVE",
            endAt,
            tempLeaveUntil: null,
            now: midUntil,
          }),
        "STATE_TRANSITION_INVALID",
      );

      expectDomainError(
        () =>
          evaluateResumeFromTempLeave({
            status: "TEMP_LEAVE",
            endAt,
            tempLeaveUntil: midUntil,
            now: new Date(midUntil.getTime() + 1),
          }),
        "STATE_TRANSITION_INVALID",
      );

      // 即使 tempLeaveUntil === endAt，在 now === endAt 时不可恢复签到
      expectDomainError(
        () =>
          evaluateResumeFromTempLeave({
            status: "TEMP_LEAVE",
            endAt,
            tempLeaveUntil: endAt,
            now: endAt,
          }),
        "STATE_TRANSITION_INVALID",
      );
    });

    it("AC-BOOK-07: 暂离到期结算——触达 endAt 自然转 COMPLETED 免扣分，中途超时转 NO_SHOW 触发扣分", () => {
      const midUntil = shanghaiDateMinuteToUtcDate("2026-12-16", 900); // 15:00

      // 触达 endAt 自然完工
      const naturalComplete = evaluateTempLeaveTimeout({
        status: "TEMP_LEAVE",
        endAt,
        tempLeaveUntil: endAt,
        now: endAt,
      });
      expect(naturalComplete.nextStatus).toBe("COMPLETED");
      expect(naturalComplete.completedAt?.getTime()).toBe(endAt.getTime());
      expect(naturalComplete.isPenaltyTriggered).toBe(false);

      // 中途暂离超时转 NO_SHOW
      const midNoShow = evaluateTempLeaveTimeout({
        status: "TEMP_LEAVE",
        endAt,
        tempLeaveUntil: midUntil,
        now: shanghaiDateMinuteToUtcDate("2026-12-16", 901),
      });
      expect(midNoShow).toEqual({
        nextStatus: "NO_SHOW",
        completedAt: null,
        isPenaltyTriggered: true,
      });

      // 非法状态、缺字段、未到期结算拦截
      expectDomainError(
        () =>
          evaluateTempLeaveTimeout({
            status: "CHECKED_IN" as ReservationStatus,
            endAt,
            tempLeaveUntil: midUntil,
            now: midUntil,
          }),
        "STATE_TRANSITION_INVALID",
      );
      expectDomainError(
        () =>
          evaluateTempLeaveTimeout({
            status: "TEMP_LEAVE",
            endAt,
            tempLeaveUntil: null,
            now: midUntil,
          }),
        "STATE_TRANSITION_INVALID",
      );
      expectDomainError(
        () =>
          evaluateTempLeaveTimeout({
            status: "TEMP_LEAVE",
            endAt,
            tempLeaveUntil: midUntil,
            now: new Date(midUntil.getTime() - 1),
          }),
        "POLICY_VIOLATION",
      );
    });
  });

  describe("evaluateEarlyCheckout（BR-FSM-04 / AC-BOOK-08 主动提前签退与未开始槽位释放）", () => {
    const endAt = shanghaiDateMinuteToUtcDate("2026-12-16", 960); // 16:00

    it("14:40 主动提前签退（14:00-16:00 槽 28..31）仅释放未开始槽位 [30, 31]", () => {
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 880); // 14:40（位于槽 29: 14:30-15:00 中途）
      const result = evaluateEarlyCheckout({
        status: "CHECKED_IN",
        bookingDate: "2026-12-16",
        startSlot: 28,
        endSlot: 31,
        endAt,
        slotDurationMinutes: 30,
        now,
      });
      expect(result.nextStatus).toBe("COMPLETED");
      expect(result.isEarlyCheckout).toBe(true);
      expect(result.completedAt.getTime()).toBe(now.getTime());
      expect(result.releasedSlots).toEqual([30, 31]);
    });

    it("恰好卡在槽 29 开始点 14:30 签退时，槽 29 不释放（slotStartAt === now），仅释放 [30, 31]", () => {
      const nowAt1430 = shanghaiDateMinuteToUtcDate("2026-12-16", 870); // 14:30
      const result = evaluateEarlyCheckout({
        status: "CHECKED_IN",
        bookingDate: "2026-12-16",
        startSlot: 28,
        endSlot: 31,
        endAt,
        slotDurationMinutes: 30,
        now: nowAt1430,
      });
      expect(result.releasedSlots).toEqual([30, 31]);
    });

    it("已到达或超过 endAt 时自然完工，releasedSlots 为空且 completedAt 锚定 endAt", () => {
      const result = evaluateEarlyCheckout({
        status: "CHECKED_IN",
        bookingDate: "2026-12-16",
        startSlot: 28,
        endSlot: 31,
        endAt,
        slotDurationMinutes: 30,
        now: new Date(endAt.getTime() + 60_000),
      });
      expect(result.nextStatus).toBe("COMPLETED");
      expect(result.isEarlyCheckout).toBe(false);
      expect(result.completedAt.getTime()).toBe(endAt.getTime());
      expect(result.releasedSlots).toEqual([]);
    });
  });
});
