const PLAYER_ENDPOINT = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false';
const INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const NEXT_ENDPOINT = `https://www.youtube.com/youtubei/v1/next?key=${INNERTUBE_KEY}&prettyPrint=false`;
const MAX_COMMENT_PAGES = 2;
const MAX_REPLY_THREADS = 8;
const QUESTION_RE = /\?|\b(what|which|how|when|where|why|who|need|needed|required|requirements?|documents?|salary|fee|fees|apply|application|eligib\w*|last date|deadline)\b/i;
const CAPTION_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_4) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/85.0.4183.83 Safari/537.36,gzip(gfe)';
const PLAYER_CLIENTS = [
  {
    name: 'ANDROID',
    version: '20.10.38',
    ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
    extra: {},
  },
  {
    name: 'IOS',
    version: '20.10.4',
    ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3 like Mac OS X;)',
    extra: { deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.1.22D72' },
  },
  {
    name: 'WEB',
    version: '2.20250312.04.00',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    extra: {},
  },
];
const CACHE_NAME = 'yt-essentials-v11';
const TTL_MS = 6 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{11}$/;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extra,
    },
  });
}

function videoIdFrom(input) {
  const raw = String(input || '').trim();
  if (!raw || raw.length > 2048) return null;
  if (ID_RE.test(raw)) return raw;

  let url;
  try {
    url = new URL(raw);
  } catch {
    try {
      url = new URL(`https://${raw}`);
    } catch {
      return null;
    }
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  let id = null;
  if (host === 'youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0];
  } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    id = url.searchParams.get('v');
    if (!id) {
      const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/);
      if (match) id = match[1];
    }
  }
  return id && ID_RE.test(id) ? id : null;
}

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function walkJson(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkJson(item, visit);
    return;
  }
  visit(node);
  for (const value of Object.values(node)) walkJson(value, visit);
}

function textFrom(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  if (typeof value.simpleText === 'string') return value.simpleText;
  if (Array.isArray(value.runs)) return value.runs.map((run) => run.text || '').join('');
  if (typeof value.content === 'string') return value.content;
  if (typeof value.text === 'string') return value.text;
  for (const key of ['content', 'text', 'value']) {
    if (value[key] && typeof value[key] === 'object') {
      const nested = textFrom(value[key]);
      if (nested) return nested;
    }
  }
  return '';
}

function collectTokens(node) {
  const tokens = [];
  walkJson(node, (obj) => {
    const token = obj.continuationCommand?.token;
    if (typeof token === 'string' && token && !tokens.includes(token)) tokens.push(token);
  });
  return tokens;
}

// Continuation tokens are URL-encoded protobuf strings with base64 fields;
// decode the readable parts so the section and reply tokens can be identified.
function decodeTokenText(token) {
  let out = token;
  try { out = decodeURIComponent(token); } catch { /* keep original */ }
  const readable = out.split(/[^A-Za-z0-9+/=]+/).map((part) => {
    if (part.length < 8) return '';
    try { return atob(part); } catch { return ''; }
  });
  return `${out} ${readable.join(' ')}`.toLowerCase();
}

function countFrom(value) {
  const number = Number(String(textFrom(value) || '').replace(/[^0-9]/g, ''));
  return Number.isFinite(number) ? number : 0;
}

