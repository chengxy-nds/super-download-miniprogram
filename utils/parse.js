'use strict';
/**
 * Super 下载 · 小程序版解析核心（utils/parse.js）
 *
 * 能力与独立站 ~/workspace/super-download/api/parse.js v1.1.0 一致：
 * - 小红书：读页面 __INITIAL_STATE__ 的 noteDetailMap，取 imageList 原图与
 *   video.media.stream 视频地址；图片逐张去 ci / sns-img-bd / sns-img-al
 *   探测高清原图，实测像素与声明尺寸完全一致才算原图，否则标“预览图（1080）”。
 * - 抖音视频：短链跟随跳转后读页面 RENDER_DATA / __INIT_PROPS__ 或详情接口，
 *   play_addr 的 playwm 转 play 得到无水印原地址。
 * - 抖音图文：走 share/note 通道，读 _ROUTER_DATA，按 aweme_id 匹配作品，
 *   取作者、文案、标签和完整图片列表；帖子自带的幻灯片视频地址不用，避免误标成视频。
 * - 抖音动图：图文里每张图的 video.play_addr 提取成无水印 mp4（liveVideoUrl），
 *   界面标“动图”；小红书 Live 照片同样每张解析 liveVideoUrl，界面标“Live”。
 * - 失败时如实返回原因，不编造内容。
 *
 * 运行环境：微信小程序（wx.request）或 Node 单测（注入 mock wx）。
 * 不用 fetch / Buffer / AbortController / new URL，只用 wx.request +
 * Uint8Array，这样同一份代码能在小程序里跑，也能在 Node 里用 mock wx 测试。
 *
 * 解析链路：先走手机端直连（wx.request 从用户手机网络发出，是手机 IP，
 * 被拦概率比机房 IP 小很多；短链跳转由请求层自动跟随，解析最终返回的页面 HTML）；
 * 直连失败时再调 Vercel 的 /api/parse 做服务器兜底（见 parseWithFallback）。
 */

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const VERCEL_PARSE_URL = 'https://super-download-three.vercel.app/api/parse';

const FETCH_TIMEOUT_MS = 15000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getWx() {
  if (typeof wx !== 'undefined') return wx;
  if (typeof globalThis !== 'undefined' && globalThis.wx) return globalThis.wx;
  return null;
}

/** wx.request 的 Promise 封装。 */
function wxRequest(opts) {
  return new Promise((resolve, reject) => {
    const w = getWx();
    if (!w || typeof w.request !== 'function') {
      reject(new Error('当前环境不支持网络请求'));
      return;
    }
    w.request({
      url: opts.url,
      method: opts.method || 'GET',
      data: opts.data,
      header: opts.header || {},
      dataType: opts.dataType,
      responseType: opts.responseType,
      timeout: opts.timeout || FETCH_TIMEOUT_MS,
      success: (res) => resolve(res),
      fail: (err) => reject(new Error((err && err.errMsg) || '网络请求失败')),
    });
  });
}

function defaultHeaders(referer) {
  return {
    // 注意：微信可能改写 User-Agent，以真机实际发出的为准；关键是请求从手机网络发出。
    'User-Agent': MOBILE_UA,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    Referer: referer || 'https://www.xiaohongshu.com/',
    'Cache-Control': 'no-cache',
  };
}

/** GET 文本（页面 HTML），返回 { status, text }。 */
async function getText(url, referer, timeoutMs) {
  const res = await wxRequest({
    url,
    method: 'GET',
    header: defaultHeaders(referer),
    dataType: 'text',
    timeout: timeoutMs || FETCH_TIMEOUT_MS,
  });
  return {
    status: res.statusCode,
    text: typeof res.data === 'string' ? res.data : '',
  };
}

/** GET JSON，返回 { status, data }。 */
async function getJson(url, headers, timeoutMs) {
  const res = await wxRequest({
    url,
    method: 'GET',
    header: headers || {},
    dataType: 'json',
    timeout: timeoutMs || FETCH_TIMEOUT_MS,
  });
  return { status: res.statusCode, data: res.data };
}

/** POST JSON，返回 { status, data }。 */
async function postJson(url, data, timeoutMs) {
  const res = await wxRequest({
    url,
    method: 'POST',
    header: { 'Content-Type': 'application/json' },
    data,
    dataType: 'json',
    timeout: timeoutMs || 60000,
  });
  return { status: res.statusCode, data: res.data };
}

