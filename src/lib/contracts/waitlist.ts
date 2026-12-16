import { z } from "zod";
import type { ReservationStatus, WaitlistStatus } from "./credit";
import { BookingDateSchema, type ReservationListItemDto } from "./reservation";

export const JoinWaitlistRequestSchema = z
  .object({
    resourceId: z.string().trim().min(1, "resourceId 不能为空"),
    bookingDate: BookingDateSchema,
    startSlot: z
      .number()
      .int("startSlot 必须为整数")
      .min(0, "startSlot 不能小于 0")
      .max(47, "startSlot 超出单日范围"),
    endSlot: z
      .number()
      .int("endSlot 必须为整数")
      .min(0, "endSlot 不能小于 0")
      .max(47, "endSlot 超出单日范围"),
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

export type JoinWaitlistRequest = z.infer<typeof JoinWaitlistRequestSchema>;

export interface WaitlistOfferedReservationDto {
  id: string;
  status: ReservationStatus;
  holdExpiresAt: string | null;
  checkinDeadlineAt: string;
  checkinCode: string;
  quotaCost: number;
}

export interface WaitlistEntryDto {
  id: string;
  userId: string;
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
  status: WaitlistStatus;
  expiresAt: string;
  createdAt: string;
  queuePosition: number | null;
  offeredReservation: WaitlistOfferedReservationDto | null;
}

export interface WaitlistListData {
  serverNow: string;
  items: WaitlistEntryDto[];
}

export interface JoinWaitlistData {
  waitlist: WaitlistEntryDto;
}

export interface CancelWaitlistData {
  waitlist: WaitlistEntryDto;
}

export interface ConfirmHoldingData {
  reservation: ReservationListItemDto;
  waitlistEntryId: string | null;
}

export interface SweepSummaryDto {
  serverNow: string;
  cooldownRecoveredUsers: number;
  expiredHoldings: number;
  completedCheckIns: number;
  completedTempLeaves: number;
  noShowTempLeaves: number;
  noShowConfirmed: number;
  expiredWaitlists: number;
  waitlistOffersCreated: number;
}
