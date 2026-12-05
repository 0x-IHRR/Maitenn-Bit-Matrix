// 团队看板演示数据生成器（仅限独立空库或演示库运行，严格保护正式库不误删、不覆盖；支持幂等重跑）。
import path from 'node:path';
import { openDatabase, transaction } from './db.mjs';
import { shanghaiDate } from './dates.mjs';
import { rebuildReports } from './reports.mjs';
import { addTeamAccount } from './team-accounts.mjs';
import { writeTeamConfig } from './team-config.mjs';
import { addDaysYmd, shanghaiMidnightIso, weekBounds } from './week-window.mjs';

function createRng(seed = 20261205) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export function loadTeamDemo(dataDir, now = new Date(), { allowNonEmpty = false } = {}) {
  const db = openDatabase(path.join(dataDir, 'monitor.db'));
  try {
    // 严格防止在包含真实账号/帖子的正式库上误跑并覆盖 team.json
    if (!allowNonEmpty) {
      const realAccounts = db.prepare(`SELECT COUNT(*) AS n FROM watchlist WHERE handle NOT GLOB 'demo_*'`).get()?.n || 0;
      const realPosts = db.prepare(`SELECT COUNT(*) AS n FROM posts WHERE post_id NOT GLOB 'dm_*' AND handle NOT GLOB 'demo_*'`).get()?.n || 0;
      if (realAccounts > 0 || realPosts > 0) {
        throw new Error('目标数据目录已存在非演示账号或帖子，已拒绝写入演示数据；请使用独立临时目录（例如 XM_DATA_DIR=/tmp/xm-team-demo）');
      }
    }

    const selfOwner = '林川';
    const curWeek = weekBounds(now, { offset: 0 });
    const lastWeek = weekBounds(now, { offset: -1 });
    const prev2Week = weekBounds(now, { offset: -2 });
    const prev3Week = weekBounds(now, { offset: -3 });
    const todayYmd = shanghaiDate(now);
    const todayStartMs = Date.parse(shanghaiMidnightIso(todayYmd));
    const curWeekStartMs = Date.parse(shanghaiMidnightIso(curWeek.from));
    const nowMs = now.getTime();
    const iso = now.toISOString();

    // 3 个个人矩阵主力号（list='matrix', in_team=1，展示个人/团队双视角隔离与融合）
    const personalSpecs = [
      // [handle, type, displayName, addedAt, tags, baseImp, baseFans, w1Gain, w2Gain, cwGain]
      ['demo_self_drama1', '短剧', '星河短剧社', prev3Week.from, '自营,重点号', 44000, 12800, 620, 940, 510],
      ['demo_self_ai1', 'AI', '前沿AI速报', prev3Week.from, '自营,主力', 36000, 18400, 540, 780, 460],
      ['demo_self_tech1', '科技', '极客拆解局', prev3Week.from, '自营', 22000, 7600, 290, 410, 260],
    ];

    // 27 个团队成员号（7 位成员、5 种类型，共 30 个团队在管号：21 正常 / 4 养号 / 3 冻结 / 2 异常）
    const teamSpecs = [
      // [handle, owner, type, name, addedAt, tags, status, extraFlag, baseImp, baseFans, w1Gain, w2Gain, cwGain]
      ['demo_lin_d2', selfOwner, '短剧', '星河剧场二部', prev3Week.from, '重点号', 'ok', '', 28000, 6400, 310, 460, 240],
      ['demo_lin_n1', selfOwner, '资讯', '海外科技早报', lastWeek.from, '新号', 'ok', '', 16000, 1200, 0, 320, 190],

      ['demo_su_d1', '苏晴', '短剧', '追光短剧1号', prev3Week.from, '头部|英文', 'ok', '', 56000, 21500, 820, 1520, 680],
      ['demo_su_d2', '苏晴', '短剧', '追光短剧2号', prev3Week.from, '重点号', 'ok', '', 34000, 9800, 410, 720, 350],
      ['demo_su_s1', '苏晴', '穿搭', '日系穿搭志', prev3Week.from, '视觉向', 'ok', '', 31000, 14200, 490, 860, 390],
      ['demo_su_d3', '苏晴', '短剧', '追光备用剧场', prev3Week.from, '备用', 'suspended', '', 0, 2300, 0, 0, 0],
      ['demo_su_s2', '苏晴', '穿搭', '通勤灵感笔记', curWeek.from, '新号|养号', 'warming', '', 5500, 420, 0, 0, 110],

      ['demo_chen_a1', '陈默', 'AI', '量子观察站', prev3Week.from, '头部|深度', 'ok', '', 52000, 26800, 980, 1120, 620],
      ['demo_chen_a2', '陈默', 'AI', 'Prompt实验室', prev3Week.from, '工具流', 'ok', '', 33000, 11600, 460, 580, 340],
      ['demo_chen_t1', '陈默', '科技', '硅谷产品雷达', prev3Week.from, '重点号', 'ok', '', 29000, 13400, 380, 490, 290],
      ['demo_chen_a3', '陈默', 'AI', '算法研究所', prev3Week.from, '养号', 'warming', '', 6800, 950, 75, 110, 80],
      ['demo_chen_n1', '陈默', '资讯', '海外早报速递', prev3Week.from, '观察', 'ok', 'shadowban', 9500, 4300, 120, -45, -20],

      ['demo_zhou_d1', '周予', '短剧', '夜宵剧场', prev3Week.from, '高完播', 'ok', '', 38000, 10900, 430, 640, 310],
      ['demo_zhou_n1', '周予', '资讯', '热榜观察室', prev3Week.from, '热点', 'ok', '', 24000, 8200, 270, 390, 210],
      ['demo_zhou_d2', '周予', '短剧', '夜宵剧场2号', prev3Week.from, '', 'dead', '', 0, 1850, 0, 0, 0],
      ['demo_zhou_n2', '周予', '资讯', '财经快讯社', curWeek.from, '新号', 'ok', '', 14000, 680, 0, 0, 215],

      ['demo_lu_a1', '陆远', 'AI', 'Agent实战派', prev3Week.from, '爆款潜质', 'ok', '', 39000, 12100, 360, 890, 540],
      ['demo_lu_t1', '陆远', '科技', '出海SaaS观察', prev3Week.from, '重点号', 'ok', '', 27000, 9300, 290, 510, 310],
      ['demo_lu_t2', '陆远', '科技', '硬件发烧友', prev3Week.from, '私密待查', 'protected', '', 4200, 3100, 40, -15, 0],
      ['demo_lu_a2', '陆远', 'AI', '模型评测笔记', lastWeek.from, '养号', 'warming', '', 6200, 560, 0, 130, 95],

      ['demo_gu_s1', '顾然', '穿搭', '极简衣橱Lab', prev3Week.from, '视觉向', 'ok', '', 26000, 11800, 340, 520, 280],
      ['demo_gu_n1', '顾然', '资讯', '东京生活志', prev3Week.from, '区域号', 'ok', '', 19500, 6900, 220, 310, 175],
      ['demo_gu_s2', '顾然', '穿搭', '街拍档案馆', prev3Week.from, '', 'suspended', '', 0, 3400, 0, 0, 0],
      ['demo_gu_s3', '顾然', '穿搭', '秋冬配色指南', curWeek.from, '新号', 'ok', '', 13000, 520, 0, 0, 165],

      ['demo_shen_d1', '沈舟', '短剧', '反转小剧场', prev3Week.from, '高互动', 'ok', '', 32000, 8700, 280, 610, 370],
      ['demo_shen_t1', '沈舟', '科技', '独立开发周刊', prev3Week.from, '垂类', 'ok', '', 21000, 7400, 250, 380, 230],
      ['demo_shen_d2', '沈舟', '短剧', '悬疑剧场试用', prev3Week.from, '养号', 'warming', '', 5800, 790, 60, 90, 65],
    ];

    const allProfiles = [
      ...personalSpecs.map(([handle, type, name, addedAt, , baseImp, baseFans, w1, w2, cw]) => ({
        handle, owner: selfOwner, type, name, addedAt, status: 'ok', baseImp, baseFans, w1, w2, cw,
      })),
      ...teamSpecs.map(([handle, owner, type, name, addedAt, , status, , baseImp, baseFans, w1, w2, cw]) => ({
        handle, owner, type, name, addedAt, status, baseImp, baseFans, w1, w2, cw,
      })),
    ];

    const topicsByType = {
      短剧: ['高能反转第 3 集', '霸总追妻切片', '都市爽剧高潮段', '悬疑暗线解析', '爆款开篇 15 秒'],
      AI: ['新模型实测对比', 'Agent 工作流拆解', '效率神器合集', '开源项目深度测评', '提示词工程技巧'],
      资讯: ['海外热点速递', '行业周度风向标', '今日热榜 TOP5', '出海动态快报', '平台算法变化观察'],
      科技: ['独立产品增长案例', 'SaaS 变现拆解', '硬核工具横向评测', '前端架构趋势', '硬件新品上手体验'],
      穿搭: ['秋冬叠穿灵感', '低饱和配色公式', '通勤胶囊衣橱', '平价质感单品', '街拍氛围感模板'],
    };

    let postCount = 0;

    transaction(db, () => {
      // 仅使用区分大小写且字面匹配 `_` 的 GLOB，与独立 run_id='team-demo'，绝不误删非演示数据
      db.exec(`
        DELETE FROM post_snapshots WHERE run_id = 'team-demo' OR post_id GLOB 'dm_*';
        DELETE FROM posts WHERE post_id GLOB 'dm_*' OR handle GLOB 'demo_*';
        DELETE FROM account_snapshots WHERE run_id = 'team-demo' OR handle GLOB 'demo_*';
        DELETE FROM watchlist_log WHERE handle GLOB 'demo_*';
        DELETE FROM watchlist WHERE handle GLOB 'demo_*';
      `);

      const insertPersonal = db.prepare(`
        INSERT OR REPLACE INTO watchlist (handle, list, "group", display_name, enabled, note, status, status_detail, owner, added_at, tags, in_team, last_ok_at, updated_at, updated_by)
        VALUES (?, 'matrix', ?, ?, 1, '个人矩阵主力号', 'ok', '', ?, ?, ?, 1, ?, ?, 'demo')
      `);
      for (const [handle, type, name, addedAt, tags] of personalSpecs) {
        insertPersonal.run(handle, type, name, selfOwner, addedAt, tags, iso, iso);
      }

      for (const [handle, owner, type, name, addedAt, tags, status, extraFlag] of teamSpecs) {
        addTeamAccount(db, {
          handle,
          owner,
          account_type: type,
          display_name: name,
          added_at: addedAt,
          tags,
          status,
        }, { selfOwnerName: selfOwner, by: 'demo', now });

        if (status === 'ok') {
          db.prepare(`UPDATE watchlist SET status='ok', status_detail='', last_ok_at=? WHERE handle=?`).run(iso, handle);
        } else if (status === 'protected') {
          db.prepare(`UPDATE watchlist SET status='protected', status_detail='账号已设为私密受保护', last_ok_at=? WHERE handle=?`).run(iso, handle);
        } else if (status === 'suspended') {
          db.prepare(`UPDATE watchlist SET status='suspended', status_detail='账号已被 X 冻结封禁' WHERE handle=?`).run(handle);
        } else if (status === 'dead') {
          db.prepare(`UPDATE watchlist SET status='dead', status_detail='查无此号或已注销' WHERE handle=?`).run(handle);
        }
        if (extraFlag === 'shadowban') {
          db.prepare(`UPDATE watchlist SET search_visible=0, status_detail='搜索不可见疑似限流' WHERE handle=?`).run(handle);
        }
      }

      // 生成过去 28 天连续、逼真、可复现的每日发帖与曝光数据
      const rand = createRng(20261205);
      const addPost = db.prepare(`INSERT OR REPLACE INTO posts (post_id, handle, kind, created_at, text, url, first_seen, last_fetched) VALUES (?, ?, 'original', ?, ?, ?, ?, ?)`);
      const addSnap = db.prepare(`INSERT INTO post_snapshots (post_id, run_id, source, fetched_at, impressions, likes, reposts, replies, quotes, bookmarks) VALUES (?, 'team-demo', 'A', ?, ?, ?, ?, ?, ?, ?)`);
      const addAccSnap = db.prepare(`INSERT INTO account_snapshots (handle, run_id, source, fetched_at, followers, status) VALUES (?, 'team-demo', 'A', ?, ?, 'ok')`);

      const totalDays = 28;
      for (let dayIdx = totalDays - 1; dayIdx >= 0; dayIdx -= 1) {
        const ymd = addDaysYmd(todayYmd, -dayIdx);
        const dow = new Date(`${ymd}T12:00:00+08:00`).getDay();
        const weekendBoost = (dow === 0 || dow === 5 || dow === 6) ? 1.18 : 1.0;

        const inCurWeek = ymd >= curWeek.from && ymd <= curWeek.to;
        const inLastWeek = ymd >= lastWeek.from && ymd <= lastWeek.to;
        const inPrev2Week = ymd >= prev2Week.from && ymd <= prev2Week.to;

        for (const acc of allProfiles) {
          if (acc.status === 'suspended' || acc.status === 'dead') continue;
          if (acc.addedAt && ymd < acc.addedAt) continue;

          const postProb = acc.status === 'warming' ? 0.28 : (acc.status === 'protected' ? 0.16 : 0.58);
          if (rand() > postProb) continue;

          let momentum = 1.0;
          if (inLastWeek) {
            if (acc.owner === '苏晴') momentum = 1.42;
            else if (acc.owner === '陆远') momentum = 1.32;
            else if (acc.owner === '林川') momentum = 1.16;
            else if (acc.owner === '陈默') momentum = 1.05;
          } else if (inCurWeek) {
            if (acc.owner === '林川') momentum = 1.38;
            else if (acc.owner === '陆远') momentum = 1.35;
            else if (acc.owner === '沈舟') momentum = 1.28;
            else if (acc.owner === '苏晴') momentum = 1.12;
          } else if (inPrev2Week) {
            if (acc.owner === '陈默') momentum = 1.26;
            else if (acc.owner === '周予') momentum = 1.12;
          }

          const viral = rand() < 0.06 ? (2.4 + rand() * 1.2) : (0.62 + rand() * 0.78);
          const imp = Math.max(800, Math.round(acc.baseImp * weekendBoost * momentum * viral / 100) * 100);
          const likeRate = 0.006 + rand() * 0.008;
          const likes = Math.max(5, Math.round(imp * likeRate));
          const reposts = Math.max(1, Math.round(likes * (0.08 + rand() * 0.07)));
          const replies = Math.max(1, Math.round(likes * (0.04 + rand() * 0.05)));
          const quotes = Math.max(0, Math.round(reposts * 0.25));
          const bookmarks = Math.max(2, Math.round(likes * (0.28 + rand() * 0.22)));

          let createdAt;
          if (ymd === todayYmd) {
            // 当天帖子均匀落在上海零点到 now 之间，避免周六早间预览“本周”时被过滤成 0 帖
            const spanMs = Math.max(60_000, nowMs - todayStartMs - 60_000);
            const offsetMs = Math.floor(rand() * spanMs);
            createdAt = new Date(Math.min(nowMs - 30_000, todayStartMs + 30_000 + offsetMs)).toISOString();
          } else {
            const hourUtc = 2 + Math.floor(rand() * 11);
            const minStr = String(Math.floor(rand() * 60)).padStart(2, '0');
            createdAt = `${ymd}T${String(hourUtc).padStart(2, '0')}:${minStr}:00Z`;
          }

          postCount += 1;
          const postId = `dm_${ymd.replace(/-/g, '')}_${postCount}`;
          const topicPool = topicsByType[acc.type] || topicsByType.资讯;
          const topic = topicPool[postCount % topicPool.length];
          addPost.run(
            postId,
            acc.handle,
            createdAt,
            `${acc.name} · ${topic} #${acc.type}`,
            `https://x.com/${acc.handle}/status/${postId}`,
            createdAt,
            iso,
          );
          addSnap.run(postId, iso, imp, likes, reposts, replies, quotes, bookmarks);
        }
      }

      // 4 个时间节点的粉丝快照，确保上周/本周/近30天/自然月涨粉严格按时间顺序单调递增
      const snapBaseAt = `${addDaysYmd(prev2Week.from, -1)}T10:00:00Z`;
      const snapP2At = `${prev2Week.to}T10:00:00Z`;
      const snapLwAt = `${lastWeek.to}T10:00:00Z`;
      const curWeekStartSnapIso = new Date(Math.min(nowMs - 60_000, curWeekStartMs + 1_000)).toISOString();

      for (const acc of allProfiles) {
        const f0 = acc.baseFans;
        const f1 = Math.max(0, f0 + acc.w1);
        const f2 = Math.max(0, f1 + acc.w2);
        const f3 = Math.max(0, f2 + acc.cw);

        if (!acc.addedAt || acc.addedAt <= prev2Week.from) {
          addAccSnap.run(acc.handle, snapBaseAt, f0);
          addAccSnap.run(acc.handle, snapP2At, f1);
          addAccSnap.run(acc.handle, snapLwAt, f2);
          addAccSnap.run(acc.handle, iso, f3);
        } else if (acc.addedAt <= lastWeek.to) {
          addAccSnap.run(acc.handle, shanghaiMidnightIso(lastWeek.from), f1);
          addAccSnap.run(acc.handle, snapLwAt, f2);
          addAccSnap.run(acc.handle, iso, f3);
        } else {
          addAccSnap.run(acc.handle, curWeekStartSnapIso, f2);
          addAccSnap.run(acc.handle, iso, f3);
        }
      }
    });

    // 校验通过且事务提交后再写演示 team.json 与周报缓存
    writeTeamConfig(dataDir, { selfOwnerName: selfOwner, teamDayCap: 800, frozenCheckDays: 7 });
    rebuildReports(db, now);
    return {
      accounts: allProfiles.length,
      personalAccounts: personalSpecs.length,
      teamAccounts: teamSpecs.length,
      owners: 7,
      accountTypes: 5,
      posts: postCount,
    };
  } finally {
    db.close();
  }
}