/** GET 前 192KB 二进制（Range 限流），返回 { status, bytes: Uint8Array, contentType }。 */
async function getBuffer(url, headers, timeoutMs) {
  const res = await wxRequest({
    url,
    method: 'GET',
    header: headers || {},
    responseType: 'arraybuffer',
    timeout: timeoutMs || 8000,
  });
  const raw = res.data;
  let u8 = null;
  if (raw instanceof Uint8Array) u8 = raw;
  else if (raw && typeof raw === 'object' && typeof raw.byteLength === 'number') {
    u8 = new Uint8Array(raw);
  }
  if (!u8) return null;
  if (u8.length > 196608) u8 = u8.slice(0, 196608);
  const h = res.header || {};
  return {
    status: res.statusCode,
    bytes: u8,
    contentType: h['Content-Type'] || h['content-type'] || '',
  };
}

function extractUrls(text) {
  const found = String(text || '').match(/https?:\/\/[^\s"'<>）】]+/g) || [];
  return found.map((u) => u.replace(/[.,;!?]+$/, ''));
}

/** 在 HTML 里找到 marker 后用大括号配对取出完整 JSON。 */
function extractBalancedJson(html, marker) {
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const brace = html.indexOf('{', start);
  if (brace < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = brace; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(brace, i + 1));
        } catch (e) {
          return null;
        }
      }
    }
  }
  return null;
}

function decodeEntities(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\\u002F/g, '/')
    .replace(/\\\//g, '/')
    .replace(/\\u([\dA-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/** 深度查找：按谓词返回第一个匹配值。 */
function deepFind(obj, pred, seen) {
  seen = seen || new Set();
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return undefined;
  seen.add(obj);
  if (pred(obj)) return obj;
  const values = Object.values(obj);
  for (let i = 0; i < values.length; i++) {
    const r = deepFind(values[i], pred, seen);
    if (r !== undefined) return r;
  }
  return undefined;
}

function collectStrings(obj, out, seen) {
  out = out || [];
  seen = seen || new Set();
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return out;
  seen.add(obj);
  const values = Object.values(obj);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v === 'string') out.push(v);
    else if (typeof v === 'object') collectStrings(v, out, seen);
  }
  return out;
}

// ---------- 图片尺寸解析（只读文件头，不下载整图；纯 Uint8Array 运算） ----------

function u16be(b, o) {
  return (b[o] << 8) | b[o + 1];
}
function u32be(b, o) {
  return (((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]) >>> 0;
}
function u16le(b, o) {
  return b[o] | (b[o + 1] << 8);
}

function parseImageSize(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
  if (!b || b.length < 24) return null;
  // JPEG
  if (b[0] === 0xff && b[1] === 0xd8) {
    let off = 2;
    while (off + 9 < b.length) {
      if (b[off] !== 0xff) break;
      const marker = b[off + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = u16be(b, off + 5);
        const w = u16be(b, off + 7);
        if (w > 0 && h > 0) return { width: w, height: h, format: 'jpeg' };
        return null;
      }
      const len = u16be(b, off + 2);
      if (len < 2) break;
      off += 2 + len;
    }
    return null;
  }
  // PNG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { width: u32be(b, 16), height: u32be(b, 20), format: 'png' };
  }
  // WebP
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
      b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === 'VP8X' && b.length >= 30) {
      return {
        width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)),
        height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)),
        format: 'webp',
      };
    }
    if (chunk === 'VP8 ' && b.length >= 30) {
      return {
        width: u16le(b, 26) & 0x3fff,
        height: u16le(b, 28) & 0x3fff,
        format: 'webp',
      };
    }
  }
  return null;
}

function isImageBytes(buf, contentType) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf || []);
  if (!b || b.length < 4) return false;
  const jpeg = b[0] === 0xff && b[1] === 0xd8;
  const png = b[0] === 0x89 && b[1] === 0x50;
  const webp =
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  if (jpeg || png || webp) return true;
  if (contentType && contentType.indexOf('image/') === 0) return true;
  return false;
}

const HD_HOSTS = ['ci.xiaohongshu.com', 'sns-img-bd.xhscdn.com', 'sns-img-al.xhscdn.com'];

