// 和 lib/viral.mjs 同一口径。缺数写「未获取」。
function metricText(value) {
  if (value == null || value === '') return '未获取';
  return Number(value).toLocaleString('zh-CN');
}
function viralChips(flags) {
  const chips = [];
  if (flags?.absolute) chips.push('<span class="st-chip failed">爆款</span>');
  if (flags?.relative) chips.push('<span class="st-chip awaiting_user">爆款</span>');
  return chips.join(' ');
}
function metricCell(value, timeHtml = '') {
  const shown = value == null || value === '' ? '<span style="color:var(--t3)">未获取</span>' : esc(Number(value).toLocaleString('zh-CN'));
  return timeHtml ? `${shown}<div class="fine">${timeHtml}</div>` : shown;
}
