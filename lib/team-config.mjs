// 团队模式配置（存储在数据目录 team.json，权限 600）。
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_TEAM_CONFIG = {
  selfOwnerName: '我',
  teamDayCap: 600,
  frozenCheckDays: 7,
};

export function teamConfigPath(dataDir) {
  return path.join(dataDir, 'team.json');
}

function clampInt(value, fallback, min, max) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeTeamConfig(input = {}, base = DEFAULT_TEAM_CONFIG) {
  const nameRaw = input.selfOwnerName !== undefined ? String(input.selfOwnerName || '').trim() : String(base.selfOwnerName || DEFAULT_TEAM_CONFIG.selfOwnerName).trim();
  const selfOwnerName = (nameRaw || DEFAULT_TEAM_CONFIG.selfOwnerName).slice(0, 32);
  const teamDayCap = clampInt(
    input.teamDayCap !== undefined ? input.teamDayCap : base.teamDayCap,
    DEFAULT_TEAM_CONFIG.teamDayCap,
    50,
    5000,
  );
  const frozenCheckDays = clampInt(
    input.frozenCheckDays !== undefined ? input.frozenCheckDays : base.frozenCheckDays,
    DEFAULT_TEAM_CONFIG.frozenCheckDays,
    1,
    60,
  );
  return {
    selfOwnerName,
    teamDayCap,
    frozenCheckDays,
    updatedAt: input.updatedAt || base.updatedAt || null,
  };
}

export function readTeamConfig(dataDir) {
  if (!dataDir) return { ...DEFAULT_TEAM_CONFIG, updatedAt: null };
  const file = teamConfigPath(dataDir);
  if (!fs.existsSync(file)) return { ...DEFAULT_TEAM_CONFIG, updatedAt: null };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return normalizeTeamConfig(parsed, DEFAULT_TEAM_CONFIG);
  } catch {
    return { ...DEFAULT_TEAM_CONFIG, updatedAt: null };
  }
}

export function writeTeamConfig(dataDir, patch = {}) {
  const current = readTeamConfig(dataDir);
  const next = normalizeTeamConfig({ ...patch, updatedAt: new Date().toISOString() }, current);
  fs.mkdirSync(dataDir, { recursive: true });
  const file = teamConfigPath(dataDir);
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* 忽略非 POSIX 文件系统 */ }
  return next;
}
