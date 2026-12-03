// 爆款两条口径。缺数保持空，不用 0 代替。
export function median(values) {
  const nums = values.filter(value => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

export function viralFlags(impressions, others = []) {
  if (impressions == null || !Number.isFinite(Number(impressions))) return { absolute: false, relative: false };
  const views = Number(impressions);
  const absolute = views > 200000;
  const mid = median(others);
  const relative = mid != null && views >= mid * 5 && views >= 5000;
  return { absolute, relative };
}

export function metricText(value) {
  if (value == null || value === '') return '未获取';
  return Number(value).toLocaleString('zh-CN');
}
