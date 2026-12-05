// 团队账号管理：健康分层口径、标准 CSV 模板、2 步批量导入（预检→落库）、筛选分页、编辑与无损导出。
import { line } from './csv.mjs';
import { shanghaiDate } from './dates.mjs';
import { transaction } from './db.mjs';
import { normalizeHandle } from './handle.mjs';
import { DEFAULT_TEAM_CONFIG } from './team-config.mjs';
import { parseCsv } from './watchlist.mjs';

export const TEAM_CSV_COLUMNS = [
  'handle',
  'owner',
  'account_type',
  'display_name',
  'added_at',
  'tags',
  'status',
  'note',
];

const DEFAULT_SELF = DEFAULT_TEAM_CONFIG.selfOwnerName;

// 单一状态定义表：统一驱动健康分层、CSV 导入别名、写库默认 enabled/detail，彻底避免多处枚举漂移
export const STATUS_REGISTRY = {
  ok: { bucket: 'active', label: '正常运营', enabled: 1, detail: '', aliases: ['ok', 'active', 'normal', '正常', '正常运营', '活跃'] },
  pending: { bucket: 'active', label: '正常运营', enabled: 1, detail: '待核验', aliases: ['pending', '待核验'] },
  checking: { bucket: 'active', label: '正常运营', enabled: 1, detail: '正在检测账号状态…', aliases: ['checking', '检测中'] },
  renamed: { bucket: 'active', label: '正常运营', enabled: 1, detail: '已改名', aliases: ['renamed', '已改名'] },
  warming: { bucket: 'warming', label: '养号中', enabled: 1, detail: '养号阶段，持续监控', aliases: ['warming', '养号', '养号中'] },
  suspended: { bucket: 'frozen', label: '冻结', reason: '已封禁', enabled: 1, detail: '已封禁/冻结', aliases: ['suspended', 'frozen', '冻结', '封禁', '已封禁', '死号'] },
  dead: { bucket: 'frozen', label: '冻结', reason: '已停用', enabled: 1, detail: '已停用/冻结', aliases: ['dead', '停用', '已停用'] },
  not_found: { bucket: 'frozen', label: '冻结', reason: '查无此号', enabled: 1, detail: '查无此号', aliases: ['not_found', '查无此号', '不存在'] },
  protected: { bucket: 'abnormal', label: '异常预警', reason: '私密仅粉丝', enabled: 1, detail: '仅粉丝可见', aliases: ['protected', '私密', '仅粉丝'] },
  posts_error: { bucket: 'abnormal', label: '异常预警', reason: '拉帖失败', enabled: 1, detail: '帖子未更新', aliases: ['posts_error', '拉帖失败'] },
  invalid_handle: { bucket: 'abnormal', label: '异常预警', reason: '用户名格式异常', enabled: 1, detail: '格式不对', aliases: ['invalid_handle', '格式不对'] },
  paused: { bucket: 'inactive', label: '已暂搁', reason: '已暂搁', enabled: 0, detail: '已暂搁，保留历史数据', aliases: ['paused', '暂搁', '已暂搁'] },
  archived: { bucket: 'inactive', label: '已归档', reason: '已归档', enabled: 0, detail: '已归档，保留历史数据', aliases: ['archived', '归档', '已归档'] },
  removed: { bucket: 'inactive', label: '已移出', reason: '已移出', enabled: 0, detail: '已从团队移出', aliases: ['removed', '已移出'] },
};

export const FROZEN_STATUSES = new Set(
  Object.entries(STATUS_REGISTRY).filter(([, meta]) => meta.bucket === 'frozen').map(([code]) => code),
);
export const INACTIVE_STATUSES = new Set(
  Object.entries(STATUS_REGISTRY).filter(([, meta]) => meta.bucket === 'inactive').map(([code]) => code),
);

const STATUS_ALIASES = new Map([['', '']]);
for (const [code, meta] of Object.entries(STATUS_REGISTRY)) {
  STATUS_ALIASES.set(code, code);
  for (const alias of meta.aliases || []) STATUS_ALIASES.set(alias.toLowerCase(), code);
}

