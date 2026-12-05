// 名单的唯一记录在数据库。CSV 是镜像：页面改完立刻导出，文件改了再导回。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { line } from './csv.mjs';
import { shanghaiDate } from './dates.mjs';
import { transaction } from './db.mjs';
import { normalizeHandle, sameHandle } from './handle.mjs';

const COLUMNS = ['handle', 'list', 'group', 'display_name', 'enabled', 'note'];
const SEED_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../seeds/watchlist.csv');
const BENCHMARK_CAP = 120;

export function csvPath(dataDir) {
  return path.join(dataDir, 'watchlist.csv');
}

function statePath(dataDir) {
  return path.join(dataDir, 'watchlist.state.json');
}

function noticesPath(dataDir) {
  return path.join(dataDir, 'notices.json');
}

export function readNotices(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(noticesPath(dataDir), 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function addNotice(dataDir, notice) {
  const notices = readNotices(dataDir);
  const text = String(notice.text || '');
  if (!text || notices.some(item => item.text === text)) return notices;
  notices.push({ level: notice.level || 'warn', code: notice.code || 'notice', text, at: new Date().toISOString() });
  fs.writeFileSync(noticesPath(dataDir), `${JSON.stringify(notices, null, 2)}\n`);
  return notices;
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text || '').replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1; }
        else quoted = false;
      } else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (char !== '\r') field += char;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return [];
  const header = rows[0].map(item => item.trim());
  return rows.slice(1).filter(cells => cells.some(item => String(item).trim())).map(cells => {
    const record = {};
    header.forEach((key, index) => { record[key] = cells[index] ?? ''; });
    return record;
  });
}

export function readSeedRows() {
  return parseCsv(fs.readFileSync(SEED_PATH, 'utf8'));
}

function hashText(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function readState(dataDir) {
  try { return JSON.parse(fs.readFileSync(statePath(dataDir), 'utf8')); }
  catch { return { csvHash: null, tableStamp: null }; }
}

function writeState(dataDir, state) {
  fs.writeFileSync(statePath(dataDir), `${JSON.stringify(state)}\n`);
}

function tableStamp(db) {
  return db.prepare(`SELECT MAX(updated_at) AS stamp FROM watchlist WHERE list IN ('matrix','benchmark')`).get()?.stamp || '';
}

export function listWatch(db) {
  return db.prepare(`SELECT * FROM watchlist WHERE list IN ('matrix','benchmark') ORDER BY CASE WHEN list='matrix' THEN 0 ELSE 1 END, handle`).all();
}

export function renderWatchlistCsv(rows) {
  const body = rows.map(row => line(COLUMNS, {
    handle: row.handle,
    list: row.list,
    group: row.group || '',
    display_name: row.display_name || '',
    enabled: row.enabled ? 1 : 0,
    note: row.note || '',
  }));
  return [COLUMNS.join(','), ...body].join('\r\n') + '\r\n';
}

export function exportCsv(db, dataDir) {
  const text = renderWatchlistCsv(listWatch(db));
  const file = csvPath(dataDir);
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, text);
  fs.renameSync(temp, file);
  writeState(dataDir, { csvHash: hashText(text), tableStamp: tableStamp(db) });
  return file;
}

function benchmarkCount(db, exceptHandle) {
  return db.prepare(`SELECT COUNT(*) AS n FROM watchlist WHERE list='benchmark' AND enabled=1 AND IFNULL(status,'')!='removed' AND handle!=? COLLATE NOCASE`).get(exceptHandle || '').n;
}

export function normalizeEntry(input, db, { allowExisting = false } = {}) {
  const handle = normalizeHandle(String(input.handle || '').replace(/\s+/g, ''));
  if (!handle) return { error: '账号只能是字母、数字和下划线，最长 15 位' };
  const list = String(input.list || '').trim();
  if (list !== 'matrix' && list !== 'benchmark') return { error: '名单填写不对' };
  const existing = db.prepare('SELECT handle, status FROM watchlist WHERE handle=?').get(handle);
  if (existing && !allowExisting && existing.status !== 'removed') return { error: '这个账号已经在名单里' };
  const enabled = input.enabled === 0 || input.enabled === '0' || input.enabled === false ? 0 : 1;
  if (list === 'benchmark' && enabled) {
    if (benchmarkCount(db, handle) >= BENCHMARK_CAP) return { error: '对标号已满，不能再加' };
  }
  const rawGroup = String(input.group || '').trim().slice(0, 40);
  const group = list === 'benchmark' && (!rawGroup || rawGroup === '参考' || rawGroup === '对标参考') ? '对标' : rawGroup;
  return {
    handle,
    list,
    group,
    display_name: String(input.display_name || '').trim().slice(0, 40),
    note: String(input.note || '').trim().slice(0, 200),
    enabled,
  };
}

