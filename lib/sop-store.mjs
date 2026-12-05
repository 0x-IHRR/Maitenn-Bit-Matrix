// 个人运营 SOP 策略模板存储（存于 dataDir/sop-templates.json）：内置 3 套参考模板，支持自定义实验对照模板。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SOP_FILE = 'sop-templates.json';

export const DEFAULT_SOP_TEMPLATES = [
  {
    id: 'fast_5d',
    name: '速养起量型（5 天）',
    builtin: true,
    warmingDays: 5,
    dailyMinutes: 20,
    actionRatio: '70% 浏览 / 20% 点赞 / 10% 真评论',
    quotas: { warming: 0, growing: 1, scaling: 2, recovering: 1 },
    linkUnlockFollowers: 2000,
    linkUnlockDays: 14,
    maxExternalLinkRatio: 0.4,
    tagRule: '3~5 个、优先 5 字以上长尾词，杜绝词根堆砌',
    variableNote: '常规矩阵号基准：3~5 天集中养号后快速起量，14 天或 2000 粉解锁 Bio 中转链',
    steps: [
      'D1~D5：纯模拟真人（70:20:10 浏览/点赞/评论），先不动资料、坚决不挂外链',
      'D6 起：Day1 发纯文字破冰 + 回复同赛道爆帖测权；Day2 起日更 1~2 条垂直视频',
      '成熟期：达到 2000 粉或中位稳过千后再挂 Bio 干净中转链，爆帖评论区承接后及时清理',
    ],
  },
  {
    id: 'steady_30d',
    name: '稳健慢养官号型（30 天）',
    builtin: true,
    warmingDays: 30,
    dailyMinutes: 15,
    actionRatio: '70% 浏览 / 20% 点赞 / 10% 真评论',
    quotas: { warming: 0, growing: 2, scaling: 4, recovering: 1 },
    linkUnlockFollowers: 3000,
    linkUnlockDays: 21,
    maxExternalLinkRatio: 0.3,
    tagRule: '2~4 个精准垂直长尾词，强调内容留存与评论互动',
    variableNote: '品牌主阵地/官方主力号：30 天阶梯稳步拉高权重，克制外链与高危擦边',
    steps: [
      'D1~D3：纯浏览同赛道 15~20 分钟，不发帖、不改资料',
      'D4~D7：自然回复同好评论，大间隔发 1~2 条基础帖试水',
      'D8~D14：逐步提频至日更 2~3 条，死守垂直内容打正用户标签',
      'D15~D30：权重稳定后可错峰发 3~5 条，严格控制外链帖占比 ≤ 30%',
    ],
  },
  {
    id: 'aggressive_test',
    name: '激进测试型（3 天快测）',
    builtin: true,
    warmingDays: 3,
    dailyMinutes: 25,
    actionRatio: '70% 浏览 / 20% 点赞 / 10% 真评论',
    quotas: { warming: 0, growing: 2, scaling: 3, recovering: 1 },
    linkUnlockFollowers: 1500,
    linkUnlockDays: 10,
    maxExternalLinkRatio: 0.4,
    tagRule: '3~5 个长尾冲突词，避免大泛词与堆砌',
    variableNote: '题材/人设搏流量测试号：快跑验证高爆款因子，严格执行敏感主动打标与 24h 止损',
    steps: [
      'D1~D3：高密度垂直刷评建立基础兴趣标签，坚决不直挂外链',
      'D4 起：快速测试强冲突钩子/新题材，日更 2~3 条（单号间隔 ≥ 1 小时）',
      '风控止损：涉敏感内容发帖时务必主动打标签；高危爆帖吃满 24 小时后「先发新帖、再删旧帖」',
    ],
  },
];

