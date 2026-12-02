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
 * - 抖音 ttwid（2026-12-01 沙箱实测）：裸抓短链只回 75KB 空壳页，_ROUTER_DATA 在但
 *   videoInfoRes 出现 0 次，拿不到数据；先向 ttwid.bytedance.com 注册 ttwid（见
 *   registerDouyinTtwid），再用干净地址 https://www.iesdouyin.com/share/note/<id>/
 *   或 /share/video/<id>/、带 Cookie: ttwid=<值> 抓分享页（133KB，videoInfoRes 在），
 *   才能拿到数据。短链跳转落地的带跟踪参数地址即使带 cookie 也拿不到数据，所以
 *   必须用干净地址。空数据时重注册一次再试；注册失败如实走老报错，不编内容。
 *   注意：wx.request 的响应头里 Set-Cookie 是否可读、发 Cookie 请求头时微信是否
 *   改写/忽略，都是不确定的——代码里照常发，真机结果以用户实测为准。
 * - 抖音动图：图文里每张图的 video.play_addr 提取成无水印 mp4（liveVideoUrl），
 *   界面标“动图”；小红书 Live 照片同样每张解析 liveVideoUrl，界面标“Live”。
 * - 快手：短链跟随跳转后读移动分享页 m.gifshow.com/fw/photo/<id> 的内嵌 JSON，
 *   mainMvUrls[0].url 是无水印 mp4，caption 是文案，userName 是作者，
 *   coverUrls[0].url 是封面，audioUrls[0].url 是背景音乐 m4a；图集无官方字段名，
 *   通用抓取不到就明确报“该作品图片暂不支持”；反爬短 JSON 明确报 blocked。
 * - 哔哩哔哩：BV 号是作品 id；元信息优先调 view 接口（带 buvid3 游客 Cookie；
 *   无 Cookie 时 view 在机房 IP 上 3/3 返回 -412，带 buvid3 后返回 code 0；
 *   -400 有限次重试，空数据 / -412 重注册一次再试，网络失败重试一次，仍失败
 *   走页面兜底），被拦时改读视频页
 *   __INITIAL_STATE__.videoData；取流用 platform=html5&high_quality=1 取单文件
 *   MP4（不做 DASH 合并）；分 P 列表展示、可选分 P（默认第 1 个）；匿名清晰度
 *   按视频而定，结果里写实际返回的清晰度；直链有效期短，现解析现下载。
 * - 微博：链接形态 weibo.com/<uid>/<bid>、m.weibo.cn/status/<mid>、
 *   video.weibo.com/show?fid=、mapp.api.weibo.cn/fx/*.html、t.cn（后两者先跟随
 *   跳转再归一；小程序里 wx.request 自动跟随跳转，拿不到最终 URL 时从返回的页面
 *   HTML 里找帖子 id，找不到就交给服务器兜底）；bid 是 base62 短码，转 mid 见
 *   weiboBidToMid（已用真实帖子验证：bid PnoNfF9Be ↔ mid 5155768539808352）。
 *   先访客会话 POST visitor.passport.weibo.cn/visitor/genvisitor2（body
 *   cb=visitor_gray_callback&tid=&from=weibo）取 sub/subp 设 Cookie，再调
 *   m.weibo.cn/statuses/show 取文案（raw_text 优先）、作者、九宫格 pics[].large.url
 *   （pic_num>9 重调取全量）、长文补调 statuses/extend、视频按 mp4_720p_mp4 →
 *   stream_url_hd → mp4_hd_mp4 → stream_url → mp4_ld_mp4 取 ≤720p，转发帖递归；
 *   高清另跑 weibo.com 访客流程 + ajax/statuses/show 的 playback_list（mime
 *   video/mp4，按宽高码率倒序第一条），只在更清晰时替换。遇 418 退避重试，访客
 *   Cookie 过期重跑 genvisitor，不用写死的旧 Cookie；无 Cookie 时接口 302 到访客
 *   鉴权页是预期行为。音频没有单独取法（在视频文件里）；原图以 pics[].large.url 为准。
 *   注意：小程序里 wx.request 的 Cookie / User-Agent 可能被微信改写或忽略，直连
 *   微博不一定每次都通，不通时走 Vercel 服务器兜底（需部署后才有微博）；另外
 *   m.weibo.cn、visitor.passport.weibo.cn、weibo.com、passport.weibo.com、
 *   video.weibo.com、t.cn、mapp.api.weibo.cn 及图片/视频 CDN 域名要加进小程序的
 *   request / downloadFile 合法域名，否则直连会被微信拦截。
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

/** GET 文本（页面 HTML），返回 { status, text }。headers 传了就用传的，否则用默认头。 */
async function getText(url, referer, timeoutMs, headers) {
  const res = await wxRequest({
    url,
    method: 'GET',
    header: headers || defaultHeaders(referer),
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

// ---------- 抖音 ttwid ----------
// 2026-12-01 沙箱实测（呆呆颠图文 https://v.douyin.com/P8U6fPHgRn8/，aweme_id
// 7712788265308584522）：裸抓短链 200、75KB，_ROUTER_DATA 在但 videoInfoRes 出现 0 次；
// 带 ttwid cookie 抓干净分享页 https://www.iesdouyin.com/share/note/<id>/ 200、133KB，
// videoInfoRes 在，作者、文案、图片 url_list 全在。短链跳转落地的带跟踪参数地址即使带
// cookie 也拿不到 videoInfoRes，所以必须先由短链拿到 aweme_id 和类型，再抓干净地址。
// 详情接口（aweme/v1/web/aweme/detail）要 a_bogus 签名，不实现签名；ttwid + 分享页
// SSR 这条路不需要签名，详情接口只保留作最后兜底。
// 注意：postJson 丢响应头，拿不到 Set-Cookie，所以注册处直接用 wxRequest 拿响应。
// 另注意：微信官方文档里，服务器返回的 cookie 在 res.cookies（字符串数组，基础库
// 2.10.0+），res.header 里未必有 Set-Cookie——2026-12-02 真机前模拟器上注册后仍
// 403，就是因为代码只读了 res.header。两处都要读，cookies 优先。

const TTWID_REGISTER_URL = 'https://ttwid.bytedance.com/ttwid/union/register/';
const TTWID_STORAGE_KEY = 'super_download_douyin_ttwid';
const TTWID_TTL_MS = 180 * 24 * 3600 * 1000; // 缓存约 180 天；服务端 Set-Cookie 的 Max-Age 约 1 年
let memoryTtwid = null; // wx 存储不可用时（例如 Node 单测）的内存兜底

/** ttwid 格式：1|<30 位随机>|<unix 时间戳>|<sha256>，随机段长度放宽到 20–40 位。 */
function isValidTtwid(value) {
  return typeof value === 'string' && /^1\|[^|]{20,40}\|\d+\|[0-9a-fA-F]{64}$/.test(value);
}

function normalizeStoredTtwid(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && typeof raw.value === 'string') {
    return { value: raw.value, savedAt: Number(raw.savedAt) || 0 };
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.value === 'string') {
        return { value: parsed.value, savedAt: Number(parsed.savedAt) || 0 };
      }
    } catch (e) {
      // 不是 JSON，就当成裸 token 值。
    }
    return { value: raw, savedAt: 0 };
  }
  return null;
}

function readStoredTtwid() {
  const w = getWx();
  if (w && typeof w.getStorageSync === 'function') {
    try {
      const raw = w.getStorageSync(TTWID_STORAGE_KEY);
      if (raw) return normalizeStoredTtwid(raw);
    } catch (e) {
      // 读存储失败就走内存兜底。
    }
  }
  return memoryTtwid;
}

function writeStoredTtwid(entry) {
  memoryTtwid = entry;
  const w = getWx();
  if (w && typeof w.setStorageSync === 'function') {
    try {
      w.setStorageSync(TTWID_STORAGE_KEY, entry);
    } catch (e) {
      // 写存储失败也不影响本次使用，内存里还有一份。
    }
  }
}

/** 清掉缓存的 ttwid（单测用；小程序里不需要手动清，过期后自动重注册）。 */
function clearDouyinTtwidCache() {
  memoryTtwid = null;
  const w = getWx();
  if (w && typeof w.removeStorageSync === 'function') {
    try {
      w.removeStorageSync(TTWID_STORAGE_KEY);
    } catch (e) {
      // 忽略
    }
  }
}

/**
 * 纯函数：从一条 Set-Cookie 值里取出 ttwid 并 URL-decode。
 * Set-Cookie 形如：ttwid=1%7C...%7C...%7C...; Max-Age=31536000; Path=/; ...
 * 找不到、解码失败或格式不对都返回 null，不编一个假 token。
 */
function parseTtwidFromSetCookie(setCookie) {
  const list = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (typeof s !== 'string') continue;
    const m = s.match(/(?:^|[;,]\s*)ttwid=([^;,\s]+)/);
    if (!m) continue;
    let value = m[1];
    try {
      value = decodeURIComponent(value);
    } catch (e) {
      // 解码失败就用原值再校验一次，校验不过就返回 null。
    }
    if (isValidTtwid(value)) return value;
  }
  return null;
}

/** 从 wx.request 响应头对象里取 ttwid（Set-Cookie 可能是字符串或数组，键名大小写不定）。 */
function extractTtwidFromHeaders(headers) {
  const h = headers || {};
  const raw = h['Set-Cookie'] || h['set-cookie'] || h['SET-COOKIE'];
  if (raw === undefined) return null;
  return parseTtwidFromSetCookie(raw);
}

/**
 * 从一次 wx.request 完整响应里取 ttwid：先读官方文档的 res.cookies（字符串数组），
 * 没有再读 res.header 里的 Set-Cookie。两处都没有返回 null，不编一个假 token。
 */
function extractTtwidFromResponse(res) {
  const r = res || {};
  if (Array.isArray(r.cookies) && r.cookies.length) {
    const v = parseTtwidFromSetCookie(r.cookies);
    if (v) return v;
  }
  return extractTtwidFromHeaders(r.header || {});
}

/**
 * 注册一个 ttwid：POST ttwid.bytedance.com/ttwid/union/register/，
 * 成功返回 { status_code: 0, message: 'union register success', ... }，
 * 响应头 Set-Cookie 里有 ttwid=<URL 编码值>。
 * 注册成功就缓存并返回 token；任何一步失败都返回 null（调用方如实走老报错）。
 * token 值只进 wx 存储 / 内存，绝不写进任何文件或仓库。
 */