function logChange(db, { at, by, action, handle, before, after }) {
  db.prepare('INSERT INTO watchlist_log (at, by, action, handle, before_json, after_json) VALUES (?,?,?,?,?,?)')
    .run(at, by, action, handle, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null);
}

export function addAccount(db, dataDir, input, by = 'page') {
  const now = new Date().toISOString();
  const today = shanghaiDate(new Date());
  const entry = normalizeEntry(input, db);
  if (entry.error) throw new Error(entry.error);
  const inTeam = entry.list === 'benchmark' ? 0 : 1;
  transaction(db, () => {
    const existing = db.prepare('SELECT * FROM watchlist WHERE handle=?').get(entry.handle);
    if (existing) {
      db.prepare(`UPDATE watchlist SET list=?, "group"=?, display_name=?, note=?, enabled=1, status='pending', status_detail='待核验', added_at=COALESCE(NULLIF(added_at,''), ?), in_team=?, updated_at=?, updated_by=? WHERE handle=?`)
        .run(entry.list, entry.group, entry.display_name, entry.note, today, inTeam, now, by, existing.handle);
      logChange(db, { at: now, by, action: 'restore', handle: existing.handle, before: existing, after: entry });
    } else {
      db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, fail_streak, added_at, in_team, updated_at, updated_by)
        VALUES (?,?,?,?,?,?, 'pending', '待核验', 0, ?, ?, ?, ?)`).run(entry.handle, entry.list, entry.group, entry.display_name, entry.enabled, entry.note, today, inTeam, now, by);
      logChange(db, { at: now, by, action: 'add', handle: entry.handle, after: entry });
    }
  });
  exportCsv(db, dataDir);
  return { handle: entry.handle };
}

export function setEnabled(db, dataDir, handle, enabled, by = 'page') {
  const now = new Date().toISOString();
  const row = db.prepare('SELECT * FROM watchlist WHERE handle=?').get(handle);
  if (!row) throw new Error('名单里没有这个账号');
  if (row.status === 'removed') throw new Error('已移出的账号要重新添加');
  const next = enabled ? 1 : 0;
  if (next && row.list === 'benchmark' && !row.enabled && benchmarkCount(db, row.handle) >= BENCHMARK_CAP) {
    throw new Error('对标号已满，不能再加');
  }
  transaction(db, () => {
    db.prepare(`UPDATE watchlist SET enabled=?, updated_at=?, updated_by=? WHERE handle=?`).run(next, now, by, row.handle);
    logChange(db, { at: now, by, action: next ? 'enable' : 'disable', handle: row.handle, before: { enabled: row.enabled }, after: { enabled: next } });
  });
  exportCsv(db, dataDir);
  return { handle: row.handle, enabled: Boolean(next) };
}

export function removeAccount(db, dataDir, handle, { confirm = false, by = 'page' } = {}) {
  if (confirm !== true) throw new Error('移出名单需要确认');
  const now = new Date().toISOString();
  const row = db.prepare('SELECT * FROM watchlist WHERE handle=?').get(handle);
  if (!row) throw new Error('名单里没有这个账号');
  transaction(db, () => {
    db.prepare(`UPDATE watchlist SET enabled=0, status='removed', status_detail='已移出', updated_at=?, updated_by=? WHERE handle=?`).run(now, by, row.handle);
    logChange(db, { at: now, by, action: 'remove', handle: row.handle, before: row, after: { status: 'removed', enabled: 0 } });
  });
  exportCsv(db, dataDir);
  return { handle: row.handle, status: 'removed' };
}

function upsertFromCsv(db, entry, now) {
  const today = shanghaiDate(new Date(now));
  const existing = db.prepare('SELECT * FROM watchlist WHERE handle=?').get(entry.handle);
  if (!existing) {
    const inTeam = entry.list === 'benchmark' ? 0 : 1;
    db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, fail_streak, added_at, in_team, updated_at, updated_by)
      VALUES (?,?,?,?,?,?, 'pending', '待核验', 0, ?, ?, ?, 'csv')`).run(entry.handle, entry.list, entry.group, entry.display_name, entry.enabled, entry.note, today, inTeam, now);
    logChange(db, { at: now, by: 'csv', action: 'add', handle: entry.handle, after: entry });
    return;
  }
  // 若该账号原本是团队号，不在个人 CSV 里静默降级/覆写
  if (existing.list === 'team') return;
  // 保留个人矩阵号已主动解绑团队（in_team=0）的状态；仅当切为对标时置 0、从对标切回矩阵时置 1
  const nextInTeam = entry.list === 'benchmark' ? 0 : (existing.list === 'benchmark' ? 1 : (existing.in_team ?? 1));
  db.prepare(`UPDATE watchlist SET list=?, "group"=?, display_name=?, enabled=?, note=?, in_team=?, added_at=COALESCE(NULLIF(added_at,''), ?), updated_at=?, updated_by='csv' WHERE handle=?`)
    .run(entry.list, entry.group, entry.display_name, entry.enabled, entry.note, nextInTeam, today, now, existing.handle);
  if (existing.status === 'removed' && entry.enabled) {
    db.prepare(`UPDATE watchlist SET status='pending', status_detail='待核验' WHERE handle=?`).run(existing.handle);
  }
  logChange(db, { at: now, by: 'csv', action: 'sync', handle: existing.handle, before: existing, after: entry });
}

