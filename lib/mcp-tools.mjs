// MCP 工具定义与执行器：完全复用既有数据口径模块，提供 5 个只读分析工具 + 1 个首页建议写入工具。
import { bookmarkPermille, deepEngagementShare, readBriefing, writeBriefing } from './insights.mjs';
import { loadAccountAnalytics, loadMatrixView, loadPosts, rangeSinceIso } from './matrix-query.mjs';
import { formatDailyDigest, readTelegramConfig, sendTelegramText } from './notify.mjs';
import { loadStoredReports, rebuildReports } from './reports.mjs';
import { median } from './viral.mjs';

export const TOOL_DEFS = [
  {
    name: 'get_matrix_overview',
    description: '获取 X 矩阵监控总览：全盘汇总、较上一周期环比（mom）、赛道分组汇总与各账号核心指标。默认仅返回矩阵账号（list="matrix"），与对标账号严格隔离；如需查看对标请显式传 list="benchmark" 或调用 compare_benchmarks。',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['1d', '7d', '30d'], description: '统计范围：当天(1d)、近7天(7d)、近30天(30d)，默认 30d' },
        list: { type: 'string', enum: ['matrix', 'benchmark', 'all'], description: '筛选名单：matrix（默认，仅我方矩阵）/ benchmark（仅参考对标）/ all，默认 matrix' },
      },
    },
  },
  {
    name: 'get_account_detail',
    description: '获取单个账号的近 30 天完整诊断：汇总指标、环比变化、异常标签、互动构成、时段分析、滚动中位基线与最近帖子原文及指标。',
    inputSchema: {
      type: 'object',
      required: ['handle'],
      properties: {
        handle: { type: 'string', description: '账号 handle（可不带 @）或中文名称' },
        limit: { type: 'integer', minimum: 1, maximum: 60, description: '返回最近帖子条数，默认 20' },
      },
    },
  },
  {
    name: 'get_posting_heatmap',
    description: '获取发帖时段热力数据（上海时间 6 档时段与 24 小时工作日/周末浏览中位数），默认仅统计矩阵账号（scope="matrix"），可显式传 scope="benchmark" 分析对标发帖时段。',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['7d', '30d'], description: '统计范围，默认 30d' },
        scope: { type: 'string', enum: ['matrix', 'benchmark', 'all'], description: '账号范围，默认 matrix' },
        lang: { type: 'string', enum: ['all', 'zh', 'en'], description: '帖子语种，默认 all' },
      },
    },
  },
  {
    name: 'compare_benchmarks',
    description: '对比我方矩阵号与对标/参考号的核心维度差距（浏览中位数、藏‰、互动率、深互动、#标签率、发帖频次），并附对标爆款与我方样本文案。',
    inputSchema: {
      type: 'object',
      properties: {
        topPostsLimit: { type: 'integer', minimum: 1, maximum: 20, description: '每侧返回的头部样本帖条数，默认 8' },
      },
    },
  },
  {
    name: 'get_anomalies_and_reports',
    description: '获取全部存在异常标签（搜索不可见、疑似限流、突击连发、封禁）的账号，以及最新日报/周报/月报与当前首页运营建议。',
    inputSchema: {
      type: 'object',
      properties: {
        reportKind: { type: 'string', enum: ['day', 'week', 'month'], description: '返回哪一档复盘报告，默认 week' },
      },
    },
  },
  {
    name: 'save_briefing',
    description: '将分析结论与明日运营动作建议写入 briefing.json，立即展示在监控主页顶部；可选同步推送至 Telegram。写法硬性要求：1) 全程大白话，严禁“链路空缺/转化漏斗/生态协同”等抽象黑话；2) 每条建议必须可量化且可执行，包含具体时间窗口、数量目标和明确对象（例如“发帖后 30 分钟内自己先补 1 条引导评论，每天挑 5 个高曝光对标号在发帖 1 小时内高质量回复共 15-20 条拉曝光”）。',
    inputSchema: {
      type: 'object',
      required: ['headline', 'do_more', 'do_less'],
      properties: {
        date: { type: 'string', description: '建议生效日期，例如 2026-12-04（默认上海当天）' },
        data_window: { type: 'string', description: '本次分析所用的采集数据窗口，例如「近 7 天走势 + 近 30 天基线」' },
        headline: { type: 'string', description: '一句话大白话核心判断（不超过 80 字，带关键数字）' },
        do_more: { type: 'array', items: { type: 'string' }, description: '1-5 条建议增加的可量化动作（含时间窗口 + 数量 + 对象，大白话）' },
        do_less: { type: 'array', items: { type: 'string' }, description: '1-5 条建议减少或停止的可量化动作（大白话）' },
        watch: { type: 'array', items: { type: 'string' }, description: '1-5 条重点观察的账号或具体阈值（可选，大白话）' },
        notifyTelegram: { type: 'boolean', description: '是否在写入后同步推送每日简报到 Telegram（默认 false）' },
      },
    },
  },
];

function cleanHandle(input) {
  return String(input || '').trim().replace(/^@/, '');
}

