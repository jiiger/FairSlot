import { z } from "zod";
import type { ReservationStatus } from "./credit";
import type { QuotaMode, SlotDurationMinutes } from "./policy";
import type { NodeUnavailableReason } from "./venue";

export const BOOKING_DATE_FORMAT_REGEX = /^\d{4}-\d{2}-\d{2}$/;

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
