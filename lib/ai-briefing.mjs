// 独立 AI 分析模块（零依赖 OpenAI 兼容 /chat/completions）：不依赖外部 MCP 客户端也能一键生成大白话可量化运营建议。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { readBriefing, writeBriefing } from './insights.mjs';
import { loadMatrixBundle, loadPosts } from './matrix-query.mjs';
import { buildOpsWorkbench } from './ops-advisor.mjs';
import { readTeamConfig } from './team-config.mjs';
import { loadTeamOverview } from './team-query.mjs';

const AI_FILE = 'ai.json';
const AI_TIMEOUT_MS = 45000;

export function readAiConfig(dataDir) {
  let file = {};
  if (dataDir) {
    const cfgPath = path.join(dataDir, AI_FILE);
    if (fs.existsSync(cfgPath)) {
      try { file = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {}; }
      catch { file = {}; }
    }
  }
  const baseUrl = String(process.env.XM_AI_BASE_URL || file.baseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(process.env.XM_AI_API_KEY || file.apiKey || '').trim();
  const model = String(process.env.XM_AI_MODEL || file.model || '').trim();
  const enabled = file.enabled !== false && Boolean(baseUrl && model && (apiKey || isLocalUrl(baseUrl)));
  return { baseUrl, apiKey, model, enabled };
}

function isLocalUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(String(url || '').trim());
}

export function writeAiConfig(dataDir, { baseUrl, apiKey, model, enabled = true } = {}) {
  const cleanUrl = String(baseUrl || '').trim().replace(/\/+$/, '');
  const cleanModel = String(model || '').trim();
  const cleanKey = String(apiKey || '').trim();
  if (!cleanUrl || !/^https?:\/\/[^/\s]+/i.test(cleanUrl)) {
    throw new Error('Base URL 须以 http:// 或 https:// 开头');
  }
  if (!cleanModel) throw new Error('请填写模型名称（Model）');
  if (!cleanKey && !isLocalUrl(cleanUrl)) {
    throw new Error('云端接口须填写 API Key（本地 Ollama 可留空）');
  }
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, AI_FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const doc = { baseUrl: cleanUrl, apiKey: cleanKey, model: cleanModel, enabled: enabled !== false };
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}

