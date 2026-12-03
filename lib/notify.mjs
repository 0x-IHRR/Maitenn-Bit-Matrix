// Telegram Bot 推送模块：仅推送主力号新评论、爆款起飞、异常限流告警与每日精简简报。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { readBriefing } from './insights.mjs';
import { loadMatrixView, loadPosts } from './matrix-query.mjs';

const STATE_FILE = 'notify-state.json';
const TG_FILE = 'telegram.json';
const BREAKOUT_LOW = 10000;
const BREAKOUT_HIGH = 200000;
const MAX_TG_LEN = 3800;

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
  const empty = { replies: {}, breakouts: {}, anomalies: {}, lastDigestDate: '', updatedAt: '' };
  if (!dataDir) return empty;
  const file = path.join(dataDir, STATE_FILE);
  if (!fs.existsSync(file)) return empty;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      replies: parsed?.replies && typeof parsed.replies === 'object' ? parsed.replies : {},
      breakouts: parsed?.breakouts && typeof parsed.breakouts === 'object' ? parsed.breakouts : {},
      anomalies: parsed?.anomalies && typeof parsed.anomalies === 'object' ? parsed.anomalies : {},
      lastDigestDate: String(parsed?.lastDigestDate || ''),
      updatedAt: String(parsed?.updatedAt || ''),
    };
  } catch {
    return empty;
  }
}

function writeState(dataDir, state) {
  if (!dataDir) return;
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, STATE_FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function sumNullable(values) {
  let acc = null;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) acc = (acc || 0) + v;
  }
  return acc;
}