function rawKeyFromUrl(url) {
  try {
    const s = String(url).split('?')[0].split('#')[0];
    const parts = s.split('/').filter(Boolean);
    let last = parts[parts.length - 1] || '';
    last = last.split('!')[0];
    return last;
  } catch (e) {
    return '';
  }
}

/** 探测一张图的高清原图：候选地址必须真实存在、是图片、像素与声明尺寸完全一致。 */
async function probeOriginal(previewUrl, declaredW, declaredH) {
  const key = rawKeyFromUrl(previewUrl);
  if (!key) return null;
  const candidates = [];
  for (let i = 0; i < HD_HOSTS.length; i++) {
    candidates.push('https://' + HD_HOSTS[i] + '/' + key);
    candidates.push('https://' + HD_HOSTS[i] + '/notes_pre_post/' + key);
  }
  // 每次最多 3 路并行
  for (let i = 0; i < candidates.length; i += 3) {
    const batch = candidates.slice(i, i + 3);
    const results = await Promise.all(
      batch.map(async (url) => {
        try {
          const r = await getBuffer(
            url,
            {
              'User-Agent': MOBILE_UA,
              Referer: 'https://www.xiaohongshu.com/',
              Range: 'bytes=0-196607',
            },
            8000
          );
          if (!r || (r.status !== 200 && r.status !== 206)) return null;
          const ct = (r.contentType || '').split(';')[0].trim();
          if (ct && ct.indexOf('image/') !== 0 && ct !== 'application/octet-stream') return null;
          if (!isImageBytes(r.bytes, ct)) return null;
          const size = parseImageSize(r.bytes);
          if (declaredW && declaredH) {
            if (!size || size.width !== declaredW || size.height !== declaredH) return null;
          } else if (!size) {
            return null;
          }
          return { url, width: size ? size.width : declaredW, height: size ? size.height : declaredH };
        } catch (e) {
          return null;
        }
      })
    );
    const hit = results.find(Boolean);
    if (hit) return hit;
  }
  return null;
}

// ---------- 小红书 ----------

