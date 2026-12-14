/**
 * FairSlot 上海时区（Asia/Shanghai, UTC+8）纯算术时间与槽位编址模块
 *
 * 设计约束：
 * 1. 零外部依赖，严禁调用 Date.now()、无参 new Date() 或宿主机本地时区方法（getHours/getDay 等）；
 * 2. 所有日期、槽位与 ISO 星期均通过固定 +08:00 偏移与 UTC 纯算术计算，确保 TZ=UTC 与 TZ=Asia/Shanghai 输出一致；
 * 3. 所有时间槽严格锚定当日 00:00（slotIndex = minuteOfDay / slotDurationMinutes），杜绝跨零点隔夜单。
 */

export const SHANGHAI_TIMEZONE = "Asia/Shanghai" as const;
export const SHANGHAI_OFFSET_MINUTES = 480;
export const SHANGHAI_OFFSET_MS = SHANGHAI_OFFSET_MINUTES * 60 * 1000;
export const MS_PER_MINUTE = 60 * 1000;
export const MINUTES_PER_DAY = 1440;
export const MS_PER_DAY = MINUTES_PER_DAY * MS_PER_MINUTE;

export type SlotDurationMinutes = 30 | 60;

export interface ShanghaiDateParts {
  year: number;
  month: number;
  day: number;
}

export interface SlotTimeRange {
  startAt: Date;
  endAt: Date;
}

export interface ShanghaiWeekRange {
  weekStart: string;
  weekEnd: string;
}

export interface CheckinDeadlineInput {
  startAt: Date;
  endAt: Date;
  confirmedOrCreatedAt: Date;
  checkinGraceMinutes: number;
}

const BOOKING_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad4(value: number): string {
  return String(value).padStart(4, "0");
}

export function assertValidDate(date: Date, label = "date"): void {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid Date for ${label}`);
  }
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function getDaysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Invalid month: ${month}`);
  }
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  return DAYS_IN_MONTH[month - 1];
}

export function parseShanghaiDate(bookingDate: string): ShanghaiDateParts {
  const match = BOOKING_DATE_REGEX.exec(bookingDate);
  if (!match) {
    throw new RangeError(`Invalid bookingDate format: "${bookingDate}", expected YYYY-MM-DD`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12) {
    throw new RangeError(`Invalid month in bookingDate: "${bookingDate}"`);
  }

  const maxDay = getDaysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new RangeError(`Invalid day in bookingDate: "${bookingDate}"`);
  }

  return { year, month, day };
}

function shanghaiMidnightUtcMs(bookingDate: string): number {
  const { year, month, day } = parseShanghaiDate(bookingDate);
  return Date.UTC(year, month - 1, day) - SHANGHAI_OFFSET_MS;
}

/**
 * 将任意 UTC Date 转为北京时间自然日字符串 YYYY-MM-DD
 */