export function applyCsvText(db, text) {
  const now = new Date().toISOString();
  const records = parseCsv(text);
  const errors = [];
  const seen = new Set();
  transaction(db, () => {
    for (const record of records) {
      const entry = normalizeEntry(record, db, { allowExisting: true });
      if (entry.error) { errors.push({ handle: record.handle || '', error: entry.error }); continue; }
      const key = entry.handle.toLowerCase();
      if (seen.has(key)) { errors.push({ handle: entry.handle, error: '重复' }); continue; }
      seen.add(key);
      upsertFromCsv(db, entry, now);
    }
    for (const row of listWatch(db)) {
      if (!seen.has(row.handle.toLowerCase()) && row.enabled) {
        db.prepare(`UPDATE watchlist SET enabled=0, updated_at=?, updated_by='csv' WHERE handle=?`).run(now, row.handle);
        logChange(db, { at: now, by: 'csv', action: 'disable', handle: row.handle, before: { enabled: 1 }, after: { enabled: 0 } });
      }
    }
  });
  return { errors };
}

export function syncWatchlist(db, dataDir) {
  const file = csvPath(dataDir);
  if (!fs.existsSync(file)) {
    exportCsv(db, dataDir);
    return { action: 'export' };
  }
  const text = fs.readFileSync(file, 'utf8');
  const currentHash = hashText(text);
  const state = readState(dataDir);
  const stamp = tableStamp(db);
  if (state.csvHash === currentHash) return { action: 'same' };
  if (state.csvHash && state.tableStamp && state.tableStamp !== stamp) {
    const stampName = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const conflict = path.join(dataDir, `watchlist.conflict-${stampName}.csv`);
    fs.writeFileSync(conflict, text);
    exportCsv(db, dataDir);
    addNotice(dataDir, { level: 'warn', code: 'watchlist-conflict', text: '名单和页面同时改过，已按数据库为准。' });
    return { action: 'conflict', file: conflict };
  }
  const applied = applyCsvText(db, text);
  exportCsv(db, dataDir);
  return { action: 'import', errors: applied.errors };
}

export function importSeed(db, dataDir) {
  const rows = readSeedRows();
  const now = new Date().toISOString();
  const today = shanghaiDate(new Date());
  transaction(db, () => {
    for (const record of rows) {
      const entry = normalizeEntry(record, db, { allowExisting: true });
      if (entry.error) continue;
      const existing = db.prepare('SELECT handle FROM watchlist WHERE handle=?').get(entry.handle);
      if (existing) continue;
      const inTeam = entry.list === 'benchmark' ? 0 : 1;
      db.prepare(`INSERT INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, fail_streak, added_at, in_team, updated_at, updated_by)
        VALUES (?,?,?,?,?,?, 'pending', '待核验', 0, ?, ?, ?, 'seed')`).run(entry.handle, entry.list, entry.group, entry.display_name, entry.enabled, entry.note, today, inTeam, now);
      logChange(db, { at: now, by: 'seed', action: 'add', handle: entry.handle, after: entry });
    }
  });
  if (dataDir) exportCsv(db, dataDir);
  return listWatch(db);
}

