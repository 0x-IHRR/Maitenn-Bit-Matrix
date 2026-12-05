// monitor.db 的表。第①步只建表，不写入业务数据。写法沿用麦田 store 的事务和补列。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { shanghaiDate } from './dates.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS raw_pulls (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  source TEXT NOT NULL,
  call TEXT NOT NULL,
  args_json TEXT,
  ok INTEGER NOT NULL,
  response_json TEXT,
  fetched_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  lists TEXT,
  started_at TEXT,
  finished_at TEXT,
  calls INTEGER,
  accounts_ok INTEGER,
  accounts_failed INTEGER,
  posts_seen INTEGER,
  posts_kept INTEGER,
  quota_day_left INTEGER,
  status TEXT,
  note TEXT
);
CREATE TABLE IF NOT EXISTS account_snapshots (
  id INTEGER PRIMARY KEY,
  handle TEXT NOT NULL,
  user_id TEXT,
  run_id TEXT,
  source TEXT,
  fetched_at TEXT NOT NULL,
  followers INTEGER,
  following INTEGER,
  tweet_count INTEGER,
  status TEXT
);
CREATE TABLE IF NOT EXISTS posts (
  post_id TEXT PRIMARY KEY,
  handle TEXT NOT NULL,
  user_id TEXT,
  kind TEXT,
  created_at TEXT,
  text TEXT,
  url TEXT,
  conversation_id TEXT,
  in_reply_to_user_id TEXT,
  first_seen TEXT,
  last_fetched TEXT
);
CREATE TABLE IF NOT EXISTS post_snapshots (
  id INTEGER PRIMARY KEY,
  post_id TEXT NOT NULL,
  run_id TEXT,
  source TEXT,
  fetched_at TEXT NOT NULL,
  impressions INTEGER,
  likes INTEGER,
  reposts INTEGER,
  replies INTEGER,
  quotes INTEGER,
  bookmarks INTEGER
);
CREATE TABLE IF NOT EXISTS conversation_roots (
  conversation_id TEXT PRIMARY KEY,
  author_id TEXT,
  checked_at TEXT
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  period TEXT NOT NULL,
  scope TEXT NOT NULL,
  data_json TEXT,
  built_at TEXT,
  data_time TEXT,
  sources TEXT,
  stale INTEGER
);
CREATE TABLE IF NOT EXISTS watchlist (
  handle TEXT PRIMARY KEY COLLATE NOCASE,
  list TEXT NOT NULL,
  "group" TEXT,
  display_name TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  user_id TEXT,
  status TEXT,
  status_since TEXT,
  fail_streak INTEGER NOT NULL DEFAULT 0,
  last_ok_at TEXT,
  updated_at TEXT,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS watchlist_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  by TEXT,
  action TEXT,
  handle TEXT,
  before_json TEXT,
  after_json TEXT
);
CREATE TABLE IF NOT EXISTS manual_metrics (
  id INTEGER PRIMARY KEY,
  period TEXT,
  handle TEXT,
  "key" TEXT,
  value TEXT
);
CREATE TABLE IF NOT EXISTS ops_checkins (
  id INTEGER PRIMARY KEY,
  day TEXT NOT NULL,
  handle TEXT NOT NULL,
  task_type TEXT NOT NULL,
  slot_key TEXT NOT NULL,
  done_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  UNIQUE(day, handle, task_type, slot_key)
);
CREATE TABLE IF NOT EXISTS ops_experiments (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL,
  day TEXT NOT NULL,
  handle TEXT NOT NULL,
  sop_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  change_summary TEXT NOT NULL,
  baseline_json TEXT,
  verdict TEXT NOT NULL DEFAULT 'watching',
  verdict_note TEXT NOT NULL DEFAULT '',
  resolved_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS raw_pulls_run ON raw_pulls(run_id, seq);
CREATE INDEX IF NOT EXISTS snaps_handle ON account_snapshots(handle, fetched_at);
CREATE INDEX IF NOT EXISTS post_snaps_post ON post_snapshots(post_id, fetched_at);
CREATE INDEX IF NOT EXISTS posts_handle ON posts(handle, created_at);
CREATE INDEX IF NOT EXISTS runs_started ON runs(started_at);
CREATE INDEX IF NOT EXISTS watch_list ON watchlist(list, enabled);
CREATE INDEX IF NOT EXISTS ops_checkins_day ON ops_checkins(day, handle);
CREATE INDEX IF NOT EXISTS ops_exp_handle ON ops_experiments(handle, created_at);
CREATE INDEX IF NOT EXISTS ops_exp_verdict ON ops_experiments(verdict, created_at);
`;

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const inTransaction = new WeakSet();

export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode=WAL;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

export function migrate(db) {
  addColumn(db, 'watchlist', 'newest_id', 'TEXT');
  addColumn(db, 'watchlist', 'backfill_until_id', 'TEXT');
  addColumn(db, 'watchlist', 'status_detail', 'TEXT');
  addColumn(db, 'watchlist', 'search_visible', 'INTEGER');
  addColumn(db, 'watchlist', 'search_checked_at', 'TEXT');
  addColumn(db, 'watchlist', 'owner', 'TEXT');
  addColumn(db, 'watchlist', 'added_at', 'TEXT');
  addColumn(db, 'watchlist', 'tags', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'watchlist', 'in_team', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(db, 'watchlist', 'sop_id', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'watchlist', 'stage_override', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'watchlist', 'warming_start', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'watchlist', 'account_role', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'watchlist', 'is_blue_v', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'watchlist', 'avatar_url', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'runs', 'slot', 'TEXT');
  addColumn(db, 'runs', 'slots', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS watch_owner ON watchlist(owner, list, enabled);');
  db.exec('CREATE INDEX IF NOT EXISTS posts_created_kind ON posts(created_at, kind, handle);');
  db.exec('CREATE INDEX IF NOT EXISTS posts_handle_nocase ON posts(handle COLLATE NOCASE, created_at);');
  db.exec('CREATE INDEX IF NOT EXISTS post_snaps_post_desc ON post_snapshots(post_id, fetched_at DESC, id DESC);');
  db.exec('CREATE INDEX IF NOT EXISTS snaps_handle_nocase ON account_snapshots(handle COLLATE NOCASE, fetched_at, id);');
  // 幂等回填：对标号默认不纳入团队统计；规范旧空 tags；历史 added_at 按上海日期回填
  db.exec(`UPDATE watchlist SET in_team = 0 WHERE list = 'benchmark' AND in_team != 0`);
  db.exec(`UPDATE watchlist SET tags = '' WHERE tags IS NULL`);
  const missingAdded = db.prepare(`
    SELECT w.handle,
           COALESCE(
             (SELECT MIN(at) FROM watchlist_log WHERE watchlist_log.handle = w.handle COLLATE NOCASE),
             w.updated_at
           ) AS first_at
    FROM watchlist w
    WHERE (w.added_at IS NULL OR w.added_at = '')
  `).all();
  if (missingAdded.length) {
    const updateAdded = db.prepare('UPDATE watchlist SET added_at = ? WHERE handle = ?');
    for (const row of missingAdded) {
      if (!row.first_at) continue;
      const ms = Date.parse(row.first_at);
      const ymd = Number.isFinite(ms) ? shanghaiDate(new Date(ms)) : '';
      if (ymd) updateAdded.run(ymd, row.handle);
    }
  }
}

export function transaction(db, fn) {
  if (inTransaction.has(db)) return fn();
  db.exec('BEGIN IMMEDIATE');
  inTransaction.add(db);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 已经回滚或连接已断 */ }
    throw error;
  } finally {
    inTransaction.delete(db);
  }
}

// 建表之后补列。表名和列名只接受标识符，不拼接外部字符串。
export function addColumn(db, table, name, ddl) {
  if (!IDENT.test(table) || !IDENT.test(name)) throw new Error('列名无效');
  if (!/^[A-Za-z0-9_() '",.]+$/.test(ddl)) throw new Error('列定义无效');
  const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
  if (!cols.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
}

export const TABLE_NAMES = ['raw_pulls', 'runs', 'account_snapshots', 'posts', 'post_snapshots', 'conversation_roots', 'reports', 'watchlist', 'watchlist_log', 'manual_metrics', 'ops_checkins', 'ops_experiments'];
