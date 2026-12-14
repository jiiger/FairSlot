import { describe, expect, it } from "vitest";
import {
  MINUTES_PER_DAY,
  SHANGHAI_OFFSET_MINUTES,
  SHANGHAI_TIMEZONE,
  addShanghaiDays,
  assertValidDate,
  computeCheckinDeadline,
  dateToSlotIndex,
  diffShanghaiDays,
  formatShanghaiDate,
  getDaysInMonth,
  getMaxSlotCount,
  getShanghaiIsoWeekday,
  getShanghaiMinuteOfDay,
  getShanghaiWeekRange,
  isLeapYear,
  parseShanghaiDate,
  shanghaiDateMinuteToUtcDate,
  slotIndexToRange,
  slotSpanToRange,
} from "../shanghaiTime";

describe("shanghaiTime (+08:00 纯算术时间模块白盒测试)", () => {
  describe("常量与基础日期校验", () => {
    it("暴露固定的上海时区常量", () => {
      expect(SHANGHAI_TIMEZONE).toBe("Asia/Shanghai");
      expect(SHANGHAI_OFFSET_MINUTES).toBe(480);
      expect(MINUTES_PER_DAY).toBe(1440);
    });

    it("assertValidDate 拦截非法 Date 与非 Date 值", () => {
      expect(() => assertValidDate(new Date("2026-12-14T00:00:00.000Z"))).not.toThrow();
      expect(() => assertValidDate(new Date(Number.NaN), "now")).toThrow(RangeError);
      expect(() => assertValidDate("2026-12-14" as unknown as Date)).toThrow(RangeError);
    });

    it("isLeapYear 覆盖普通闰年、百年非闰年、四百年闰年与平年四分支", () => {
      expect(isLeapYear(2024)).toBe(true);
      expect(isLeapYear(1900)).toBe(false);
      expect(isLeapYear(2000)).toBe(true);
      expect(isLeapYear(2026)).toBe(false);
    });

    it("getDaysInMonth 覆盖二月闰平年、大小月及非法月份边界", () => {
      expect(getDaysInMonth(2024, 2)).toBe(29);
      expect(getDaysInMonth(2026, 2)).toBe(28);
      expect(getDaysInMonth(2026, 4)).toBe(30);
      expect(getDaysInMonth(2026, 12)).toBe(31);
      expect(() => getDaysInMonth(2026, 0)).toThrow(RangeError);
      expect(() => getDaysInMonth(2026, 13)).toThrow(RangeError);
      expect(() => getDaysInMonth(2026, 1.5)).toThrow(RangeError);
    });

    it("parseShanghaiDate 严格校验格式与公历合法性", () => {
      expect(parseShanghaiDate("2024-02-29")).toEqual({ year: 2024, month: 2, day: 29 });
      expect(() => parseShanghaiDate("2026-2-9")).toThrow(RangeError);
      expect(() => parseShanghaiDate("2026/12/14")).toThrow(RangeError);
      expect(() => parseShanghaiDate("2026-00-10")).toThrow(RangeError);
      expect(() => parseShanghaiDate("2026-13-01")).toThrow(RangeError);
      expect(() => parseShanghaiDate("2026-02-29")).toThrow(RangeError);
      expect(() => parseShanghaiDate("2026-04-31")).toThrow(RangeError);
      expect(() => parseShanghaiDate("2026-04-00")).toThrow(RangeError);
    });
  });

  describe("跨零点双时区一致性（TZ=UTC vs TZ=Asia/Shanghai）", () => {
    it("formatShanghaiDate 在 UTC 15:59:59 与 16:00:00 零点边界精确换日", () => {
      // UTC 15:59:59.999 = 北京 23:59:59.999
      expect(formatShanghaiDate(new Date("2026-12-13T15:59:59.999Z"))).toBe("2026-12-13");
      // UTC 16:00:00.000 = 北京 00:00:00.000（跨日瞬间）
      expect(formatShanghaiDate(new Date("2026-12-13T16:00:00.000Z"))).toBe("2026-12-14");
      // 跨年临界点：UTC 2026-12-31 16:00:00 = 北京 2027-01-01 00:00:00
      expect(formatShanghaiDate(new Date("2026-12-31T16:00:00.000Z"))).toBe("2027-01-01");
    });

    it("addShanghaiDays 与 diffShanghaiDays 处理正负偏移、闰年与跨年", () => {
      expect(addShanghaiDays("2026-12-14", 0)).toBe("2026-12-14");
      expect(addShanghaiDays("2026-12-14", 7)).toBe("2026-12-21");
      expect(addShanghaiDays("2026-12-31", 1)).toBe("2027-01-01");
      expect(addShanghaiDays("2024-03-01", -1)).toBe("2024-02-29");
      expect(() => addShanghaiDays("2026-12-14", 1.5)).toThrow(RangeError);

      expect(diffShanghaiDays("2026-12-14", "2026-12-21")).toBe(7);
      expect(diffShanghaiDays("2026-12-21", "2026-12-14")).toBe(-7);
      expect(diffShanghaiDays("2026-12-14", "2026-12-14")).toBe(0);
    });

    it("getShanghaiMinuteOfDay 返回 0..1439 当日分钟数", () => {
      expect(getShanghaiMinuteOfDay(new Date("2026-12-13T16:00:00.000Z"))).toBe(0);
      expect(getShanghaiMinuteOfDay(new Date("2026-12-14T00:00:00.000Z"))).toBe(480); // 08:00
      expect(getShanghaiMinuteOfDay(new Date("2026-12-14T15:59:59.000Z"))).toBe(1439); // 23:59
    });
  });

  describe("ISO 1..7 星期与自然周范围", () => {
    it("getShanghaiIsoWeekday 覆盖周一(1)..周日(7) 及 Date/string 双入参", () => {
      // 2026-12-14 是周一
      expect(getShanghaiIsoWeekday("2026-12-14")).toBe(1);
      expect(getShanghaiIsoWeekday("2026-12-19")).toBe(6);
      expect(getShanghaiIsoWeekday("2026-12-20")).toBe(7); // 周日 = 7

      // UTC 2026-12-19T16:00:00Z = 北京 2026-12-20 00:00:00 (周日 = 7)
      expect(getShanghaiIsoWeekday(new Date("2026-12-19T16:00:00.000Z"))).toBe(7);
      // UTC 2026-12-20T16:00:00Z = 北京 2026-12-21 00:00:00 (周一 = 1)
      expect(getShanghaiIsoWeekday(new Date("2026-12-20T16:00:00.000Z"))).toBe(1);
    });

    it("getShanghaiWeekRange 正确计算周一至周日（含周日输入与跨年）", () => {
      expect(getShanghaiWeekRange("2026-12-14")).toEqual({
        weekStart: "2026-12-14",
        weekEnd: "2026-12-20",
      });
      expect(getShanghaiWeekRange("2026-12-20")).toEqual({
        weekStart: "2026-12-14",
        weekEnd: "2026-12-20",
      });
      expect(getShanghaiWeekRange(new Date("2026-12-31T16:00:00.000Z"))).toEqual({
        weekStart: "2026-12-28",
        weekEnd: "2027-01-03",
      });
    });
  });

  describe("00:00 锚定槽位编址与签到截止时间", () => {
    it("shanghaiDateMinuteToUtcDate 支持 [0, 1440] 并拒绝越界/小数", () => {
      expect(shanghaiDateMinuteToUtcDate("2026-12-14", 0).toISOString()).toBe(
        "2026-12-13T16:00:00.000Z",
      );
      expect(shanghaiDateMinuteToUtcDate("2026-12-14", 480).toISOString()).toBe(
        "2026-12-14T00:00:00.000Z",
      );
      expect(shanghaiDateMinuteToUtcDate("2026-12-14", 1440).toISOString()).toBe(
        "2026-12-14T16:00:00.000Z",
      );
      expect(() => shanghaiDateMinuteToUtcDate("2026-12-14", -1)).toThrow(RangeError);
      expect(() => shanghaiDateMinuteToUtcDate("2026-12-14", 1441)).toThrow(RangeError);
      expect(() => shanghaiDateMinuteToUtcDate("2026-12-14", 30.5)).toThrow(RangeError);
    });

    it("slotIndexToRange 与 slotSpanToRange 精确支持 60m 与 30m 槽粒度", () => {
      expect(getMaxSlotCount(60)).toBe(24);
      expect(getMaxSlotCount(30)).toBe(48);

      // 60m: slot 8 => 北京 08:00-09:00 => UTC 00:00-01:00
      const slot8 = slotIndexToRange("2026-12-14", 8, 60);
      expect(slot8.startAt.toISOString()).toBe("2026-12-14T00:00:00.000Z");
      expect(slot8.endAt.toISOString()).toBe("2026-12-14T01:00:00.000Z");

      // 30m: 末槽 slot 47 => 北京 23:30-24:00
      const lastHalfHour = slotIndexToRange("2026-12-14", 47, 30);
      expect(lastHalfHour.startAt.toISOString()).toBe("2026-12-14T15:30:00.000Z");
      expect(lastHalfHour.endAt.toISOString()).toBe("2026-12-14T16:00:00.000Z");

      // 连续多槽 60m: [19, 20] => 北京 19:00-21:00
      const span = slotSpanToRange("2026-12-14", 19, 20, 60);
      expect(span.startAt.toISOString()).toBe("2026-12-14T11:00:00.000Z");
      expect(span.endAt.toISOString()).toBe("2026-12-14T13:00:00.000Z");

      // 越界、倒挂与非整数槽号拦截
      expect(() => slotSpanToRange("2026-12-14", -1, 2, 60)).toThrow(RangeError);
      expect(() => slotSpanToRange("2026-12-14", 20, 19, 60)).toThrow(RangeError);
      expect(() => slotSpanToRange("2026-12-14", 23, 24, 60)).toThrow(RangeError);
      expect(() => slotSpanToRange("2026-12-14", 47, 48, 30)).toThrow(RangeError);
      expect(() => slotSpanToRange("2026-12-14", 1.5, 2, 60)).toThrow(RangeError);
      expect(() => slotSpanToRange("2026-12-14", 1, 2.5, 60)).toThrow(RangeError);
    });

    it("dateToSlotIndex 映射当日 00:00 锚定槽号", () => {
      expect(dateToSlotIndex(new Date("2026-12-13T16:00:00.000Z"), 60)).toBe(0);
      expect(dateToSlotIndex(new Date("2026-12-14T00:29:59.000Z"), 30)).toBe(16); // 08:29 => slot 16
      expect(dateToSlotIndex(new Date("2026-12-14T00:30:00.000Z"), 30)).toBe(17); // 08:30 => slot 17
      expect(dateToSlotIndex(new Date("2026-12-14T15:59:00.000Z"), 60)).toBe(23);
    });

    it("computeCheckinDeadline 覆盖提前预约、开场后捡漏与末段截断三种情况", () => {
      const { startAt, endAt } = slotIndexToRange("2026-12-14", 8, 60); // 08:00 - 09:00

      // 1. 提前预约：以 startAt + 15m 为准 (08:15)
      const preBooked = computeCheckinDeadline({
        startAt,
        endAt,
        confirmedOrCreatedAt: shanghaiDateMinuteToUtcDate("2026-12-14", 450), // 07:30
        checkinGraceMinutes: 15,
      });
      expect(preBooked.toISOString()).toBe(shanghaiDateMinuteToUtcDate("2026-12-14", 495).toISOString());

      // 2. 开场后捡漏（08:20 下单）：以 confirmedAt + 15m 为准 (08:35)
      const pickup = computeCheckinDeadline({
        startAt,
        endAt,
        confirmedOrCreatedAt: shanghaiDateMinuteToUtcDate("2026-12-14", 500), // 08:20
        checkinGraceMinutes: 15,
      });
      expect(pickup.toISOString()).toBe(shanghaiDateMinuteToUtcDate("2026-12-14", 515).toISOString());

      // 3. 临近结束（08:50 确认 + 15m = 09:05 > endAt）：截断为 endAt (09:00)
      const clamped = computeCheckinDeadline({
        startAt,
        endAt,
        confirmedOrCreatedAt: shanghaiDateMinuteToUtcDate("2026-12-14", 530), // 08:50
        checkinGraceMinutes: 15,
      });
      expect(clamped.toISOString()).toBe(endAt.toISOString());

      // 非法区间与负宽限拦截
      expect(() =>
        computeCheckinDeadline({
          startAt: endAt,
          endAt: startAt,
          confirmedOrCreatedAt: startAt,
          checkinGraceMinutes: 15,
        }),
      ).toThrow(RangeError);
      expect(() =>
        computeCheckinDeadline({
          startAt,
          endAt,
          confirmedOrCreatedAt: startAt,
          checkinGraceMinutes: -1,
        }),
      ).toThrow(RangeError);
    });
  });
});