export function seedIfNew(db, dataDir, existed) {
  if (existed) return false;
  importSeed(db, dataDir);
  return true;
}

export function renameHandle(db, from, to, now = new Date().toISOString()) {
  const stored = normalizeHandle(to);
  if (!stored) return { ok: false, reason: '新名字格式不对' };
  const current = db.prepare('SELECT * FROM watchlist WHERE handle=?').get(from);
  if (!current) return { ok: false, reason: '原来的账号不在名单里' };
  if (sameHandle(current.handle, stored)) return { ok: true, from: current.handle, to: current.handle, same: true };
  const taken = db.prepare('SELECT handle FROM watchlist WHERE handle=?').get(stored);
  if (taken && !sameHandle(taken.handle, current.handle)) return { ok: false, reason: '新名字已经在名单里' };
  transaction(db, () => {
    for (const post of db.prepare('SELECT post_id FROM posts WHERE handle=?').all(current.handle)) {
      db.prepare('UPDATE posts SET handle=?, url=? WHERE post_id=?').run(stored, `https://x.com/${stored}/status/${post.post_id}`, post.post_id);
    }
    db.prepare('UPDATE account_snapshots SET handle=? WHERE handle=?').run(stored, current.handle);
    db.prepare(`UPDATE watchlist SET handle=?, status='renamed', status_detail=?, fail_streak=0, last_ok_at=?, updated_at=?, updated_by='ingest' WHERE handle=?`)
      .run(stored, `由 @${current.handle} 改名`, now, now, current.handle);
    logChange(db, { at: now, by: 'ingest', action: 'rename', handle: stored, before: { handle: current.handle }, after: { handle: stored } });
  });
  return { ok: true, from: current.handle, to: stored };
}

