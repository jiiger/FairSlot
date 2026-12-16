import { beforeEach, describe, expect, it, vi } from "vitest";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import type { VenuePolicy } from "@/lib/contracts";

const mockTx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  user: {
    findMany: vi.fn(),
    update: vi.fn(),
  },
  resource: {
    findUnique: vi.fn(),
  },
  spaceNode: {
    findMany: vi.fn(),
  },
  reservation: {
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
    updateMany: vi.fn(),
  },
  creditLedger: {
    create: vi.fn(),
    aggregate: vi.fn(),
  },
}));

const mockPrisma = vi.hoisted(() => ({
  user: mockTx.user,
  reservation: mockTx.reservation,
  waitlistEntry: mockTx.waitlistEntry,
  $transaction: vi.fn(),
}));

const mockClockNow = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/clock", () => ({
  getDbClock: vi.fn(async () => ({ now: mockClockNow })),
}));

import { GET as cronSweepGet, POST as cronSweepPost } from "@/app/api/cron/sweep/route";
import { sweepExpiredEntities } from "../sweepService";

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

function setupLibResourceMocks() {
  mockTx.resource.findUnique.mockResolvedValue({
    id: "res_seat_1",
    venueId: "venue_lib",
    spaceNodeId: "node_3f",
    code: "LIB-3F-01",
    name: "3F 静音座 01",
    isAvailable: true,
    venue: {
      id: "venue_lib",
      slug: "central-library",
      name: "中心图书馆",
      isActive: true,
      defaultPolicy: LIB_POLICY,
    },
  });
  mockTx.spaceNode.findMany.mockResolvedValue([
    {
      id: "node_3f",
      parentId: null,
      name: "三楼静音区",
      path: "/lib/3f/",
      policyOverride: null,
      isActive: true,
    },
  ]);
}