// A comments response mixes lightweight commentViewModel shells with the real
// text in commentEntityPayload mutations. Join them by comment id so both the
// current and the older commentRenderer shapes are handled.
function parseCommentPage(page) {
  const entities = new Map();
  walkJson(page, (obj) => {
    const payload = obj.commentEntityPayload;
    if (!payload) return;
    const props = payload.properties || {};
    const id = props.commentId || payload.key;
    if (!id || entities.has(id)) return;
    const author = payload.author || props.author || {};
    const toolbar = payload.toolbar || props.toolbar || {};
    entities.set(id, {
      id,
      text: textFrom(props.content) || textFrom(payload.content),
      author: textFrom(author.displayName) || textFrom(author.name) || textFrom(props.authorButtonA11y),
      channelId: author.channelId || author.browseEndpoint?.browseId || null,
      replyCount: countFrom(toolbar.replyCount ?? props.replyCount ?? props.replyCountText),
      isOwner: Boolean(author.isCreator || author.isOwner),
    });
  });

  const comments = [];
  const seen = new Set();
  const add = (comment) => {
    if (!comment.text) return;
    const key = comment.id || comment.text;
    if (seen.has(key)) return;
    seen.add(key);
    comments.push(comment);
  };

  walkJson(page, (obj) => {
    const thread = obj.commentThreadRenderer;
    if (!thread) return;
    const viewModel = thread.commentViewModel?.commentViewModel || thread.commentViewModel;
    const renderer = thread.comment?.commentRenderer;
    const id = viewModel?.commentId || renderer?.commentId;
    const entity = id ? entities.get(id) : null;
    const tokens = collectTokens(thread);
    add({
      id,
      text: entity?.text || textFrom(renderer?.contentText),
      author: entity?.author || textFrom(renderer?.authorText),
      channelId: entity?.channelId || renderer?.authorEndpoint?.browseEndpoint?.browseId || null,
      replyCount: entity?.replyCount ?? countFrom(renderer?.replyCountText),
      replyToken: tokens.find((token) => decodeTokenText(token).includes('comment-replies')) || tokens[0] || null,
      isOwner: Boolean(entity?.isOwner),
    });
  });

  walkJson(page, (obj) => {
    const viewModel = obj.commentViewModel;
    if (!viewModel) return;
    const inner = viewModel.commentViewModel || viewModel;
    const entity = inner.commentId ? entities.get(inner.commentId) : null;
    if (entity) add({ ...entity, replyToken: null });
  });

  walkJson(page, (obj) => {
    const renderer = obj.commentRenderer;
    if (!renderer) return;
    add({
      id: renderer.commentId,
      text: textFrom(renderer.contentText),
      author: textFrom(renderer.authorText),
      channelId: renderer.authorEndpoint?.browseEndpoint?.browseId || null,
      replyCount: countFrom(renderer.replyCountText),
      replyToken: collectTokens(renderer)[0] || null,
      isOwner: false,
    });
  });

  const replyTokens = new Set(comments.map((comment) => comment.replyToken).filter(Boolean));
  const pageTokens = collectTokens(page);
  const pageToken = pageTokens.find((token) => decodeTokenText(token).includes('get_ranked_streams'))
    || pageTokens.find((token) => {
      if (replyTokens.has(token)) return false;
      const text = decodeTokenText(token);
      return !text.includes('comment-replies') && !text.includes('comments-section');
    }) || null;
  return { comments, pageToken };
}

