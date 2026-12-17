import {
  formatShanghaiDate,
  getShanghaiMinuteOfDay,
  MS_PER_MINUTE,
} from "@/domain/time/shanghaiTime";
import {
  advanceVirtualClock,
  getDbClock,
  readVirtualClockOffsetMs,
} from "@/lib/clock";
import {
  DemoClockAdvanceRequestSchema,
  DemoResetRequestSchema,
  SPACE_LAYOUT_CONFIG_PREFIX,
  type DemoClockAdvanceData,
  type DemoClockStatusData,
  type DemoResetData,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import {
  SEED_LAYOUT_KEYS,
  SEED_RESOURCE_IDS,
  SEED_SPACE_NODE_IDS,
  SEED_USER_IDS,
  SEED_VENUE_IDS,
  seedDatabase,
} from "@/lib/seed";
import { ServiceError, toServiceError } from "./errors";
import { formatMinuteLabel, RESERVATION_TX_OPTIONS } from "./reservationHelpers";
import { sweepExpiredEntities } from "./sweepService";

const DEMO_ADVANCE_SWEEP_LIMIT = 100;

function formatShanghaiParts(now: Date): { shanghaiDate: string; shanghaiTime: string } {
  return {
    shanghaiDate: formatShanghaiDate(now),
    shanghaiTime: formatMinuteLabel(getShanghaiMinuteOfDay(now)),
  };
}

/**
 * 读取当前虚拟时钟状态与偏移量（不泄露 DEMO_PIN）
 */
export async function getDemoClockStatus(): Promise<DemoClockStatusData> {
  try {
    const clock = await getDbClock();
    const now = clock.now();
    const offsetMs = clock.getOffsetMs();
    const { shanghaiDate, shanghaiTime } = formatShanghaiParts(now);

    return {
      serverNow: now.toISOString(),
      shanghaiDate,
      shanghaiTime,
      offsetMs,
      offsetMinutes: Math.round(offsetMs / MS_PER_MINUTE),
      demoPinRequired: true,
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 虚拟时钟单调正向快进，并可选立即触发一轮全局幂等清扫（BR-DEMO-01）
 */
export async function advanceDemoClock(input: {
  rawBody: unknown;
}): Promise<DemoClockAdvanceData> {
  const parsed = DemoClockAdvanceRequestSchema.safeParse(input.rawBody);
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "时钟快进参数不合法",
      parsed.error.issues,
    );
  }

  try {
    const { deltaMinutes, runSweep } = parsed.data;
    const mutation = await advanceVirtualClock(deltaMinutes);
    const sweepSummary = runSweep
      ? await sweepExpiredEntities({
          now: mutation.now,
          limit: DEMO_ADVANCE_SWEEP_LIMIT,
        })
      : null;

    const { shanghaiDate, shanghaiTime } = formatShanghaiParts(mutation.now);
    return {
      serverNow: mutation.now.toISOString(),
      shanghaiDate,
      shanghaiTime,
      previousOffsetMs: mutation.previousOffsetMs,
      offsetMs: mutation.currentOffsetMs,
      offsetMinutes: Math.round(mutation.currentOffsetMs / MS_PER_MINUTE),
      deltaMinutes,
      demoPinRequired: true,
      sweepSummary,
    };
  } catch (error) {
    throw toServiceError(error);
  }
}

/**
 * 固定 ID 一键重置演示环境并同步归零虚拟时钟偏移（BR-DEMO-02）
 */
export async function resetDemoEnvironment(input?: {
  rawBody?: unknown;
}): Promise<DemoResetData> {
  const parsed = DemoResetRequestSchema.safeParse(input?.rawBody ?? {});
  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "重置参数不合法",
      parsed.error.issues,
    );
  }

  try {
    const previousOffsetMs = await readVirtualClockOffsetMs();

    // 1. 事务内按外键安全顺序清空运行时数据与答辩现场临时创建的自定义场馆/资源/用户/平面图
    const cleared = await prisma.$transaction(
      async (tx) => {
        const slotOccupancies = await tx.slotOccupancy.deleteMany({});
        const creditLedgers = await tx.creditLedger.deleteMany({});
        const reservations = await tx.reservation.deleteMany({});
        const waitlists = await tx.waitlistEntry.deleteMany({});

        const customResources = await tx.resource.deleteMany({
          where: { id: { notIn: SEED_RESOURCE_IDS } },
        });
        void customResources;

        const customNodes = await tx.spaceNode.deleteMany({
          where: { id: { notIn: SEED_SPACE_NODE_IDS } },
        });
        void customNodes;

        const customVenues = await tx.venue.deleteMany({
          where: { id: { notIn: SEED_VENUE_IDS } },
        });

        const customUsers = await tx.user.deleteMany({
          where: { id: { notIn: SEED_USER_IDS } },
        });

        const customLayouts = await tx.systemConfig.deleteMany({
          where: {
            key: {
              startsWith: SPACE_LAYOUT_CONFIG_PREFIX,
              notIn: SEED_LAYOUT_KEYS,
            },
          },
        });

        return {
          slotOccupancies: slotOccupancies.count,
          creditLedgers: creditLedgers.count,
          reservations: reservations.count,
          waitlists: waitlists.count,
          customVenues: customVenues.count,
          customUsers: customUsers.count,
          customLayouts: customLayouts.count,
        };
      },
      RESERVATION_TX_OPTIONS,
    );

    // 2. 幂等重刷 3 个固定主键账号（信用 100、解封）、3 大场馆、24 节点、24 资源、6 张默认平面图，并归零时钟偏移
    const seeded = await seedDatabase({
      resetClock: true,
      resetDemoUsers: true,
    });

    const freshClock = await getDbClock();
    const now = freshClock.now();
    const { shanghaiDate, shanghaiTime } = formatShanghaiParts(now);

    return {
      serverNow: now.toISOString(),
      shanghaiDate,
      shanghaiTime,
      cleared,
      seeded,
      clockReset: {
        previousOffsetMs,
        currentOffsetMs: 0,
      },
    };
  } catch (error) {
    throw toServiceError(error);
  }
}
