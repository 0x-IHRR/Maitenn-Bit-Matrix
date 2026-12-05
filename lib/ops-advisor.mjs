// 个人板块运营辅助引擎（纯只读数据量化 + 本地打卡与实验回测，绝不触发外部写操作）。
// 核心职责：阶段推演、L0~L3 权重拆解、合约式安全健康度、资产 ROI 救/弃分流、内容钩子诊断、双线抓拍回测与 Markdown 避坑手册导出。
import { shanghaiDate } from './dates.mjs';
import { transaction } from './db.mjs';
import { bookmarkPermille, deepEngagementShare, postSignals, readBriefing } from './insights.mjs';
import { loadAccountAnalytics, loadMatrixBundle, loadPosts } from './matrix-query.mjs';
import { planMatrixSchedule } from './schedule-planner.mjs';
import { readSopTemplates } from './sop-store.mjs';
import { median } from './viral.mjs';

const VALID_STAGES = new Set(['', 'warming', 'growing', 'scaling', 'recovering']);
const VALID_ROLES = new Set(['', 'official', 'reserve', 'test']);
const VALID_VERDICTS = new Set(['watching', 'effective', 'pitfall', 'noise']);

const STAGE_LABELS = {
  warming: '冷启养号期',
  growing: '爬坡起量期',
  scaling: '稳定放量期',
  recovering: '异常恢复期',
};

const ROLE_LABELS = {
  official: '官方主力',
  reserve: '健康储备',
  test: '激进测试',
};

const WEIGHT_LABELS = {
  L0: 'L0 空白/零启',
  L1: 'L1 低权冷启',
  L2: 'L2 成长中权',
  L3: 'L3 高权主力',
};