function parseCaptions(xml) {
  const segments = [];

  const srv3 = /<p\s+t="(\d+)"\s+d="(\d+)"[^>]*>([\s\S]*?)<\/p>/g;
  for (const match of xml.matchAll(srv3)) {
    const text = decodeEntities(match[3].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (text) segments.push({ startMs: Number(match[1]), durMs: Number(match[2]), text });
  }
  if (segments.length) return segments;

  const classic = /<text\s+start="([\d.]+)"\s+dur="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g;
  for (const match of xml.matchAll(classic)) {
    const text = decodeEntities(match[3].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (text) {
      segments.push({ startMs: Math.round(Number(match[1]) * 1000), durMs: Math.round(Number(match[2]) * 1000), text });
    }
  }
  return segments;
}

function pickTrack(tracks, requested) {
  if (!tracks.length) return null;
  const exact = requested && tracks.find((track) => track.languageCode === requested || track.vssId === requested);
  if (exact) return exact;
  const english = tracks.find((track) => track.languageCode === 'en' && track.kind !== 'asr');
  return english || tracks.find((track) => track.languageCode === 'en') || tracks[0];
}

function looksBlocked(status) {
  const reason = String(status?.reason || '').toLowerCase();
  return status?.status === 'LOGIN_REQUIRED' || /bot|sign in to confirm|unusual traffic|recaptcha/.test(reason);
}

async function fetchPlayer(id, client) {
  const response = await fetch(PLAYER_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': client.ua },
    body: JSON.stringify({
      context: { client: { clientName: client.name, clientVersion: client.version, hl: 'en', gl: 'US', ...client.extra } },
      videoId: id,
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

function extractPlayerJson(html) {
  const marker = 'ytInitialPlayerResponse';
  const index = html.indexOf(marker);
  if (index === -1) return null;
  const start = html.indexOf('{', index + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const char = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

async function fetchWatchPage(id) {
  try {
    const response = await fetch(`https://www.youtube.com/watch?v=${id}&hl=en`, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'accept-language': 'en-US,en;q=0.9',
        cookie: 'CONSENT=YES+cb.20210328-17-p0.en+FX+667',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) return null;
    const html = await response.text();
    if (html.includes('class="g-recaptcha"')) return null;
    return extractPlayerJson(html);
  } catch {
    return null;
  }
}

async function fetchOEmbed(id) {
  try {
    const response = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`, {
      headers: { 'user-agent': CAPTION_UA },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!data.title) return null;
    return {
      playabilityStatus: { status: 'UNPLAYABLE' },
      videoDetails: { title: data.title, author: data.author_name || '', shortDescription: '', lengthSeconds: 0 },
    };
  } catch {
    return null;
  }
}

async function resolvePlayer(id) {
  let partial = null;
  let blocked = false;
  for (const client of PLAYER_CLIENTS) {
    const player = await fetchPlayer(id, client);
    if (!player) continue;
    const status = player.playabilityStatus || {};
    if (looksBlocked(status)) {
      blocked = true;
      continue;
    }
    if (status.status === 'OK' && player.videoDetails?.title) return player;
    if (player.videoDetails?.title && !partial) partial = player;
  }
  if (partial) return partial;
  if (blocked) {
    const fromPage = await fetchWatchPage(id);
    if (fromPage?.videoDetails?.title) return fromPage;
    const fromOEmbed = await fetchOEmbed(id);
    if (fromOEmbed) return fromOEmbed;
    throw new ApiError(429, 'YouTube is asking for a bot check from this server address. Try again in a few minutes.');
  }
  throw new ApiError(404, 'This video is not available.');
}

async function fetchNext(body, visitorData) {
  const client = PLAYER_CLIENTS[2];
  const contextClient = { clientName: client.name, clientVersion: client.version, hl: 'en', gl: 'US' };
  if (visitorData) contextClient.visitorData = visitorData;
  const response = await fetch(NEXT_ENDPOINT, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': client.ua,
      'x-youtube-client-name': '1',
      'x-youtube-client-version': client.version,
    },
    body: JSON.stringify({
      context: { client: contextClient, user: {} },
      contentCheckOk: true,
      racyCheckOk: true,
      ...body,
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) return null;
  return response.json().catch(() => null);
}

async function buildComments(id, channelId) {
  const empty = { id, pairs: [], scanned: 0, limited: false, blocked: false, notice: null };
  const first = await fetchNext({ videoId: id });
  if (!first) {
    return { ...empty, limited: true, blocked: true, notice: 'Comments could not be loaded right now. Everything else is still ready.' };
  }
  if (looksBlocked(first.playabilityStatus) || first.error) {
    return { ...empty, limited: true, blocked: true, notice: 'YouTube blocked the comment request from this server. Everything else is still ready.' };
  }

  const visitorData = first.responseContext?.visitorData || null;
  const sectionToken = collectTokens(first).find((token) => decodeTokenText(token).includes('comments-section')) || null;
  if (!sectionToken) return { ...empty, limited: true, notice: 'This video has no comments available.' };

  let page = await fetchNext({ continuation: sectionToken }, visitorData);
  if (!page) {
    return { ...empty, limited: true, blocked: true, notice: 'Comments could not be loaded right now. Everything else is still ready.' };
  }

  const top = [];
  const seen = new Set();
  let pageToken = null;
  let hasMore = false;
  for (let index = 0; index < MAX_COMMENT_PAGES; index++) {
    const parsed = parseCommentPage(page);
    for (const comment of parsed.comments) {
      const key = comment.id || comment.text;
      if (seen.has(key)) continue;
      seen.add(key);
      top.push(comment);
    }
    pageToken = parsed.pageToken;
    if (!pageToken) break;
    hasMore = true;
    if (index === MAX_COMMENT_PAGES - 1) break;
    const nextPage = await fetchNext({ continuation: pageToken }, visitorData);
    if (!nextPage) break;
    page = nextPage;
  }

  const withReplies = top.filter((comment) => comment.replyCount > 0 || comment.replyToken);
  // YouTube only reveals who replied after a thread is opened, so check the
  // question-like comments first to make the limited thread budget count.
  withReplies.sort((a, b) => {
    const questionDiff = Number(QUESTION_RE.test(b.text)) - Number(QUESTION_RE.test(a.text));
    return questionDiff || (b.replyCount || 0) - (a.replyCount || 0);
  });
  const candidates = withReplies.slice(0, MAX_REPLY_THREADS);
  const pairs = [];
  let checked = 0;
  for (const comment of candidates) {
    if (!comment.replyToken) continue;
    const replyPage = await fetchNext({ continuation: comment.replyToken }, visitorData);
    checked++;
    if (!replyPage) continue;
    const replies = parseCommentPage(replyPage).comments
      .map((reply) => ({
        text: reply.text,
        author: reply.author,
        isOwner: (Boolean(channelId) && reply.channelId === channelId) || reply.isOwner,
      }))
      .filter((reply) => reply.text && reply.text !== comment.text);
    const fromPublisher = replies.filter((reply) => reply.isOwner);
    if (!fromPublisher.length) continue;
    pairs.push({ question: comment.text, author: comment.author, replies: fromPublisher });
  }

  const limited = hasMore || withReplies.length > candidates.length;
  return {
    id,
    pairs,
    scanned: top.length,
    limited,
    blocked: false,
    notice: !pairs.length
      ? `No reply from the video's publisher was found in the first ${top.length} comments (${checked} threads checked).`
      : limited
        ? `Only the first ${top.length} comments and ${checked} reply threads were checked. A publisher answer may be further down.`
        : null,
  };
}

async function getComments(id, channelId) {
  const cacheUrl = new URL(`/api/comments?id=${encodeURIComponent(id)}`, 'https://cache.local');
  let cache;
  try {
    cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(cacheUrl);
    if (hit) {
      const cached = await hit.json();
      if (Date.now() - cached.cachedAt < TTL_MS) return { data: cached.data, cached: true };
      await cache.delete(cacheUrl);
    }
  } catch {
    cache = null;
  }

  const data = await buildComments(id, channelId);
  if (cache && !data.blocked) {
    try {
      await cache.put(cacheUrl, new Response(JSON.stringify({ cachedAt: Date.now(), data }), {
        headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=21600' },
      }));
    } catch {
      // A full cache must never break an extraction.
    }
  }
  return { data, cached: false };
}

async function fetchCaptions(track) {
  let captionUrl;
  try {
    captionUrl = new URL(track.baseUrl);
  } catch {
    return [];
  }
  if (captionUrl.protocol !== 'https:' || !captionUrl.hostname.endsWith('.youtube.com')) {
    return [];
  }
  const response = await fetch(captionUrl.toString(), {
    headers: { 'user-agent': CAPTION_UA },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) return [];
  return parseCaptions(await response.text());
}

async function buildPayload(id, requestedLang) {
  const player = await resolvePlayer(id);
  const status = player.playabilityStatus || {};
  const degraded = status.status !== 'OK';
  const details = player.videoDetails || {};
  if (!details.title) throw new ApiError(404, 'This video is not available.');

  const tracks = degraded ? [] : (player.captions?.playerCaptionsTracklistRenderer?.captionTracks || []);
  const track = pickTrack(tracks, requestedLang);
  const transcript = track ? await fetchCaptions(track) : [];

  return {
    id,
    title: details.title,
    description: details.shortDescription || '',
    author: details.author || '',
    channelId: details.channelId || '',
    lengthSeconds: Number(details.lengthSeconds) || 0,
    thumbnail: `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`,
    tracks: tracks.map((item) => ({
      code: item.languageCode,
      label: item.name?.simpleText || item.name?.runs?.[0]?.text || item.languageCode,
      generated: item.kind === 'asr' || item.vssId?.startsWith('a.'),
    })),
    captionLanguage: track?.languageCode || null,
    transcript,
    degraded,
    notice: degraded ? 'YouTube limited this request, so only the thumbnail and text details are available. Try again in a few minutes for the transcript.' : null,
  };
}

async function getVideo(id, requestedLang) {
  const cacheUrl = new URL(`/api/video?id=${encodeURIComponent(id)}&lang=${encodeURIComponent(requestedLang || '')}`, 'https://cache.local');
  let cache;
  try {
    cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(cacheUrl);
    if (hit) {
      const cached = await hit.json();
      if (Date.now() - cached.cachedAt < TTL_MS) return { data: cached.data, cached: true };
      await cache.delete(cacheUrl);
    }
  } catch {
    cache = null;
  }

  const data = await buildPayload(id, requestedLang);
  if (cache && !data.degraded) {
    try {
      await cache.put(cacheUrl, new Response(JSON.stringify({ cachedAt: Date.now(), data }), {
        headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=21600' },
      }));
    } catch {
      // A full cache must never break an extraction.
    }
  }
  return { data, cached: false };
}

async function handleVideo(request, url) {
  const id = videoIdFrom(url.searchParams.get('url') || url.searchParams.get('id'));
  if (!id) return json({ error: 'That link does not look like a YouTube video. Paste a full video URL or an 11-character video ID.' }, 400);

  const lang = (url.searchParams.get('lang') || '').slice(0, 16) || null;
  try {
    const { data, cached } = await getVideo(id, lang);
    return json(data, 200, { 'x-cache': cached ? 'HIT' : 'MISS' });
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    return json({ error: 'Extraction failed. YouTube may be busy; try again in a minute.' }, 502);
  }
}

async function handleComments(url) {
  const id = videoIdFrom(url.searchParams.get('url') || url.searchParams.get('id'));
  if (!id) return json({ error: 'That link does not look like a YouTube video. Paste a full video URL or an 11-character video ID.' }, 400);
  const channelId = (url.searchParams.get('channel') || '').slice(0, 64);
  try {
    const { data, cached } = await getComments(id, channelId);
    return json(data, 200, { 'x-cache': cached ? 'HIT' : 'MISS' });
  } catch {
    return json({
      id,
      pairs: [],
      scanned: 0,
      limited: true,
      blocked: false,
      notice: 'Comments could not be loaded right now. Everything else is still ready.',
    });
  }
}

async function handleThumbnail(url) {
  const id = videoIdFrom(url.searchParams.get('id'));
  if (!id) return json({ error: 'Invalid video ID.' }, 400);

  const cacheUrl = new URL(`/api/thumb?id=${id}`, 'https://cache.local');
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(cacheUrl);
    if (hit) return hit;
  } catch {
    // Cache is optional.
  }

  let response = await fetch(`https://i.ytimg.com/vi/${id}/maxresdefault.jpg`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok || (Number(response.headers.get('content-length')) || 0) < 1000) {
    response = await fetch(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, { signal: AbortSignal.timeout(10000) });
  }
  if (!response.ok) return json({ error: 'Thumbnail is not available for this video.' }, 404);

  const result = new Response(response.body, {
    headers: {
      'content-type': response.headers.get('content-type') || 'image/jpeg',
      'cache-control': 'public, max-age=86400',
    },
  });
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(cacheUrl, result.clone());
  } catch {
    // Cache is optional.
  }
  return result;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/video') return handleVideo(request, url);
      if (url.pathname === '/api/comments') return handleComments(url);
      if (url.pathname === '/api/thumb') return handleThumbnail(url);
      if (url.pathname.startsWith('/api/')) return json({ error: 'Unknown endpoint.' }, 404);
    } catch (error) {
      return json({ error: 'This request could not be completed. Try again in a minute.' }, 500);
    }
    return env.ASSETS.fetch(request);
  },
};
