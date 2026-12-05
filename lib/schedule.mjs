// 从麦田 schedule.mjs 复制的纯函数：判断该跑哪个钟点、按间隔排队。没有常驻采集器。
export const SHANGHAI = 'Asia/Shanghai';
const SHANGHAI_DAY_FMT = new Intl.DateTimeFormat('sv-SE', { timeZone: SHANGHAI });
const SHANGHAI_HOUR_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: SHANGHAI, hour: '2-digit', hourCycle: 'h23' });

export function shanghaiDay(date = new Date()) {
  return SHANGHAI_DAY_FMT.format(date);
}

export function shanghaiHour(date = new Date()) {
  const hour = Number(SHANGHAI_HOUR_FMT.format(date));
  return hour === 24 ? 0 : hour;
}

export function randomIntervalMs(minMinutes, maxMinutes, rng = Math.random) {
  const min = Math.floor(Number(minMinutes) * 60_000);
  const max = Math.floor(Number(maxMinutes) * 60_000);
  if (!Number.isFinite(min) || min < 0) throw new Error('间隔无效');
  if (!Number.isFinite(max) || max < min) return min;
  return min + Math.floor(rng() * (max - min + 1));
}

// 今天已经到点、且这个钟点还没跑过的最近一个档。当天最多记 2 次。
export function dueSlot(hours, runs, now = new Date()) {
  const day = shanghaiDay(now);
  const hour = shanghaiHour(now);
  const passed = [...hours].sort((a, b) => a - b).filter(item => item <= hour);
  if (!passed.length) return null;
  const slot = `${day}#${passed.at(-1)}`;
  const today = (runs || []).filter(run => run.day === day || String(run.slot || '').startsWith(`${day}#`));
  if (today.length >= 2) return null;
  if (today.some(run => run.slot === slot)) return null;
  return slot;
}

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function runPaced(items, { concurrency = 1, intervalMs = () => 0, sleep = defaultSleep, worker }) {
  const list = [...items];
  if (!list.length) return [];
  const lanes = Math.max(1, Math.min(2, Number(concurrency) || 1, list.length));
  let cursor = 0;
  const errors = [];
  async function lane(index) {
    if (index > 0) await sleep(intervalMs());
    while (cursor < list.length) {
      const item = list[cursor++];
      try { await worker(item); }
      catch (error) { errors.push(error); }
      if (cursor < list.length) await sleep(intervalMs());
    }
  }
  await Promise.all(Array.from({ length: lanes }, (_, index) => lane(index)));
  return errors;
}