function daysBetweenShanghai(fromYmd, toYmd) {
  if (!fromYmd || !toYmd) return null;
  const a = Date.parse(`${fromYmd}T04:00:00Z`);
  const b = Date.parse(`${toYmd}T04:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((b - a) / 86400e3));
}

const SHANGHAI_TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function shanghaiTimeHM(now = new Date()) {
  const parts = SHANGHAI_TIME_FMT.formatToParts(now);
  const hh = parts.find(p => p.type === 'hour')?.value || '00';
  const mm = parts.find(p => p.type === 'minute')?.value || '00';
  return `${hh}:${mm}`;
}

function hmToMinutes(hm = '') {
  const m = String(hm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function extractTags(text = '') {
  const matches = String(text || '').match(/(?:^|\s)#([^\s#]+)/g) || [];
  return matches.map(m => m.trim().replace(/^#/, ''));
}

// 检测同帖内是否存在关键词堆砌（如多个 #Tag 重复同一核心词根）
function hasTagKeywordStuffing(tags = []) {
  if (tags.length < 3) return false;
  const normalized = tags.map(t => t.toLowerCase());
  const stemCounts = new Map();
  for (const tag of normalized) {
    const zhTokens = tag.match(/[\u4e00-\u9fff]{2,}/g) || [];
    const seenInTag = new Set();
    for (const tok of zhTokens) {
      // 取长度 2 的滑动词根检查重复堆砌（如“吃瓜 / 今日吃瓜 / 某某吃瓜”）
      for (let i = 0; i <= tok.length - 2; i += 1) {
        const sub = tok.slice(i, i + 2);
        if (!seenInTag.has(sub)) {
          seenInTag.add(sub);
          stemCounts.set(sub, (stemCounts.get(sub) || 0) + 1);
        }
      }
    }
    const enTokens = tag.match(/[a-z]{3,}/g) || [];
    for (const tok of enTokens) {
      if (!seenInTag.has(tok)) {
        seenInTag.add(tok);
        stemCounts.set(tok, (stemCounts.get(tok) || 0) + 1);
      }
    }
  }
  for (const count of stemCounts.values()) {
    if (count >= 3) return true;
  }
  return false;
}

function analyzePostHygiene(posts30d = [], nowMs = Date.now()) {
  const sorted = [...posts30d]
    .filter(p => p.createdAt && Number.isFinite(Date.parse(p.createdAt)))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const cutoff7d = nowMs - 7 * 86400e3;
  const posts7d = sorted.filter(p => Date.parse(p.createdAt) >= cutoff7d);
  const recent10 = sorted.slice(0, 10);
  const recent5 = sorted.slice(0, 5);

  const externalLinkPosts7d = posts7d.filter(p => postSignals(p.text).hasExternalLink);
  const externalLinkRatio10 = recent10.length
    ? Math.round((recent10.filter(p => postSignals(p.text).hasExternalLink).length / recent10.length) * 100) / 100
    : 0;

  let tagCountSum5 = 0;
  let tagStuffingPosts = 0;
  let shortBroadTags5 = 0;
  for (const p of recent5) {
    const tags = extractTags(p.text);
    tagCountSum5 += tags.length;
    if (tags.length > 5 || hasTagKeywordStuffing(tags)) tagStuffingPosts += 1;
    if (tags.some(t => /^[\u4e00-\u9fff]{1,2}$/.test(t))) shortBroadTags5 += 1;
  }
  const avgTagCount5 = recent5.length ? Math.round((tagCountSum5 / recent5.length) * 10) / 10 : 0;

  // 同号近 7 天相邻发帖最小间隔（分钟）
  let minGapMinutes7d = null;
  for (let i = 0; i < posts7d.length - 1; i += 1) {
    const gap = Math.round((Date.parse(posts7d[i].createdAt) - Date.parse(posts7d[i + 1].createdAt)) / 60000);
    if (gap >= 0 && (minGapMinutes7d == null || gap < minGapMinutes7d)) minGapMinutes7d = gap;
  }

  const views7d = posts7d.map(p => p.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
  const avgViews7d = views7d.length ? Math.round(views7d.reduce((a, b) => a + b, 0) / views7d.length) : null;
  const views30d = sorted.map(p => p.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
  const medianViews30d = views30d.length ? Math.round(median(views30d)) : null;

  return {
    posts7dCount: posts7d.length,
    posts30dCount: sorted.length,
    avgViews7d,
    medianViews30d,
    externalLinkCount7d: externalLinkPosts7d.length,
    externalLinkRatio10,
    avgTagCount5,
    tagStuffingPosts,
    shortBroadTags5,
    minGapMinutes7d,
    sortedPosts: sorted,
    posts7d,
  };
}

function pickDefaultSop(templates, watchRow = {}) {
  const byId = new Map(templates.map(t => [t.id, t]));
  if (watchRow.sop_id && byId.has(watchRow.sop_id)) return byId.get(watchRow.sop_id);
  if (watchRow.account_role === 'official' && byId.has('steady_30d')) return byId.get('steady_30d');
  if (watchRow.account_role === 'test' && byId.has('aggressive_test')) return byId.get('aggressive_test');
  return byId.get('fast_5d') || templates[0];
}

function buildWarmingGuide(sop, warmingDay) {
  const d = Math.max(1, warmingDay || 1);
  if (sop.id === 'steady_30d' || sop.warmingDays >= 20) {
    if (d <= 3) return `第 ${d} 天（D1~D3 纯刷期）：每天刷同赛道 ${sop.dailyMinutes} 分钟，不发帖、不改资料、不挂外链`;
    if (d <= 7) return `第 ${d} 天（D4~D7 试水期）：自然回复同好评论，可大间隔试发 1~2 条纯内容帖（禁外链）`;
    if (d <= 14) return `第 ${d} 天（D8~D14 爬坡期）：保持垂直日更 2~3 条，严禁蹭泛词与正文外链`;
    return `第 ${d} 天（D15+ 稳权期）：可逐步提至 3~5 条错峰发布，准备评估解锁干净中转链`;
  }
  if (d <= sop.warmingDays) {
    return `第 ${d}/${sop.warmingDays} 天：按「${sop.actionRatio}」刷同赛道约 ${sop.dailyMinutes} 分钟；先不动头像/Bio、坚决不挂外链`;
  }
  return `已养满 ${d} 天：可开始 Day 1 纯文字破冰 + 回复同赛道爆帖测权重（若神评拿 3000+ 曝光说明权重正常）`;
}

export function diagnoseAccount({ watchRow = {}, row30 = {}, row7 = {}, posts30d = [], templates = [], matrixMedianViews = null, now = new Date() } = {}) {
  const today = shanghaiDate(now);
  const nowMs = now.getTime();
  const handle = watchRow.handle || row30.identity || row7.identity || '';
  const displayName = watchRow.display_name || row30.displayName || `@${handle}`;
  const sop = pickDefaultSop(templates, watchRow);
  const role = VALID_ROLES.has(watchRow.account_role || '') ? (watchRow.account_role || '') : '';
  const isBlueV = Number(watchRow.is_blue_v) === 1;
  const followers = row30.followers ?? row7.followers ?? null;
  const status = String(watchRow.status || row30.status || 'ok').toLowerCase();
  const searchVisible = watchRow.search_visible ?? row30.searchVisible ?? null;
  const anomalies = Array.isArray(row30.anomalies) ? row30.anomalies : (Array.isArray(row7.anomalies) ? row7.anomalies : []);
  const anomCodes = new Set(anomalies.map(a => a.code));
  if (searchVisible === 0) anomCodes.add('search_hidden');

  const hygiene = analyzePostHygiene(posts30d, nowMs);
  const startYmd = watchRow.warming_start || watchRow.added_at || '';
  const ageDays = startYmd ? daysBetweenShanghai(startYmd, today) : null;
  const warmingDay = ageDays == null ? 1 : ageDays + 1;

  const isDead = ['suspended', 'dead', 'not_found'].includes(status);
  const isWarmingStatus = status === 'warming';
  const isYoungColdAccount = !isDead && (isWarmingStatus || ((ageDays != null && ageDays <= 14) && (followers == null || followers < 1000) && hygiene.posts30dCount < 5));
  const below100Floor = !isYoungColdAccount && hygiene.posts7dCount >= 3 && hygiene.avgViews7d != null && hygiene.avgViews7d < 100;

  // 1. 阶段判定（人工覆盖优先，否则按规则自动推演）
  const override = VALID_STAGES.has(watchRow.stage_override || '') ? (watchRow.stage_override || '') : '';
  let stage = 'growing';
  let stageReason = '正常爬坡发帖阶段，聚焦垂直标签与首批用户资产积累';
  let stageSource = 'auto';

  if (override) {
    stage = override;
    stageSource = 'manual';
    stageReason = `已由人工手动校准为「${STAGE_LABELS[override]}」`;
  } else if (isDead || anomCodes.has('search_hidden') || anomCodes.has('suspected_throttle') || below100Floor) {
    stage = 'recovering';
    if (isDead) stageReason = `账号状态异常（${status}），需核查封禁或申诉`;
    else if (anomCodes.has('search_hidden')) stageReason = '命中「搜索不可见」，进入红牌排查与纯绿帖恢复观察';
    else if (anomCodes.has('suspected_throttle')) stageReason = '近 3 帖跌破 30 天中位数 20%，进入疑似限流恢复期';
    else stageReason = `近 7 天 ${hygiene.posts7dCount} 帖均播仅 ${hygiene.avgViews7d}（跌破 100 底线），进入排查观察`;
  } else if (isYoungColdAccount) {
    stage = 'warming';
    stageReason = isWarmingStatus
      ? `处于养号池第 ${warmingDay} 天（目标 ${sop.warmingDays} 天）`
      : `入池第 ${warmingDay} 天且低粉少帖，建议走完冷启动养号期`;
  } else if ((followers != null && followers >= (sop.linkUnlockFollowers || 2000)) || (hygiene.medianViews30d != null && hygiene.medianViews30d >= 1000 && hygiene.posts30dCount >= 5)) {
    stage = 'scaling';
    stageReason = '权重与基础盘已稳，进入放量产出与可控导流阶段';
  }

  // 2. 账号权重代理分（0~100 -> L0~L3）
  let viewsScore = 0;
  if (hygiene.medianViews30d != null) {
    if (hygiene.medianViews30d >= 2000) viewsScore = 40;
    else if (hygiene.medianViews30d >= 500) viewsScore = 28;
    else if (hygiene.medianViews30d >= 100) viewsScore = 15;
    else viewsScore = 5;
  }
  let followerScore = 0;
  if (followers != null) {
    if (followers >= 3000) followerScore = 25;
    else if (followers >= 1000) followerScore = 18;
    else if (followers >= 200) followerScore = 10;
    else followerScore = 4;
  }
  const totalReplies30 = row30.replies ?? hygiene.sortedPosts.reduce((s, p) => s + (Number(p.replies) || 0), 0);
  const avgReplies30 = hygiene.posts30dCount > 0 ? totalReplies30 / hygiene.posts30dCount : 0;
  const deepShare = row30.deepShare ?? null;
  const bmPermille = row30.bookmarkPermille ?? null;
  let deepScore = 0;
  if (hygiene.posts30dCount > 0) {
    if (avgReplies30 >= 5) deepScore += 15;
    else if (avgReplies30 >= 1) deepScore += 9;
    else if (totalReplies30 > 0) deepScore += 4;
    if ((deepShare != null && deepShare >= 30) || (bmPermille != null && bmPermille >= 10)) deepScore += 10;
    else if ((deepShare != null && deepShare >= 15) || (bmPermille != null && bmPermille >= 4)) deepScore += 5;
  }
  let visScore = 0;
  if (!isDead && searchVisible !== 0) visScore += 8;
  if (isBlueV) visScore += 2;

  const weightScore = Math.min(100, viewsScore + followerScore + deepScore + visScore);
  let weightTier = 'L0';
  if (weightScore >= 70) weightTier = 'L3';
  else if (weightScore >= 45) weightTier = 'L2';
  else if (weightScore >= 20) weightTier = 'L1';

  // 建议每日发帖配额（结合阶段、权重与绑定 SOP）
  let dailyQuota = sop.quotas?.[stage] ?? 1;
  if (isDead) {
    dailyQuota = 0;
  } else if (stage === 'warming') {
    dailyQuota = warmingDay <= sop.warmingDays ? (sop.quotas?.warming ?? 0) : Math.max(1, sop.quotas?.warming ?? 0);
  } else if (stage === 'recovering') {
    dailyQuota = Math.min(1, sop.quotas?.recovering ?? 1);
  } else {
    const tierCap = { L0: 0, L1: 1, L2: 2, L3: 5 }[weightTier] ?? 1;
    if (weightTier === 'L0' && hygiene.posts30dCount === 0) dailyQuota = 1; // 破冰 Day 1 纯文字
    else dailyQuota = Math.max(1, Math.min(tierCap, sop.quotas?.[stage] ?? tierCap));
    if (role === 'official') dailyQuota = Math.min(dailyQuota, 4);
  }

  // 3. 合约式仓位安全健康度（100 分起扣，绿 75+ / 黄 40~74 / 红 <40）
  const deductions = [];
  let healthScore = 100;
  const deduct = (code, points, label, action) => {
    healthScore = Math.max(0, healthScore - points);
    deductions.push({ code, points, label, action });
  };
  if (isDead) {
    deduct('account_dead', 90, `账号处于 ${status} 异常态`, '核查平台通知，评估是否申诉或止损移出');
  }
  if (anomCodes.has('search_hidden')) {
    deduct('search_hidden', 45, '搜索不可见（Shadowban）', '先排查删除近 7 天可疑违规帖，改发纯绿帖静待搜索恢复');
  }
  if (anomCodes.has('suspected_throttle')) {
    deduct('suspected_throttle', 35, '近 3 帖疑似限流暴跌', '停止外链与激进题材，降低频次观察数据是否回暖');
  }
  if (anomCodes.has('cadence_burst')) {
    deduct('cadence_burst', 20, '断更后突击连发（脉冲风控）', '恢复稳定日更节奏，严禁单日集中堆素材');
  }
  const unlockFanLine = sop.linkUnlockFollowers || 2000;
  const isLowWeightForLink = stage === 'warming' || stage === 'growing' || (followers != null && followers < unlockFanLine);
  if (isLowWeightForLink && hygiene.externalLinkCount7d > 0) {
    deduct('early_external_link', 20, `低权/冷启期正文直挂外链（近 7 天 ${hygiene.externalLinkCount7d} 条）`, `达到 ${unlockFanLine} 粉前坚决不发正文外链，保护初始推荐权`);
  } else if (!isLowWeightForLink && hygiene.externalLinkRatio10 > (sop.maxExternalLinkRatio || 0.4)) {
    deduct('dense_external_link', 10, `成熟期正文外链过密（近 10 帖占比 ${Math.round(hygiene.externalLinkRatio10 * 100)}%）`, '把导流帖压到每 5 帖 1~2 条，优先改用爆帖评论区中转链');
  }
  if (below100Floor) {
    deduct('below_100_floor', 15, `近 7 天均播 ${hygiene.avgViews7d}（跌破 100 底线）`, '查官方通知与搜索可见性，连续一周无起色结合资产 ROI 决策');
  }
  if (hygiene.minGapMinutes7d != null && hygiene.minGapMinutes7d < 60) {
    deduct('tight_post_gap', 10, `同号相邻发帖间隔仅 ${hygiene.minGapMinutes7d} 分钟（< 1 小时）`, '同账号每条帖子间隔拉大到 ≥ 1 小时，且单窗口串行操作');
  }
  if (hygiene.tagStuffingPosts > 0 || hygiene.avgTagCount5 > 5) {
    deduct('tag_stuffing', 10, `近 5 帖含 #Tag 过多或关键词堆砌（均 ${hygiene.avgTagCount5} 个）`, '控制在 3~5 个、优先 5 字以上长尾词，避免多个 Tag 重复同一词根');
  }

  const healthZone = healthScore >= 75 ? 'green' : (healthScore >= 40 ? 'yellow' : 'red');
  const healthLabel = healthZone === 'green' ? '安全' : (healthZone === 'yellow' ? '黄牌预警' : '红牌濒危');

  // 4. 账号资产价值 × 救号/弃号 ROI 分流
  const totalDeep30 = (row30.reposts || 0) + (row30.replies || 0) + (row30.quotes || 0) + (row30.bookmarks || 0);
  let assetTier = 'low';
  if ((followers != null && followers >= 2000) || (hygiene.medianViews30d != null && hygiene.medianViews30d >= 1000) || totalDeep30 >= 100) {
    assetTier = 'high';
  } else if ((followers != null && followers >= 500) || (hygiene.medianViews30d != null && hygiene.medianViews30d >= 300) || totalDeep30 >= 20) {
    assetTier = 'mid';
  }
  const assetLabel = { high: '高资产', mid: '中资产', low: '低资产' }[assetTier];

  let rescueDecision = 'none';
  let rescueSummary = '';
  let rescueSteps = [];
  const suspectPosts = [];

  if (healthZone === 'red' || stage === 'recovering') {
    // 挑出近 7 天最值得人工核查删除的帖子（带外链 / Tag过多 / 近期低播前高危帖）
    for (const p of hygiene.posts7d) {
      const sig = postSignals(p.text);
      const tags = extractTags(p.text);
      const flags = [];
      if (sig.hasExternalLink) flags.push('正文含外链');
      if (tags.length > 5 || hasTagKeywordStuffing(tags)) flags.push(`#Tag 过多/堆砌(${tags.length})`);
      if (flags.length || suspectPosts.length < 2) {
        suspectPosts.push({
          postId: p.postId,
          createdAt: p.createdAt,
          text: String(p.text || '').slice(0, 56) || '（无正文）',
          impressions: p.impressions,
          url: p.url,
          flags,
        });
      }
      if (suspectPosts.length >= 3) break;
    }

    if (assetTier === 'low' && (below100Floor || isDead || (followers != null && followers < 1000))) {
      rescueDecision = 'consider_abandon';
      rescueSummary = `当前属「${assetLabel}」（${followers ?? '未知'}粉），救号周期 1~4 周的时间成本高于另起新号，建议降频观察或直接止损换号`;
      rescueSteps = [
        '核查后台是否有官方违规/永久封禁通知，确认是否已无挽回价值',
        '若备用号充足，停止把主力精力耗在此号上，优先把好素材投向高权重号或新起号',
        '如想保留观察，仅删掉疑似违规帖后每周轻发 1~2 条纯绿帖，不投入外链',
      ];
    } else {
      rescueDecision = 'rescue';
      rescueSummary = `当前属「${assetLabel}」，有留存价值！建议立即启动“补保证金救仓”流程，严禁继续发敏感/外链帖防止升级永封`;
      rescueSteps = [
        '第一步（止血）：核查下方近 7 天可疑帖，果断删除含违规词、直挂外链或易被举报的帖子（遵循先发新再删旧）',
        '第二步（纯绿养回）：暂停一切导流与擦边题材，降频至每日 0~1 条 100% 绿色合规内容 + 少量有观点真评论',
        '第三步（数据解锁）：不死卡静置天数，紧盯后续新帖浏览回暖且「搜索可见性」恢复正常后再逐步提频',
      ];
    }
  }

  // 5. 外链许可状态
  const linkAllowed = !isDead && healthZone !== 'red' && stage === 'scaling';
  const gapFollowers = followers == null ? null : Math.max(0, unlockFanLine - followers);
  const linkPolicy = {
    allowed: linkAllowed,
    label: linkAllowed
      ? `允许挂 Bio 干净中转链 + 爆帖评论区导流（控在 ≤ ${Math.round((sop.maxExternalLinkRatio || 0.4) * 100)}%）`
      : `暂禁外链（${gapFollowers != null && gapFollowers > 0 ? `距 ${unlockFanLine} 粉参考线还差 ${gapFollowers} 粉` : '请先过冷启/恢复健康度'}）`,
    unlockFollowers: unlockFanLine,
  };

  // 6. 内容质量 × 钩子反向诊断
  let contentDiagnosis = { code: 'normal', label: '内容与流量基本匹配', advice: '保持当前垂直方向，继续通过评论互动积累用户资产' };
  const refMedian = matrixMedianViews || 500;
  if (hygiene.posts30dCount < 3) {
    contentDiagnosis = { code: 'insufficient', label: '样本积累中', advice: '近 30 天帖子不足 3 条，先稳步发满 5 条建立自身中位基线' };
  } else if (hygiene.medianViews30d != null && hygiene.medianViews30d < Math.max(500, refMedian * 0.8) && ((bmPermille != null && bmPermille >= 10) || (deepShare != null && deepShare >= 35))) {
    contentDiagnosis = {
      code: 'high_bookmark_low_views',
      label: '内容有货 · 钩子/封面偏弱',
      advice: `藏‰ ${bmPermille ?? '–'}‰ / 深互动 ${deepShare ?? '–'}% 很亮眼，但中位浏览仅 ${hygiene.medianViews30d}。保留选题，重点改前两行强冲突钩子与封面！`,
    };
  } else if (hygiene.medianViews30d != null && hygiene.medianViews30d >= 1000 && (bmPermille == null || bmPermille < 2) && avgReplies30 < 1) {
    contentDiagnosis = {
      code: 'high_views_low_engagement',
      label: '钩子强 · 留存/评论偏弱',
      advice: `曝光不错（中位 ${hygiene.medianViews30d}），但收藏和评论偏低。建议发帖后 30 分钟内自补 1 条观点首评拉讨论，并增加信息密度。`,
    };
  }

  // 7. 近 24 小时爆帖承接 & 高风险止损提醒
  const cutoff24h = nowMs - 24 * 3600e3;
  const hotPosts24h = hygiene.sortedPosts
    .filter(p => {
      if (Date.parse(p.createdAt) < cutoff24h) return false;
      if (typeof p.impressions !== 'number' || !Number.isFinite(p.impressions)) return false;
      const mult = hygiene.medianViews30d && hygiene.medianViews30d > 0 ? p.impressions / hygiene.medianViews30d : 0;
      return p.impressions >= 10000 || (p.impressions >= 2000 && mult >= 5);
    })
    .slice(0, 3)
    .map(p => ({
      postId: p.postId,
      handle,
      displayName,
      createdAt: p.createdAt,
      impressions: p.impressions,
      url: p.url,
      text: String(p.text || '').slice(0, 60) || '（无正文）',
      tip: linkAllowed
        ? '爆帖窗口：可在评论区放干净中转链承接（热后删评防举报）；若涉敏感高风险，吃满 24h 后「先发新帖再删旧帖」止损'
        : '爆帖窗口（号偏新暂禁导流）：抓住评论区高频回复拉权重；若涉敏感高风险，吃满 24h 后「先发新帖再删旧帖」',
    }));

  // 8. 一句话今日要点 & 矩阵表极简 1 列合并胶囊（动作在前，理由在后）
  let dailyHint = '';
  if (stage === 'recovering') dailyHint = rescueDecision === 'consider_abandon' ? '先决定是否换号 · 低资产救号成本高于新号' : '删风险帖 + 发纯绿帖 · 恢复搜索可见性后再提频';
  else if (stage === 'warming') dailyHint = buildWarmingGuide(sop, warmingDay);
  else if (contentDiagnosis.code === 'high_bookmark_low_views') dailyHint = '改前两行强冲突钩子与封面 · 内容有货但曝光偏低';
  else if (deductions.length) dailyHint = deductions[0].action;
  else if (linkAllowed) dailyHint = `爆帖评论区挂中转链（≤ ${Math.round((sop.maxExternalLinkRatio || 0.4) * 100)}%） · 保持稳定放量`;
  else dailyHint = '停发正文外链，用 3~5 个长尾 Tag · 单号间隔 ≥ 1 小时';

  let pillText = `${weightTier} ${stage === 'scaling' ? '主力' : '成长'}`;
  if (healthZone === 'red') pillText = `红牌 ${healthScore}分`;
  else if (stage === 'warming') pillText = `养号D${warmingDay}`;
  else if (healthZone === 'yellow') pillText = `黄牌 ${healthScore}分`;

  const rescueAction = rescueDecision === 'consider_abandon'
    ? '止损换号'
    : (rescueDecision === 'rescue' ? '补保证金救仓' : '');
  const rescueGroupKey = rescueDecision !== 'none' ? `${rescueDecision}|${assetTier}` : '';

  return {
    handle,
    displayName,
    group: watchRow.group || row30.group || '',
    status,
    followers,
    role,
    roleLabel: ROLE_LABELS[role] || '',
    isBlueV,
    sopId: sop.id,
    sopName: sop.name,
    stage,
    stageLabel: STAGE_LABELS[stage] || stage,
    stageSource,
    stageReason,
    warmingStart: startYmd,
    warmingDay,
    warmingDaysTotal: sop.warmingDays || 5,
    warmingGuide: buildWarmingGuide(sop, warmingDay),
    weight: {
      tier: weightTier,
      label: WEIGHT_LABELS[weightTier],
      score: weightScore,
      breakdown: { viewsScore, followerScore, deepScore, visScore },
    },
    health: {
      score: healthScore,
      zone: healthZone,
      label: healthLabel,
      blueVNote: isBlueV ? '已开蓝 V：常规风控容错略高，但绝非底线护身符' : '',
      deductions,
    },
    asset: {
      tier: assetTier,
      label: assetLabel,
      totalDeep30,
      rescueDecision,
      rescueGroupKey,
      rescueAction,
      rescueSummary,
      rescueSteps,
      suspectPosts,
    },
    linkPolicy,
    contentDiagnosis,
    hygiene: {
      posts7dCount: hygiene.posts7dCount,
      posts30dCount: hygiene.posts30dCount,
      avgViews7d: hygiene.avgViews7d,
      medianViews30d: hygiene.medianViews30d,
      externalLinkCount7d: hygiene.externalLinkCount7d,
      externalLinkRatio10: hygiene.externalLinkRatio10,
      avgTagCount5: hygiene.avgTagCount5,
      tagStuffingPosts: hygiene.tagStuffingPosts,
      shortBroadTags5: hygiene.shortBroadTags5,
      minGapMinutes7d: hygiene.minGapMinutes7d,
    },
    hotPosts24h,
    dailyQuota,
    dailyHint,
    pill: {
      zone: healthZone,
      text: pillText,
    },
  };
}

