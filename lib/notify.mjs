// Telegram Bot 推送模块：仅推送主力号新评论、爆款起飞、异常限流告警与每日精简简报。
import fs from 'node:fs';
import path from 'node:path';
import { readBriefing } from './insights.mjs';
import { loadMatrixBundle, loadPosts } from './matrix-query.mjs';

const STATE_FILE = 'notify-state.json';
const TG_FILE = 'telegram.json';
const BREAKOUT_LOW = 10000;
const BREAKOUT_HIGH = 200000;

export function readTelegramConfig(dataDir) {
  let file = {};
  if (dataDir) {
    const cfgPath = path.join(dataDir, TG_FILE);
    if (fs.existsSync(cfgPath)) {
      try { file = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {}; }
      catch { file = {}; }
    }
  }
  const botToken = String(process.env.XM_TG_BOT_TOKEN || file.botToken || '').trim();
  const chatId = String(process.env.XM_TG_CHAT_ID || file.chatId || '').trim();
  const enabled = file.enabled !== false && Boolean(botToken && chatId);
  return { botToken, chatId, enabled };
}

export function writeTelegramConfig(dataDir, { botToken, chatId, enabled = true } = {}) {
  if (!botToken || !chatId) throw new Error('请同时提供 botToken 和 chatId');
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, TG_FILE);
  fs.writeFileSync(file, `${JSON.stringify({ botToken: String(botToken).trim(), chatId: String(chatId).trim(), enabled: enabled !== false }, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

function readState(dataDir) {
  if (!dataDir) return { replies: {}, breakouts: {}, anomalies: {} };
  const file = path.join(dataDir, STATE_FILE);
  if (!fs.existsSync(file)) return { replies: {}, breakouts: {}, anomalies: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      replies: parsed?.replies && typeof parsed.replies === 'object' ? parsed.replies : {},
      breakouts: parsed?.breakouts && typeof parsed.breakouts === 'object' ? parsed.breakouts : {},
      anomalies: parsed?.anomalies && typeof parsed.anomalies === 'object' ? parsed.anomalies : {},
    };
  } catch {
    return { replies: {}, breakouts: {}, anomalies: {} };
  }
}

function writeState(dataDir, state) {
  if (!dataDir) return;
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, STATE_FILE);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function collectAlerts(db, dataDir, { now = new Date(), persist = false } = {}) {
  const prev = readState(dataDir);
  const next = {
    replies: { ...prev.replies },
    breakouts: { ...prev.breakouts },
    anomalies: { ...prev.anomalies },
  };
  const posts = loadPosts(db, now, { days: 30 }).filter(p => p.list !== 'benchmark');
  const bundle = loadMatrixBundle(db, now, loadPosts(db, now, { days: 30 }));
  const matrixRows = bundle['30d'].rows.filter(r => r.list !== 'benchmark');
  const alerts = [];
  const initialized = Object.keys(prev.replies).length > 0 || Object.keys(prev.breakouts).length > 0 || Object.keys(prev.anomalies).length > 0;

  // 1. 新评论提醒 & 2. 爆款起飞提醒
  for (const post of posts) {
    const name = post.displayName || `@${post.handle}`;
    const snippet = (post.text || '').replace(/\s+/g, ' ').slice(0, 36);
    if (typeof post.replies === 'number' && Number.isFinite(post.replies)) {
      const oldReplies = prev.replies[post.postId];
      if (initialized && oldReplies != null && post.replies > oldReplies) {
        const diff = post.replies - oldReplies;
        alerts.push({
          kind: 'new_reply',
          handle: post.handle,
          postId: post.postId,
          text: `💬 【新评论 +${diff}】${name}（共 ${post.replies} 条）\n${snippet}\n${post.url || ''}`.trim(),
        });
      }
      next.replies[post.postId] = post.replies;
    }
    if (typeof post.impressions === 'number' && Number.isFinite(post.impressions)) {
      const tier = post.impressions >= BREAKOUT_HIGH ? 2 : (post.impressions >= BREAKOUT_LOW ? 1 : 0);
      const oldTier = prev.breakouts[post.postId] || 0;
      if (initialized && tier > oldTier) {
        const tag = tier === 2 ? '🔥 20万爆款' : '🚀 破万起量';
        alerts.push({
          kind: 'breakout',
          handle: post.handle,
          postId: post.postId,
          text: `${tag}【${name}】浏览 ${post.impressions.toLocaleString('zh-CN')} · 收藏 ${post.bookmarks ?? 0}\n${snippet}\n${post.url || ''}`.trim(),
        });
      }
      if (tier > oldTier) next.breakouts[post.postId] = tier;
    }
  }

  // 3. 账号异常/限流/封禁告警（仅推送新出现的严重告警，跳过持续不变的）
  const ALERT_CODES = new Set(['suspected_throttle', 'cadence_burst']);
  for (const row of matrixRows) {
    const name = row.displayName || `@${row.identity}`;
    const activeCodes = new Set();
    if (['suspended', 'dead', 'not_found'].includes(row.status)) activeCodes.add(`status:${row.status}`);
    for (const item of row.anomalies || []) {
      if (ALERT_CODES.has(item.code)) activeCodes.add(item.code);
    }
    const oldCodes = new Set(prev.anomalies[row.identity] || []);
    for (const code of activeCodes) {
      if (initialized && !oldCodes.has(code)) {
        const found = (row.anomalies || []).find(a => a.code === code);
        const label = found ? `${found.label}（${found.detail}）` : (row.gap || code);
        alerts.push({
          kind: 'anomaly',
          handle: row.identity,
          code,
          text: `⚠️ 【账号提醒】${name}（@${row.identity}）：${label}`,
        });
      }
    }
    next.anomalies[row.identity] = [...activeCodes];
  }

  if (persist) writeState(dataDir, next);
  return { alerts, initialized, state: next };
}

export function formatDailyDigest(db, dataDir, now = new Date()) {
  const posts = loadPosts(db, now, { days: 30 });
  const bundle = loadMatrixBundle(db, now, posts);
  const v7 = bundle['7d'];
  const matrixRows = v7.rows.filter(r => r.list !== 'benchmark');
  const totalFollowers = matrixRows.reduce((s, r) => s + (r.followers || 0), 0);
  const totalPosts = matrixRows.reduce((s, r) => s + (r.posts || 0), 0);
  const totalImp = matrixRows.reduce((s, r) => s + (r.impressions || 0), 0);
  const totalBm = matrixRows.reduce((s, r) => s + (r.bookmarks || 0), 0);
  const bmPermille = totalImp > 0 ? `${(totalBm / totalImp * 1000).toFixed(2)}‰` : '未获取';
  const top = [...matrixRows].sort((a, b) => (b.impressions || 0) - (a.impressions || 0))[0];

  const lines = [
    `📊 X 矩阵监控简报（近 7 天）`,
    `• 矩阵总粉：${totalFollowers.toLocaleString('zh-CN')}（${matrixRows.length} 个号）`,
    `• 发帖 / 浏览：${totalPosts} 帖 / ${totalImp.toLocaleString('zh-CN')} 浏览`,
    `• 整体收藏率：${bmPermille}`,
  ];
  if (top && top.impressions) {
    lines.push(`• 主力领跑：${top.displayName || `@${top.identity}`}（${top.impressions.toLocaleString('zh-CN')} 浏览）`);
  }
  const briefing = readBriefing(dataDir);
  if (briefing) {
    lines.push('');
    if (briefing.headline) lines.push(`🧠 运营建议：${briefing.headline}`);
    if (briefing.doMore?.length) lines.push(`✅ 增加：${briefing.doMore.join('；')}`);
    if (briefing.doLess?.length) lines.push(`⛔ 减少：${briefing.doLess.join('；')}`);
  }
  return lines.join('\n');
}

export async function sendTelegramText({ botToken, chatId, text, fetchImpl = fetch }) {
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: String(text || '').slice(0, 4000),
      disable_web_page_preview: true,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) {
    throw new Error(`Telegram 推送失败（${res.status}）：${body.description || '未知错误'}`);
  }
  return body;
}

export async function dispatchAlerts({ db, dataDir, now = new Date(), dryRun = false, fetchImpl = fetch } = {}) {
  const cfg = readTelegramConfig(dataDir);
  const { alerts, initialized } = collectAlerts(db, dataDir, { now, persist: !dryRun });
  if (!alerts.length) {
    return { sent: 0, skipped: !cfg.enabled, initialized, alerts: [] };
  }
  if (dryRun || !cfg.enabled) {
    return { sent: 0, skipped: !cfg.enabled, dryRun, initialized, alerts };
  }
  const combined = alerts.map(a => a.text).join('\n\n');
  await sendTelegramText({ botToken: cfg.botToken, chatId: cfg.chatId, text: combined, fetchImpl });
  return { sent: alerts.length, skipped: false, initialized, alerts };
}
