import type { Prisma } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import type { SlotReleasedEvent } from "@/domain/events";
import { shanghaiDateMinuteToUtcDate } from "@/domain/time/shanghaiTime";
import { runInSavepoint, SavepointEventBus } from "../eventBus";

function createMockTx() {
  const executedSql: string[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn(async (sql: string) => {
      executedSql.push(sql);
      return 0;
    }),
  } as unknown as Prisma.TransactionClient;
  return { tx, executedSql };
}

function makeSlotReleasedEvent(): SlotReleasedEvent {
  return {
    type: "SLOT_RELEASED",
    venueId: "venue_bw",
    resourceId: "res_bw_1",
    bookingDate: "2026-12-16",
    releasedStartSlot: 11,
    releasedEndSlot: 11,
    occurredAt: shanghaiDateMinuteToUtcDate("2026-12-16", 540),
  };
}

describe("SavepointEventBus & runInSavepoint（同事务异常隔离）", () => {
  it("成功执行时按序发出 SAVEPOINT -> 业务回调 -> RELEASE SAVEPOINT", async () => {
    const { tx, executedSql } = createMockTx();

    const result = await runInSavepoint(tx, "test_ok", async () => "done");

    expect(result).toEqual({ ok: true, value: "done" });
    expect(executedSql).toHaveLength(2);
    expect(executedSql[0]).toMatch(/^SAVEPOINT sp_test_ok_\d+$/);
    expect(executedSql[1]).toMatch(/^RELEASE SAVEPOINT sp_test_ok_\d+$/);
  });

  it("回调抛错时强制执行 ROLLBACK TO SAVEPOINT + RELEASE SAVEPOINT 且不向外抛异常", async () => {
    const { tx, executedSql } = createMockTx();
    const boom = new Error("simulated DB failure");

    const result = await runInSavepoint(tx, "test-fail!", async () => {
      throw boom;
    });

    expect(result).toEqual({ ok: false, error: boom });
    expect(executedSql).toHaveLength(3);
    expect(executedSql[0]).toMatch(/^SAVEPOINT sp_test_fail__\d+$/);
    expect(executedSql[1]).toMatch(/^ROLLBACK TO SAVEPOINT sp_test_fail__\d+$/);
    expect(executedSql[2]).toMatch(/^RELEASE SAVEPOINT sp_test_fail__\d+$/);
  });

  it("SavepointEventBus 中前置订阅者抛错仅回滚其自身 SAVEPOINT，不影响后续订阅者与外层事务", async () => {
    const { tx, executedSql } = createMockTx();
    const bus = new SavepointEventBus();
    const receivedBySecond: SlotReleasedEvent[] = [];

    const unsub1 = bus.subscribe("SLOT_RELEASED", async () => {
      throw new Error("handler-1-crash");
    });
    bus.subscribe("SLOT_RELEASED", async (_tx, event) => {
      receivedBySecond.push(event);
    });

    const event = makeSlotReleasedEvent();
    const summary = await bus.dispatch(tx, event);

    expect(summary.dispatched).toBe(2);
    expect(summary.succeeded).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.errors).toHaveLength(1);
    expect(receivedBySecond).toEqual([event]);
    expect(executedSql.some((sql) => sql.startsWith("ROLLBACK TO SAVEPOINT"))).toBe(true);
    expect(executedSql.filter((sql) => sql.startsWith("RELEASE SAVEPOINT"))).toHaveLength(2);

    // 取消订阅与清空
    unsub1();
    const summary2 = await bus.dispatch(tx, event);
    expect(summary2.dispatched).toBe(1);
    expect(summary2.succeeded).toBe(1);

    bus.clear("SLOT_RELEASED");
    const summary3 = await bus.dispatch(tx, event);
    expect(summary3).toEqual({ dispatched: 0, succeeded: 0, failed: 0, errors: [] });
  });
});
