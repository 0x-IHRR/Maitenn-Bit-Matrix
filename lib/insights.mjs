// 统一数据口径引擎：发帖时段（6 档 × 工作日/周末）、深互动、滚动中位基线、异常打标与运营建议读写。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { median } from './viral.mjs';

export const SLOT_DEFS = [
  { key: '00-06', label: '00–06 凌晨', start: 0, end: 6 },
  { key: '06-09', label: '06–09 早间', start: 6, end: 9 },
  { key: '09-12', label: '09–12 上午', start: 9, end: 12 },
  { key: '12-18', label: '12–18 下午', start: 12, end: 18 },
  { key: '18-22', label: '18–22 晚间', start: 18, end: 22 },
  { key: '22-24', label: '22–24 深夜', start: 22, end: 24 },
];

const SHANGHAI_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  weekday: 'short',
  hour: '2-digit',
  hourCycle: 'h23',
});

export function shanghaiTimeInfo(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return null;
  const parts = SHANGHAI_PARTS.formatToParts(new Date(ms));
  const weekday = parts.find(item => item.type === 'weekday')?.value || '';
  const hour = Number(parts.find(item => item.type === 'hour')?.value);
  if (!Number.isFinite(hour)) return null;
  const isWeekend = weekday === 'Sat' || weekday === 'Sun';
  const slot = SLOT_DEFS.find(def => hour >= def.start && hour < def.end) || SLOT_DEFS[0];
  return { hour, weekday, isWeekend, slotKey: slot.key };
}

function accountMedianMap(posts = []) {
  const byHandle = new Map();
  for (const post of posts) {
    if (typeof post.impressions !== 'number' || !Number.isFinite(post.impressions) || post.impressions <= 0) continue;
    const key = post.handle || '_default';
    const arr = byHandle.get(key) || [];
    arr.push(post.impressions);
    byHandle.set(key, arr);
  }
  const out = new Map();
  for (const [key, arr] of byHandle) {
    const med = median(arr);
    if (med && med > 0) out.set(key, med);
  }
  return out;
}

function liftOf(post, baselines) {
  if (typeof post.relativeLift === 'number' && Number.isFinite(post.relativeLift)) return post.relativeLift;
  if (typeof post.impressions !== 'number' || !Number.isFinite(post.impressions)) return null;
  const base = baselines.get(post.handle || '_default');
  if (!base || base <= 0) return null;
  return Math.min(10, Math.round((post.impressions / base) * 100) / 100);
}

export function sampleConfidence(posts = 0) {
  const n = Number(posts) || 0;
  if (n >= 5) return 'high';
  if (n >= 2) return 'medium';
  if (n >= 1) return 'low';
  return 'none';
}

function summarizeBuckets(bucketMap, baselines) {
  return SLOT_DEFS.map(def => {
    const items = bucketMap.get(def.key) || [];
    const views = items.map(item => item.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
    const lifts = items.map(item => liftOf(item, baselines)).filter(v => v != null);
    const rates = items.map(item => item.engagementRate).filter(v => typeof v === 'number' && Number.isFinite(v));
    return {
      key: def.key,
      label: def.label,
      posts: items.length,
      confidence: sampleConfidence(items.length),
      medianViews: views.length ? Math.round(median(views)) : null,
      medianLift: lifts.length ? Math.round(median(lifts) * 100) / 100 : null,
      avgRate: rates.length ? Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 10) / 10 : null,
    };
  });
}

