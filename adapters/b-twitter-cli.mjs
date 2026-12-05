// 把 twitter CLI 的只读 JSON 输出转成与 raw/<run_id>/ 一致的结构。不发请求。
function toBigIntId(value) {
  if (value == null || !/^\d+$/.test(String(value))) return null;
  try { return BigInt(String(value)); }
  catch { return null; }
}

function metricOrNull(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function parseCliJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { /* 继续尝试截取外层 JSON */ }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); }
  catch { return null; }
}

export function mapUserResult(handle, parsed, fallbackError = '') {
  if (parsed?.ok && parsed.data && parsed.data.id != null) {
    const data = parsed.data;
    return {
      user: {
        id: String(data.id),
        username: String(data.screenName || handle).replace(/^@/, ''),
        name: String(data.name || ''),
        profile_image_url: String(data.profileImageUrl || ''),
        protected: data.protected === true,
        public_metrics: {
          followers_count: metricOrNull(data.followers),
          following_count: metricOrNull(data.following),
          tweet_count: metricOrNull(data.tweets),
        },
      },
      error: null,
      status: data.protected === true ? 'protected' : 'ok',
    };
  }
  const code = String(parsed?.error?.code || '').toLowerCase();
  const message = String(parsed?.error?.message || fallbackError || '查询账号失败');
  if (code === 'not_found' || /not found/i.test(message)) {
    return {
      user: null,
      error: { title: 'Not Found Error', value: handle, detail: message },
      status: 'not_found',
    };
  }
  if (code === 'suspended' || /suspended/i.test(message)) {
    const idMatch = message.match(/\[(\d+)\]/);
    const detail = idMatch ? message : `User has been suspended: [0] (${message})`;
    return {
      user: null,
      error: { title: 'Forbidden', value: handle, detail },
      status: 'suspended',
    };
  }
  return {
    user: null,
    error: { title: 'Error', value: handle, detail: message },
    status: 'posts_error',
  };
}

export function mapTweetItem(item) {
  if (!item || item.id == null) return null;
  const id = String(item.id);
  const refs = [];
  if (item.isRetweet === true) refs.push({ type: 'retweeted', id });
  if (item.quotedTweet?.id != null) refs.push({ type: 'quoted', id: String(item.quotedTweet.id) });
  const metrics = item.metrics || {};
  const mapped = {
    id,
    author_id: item.author?.id == null ? null : String(item.author.id),
    created_at: item.createdAtISO || item.createdAt || null,
    text: item.text ?? null,
    public_metrics: {
      impression_count: metricOrNull(metrics.views),
      like_count: metricOrNull(metrics.likes),
      retweet_count: metricOrNull(metrics.retweets),
      reply_count: metricOrNull(metrics.replies),
      quote_count: metricOrNull(metrics.quotes),
      bookmark_count: metricOrNull(metrics.bookmarks),
    },
  };
  if (refs.length) mapped.referenced_tweets = refs;
  return mapped;
}

export function filterTweets(tweets, { sinceId = null, untilId = null, startTime = null } = {}) {
  const minId = toBigIntId(sinceId);
  const maxId = toBigIntId(untilId);
  const minMs = !minId && startTime ? Date.parse(startTime) : NaN;
  return tweets.filter(tweet => {
    const id = toBigIntId(tweet?.id);
    if (minId != null && id != null && id <= minId) return false;
    if (maxId != null && id != null && id >= maxId) return false;
    if (Number.isFinite(minMs) && tweet?.created_at) {
      const ms = Date.parse(tweet.created_at);
      if (Number.isFinite(ms) && ms < minMs) return false;
    }
    return true;
  });
}

export function mapPostsResult(parsed, filter = {}, fallbackError = '') {
  if (parsed?.ok && Array.isArray(parsed.data)) {
    const mapped = parsed.data.map(mapTweetItem).filter(Boolean);
    return { data: filterTweets(mapped, filter) };
  }
  const message = String(parsed?.error?.message || fallbackError || '读取帖子失败');
  return { errors: [{ title: 'Error', detail: message }] };
}
