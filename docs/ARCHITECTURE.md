# v2.6 原生录音架构

v2 采用每场点击启动的浏览器原生采集；v1 的页面钩子方案已退役。历史实现与内部调研不随仓库发布。

## 从需求到结构

需要保存的是用户正在听到的标签页声音。网站的 AudioContext、隐藏节点和音轨连接方式只是实现细节，不应由录音器猜测和修补。因此让 Chrome 捕获标签页最终输出，让独立 offscreen 上下文负责编码，让事务数据库负责提交。

```text
用户点击 → SW 获取一次性 tabCapture stream ID
                     ↓
offscreen: 捕获流 → MediaRecorder → 串行分片队列
              └→ AudioContext → RMS 电平 / 可选监听
                     ↓
IndexedDB: 同一事务写 Blob + nextSeq + bytes
                     ↓ 停止且最后一片提交完成
分片 MP4 整理为 M4A（新索引 + 直接引用备份里的音频，不另存一份；WebM 原样拼接）→ Blob URL → SW downloads
                     ↓
下载 complete + 字节吻合 → 已保存（数据库备份满 7 天且文件仍在原处后自动清理）
```

## 录音格式与导出

录制阶段需要随时可恢复，交付阶段需要普通播放器能打开、能拖动，两者分开处理。MediaRecorder 优先 `audio/mp4;codecs=mp4a.40.2`（128 kbps），每 5 秒产出 `moof`/`mdat` 分片，与 WebM 一样可在任意已提交位置截断恢复。导出时 `store.getChunks` 在单个只读事务取出整场分片，`mp4.js` 按 8 MB 滑动窗口读取 `moov` 音轨描述与各 `moof` 样本表，按原顺序组成 `ftyp + mdat + moov`（含 `stts`/`stsc`/`stsz`/`co64`），补齐总时长，不重新编码。中间损坏分片（字段残缺、负偏移、0 字节或越界样本）只跳过该段并留备注，不截断后续音频；末尾残片按连续完整样本截断。若 M4A 整理整体失败，自动按原始分片格式保底导出并提示。不支持 AAC 的浏览器退回 WebM/Opus，原样拼接。

整理后的成品与分片字节不再一一对应，导出时按 4 MiB 记录成品 SHA-256 分块指纹，下载核对与清理核验都以成品大小和指纹为准；WebM、原样保底导出与旧录音沿用逐片核验。

## 可选本人声音

v2.1 增加本人混录，v2.2 将授权与设备选择分开：授权只列出设备，用户明确选择后保存并开启。旧版具体设备选择保留，隐含的默认设备需重选。offscreen 在录制前核对权限，按指定 `deviceId` `exact` 获取；两路各经 0.5 gain 混合到 `MediaStreamDestination`，由 MediaRecorder 编码。网页与本人各有独立 RMS，监听仅接网页源。

采集默认请求 `echoCancellation`/`noiseSuppression`，`autoGainControl` 可保存开关，默认沿用开启。每条录音存实际 track label 与 `getSettings`，面板显示实际设备；不把请求参数当成已生效证明。

设置页 10 秒试录使用相同采集约束，MediaRecorder 仅写页面内存，释放麦克风后才提供回放；重试、换设置、关闭页面释放 Blob URL。试录/授权/保存验证先向 SW 领取独占令牌，`chrome.storage.session` 保留跨 SW 重启的锁；`getContexts` 按 `documentId` 检查所属页面，页面消失后清除遗留锁。正式录音和设置操作共用串行控制队列，互斥启动。采集等待最多 12 秒，关闭页面会取消等待并停止晚到的流。

不开启本人声音时仍直接编码捕获流。开启后若麦克风拒绝、设备不可用或标签采集失败，启动整体失败并释放资源；录音中麦克风结束或混音 context 停止运行则收尾保存。网页关麦按钮与本机录音互相独立，设备/开关只能在停录后改。

