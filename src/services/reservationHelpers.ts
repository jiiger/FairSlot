import { Prisma, type PrismaClient } from "@prisma/client";
import type { SlotReleasedEvent } from "@/domain/events";
import {
  evaluateCancelPenalty,
  evaluateCompletedReward,
  evaluateNoShowPenalty,
} from "@/domain/penalty/penaltyStrategy";
import { resolveEffectivePolicy, resolveNodeAvailability } from "@/domain/policy/policyResolver";
import type { QuotaReservationSnapshot, QuotaUserSnapshot } from "@/domain/quota/quotaStrategy";
import { evaluateTempLeaveTimeout } from "@/domain/state-machine/reservationStateMachine";
import { getShanghaiWeekRange } from "@/domain/time/shanghaiTime";
import {
  ACTIVE_RESERVATION_STATUSES,
  QUOTA_COUNTING_STATUSES,
  SpaceNodePolicyOverrideSchema,
  VenuePolicySchema,
  type CancelPreviewDto,
  type NodeUnavailableReason,
  type ReservationListItemDto,
  type ReservationStatus,
  type SpaceNodePolicyOverride,
  type VenuePolicy,
} from "@/lib/contracts";
import {
  applyCooldownRecoveryInTx,
  applyPenaltyInTx,
  applyRewardInTx,
  queryTodayRewardedInTx,
} from "./creditMutation";
import { ServiceError } from "./errors";

export const RESERVATION_TX_OPTIONS = {
  maxWait: 10_000,
  timeout: 15_000,
} as const;

export const MAX_CHECKIN_CODE_RETRIES = 5;

export type DbClient = PrismaClient | Prisma.TransactionClient;

export interface LockedUserRow {
  id: string;
  creditScore: number;
  bannedUntil: Date | null;
}

export interface ResolvedResourceContext {
  resource: {
    id: string;
    venueId: string;
    spaceNodeId: string;
    code: string;
    name: string;
    isAvailable: boolean;
  };
  venue: {
    id: string;
    slug: string;
    name: string;
    isActive: boolean;
  };
  effectivePolicy: VenuePolicy;
  spacePath: string;
  spaceBreadcrumb: string[];
  isEffectiveAvailable: boolean;
  unavailableReason: NodeUnavailableReason;
}

export interface ReadTimeStatusRow {
  status: QuotaReservationSnapshot["status"];
  endAt: Date;
  holdExpiresAt: Date | null;
  checkinDeadlineAt: Date;
  tempLeaveUntil: Date | null;
}

export interface UserVenueReservationRow extends QuotaReservationSnapshot, ReadTimeStatusRow {}

export const RESERVATION_DETAIL_SELECT = {
  id: true,
  userId: true,
  venueId: true,
  resourceId: true,
  waitlistEntryId: true,
  bookingDate: true,
  startSlot: true,
  endSlot: true,
  startAt: true,
  endAt: true,
  checkinDeadlineAt: true,
  quotaCost: true,
  tempLeaveCount: true,
  status: true,
  checkinCode: true,
  cancelReason: true,
  policySnapshot: true,
  holdExpiresAt: true,
  tempLeaveUntil: true,
  checkedInAt: true,
  completedAt: true,
  cancelledAt: true,
  createdAt: true,
  user: {
    select: {
      name: true,
      email: true,
    },
  },
  venue: {
    select: {
      slug: true,
      name: true,
    },
  },
  resource: {
    select: {
      code: true,
      name: true,
    },
  },
} as const;

export interface ReservationDetailRow {
  id: string;
  userId: string;
  venueId: string;
  resourceId: string;
  waitlistEntryId?: string | null;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  startAt: Date;
  endAt: Date;
  checkinDeadlineAt: Date;
  quotaCost: number;
  tempLeaveCount: number;
  status: ReservationStatus;
  checkinCode: string;
  cancelReason: string | null;
  policySnapshot: Prisma.JsonValue;
  holdExpiresAt: Date | null;
  tempLeaveUntil: Date | null;
  checkedInAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  user: {
    name: string;
    email: string;
  };
  venue: {
    slug: string;
    name: string;
  };
  resource: {
    code: string;
    name: string;
  };
}

export function formatMinuteLabel(minuteOfDay: number): string {
  const hours = Math.floor(minuteOfDay / 60);
  const minutes = minuteOfDay % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function parsePolicySnapshot(raw: Prisma.JsonValue): VenuePolicy {
  const parsed = VenuePolicySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ServiceError(500, "INTERNAL_ERROR", "订单策略快照损坏，无法解析");
  }
  return parsed.data;
}