export function markChecking(db, handle) {
  const row = db.prepare('SELECT handle, status FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
  if (!row || row.status === 'removed') throw new Error('名单里没有这个账号');
  const now = new Date().toISOString();
  db.prepare(`UPDATE watchlist SET status='checking', status_detail='正在检测账号状态…', updated_at=?, updated_by='page' WHERE handle=?`)
    .run(now, row.handle);
  return { handle: row.handle, status: 'checking' };
}

export function setLifecycle(db, dataDir, handle, state, reason = '', by = 'page') {
  const row = db.prepare('SELECT * FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
  if (!row) throw new Error('名单里没有这个账号');
  if (row.status === 'removed') throw new Error('已移出的账号请重新添加');
  const now = new Date().toISOString();
  const detailText = String(reason || '').trim().slice(0, 140);
  if (state === 'paused' || state === 'archived') {
    const fallback = state === 'archived' ? '已归档，保留历史数据' : '已暂搁，保留历史数据';
    const detail = detailText || fallback;
    transaction(db, () => {
      db.prepare(`UPDATE watchlist SET enabled=0, status=?, status_detail=?, updated_at=?, updated_by=? WHERE handle=?`)
        .run(state, detail, now, by, row.handle);
      logChange(db, { at: now, by, action: state, handle: row.handle, before: { enabled: row.enabled, status: row.status }, after: { enabled: 0, status: state, status_detail: detail } });
    });
    exportCsv(db, dataDir);
    return { handle: row.handle, status: state, detail };
  }
  if (state === 'warming' || state === 'active') {
    if (row.list === 'benchmark' && !row.enabled && benchmarkCount(db, row.handle) >= BENCHMARK_CAP) {
      throw new Error('对标号已满，不能恢复');
    }
    const nextStatus = state === 'warming' ? 'warming' : (row.last_ok_at ? 'ok' : 'pending');
    const nextDetail = state === 'warming' ? (detailText || '养号阶段，持续监控') : (nextStatus === 'ok' ? '' : '待核验');
    transaction(db, () => {
      db.prepare(`UPDATE watchlist SET enabled=1, status=?, status_detail=?, updated_at=?, updated_by=? WHERE handle=?`)
        .run(nextStatus, nextDetail, now, by, row.handle);
      logChange(db, { at: now, by, action: state, handle: row.handle, before: { enabled: row.enabled, status: row.status }, after: { enabled: 1, status: nextStatus, status_detail: nextDetail } });
    });
    exportCsv(db, dataDir);
    return { handle: row.handle, status: nextStatus, detail: nextDetail };
  }
  throw new Error('不支持的账号状态');
}

export function pauseAccount(db, dataDir, handle, reason = '', by = 'page') {
  return setLifecycle(db, dataDir, handle, 'paused', reason, by);
}

export function resumeAccount(db, dataDir, handle, by = 'page') {
  return setLifecycle(db, dataDir, handle, 'active', '', by);
}

export function updateNote(db, dataDir, handle, note = '', by = 'page') {
  const row = db.prepare('SELECT * FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
  if (!row || row.status === 'removed') throw new Error('名单里没有这个账号');
  const clean = String(note || '').trim().slice(0, 200);
  const now = new Date().toISOString();
  transaction(db, () => {
    db.prepare(`UPDATE watchlist SET note=?, updated_at=?, updated_by=? WHERE handle=?`).run(clean, now, by, row.handle);
    logChange(db, { at: now, by, action: 'note', handle: row.handle, before: { note: row.note || '' }, after: { note: clean } });
  });
  exportCsv(db, dataDir);
  return { handle: row.handle, note: clean };
}

export function updateMeta(db, dataDir, handle, patch = {}, by = 'page') {
  const row = db.prepare('SELECT * FROM watchlist WHERE handle=? COLLATE NOCASE').get(handle);
  if (!row || row.status === 'removed') throw new Error('名单里没有这个账号');
  const nextList = patch.list !== undefined ? String(patch.list || '').trim() : row.list;
  if (nextList !== 'matrix' && nextList !== 'benchmark') throw new Error('类型只能是矩阵账号或对标账号');
  if (nextList === 'benchmark' && row.list !== 'benchmark' && row.enabled && benchmarkCount(db, row.handle) >= BENCHMARK_CAP) {
    throw new Error('对标号已满，不能再切换为对标');
  }
  let nextGroup = row.group || '';
  if (patch.group !== undefined) {
    const rawGroup = String(patch.group || '').trim().slice(0, 40);
    nextGroup = nextList === 'benchmark' && (!rawGroup || rawGroup === '参考' || rawGroup === '对标参考') ? '对标' : rawGroup;
  } else if (nextList !== row.list) {
    if (nextList === 'benchmark') nextGroup = '对标';
    else if (nextGroup === '对标' || nextGroup === '对标参考' || nextGroup === '参考') nextGroup = '';
  }
  const nextName = patch.display_name !== undefined
    ? String(patch.display_name || '').trim().slice(0, 40)
    : (row.display_name || '');
  if (nextList === row.list && nextGroup === (row.group || '') && nextName === (row.display_name || '')) {
    return { handle: row.handle, list: nextList, group: nextGroup, display_name: nextName };
  }
  const now = new Date().toISOString();
  const nextInTeam = nextList === 'benchmark' ? 0 : (row.list === 'benchmark' ? 1 : (row.in_team ?? 1));
  transaction(db, () => {
    db.prepare(`UPDATE watchlist SET list=?, "group"=?, display_name=?, in_team=?, updated_at=?, updated_by=? WHERE handle=?`)
      .run(nextList, nextGroup, nextName, nextInTeam, now, by, row.handle);
    logChange(db, {
      at: now,
      by,
      action: 'meta',
      handle: row.handle,
      before: { list: row.list, group: row.group || '', display_name: row.display_name || '' },
      after: { list: nextList, group: nextGroup, display_name: nextName },
    });
  });
  exportCsv(db, dataDir);
  return { handle: row.handle, list: nextList, group: nextGroup, display_name: nextName };
}

export function applyWatchAction(db, dataDir, body) {
  const action = body?.action;
  if (action === 'add') return addAccount(db, dataDir, body, 'page');
  if (action === 'enable') return setEnabled(db, dataDir, body.handle, body.enabled !== false && body.enabled !== 0, 'page');
  if (action === 'remove') return removeAccount(db, dataDir, body.handle, { confirm: body.confirm === true, by: 'page' });
  if (action === 'pause') return pauseAccount(db, dataDir, body.handle, body.reason, 'page');
  if (action === 'archive') return setLifecycle(db, dataDir, body.handle, 'archived', body.reason, 'page');
  if (action === 'lifecycle') return setLifecycle(db, dataDir, body.handle, body.state, body.reason, 'page');
  if (action === 'note') return updateNote(db, dataDir, body.handle, body.note, 'page');
  if (action === 'meta') return updateMeta(db, dataDir, body.handle, body, 'page');
  if (action === 'resume') return resumeAccount(db, dataDir, body.handle, 'page');
  if (action === 'probe') return markChecking(db, body.handle);
  throw new Error('不认识这个操作');
}