function extractNoteIdFromHtml(html) {
  if (!html) return null;
  let m = html.match(/\/(?:explore|discovery\/item|notes)\/([0-9a-zA-Z]+)/);
  if (m) return m[1];
  m = html.match(/noteId["']?\s*[:=]\s*["']([0-9a-zA-Z]+)/);
  if (m) return m[1];
  return null;
}

function extractNoteIdFromUrl(url) {
  const m = String(url || '').match(/\/(?:explore|discovery\/item|notes)\/([0-9a-zA-Z]+)/) ||
    String(url || '').match(/noteId=([0-9a-zA-Z]+)/);
  return m ? m[1] : null;
}

function pickNoteFromState(state, noteId) {
  const map = state && state.note && state.note.noteDetailMap;
  if (!map) return null;
  if (noteId && map[noteId] && map[noteId].note) return map[noteId].note;
  const first = Object.values(map)[0];
  return first && first.note ? first.note : null;
}

function findLiveVideoUrl(item) {
  const strings = collectStrings(item);
  for (let i = 0; i < strings.length; i++) {
    const s = strings[i];
    const m = s.match(/https?:\/\/[^\s"'\\]+sns-video[^\s"'\\]*\.mp4[^\s"'\\]*/);
    if (m) return decodeEntities(m[0]);
    const m2 = s.match(/https?:\/\/sns-video-v\d+\.xhscdn\.com\/[^\s"'\\]+/);
    if (m2) return decodeEntities(m2[0]);
  }
  return null;
}

function normalizeXhsImage(item, index) {
  const raw =
    item.urlDefault || item.url || item.urlPre || (item.infoList && item.infoList[0] && item.infoList[0].url) || '';
  const url = decodeEntities(raw);
  const width = item.width || (item.infoList && item.infoList[0] && item.infoList[0].width) || null;
  const height = item.height || (item.infoList && item.infoList[0] && item.infoList[0].height) || null;
  return {
    index,
    url,
    width,
    height,
    liveVideoUrl: findLiveVideoUrl(item),
    quality: 'preview',
    originalUrl: null,
  };
}

/** 纯函数：从 __INITIAL_STATE__ 里取出笔记基础数据（不含高清原图探测，供单测用）。 */
function extractXhsNote(state, noteId, sourceUrl) {
  const note = pickNoteFromState(state, noteId);
  if (!note) return null;
  const user = note.user || {};
  const images = (Array.isArray(note.imageList) ? note.imageList : []).map((it, i) =>
    normalizeXhsImage(it, i)
  );
  let video = null;
  const stream = note.video && note.video.media && note.video.media.stream;
  if (stream) {
    const pick = (arr) => (Array.isArray(arr) && arr.length ? arr[0].masterUrl || arr[0].url : null);
    const vUrl = pick(stream.h264) || pick(stream.h265) || pick(stream.h266) || null;
    if (vUrl) {
      video = { url: decodeEntities(vUrl), coverUrl: images[0] ? images[0].url : null };
    }
  }
  const cover =
    (note.cover && (note.cover.urlDefault || note.cover.url)) ||
    (images[0] ? images[0].originalUrl || images[0].url : null);
  return {
    ok: true,
    platform: 'xiaohongshu',
    noteId: noteId || '',
    sourceUrl: sourceUrl || '',
    title: note.title || '',
    author: {
      name: user.nickname || user.nickName || '',
      avatar: decodeEntities(user.avatar || user.avatarUrl || ''),
      id: user.userId || user.id || '',
    },
    body: note.desc || '',
    tags: (Array.isArray(note.tagList) ? note.tagList : [])
      .map((t) => t.name || t.tagName || '')
      .filter(Boolean),
    coverUrl: cover ? decodeEntities(cover) : null,
    images,
    video,
    audioUrl: null,
    audioNote: video
      ? '视频本身带声音，独立音频需从视频中提取，本工具暂不提供在线提取，请直接下载视频。'
      : null,
  };
}

async function fetchXhsPage(url) {
  try {
    const r = await getText(url, 'https://www.xiaohongshu.com/');
    return { status: r.status, html: r.status === 200 ? r.text : r.text };
  } catch (e) {
    return { status: 0, html: '', error: e.message };
  }
}

function queryParam(url, name) {
  const m = String(url || '').match(new RegExp('[?&]' + name + '=([^&#]*)'));
  return m ? decodeURIComponent(m[1]) : '';
}

async function parseXiaohongshu(inputUrl) {
  // 1) 直接请求输入链接：短链（xhslink.cn）会在请求层跟随跳转到最终笔记页。
  const first = await fetchXhsPage(inputUrl);
  let html = first.status === 200 ? first.html : '';
  let state = html
    ? extractBalancedJson(html, '__INITIAL_STATE__') ||
      extractBalancedJson(html, '__INITIAL_SSR_STATE__')
    : null;
  const noteId = extractNoteIdFromHtml(html) || extractNoteIdFromUrl(inputUrl);

  // 2) 没读到状态时，用 noteId 换几个地址再试一次（404 / 空壳页都算失败，继续试）。
  if (!state && noteId) {
    const token = queryParam(inputUrl, 'xsec_token');
    const source = queryParam(inputUrl, 'xsec_source');
    const qs = token
      ? '?xsec_token=' + encodeURIComponent(token) +
        (source ? '&xsec_source=' + encodeURIComponent(source) : '')
      : '';
    const attempts = [
      'https://www.xiaohongshu.com/explore/' + noteId + qs,
      'https://www.xiaohongshu.com/discovery/item/' + noteId + qs,
      'https://www.rednote.com/explore/' + noteId + qs,
      'https://www.rednote.com/discovery/item/' + noteId + qs,
    ];
    for (let i = 0; i < attempts.length; i++) {
      if (attempts[i] === inputUrl) continue;
      await sleep(600);
      const p = await fetchXhsPage(attempts[i]);
      if (p.status === 200 && p.html && p.html.length >= 2000) {
        const s =
          extractBalancedJson(p.html, '__INITIAL_STATE__') ||
          extractBalancedJson(p.html, '__INITIAL_SSR_STATE__');
        if (s) {
          state = s;
          html = p.html;
          break;
        }
      }
    }
  }

  if (!state) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error:
        '小红书这次没能打开这篇笔记。可能原因：笔记已删除 / 私密 / 链接过期，或本次访问被小红书临时拦截。换个网络或过一会儿再试一次。',
    };
  }
  const base = extractXhsNote(state, noteId, inputUrl);
  if (!base) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '页面打开了，但里面没有这篇笔记的数据，可能是笔记已删除、私密或链接已过期。',
    };
  }

  // 逐张探测高清原图（3 路并行，分批）
  const images = base.images;
  for (let i = 0; i < images.length; i += 3) {
    const batch = images.slice(i, i + 3);
    const found = await Promise.all(
      batch.map((img) => (img.url ? probeOriginal(img.url, img.width, img.height) : Promise.resolve(null)))
    );
    found.forEach((hit, j) => {
      if (hit) {
        batch[j].originalUrl = hit.url;
        batch[j].quality = 'original';
        batch[j].width = hit.width || batch[j].width;
        batch[j].height = hit.height || batch[j].height;
      }
    });
  }
  return base;
}

