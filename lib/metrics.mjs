// 从麦田 store 复制的纯函数。平台只留 X，不带比特环境字段。
export const validMetric = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;

export const metricAliases = {
  views: ['views', 'view_count'],
  likes: ['likes', 'like_count'],
  comments: ['comments', 'replies', 'reply_count'],
  favorites: ['favorites', 'bookmarks', 'bookmark_count'],
  shares: ['shares', 'reposts', 'retweets', 'repost_count'],
};

export function identityOf(platform, value) {
  if (platform !== 'x') throw new Error('不支持的平台');
  const handle = String(value || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw new Error('请填写平台唯一用户名，不是昵称或网址');
  return handle.toLowerCase();
}
