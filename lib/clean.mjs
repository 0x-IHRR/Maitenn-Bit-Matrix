// 只保留原创、引用，以及接着自己帖子往下写的自我回复。回复评论者单独计数。
const DROP_KEYS = ['reply_to_others', 'reply_to_commenters', 'retweet'];

export function emptyDropped() {
  return { reply_to_others: 0, reply_to_commenters: 0, retweet: 0 };
}

function lookupRoot(conversationId, ctx) {
  if (!conversationId) return null;
  const id = String(conversationId);
  if (ctx.roots?.has(id)) return ctx.roots.get(id);
  const rootPost = ctx.byId.get(id);
  if (rootPost?.user_id) return String(rootPost.user_id);
  return null;
}

// 根帖作者只在「直接回复本号」的候选上才算未知并留给后续查询。回复别人时不额外查根帖。
export function classifyTweet(tweet, ctx) {
  const refs = tweet.referenced || [];
  if (refs.some(item => item.type === 'retweeted')) return { action: 'drop', reason: 'retweet' };
  const reply = refs.find(item => item.type === 'replied_to');
  if (!reply) {
    if (refs.some(item => item.type === 'quoted')) return { action: 'keep', kind: 'quote' };
    return { action: 'keep', kind: 'original' };
  }
  const selfId = String(ctx.userId);
  const directSelf = tweet.in_reply_to_user_id != null && String(tweet.in_reply_to_user_id) === selfId;
  const rootAuthor = lookupRoot(tweet.conversation_id, ctx);
  if (!directSelf) {
    if (rootAuthor && rootAuthor === selfId) return { action: 'drop', reason: 'reply_to_commenters' };
    return { action: 'drop', reason: 'reply_to_others' };
  }
  const parent = ctx.byId.get(String(reply.id));
  if (parent?.user_id && String(parent.user_id) !== selfId) return { action: 'drop', reason: 'reply_to_others' };
  if (parent?.conversation_id && tweet.conversation_id && String(parent.conversation_id) !== String(tweet.conversation_id)) {
    return { action: 'drop', reason: 'reply_to_others' };
  }
  if (!rootAuthor) return { action: 'pending', reason: 'root' };
  if (rootAuthor !== selfId) return { action: 'drop', reason: 'reply_to_others' };
  return { action: 'keep', kind: 'self_reply' };
}

export function classifyAll(tweets, { userId, extraPosts = [], roots = new Map() } = {}) {
  const byId = new Map();
  for (const post of [...extraPosts, ...tweets]) {
    if (!post?.post_id) continue;
    byId.set(String(post.post_id), { user_id: post.user_id ? String(post.user_id) : null, conversation_id: post.conversation_id ? String(post.conversation_id) : null });
  }
  const dropped = emptyDropped();
  const kept = [];
  const pending = [];
  for (const tweet of tweets) {
    const result = classifyTweet(tweet, { userId, byId, roots });
    if (result.action === 'keep') kept.push({ ...tweet, kind: result.kind });
    else if (result.action === 'pending') pending.push(tweet);
    else if (DROP_KEYS.includes(result.reason)) dropped[result.reason] += 1;
  }
  return { kept, dropped, pending };
}

export function postUrl(handle, postId) {
  return `https://x.com/${handle}/status/${postId}`;
}

export function buildXFeed({ runId, startedAt, finishedAt, lists, quota, accounts, posts, dropped, errors }) {
  return {
    schema: 'x-feed/v1',
    run_id: runId,
    source: 'A',
    source_detail: 'public-raw',
    lists,
    started_at: startedAt,
    finished_at: finishedAt,
    quota: quota ?? null,
    accounts,
    posts,
    dropped: { ...emptyDropped(), ...dropped },
    errors: errors || [],
  };
}