export function buildTimeSlots(posts = []) {
  const baselines = accountMedianMap(posts);
  const overall = new Map();
  const weekday = new Map();
  const weekend = new Map();
  for (const post of posts) {
    const info = shanghaiTimeInfo(post.createdAt || post.created_at);
    if (!info) continue;
    const push = (map) => {
      const list = map.get(info.slotKey) || [];
      list.push(post);
      map.set(info.slotKey, list);
    };
    push(overall);
    push(info.isWeekend ? weekend : weekday);
  }
  const overallRows = summarizeBuckets(overall, baselines);
  const weekdayRows = summarizeBuckets(weekday, baselines);
  const weekendRows = summarizeBuckets(weekend, baselines);

  const combined = [
    ...weekdayRows.map(row => ({ ...row, dayType: '工作日' })),
    ...weekendRows.map(row => ({ ...row, dayType: '周末' })),
  ];
  const candidates = combined.filter(row => row.posts >= 2 && row.medianViews != null);
  candidates.sort((a, b) => b.medianViews - a.medianViews || b.posts - a.posts);
  const fallback = overallRows
    .filter(row => row.posts >= 1 && row.medianViews != null)
    .sort((a, b) => b.medianViews - a.medianViews)[0];
  const liftPrimary = combined.filter(row => row.posts >= 2 && row.medianLift != null).sort((a, b) => b.medianLift - a.medianLift || b.posts - a.posts)[0];
  const liftFallback = combined.filter(row => row.posts >= 1 && row.medianLift != null).sort((a, b) => b.medianLift - a.medianLift)[0];

  const bestSlot = candidates[0] || (fallback ? { ...fallback, dayType: '全周' } : null);
  return {
    overall: overallRows,
    weekday: weekdayRows,
    weekend: weekendRows,
    bestSlot,
    bestLiftSlot: liftPrimary || liftFallback || null,
  };
}

export function deepEngagementShare({ likes = null, reposts = null, replies = null, quotes = null, bookmarks = null } = {}) {
  const parts = [likes, reposts, replies, quotes, bookmarks];
  if (parts.every(v => v == null)) return null;
  const total = parts.reduce((sum, v) => sum + (Number(v) || 0), 0);
  if (total <= 0) return null;
  const deep = (Number(reposts) || 0) + (Number(replies) || 0) + (Number(quotes) || 0) + (Number(bookmarks) || 0);
  return Math.round((deep / total) * 1000) / 10;
}

export function bookmarkPermille(impressions, bookmarks) {
  if (impressions == null || impressions <= 0 || bookmarks == null) return null;
  return Math.round((Number(bookmarks) / Number(impressions)) * 100000) / 100;
}

export function detectLang(text = '') {
  const body = String(text || '');
  if (/[\u4e00-\u9fff]/.test(body)) return 'zh';
  if (/[A-Za-z]/.test(body)) return 'en';
  return 'other';
}

function formatWindowBand(centerHour) {
  const startH = (centerHour + 23) % 24;
  const endH = (centerHour + 1) % 24;
  return `${String(startH).padStart(2, '0')}:30-${String(endH).padStart(2, '0')}:30`;
}

// 计算平滑黄金发布窗口：综合本小时与 ±1h 邻域的相对增益，并对单帖样本降权，避免偶然爆款误导 AI
function computeHotWindows(rows, dayType, limit = 3) {
  const scored = [];
  for (let h = 0; h < 24; h++) {
    const cur = rows[h];
    if (!cur || cur.posts <= 0 || cur.medianLift == null) continue;
    const prev = rows[(h + 23) % 24];
    const next = rows[(h + 1) % 24];
    let weightedLift = cur.medianLift * 0.6;
    let weightSum = 0.6;
    if (prev?.posts > 0 && prev.medianLift != null) {
      weightedLift += prev.medianLift * 0.2;
      weightSum += 0.2;
    }
    if (next?.posts > 0 && next.medianLift != null) {
      weightedLift += next.medianLift * 0.2;
      weightSum += 0.2;
    }
    const smoothedLift = weightedLift / weightSum;
    const neighborPosts = cur.posts + (prev?.posts || 0) + (next?.posts || 0);
    // 样本置信度阻尼：1 帖打 0.65 折，2 帖打 0.85 折，3 帖及以上满分
    const damp = cur.posts >= 3 ? 1 : (cur.posts === 2 ? 0.85 : 0.65);
    const score = Math.round(smoothedLift * damp * 100) / 100;
    scored.push({
      dayType,
      centerHour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      window: formatWindowBand(h),
      posts: cur.posts,
      neighborPosts,
      confidence: cur.confidence,
      medianLift: cur.medianLift,
      medianViews: cur.medianViews,
      smoothedLift: Math.round(smoothedLift * 100) / 100,
      score,
    });
  }
  scored.sort((a, b) => b.score - a.score || b.posts - a.posts || (b.medianViews || 0) - (a.medianViews || 0));
  // 尽量选互不直接相邻的峰值窗口（间隔 >= 2 小时），给多号错峰提供更多落点
  const picked = [];
  for (const cand of scored) {
    if (picked.length >= limit) break;
    if (picked.some(p => {
      const d = Math.abs(p.centerHour - cand.centerHour);
      return Math.min(d, 24 - d) <= 1;
    })) continue;
    picked.push(cand);
  }
  return picked;
}

