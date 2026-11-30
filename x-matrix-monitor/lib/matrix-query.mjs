// 矩阵页读 L1：粉丝快照、近 7 天保留帖和最新指标。
import { matrixRows } from './matrix-view.mjs';

const KEPT = ['original', 'quote', 'self_reply'];

function addNullable(sum, value) {
  if (value == null) return sum;
  return (sum || 0) + value;
}

function rate(impressions, parts) {
  if (impressions == null || impressions <= 0) return null;
  if (parts.every(value => value == null)) return null;
  const interactions = parts.reduce((sum, value) => sum + (value || 0), 0);
  return Math.round(interactions / impressions * 1000) / 10;
}

function gapText(account) {
  if (account.status === 'dead') {
    const when = account.status_since ? shanghaiDay(account.status_since) : '';
    return `${account.status_detail || '已停用'}${when ? ` · ${when}` : ''}`;
  }
  if (account.status === 'suspended') return '已封禁';
  if (account.status === 'not_found') return '查无此号';
  if (account.status === 'protected') return '仅粉丝';
  if (account.status === 'invalid_handle') return '格式不对';
  if (account.status === 'posts_error') return '帖子未更新';
  if (account.backfill_until_id) return '本次未取全';
  return '';
}

function shanghaiDay(iso) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' }).formatToParts(new Date(iso));
  const pick = (type) => Number(parts.find(item => item.type === type).value);
  return `${pick('month')}/${pick('day')}`;
}

export function loadMatrix(db, now = new Date()) {
  const accounts = db.prepare('SELECT * FROM watchlist WHERE enabled=1').all();
  const since = new Date(now.getTime() - 7 * 864e5).toISOString();
  const built = accounts.map(account => {
    const snaps = db.prepare('SELECT fetched_at, followers, source FROM account_snapshots WHERE handle=? ORDER BY fetched_at').all(account.handle);
    const posts = db.prepare(`SELECT post_id FROM posts WHERE handle=? AND kind IN ('original','quote','self_reply') AND created_at>=?`).all(account.handle, since);
    let impressions = null;
    let likes = null;
    let reposts = null;
    let replies = null;
    let quotes = null;
    let bookmarks = null;
    for (const post of posts) {
      const snap = db.prepare('SELECT * FROM post_snapshots WHERE post_id=? ORDER BY fetched_at DESC LIMIT 1').get(post.post_id);
      if (!snap) continue;
      impressions = addNullable(impressions, snap.impressions);
      likes = addNullable(likes, snap.likes);
      reposts = addNullable(reposts, snap.reposts);
      replies = addNullable(replies, snap.replies);
      quotes = addNullable(quotes, snap.quotes);
      bookmarks = addNullable(bookmarks, snap.bookmarks);
    }
    const latest = snaps.at(-1);
    const dataTime = latest?.fetched_at || null;
    const age = dataTime ? now.getTime() - Date.parse(dataTime) : Infinity;
    const limit = account.list === 'benchmark' ? 36 : 18;
    return {
      handle: account.handle,
      display_name: account.display_name,
      group: account.group,
      note: account.note,
      list: account.list,
      followers: latest ? latest.followers : null,
      samples: snaps.map(snap => ({ at: snap.fetched_at, followers: snap.followers })),
      posts7: latest ? posts.length : null,
      impressions7: impressions,
      engagementRate: rate(impressions, [likes, reposts, replies, quotes, bookmarks]),
      source: latest?.source || '',
      dataTime,
      gap: gapText(account),
      stale: Boolean(dataTime) && age > limit * 3600e5,
      status: account.status,
    };
  });
  return matrixRows(built, now);
}

export { KEPT };
