import type { Prisma, ReservationStatus } from "@prisma/client";
import {
  resolveEffectivePolicy,
  resolveNodeAvailability,
} from "@/domain/policy/policyResolver";
import {
  addShanghaiDays,
  formatShanghaiDate,
  parseShanghaiDate,
  slotIndexToRange,
} from "@/domain/time/shanghaiTime";
import {
  AnalyticsQuerySchema,
  type AnalyticsCreditBucketDto,
  type AnalyticsHeatmapCellDto,
  type AnalyticsHourlyComparisonDto,
  type AnalyticsSpaceNodeBreakdownDto,
  type VenueAnalyticsData,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";
import { ServiceError, toServiceError } from "./errors";
import { formatMinuteLabel } from "./reservationHelpers";
import { sweepExpiredEntities } from "./sweepService";

const MS_PER_MINUTE = 60_000;
const ANALYTICS_SWEEP_BATCH_LIMIT = 30;

const BOOKING_RATE_STATUSES = new Set<ReservationStatus>([
  "CONFIRMED",
  "CHECKED_IN",
  "TEMP_LEAVE",
  "COMPLETED",
  "NO_SHOW",
]);

const ATTENDANCE_STATUSES = new Set<ReservationStatus>([
  "CHECKED_IN",
  "TEMP_LEAVE",
  "COMPLETED",
]);

const ACTIVE_DASHBOARD_STATUSES = new Set<ReservationStatus>([
  "CONFIRMED",
  "CHECKED_IN",
  "TEMP_LEAVE",
]);

function roundRate(numerator: number, denominator: number): number {
  if (denominator <= 0 || numerator <= 0) return 0;
  const clamped = Math.min(1, numerator / denominator);
  return Math.round(clamped * 10000) / 10000;
}

function roundMinutes(value: number): number {
  return Math.round(value * 10) / 10;
}

interface RawSpaceNodeRow {
  id: string;
  parentId: string | null;
  name: string;
  path: string;
  depth: number;
  isActive: boolean;
}

function resolveNodeEffectiveActive(
  venueIsActive: boolean,
  rows: RawSpaceNodeRow[],
): Map<string, boolean> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const result = new Map<string, boolean>();
  for (const row of rows) {
    const ancestorFlags: boolean[] = [];
    let pid = row.parentId;
    while (pid) {
      const parent = byId.get(pid);
      if (!parent) break;
      ancestorFlags.unshift(parent.isActive);
      pid = parent.parentId;
    }
    const avail = resolveNodeAvailability({
      venueIsActive,
      ancestorActiveFlags: ancestorFlags,
      nodeIsActive: row.isActive,
    });
    result.set(row.id, avail.isEffectiveActive);
  }
  return result;
}