export function buildHourlyHeatmap(posts = []) {
  const baselines = accountMedianMap(posts);
  const makeBuckets = () => Array.from({ length: 24 }, (_, hour) => ({ hour, items: [] }));
  const weekday = makeBuckets();
  const weekend = makeBuckets();
  for (const post of posts) {
    const info = shanghaiTimeInfo(post.createdAt || post.created_at);
    if (!info || info.hour < 0 || info.hour > 23) continue;
    (info.isWeekend ? weekend : weekday)[info.hour].items.push(post);
  }
  const summarize = (arr) => arr.map(({ hour, items }) => {
    const views = items.map(item => item.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
    const lifts = items.map(item => liftOf(item, baselines)).filter(v => v != null);
    const rates = items.map(item => item.engagementRate).filter(v => typeof v === 'number' && Number.isFinite(v));
    return {
      hour,
      label: String(hour).padStart(2, '0'),
      posts: items.length,
      confidence: sampleConfidence(items.length),
      medianViews: views.length ? Math.round(median(views)) : null,
      medianLift: lifts.length ? Math.round(median(lifts) * 100) / 100 : null,
      avgRate: rates.length ? Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 10) / 10 : null,
    };
  });
  const weekdayRows = summarize(weekday);
  const weekendRows = summarize(weekend);
  const all = [
    ...weekdayRows.map(r => ({ ...r, dayType: '工作日' })),
    ...weekendRows.map(r => ({ ...r, dayType: '周末' })),
  ];
  const primary = all.filter(r => r.posts >= 2 && r.medianViews != null).sort((a, b) => b.medianViews - a.medianViews || b.posts - a.posts)[0];
  const fallback = all.filter(r => r.posts >= 1 && r.medianViews != null).sort((a, b) => b.medianViews - a.medianViews)[0];
  const liftPrimary = all.filter(r => r.posts >= 2 && r.medianLift != null).sort((a, b) => b.medianLift - a.medianLift || b.posts - a.posts)[0];
  const liftFallback = all.filter(r => r.posts >= 1 && r.medianLift != null).sort((a, b) => b.medianLift - a.medianLift)[0];
  const avoidHours = all
    .filter(r => r.posts >= 2 && r.medianLift != null && r.medianLift <= 0.7)
    .sort((a, b) => a.medianLift - b.medianLift || b.posts - a.posts)
    .slice(0, 5)
    .map(r => ({ dayType: r.dayType, hour: r.hour, label: `${r.label}:00`, posts: r.posts, medianLift: r.medianLift, confidence: r.confidence }));
  return {
    weekday: weekdayRows,
    weekend: weekendRows,
    bestHour: primary || fallback || null,
    bestLiftHour: liftPrimary || liftFallback || null,
    hotWindows: {
      weekday: computeHotWindows(weekdayRows, '工作日', 3),
      weekend: computeHotWindows(weekendRows, '周末', 3),
    },
    avoidHours,
  };
}

export function postSignals(text = '') {
  const body = String(text || '');
  const hasHashtag = /(^|\s)#[^\s#]+/.test(body);
  const nonShortLinks = body.match(/https?:\/\/(?!(?:t\.co|x\.com|twitter\.com)\b)[^\s]+/gi) || [];
  return {
    hasHashtag,
    hasExternalLink: nonShortLinks.length > 0,
  };
}

