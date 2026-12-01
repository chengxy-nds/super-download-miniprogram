'use strict';
/**
 * 小程序版解析核心单测：node test/test-parse.js
 *
 * 用 mock wx 加载 utils/parse.js，跑合成数据用例：
 * 抖音图文、动图 url_list 与 opaque vid 两种、视频帖、小红书 imageList、
 * 图片文件头尺寸解析、\u002F 转义。
 * 最后用真实链接调一次 Vercel 兜底接口，只记录结果（沙箱是机房 IP，
 * 调用失败是已知现象，不作为通过/失败判定）。
 */

let failures = 0;
let passes = 0;

function check(name, cond, extra) {
  if (cond) {
    passes++;
    console.log('PASS  ' + name);
  } else {
    failures++;
    console.log('FAIL  ' + name + (extra ? '  ' + extra : ''));
  }
}

// ---------- 合成图片文件头 ----------

function jpegHeader(width, height) {
  const bytes = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];
  for (let i = 0; i < 14; i++) bytes.push(0x00);
  bytes.push(
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff
  );
  for (let i = 0; i < 8; i++) bytes.push(0x00);
  return new Uint8Array(bytes);
}

function pngHeader(width, height) {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 0);
  b[16] = (width >> 24) & 0xff; b[17] = (width >> 16) & 0xff;
  b[18] = (width >> 8) & 0xff; b[19] = width & 0xff;
  b[20] = (height >> 24) & 0xff; b[21] = (height >> 16) & 0xff;
  b[22] = (height >> 8) & 0xff; b[23] = height & 0xff;
  return b;
}

function webpHeader(width, height) {
  const b = new Uint8Array(30);
  const ascii = (s, o) => {
    for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i);
  };
  ascii('RIFF', 0);
  ascii('WEBP', 8);
  ascii('VP8X', 12);
  const w = width - 1;
  const h = height - 1;
  b[24] = w & 0xff; b[25] = (w >> 8) & 0xff; b[26] = (w >> 16) & 0xff;
  b[27] = h & 0xff; b[28] = (h >> 8) & 0xff; b[29] = (h >> 16) & 0xff;
  return b;
}

// ---------- 合成页面数据 ----------

const DOUYIN_ROUTER = {
  a: {
    item_list: [
      {
        aweme_id: '7712788265308584522',
        desc: '是落叶说秋天真好看。#秋日银杏 #秋天',
        author: {
          nickname: '呆呆颠',
          uid: '12345',
          avatar_thumb: { url_list: ['https://avatar.example.com/d.jpg'] },
        },
        images: [
          {
            url_list: ['https://douyinpic.example.com/1760x3011.webp'],
            width: 1760,
            height: 3011,
          },
        ],
        music: { play_url: { url_list: ['https://music.example.com/bgm.mp3'] } },
        create_time: 1760000000,
      },
    ],
  },
};
const DOUYIN_NOTE_HTML =
  '<html><body><!--' +
  'x'.repeat(2500) +
  '--><script>window._ROUTER_DATA = ' +
  JSON.stringify(DOUYIN_ROUTER) +
  '</script></body></html>';

const VIDEO_DETAIL = {
  aweme_id: '7000000000000000001',
  desc: '测试视频 #测试',
  author: {
    nickname: '测试作者',
    uid: 'u9',
    avatar_thumb: { url_list: ['https://avatar.example.com/v.jpg'] },
  },
  video: {
    play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=vid001'] },
    cover: { url_list: ['https://cover.example.com/c.jpg'] },
  },
  music: { play_url: { url_list: ['https://music.example.com/m.mp3'] } },
  images: [],
  create_time: 1760000000,
};

