# Super 下载 · 微信小程序版

小红书 + 抖音笔记解析工具的小程序版。粘贴链接或 App 分享文案，解析标题、作者、文案、图片、视频，图片 / 视频一键存进手机相册。

为什么做小程序版：独立站（Vercel）解析跑在机房 IP 上，抖音 / 小红书经常只回空壳页；小程序的请求从用户手机自己的网络直接发出去，是手机 IP，被拦概率小很多。而且小程序有直接存相册的接口，图片、视频点一下就进相册，不用走浏览器下载那套。

## 目录结构

```
super-download-miniprogram/
├── app.json                 小程序配置（首页 pages/index/index）
├── app.js                   全局数据（版本号、Vercel 兜底地址）
├── app.wxss                 全局样式
├── project.config.json      项目配置（appid 先用 touristappid 占位）
├── sitemap.json             不允许被微信搜索收录
├── pages/index/             首页：index.wxml / index.wxss / index.js / index.json
├── utils/parse.js           解析核心（小红书 / 抖音图文 / 动图 / 视频 / 高清原图探测）
├── utils/copytxt.js         文案存 .txt（拼内容、写本地文件、打开文档）
├── test/test-parse.js       Node 单测（mock wx，跑合成数据用例）
└── README.md                本文件
```

解析能力与独立站 v1.1.0 一致：小红书读 `__INITIAL_STATE__` 的 `noteDetailMap`；抖音短链跟随跳转后读页面数据，`play_addr` 里 `playwm` 转 `play` 得无水印原地址；抖音图文走 share/note 通道（读 `_ROUTER_DATA`，按 `aweme_id` 匹配）；抖音动图每张图的 `video.play_addr` 提取成无水印 mp4（界面标“动图”）；小红书 Live 照片每张同时解析 `liveVideoUrl`（界面标“Live”）；图片逐张去 `ci.xiaohongshu.com` / `sns-img-bd` / `sns-img-al` 探测高清原图，实测像素与声明尺寸完全一致才算原图，否则标“预览图（1080）”。失败时如实返回原因，不编造内容。

解析链路：先手机直连（`wx.request` 从手机网络发出），直连失败再调 Vercel 的 `https://super-download-three.vercel.app/api/parse` 做服务器兜底；界面会说明本次是哪条链路的结果。

## 1. 注册小程序账号

