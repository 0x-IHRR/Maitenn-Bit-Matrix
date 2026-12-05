// 团队看板演示数据生成器（写入独立临时目录预览，不污染正式库）。
import path from 'node:path';
import { openDatabase } from './db.mjs';
import { rebuildReports } from './reports.mjs';
import { addTeamAccount } from './team-accounts.mjs';
import { writeTeamConfig } from './team-config.mjs';
import { addDaysYmd, weekBounds } from './week-window.mjs';

export function loadTeamDemo(dataDir, now = new Date()) {
  const db = openDatabase(path.join(dataDir, 'monitor.db'));
  try {
    writeTeamConfig(dataDir, { selfOwnerName: '成员甲', teamDayCap: 600, frozenCheckDays: 7 });
    const curWeek = weekBounds(now, { offset: 0 });
    const lastWeek = weekBounds(now, { offset: -1 });
    const prev2Week = weekBounds(now, { offset: -2 });
    const iso = now.toISOString();

    const insertPersonal = db.prepare(`
      INSERT OR REPLACE INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, owner, added_at, tags, in_team, last_ok_at, updated_at, updated_by)
      VALUES (?, 'matrix', ?, ?, 1, '个人矩阵主力号', 'ok', '', '成员甲', ?, '自营,重点号', 1, ?, ?, 'demo')
    `);
    insertPersonal.run('demo_self_drama', '短剧', '星河短剧', prev2Week.from, iso, iso);
    insertPersonal.run('demo_self_ai', 'AI', '前沿AI速报', prev2Week.from, iso, iso);

    const teamSpecs = [
      ['demo_lin_d1', '成员乙', '短剧', '追光短剧1号', prev2Week.from, '重点号|英文', 'ok'],
      ['demo_lin_d2', '成员乙', '短剧', '追光短剧2号', lastWeek.from, '新号', 'ok'],
      ['demo_lin_d3', '成员乙', '短剧', '追光短剧冻结', prev2Week.from, '', 'suspended'],
      ['demo_chen_a1', '成员丙', 'AI', '量子观察', prev2Week.from, '头部', 'ok'],
      ['demo_chen_a2', '成员丙', 'AI', '算法研究所', curWeek.from, '养号', 'warming'],
      ['demo_chen_n1', '成员丙', '资讯', '海外早报', lastWeek.from, '', 'ok'],
      ['demo_zhou_d1', '成员丁', '短剧', '夜宵剧场', prev2Week.from, '', 'ok'],
      ['demo_zhou_d2', '成员丁', '短剧', '夜宵剧场2', prev2Week.from, '', 'dead'],
      ['demo_zhou_n1', '成员丁', '资讯', '热榜观察室', curWeek.from, '新号', 'ok'],
    ];

    for (const [handle, owner, type, name, addedAt, tags, status] of teamSpecs) {
      try {
        addTeamAccount(db, { handle, owner, account_type: type, display_name: name, added_at: addedAt, tags, status }, { selfOwnerName: '成员甲', now });
      } catch { /* 已存在时跳过 */ }
      if (status === 'ok') {
        db.prepare(`UPDATE watchlist SET status='ok', status_detail='', last_ok_at=? WHERE handle=?`).run(iso, handle);
      }
    }
    db.prepare(`UPDATE watchlist SET search_visible=0 WHERE handle='demo_chen_n1'`).run();

    const addPost = db.prepare(`INSERT OR REPLACE INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, ?, 'original', ?, ?, ?, ?, ?)`);
    const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'demo', 'A', ?, ?, ?, ?, ?, 3, ?)`);
    const addAccSnap = db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES (?, 'demo', 'A', ?, ?, 'ok')`);

    const postData = [
      // 上上周（prev2Week）
      ['dm_p2_1', 'demo_self_drama', `${addDaysYmd(prev2Week.from, 2)}T06:00:00Z`, 32000, 210, 18, 12, 85],
      ['dm_p2_2', 'demo_lin_d1', `${addDaysYmd(prev2Week.from, 3)}T06:00:00Z`, 48000, 320, 25, 19, 110],
      ['dm_p2_3', 'demo_chen_a1', `${addDaysYmd(prev2Week.from, 4)}T06:00:00Z`, 65000, 510, 44, 31, 220],
      ['dm_p2_4', 'demo_zhou_d1', `${addDaysYmd(prev2Week.from, 2)}T06:00:00Z`, 19000, 95, 8, 6, 30],
      // 上周完整周（lastWeek）
      ['dm_lw_1', 'demo_self_drama', `${addDaysYmd(lastWeek.from, 1)}T06:00:00Z`, 88000, 620, 48, 36, 210],
      ['dm_lw_2', 'demo_self_ai', `${addDaysYmd(lastWeek.from, 3)}T06:00:00Z`, 24000, 180, 15, 11, 75],
      ['dm_lw_3', 'demo_lin_d1', `${addDaysYmd(lastWeek.from, 2)}T06:00:00Z`, 145000, 980, 72, 54, 340],
      ['dm_lw_4', 'demo_lin_d2', `${addDaysYmd(lastWeek.from, 4)}T06:00:00Z`, 29000, 140, 12, 8, 44],
      ['dm_lw_5', 'demo_chen_a1', `${addDaysYmd(lastWeek.from, 2)}T06:00:00Z`, 54000, 410, 35, 22, 165],
      ['dm_lw_6', 'demo_chen_n1', `${addDaysYmd(lastWeek.from, 5)}T06:00:00Z`, 11000, 60, 5, 4, 18],
      ['dm_lw_7', 'demo_zhou_d1', `${addDaysYmd(lastWeek.from, 3)}T06:00:00Z`, 36000, 220, 19, 14, 70],
      // 本周进行中（curWeek）
      ['dm_cw_1', 'demo_self_drama', `${curWeek.from}T06:00:00Z`, 42000, 310, 24, 19, 98],
      ['dm_cw_2', 'demo_lin_d1', `${curWeek.from}T07:00:00Z`, 61000, 430, 31, 25, 142],
      ['dm_cw_3', 'demo_chen_a1', `${curWeek.from}T08:00:00Z`, 39000, 290, 22, 16, 108],
      ['dm_cw_4', 'demo_zhou_n1', `${curWeek.from}T09:00:00Z`, 15000, 88, 7, 5, 29],
    ];
    for (const [id, handle, at, imp, likes, reposts, replies, bookmarks] of postData) {
      addPost.run(id, handle, at, `示例内容 ${id} · 高互动测试帖`, `https://x.com/${handle}/status/${id}`, at, iso);
      addSnap.run(id, iso, imp, likes, reposts, replies, bookmarks);
    }

    const fanSeries = [
      ['demo_self_drama', 3200, 3680, 3850],
      ['demo_self_ai', 1400, 1520, 1590],
      ['demo_lin_d1', 5100, 5920, 6210],
      ['demo_lin_d2', 400, 680, 740],
      ['demo_chen_a1', 8900, 9240, 9410],
      ['demo_zhou_d1', 2100, 2280, 2340],
    ];
    for (const [handle, f1, f2, f3] of fanSeries) {
      addAccSnap.run(handle, `${prev2Week.to}T10:00:00Z`, f1);
      addAccSnap.run(handle, `${lastWeek.to}T10:00:00Z`, f2);
      addAccSnap.run(handle, iso, f3);
    }

    rebuildReports(db, now);
    return { accounts: 11, posts: postData.length };
  } finally {
    db.close();
  }
}