function parseOptionalOverride(raw: Prisma.JsonValue | null): SpaceNodePolicyOverride | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const parsed = SpaceNodePolicyOverrideSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function isUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export function isCheckinCodeUniqueError(error: unknown): boolean {
  if (!isUniqueConstraintError(error)) {
    return false;
  }
  const meta = (error as { meta?: { target?: unknown }; message?: string }).meta;
  const target = meta?.target;
  const message =
    typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  if (Array.isArray(target)) {
    return target.includes("checkinCode");
  }
  if (typeof target === "string") {
    return target.includes("checkinCode") || target.includes("Reservation_active_code_uniq");
  }
  return message.includes("checkinCode") || message.includes("Reservation_active_code_uniq");
}

export function isWaitlistUniqueError(error: unknown): boolean {
  if (!isUniqueConstraintError(error)) {
    return false;
  }
  const meta = (error as { meta?: { target?: unknown }; message?: string }).meta;
  const target = meta?.target;
  const message =
    typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  if (Array.isArray(target)) {
    return target.includes("startSlot") || target.includes("WaitlistEntry_active_uniq");
  }
  if (typeof target === "string") {
    return target.includes("WaitlistEntry_active_uniq") || target.includes("waitlist");
  }
  return message.includes("WaitlistEntry_active_uniq") || message.includes("WaitlistEntry");
}

export async function resolveResourceContext(
  db: DbClient,
  resourceId: string,
): Promise<ResolvedResourceContext> {
  const resource = await db.resource.findUnique({
    where: { id: resourceId },
    select: {
      id: true,
      venueId: true,
      spaceNodeId: true,
      code: true,
      name: true,
      isAvailable: true,
      venue: {
        select: {
          id: true,
          slug: true,
          name: true,
          isActive: true,
          defaultPolicy: true,
        },
      },
    },
  });

  if (!resource) {
    throw new ServiceError(404, "NOT_FOUND", `资源不存在: ${resourceId}`);
  }

  const venueNodes = await db.spaceNode.findMany({
    where: { venueId: resource.venueId },
    select: {
      id: true,
      parentId: true,
      name: true,
      path: true,
      policyOverride: true,
      isActive: true,
    },
  });

  const nodeById = new Map(venueNodes.map((n) => [n.id, n]));
  const leafNode = nodeById.get(resource.spaceNodeId);
  if (!leafNode) {
    throw new ServiceError(422, "RESOURCE_UNAVAILABLE", "资源关联的空间节点数据不一致");
  }

  const ancestors: typeof venueNodes = [];
  let cursorParentId = leafNode.parentId;
  while (cursorParentId) {
    const parent = nodeById.get(cursorParentId);
    if (!parent) {
      break;
    }
    ancestors.unshift(parent);
    cursorParentId = parent.parentId;
  }

  const defaultPolicy = VenuePolicySchema.parse(resource.venue.defaultPolicy);
  const overrideChain = [
    ...ancestors.map((a) => parseOptionalOverride(a.policyOverride)),
    parseOptionalOverride(leafNode.policyOverride),
  ];

  const effectivePolicy = resolveEffectivePolicy(defaultPolicy, overrideChain);
  const availability = resolveNodeAvailability({
    venueIsActive: resource.venue.isActive,
    ancestorActiveFlags: ancestors.map((a) => a.isActive),
    nodeIsActive: leafNode.isActive,
    resourceIsAvailable: resource.isAvailable,
  });

  return {
    resource: {
      id: resource.id,
      venueId: resource.venueId,
      spaceNodeId: resource.spaceNodeId,
      code: resource.code,
      name: resource.name,
      isAvailable: resource.isAvailable,
    },
    venue: {
      id: resource.venue.id,
      slug: resource.venue.slug,
      name: resource.venue.name,
      isActive: resource.venue.isActive,
    },
    effectivePolicy,
    spacePath: leafNode.path,
    spaceBreadcrumb: [...ancestors.map((a) => a.name), leafNode.name],
    isEffectiveAvailable: availability.isEffectiveAvailable,
    unavailableReason: availability.unavailableReason,
  };
}

