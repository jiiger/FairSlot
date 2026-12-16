import { z } from "zod";
import type {
  CancelPenaltyTier,
  CreditLedgerReason,
  ReservationStatus,
  RewardSkipReason,
} from "./credit";
import type { QuotaMode, SlotDurationMinutes } from "./policy";
import type { NodeUnavailableReason } from "./venue";

export const BOOKING_DATE_FORMAT_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const CHECKIN_CODE_INPUT_REGEX = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

export const BookingDateSchema = z
  .string()
  .regex(BOOKING_DATE_FORMAT_REGEX, "预约日期必须为 YYYY-MM-DD 格式");

export const CreateReservationRequestSchema = z
  .object({
    resourceId: z.string().trim().min(1, "resourceId 不能为空"),
    bookingDate: BookingDateSchema,
    startSlot: z.number().int("startSlot 必须为整数").min(0, "startSlot 不能小于 0").max(47, "startSlot 超出单日范围"),
    endSlot: z.number().int("endSlot 必须为整数").min(0, "endSlot 不能小于 0").max(47, "endSlot 超出单日范围"),
  })
  .strict()
  .superRefine((payload, ctx) => {
    if (payload.endSlot < payload.startSlot) {
      ctx.addIssue({
        code: "custom",
        path: ["endSlot"],
        message: "结束槽位 endSlot 不能早于开始槽位 startSlot",
      });
    }
  });

export type CreateReservationRequest = z.infer<typeof CreateReservationRequestSchema>;

export type SlotGridStatus = "AVAILABLE" | "PICKUP" | "OCCUPIED" | "PAST" | "UNAVAILABLE";

export interface ResourceSlotItemDto {
  slotIndex: number;
  startLabel: string;
  endLabel: string;
  startAt: string;
  endAt: string;
  cost: number;
  status: SlotGridStatus;
  occupiedBySelf: boolean;
  canWaitlist: boolean;
}

export interface ActiveReservationRangeDto {
  reservationId: string;
  startAt: string;
  endAt: string;
}

export interface UserVenueQuotaSummaryDto {
  mode: QuotaMode;
  periodLabel: string;
  used: number;
  limit: number;
  remaining: number;
  activeCount: number;
  maxActiveReservations: number;
  creditScore: number;
  minScoreToBook: number;
  isBanned: boolean;
  bannedUntil: string | null;
  activeSameVenueRanges: ActiveReservationRangeDto[];
}

export interface ResourceGridPolicyDto {
  slotDurationMinutes: SlotDurationMinutes;
  openStartMinute: number;
  openEndMinute: number;
  maxAdvanceDays: number;
  minPickupRemainingMinutes: number;
  waitlistCutoffMinutes: number;
  quotaMode: QuotaMode;
  quotaLimit: number;
  maxActiveReservations: number;
  minScoreToBook: number;
  checkinEarlyMinutes: number;
  checkinGraceMinutes: number;
  allowTempLeave: boolean;
}

export interface ResourceGridTargetDto {
  id: string;
  venueId: string;
  venueSlug: string;
  venueName: string;
  code: string;
  name: string;
  spacePath: string;
  spaceBreadcrumb: string[];
  isEffectiveAvailable: boolean;
  unavailableReason: NodeUnavailableReason;
}

export interface ResourceDayGridData {
  serverNow: string;
  today: string;
  bookingDate: string;
  minBookingDate: string;
  maxBookingDate: string;
  resource: ResourceGridTargetDto;
  effectivePolicy: ResourceGridPolicyDto;
  slots: ResourceSlotItemDto[];
  quotaSummary: UserVenueQuotaSummaryDto | null;
}

export interface ReservationDto {
  id: string;
  venueId: string;
  venueSlug: string;
  venueName: string;
  resourceId: string;
  resourceCode: string;
  resourceName: string;
  bookingDate: string;
  startSlot: number;
  endSlot: number;
  startLabel: string;
  endLabel: string;
  startAt: string;
  endAt: string;
  checkinDeadlineAt: string;
  quotaCost: number;
  quotaMode: QuotaMode;
  status: ReservationStatus;
  checkinCode: string;
  isPickup: boolean;
  createdAt: string;
}

export interface CreateReservationData {
  reservation: ReservationDto;
}

/**
 * 管理员本场馆 6 位去混淆核销码验码请求体
 */
export const AdminCheckInRequestSchema = z
  .object({
    venueId: z.string().trim().min(1, "venueId 不能为空"),
    checkinCode: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => CHECKIN_CODE_INPUT_REGEX.test(v), {
        message: "核销码必须为 6 位有效字符（不含 0/O/1/I）",
      }),
  })
  .strict();

export type AdminCheckInRequest = z.infer<typeof AdminCheckInRequestSchema>;

/**
 * 取消预约请求体（普通用户 USER_CANCELLED / 管理员故障免责 ADMIN_MAINTENANCE）
 */
export const CancelReasonInputSchema = z.enum(["USER_CANCELLED", "ADMIN_MAINTENANCE"]);
export type CancelReasonInput = z.infer<typeof CancelReasonInputSchema>;

export const CancelReservationRequestSchema = z
  .object({
    reason: CancelReasonInputSchema.default("USER_CANCELLED"),
    venueId: z.string().trim().min(1, "venueId 不能为空").optional(),
    note: z.string().trim().max(200, "备注不能超过 200 字").optional(),
  })
  .strict();

export type CancelReservationRequest = z.infer<typeof CancelReservationRequestSchema>;

export interface CancelPreviewDto {
  tier: CancelPenaltyTier;
  penalty: number;
  nextScore: number;
  willTriggerBan: boolean;
}

export interface ReservationListItemDto extends ReservationDto {
  userId: string;
  userName: string;
  userEmail: string;
  tempLeaveCount: number;
  maxTempLeaveCount: number;
  allowTempLeave: boolean;
  tempLeaveMaxMinutes: number;
  tempLeaveUntil: string | null;
  holdExpiresAt: string | null;
  waitlistEntryId: string | null;
  checkedInAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  minRewardFulfillMinutes: number;
  completedReward: number;
  cancelPreview: CancelPreviewDto | null;
}

export interface ReservationsListData {
  serverNow: string;
  demoSelfCheckInEnabled: boolean;
  reservations: ReservationListItemDto[];
}

export interface CheckInMutationData {
  reservation: ReservationListItemDto;
}

export interface CheckoutMutationData {
  reservation: ReservationListItemDto;
  releasedSlots: number[];
  rewardDelta: number;
  nextCreditScore: number;
  rewardSkippedReason: RewardSkipReason | null;
}

export interface CancelMutationData {
  reservation: ReservationListItemDto;
  cancelTier: CancelPenaltyTier;
  penaltyDelta: number;
  nextCreditScore: number;
  isBanTriggeredOrExtended: boolean;
  bannedUntil: string | null;
}

export interface CreditLedgerEntryDto {
  id: string;
  reservationId: string | null;
  delta: number;
  balanceAfter: number;
  reason: CreditLedgerReason;
  createdAt: string;
  reservationSummary: {
    id: string;
    venueName: string;
    resourceName: string;
    bookingDate: string;
    startLabel: string;
    endLabel: string;
  } | null;
}

export interface CreditLedgerResponseData {
  serverNow: string;
  user: {
    id: string;
    creditScore: number;
    bannedUntil: string | null;
    isBanned: boolean;
  };
  todayRewarded: number;
  dailyRewardCap: number;
  items: CreditLedgerEntryDto[];
}
