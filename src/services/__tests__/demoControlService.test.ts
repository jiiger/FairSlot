import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockTx = vi.hoisted(() => ({
  slotOccupancy: { deleteMany: vi.fn() },
  creditLedger: { deleteMany: vi.fn() },
  reservation: { deleteMany: vi.fn() },
  waitlistEntry: { deleteMany: vi.fn() },
  resource: { deleteMany: vi.fn() },
  spaceNode: { deleteMany: vi.fn() },
  venue: { deleteMany: vi.fn() },
  user: { deleteMany: vi.fn() },
  systemConfig: { deleteMany: vi.fn() },
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
}));

const mockClock = vi.hoisted(() => ({
  getDbClock: vi.fn(),
  advanceVirtualClock: vi.fn(),
  readVirtualClockOffsetMs: vi.fn(),
}));

const mockSweepExpired = vi.hoisted(() => vi.fn());
const mockSeedDatabase = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/clock", () => mockClock);

vi.mock("../sweepService", () => ({
  sweepExpiredEntities: mockSweepExpired,
}));

vi.mock("@/lib/seed", () => ({
  SEED_USER_IDS: ["user_demo_a", "user_demo_b", "user_demo_admin"],
  SEED_VENUE_IDS: ["venue_badminton_west", "venue_central_library", "venue_underground_parking"],
  SEED_SPACE_NODE_IDS: ["node_bm_root"],
  SEED_RESOURCE_IDS: ["res_bm_a1"],
  SEED_LAYOUT_KEYS: ["space_layout:node_bm_hall_a"],
  seedDatabase: mockSeedDatabase,
}));

import { POST as postAdvanceRoute } from "@/app/api/demo/clock/advance/route";
import { POST as postResetRoute } from "@/app/api/demo/reset/route";
import {
  advanceDemoClock,
  getDemoClockStatus,
  resetDemoEnvironment,
} from "../demoControlService";

const BASE_NOW = new Date("2026-12-17T02:00:00.000Z"); // 10:00+08:00
const ADVANCED_NOW = new Date("2026-12-17T02:30:00.000Z"); // 10:30+08:00

