// 统一周六→周五周期与自然月周期工具（全部基于上海时间 Asia/Shanghai）。
import { shanghaiDay } from './schedule.mjs';

const DAY_MS = 864e5;
const WEEKDAYS = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YM_RE = /^(\d{4})-(\d{2})$/;

export function isValidYmd(ymd) {
  const m = YMD_RE.exec(String(ymd || '').trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

export function isValidYm(ym) {
  const m = YM_RE.exec(String(ym || '').trim());
  if (!m) return false;
  const month = Number(m[2]);
  return month >= 1 && month <= 12;
}

export function addDaysYmd(ymd, days) {
  return shanghaiDay(new Date(Date.parse(`${ymd}T12:00:00+08:00`) + days * DAY_MS));
}

const SHANGHAI_WEEKDAY_FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', weekday: 'short' });

export function shanghaiWeekdayIndex(date = new Date()) {
  const name = SHANGHAI_WEEKDAY_FMT.format(date);
  return WEEKDAYS[name] ?? 0;
}

export function shanghaiMidnightIso(ymd) {
  return new Date(`${ymd}T00:00:00+08:00`).toISOString();
}

export function shortMd(ymd) {
  const [, month, day] = String(ymd || '').split('-');
  return `${Number(month)}/${Number(day)}`;
}

// 返回给定日期所在周（周六 00:00 至 次周五 23:59）的起始周六 YYYY-MM-DD。
export function saturdayOfWeek(date = new Date()) {
  const isStr = typeof date === 'string' && isValidYmd(date);
  const today = isStr ? date.trim() : shanghaiDay(date instanceof Date ? date : new Date());
  const ref = isStr ? new Date(`${today}T12:00:00+08:00`) : (date instanceof Date ? date : new Date());
  const daysSinceSat = (shanghaiWeekdayIndex(ref) + 2) % 7;
  return addDaysYmd(today, -daysSinceSat);
}

// 构造周六→周五窗口：左闭右开 [from 00:00+08:00, until 00:00+08:00)，闭区间展示 from(周六)–to(周五)。
export function buildWeekWindow(startSaturday, now = new Date()) {
  const from = saturdayOfWeek(startSaturday);
  const until = addDaysYmd(from, 7);
  const to = addDaysYmd(from, 6);
  const currentSat = saturdayOfWeek(now);
  return {
    kind: 'week',
    key: from,
    from,
    to,
    until,
    label: `${shortMd(from)}–${shortMd(to)}`,
    fullLabel: `${from}（周六）至 ${to}（周五）`,
    startIso: shanghaiMidnightIso(from),
    endIso: shanghaiMidnightIso(until),
    inProgress: from === currentSat,
  };
}

// offset = 0 为本周（进行中），offset = -1 为最近完整周（上周六~本周五的上一完整周期）。
export function weekBounds(now = new Date(), { offset = -1 } = {}) {
  const currentSat = saturdayOfWeek(now);
  const targetSat = addDaysYmd(currentSat, Number(offset || 0) * 7);
  return buildWeekWindow(targetSat, now);
}

export function weekBoundsByStart(ymd, now = new Date()) {
  const clean = String(ymd || '').trim();
  if (!isValidYmd(clean)) return weekBounds(now, { offset: -1 });
  return buildWeekWindow(clean, now);
}

export function previousWeekWindow(win, now = new Date()) {
  return buildWeekWindow(addDaysYmd(win.from, -7), now);
}

export function buildMonthWindow(ym, now = new Date()) {
  const [year, month] = String(ym).split('-').map(Number);
  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const until = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
  const to = addDaysYmd(until, -1);
  const todayYm = shanghaiDay(now).slice(0, 7);
  return {
    kind: 'month',
    key: `${year}-${String(month).padStart(2, '0')}`,
    from,
    to,
    until,
    label: `${year}年${month}月`,
    fullLabel: `${from} 至 ${to}`,
    startIso: shanghaiMidnightIso(from),
    endIso: shanghaiMidnightIso(until),
    inProgress: `${year}-${String(month).padStart(2, '0')}` === todayYm,
  };
}

// offset = 0 为本月，offset = -1 为上月。
export function monthBounds(now = new Date(), { offset = 0 } = {}) {
  const [year, month] = shanghaiDay(now).split('-').map(Number);
  const total = year * 12 + (month - 1) + Number(offset || 0);
  const targetYear = Math.floor(total / 12);
  const targetMonth = (total % 12 + 12) % 12 + 1;
  return buildMonthWindow(`${targetYear}-${String(targetMonth).padStart(2, '0')}`, now);
}

export function monthBoundsByYm(ym, now = new Date()) {
  const clean = String(ym || '').trim();
  if (!isValidYm(clean)) return monthBounds(now, { offset: 0 });
  return buildMonthWindow(clean, now);
}

export function previousMonthWindow(win, now = new Date()) {
  const [year, month] = String(win.key || win.from.slice(0, 7)).split('-').map(Number);
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  return buildMonthWindow(`${prevYear}-${String(prevMonth).padStart(2, '0')}`, now);
}

export function recentWeekOptions(now = new Date(), count = 8) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const offset = -i;
    const win = weekBounds(now, { offset });
    const tag = offset === 0 ? '本周(进行中)' : (offset === -1 ? '上周(完整周)' : '');
    list.push({ ...win, tag });
  }
  return list;
}

export function recentMonthOptions(now = new Date(), count = 6) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const offset = -i;
    const win = monthBounds(now, { offset });
    const tag = offset === 0 ? '本月(进行中)' : (offset === -1 ? '上月' : '');
    list.push({ ...win, tag });
  }
  return list;
}