1. 打开 [微信公众平台](https://mp.weixin.qq.com) → 注册 → 小程序，按提示填邮箱、密码、激活。
2. 主体信息登记：个人用身份证，企业用营业执照，按页面要求提交。
3. 填写小程序信息：名称建议 `Super 下载`，简介写“小红书 / 抖音笔记解析，单条个人保存使用”，服务类目选**工具**。
4. 注册好后，登录小程序后台 → 开发 → 开发设置 → 记下 **AppID**。
5. 把本项目 `project.config.json` 里的 `"appid": "touristappid"` 换成你的真实 AppID。

## 2. 配服务器域名白名单

小程序后台 → 开发 → 开发设置 → 服务器域名。`request` 合法域名和 `downloadFile` 合法域名是**两份分开的配置，都要加**。每月可修改 5 次，改之前核对好再提交。

### request 合法域名（解析请求、服务器兜底用）

```
https://v.douyin.com
https://www.douyin.com
https://iesdouyin.com
https://www.iesdouyin.com
https://xhslink.com
https://xhslink.cn
https://www.xiaohongshu.com
https://www.rednote.com
https://ci.xiaohongshu.com
https://sns-img-bd.xhscdn.com
https://sns-img-al.xhscdn.com
https://sns-webpic.xhscdn.com
https://sns-webpic-qc.xhscdn.com
https://sns-video.xhscdn.com
https://sns-video-v28.xhscdn.com
https://aweme.snssdk.com
https://snssdk.com
https://douyinvod.com
https://zjcdn.com
https://douyinpic.com
https://douyincdn.com
https://pstatp.com
https://bytecdn.cn
https://super-download-three.vercel.app
```

### downloadFile 合法域名（图片 / 视频 / 音频下载用）

```
https://ci.xiaohongshu.com
https://sns-img-bd.xhscdn.com
https://sns-img-al.xhscdn.com
https://sns-webpic.xhscdn.com
https://sns-webpic-qc.xhscdn.com
https://sns-video.xhscdn.com
https://sns-video-v28.xhscdn.com
https://sns-web-i10.rednotecdn.com
https://aweme.snssdk.com
https://douyinvod.com
https://zjcdn.com
https://douyinpic.com
https://douyincdn.com
https://pstatp.com
https://bytecdn.cn
```

注意两点：

- 微信不允许通配符域名，`sns-video-v*.xhscdn.com` 这类要按实际出现的子域名一个一个加。清单里已列出 `v28`；如果以后某个 Live 视频或动图用了新的子域名，按报错里出现的域名补加即可。
- 页面里的 `<image>`、`<video>` 组件直接显示图片和视频，不走 `wx.request`，不用配白名单。

## 3. 导入微信开发者工具

1. 下载安装[微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)。
2. 打开开发者工具 → 导入项目 → 项目目录选本文件夹 → AppID 填你的真实 AppID（或先用测试号）→ 导入。
3. 点“编译”，在模拟器里先看首页能不能正常显示。
4. 点“预览”，用微信扫码，在真机上测试（见下一节）。开发阶段也可以直接用“真机调试”。

## 4. 真机测试方法

在真机（自己的手机、自己的网络）上按下面清单测，模拟器和沙箱都代替不了这一步。

回归链接（真实链接）：

1. 抖音图文：`https://v.douyin.com/P8U6fPHgRn8/`（作者呆呆颠，1 张图 1760×3011）
2. 抖音图文：`https://v.douyin.com/oW_HDMIMSPU/`（Small牛的图文作品）

检查清单：

- [ ] 两条链接都能解析出标题、作者、文案和图片；第 1 条应为 1 张图，标记为原图或预览图（以实测像素为准）。
- [ ] 点单张“保存”，相册里出现这张图；提示里写明了文件名和大小。
- [ ] 有视频的帖子点“下载视频”，视频存进相册。
- [ ] 点“全部下载”，提示条逐张走进度，最后提示完成；失败的张数如实报出来。
- [ ] 点“复制文案”，粘贴到别处能看到标题 + 正文 + 标签。
- [ ] 点“保存文案 .txt”，文档打开，里面是标题 + 正文 + 标签 + 原链接；再从打开的文档里用系统分享菜单另存或分享（见第 6 节的限制说明）。
- [ ] 解析历史默认是收起的，展开后能看到记录，点记录能回到那次结果。
- [ ] 故意用一条已失效的链接，确认报错是诚实的失败原因，没有编出假内容。
- [ ] 如果某次显示“手机直连没读到，已改用服务器解析”，说明直连那次被拦了、兜底接手了，这是正常现象。

## 5. 提审注意事项

- 服务类目选**工具**，不要选与实际功能无关的类目。
- 不要在名称、简介、页面文案里出现“批量去水印”“去重”“聚合解析”“一键搬运”这类表述。首页已写明“仅供个人保存使用，请尊重原创，不要商用和批量搬运”，不要删掉这句。
- 功能边界就是单条、个人、非商用：一次只解析一条链接，不做批量入口，不做去重。
- 提交审核时如实写测试说明，附上面第 4 节的两条回归链接，说明是单条个人保存用途。
- 审核一般 1-7 个工作日；如果被拒，按反馈意见改了再提，不要反复提交同一版。

## 6. 已知限制（先说清楚，不夸大保证）

- **平台规则会变**：小红书、抖音的页面结构和拦截策略会调整，解析可能突然失效，需要有人跟进修。解析失败是常态，工具里已留了失败提示和重试入口。
- **手机 IP 也偶尔会被拦**：小程序请求从手机网络发出，被拦概率比机房 IP 小很多，但不是零。直连失败时会再走 Vercel 服务器兜底；两条都失败就如实报错，换个网络或过一会儿再试。
- **小程序审核有被拒风险**：去水印、解析下载是敏感类目，工具本身不违法，但已有法院判例认定突破平台下载限制的去水印工具构成不正当竞争、判赔。微信对工具类小程序审核偏严，有被拒或之后被下架的可能。第 5 节的做法能降低风险，不能保证一定过审。
- **文案 .txt 不能直接下载到系统“文件”App**：小程序没有网页那样的下载能力。“保存文案 .txt”是先把标题 + 正文 + 标签 + 原链接写成一个 .txt，存到小程序本地用户目录（文件名用标题前 30 字，非法字符去掉，空标题时叫“文案.txt”），再用 `wx.openDocument` 打开；打开后请在系统分享菜单里自行保存 / 分享。另外 `wx.openDocument` 对 txt 的支持以真机实测为准，如果真机上打不开，会有明确的失败提示（不是静默失败），备选方案是改走分享文件。
- **音频进不了相册**：相册只能存图片和视频。音频用“下载音频”会存到小程序本地文件，并在提示里如实说明去向。
- **没有打包 ZIP**：小程序里无法生成 ZIP，全部下载是逐张存进相册；动图 / Live 视频请点单张按钮保存。
- **User-Agent 可能被微信改写**：代码里按手机 UA 发请求，但微信可能改写请求头，以真机实际发出的为准；决定解析成败的关键是请求从手机网络发出，而不是 UA 字符串本身。

## 7. 本地自查（开发者用）

```bash
# 全部 JS 语法检查
node --check app.js
node --check utils/parse.js
node --check utils/copytxt.js
node --check pages/index/index.js
node --check test/test-parse.js

# 全部 JSON 校验
node -e "for (const f of ['app.json','project.config.json','sitemap.json','pages/index/index.json']) JSON.parse(require('fs').readFileSync(f,'utf8')); console.log('JSON OK')"

# 单测（mock wx，合成数据用例 + 一次真实 Vercel 兜底调用，只记录结果）
node test/test-parse.js
```