export function toReservationListItemDto(
  row: ReservationDetailRow,
  ownerCredit: QuotaUserSnapshot | null,
  now: Date,
): ReservationListItemDto {
  const policy = parsePolicySnapshot(row.policySnapshot);
  const slotDuration = policy.slotDurationMinutes;

  let cancelPreview: CancelPreviewDto | null = null;
  if (ownerCredit && (row.status === "HOLDING" || row.status === "CONFIRMED")) {
    const evaluated = evaluateCancelPenalty({
      reservationStatus: row.status,
      cancelSource: "USER",
      startAt: row.startAt,
      now,
      currentScore: ownerCredit.creditScore,
      existingBannedUntil: ownerCredit.bannedUntil,
      policy,
    });
    cancelPreview = {
      tier: evaluated.tier,
      penalty: evaluated.penalty,
      nextScore: evaluated.nextScore,
      willTriggerBan: evaluated.isBanTriggeredOrExtended,
    };
  }

  return {
    id: row.id,
    userId: row.userId,
    userName: row.user.name,
    userEmail: row.user.email,
    venueId: row.venueId,
    venueSlug: row.venue.slug,
    venueName: row.venue.name,
    resourceId: row.resourceId,
    resourceCode: row.resource.code,
    resourceName: row.resource.name,
    bookingDate: row.bookingDate,
    startSlot: row.startSlot,
    endSlot: row.endSlot,
    startLabel: formatMinuteLabel(row.startSlot * slotDuration),
    endLabel: formatMinuteLabel((row.endSlot + 1) * slotDuration),
    startAt: row.startAt.toISOString(),
    endAt: row.endAt.toISOString(),
    checkinDeadlineAt: row.checkinDeadlineAt.toISOString(),
    quotaCost: row.quotaCost,
    quotaMode: policy.quota.mode,
    status: row.status,
    checkinCode: row.checkinCode,
    isPickup: row.createdAt.getTime() >= row.startAt.getTime(),
    tempLeaveCount: row.tempLeaveCount,
    maxTempLeaveCount: policy.fulfillment.maxTempLeaveCount,
    allowTempLeave: policy.fulfillment.allowTempLeave,
    tempLeaveMaxMinutes: policy.fulfillment.tempLeaveMaxMinutes,
    tempLeaveUntil: row.tempLeaveUntil ? row.tempLeaveUntil.toISOString() : null,
    holdExpiresAt: row.holdExpiresAt ? row.holdExpiresAt.toISOString() : null,
    waitlistEntryId: row.waitlistEntryId ?? null,
    checkedInAt: row.checkedInAt ? row.checkedInAt.toISOString() : null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    cancelReason: row.cancelReason,
    minRewardFulfillMinutes: policy.fulfillment.minRewardFulfillMinutes,
    completedReward: policy.credit.completedReward,
    cancelPreview,
    createdAt: row.createdAt.toISOString(),
  };
}

export function projectReadTimeStatus(
  row: ReadTimeStatusRow,
  now: Date,
): QuotaReservationSnapshot["status"] {
  const nowMs = now.getTime();
  if (row.status === "HOLDING" && row.holdExpiresAt !== null && row.holdExpiresAt.getTime() <= nowMs) {
    return "EXPIRED";
  }
  if (row.status === "CHECKED_IN" && row.endAt.getTime() <= nowMs) {
    return "COMPLETED";
  }
  if (
    row.status === "TEMP_LEAVE" &&
    row.tempLeaveUntil !== null &&
    row.tempLeaveUntil.getTime() <= nowMs
  ) {
    return row.tempLeaveUntil.getTime() >= row.endAt.getTime() ? "COMPLETED" : "NO_SHOW";
  }
  if (row.status === "CONFIRMED" && row.checkinDeadlineAt.getTime() < nowMs) {
    return "NO_SHOW";
  }
  return row.status;
}

export async function fetchUserVenueQuotaReservations(
  db: DbClient,
  userId: string,
  venueId: string,
  bookingDate: string,
): Promise<UserVenueReservationRow[]> {
  const { weekStart, weekEnd } = getShanghaiWeekRange(bookingDate);
  return db.reservation.findMany({
    where: {
      userId,
      venueId,
      OR: [
        { status: { in: [...ACTIVE_RESERVATION_STATUSES] } },
        {
          bookingDate: { gte: weekStart, lte: weekEnd },
          status: { in: [...QUOTA_COUNTING_STATUSES] },
        },
      ],
    },
    select: {
      id: true,
      venueId: true,
      bookingDate: true,
      startAt: true,
      endAt: true,
      quotaCost: true,
      status: true,
      holdExpiresAt: true,
      checkinDeadlineAt: true,
      tempLeaveUntil: true,
    },
  });
}

export interface SweepUserExpiredOptions {
  onSlotReleased?: (event: SlotReleasedEvent) => Promise<void>;
}