function buildBaselineSnapshot(diag, row7 = {}) {
  return {
    followers: diag.followers,
    medianViews7d: diag.hygiene.avgViews7d ?? diag.hygiene.medianViews30d ?? null,
    medianViews30d: diag.hygiene.medianViews30d ?? null,
    bookmarkPermille: row7.bookmarkPermille ?? null,
    healthScore: diag.health.score,
    searchVisible: diag.health.deductions.some(d => d.code === 'search_hidden') ? 0 : 1,
    status: diag.status,
    stage: diag.stage,
  };
}

// 线路 2：自动从公开数据捕获显著行为突变（近 3 天 vs 前 7 天），7 天内同号同类去重
export function detectAndRecordAutoShifts(db, diagMap, posts30d, row7Map, now = new Date()) {
  const nowMs = now.getTime();
  const cutoff3d = nowMs - 3 * 86400e3;
  const cutoff10d = nowMs - 10 * 86400e3;
  const cutoffDedup = new Date(nowMs - 7 * 86400e3).toISOString();
  const today = shanghaiDate(now);
  const inserted = [];
  const postsByHandle = new Map();
  for (const p of posts30d) {
    if (p.list !== 'matrix' || !p.createdAt) continue;
    const arr = postsByHandle.get(p.handle) || [];
    arr.push(p);
    postsByHandle.set(p.handle, arr);
  }

  transaction(db, () => {
    const recentAutoRows = db.prepare(`
      SELECT handle, change_summary FROM ops_experiments
      WHERE source = 'auto' AND created_at >= ?
    `).all(cutoffDedup);
    const dedupSet = new Set(recentAutoRows.map(r => `${String(r.handle).toLowerCase()}|${r.change_summary.split('：')[0]}`));

    const insertStmt = db.prepare(`
      INSERT INTO ops_experiments (created_at, day, handle, sop_id, kind, source, change_summary, baseline_json, verdict, verdict_note, resolved_at)
      VALUES (?, ?, ?, ?, 'auto_shift', 'auto', ?, ?, 'watching', '', '')
    `);

    for (const [handle, diag] of diagMap) {
      const list = postsByHandle.get(handle) || [];
      const recent3 = list.filter(p => Date.parse(p.createdAt) >= cutoff3d);
      const prev7 = list.filter(p => {
        const ms = Date.parse(p.createdAt);
        return ms >= cutoff10d && ms < cutoff3d;
      });
      if (!recent3.length && !prev7.length) continue;

      const rate3 = recent3.length / 3;
      const ratePrev7 = prev7.length / 7;
      const shifts = [];

      if (prev7.length >= 2 && rate3 >= 2 && rate3 >= ratePrev7 * 2) {
        shifts.push({ tag: '发帖频次突增', summary: `发帖频次突增：由日均 ${ratePrev7.toFixed(1)} 帖升至 ${rate3.toFixed(1)} 帖` });
      } else if (prev7.length >= 5 && recent3.length === 0) {
        shifts.push({ tag: '突然断更', summary: `突然断更：前 7 天发 ${prev7.length} 帖，近 3 天 0 帖` });
      }

      const prevLinks = prev7.filter(p => postSignals(p.text).hasExternalLink).length;
      const recentLinks = recent3.filter(p => postSignals(p.text).hasExternalLink).length;
      if (prev7.length >= 2 && prevLinks === 0 && recentLinks > 0) {
        shifts.push({ tag: '首次正文挂链', summary: `首次正文挂链：前 7 天 0 外链，近 3 天出现 ${recentLinks} 条正文外链` });
      }

      if (prev7.length >= 2 && recent3.length >= 2) {
        const avgTagPrev = prev7.reduce((s, p) => s + extractTags(p.text).length, 0) / prev7.length;
        const avgTagRecent = recent3.reduce((s, p) => s + extractTags(p.text).length, 0) / recent3.length;
        if (avgTagRecent > 4 && avgTagRecent - avgTagPrev >= 2) {
          shifts.push({ tag: 'Tag密度突增', summary: `Tag密度突增：由均 ${avgTagPrev.toFixed(1)} 个升至 ${avgTagRecent.toFixed(1)} 个` });
        }
      }

      for (const shift of shifts) {
        const key = `${handle.toLowerCase()}|${shift.tag}`;
        if (dedupSet.has(key)) continue;
        dedupSet.add(key);
        const baseline = buildBaselineSnapshot(diag, row7Map.get(handle) || {});
        const prevViews = prev7.map(p => p.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
        if (prevViews.length) baseline.medianViews7d = Math.round(median(prevViews));
        insertStmt.run(now.toISOString(), today, handle, diag.sopId || '', shift.summary, JSON.stringify(baseline));
        inserted.push({ handle, summary: shift.summary });
      }
    }
  });
  return inserted;
}

export function evaluateExperiments(db, diagMap, posts30d, now = new Date()) {
  const rows = db.prepare(`
    SELECT * FROM ops_experiments
    ORDER BY created_at DESC, id DESC
    LIMIT 60
  `).all();
  const nowMs = now.getTime();
  const postsByHandle = new Map();
  for (const p of posts30d) {
    if (!p.createdAt) continue;
    const arr = postsByHandle.get(p.handle) || [];
    arr.push(p);
    postsByHandle.set(p.handle, arr);
  }

  return rows.map(row => {
    let baseline = null;
    try { baseline = row.baseline_json ? JSON.parse(row.baseline_json) : null; } catch { baseline = null; }
    const diag = diagMap.get(row.handle) || null;
    const createdMs = Date.parse(row.created_at || '');
    const hoursElapsed = Number.isFinite(createdMs) ? Math.max(0, (nowMs - createdMs) / 3600e3) : 0;
    const daysElapsed = Math.floor(hoursElapsed / 24);

    // 计算变更之后发出的帖子表现
    const afterPosts = (postsByHandle.get(row.handle) || []).filter(p => Number.isFinite(createdMs) && Date.parse(p.createdAt) >= createdMs);
    const afterViews = afterPosts.map(p => p.impressions).filter(v => typeof v === 'number' && Number.isFinite(v));
    const afterMedianViews = afterViews.length ? Math.round(median(afterViews)) : null;
    const afterImpSum = afterViews.reduce((a, b) => a + b, 0);
    const afterBmSum = afterPosts.reduce((a, p) => a + (Number(p.bookmarks) || 0), 0);
    const afterBmPermille = afterImpSum > 0 ? bookmarkPermille(afterImpSum, afterBmSum) : null;

    const current = diag ? {
      followers: diag.followers,
      medianViews: afterMedianViews ?? diag.hygiene.avgViews7d ?? diag.hygiene.medianViews30d,
      bookmarkPermille: afterBmPermille,
      healthScore: diag.health.score,
      healthZone: diag.health.zone,
      status: diag.status,
      searchVisible: diag.health.deductions.some(d => d.code === 'search_hidden') ? 0 : 1,
      afterPostsCount: afterPosts.length,
    } : null;

    let autoSignal = 'watching';
    let autoSignalText = daysElapsed < 3 ? `观察中（已过 ${daysElapsed} 天，待满 3~7 天样本）` : `观察中（已过 ${daysElapsed} 天，波动在正常区间）`;

    if (baseline && current) {
      const newlyDead = !['suspended', 'dead', 'not_found'].includes(baseline.status) && ['suspended', 'dead', 'not_found'].includes(current.status);
      const newlyHidden = baseline.searchVisible !== 0 && current.searchVisible === 0;
      const baseViews = baseline.medianViews7d ?? baseline.medianViews30d;
      const curViews = current.medianViews;
      const viewsRatio = baseViews && baseViews >= 100 && curViews != null ? curViews / baseViews : null;

      if ((newlyDead || newlyHidden) && hoursElapsed <= 96) {
        autoSignal = 'suspected_pitfall';
        autoSignalText = `疑似死路：变更后 ${Math.max(1, Math.round(hoursElapsed))} 小时内突发${newlyDead ? '封禁/停用' : '搜索不可见'}，建议收入避坑录`;
      } else if (viewsRatio != null && viewsRatio <= 0.3 && afterPosts.length >= 2) {
        autoSignal = 'suspected_pitfall';
        autoSignalText = `疑似踩坑：变更后中位浏览由 ${baseViews} 跌至 ${curViews}（下跌 ${Math.round((1 - viewsRatio) * 100)}%）`;
      } else if (daysElapsed >= 7 && current.healthZone === 'green' && (
        (viewsRatio != null && viewsRatio >= 1.5 && afterPosts.length >= 3) ||
        (baseline.bookmarkPermille != null && baseline.bookmarkPermille > 0 && current.bookmarkPermille != null && current.bookmarkPermille >= baseline.bookmarkPermille * 1.5)
      )) {
        autoSignal = 'suspected_effective';
        autoSignalText = `疑似正向有效因子：满 ${daysElapsed} 天保持绿牌，中位浏览 ${baseViews ?? '–'} → ${curViews ?? '–'}`;
      }
    }

    return {
      id: row.id,
      createdAt: row.created_at,
      day: row.day,
      handle: row.handle,
      displayName: diag?.displayName || (row.handle === '_global' ? '全局经验' : `@${row.handle}`),
      sopId: row.sop_id || '',
      kind: row.kind,
      source: row.source || 'manual',
      changeSummary: row.change_summary,
      baseline,
      current,
      daysElapsed,
      verdict: row.verdict || 'watching',
      verdictNote: row.verdict_note || '',
      resolvedAt: row.resolved_at || '',
      autoSignal,
      autoSignalText,
    };
  });
}

export function buildSopComparison(templates = [], diagList = [], row7Map = new Map(), row30Map = new Map()) {
  const bySop = new Map();
  for (const t of templates) {
    bySop.set(t.id, {
      sopId: t.id,
      sopName: t.name,
      builtin: t.builtin,
      warmingDays: t.warmingDays,
      variableNote: t.variableNote,
      accounts: [],
    });
  }
  for (const diag of diagList) {
    const id = diag.sopId || 'fast_5d';
    if (!bySop.has(id)) {
      bySop.set(id, { sopId: id, sopName: diag.sopName || id, builtin: false, warmingDays: 5, variableNote: '', accounts: [] });
    }
    bySop.get(id).accounts.push(diag);
  }

  return [...bySop.values()].map(group => {
    const accs = group.accounts;
    const count = accs.length;
    const avgHealth = count ? Math.round(accs.reduce((s, a) => s + a.health.score, 0) / count) : null;
    const redCount = accs.filter(a => a.health.zone === 'red').length;
    const medians = accs.map(a => a.hygiene.medianViews30d).filter(v => v != null);
    const groupMedianViews = medians.length ? Math.round(median(medians)) : null;
    const bms = accs.map(a => row30Map.get(a.handle)?.bookmarkPermille).filter(v => typeof v === 'number' && Number.isFinite(v));
    const avgBmPermille = bms.length ? Math.round((bms.reduce((s, v) => s + v, 0) / bms.length) * 100) / 100 : null;
    const deeps = accs.map(a => row30Map.get(a.handle)?.deepShare).filter(v => typeof v === 'number' && Number.isFinite(v));
    const avgDeepShare = deeps.length ? Math.round((deeps.reduce((s, v) => s + v, 0) / deeps.length) * 10) / 10 : null;
    const growth7dList = accs.map(a => row7Map.get(a.handle)?.growth).filter(v => typeof v === 'number' && Number.isFinite(v));
    const totalGrowth7d = growth7dList.length ? growth7dList.reduce((s, v) => s + v, 0) : null;
    return {
      sopId: group.sopId,
      sopName: group.sopName,
      builtin: group.builtin,
      warmingDays: group.warmingDays,
      variableNote: group.variableNote,
      accountCount: count,
      accounts: accs.map(a => ({ handle: a.handle, displayName: a.displayName, healthScore: a.health.score, healthZone: a.health.zone })),
      avgHealth,
      redCount,
      medianViews30d: groupMedianViews,
      avgBmPermille,
      avgDeepShare,
      totalGrowth7d,
    };
  }).sort((a, b) => (b.accountCount - a.accountCount) || ((b.medianViews30d || 0) - (a.medianViews30d || 0)));
}

export function loadTodayCheckins(db, today) {
  const rows = db.prepare(`SELECT handle, task_type, slot_key, done_at, note FROM ops_checkins WHERE day = ?`).all(today);
  const map = {};
  for (const r of rows) {
    map[`${r.handle}|${r.task_type}|${r.slot_key}`] = { doneAt: r.done_at, note: r.note || '' };
  }
  return map;
}

function computeMatrixDiagnostics(db, dataDir, { now = new Date(), posts = null, bundle = null } = {}) {
  const templates = readSopTemplates(dataDir);
  const allPosts = posts || loadPosts(db, now, { days: 30, includeTeam: false });
  const matBundle = bundle || loadMatrixBundle(db, now, allPosts);
  const v7 = matBundle['7d'];
  const v30 = matBundle['30d'];
  const watchRows = db.prepare(`
    SELECT * FROM watchlist
    WHERE list = 'matrix' AND enabled = 1 AND IFNULL(status, '') NOT IN ('removed', 'paused', 'archived')
    ORDER BY handle
  `).all();

  const row7Map = new Map((v7.rows || []).filter(r => r.list === 'matrix').map(r => [r.identity, r]));
  const row30Map = new Map((v30.rows || []).filter(r => r.list === 'matrix').map(r => [r.identity, r]));
  const postsByHandle = new Map();
  const allValidViews = [];
  for (const p of allPosts) {
    if (p.list !== 'matrix') continue;
    const arr = postsByHandle.get(p.handle) || [];
    arr.push(p);
    postsByHandle.set(p.handle, arr);
    if (typeof p.impressions === 'number' && Number.isFinite(p.impressions)) allValidViews.push(p.impressions);
  }
  const matrixMedianViews = allValidViews.length ? Math.round(median(allValidViews)) : null;

  const diagList = [];
  const diagMap = new Map();
  const opsMap = {};
  for (const w of watchRows) {
    const diag = diagnoseAccount({
      watchRow: w,
      row30: row30Map.get(w.handle) || { identity: w.handle },
      row7: row7Map.get(w.handle) || { identity: w.handle },
      posts30d: postsByHandle.get(w.handle) || [],
      templates,
      matrixMedianViews,
      now,
    });
    diagList.push(diag);
    diagMap.set(w.handle, diag);
    opsMap[w.handle] = diag;
  }
  return { templates, posts: allPosts, bundle: matBundle, v7, v30, row7Map, row30Map, diagList, diagMap, opsMap };
}

export function buildOpsWorkbench(db, dataDir, { now = new Date(), seed = '', autoDetectShifts = true } = {}) {
  const today = shanghaiDate(now);
  const { templates, posts, v30, row7Map, row30Map, diagList, diagMap } = computeMatrixDiagnostics(db, dataDir, { now });
  const accountAnalytics = loadAccountAnalytics(db, now, posts);

  // 自动行为突变双线抓拍
  if (autoDetectShifts) {
    try { detectAndRecordAutoShifts(db, diagMap, posts, row7Map, now); } catch { /* 只读环境或并发异常时不阻断展示 */ }
  }

  const checkins = loadTodayCheckins(db, today);
  const experiments = evaluateExperiments(db, diagMap, posts, now);
  const sopComparison = buildSopComparison(templates, diagList, row7Map, row30Map);

  const nowTimeSh = shanghaiTimeHM(now);
  const nowMinutesSh = hmToMinutes(nowTimeSh);

  // 读取当日一次性救号/换号决策状态（通过 ops_checkins.note 持久化，零 schema 变更）
  const rescueDecisionByHandle = new Map();
  for (const d of diagList) {
    const info = checkins[`${d.handle}|rescue|daily`] || null;
    if (!info) continue;
    const tag = info.note === 'abandon' ? 'abandon' : (info.note === 'rescue' ? 'rescue' : 'done');
    rescueDecisionByHandle.set(d.handle, tag);
  }

  // 分权重错峰排期（只排今日 1 天供作战台勾选，同时附带 7 天撞车体检）
  const quotaByHandle = new Map();
  const metaByHandle = new Map();
  for (const d of diagList) {
    const decided = rescueDecisionByHandle.get(d.handle) || '';
    // 已决定「止损换号」的账号，当天发帖任务自动移除
    const baseQ = d.stage === 'warming' ? (d.dailyQuota > 0 ? 1 : 0) : d.dailyQuota;
    const q = decided === 'abandon' ? 0 : baseQ;
    quotaByHandle.set(d.handle, q);
    const needsDecision = (d.health.zone === 'red' || d.stage === 'recovering') && !decided;
    metaByHandle.set(d.handle, {
      stage: d.stage,
      stageLabel: d.stageLabel,
      weightTier: d.weight.tier,
      healthScore: d.health.score,
      healthZone: d.health.zone,
      sopName: d.sopName,
      dailyHint: d.dailyHint,
      linkAllowed: d.linkPolicy.allowed,
      rescueDecision: d.asset.rescueDecision,
      rescueDecisionStatus: decided,
      pendingDecision: needsDecision ? d.asset.rescueDecision : '',
    });
  }

  const schedule = planMatrixSchedule({
    rows: (v30.rows || []).filter(r => r.list === 'matrix'),
    posts,
    accountAnalytics,
    matrixHeatmap: v30.timeAnalysis?.matrix?.all?.hours24 || null,
    now,
    options: {
      days: 1,
      minGapMinutes: 45,
      collisionMinutes: 30,
      quotaByHandle,
      metaByHandle,
      seed: seed || `${today}:ops-workbench`,
    },
  });

  const rawTodaySlots = (schedule.postingPlan?.[0]?.slots || []).map(slot => {
    const slotKey = `post:${slot.postIndex}`;
    const doneInfo = checkins[`${slot.handle}|post|${slotKey}`] || null;
    const done = Boolean(doneInfo);
    const slotMin = hmToMinutes(slot.recommendedTime);
    const isOverdue = !done && slotMin != null && nowMinutesSh != null && slotMin < nowMinutesSh;
    const minutesUntil = (!done && slotMin != null && nowMinutesSh != null && slotMin >= nowMinutesSh)
      ? (slotMin - nowMinutesSh)
      : null;
    return {
      ...slot,
      slotKey,
      done,
      doneAt: doneInfo?.doneAt || '',
      doneNote: doneInfo?.note || '',
      isOverdue,
      isNext: false,
      minutesUntil,
    };
  }).sort((a, b) => (hmToMinutes(a.recommendedTime) ?? 9999) - (hmToMinutes(b.recommendedTime) ?? 9999));

  let nextTask = null;
  for (const slot of rawTodaySlots) {
    if (!slot.done && !slot.isOverdue) {
      slot.isNext = true;
      nextTask = {
        handle: slot.handle,
        displayName: slot.displayName,
        recommendedTime: slot.recommendedTime,
        slotKey: slot.slotKey,
        minutesUntil: slot.minutesUntil,
        postIndex: slot.postIndex,
        accountQuota: slot.accountQuota || 1,
      };
      break;
    }
  }
  const todaySlots = rawTodaySlots;

  const rescueQueue = diagList
    .filter(d => d.health.zone === 'red' || d.stage === 'recovering')
    .sort((a, b) => a.health.score - b.health.score)
    .map(d => {
      const doneInfo = checkins[`${d.handle}|rescue|daily`] || null;
      const decisionStatus = rescueDecisionByHandle.get(d.handle) || '';
      return {
        ...d,
        slotKey: 'daily',
        done: Boolean(doneInfo),
        doneAt: doneInfo?.doneAt || '',
        decisionStatus,
      };
    });

  // 按「决策类型 + 资产档位」合并同类账号（不含具体粉丝数，避免 3 粉和 7 粉拆成两张卡）
  const rescueGroupMap = new Map();
  for (const item of rescueQueue) {
    const key = item.asset.rescueGroupKey || `${item.asset.rescueDecision}|${item.asset.tier}`;
    const list = rescueGroupMap.get(key) || [];
    list.push(item);
    rescueGroupMap.set(key, list);
  }
  const rescueGroups = [...rescueGroupMap.entries()].map(([key, items]) => {
    const first = items[0];
    const decision = first.asset.rescueDecision;
    const isAbandon = decision === 'consider_abandon';
    const validFans = items.map(i => i.followers).filter(v => typeof v === 'number' && Number.isFinite(v));
    let followersRange = '';
    if (validFans.length) {
      const minF = Math.min(...validFans);
      const maxF = Math.max(...validFans);
      followersRange = minF === maxF ? `${minF} 粉` : `${minF}～${maxF} 粉`;
    }
    const allDecided = items.every(i => Boolean(i.decisionStatus));
    const statuses = new Set(items.map(i => i.decisionStatus).filter(Boolean));
    const unifiedDecision = allDecided && statuses.size === 1 ? [...statuses][0] : (allDecided ? 'mixed' : '');
    const fanPart = followersRange ? `（${followersRange}）` : '';
    const actionText = isAbandon ? '建议止损换号' : '建议补保证金救仓';
    const reasonText = isAbandon
      ? `${first.asset.label}${fanPart}，救号周期 1～4 周，成本高于另起新号`
      : `${first.asset.label}${fanPart}，有留存价值，严禁继续发敏感或外链帖`;
    return {
      key,
      decision,
      assetTier: first.asset.tier,
      assetLabel: first.asset.label,
      followersRange,
      actionText,
      reasonText,
      allDecided,
      unifiedDecision,
      pendingCount: items.filter(i => !i.decisionStatus).length,
      stageReason: first.stageReason,
      rescueSteps: first.asset.rescueSteps || [],
      items,
    };
  });

  const warmingQueue = diagList
    .filter(d => d.stage === 'warming')
    .sort((a, b) => a.warmingDay - b.warmingDay)
    .map(d => {
      const doneInfo = checkins[`${d.handle}|warming|daily`] || null;
      return {
        ...d,
        slotKey: 'daily',
        done: Boolean(doneInfo),
        doneAt: doneInfo?.doneAt || '',
      };
    });

  const hotAlerts = diagList.flatMap(d => d.hotPosts24h).sort((a, b) => (b.impressions || 0) - (a.impressions || 0));

  const postDoneCount = todaySlots.filter(s => s.done).length;
  const warmingDoneCount = warmingQueue.filter(w => w.done).length;
  const rescueDoneCount = rescueQueue.filter(r => r.done).length;
  const overdueCount = todaySlots.filter(s => s.isOverdue).length;
  const pendingDecisionCount = rescueQueue.filter(r => !r.decisionStatus).length;
  const totalTasks = todaySlots.length + warmingQueue.length + rescueQueue.length;
  const totalDone = postDoneCount + warmingDoneCount + rescueDoneCount;

  const opsMap = {};
  for (const d of diagList) opsMap[d.handle] = d;

  return {
    today,
    nowTimeSh,
    generatedAt: now.toISOString(),
    readOnlyAdvisory: true,
    disclaimer: '所有阶段、权重与健康度均为基于公开实采数据的规则参考值，非 X 官方算法，支持随时人工校准。',
    counts: {
      totalAccounts: diagList.length,
      redCount: rescueQueue.length,
      rescueDone: rescueDoneCount,
      pendingDecisionCount,
      yellowCount: diagList.filter(d => d.health.zone === 'yellow').length,
      greenCount: diagList.filter(d => d.health.zone === 'green').length,
      postTotal: todaySlots.length,
      postDone: postDoneCount,
      overdueCount,
      warmingTotal: warmingQueue.length,
      warmingDone: warmingDoneCount,
      hotAlertCount: hotAlerts.length,
      totalTasks,
      totalDone,
      suspectedPitfallCount: experiments.filter(e => e.verdict === 'watching' && e.autoSignal === 'suspected_pitfall').length,
    },
    nextTask,
    briefing: readBriefing(dataDir),
    rescueQueue,
    rescueGroups,
    hotAlerts,
    todaySlots,
    collisionAudit: schedule.collisionAudit,
    warmingQueue,
    templates,
    sopComparison,
    experiments,
    opsMap,
  };
}

// 供 /api/status 挂载的轻量摘要 Map（不触发自动写库，纯读）
export function buildOpsMapForOverview(db, dataDir, { now = new Date(), posts = null, bundle = null } = {}) {
  const { opsMap, templates } = computeMatrixDiagnostics(db, dataDir, { now, posts, bundle });
  return { opsMap, templates };
}

export function renderPlaybookMarkdown(workbench) {
  const wb = workbench || {};
  const today = wb.today || shanghaiDate(new Date());
  const lines = [
    `# X 个人矩阵 · SOP 策略对照与实战避坑手册`,
    ``,
    `- **生成日期**：${today}`,
    `- **在管矩阵号**：${wb.counts?.totalAccounts ?? 0} 个（🟢 安全 ${wb.counts?.greenCount ?? 0} / 🟡 黄牌 ${wb.counts?.yellowCount ?? 0} / 🔴 红牌 ${wb.counts?.redCount ?? 0}）`,
    `- **说明**：以下结论由本地公开实采数据与人工实验记录汇总生成，仅供矩阵迭代复盘参考。`,
    ``,
    `---`,
    ``,
    `## 一、各套 SOP 策略分组实测对照`,
    ``,
    `| SOP 策略名称 | 账号数 | 平均健康度 | 红牌数 | 近30天中位浏览 | 平均藏‰ | 深互动占比 | 近7天净涨粉 | 测试变量说明 |`,
    `| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |`,
  ];

  for (const s of wb.sopComparison || []) {
    const g7 = s.totalGrowth7d == null ? '–' : `${s.totalGrowth7d > 0 ? '+' : ''}${s.totalGrowth7d}`;
    lines.push(
      `| ${s.sopName.replace(/\|/g, '｜')} | ${s.accountCount} | ${s.avgHealth == null ? '–' : `${s.avgHealth}分`} | ${s.redCount} | ${s.medianViews30d == null ? '–' : s.medianViews30d.toLocaleString('zh-CN')} | ${s.avgBmPermille == null ? '–' : `${s.avgBmPermille}‰`} | ${s.avgDeepShare == null ? '–' : `${s.avgDeepShare}%`} | ${g7} | ${(s.variableNote || '–').replace(/\|/g, '｜')} |`
    );
  }

  const exps = wb.experiments || [];
  const pitfalls = exps.filter(e => e.verdict === 'pitfall');
  const effective = exps.filter(e => e.verdict === 'effective');
  const watching = exps.filter(e => e.verdict === 'watching');

  lines.push('', '---', '', '## 二、血泪避坑录（已确认死路 / 高危动作）', '');
  if (!pitfalls.length) {
    lines.push('_暂未标记确认的踩坑记录。遇到改参数后封号/限流时，可在「运营 → SOP 实验室」一键收入避坑录。_');
  } else {
    for (const item of pitfalls) {
      const bV = item.baseline?.medianViews7d ?? item.baseline?.medianViews30d ?? '–';
      const cV = item.current?.medianViews ?? '–';
      lines.push(`- **[${item.day}] ${item.displayName}**（${item.source === 'auto' ? '系统自动捕获' : '人工记录'}）：**${item.changeSummary}**`);
      lines.push(`  - 前后对照：中位浏览 \`${bV} → ${cV}\` · 健康度 \`${item.baseline?.healthScore ?? '–'} → ${item.current?.healthScore ?? '–'}\``);
      if (item.verdictNote) lines.push(`  - 复盘铁律：${item.verdictNote}`);
    }
  }

  lines.push('', '---', '', '## 三、已验证有效正向因子', '');
  if (!effective.length) {
    lines.push('_暂未标记确认的有效因子。观察满 7 天且数据明显上扬的实验可一键确认沉淀。_');
  } else {
    for (const item of effective) {
      const bV = item.baseline?.medianViews7d ?? item.baseline?.medianViews30d ?? '–';
      const cV = item.current?.medianViews ?? '–';
      lines.push(`- **[${item.day}] ${item.displayName}**：**${item.changeSummary}**`);
      lines.push(`  - 前后对照：中位浏览 \`${bV} → ${cV}\` · 藏‰ \`${item.baseline?.bookmarkPermille ?? '–'}‰ → ${item.current?.bookmarkPermille ?? '–'}‰\``);
      if (item.verdictNote) lines.push(`  - 复盘结论：${item.verdictNote}`);
    }
  }

  lines.push('', '---', '', '## 四、正在观察中的控制变量实验', '');
  if (!watching.length) {
    lines.push('_当前无观察中的实验。_');
  } else {
    for (const item of watching.slice(0, 20)) {
      const badge = item.autoSignal === 'suspected_pitfall' ? '⚠️ 疑似踩坑' : (item.autoSignal === 'suspected_effective' ? '🚀 疑似有效' : '⏳ 观察中');
      lines.push(`- **[${item.day}] ${item.displayName}** ${badge}（已过 ${item.daysElapsed} 天）：${item.changeSummary} — ${item.autoSignalText}`);
    }
  }

  lines.push('', '---', '', '## 五、当前内置与自定义 SOP 执行步骤参考', '');
  for (const t of wb.templates || []) {
    lines.push(`### ${t.name}（养号 ${t.warmingDays} 天 · 解锁外链 ${t.linkUnlockFollowers} 粉）`);
    if (t.variableNote) lines.push(`> ${t.variableNote}`);
    for (const step of t.steps || []) lines.push(`- ${step}`);
    lines.push('');
  }

  return `${lines.join('\n').trim()}\n`;
}

// === 本地写操作（严格仅操作本地 SQLite，不接触任何外部平台） ===

export function toggleCheckin(db, { day, handle, taskType, slotKey, done = true, note = '' } = {}) {
  const cleanDay = String(day || shanghaiDate(new Date())).trim();
  const cleanHandle = String(handle || '').trim();
  const cleanType = String(taskType || '').trim();
  const cleanSlot = String(slotKey || 'daily').trim();
  if (!cleanHandle || !['post', 'warming', 'rescue', 'review'].includes(cleanType)) {
    throw new Error('打卡参数无效');
  }
  const nowIso = new Date().toISOString();
  if (done) {
    db.prepare(`
      INSERT INTO ops_checkins (day, handle, task_type, slot_key, done_at, note)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, handle, task_type, slot_key) DO UPDATE SET done_at=excluded.done_at, note=excluded.note
    `).run(cleanDay, cleanHandle, cleanType, cleanSlot, nowIso, String(note || '').trim().slice(0, 140));
  } else {
    db.prepare(`DELETE FROM ops_checkins WHERE day = ? AND handle = ? AND task_type = ? AND slot_key = ?`)
      .run(cleanDay, cleanHandle, cleanType, cleanSlot);
  }
  return { ok: true, day: cleanDay, handle: cleanHandle, taskType: cleanType, slotKey: cleanSlot, done: Boolean(done) };
}

export function applyRescueDecision(db, { day, handles = [], decision = '' } = {}) {
  const cleanDay = String(day || shanghaiDate(new Date())).trim();
  const cleanList = [...new Set((Array.isArray(handles) ? handles : [handles]).map(h => String(h || '').trim()).filter(Boolean))];
  const cleanDecision = String(decision || '').trim();
  if (!cleanList.length || !['abandon', 'rescue', 'clear'].includes(cleanDecision)) {
    throw new Error('决策参数无效');
  }
  transaction(db, () => {
    for (const handle of cleanList) {
      if (cleanDecision === 'clear') {
        toggleCheckin(db, { day: cleanDay, handle, taskType: 'rescue', slotKey: 'daily', done: false });
      } else {
        toggleCheckin(db, { day: cleanDay, handle, taskType: 'rescue', slotKey: 'daily', done: true, note: cleanDecision });
      }
    }
  });
  return { ok: true, day: cleanDay, handles: cleanList, decision: cleanDecision };
}

export function batchCheckin(db, { day, items = [], done = true, note = '' } = {}) {
  const cleanDay = String(day || shanghaiDate(new Date())).trim();
  const list = Array.isArray(items) ? items : [];
  if (!list.length) throw new Error('批量打卡清单为空');
  transaction(db, () => {
    for (const item of list) {
      toggleCheckin(db, {
        day: cleanDay,
        handle: item.handle,
        taskType: item.taskType || 'post',
        slotKey: item.slotKey || 'daily',
        done,
        note: item.note ?? note,
      });
    }
  });
  return { ok: true, day: cleanDay, count: list.length, done: Boolean(done) };
}

export function updateAccountOpsMeta(db, dataDir, handle, patch = {}, { now = new Date() } = {}) {
  const row = db.prepare(`SELECT * FROM watchlist WHERE handle = ? COLLATE NOCASE`).get(String(handle || '').trim());
  if (!row || row.list !== 'matrix' || row.status === 'removed') {
    throw new Error('个人矩阵名单里找不到这个账号');
  }
  const templates = readSopTemplates(dataDir);
  const validSopIds = new Set(['', ...templates.map(t => t.id)]);

  const nextSop = patch.sopId !== undefined ? String(patch.sopId || '').trim() : (row.sop_id || '');
  if (!validSopIds.has(nextSop)) throw new Error('指定的 SOP 策略不存在');

  const nextStage = patch.stageOverride !== undefined ? String(patch.stageOverride || '').trim() : (row.stage_override || '');
  if (!VALID_STAGES.has(nextStage)) throw new Error('无效的阶段覆盖值');

  const nextRole = patch.accountRole !== undefined ? String(patch.accountRole || '').trim() : (row.account_role || '');
  if (!VALID_ROLES.has(nextRole)) throw new Error('无效的矩阵角色');

  const nextStart = patch.warmingStart !== undefined ? String(patch.warmingStart || '').trim() : (row.warming_start || '');
  if (nextStart && !/^\d{4}-\d{2}-\d{2}$/.test(nextStart)) throw new Error('养号起算日期格式应为 YYYY-MM-DD');

  const nextBlueV = patch.isBlueV !== undefined ? (patch.isBlueV === true || patch.isBlueV === 1 || patch.isBlueV === '1' ? 1 : 0) : (Number(row.is_blue_v) === 1 ? 1 : 0);

  // 变更前先抓拍基线，如果切换了 SOP 或角色，自动留痕一条变量实验
  const sopChanged = nextSop !== (row.sop_id || '');
  const roleChanged = nextRole !== (row.account_role || '');
  let autoLoggedExp = null;

  let baseline = null;
  if (sopChanged || roleChanged) {
    const { opsMap } = buildOpsMapForOverview(db, dataDir, { now });
    const prevDiag = opsMap[row.handle];
    if (prevDiag) baseline = buildBaselineSnapshot(prevDiag);
  }

  const nowIso = now.toISOString();
  const today = shanghaiDate(now);
  transaction(db, () => {
    db.prepare(`
      UPDATE watchlist
      SET sop_id = ?, stage_override = ?, warming_start = ?, account_role = ?, is_blue_v = ?, updated_at = ?, updated_by = 'ops'
      WHERE handle = ?
    `).run(nextSop, nextStage, nextStart, nextRole, nextBlueV, nowIso, row.handle);

    if (sopChanged || roleChanged) {
      const sopNameById = new Map(templates.map(t => [t.id, t.name]));
      const parts = [];
      if (sopChanged) {
        parts.push(`切换 SOP：${sopNameById.get(row.sop_id) || '默认'} → ${sopNameById.get(nextSop) || '默认'}`);
      }
      if (roleChanged) {
        parts.push(`调整角色：${ROLE_LABELS[row.account_role] || '未设'} → ${ROLE_LABELS[nextRole] || '未设'}`);
      }
      const summary = parts.join('；');
      const res = db.prepare(`
        INSERT INTO ops_experiments (created_at, day, handle, sop_id, kind, source, change_summary, baseline_json, verdict, verdict_note, resolved_at)
        VALUES (?, ?, ?, ?, 'sop_switch', 'manual', ?, ?, 'watching', '', '')
      `).run(nowIso, today, row.handle, nextSop, summary, baseline ? JSON.stringify(baseline) : null);
      autoLoggedExp = { id: Number(res.lastInsertRowid), changeSummary: summary };
    }
  });

  return {
    ok: true,
    handle: row.handle,
    sopId: nextSop,
    stageOverride: nextStage,
    warmingStart: nextStart,
    accountRole: nextRole,
    isBlueV: Boolean(nextBlueV),
    autoLoggedExp,
  };
}

export function addExperiment(db, dataDir, input = {}, { now = new Date() } = {}) {
  const rawHandle = String(input.handle || '_global').trim().replace(/^@/, '') || '_global';
  const summary = String(input.changeSummary || '').trim().slice(0, 180);
  if (!summary) throw new Error('请填写本次变更/实验内容（改了什么参数或踩了什么坑）');
  const verdict = VALID_VERDICTS.has(input.verdict || '') ? (input.verdict || 'watching') : 'watching';
  const kind = ['sop_switch', 'param_change', 'pitfall', 'manual_note'].includes(input.kind) ? input.kind : (verdict === 'pitfall' ? 'pitfall' : 'param_change');
  const verdictNote = String(input.verdictNote || '').trim().slice(0, 220);

  let targetHandle = '_global';
  let sopId = String(input.sopId || '').trim();
  let baseline = null;

  if (rawHandle !== '_global') {
    const row = db.prepare(`SELECT handle, sop_id FROM watchlist WHERE handle = ? COLLATE NOCASE AND list = 'matrix'`).get(rawHandle);
    if (!row) throw new Error(`个人矩阵名单中找不到账号 @${rawHandle}`);
    targetHandle = row.handle;
    if (!sopId) sopId = row.sop_id || '';
    const { opsMap } = buildOpsMapForOverview(db, dataDir, { now });
    if (opsMap[targetHandle]) baseline = buildBaselineSnapshot(opsMap[targetHandle]);
  }

  const nowIso = now.toISOString();
  const today = shanghaiDate(now);
  const resolvedAt = verdict === 'watching' ? '' : nowIso;
  const res = db.prepare(`
    INSERT INTO ops_experiments (created_at, day, handle, sop_id, kind, source, change_summary, baseline_json, verdict, verdict_note, resolved_at)
    VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)
  `).run(nowIso, today, targetHandle, sopId, kind, summary, baseline ? JSON.stringify(baseline) : null, verdict, verdictNote, resolvedAt);

  return { ok: true, id: Number(res.lastInsertRowid), handle: targetHandle, day: today, changeSummary: summary, verdict };
}

export function updateExperimentVerdict(db, id, { verdict, verdictNote = '' } = {}, { now = new Date() } = {}) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) throw new Error('实验记录 ID 无效');
  const cleanVerdict = String(verdict || '').trim();
  if (!VALID_VERDICTS.has(cleanVerdict)) throw new Error('不支持的复盘定性状态');
  const existing = db.prepare('SELECT id FROM ops_experiments WHERE id = ?').get(numId);
  if (!existing) throw new Error('找不到这条实验记录');
  const resolvedAt = cleanVerdict === 'watching' ? '' : now.toISOString();
  db.prepare(`UPDATE ops_experiments SET verdict = ?, verdict_note = ?, resolved_at = ? WHERE id = ?`)
    .run(cleanVerdict, String(verdictNote || '').trim().slice(0, 220), resolvedAt, numId);
  return { ok: true, id: numId, verdict: cleanVerdict };
}

export function deleteExperiment(db, id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) throw new Error('实验记录 ID 无效');
  db.prepare('DELETE FROM ops_experiments WHERE id = ?').run(numId);
  return { ok: true, id: numId };
}