// ---------- 抖音 ----------

function normalizeDouyinUrl(u) {
  return String(u).replace('/playwm/', '/play/');
}

/**
 * 抖音动图：图文里每张图自带的动态部分（images[i].video.play_addr），
 * 按帖子级视频同样的无水印规则提取，得到一段无水印短 mp4 地址。
 * - url_list 有地址：直接用，把 playwm 换成 play；
 * - uri 是不透明 vid：拼成规范的无水印播放地址。
 */
function douyinMotionUrl(video) {
  if (!video || typeof video !== 'object') return null;
  const playAddr = video.play_addr || {};
  const list = Array.isArray(playAddr.url_list) ? playAddr.url_list : [];
  if (list.length) return normalizeDouyinUrl(decodeEntities(list[0]));
  const uri = playAddr.uri || video.uri || '';
  if (!uri) return null;
  if (/^https?:\/\//.test(uri)) return normalizeDouyinUrl(decodeEntities(uri));
  return 'https://aweme.snssdk.com/aweme/v1/play/?video_id=' + encodeURIComponent(uri);
}

/** 抖音图文里的一张图：静态原地址 + 可选的动图视频地址（liveVideoUrl）。 */
function douyinImageEntry(img, index) {
  if (!img || typeof img !== 'object') return null;
  const urlList =
    (Array.isArray(img.url_list) && img.url_list) ||
    (Array.isArray(img.download_url_list) && img.download_url_list) ||
    [];
  const url = urlList[0] ? decodeEntities(urlList[0]) : '';
  if (!url) return null;
  return {
    index,
    url,
    width: img.width || null,
    height: img.height || null,
    liveVideoUrl: douyinMotionUrl(img.video),
    quality: 'preview',
    originalUrl: null,
  };
}

function awemeFromDetail(detail) {
  if (!detail) return null;
  const video = detail.video || {};
  const playAddr = video.play_addr || {};
  const list = Array.isArray(playAddr.url_list) ? playAddr.url_list : [];
  const urlList = list.map((x) => normalizeDouyinUrl(decodeEntities(x))).filter(Boolean);
  const coverList =
    (video.cover && video.cover.url_list) ||
    (video.dynamic_cover && video.dynamic_cover.url_list) ||
    [];
  const music = detail.music || {};
  const musicList = (music.play_url && music.play_url.url_list) || [];
  const author = detail.author || {};
  // 图文帖：detail.images 是图片列表，每张图可能自带动图（video.play_addr）。
  const images = (Array.isArray(detail.images) ? detail.images : [])
    .map((im, i) => douyinImageEntry(im, i))
    .filter(Boolean);
  return {
    videoUrl: urlList[0] || null,
    videoUrls: urlList,
    images,
    coverUrl: coverList[0] ? decodeEntities(coverList[0]) : null,
    audioUrl: musicList[0] ? decodeEntities(musicList[0]) : null,
    authorName: author.nickname || '',
    authorAvatar:
      author.avatar_thumb && author.avatar_thumb.url_list
        ? decodeEntities(author.avatar_thumb.url_list[0] || '')
        : '',
    authorId: author.uid || author.short_id || '',
    desc: detail.desc || '',
    createTime: detail.create_time || null,
  };
}

/** 在 _ROUTER_DATA 里找目标作品：优先 aweme_id 完全一致的条目，否则取第一个带图/文案的条目。 */
function findNoteItem(data, awemeId) {
  let fallback = null;
  const seen = new Set();
  const walk = (o) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return null;
    seen.add(o);
    if (Array.isArray(o)) {
      for (let i = 0; i < o.length; i++) {
        const r = walk(o[i]);
        if (r) return r;
      }
      return null;
    }
    const list = o.item_list;
    if (Array.isArray(list) && list.length) {
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        if (!it || typeof it !== 'object') continue;
        if (String(it.aweme_id || it.id || '') === String(awemeId)) return it;
        if (!fallback && (Array.isArray(it.images) || typeof it.desc === 'string')) fallback = it;
      }
    }
    const values = Object.values(o);
    for (let i = 0; i < values.length; i++) {
      const r = walk(values[i]);
      if (r) return r;
    }
    return null;
  };
  return walk(data) || fallback;
}

