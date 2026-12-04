// 独立 AI 分析模块（零依赖 OpenAI 兼容 /chat/completions）：不依赖外部 MCP 客户端也能一键生成大白话可量化运营建议。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { shanghaiDate } from './dates.mjs';
import { writeBriefing } from './insights.mjs';
import { loadMatrixBundle, loadPosts } from './matrix-query.mjs';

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

function buildDataDigest(db, now) {
  const posts = loadPosts(db, now, { days: 30 });
  const bundle = loadMatrixBundle(db, now, posts);
  const v7 = bundle['7d'];
  const v30 = bundle['30d'];
  const my7 = (v7.rows || []).filter(r => r.list !== 'benchmark').map(r => ({
    name: r.displayName || `@${r.identity}`,
    group: r.group,
    followers: r.followers,
    posts7d: r.posts,
    impressions7d: r.impressions,
    replies7d: r.replies,
    engagementRate: r.engagementRate,
    bookmarkPermille: r.bookmarkPermille,
    anomalies: (r.anomalies || []).map(a => `${a.label}(${a.detail})`),
  }));
  const bench7 = (v7.rows || []).filter(r => r.list === 'benchmark').slice(0, 8).map(r => ({
    name: r.displayName || `@${r.identity}`,
    followers: r.followers,
    posts7d: r.posts,
    impressions7d: r.impressions,
    engagementRate: r.engagementRate,
    bookmarkPermille: r.bookmarkPermille,
    anomalies: (r.anomalies || []).map(a => a.label),
  }));
  const topPosts = posts
    .filter(p => p.list !== 'benchmark' && p.impressions != null)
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

const SYSTEM_PROMPT = `你是中文 X（Twitter）矩阵运营教练。请严格根据提供的真实监控数据输出明日运营建议。
硬性要求：
1. 全程大白话，严禁“链路空缺”“转化漏斗”“生态协同”“心智占领”等抽象黑话。
2. 每条建议必须可量化、可直接执行，写清【时间窗口 + 具体数量 + 目标账号/动作】，例如“发帖后 30 分钟内自己先补 1 条引导评论，每天选 5 个高曝光对标号在 1 小时内共回复 15-20 条”。
3. 只基于提供的真实数字，绝不编造不存在的账号或数据。
4. 只输出合法 JSON，不要输出任何额外解释文字，字段固定为：
{
  "headline": "一句话核心判断（不超过 80 字，带关键数字）",
  "do_more": ["2-4 条建议增加的可量化动作"],
  "do_less": ["1-3 条建议减少或停止的可量化动作"],
  "watch": ["1-3 条重点观察的账号与具体指标"]
}`;

export async function generateAiBriefing({ db, dataDir, config = null, now = new Date(), fetchImpl = fetch } = {}) {
  const cfg = config || readAiConfig(dataDir);
  if (!cfg.baseUrl || !cfg.model) throw new Error('请先填写并保存 AI 接口 Base URL 与模型名称');
  if (!cfg.apiKey && !isLocalUrl(cfg.baseUrl)) throw new Error('请先填写并保存 API Key');

  const digest = buildDataDigest(db, now);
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
