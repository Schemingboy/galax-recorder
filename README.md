# 拾音 · Shiyin

录下网页正在播放的声音，存成你自己电脑上的 M4A。网课、线上会议、读书会、直播都能录；中途误关网页，已经写进本机的部分会自动保存成文件。

**[在 Edge 商店安装](https://microsoftedge.microsoft.com/addons/detail/haelkocjkbkemjaaibceidkmmiackfcp)** · [Chrome 从 Crx搜搜安装](https://www.crxsoso.com/addon/detail/haelkocjkbkemjaaibceidkmmiackfcp) · [下载安装包](https://github.com/Schemingboy/galax-recorder/releases) · [介绍页](https://schemingboy.github.io/galax-recorder/)

*Shiyin is a free, open-source tab audio recorder with an English interface: [get it for Edge](https://microsoftedge.microsoft.com/addons/detail/haelkocjkbkemjaaibceidkmmiackfcp).*

| 你关心的 | 答案 | 依据 |
| --- | --- | --- |
| 它做什么 | 点一下录下当前标签页的声音，可选混入麦克风；停止后得到进度条能拖的 M4A，约 60 MB/小时 | [功能清单](docs/FEATURES.md) |
| 会不会丢 | 每 5 秒写进本机数据库一次；误关、崩溃后重开浏览器，已写入的部分自动保存成文件 | [架构说明](docs/ARCHITECTURE.md) |
| 会不会传走 | 不会。没有 host 权限、不往网页注入脚本，代码里没有任何网络上传 | [隐私政策](docs/PRIVACY.md) · [`manifest.json`](extension/manifest.json) |
| 靠不靠谱 | 已上架 Edge 商店；每次提交在 CI 跑格式检查和 `npm test`；每一版修了什么都写在更新记录里 | [检查流程](.github/workflows/check.yml) · [`tests/`](tests) · [更新记录](CHANGELOG.md) |

<p align="center">
  <img src="docs/screenshots/recording.png" width="340" alt="录制时的面板：上半截是海上的月光，下面是时长和网页、麦克风两路音量" />
  <img src="docs/screenshots/schedule.png" width="340" alt="用时分滚轮预约 22:00 开始录制" />
</p>

<details>
<summary>查看录音库和麦克风设置</summary>

<p align="center">
  <img src="docs/screenshots/library.png" width="600" alt="录音库：每场一行，左边是这一场的月光，点月亮播放" />
</p>
<p align="center">
  <img src="docs/screenshots/settings.png" width="600" alt="麦克风设置，可选择输入设备、自动调节音量和试录 10 秒" />
</p>

</details>

适用于 Chrome、Edge 等 Chromium 内核浏览器（116 及以上），Windows / macOS 通用，零运行时依赖。

## 为什么做它

很多网页版会议、网课、直播动辄 4–5 小时，开录屏软件既吃资源又容易录进杂音，而浏览器里常见的临时录音工具往往把数据全攒在内存里——一旦误关标签页、浏览器崩溃或下载取消，整场录音直接清零；录出来的 WebM 在系统自带播放器里甚至拖不动进度条。

「拾音」只解决这一件事：**把单场长达数小时的网页音频稳稳当当地存到本机硬盘里。**

## 功能

- **任意普通网页一键录**：视频站、网页版会议、网课、直播都能录；浏览器内部页、扩展页、应用商店页自动排除。
- **边听边录**：「本机播放」默认打开，录音时网页照常出声；不想听可以随时关掉，下次记住。
- **可选混录麦克风**：默认关闭。首次开启先在设置页选定具体耳机/麦克风并试录 10 秒，之后每场把网页和你的声音混进同一个文件；监听只播放网页声，不把自己声音回放进耳机。
- **定时开始**：点开后拨动时、分两个滚筒（也可直接键入数字）选好 24 小时内的时间，点「预约 hh:mm」即可。等待期间保持唤醒、不产生空白录音，到点自动开始写入；到点时若麦克风不可用，自动降级为只录网页并留下说明。
- **无声停止**：打开后用滚筒选 5～30 分钟。本场第一次听到声音后才开始计时，网页与麦克风两路都持续安静满所选时长即自动停止并保存，避免会后忘停。
- **小故障不停录**：磁盘一时写不进去、编码器出错都会自己接着录；真停了会弹系统通知，点一下就能继续。保存失败也会自动再试。
- **断电/误关可找回**：录音中误关浏览器、崩溃或录音进程被回收，重开浏览器后会自动把已存好的部分保存到下载文件夹；网页卡死崩溃时刷新该标签页，录音会继续写进同一个文件。

## 安装与更新

### Edge：从商店安装（推荐）

打开 [Edge 商店的「拾音」页面](https://microsoftedge.microsoft.com/addons/detail/haelkocjkbkemjaaibceidkmmiackfcp)，点「获取」，以后由浏览器自动更新。

以前用安装包装过的，换成商店版之前先把录音都保存成文件：两个版本的录音库不相通，卸载旧版会一并删掉它的本地备份。

### Chrome：从 Crx搜搜安装

拾音没有上架 Chrome 商店。打开 [Crx搜搜的「拾音」页面](https://www.crxsoso.com/addon/detail/haelkocjkbkemjaaibceidkmmiackfcp)，点「安装到浏览器」，再按页面上的「如何安装扩展」操作。Crx搜搜是第三方网站，提供的是 Edge 商店的同一个包，不由本项目维护；装不上就用下面的安装包。

### 其他浏览器，或手动安装：用安装包

1. 到 [Releases](https://github.com/Schemingboy/galax-recorder/releases) 下载最新安装包并解压到固定目录（或直接加载本仓库的 `extension/` 目录）。
2. 打开浏览器扩展管理页 → 开启「开发者模式」→「加载已解压的扩展程序」→ 选中包含 `manifest.json` 的目录。

**安装包的更新注意**：先停止录音，把新版文件覆盖到原目录，再到扩展管理页点刷新。不要换目录重新加载，否则扩展身份变更，新扩展看不到旧备份。

## 录好的文件

停止后自动保存到浏览器默认下载目录下的 `拾音/` 子文件夹（2.6.3 及更早安装的沿用 `dukang/`），命名格式为 `站点名-年-月-日-时分-编号.m4a`（如 `bilibili-2026-12-08-2015-c3d4.m4a`；原孤星城/杜康坊房间沿用 `杜康坊-` 前缀）。

- **格式**：AAC 编码的 M4A（128 kbps，约 60 MB/小时），Windows 与 macOS 双击即播、进度条可拖动，可直接上传给任意转写工具。
- **回退**：极老的浏览器不支持 AAC 录音时自动退回 WebM/Opus（192 kbps）；需要 MP3 可用 [VLC](https://www.videolan.org/vlc/) 或 `ffmpeg -i 录音.m4a 录音.mp3` 转换。

## 工程设计与取舍

```text
用户点击 → Service Worker 取得一次性 tabCapture streamId
                    ↓
offscreen 文档：捕获流 (+ 可选 AudioContext 混入麦克风) → MediaRecorder (5s/片)
                    ↓
IndexedDB：单事务原子提交（音频分片 Blob + 序号 + 累计字节，durability: strict）
                    ↓ 停止且队列排空
mp4.js 无损重排 fMP4 → 标准 M4A（直接引用备份，不另占一份空间）+ 4 MiB 分块 SHA-256 指纹
                    ↓
Service Worker：chrome.downloads 下载 → 核对终态与字节
```

几个刻意的工程边界：

- **零网页注入、零主机权限**：不使用 content scripts 或页面 AudioContext 钩子，只靠用户点击触发的 `activeTab` + `tabCapture`，不会破坏页面自身音频逻辑，也不静默自动开录。
- **录制与交付解耦，绝不二次转码**：录制期按 5 秒写入 AAC 分片 MP4（fMP4），随时断电都能按已提交前缀恢复；停止后由自研纯 JS 封装器 `extension/mp4.js` 仅重排 `ftyp + mdat + moov`（8 MB 滑动窗口扫描），补齐总时长与索引，音质零损。保存时只重排封装、不碰音频数据，所以不损音质。
- **先核验、后清理**：Downloads API 的 `exists` 是异步缓存，不足以作为删除依据。备份在存好后留 7 天，期满时连续核对 45 秒，录音文件一直在原处才自动清理；移走或改名的一直留着。想提前「清理备份」，必须先选中硬盘上的录音文件做逐块 SHA-256 校验，通过后再二次确认。
- **为什么不内置转文字**：转文字要么把本地录音上传第三方并管 Key 与计费，要么拉取数百 MB 本地模型拖慢浏览器，都违背“安静可靠的本地录音机”定位。输出标准 M4A 后，用户可自由交给顺手的转写工具。

### 已知边界

- 录的是目标标签页的全部输出（含页面提示音）；网页里的关麦按钮与扩展的麦克风开关互相独立。
- 恢复范围是崩溃/断电前**已成功提交到本地数据库的分片**，不承诺极端断电零丢失。
- 录制与等待预约期间会请求系统防闲置睡眠（`chrome.power`），但无法阻止手动睡眠、休眠、关机或合盖触发的系统睡眠。
- 卸载扩展或清除浏览器站点数据会一并删除本地备份；录别人声音前请先征得同意。

## 本地开发与验证

源码位于 `extension/`，无打包构建步骤，改完刷新扩展即可生效。运行公共测试需要 Node.js 22+：

```powershell
npm test
npm run format:check
.\scripts\verify-structure.ps1
```

更多文档：[使用说明](extension/INSTALL.md) · [架构说明](docs/ARCHITECTURE.md) · [功能清单](docs/FEATURES.md) · [开发与维护（含一键打包）](docs/MAINTAINING.md) · [更新记录](CHANGELOG.md)

`main` 分支可能领先于最新打包版本，普通用户请以 [Releases](https://github.com/Schemingboy/galax-recorder/releases) 为准。  
采用 [MIT 许可证](LICENSE)。