/** 纯函数：从 _ROUTER_DATA 解析图文帖（作者、文案、标签、图片列表）。 */
function parseDouyinNoteData(data, awemeId, resolved) {
  const first = findNoteItem(data, awemeId);
  if (!first) return null;
  const images = (Array.isArray(first.images) ? first.images : [])
    .map((im, i) => douyinImageEntry(im, i))
    .filter(Boolean);
  if (!images.length && !first.desc) return null;
  const author = first.author || {};
  const music = first.music || {};
  const musicList = (music.play_url && music.play_url.url_list) || [];
  const n = {
    videoUrl: null,
    videoUrls: [],
    images,
    coverUrl: images[0] ? images[0].url : null,
    audioUrl: musicList[0] ? decodeEntities(musicList[0]) : null,
    authorName: author.nickname || '',
    authorAvatar:
      author.avatar_thumb && author.avatar_thumb.url_list
        ? decodeEntities(author.avatar_thumb.url_list[0] || '')
        : '',
    authorId: author.uid || author.short_id || '',
    desc: first.desc || '',
    createTime: first.create_time || null,
  };
  return finishDouyin(n, awemeId, resolved);
}

/** 纯函数：从 RENDER_DATA / __INIT_PROPS__ 解析视频帖。 */
function parseDouyinVideoData(data, awemeId, resolved) {
  const detail = deepFind(data, (o) => o && o.aweme_detail && typeof o.aweme_detail === 'object');
  const found = detail ? detail.aweme_detail : deepFind(data, (o) => o && o.play_addr && o.author);
  if (!found) return null;
  const n = awemeFromDetail(found);
  if (!n.videoUrl && !(n.images && n.images.length)) return null;
  return finishDouyin(n, awemeId, resolved);
}

function extractAwemeIdFromHtml(html) {
  if (!html) return null;
  let m = html.match(/"aweme_id"\s*:\s*"(\d+)"/) || html.match(/"aweme_id"\s*:\s*(\d+)/);
  if (m) return m[1];
  m = html.match(/\/(?:video|note)\/(\d+)/);
  if (m) return m[1];
  m = html.match(/aweme_id=(\d+)/);
  if (m) return m[1];
  return null;
}

function extractAwemeIdFromUrl(url) {
  const m = String(url || '').match(/\/(?:video|note)\/(\d+)/);
  return m ? m[1] : null;
}

async function parseDouyin(inputUrl) {
  // 直接请求输入链接：短链会在请求层跟随跳转，返回最终页面 HTML。
  let html = '';
  try {
    const r = await getText(inputUrl, 'https://www.douyin.com/', FETCH_TIMEOUT_MS);
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  const awemeId = extractAwemeIdFromHtml(html) || extractAwemeIdFromUrl(inputUrl);

  if (html && html.length > 2000) {
    // 图文帖：_ROUTER_DATA
    const routerData = extractBalancedJson(html, '_ROUTER_DATA');
    if (routerData) {
      const n = parseDouyinNoteData(routerData, awemeId, inputUrl);
      if (n) return n;
    }
    // 视频帖：RENDER_DATA / __INIT_PROPS__
    const renderData =
      extractBalancedJson(html, 'RENDER_DATA') || extractBalancedJson(html, '__INIT_PROPS__');
    if (renderData) {
      const n = parseDouyinVideoData(renderData, awemeId, inputUrl);
      if (n) return n;
    }
  }

  // 再试官方详情接口（需要 aweme_id）
  if (awemeId) {
    try {
      const msToken = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      const r = await getJson(
        'https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=' + awemeId + '&msToken=' + msToken,
        {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://www.douyin.com/video/' + awemeId,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Accept: 'application/json, text/plain, */*',
        }
      );
      if (r.status === 200 && r.data && r.data.aweme_detail) {
        const n = awemeFromDetail(r.data.aweme_detail);
        if (n.videoUrl || (n.images && n.images.length)) return finishDouyin(n, awemeId, inputUrl);
      }
    } catch (e) {
      // 详情接口失败也如实走到底部的统一报错，不在这里编内容。
    }
  }

  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '抖音这次没能读到这条作品的数据，可能是链接已失效，或抖音拦截了本次访问。换个网络或过一会儿再试一次。',
  };
}

