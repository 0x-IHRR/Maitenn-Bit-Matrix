// 和 lib/viral.mjs 同一口径。缺数写「未获取」。
function metricText(value) {
  if (value == null || value === '') return '未获取';
  return Number(value).toLocaleString('zh-CN');
}
function sourceText(source, stale) {
  if (source === 'legacy') return '历史导入';
  if (stale) return 'C 缓存';
  if (source === 'A') return 'A 公开接口';
  if (source === 'B') return 'B 备用 CLI';
  return '未获取';
}
function viralChips(flags) {
  const chips = [];
  if (flags?.absolute) chips.push('<span class="st-chip failed" title="浏览超过 20 万"><i>甲</i>爆款(>20万)</span>');
  if (flags?.relative) chips.push('<span class="st-chip awaiting_user" title="至少达到本号 28 天中位数的 5 倍，并且不少于 5000"><i>乙</i>爆款(相对中位数)</span>');
  return chips.join(' ');
}
function metricCell(value, source, stale, timeHtml) {
  const shown = value == null || value === '' ? '<span style="color:var(--t3)">未获取</span>' : esc(Number(value).toLocaleString('zh-CN'));
  const when = timeHtml ? ` · ${timeHtml}` : '';
  return `${shown}<div class="fine">${esc(sourceText(source, stale))}${when}</div>`;
}