const HEADER_ALIASES = new Map([
  ['handle', 'handle'],
  ['username', 'handle'],
  ['user', 'handle'],
  ['x_handle', 'handle'],
  ['账号', 'handle'],
  ['用户名', 'handle'],
  ['x用户名', 'handle'],
  ['主页链接', 'handle'],
  ['owner', 'owner'],
  ['member', 'owner'],
  ['assignee', 'owner'],
  ['归属成员', 'owner'],
  ['成员', 'owner'],
  ['负责人', 'owner'],
  ['归属人', 'owner'],
  ['人员', 'owner'],
  ['account_type', 'account_type'],
  ['accounttype', 'account_type'],
  ['type', 'account_type'],
  ['group', 'account_type'],
  ['category', 'account_type'],
  ['账号类型', 'account_type'],
  ['类型', 'account_type'],
  ['赛道', 'account_type'],
  ['分组', 'account_type'],
  ['display_name', 'display_name'],
  ['displayname', 'display_name'],
  ['name', 'display_name'],
  ['nickname', 'display_name'],
  ['账号名称', 'display_name'],
  ['昵称', 'display_name'],
  ['名称', 'display_name'],
  ['added_at', 'added_at'],
  ['addedat', 'added_at'],
  ['joined_at', 'added_at'],
  ['created_at', 'added_at'],
  ['入组日期', 'added_at'],
  ['入组时间', 'added_at'],
  ['加入日期', 'added_at'],
  ['tags', 'tags'],
  ['tag', 'tags'],
  ['标签', 'tags'],
  ['status', 'status'],
  ['状态', 'status'],
  ['note', 'note'],
  ['notes', 'note'],
  ['remark', 'note'],
  ['备注', 'note'],
]);

