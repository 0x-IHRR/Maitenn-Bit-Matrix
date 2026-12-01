// 从麦田 matrix-view 复制。去掉 profile、analytics 和比特相关字段。
import { shanghaiDate } from './dates.mjs';
import { validMetric } from './metrics.mjs';

const dayStamp = value => Date.parse(`${value}T12:00:00+08:00`);

export function growthOverDays(samples = [], days = 7, now = new Date()) {
  const byDay = new Map();
  for (const sample of [...samples].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    if (!validMetric(sample.followers)) continue;
    const day = shanghaiDate(sample.at);
    if (day) byDay.set(day, sample.followers);
  }
  const today = shanghaiDate(now);
  const past = shanghaiDate(new Date(dayStamp(today) - days * 864e5));
  if (!byDay.has(today) || !byDay.has(past)) return null;
  return byDay.get(today) - byDay.get(past);
}

export function matrixRows(accounts = [], now = new Date()) {
  return accounts.map(account => {
    const handle = account.handle || account.identity || '';
    return {
      handle,
      identity: handle,
      displayName: account.displayName || account.display_name || '',
      group: account.group || account.list || '',
      note: account.note || '',
      followers: validMetric(account.followers) ? account.followers : null,
      growth7: growthOverDays(account.samples, 7, now),
      posts7: validMetric(account.posts7) ? account.posts7 : null,
      impressions7: validMetric(account.impressions7) ? account.impressions7 : null,
      engagementRate: validMetric(account.engagementRate) ? account.engagementRate : null,
      source: account.source || '',
      dataTime: account.dataTime || account.lastSuccess || null,
      lastSuccess: account.lastSuccess || account.dataTime || null,
      gap: account.gap || '',
      stale: account.stale === true,
      series: [...(account.samples || [])].filter(sample => validMetric(sample.followers)).map(sample => ({ at: sample.at, followers: sample.followers })).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    };
  }).sort((a, b) => String(a.group).localeCompare(String(b.group)) || String(a.handle).localeCompare(String(b.handle)));
}
