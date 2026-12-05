// MCP 工具定义与执行器：完全复用既有数据口径模块，提供 7 个只读分析/规划工具 + 1 个运营建议写入工具。
import { bookmarkPermille, deepEngagementShare, readBriefing, writeBriefing } from './insights.mjs';
import { loadAccountAnalytics, loadMatrixView, loadPosts, rangeSinceIso } from './matrix-query.mjs';
import { formatDailyDigest, readTelegramConfig, sendTelegramText } from './notify.mjs';
import { buildOpsMapForOverview, buildOpsWorkbench, renderPlaybookMarkdown } from './ops-advisor.mjs';
import { loadStoredReports, rebuildReports } from './reports.mjs';
import { planMatrixSchedule } from './schedule-planner.mjs';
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
    description: '获取发帖时段热力数据（上海时间 6 档时段与 24 小时工作日/周末相对增益、样本置信度 confidence、平滑黄金窗口带 hotWindows 与避坑低效时段 avoidHours），默认仅统计矩阵账号（scope="matrix"）。',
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
    name: 'plan_matrix_schedule',
    description: '面向多账号矩阵（如 5-15 个号）的纯只读排期与防关联规划器：自动检测近 7 天跨号发帖撞车，围绕各号及大盘热力图黄金窗口生成带随机分钟抖动与最小安全间隔的错峰发帖计划，并自动隔离风险号（限流/搜索不可见）生成低频稀疏、带冷却期的单向轻量互动建议。',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 14, description: '规划未来天数，默认 7 天' },
        postsPerAccountPerDay: { type: 'integer', minimum: 1, maximum: 3, description: '每个活跃矩阵号每日建议发帖数，默认 1' },
        minGapMinutes: { type: 'integer', minimum: 15, maximum: 180, description: '任意两个矩阵号发帖之间的最小错峰间隔（分钟），默认 45' },
        collisionMinutes: { type: 'integer', minimum: 5, maximum: 120, description: '历史 7 天跨号发帖撞车体检阈值（分钟），默认 30' },
        maxInteractionsPerAccountPerWeek: { type: 'integer', minimum: 0, maximum: 5, description: '单个健康账号近 7 天参与矩阵内轻量互动次数上限，默认 2（0 表示不生成互动建议）' },
        pairCooldownDays: { type: 'integer', minimum: 1, maximum: 14, description: '同一对账号互动后的最小冷却天数，默认 4' },
        useTieredQuota: { type: 'boolean', description: '是否按账号阶段与权重档位(L0~L3)自动分层分配每日发帖配额，默认 false（保持统一配额）' },
        seed: { type: 'string', description: '可选随机种子（用于复现或手动刷新一组新的错峰打乱组合）' },
      },
    },
  },
  {
    name: 'get_ops_workbench',
    description: '获取个人板块「运营工作台」全量只读量化数据：各矩阵号阶段(养号第N天/爬坡/放量/恢复)、权重档位(L0~L3)、合约式安全健康度(红/黄/绿)、资产ROI救号/弃号建议、高藏低播内容诊断、今日分权重排期、SOP策略分组对照以及控制变量实验与避坑录（可选导出 Markdown 手册）。',
    inputSchema: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: ['json', 'markdown'], description: '返回格式：json（默认，结构化数据）或 markdown（完整 SOP 与避坑复盘手册）' },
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
    description: '将分析结论与明日运营动作建议写入 briefing.json，立即展示在个人「运营」页顶部「明日运营建议」卡片；可选同步推送至 Telegram。写法硬性要求：1) 全程大白话，严禁“链路空缺/转化漏斗/生态协同”等抽象黑话；2) 每条建议必须可量化且可执行，包含具体时间窗口、数量目标和明确对象（例如“发帖后 30 分钟内自己先补 1 条引导评论，每天挑 5 个高曝光对标号在发帖 1 小时内高质量回复共 15-20 条拉曝光”）。',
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
    const opsInfo = row.list === 'matrix' ? buildOpsMapForOverview(db, dataDir, { now, posts }).opsMap[row.identity] || null : null;
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 60);
    return {
      account: summarizeAccount(row, acctPosts),
      opsDiagnosis: opsInfo,
      interactions: {
        likes: row.likes,
        reposts: row.reposts,
        replies: row.replies,
        quotes: row.quotes,
        bookmarks: row.bookmarks,
      },
      timeSlots: analytics.timeSlots,
      bestHour: analytics.hours24?.bestHour || null,
      hotWindows: analytics.hours24?.hotWindows || null,
      avoidHours: analytics.hours24?.avoidHours || [],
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

  if (name === 'plan_matrix_schedule') {
    const posts = loadPosts(db, now, { days: 30 });
    const view = loadMatrixView(db, now, '30d', posts, { includeSeries: false, includeTime: true });
    const accountAnalytics = loadAccountAnalytics(db, now, posts);
    const matrixHeatmap = view.timeAnalysis?.matrix?.all?.hours24 || null;
    const planOptions = { ...args };
    if (args.useTieredQuota === true) {
      const { opsMap } = buildOpsMapForOverview(db, dataDir, { now, posts });
      const quotaByHandle = {};
      const metaByHandle = {};
      for (const [h, d] of Object.entries(opsMap)) {
        quotaByHandle[h] = d.stage === 'warming' ? (d.dailyQuota > 0 ? 1 : 0) : d.dailyQuota;
        metaByHandle[h] = { stage: d.stageLabel, weightTier: d.weight.tier, healthZone: d.health.zone, sopName: d.sopName };
      }
      planOptions.quotaByHandle = quotaByHandle;
      planOptions.metaByHandle = metaByHandle;
    }
    return planMatrixSchedule({
      rows: view.rows,
      posts,
      accountAnalytics,
      matrixHeatmap,
      now,
      options: planOptions,
    });
  }

  if (name === 'get_ops_workbench') {
    const wb = buildOpsWorkbench(db, dataDir, { now, autoDetectShifts: false });
    if (args.format === 'markdown') {
      return { today: wb.today, format: 'markdown', markdown: renderPlaybookMarkdown(wb) };
    }
    return wb;
  }

  if (name === 'compare_benchmarks') {
    const topLimit = Math.min(Math.max(Number(args.topPostsLimit) || 8, 1), 20);
    const posts = loadPosts(db, now, { days: 30 });
    const v30 = loadMatrixView(db, now, '30d', posts, { includeSeries: false, includeTime: true });
    const matrixRows = v30.rows.filter(r => r.list === 'matrix');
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
    const matrixPosts = posts.filter(p => p.list === 'matrix');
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