export function collectAlerts(db, dataDir, { now = new Date(), persist = false } = {}) {
  const prev = readState(dataDir);
  const next = {
    replies: { ...prev.replies },
    breakouts: { ...prev.breakouts },
    anomalies: { ...prev.anomalies },
    lastDigestDate: prev.lastDigestDate,
    updatedAt: now.toISOString(),
  };
  const allPosts = loadPosts(db, now, { days: 30 });
  const posts = allPosts.filter(p => p.list !== 'benchmark');
  const v30 = loadMatrixView(db, now, '30d', allPosts, { includeSeries: false, includeTime: false });
  const matrixRows = v30.rows.filter(r => r.list !== 'benchmark');
  const alerts = [];
  const initialized = Boolean(prev.updatedAt) || Object.keys(prev.replies).length > 0 || Object.keys(prev.breakouts).length > 0 || Object.keys(prev.anomalies).length > 0;
  const prevMs = Date.parse(prev.updatedAt || '');

  // 1. 新评论提醒 & 2. 爆款起飞提醒（20 万口径严格 > 200000，与 lib/viral.mjs 一致）
  for (const post of posts) {
    const name = post.displayName || `@${post.handle}`;
    const snippet = (post.text || '').replace(/\s+/g, ' ').slice(0, 36);
    if (typeof post.replies === 'number' && Number.isFinite(post.replies)) {
      const oldReplies = prev.replies[post.postId];
      const createdMs = Date.parse(post.createdAt || '');
      const isFreshNewPost = oldReplies == null && Number.isFinite(prevMs) && Number.isFinite(createdMs) && createdMs >= prevMs && post.replies > 0;
      if (initialized && ((oldReplies != null && post.replies > oldReplies) || isFreshNewPost)) {
        const diff = oldReplies != null ? post.replies - oldReplies : post.replies;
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
      const tier = post.impressions > BREAKOUT_HIGH ? 2 : (post.impressions >= BREAKOUT_LOW ? 1 : 0);
      const oldTier = prev.breakouts[post.postId] || 0;
      if (initialized && tier > oldTier) {
        const tag = tier === 2 ? '🔥 20万爆款' : '🚀 破万起量';
        const bmText = post.bookmarks == null ? '未获取' : post.bookmarks.toLocaleString('zh-CN');
        alerts.push({
          kind: 'breakout',
          handle: post.handle,
          postId: post.postId,
          text: `${tag}【${name}】浏览 ${post.impressions.toLocaleString('zh-CN')} · 收藏 ${bmText}\n${snippet}\n${post.url || ''}`.trim(),
        });
      }
      if (tier > oldTier) next.breakouts[post.postId] = tier;
    }
  }

  // 3. 账号异常/限流/封禁告警（仅推送新出现的严重告警）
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
  const v7 = loadMatrixView(db, now, '7d', posts, { includeSeries: false, includeTime: false });
  const matrixRows = v7.rows.filter(r => r.list !== 'benchmark');
  const totalFollowers = sumNullable(matrixRows.map(r => r.followers));
  const totalPosts = sumNullable(matrixRows.map(r => r.posts));
  const totalImp = sumNullable(matrixRows.map(r => r.impressions));
  const totalBm = sumNullable(matrixRows.map(r => r.bookmarks));
  const bmPermille = totalImp != null && totalImp > 0 && totalBm != null ? `${(totalBm / totalImp * 1000).toFixed(2)}‰` : '未获取';
  const top = [...matrixRows].filter(r => r.impressions != null).sort((a, b) => b.impressions - a.impressions)[0];

  const fmtVal = (v) => (v == null ? '未获取' : v.toLocaleString('zh-CN'));
  const lines = [
    `📊 X 矩阵监控简报（近 7 天）`,
    `• 矩阵总粉：${fmtVal(totalFollowers)}（${matrixRows.length} 个号）`,
    `• 发帖 / 浏览：${fmtVal(totalPosts)} 帖 / ${fmtVal(totalImp)} 浏览`,
    `• 整体收藏率：${bmPermille}`,
  ];
  if (top) {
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

export function splitChunks(items, maxLen = MAX_TG_LEN) {
  const chunks = [];
  let current = '';
  for (const raw of items) {
    const piece = String(raw || '').slice(0, maxLen);
    if (!piece) continue;
    if (!current) {
      current = piece;
    } else if (current.length + 2 + piece.length <= maxLen) {
      current += `\n\n${piece}`;
    } else {
      chunks.push(current);
      current = piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function sendTelegramText({ botToken, chatId, text, fetchImpl = fetch }) {
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
  const parts = splitChunks([text], MAX_TG_LEN);
  let lastBody = null;
  for (const part of parts) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        chat_id: chatId,
        text: part,
        disable_web_page_preview: true,
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.ok === false) {
      throw new Error(`Telegram 推送失败（${res.status}）：${body.description || '未知错误'}`);
    }
    lastBody = body;
  }
  return lastBody;
}

export async function dispatchAlerts({ db, dataDir, now = new Date(), dryRun = false, includeDailyDigest = false, fetchImpl = fetch } = {}) {
  const cfg = readTelegramConfig(dataDir);
  const { alerts, initialized, state } = collectAlerts(db, dataDir, { now, persist: false });
  const today = shanghaiDate(now);
  const shanghaiHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' }).format(now));
  const shouldDigest = includeDailyDigest && shanghaiHour >= 21 && state.lastDigestDate !== today;
  const messages = alerts.map(a => a.text);
  if (shouldDigest) messages.push(formatDailyDigest(db, dataDir, now));

  if (dryRun) {
    return { sent: 0, skipped: !cfg.enabled, dryRun: true, initialized, alerts, digestIncluded: shouldDigest };
  }
  if (!cfg.enabled) {
    // 未配置 Telegram 时仅安全更新本地基线，不发送
    writeState(dataDir, state);
    return { sent: 0, skipped: true, initialized, alerts, digestIncluded: false };
  }
  if (!messages.length) {
    writeState(dataDir, state);
    return { sent: 0, skipped: false, initialized, alerts: [], digestIncluded: false };
  }
  // 严格先发送成功再落盘状态，避免发送失败吞告警
  for (const chunk of splitChunks(messages, MAX_TG_LEN)) {
    await sendTelegramText({ botToken: cfg.botToken, chatId: cfg.chatId, text: chunk, fetchImpl });
  }
  if (shouldDigest) state.lastDigestDate = today;
  writeState(dataDir, state);
  return { sent: alerts.length + (shouldDigest ? 1 : 0), skipped: false, initialized, alerts, digestIncluded: shouldDigest };
}