export function formatShanghaiDate(date: Date): string {
  assertValidDate(date, "date");
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

/**
 * 北京时间自然日增减（支持正负整数与 0）
 */
export function addShanghaiDays(bookingDate: string, deltaDays: number): string {
  if (!Number.isInteger(deltaDays)) {
    throw new RangeError(`deltaDays must be an integer, received: ${deltaDays}`);
  }
  const baseUtcMs = shanghaiMidnightUtcMs(bookingDate);
  return formatShanghaiDate(new Date(baseUtcMs + deltaDays * MS_PER_DAY));
}

/**
 * 计算两个北京自然日的有符号天数差（toDate - fromDate）
 */
export function diffShanghaiDays(fromDate: string, toDate: string): number {
  const fromMs = shanghaiMidnightUtcMs(fromDate);
  const toMs = shanghaiMidnightUtcMs(toDate);
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

/**
 * 获取某时刻在北京时间当日距 00:00 的分钟数（0..1439）
 */
export function getShanghaiMinuteOfDay(date: Date): number {
  assertValidDate(date, "date");
  const shifted = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

/**
 * 获取 ISO 星期编号（周一=1 .. 周六=6, 周日=7）
 */
export function getShanghaiIsoWeekday(dateOrBookingDate: Date | string): number {
  const shiftedMs =
    typeof dateOrBookingDate === "string"
      ? shanghaiMidnightUtcMs(dateOrBookingDate) + SHANGHAI_OFFSET_MS
      : (assertValidDate(dateOrBookingDate, "dateOrBookingDate"),
        dateOrBookingDate.getTime() + SHANGHAI_OFFSET_MS);

  const utcDay = new Date(shiftedMs).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

/**
 * 获取所在北京自然周（周一..周日）的起止日期
 */
export function getShanghaiWeekRange(dateOrBookingDate: Date | string): ShanghaiWeekRange {
  const bookingDate =
    typeof dateOrBookingDate === "string"
      ? (parseShanghaiDate(dateOrBookingDate), dateOrBookingDate)
      : formatShanghaiDate(dateOrBookingDate);

  const isoWeekday = getShanghaiIsoWeekday(bookingDate);
  const weekStart = addShanghaiDays(bookingDate, -(isoWeekday - 1));
  const weekEnd = addShanghaiDays(weekStart, 6);
  return { weekStart, weekEnd };
}

/**
 * 将（北京自然日 + 当日分钟偏移 0..1440）转为精确 UTC Date
 * 注：minuteOfDay = 1440 表示当日 24:00（即次日 00:00）
 */
export function shanghaiDateMinuteToUtcDate(bookingDate: string, minuteOfDay: number): Date {
  if (!Number.isInteger(minuteOfDay) || minuteOfDay < 0 || minuteOfDay > MINUTES_PER_DAY) {
    throw new RangeError(`minuteOfDay must be an integer in [0, 1440], received: ${minuteOfDay}`);
  }
  const midnightUtcMs = shanghaiMidnightUtcMs(bookingDate);
  return new Date(midnightUtcMs + minuteOfDay * MS_PER_MINUTE);
}

export function getMaxSlotCount(slotDurationMinutes: SlotDurationMinutes): number {
  return MINUTES_PER_DAY / slotDurationMinutes;
}

/**
 * 单槽编号转精确时间区间 [startAt, endAt)（锚定当日 00:00）
 */
export function slotIndexToRange(
  bookingDate: string,
  slotIndex: number,
  slotDurationMinutes: SlotDurationMinutes,
): SlotTimeRange {
  return slotSpanToRange(bookingDate, slotIndex, slotIndex, slotDurationMinutes);
}

/**
 * 闭区间连续槽位 [startSlot, endSlot] 转精确时间区间 [startAt, endAt)
 */
export function slotSpanToRange(
  bookingDate: string,
  startSlot: number,
  endSlot: number,
  slotDurationMinutes: SlotDurationMinutes,
): SlotTimeRange {
  const maxSlots = getMaxSlotCount(slotDurationMinutes);
  if (!Number.isInteger(startSlot) || !Number.isInteger(endSlot)) {
    throw new RangeError(`Slot indices must be integers: [${startSlot}, ${endSlot}]`);
  }
  if (startSlot < 0 || endSlot >= maxSlots || endSlot < startSlot) {
    throw new RangeError(
      `Invalid slot span [${startSlot}, ${endSlot}] for duration ${slotDurationMinutes}m (max index ${maxSlots - 1})`,
    );
  }

  const startAt = shanghaiDateMinuteToUtcDate(bookingDate, startSlot * slotDurationMinutes);
  const endAt = shanghaiDateMinuteToUtcDate(bookingDate, (endSlot + 1) * slotDurationMinutes);
  return { startAt, endAt };
}

/**
 * 将任意时刻映射为其所属北京时间当日 00:00 锚定槽号（0..maxSlots-1）
 */
export function dateToSlotIndex(date: Date, slotDurationMinutes: SlotDurationMinutes): number {
  const minuteOfDay = getShanghaiMinuteOfDay(date);
  return Math.floor(minuteOfDay / slotDurationMinutes);
}

/**
 * 动态计算签到截止时间：
 * min(endAt, max(startAt, confirmedOrCreatedAt) + checkinGraceMinutes)
 */
export function computeCheckinDeadline(input: CheckinDeadlineInput): Date {
  assertValidDate(input.startAt, "startAt");
  assertValidDate(input.endAt, "endAt");
  assertValidDate(input.confirmedOrCreatedAt, "confirmedOrCreatedAt");

  if (input.endAt.getTime() <= input.startAt.getTime()) {
    throw new RangeError("endAt must be strictly greater than startAt");
  }
  if (!Number.isInteger(input.checkinGraceMinutes) || input.checkinGraceMinutes < 0) {
    throw new RangeError(`checkinGraceMinutes must be a non-negative integer`);
  }

  const anchorMs = Math.max(input.startAt.getTime(), input.confirmedOrCreatedAt.getTime());
  const graceMs = input.checkinGraceMinutes * MS_PER_MINUTE;
  return new Date(Math.min(input.endAt.getTime(), anchorMs + graceMs));
}
