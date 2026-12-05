// 独立团队 MCP 只读工具集（x-team-monitor）：物理隔离于个人版 x-matrix-monitor，杜绝 AI 混淆个人与团队数据。
import { readTeamConfig } from './team-config.mjs';
import { loadTeamHealthDetail, loadTeamOverview, loadTeamRankings, loadTeamWeeklyReport } from './team-query.mjs';

export const TEAM_TOOL_DEFS = [
  {
    name: 'get_team_overview',
    description: '获取团队（全组）账号总体情况：账号数量（总/正常/养号/冻结及占比/异常）、曝光（总/单号均/成员/账号类型）、涨粉（总/单号均/成员/账号类型）与发布条数。默认包含组内全部队友账号及归入团队的个人矩阵号，严格剔除个人对标账号。',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['this_week', 'last_week', '30d', 'this_month'], description: '统计范围：本周进行中(this_week)/上周完整周(last_week)/近30天(30d)/本月(this_month)，默认 this_week' },
        accountLimit: { type: 'integer', minimum: 1, maximum: 200, description: '返回单账号 Top 明细条数上限，默认 30（汇总仍基于全组账号）' },
      },
    },
  },
  {
    name: 'get_team_weekly_report',
    description: '获取团队每周数据情况（严格按上海时间上周六 00:00 至本周五 23:59）：含账号盘点（总/正常运营/养号/冻结及占比/新增账号数）、周曝光、周发布条数、周涨粉，以及总计/成员/账号类型三维的较上周环比。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['last_full', 'current'], description: '未指定 weekStart 时：last_full（默认，最近完整周六~周五）或 current（本周进行中）' },
        weekStart: { type: 'string', description: '可选，指定某周的起始周六或周内日期（YYYY-MM-DD）' },
        accountLimit: { type: 'integer', minimum: 1, maximum: 200, description: '返回单账号周明细上限，默认 30' },
      },
    },
  },
  {
    name: 'get_team_rankings',
    description: '获取团队每周（周六~周五）或每月（自然月）排行榜：人员排名、单账号排名（可按账号类型筛选）与账号类型排名，含较上期排名变化（rankDelta）与主指标环比。',
    inputSchema: {
      type: 'object',
      properties: {
        periodKind: { type: 'string', enum: ['week', 'month'], description: '排行周期：week（周六~周五，默认）或 month（自然月）' },
        periodKey: { type: 'string', description: '可选，周榜填起始日期 YYYY-MM-DD，月榜填 YYYY-MM' },
        metric: { type: 'string', enum: ['impressions', 'followerGrowth', 'postsCount', 'avgImpressions'], description: '排序主指标，默认 impressions' },
        accountType: { type: 'string', description: '可选，仅筛选指定账号类型的单账号排行' },
        topN: { type: 'integer', minimum: 1, maximum: 100, description: '单账号榜返回前 N 名，默认 20' },
      },
    },
  },
  {
    name: 'get_team_member_detail',
    description: '获取指定团队成员（owner）名下全部账号的详细表现：正常/养号/冻结率、周曝光与上周环比、周发布条数、涨粉及名下每个账号状态明细。',
    inputSchema: {
      type: 'object',
      required: ['owner'],
      properties: {
        owner: { type: 'string', description: '成员名称（如团队名单中的归属成员名）' },
        mode: { type: 'string', enum: ['last_full', 'current'], description: '周报窗口：last_full（默认，上周完整周）或 current（本周进行中）' },
        weekStart: { type: 'string', description: '可选，指定周起始日期 YYYY-MM-DD' },
      },
    },
  },
  {
    name: 'get_team_account_health',
    description: '获取全组冻结账号（封禁/停用/查无此号）与细分异常账号（私密/拉帖失败/搜索不可见限流）归因清单，按成员冻结率与原因分布汇总。',
    inputSchema: {
      type: 'object',
      properties: {
        owner: { type: 'string', description: '可选，仅查看指定成员的冻结与异常账号' },
        accountType: { type: 'string', description: '可选，仅查看指定账号类型的冻结与异常账号' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '明细清单返回条数上限，默认 50' },
      },
    },
  },
];