// 按时间升序计算每条帖子对应的近 N 帖滚动浏览中位基线（均线思路）
export function rollingBaseline(posts = [], windowSize = 10) {
  const sorted = [...posts].sort((a, b) => Date.parse(a.createdAt || '') - Date.parse(b.createdAt || ''));
  const views = [];
  return sorted.map(post => {
    if (typeof post.impressions === 'number' && Number.isFinite(post.impressions)) {
      views.push(post.impressions);
    }
    const slice = views.slice(-windowSize);
    const base = slice.length >= 2 ? Math.round(median(slice)) : null;
    return { postId: post.postId, baseline: base };
  });
}

function buildAttributionClues(account, validPosts, anomalies, peerContext = null) {
  if (!anomalies.length) return [];
  const clues = [];
  const recent3 = validPosts.slice(0, 3);
  const older = validPosts.slice(3);

  // 1. 大盘同步排除：对比同期其他正常账号是否也在普遍掉量
  if (peerContext && typeof peerContext.activeHealthy === 'number' && typeof peerContext.totalActive === 'number' && peerContext.totalActive >= 2) {
    if (peerContext.activeHealthy >= 1 && (peerContext.peerMedian7d ?? 0) >= 500) {
      clues.push(`大盘排除：同期其他账号正常（参考中位浏览 ${Math.round(peerContext.peerMedian7d).toLocaleString('zh-CN')}），更偏向该单号自身因素`);
    } else if (peerContext.activeHealthy === 0) {
      clues.push('大盘排除：同期多个账号均有异常或偏低，需留意是否叠加平台算法或赛道波动');
    }
  }

  // 2. 内容特征对比：外链比例与 #标签堆砌
  const countTags = (text) => (String(text || '').match(/(^|\s)#[^\s#]+/g) || []).length;
  const recentLinkRate = recent3.length ? recent3.filter(p => postSignals(p.text).hasExternalLink).length / recent3.length : 0;
  const olderLinkRate = older.length ? older.filter(p => postSignals(p.text).hasExternalLink).length / older.length : 0;
  const avgRecentTags = recent3.length ? recent3.reduce((s, p) => s + countTags(p.text), 0) / recent3.length : 0;
  if (recentLinkRate >= 0.5 && recentLinkRate > olderLinkRate) {
    clues.push(`内容线索：近 3 帖正文外链占比升至 ${Math.round(recentLinkRate * 100)}%（早先为 ${Math.round(olderLinkRate * 100)}%），易触发站外导流降权`);
  }
  if (avgRecentTags > 3) {
    clues.push(`内容线索：近 3 帖平均含 ${avgRecentTags.toFixed(1)} 个 #标签（超过 3 个易被判垃圾堆砌）`);
  }

  // 3. 互动/节律排查：近 7 天 0 评论或叠加突击连发
  const recentReplies = validPosts.slice(0, 10).reduce((s, p) => s + (Number(p.replies) || 0), 0);
  if (validPosts.length >= 3 && recentReplies === 0) {
    clues.push('互动线索：近期帖子累计评论为 0，冷启动缺少作者回复或评论互动拉权');
  }
  const codes = new Set(anomalies.map(a => a.code));
  if (codes.has('cadence_burst') && codes.has('suspected_throttle')) {
    clues.push('节律线索：同时命中「突击连发」，脉冲发帖可能诱发节律风控');
  }

  // 4. 搜索索引叠加
  if (account.search_visible === 0 && !codes.has('search_hidden')) {
    clues.push('索引线索：账号同时处于「搜索不可见」，可能存在搜索降权或敏感内容标记');
  } else if (codes.has('suspected_throttle') && codes.has('search_hidden')) {
    clues.push('索引线索：同时命中「搜索不可见」，流量下跌大概率与搜索降权/敏感标记叠加有关');
  }

  return clues.slice(0, 3);
}

const SHANGHAI_DATETIME_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function shanghaiDateTime(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const parts = SHANGHAI_DATETIME_FMT.formatToParts(new Date(t));
  const pick = (type) => parts.find(i => i.type === type)?.value || '';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
}

export function detectAnomalies(account = {}, posts30d = [], now = new Date(), peerContext = null) {
  const anomalies = [];
  const validPosts = [...posts30d]
    .filter(p => p.createdAt)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  // 1. 搜索不可见（公开默认搜索 --from handle 无结果，且近 30 天有发帖）
  if (account.search_visible === 0 && validPosts.length > 0) {
    const checked = account.search_checked_at ? shanghaiDateTime(account.search_checked_at) : '';
    const reasons = [
      `近 30 天有 ${validPosts.length} 条帖子，但默认搜索未命中该账号内容`,
      ...(checked ? [`最近搜索检测时间：${checked}`] : []),
      '常见原因：敏感内容标记、尚未进入搜索索引或存在搜索降权',
    ];
    anomalies.push({
      code: 'search_hidden',
      level: 'bad',
      label: '搜索不可见',
      detail: '默认搜索未命中该号帖子（可能为敏感标记、未入索引或搜索屏蔽）',
      reasons,
    });
  }

  // 2. 疑似限流：近 30 天有效帖 >= 5、中位数 >= 500，且最近连续 3 帖均跌破中位数 20% 且 < 500
  const withViews = validPosts.filter(p => typeof p.impressions === 'number' && Number.isFinite(p.impressions));
  if (withViews.length >= 5) {
    const med = median(withViews.map(p => p.impressions));
    const recent3 = withViews.slice(0, 3);
    if (med != null && med >= 500 && recent3.every(p => p.impressions < med * 0.2 && p.impressions < 500)) {
      const medInt = Math.round(med);
      const cut20 = Math.round(med * 0.2);
      const recentList = recent3.map(p => Math.round(p.impressions).toLocaleString('zh-CN')).join(' / ');
      anomalies.push({
        code: 'suspected_throttle',
        level: 'warn',
        label: '疑似限流',
        detail: `近 3 帖浏览（${recentList}）均低于 30 天中位数（${medInt}）的 20%`,
        reasons: [
          `近 3 帖浏览依次为：${recentList}`,
          `30 天浏览中位数 ${medInt.toLocaleString('zh-CN')}，20% 警戒线为 ${cut20.toLocaleString('zh-CN')}`,
          '触发条件：连续 3 帖同时低于中位数 20% 且单帖不足 500 浏览',
        ],
      });
    }
  }

  // 3. 突击连发（Bot Rhythm）：严格按时序，近 7 天内某天单日发帖 >= 6，且紧接该日之前曾连续断更 >= 3 天
  const today = shanghaiDate(now);
  const anchor = Date.parse(`${today}T12:00:00+08:00`);
  const dayCounts = new Map();
  for (const post of validPosts) {
    const day = shanghaiDate(post.createdAt);
    if (day) dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
  }
  const counts14 = [];
  const days14 = [];
  for (let offset = 13; offset >= 0; offset -= 1) {
    const day = shanghaiDate(new Date(anchor - offset * 864e5));
    days14.push(day);
    counts14.push(dayCounts.get(day) || 0);
  }
  let burstHit = null;
  for (let idx = 7; idx < 14; idx += 1) {
    if (counts14[idx] < 6) continue;
    let gapBefore = 0;
    for (let j = idx - 1; j >= 0 && counts14[j] === 0; j -= 1) gapBefore += 1;
    const hadPostBeforeGap = counts14.slice(0, idx - gapBefore).some(c => c > 0);
    if (gapBefore >= 3 && hadPostBeforeGap) {
      burstHit = { gap: gapBefore, count: counts14[idx], day: days14[idx] };
      break;
    }
  }
  if (burstHit) {
    anomalies.push({
      code: 'cadence_burst',
      level: 'warn',
      label: '突击连发',
      detail: `断更 ${burstHit.gap} 天后单日发帖 ${burstHit.count} 条`,
      reasons: [
        `连续断更 ${burstHit.gap} 天后，于 ${burstHit.day} 单日集中发布 ${burstHit.count} 条`,
        '触发条件：断更 ≥ 3 天后单日发布 ≥ 6 帖（脉冲发帖易触发节律风控）',
      ],
    });
  }

  // 4. 跌破百播（近 7 天 >= 3 帖且均播 < 100，非养号期，且未与「疑似限流」重复）
  const statusLower = String(account.status || '').toLowerCase();
  const cutoff7d = now.getTime() - 7 * 864e5;
  const posts7d = validPosts.filter(p => Date.parse(p.createdAt) >= cutoff7d);
  const views7d = posts7d.map(p => p.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
  const alreadyThrottled = anomalies.some(a => a.code === 'suspected_throttle');
  if (statusLower !== 'warming' && !alreadyThrottled && views7d.length >= 3) {
    const avg7 = Math.round(views7d.reduce((a, b) => a + b, 0) / views7d.length);
    if (avg7 < 100) {
      anomalies.push({
        code: 'below_100_floor',
        level: 'bad',
        label: '跌破百播',
        detail: `近 7 天 ${views7d.length} 帖均播仅 ${avg7}（跌破 100 底线）`,
        reasons: [
          `近 7 天共 ${views7d.length} 条有效帖，平均浏览仅 ${avg7} 次`,
          '触发条件：非养号账号近 7 天 ≥ 3 帖且均播低于 100（实质冷宫信号，需结合资产 ROI 决定救号或换号）',
        ],
      });
    }
  }

  // 5. 低权外链（冷启/低粉 < 2000 粉阶段近 7 天正文直挂外链）
  const followersNum = typeof account.followers === 'number' && Number.isFinite(account.followers) ? account.followers : null;
  const isLowWeight = statusLower === 'warming' || (followersNum != null && followersNum < 2000);
  if (isLowWeight && posts7d.length > 0) {
    const extCount = posts7d.filter(p => postSignals(p.text).hasExternalLink).length;
    if (extCount > 0) {
      anomalies.push({
        code: 'early_external_link',
        level: 'warn',
        label: '低权外链',
        detail: `低粉/冷启期近 7 天有 ${extCount} 条正文直挂外链`,
        reasons: [
          `当前粉丝 ${followersNum == null ? '未满阈值' : `${followersNum} 粉`}（< 2,000 粉参考线），近 7 天正文含外链 ${extCount} 条`,
          '触发条件：低权重阶段正文直挂外链极易触发推荐压制，建议停发正文外链改用纯内容蓄权',
        ],
      });
    }
  }

  const clues = buildAttributionClues(account, validPosts, anomalies, peerContext);
  if (clues.length) {
    for (const item of anomalies) item.clues = clues;
  }
  return anomalies;
}

export function readBriefing(dataDir) {
  if (!dataDir) return null;
  const file = path.join(dataDir, 'briefing.json');
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return null;
    const headline = String(raw.headline || '').trim();
    const doMore = Array.isArray(raw.do_more) ? raw.do_more.map(String).filter(Boolean).slice(0, 5) : [];
    const doLess = Array.isArray(raw.do_less) ? raw.do_less.map(String).filter(Boolean).slice(0, 5) : [];
    const watch = Array.isArray(raw.watch) ? raw.watch.map(String).filter(Boolean).slice(0, 5) : [];
    if (!headline && !doMore.length && !doLess.length) return null;
    return {
      date: String(raw.date || ''),
      updatedAt: String(raw.updated_at || ''),
      dataWindow: String(raw.data_window || '近 7 天 + 近 30 天基线'),
      headline,
      doMore,
      doLess,
      watch,
    };
  } catch {
    return null;
  }
}

export function writeBriefing(dataDir, payload = {}) {
  const file = path.join(dataDir, 'briefing.json');
  const next = {
    date: String(payload.date || shanghaiDate(new Date())),
    updated_at: new Date().toISOString(),
    data_window: String(payload.data_window || payload.dataWindow || '近 7 天 + 近 30 天基线').trim(),
    headline: String(payload.headline || '').trim(),
    do_more: Array.isArray(payload.do_more) ? payload.do_more.map(String).filter(Boolean).slice(0, 5) : [],
    do_less: Array.isArray(payload.do_less) ? payload.do_less.map(String).filter(Boolean).slice(0, 5) : [],
    watch: Array.isArray(payload.watch) ? payload.watch.map(String).filter(Boolean).slice(0, 5) : [],
  };
  fs.mkdirSync(dataDir, { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
  return readBriefing(dataDir);
}