const XHS_STATE = {
  note: {
    noteDetailMap: {
      '6b03cb56000000002a02843b': {
        note: {
          title: '圣诞 Live 图测试',
          desc: '测试文案',
          tagList: [{ name: '圣诞' }, { name: '北京' }],
          user: { nickname: '会玩儿', avatar: 'https://avatar.example.com/a.jpg', userId: 'u1' },
          cover: { urlDefault: 'https://sns-webpic-qc.xhscdn.com/cover.jpg!nd_dft_wlteh_jpg_3' },
          imageList: [
            {
              urlDefault: 'https://sns-webpic-qc.xhscdn.com/202611280001/aaa.jpg!nd_dft_wlteh_jpg_3',
              width: 3406,
              height: 4541,
              infoList: [
                {
                  url: 'https://sns-webpic-qc.xhscdn.com/202611280001/aaa.jpg!nd_dft_wlteh_jpg_3',
                  width: 3406,
                  height: 4541,
                },
              ],
              livePhoto: { videoUrl: 'https://sns-video-v28.xhscdn.com/live1.mp4' },
            },
            {
              urlDefault: 'https://sns-webpic-qc.xhscdn.com/202611280001/bbb.jpg!nd_dft_wlteh_jpg_3',
              width: 1080,
              height: 1440,
              infoList: [
                {
                  url: 'https://sns-webpic-qc.xhscdn.com/202611280001/bbb.jpg!nd_dft_wlteh_jpg_3',
                  width: 1080,
                  height: 1440,
                },
              ],
            },
          ],
          video: null,
        },
      },
    },
  },
};
const XHS_HTML =
  '<html><head></head><body><script>window.__INITIAL_STATE__ = ' +
  JSON.stringify(XHS_STATE) +
  '</script></body></html>';

// ---------- mock wx ----------

global.wx = {
  request(opts) {
    const url = opts.url || '';
    const done = (res) => setTimeout(() => opts.success && opts.success(res), 0);
    const fail = (msg) => setTimeout(() => opts.fail && opts.fail({ errMsg: msg }), 0);
    // 高清原图探测：arraybuffer 请求一律返回 3406×4541 的 JPEG 文件头。
    if (opts.responseType === 'arraybuffer') {
      done({
        statusCode: 200,
        data: jpegHeader(3406, 4541).buffer,
        header: { 'Content-Type': 'image/jpeg' },
      });
      return;
    }
    if (url.indexOf('v.douyin.com/P8U6fPHgRn8') !== -1) {
      done({ statusCode: 200, data: DOUYIN_NOTE_HTML, header: {} });
      return;
    }
    if (url.indexOf('v.douyin.com/oW_HDMIMSPU') !== -1) {
      done({ statusCode: 200, data: '<html><head></head><body>empty</body></html>', header: {} });
      return;
    }
    if (url.indexOf('xhslink.cn') !== -1) {
      done({ statusCode: 200, data: XHS_HTML, header: {} });
      return;
    }
    if (url.indexOf('aweme/v1/web/aweme/detail') !== -1) {
      done({ statusCode: 200, data: { aweme_detail: VIDEO_DETAIL }, header: {} });
      return;
    }
    if (url.indexOf('super-download-three.vercel.app') !== -1) {
      done({
        statusCode: 200,
        data: { ok: false, errorCode: 'note_unavailable', error: '模拟的服务器兜底失败' },
        header: {},
      });
      return;
    }
    fail('request:fail mocked unknown url: ' + url);
  },
};

const parse = require('../utils/parse.js');
const copytxt = require('../utils/copytxt.js');