## 可选无声自动停录与定时开始

`silence.js` 独立管理观察时间，后台持久化用户选择，offscreen 引擎执行；面板滚筒只在开始前修改。默认关闭，支持 5～30 分钟、5 分钟一档；本场听到第一次声音后才计时。

定时开始：引擎 `start` 收到将来的 `startAt` 时走 `arm`——先消费一次性采集 ID 接上标签页，再试开并释放麦克风，等待期间不建会话、按「本机播放」把声音放出，每 500 ms 检查是否到点，后台同时在 `chrome.storage.session` 记下预约元数据以便进程意外重启时恢复标签页静音并提示。到点 `fire` 调 `begin`，沿用已接上的音频建立会话并开始编码；到点后打开麦克风或启动混音失败时降级为只录网页并留说明；过渡期内取消通过 `AbortController` 立即中止等待并释放资源。停止＝`cancel`，返回恢复静音所需信息，由后台恢复标签页。

每次电平采样分别检查原始网页与已开启麦克风，任一路达到 -60 dBFS 就重置；不用混合后的抵消结果判断。单调时钟记录连续有效采样，电平未知、muted、处理暂停或采样间隔超过 2 秒都清零。超时原因是 `silence-timeout`，与手动停止一样走正常 `ready` 收尾；仍等待最后分片，下载失败保留原有重试路径。没有裁掉静音、识别发言人或判断会议是否结束。

月光画面用的响度由 `light.js` 在 offscreen 内记录：每 4 秒一个字节，五小时约 4500 个，不含声音内容。每写一片分片，就把到此刻为止的光压成 360 个字节随账本存下（`session.light`，480 个字符，不随时长变大），浏览器突然被关也留得住；停止后的面板和录音库用它画每场的月光。录音库播放由 `play-worker.js` 在单独线程里从备份拼出，不占录音的主线程。面板用 `light` 消息增量读取。记录出错会被单独拦下，不影响录音。

## 状态与故障

录音状态：`recording → ready / interrupted / failed`。实际引擎另有 `starting / stopping` 控制阶段。
导出状态独立：`none → preparing → downloading → complete / interrupted`，失败可以重试，不把导出失败改成音频不存在。

- 数据库使用严格持久化提示，分片序号从 0 连续推进，监听 `onversionchange` 与 `onclose` 以便连接异常关闭后自动重开。拒绝重复、乱序、结束后的写入；事务失败同时回滚分片和账本。
- 5 秒是请求分片的间隔，不是丢失上限。最后一次 `dataavailable` 已入队后才收到 `onstop`，收尾等待整个队列；若编码器卡死不触发 `onstop`，10 秒后超时收尾并忽略迟到分片，避免控制队列死锁。
- 写入失败不停录（v2.5.1）：分片按序留在内存，退避重试（最长 10 秒一次），重试前先查账本，避免已落盘但没收到回执时重复写；排队超过 256 MiB 才停止采集。停止时仍写不进去，会话保持 `stopping` 继续补写。若收尾写状态也因磁盘满失败，后台在 `stopped` 通知或 `library` 的 10 秒陈旧检测中对照引擎实际状态将残留「录制中」收敛为中断并触发保存。
- 默认静音不触发停录；用户显式启用无声停止后按上述策略正常结束。编码 30 秒没有分片会请求一次 flush，40 秒仍没有或编码器报错时重启编码器（v2.5.1）：在 `onstop` 之后重启以保住最后一片，新段起始字节记入 `segments`，整理时分段扫描再接成一个文件；连续 5 次没有数据才异常收尾。WebM 不能这样接，仍按中断收尾。分片延迟计数不等同于已证明丢音。
- offscreen 重新创建时将遗留活动会话标为 `interrupted`（0 字节标为 `failed`，保留原有说明）并清扫旧进程残留的 OPFS `export-*` 临时文件；初始化失败不永久缓存，下次请求可重试。恢复不自动再次录音，浏览器要求新的用户启动。
- 恢复后自动导出已提交部分（v2.5.0）：浏览器重启的 `onStartup` 与 offscreen 就绪通知都会进入 `library`，用 IndexedDB 事务写入 `recoveryHandledAt` 认领，只有认领者调用 `beginExport`，避免重复下载。只导出有字节且从未导出的会话；导出失败保留分片，状态可重试。停止操作在完成停录、恢复静音和更新徽标后即返回，不阻塞等待耗时较长的导出。
- 暂存始终独立于下载。大文件整理期间 offscreen 每 10 秒发送 `export-alive` 心跳保活 SW；`reconcile` 对账前向 offscreen 询问活跃导出列表，避免 SW 重启误中断。下载刚完成且字节齐全但 `exists` 短暂滞后时延迟 800 ms 复查一次再判终态；同会话的导出、`settle`、`reconcile`、`show` 与清理统一由 `locked(id)` 串行化，重复导出共享任务并同步更新释放令牌。

