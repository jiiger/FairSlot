import { addShanghaiDays, formatShanghaiDate } from "@/domain/time/shanghaiTime";
import { getDbClock } from "@/lib/clock";
import { prisma } from "@/lib/prisma";
import { seedDatabase } from "@/lib/seed";
import { cancelReservation } from "@/services/checkInService";
import { ServiceError } from "@/services/errors";
import { createReservation } from "@/services/reservationService";
import { sweepExpiredEntities } from "@/services/sweepService";
import { joinWaitlist } from "@/services/waitlistService";

interface ScenarioResult {
  name: string;
  passed: boolean;
  durationMs: number;
  metrics: Record<string, number | string | boolean>;
}

function isDeadlockError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("40P01") || msg.toLowerCase().includes("deadlock");
}

function assertCondition(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function createStressUsers(prefix: string, count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, (_, idx) => `${prefix}_${String(idx).padStart(3, "0")}`);
  await prisma.user.createMany({
    data: ids.map((id) => ({
      id,
      email: `${id}@stress.fairslot.local`,
      name: `压测用户 ${id}`,
      passwordHash: "stress_placeholder_hash",
      role: "USER",
      creditScore: 100,
    })),
    skipDuplicates: true,
  });
  return ids;
}

async function cleanupStressData(runTag: string): Promise<void> {
  const users = await prisma.user.findMany({
    where: { id: { startsWith: runTag } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);
  if (userIds.length === 0) return;

  await prisma.$transaction(async (tx) => {
    await tx.slotOccupancy.deleteMany({
      where: { reservation: { userId: { in: userIds } } },
    });
    await tx.creditLedger.deleteMany({
      where: { userId: { in: userIds } },
    });
    await tx.reservation.deleteMany({
      where: { userId: { in: userIds } },
    });
    await tx.waitlistEntry.deleteMany({
      where: { userId: { in: userIds } },
    });
    await tx.user.deleteMany({
      where: { id: { in: userIds } },
    });
  });
}

async function main(): Promise<void> {
  const runTag = `stress_${Date.now()}`;
  const results: ScenarioResult[] = [];
  let totalDeadlocks = 0;

  console.log(`[FairSlot Stress] 初始化确定性测试基线 (runTag=${runTag})...`);
  await seedDatabase({ resetClock: false, resetDemoUsers: false });

  const clock = await getDbClock();
  const baseNow = clock.now();
  const bookingDate = addShanghaiDays(formatShanghaiDate(baseNow), 2);

  const venue = await prisma.venue.findUniqueOrThrow({
    where: { slug: "badminton-west" },
    include: {
      resources: {
        where: { isAvailable: true },
        orderBy: { code: "asc" },
      },
    },
  });
  assertCondition(venue.resources.length >= 4, "西区羽毛球馆至少需要 4 片可用场地");

  const [res1, res2, res3, res4] = venue.resources;

  try {
    // =========================================================================
    // 场景 1：100 并发抢同一资源同一时间槽（防超卖 / SlotOccupancy 唯一约束）
    // =========================================================================
    {
      const raceUsers = await createStressUsers(`${runTag}_race`, 100);
      const t0 = performance.now();
      const outcomes = await Promise.allSettled(
        raceUsers.map((userId) =>
          createReservation({
            userId,
            rawBody: {
              resourceId: res1.id,
              bookingDate,
              startSlot: 10,
              endSlot: 10,
            },
            now: baseNow,
          }),
        ),
      );
      const durationMs = Math.round(performance.now() - t0);

      let succeeded = 0;
      let slotConflict = 0;
      let otherErrors = 0;
      const sampleErrors: string[] = [];

      for (const outcome of outcomes) {
        if (outcome.status === "fulfilled") {
          succeeded += 1;
        } else {
          if (isDeadlockError(outcome.reason)) totalDeadlocks += 1;
          if (outcome.reason instanceof ServiceError && outcome.reason.code === "SLOT_CONFLICT") {
            slotConflict += 1;
          } else {
            otherErrors += 1;
            if (sampleErrors.length < 3) {
              sampleErrors.push(
                outcome.reason instanceof Error
                  ? `${outcome.reason.name}: ${outcome.reason.message}`
                  : String(outcome.reason),
              );
            }
          }
        }
      }

      const dbOccupancyCount = await prisma.slotOccupancy.count({
        where: {
          resourceId: res1.id,
          bookingDate,
          slotIndex: 10,
        },
      });
      const dbActiveResCount = await prisma.reservation.count({
        where: {
          resourceId: res1.id,
          bookingDate,
          startSlot: 10,
          status: { in: ["HOLDING", "CONFIRMED", "CHECKED_IN", "TEMP_LEAVE"] },
        },
      });

      assertCondition(succeeded === 1, `场景 1 期望精确 1 笔成功，实际 ${succeeded}`);
      assertCondition(
        slotConflict === 99,
        `场景 1 期望 99 笔 SLOT_CONFLICT，实际 ${slotConflict}（otherErrors=${otherErrors}: ${sampleErrors.join("; ")}）`,
      );
      assertCondition(otherErrors === 0, `场景 1 存在非预期错误: ${sampleErrors.join("; ")}`);
      assertCondition(dbOccupancyCount === 1, `场景 1 DB SlotOccupancy 期望 1，实际 ${dbOccupancyCount}`);
      assertCondition(dbActiveResCount === 1, `场景 1 DB 活跃订单期望 1，实际 ${dbActiveResCount}`);

      results.push({
        name: "S1: 100 并发抢同资源同槽位（防超卖）",
        passed: true,
        durationMs,
        metrics: {
          concurrency: 100,
          succeeded,
          slotConflict,
          otherErrors,
          dbOccupancyCount,
          dbActiveResCount,
        },
      });
    }

    // =========================================================================
    // 场景 2：单用户并发跨资源跨槽抢座（User FOR UPDATE 防配额与活跃单击穿）
    // =========================================================================
    {
      const [quotaUser10, quotaUser30] = await createStressUsers(`${runTag}_quota`, 2);
      // 保留 res4 供场景 3 独立独占，避免历史压测残留跨场景干扰
      const resourcePool = [res1, res2, res3];
      const slotPool = [8, 9, 11, 12, 13, 14, 15, 16];
      const allowedRejectCodes = new Set([
        "QUOTA_EXCEEDED",
        "RESERVATION_OVERLAP",
        "SLOT_CONFLICT",
      ]);
      const isTxTimeout = (err: unknown): boolean => {
        const msg = err instanceof Error ? err.message : String(err);
        const code = (err as { code?: string })?.code;
        return (
          code === "P2028" ||
          msg.includes("Transaction already closed") ||
          msg.includes("Transaction not found") ||
          msg.includes("Unable to start a transaction")
        );
      };

      // 2a: 单用户 10 并发（验证全量在 15s 事务窗内完成：精确 2 成功 + 8 业务拦截）
      const t0 = performance.now();
      const outcomes10 = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          createReservation({
            userId: quotaUser10!,
            rawBody: {
              resourceId: resourcePool[i % resourcePool.length]!.id,
              bookingDate,
              startSlot: slotPool[i % slotPool.length]!,
              endSlot: slotPool[i % slotPool.length]!,
            },
            now: baseNow,
          }),
        ),
      );

      let s10Ok = 0;
      let s10Rejected = 0;
      let s10Timeout = 0;
      let s10Other = 0;
      for (const o of outcomes10) {
        if (o.status === "fulfilled") {
          s10Ok += 1;
        } else {
          if (isDeadlockError(o.reason)) totalDeadlocks += 1;
          if (o.reason instanceof ServiceError && allowedRejectCodes.has(o.reason.code)) {
            s10Rejected += 1;
          } else if (isTxTimeout(o.reason)) {
            s10Timeout += 1;
          } else {
            s10Other += 1;
          }
        }
      }

      // 2b: 单用户 30 并发极限冲击（验证 User FOR UPDATE 严格串行、零超发、超时安全熔断）
      const bookingDateQuota30 = addShanghaiDays(bookingDate, 2);
      const outcomes30 = await Promise.allSettled(
        Array.from({ length: 30 }, (_, i) =>
          createReservation({
            userId: quotaUser30!,
            rawBody: {
              resourceId: resourcePool[i % resourcePool.length]!.id,
              bookingDate: bookingDateQuota30,
              startSlot: slotPool[i % slotPool.length]!,
              endSlot: slotPool[i % slotPool.length]!,
            },
            now: baseNow,
          }),
        ),
      );
      const durationMs = Math.round(performance.now() - t0);

      let s30Ok = 0;
      let s30Rejected = 0;
      let s30Timeout = 0;
      let s30Other = 0;
      for (const o of outcomes30) {
        if (o.status === "fulfilled") {
          s30Ok += 1;
        } else {
          if (isDeadlockError(o.reason)) totalDeadlocks += 1;
          if (o.reason instanceof ServiceError && allowedRejectCodes.has(o.reason.code)) {
            s30Rejected += 1;
          } else if (isTxTimeout(o.reason)) {
            s30Timeout += 1;
          } else {
            s30Other += 1;
          }
        }
      }

      const [dbActive10, dbActive30] = await Promise.all([
        prisma.reservation.findMany({
          where: {
            userId: quotaUser10!,
            status: { in: ["HOLDING", "CONFIRMED", "CHECKED_IN", "TEMP_LEAVE"] },
          },
          select: { id: true, quotaCost: true },
        }),
        prisma.reservation.findMany({
          where: {
            userId: quotaUser30!,
            status: { in: ["HOLDING", "CONFIRMED", "CHECKED_IN", "TEMP_LEAVE"] },
          },
          select: { id: true, quotaCost: true },
        }),
      ]);
      const cost10 = dbActive10.reduce((sum, r) => sum + r.quotaCost, 0);
      const cost30 = dbActive30.reduce((sum, r) => sum + r.quotaCost, 0);

      assertCondition(s10Ok === 2, `场景 2a 期望成功 2 笔，实际 ${s10Ok}`);
      assertCondition(s10Other === 0, `场景 2a 存在 ${s10Other} 个非预期错误`);
      assertCondition(dbActive10.length === 2 && cost10 <= 10, `场景 2a DB 超发: ${dbActive10.length}/${cost10}`);
      assertCondition(s30Ok === 2, `场景 2b 期望成功 2 笔，实际 ${s30Ok}`);
      assertCondition(s30Other === 0, `场景 2b 存在 ${s30Other} 个非预期错误`);
      assertCondition(dbActive30.length === 2 && cost30 <= 10, `场景 2b DB 超发: ${dbActive30.length}/${cost30}`);

      results.push({
        name: "S2: 单用户 10+30 并发跨槽抢座（User FOR UPDATE 防配额与活跃单击穿）",
        passed: true,
        durationMs,
        metrics: {
          burst10: `${s10Ok} ok / ${s10Rejected} bizReject / ${s10Timeout} lockTimeout`,
          burst30: `${s30Ok} ok / ${s30Rejected} bizReject / ${s30Timeout} lockTimeout`,
          dbActive10: dbActive10.length,
          dbActive30: dbActive30.length,
          maxQuotaCost: Math.max(cost10, cost30),
          unexpectedErrors: s10Other + s30Other,
        },
      });
    }

    // =========================================================================
    // 场景 3：30 并发同时清扫同一逾期爽约单（CAS 幂等零重复扣分）
    // =========================================================================
    {
      const [sweepUserId] = await createStressUsers(`${runTag}_sweep`, 1);
      const bookingDateSweep = addShanghaiDays(bookingDate, 3);
      const created = await createReservation({
        userId: sweepUserId,
        rawBody: {
          resourceId: res4.id,
          bookingDate: bookingDateSweep,
          startSlot: 17,
          endSlot: 17,
        },
        now: baseNow,
      });

      const deadline = new Date(created.reservation.checkinDeadlineAt);
      const overdueNow = new Date(deadline.getTime() + 5 * 60_000);

      const t0 = performance.now();
      const outcomes = await Promise.allSettled(
        Array.from({ length: 30 }, () =>
          sweepExpiredEntities({
            now: overdueNow,
            resourceId: res4.id,
            limit: 50,
          }),
        ),
      );
      const durationMs = Math.round(performance.now() - t0);

      let totalMarkedNoShow = 0;
      let otherErrors = 0;

      for (const outcome of outcomes) {
        if (outcome.status === "fulfilled") {
          totalMarkedNoShow += outcome.value.noShowConfirmed;
        } else {
          if (isDeadlockError(outcome.reason)) totalDeadlocks += 1;
          otherErrors += 1;
        }
      }

      const [updatedRes, updatedUser, ledgerRows] = await Promise.all([
        prisma.reservation.findUniqueOrThrow({ where: { id: created.reservation.id } }),
        prisma.user.findUniqueOrThrow({ where: { id: sweepUserId } }),
        prisma.creditLedger.findMany({
          where: { userId: sweepUserId, reason: "NO_SHOW_PENALTY" },
        }),
      ]);

      assertCondition(otherErrors === 0, `场景 3 存在 ${otherErrors} 个非预期错误`);
      assertCondition(
        totalMarkedNoShow === 1,
        `场景 3 30 并发清扫应仅累计 1 次爽约变更，实际 ${totalMarkedNoShow}`,
      );
      assertCondition(
        updatedRes.status === "NO_SHOW",
        `场景 3 订单状态应为 NO_SHOW，实际 ${updatedRes.status}`,
      );
      assertCondition(
        ledgerRows.length === 1,
        `场景 3 信用扣分流水应精确为 1 条，实际 ${ledgerRows.length}`,
      );
      const expectedNoShowPenalty = (venue.defaultPolicy as { credit: { noShowPenalty: number } }).credit
        .noShowPenalty;
      const expectedScore = Math.max(0, 100 - expectedNoShowPenalty);
      assertCondition(
        updatedUser.creditScore === expectedScore,
        `场景 3 用户信用分应精确扣 ${expectedNoShowPenalty} 分至 ${expectedScore}，实际 ${updatedUser.creditScore}`,
      );

      results.push({
        name: "S3: 30 并发清扫同一逾期单（CAS 零重复扣分）",
        passed: true,
        durationMs,
        metrics: {
          concurrency: 30,
          totalMarkedNoShow,
          creditLedgerRows: ledgerRows.length,
          finalCreditScore: updatedUser.creditScore,
          otherErrors,
        },
      });
    }

    // =========================================================================
    // 场景 4：高并发退订触发 Savepoint 候补递补交接 + 外部抢槽拦截 + 超时顺延
    // =========================================================================
    {
      const [holderId] = await createStressUsers(`${runTag}_wlholder`, 1);
      const waitlistUsers = await createStressUsers(`${runTag}_wlq`, 6);
      const racerUsers = await createStressUsers(`${runTag}_wlrace`, 12);

      const bookingDateWl = addShanghaiDays(bookingDate, 1);
      const held = await createReservation({
        userId: holderId,
        rawBody: {
          resourceId: res3.id,
          bookingDate: bookingDateWl,
          startSlot: 18,
          endSlot: 18,
        },
        now: baseNow,
      });

      // 按顺序加入 6 位候补，确保 FIFO 队首为 waitlistUsers[0]，次位为 waitlistUsers[1]
      for (const wlUserId of waitlistUsers) {
        await joinWaitlist({
          userId: wlUserId,
          rawBody: {
            resourceId: res3.id,
            bookingDate: bookingDateWl,
            startSlot: 18,
            endSlot: 18,
          },
          now: baseNow,
        });
      }

      const t0 = performance.now();
      const [cancelOutcome, ...raceAndSweepOutcomes] = await Promise.allSettled([
        cancelReservation({
          reservationId: held.reservation.id,
          actorUserId: holderId,
          actorRole: "USER",
          rawBody: { reason: "USER_CANCELLED" },
          now: baseNow,
        }),
        ...racerUsers.map((uid) =>
          createReservation({
            userId: uid,
            rawBody: {
              resourceId: res3.id,
              bookingDate: bookingDateWl,
              startSlot: 18,
              endSlot: 18,
            },
            now: baseNow,
          }),
        ),
        ...Array.from({ length: 8 }, () =>
          sweepExpiredEntities({
            now: baseNow,
            resourceId: res3.id,
            limit: 20,
          }),
        ),
      ]);

      assertCondition(
        cancelOutcome.status === "fulfilled",
        `场景 4 持单人退订失败: ${cancelOutcome.status === "rejected" ? String(cancelOutcome.reason) : ""}`,
      );

      let racerStolenCount = 0;
      let otherErrors = 0;
      for (let i = 0; i < raceAndSweepOutcomes.length; i += 1) {
        const o = raceAndSweepOutcomes[i]!;
        const isRacer = i < racerUsers.length;
        if (o.status === "fulfilled") {
          if (isRacer) racerStolenCount += 1;
        } else {
          if (isDeadlockError(o.reason)) totalDeadlocks += 1;
          if (!(isRacer && o.reason instanceof ServiceError && o.reason.code === "SLOT_CONFLICT")) {
            otherErrors += 1;
          }
        }
      }

      const holdingAfterCancel = await prisma.reservation.findMany({
        where: {
          resourceId: res3.id,
          bookingDate: bookingDateWl,
          startSlot: 18,
          status: "HOLDING",
        },
      });
      assertCondition(racerStolenCount === 0, `场景 4 外部并发抢槽不应截胡候补，实际 ${racerStolenCount}`);
      assertCondition(
        holdingAfterCancel.length === 1,
        `场景 4 退订后应精确生成 1 笔 HOLDING 单，实际 ${holdingAfterCancel.length}`,
      );
      assertCondition(
        holdingAfterCancel[0]!.userId === waitlistUsers[0],
        `场景 4 HOLDING 应交接给 FIFO 队首 ${waitlistUsers[0]}，实际 ${holdingAfterCancel[0]!.userId}`,
      );

      // 推进时间超过 10 分钟预锁上限，20 并发清扫验证自动顺延至次位 waitlistUsers[1]
      const holdExpiresAt = holdingAfterCancel[0]!.holdExpiresAt;
      assertCondition(holdExpiresAt !== null, "HOLDING 缺少 holdExpiresAt");
      const afterHoldNow = new Date(
        Math.min(
          holdExpiresAt!.getTime() + 60_000,
          holdingAfterCancel[0]!.startAt.getTime() - 30 * 60_000,
        ),
      );

      const rolloverOutcomes = await Promise.allSettled(
        Array.from({ length: 20 }, () =>
          sweepExpiredEntities({
            now: afterHoldNow,
            resourceId: res3.id,
            limit: 20,
          }),
        ),
      );
      const durationMs = Math.round(performance.now() - t0);

      let expiredHoldingsSum = 0;
      let offersCreatedSum = 0;
      for (const o of rolloverOutcomes) {
        if (o.status === "fulfilled") {
          expiredHoldingsSum += o.value.expiredHoldings;
          offersCreatedSum += o.value.waitlistOffersCreated;
        } else {
          if (isDeadlockError(o.reason)) totalDeadlocks += 1;
          otherErrors += 1;
        }
      }

      const holdingAfterRollover = await prisma.reservation.findMany({
        where: {
          resourceId: res3.id,
          bookingDate: bookingDateWl,
          startSlot: 18,
          status: "HOLDING",
        },
      });

      assertCondition(otherErrors === 0, `场景 4 存在 ${otherErrors} 个非预期错误`);
      assertCondition(
        expiredHoldingsSum === 1,
        `场景 4 20 并发顺延清扫应精确过期 1 笔预锁，实际 ${expiredHoldingsSum}`,
      );
      assertCondition(
        offersCreatedSum === 1,
        `场景 4 20 并发顺延清扫应精确递补 1 次，实际 ${offersCreatedSum}`,
      );
      assertCondition(
        holdingAfterRollover.length === 1 && holdingAfterRollover[0]!.userId === waitlistUsers[1],
        `场景 4 顺延后应精确交接给次位候补 ${waitlistUsers[1]}`,
      );

      results.push({
        name: "S4: 退订 Savepoint 候补交接 + 12 抢槽拦截 + 20 并发顺延（零死锁）",
        passed: true,
        durationMs,
        metrics: {
          racerStolenCount,
          firstOfferUserMatchesFifo: true,
          rolloverExpiredCount: expiredHoldingsSum,
          rolloverOffersCreated: offersCreatedSum,
          secondOfferUserMatchesFifo: true,
          deadlocks: totalDeadlocks,
        },
      });
    }

    assertCondition(totalDeadlocks === 0, `全局检测到 ${totalDeadlocks} 次数据库死锁`);

    console.log("\n========== FairSlot 真实 PostgreSQL 并发压测汇总 ==========");
    for (const r of results) {
      console.log(`✅ [PASS] ${r.name} (${r.durationMs}ms)`);
      console.log(`   指标: ${JSON.stringify(r.metrics)}`);
    }
    console.log(`总计死锁数: ${totalDeadlocks}`);
    console.log("===========================================================\n");
  } finally {
    console.log(`[FairSlot Stress] 清理压测临时数据 (runTag=${runTag})...`);
    await cleanupStressData(runTag);
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("[FairSlot Stress] 压测失败:", err);
  process.exitCode = 1;
});
