// 和 lib/viral.mjs 同一口径。缺数写「未获取」。
function metricText(value) {
  if (value == null || value === '') return '未获取';
  return Number(value).toLocaleString('zh-CN');
}
function viralCount(value) {
  if (value === true) return 1;
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  return 0;
}
function viralChips(flags) {
  const absolute = viralCount(flags?.absolute);
  const relative = viralCount(flags?.relative);
  const numbered = typeof flags?.absolute === 'number' || typeof flags?.relative === 'number';
  const text = (count) => numbered ? `爆款 ${Math.round(count).toLocaleString('zh-CN')}` : '爆款';
  const chip = (count, cls) => `<span class="st-chip ${cls}">${text(count)}</span>`;
  if (absolute <= 0 && relative <= 0) return '';
  if (absolute > 0 && relative > 0 && absolute !== relative) return `${chip(absolute, 'failed')} ${chip(relative, 'awaiting_user')}`;
  if (absolute > 0) return chip(absolute, 'failed');
  return chip(relative, 'awaiting_user');
}
function metricCell(value, timeHtml = '') {
  const shown = value == null || value === '' ? '<span style="color:var(--t3)">未获取</span>' : esc(Number(value).toLocaleString('zh-CN'));
  return timeHtml ? `${shown}<div class="fine">${timeHtml}</div>` : shown;
}
