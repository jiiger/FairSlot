import { z } from "zod";
import type { SweepSummaryDto } from "./waitlist";

export const AnalyticsQuerySchema = z
  .object({
    venueId: z.string().trim().min(1).optional(),
    venueSlug: z.string().trim().min(1).optional(),
    days: z.coerce.number().int().min(1, "统计天数最少为 1 天").max(30, "统计天数最多为 30 天").default(7),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "结束日期格式必须为 YYYY-MM-DD")
      .optional(),
  })
  .strict();

export type AnalyticsQuery = z.infer<typeof AnalyticsQuerySchema>;

export interface AnalyticsKpiDto {
  totalReservations: number;
  completedCount: number;
  activeCount: number;
  noShowCount: number;
  cancelledCount: number;
  bookingRate: number;
  actualAttendanceRate: number;
  attendanceGap: number;
  noShowRate: number;
  totalSellableMinutes: number;
  totalBookedMinutes: number;
  totalAttendedMinutes: number;
  earlyCheckoutCount: number;
  earlyCheckoutReleasedMinutes: number;
  waitlistTotal: number;
  waitlistOfferedCount: number;
  waitlistFulfilledCount: number;
  waitlistConversionRate: number;
}

export interface AnalyticsHeatmapCellDto {
  dateIndex: number;
  slotIndex: number;
  slotPosition: number;
  date: string;
  slotLabel: string;
  bookedCount: number;
  bookedMinutes: number;
  attendedMinutes: number;
  capacity: number;
  bookingRate: number;
  actualAttendanceRate: number;
}

export interface AnalyticsHourlyComparisonDto {
  slotIndex: number;
  slotLabel: string;
  bookedSlots: number;
  bookedMinutes: number;
  attendedMinutes: number;
  noShowCount: number;
  bookingRate: number;
  actualAttendanceRate: number;
}

export interface AnalyticsSpaceNodeBreakdownDto {
  spaceNodeId: string;
  spaceNodeName: string;
  spacePath: string;
  resourceCount: number;
  activeResourceCount: number;
  reservationCount: number;
  noShowCount: number;
  bookingRate: number;
  actualAttendanceRate: number;
}

export interface AnalyticsCreditBucketDto {
  bucket: "90-100" | "75-89" | "60-74" | "<60";
  label: string;
  count: number;
}

export interface VenueAnalyticsData {
  serverNow: string;
  venue: {
    id: string;
    slug: string;
    name: string;
    scenarioType: string;
    slotDurationMinutes: 30 | 60;
    openStartMinute: number;
    openEndMinute: number;
    totalResourceCount: number;
    activeResourceCount: number;
  };
  window: {
    days: number;
    startDate: string;
    endDate: string;
  };
  kpi: AnalyticsKpiDto;
  heatmap: {
    dates: string[];
    slotLabels: string[];
    cells: AnalyticsHeatmapCellDto[];
  };
  hourlyComparison: AnalyticsHourlyComparisonDto[];
  spaceNodeBreakdown: AnalyticsSpaceNodeBreakdownDto[];
  creditDistribution: {
    totalUsers: number;
    bannedUsers: number;
    buckets: AnalyticsCreditBucketDto[];
  };
  sweepApplied: SweepSummaryDto;
}
