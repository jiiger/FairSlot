import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import type { VenuePolicy } from "@/lib/contracts";

const mockTx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  user: {
    update: vi.fn(),
  },
  resource: {
    findUnique: vi.fn(),
  },
  spaceNode: {
    findMany: vi.fn(),
  },
  reservation: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    updateMany: vi.fn(),
  },
  slotOccupancy: {
    findMany: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  waitlistEntry: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
  },
  creditLedger: {
    create: vi.fn(),
    aggregate: vi.fn(),
  },
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  cancelWaitlistEntry,
  confirmHoldingReservation,
  dispatchSlotReleasedInTx,
  handleSlotReleasedInTx,
  joinWaitlist,
  listUserWaitlists,
  waitlistEventBus,
} from "../waitlistService";

const BADMINTON_POLICY: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 60,
  openStartMinute: 480, // 08:00
  openEndMinute: 1320, // 22:00
  maxAdvanceDays: 7,
  minPickupRemainingMinutes: 15,
  quota: {
    mode: "WEIGHTED_QUOTA",
    weeklyPointLimit: 10,
    maxActiveReservations: 3,
    defaultWeight: 1,
    weightRules: [
      { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 1080, endMinute: 1320, weight: 2 },
    ],
  },
  fulfillment: {
    checkinEarlyMinutes: 15,
    checkinGraceMinutes: 15,
    allowTempLeave: false,
    tempLeaveMaxMinutes: 30,
    maxTempLeaveCount: 0,
    minRewardFulfillMinutes: 30,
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

function setupResourceContextMocks(isAvailable = true) {
  mockTx.resource.findUnique.mockResolvedValue({
    id: "res_bw_1",
    venueId: "venue_bw",
    spaceNodeId: "node_hall_a",
    code: "BW-A01",
    name: "1号塑胶场",
    isAvailable,
    venue: {
      id: "venue_bw",
      slug: "badminton-west",
      name: "西区羽毛球馆",
      isActive: true,
      defaultPolicy: BADMINTON_POLICY,
    },
  });
  mockTx.spaceNode.findMany.mockResolvedValue([
    {
      id: "node_root",
      parentId: null,
      name: "西区羽毛球馆",
      path: "/badminton-w/",
      policyOverride: null,
      isActive: true,
    },
    {
      id: "node_hall_a",
      parentId: "node_root",
      name: "A区塑胶馆",
      path: "/badminton-w/hall-a/",
      policyOverride: null,
      isActive: true,
    },
  ]);
}

describe("WaitlistService 跨空槽交接、HOLDING 确认与入队/取消边界集成测试", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTx.$executeRawUnsafe.mockResolvedValue(0);
    mockTx.waitlistEntry.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    );
  });

  it("AC-WL-01: 跨空槽重叠匹配——槽 10 原空闲 + 槽 11 刚释放，精确命中候补 [10, 11] 并原子建 10m HOLDING", async () => {
    setupResourceContextMocks(true);
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540); // 09:00（距槽10开场 10:00 有 60m >= 30m cutoff）

    // 资源当日剩余占用仅剩槽 14（槽 10 原为空闲，槽 11 刚被退订删除）
    mockTx.slotOccupancy.findMany.mockResolvedValueOnce([{ slotIndex: 14 }]);

    // FOR UPDATE SKIP LOCKED 查到 1 个与 [11, 11] 有交集的候补 [10, 11]
    mockTx.$queryRaw
      .mockResolvedValueOnce([
        {
          id: "wl_b",
          userId: "user_b",
          resourceId: "res_bw_1",
          bookingDate: "2026-12-16",
          startSlot: 10,
          endSlot: 11,
          expiresAt: shanghaiDateMinuteToUtcDate("2026-12-16", 570),
          createdAt: shanghaiDateMinuteToUtcDate("2026-12-16", 500),
        },
      ])
      // 候选人 user_b FOR UPDATE SKIP LOCKED
      .mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);

    // sweepUserExpiredStateInTx (4 findMany) + fetchUserVenueQuotaReservations (1 findMany)
    mockTx.reservation.findMany.mockResolvedValue([]);
    mockTx.reservation.create.mockResolvedValueOnce({
      id: "res_hold_b",
      checkinCode: "7K9M2P",
    });
    mockTx.slotOccupancy.createMany.mockResolvedValueOnce({ count: 2 });

    const offers = await handleSlotReleasedInTx(
      mockTx as unknown as Prisma.TransactionClient,
      {
        type: "SLOT_RELEASED",
        venueId: "venue_bw",
        resourceId: "res_bw_1",
        bookingDate: "2026-12-16",
        releasedStartSlot: 11,
        releasedEndSlot: 11,
        occurredAt: now,
      },
      { codeGenerator: () => "7K9M2P" },
    );

    expect(offers).toBe(1);
    expect(mockTx.waitlistEntry.updateMany).toHaveBeenCalledWith({
      where: { id: "wl_b", status: "WAITING" },
      data: { status: "OFFERED" },
    });
    expect(mockTx.reservation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user_b",
          waitlistEntryId: "wl_b",
          status: "HOLDING",
          startSlot: 10,
          endSlot: 11,
          holdExpiresAt: shanghaiDateMinuteToUtcDate("2026-12-16", 550), // 09:10 (+10m)
        }),
      }),
    );
    expect(mockTx.slotOccupancy.createMany).toHaveBeenCalledWith({
      data: [
        { resourceId: "res_bw_1", reservationId: "res_hold_b", bookingDate: "2026-12-16", slotIndex: 10 },
        { resourceId: "res_bw_1", reservationId: "res_hold_b", bookingDate: "2026-12-16", slotIndex: 11 },
      ],
    });
  });

  it("多候补装填与资格不达标跳过：队首信用分不足在独立 SAVEPOINT 跳过，后续两位不重叠候补连续命中", async () => {
    setupResourceContextMocks(true);
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540); // 09:00

    mockTx.slotOccupancy.findMany.mockResolvedValueOnce([]);
    mockTx.$queryRaw
      .mockResolvedValueOnce([
        // 队首 user_low_credit 信用分 50 < 60 -> 跳过
        {
          id: "wl_1",
          userId: "user_low_credit",
          resourceId: "res_bw_1",
          bookingDate: "2026-12-16",
          startSlot: 10,
          endSlot: 11,
          expiresAt: shanghaiDateMinuteToUtcDate("2026-12-16", 570),
          createdAt: shanghaiDateMinuteToUtcDate("2026-12-16", 500),
        },
        // 队二 user_b 抢占 [10, 11]
        {
          id: "wl_2",
          userId: "user_b",
          resourceId: "res_bw_1",
          bookingDate: "2026-12-16",
          startSlot: 10,
          endSlot: 11,
          expiresAt: shanghaiDateMinuteToUtcDate("2026-12-16", 570),
          createdAt: shanghaiDateMinuteToUtcDate("2026-12-16", 501),
        },
        // 队三 user_c 抢占 [12, 13]（与队二不重叠，应一并装填）
        {
          id: "wl_3",
          userId: "user_c",
          resourceId: "res_bw_1",
          bookingDate: "2026-12-16",
          startSlot: 12,
          endSlot: 13,
          expiresAt: shanghaiDateMinuteToUtcDate("2026-12-16", 690),
          createdAt: shanghaiDateMinuteToUtcDate("2026-12-16", 502),
        },
      ])
      .mockResolvedValueOnce([{ id: "user_low_credit", creditScore: 50, bannedUntil: null }])
      .mockResolvedValueOnce([{ id: "user_b", creditScore: 90, bannedUntil: null }])
      .mockResolvedValueOnce([{ id: "user_c", creditScore: 88, bannedUntil: null }]);

    mockTx.reservation.findMany.mockResolvedValue([]);
    mockTx.reservation.create
      .mockResolvedValueOnce({ id: "res_hold_2", checkinCode: "223344" })
      .mockResolvedValueOnce({ id: "res_hold_3", checkinCode: "556677" });
    mockTx.slotOccupancy.createMany.mockResolvedValue({ count: 2 });

    const offers = await handleSlotReleasedInTx(
      mockTx as unknown as Prisma.TransactionClient,
      {
        type: "SLOT_RELEASED",
        venueId: "venue_bw",
        resourceId: "res_bw_1",
        bookingDate: "2026-12-16",
        releasedStartSlot: 10,
        releasedEndSlot: 13,
        occurredAt: now,
      },
      { codeGenerator: () => "223344" },
    );

    expect(offers).toBe(2);
    expect(mockTx.$executeRawUnsafe).toHaveBeenCalledWith(
      expect.stringMatching(/^ROLLBACK TO SAVEPOINT sp_wl_cand_0_\d+$/),
    );
    expect(mockTx.reservation.create).toHaveBeenCalledTimes(2);
  });

  it("AC-WL-04: Savepoint 异常隔离——候补处理器抛出数据库故障时自动 ROLLBACK TO SAVEPOINT 不崩溃主事务", async () => {
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540);
    mockTx.resource.findUnique.mockRejectedValueOnce(new Error("simulated neon transient error"));

    const res = await dispatchSlotReleasedInTx(mockTx as unknown as Prisma.TransactionClient, {
      type: "SLOT_RELEASED",
      venueId: "venue_bw",
      resourceId: "res_bw_1",
      bookingDate: "2026-12-16",
      releasedStartSlot: 11,
      releasedEndSlot: 11,
      occurredAt: now,
    });

    expect(res.dispatched).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.offersCreated).toBe(0);
    expect(mockTx.$executeRawUnsafe).toHaveBeenCalledWith(
      expect.stringMatching(/^ROLLBACK TO SAVEPOINT sp_ev_slot_released_1_\d+$/),
    );
    expect(waitlistEventBus).toBeDefined();
  });

  it("AC-WL-02: HOLDING 确认转 CONFIRMED 动态刷新 checkinDeadlineAt，遇核销码碰撞自动 SAVEPOINT 重试", async () => {
    const bookingDate = "2026-12-16";
    // 预约 10:00-11:00，在 09:58 确认预锁 -> 新签到截止线为 min(11:00, max(10:00, 09:58)+15m) = 10:15
    // 换成 10:05 确认预锁（预锁 09:58~10:08）-> 新签到截止线动态刷新为 10:20！
    const confirmNow = shanghaiDateMinuteToUtcDate(bookingDate, 605); // 10:05
    const holdingRow = {
      id: "res_hold_1",
      userId: "user_b",
      venueId: "venue_bw",
      resourceId: "res_bw_1",
      waitlistEntryId: "wl_b",
      bookingDate,
      startSlot: 10,
      endSlot: 10,
      startAt: shanghaiDateMinuteToUtcDate(bookingDate, 600), // 10:00
      endAt: shanghaiDateMinuteToUtcDate(bookingDate, 660), // 11:00
      checkinDeadlineAt: shanghaiDateMinuteToUtcDate(bookingDate, 615), // 原 10:15
      quotaCost: 1,
      tempLeaveCount: 0,
      status: "HOLDING" as const,
      checkinCode: "223344",
      cancelReason: null,
      policySnapshot: BADMINTON_POLICY,
      holdExpiresAt: shanghaiDateMinuteToUtcDate(bookingDate, 608), // 10:08 过期
      tempLeaveUntil: null,
      checkedInAt: null,
      completedAt: null,
      cancelledAt: null,
      createdAt: shanghaiDateMinuteToUtcDate(bookingDate, 598),
      user: { name: "Bob", email: "bob@fairslot.dev" },
      venue: { slug: "badminton-west", name: "西区羽毛球馆" },
      resource: { code: "BW-A01", name: "1号塑胶场" },
    };

    mockTx.reservation.findUnique
      .mockResolvedValueOnce({ id: "res_hold_1", userId: "user_b" })
      .mockResolvedValueOnce(holdingRow);
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    mockTx.reservation.findMany.mockResolvedValue([]);

    // 第一次 CAS 命中 Reservation_active_code_uniq 碰撞，第二次换新码成功
    mockTx.reservation.updateMany
      .mockRejectedValueOnce({ code: "P2002", meta: { target: "Reservation_active_code_uniq" } })
      .mockResolvedValueOnce({ count: 1 });

    const res = await confirmHoldingReservation({
      reservationId: "res_hold_1",
      userId: "user_b",
      now: confirmNow,
      codeGenerator: () => "8P9Q2R",
    });

    expect(res.reservation.status).toBe("CONFIRMED");
    expect(res.reservation.checkinCode).toBe("8P9Q2R");
    expect(res.reservation.holdExpiresAt).toBeNull();
    // 动态刷新后的签到截止线应为 10:20（而非旧的 10:15）
    expect(res.reservation.checkinDeadlineAt).toBe(
      shanghaiDateMinuteToUtcDate(bookingDate, 620).toISOString(),
    );
    expect(res.waitlistEntryId).toBe("wl_b");
    expect(mockTx.waitlistEntry.updateMany).toHaveBeenCalledWith({
      where: { id: "wl_b", status: "OFFERED" },
      data: { status: "FULFILLED" },
    });
  });

  it("BR-WL-01 & BR-WL-05: 校验全空闲拒入队、过截止线拒入队、重复候补 409、合法入队与取消守卫", async () => {
    setupResourceContextMocks(true);
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540); // 09:00

    // 1. 全空闲槽位拒入候补 -> 422
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    mockTx.reservation.findMany.mockResolvedValue([]);
    mockTx.slotOccupancy.findMany.mockResolvedValueOnce([]);
    await expect(
      joinWaitlist({
        userId: "user_b",
        rawBody: { resourceId: "res_bw_1", bookingDate: "2026-12-16", startSlot: 10, endSlot: 10 },
        now,
      }),
    ).rejects.toMatchObject({ status: 422, code: "POLICY_VIOLATION" });

    // 2. 距首槽不足 30m 截止线 -> 422（当前 09:35，槽 10 = 10:00，剩 25m < 30m）
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    await expect(
      joinWaitlist({
        userId: "user_b",
        rawBody: { resourceId: "res_bw_1", bookingDate: "2026-12-16", startSlot: 10, endSlot: 10 },
        now: shanghaiDateMinuteToUtcDate("2026-12-16", 575),
      }),
    ).rejects.toMatchObject({ status: 422, code: "POLICY_VIOLATION" });

    // 3. 重复排队命中 WaitlistEntry_active_uniq -> 409 DUPLICATE_WAITLIST
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    mockTx.slotOccupancy.findMany.mockResolvedValueOnce([{ slotIndex: 10 }]);
    mockTx.waitlistEntry.create.mockRejectedValueOnce({
      code: "P2002",
      meta: { target: "WaitlistEntry_active_uniq" },
    });
    await expect(
      joinWaitlist({
        userId: "user_b",
        rawBody: { resourceId: "res_bw_1", bookingDate: "2026-12-16", startSlot: 10, endSlot: 10 },
        now,
      }),
    ).rejects.toMatchObject({ status: 409, code: "DUPLICATE_WAITLIST" });

    // 4. 合法入队成功并返回排队顺位
    const createdRow = {
      id: "wl_new",
      userId: "user_b",
      resourceId: "res_bw_1",
      bookingDate: "2026-12-16",
      startSlot: 10,
      endSlot: 11,
      status: "WAITING" as const,
      expiresAt: shanghaiDateMinuteToUtcDate("2026-12-16", 570),
      createdAt: now,
      resource: {
        id: "res_bw_1",
        code: "BW-A01",
        name: "1号塑胶场",
        venueId: "venue_bw",
        venue: {
          id: "venue_bw",
          slug: "badminton-west",
          name: "西区羽毛球馆",
          defaultPolicy: BADMINTON_POLICY,
        },
      },
      offeredReservation: null,
    };
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    mockTx.slotOccupancy.findMany.mockResolvedValueOnce([{ slotIndex: 11 }]);
    mockTx.waitlistEntry.create.mockResolvedValueOnce(createdRow);
    mockTx.waitlistEntry.count.mockResolvedValueOnce(1);

    const joined = await joinWaitlist({
      userId: "user_b",
      rawBody: { resourceId: "res_bw_1", bookingDate: "2026-12-16", startSlot: 10, endSlot: 11 },
      now,
    });
    expect(joined.waitlist.status).toBe("WAITING");
    expect(joined.waitlist.queuePosition).toBe(2);

    // 5. 查列表返回排队顺位
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    mockTx.waitlistEntry.findMany.mockResolvedValueOnce([createdRow]);
    mockTx.waitlistEntry.count.mockResolvedValueOnce(0);
    const listed = await listUserWaitlists({ userId: "user_b", now });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].queuePosition).toBe(1);

    // 6. 取消 OFFERED 候补返回 409；取消 WAITING 候补成功
    mockTx.waitlistEntry.findUnique
      .mockResolvedValueOnce({ id: "wl_off", userId: "user_b" })
      .mockResolvedValueOnce({ ...createdRow, id: "wl_off", status: "OFFERED" });
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    await expect(
      cancelWaitlistEntry({ waitlistId: "wl_off", userId: "user_b", now }),
    ).rejects.toMatchObject({ status: 409, code: "STATE_TRANSITION_INVALID" });

    mockTx.waitlistEntry.findUnique
      .mockResolvedValueOnce({ id: "wl_new", userId: "user_b" })
      .mockResolvedValueOnce(createdRow);
    mockTx.$queryRaw.mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }]);
    mockTx.waitlistEntry.updateMany.mockResolvedValue({ count: 1 });
    const cancelled = await cancelWaitlistEntry({ waitlistId: "wl_new", userId: "user_b", now });
    expect(cancelled.waitlist.status).toBe("CANCELLED");
  });
});