function finishDouyin(n, awemeId, resolved) {
  // 图文帖：有图片列表就是图文，帖子自带的幻灯片视频地址不用，避免误标成视频。
  const isImage = Array.isArray(n.images) && n.images.length > 0;
  return {
    ok: true,
    platform: 'douyin',
    noteType: isImage ? 'image' : 'video',
    noteId: awemeId || '',
    sourceUrl: resolved || '',
    title: (n.desc || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.desc,
    tags: (n.desc.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: n.coverUrl || (isImage ? n.images[0].url : null),
    images: isImage ? n.images : [],
    video: !isImage && n.videoUrl ? { url: n.videoUrl, coverUrl: n.coverUrl } : null,
    audioUrl: n.audioUrl,
    audioNote: n.audioUrl ? null : '这条作品没有提供独立的背景音乐地址，音乐在视频文件里。',
  };
}

// ---------- 入口 ----------

/** 手机端直连解析：先认平台，再按平台解析。失败如实返回原因。 */
async function parseNote(input) {
  const text = String(input || '').trim();
  if (!text) {
    return { ok: false, errorCode: 'bad_input', error: '请先粘贴小红书或抖音的链接。' };
  }
  const urls = extractUrls(text);
  const url = urls[0] || text;
  const isDouyin = /douyin\.com|iesdouyin|v\.douyin\.com/.test(url);
  const isXhs = /xiaohongshu\.com|rednote\.com|xhslink\.cn|xhslink\.com/.test(url);
  if (!isDouyin && !isXhs) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没认出这是小红书或抖音的链接，请粘贴 App 里复制的完整分享链接。',
    };
  }
  try {
    return isDouyin ? await parseDouyin(url) : await parseXiaohongshu(url);
  } catch (e) {
    return {
      ok: false,
      errorCode: 'parse_error',
      error: '解析时出了点问题：' + ((e && e.message) || '未知错误') + '，请重试一次。',
    };
  }
}

/** 服务器兜底：调 Vercel 的 /api/parse（同一份解析逻辑，跑在服务器上）。 */
async function parseViaVercel(input) {
  const res = await postJson(VERCEL_PARSE_URL, { input }, 60000);
  if (res && res.data && typeof res.data === 'object') return res.data;
  return { ok: false, errorCode: 'fallback_error', error: '服务器解析没有返回有效结果。' };
}

/**
 * 完整解析：先手机直连，直连失败再调 Vercel 兜底。
 * 返回 { result, via }，via 是 'direct'（手机直连）/ 'vercel'（服务器兜底）/ 'none'（都失败）。
 */
async function parseWithFallback(input) {
  const direct = await parseNote(input);
  if (direct.ok) return { result: direct, via: 'direct' };
  let fb = null;
  try {
    fb = await parseViaVercel(input);
  } catch (e) {
    fb = null;
  }
  if (fb && fb.ok) return { result: fb, via: 'vercel', directError: direct.error };
  return { result: direct, via: 'none', directError: direct.error };
}

module.exports = {
  VERCEL_PARSE_URL,
  parseNote,
  parseWithFallback,
  parseViaVercel,
  parseXiaohongshu,
  parseDouyin,
  extractXhsNote,
  parseDouyinNoteData,
  parseDouyinVideoData,
  finishDouyin,
  awemeFromDetail,
  douyinImageEntry,
  douyinMotionUrl,
  probeOriginal,
  extractBalancedJson,
  decodeEntities,
  extractUrls,
  parseImageSize,
  isImageBytes,
  rawKeyFromUrl,
  extractAwemeIdFromHtml,
  extractNoteIdFromHtml,
};
