// 定时工作提醒（周报 / 月报 / 周期填表）：本地 reminders.json 持久化，初始空白，支持网页弹窗/铃铛与可选 Telegram 同步。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { readTelegramConfig, sendTelegramText } from './notify.mjs';

const FILE = 'reminders.json';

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

function saveReminders(dataDir, list) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return list;
}

function normalizeRule(input = {}) {
  const title = String(input.title || '').trim().slice(0, 80);
  if (!title) throw new Error('请填写提醒标题');
  const scheduleType = ['weekly', 'monthly', 'daily', 'once'].includes(input.scheduleType) ? input.scheduleType : 'weekly';
  const dayOfWeek = Math.min(7, Math.max(1, Number(input.dayOfWeek) || 5));
  const dayOfMonth = Math.min(28, Math.max(1, Number(input.dayOfMonth) || 1));
  const onceDate = scheduleType === 'once' ? String(input.onceDate || '').trim() : '';
  if (scheduleType === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(onceDate)) {
    throw new Error('单次提醒请填写有效日期（YYYY-MM-DD）');
  }
  const url = cleanUrl(input.url);
  const note = String(input.note || '').trim().slice(0, 160);
  const enabled = input.enabled !== false && input.enabled !== 0;
  const notifyTelegram = input.notifyTelegram === true || input.notifyTelegram === 1;
  return { title, scheduleType, dayOfWeek, dayOfMonth, onceDate, url, note, enabled, notifyTelegram };
}

export function scheduleLabel(rule) {
  const wk = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  if (rule.scheduleType === 'daily') return '每天';
  if (rule.scheduleType === 'weekly') return `每周${wk[rule.dayOfWeek] || '周五'}`;
  if (rule.scheduleType === 'monthly') return `每月 ${rule.dayOfMonth || 1} 号`;
  if (rule.scheduleType === 'once') return `单次 ${rule.onceDate || ''}`;
  return '';
}

// 计算某条规则在给定上海日期是否到期及当前周期键
export function periodStatus(rule, now = new Date()) {
  const today = shanghaiDate(now);
  const dow = dayOfWeekOf(today);
  const dom = Number(today.slice(8, 10));
  let isDueToday = false;
  let periodKey = today;

  if (rule.scheduleType === 'daily') {
    isDueToday = true;
    periodKey = today;
  } else if (rule.scheduleType === 'weekly') {
    isDueToday = dow === Number(rule.dayOfWeek || 5);
    periodKey = isoWeekKey(today);
  } else if (rule.scheduleType === 'monthly') {
    isDueToday = dom === Number(rule.dayOfMonth || 1);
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
    const clean = normalizeRule(body);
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
    lines.push(`• <b>${item.title}</b>（${scheduleLabel(item)}）${item.url ? `\n  链接：${item.url}` : ''}`);
  }
  await sendTelegramText({ botToken: tg.botToken, chatId: tg.chatId, text: lines.join('\n'), fetchImpl });
  for (const { item, periodKey } of targets) item.notifiedPeriod = periodKey;
  saveReminders(dataDir, list);
  return { sent: targets.length };
}
