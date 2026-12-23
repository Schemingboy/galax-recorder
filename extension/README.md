# 拾音 v2.6.2

本目录可直接「加载已解压的扩展程序」。用法见 `INSTALL.md`。

| 文件 | 作用 |
|---|---|
| `background.js` | 用户授权、采集协调、下载终态、重启对账 |
| `offscreen.js` / `offscreen.html` | 不依赖面板的录音上下文 |
| `engine.js` | MediaRecorder、真实电平、监听、串行写队列与补写、编码器重启、故障收尾 |
| `store.js` | IndexedDB 分片与序号的原子事务、恢复 |
| `exporter.js` | 用备份直接组成录音文件、记录成品分块指纹，下载结束后释放 URL |
| `mp4.js` | 将分片 MP4 无损重排为带总时长与索引的 M4A（不重编码） |
| `popup.*` | 录制/预约/停止、麦克风与本机播放开关、定时开始与无声停止滚筒、去录音库与设置 |
| `wheel.js` | 首尾循环的滚筒选择器（滚轮、拖动、点击、键盘与键入） |
| `recorder.*` / `verify-file.js` | 录音库、每场月光、搜索、播放、重试、打开文件夹、成品核验后的备份清理 |
| `play-worker.js` | 在单独线程里从备份拼出可播放的录音 |
| `microphone*` | 明确选择设备、10 秒本地试录、增益开关、实际处理状态与本人混录 |
| `light.js` | 每 4 秒记一个响度，换算成月光的宽窄、长短与天色（纯计算） |
| `moon.js` / `moon-worker.js` | 录制时的月光画面，在单独线程绘制，失败时退回声柱 |
| `ui.js` | 共用声柱、状态文案、格式与请求封装 |
| `sites.js` | 普通网页可录范围判断与文件名前缀提取 |
| `silence.js` | 可选无声计时，检测失效时重置 |
| `icons/` | 扩展管理页及工具栏图标 |

权限：`activeTab / tabCapture / storage / downloads / offscreen / unlimitedStorage / power / scripting / tabs / notifications`。
无站点 host 权限、无 content scripts；`scripting` 仅用于注销 v1 遗留动态注入。

每 5 秒请求一片 AAC 分片 MP4，目标 128 kbps（不支持时退回 WebM/Opus 192 kbps）；实际分片时间受浏览器调度影响，文件大小取决于输入。录制时请求防闲置睡眠，不能阻止主动睡眠、休眠和关机。合盖取决于系统设置；进入睡眠后无法继续录制，具体机型尚未实测。

下载完成后备份留 7 天，期满且录音文件仍在原处才自动清理；没存成的、文件移走的一直留着。提前清理须由用户选择成品、内容核验通过并再次点击。
