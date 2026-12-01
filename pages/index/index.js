'use strict';
/* Super 下载 · 小程序版首页：解析 → 展示 → 存进相册。 */
const parse = require('../../utils/parse.js');
const copytxt = require('../../utils/copytxt.js');

const HISTORY_KEY = 'super-download-history';
const HISTORY_MAX = 30;

function fmtSize(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function extOf(url, fallback) {
  const m = String(url || '').match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
  return m ? '.' + m[1].toLowerCase() : fallback;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function platformName(p) {
  return p === 'douyin' ? '抖音' : p === 'kuaishou' ? '快手' : p === 'bilibili' ? '哔哩哔哩' : p === 'weibo' ? '微博' : '小红书';
}

function fmtDuration(sec) {
  const s = Number(sec) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(r).padStart(2, '0');
  return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

/** B 站结果的清晰度 / 时长 / 分 P 数一行字（模板里不能调函数，先在 JS 里拼好）。 */
function videoMetaTextOf(data) {
  if (!data) return '';
  const bits = [];
  if (data.video && data.video.qualityLabel) bits.push(data.video.qualityLabel);
  if (data.duration) bits.push('时长 ' + fmtDuration(data.duration));
  if (data.parts && data.parts.length > 1) bits.push('共 ' + data.parts.length + ' 个分 P');
  return bits.join(' · ');
}

/** B 站分 P 选择器的选项文字：P1 · 标题（09:28）。 */
function partNamesOf(data) {
  if (!data || !data.parts) return [];
  return data.parts.map(
    (p) => 'P' + p.page + ' · ' + (p.part || '第 ' + p.page + 'P') + '（' + fmtDuration(p.duration) + '）'
  );
}

Page({
  data: {
    input: '',
    parsing: false,
    parseMsg: '',
    parseMsgOk: false,
    viaNote: '',
    result: null,
    imgCountText: '',
    partNames: [],
    selectedPartIndex: 0,
    videoMetaText: '',
    history: [],
    historyOpen: false,
    toast: { show: false, text: '', progress: -1 },
  },

  onLoad() {
    this._toastTimer = null;
    this.setData({ history: this.loadHistory() });
  },

  onUnload() {
    if (this._toastTimer) clearTimeout(this._toastTimer);
  },

  // ---------- 提示条（支持进度条） ----------

  showToast(text, opts) {
    opts = opts || {};
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this.setData({
      toast: { show: true, text, progress: typeof opts.progress === 'number' ? opts.progress : -1 },
    });
    if (opts.ms) {
      this._toastTimer = setTimeout(() => {
        this.setData({ toast: { show: false, text: '', progress: -1 } });
      }, opts.ms);
    }
  },

  setToastProgress(done, total, text) {
    this.setData({
      toast: {
        show: true,
        text: text || '正在保存第 ' + done + ' 张 / 共 ' + total + ' 张',
        progress: total ? Math.round((done / total) * 100) : 0,
      },
    });
  },

  hideToast() {
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this.setData({ toast: { show: false, text: '', progress: -1 } });
  },

  // ---------- 输入与解析 ----------

  onInput(e) {
    this.setData({ input: e.detail.value });
  },

  onPaste() {
    wx.getClipboardData({
      success: (res) => {
        if (res.data) {
          this.setData({ input: res.data });
          this.showToast('已粘贴', { ms: 1500 });
        } else {
          this.showToast('剪贴板是空的', { ms: 2000 });
        }
      },
      fail: () => {
        this.showToast('读取剪贴板失败，请手动粘贴', { ms: 3000 });
      },
    });
  },

  async onParse() {
    const value = (this.data.input || '').trim();
    if (!value) {
      this.setData({ parseMsg: '请先粘贴小红书、抖音、快手、哔哩哔哩或微博的链接。', parseMsgOk: false });
      return;
    }
    this.setData({
      parsing: true,
      parseMsg: '正在解析，请稍等…',
      parseMsgOk: true,
      viaNote: '',
      result: null,
      imgCountText: '',
      partNames: [],
      selectedPartIndex: 0,
      videoMetaText: '',
    });
    try {
      const out = await parse.parseWithFallback(value);
      if (!out.result.ok) {
        this.setData({
          parseMsg: out.result.error || '解析失败，请重试一次。',
          parseMsgOk: false,
          viaNote: out.via === 'vercel' ? '手机直连和服务器解析都没读到。' : '',
        });
        return;
      }
      const data = out.result;
      const imgs = data.images || [];
      const originalCount = imgs.filter((i) => i.quality === 'original').length;
      this.setData({
        result: data,
        imgCountText: imgs.length
          ? '图片 ' + imgs.length + ' 张（原图 ' + originalCount + ' · 预览图 ' + (imgs.length - originalCount) + '）'
          : '图片 0 张',
        partNames: partNamesOf(data),
        selectedPartIndex: data.part ? data.part.page - 1 : 0,
        videoMetaText: videoMetaTextOf(data),
        parseMsg:
          data.platform === 'bilibili'
            ? '解析成功：视频' +
              (data.video && data.video.qualityLabel ? ' · ' + data.video.qualityLabel : '') +
              (data.parts && data.parts.length > 1 ? '，共 ' + data.parts.length + ' 个分 P' : '')
            : '解析成功：' + imgs.length + ' 张图' + (data.video ? ' + 视频' : '') + '，原图 ' + originalCount + ' 张',
        parseMsgOk: true,
        viaNote:
          out.via === 'direct'
            ? '本次由手机直连解析（手机网络）'
            : '手机直连没读到，已改用服务器解析',
      });
      this.saveHistory(data);
    } catch (e) {
      this.setData({
        parseMsg: '解析时出了点问题：' + (e.message || '未知错误') + '，请重试一次。',
        parseMsgOk: false,
      });
    } finally {
      this.setData({ parsing: false });
    }
  },

  /** B 站换分 P：按 ?p=N 重新解析。 */
  onPickPart(e) {
    const idx = Number((e.detail && e.detail.value) || 0) || 0;
    const data = this.data.result;
    if (!data || !data.parts || !data.parts[idx]) return;
    const part = data.parts[idx];
    this.setData({
      input: 'https://www.bilibili.com/video/' + data.noteId + '?p=' + part.page,
      selectedPartIndex: idx,
    });
    this.onParse();
  },

  // ---------- 保存到相册 ----------

  /** 确保拿到相册授权；用户拒绝时给去设置的指引，绝不静默失败。 */
  ensurePhotoAuth() {
    return new Promise((resolve) => {
      wx.getSetting({
        success: (res) => {
          const auth = res.authSetting && res.authSetting['scope.writePhotosAlbum'];
          if (auth) return resolve(true);
          wx.authorize({
            scope: 'scope.writePhotosAlbum',
            success: () => resolve(true),
            fail: () => {
              wx.showModal({
                title: '需要相册权限',
                content: '保存到相册需要你的授权。点“去设置”，在设置里打开“保存到相册”权限，再回来点保存。',
                confirmText: '去设置',
                success: (m) => {
                  if (m.confirm) {
                    wx.openSetting({
                      success: (s) => resolve(!!(s.authSetting && s.authSetting['scope.writePhotosAlbum'])),
                      fail: () => resolve(false),
                    });
                  } else {
                    resolve(false);
                  }
                },
                fail: () => resolve(false),
              });
            },
          });
        },
        fail: () => resolve(false),
      });
    });
  },

  downloadFile(url) {
    return new Promise((resolve, reject) => {
      wx.downloadFile({
        url,
        timeout: 120000,
        success: (res) => {
          if (res.statusCode === 200 && res.tempFilePath) resolve(res.tempFilePath);
          else reject(new Error('服务器返回 ' + res.statusCode));
        },
        fail: (err) => reject(new Error((err && err.errMsg) || '下载失败')),
      });
    });
  },

  fileSize(filePath) {
    return new Promise((resolve) => {
      wx.getFileInfo({
        filePath,
        success: (r) => resolve(r.size || 0),
        fail: () => resolve(0),
      });
    });
  },

  /** 下载一个文件并存进相册；每次保存都提示文件名和大小，失败写明原因。 */
  async saveToAlbum(url, filename, kind) {
    const okAuth = await this.ensurePhotoAuth();
    if (!okAuth) {
      this.showToast('没有相册权限，保存已取消', { ms: 3000 });
      return { ok: false, error: '没有相册权限' };
    }
    this.showToast('正在准备 ' + filename + '…');
    try {
      const tmp = await this.downloadFile(url);
      const size = await this.fileSize(tmp);
      if (kind === 'video') {
        await new Promise((resolve, reject) => {
          wx.saveVideoToPhotosAlbum({
            filePath: tmp,
            success: resolve,
            fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
          });
        });
      } else {
        await new Promise((resolve, reject) => {
          wx.saveImageToPhotosAlbum({
            filePath: tmp,
            success: resolve,
            fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
          });
        });
      }
      this.showToast('已存入相册：' + filename + (size ? '（' + fmtSize(size) + '）' : ''), { ms: 3500 });
      return { ok: true, size };
    } catch (err) {
      this.showToast('保存失败：' + filename + '，' + (err.message || '未知原因'), { ms: 5000 });
      return { ok: false, error: err.message };
    }
  },

  imageFilename(img) {
    const ext = extOf(img.originalUrl || img.url, '.jpg');
    return 'super-' + pad2(img.index + 1) + ext;
  },

  onSaveImage(e) {
    const idx = e.currentTarget.dataset.index;
    const img = this.data.result.images[idx];
    const src = img.originalUrl || img.url;
    this.saveToAlbum(src, this.imageFilename(img), 'image');
  },

  onSaveLive(e) {
    const idx = e.currentTarget.dataset.index;
    const img = this.data.result.images[idx];
    const isDouyin = this.data.result.platform === 'douyin';
    const name = isDouyin
      ? 'super-motion-' + pad2(img.index + 1) + '.mp4'
      : 'super-live-' + pad2(img.index + 1) + '.mp4';
    this.saveToAlbum(img.liveVideoUrl, name, 'video');
  },

  onSaveCover() {
    const url = this.data.result.coverUrl;
    if (!url) return;
    this.saveToAlbum(url, 'cover' + extOf(url, '.jpg'), 'image');
  },

  onSaveVideo() {
    const video = this.data.result.video;
    if (!video || !video.url) return;
    const data = this.data.result;
    const partNo = data.part && data.part.page > 1 ? '-p' + data.part.page : '';
    this.saveToAlbum(video.url, 'video' + partNo + '.mp4', 'video');
  },

  /** 音频进不了相册：下载后存到小程序本地文件，并如实说明去向。 */
  async onSaveAudio() {
    const url = this.data.result.audioUrl;
    if (!url) return;
    this.showToast('正在准备 audio.m4a…');
    try {
      const tmp = await this.downloadFile(url);
      const size = await this.fileSize(tmp);
      const saved = await new Promise((resolve, reject) => {
        wx.saveFile({
          tempFilePath: tmp,
          filePath: wx.env.USER_DATA_PATH + '/audio.m4a',
          success: (r) => resolve(r.savedFilePath),
          fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
        });
      });
      this.showToast('音频已保存到小程序本地文件：audio.m4a（' + fmtSize(size) + '），相册只能存图片和视频', { ms: 4000 });
      return { ok: true, savedFilePath: saved, size };
    } catch (err) {
      this.showToast('保存失败：audio.m4a，' + (err.message || '未知原因'), { ms: 5000 });
      return { ok: false, error: err.message };
    }
  },

  /** 全部下载：只保存图片，逐张顺序存进相册，带进度提示，失败跳过并计数。 */
  async onDownloadAll() {
    const imgs = (this.data.result && this.data.result.images) || [];
    if (!imgs.length) return;
    const okAuth = await this.ensurePhotoAuth();
    if (!okAuth) {
      this.showToast('没有相册权限，全部下载已取消', { ms: 3000 });
      return;
    }
    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      this.setToastProgress(i, imgs.length, '正在保存第 ' + (i + 1) + ' 张 / 共 ' + imgs.length + ' 张');
      try {
        const tmp = await this.downloadFile(img.originalUrl || img.url);
        await new Promise((resolve, reject) => {
          wx.saveImageToPhotosAlbum({
            filePath: tmp,
            success: resolve,
            fail: (err) => reject(new Error((err && err.errMsg) || '保存失败')),
          });
        });
        okCount++;
      } catch (e) {
        failCount++;
      }
      this.setToastProgress(i + 1, imgs.length, '正在保存第 ' + (i + 1) + ' 张 / 共 ' + imgs.length + ' 张');
      if (i < imgs.length - 1) await new Promise((r) => setTimeout(r, 600));
    }
    const hasLive = imgs.some((im) => im.liveVideoUrl);
    const msg =
      failCount === 0
        ? '保存完成：' + okCount + ' 张已存入相册' + (hasLive ? '；动图 / Live 视频请点单张按钮' : '')
        : '保存完成：成功 ' + okCount + ' 张，失败 ' + failCount + ' 张，失败的请点单张“保存”重试';
    this.showToast(msg, { ms: 4000 });
  },

  // ---------- 文案与预览 ----------

  onCopyText() {
    const data = this.data.result;
    if (!data) return;
    const text = [data.title, data.body, (data.tags || []).map((t) => '#' + t).join(' ')]
      .filter(Boolean)
      .join('\n');
    wx.setClipboardData({
      data: text,
      success: () => this.showToast('文案已复制', { ms: 2000 }),
      fail: () => this.showToast('复制失败，请手动长按文案复制', { ms: 3000 }),
    });
  },

  /** 保存文案 .txt：写到小程序本地文件后打开文档，用户在分享菜单里自行另存。 */
  async onSaveCopyTxt() {
    const data = this.data.result;
    if (!data) return;
    this.showToast('正在准备文案…');
    try {
      const r = await copytxt.saveCopyTxt(wx, data);
      this.showToast(
        '文案已保存：' + r.filename + '（' + fmtSize(r.size) + '），已打开文档，可在分享菜单里另存或分享',
        { ms: 4000 }
      );
      return { ok: true, filename: r.filename, size: r.size };
    } catch (err) {
      this.showToast('保存失败：' + (err.message || '未知原因'), { ms: 5000 });
      return { ok: false, error: err.message };
    }
  },

  onPreviewImage(e) {
    const idx = e.currentTarget.dataset.index;
    const imgs = this.data.result.images || [];
    const urls = imgs.map((im) => im.originalUrl || im.url);
    if (!urls[idx]) return;
    wx.previewImage({ current: urls[idx], urls });
  },

  // ---------- 历史（默认收起，存在本地存储） ----------

  loadHistory() {
    try {
      const list = wx.getStorageSync(HISTORY_KEY);
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  },

  saveHistory(data) {
    const list = this.loadHistory().filter((h) => h.noteId !== data.noteId);
    list.unshift({
      noteId: data.noteId,
      platform: data.platform,
      title: data.title || '（无标题）',
      author: (data.author && data.author.name) || '',
      time: Date.now(),
      timeText: new Date().toLocaleString(),
      data,
    });
    try {
      wx.setStorageSync(HISTORY_KEY, list.slice(0, HISTORY_MAX));
    } catch (e) {
      // 存储满了就只留最近 10 条再试一次，仍失败就跳过，不打断主流程。
      try {
        wx.setStorageSync(HISTORY_KEY, list.slice(0, 10));
      } catch (e2) {
        // 忽略
      }
    }
    this.setData({ history: this.loadHistory() });
  },

  onToggleHistory() {
    this.setData({ historyOpen: !this.data.historyOpen });
  },

  onOpenHistory(e) {
    const idx = e.currentTarget.dataset.index;
    const h = this.data.history[idx];
    if (!h || !h.data) return;
    const data = h.data;
    // B 站直链带签名、有效期短：历史记录不直接用缓存结果，重新解析拿新直链。
    if (data.platform === 'bilibili' && data.sourceUrl) {
      this.setData({ input: data.sourceUrl });
      this.onParse();
      wx.pageScrollTo({ scrollTop: 0, duration: 300 });
      return;
    }
    const imgs = data.images || [];
    const originalCount = imgs.filter((i) => i.quality === 'original').length;
    this.setData({
      result: data,
      imgCountText: imgs.length
        ? '图片 ' + imgs.length + ' 张（原图 ' + originalCount + ' · 预览图 ' + (imgs.length - originalCount) + '）'
        : '图片 0 张',
      parseMsg: '',
      parseMsgOk: false,
      viaNote: '',
      partNames: partNamesOf(data),
      selectedPartIndex: data.part ? data.part.page - 1 : 0,
      videoMetaText: videoMetaTextOf(data),
    });
    wx.pageScrollTo({ scrollTop: 0, duration: 300 });
  },

  onDeleteHistory(e) {
    const idx = e.currentTarget.dataset.index;
    const next = this.loadHistory().filter((x, i) => i !== idx);
    try {
      wx.setStorageSync(HISTORY_KEY, next);
    } catch (err) {
      // 忽略
    }
    this.setData({ history: next });
  },
});
