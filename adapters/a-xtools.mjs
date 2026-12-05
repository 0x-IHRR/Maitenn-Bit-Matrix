// 把公开读取的原始 JSON（用户 / 帖子响应）收成统一字段。不发请求。
import { sameHandle } from '../lib/handle.mjs';

export function metricOrNull(metrics, key) {
  if (!metrics || metrics[key] == null || metrics[key] === '') return null;
  const value = Number(metrics[key]);
  return Number.isFinite(value) ? value : null;
}

export function accountErrorCode(error) {
  const title = String(error?.title || '');
  const detail = String(error?.detail || error?.message || '');
  const type = String(error?.type || '');
  const suspended = detail.match(/User has been suspended:\s*\[(\d+)\]/i);
  if (suspended) return { code: 'suspended', userId: suspended[1], detail };
  if (title === 'Not Found Error' || type.endsWith('resource-not-found')) return { code: 'not_found', userId: null, detail };
  return { code: 'posts_error', userId: null, detail: detail || title };
}

export function normalizeTweet(tweet, fetchedAt) {
  if (!tweet?.id) return null;
  const metrics = tweet.public_metrics || {};
  return {
    post_id: String(tweet.id),
    user_id: tweet.author_id == null ? null : String(tweet.author_id),
    created_at: tweet.created_at || null,
    text: tweet.text ?? null,
    conversation_id: tweet.conversation_id == null ? null : String(tweet.conversation_id),
    in_reply_to_user_id: tweet.in_reply_to_user_id == null ? null : String(tweet.in_reply_to_user_id),
    referenced: (tweet.referenced_tweets || []).map(item => ({ type: item.type, id: item.id == null ? null : String(item.id) })).filter(item => item.type && item.id),
    impressions: metricOrNull(metrics, 'impression_count'),
    likes: metricOrNull(metrics, 'like_count'),
    reposts: metricOrNull(metrics, 'retweet_count'),
    replies: metricOrNull(metrics, 'reply_count'),
    quotes: metricOrNull(metrics, 'quote_count'),
    bookmarks: metricOrNull(metrics, 'bookmark_count'),
    fetched_at: fetchedAt,
  };
}

export function normalizeUsers(body) {
  const accounts = [];
  for (const user of body?.data || []) {
    if (!user?.username || user.id == null) continue;
    const metrics = user.public_metrics || {};
    accounts.push({
      handle: String(user.username).replace(/^@/, ''),
      user_id: String(user.id),
      name: user.name || '',
      avatar_url: String(user.profile_image_url || user.profileImageUrl || ''),
      protected: user.protected === true,
      followers: metricOrNull(metrics, 'followers_count'),
      following: metricOrNull(metrics, 'following_count'),
      tweet_count: metricOrNull(metrics, 'tweet_count'),
      status: user.protected === true ? 'protected' : 'ok',
      error: null,
    });
  }
  const errors = [];
  for (const error of body?.errors || []) {
    const parsed = accountErrorCode(error);
    const raw = String(error?.value || error?.resource_id || '').replace(/^@/, '');
    errors.push({ ...parsed, value: raw });
  }
  return { accounts, errors };
}

export function matchUsers(requested, body) {
  const { accounts, errors } = normalizeUsers(body);
  const found = new Map(accounts.map(account => [account.handle.toLowerCase(), account]));
  const unused = errors.map((error, index) => ({ ...error, index }));
  const take = (predicate) => {
    const hit = unused.find(error => !error.used && predicate(error));
    if (hit) hit.used = true;
    return hit;
  };
  return requested.map(name => {
    const handle = String(name).replace(/^@/, '');
    const account = found.get(handle.toLowerCase());
    if (account) return { ...account, handle: account.handle || handle };
    const byName = take(error => error.value && sameHandle(error.value, handle));
    if (byName) return { handle, user_id: byName.userId, status: byName.code, error: byName.detail, protected: false, followers: null, following: null, tweet_count: null };
    return { handle, missing: true };
  }).map((item, _, all) => {
    if (!item.missing) return item;
    const leftover = unused.filter(error => !error.used && error.code === 'suspended');
    const onlyMissing = all.filter(row => row.missing);
    if (leftover.length === 1 && onlyMissing.length === 1) {
      leftover[0].used = true;
      return { handle: item.handle, user_id: leftover[0].userId, status: 'suspended', error: leftover[0].detail, protected: false, followers: null, following: null, tweet_count: null };
    }
    return { handle: item.handle, user_id: null, status: 'posts_error', error: '响应里没有这个账号', protected: false, followers: null, following: null, tweet_count: null };
  });
}

export function normalizePostPage(body, fetchedAt) {
  const tweets = (body?.data || []).map(tweet => normalizeTweet(tweet, fetchedAt)).filter(Boolean);
  const included = (body?.includes?.tweets || []).map(tweet => normalizeTweet(tweet, fetchedAt)).filter(Boolean);
  const errors = (body?.errors || []).map(error => ({ ...accountErrorCode(error), value: String(error?.value || error?.resource_id || '') }));
  return { tweets, included, errors, next: body?.meta?.next_token || null };
}

export function transportFailed(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return true;
  if (body.data || body.errors) return false;
  if (Number(body.status) >= 400) return true;
  if (body.title) return true;
  return false;
}