function buildDataDigest(db, dataDir, now) {
  const posts = loadPosts(db, now, { days: 30 });
  const bundle = loadMatrixBundle(db, now, posts);
  const v7 = bundle['7d'];
  const v30 = bundle['30d'];
  const workbench = buildOpsWorkbench(db, dataDir, { now, autoDetectShifts: false });

  // 第 1 段：账号量化画像（阶段 / 权重 / 仓位健康度 / 资产 / 内容钩子诊断 / SOP）
  const my7 = (v7.rows || []).filter(r => r.list === 'matrix').map(r => {
    const diag = workbench.opsMap[r.identity] || null;
    return {
      name: r.displayName || `@${r.identity}`,
      group: r.group,
      followers: r.followers,
      posts7d: r.posts,
      impressions7d: r.impressions,
      replies7d: r.replies,
      engagementRate: r.engagementRate,
      bookmarkPermille: r.bookmarkPermille,
      anomalies: (r.anomalies || []).map(a => `${a.label}(${a.detail})`),
      ...(diag ? {
        stage: `${diag.stageLabel}${diag.stage === 'warming' ? `(第${diag.warmingDay}天)` : ''}`,
        weightTier: diag.weight.tier,
        healthScore: diag.health.score,
        healthZone: diag.health.zone,
        deductions: diag.health.deductions.map(d => d.label),
        assetTier: diag.asset.label,
        rescueDecision: diag.asset.rescueDecision,
        sopName: diag.sopName,
        contentDiagnosis: diag.contentDiagnosis.label,
        dailyQuota: diag.dailyQuota,
      } : {}),
    };
  });
  const bench7 = (v7.rows || []).filter(r => r.list === 'benchmark').slice(0, 8).map(r => ({
    name: r.displayName || `@${r.identity}`,
    followers: r.followers,
    posts7d: r.posts,
    impressions7d: r.impressions,
    engagementRate: r.engagementRate,
    bookmarkPermille: r.bookmarkPermille,
    anomalies: (r.anomalies || []).map(a => a.label),
  }));

  // 第 2 段：精选关键原文样本（头部爆款 Top 5 + 红牌异常号可疑帖，不灌流水账）
  const topPosts = posts
    .filter(p => p.list === 'matrix' && p.impressions != null)
    .sort((a, b) => (b.impressions || 0) - (a.impressions || 0))
    .slice(0, 5)
    .map(p => ({
      name: p.displayName || `@${p.handle}`,
      impressions: p.impressions,
      likes: p.likes,
      replies: p.replies,
      bookmarks: p.bookmarks,
      text: (p.text || '').slice(0, 60),
    }));
  const rescueSamples = workbench.rescueQueue.slice(0, 4).map(r => ({
    name: r.displayName,
    healthScore: r.health.score,
    rescueDecision: r.asset.rescueDecision,
    suspectPosts: r.asset.suspectPosts.slice(0, 2).map(p => ({ text: p.text, flags: p.flags, impressions: p.impressions })),
  }));

  // 第 3 段：长期本地 Memory（已确认避坑死路 & 已验证有效因子，精准召回无需 RAG）
  const confirmedPitfalls = workbench.experiments
    .filter(e => e.verdict === 'pitfall')
    .slice(0, 12)
    .map(e => `${e.day} ${e.displayName}: ${e.changeSummary}${e.verdictNote ? `（结论：${e.verdictNote}）` : ''}`);
  const confirmedEffective = workbench.experiments
    .filter(e => e.verdict === 'effective')
    .slice(0, 10)
    .map(e => `${e.day} ${e.displayName}: ${e.changeSummary}${e.verdictNote ? `（结论：${e.verdictNote}）` : ''}`);
  const recentAutoShifts = workbench.experiments
    .filter(e => e.verdict === 'watching' && (e.source === 'auto' || e.autoSignal !== 'watching'))
    .slice(0, 8)
    .map(e => `${e.day} ${e.displayName}: ${e.changeSummary} -> ${e.autoSignalText}`);

  // 第 4 段：SOP 分组实测对比成绩单
  const sopLeaderboard = workbench.sopComparison
    .filter(s => s.accountCount > 0)
    .map(s => ({
      sopName: s.sopName,
      accounts: s.accountCount,
      avgHealth: s.avgHealth,
      redCount: s.redCount,
      medianViews30d: s.medianViews30d,
      avgBmPermille: s.avgBmPermille,
      totalGrowth7d: s.totalGrowth7d,
    }));

  return {
    today: shanghaiDate(now),
    matrixSummary7d: v7.summary,
    matrixSummary30d: v30.summary,
    benchmarkSummary7d: v7.benchmarkSummary,
    myAccounts7d: my7,
    benchmarkAccounts7d: bench7,
    bestHour30dMatrix: v30.timeAnalysis?.matrix?.all?.hours24?.bestHour || null,
    bestHour30dZh: v30.timeAnalysis?.all?.zh?.hours24?.bestHour || null,
    topPosts30d: topPosts,
    rescueSamples,
    memoryPitfalls: confirmedPitfalls,
    memoryEffective: confirmedEffective,
    recentBehaviorShifts: recentAutoShifts,
    sopLeaderboard,
  };
}

function parseModelJson(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('模型未返回有效 JSON 结构');
  const parsed = JSON.parse(candidate.slice(start, end + 1));
  if (!parsed || typeof parsed !== 'object') throw new Error('模型返回的 JSON 不是对象');
  const headline = String(parsed.headline || '').trim();
  const doMore = Array.isArray(parsed.do_more) ? parsed.do_more.map(s => String(s).trim()).filter(Boolean).slice(0, 5) : [];
  const doLess = Array.isArray(parsed.do_less) ? parsed.do_less.map(s => String(s).trim()).filter(Boolean).slice(0, 5) : [];
  const watch = Array.isArray(parsed.watch) ? parsed.watch.map(s => String(s).trim()).filter(Boolean).slice(0, 5) : [];
  if (!headline || (!doMore.length && !doLess.length)) {
    throw new Error('模型返回缺少 headline 或可执行建议列表');
  }
  return { headline, do_more: doMore, do_less: doLess, watch };
}

const SYSTEM_PROMPT = `你是中文 X（Twitter）矩阵运营教练。请严格根据提供的 4 段式结构化实采数据（账号量化画像、精选样本、历史避坑/有效记忆、SOP 分组对比）输出今日 AI 运营建议。
硬性要求：
1. 全程大白话，严禁“链路空缺”“转化漏斗”“生态协同”“心智占领”等抽象黑话。
2. 必须按账号当前阶段、权重档(L0~L3)和健康度红黄绿牌给差异化建议：红牌高资产号先删可疑帖转纯绿观察，红牌低资产号提示止损换号；“内容有货·钩子偏弱”号明确建议改前两行钩子/封面；严禁再次推荐 memoryPitfalls（已确认死路）里的做法！
3. 每条建议必须可量化、可直接执行，写清【目标账号 + 具体动作 + 数量/时间窗口】。
4. 只基于提供的真实数字，绝不编造不存在的账号或数据。
5. 只输出合法 JSON，不要输出任何额外解释文字，字段固定为：
{
  "headline": "一句话核心判断（不超过 80 字，带关键数字）",
  "do_more": ["2-4 条建议增加的可量化动作"],
  "do_less": ["1-3 条建议减少或停止的可量化动作"],
  "watch": ["1-3 条重点观察的账号与具体指标（含异常恢复或实验对照）"]
}`;

