import { describe, expect, it } from "vitest";
import {
  buildCreditDistributionOption,
  buildHeatmapOption,
  buildHourlyComparisonOption,
  buildSpaceBreakdownOption,
  computeHeatmapMetricPercent,
  formatClockOffsetLabel,
  formatMinutesAsReadable,
  formatPercent,
  summarizeSweepResult,
} from "../analyticsHelpers";

describe("analyticsHelpers", () => {
  it("formats percentages, durations, and clock offsets accurately", () => {
    expect(formatPercent(0.7534)).toBe("75.3%");
    expect(formatPercent(-0.2)).toBe("0.0%");
    expect(formatPercent(1.4)).toBe("100.0%");
    expect(formatPercent(Number.NaN)).toBe("0.0%");

    expect(formatMinutesAsReadable(45)).toBe("45 分钟");
    expect(formatMinutesAsReadable(120)).toBe("2 小时");
    expect(formatMinutesAsReadable(135)).toBe("2 小时 15 分");

    expect(formatClockOffsetLabel(0)).toBe("实时基准");
    expect(formatClockOffsetLabel(-5)).toBe("实时基准");
    expect(formatClockOffsetLabel(30)).toBe("+30分");
    expect(formatClockOffsetLabel(90)).toBe("+1小时30分");
    expect(formatClockOffsetLabel(1440)).toBe("+1天");
    expect(formatClockOffsetLabel(1505)).toBe("+1天1小时5分");
  });

  it("summarizes sweep summary concisely", () => {
    expect(summarizeSweepResult(null)).toBe("未执行清扫");
    expect(
      summarizeSweepResult({
        serverNow: "2026-12-19T06:00:00.000Z",
        noShowConfirmed: 0,
        noShowTempLeaves: 0,
        completedCheckIns: 0,
        completedTempLeaves: 0,
        expiredHoldings: 0,
        waitlistOffersCreated: 0,
        expiredWaitlists: 0,
        cooldownRecoveredUsers: 0,
      }),
    ).toBe("无新增逾期状态变更");
    expect(
      summarizeSweepResult({
        serverNow: "2026-12-19T06:00:00.000Z",
        noShowConfirmed: 2,
        noShowTempLeaves: 1,
        completedCheckIns: 1,
        completedTempLeaves: 1,
        expiredHoldings: 1,
        waitlistOffersCreated: 2,
        expiredWaitlists: 0,
        cooldownRecoveredUsers: 1,
      }),
    ).toBe("爽约结算 2 · 暂离超时 1 · 自然完工 2 · 预锁超时 1 · 候补递补 2 · 冷却解封 1");
  });

  it("computes dual-metric heatmap percentages and builds ECharts options", () => {
    const cell = {
      dateIndex: 0,
      slotIndex: 18,
      slotPosition: 0,
      date: "2026-12-19",
      slotLabel: "09:00",
      bookedCount: 3,
      bookedMinutes: 90,
      attendedMinutes: 45,
      capacity: 4,
      bookingRate: 0.75,
      actualAttendanceRate: 0.375,
    };

    expect(computeHeatmapMetricPercent(cell, "booking")).toBe(75);
    expect(computeHeatmapMetricPercent(cell, "actual")).toBe(37.5);
    expect(computeHeatmapMetricPercent(cell, "gap")).toBe(37.5);

    const optBooking = buildHeatmapOption(["2026-12-19"], ["09:00"], [cell], "booking");
    const optGap = buildHeatmapOption(["2026-12-19"], ["09:00"], [cell], "gap");
    expect(Array.isArray(optBooking.series)).toBe(true);
    expect(Array.isArray(optGap.series)).toBe(true);

    const hourlyOpt = buildHourlyComparisonOption([
      {
        slotIndex: 18,
        slotLabel: "09:00",
        bookedSlots: 3,
        bookedMinutes: 90,
        attendedMinutes: 45,
        noShowCount: 1,
        bookingRate: 0.75,
        actualAttendanceRate: 0.375,
      },
    ]);
    expect(Array.isArray(hourlyOpt.series)).toBe(true);

    const spaceOpt = buildSpaceBreakdownOption([
      {
        spaceNodeId: "n1",
        spaceNodeName: "一层东区",
        spacePath: "/1f-east/",
        resourceCount: 4,
        activeResourceCount: 4,
        reservationCount: 5,
        noShowCount: 1,
        bookingRate: 0.6,
        actualAttendanceRate: 0.4,
      },
    ]);
    expect(Array.isArray(spaceOpt.series)).toBe(true);

    const creditOpt = buildCreditDistributionOption([
      { bucket: "90-100", label: "90–100 优秀", count: 2 },
      { bucket: "75-89", label: "75–89 良好", count: 1 },
      { bucket: "60-74", label: "60–74 预警", count: 0 },
      { bucket: "<60", label: "<60 冷却中", count: 0 },
    ]);
    expect(Array.isArray(creditOpt.series)).toBe(true);
  });
});
