import { z } from "zod";
import type { SweepSummaryDto } from "./waitlist";

/** 与 src/lib/clock.ts MAX_ADVANCE_MINUTES_PER_STEP 保持一致（30 天） */
export const DEMO_MAX_ADVANCE_MINUTES = 30 * 24 * 60;

export const DemoClockAdvanceRequestSchema = z
  .object({
    deltaMinutes: z
      .number()
      .int("快进分钟数必须为整数")
      .min(1, "虚拟时钟仅允许单调正向快进，deltaMinutes 必须 >= 1")
      .max(
        DEMO_MAX_ADVANCE_MINUTES,
        `单次快进不能超过 ${DEMO_MAX_ADVANCE_MINUTES} 分钟（30 天）`,
      ),
    runSweep: z.boolean().default(true),
  })
  .strict();

export type DemoClockAdvanceRequest = z.infer<typeof DemoClockAdvanceRequestSchema>;

export const DemoResetRequestSchema = z
  .object({
    confirm: z.literal(true).optional().default(true),
  })
  .strict();

export type DemoResetRequest = z.infer<typeof DemoResetRequestSchema>;

export interface DemoClockStatusData {
  serverNow: string;
  shanghaiDate: string;
  shanghaiTime: string;
  offsetMs: number;
  offsetMinutes: number;
  demoPinRequired: true;
}

export interface DemoClockAdvanceData extends DemoClockStatusData {
  previousOffsetMs: number;
  deltaMinutes: number;
  sweepSummary: SweepSummaryDto | null;
}

export interface DemoResetData {
  serverNow: string;
  shanghaiDate: string;
  shanghaiTime: string;
  cleared: {
    slotOccupancies: number;
    creditLedgers: number;
    reservations: number;
    waitlists: number;
    customVenues: number;
    customUsers: number;
    customLayouts: number;
  };
  seeded: {
    users: number;
    venues: number;
    spaceNodes: number;
    resources: number;
  };
  clockReset: {
    previousOffsetMs: number;
    currentOffsetMs: 0;
  };
}