function cloneDefaults() {
  return DEFAULT_SOP_TEMPLATES.map(item => ({
    ...item,
    quotas: { ...item.quotas },
    steps: [...item.steps],
  }));
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeId(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return clean || `sop_${crypto.randomBytes(3).toString('hex')}`;
}

export function normalizeSopTemplate(input = {}, fallback = null) {
  const base = fallback || DEFAULT_SOP_TEMPLATES[0];
  const id = sanitizeId(input.id || base.id);
  const name = String(input.name || base.name || '').trim().slice(0, 40);
  if (!name) throw new Error('SOP 策略名称不能为空');
  const qIn = input.quotas || {};
  const qBase = base.quotas || { warming: 0, growing: 1, scaling: 2, recovering: 1 };
  const rawSteps = Array.isArray(input.steps)
    ? input.steps
    : String(input.steps || '').split('\n');
  const steps = rawSteps.map(s => String(s || '').trim()).filter(Boolean).slice(0, 8);
  const rawRatio = Number(input.maxExternalLinkRatio);
  const maxExternalLinkRatio = Number.isFinite(rawRatio)
    ? Math.min(0.8, Math.max(0.1, Math.round(rawRatio * 100) / 100))
    : (base.maxExternalLinkRatio ?? 0.4);
  return {
    id,
    name,
    builtin: Boolean(input.builtin ?? base.builtin ?? false),
    warmingDays: clampInt(input.warmingDays, 1, 60, base.warmingDays ?? 5),
    dailyMinutes: clampInt(input.dailyMinutes, 5, 180, base.dailyMinutes ?? 20),
    actionRatio: String(input.actionRatio || base.actionRatio || '70% 浏览 / 20% 点赞 / 10% 真评论').trim().slice(0, 60),
    quotas: {
      warming: clampInt(qIn.warming, 0, 2, qBase.warming ?? 0),
      growing: clampInt(qIn.growing, 1, 4, qBase.growing ?? 1),
      scaling: clampInt(qIn.scaling, 1, 6, qBase.scaling ?? 2),
      recovering: clampInt(qIn.recovering, 0, 2, qBase.recovering ?? 1),
    },
    linkUnlockFollowers: clampInt(input.linkUnlockFollowers, 200, 50000, base.linkUnlockFollowers ?? 2000),
    linkUnlockDays: clampInt(input.linkUnlockDays, 3, 60, base.linkUnlockDays ?? 14),
    maxExternalLinkRatio,
    tagRule: String(input.tagRule || base.tagRule || '').trim().slice(0, 100),
    variableNote: String(input.variableNote || base.variableNote || '').trim().slice(0, 180),
    steps: steps.length ? steps : [...(base.steps || [])],
  };
}

export function sopFilePath(dataDir) {
  return path.join(dataDir, SOP_FILE);
}

export function readSopTemplates(dataDir) {
  if (!dataDir) return cloneDefaults();
  const file = sopFilePath(dataDir);
  if (!fs.existsSync(file)) return cloneDefaults();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(parsed?.templates) ? parsed.templates : (Array.isArray(parsed) ? parsed : []);
    if (!list.length) return cloneDefaults();
    const defaultById = new Map(DEFAULT_SOP_TEMPLATES.map(d => [d.id, d]));
    const out = [];
    const seen = new Set();
    for (const item of list) {
      try {
        const norm = normalizeSopTemplate(item, defaultById.get(item?.id) || null);
        if (seen.has(norm.id)) continue;
        seen.add(norm.id);
        out.push(norm);
      } catch { /* 跳过损坏项 */ }
    }
    return out.length ? out : cloneDefaults();
  } catch {
    return cloneDefaults();
  }
}

function writeSopTemplates(dataDir, templates) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = sopFilePath(dataDir);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const doc = { updatedAt: new Date().toISOString(), templates };
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return templates;
}

export function upsertSopTemplate(dataDir, input = {}) {
  const list = readSopTemplates(dataDir);
  const cleanId = input.id ? sanitizeId(input.id) : '';
  const existingIdx = cleanId ? list.findIndex(item => item.id === cleanId) : -1;
  const existing = existingIdx >= 0 ? list[existingIdx] : null;
  const fallback = existing || {
    ...DEFAULT_SOP_TEMPLATES[0],
    id: cleanId || `sop_${crypto.randomBytes(3).toString('hex')}`,
    builtin: false,
  };
  const saved = normalizeSopTemplate({ ...input, id: existing ? existing.id : fallback.id, builtin: existing ? existing.builtin : false }, fallback);
  if (existingIdx >= 0) list[existingIdx] = saved;
  else {
    if (list.length >= 20) throw new Error('SOP 策略模板最多保留 20 套，请先精简闲置模板');
    list.push(saved);
  }
  writeSopTemplates(dataDir, list);
  return { template: saved, templates: list };
}

export function deleteSopTemplate(dataDir, id) {
  const cleanId = String(id || '').trim();
  const list = readSopTemplates(dataDir);
  const target = list.find(item => item.id === cleanId);
  if (!target) throw new Error('找不到这套 SOP 策略模板');
  if (target.builtin) throw new Error('内置参考模板不可删除，可直接编辑参数或恢复默认');
  const next = list.filter(item => item.id !== cleanId);
  writeSopTemplates(dataDir, next);
  return { deletedId: cleanId, templates: next };
}

export function resetSopTemplates(dataDir) {
  const defaults = cloneDefaults();
  writeSopTemplates(dataDir, defaults);
  return { templates: defaults };
}