async function registerDouyinTtwid() {
  let res;
  try {
    res = await wxRequest({
      url: TTWID_REGISTER_URL,
      method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: {
        region: 'cn',
        aid: 1768,
        needFid: false,
        service: 'www.douyin.com',
        migrate_info: { ticket: '', source: 'node' },
        cbUrlProtocol: 'https',
        union: true,
      },
      dataType: 'json',
      timeout: 15000,
    });
  } catch (e) {
    return null;
  }
  if (!res || res.statusCode !== 200) return null;
  if (!res.data || res.data.status_code !== 0) return null;
  const ttwid = extractTtwidFromResponse(res);
  if (!ttwid) return null;
  writeStoredTtwid({ value: ttwid, savedAt: Date.now() });
  return ttwid;
}

/** 取 ttwid：缓存有效就用缓存，forceRefresh 或缓存过期 / 无效就重注册。失败返回 null。 */
async function getDouyinTtwid(forceRefresh) {
  if (!forceRefresh) {
    const entry = readStoredTtwid();
    if (entry && isValidTtwid(entry.value) && Date.now() - entry.savedAt < TTWID_TTL_MS) {
      return entry.value;
    }
  }
  return await registerDouyinTtwid();
}

/** 干净分享页地址：note 用 /share/note/<id>/，video 用 /share/video/<id>/。 */
function douyinShareUrl(awemeId, kind) {
  return 'https://www.iesdouyin.com/share/' + (kind === 'video' ? 'video' : 'note') + '/' + awemeId + '/';
}

/**
 * 判断作品是图文（note）还是视频（video），决定抓哪个干净地址。
 * 依次看：输入链接里的 /note/ 或 /video/、页面里的 /share/note/ 或 /share/video/、
 * _ROUTER_DATA 里匹配到的条目（有 images 就是图文，有 video.play_addr 就是视频）、
 * RENDER_DATA 里的 aweme_detail。都看不出来返回 null，调用方默认按 note 抓。
 */
