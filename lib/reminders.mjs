// 定时工作提醒（固定周期填报提示）：本地 reminders.json 持久化，初始空白，支持网页居中弹窗/铃铛已读与可选 Telegram 同步。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { readTelegramConfig, sendTelegramText } from './notify.mjs';

const FILE = 'reminders.json';
const VALID_TYPES = new Set(['daily', 'weekly', 'every_n_days', 'monthly', 'month_last_day', 'once']);

function cleanUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\/[^/\s]+/i.test(s)) throw new Error('跳转链接须以 http:// 或 https:// 开头');
  return s;
}

function isoWeekKey(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((dt - yearStart) / 864e5) + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function dayOfWeekOf(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow === 0 ? 7 : dow; // 1=周一 .. 7=周日
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function daysBetween(fromYmd, toYmd) {
  const a = Date.parse(`${fromYmd}T00:00:00Z`);
  const b = Date.parse(`${toYmd}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.floor((b - a) / 864e5);
}

export function readReminders(dataDir) {
  if (!dataDir) return [];
  const file = path.join(dataDir, FILE);
  if (!fs.existsSync(file)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveReminders(dataDir, list) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return list;
}

function normalizeRule(input = {}, now = new Date()) {
  const title = String(input.title || '').trim().slice(0, 80);
  if (!title) throw new Error('请填写提醒事项');
  const scheduleType = VALID_TYPES.has(input.scheduleType) ? input.scheduleType : 'daily';
  const dayOfWeek = Math.min(7, Math.max(1, Number(input.dayOfWeek) || 5));
  const dayOfMonth = Math.min(28, Math.max(1, Number(input.dayOfMonth) || 1));
  const intervalDays = Math.min(365, Math.max(2, Number(input.intervalDays) || 7));
  const anchorDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.anchorDate || '').trim())
    ? String(input.anchorDate).trim()
    : shanghaiDate(now);
  const onceDate = scheduleType === 'once' ? String(input.onceDate || '').trim() : '';
  if (scheduleType === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(onceDate)) {
    throw new Error('单次提醒请填写有效日期（YYYY-MM-DD）');
  }
  const audience = String(input.audience || '').trim().slice(0, 40);
  const note = String(input.note || '').trim().slice(0, 160);
  const url = cleanUrl(input.url);
  const enabled = input.enabled !== false && input.enabled !== 0;
  const notifyTelegram = input.notifyTelegram === true || input.notifyTelegram === 1;
  return { title, scheduleType, dayOfWeek, dayOfMonth, intervalDays, anchorDate, onceDate, audience, note, url, enabled, notifyTelegram };
}

export function scheduleLabel(rule) {
  const wk = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  if (rule.scheduleType === 'daily') return '每天';
  if (rule.scheduleType === 'weekly') return `每周${wk[rule.dayOfWeek] || '周五'}`;
  if (rule.scheduleType === 'every_n_days') return `每 ${rule.intervalDays || 7} 天`;
  if (rule.scheduleType === 'monthly') return `每月 ${rule.dayOfMonth || 1} 号`;
  if (rule.scheduleType === 'month_last_day') return '每月最后一天';
  if (rule.scheduleType === 'once') return `单次 ${rule.onceDate || ''}`;
  return '';
}

// 计算某条规则在给定上海日期是否到期及当前周期键
export function periodStatus(rule, now = new Date()) {
  const today = shanghaiDate(now);
  const [year, month, dom] = today.split('-').map(Number);
  const dow = dayOfWeekOf(today);
  let isDueToday = false;
  let periodKey = today;

  if (rule.scheduleType === 'daily') {
    isDueToday = true;
    periodKey = today;
  } else if (rule.scheduleType === 'weekly') {
    isDueToday = dow === Number(rule.dayOfWeek || 5);
    periodKey = isoWeekKey(today);
  } else if (rule.scheduleType === 'every_n_days') {
    const step = Math.max(2, Number(rule.intervalDays) || 7);
    const diff = daysBetween(rule.anchorDate || today, today);
    const cycle = diff >= 0 ? Math.floor(diff / step) : 0;
    isDueToday = diff >= 0 && diff % step === 0;
    periodKey = `${rule.anchorDate || today}#${cycle}`;
  } else if (rule.scheduleType === 'monthly') {
    isDueToday = dom === Number(rule.dayOfMonth || 1);
    periodKey = today.slice(0, 7);
  } else if (rule.scheduleType === 'month_last_day') {
    isDueToday = dom === lastDayOfMonth(year, month);
    periodKey = today.slice(0, 7);
  } else if (rule.scheduleType === 'once') {
    isDueToday = today === rule.onceDate;
    periodKey = rule.onceDate || today;
  }

  const completed = rule.completedPeriod === periodKey;
  const snoozedToday = rule.snoozedDate === today;
  const due = Boolean(rule.enabled) && isDueToday && !completed;
  const shouldPopup = due && !snoozedToday;
  return { today, periodKey, isDueToday, completed, snoozedToday, due, shouldPopup };
}

export function evaluateReminders(dataDir, now = new Date()) {
  const items = readReminders(dataDir).map(rule => {
    const st = periodStatus(rule, now);
    return {
      ...rule,
      scheduleText: scheduleLabel(rule),
      ...st,
    };
  });
  const due = items.filter(i => i.due);
  const popupDue = items.filter(i => i.shouldPopup);
  return { items, due, popupDue, unreadCount: due.length };
}

export function applyReminderAction(dataDir, body = {}, now = new Date()) {
  const action = body.action;
  const list = readReminders(dataDir);
  if (action === 'add') {
    const clean = normalizeRule(body, now);
    const created = {
      id: `rem_${crypto.randomUUID().slice(0, 8)}`,
      ...clean,
      completedPeriod: '',
      snoozedDate: '',
      notifiedPeriod: '',
      createdAt: now.toISOString(),
    };
    list.push(created);
    saveReminders(dataDir, list);
    return { ok: true, item: created, reminders: evaluateReminders(dataDir, now) };
  }
  if (action === 'complete_all') {
    for (const item of list) {
      const st = periodStatus(item, now);
      if (st.due) {
        item.completedPeriod = st.periodKey;
        item.snoozedDate = '';
      }
    }
    saveReminders(dataDir, list);
    return { ok: true, reminders: evaluateReminders(dataDir, now) };
  }
  if (action === 'snooze_all') {
    const today = shanghaiDate(now);
    for (const item of list) {
      if (periodStatus(item, now).due) item.snoozedDate = today;
    }
    saveReminders(dataDir, list);
    return { ok: true, reminders: evaluateReminders(dataDir, now) };
  }
  const idx = list.findIndex(r => r.id === body.id);
  if (idx === -1) throw new Error('找不到这条提醒规则');
  if (action === 'delete') {
    list.splice(idx, 1);
    saveReminders(dataDir, list);
    return { ok: true, reminders: evaluateReminders(dataDir, now) };
  }
  if (action === 'toggle') {
    list[idx].enabled = body.enabled !== false && body.enabled !== 0;
    saveReminders(dataDir, list);
    return { ok: true, reminders: evaluateReminders(dataDir, now) };
  }
  if (action === 'complete') {
    const st = periodStatus(list[idx], now);
    list[idx].completedPeriod = st.periodKey;
    list[idx].snoozedDate = '';
    saveReminders(dataDir, list);
    return { ok: true, reminders: evaluateReminders(dataDir, now) };
  }
  if (action === 'snooze') {
    const st = periodStatus(list[idx], now);
    list[idx].snoozedDate = st.today;
    saveReminders(dataDir, list);
    return { ok: true, reminders: evaluateReminders(dataDir, now) };
  }
  throw new Error('不支持的提醒操作');
}

export async function dispatchDueRemindersToTelegram(dataDir, { now = new Date(), fetchImpl = fetch } = {}) {
  const tg = readTelegramConfig(dataDir);
  if (!tg.enabled) return { sent: 0, skipped: 'telegram-disabled' };
  const list = readReminders(dataDir);
  const targets = [];
  for (const item of list) {
    if (!item.notifyTelegram) continue;
    const st = periodStatus(item, now);
    if (st.due && item.notifiedPeriod !== st.periodKey) {
      targets.push({ item, periodKey: st.periodKey });
    }
  }
  if (!targets.length) return { sent: 0 };
  const lines = ['🔔 <b>今日定时工作提醒</b>'];
  for (const { item } of targets) {
    const meta = [scheduleLabel(item), item.audience].filter(Boolean).join(' · ');
    lines.push(`• <b>${item.title}</b>（${meta}）${item.note ? `\n  说明：${item.note}` : ''}`);
  }
  await sendTelegramText({ botToken: tg.botToken, chatId: tg.chatId, text: lines.join('\n'), fetchImpl });
  for (const { item, periodKey } of targets) item.notifiedPeriod = periodKey;
  saveReminders(dataDir, list);
  return { sent: targets.length };
}
