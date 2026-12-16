import { beforeEach, describe, expect, it, vi } from "vitest";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import type { ReservationStatus, VenuePolicy } from "@/lib/contracts";

const mockTx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  user: {
    update: vi.fn(),
  },
  venue: {
    findUnique: vi.fn(),
  },
  resource: {
    findUnique: vi.fn(),
  },
  spaceNode: {
    findMany: vi.fn(),
  },
  reservation: {
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    updateMany: vi.fn(),
  },
  slotOccupancy: {
    findMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  creditLedger: {
    create: vi.fn(),
    aggregate: vi.fn(),
    findMany: vi.fn(),
  },
  waitlistEntry: {
    updateMany: vi.fn(),
  },
}));

const mockPrisma = vi.hoisted(() => ({
  venue: mockTx.venue,
  reservation: mockTx.reservation,
  waitlistEntry: mockTx.waitlistEntry,
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  adminCheckInByCode,
  cancelReservation,
  earlyCheckoutReservation,
  getUserCreditLedger,
  listUserReservations,
  listVenueActiveReservations,
  requestTempLeave,
  resumeFromTempLeave,
  selfCheckInReservation,
} from "../checkInService";

const LIB_POLICY: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 30,
  openStartMinute: 480,
  openEndMinute: 1320,
  maxAdvanceDays: 7,
  minPickupRemainingMinutes: 15,
  quota: {
    mode: "DURATION_QUOTA",
    dailyMaxMinutes: 480,
    maxActiveReservations: 1,
  },
  fulfillment: {
    checkinEarlyMinutes: 15,
    checkinGraceMinutes: 15,
    allowTempLeave: true,
    tempLeaveMaxMinutes: 30,
    maxTempLeaveCount: 2,
    minRewardFulfillMinutes: 15,
    waitlistHoldMinutes: 10,
    waitlistCutoffMinutes: 30,
  },
  credit: {
    minScoreToBook: 60,
    completedReward: 2,
    cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
    noShowPenalty: 30,
    tempLeaveTimeoutPenalty: 20,
  },
};

function makeReservationRow(overrides?: Partial<{
  id: string;
  userId: string;
  venueId: string;
  status: ReservationStatus;
  startSlot: number;
  endSlot: number;
  startAt: Date;
  endAt: Date;
  checkinDeadlineAt: Date;
  checkinCode: string;
  tempLeaveCount: number;
  tempLeaveUntil: Date | null;
  checkedInAt: Date | null;
  quotaCost: number;
}>) {
  const bookingDate = "2026-12-16";
  return {
    id: overrides?.id ?? "res_1",
    userId: overrides?.userId ?? "user_demo_a",
    venueId: overrides?.venueId ?? "venue_lib",
    resourceId: "res_seat_1",
    bookingDate,
    startSlot: overrides?.startSlot ?? 28, // 14:00
    endSlot: overrides?.endSlot ?? 31, // 16:00
    startAt: overrides?.startAt ?? shanghaiDateMinuteToUtcDate(bookingDate, 840),
    endAt: overrides?.endAt ?? shanghaiDateMinuteToUtcDate(bookingDate, 960),
    checkinDeadlineAt:
      overrides?.checkinDeadlineAt ?? shanghaiDateMinuteToUtcDate(bookingDate, 855),
    quotaCost: overrides?.quotaCost ?? 120,
    tempLeaveCount: overrides?.tempLeaveCount ?? 0,
    status: overrides?.status ?? "CONFIRMED",
    checkinCode: overrides?.checkinCode ?? "7K9M2P",
    cancelReason: null,
    policySnapshot: LIB_POLICY,
    holdExpiresAt: null,
    tempLeaveUntil: overrides?.tempLeaveUntil ?? null,
    checkedInAt: overrides?.checkedInAt ?? null,
    completedAt: null,
    cancelledAt: null,
    createdAt: shanghaiDateMinuteToUtcDate(bookingDate, 600),
    user: { name: "Alice", email: "alice@fairslot.dev" },
    venue: { slug: "central-library", name: "中心图书馆" },
    resource: { code: "LIB-3F-01", name: "3F 静音座 01" },
  };
}

function setupEmptyLazySweep(userId = "user_demo_a", creditScore = 100, bannedUntil: Date | null = null) {
  mockTx.$queryRaw.mockResolvedValue([{ id: userId, creditScore, bannedUntil }]);
  mockTx.reservation.findMany.mockResolvedValue([]);
}

describe("CheckInService 全生命周期履约单测（AC-FUL-01 ~ AC-FUL-08）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTx.$executeRawUnsafe.mockResolvedValue(0);
    mockTx.waitlistEntry.updateMany.mockResolvedValue({ count: 0 });
    mockTx.resource.findUnique.mockResolvedValue(null);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    );
  });

  it("AC-FUL-01: 管理员本场馆核销成功转 CHECKED_IN；跨场馆无此码返回 404；非法的核销码返回 400", async () => {
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 845); // 14:05（签到窗口内）

    // 格式非法（含 0/O）
    await expect(
      adminCheckInByCode({
        rawBody: { venueId: "venue_lib", checkinCode: "0O1IAB" },
        now,
      }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    // 跨场馆查不到
    mockTx.reservation.findFirst.mockResolvedValueOnce(null);
    await expect(
      adminCheckInByCode({
        rawBody: { venueId: "venue_other", checkinCode: "7k9m2p" },
        now,
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // 本场馆命中并成功核销
    const row = makeReservationRow();
    mockTx.reservation.findFirst.mockResolvedValueOnce({ id: row.id, userId: row.userId });
    setupEmptyLazySweep(row.userId, 95);
    mockTx.reservation.findUnique.mockResolvedValueOnce(row);
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 1 });

    const res = await adminCheckInByCode({
      rawBody: { venueId: "venue_lib", checkinCode: "7k9m2p" },
      now,
    });
    expect(res.reservation.status).toBe("CHECKED_IN");
    expect(res.reservation.checkedInAt).toBe(now.toISOString());
    expect(mockTx.reservation.updateMany).toHaveBeenCalledWith({
      where: { id: "res_1", status: "CONFIRMED" },
      data: { status: "CHECKED_IN", checkedInAt: now, updatedAt: now },
    });
  });

  it("AC-FUL-02: 演示自助核销受开关与本人权限双重守卫，CAS 影响 0 行返 409 CONCURRENT_MODIFICATION", async () => {
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 845);

    await expect(
      selfCheckInReservation({
        reservationId: "res_1",
        userId: "user_demo_a",
        now,
        demoSwitchEnabled: false,
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // 操作他人订单返回 403
    mockTx.reservation.findUnique.mockResolvedValueOnce({ id: "res_1", userId: "user_demo_a" });
    await expect(
      selfCheckInReservation({
        reservationId: "res_1",
        userId: "user_demo_b",
        now,
        demoSwitchEnabled: true,
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // CAS 并发竞争失败 -> 409 CONCURRENT_MODIFICATION
    const row = makeReservationRow();
    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: row.id, userId: row.userId })
      .mockResolvedValueOnce(row);
    setupEmptyLazySweep(row.userId, 95);
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(
      selfCheckInReservation({
        reservationId: "res_1",
        userId: "user_demo_a",
        now,
        demoSwitchEnabled: true,
      }),
    ).rejects.toMatchObject({ status: 409, code: "CONCURRENT_MODIFICATION" });
  });

  it("AC-FUL-03: 限次暂离成功累加次数并截断截止时间，归来恢复签到，超次返回 422", async () => {
    const nowLeave = shanghaiDateMinuteToUtcDate("2026-12-16", 870); // 14:30
    const rowCheckedIn = makeReservationRow({
      status: "CHECKED_IN",
      checkedInAt: shanghaiDateMinuteToUtcDate("2026-12-16", 840),
      tempLeaveCount: 1,
    });

    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: rowCheckedIn.id, userId: rowCheckedIn.userId })
      .mockResolvedValueOnce(rowCheckedIn);
    setupEmptyLazySweep();
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 1 });

    const left = await requestTempLeave({
      reservationId: "res_1",
      userId: "user_demo_a",
      now: nowLeave,
    });
    expect(left.reservation.status).toBe("TEMP_LEAVE");
    expect(left.reservation.tempLeaveCount).toBe(2);
    expect(left.reservation.tempLeaveUntil).toBe(
      shanghaiDateMinuteToUtcDate("2026-12-16", 900).toISOString(),
    );

    // 归来恢复签到
    const nowResume = shanghaiDateMinuteToUtcDate("2026-12-16", 885);
    const rowTempLeave = makeReservationRow({
      status: "TEMP_LEAVE",
      tempLeaveCount: 2,
      tempLeaveUntil: shanghaiDateMinuteToUtcDate("2026-12-16", 900),
    });
    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: rowTempLeave.id, userId: rowTempLeave.userId })
      .mockResolvedValueOnce(rowTempLeave);
    setupEmptyLazySweep();
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 1 });

    const resumed = await resumeFromTempLeave({
      reservationId: "res_1",
      userId: "user_demo_a",
      now: nowResume,
    });
    expect(resumed.reservation.status).toBe("CHECKED_IN");
    expect(resumed.reservation.tempLeaveUntil).toBeNull();

    // 第 3 次暂离超限 -> 422 POLICY_VIOLATION
    const rowMaxLeave = makeReservationRow({
      status: "CHECKED_IN",
      tempLeaveCount: 2,
    });
    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: rowMaxLeave.id, userId: rowMaxLeave.userId })
      .mockResolvedValueOnce(rowMaxLeave);
    setupEmptyLazySweep();

    await expect(
      requestTempLeave({
        reservationId: "res_1",
        userId: "user_demo_a",
        now: nowResume,
      }),
    ).rejects.toMatchObject({ status: 422, code: "POLICY_VIOLATION" });
  });

  it("AC-FUL-04: 主动提前签退仅删除 slotStartAt > now 的未开始槽位 [30, 31]，保留 quotaCost，达标发 +2 回血", async () => {
    const nowCheckout = shanghaiDateMinuteToUtcDate("2026-12-16", 880); // 14:40（槽 29 中途）
    const row = makeReservationRow({
      status: "CHECKED_IN",
      checkedInAt: shanghaiDateMinuteToUtcDate("2026-12-16", 840), // 已在场 40m >= 15m
      quotaCost: 120,
    });

    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: row.id, userId: row.userId })
      .mockResolvedValueOnce(row);
    setupEmptyLazySweep("user_demo_a", 90);
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 1 });
    mockTx.creditLedger.aggregate.mockResolvedValueOnce({ _sum: { delta: 0 } });

    const result = await earlyCheckoutReservation({
      reservationId: "res_1",
      userId: "user_demo_a",
      now: nowCheckout,
    });

    expect(result.reservation.status).toBe("COMPLETED");
    expect(result.reservation.quotaCost).toBe(120);
    expect(result.releasedSlots).toEqual([30, 31]);
    expect(result.rewardDelta).toBe(2);
    expect(result.nextCreditScore).toBe(92);
    expect(mockTx.slotOccupancy.deleteMany).toHaveBeenCalledWith({
      where: { reservationId: "res_1", slotIndex: { in: [30, 31] } },
    });
    expect(mockTx.creditLedger.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          delta: 2,
          balanceAfter: 92,
          reason: "COMPLETED_REWARD",
        }),
      }),
    );
  });

  it("AC-FUL-05 & AC-FUL-06: 用户 2h 内取消扣 15 分跌破 60 封禁并清退 WAITING 候补；管理员 ADMIN_MAINTENANCE 免责 0 扣分；普通用户伪造返 403", async () => {
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 810); // 13:30（距 14:00 仅 30m -> UNDER_2H = 15）

    // 普通用户伪造 ADMIN_MAINTENANCE -> 403
    await expect(
      cancelReservation({
        reservationId: "res_1",
        actorUserId: "user_demo_a",
        actorRole: "USER",
        rawBody: { reason: "ADMIN_MAINTENANCE" },
        now,
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // 用户取消：70 - 15 = 55 < 60 触发封禁并清退 WAITING 候补
    const row = makeReservationRow();
    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: row.id, userId: row.userId })
      .mockResolvedValueOnce(row);
    setupEmptyLazySweep("user_demo_a", 70);
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 1 });

    const userCancelled = await cancelReservation({
      reservationId: "res_1",
      actorUserId: "user_demo_a",
      actorRole: "USER",
      rawBody: { reason: "USER_CANCELLED" },
      now,
    });
    expect(userCancelled.cancelTier).toBe("UNDER_2H");
    expect(userCancelled.penaltyDelta).toBe(-15);
    expect(userCancelled.nextCreditScore).toBe(55);
    expect(userCancelled.isBanTriggeredOrExtended).toBe(true);
    expect(mockTx.slotOccupancy.deleteMany).toHaveBeenCalledWith({
      where: { reservationId: "res_1" },
    });
    expect(mockTx.waitlistEntry.updateMany).toHaveBeenCalledWith({
      where: { userId: "user_demo_a", status: "WAITING" },
      data: { status: "CANCELLED" },
    });

    // 管理员故障免责退订：跨场馆 venueId 校验拦截返回 404
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    );
    mockTx.reservation.findUnique.mockResolvedValueOnce({
      id: row.id,
      userId: row.userId,
      venueId: "venue_lib",
    });
    await expect(
      cancelReservation({
        reservationId: "res_1",
        actorUserId: "user_demo_admin",
        actorRole: "ADMIN",
        rawBody: { reason: "ADMIN_MAINTENANCE", venueId: "venue_other" },
        now,
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    // 管理员故障免责退订（本场馆匹配）：0 扣分、不写扣分流水、删槽位
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    );
    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: row.id, userId: row.userId, venueId: "venue_lib" })
      .mockResolvedValueOnce(row);
    setupEmptyLazySweep("user_demo_a", 65);
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 1 });

    const adminCancelled = await cancelReservation({
      reservationId: "res_1",
      actorUserId: "user_demo_admin",
      actorRole: "ADMIN",
      rawBody: { reason: "ADMIN_MAINTENANCE", venueId: "venue_lib" },
      now,
    });
    expect(adminCancelled.cancelTier).toBe("EXEMPT");
    expect(adminCancelled.penaltyDelta).toBe(0);
    expect(adminCancelled.nextCreditScore).toBe(65);
    expect(adminCancelled.reservation.cancelReason).toBe("ADMIN_MAINTENANCE");
    expect(mockTx.creditLedger.create).not.toHaveBeenCalled();
  });

  it("AC-FUL-07 & AC-FUL-08: 列表附带取消扣分预览与信用账本汇总；逾期订单被前置懒清扫为 NO_SHOW 后拒绝假取消", async () => {
    const nowOverdue = shanghaiDateMinuteToUtcDate("2026-12-16", 860); // 14:20 > 14:15 deadline
    const rowConfirmed = makeReservationRow();
    const rowNoShow = makeReservationRow({ status: "NO_SHOW" });

    // 取消逾期订单：前置懒清扫转 NO_SHOW 后事务正常提交（不回滚懒清扫），外部再抛 409 STATE_TRANSITION_INVALID
    let txCommitted = false;
    mockPrisma.$transaction.mockImplementationOnce(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => {
        const res = await fn(mockTx);
        txCommitted = true;
        return res;
      },
    );
    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: rowConfirmed.id, userId: rowConfirmed.userId, venueId: "venue_lib" })
      .mockResolvedValueOnce(rowNoShow);
    mockTx.$queryRaw.mockResolvedValue([{ id: "user_demo_a", creditScore: 100, bannedUntil: null }]);
    mockTx.reservation.findMany
      .mockResolvedValueOnce([]) // expiredHoldings
      .mockResolvedValueOnce([]) // endedCheckIns
      .mockResolvedValueOnce([]) // expiredTempLeaves
      .mockResolvedValueOnce([{ id: rowConfirmed.id, policySnapshot: LIB_POLICY }]); // overdueConfirmed
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 1 });

    await expect(
      cancelReservation({
        reservationId: "res_1",
        actorUserId: "user_demo_a",
        actorRole: "USER",
        now: nowOverdue,
      }),
    ).rejects.toMatchObject({ status: 409, code: "STATE_TRANSITION_INVALID" });
    expect(txCommitted).toBe(true);

    // 场馆活跃列表读时检测到已逾期未签到幽灵单后触发场馆懒清扫并过滤返回真实活跃单
    const futureRow = makeReservationRow({
      id: "res_future",
      startAt: shanghaiDateMinuteToUtcDate("2026-12-16", 960),
      endAt: shanghaiDateMinuteToUtcDate("2026-12-16", 1020),
      checkinDeadlineAt: shanghaiDateMinuteToUtcDate("2026-12-16", 975),
    });
    mockTx.venue.findUnique.mockResolvedValueOnce({ id: "venue_lib" });
    mockTx.reservation.findMany
      .mockResolvedValueOnce([rowConfirmed, futureRow]) // 首次读到含逾期单
      .mockResolvedValueOnce([]) // sweepVenueExpiredState: expiredHoldings
      .mockResolvedValueOnce([]) // endedCheckIns
      .mockResolvedValueOnce([]) // expiredTempLeaves
      .mockResolvedValueOnce([]) // overdueConfirmed
      .mockResolvedValueOnce([futureRow]); // 清扫后重读
    const venueActive = await listVenueActiveReservations({
      venueId: "venue_lib",
      now: nowOverdue,
      demoSelfCheckInEnabled: true,
    });
    expect(venueActive.reservations.map((r) => r.id)).toEqual(["res_future"]);

    // 个人预约列表含 cancelPreview
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    );
    const nowPreview = shanghaiDateMinuteToUtcDate("2026-12-16", 810); // 13:30
    mockTx.$queryRaw.mockResolvedValue([{ id: "user_demo_a", creditScore: 80, bannedUntil: null }]);
    mockTx.reservation.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([rowConfirmed]);

    const listRes = await listUserReservations({
      userId: "user_demo_a",
      now: nowPreview,
      demoSelfCheckInEnabled: true,
    });
    expect(listRes.reservations).toHaveLength(1);
    expect(listRes.reservations[0].cancelPreview).toEqual({
      tier: "UNDER_2H",
      penalty: 15,
      nextScore: 65,
      willTriggerBan: false,
    });

    // 信用账本返回 todayRewarded 与流水
    mockTx.reservation.findMany.mockResolvedValue([]);
    mockTx.creditLedger.aggregate.mockResolvedValueOnce({ _sum: { delta: 2 } });
    mockTx.creditLedger.findMany.mockResolvedValueOnce([
      {
        id: "log_1",
        reservationId: "res_1",
        delta: 2,
        balanceAfter: 80,
        reason: "COMPLETED_REWARD",
        createdAt: nowPreview,
        reservation: {
          id: "res_1",
          bookingDate: "2026-12-16",
          startSlot: 28,
          endSlot: 31,
          policySnapshot: LIB_POLICY,
          venue: { name: "中心图书馆" },
          resource: { name: "3F 静音座 01" },
        },
      },
    ]);

    const ledgerRes = await getUserCreditLedger({ userId: "user_demo_a", now: nowPreview });
    expect(ledgerRes.todayRewarded).toBe(2);
    expect(ledgerRes.dailyRewardCap).toBe(4);
    expect(ledgerRes.items[0].reservationSummary?.startLabel).toBe("14:00");
  });
});
