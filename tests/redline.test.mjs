import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');

function sourceFiles(dir, acc = []) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules' || name === 'data' || name === 'tests') continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) sourceFiles(full, acc);
    else if (/\.(mjs|js|html)$/.test(name)) acc.push(full);
  }
  return acc;
}

test('代码里没有发帖或互动调用', () => {
  const patterns = [
    /api\.twitter\.com/i,
    /api\.x\.com/i,
    /graphql\.twitter\.com/i,
    /graphql\.x\.com/i,
    /\/2\/tweets\b/i,
    /statuses\/update/i,
    /statuses\/retweet/i,
    /friendships\/create/i,
    /favorites\/create/i,
    /direct_messages/i,
    /CreateTweet/,
    /FavoriteTweet/,
    /CreateRetweet/,
    /DeleteTweet/,
    /SendDm/,
    /onboarding\/task\.json/i,
    /from\s+['"][^'"]*(feishu|login|browser|detect|analytics|launch|bit-profiles|profile-scope)/,
    /比特浏览器/,
    /bitbrowser/i,
    /BitBrowser/,
    /54345/,
    /browser\/open/,
    /browser\/close/,
  ];
  const hits = [];
  for (const file of sourceFiles(root)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, index) => {
      for (const pattern of patterns) if (pattern.test(line)) hits.push(`${path.relative(root, file)}:${index + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
  const app = fs.readFileSync(path.join(root, 'web/app.js'), 'utf8');
  const page = fs.readFileSync(path.join(root, 'web/mt.js'), 'utf8');
  assert.doesNotMatch(page, /method\s*:/);
  assert.doesNotMatch(app, /fetch\(\s*['"]https?:/);
  assert.deepEqual(app.match(/method\s*:\s*['"][^'"]+['"]/g), ["method: 'POST'"]);
  assert.match(app, /postJson\(\s*['"]\/api\/watchlist['"]/);
  // 确保前端调用的所有本机 POST 端点均在批准的管理白名单内
  const teamJs = fs.readFileSync(path.join(root, 'web/team.js'), 'utf8');
  const opsJs = fs.readFileSync(path.join(root, 'web/ops.js'), 'utf8');
  assert.doesNotMatch(teamJs, /fetch\(\s*['"]https?:/);
  assert.doesNotMatch(teamJs, /method\s*:/);
  assert.doesNotMatch(opsJs, /fetch\(\s*['"]https?:/);
  assert.doesNotMatch(opsJs, /method\s*:/);
  const postPaths = [
    ...[...app.matchAll(/postJson\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
    ...[...teamJs.matchAll(/postJson\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
    ...[...opsJs.matchAll(/postJson\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]),
  ];
  const allowedPosts = new Set(['/api/watchlist', '/api/kpi', '/api/telegram', '/api/ops', '/api/ai', '/api/reminders', '/api/team/config', '/api/team/accounts', '/api/observers']);
  for (const p of postPaths) assert.equal(allowedPosts.has(p), true, `未批准的 POST 端点：${p}`);
  // 隐私脱敏防回归：源码中不得硬编码个人 GitHub 仓库地址或私人姓名
  assert.doesNotMatch(app, /0x-IHRR|Maitenn-Bit-Matrix/i);
  const server = fs.readFileSync(path.join(root, 'server.mjs'), 'utf8');
  assert.doesNotMatch(server, /import[^;]*access\.mjs/);
  const cli = fs.readFileSync(path.join(root, 'cli.mjs'), 'utf8');
  assert.doesNotMatch(cli, /namedTunnelArgs/);
  const privateHits = [];
  for (const file of sourceFiles(root)) {
    const text = fs.readFileSync(file, 'utf8');
    if (/方正/.test(text)) privateHits.push(path.relative(root, file));
  }
  assert.deepEqual(privateHits, []);
});