describe("DemoControlService 与 DEMO_PIN 双重门禁路由单测 (AC-DEMO-01 / AC-DEMO-02)", () => {
  const originalSwitch = process.env.ENABLE_DEMO_SWITCH;
  const originalPin = process.env.DEMO_PIN;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env.ENABLE_DEMO_SWITCH = originalSwitch;
    process.env.DEMO_PIN = originalPin;
  });

  it("getDemoClockStatus 返回规范上海时间与偏移分钟数", async () => {
    mockClock.getDbClock.mockResolvedValue({
      now: () => ADVANCED_NOW,
      getOffsetMs: () => 30 * 60_000,
    });

    const status = await getDemoClockStatus();
    expect(status.shanghaiDate).toBe("2026-12-17");
    expect(status.shanghaiTime).toBe("10:30");
    expect(status.offsetMinutes).toBe(30);
    expect(status.demoPinRequired).toBe(true);
  });

  it("advanceDemoClock 拒绝非正数快进，合法快进后自动触发幂等清扫", async () => {
    await expect(advanceDemoClock({ rawBody: { deltaMinutes: 0 } })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });
    await expect(advanceDemoClock({ rawBody: { deltaMinutes: -60 } })).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
    });

    mockClock.advanceVirtualClock.mockResolvedValue({
      previousOffsetMs: 0,
      currentOffsetMs: 30 * 60_000,
      now: ADVANCED_NOW,
    });
    mockSweepExpired.mockResolvedValue({
      serverNow: ADVANCED_NOW.toISOString(),
      cooldownRecoveredUsers: 0,
      expiredHoldings: 1,
      completedCheckIns: 0,
      completedTempLeaves: 0,
      noShowTempLeaves: 0,
      noShowConfirmed: 1,
      expiredWaitlists: 0,
      waitlistOffersCreated: 1,
    });

    const res = await advanceDemoClock({ rawBody: { deltaMinutes: 30 } });
    expect(mockClock.advanceVirtualClock).toHaveBeenCalledWith(30);
    expect(mockSweepExpired).toHaveBeenCalledWith({ now: ADVANCED_NOW, limit: 100 });
    expect(res.offsetMinutes).toBe(30);
    expect(res.sweepSummary?.noShowConfirmed).toBe(1);
    expect(res.sweepSummary?.waitlistOffersCreated).toBe(1);
  });

  it("resetDemoEnvironment 按外键安全顺序清空并重刷种子库，同时将虚拟时钟偏移归零", async () => {
    mockClock.readVirtualClockOffsetMs.mockResolvedValue(90 * 60_000);
    mockTx.slotOccupancy.deleteMany.mockResolvedValue({ count: 5 });
    mockTx.creditLedger.deleteMany.mockResolvedValue({ count: 4 });
    mockTx.reservation.deleteMany.mockResolvedValue({ count: 3 });
    mockTx.waitlistEntry.deleteMany.mockResolvedValue({ count: 2 });
    mockTx.resource.deleteMany.mockResolvedValue({ count: 4 });
    mockTx.spaceNode.deleteMany.mockResolvedValue({ count: 3 });
    mockTx.venue.deleteMany.mockResolvedValue({ count: 1 });
    mockTx.user.deleteMany.mockResolvedValue({ count: 0 });
    mockTx.systemConfig.deleteMany.mockResolvedValue({ count: 1 });

    mockSeedDatabase.mockResolvedValue({
      users: 3,
      venues: 3,
      spaceNodes: 24,
      resources: 24,
    });
    mockClock.getDbClock.mockResolvedValue({
      now: () => BASE_NOW,
      getOffsetMs: () => 0,
    });

    const res = await resetDemoEnvironment({});
    expect(res.cleared.reservations).toBe(3);
    expect(res.cleared.customVenues).toBe(1);
    expect(res.cleared.customLayouts).toBe(1);
    expect(mockSeedDatabase).toHaveBeenCalledWith({
      resetClock: true,
      resetDemoUsers: true,
    });
    expect(res.clockReset).toEqual({
      previousOffsetMs: 90 * 60_000,
      currentOffsetMs: 0,
    });
    expect(res.shanghaiTime).toBe("10:00");
  });

  it("高危路由 /api/demo/clock/advance 与 /api/demo/reset 严格受 ENABLE_DEMO_SWITCH + DEMO_PIN 双重保护", async () => {
    // 1. 总开关关闭 -> 403 FORBIDDEN
    process.env.ENABLE_DEMO_SWITCH = "false";
    process.env.DEMO_PIN = "202688";
    const respOff = await postAdvanceRoute(
      new Request("http://localhost/api/demo/clock/advance", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-demo-pin": "202688" },
        body: JSON.stringify({ deltaMinutes: 15 }),
      }),
    );
    expect(respOff.status).toBe(403);
    expect((await respOff.json()).error.code).toBe("FORBIDDEN");

    // 2. 总开关开启但 PIN 错误 -> 403 DEMO_PIN_REQUIRED
    process.env.ENABLE_DEMO_SWITCH = "true";
    const respBadPin = await postResetRoute(
      new Request("http://localhost/api/demo/reset", {
        method: "POST",
        headers: { "x-demo-pin": "000000" },
      }),
    );
    expect(respBadPin.status).toBe(403);
    expect((await respBadPin.json()).error.code).toBe("DEMO_PIN_REQUIRED");

    // 3. 正确 PIN 放行
    mockClock.advanceVirtualClock.mockResolvedValue({
      previousOffsetMs: 0,
      currentOffsetMs: 15 * 60_000,
      now: ADVANCED_NOW,
    });
    mockSweepExpired.mockResolvedValue({
      serverNow: ADVANCED_NOW.toISOString(),
      cooldownRecoveredUsers: 0,
      expiredHoldings: 0,
      completedCheckIns: 0,
      completedTempLeaves: 0,
      noShowTempLeaves: 0,
      noShowConfirmed: 0,
      expiredWaitlists: 0,
      waitlistOffersCreated: 0,
    });
    const respOk = await postAdvanceRoute(
      new Request("http://localhost/api/demo/clock/advance", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-demo-pin": "202688" },
        body: JSON.stringify({ deltaMinutes: 15 }),
      }),
    );
    expect(respOk.status).toBe(200);
    expect((await respOk.json()).ok).toBe(true);
  });
});
