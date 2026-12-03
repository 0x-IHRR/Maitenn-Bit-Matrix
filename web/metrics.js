// 和 lib/viral.mjs 同一口径。缺数写「未获取」。
function metricText(value) {
  if (value == null || value === '') return '未获取';
  return Number(value).toLocaleString('zh-CN');
}
function viralChips(flags) {
  const value = flags?.absolute;
  const count = value === true ? 1 : (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
  if (count <= 0) return '';
  const text = typeof value === 'number' ? `爆款 ${Math.round(count).toLocaleString('zh-CN')}` : '爆款';
  return `<span class="st-chip failed">${text}</span>`;
}
function metricCell(value, timeHtml = '') {
  const shown = value == null || value === '' ? '<span style="color:var(--t3)">未获取</span>' : esc(Number(value).toLocaleString('zh-CN'));
  return timeHtml ? `${shown}<div class="fine">${timeHtml}</div>` : shown;
}