function detectDouyinShareKind(inputUrl, html, awemeId, routerData, renderData) {
  const url = String(inputUrl || '');
  if (/\/note\//.test(url)) return 'note';
  if (/\/video\//.test(url)) return 'video';
  const h = String(html || '');
  if (h.indexOf('/share/note/') !== -1) return 'note';
  if (h.indexOf('/share/video/') !== -1) return 'video';
  if (routerData) {
    const item = findNoteItem(routerData, awemeId);
    if (item) {
      if (Array.isArray(item.images) && item.images.length) return 'note';
      if (item.video && item.video.play_addr) return 'video';
    }
  }
  if (renderData) {
    const detail = deepFind(renderData, (o) => o && o.aweme_detail && typeof o.aweme_detail === 'object');
    const found = detail ? detail.aweme_detail : deepFind(renderData, (o) => o && o.play_addr && o.author);
    if (found) {
      if (Array.isArray(found.images) && found.images.length) return 'note';
      if (found.video && found.video.play_addr) return 'video';
    }
  }
  if (/\/note\//.test(h)) return 'note';
  if (/\/video\//.test(h)) return 'video';
  return null;
}

/** 纯函数：从一份分享页 HTML 里试着解析出作品（_ROUTER_DATA / RENDER_DATA / videoInfoRes）。 */
function tryParseDouyinPageHtml(html, awemeId, resolved) {
  if (!html) return null;
  const routerData = extractBalancedJson(html, '_ROUTER_DATA');
  if (routerData) {
    const n = parseDouyinNoteData(routerData, awemeId, resolved);
    if (n) return n;
  }
  const renderData =
    extractBalancedJson(html, 'RENDER_DATA') || extractBalancedJson(html, '__INIT_PROPS__');
  if (renderData) {
    const n = parseDouyinVideoData(renderData, awemeId, resolved);
    if (n) return n;
  }
  // 干净分享页上 videoInfoRes 单独成段时也试一次（结构未知，复用上面两种解析）。
  const videoInfo = extractBalancedJson(html, 'videoInfoRes');
  if (videoInfo) {
    const n1 = parseDouyinNoteData(videoInfo, awemeId, resolved);
    if (n1) return n1;
    const n2 = parseDouyinVideoData(videoInfo, awemeId, resolved);
    if (n2) return n2;
  }
  return null;
}

/** 带 ttwid Cookie 抓一次干净分享页，拿到数据就返回解析结果，否则返回 null。 */
async function fetchDouyinSharePage(awemeId, kind, ttwid, resolved) {
  const url = douyinShareUrl(awemeId, kind);
  const headers = defaultHeaders('https://www.douyin.com/');
  // 注意：微信可能改写 / 忽略 Cookie 请求头，以真机实际发出的为准。
  headers.Cookie = 'ttwid=' + ttwid;
  try {
    const r = await getText(url, 'https://www.douyin.com/', FETCH_TIMEOUT_MS, headers);
    if (r.status !== 200) return null;
    return tryParseDouyinPageHtml(r.text, awemeId, resolved);
  } catch (e) {
    return null;
  }
}

async function parseDouyin(inputUrl) {
  // 直接请求输入链接：短链会在请求层跟随跳转，返回最终页面 HTML。
  // 把每一步的状态码都记下来：以前失败都只回一句笼统的“没能读到”，
  // 真机上到底是短链 403、空壳页还是详情接口 403，根本分不出来，
  // 才要她再去翻网络面板。记下来后，报错里直接写明是哪一步、回了什么。
  let html = '';
  let firstStatus = null;
  let firstError = '';
  try {
    const r = await getText(inputUrl, 'https://www.douyin.com/', FETCH_TIMEOUT_MS);
    firstStatus = r.status;
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
    firstError = (e && e.message) || '请求失败';
  }
  const awemeId = extractAwemeIdFromHtml(html) || extractAwemeIdFromUrl(inputUrl);

  let routerData = null;
  let renderData = null;
  if (html && html.length > 2000) {
    // 图文帖：_ROUTER_DATA；视频帖：RENDER_DATA / __INIT_PROPS__；干净分享页上
    // videoInfoRes 单独成段时也试一次。三种都试，哪个有数据算哪个。
    const n = tryParseDouyinPageHtml(html, awemeId, inputUrl);
    if (n) return n;
    routerData = extractBalancedJson(html, '_ROUTER_DATA');
    renderData =
      extractBalancedJson(html, 'RENDER_DATA') || extractBalancedJson(html, '__INIT_PROPS__');
  }

  // 干净分享页（ttwid + Cookie）：短链那步只回空壳页时走这里。先由短链拿到
  // aweme_id 和类型，再抓 https://www.iesdouyin.com/share/note/<id>/ 或
  // /share/video/<id>/。取不到数据时重注册一个 ttwid 再试一次；注册失败
  // （getDouyinTtwid 返回 null）就跳过这步，如实走下面的详情接口和分步报错。
  if (awemeId) {
    const kind = detectDouyinShareKind(inputUrl, html, awemeId, routerData, renderData) || 'note';
    const ttwid = await getDouyinTtwid(false);
    if (ttwid) {
      const hit = await fetchDouyinSharePage(awemeId, kind, ttwid, inputUrl);
      if (hit) return hit;
      const fresh = await getDouyinTtwid(true);
      if (fresh && fresh !== ttwid) {
        const hit2 = await fetchDouyinSharePage(awemeId, kind, fresh, inputUrl);
        if (hit2) return hit2;
      }
    }
  }

  // 再试官方详情接口（需要 aweme_id；要 a_bogus 签名，不实现签名，只作最后兜底）
  let detailStatus = null;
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
      detailStatus = r.status;
      if (r.status === 200 && r.data && r.data.aweme_detail) {
        const n = awemeFromDetail(r.data.aweme_detail);
        if (n.videoUrl || (n.images && n.images.length)) return finishDouyin(n, awemeId, inputUrl);
      }
    } catch (e) {
      // 详情接口失败也如实走到底部的分步报错，不在这里编内容。
    }
  }

  // 分步报错：哪一步回了什么就写什么，不再只给一句笼统的“没能读到”。
  // 空壳页 + 没拿到作品 ID 的老情况保持 note_unavailable，不动已有单测的预期。
  if (firstStatus === 403) {
    return {
      ok: false,
      errorCode: 'douyin_shortlink_403',
      error:
        '抖音短链那步直接回了 403，手机直连被抖音拦了' +
        (awemeId ? '，带 ttwid 的分享页和详情接口也没拿到数据' : '，还没走到详情接口那步') +
        '。换个网络或过一会儿再试一次，如果一直这样，把这条报错发我，我再改请求方式。',
    };
  }
  if (firstStatus !== null && firstStatus !== 200) {
    return {
      ok: false,
      errorCode: 'douyin_shortlink_http',
      error:
        '抖音短链那步回了 ' +
        firstStatus +
        (detailStatus !== null ? '，详情接口那步也没拿到数据' : '，还没走到详情接口那步') +
        '。换个网络或过一会儿再试一次。',
    };
  }
  if (firstStatus === null && firstError) {
    return {
      ok: false,
      errorCode: 'douyin_shortlink_fail',
      error: '抖音短链那步请求没发出去（' + firstError + '），还没走到详情接口那步。如果是域名不在白名单里，先在小程序后台把域名加上。',
    };
  }
  if (detailStatus === 403) {
    return {
      ok: false,
      errorCode: 'douyin_detail_403',
      error: '短链只回了 ' + html.length + ' 字的空壳页，详情接口那步又回了 403：抖音把两条路都拦了。换个网络或过一会儿再试一次。',
    };
  }
  if (detailStatus !== null && detailStatus !== 200) {
    return {
      ok: false,
      errorCode: 'douyin_detail_http',
      error: '短链只回了 ' + html.length + ' 字的空壳页，详情接口那步回了 ' + detailStatus + '。换个网络或过一会儿再试一次。',
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error:
      '抖音这次没能读到这条作品的数据（短链回了 ' +
      html.length +
      ' 字的页面' +
      (awemeId ? '，详情接口也没给数据' : '，也没从链接里拿到作品 ID 去调详情接口') +
      '），可能是链接已失效，或抖音拦截了本次访问。换个网络或过一会儿再试一次。',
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

// ---------- 快手 ----------

/**
 * 快手接法（2026-12-01 沙箱实测，公开作品；与独立站 api/parse.js 同步）：
 * - 分享短链 https://v.kuaishou.com/xxxxx 302 跳转到移动分享页
 *   https://<子域>.m.chenzhongtech.com/fw/photo/<id>（长视频是 /fw/long-video/<id>）；
 *   /f/ 长链跳转到 www.kuaishou.com/short-video/<id>；快手极速版链接最终也指向同一作品页。
 * - 作品数据在移动分享页 m.gifshow.com/fw/photo/<id> 的内嵌 JSON 里（实测约 166KB）：
 *   mainMvUrls[0].url 是无水印 mp4 直链，caption 是文案，userName 是作者，
 *   coverUrls[0].url 是封面，audioUrls[0].url 是背景音乐 m4a，photoType 区分视频/图集。
 * - 关键坑：移动 UA 访问 PC 页会直接返回反爬 JSON（2026-09-23 实测约 63 字节，无媒体数据），
 *   必须请求移动分享页，绝不要把 /fw/photo/<id> 重写成 /short-video/<id>；
 *   部分页面的内嵌 JSON 是转义过的字符串，要先解除转义再匹配。
 * - 图集：公开资料只证实可整组保存原图，没查到图集图片在页面里的字段名；
 *   先做通用图片抓取，抓不到就明确报“该作品图片暂不支持”，不编字段名。
 * - 清晰度：拿到的是平台下发给移动端的版本，不做转码。
 */

const KUAISHOU_ID_RE = /(?:short-video|fw\/photo|fw\/long-video|long-video|photo)\/([^?/#&]+)/;

function isKuaishouUrl(url) {
  const u = String(url || '');
  return /kuaishou\.com|chenzhongtech\.com|gifshow\.com/.test(u) || /\/fw\/(photo|long-video)\//.test(u);
}

function extractKuaishouIdFromUrl(url) {
  const m = String(url || '').match(KUAISHOU_ID_RE);
  return m ? m[1] : null;
}

/** 从分享页 HTML 里再找作品 id（短链跳转后的页面里一般有 fw/photo/<id> 或 clientCacheKey）。 */
function extractKuaishouIdFromHtml(html) {
  if (!html) return null;
  const s = String(html);
  let m = s.match(/(?:short-video|fw\/photo|fw\/long-video|long-video|photo)\/([A-Za-z0-9]+)/);
  if (m) return m[1];
  m = s.match(/clientCacheKey=([A-Za-z0-9]+)_/);
  if (m) return m[1];
  m = s.match(/photoId=([A-Za-z0-9]+)/);
  if (m) return m[1];
  return null;
}

/** 解除内嵌 JSON 字符串的转义：\" \\/ \uXXXX \\n 等。先处理 \\ 再处理 \"，避免把 \\" 误拆。 */
function unescapeEmbeddedText(s) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/\\u([\dA-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\\/g, '\\')
    .replace(/\\"/g, '"')
    .replace(/\\\//g, '/')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\r/g, '\r');
}

/** 短 JSON 且无媒体字段 = 反爬/验证页（2026-09-23 实测约 63 字节），不是作品页。 */
function isKuaishouBlockedPage(text) {
  if (!text) return false;
  const t = String(text).trim();
  if (t.length >= 1000) return false;
  if (t.charAt(0) !== '{') return false;
  return t.indexOf('mainMvUrls') === -1 && t.indexOf('photoId') === -1 && t.indexOf('caption') === -1;
}

/** "key":[{"cdn":"...","url":"https://..."}] 取第一条 url；退化成 "key":"https://..." 也取。 */
function kuaishouFirstUrl(text, key) {
  const arr = text.match(new RegExp('"' + key + '"\\s*:\\s*\\[\\s*\\{[^}]*?"url"\\s*:\\s*"([^"]+)"'));
  if (arr) return decodeEntities(arr[1]);
  const str = text.match(new RegExp('"' + key + '"\\s*:\\s*"([^"]+)"'));
  if (str) return decodeEntities(str[1]);
  return null;
}

function kuaishouFirstString(text, key) {
  const m = text.match(new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'));
  if (!m) return null;
  try {
    return JSON.parse('"' + m[1] + '"');
  } catch (e) {
    return decodeEntities(m[1]);
  }
}

/** 通用图片抓取（仅无视频时用）：页面里去重的图片地址，排除头像/logo/图标类。 */
function kuaishouGenericImages(text) {
  const seen = new Set();
  const out = [];
  const re = /https?:\/\/[^\s"'\\]+\.(?:jpg|jpeg|png|webp)(?:\?[^\s"'\\]*)?/g;
  let m;
  while ((m = re.exec(text))) {
    const u = decodeEntities(m[0]);
    if (seen.has(u)) continue;
    seen.add(u);
    if (/avatar|logo|icon|watermark/i.test(u)) continue;
    out.push(u);
    if (out.length >= 20) break;
  }
  return out;
}

function ksEmptyResult() {
  return {
    blocked: false, found: false, videoUrl: null, caption: '', authorName: '',
    authorAvatar: '', authorId: '', coverUrl: null, audioUrl: null, photoType: '',
    images: [], imageNote: null, noMediaReason: null,
  };
}

/**
 * 纯函数：从移动分享页 HTML 里提取快手作品数据（与独立站 extractKuaishouData 同步）。
 * 返回 { blocked, found, videoUrl, caption, authorName, authorAvatar, authorId,
 *   coverUrl, audioUrl, photoType, images, imageNote, noMediaReason }。
 * found 为 false 时看 blocked（反爬页）与 noMediaReason（'images_unsupported' =
 * 有文案但无视频无图片，大概率是图集）。
 */
function extractKuaishouData(html) {
  if (!html) return ksEmptyResult();
  if (isKuaishouBlockedPage(html)) return Object.assign(ksEmptyResult(), { blocked: true });
  const candidates = [html, unescapeEmbeddedText(html)];
  let albumCandidate = null;
  for (let ci = 0; ci < candidates.length; ci++) {
    const text = candidates[ci];
    const videoUrl = kuaishouFirstUrl(text, 'mainMvUrls');
    const caption = kuaishouFirstString(text, 'caption') || '';
    const authorName = kuaishouFirstString(text, 'userName') || kuaishouFirstString(text, 'artist') || '';
    const authorAvatar = kuaishouFirstUrl(text, 'avatarUrls') || '';
    const idMatch = text.match(/"userId"\s*:\s*(\d+)/);
    const authorId = idMatch ? idMatch[1] : '';
    const coverUrl = kuaishouFirstUrl(text, 'coverUrls');
    const audioUrl = kuaishouFirstUrl(text, 'audioUrls');
    const typeMatch = text.match(/"photoType"\s*:\s*"([^"]+)"/);
    const photoType = typeMatch ? typeMatch[1] : '';
    if (!videoUrl && !caption && !authorName) continue;
    // 有视频：图片不从页面通用抓取（那里面混着封面/头像/推荐图），只返回视频。
    if (videoUrl) {
      return Object.assign(ksEmptyResult(), {
        found: true, videoUrl, caption, authorName, authorAvatar,
        authorId, coverUrl, audioUrl, photoType, images: [],
      });
    }
    // 无视频：photoType 明确是 VIDEO 却无视频地址时不硬当成图集，留给下一候选/下一地址再试。
    if (/VIDEO/i.test(photoType)) continue;
    // 可能是图集，通用抓取图片。
    const generic = kuaishouGenericImages(text);
    if (generic.length) {
      return Object.assign(ksEmptyResult(), {
        found: true, caption, authorName, authorAvatar, authorId,
        coverUrl: coverUrl || generic[0], audioUrl, photoType,
        images: generic.map((url, i) => ({
          index: i, url, width: null, height: null,
          liveVideoUrl: null, quality: 'preview', originalUrl: null,
        })),
        imageNote: '图集图片为通用抓取，未确认到官方图集字段，可能不全；如缺图请在快手 App 内查看原作品。',
      });
    }
    if (caption || authorName) {
      albumCandidate = Object.assign(ksEmptyResult(), {
        caption, authorName, authorAvatar, authorId,
        coverUrl, audioUrl, photoType, noMediaReason: 'images_unsupported',
      });
    }
  }
  return albumCandidate || ksEmptyResult();
}

function finishKuaishou(n, noteId, resolved) {
  const isImage = Array.isArray(n.images) && n.images.length > 0;
  return {
    ok: true,
    platform: 'kuaishou',
    noteType: isImage ? 'image' : 'video',
    noteId: noteId || '',
    sourceUrl: resolved || '',
    title: (n.caption || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.caption,
    tags: (n.caption.match(/#[^\s#]+/g) || []).map((t) => t.slice(1)),
    coverUrl: n.coverUrl || (isImage ? n.images[0].url : null),
    images: isImage ? n.images : [],
    video: !isImage && n.videoUrl ? { url: n.videoUrl, coverUrl: n.coverUrl } : null,
    audioUrl: n.audioUrl,
    audioNote: n.audioUrl ? null : '这条作品没有提供独立的背景音乐地址，音乐在视频文件里。',
    imageNote: n.imageNote || null,
  };
}

function kuaishouBlockedResult() {
  return {
    ok: false,
    errorCode: 'blocked',
    error: '快手这次只返回了反爬验证页，页面里没有作品数据。可能原因：作品仅登录可见 / 触发验证码 / 地区限制，或本次访问被快手临时拦截。换个网络或过一会儿再试一次。',
  };
}

async function parseKuaishou(inputUrl) {
  // 1) 直接请求输入链接：短链会在请求层跟随跳转到移动分享页，直接解析返回的 HTML。
  let html = '';
  try {
    const r = await getText(inputUrl, 'https://www.kuaishou.com/');
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  let data = html ? extractKuaishouData(html) : null;
  if (data && data.blocked) return kuaishouBlockedResult();
  if (data && data.found) {
    return finishKuaishou(data, extractKuaishouIdFromUrl(inputUrl) || extractKuaishouIdFromHtml(html) || '', inputUrl);
  }
  let sawAlbum = !!(data && data.noMediaReason === 'images_unsupported');
  // 2) 用 id 再请求移动分享页 m.gifshow.com/fw/photo/<id>。
  const id = extractKuaishouIdFromUrl(inputUrl) || extractKuaishouIdFromHtml(html);
  if (id) {
    try {
      const r2 = await getText('https://m.gifshow.com/fw/photo/' + id, 'https://www.kuaishou.com/');
      if (r2.status === 200 && r2.text) {
        const d2 = extractKuaishouData(r2.text);
        if (d2.blocked) return kuaishouBlockedResult();
        if (d2.found) return finishKuaishou(d2, id, inputUrl);
        if (d2.noMediaReason === 'images_unsupported') sawAlbum = true;
      }
    } catch (e) {
      // 分享页请求失败也如实走到底部的统一报错，不在这里编内容。
    }
  }
  if (!id) {
    return { ok: false, errorCode: 'bad_link', error: '没从链接里找到快手作品 ID，请粘贴 App 里复制的完整快手分享链接（短链或作品页地址）。' };
  }
  if (sawAlbum) {
    return { ok: false, errorCode: 'images_unsupported', error: '该作品图片暂不支持：页面里没有找到这条图集作品的图片地址，视频作品请确认链接无误后重试。' };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '快手这次没能读到这条作品的数据，可能是链接已失效，或快手拦截了本次访问。换个网络或过一会儿再试一次。如果这是一条图集作品，该作品图片暂不支持。',
  };
}

// ---------- 哔哩哔哩 ----------
// 与独立站 api/parse.js 同步（同一份逻辑，wx.request 版）：
// - 分享短链 https://b23.tv/xxxxx 跟随跳转得 BV 号页面；长链
//   https://www.bilibili.com/video/BVxxxxxxxx，分 P 带 ?p=2。BV 号就是作品 id。
// - 元信息优先调 view 接口（带 buvid3 游客 Cookie；-400 有限次重试；
//   空数据 / -412 重注册一次再试，网络失败重试一次，仍失败走页面兜底）。
//   GET https://api.bilibili.com/x/web-interface/view?bvid=<BV>
// - buvid3（2026-12-02 沙箱实测）：无 Cookie 时 view 接口在机房 IP 上 3/3
//   返回 HTTP 412（HTML 报错页，3.4KB），带 Cookie: buvid3=<值> 后返回 HTTP 200、
//   code 0，含完整元数据；故障链接 b23.tv/EetHvFl（BV1dhyrzME9J，标题
//   “多 动 症 4.0（宋老虎番外篇）”，UP 主 岩罗Crv，1 个分 P，cid 44063850757，
//   约 184 秒）即用此法验证通过。buvid3 向
//   https://api.bilibili.com/x/frontend/finger/spi 注册（无需登录、无需签名），
//   取返回 data.b_3；缓存约 180 天（与 ttwid 同口径），wx 存储不可用时内存兜底。
//   注册失败或重注册后仍 -412 时如实走页面兜底 / bili_blocked，不编内容。
//   第一次带 Cookie 的请求曾出现一次 HTTP 000 超时，重试即成功，所以网络失败
//   也重试一次。取流 playurl 带不带 Cookie 都返回 code 0（本条视频匿名最高
//   720P），所以 buvid3 只加在 view 调用上，playurl 保持原样不动。
//   注意：wx.request 的 Cookie 请求头是否被微信改写 / 忽略不确定，代码里照常发，
//   真机结果以用户实测为准。
// - 页面兜底：GET https://www.bilibili.com/video/<BV>，读
//   __INITIAL_STATE__.videoData（标题、简介、UP 主、封面、分 P cid）。
//   沙箱实测（2026-12-01）：view 接口在机房 IP 上 3/3 返回 -412，视频页 4/4
//   返回 200 且 videoData 完整；2026-12-02 起 view 改走 buvid3（见上），视频页
//   兜底不动；手机网络下哪条通以真机实测为准，两条路互补。
// - 取流：GET https://api.bilibili.com/x/player/playurl?bvid=<BV>&cid=<CID>
//   &qn=80&platform=html5&high_quality=1（不带 fnval=16），返回单文件
//   progressive MP4（data.durl，音画已合一），无需 ffmpeg 合并。
//   匿名清晰度按视频而定，不写死上限：实测 qn=80 请求下，两条返回 720P（qn=64）、
//   一条返回 1080P（qn=80），结果里如实写实际返回的清晰度。
// - 1080P+ / 大会员内容匿名拿不到：取流失败时明确报错，不编造。
// - 直链带签名、有效期短（约 25 分钟后可能失效），结果里写明“现解析现下载，不要久存”；
//   历史记录打开 B 站结果时重新解析，不直接用缓存的直链。
// - DASH 分轨（data.dash）不合并：小程序里没有 ffmpeg；只在取流返回 dash 时
//   如实标记 dashAvailable，并把其中带宽最大的音频轨当作 audioUrl（有就给，没有不强求）。
// - B 站图文 / 专栏不在视频解析路径内，这次不做。
// 注意：视频页 HTML 约几 MB，wx.request 拉全页在真机上的表现以实测为准；
// b23.tv 短链那次请求已经拿到最终视频页 HTML，直接复用，不再多请求一次。

const BILIBILI_UA = DESKTOP_UA;

const BILI_QUALITY_LABELS = {
  16: '360P 流畅',
  32: '480P 标清',
  64: '720P 高清',
  80: '1080P 全高清',
  112: '1080P+ 高码率',
  116: '1080P60 高帧率',
  120: '4K 超清',
  126: '杜比视界',
  127: '8K 超高清',
};

function bilibiliQualityLabel(qn) {
  return BILI_QUALITY_LABELS[qn] || (qn ? qn + 'P' : '未知清晰度');
}

function extractBvidFromUrl(url) {
  const m = String(url || '').match(/BV[0-9A-Za-z]{10}/);
  return m ? m[0] : null;
}

function extractBvidFromHtml(html) {
  if (!html) return null;
  const m =
    html.match(/\/video\/(BV[0-9A-Za-z]{10})/) ||
    html.match(/"bvid"\s*:\s*"(BV[0-9A-Za-z]{10})"/);
  return m ? m[1] : null;
}

/** B 站封面 / 头像常是 http:// 开头，统一升级成 https。 */
function normalizeBiliUrl(u) {
  if (typeof u !== 'string') return '';
  return u.replace(/^http:\/\//, 'https://');
}

function pickBilibiliPart(pages, pageNo) {
  const list = Array.isArray(pages) ? pages : [];
  if (!list.length) return null;
  const n = Number(pageNo) || 1;
  return list[Math.min(Math.max(n, 1), list.length) - 1] || list[0];
}

/** 纯函数：view 接口 / 视频页 videoData 的公共字段拼成基础结果（不含视频直链）。 */
function buildBilibiliBase(v, sourceUrl, pageNo) {
  const pages = (Array.isArray(v.pages) ? v.pages : []).map((p) => ({
    page: p.page || 0,
    cid: p.cid || 0,
    part: p.part || '',
    duration: p.duration || 0,
  }));
  const part = pickBilibiliPart(pages, pageNo);
  const owner = v.owner || {};
  return {
    ok: true,
    platform: 'bilibili',
    noteType: 'video',
    noteId: v.bvid || '',
    sourceUrl: sourceUrl || '',
    title: v.title || '',
    author: {
      name: owner.name || '',
      avatar: normalizeBiliUrl(owner.face || ''),
      id: owner.mid ? String(owner.mid) : '',
    },
    body: v.desc || '',
    tags: [],
    coverUrl: normalizeBiliUrl(v.pic || '') || null,
    images: [],
    video: null,
    audioUrl: null,
    audioNote: null,
    videoNote: '视频直链带签名、有效期较短（约 25 分钟后可能失效），请解析后尽快下载，不要久存。',
    qualityNote: null,
    duration: v.duration || 0,
    parts: pages,
    part: part || null,
    dashAvailable: false,
  };
}

/** 纯函数：解析 view 接口返回（code 0 才成；-400 标可重试，-412 标被拦）。 */
function parseBilibiliViewData(viewJson, bvid, sourceUrl, pageNo) {
  if (!viewJson || typeof viewJson !== 'object') {
    return {
      ok: false,
      errorCode: 'bili_blocked',
      error: 'B 站这次没有返回有效的视频信息（可能是请求被拦截），请换个网络或过一会儿再试。',
    };
  }
  if (viewJson.code !== 0 || !viewJson.data) {
    const code = viewJson.code;
    if (code === -400) {
      return { ok: false, errorCode: 'bili_retryable', error: 'B 站返回 -400（请求错误），可重试。' };
    }
    if (code === -404) {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error: '这个 BV 号在 B 站找不到对应的视频，可能是视频已删除或链接有误。',
      };
    }
    if (code === 62002) {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error: '这个视频在 B 站不可见（可能已下架或仅自己可见）。',
      };
    }
    if (code === -412) {
      return {
        ok: false,
        errorCode: 'bili_blocked',
        error: 'B 站拦截了这次请求（-412），请换个网络或过一会儿再试。',
      };
    }
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: 'B 站返回错误 ' + code + '：' + (viewJson.message || '未知错误') + '。',
    };
  }
  return buildBilibiliBase(viewJson.data, sourceUrl, pageNo);
}

/** 纯函数：解析视频页 __INITIAL_STATE__ 里的 videoData。 */
function parseBilibiliPageData(state, bvid, sourceUrl, pageNo) {
  const vd = state && state.videoData;
  if (!vd || !vd.bvid) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: 'B 站页面打开了，但里面没有这条视频的数据，可能是视频已删除或链接已过期。',
    };
  }
  return buildBilibiliBase(vd, sourceUrl, pageNo);
}

/**
 * 纯函数：解析 playurl 返回。
 * - durl 有地址：取 size 最大的那条单文件 MP4；
 * - 只有 dash：videoUrl 为 null，dashAvailable 为 true，音频轨按 bandwidth 最大挑；
 * - 两者都没有：明确失败（多半是 1080P+ / 大会员内容，匿名拿不到）。
 */
function parseBilibiliPlayurlData(playJson) {
  if (!playJson || typeof playJson !== 'object') {
    return { ok: false, errorCode: 'bili_blocked', error: 'B 站没有返回有效的播放地址。' };
  }
  if (playJson.code !== 0 || !playJson.data) {
    const code = playJson.code;
    if (code === -400) {
      return { ok: false, errorCode: 'bili_retryable', error: 'B 站返回 -400（请求错误），可重试。' };
    }
    if (code === -404) {
      return {
        ok: false,
        errorCode: 'note_unavailable',
        error: 'B 站找不到这条视频的播放地址，可能是视频已删除。',
      };
    }
    if (code === -412) {
      return { ok: false, errorCode: 'bili_blocked', error: 'B 站拦截了这次请求（-412）。' };
    }
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: 'B 站取流返回错误 ' + code + '：' + (playJson.message || '未知错误') + '。',
    };
  }
  const data = playJson.data;
  const durl = Array.isArray(data.durl) ? data.durl : [];
  if (durl.length) {
    const best = durl.slice().sort((a, b) => (b.size || 0) - (a.size || 0))[0];
    return {
      ok: true,
      videoUrl: best.url,
      quality: data.quality || 0,
      qualityLabel: bilibiliQualityLabel(data.quality),
      format: data.format || '',
      size: best.size || 0,
      dashAvailable: false,
      dashAudioUrl: null,
    };
  }
  const dash = data.dash || null;
  let dashAudioUrl = null;
  if (dash && Array.isArray(dash.audio) && dash.audio.length) {
    const bestAudio = dash.audio.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
    dashAudioUrl = bestAudio.baseUrl || bestAudio.base_url || null;
  }
  if (dash && Array.isArray(dash.video) && dash.video.length) {
    return {
      ok: true,
      videoUrl: null,
      quality: data.quality || 0,
      qualityLabel: bilibiliQualityLabel(data.quality),
      format: 'dash',
      size: 0,
      dashAvailable: true,
      dashAudioUrl: dashAudioUrl,
    };
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: 'B 站没有给出这条视频可直接下载的地址（可能是 1080P+ / 大会员内容，需要登录后才能拿到）。',
  };
}

function finishBilibili(base, stream) {
  const qualityNote =
    stream.quality && stream.quality < 80
      ? '该视频匿名访问最高 ' + stream.qualityLabel + '（已按 1080P 请求，实际返回 ' + stream.qualityLabel + '）；1080P+ / 大会员内容需要登录 Cookie，匿名拿不到。'
      : null;
  return Object.assign({}, base, {
    video: stream.videoUrl
      ? { url: stream.videoUrl, coverUrl: base.coverUrl, quality: stream.quality, qualityLabel: stream.qualityLabel }
      : null,
    audioUrl: stream.dashAudioUrl || null,
    audioNote: stream.dashAudioUrl
      ? null
      : '音频已包含在视频文件里（单文件 MP4 音画已合一），无需单独下载。',
    qualityNote: qualityNote,
    dashAvailable: !!stream.dashAvailable,
    videoNote:
      stream.dashAvailable && !stream.videoUrl
        ? '这条视频只给了 DASH 分轨地址（音画分离），需要 ffmpeg 合并后才能播放，本工具暂不支持合并，请在 B 站 App 内观看。'
        : base.videoNote,
  });
}

function safeJsonParse(text) {
  if (!text || typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/** 调 B 站 JSON 接口：只发 User-Agent；view 调用多发 Cookie: buvid3=<值>（playurl 不发）。微信可能改写请求头，以真机为准。 */
async function getBilibiliJson(url, timeoutMs, buvid3) {
  const headers = { 'User-Agent': BILIBILI_UA };
  // 注意：微信可能改写 / 忽略 Cookie 请求头，以真机实际发出的为准。
  if (buvid3) headers.Cookie = 'buvid3=' + buvid3;
  let r;
  try {
    r = await getJson(url, headers, timeoutMs || FETCH_TIMEOUT_MS);
  } catch (e) {
    return { status: 0, json: null, error: (e && e.message) || 'network' };
  }
  const data = r.data;
  const json =
    typeof data === 'string' ? safeJsonParse(data) : data && typeof data === 'object' ? data : null;
  return { status: r.status, json: json };
}

// ---------- 哔哩哔哩 buvid3 ----------
// 与抖音 ttwid 同一套缓存写法（见上面 TTWID_*）：wx 存储 + 内存兜底，TTL 约 180 天。
// buvid3 是 B 站匿名游客凭证（不是登录态），只用来让 view 接口认出这是一次
// 正常游客访问；token 值只进 wx 存储 / 内存，绝不写进任何文件或仓库。

const BUVID3_SPI_URL = 'https://api.bilibili.com/x/frontend/finger/spi';
const BUVID3_STORAGE_KEY = 'super_download_bilibili_buvid3';
const BUVID3_TTL_MS = 180 * 24 * 3600 * 1000; // 约 180 天；与 ttwid 缓存同口径
let memoryBuvid3 = null; // wx 存储不可用时（例如 Node 单测）的内存兜底

/** buvid3 格式：UUID 形十六进制 + infoc 后缀，如 4CE0F791-…-…infoc。 */
function isValidBuvid3(value) {
  return (
    typeof value === 'string' &&
    /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}infoc$/.test(value)
  );
}

function normalizeStoredBuvid3(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && typeof raw.value === 'string') {
    return { value: raw.value, savedAt: Number(raw.savedAt) || 0 };
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.value === 'string') {
        return { value: parsed.value, savedAt: Number(parsed.savedAt) || 0 };
      }
    } catch (e) {
      // 不是 JSON，就当成裸 token 值。
    }
    return { value: raw, savedAt: 0 };
  }
  return null;
}

function readStoredBuvid3() {
  const w = getWx();
  if (w && typeof w.getStorageSync === 'function') {
    try {
      const raw = w.getStorageSync(BUVID3_STORAGE_KEY);
      if (raw) return normalizeStoredBuvid3(raw);
    } catch (e) {
      // 读存储失败就走内存兜底。
    }
  }
  return memoryBuvid3;
}

function writeStoredBuvid3(entry) {
  memoryBuvid3 = entry;
  const w = getWx();
  if (w && typeof w.setStorageSync === 'function') {
    try {
      w.setStorageSync(BUVID3_STORAGE_KEY, entry);
    } catch (e) {
      // 写存储失败也不影响本次使用，内存里还有一份。
    }
  }
}

/** 清掉缓存的 buvid3（单测用；小程序里不需要手动清，过期后自动重注册）。 */
function clearBilibiliBuvid3Cache() {
  memoryBuvid3 = null;
  const w = getWx();
  if (w && typeof w.removeStorageSync === 'function') {
    try {
      w.removeStorageSync(BUVID3_STORAGE_KEY);
    } catch (e) {
      // 忽略
    }
  }
}

/**
 * 注册一个 buvid3：GET api.bilibili.com/x/frontend/finger/spi，
 * 成功返回 {"code":0,"data":{"b_3":"...","b_4":"..."},"message":"ok"}，取 b_3。
 * 注册成功就缓存并返回 token；任何一步失败都返回 null（调用方如实走老路）。
 * token 值只进 wx 存储 / 内存，绝不写进任何文件或仓库。
 */
async function registerBilibiliBuvid3() {
  let res;
  try {
    res = await wxRequest({
      url: BUVID3_SPI_URL,
      method: 'GET',
      header: { 'User-Agent': BILIBILI_UA },
      dataType: 'json',
      timeout: 15000,
    });
  } catch (e) {
    return null;
  }
  if (!res || res.statusCode !== 200) return null;
  if (!res.data || res.data.code !== 0) return null;
  const buvid3 = res.data.data && res.data.data.b_3;
  if (!isValidBuvid3(buvid3)) return null;
  writeStoredBuvid3({ value: buvid3, savedAt: Date.now() });
  return buvid3;
}

/** 取 buvid3：缓存有效就用缓存，forceRefresh 或缓存过期 / 无效就重注册。失败返回 null。 */
async function getBilibiliBuvid3(forceRefresh) {
  if (!forceRefresh) {
    const entry = readStoredBuvid3();
    if (entry && isValidBuvid3(entry.value) && Date.now() - entry.savedAt < BUVID3_TTL_MS) {
      return entry.value;
    }
  }
  return await registerBilibiliBuvid3();
}

/**
 * 调 view 接口取元信息（带 buvid3 Cookie），返回 parseBilibiliViewData 的结果；
 * 失败时返回 null（调用方走页面兜底）。-404 / 62002 等明确错误直接返回，不再走
 * 页面兜底（与老逻辑一致）；-400 有限次重试；空数据或 -412 重注册一次 buvid3
 * 再试；网络失败重试一次；仍失败返回 null，不编内容。
 */
async function fetchBilibiliView(bvid, resolved, pageNo) {
  let buvid3 = await getBilibiliBuvid3(false);
  let reregistered = false; // 空数据 / -412 时重注册过一次
  let networkRetried = false; // 网络失败时重试过一次
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await getBilibiliJson(
      'https://api.bilibili.com/x/web-interface/view?bvid=' + bvid,
      FETCH_TIMEOUT_MS,
      buvid3
    );
    if (r.json && r.json.code === 0) {
      return parseBilibiliViewData(r.json, bvid, resolved, pageNo);
    }
    if (r.json && r.json.code === -400) {
      await sleep(600);
      continue;
    }
    // 网络失败（请求没发出去 / 超时）：重试一次，不重注册。
    if (r.status === 0 && !r.json) {
      if (!networkRetried) {
        networkRetried = true;
        await sleep(600);
        continue;
      }
      return null;
    }
    // 空数据或 -412：重注册一次 buvid3 再试；只重注册一次。
    if (!r.json || r.status === 412 || r.json.code === -412) {
      if (!reregistered) {
        reregistered = true;
        const fresh = await getBilibiliBuvid3(true);
        if (fresh && fresh !== buvid3) {
          buvid3 = fresh;
          await sleep(600);
          continue;
        }
      }
      return null;
    }
    // 其它明确错误（-404 / 62002 / 未知 code）：原样返回。
    return parseBilibiliViewData(r.json, bvid, resolved, pageNo);
  }
  return null;
}

async function parseBilibili(inputUrl) {
  let bvid = extractBvidFromUrl(inputUrl);
  let resolved = inputUrl;
  let prefetchedHtml = '';
  if (!bvid) {
    // 短链（b23.tv）里没有 BV 号：直接请求，请求层跟随跳转到最终视频页，从返回的 HTML 里找 BV 号。
    try {
      const r = await getText(inputUrl, null, FETCH_TIMEOUT_MS, { 'User-Agent': BILIBILI_UA });
      if (r.status === 200 && r.text) {
        prefetchedHtml = r.text;
        bvid = extractBvidFromHtml(prefetchedHtml);
      }
    } catch (e) {
      // 跳转页请求失败也如实走到底部的报错，不在这里编内容。
    }
    if (!bvid) {
      if (/\/video\/av\d+/i.test(inputUrl)) {
        return {
          ok: false,
          errorCode: 'bad_link',
          error: '暂只支持 BV 号链接，av 号请在 B 站 App 里复制 BV 链接再粘贴。',
        };
      }
      return {
        ok: false,
        errorCode: 'bad_link',
        error: '没从链接里找到 BV 号，请粘贴完整的 B 站视频分享链接（bilibili.com/video/BV… 或 b23.tv 短链）。',
      };
    }
    resolved = 'https://www.bilibili.com/video/' + bvid;
  }
  const pMatch =
    String(inputUrl).match(/[?&]p=(\d+)/) || String(resolved).match(/[?&]p=(\d+)/);
  const pageNo = pMatch ? parseInt(pMatch[1], 10) : 1;

  // 1) 元信息：先调 view 接口（带 buvid3 Cookie；-400 有限次重试；空数据 / -412
  //    重注册一次再试，网络失败重试一次；仍失败走页面兜底）。
  let base = await fetchBilibiliView(bvid, resolved, pageNo);

  // 2) view 接口被拦 / 失败：读视频页 __INITIAL_STATE__.videoData 兜底。
  //    b23.tv 短链那次请求已经拿到了最终视频页 HTML，直接复用，不再多请求一次。
  if (!base) {
    let html = prefetchedHtml;
    if (!html) {
      try {
        const r = await getText(
          'https://www.bilibili.com/video/' + bvid,
          null,
          20000,
          {
            'User-Agent': BILIBILI_UA,
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          }
        );
        if (r.status === 200) html = r.text;
      } catch (e) {
        html = '';
      }
    }
    if (html) {
      const state = extractBalancedJson(html, '__INITIAL_STATE__');
      if (state) base = parseBilibiliPageData(state, bvid, resolved, pageNo);
    }
  }
  if (!base) {
    return {
      ok: false,
      errorCode: 'bili_blocked',
      error:
        'B 站这次没能返回这条视频的信息（view 接口被拦截且视频页也没读到）。可能原因：B 站拦截了本次访问，或视频已删除。换个网络或过一会儿再试一次。',
    };
  }
  if (!base.ok) return base;
  if (!base.part || !base.part.cid) {
    return { ok: false, errorCode: 'note_unavailable', error: '这条视频没有可播放的分 P 信息。' };
  }

  // 3) 取流：单文件 MP4 优先（platform=html5&high_quality=1，不带 fnval=16）。
  //    qn=80 拿不到可用直链时降到 qn=64 再试一次；-400 每档最多重试一次。
  const cid = base.part.cid;
  let stream = null;
  const qns = [80, 64];
  for (let qi = 0; qi < qns.length; qi++) {
    const qn = qns[qi];
    let r = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      r = await getBilibiliJson(
        'https://api.bilibili.com/x/player/playurl?bvid=' +
          bvid +
          '&cid=' +
          cid +
          '&qn=' +
          qn +
          '&platform=html5&high_quality=1'
      );
      if (r.json && r.json.code === -400 && attempt === 0) {
        await sleep(600);
        continue;
      }
      break;
    }
    if (r && r.json) stream = parseBilibiliPlayurlData(r.json);
    else {
      stream = {
        ok: false,
        errorCode: 'bili_blocked',
        error: 'B 站取流接口没有返回有效结果，请重试一次。',
      };
    }
    if (stream.ok) break;
  }
  if (!stream.ok) return stream;
  return finishBilibili(base, stream);
}

/** POST 表单（application/x-www-form-urlencoded），返回 { status, text }。 */
async function postFormText(url, body, headers, timeoutMs) {
  const baseHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const h = Object.assign(baseHeaders, headers || {});
  const res = await wxRequest({
    url,
    method: 'POST',
    header: h,
    data: body,
    dataType: 'text',
    timeout: timeoutMs || 10000,
  });
  return {
    status: res.statusCode,
    text: typeof res.data === 'string' ? res.data : '',
  };
}

// ---------- 微博 ----------
// 与独立站 api/parse.js 同步（同一份逻辑，wx.request 版）。规格见独立站同名注释：
// 访客会话 genvisitor2 → m.weibo.cn show（raw_text / pics[].large.url / 视频优先级链 /
// 长文 extend / 转发递归 / pic_num>9 重调）→ 有视频时再跑 weibo.com 访客流程 +
// ajax playback_list 取高清；418 退避重试，302 鉴权页重跑访客；不用写死 Cookie。
// 小程序差异：wx.request 自动跟随跳转（看不到 302，只能从返回的鉴权页 HTML 判断）；
// t.cn / mapp 短链从返回的页面 HTML 里找帖子 id，找不到就返回 redirect_unresolved，
// 交给 parseWithFallback 的 Vercel 服务器兜底（服务器端能手动跟随跳转归一）。

const WEIBO_BID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** bid（base62 短码）转 mid（数字串）。非法字符返回 null。 */
function weiboBidToMid(bid) {
  if (typeof bid !== 'string' || !/^[0-9A-Za-z]+$/.test(bid)) return null;
  const groups = [];
  let rest = bid;
  while (rest.length > 4) {
    groups.unshift(rest.slice(-4));
    rest = rest.slice(0, -4);
  }
  groups.unshift(rest);
  let mid = '';
  for (let i = 0; i < groups.length; i++) {
    let n = 0;
    for (let j = 0; j < groups[i].length; j++) {
      const v = WEIBO_BID_ALPHABET.indexOf(groups[i][j]);
      if (v < 0) return null;
      n = n * 62 + v;
    }
    mid += i === 0 ? String(n) : String(n).padStart(7, '0');
  }
  mid = mid.replace(/^0+(?=\d)/, '');
  return mid || null;
}

function isWeiboUrl(url) {
  const u = String(url || '');
  return /weibo\.com|weibo\.cn|mapp\.api\.weibo\.cn|t\.cn/.test(u);
}

/**
 * 从微博链接里提取 id：{ kind: 'bid'|'mid'|'fid'|'redirect', id }。
 * - weibo.com/<uid>/<bid> → bid；m.weibo.cn/status/<mid>（顺带支持 /detail/<mid>）→ mid；
 * - video.weibo.com/show?fid= → fid；t.cn / mapp.api.weibo.cn/fx/*.html → redirect（需先跳转归一）。
 * 其余返回 null。
 */
function extractWeiboIdFromUrl(url) {
  const u = String(url || '');
  let m = null;
  if (u.indexOf('video.weibo.com/show') !== -1) {
    m = u.match(/[?&]fid=([^&#]+)/);
  }
  if (m) return { kind: 'fid', id: decodeURIComponent(m[1]) };
  m = u.match(/m\.weibo\.cn\/(?:status|detail)\/(\d{6,})/);
  if (m) return { kind: 'mid', id: m[1] };
  m = u.match(/weibo\.com\/\d+\/([0-9A-Za-z]{4,})/);
  if (m) {
    if (/^(home|profile|u)$/i.test(m[1])) return null;
    return { kind: 'bid', id: m[1] };
  }
  if (/t\.cn\//.test(u) || /mapp\.api\.weibo\.cn\/fx\//.test(u)) return { kind: 'redirect', id: '' };
  return null;
}

/** 从页面 HTML 里找微博帖子 id（t.cn 跳转后的页面、fid 播放页用）。 */
function extractWeiboIdFromHtml(html) {
  if (!html) return null;
  const s = String(html);
  let m = s.match(/m\.weibo\.cn\/status\/(\d{6,})/);
  if (m) return { kind: 'mid', id: m[1] };
  m = s.match(/weibo\.com\/\d+\/([0-9A-Za-z]{4,})/);
  if (m) return { kind: 'bid', id: m[1] };
  m = s.match(/\/status\/(\d{6,})/);
  if (m) return { kind: 'mid', id: m[1] };
  return null;
}

/** mblog.text 是带标签的 HTML：<br> 换行、去标签、解实体。 */
function stripWeiboHtml(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 微博话题是 #话题# 成对出现，也兼容末尾不成对的 #话题。 */
function extractWeiboTags(body) {
  const tags = [];
  const re = /#([^\s#]{1,30})#?/g;
  let m;
  while ((m = re.exec(String(body || '')))) {
    if (tags.indexOf(m[1]) === -1) tags.push(m[1]);
  }
  return tags;
}

const WEIBO_VIDEO_KEYS = [
  { key: 'mp4_720p_mp4', label: '720P', height: 720 },
  { key: 'stream_url_hd', label: '高清', height: null },
  { key: 'mp4_hd_mp4', label: '高清', height: null },
  { key: 'stream_url', label: '标清', height: null },
  { key: 'mp4_ld_mp4', label: '流畅', height: null },
];

/**
 * 纯函数：从 page_info 取 ≤720p 视频。type 必须是 video；按
 * mp4_720p_mp4 → stream_url_hd → mp4_hd_mp4 → stream_url → mp4_ld_mp4 顺序，
 * 从 media_info 与 urls 合并后取第一个命中的键。
 */
function weiboVideoFromPageInfo(pageInfo) {
  if (!pageInfo || typeof pageInfo !== 'object') return null;
  if (pageInfo.type !== 'video') return null;
  const merged = Object.assign({}, pageInfo.media_info || {}, pageInfo.urls || {});
  for (let i = 0; i < WEIBO_VIDEO_KEYS.length; i++) {
    const k = WEIBO_VIDEO_KEYS[i];
    const url = merged[k.key];
    if (typeof url === 'string' && url) {
      return { url: decodeEntities(url), qualityLabel: k.label, sourceKey: k.key, height: k.height };
    }
  }
  return null;
}

/**
 * 纯函数：把一条 mblog 归一化成中间结构。
 * 返回 { mid, bid, ownBody, body, retweetTail, authorName, authorAvatar, authorId,
 *   images, video, coverUrl, isLongText, picNum, retweeted, tags }。
 * 转发帖：正文 = 自己文案 + '\n\n转发 @原作者：原帖文案'，无图/无视频时用原帖的图/视频。
 * 原图以 pics[].large.url 为准（pics 为空时用 pic_infos[].large.url 补）；pic_infos
 * 有没有 original 键未证实，不编造，所以 large.url 直接标 original。实测补充
 * （2026-12-01 真帖 5155768539808352）：large.url 的尺寸段是 mw2000，但与同 pid 的
 * /large/ 地址字节完全一致（两张图 MD5 相同），即原图本身不超过 2000px 时
 * large.url 就是原图；超过 2000px 的图是否仍一致未验证。图片宽高取 large.geo
 * （字符串数字）或 geo。
 */
function weiboPicSize(p) {
  const g = (p.large && p.large.geo) || p.geo || null;
  if (!g) return { width: null, height: null };
  const w = parseInt(g.width, 10);
  const h = parseInt(g.height, 10);
  return { width: w > 0 ? w : null, height: h > 0 ? h : null };
}

function parseWeiboMblog(mblog, depth) {
  if (!mblog || typeof mblog !== 'object') return null;
  const ownBody =
    (typeof mblog.raw_text === 'string' && mblog.raw_text) || stripWeiboHtml(mblog.text || '');
  const user = mblog.user || {};
  const pics = Array.isArray(mblog.pics) ? mblog.pics : [];
  const images = [];
  for (let i = 0; i < pics.length; i++) {
    const p = pics[i] || {};
    const large = (p.large && p.large.url) || p.url || '';
    if (!large) continue;
    const u = decodeEntities(large);
    const sz = weiboPicSize(p);
    images.push({ index: images.length, url: u, width: sz.width, height: sz.height, liveVideoUrl: null, quality: 'original', originalUrl: u });
  }
  if (!images.length && mblog.pic_infos && typeof mblog.pic_infos === 'object') {
    const keys = Object.keys(mblog.pic_infos);
    for (let i = 0; i < keys.length; i++) {
      const info = mblog.pic_infos[keys[i]] || {};
      const large = (info.large && info.large.url) || '';
      if (!large) continue;
      const u = decodeEntities(large);
      const sz = weiboPicSize(info);
      images.push({ index: images.length, url: u, width: sz.width, height: sz.height, liveVideoUrl: null, quality: 'original', originalUrl: u });
    }
  }
  const video = weiboVideoFromPageInfo(mblog.page_info || null);
  const pagePic = mblog.page_info && mblog.page_info.page_pic && mblog.page_info.page_pic.url;
  let retweeted = null;
  if (mblog.retweeted_status && typeof mblog.retweeted_status === 'object' && (depth || 0) < 1) {
    retweeted = parseWeiboMblog(mblog.retweeted_status, (depth || 0) + 1);
  }
  let body = ownBody;
  let retweetTail = '';
  let allImages = images;
  let finalVideo = video;
  if (retweeted) {
    retweetTail = '转发 @' + (retweeted.authorName || '') + '：' + (retweeted.body || '');
    body = (body ? body + '\n\n' : '') + retweetTail;
    if (!allImages.length) allImages = retweeted.images;
    if (!finalVideo) finalVideo = retweeted.video;
  }
  return {
    mid: String(mblog.mid || mblog.id || ''),
    bid: mblog.bid || '',
    ownBody: ownBody,
    body: body,
    retweetTail: retweetTail,
    authorName: user.screen_name || '',
    authorAvatar: decodeEntities(user.avatar_large || user.avatar_hd || user.profile_image_url || ''),
    authorId: user.idstr || (user.id != null ? String(user.id) : ''),
    images: allImages,
    video: finalVideo,
    coverUrl: pagePic ? decodeEntities(pagePic) : allImages[0] ? allImages[0].url : null,
    isLongText: !!mblog.isLongText,
    picNum: mblog.pic_num || allImages.length,
    retweeted: !!retweeted,
    tags: extractWeiboTags(body),
  };
}

/** 纯函数：解析 m.weibo.cn/statuses/show 返回（data 可能是 mblog 本体，也可能是 { mblog }）。 */
function parseWeiboShowData(showJson) {
  if (!showJson || typeof showJson !== 'object') {
    return { ok: false, errorCode: 'weibo_error', error: '微博没有返回有效的帖子数据。' };
  }
  if (showJson.ok !== 1 || !showJson.data) {
    const msg = showJson.msg || '';
    if (/不存在|已删除/.test(msg)) {
      return { ok: false, errorCode: 'note_unavailable', error: '这条微博不存在或已被删除。' };
    }
    return {
      ok: false,
      errorCode: 'weibo_error',
      error: msg ? '微博返回：' + msg : '微博没有返回有效的帖子数据，请重试一次。',
    };
  }
  const mblog = showJson.data.mblog || showJson.data;
  if (!mblog || (typeof mblog.text !== 'string' && typeof mblog.raw_text !== 'string')) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '微博页面打开了，但里面没有这条帖子的数据，可能是帖子已删除或链接已过期。',
    };
  }
  return { ok: true, mblog: parseWeiboMblog(mblog, 0) };
}

/** 纯函数：解析 m.weibo.cn/statuses/extend 返回，取 data.longTextContent。 */
function parseWeiboExtendData(extendJson) {
  if (!extendJson || typeof extendJson !== 'object') return null;
  const d = extendJson.data || {};
  if (typeof d.longTextContent === 'string' && d.longTextContent) return d.longTextContent;
  if (typeof extendJson.longTextContent === 'string' && extendJson.longTextContent) {
    return extendJson.longTextContent;
  }
  return null;
}

/**
 * 纯函数：解析 weibo.com/ajax/statuses/show 返回，取高清视频。
 * page_info.media_info.playback_list[] 里 mime=="video/mp4" 的，按
 * (width,height,bitrate) 倒序取第一条。
 */
function parseWeiboAjaxData(ajaxJson) {
  if (!ajaxJson || typeof ajaxJson !== 'object') return null;
  const data = ajaxJson.data || ajaxJson;
  const mblog = (data && data.mblog) || data;
  const mediaInfo = mblog && mblog.page_info && mblog.page_info.media_info;
  const list = mediaInfo && Array.isArray(mediaInfo.playback_list) ? mediaInfo.playback_list : [];
  const mp4s = list.filter((it) => it && it.mime === 'video/mp4' && typeof it.url === 'string' && it.url);
  if (!mp4s.length) return null;
  mp4s.sort(
    (a, b) =>
      (b.width || 0) - (a.width || 0) ||
      (b.height || 0) - (a.height || 0) ||
      (b.bitrate || 0) - (a.bitrate || 0)
  );
  const best = mp4s[0];
  let label = '高清';
  if (best.height) {
    label = best.height >= 1080 ? '1080P' : best.height >= 720 ? '720P' : best.height + 'P';
  } else if (typeof best.quality === 'string' && /^\d+p$/i.test(best.quality)) {
    label = best.quality.toUpperCase();
  }
  return {
    url: decodeEntities(best.url),
    width: best.width || 0,
    height: best.height || 0,
    bitrate: best.bitrate || 0,
    qualityLabel: label,
  };
}

/**
 * 纯函数：解析访客接口返回（JSONP 或 JSON），取 sub / subp / tid。
 * genvisitor2 返回 data.sub + data.subp；passport genvisitor 返回 data.tid；
 * incarnate 返回 data.sub + data.subp。
 */
function parseWeiboVisitorResponse(text) {
  if (typeof text !== 'string' || !text) return null;
  const sub = (text.match(/"sub"\s*:\s*"([^"]+)"/) || [])[1] || null;
  const subp = (text.match(/"subp"\s*:\s*"([^"]+)"/) || [])[1] || null;
  const tid = (text.match(/"tid"\s*:\s*"([^"]+)"/) || [])[1] || null;
  if (!sub && !tid) return null;
  return { sub: sub, subp: subp, tid: tid };
}

function weiboVisitorCookie(v) {
  if (!v || !v.sub) return '';
  return 'SUB=' + v.sub + (v.subp ? '; SUBP=' + v.subp : '');
}

/** 只有高清路线确实更清晰时才替换主路线视频。 */
function weiboPickBetterVideo(main, hd) {
  if (!hd || !hd.url) return main;
  if (!main || !main.url) {
    return { url: hd.url, qualityLabel: hd.qualityLabel, sourceKey: 'playback_list', height: hd.height || null };
  }
  const mainH = main.height || 0;
  const hdH = hd.height || 0;
  if (hdH && mainH && hdH > mainH) {
    return { url: hd.url, qualityLabel: hd.qualityLabel, sourceKey: 'playback_list', height: hdH };
  }
  if (hdH && !mainH && hdH >= 1080) {
    return { url: hd.url, qualityLabel: hd.qualityLabel, sourceKey: 'playback_list', height: hdH };
  }
  return main;
}

/** fid 兜底：播放页里找直链 mp4（优先含 720 / hd 的地址）。 */
function weiboFindMp4InHtml(html) {
  if (!html) return null;
  const text = decodeEntities(String(html));
  const found = text.match(/https?:\/\/[^\s"'\\]+\.mp4[^\s"'\\]*/g) || [];
  if (!found.length) return null;
  const preferred = found.find((u) => /720|hd/i.test(u));
  return preferred || found[0];
}

function finishWeibo(n, noteId, resolved, opts) {
  opts = opts || {};
  const isImage = Array.isArray(n.images) && n.images.length > 0;
  const hasVideo = !!(n.video && n.video.url);
  // 主路线只拿到 ≤720p 且高清线路没接通时，如实告诉用户（stream_url_hd / mp4_hd_mp4
  // 本身已是高清键，不在此列）。
  const mainIsLow =
    hasVideo &&
    (n.video.sourceKey === 'mp4_720p_mp4' ||
      n.video.sourceKey === 'stream_url' ||
      n.video.sourceKey === 'mp4_ld_mp4');
  return {
    ok: true,
    platform: 'weibo',
    noteType: hasVideo ? 'video' : 'image',
    noteId: noteId || '',
    sourceUrl: resolved || '',
    title: (n.body || '').slice(0, 60),
    author: { name: n.authorName, avatar: n.authorAvatar, id: n.authorId },
    body: n.body,
    tags: n.tags || [],
    coverUrl: n.coverUrl || (isImage ? n.images[0].url : null),
    images: n.images || [],
    video: hasVideo
      ? {
          url: n.video.url,
          coverUrl: n.coverUrl || null,
          quality: n.video.height || null,
          qualityLabel: n.video.qualityLabel || null,
        }
      : null,
    audioUrl: null,
    audioNote: hasVideo
      ? '视频本身带声音，独立音频需从视频中提取，本工具暂不提供在线提取，请直接下载视频。'
      : null,
    videoNote:
      mainIsLow && opts.hdFailed
        ? '本次只拿到 ≤720P 视频，微博高清线路未接通；高清请在微博 App 内查看。'
        : null,
    imageNote: null,
  };
}

// ---------- 微博网络层（小程序：wx.request） ----------

function weiboShowHeaders(cookie) {
  const h = {
    // 注意：微信可能改写 User-Agent、忽略 Cookie，以真机实际发出的为准；
    // 直连不通时走 Vercel 服务器兜底（见 parseWithFallback）。
    'User-Agent': MOBILE_UA,
    Accept: 'application/json',
    Referer: 'https://m.weibo.cn/',
    'MWeibo-Pwa': '1',
  };
  if (cookie) h.Cookie = cookie;
  return h;
}

/** 访客会话：POST genvisitor2，取 sub/subp。失败返回 null（不抛错）。 */
async function weiboGenVisitor2() {
  try {
    const r = await postFormText(
      'https://visitor.passport.weibo.cn/visitor/genvisitor2',
      'cb=visitor_gray_callback&tid=&from=weibo',
      { 'User-Agent': MOBILE_UA, Referer: 'https://m.weibo.cn/' },
      10000
    );
    return parseWeiboVisitorResponse(r.text);
  } catch (e) {
    return null;
  }
}

/**
 * 调一次 m.weibo.cn/statuses/show（wx.request 自动跟随跳转，看不到 302，只能从
 * 返回的鉴权页 HTML 判断）。
 * 返回 { kind: 'ok', json } | { kind: 'visitor' }（鉴权页）|
 * { kind: 'blocked418' } | { kind: 'error', ... }。
 */
async function weiboShowOnce(mid, cookie) {
  let r;
  try {
    r = await getText(
      'https://m.weibo.cn/statuses/show?id=' + encodeURIComponent(mid),
      'https://m.weibo.cn/',
      FETCH_TIMEOUT_MS,
      weiboShowHeaders(cookie)
    );
  } catch (e) {
    return { kind: 'error', error: (e && e.message) || 'network' };
  }
  if (r.status === 418) return { kind: 'blocked418' };
  if (r.status === 301 || r.status === 302) return { kind: 'visitor' };
  if (r.status !== 200) return { kind: 'error', status: r.status };
  const json = safeJsonParse(r.text);
  if (!json) {
    if (/passport\.weibo\.cn\/visitor|visitor\.passport|login/i.test(r.text)) {
      return { kind: 'visitor' };
    }
    return { kind: 'error', error: 'show 接口没有返回 JSON' };
  }
  return { kind: 'ok', json: json };
}

/** 长文补调：GET statuses/extend，取 longTextContent；失败返回 null（不打断主流程）。 */
async function weiboExtendOnce(mid, cookie) {
  try {
    const r = await getText(
      'https://m.weibo.cn/statuses/extend?id=' + encodeURIComponent(mid),
      'https://m.weibo.cn/',
      FETCH_TIMEOUT_MS,
      weiboShowHeaders(cookie)
    );
    if (r.status !== 200) return null;
    return parseWeiboExtendData(safeJsonParse(r.text));
  } catch (e) {
    return null;
  }
}

/**
 * 高清视频：weibo.com 访客流程（genvisitor 取 tid → incarnate 取 sub/subp）→
 * ajax/statuses/show 取 playback_list 最优 mp4。任何一步失败返回 null，
 * 主路线 ≤720p 视频照常用，不因此报错。
 */
async function weiboHdVideo(mid) {
  let tid = null;
  try {
    const r = await postFormText(
      'https://passport.weibo.com/visitor/genvisitor',
      'cb=gen_callback',
      { 'User-Agent': DESKTOP_UA, Referer: 'https://weibo.com/' },
      10000
    );
    const v = parseWeiboVisitorResponse(r.text);
    tid = v && v.tid;
  } catch (e) {
    return null;
  }
  if (!tid) return null;
  let cookie = '';
  try {
    const r = await getText(
      'https://passport.weibo.com/visitor/visitor?a=incarnate&cb=incarnate_callback&tid=' +
        encodeURIComponent(tid) +
        '&from=weibo',
      'https://weibo.com/',
      10000,
      { 'User-Agent': DESKTOP_UA, Referer: 'https://weibo.com/' }
    );
    if (r.status !== 200) return null;
    const v = parseWeiboVisitorResponse(r.text);
    if (v && v.sub) cookie = weiboVisitorCookie(v);
  } catch (e) {
    return null;
  }
  if (!cookie) return null;
  try {
    const r = await getText(
      'https://weibo.com/ajax/statuses/show?id=' + encodeURIComponent(mid),
      'https://weibo.com/',
      FETCH_TIMEOUT_MS,
      {
        'User-Agent': DESKTOP_UA,
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: 'https://weibo.com/',
        Cookie: cookie,
      }
    );
    if (r.status !== 200) return null;
    return parseWeiboAjaxData(safeJsonParse(r.text));
  } catch (e) {
    return null;
  }
}

async function parseWeiboById(found, resolvedUrl) {
  const mid =
    found.kind === 'mid' ? found.id : found.kind === 'bid' ? weiboBidToMid(found.id) : null;
  if (!mid) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '微博链接里的帖子 ID 看不懂，请粘贴微博 App 里复制的完整分享链接。',
    };
  }
  // 先跑访客会话再取数；302（访客过期）/ 418 时刷新访客、退避重试，最多 4 次。
  let visitor = await weiboGenVisitor2();
  let cookie = weiboVisitorCookie(visitor);
  let showJson = null;
  let lastKind = null;
  const backoffs = [600, 1500, 3000];
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await weiboShowOnce(mid, cookie);
    if (r.kind === 'ok') {
      showJson = r.json;
      break;
    }
    lastKind = r.kind;
    if (r.kind === 'visitor') {
      visitor = await weiboGenVisitor2();
      cookie = weiboVisitorCookie(visitor);
      if (!visitor) break;
      continue;
    }
    if (r.kind === 'blocked418') {
      await sleep(backoffs[Math.min(attempt, backoffs.length - 1)]);
      visitor = await weiboGenVisitor2();
      cookie = weiboVisitorCookie(visitor);
      continue;
    }
    break;
  }
  if (!showJson) {
    if (lastKind === 'visitor') {
      return {
        ok: false,
        errorCode: 'weibo_visitor',
        error:
          '微博访客鉴权没通过（无 Cookie 时接口会 302 到鉴权页）：访客会话没拿到可用的 SUB/SUBP，请换个网络或过一会儿再试一次。',
      };
    }
    return {
      ok: false,
      errorCode: 'weibo_blocked',
      error:
        '微博这次没能返回这条帖子的数据（可能是 418 反爬或网络问题），请换个网络或过一会儿再试一次。',
    };
  }
  const parsed = parseWeiboShowData(showJson);
  if (!parsed.ok) return parsed;
  let n = parsed.mblog;
  // pic_num>9 时重调 show 取全量 pics（只在第二次拿到更多图时替换）。
  if (n.picNum > 9 && n.images.length < n.picNum) {
    const r2 = await weiboShowOnce(mid, cookie);
    if (r2.kind === 'ok') {
      const p2 = parseWeiboShowData(r2.json);
      if (p2.ok && p2.mblog.images.length > n.images.length) {
        n = Object.assign({}, n, { images: p2.mblog.images, picNum: p2.mblog.picNum });
      }
    }
  }
  // 长文补调 extend（只换自己的正文部分，转发尾巴保留）。
  if (n.isLongText) {
    const longText = await weiboExtendOnce(mid, cookie);
    if (longText) {
      const body = n.retweetTail ? longText + '\n\n' + n.retweetTail : longText;
      n = Object.assign({}, n, { ownBody: longText, body: body, tags: extractWeiboTags(body) });
    }
  }
  // 有视频时跑高清路线；高清失败也不报错，主路线视频照常用。
  let hdFailed = false;
  if (n.video && n.video.url) {
    const hd = await weiboHdVideo(mid);
    if (hd) {
      const better = weiboPickBetterVideo(n.video, hd);
      if (better !== n.video) n = Object.assign({}, n, { video: better });
    } else {
      hdFailed = true;
    }
  }
  return finishWeibo(n, mid, resolvedUrl, { hdFailed: hdFailed });
}

/**
 * fid 兜底：直接请求播放页（请求层自动跟随跳转），从返回的 HTML 里找帖子链接走
 * 主路线，找不到时找直链 mp4。
 */
async function parseWeiboFid(inputUrl, fid) {
  let html = '';
  try {
    const r = await getText(
      'https://video.weibo.com/show?fid=' + encodeURIComponent(fid),
      'https://video.weibo.com/',
      FETCH_TIMEOUT_MS
    );
    if (r.status === 200) html = r.text;
  } catch (e) {
    html = '';
  }
  if (!html) {
    return {
      ok: false,
      errorCode: 'note_unavailable',
      error: '这个微博视频链接（fid）没读到内容，请在微博 App 里打开该视频、复制帖子链接再粘贴。',
    };
  }
  const f2 = extractWeiboIdFromHtml(html);
  if (f2 && (f2.kind === 'bid' || f2.kind === 'mid')) return parseWeiboById(f2, inputUrl);
  const mp4 = weiboFindMp4InHtml(html);
  if (mp4) {
    return finishWeibo(
      {
        body: '',
        authorName: '',
        authorAvatar: '',
        authorId: '',
        images: [],
        video: { url: mp4, qualityLabel: null, sourceKey: 'fid_page', height: null },
        coverUrl: null,
        tags: [],
      },
      'fid:' + fid,
      inputUrl,
      { hdFailed: false }
    );
  }
  return {
    ok: false,
    errorCode: 'note_unavailable',
    error: '这个微博视频链接（fid）里没找到可下载的视频地址，请在微博 App 里打开该视频、复制帖子链接再粘贴。',
  };
}

async function parseWeibo(inputUrl) {
  const found = extractWeiboIdFromUrl(inputUrl);
  if (!found) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没从链接里找到微博帖子 ID，请粘贴微博 App 里复制的完整分享链接。',
    };
  }
  if (found.kind === 'redirect') {
    // t.cn / mapp 短链：直接请求，请求层跟随跳转，从返回的页面 HTML 里找帖子 id；
    // 找不到就返回 redirect_unresolved，交给 parseWithFallback 的服务器兜底归一。
    let html = '';
    try {
      const r = await getText(inputUrl, 'https://weibo.com/', FETCH_TIMEOUT_MS);
      if (r.status === 200) html = r.text;
    } catch (e) {
      html = '';
    }
    const f2 = extractWeiboIdFromHtml(html);
    if (!f2 || f2.kind === 'redirect') {
      return {
        ok: false,
        errorCode: 'redirect_unresolved',
        error: '短链跳转后的微博帖子 ID 没读到，请在微博 App 里复制帖子链接再粘贴；服务器解析会再试一次。',
      };
    }
    if (f2.kind === 'fid') return parseWeiboFid(inputUrl, f2.id);
    return parseWeiboById(f2, inputUrl);
  }
  if (found.kind === 'fid') return parseWeiboFid(inputUrl, found.id);
  return parseWeiboById(found, inputUrl);
}

// ---------- 入口 ----------

/** 手机端直连解析：先认平台，再按平台解析。失败如实返回原因。 */
async function parseNote(input) {
  const text = String(input || '').trim();
  if (!text) {
    return { ok: false, errorCode: 'bad_input', error: '请先粘贴小红书、抖音、快手、哔哩哔哩或微博的链接。' };
  }
  const urls = extractUrls(text);
  const url = urls[0] || text;
  const isKuaishou = isKuaishouUrl(url);
  const isDouyin = /douyin\.com|iesdouyin|v\.douyin\.com/.test(url);
  const isXhs = /xiaohongshu\.com|rednote\.com|xhslink\.cn|xhslink\.com/.test(url);
  const isBilibili = /b23\.tv|bilibili\.com/.test(url);
  const isWeibo = isWeiboUrl(url);
  if (!isDouyin && !isXhs && !isKuaishou && !isBilibili && !isWeibo) {
    return {
      ok: false,
      errorCode: 'bad_link',
      error: '没认出这是小红书、抖音、快手、哔哩哔哩或微博的链接，请粘贴 App 里复制的完整分享链接。',
    };
  }
  try {
    if (isWeibo) return await parseWeibo(url);
    if (isKuaishou) return await parseKuaishou(url);
    if (isBilibili) return await parseBilibili(url);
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
  parseKuaishou,
  parseBilibili,
  parseWeibo,
  weiboBidToMid,
  isWeiboUrl,
  extractWeiboIdFromUrl,
  extractWeiboIdFromHtml,
  stripWeiboHtml,
  extractWeiboTags,
  weiboVideoFromPageInfo,
  parseWeiboMblog,
  parseWeiboShowData,
  parseWeiboExtendData,
  parseWeiboAjaxData,
  parseWeiboVisitorResponse,
  weiboVisitorCookie,
  weiboPickBetterVideo,
  weiboFindMp4InHtml,
  finishWeibo,
  extractBvidFromUrl,
  extractBvidFromHtml,
  parseBilibiliViewData,
  parseBilibiliPageData,
  parseBilibiliPlayurlData,
  bilibiliQualityLabel,
  pickBilibiliPart,
  buildBilibiliBase,
  finishBilibili,
  registerBilibiliBuvid3,
  getBilibiliBuvid3,
  clearBilibiliBuvid3Cache,
  isValidBuvid3,
  extractXhsNote,
  parseDouyinNoteData,
  parseDouyinVideoData,
  tryParseDouyinPageHtml,
  registerDouyinTtwid,
  getDouyinTtwid,
  clearDouyinTtwidCache,
  parseTtwidFromSetCookie,
  extractTtwidFromHeaders,
  extractTtwidFromResponse,
  isValidTtwid,
  douyinShareUrl,
  detectDouyinShareKind,
  finishDouyin,
  finishKuaishou,
  extractKuaishouData,
  extractKuaishouIdFromUrl,
  extractKuaishouIdFromHtml,
  unescapeEmbeddedText,
  isKuaishouBlockedPage,
  isKuaishouUrl,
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