function clampInt(value, fallback, min, max) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export async function executeTeamTool(name, args = {}, { db, dataDir, now = new Date() } = {}) {
  const cfg = readTeamConfig(dataDir);
  const selfOwnerName = cfg.selfOwnerName;

  if (name === 'get_team_overview') {
    const range = ['this_week', 'last_week', '30d', 'this_month'].includes(args.range) ? args.range : 'this_week';
    const limit = clampInt(args.accountLimit, 30, 1, 200);
    const data = loadTeamOverview(db, { selfOwnerName, range, now });
    return {
      scope: 'team',
      selfOwnerName,
      range: data.range,
      window: data.window,
      summary: data.summary,
      byOwner: data.byOwner,
      byAccountType: data.byAccountType,
      totalAccountCount: data.accounts.length,
      topAccounts: data.accounts.slice(0, limit),
    };
  }

  if (name === 'get_team_weekly_report') {
    const mode = args.mode === 'current' ? 'current' : 'last_full';
    const weekStart = String(args.weekStart || '').trim();
    const limit = clampInt(args.accountLimit, 30, 1, 200);
    const data = loadTeamWeeklyReport(db, { selfOwnerName, weekStart, mode, now });
    return {
      scope: 'team',
      selfOwnerName,
      window: data.window,
      prevWindow: data.prevWindow,
      inventory: data.inventory,
      totals: data.totals,
      byOwner: data.byOwner,
      byAccountType: data.byAccountType,
      totalAccountCount: data.accounts.length,
      topAccounts: data.accounts.slice(0, limit),
    };
  }

  if (name === 'get_team_rankings') {
    const periodKind = args.periodKind === 'month' ? 'month' : 'week';
    const periodKey = String(args.periodKey || '').trim();
    const metric = String(args.metric || 'impressions').trim();
    const accountType = String(args.accountType || '').trim();
    const topN = clampInt(args.topN, 20, 1, 100);
    const data = loadTeamRankings(db, { selfOwnerName, periodKind, periodKey, metric, accountType, now });
    return {
      scope: 'team',
      selfOwnerName,
      periodKind: data.periodKind,
      metric: data.metric,
      accountType: data.accountType,
      window: data.window,
      prevWindow: data.prevWindow,
      ownerRanking: data.ownerRanking,
      typeRanking: data.typeRanking,
      totalAccountCount: data.accountRanking.length,
      accountRanking: data.accountRanking.slice(0, topN),
    };
  }

  if (name === 'get_team_member_detail') {
    const owner = String(args.owner || '').trim();
    if (!owner) throw new Error('必须提供 owner（成员名称）');
    const mode = args.mode === 'current' ? 'current' : 'last_full';
    const weekStart = String(args.weekStart || '').trim();
    const weekly = loadTeamWeeklyReport(db, { selfOwnerName, weekStart, mode, now });
    const ownerSummary = weekly.byOwner.find(o => o.owner === owner);
    if (!ownerSummary) {
      // 检查是否仅本周刚入组导致历史周为空
      const curOverview = loadTeamOverview(db, { selfOwnerName, range: 'this_week', now });
      const existsInTeam = curOverview.byOwner.some(o => o.owner === owner);
      if (existsInTeam) {
        return {
          scope: 'team',
          owner,
          window: weekly.window,
          prevWindow: weekly.prevWindow,
          note: '该成员名下账号均晚于当前历史周才入组，可改传 mode="current" 查看本周进行中表现。',
          summary: null,
          byAccountType: [],
          accounts: [],
        };
      }
      const available = curOverview.byOwner.map(o => o.owner);
      throw new Error(`找不到成员「${owner}」；当前团队成员有：${available.length ? available.join('、') : '（暂无）'}`);
    }
    const accounts = weekly.accounts.filter(a => a.owner === owner);
    const byTypeMap = new Map();
    for (const acc of accounts) {
      const cur = byTypeMap.get(acc.accountType) || {
        accountType: acc.accountType,
        count: 0,
        active: 0,
        warming: 0,
        frozen: 0,
        postsCount: 0,
        postedImpressions: null,
        followerGrowth: null,
      };
      cur.count += 1;
      if (acc.health === 'active') cur.active += 1;
      else if (acc.health === 'warming') cur.warming += 1;
      else if (acc.isFrozen) cur.frozen += 1;
      cur.postsCount += acc.postsCount || 0;
      if ((acc.postsCount || 0) > 0 && acc.impressions != null) {
        cur.postedImpressions = (cur.postedImpressions ?? 0) + acc.impressions;
      }
      if (acc.followerGrowth != null) cur.followerGrowth = (cur.followerGrowth ?? 0) + acc.followerGrowth;
      byTypeMap.set(acc.accountType, cur);
    }
    const byAccountType = [...byTypeMap.values()]
      .map(({ postedImpressions, ...t }) => ({
        ...t,
        impressions: t.postsCount === 0 ? 0 : postedImpressions,
        frozenRate: t.count > 0 ? Math.round((t.frozen / t.count) * 1000) / 10 : 0,
      }))
      .sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1));
    return {
      scope: 'team',
      owner,
      window: weekly.window,
      prevWindow: weekly.prevWindow,
      summary: ownerSummary,
      byAccountType,
      accounts,
    };
  }

  if (name === 'get_team_account_health') {
    const ownerFilter = String(args.owner || '').trim();
    const typeFilter = String(args.accountType || '').trim();
    const limit = clampInt(args.limit, 50, 1, 200);
    const data = loadTeamHealthDetail(db, { selfOwnerName, owner: ownerFilter, accountType: typeFilter });
    return {
      scope: 'team',
      selfOwnerName,
      filters: data.filters,
      totalManaged: data.totalManaged,
      frozenCount: data.frozenCount,
      frozenRate: data.frozenRate,
      abnormalCount: data.abnormalCount,
      warmingCount: data.warmingCount,
      frozenBreakdown: data.frozenBreakdown,
      abnormalBreakdown: data.abnormalBreakdown,
      ownerSummary: data.ownerSummary,
      typeSummary: data.typeSummary,
      frozenAccounts: data.frozenAccounts.slice(0, limit),
      abnormalAccounts: data.abnormalAccounts.slice(0, limit),
    };
  }

  throw new Error(`未知的团队 MCP 工具：${name}`);
}
