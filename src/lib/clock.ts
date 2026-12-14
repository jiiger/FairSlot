import type { Prisma, PrismaClient } from "@prisma/client";
import type { Clock } from "@/domain/clock";
import { MS_PER_MINUTE } from "@/domain/time/shanghaiTime";
import { prisma } from "./prisma";

/** SystemConfig 中存储虚拟时钟正向偏移量（毫秒）的固定键名 */
export const VIRTUAL_CLOCK_OFFSET_KEY = "virtual_clock_offset_ms" as const;

/** 单次快进允许的最大分钟数（30 天），防止误输入极端值溢出日期 */
export const MAX_ADVANCE_MINUTES_PER_STEP = 30 * 24 * 60;

export type ClockDbClient = Pick<PrismaClient | Prisma.TransactionClient, "systemConfig">;

export interface VirtualClockMutationResult {
  previousOffsetMs: number;
  currentOffsetMs: number;
  now: Date;
}

/**
 * 固定时钟实现（用于测试或事务内冻结单一时间戳快照）
 */
export class FixedClock implements Clock {
  private readonly fixedMs: number;

  constructor(fixedDate: Date) {
    const ms = fixedDate.getTime();
    if (Number.isNaN(ms)) {
      throw new RangeError("FixedClock requires a valid Date");
    }
    this.fixedMs = ms;
  }

  now(): Date {
    return new Date(this.fixedMs);
  }
}

/**
 * 基于非负偏移量的时钟实现（由 DbClock 从 SystemConfig 加载偏移量后构造）
 * 本文件是全系统唯一允许接触宿主机 Date.now() 的基础设施边界。
 */
export class OffsetClock implements Clock {
  private readonly offsetMs: number;
  private readonly realNowProvider: () => number;

  constructor(offsetMs: number, realNowProvider: () => number = () => Date.now()) {
    if (!Number.isSafeInteger(offsetMs) || offsetMs < 0) {
      throw new RangeError(`Clock offsetMs must be a non-negative safe integer, received: ${offsetMs}`);
    }
    this.offsetMs = offsetMs;
    this.realNowProvider = realNowProvider;
  }

  now(): Date {
    return new Date(this.realNowProvider() + this.offsetMs);
  }

  getOffsetMs(): number {
    return this.offsetMs;
  }
}

export function parseClockOffsetMs(rawValue: string | null | undefined): number {
  if (rawValue === null || rawValue === undefined || rawValue.trim() === "") {
    return 0;
  }
  if (!/^\d+$/.test(rawValue.trim())) {
    throw new RangeError(`Invalid virtual_clock_offset_ms value in SystemConfig: "${rawValue}"`);
  }
  const parsed = Number(rawValue.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new RangeError(`Unsafe virtual_clock_offset_ms value in SystemConfig: "${rawValue}"`);
  }
  return parsed;
}

/**
 * 从数据库 SystemConfig 读取当前虚拟时钟偏移量（毫秒）
 */
export async function readVirtualClockOffsetMs(db: ClockDbClient = prisma): Promise<number> {
  const row = await db.systemConfig.findUnique({
    where: { key: VIRTUAL_CLOCK_OFFSET_KEY },
    select: { value: true },
  });
  return parseClockOffsetMs(row?.value);
}

/**
 * 获取与数据库同步的请求级 DbClock 实例（每次请求读取最新偏移，兼容 Serverless 多实例）
 */
export async function getDbClock(
  db: ClockDbClient = prisma,
  realNowProvider: () => number = () => Date.now(),
): Promise<OffsetClock> {
  const offsetMs = await readVirtualClockOffsetMs(db);
  return new OffsetClock(offsetMs, realNowProvider);
}

async function applyClockAdvance(
  db: ClockDbClient,
  deltaMinutes: number,
  realNowProvider: () => number,
): Promise<VirtualClockMutationResult> {
  const previousOffsetMs = await readVirtualClockOffsetMs(db);
  const currentOffsetMs = previousOffsetMs + deltaMinutes * MS_PER_MINUTE;
  const now = new Date(realNowProvider() + currentOffsetMs);

  await db.systemConfig.upsert({
    where: { key: VIRTUAL_CLOCK_OFFSET_KEY },
    create: {
      key: VIRTUAL_CLOCK_OFFSET_KEY,
      value: String(currentOffsetMs),
      updatedAt: now,
    },
    update: {
      value: String(currentOffsetMs),
      updatedAt: now,
    },
  });

  return { previousOffsetMs, currentOffsetMs, now };
}

/**
 * 单调正向快进虚拟时钟（严禁倒退或传入 0 / 小数；仅限受 DEMO_PIN 保护的演示接口调用）
 */
export async function advanceVirtualClock(
  deltaMinutes: number,
  options?: {
    db?: ClockDbClient;
    realNowProvider?: () => number;
  },
): Promise<VirtualClockMutationResult> {
  if (
    !Number.isInteger(deltaMinutes) ||
    deltaMinutes <= 0 ||
    deltaMinutes > MAX_ADVANCE_MINUTES_PER_STEP
  ) {
    throw new RangeError(
      `deltaMinutes must be a positive integer in [1, ${MAX_ADVANCE_MINUTES_PER_STEP}], received: ${deltaMinutes}`,
    );
  }

  const realNowProvider = options?.realNowProvider ?? (() => Date.now());
  if (options?.db) {
    return applyClockAdvance(options.db, deltaMinutes, realNowProvider);
  }

  return prisma.$transaction(async (tx) => {
    const seedNow = new Date(realNowProvider());
    // 先确保行存在，再以 FOR UPDATE 排他行锁串行化并发快进，杜绝 READ COMMITTED 下的丢更新
    await tx.$executeRaw`
      INSERT INTO "SystemConfig" ("key", "value", "updatedAt")
      VALUES (${VIRTUAL_CLOCK_OFFSET_KEY}, '0', ${seedNow})
      ON CONFLICT ("key") DO NOTHING
    `;
    const rows = await tx.$queryRaw<Array<{ value: string }>>`
      SELECT "value"
      FROM "SystemConfig"
      WHERE "key" = ${VIRTUAL_CLOCK_OFFSET_KEY}
      FOR UPDATE
    `;
    const previousOffsetMs = parseClockOffsetMs(rows[0]?.value);
    const currentOffsetMs = previousOffsetMs + deltaMinutes * MS_PER_MINUTE;
    const now = new Date(realNowProvider() + currentOffsetMs);

    await tx.systemConfig.update({
      where: { key: VIRTUAL_CLOCK_OFFSET_KEY },
      data: {
        value: String(currentOffsetMs),
        updatedAt: now,
      },
    });

    return { previousOffsetMs, currentOffsetMs, now };
  });
}

/**
 * 将虚拟时钟偏移量归零（仅限受 DEMO_PIN 保护的一键演示重置接口调用）
 */
export async function resetVirtualClock(options?: {
  db?: ClockDbClient;
  realNowProvider?: () => number;
}): Promise<VirtualClockMutationResult> {
  const db = options?.db ?? prisma;
  const realNowProvider = options?.realNowProvider ?? (() => Date.now());
  const previousOffsetMs = await readVirtualClockOffsetMs(db);
  const now = new Date(realNowProvider());

  await db.systemConfig.upsert({
    where: { key: VIRTUAL_CLOCK_OFFSET_KEY },
    create: {
      key: VIRTUAL_CLOCK_OFFSET_KEY,
      value: "0",
      updatedAt: now,
    },
    update: {
      value: "0",
      updatedAt: now,
    },
  });

  return { previousOffsetMs, currentOffsetMs: 0, now };
}