export function cleanHandleInput(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  text = text.replace(/^https?:\/\/(www\.|mobile\.)?(x\.com|twitter\.com)\//i, '');
  text = text.replace(/^(www\.|mobile\.)?(x\.com|twitter\.com)\//i, '');
  text = text.split(/[/?#\s]/)[0] || '';
  return normalizeHandle(text);
}

export function normalizeTagsList(raw) {
  const parts = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[,，|;；]+/);
  const out = [];
  const seen = new Set();
  for (const item of parts) {
    const clean = String(item || '').trim().slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

export function serializeTags(raw) {
  return normalizeTagsList(raw).join(',');
}

export function formatTagsForCsv(raw) {
  return normalizeTagsList(raw).join('|');
}

export function normalizeAddedAt(raw, fallbackYmd) {
  const text = String(raw || '').trim();
  if (!text) return { value: fallbackYmd, error: null };
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(text);
  if (!match) return { value: null, error: `入组日期格式不对（需 YYYY-MM-DD）：${text}` };
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year
    || probe.getUTCMonth() !== month - 1
    || probe.getUTCDate() !== day
  ) {
    return { value: null, error: `入组日期无效：${text}` };
  }
  return {
    value: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    error: null,
  };
}

export function effectiveOwner(row, selfOwnerName = DEFAULT_SELF) {
  const direct = String(row?.owner || '').trim();
  if (direct) return direct;
  if (row?.list === 'matrix') return String(selfOwnerName || DEFAULT_SELF).trim() || DEFAULT_SELF;
  return '未分配';
}

export function effectiveAccountType(row) {
  return String(row?.group || row?.account_type || '').trim() || '未分类';
}

// 统一团队账号健康分层：active / warming / frozen / abnormal / inactive
export function classifyAccountHealth(row) {
  const status = String(row?.status || '').trim().toLowerCase();
  const enabled = row?.enabled === undefined ? 1 : Number(row.enabled);
  const meta = STATUS_REGISTRY[status] || STATUS_REGISTRY.ok;

  if (status === 'removed') {
    return { bucket: 'inactive', label: '已移出', reasons: ['已移出'], isFrozen: false, isAbnormal: false, isManaged: false };
  }
  if (meta.bucket === 'frozen') {
    return { bucket: 'frozen', label: '冻结', reasons: [meta.reason || '已冻结'], isFrozen: true, isAbnormal: false, isManaged: true };
  }
  if (meta.bucket === 'inactive' || enabled === 0) {
    const label = status === 'archived' ? '已归档' : '已暂搁';
    return { bucket: 'inactive', label, reasons: [label], isFrozen: false, isAbnormal: false, isManaged: false };
  }

  const abnormalReasons = [];
  if (meta.bucket === 'abnormal' && meta.reason) abnormalReasons.push(meta.reason);
  if (row?.search_visible === 0) abnormalReasons.push('搜索不可见/疑似限流');

  if (meta.bucket === 'warming') {
    // 养号中保持 warming 分桶，但绝不吞掉限流/搜索不可见异常信号
    return {
      bucket: 'warming',
      label: '养号中',
      reasons: ['养号阶段', ...abnormalReasons],
      isFrozen: false,
      isAbnormal: abnormalReasons.length > 0,
      isManaged: true,
    };
  }
  if (abnormalReasons.length > 0) {
    return { bucket: 'abnormal', label: '异常预警', reasons: abnormalReasons, isFrozen: false, isAbnormal: true, isManaged: true };
  }
  return { bucket: 'active', label: '正常运营', reasons: [], isFrozen: false, isAbnormal: false, isManaged: true };
}

export function teamTemplateCsv() {
  const rows = [
    TEAM_CSV_COLUMNS.join(','),
    '# 说明：handle(必填:用户名或主页链接) / owner(必填:归属成员) / account_type(必填:账号类型) / 其余选填(added_at格式YYYY-MM-DD，tags用|分隔，status可填ok/warming/suspended)',
    line(TEAM_CSV_COLUMNS, {
      handle: 'example_drama_01',
      owner: '成员甲',
      account_type: '短剧',
      display_name: '示例短剧号',
      added_at: '2026-12-01',
      tags: '重点号|英文',
      status: 'ok',
      note: '导入前请删除这两行示例',
    }),
    line(TEAM_CSV_COLUMNS, {
      handle: 'https://x.com/example_ai_02',
      owner: '成员乙',
      account_type: 'AI',
      display_name: '示例AI养号',
      added_at: '',
      tags: '新号',
      status: 'warming',
      note: '支持直接粘贴 X 主页链接',
    }),
  ];
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

function canonicalHeader(rawKey) {
  const cleaned = String(rawKey || '')
    .replace(/^\uFEFF/, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/\*/g, '')
    .trim()
    .toLowerCase();
  return HEADER_ALIASES.get(cleaned) || cleaned;
}

function parseTsv(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const nonEmpty = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    nonEmpty.push({ lineNo: i + 1, cells: raw.split('\t') });
  }
  if (!nonEmpty.length) return [];
  const headers = nonEmpty[0].cells.map(canonicalHeader);
  return nonEmpty.slice(1).map(({ lineNo, cells }) => {
    const record = { __lineNo: lineNo };
    headers.forEach((key, idx) => { record[key] = String(cells[idx] ?? '').trim(); });
    return record;
  });
}

// 兼容带引号的 CSV 行并精准保留原始文件行号，空行与 # 注释行不导致行号漂移
function parseCsvWithLineNumbers(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const records = [];
  let row = [];
  let field = '';
  let quoted = false;
  let lineNo = 1;
  let rowStartLine = 1;

  const pushRow = () => {
    const nonBlank = row.some(cell => String(cell).trim());
    const firstTrim = String(row[0] || '').trim();
    if (nonBlank && !firstTrim.startsWith('#')) {
      records.push({ lineNo: rowStartLine, cells: row });
    }
    row = [];
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (row.length === 0 && field === '' && !quoted) rowStartLine = lineNo;
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i += 1; }
        else quoted = false;
      } else {
        if (ch === '\n') lineNo += 1;
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      pushRow();
      lineNo += 1;
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    pushRow();
  }
  if (!records.length) return [];
  const headers = records[0].cells.map(canonicalHeader);
  return records.slice(1).map(({ lineNo: num, cells }) => {
    const record = { __lineNo: num };
    headers.forEach((key, idx) => { record[key] = String(cells[idx] ?? '').trim(); });
    return record;
  });
}

export function parseTeamImportText(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const rawLines = source.split(/\r?\n/);
  const firstContentLine = rawLines.find(item => item.trim() && !item.trim().startsWith('#')) || '';
  if (!firstContentLine) return [];
  if (firstContentLine.includes('\t') && !firstContentLine.includes(',')) {
    return parseTsv(source);
  }
  const rows = parseCsvWithLineNumbers(source);
  return rows.length ? rows : parseCsv(source);
}

function normalizeStatusInput(raw) {
  const key = String(raw || '').trim().toLowerCase();
  if (STATUS_ALIASES.has(key)) return { value: STATUS_ALIASES.get(key), error: null };
  return { value: null, error: `状态不支持：${raw}（可填 ok / warming / suspended / dead / paused 等）` };
}

export function previewTeamImport(db, text, { selfOwnerName = DEFAULT_SELF, now = new Date() } = {}) {
  const today = shanghaiDate(now);
  const records = parseTeamImportText(text);
  const existingMap = new Map(
    db.prepare('SELECT * FROM watchlist').all().map(row => [row.handle.toLowerCase(), row]),
  );
  const seen = new Set();
  const items = [];
  const summary = {
    totalRows: records.length,
    createCount: 0,
    updateCount: 0,
    linkPersonalCount: 0,
    errorCount: 0,
    duplicateCount: 0,
  };

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const lineNo = rec.__lineNo || (i + 2);
    const errors = [];
    const handle = cleanHandleInput(rec.handle);
    if (!handle) errors.push('用户名必填且只能包含字母、数字、下划线（最长 15 位）');

    const owner = String(rec.owner || '').trim().slice(0, 32);
    if (!owner) errors.push('归属成员必填');

    const accountType = String(rec.account_type || '').trim().slice(0, 40);
    if (!accountType) errors.push('账号类型必填');

    const displayName = String(rec.display_name || '').trim().slice(0, 40);
    const note = String(rec.note || '').trim().slice(0, 200);
    const tags = serializeTags(rec.tags || '');
    const added = normalizeAddedAt(rec.added_at, today);
    if (added.error) errors.push(added.error);

    const statusNorm = normalizeStatusInput(rec.status || '');
    if (statusNorm.error) errors.push(statusNorm.error);
    if (statusNorm.value === 'removed') {
      errors.push('导入不支持直接设为已移出，请在团队名单页使用「移出团队」操作');
    }

    if (errors.length) {
      summary.errorCount += 1;
      items.push({ lineNo, action: 'error', rawHandle: rec.handle || '', handle, owner, accountType, errors });
      continue;
    }

    const key = handle.toLowerCase();
    if (seen.has(key)) {
      summary.duplicateCount += 1;
      items.push({ lineNo, action: 'duplicate', rawHandle: rec.handle || '', handle, owner, accountType, errors: ['导入文件内重复账号，已跳过'] });
      continue;
    }
    seen.add(key);

    const existing = existingMap.get(key);
    if (existing && existing.list === 'benchmark' && existing.status !== 'removed') {
      summary.errorCount += 1;
      items.push({
        lineNo,
        action: 'error',
        rawHandle: rec.handle || '',
        handle,
        owner,
        accountType,
        errors: ['该账号在个人对标名单中，为防口径冲突已跳过；如需转入团队请先在个人名单移出'],
      });
      continue;
    }
    if (existing && existing.list === 'matrix' && existing.status !== 'removed' && statusNorm.value && INACTIVE_STATUSES.has(statusNorm.value)) {
      summary.errorCount += 1;
      items.push({
        lineNo,
        action: 'error',
        rawHandle: rec.handle || '',
        handle,
        owner,
        accountType,
        errors: ['该账号为个人矩阵号，导入不支持将其置为暂搁/归档，以免影响个人版'],
      });
      continue;
    }

    let action = 'create';
    if (existing && existing.list === 'matrix' && existing.status !== 'removed') {
      action = 'link_personal';
      summary.linkPersonalCount += 1;
    } else if (existing && existing.list === 'team' && existing.status !== 'removed') {
      action = 'update';
      summary.updateCount += 1;
    } else {
      summary.createCount += 1;
    }

    items.push({
      lineNo,
      action,
      handle,
      owner: owner || selfOwnerName,
      accountType,
      displayName,
      addedAt: added.value,
      hasExplicitAddedAt: Boolean(String(rec.added_at || '').trim()),
      tags,
      status: statusNorm.value,
      note,
      errors: [],
    });
  }

  return { summary, items };
}

function logTeamChange(db, { at, by, action, handle, before, after }) {
  db.prepare('INSERT INTO watchlist_log (at, by, action, handle, before_json, after_json) VALUES (?,?,?,?,?,?)')
    .run(at, by, action, handle, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null);
}

function statusMetaForWrite(statusInput, existing = null) {
  if (!statusInput) {
    if (existing && existing.status && existing.status !== 'removed') {
      return { status: existing.status, enabled: existing.enabled, detail: existing.status_detail || '' };
    }
    return { status: 'pending', enabled: 1, detail: '待核验' };
  }
  if (statusInput === 'ok') {
    const next = existing?.last_ok_at ? 'ok' : 'pending';
    return { status: next, enabled: 1, detail: next === 'ok' ? '' : '待核验' };
  }
  const meta = STATUS_REGISTRY[statusInput];
  if (meta) {
    return { status: statusInput, enabled: meta.enabled, detail: meta.detail };
  }
  return { status: 'pending', enabled: 1, detail: '待核验' };
}

export function commitTeamImport(db, text, { selfOwnerName = DEFAULT_SELF, by = 'team-import', now = new Date() } = {}) {
  const preview = previewTeamImport(db, text, { selfOwnerName, now });
  const nowIso = now.toISOString();
  const createdHandles = [];
  const updatedHandles = [];
  const linkedPersonalHandles = [];

  transaction(db, () => {
    for (const item of preview.items) {
      if (item.action === 'error' || item.action === 'duplicate') continue;
      const existing = db.prepare('SELECT * FROM watchlist WHERE handle=? COLLATE NOCASE').get(item.handle);

      if (item.action === 'link_personal' && existing) {
        // 关联个人矩阵号：保留 list='matrix' 与个人已有的显示名/备注/分组（原值为空时才补全），不污染个人版
        const nextAddedAt = item.hasExplicitAddedAt ? item.addedAt : (existing.added_at || item.addedAt);
        const nextName = existing.display_name || item.displayName || '';
        const nextNote = existing.note || item.note || '';
        const nextGroup = existing.group || item.accountType || '';
        const nextTags = item.tags || existing.tags || '';
        const st = (item.status && !INACTIVE_STATUSES.has(item.status))
          ? statusMetaForWrite(item.status, existing)
          : { status: existing.status || 'pending', enabled: existing.enabled ?? 1, detail: existing.status_detail || '' };
        db.prepare(`
          UPDATE watchlist
          SET owner=?, "group"=?, display_name=?, added_at=?, tags=?, note=?, enabled=?, status=?, status_detail=?, in_team=1, updated_at=?, updated_by=?
          WHERE handle=?
        `).run(item.owner, nextGroup, nextName, nextAddedAt, nextTags, nextNote, st.enabled, st.status, st.detail, nowIso, by, existing.handle);
        logTeamChange(db, { at: nowIso, by, action: 'team_link', handle: existing.handle, before: existing, after: item });
        linkedPersonalHandles.push(existing.handle);
        continue;
      }

      if (existing) {
        const st = statusMetaForWrite(item.status, existing);
        const nextAddedAt = item.hasExplicitAddedAt ? item.addedAt : (existing.added_at || item.addedAt);
        const nextName = item.displayName || existing.display_name || '';
        const nextNote = item.note !== '' ? item.note : (existing.note || '');
        const nextTags = item.tags !== '' ? item.tags : (existing.tags || '');
        const nextList = existing.list === 'matrix' ? 'matrix' : 'team';
        db.prepare(`
          UPDATE watchlist
          SET list=?, owner=?, "group"=?, display_name=?, added_at=?, tags=?, note=?, enabled=?, status=?, status_detail=?, in_team=1, updated_at=?, updated_by=?
          WHERE handle=?
        `).run(nextList, item.owner, item.accountType, nextName, nextAddedAt, nextTags, nextNote, st.enabled, st.status, st.detail, nowIso, by, existing.handle);
        logTeamChange(db, { at: nowIso, by, action: existing.status === 'removed' ? 'team_restore' : 'team_update', handle: existing.handle, before: existing, after: item });
        if (existing.status === 'removed') createdHandles.push(existing.handle);
        else updatedHandles.push(existing.handle);
        continue;
      }

      const st = statusMetaForWrite(item.status, null);
      db.prepare(`
        INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, fail_streak, owner, added_at, tags, in_team, updated_at, updated_by)
        VALUES (?, 'team', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, ?, ?)
      `).run(
        item.handle,
        item.accountType,
        item.displayName,
        st.enabled,
        item.note,
        st.status,
        st.detail,
        item.owner,
        item.addedAt,
        item.tags,
        nowIso,
        by,
      );
      logTeamChange(db, { at: nowIso, by, action: 'team_add', handle: item.handle, after: item });
      createdHandles.push(item.handle);
    }
  });

  return {
    summary: preview.summary,
    createdHandles,
    updatedHandles,
    linkedPersonalHandles,
    errors: preview.items.filter(item => item.action === 'error' || item.action === 'duplicate'),
  };
}

export function loadRawTeamRows(db, { includeInactive = false, includeRemoved = false } = {}) {
  const statusClause = includeRemoved ? '' : `IFNULL(status, '') != 'removed' AND `;
  const rows = db.prepare(`
    SELECT * FROM watchlist
    WHERE ${statusClause}(list = 'team' OR (list = 'matrix' AND IFNULL(in_team, 1) = 1))
    ORDER BY owner, "group", handle
  `).all();
  if (includeInactive || includeRemoved) return rows;
  return rows.filter(row => classifyAccountHealth(row).isManaged);
}

function buildTeamAccountDataset(db, {
  selfOwnerName = DEFAULT_SELF,
  owner = '',
  accountType = '',
  health = 'all',
  search = '',
  includeInactive = true,
  includeRemoved = false,
} = {}) {
  // 始终读取含 removed 的清单，保证顶部「已移出归档 (N)」角标准确，不再在其他 Tab 下恒显示 0
  const allRows = loadRawTeamRows(db, { includeInactive, includeRemoved: true }).map(row => {
    const h = classifyAccountHealth(row);
    const ownerName = effectiveOwner(row, selfOwnerName);
    const typeName = effectiveAccountType(row);
    return {
      handle: row.handle,
      list: row.list,
      isPersonal: row.list === 'matrix',
      owner: ownerName,
      accountType: typeName,
      displayName: row.display_name || '',
      addedAt: row.added_at || '',
      tags: normalizeTagsList(row.tags || ''),
      tagsText: formatTagsForCsv(row.tags || ''),
      status: row.status || 'pending',
      statusDetail: row.status_detail || '',
      enabled: row.enabled !== 0,
      inTeam: row.in_team !== 0,
      note: row.note || '',
      lastOkAt: row.last_ok_at || null,
      searchVisible: row.search_visible ?? null,
      health: h.bucket,
      healthLabel: h.label,
      healthReasons: h.reasons,
      isAbnormal: h.isAbnormal,
      isManaged: h.isManaged,
    };
  });

  const nonRemoved = allRows.filter(r => r.status !== 'removed');
  const owners = [...new Set(nonRemoved.map(r => r.owner))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const accountTypes = [...new Set(nonRemoved.map(r => r.accountType))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const counts = { all: 0, managed: 0, active: 0, warming: 0, frozen: 0, abnormal: 0, inactive: 0, removed: 0 };
  for (const r of allRows) {
    if (r.status === 'removed') {
      counts.removed += 1;
      continue;
    }
    counts.all += 1;
    if (r.isManaged) counts.managed += 1;
    if (r.isAbnormal) counts.abnormal += 1;
    if (r.health !== 'abnormal' && counts[r.health] !== undefined) counts[r.health] += 1;
  }

  const q = String(search || '').trim().toLowerCase();
  const filtered = allRows.filter(r => {
    if (health === 'removed') {
      if (r.status !== 'removed') return false;
    } else if (!includeRemoved && r.status === 'removed') {
      return false;
    }
    if (owner && owner !== 'all' && r.owner !== owner) return false;
    if (accountType && accountType !== 'all' && r.accountType !== accountType) return false;
    if (health && health !== 'all' && health !== 'removed') {
      if (health === 'managed') {
        if (!r.isManaged) return false;
      } else if (health === 'abnormal') {
        if (!r.isAbnormal) return false;
      } else if (r.health !== health) {
        return false;
      }
    }
    if (q) {
      const hay = `${r.handle} ${r.displayName} ${r.owner} ${r.accountType} ${r.tagsText} ${r.note}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return { filtered, counts, facets: { owners, accountTypes } };
}

export function listTeamAccounts(db, options = {}) {
  const { page = 1, pageSize = 50 } = options;
  const { filtered, counts, facets } = buildTeamAccountDataset(db, options);
  const safeSize = Math.max(1, Math.min(500, Math.round(Number(pageSize) || 50)));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Math.max(1, Math.min(totalPages, Math.round(Number(page) || 1)));
  const start = (safePage - 1) * safeSize;
  const rows = filtered.slice(start, start + safeSize);

  return {
    rows,
    total,
    page: safePage,
    pageSize: safeSize,
    totalPages,
    counts,
    facets,
  };
}

// 全量导出（无 500 条分页截断），且保留合法 account_type 与状态，保证 100% 无损复导
export function exportTeamAccountsCsv(db, filters = {}) {
  const { filtered } = buildTeamAccountDataset(db, filters);
  const body = filtered.map(r => line(TEAM_CSV_COLUMNS, {
    handle: r.handle,
    owner: r.owner,
    account_type: r.accountType || '未分类',
    display_name: r.displayName,
    added_at: r.addedAt,
    tags: r.tagsText,
    status: r.status || 'ok',
    note: r.note,
  }));
  return `\uFEFF${[TEAM_CSV_COLUMNS.join(','), ...body].join('\r\n')}\r\n`;
}

export function addTeamAccount(db, input = {}, { selfOwnerName = DEFAULT_SELF, by = 'team-page', now = new Date() } = {}) {
  const handle = cleanHandleInput(input.handle);
  if (!handle) throw new Error('账号只能是字母、数字和下划线，最长 15 位');
  const owner = String(input.owner || selfOwnerName || DEFAULT_SELF).trim().slice(0, 32);
  if (!owner) throw new Error('归属成员不能为空');
  const accountType = String(input.account_type ?? input.group ?? '').trim().slice(0, 40);
  if (!accountType) throw new Error('账号类型不能为空');
  const added = normalizeAddedAt(input.added_at, shanghaiDate(now));
  if (added.error) throw new Error(added.error);
  const stNorm = normalizeStatusInput(input.status || '');
  if (stNorm.error) throw new Error(stNorm.error);

  const existing = db.prepare('SELECT * FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
  if (existing && existing.status !== 'removed') {
    if (existing.list === 'benchmark') throw new Error('该账号在个人对标名单中，请先在个人名单移出后再加入团队');
    if (existing.list === 'team') throw new Error('这个账号已经在团队名单里');
    if (existing.list === 'matrix' && existing.in_team !== 0) throw new Error('这个账号已在个人矩阵并自动计入团队');
  }

  const nowIso = now.toISOString();
  const displayName = String(input.display_name || '').trim().slice(0, 40);
  const tags = serializeTags(input.tags || '');
  const note = String(input.note || '').trim().slice(0, 200);
  const st = statusMetaForWrite(stNorm.value, existing);

  transaction(db, () => {
    if (existing) {
      const nextList = existing.list === 'matrix' ? 'matrix' : 'team';
      db.prepare(`
        UPDATE watchlist
        SET list=?, owner=?, "group"=?, display_name=?, added_at=?, tags=?, note=?, enabled=?, status=?, status_detail=?, in_team=1, updated_at=?, updated_by=?
        WHERE handle=?
      `).run(nextList, owner, accountType, displayName || existing.display_name || '', added.value, tags, note, st.enabled, st.status, st.detail, nowIso, by, existing.handle);
      logTeamChange(db, { at: nowIso, by, action: 'team_restore', handle: existing.handle, before: existing, after: { owner, accountType, displayName, tags, status: st.status } });
    } else {
      db.prepare(`
        INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, fail_streak, owner, added_at, tags, in_team, updated_at, updated_by)
        VALUES (?, 'team', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, ?, ?)
      `).run(handle, accountType, displayName, st.enabled, note, st.status, st.detail, owner, added.value, tags, nowIso, by);
      logTeamChange(db, { at: nowIso, by, action: 'team_add', handle, after: { owner, accountType, displayName, tags, status: st.status } });
    }
  });
  return { handle, owner, accountType };
}

export function updateTeamAccount(db, handle, patch = {}, { by = 'team-page', now = new Date() } = {}) {
  const row = db.prepare('SELECT * FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
  if (!row || row.status === 'removed') throw new Error('团队名单里没有这个账号');
  if (row.list === 'benchmark') throw new Error('个人对标账号不支持在团队名单中修改');

  const nextOwner = patch.owner !== undefined ? String(patch.owner || '').trim().slice(0, 32) : (row.owner || '');
  const nextGroup = (patch.account_type !== undefined || patch.group !== undefined)
    ? String(patch.account_type ?? patch.group ?? '').trim().slice(0, 40)
    : (row.group || '');
  const nextName = patch.display_name !== undefined ? String(patch.display_name || '').trim().slice(0, 40) : (row.display_name || '');
  const nextTags = patch.tags !== undefined ? serializeTags(patch.tags) : (row.tags || '');
  const nextNote = patch.note !== undefined ? String(patch.note || '').trim().slice(0, 200) : (row.note || '');
  // PRD §2.1：list='team' 恒为 in_team=1，仅个人矩阵号（matrix）可切 in_team=0
  const nextInTeam = row.list === 'team'
    ? 1
    : (patch.in_team !== undefined ? (patch.in_team ? 1 : 0) : (row.in_team ?? 1));

  let nextAddedAt = row.added_at || '';
  if (patch.added_at !== undefined) {
    const added = normalizeAddedAt(patch.added_at, '');
    if (added.error) throw new Error(added.error);
    nextAddedAt = added.value;
  }

  let st = { status: row.status || 'pending', enabled: row.enabled ?? 1, detail: row.status_detail || '' };
  if (patch.status !== undefined && String(patch.status).trim() !== '') {
    const stNorm = normalizeStatusInput(patch.status);
    if (stNorm.error) throw new Error(stNorm.error);
    if (stNorm.value === 'removed') {
      throw new Error('请使用「移出团队」操作移除账号，不支持直接修改状态为已移出');
    }
    if (row.list === 'matrix' && INACTIVE_STATUSES.has(stNorm.value)) {
      throw new Error('个人矩阵号请到个人版暂停/移出，或使用「移出团队」解除团队关联（避免污染个人版）');
    }
    st = statusMetaForWrite(stNorm.value, row);
  }

  const nowIso = now.toISOString();
  transaction(db, () => {
    db.prepare(`
      UPDATE watchlist
      SET owner=?, "group"=?, display_name=?, added_at=?, tags=?, note=?, in_team=?, enabled=?, status=?, status_detail=?, updated_at=?, updated_by=?
      WHERE handle=?
    `).run(nextOwner, nextGroup, nextName, nextAddedAt, nextTags, nextNote, nextInTeam, st.enabled, st.status, st.detail, nowIso, by, row.handle);
    logTeamChange(db, {
      at: nowIso,
      by,
      action: 'team_edit',
      handle: row.handle,
      before: { owner: row.owner, group: row.group, display_name: row.display_name, added_at: row.added_at, tags: row.tags, status: row.status, in_team: row.in_team },
      after: { owner: nextOwner, group: nextGroup, display_name: nextName, added_at: nextAddedAt, tags: nextTags, status: st.status, in_team: nextInTeam },
    });
  });

  return { handle: row.handle, owner: nextOwner, accountType: nextGroup, displayName: nextName, addedAt: nextAddedAt, tags: normalizeTagsList(nextTags), status: st.status, inTeam: Boolean(nextInTeam) };
}

export function batchUpdateTeamAccounts(db, payload = {}, { by = 'team-batch', now = new Date() } = {}) {
  const rawHandles = Array.isArray(payload.handles) ? payload.handles.map(cleanHandleInput).filter(Boolean) : [];
  const seenHandles = new Set();
  const handles = [];
  for (const h of rawHandles) {
    const key = h.toLowerCase();
    if (seenHandles.has(key)) continue;
    seenHandles.add(key);
    handles.push(h);
  }
  if (!handles.length) throw new Error('请先选择至少一个账号');
  const action = String(payload.action || 'edit');
  const nowIso = now.toISOString();
  let affected = 0;

  transaction(db, () => {
    for (const handle of handles) {
      const row = db.prepare('SELECT * FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
      if (!row || row.status === 'removed' || row.list === 'benchmark') continue;
      if (action === 'remove') {
        if (row.list === 'matrix') {
          // 个人矩阵号移出团队只设 in_team=0，绝不影响个人版！
          db.prepare(`UPDATE watchlist SET in_team=0, updated_at=?, updated_by=? WHERE handle=?`).run(nowIso, by, row.handle);
          logTeamChange(db, { at: nowIso, by, action: 'team_unlink', handle: row.handle, before: { in_team: row.in_team }, after: { in_team: 0 } });
        } else {
          db.prepare(`UPDATE watchlist SET enabled=0, status='removed', status_detail='已从团队移出', updated_at=?, updated_by=? WHERE handle=?`).run(nowIso, by, row.handle);
          logTeamChange(db, { at: nowIso, by, action: 'team_remove', handle: row.handle, before: row, after: { status: 'removed', enabled: 0 } });
        }
        affected += 1;
        continue;
      }
      const patch = {};
      if (payload.owner !== undefined && String(payload.owner).trim()) patch.owner = payload.owner;
      if (payload.account_type !== undefined && String(payload.account_type).trim()) patch.account_type = payload.account_type;
      if (payload.tags !== undefined) patch.tags = payload.tags;
      if (payload.status !== undefined && String(payload.status).trim()) {
        const stNorm = normalizeStatusInput(payload.status);
        if (stNorm.error) throw new Error(stNorm.error);
        if (stNorm.value === 'removed') throw new Error('批量移出请点击「批量移出团队」按钮');
        // 批量修改包含个人矩阵号时，拒绝将个人矩阵号静默暂搁/归档
        if (!(row.list === 'matrix' && INACTIVE_STATUSES.has(stNorm.value))) {
          patch.status = payload.status;
        } else if (!Object.keys(patch).length) {
          continue;
        }
      }
      if (!Object.keys(patch).length) continue;
      updateTeamAccount(db, row.handle, patch, { by, now });
      affected += 1;
    }
  });

  return { affected, action };
}