export async function generateAiBriefing({ db, dataDir, config = null, now = new Date(), fetchImpl = fetch } = {}) {
  const cfg = config || readAiConfig(dataDir);
  if (!cfg.baseUrl || !cfg.model) throw new Error('请先填写并保存 AI 接口 Base URL 与模型名称');
  if (!cfg.apiKey && !isLocalUrl(cfg.baseUrl)) throw new Error('请先填写并保存 API Key');

  const digest = buildDataDigest(db, dataDir, now);
  const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.3,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: `以下是本机实采的矩阵与对标数据（JSON）：\n${JSON.stringify(digest)}` },
      ],
    }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || `HTTP ${res.status}`;
    throw new Error(`AI 接口调用失败：${String(msg).slice(0, 160)}`);
  }
  const content = body?.choices?.[0]?.message?.content;
  if (!content) throw new Error('AI 接口未返回有效文本内容');

  const parsed = parseModelJson(content);
  const saved = writeBriefing(dataDir, {
    date: shanghaiDate(now),
    data_window: `基于近 7 天走势 + 近 30 天基线实采（${cfg.model}）`,
    ...parsed,
  });
  return saved;
}

const CHAT_SYSTEM_PROMPT = `你是「X 矩阵数据监控」内置的只读 AI 运营助手。
回答原则：
1. 只基于提供的本机真实数据回答，绝不编造不存在的账号、帖子或数字；数据里没有的直接说明。
2. 用简洁、大白话、可执行的方式回答，先给结论和具体动作，再给数据依据，严禁空洞黑话。
3. 严禁建议或承诺执行任何自动发帖、自动回复、自动关注等 X 平台写操作（本系统严格只读）。
4. 控制在 250 字以内为佳，条理清晰，必要时用简短要点列出。`;

function buildTeamChatDigest(db, dataDir, now) {
  const cfg = readTeamConfig(dataDir);
  const ov = loadTeamOverview(db, { selfOwnerName: cfg.selfOwnerName, range: 'this_week', now });
  return {
    mode: 'team',
    today: shanghaiDate(now),
    kpi: ov.kpi,
    healthBreakdown: ov.healthBreakdown,
    memberSummary: (ov.memberBreakdown || []).slice(0, 12),
    typeBreakdown: (ov.typeBreakdown || []).slice(0, 10),
    topPosts: (ov.topPosts || []).slice(0, 5),
  };
}

export async function askAiAssistant({
  db,
  dataDir,
  question = '',
  history = [],
  mode = 'personal',
  page = '',
  config = null,
  now = new Date(),
  fetchImpl = fetch,
} = {}) {
  const cleanQuestion = String(question || '').trim().slice(0, 800);
  if (!cleanQuestion) throw new Error('请输入你想问的问题');

  const cfg = config || readAiConfig(dataDir);
  if (!cfg.baseUrl || !cfg.model) throw new Error('请先在「系统 → AI API Key」填写并保存接口地址与模型名称');
  if (!cfg.apiKey && !isLocalUrl(cfg.baseUrl)) throw new Error('请先在「系统 → AI API Key」填写并保存 API Key');

  const cleanMode = mode === 'team' ? 'team' : 'personal';
  const digest = cleanMode === 'team'
    ? buildTeamChatDigest(db, dataDir, now)
    : {
      mode: 'personal',
      currentPage: String(page || '').slice(0, 40),
      briefing: readBriefing(dataDir),
      ...buildDataDigest(db, dataDir, now),
    };

  const safeHistory = (Array.isArray(history) ? history : [])
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-6)
    .map(m => ({ role: m.role, content: m.content.trim().slice(0, 1200) }));

  const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    body: JSON.stringify({
      model: cfg.model,
      temperature: 0.35,
      messages: [
        { role: 'system', content: `${CHAT_SYSTEM_PROMPT}\n\n当前工作区（${cleanMode === 'team' ? '团队模式' : '个人模式'}）真实只读数据快照（JSON）：\n${JSON.stringify(digest)}` },
        ...safeHistory,
        { role: 'user', content: cleanQuestion },
      ],
    }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || `HTTP ${res.status}`;
    throw new Error(`AI 接口调用失败：${String(msg).slice(0, 160)}`);
  }
  const reply = String(body?.choices?.[0]?.message?.content || '').trim();
  if (!reply) throw new Error('AI 未返回有效回答，请重试');
  return { ok: true, reply, model: cfg.model, mode: cleanMode };
}