## 清理与权限

Downloads API 的 `exists` 是异步缓存，不能当成同步文件系统检查。因此清理必须由录音库让用户选中成品，按 SHA-256 对比文件与数据库（M4A 比对导出时记录的分块指纹，WebM 与原样导出逐片比对），匹配后给出 60 秒内有效的本扩展核验结果，再显式确认。自动清理（v2.5.1）只处理 `exportedAt` 满 7 天的会话：`search` 触发的文件检查约 10 秒才真做一次，实测只问两次会读到旧的 `true`，所以 45 秒内每 3 秒问一次，有一次不在就写 `keepNote` 并留着。后台再次核对会话与下载状态：查得到记录且未完成/已移除时拦下；若下载历史已被用户清空导致查不到记录，则以刚通过的 SHA-256 核验与会话原 `complete` 状态为准放行。任何失败保留备份。

只接受同扩展来源的控制消息，无网页消息桥、无 host 权限。`scripting` 仅用于升级时注销旧动态脚本。`notifications`（v2.5.1）只在录音意外停止或多次保存不成时使用。
原生捕获会抑制本地播放，v2.5 起「本机播放」默认打开（用户关闭后记住），监听只影响 gain，不影响编码输入（单网页直接流，混录使用独立混音输出，总电平直接接两路增益节点不再回环）。初始标签页静音在捕获成功后解除，结束后恢复；恢复前核对标签页仍是启动时的同一来源（origin，v2.5 起记录在会话 `sourceOrigin`；旧会话沿用房间域名核对）。

v2.5 起 `sites.js` 的 `isCapturableUrl` 放行 `http`/`https`/`file` 普通网页，排除浏览器内部协议、扩展页与应用商店；不需要主机权限，采集仍靠用户点击扩展按钮获得的 `activeTab`。`siteLabel` 生成文件名前缀：杜康坊房间为「杜康坊」，本地文件为「本地文件」，其他网站取去掉 `.com`/`.cn`/`.co.uk` 等后缀后的主体名（IP 与单段主机名原样保留）。`tabCapture` 绑定标签页而非文档，页面崩溃时音轨不结束、输出静音，同一标签页刷新后继续写入同一会话。

## 一手依据

- Chrome tabCapture：用户调用、默认抑制本地播放、Chrome 116 后跨 SW/offscreen stream ID：<https://developer.chrome.com/docs/extensions/reference/api/tabCapture>
- Chrome 官方录制流程：<https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture>
- Downloads 的终态与 exists 缓存：<https://developer.chrome.com/docs/extensions/reference/api/downloads>
- IndexedDB 事务与 durability：<https://w3c.github.io/IndexedDB/>

查证日期 2026-12-02。官方能力不自动证明所有 Chromium 衍生浏览器兼容；公共测试与维护说明见 [开发与维护](MAINTAINING.md)。
