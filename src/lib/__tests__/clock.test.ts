import { describe, expect, it } from "vitest";
import {
  FixedClock,
  MAX_ADVANCE_MINUTES_PER_STEP,
  OffsetClock,
  VIRTUAL_CLOCK_OFFSET_KEY,
  advanceVirtualClock,
  getDbClock,
  parseClockOffsetMs,
  resetVirtualClock,
  type ClockDbClient,
} from "../clock";

function createInMemoryClockDb(initialValue?: string): {
  db: ClockDbClient;
  store: Map<string, { value: string; updatedAt: Date }>;
} {
  const store = new Map<string, { value: string; updatedAt: Date }>();
  if (initialValue !== undefined) {
    store.set(VIRTUAL_CLOCK_OFFSET_KEY, {
      value: initialValue,
      updatedAt: new Date("2026-12-14T00:00:00.000Z"),
    });
  }

  const db = {
    systemConfig: {
      findUnique: async ({ where }: { where: { key: string } }) => {
        const entry = store.get(where.key);
        return entry ? { value: entry.value } : null;
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { key: string; value: string; updatedAt: Date };
        update: { value: string; updatedAt: Date };
      }) => {
        const next = store.has(where.key)
          ? { value: update.value, updatedAt: update.updatedAt }
          : { value: create.value, updatedAt: create.updatedAt };
        store.set(where.key, next);
        return { key: where.key, ...next };
      },
    },
  } as unknown as ClockDbClient;

  return { db, store };
}

describe("src/lib/clock (DbClock 虚拟时钟基础设施)", () => {
  const baseRealMs = Date.parse("2026-12-14T00:00:00.000Z"); // 北京 08:00:00
  const fixedRealNow = () => baseRealMs;

  it("FixedClock 返回确定性时间快照并拦截非法 Date", () => {
    const clock = new FixedClock(new Date(baseRealMs));
    expect(clock.now().toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(() => new FixedClock(new Date(Number.NaN))).toThrow(RangeError);
  });

  it("OffsetClock 按非负偏移量计算当前时间并拒绝负数/小数", () => {
    const clock = new OffsetClock(15 * 60 * 1000, fixedRealNow);
    expect(clock.getOffsetMs()).toBe(900_000);
    expect(clock.now().toISOString()).toBe("2026-12-14T00:15:00.000Z");

    expect(() => new OffsetClock(-1, fixedRealNow)).toThrow(RangeError);
    expect(() => new OffsetClock(1.5, fixedRealNow)).toThrow(RangeError);
  });

  it("parseClockOffsetMs 兼容空值并拦截负值与非法字符串", () => {
    expect(parseClockOffsetMs(null)).toBe(0);
    expect(parseClockOffsetMs(undefined)).toBe(0);
    expect(parseClockOffsetMs("")).toBe(0);
    expect(parseClockOffsetMs("3600000")).toBe(3_600_000);

    expect(() => parseClockOffsetMs("-60000")).toThrow(RangeError);
    expect(() => parseClockOffsetMs("abc")).toThrow(RangeError);
    expect(() => parseClockOffsetMs("999999999999999999999")).toThrow(RangeError);
  });

  it("getDbClock / advanceVirtualClock / resetVirtualClock 满足单调正向快进与重置归零", async () => {
    const { db, store } = createInMemoryClockDb();

    // 初始无记录时偏移为 0
    const initialClock = await getDbClock(db, fixedRealNow);
    expect(initialClock.getOffsetMs()).toBe(0);
    expect(initialClock.now().toISOString()).toBe("2026-12-14T00:00:00.000Z");

    // 第一次快进 +20 分钟
    const step1 = await advanceVirtualClock(20, { db, realNowProvider: fixedRealNow });
    expect(step1.previousOffsetMs).toBe(0);
    expect(step1.currentOffsetMs).toBe(20 * 60 * 1000);
    expect(step1.now.toISOString()).toBe("2026-12-14T00:20:00.000Z");

    // 第二次叠加快进 +40 分钟 => 总偏移 60 分钟
    const step2 = await advanceVirtualClock(40, { db, realNowProvider: fixedRealNow });
    expect(step2.previousOffsetMs).toBe(20 * 60 * 1000);
    expect(step2.currentOffsetMs).toBe(60 * 60 * 1000);
    expect(step2.now.toISOString()).toBe("2026-12-14T01:00:00.000Z");

    const updatedClock = await getDbClock(db, fixedRealNow);
    expect(updatedClock.now().toISOString()).toBe("2026-12-14T01:00:00.000Z");
    expect(store.get(VIRTUAL_CLOCK_OFFSET_KEY)?.value).toBe(String(60 * 60 * 1000));

    // 严禁倒退、0 分钟、小数或超上限快进
    await expect(advanceVirtualClock(0, { db })).rejects.toThrow(RangeError);
    await expect(advanceVirtualClock(-10, { db })).rejects.toThrow(RangeError);
    await expect(advanceVirtualClock(1.5, { db })).rejects.toThrow(RangeError);
    await expect(
      advanceVirtualClock(MAX_ADVANCE_MINUTES_PER_STEP + 1, { db }),
    ).rejects.toThrow(RangeError);

    // 演示一键重置归零
    const resetRes = await resetVirtualClock({ db, realNowProvider: fixedRealNow });
    expect(resetRes.previousOffsetMs).toBe(60 * 60 * 1000);
    expect(resetRes.currentOffsetMs).toBe(0);
    expect(resetRes.now.toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(store.get(VIRTUAL_CLOCK_OFFSET_KEY)?.value).toBe("0");
  });
});