describe("SweepService 幂等清扫、HOLDING 顺延、暂离触底自然完工与 Cron 鉴权", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTx.$executeRawUnsafe.mockResolvedValue(0);
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    );
  });

  it("AC-WL-03: HOLDING 超时清扫释放槽位并同步顺延 10 分钟预锁给队列下一位候补用户", async () => {
    setupLibResourceMocks();
    const bookingDate = "2026-12-16";
    const now = shanghaiDateMinuteToUtcDate(bookingDate, 720); // 12:00（距槽 28 = 14:00 有 120m >= 30m）

    // 4 次顶层 reservation.findMany：expiredHoldings=1, endedCheckIns=0, expiredTempLeaves=0, overdueConfirmed=0
    mockTx.reservation.findMany
      .mockResolvedValueOnce([
        {
          id: "res_hold_b",
          userId: "user_b",
          venueId: "venue_lib",
          resourceId: "res_seat_1",
          bookingDate,
          startSlot: 28,
          endSlot: 29,
          waitlistEntryId: "wl_b",
        },
      ])
      // 候选人 user_c 在 handleSlotReleasedInTx 中的 sweepUserExpiredStateInTx (4 findMany) + fetchUserVenueQuotaReservations (1 findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      // 顶层后续 3 个清扫批次均为空
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    mockTx.$queryRaw
      // 锁原持有人 user_b
      .mockResolvedValueOnce([{ id: "user_b", creditScore: 95, bannedUntil: null }])
      // 查下一位候补 user_c
      .mockResolvedValueOnce([
        {
          id: "wl_c",
          userId: "user_c",
          resourceId: "res_seat_1",
          bookingDate,
          startSlot: 28,
          endSlot: 29,
          expiresAt: shanghaiDateMinuteToUtcDate(bookingDate, 810),
          createdAt: shanghaiDateMinuteToUtcDate(bookingDate, 600),
        },
      ])
      // 锁候选人 user_c
      .mockResolvedValueOnce([{ id: "user_c", creditScore: 90, bannedUntil: null }]);

    mockTx.reservation.updateMany.mockResolvedValue({ count: 1 });
    mockTx.slotOccupancy.findMany.mockResolvedValueOnce([]);
    mockTx.reservation.create.mockResolvedValueOnce({ id: "res_hold_c", checkinCode: "9W8X7Y" });
    mockTx.slotOccupancy.createMany.mockResolvedValueOnce({ count: 2 });
    mockTx.waitlistEntry.updateMany.mockResolvedValue({ count: 1 });
    mockTx.user.findMany.mockResolvedValueOnce([]);

    const summary = await sweepExpiredEntities({ now });

    expect(summary.expiredHoldings).toBe(1);
    expect(summary.waitlistOffersCreated).toBe(1);
    expect(mockTx.waitlistEntry.updateMany).toHaveBeenCalledWith({
      where: { id: "wl_b", status: "OFFERED" },
      data: { status: "EXPIRED" },
    });
    expect(mockTx.waitlistEntry.updateMany).toHaveBeenCalledWith({
      where: { id: "wl_c", status: "WAITING" },
      data: { status: "OFFERED" },
    });
    expect(mockTx.reservation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user_c",
          waitlistEntryId: "wl_c",
          status: "HOLDING",
        }),
      }),
    );
  });

  it("AC-SWEEP-01: 暂离触达 endAt 自然转 COMPLETED 并发放回血（免误判爽约），中途超时则转 NO_SHOW 扣分释槽", async () => {
    const bookingDate = "2026-12-16";
    const now = shanghaiDateMinuteToUtcDate(bookingDate, 965); // 16:05

    mockTx.reservation.findMany
      .mockResolvedValueOnce([]) // expiredHoldings
      .mockResolvedValueOnce([]) // endedCheckIns
      .mockResolvedValueOnce([
        // Case A: tempLeaveUntil === endAt (16:00) -> 必须自然转 COMPLETED，严禁误判爽约
        {
          id: "res_tl_natural",
          userId: "user_a",
          venueId: "venue_lib",
          resourceId: "res_seat_1",
          bookingDate,
          startSlot: 28,
          endSlot: 31,
          checkedInAt: shanghaiDateMinuteToUtcDate(bookingDate, 840), // 14:00
          endAt: shanghaiDateMinuteToUtcDate(bookingDate, 960), // 16:00
          tempLeaveUntil: shanghaiDateMinuteToUtcDate(bookingDate, 960), // 截断至 endAt
          policySnapshot: LIB_POLICY,
        },
        // Case B: tempLeaveUntil (15:00) < endAt (16:00) -> 中途超时转 NO_SHOW 扣 20 分并释槽
        {
          id: "res_tl_timeout",
          userId: "user_b",
          venueId: "venue_lib",
          resourceId: "res_seat_1",
          bookingDate,
          startSlot: 28,
          endSlot: 31,
          checkedInAt: shanghaiDateMinuteToUtcDate(bookingDate, 840),
          endAt: shanghaiDateMinuteToUtcDate(bookingDate, 960),
          tempLeaveUntil: shanghaiDateMinuteToUtcDate(bookingDate, 900), // 15:00
          policySnapshot: LIB_POLICY,
        },
      ])
      .mockResolvedValueOnce([]); // overdueConfirmed

    mockTx.$queryRaw
      .mockResolvedValueOnce([{ id: "user_a", creditScore: 90, bannedUntil: null }])
      .mockResolvedValueOnce([{ id: "user_b", creditScore: 70, bannedUntil: null }])
      .mockResolvedValueOnce([]); // 无候补候选

    setupLibResourceMocks();
    mockTx.slotOccupancy.findMany.mockResolvedValue([]);
    mockTx.reservation.updateMany.mockResolvedValue({ count: 1 });
    mockTx.creditLedger.aggregate.mockResolvedValueOnce({ _sum: { delta: 0 } });
    mockTx.waitlistEntry.updateMany.mockResolvedValue({ count: 0 });
    mockTx.user.findMany.mockResolvedValueOnce([]);

    const summary = await sweepExpiredEntities({ now });

    expect(summary.completedTempLeaves).toBe(1);
    expect(summary.noShowTempLeaves).toBe(1);

    // Case A: 转 COMPLETED + 回血 +2 分至 92，且未删占座、未扣分
    expect(mockTx.reservation.updateMany).toHaveBeenCalledWith({
      where: { id: "res_tl_natural", status: "TEMP_LEAVE" },
      data: {
        status: "COMPLETED",
        completedAt: shanghaiDateMinuteToUtcDate(bookingDate, 960),
        tempLeaveUntil: null,
        updatedAt: now,
      },
    });
    expect(mockTx.creditLedger.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user_a",
        reservationId: "res_tl_natural",
        delta: 2,
        balanceAfter: 92,
        reason: "COMPLETED_REWARD",
      }),
    });

    // Case B: 转 NO_SHOW + 删占座 + 扣 20 分跌至 50 分触发封禁并清退 WAITING 候补
    expect(mockTx.slotOccupancy.deleteMany).toHaveBeenCalledWith({
      where: { reservationId: "res_tl_timeout" },
    });
    expect(mockTx.creditLedger.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user_b",
        reservationId: "res_tl_timeout",
        delta: -20,
        balanceAfter: 50,
        reason: "TEMP_LEAVE_TIMEOUT_PENALTY",
      }),
    });
  });

  it("CAS 并发幂等：当 updateMany count===0 时零重复扣分，并正常执行冷却期满恢复 60 分与候补过期清理", async () => {
    const now = shanghaiDateMinuteToUtcDate("2026-12-16", 900);

    mockTx.reservation.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: "res_overdue_raced",
          userId: "user_raced",
          venueId: "venue_lib",
          resourceId: "res_seat_1",
          bookingDate: "2026-12-16",
          startSlot: 28,
          endSlot: 29,
          policySnapshot: LIB_POLICY,
        },
      ]);

    mockTx.$queryRaw
      .mockResolvedValueOnce([{ id: "user_raced", creditScore: 80, bannedUntil: null }])
      .mockResolvedValueOnce([
        {
          id: "user_banned_expired",
          creditScore: 45,
          bannedUntil: shanghaiDateMinuteToUtcDate("2026-12-16", 800),
        },
      ]);

    // CAS 竞争输掉（已被另一请求处理），必须 0 扣分
    mockTx.reservation.updateMany.mockResolvedValueOnce({ count: 0 });
    mockTx.waitlistEntry.updateMany.mockResolvedValueOnce({ count: 3 });
    mockTx.user.findMany.mockResolvedValueOnce([{ id: "user_banned_expired" }]);

    const summary = await sweepExpiredEntities({ now });

    expect(summary.noShowConfirmed).toBe(0);
    expect(summary.expiredWaitlists).toBe(3);
    expect(summary.cooldownRecoveredUsers).toBe(1);
    expect(mockTx.slotOccupancy.deleteMany).not.toHaveBeenCalled();
    expect(mockTx.user.update).toHaveBeenCalledWith({
      where: { id: "user_banned_expired" },
      data: { bannedUntil: null, creditScore: 60 },
    });
  });

  it("AC-SWEEP-02: /api/cron/sweep 强制校验 Bearer CRON_SECRET（缺失或错误 401，正确返回 200 摘要）", async () => {
    const prevSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "super-secret-cron-token-2026";

    try {
      const resNoAuth = await cronSweepPost(
        new Request("http://localhost:3000/api/cron/sweep", { method: "POST" }),
      );
      expect(resNoAuth.status).toBe(401);

      const resWrongAuth = await cronSweepGet(
        new Request("http://localhost:3000/api/cron/sweep", {
          method: "GET",
          headers: { authorization: "Bearer wrong-token" },
        }),
      );
      expect(resWrongAuth.status).toBe(401);

      // 合法密钥返回 200
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 900);
      mockClockNow.mockReturnValue(now);
      mockTx.reservation.findMany.mockResolvedValue([]);
      mockTx.waitlistEntry.updateMany.mockResolvedValue({ count: 2 });
      mockTx.user.findMany.mockResolvedValue([]);

      const resOk = await cronSweepPost(
        new Request("http://localhost:3000/api/cron/sweep", {
          method: "POST",
          headers: { authorization: "Bearer super-secret-cron-token-2026" },
        }),
      );
      expect(resOk.status).toBe(200);
      const body = (await resOk.json()) as { ok: boolean; data: { expiredWaitlists: number } };
      expect(body.ok).toBe(true);
      expect(body.data.expiredWaitlists).toBe(2);
    } finally {
      if (prevSecret === undefined) {
        delete process.env.CRON_SECRET;
      } else {
        process.env.CRON_SECRET = prevSecret;
      }
    }
  });
});