function summarizeAccount(row, posts) {
  const views = posts.map(p => p.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
  return {
    handle: row.identity,
    displayName: row.displayName || `@${row.identity}`,
    list: row.list,
    group: row.group,
    lang: row.lang,
    followers: row.followers,
    growth: row.growth,
    posts: row.posts,
    impressions: row.impressions,
    mom: row.mom || null,
    medianViews: views.length ? Math.round(median(views)) : null,
    engagementRate: row.engagementRate,
    bookmarkPermille: row.bookmarkPermille,
    deepShare: row.deepShare,
    hashtagRate: row.hashtagRate,
    viralAbsolute: row.viralAbsolute,
    anomalies: (row.anomalies || []).map(a => ({ code: a.code, label: a.label, detail: a.detail })),
    gap: row.gap || '',
  };
}

function summarizeFiltered(rows) {
  const sumNull = (fn) => {
    let acc = null;
    for (const r of rows) {
      const v = fn(r);
      if (typeof v === 'number' && Number.isFinite(v)) acc = (acc || 0) + v;
    }
    return acc;
  };
  const imp = sumNull(r => r.impressions);
  const likes = sumNull(r => r.likes);
  const reposts = sumNull(r => r.reposts);
  const replies = sumNull(r => r.replies);
  const quotes = sumNull(r => r.quotes);
  const bookmarks = sumNull(r => r.bookmarks);
  const parts = [likes, reposts, replies, quotes, bookmarks];
  const engagementRate = imp != null && imp > 0 && parts.some(v => v != null)
    ? Math.round((parts.reduce((s, v) => s + (v || 0), 0) / imp) * 1000) / 10
    : null;
  return {
    accounts: rows.length,
    followers: sumNull(r => r.followers),
    growth: sumNull(r => r.growth),
    posts: sumNull(r => r.posts),
    impressions: imp,
    engagementRate,
    deepShare: deepEngagementShare({ likes, reposts, replies, quotes, bookmarks }),
    bookmarkPermille: bookmarkPermille(imp, bookmarks),
    viralAbsolute: rows.reduce((s, r) => s + (r.viralAbsolute || 0), 0),
    anomalyCount: rows.filter(r => (r.anomalies || []).length).length,
  };
}

export async function executeTool(name, args = {}, { db, dataDir, now = new Date(), fetchImpl = fetch } = {}) {
  if (name === 'get_matrix_overview') {
    const range = ['1d', '7d', '30d'].includes(args.range) ? args.range : '30d';
    const list = ['all', 'matrix', 'benchmark'].includes(args.list) ? args.list : 'matrix';
    const posts = loadPosts(db, now, { days: 60 });
    const view = loadMatrixView(db, now, range, posts, { includeSeries: false, includeTime: false });
    const since = rangeSinceIso(range, now);
    const rangePosts = posts.filter(p => p.createdAt && p.createdAt >= since);
    const filteredRows = list === 'all' ? view.rows : view.rows.filter(r => r.list === list);
    return {
      range,
      label: view.label,
      list,
      summary: list === 'matrix' ? view.summary : (list === 'benchmark' ? view.benchmarkSummary : summarizeFiltered(filteredRows)),
      accounts: filteredRows.map(row => summarizeAccount(row, rangePosts.filter(p => p.handle === row.identity))),
      briefing: readBriefing(dataDir),
    };
  }

  if (name === 'get_account_detail') {
    const query = cleanHandle(args.handle);
    if (!query) throw new Error('请提供 handle 参数');
    const posts60 = loadPosts(db, now, { days: 60 });
    const since30 = rangeSinceIso('30d', now);
    const posts = posts60.filter(p => p.createdAt && p.createdAt >= since30);
    const v30 = loadMatrixView(db, now, '30d', posts60, { includeSeries: false, includeTime: false });
    const row = v30.rows.find(r => r.identity.toLowerCase() === query.toLowerCase() || (r.displayName && r.displayName === query));
    if (!row) throw new Error(`找不到账号：${args.handle}`);
    const acctPosts = posts.filter(p => p.handle === row.identity);
    const analytics = loadAccountAnalytics(db, now, posts)[row.identity] || { timeSlots: null, hours24: null, baselines: {} };
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 60);
    return {
      account: summarizeAccount(row, acctPosts),
      interactions: {
        likes: row.likes,
        reposts: row.reposts,
        replies: row.replies,
        quotes: row.quotes,
        bookmarks: row.bookmarks,
      },
      timeSlots: analytics.timeSlots,
      bestHour: analytics.hours24?.bestHour || null,
      posts: acctPosts.slice(0, limit).map(p => ({
        postId: p.postId,
        createdAt: p.createdAt,
        kind: p.kind,
        lang: p.lang,
        text: p.text,
        url: p.url,
        impressions: p.impressions,
        baseline: analytics.baselines?.[p.postId] ?? null,
        engagementRate: p.engagementRate,
        bookmarkPermille: p.bookmarkPermille,
        deepShare: p.deepShare,
        likes: p.likes,
        reposts: p.reposts,
        replies: p.replies,
        bookmarks: p.bookmarks,
        hasHashtag: p.hasHashtag,
        hasExternalLink: p.hasExternalLink,
        viral: p.viral?.absolute === true,
      })),
    };
  }

  if (name === 'get_posting_heatmap') {
    const range = args.range === '7d' ? '7d' : '30d';
    const scope = ['all', 'matrix', 'benchmark'].includes(args.scope) ? args.scope : 'matrix';
    const lang = ['all', 'zh', 'en'].includes(args.lang) ? args.lang : 'all';
    const posts = loadPosts(db, now, { days: 30 });
    const view = loadMatrixView(db, now, range, posts, { includeSeries: false, includeTime: true });
    const node = view.timeAnalysis?.[scope]?.[lang];
    return {
      range,
      scope,
      lang,
      timezone: 'Asia/Shanghai',
      slots6: node?.slots6 || null,
      hours24: node?.hours24 || null,
    };
  }

  if (name === 'compare_benchmarks') {
    const topLimit = Math.min(Math.max(Number(args.topPostsLimit) || 8, 1), 20);
    const posts = loadPosts(db, now, { days: 30 });
    const v30 = loadMatrixView(db, now, '30d', posts, { includeSeries: false, includeTime: true });
    const matrixRows = v30.rows.filter(r => r.list !== 'benchmark');
    const benchRows = v30.rows.filter(r => r.list === 'benchmark');
    const packPost = (p) => ({
      account: p.displayName || `@${p.handle}`,
      handle: p.handle,
      createdAt: p.createdAt,
      lang: p.lang,
      impressions: p.impressions,
      engagementRate: p.engagementRate,
      bookmarkPermille: p.bookmarkPermille,
      likes: p.likes,
      replies: p.replies,
      bookmarks: p.bookmarks,
      hasHashtag: p.hasHashtag,
      text: p.text,
      url: p.url,
    });
    const matrixPosts = posts.filter(p => p.list !== 'benchmark');
    const benchPosts = posts.filter(p => p.list === 'benchmark');
    return {
      matrixAccounts: matrixRows.map(r => summarizeAccount(r, matrixPosts.filter(p => p.handle === r.identity))),
      benchmarkAccounts: benchRows.map(r => summarizeAccount(r, benchPosts.filter(p => p.handle === r.identity))),
      benchmarkTopPosts: [...benchPosts].sort((a, b) => (b.impressions || 0) - (a.impressions || 0)).slice(0, topLimit).map(packPost),
      matrixTopPosts: [...matrixPosts].sort((a, b) => (b.impressions || 0) - (a.impressions || 0)).slice(0, topLimit).map(packPost),
      timeComparison: {
        matrixBest6: v30.timeAnalysis?.matrix?.all?.slots6?.bestSlot || null,
        matrixBest24: v30.timeAnalysis?.matrix?.all?.hours24?.bestHour || null,
        benchmarkZhBest24: v30.timeAnalysis?.benchmark?.zh?.hours24?.bestHour || null,
        benchmarkEnBest24: v30.timeAnalysis?.benchmark?.en?.hours24?.bestHour || null,
      },
    };
  }

  if (name === 'get_anomalies_and_reports') {
    const kind = ['day', 'week', 'month'].includes(args.reportKind) ? args.reportKind : 'week';
    const posts = loadPosts(db, now, { days: 30 });
    const v30 = loadMatrixView(db, now, '30d', posts, { includeSeries: false, includeTime: false });
    const flagged = v30.rows
      .filter(r => (r.anomalies && r.anomalies.length) || r.gap)
      .map(r => ({
        handle: r.identity,
        displayName: r.displayName || `@${r.identity}`,
        list: r.list,
        group: r.group,
        status: r.status,
        gap: r.gap,
        anomalies: r.anomalies,
      }));
    let stored = loadStoredReports(db, now);
    if (!stored[kind]) {
      rebuildReports(db, now);
      stored = loadStoredReports(db, now);
    }
    return {
      flaggedAccounts: flagged,
      report: stored[kind] || null,
      briefing: readBriefing(dataDir),
    };
  }

  if (name === 'save_briefing') {
    if (!args.headline || !String(args.headline).trim()) throw new Error('headline 不能为空');
    const saved = writeBriefing(dataDir, {
      date: args.date,
      data_window: args.data_window,
      headline: args.headline,
      do_more: args.do_more,
      do_less: args.do_less,
      watch: args.watch,
    });
    let telegramSent = false;
    if (args.notifyTelegram === true) {
      const tg = readTelegramConfig(dataDir);
      if (tg.enabled) {
        const digest = formatDailyDigest(db, dataDir, now);
        await sendTelegramText({ botToken: tg.botToken, chatId: tg.chatId, text: digest, fetchImpl });
        telegramSent = true;
      }
    }
    return { ok: true, briefing: saved, telegramSent };
  }

  throw new Error(`未知工具：${name}`);
}