async function main() {
  console.log('--- 纯函数用例 ---');

  check('decodeEntities 把 \\u002F 解成 /', parse.decodeEntities('http:\\u002F\\u002Fa.jpg') === 'http://a.jpg');

  const stateHtml = '<script>window.__INITIAL_STATE__ = ' + JSON.stringify(XHS_STATE) + '</script>';
  const state = parse.extractBalancedJson(stateHtml, '__INITIAL_STATE__');
  check('extractBalancedJson 取出 __INITIAL_STATE__', !!state && !!state.note && !!state.note.noteDetailMap);

  const js = parse.parseImageSize(jpegHeader(1760, 3011));
  check('parseImageSize JPEG 1760×3011', !!js && js.width === 1760 && js.height === 3011, JSON.stringify(js));
  const ps = parse.parseImageSize(pngHeader(100, 200));
  check('parseImageSize PNG 100×200', !!ps && ps.width === 100 && ps.height === 200, JSON.stringify(ps));
  const ws = parse.parseImageSize(webpHeader(300, 400));
  check('parseImageSize WebP VP8X 300×400', !!ws && ws.width === 300 && ws.height === 400, JSON.stringify(ws));
  check(
    'parseImageSize 乱字节返回 null',
    parse.parseImageSize(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24])) === null
  );

  console.log('--- 抖音图文（纯数据） ---');
  const noteRes = parse.parseDouyinNoteData(DOUYIN_ROUTER, '7712788265308584522', 'https://www.douyin.com/note/7712788265308584522');
  check('抖音图文解析成功', !!noteRes && noteRes.ok === true, JSON.stringify(noteRes && noteRes.error));
  check('抖音图文 noteType=image', noteRes && noteRes.noteType === 'image');
  check('抖音图文 1 张图 1760×3011', noteRes && noteRes.images.length === 1 && noteRes.images[0].width === 1760 && noteRes.images[0].height === 3011);
  check('抖音图文静态图 liveVideoUrl 为 null', noteRes && noteRes.images[0].liveVideoUrl === null);
  check('抖音图文作者是呆呆颠', noteRes && noteRes.author.name === '呆呆颠');
  check('抖音图文标签含 秋日银杏', noteRes && noteRes.tags.indexOf('秋日银杏') !== -1, JSON.stringify(noteRes && noteRes.tags));
  check('抖音图文 video 为 null（不误标成视频）', noteRes && noteRes.video === null);
  check('抖音图文音频地址保留', noteRes && noteRes.audioUrl === 'https://music.example.com/bgm.mp3');

  console.log('--- 抖音动图 ---');
  const motion1 = parse.douyinMotionUrl({
    play_addr: { url_list: ['https://aweme.snssdk.com/aweme/v1/playwm/?video_id=abc&line=0'] },
  });
  check(
    '动图 url_list：playwm 转 play',
    motion1 === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=abc&line=0',
    motion1
  );
  const motion2 = parse.douyinMotionUrl({ play_addr: { uri: 'v0300f3a0000c1234567890abcdef' } });
  check(
    '动图 opaque vid：拼成规范无水印地址',
    motion2 === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0300f3a0000c1234567890abcdef',
    motion2
  );
  const motionEntry = parse.douyinImageEntry(
    {
      url_list: ['https://douyinpic.example.com/anim.webp'],
      width: 720,
      height: 1280,
      video: { play_addr: { uri: 'v0300f3a0000c1234567890abcdef' } },
    },
    0
  );
  check(
    '动图图片条目带 liveVideoUrl',
    !!motionEntry && motionEntry.liveVideoUrl === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0300f3a0000c1234567890abcdef',
    JSON.stringify(motionEntry)
  );
  check('动图静态图 liveVideoUrl 为 null', parse.douyinMotionUrl(null) === null && parse.douyinMotionUrl({}) === null);

  console.log('--- 抖音视频帖（纯数据） ---');
  const videoRes = parse.parseDouyinVideoData({ x: { aweme_detail: VIDEO_DETAIL } }, '7000000000000000001', 'https://www.douyin.com/video/7000000000000000001');
  check('视频帖解析成功', !!videoRes && videoRes.ok === true, JSON.stringify(videoRes && videoRes.error));
  check('视频帖 noteType=video', videoRes && videoRes.noteType === 'video');
  check(
    '视频帖 videoUrl 已去 playwm',
    videoRes && videoRes.video && videoRes.video.url === 'https://aweme.snssdk.com/aweme/v1/play/?video_id=vid001',
    videoRes && videoRes.video && videoRes.video.url
  );
  check('视频帖音频地址保留', videoRes && videoRes.audioUrl === 'https://music.example.com/m.mp3');
  check('视频帖 images 为空', videoRes && videoRes.images.length === 0);
  check('视频帖 body 等于完整 desc（短文案）', videoRes && videoRes.body === '测试视频 #测试', videoRes && videoRes.body);

  // 长文案：标题只取前 60 字，正文保持完整，标签从文案抠出。
  const LONG_DESC = '文案正文' + '啊'.repeat(70) + ' #标签一 #标签二';
  const longVideoRes = parse.parseDouyinVideoData(
    { x: { aweme_detail: Object.assign({}, VIDEO_DETAIL, { desc: LONG_DESC }) } },
    '7000000000000000002',
    'https://www.douyin.com/video/7000000000000000002'
  );
  check('视频帖 body 等于完整 desc（长文案）', longVideoRes && longVideoRes.body === LONG_DESC);
  check(
    '视频帖 title 只取 desc 前 60 字',
    longVideoRes && longVideoRes.title === LONG_DESC.slice(0, 60),
    longVideoRes && longVideoRes.title
  );
  check(
    '视频帖 tags 从长文案抠出',
    longVideoRes &&
      longVideoRes.tags.length === 2 &&
      longVideoRes.tags[0] === '标签一' &&
      longVideoRes.tags[1] === '标签二',
    JSON.stringify(longVideoRes && longVideoRes.tags)
  );

  console.log('--- 小红书（纯数据） ---');
  const xhsBase = parse.extractXhsNote(XHS_STATE, '6b03cb56000000002a02843b', 'https://www.xiaohongshu.com/explore/6b03cb56000000002a02843b');
  check('小红书 state 解析成功', !!xhsBase && xhsBase.ok === true, JSON.stringify(xhsBase && xhsBase.error));
  check('小红书 2 张图', xhsBase && xhsBase.images.length === 2);
  check(
    '小红书 Live 图带 liveVideoUrl',
    xhsBase && xhsBase.images[0].liveVideoUrl === 'https://sns-video-v28.xhscdn.com/live1.mp4',
    xhsBase && xhsBase.images[0].liveVideoUrl
  );
  check('小红书静态图 liveVideoUrl 为 null', xhsBase && xhsBase.images[1].liveVideoUrl === null);
  check('小红书标签含 圣诞', xhsBase && xhsBase.tags.indexOf('圣诞') !== -1);
  check('小红书作者是会玩儿', xhsBase && xhsBase.author.name === '会玩儿');

  console.log('--- 全流程（mock wx.request） ---');
  const douyinFlow = await parse.parseNote('https://v.douyin.com/P8U6fPHgRn8/');
  check(
    '全流程：呆呆颠图文短链直连解析成功',
    !!douyinFlow && douyinFlow.ok === true && douyinFlow.noteType === 'image' && douyinFlow.images.length === 1,
    JSON.stringify(douyinFlow && (douyinFlow.error || douyinFlow))
  );

  const xhsFlow = await parse.parseNote('https://xhslink.cn/o/8qrcTwq4tpK');
  check('全流程：小红书短链直连解析成功', !!xhsFlow && xhsFlow.ok === true, JSON.stringify(xhsFlow && xhsFlow.error));
  check(
    '全流程：小红书第 1 张探测到原图（像素与声明一致）',
    xhsFlow && xhsFlow.images[0].quality === 'original' && !!xhsFlow.images[0].originalUrl,
    xhsFlow && JSON.stringify(xhsFlow.images[0])
  );
  check(
    '全流程：小红书第 2 张像素不符、标为预览图',
    xhsFlow && xhsFlow.images[1].quality === 'preview' && !xhsFlow.images[1].originalUrl,
    xhsFlow && JSON.stringify(xhsFlow.images[1])
  );

  const fbFlow = await parse.parseWithFallback('https://v.douyin.com/oW_HDMIMSPU/');
  check(
    '全流程：空壳页直连失败后走 Vercel 兜底，兜底也失败时如实返回直连错误',
    !!fbFlow && fbFlow.via === 'none' && fbFlow.result.ok === false && fbFlow.result.errorCode === 'note_unavailable',
    JSON.stringify(fbFlow)
  );

  const badLink = await parse.parseNote('https://www.baidu.com/s?wd=test');
  check('非小红书/抖音链接返回 bad_link', !!badLink && badLink.ok === false && badLink.errorCode === 'bad_link');
  const emptyInput = await parse.parseNote('   ');
  check('空输入返回 bad_input', !!emptyInput && emptyInput.ok === false && emptyInput.errorCode === 'bad_input');

  console.log('--- 保存文案 .txt ---');
  const copyFsCalls = { written: {}, opened: null };
  const mockWxCopy = {
    env: { USER_DATA_PATH: 'wxfile://usr' },
    getFileSystemManager() {
      return {
        writeFile(opts) {
          copyFsCalls.written[opts.filePath] = opts.data;
          setTimeout(() => opts.success && opts.success(), 0);
        },
      };
    },
    openDocument(opts) {
      copyFsCalls.opened = opts.filePath;
      setTimeout(() => opts.success && opts.success(), 0);
    },
  };
  const txtData = {
    title: '测试视频标题',
    body: '测试视频 #测试',
    tags: ['测试'],
    sourceUrl: 'https://www.douyin.com/video/7000000000000000001',
  };
  const saveRes = await copytxt.saveCopyTxt(mockWxCopy, txtData);
  check(
    '保存文案返回 ok 与文件名',
    !!saveRes && saveRes.ok === true && saveRes.filename === '测试视频标题.txt',
    JSON.stringify(saveRes)
  );
  check(
    '保存文案写入内容等于标题+正文+标签+原链接',
    copyFsCalls.written['wxfile://usr/测试视频标题.txt'] ===
      '测试视频标题\n测试视频 #测试\n#测试\nhttps://www.douyin.com/video/7000000000000000001',
    JSON.stringify(copyFsCalls.written)
  );
  check(
    '保存文案写完调用了 openDocument',
    copyFsCalls.opened === 'wxfile://usr/测试视频标题.txt',
    copyFsCalls.opened
  );
  check('空标题文件名是 文案.txt', copytxt.copyTxtFilename({ title: '' }) === '文案.txt');
  check(
    '文件名去掉非法字符并截断到 30 字',
    copytxt.copyTxtFilename({ title: 'a/b:c*d?e"f<g>h|i' + '长'.repeat(40) }) ===
      'abcdefghi' + '长'.repeat(21) + '.txt',
    copytxt.copyTxtFilename({ title: 'a/b:c*d?e"f<g>h|i' + '长'.repeat(40) })
  );
  check('拼文案内容缺项时跳过空项', copytxt.buildCopyTxt({}) === '');
  check(
    '拼文案内容只有正文时只写正文',
    copytxt.buildCopyTxt({ body: '只有正文' }) === '只有正文',
    copytxt.buildCopyTxt({ body: '只有正文' })
  );

  console.log('--- 实时调用：Vercel 兜底接口（真实链接，仅记录结果） ---');
  const link = 'https://v.douyin.com/oW_HDMIMSPU/';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);
    const res = await fetch('https://super-download-three.vercel.app/api/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: link }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const text = await res.text();
    console.log('INFO  Vercel 兜底返回 HTTP ' + res.status + '，正文前 500 字符：' + text.slice(0, 500));
    console.log('INFO  本次调用在沙箱机房 IP 下进行，结果只记录、不作为通过/失败判定。');
  } catch (e) {
    console.log('INFO  实时调用失败：' + (e && e.message ? e.message : e) + '（沙箱机房 IP 下的调用失败是已知现象，只记录，不作为判定）');
  }

  console.log('---');
  console.log('通过 ' + passes + ' 项，失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error('单测本身出错：', e);
  process.exit(2);
});
