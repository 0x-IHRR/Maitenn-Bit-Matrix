// 月度曝光 KPI 配置与周期进度计算（仅统计自有矩阵号，支持自定义每月起始日 1-28）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';

const KPI_FILE = 'kpi.json';
const KEPT = ['original', 'quote', 'self_reply'];

function clampDay(day) {
  const n = Number(day);
  if (!Number.isInteger(n) || n < 1 || n > 28) return 1;
  return n;
}

function cleanTarget(value) {
  if (value == null || value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error('月度曝光目标须为非负数字');
  return Math.round(n);
}

export function readKpiConfig(dataDir) {
  const defaults = { monthlyImpressionsTarget: 0, cycleStartDay: 1, updatedAt: '' };
  if (!dataDir) return defaults;
  const file = path.join(dataDir, KPI_FILE);
  if (!fs.existsSync(file)) return defaults;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return defaults;
    const target = Number(raw.monthlyImpressionsTarget);
    return {
      monthlyImpressionsTarget: Number.isFinite(target) && target > 0 ? Math.round(target) : 0,
      cycleStartDay: clampDay(raw.cycleStartDay),
      updatedAt: String(raw.updatedAt || ''),
    };
  } catch {
    return defaults;
  }
}

export function writeKpiConfig(dataDir, { monthlyImpressionsTarget, cycleStartDay = 1 } = {}) {
  const target = cleanTarget(monthlyImpressionsTarget);
  const startDay = Number(cycleStartDay);
  if (!Number.isInteger(startDay) || startDay < 1 || startDay > 28) {
    throw new Error('每月起算日须为 1 到 28 之间的整数');
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const doc = {
    monthlyImpressionsTarget: target,
    cycleStartDay: startDay,
    updatedAt: new Date().toISOString(),
  };
  const file = path.join(dataDir, KPI_FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return doc;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateYmd(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

// 计算给定上海日期所处的月度 KPI 周期 [startDate, endDate]（闭区间）及起止 ISO
export function kpiPeriodWindow(now = new Date(), cycleStartDay = 1) {
  const startDay = clampDay(cycleStartDay);
  const todayStr = shanghaiDate(now);
  const [y, m, d] = todayStr.split('-').map(Number);

  let startYear = y;
  let startMonth = m;
  if (d < startDay) {
    startMonth -= 1;
    if (startMonth < 1) {
      startMonth = 12;
      startYear -= 1;
    }
  }
  let nextYear = startYear;
  let nextMonth = startMonth + 1;
  if (nextMonth > 12) {
    nextMonth = 1;
    nextYear += 1;
  }

  const startDate = dateYmd(startYear, startMonth, startDay);
  const nextStartDate = dateYmd(nextYear, nextMonth, startDay);
  const startMs = Date.parse(`${startDate}T00:00:00+08:00`);
  const nextStartMs = Date.parse(`${nextStartDate}T00:00:00+08:00`);
  const endDate = shanghaiDate(new Date(nextStartMs - 864e5));
  const todayMs = Date.parse(`${todayStr}T00:00:00+08:00`);

  const daysTotal = Math.max(1, Math.round((nextStartMs - startMs) / 864e5));
  const daysElapsed = Math.max(1, Math.min(daysTotal, Math.floor((todayMs - startMs) / 864e5) + 1));
  const daysLeft = Math.max(0, daysTotal - daysElapsed);

  return {
    cycleStartDay: startDay,
    periodStart: startDate,
    periodEnd: endDate,
    sinceIso: new Date(startMs).toISOString(),
    untilIso: new Date(nextStartMs).toISOString(),
    daysTotal,
    daysElapsed,
    daysLeft,
  };
}

export function computeKpiProgress(db, dataDir, now = new Date()) {
  const cfg = readKpiConfig(dataDir);
  const win = kpiPeriodWindow(now, cfg.cycleStartDay);

  // 单条窗口函数查询：仅统计自有矩阵号（list = 'matrix'）本周期内帖子的最新曝光总和
  const row = db.prepare(`
    WITH latest AS (
      SELECT post_id, impressions,
             ROW_NUMBER() OVER (PARTITION BY post_id ORDER BY fetched_at DESC, id DESC) AS rn
      FROM post_snapshots
    )
    SELECT COUNT(*) AS post_count,
           COALESCE(SUM(CASE WHEN l.impressions IS NOT NULL THEN l.impressions ELSE 0 END), 0) AS total_impressions
    FROM posts p
    JOIN watchlist w ON w.handle = p.handle COLLATE NOCASE
    LEFT JOIN latest l ON l.post_id = p.post_id AND l.rn = 1
    WHERE w.list = 'matrix' AND w.enabled = 1 AND IFNULL(w.status, '') != 'removed'
      AND p.kind IN (${KEPT.map(() => '?').join(',')})
      AND p.created_at >= ? AND p.created_at < ?
  `).get(...KEPT, win.sinceIso, win.untilIso);

  const actual = Number(row?.total_impressions || 0);
  const postCount = Number(row?.post_count || 0);
  const target = cfg.monthlyImpressionsTarget;
  const remaining = target > 0 ? Math.max(0, target - actual) : 0;
  const exceeded = target > 0 ? Math.max(0, actual - target) : 0;
  const pct = target > 0 ? Math.round((actual / target) * 1000) / 10 : null;
  const dailyNeeded = remaining > 0 ? Math.ceil(remaining / Math.max(1, win.daysLeft + 1)) : 0;

  return {
    configured: target > 0,
    target,
    actual,
    postCount,
    remaining,
    exceeded,
    pct,
    dailyNeeded,
    updatedAt: cfg.updatedAt,
    ...win,
  };
}
