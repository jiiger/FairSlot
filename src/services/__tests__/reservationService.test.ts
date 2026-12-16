import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainError } from "@/domain/errors";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import type { VenuePolicy } from "@/lib/contracts";
import {
  CHECKIN_CODE_ALPHABET,
  generateCheckinCode,
  isValidCheckinCode,
} from "../checkinCode";
import { ServiceError, toServiceError } from "../errors";

const mockTx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  $executeRawUnsafe: vi.fn(),
  user: {
    findUnique: vi.fn(),
    update: vi.fn(),
  },
  creditLedger: {
    create: vi.fn(),
    aggregate: vi.fn(),
  },
  waitlistEntry: {
    updateMany: vi.fn(),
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
}));

const mockPrisma = vi.hoisted(() => ({
  resource: mockTx.resource,
  spaceNode: mockTx.spaceNode,
  slotOccupancy: mockTx.slotOccupancy,
  user: mockTx.user,
  reservation: mockTx.reservation,
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  createReservation,
  formatMinuteLabel,
  getResourceDayGrid,
  RESERVATION_TX_OPTIONS,
} from "../reservationService";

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

function setupDefaultResourceMocks(options?: {
  venueIsActive?: boolean;
  rootActive?: boolean;
  leafActive?: boolean;
  resourceAvailable?: boolean;
}) {
  mockTx.resource.findUnique.mockResolvedValue({
    id: "res_bw_1",
    venueId: "venue_bw",
    spaceNodeId: "node_hall_a",
    code: "BW-A01",
    name: "1号塑胶场",
    isAvailable: options?.resourceAvailable ?? true,
    venue: {
      id: "venue_bw",
      slug: "badminton-west",
      name: "西区羽毛球馆",
      isActive: options?.venueIsActive ?? true,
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
      isActive: options?.rootActive ?? true,
    },
    {
      id: "node_hall_a",
      parentId: "node_root",
      name: "A区塑胶馆",
      path: "/badminton-w/hall-a/",
      policyOverride: null,
      isActive: options?.leafActive ?? true,
    },
  ]);
}

describe("ReservationService & CheckinCode 单测", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
    );
  });

  describe("toServiceError 全错误码映射与 checkinCode 生成", () => {
    it("正确映射全部 8 种 DomainErrorCode 到语义化 HTTP 状态码", () => {
      const cases: Array<[DomainError["code"], number]> = [
        ["VALIDATION_ERROR", 400],
        ["USER_BANNED", 403],
        ["CREDIT_INSUFFICIENT", 403],
        ["RESERVATION_OVERLAP", 409],
        ["STATE_TRANSITION_INVALID", 409],
        ["QUOTA_EXCEEDED", 422],
        ["POLICY_VIOLATION", 422],
        ["RESOURCE_UNAVAILABLE", 422],
      ];

      for (const [code, expectedStatus] of cases) {
        const mapped = toServiceError(new DomainError(code, `err-${code}`, "fieldA", { extra: 1 }));
        expect(mapped).toBeInstanceOf(ServiceError);
        expect(mapped.status).toBe(expectedStatus);
        expect(mapped.code).toBe(code);
        expect(mapped.details).toEqual({ field: "fieldA", extra: 1 });
      }
    });

    it("generateCheckinCode 生成 6 位去混淆字符（排除 0/O/1/I）且校验器精准识别", () => {
      expect(CHECKIN_CODE_ALPHABET).toHaveLength(32);
      expect(CHECKIN_CODE_ALPHABET).not.toMatch(/[0O1I]/);

      const deterministic = generateCheckinCode(() => new Uint8Array([0, 1, 31, 32, 63, 255]));
      expect(deterministic).toBe("23Z2ZZ");
      expect(isValidCheckinCode(deterministic)).toBe(true);
      expect(isValidCheckinCode("0O1IAB")).toBe(false);
      expect(isValidCheckinCode("ABC")).toBe(false);

      for (let i = 0; i < 20; i += 1) {
        expect(isValidCheckinCode(generateCheckinCode())).toBe(true);
      }

      expect(formatMinuteLabel(480)).toBe("08:00");
      expect(formatMinuteLabel(1440)).toBe("24:00");
    });
  });

  describe("getResourceDayGrid（00:00 单日时间网格）", () => {
    it("精准输出 PAST / PICKUP / OCCUPIED(含自己) / AVAILABLE 槽位状态与登录用户配额摘要", async () => {
      setupDefaultResourceMocks();
      // 当前时刻 2026-12-16 10:20（槽 8/9 已过去；槽 10=10:00-11:00 剩 40m 可捡漏；槽 18 被自己占用；槽 19 被他人占用）
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 620);

      mockTx.slotOccupancy.findMany.mockResolvedValue([
        { slotIndex: 18, reservation: { id: "res_self", userId: "user_demo_a" } },
        { slotIndex: 19, reservation: { id: "res_other", userId: "user_demo_b" } },
      ]);
      mockTx.user.findUnique.mockResolvedValue({
        id: "user_demo_a",
        creditScore: 98,
        bannedUntil: null,
      });
      mockTx.reservation.findMany.mockResolvedValue([
        {
          id: "res_self",
          venueId: "venue_bw",
          bookingDate: "2026-12-16",
          startAt: shanghaiDateMinuteToUtcDate("2026-12-16", 1080),
          endAt: shanghaiDateMinuteToUtcDate("2026-12-16", 1140),
          quotaCost: 2,
          status: "CONFIRMED",
          holdExpiresAt: null,
          checkinDeadlineAt: shanghaiDateMinuteToUtcDate("2026-12-16", 1095),
          tempLeaveUntil: null,
        },
        {
          // 已过期的 HOLDING：读时应自动投影为 EXPIRED，不计配额与活跃单
          id: "res_expired_hold",
          venueId: "venue_bw",
          bookingDate: "2026-12-16",
          startAt: shanghaiDateMinuteToUtcDate("2026-12-16", 900),
          endAt: shanghaiDateMinuteToUtcDate("2026-12-16", 960),
          quotaCost: 1,
          status: "HOLDING",
          holdExpiresAt: shanghaiDateMinuteToUtcDate("2026-12-16", 610),
          checkinDeadlineAt: shanghaiDateMinuteToUtcDate("2026-12-16", 915),
          tempLeaveUntil: null,
        },
        {
          // 已自然结束的 CHECKED_IN（08:00-09:00）：读时应投影为 COMPLETED，保留配额但不占活跃单
          id: "res_ended_checkin",
          venueId: "venue_bw",
          bookingDate: "2026-12-16",
          startAt: shanghaiDateMinuteToUtcDate("2026-12-16", 480),
          endAt: shanghaiDateMinuteToUtcDate("2026-12-16", 540),
          quotaCost: 1,
          status: "CHECKED_IN",
          holdExpiresAt: null,
          checkinDeadlineAt: shanghaiDateMinuteToUtcDate("2026-12-16", 495),
          tempLeaveUntil: null,
        },
      ]);

      const grid = await getResourceDayGrid({
        resourceId: "res_bw_1",
        bookingDate: "2026-12-16",
        userId: "user_demo_a",
        now,
      });

      expect(grid.slots).toHaveLength(14); // 08:00..22:00 共 14 槽
      expect(grid.slots.find((s) => s.slotIndex === 9)?.status).toBe("PAST");
      expect(grid.slots.find((s) => s.slotIndex === 10)?.status).toBe("PICKUP");
      expect(grid.slots.find((s) => s.slotIndex === 11)?.status).toBe("AVAILABLE");

      const slot18 = grid.slots.find((s) => s.slotIndex === 18);
      expect(slot18?.status).toBe("OCCUPIED");
      expect(slot18?.occupiedBySelf).toBe(true);
      expect(slot18?.cost).toBe(2);
      expect(slot18?.canWaitlist).toBe(true);

      const slot19 = grid.slots.find((s) => s.slotIndex === 19);
      expect(slot19?.status).toBe("OCCUPIED");
      expect(slot19?.occupiedBySelf).toBe(false);

      expect(grid.quotaSummary?.used).toBe(3); // res_self(2) + res_ended_checkin(1); res_expired_hold 排除
      expect(grid.quotaSummary?.remaining).toBe(7);
      expect(grid.quotaSummary?.activeCount).toBe(1); // 仅 res_self 活跃
      expect(grid.quotaSummary?.activeSameVenueRanges).toHaveLength(1);
    });

    it("祖先节点停用时全天槽位标记为 UNAVAILABLE；非法日期返回 400；超窗口日期返回 422", async () => {
      setupDefaultResourceMocks({ rootActive: false });
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 540);
      mockTx.slotOccupancy.findMany.mockResolvedValue([]);

      const grid = await getResourceDayGrid({
        resourceId: "res_bw_1",
        bookingDate: "2026-12-16",
        userId: null,
        now,
      });
      expect(grid.resource.isEffectiveAvailable).toBe(false);
      expect(grid.slots.every((s) => s.status === "UNAVAILABLE")).toBe(true);

      await expect(
        getResourceDayGrid({ resourceId: "res_bw_1", bookingDate: "2026/12/16", now }),
      ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

      await expect(
        getResourceDayGrid({ resourceId: "res_bw_1", bookingDate: "2026-12-30", now }),
      ).rejects.toMatchObject({ status: 422, code: "POLICY_VIOLATION" });
    });
  });

  describe("createReservation（高并发事务锁序、懒清扫与冲突处理）", () => {
    it("严格按固定锁序执行：调优事务 -> User FOR UPDATE -> 前置懒清扫 -> 先插 Reservation -> 再批量插 SlotOccupancy", async () => {
      setupDefaultResourceMocks();
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 600); // 10:00

      // 模拟一个刚过冷却期的用户（信用分 45，bannedUntil === now -> 应自动解封并恢复至 60 分）
      mockTx.$queryRaw.mockResolvedValue([
        { id: "user_demo_a", creditScore: 45, bannedUntil: now },
      ]);
      // 懒清扫的 4 次查询：expiredHoldings / endedCheckIns / expiredTempLeaves / overdueConfirmed
      // + 第 5 次 fetchUserVenueQuotaReservations
      mockTx.reservation.findMany
        .mockResolvedValueOnce([{ id: "old_hold" }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      mockTx.reservation.updateMany.mockResolvedValue({ count: 1 });

      const callOrder: string[] = [];
      mockTx.reservation.create.mockImplementation(async () => {
        callOrder.push("reservation.create");
        return { id: "res_new_1", checkinCode: "7K9M2P", createdAt: now };
      });
      mockTx.slotOccupancy.createMany.mockImplementation(async () => {
        callOrder.push("slotOccupancy.createMany");
        return { count: 2 };
      });

      const result = await createReservation({
        userId: "user_demo_a",
        rawBody: {
          resourceId: "res_bw_1",
          bookingDate: "2026-12-16",
          startSlot: 18,
          endSlot: 19,
        },
        now,
        codeGenerator: () => "7K9M2P",
      });

      expect(mockPrisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        RESERVATION_TX_OPTIONS,
      );
      expect(mockTx.user.update).toHaveBeenCalledWith({
        where: { id: "user_demo_a" },
        data: { bannedUntil: null, creditScore: 60 },
      });
      expect(mockTx.creditLedger.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ delta: 15, balanceAfter: 60, reason: "COOLDOWN_RECOVERY" }),
        }),
      );
      expect(mockTx.slotOccupancy.deleteMany).toHaveBeenCalledWith({
        where: { reservationId: "old_hold" },
      });
      expect(callOrder).toEqual(["reservation.create", "slotOccupancy.createMany"]);
      expect(result.reservation.checkinCode).toBe("7K9M2P");
      expect(result.reservation.quotaCost).toBe(4);
      expect(result.reservation.startLabel).toBe("18:00");
      expect(result.reservation.endLabel).toBe("20:00");
    });

    it("核销码碰撞时自动重试生成；SlotOccupancy 命中 P2002 时回滚并返回 409 SLOT_CONFLICT（附 canWaitlist）", async () => {
      setupDefaultResourceMocks();
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 600); // 10:00
      mockTx.$queryRaw.mockResolvedValue([
        { id: "user_demo_a", creditScore: 100, bannedUntil: null },
      ]);
      mockTx.reservation.findMany.mockResolvedValue([]);

      const codes = ["AAAAAA", "BBBBBB"];
      let idx = 0;
      mockTx.reservation.create
        .mockRejectedValueOnce({
          code: "P2002",
          meta: { target: ["venueId", "checkinCode"] },
        })
        .mockResolvedValueOnce({ id: "res_new_2", checkinCode: "BBBBBB", createdAt: now });

      mockTx.slotOccupancy.createMany.mockRejectedValueOnce({
        code: "P2002",
        meta: { target: ["resourceId", "bookingDate", "slotIndex"] },
      });

      await expect(
        createReservation({
          userId: "user_demo_a",
          rawBody: {
            resourceId: "res_bw_1",
            bookingDate: "2026-12-16",
            startSlot: 18,
            endSlot: 18,
          },
          now,
          codeGenerator: () => codes[idx++],
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: "SLOT_CONFLICT",
        details: expect.objectContaining({ canWaitlist: true }),
      });

      expect(mockTx.reservation.create).toHaveBeenCalledTimes(2);
      expect(mockTx.$executeRawUnsafe.mock.calls.map((c) => c[0])).toEqual([
        "SAVEPOINT sp_checkin_code_0",
        "ROLLBACK TO SAVEPOINT sp_checkin_code_0",
        "RELEASE SAVEPOINT sp_checkin_code_0",
        "SAVEPOINT sp_checkin_code_1",
        "RELEASE SAVEPOINT sp_checkin_code_1",
      ]);
    });

    it("拒绝非法请求体（400）与停用资源（422 RESOURCE_UNAVAILABLE）", async () => {
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 600);

      await expect(
        createReservation({
          userId: "user_demo_a",
          rawBody: {
            resourceId: "res_bw_1",
            bookingDate: "2026-12-16",
            startSlot: 19,
            endSlot: 18,
          },
          now,
        }),
      ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

      setupDefaultResourceMocks({ resourceAvailable: false });
      mockTx.$queryRaw.mockResolvedValue([
        { id: "user_demo_a", creditScore: 100, bannedUntil: null },
      ]);
      mockTx.reservation.findMany.mockResolvedValue([]);

      await expect(
        createReservation({
          userId: "user_demo_a",
          rawBody: {
            resourceId: "res_bw_1",
            bookingDate: "2026-12-16",
            startSlot: 18,
            endSlot: 18,
          },
          now,
        }),
      ).rejects.toMatchObject({ status: 422, code: "RESOURCE_UNAVAILABLE" });
    });

    it("AC-PEN-08: 前置懒清扫接入 PenaltyStrategy——逾期 NO_SHOW 扣分跌破 60 自动封禁并清退 WAITING 候补，拦截本次下单", async () => {
      setupDefaultResourceMocks();
      const now = shanghaiDateMinuteToUtcDate("2026-12-16", 600); // 10:00

      // 当前 75 分，有 1 笔刚自然完工的 CHECKED_IN (+2 -> 77) 和 1 笔逾期未签到 CONFIRMED (-30 -> 47 < 60 封禁!)
      mockTx.$queryRaw.mockResolvedValue([
        { id: "user_demo_a", creditScore: 75, bannedUntil: null },
      ]);
      mockTx.creditLedger.aggregate.mockResolvedValue({ _sum: { delta: 0 } });
      mockTx.reservation.findMany
        .mockResolvedValueOnce([]) // expiredHoldings
        .mockResolvedValueOnce([
          {
            id: "res_done_1",
            checkedInAt: shanghaiDateMinuteToUtcDate("2026-12-16", 480),
            endAt: shanghaiDateMinuteToUtcDate("2026-12-16", 540),
            policySnapshot: BADMINTON_POLICY,
          },
        ]) // endedCheckIns -> +2 (77)
        .mockResolvedValueOnce([]) // expiredTempLeaves
        .mockResolvedValueOnce([
          {
            id: "res_noshow_1",
            policySnapshot: BADMINTON_POLICY,
          },
        ]) // overdueConfirmed -> -30 (47 < 60 封禁)
        .mockResolvedValueOnce([]); // fetchUserVenueQuotaReservations
      mockTx.reservation.updateMany.mockResolvedValue({ count: 1 });

      let txCommitted = false;
      mockPrisma.$transaction.mockImplementationOnce(
        async (fn: (tx: typeof mockTx) => Promise<unknown>) => {
          const res = await fn(mockTx);
          txCommitted = true;
          return res;
        },
      );

      await expect(
        createReservation({
          userId: "user_demo_a",
          rawBody: {
            resourceId: "res_bw_1",
            bookingDate: "2026-12-16",
            startSlot: 18,
            endSlot: 18,
          },
          now,
        }),
      ).rejects.toMatchObject({ status: 403, code: "USER_BANNED" });
      expect(txCommitted).toBe(true);

      // 校验先回血 +2（77），后爽约扣 -30（47）并清退 WAITING 候补单
      expect(mockTx.creditLedger.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          data: expect.objectContaining({
            reservationId: "res_done_1",
            delta: 2,
            balanceAfter: 77,
            reason: "COMPLETED_REWARD",
          }),
        }),
      );
      expect(mockTx.creditLedger.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          data: expect.objectContaining({
            reservationId: "res_noshow_1",
            delta: -30,
            balanceAfter: 47,
            reason: "NO_SHOW_PENALTY",
          }),
        }),
      );
      expect(mockTx.waitlistEntry.updateMany).toHaveBeenCalledWith({
        where: { userId: "user_demo_a", status: "WAITING" },
        data: { status: "CANCELLED" },
      });
    });
  });
});