/**
 * 事务内前置单用户懒清扫（在 User FOR UPDATE 行锁后立即执行）：
 * 1. 冷却期满解封恢复 60 分；
 * 2. 释放超时 HOLDING（同步将关联 WaitlistEntry 置 EXPIRED 并触发释槽事件顺延下一位）；
 * 3. 自然完工到期 CHECKED_IN（达标限额回血）；
 * 4. 结算到期 TEMP_LEAVE（触达 endAt 转 COMPLETED 并达标回血；中途超时转 NO_SHOW 扣分封禁释座并触发候补）；
 * 5. 结算逾期未签到 CONFIRMED（转 NO_SHOW、扣分封禁清退候补、释座并触发候补）；
 * 6. 过期该用户超截止线的 WAITING 候补记录。
 */
export async function sweepUserExpiredStateInTx(
  tx: Prisma.TransactionClient,
  lockedUser: LockedUserRow,
  now: Date,
  options?: SweepUserExpiredOptions,
): Promise<QuotaUserSnapshot> {
  const recovered = await applyCooldownRecoveryInTx(tx, lockedUser, now);
  let creditScore = recovered.creditScore;
  let bannedUntil = recovered.bannedUntil;
  let cachedTodayRewarded: number | null = null;
  const releasedEvents: SlotReleasedEvent[] = [];

  const getTodayRewarded = async (): Promise<number> => {
    if (cachedTodayRewarded === null) {
      cachedTodayRewarded = await queryTodayRewardedInTx(tx, lockedUser.id, now);
    }
    return cachedTodayRewarded;
  };

  const settleCompletedReward = async (
    reservationId: string,
    checkedInAt: Date | null,
    completedAt: Date,
    rawPolicySnapshot: Prisma.JsonValue,
  ): Promise<void> => {
    if (checkedInAt === null) {
      return;
    }
    const parsedPolicy = VenuePolicySchema.safeParse(rawPolicySnapshot);
    if (!parsedPolicy.success) {
      return;
    }
    const todayRewarded = await getTodayRewarded();
    const rewardEval = evaluateCompletedReward({
      checkedInAt,
      completedAt,
      currentScore: creditScore,
      todayRewarded,
      policy: parsedPolicy.data,
    });
    if (rewardEval.shouldWriteLedger) {
      await applyRewardInTx(tx, {
        userId: lockedUser.id,
        reservationId,
        evaluation: rewardEval,
        now,
      });
      creditScore = rewardEval.nextScore;
      cachedTodayRewarded = todayRewarded + rewardEval.delta;
    }
  };

  const settleNoShowPenalty = async (
    reservationId: string,
    noShowType: "CHECKIN_TIMEOUT" | "TEMP_LEAVE_TIMEOUT",
    rawPolicySnapshot: Prisma.JsonValue,
  ): Promise<void> => {
    const parsedPolicy = VenuePolicySchema.safeParse(rawPolicySnapshot);
    if (!parsedPolicy.success) {
      return;
    }
    const penaltyEval = evaluateNoShowPenalty({
      noShowType,
      currentScore: creditScore,
      existingBannedUntil: bannedUntil,
      policy: parsedPolicy.data,
      now,
    });
    await applyPenaltyInTx(tx, {
      userId: lockedUser.id,
      reservationId,
      evaluation: penaltyEval,
      now,
    });
    creditScore = penaltyEval.nextScore;
    bannedUntil = penaltyEval.nextBannedUntil;
  };

  // 2. 清理过期 HOLDING（免扣分，释放槽位并同步过期关联候补单）
  const expiredHoldings = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "HOLDING",
      holdExpiresAt: { lte: now },
    },
    select: {
      id: true,
      venueId: true,
      resourceId: true,
      bookingDate: true,
      startSlot: true,
      endSlot: true,
      waitlistEntryId: true,
    },
  });
  for (const item of expiredHoldings) {
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "HOLDING" },
      data: { status: "EXPIRED", updatedAt: now },
    });
    if (updated.count > 0) {
      await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
      if (item.waitlistEntryId) {
        await tx.waitlistEntry.updateMany({
          where: { id: item.waitlistEntryId, status: "OFFERED" },
          data: { status: "EXPIRED" },
        });
      }
      if (
        item.venueId &&
        item.resourceId &&
        item.bookingDate &&
        typeof item.startSlot === "number" &&
        typeof item.endSlot === "number"
      ) {
        releasedEvents.push({
          type: "SLOT_RELEASED",
          venueId: item.venueId,
          resourceId: item.resourceId,
          bookingDate: item.bookingDate,
          releasedStartSlot: item.startSlot,
          releasedEndSlot: item.endSlot,
          occurredAt: now,
        });
      }
    }
  }

  // 3. 自然完工已到 endAt 的 CHECKED_IN（CAS 成功才发放达标回血）
  const endedCheckIns = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "CHECKED_IN",
      endAt: { lte: now },
    },
    select: { id: true, checkedInAt: true, endAt: true, policySnapshot: true },
  });
  for (const item of endedCheckIns) {
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "CHECKED_IN" },
      data: {
        status: "COMPLETED",
        completedAt: item.endAt,
        updatedAt: now,
      },
    });
    if (updated.count > 0) {
      await settleCompletedReward(item.id, item.checkedInAt, item.endAt, item.policySnapshot);
    }
  }

  // 4. 结算到期 TEMP_LEAVE（触达 endAt 转 COMPLETED 免扣分并回血；中途超时转 NO_SHOW 扣分并释座）
  const expiredTempLeaves = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "TEMP_LEAVE",
      tempLeaveUntil: { lte: now },
    },
    select: {
      id: true,
      venueId: true,
      resourceId: true,
      bookingDate: true,
      startSlot: true,
      endSlot: true,
      checkedInAt: true,
      endAt: true,
      tempLeaveUntil: true,
      policySnapshot: true,
    },
  });
  for (const item of expiredTempLeaves) {
    const decision = evaluateTempLeaveTimeout({
      status: "TEMP_LEAVE",
      endAt: item.endAt,
      tempLeaveUntil: item.tempLeaveUntil,
      now,
    });
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "TEMP_LEAVE" },
      data: {
        status: decision.nextStatus,
        completedAt: decision.completedAt,
        tempLeaveUntil: null,
        updatedAt: now,
      },
    });
    if (updated.count > 0) {
      if (decision.nextStatus === "NO_SHOW") {
        await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
        await settleNoShowPenalty(item.id, "TEMP_LEAVE_TIMEOUT", item.policySnapshot);
        if (
          item.venueId &&
          item.resourceId &&
          item.bookingDate &&
          typeof item.startSlot === "number" &&
          typeof item.endSlot === "number"
        ) {
          releasedEvents.push({
            type: "SLOT_RELEASED",
            venueId: item.venueId,
            resourceId: item.resourceId,
            bookingDate: item.bookingDate,
            releasedStartSlot: item.startSlot,
            releasedEndSlot: item.endSlot,
            occurredAt: now,
          });
        }
      } else if (decision.completedAt) {
        await settleCompletedReward(
          item.id,
          item.checkedInAt,
          decision.completedAt,
          item.policySnapshot,
        );
      }
    }
  }

  // 5. 结算逾期未签到 CONFIRMED（转 NO_SHOW、扣分封禁清退候补并释座）
  const overdueConfirmed = await tx.reservation.findMany({
    where: {
      userId: lockedUser.id,
      status: "CONFIRMED",
      checkinDeadlineAt: { lt: now },
    },
    select: {
      id: true,
      venueId: true,
      resourceId: true,
      bookingDate: true,
      startSlot: true,
      endSlot: true,
      policySnapshot: true,
    },
  });
  for (const item of overdueConfirmed) {
    const updated = await tx.reservation.updateMany({
      where: { id: item.id, status: "CONFIRMED" },
      data: {
        status: "NO_SHOW",
        updatedAt: now,
      },
    });
    if (updated.count > 0) {
      await tx.slotOccupancy.deleteMany({ where: { reservationId: item.id } });
      await settleNoShowPenalty(item.id, "CHECKIN_TIMEOUT", item.policySnapshot);
      if (
        item.venueId &&
        item.resourceId &&
        item.bookingDate &&
        typeof item.startSlot === "number" &&
        typeof item.endSlot === "number"
      ) {
        releasedEvents.push({
          type: "SLOT_RELEASED",
          venueId: item.venueId,
          resourceId: item.resourceId,
          bookingDate: item.bookingDate,
          releasedStartSlot: item.startSlot,
          releasedEndSlot: item.endSlot,
          occurredAt: now,
        });
      }
    }
  }

  // 6. 清理该用户已过截止时间的 WAITING 候补
  await tx.waitlistEntry.updateMany({
    where: {
      userId: lockedUser.id,
      status: "WAITING",
      expiresAt: { lte: now },
    },
    data: {
      status: "EXPIRED",
    },
  });

  // 7. 派发释槽事件（由外层在 SAVEPOINT 内同步执行候补递补）
  if (options?.onSlotReleased) {
    for (const event of releasedEvents) {
      await options.onSlotReleased(event);
    }
  }

  return { creditScore, bannedUntil };
}