function findBreakdownNodeId(
  resourceSpaceNodeId: string,
  nodeById: Map<string, RawSpaceNodeRow>,
  breakdownIds: Set<string>,
): string | null {
  let current = nodeById.get(resourceSpaceNodeId);
  while (current) {
    if (breakdownIds.has(current.id)) return current.id;
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  return null;
}

/**
 * 经营分析双口径聚合引擎（BR-ANA-01 ~ BR-ANA-03）：
 * 1. 读前微批限流懒清扫（limit = 30）；
 * 2. 精确计算「预约率」vs「实际到场上座率 [startAt, min(coalesce(completedAt, endAt), now))」；
 * 3. 输出 ECharts 可直接消费的 KPI、热力矩阵、分时双口径对比、一级分区拆解与用户信用分布。
 */
export async function getVenueAnalytics(input: {
  rawQuery: Record<string, string | undefined>;
  now: Date;
}): Promise<VenueAnalyticsData> {
  const parsed = AnalyticsQuerySchema.safeParse({
    ...(input.rawQuery.venueId ? { venueId: input.rawQuery.venueId } : {}),
    ...(input.rawQuery.venueSlug ? { venueSlug: input.rawQuery.venueSlug } : {}),
    ...(input.rawQuery.days !== undefined ? { days: input.rawQuery.days } : {}),
    ...(input.rawQuery.endDate ? { endDate: input.rawQuery.endDate } : {}),
  });

  if (!parsed.success) {
    throw new ServiceError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "经营分析查询参数不合法",
      parsed.error.issues,
    );
  }

  const { venueId, venueSlug, days, endDate: explicitEndDate } = parsed.data;
  const endDate = explicitEndDate ?? formatShanghaiDate(input.now);
  try {
    parseShanghaiDate(endDate);
  } catch {
    throw new ServiceError(400, "VALIDATION_ERROR", "结束日期必须为合法的 YYYY-MM-DD");
  }
  const startDate = addShanghaiDays(endDate, -(days - 1));

  try {
    // 1. 定位目标场馆
    let venue: {
      id: string;
      slug: string;
      name: string;
      scenarioType: string;
      isActive: boolean;
      defaultPolicy: Prisma.JsonValue;
    } | null = null;

    if (venueId) {
      venue = await prisma.venue.findUnique({
        where: { id: venueId },
        select: {
          id: true,
          slug: true,
          name: true,
          scenarioType: true,
          isActive: true,
          defaultPolicy: true,
        },
      });
    } else if (venueSlug) {
      venue = await prisma.venue.findUnique({
        where: { slug: venueSlug },
        select: {
          id: true,
          slug: true,
          name: true,
          scenarioType: true,
          isActive: true,
          defaultPolicy: true,
        },
      });
    } else {
      venue = await prisma.venue.findFirst({
        where: { isActive: true },
        orderBy: [{ createdAt: "asc" }, { slug: "asc" }],
        select: {
          id: true,
          slug: true,
          name: true,
          scenarioType: true,
          isActive: true,
          defaultPolicy: true,
        },
      });
    }

    if (!venue) {
      throw new ServiceError(404, "NOT_FOUND", "目标场馆不存在或暂无可用场馆");
    }

    // 2. 看板读前微批限流懒清扫（BR-ANA-01）
    const sweepApplied = await sweepExpiredEntities({
      now: input.now,
      venueId: venue.id,
      limit: ANALYTICS_SWEEP_BATCH_LIMIT,
    });

    const policy = resolveEffectivePolicy(venue.defaultPolicy, []);
    const slotDuration = policy.slotDurationMinutes;
    const openStartSlot = Math.floor(policy.openStartMinute / slotDuration);
    const openEndSlot = Math.floor(policy.openEndMinute / slotDuration) - 1;
    const slotIndices: number[] = [];
    for (let s = openStartSlot; s <= openEndSlot; s += 1) {
      slotIndices.push(s);
    }
    const slotLabels = slotIndices.map((s) => formatMinuteLabel(s * slotDuration));
    const slotPosByIndex = new Map(slotIndices.map((s, idx) => [s, idx]));

    const dates: string[] = [];
    for (let offset = 0; offset < days; offset += 1) {
      dates.push(addShanghaiDays(startDate, offset));
    }
    const dateIndexByStr = new Map(dates.map((d, idx) => [d, idx]));

    // 3. 并行拉取场馆空间树、资源、窗口内预约、窗口内候补与平台用户信用分布（5 次确定性查询无 N+1）
    const [spaceNodes, resources, reservations, waitlists, users] = await Promise.all([
      prisma.spaceNode.findMany({
        where: { venueId: venue.id },
        orderBy: [{ depth: "asc" }, { path: "asc" }],
        select: {
          id: true,
          parentId: true,
          name: true,
          path: true,
          depth: true,
          isActive: true,
        },
      }),
      prisma.resource.findMany({
        where: { venueId: venue.id },
        select: {
          id: true,
          spaceNodeId: true,
          isAvailable: true,
        },
      }),
      prisma.reservation.findMany({
        where: {
          venueId: venue.id,
          bookingDate: { gte: startDate, lte: endDate },
        },
        select: {
          id: true,
          resourceId: true,
          bookingDate: true,
          startSlot: true,
          endSlot: true,
          startAt: true,
          endAt: true,
          status: true,
          checkedInAt: true,
          completedAt: true,
        },
      }),
      prisma.waitlistEntry.findMany({
        where: {
          resource: { venueId: venue.id },
          bookingDate: { gte: startDate, lte: endDate },
        },
        select: {
          id: true,
          status: true,
        },
      }),
      prisma.user.findMany({
        select: {
          creditScore: true,
          bannedUntil: true,
        },
      }),
    ]);

    const nodeActiveMap = resolveNodeEffectiveActive(venue.isActive, spaceNodes);
    const nodeById = new Map(spaceNodes.map((n) => [n.id, n]));
    const activeResourceCount = resources.filter(
      (r) => r.isAvailable && (nodeActiveMap.get(r.spaceNodeId) ?? false),
    ).length;
    const effectiveCapacityPerSlot = Math.max(activeResourceCount, resources.length > 0 ? 0 : 0);
    const totalSellableSlots = dates.length * slotIndices.length * effectiveCapacityPerSlot;
    const totalSellableMinutes = totalSellableSlots * slotDuration;

    // 4. 初始化 date × slot 热力矩阵与分时累计器
    interface CellAcc {
      bookedCount: number;
      bookedMinutes: number;
      attendedMinutes: number;
    }
    const cellMatrix: CellAcc[][] = dates.map(() =>
      slotIndices.map(() => ({ bookedCount: 0, bookedMinutes: 0, attendedMinutes: 0 })),
    );

    const hourlyAcc = slotIndices.map((slotIndex, pos) => ({
      slotIndex,
      slotLabel: slotLabels[pos],
      bookedSlots: 0,
      bookedMinutes: 0,
      attendedMinutes: 0,
      noShowCount: 0,
    }));

    // 初始化一级空间分区（depth === 1，若无则退化到 depth === 0）
    const depth1Nodes = spaceNodes.filter((n) => n.depth === 1);
    const breakdownNodes = depth1Nodes.length > 0 ? depth1Nodes : spaceNodes.filter((n) => n.depth === 0);
    const breakdownIds = new Set(breakdownNodes.map((n) => n.id));
    const breakdownAccById = new Map(
      breakdownNodes.map((n) => [
        n.id,
        {
          spaceNodeId: n.id,
          spaceNodeName: n.name,
          spacePath: n.path,
          resourceCount: 0,
          activeResourceCount: 0,
          reservationCount: 0,
          noShowCount: 0,
          bookedMinutes: 0,
          attendedMinutes: 0,
        },
      ]),
    );

    const resourceToBreakdownId = new Map<string, string>();
    for (const res of resources) {
      const bId = findBreakdownNodeId(res.spaceNodeId, nodeById, breakdownIds);
      if (bId) {
        resourceToBreakdownId.set(res.id, bId);
        const acc = breakdownAccById.get(bId)!;
        acc.resourceCount += 1;
        if (res.isAvailable && (nodeActiveMap.get(res.spaceNodeId) ?? false)) {
          acc.activeResourceCount += 1;
        }
      }
    }

    // 5. 遍历窗口内所有预约，精确累加预约率与实际到场上座率双口径
    let totalReservations = 0;
    let completedCount = 0;
    let activeCount = 0;
    let noShowCount = 0;
    let cancelledCount = 0;
    let totalBookedMinutes = 0;
    let totalAttendedMinutes = 0;
    let earlyCheckoutCount = 0;
    let earlyCheckoutReleasedMinutes = 0;

    for (const res of reservations) {
      const dateIdx = dateIndexByStr.get(res.bookingDate);
      if (dateIdx === undefined) continue;

      if (res.status === "CANCELLED") {
        cancelledCount += 1;
        continue;
      }
      if (!BOOKING_RATE_STATUSES.has(res.status)) {
        // 排除临时 HOLDING 与 EXPIRED
        continue;
      }

      totalReservations += 1;
      if (res.status === "COMPLETED") completedCount += 1;
      if (ACTIVE_DASHBOARD_STATUSES.has(res.status)) activeCount += 1;
      if (res.status === "NO_SHOW") noShowCount += 1;

      const bId = resourceToBreakdownId.get(res.resourceId);
      const breakdownAcc = bId ? breakdownAccById.get(bId) : undefined;
      if (breakdownAcc) {
        breakdownAcc.reservationCount += 1;
        if (res.status === "NO_SHOW") {
          breakdownAcc.noShowCount += 1;
        }
      }

      // 提前签退回收统计（COMPLETED 且 completedAt < endAt）
      if (
        res.status === "COMPLETED" &&
        res.completedAt !== null &&
        res.completedAt.getTime() < res.endAt.getTime()
      ) {
        earlyCheckoutCount += 1;
        earlyCheckoutReleasedMinutes +=
          (res.endAt.getTime() - res.completedAt.getTime()) / MS_PER_MINUTE;
      }

      // 实际到场有效区间：[startAt, min(coalesce(completedAt, endAt), now))
      const isAttended =
        res.checkedInAt !== null && ATTENDANCE_STATUSES.has(res.status);
      const effectiveStartMs = res.startAt.getTime();
      const rawEndMs = (res.completedAt ?? res.endAt).getTime();
      const effectiveEndMs = Math.min(rawEndMs, input.now.getTime());

      const clampedStart = Math.max(openStartSlot, res.startSlot);
      const clampedEnd = Math.min(openEndSlot, res.endSlot);

      for (let slotIdx = clampedStart; slotIdx <= clampedEnd; slotIdx += 1) {
        const slotPos = slotPosByIndex.get(slotIdx);
        if (slotPos === undefined) continue;

        // 口径 A：预约率累计
        cellMatrix[dateIdx][slotPos].bookedCount += 1;
        cellMatrix[dateIdx][slotPos].bookedMinutes += slotDuration;
        hourlyAcc[slotPos].bookedSlots += 1;
        hourlyAcc[slotPos].bookedMinutes += slotDuration;
        totalBookedMinutes += slotDuration;
        if (breakdownAcc) {
          breakdownAcc.bookedMinutes += slotDuration;
        }
        if (res.status === "NO_SHOW") {
          hourlyAcc[slotPos].noShowCount += 1;
        }

        // 口径 B：实际到场上座率（与当前槽位 [slotStartAt, slotEndAt) 求精确交集分钟）
        if (isAttended && effectiveEndMs > effectiveStartMs) {
          const { startAt: slotStartAt, endAt: slotEndAt } = slotIndexToRange(
            res.bookingDate,
            slotIdx,
            slotDuration,
          );
          const overlapMs = Math.max(
            0,
            Math.min(slotEndAt.getTime(), effectiveEndMs) -
              Math.max(slotStartAt.getTime(), effectiveStartMs),
          );
          if (overlapMs > 0) {
            const overlapMinutes = overlapMs / MS_PER_MINUTE;
            cellMatrix[dateIdx][slotPos].attendedMinutes += overlapMinutes;
            hourlyAcc[slotPos].attendedMinutes += overlapMinutes;
            totalAttendedMinutes += overlapMinutes;
            if (breakdownAcc) {
              breakdownAcc.attendedMinutes += overlapMinutes;
            }
          }
        }
      }
    }

    // 6. 候补转化统计
    const waitlistTotal = waitlists.length;
    const waitlistOfferedCount = waitlists.filter(
      (w) => w.status === "OFFERED" || w.status === "FULFILLED",
    ).length;
    const waitlistFulfilledCount = waitlists.filter((w) => w.status === "FULFILLED").length;
    const waitlistConversionRate = roundRate(waitlistFulfilledCount, waitlistTotal);

    // 7. 组装输出 DTO
    const bookingRate = roundRate(totalBookedMinutes, totalSellableMinutes);
    const actualAttendanceRate = roundRate(totalAttendedMinutes, totalSellableMinutes);
    const attendanceGap = Math.max(0, Math.round((bookingRate - actualAttendanceRate) * 10000) / 10000);
    const settledCount = completedCount + noShowCount;
    const noShowRate = roundRate(noShowCount, settledCount);

    const cells: AnalyticsHeatmapCellDto[] = [];
    const slotCapacityMinutes = effectiveCapacityPerSlot * slotDuration;
    for (let dIdx = 0; dIdx < dates.length; dIdx += 1) {
      for (let sPos = 0; sPos < slotIndices.length; sPos += 1) {
        const acc = cellMatrix[dIdx][sPos];
        cells.push({
          dateIndex: dIdx,
          slotIndex: slotIndices[sPos],
          slotPosition: sPos,
          date: dates[dIdx],
          slotLabel: slotLabels[sPos],
          bookedCount: acc.bookedCount,
          bookedMinutes: roundMinutes(acc.bookedMinutes),
          attendedMinutes: roundMinutes(acc.attendedMinutes),
          capacity: effectiveCapacityPerSlot,
          bookingRate: roundRate(acc.bookedMinutes, slotCapacityMinutes),
          actualAttendanceRate: roundRate(acc.attendedMinutes, slotCapacityMinutes),
        });
      }
    }

    const hourlyCapacityMinutes = dates.length * effectiveCapacityPerSlot * slotDuration;
    const hourlyComparison: AnalyticsHourlyComparisonDto[] = hourlyAcc.map((item) => ({
      slotIndex: item.slotIndex,
      slotLabel: item.slotLabel,
      bookedSlots: item.bookedSlots,
      bookedMinutes: roundMinutes(item.bookedMinutes),
      attendedMinutes: roundMinutes(item.attendedMinutes),
      noShowCount: item.noShowCount,
      bookingRate: roundRate(item.bookedMinutes, hourlyCapacityMinutes),
      actualAttendanceRate: roundRate(item.attendedMinutes, hourlyCapacityMinutes),
    }));

    const spaceNodeBreakdown: AnalyticsSpaceNodeBreakdownDto[] = Array.from(
      breakdownAccById.values(),
    ).map((item) => {
      const nodeSellableMinutes =
        dates.length * slotIndices.length * item.activeResourceCount * slotDuration;
      return {
        spaceNodeId: item.spaceNodeId,
        spaceNodeName: item.spaceNodeName,
        spacePath: item.spacePath,
        resourceCount: item.resourceCount,
        activeResourceCount: item.activeResourceCount,
        reservationCount: item.reservationCount,
        noShowCount: item.noShowCount,
        bookingRate: roundRate(item.bookedMinutes, nodeSellableMinutes),
        actualAttendanceRate: roundRate(item.attendedMinutes, nodeSellableMinutes),
      };
    });

    // 8. 平台用户信用健康度分桶
    const bucketCounts: Record<AnalyticsCreditBucketDto["bucket"], number> = {
      "90-100": 0,
      "75-89": 0,
      "60-74": 0,
      "<60": 0,
    };
    let bannedUsers = 0;
    for (const u of users) {
      if (u.bannedUntil && u.bannedUntil.getTime() > input.now.getTime()) {
        bannedUsers += 1;
      }
      if (u.creditScore >= 90) bucketCounts["90-100"] += 1;
      else if (u.creditScore >= 75) bucketCounts["75-89"] += 1;
      else if (u.creditScore >= 60) bucketCounts["60-74"] += 1;
      else bucketCounts["<60"] += 1;
    }

    const creditBuckets: AnalyticsCreditBucketDto[] = [
      { bucket: "90-100", label: "卓越信用 (90–100)", count: bucketCounts["90-100"] },
      { bucket: "75-89", label: "良好信用 (75–89)", count: bucketCounts["75-89"] },
      { bucket: "60-74", label: "警戒边缘 (60–74)", count: bucketCounts["60-74"] },
      { bucket: "<60", label: "低于封禁线 (<60)", count: bucketCounts["<60"] },
    ];

    return {
      serverNow: input.now.toISOString(),
      venue: {
        id: venue.id,
        slug: venue.slug,
        name: venue.name,
        scenarioType: venue.scenarioType,
        slotDurationMinutes: slotDuration,
        openStartMinute: policy.openStartMinute,
        openEndMinute: policy.openEndMinute,
        totalResourceCount: resources.length,
        activeResourceCount,
      },
      window: {
        days,
        startDate,
        endDate,
      },
      kpi: {
        totalReservations,
        completedCount,
        activeCount,
        noShowCount,
        cancelledCount,
        bookingRate,
        actualAttendanceRate,
        attendanceGap,
        noShowRate,
        totalSellableMinutes,
        totalBookedMinutes: roundMinutes(totalBookedMinutes),
        totalAttendedMinutes: roundMinutes(totalAttendedMinutes),
        earlyCheckoutCount,
        earlyCheckoutReleasedMinutes: roundMinutes(earlyCheckoutReleasedMinutes),
        waitlistTotal,
        waitlistOfferedCount,
        waitlistFulfilledCount,
        waitlistConversionRate,
      },
      heatmap: {
        dates,
        slotLabels,
        cells,
      },
      hourlyComparison,
      spaceNodeBreakdown,
      creditDistribution: {
        totalUsers: users.length,
        bannedUsers,
        buckets: creditBuckets,
      },
      sweepApplied,
    };
  } catch (error) {
    throw toServiceError(error);
  }
}
