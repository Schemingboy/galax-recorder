# 功能覆盖（v2.4.0）

沿用原功能编号，语义变化明确标出。验证摘要见 `VERIFY.md`；原始实验记录留在本地。

| ID | 能力 | 实现 | 验证 |
|---|---|---|---|
| F1 | 浏览器原生捕获当前房间标签页输出 | background + tabCapture | 隔离 Chrome 真扩展有声短录 |
| F2 | 单房间直接编码；本人模式在扩展内混音，不依赖页面 AudioContext | engine | 原生采集与合成源录制 |
| F3 | 标签页混合输出单路保存 | Chrome 音频输出 | 不再自行挂接/混合远端轨 |
| F4 | 默认静音录制、可选监听 | engine gain | 面板交互；最终实机状态见 VERIFY |
| F5 | 分片与账本事务提交、顺序校验 | store + engine | 乱序拒绝、并发 ab、注入回滚、写失败保前缀 |
| F6 | 自动下载、终态与字节核对（M4A 以成品大小为准） | background + exporter | 真扩展短录 complete 与磁盘文件大小一致；v2.4 隔离浏览器 M4A 下载核对 |
| F7 | 取消后重试、并发导出去重 | background + recorder | 真下载取消/重试/重复请求 |
| F8 | 每场手动启动、静音持续录制 | popup + engine | v1 自动待命已取消；静音测试仍 active |
| F9 | 录制/停止、监听、电平、写入详情、录音库 | popup + recorder | 实际渲染、窄屏与长文本测试；源码更新：250 ms 电平读取、连续过渡、悬停/键盘说明及减少动态效果回归 |
| F10 | 不向真实录音混入自检音 | 独立测试脚本 | 产品中的自检入口已移除 |
| F11 | 关闭面板、SW 回收后采集独立 | offscreen | 真扩展 61 分 9.18 秒，强制停止 SW 后持续提交 |
| F12 | 异常结束后导出已提交前缀 | store recoverAbandoned | renderer 突然卸载后恢复 9.96 秒有声音频 |
| F13 | 成品核验后二次确认清理（M4A 比对分块指纹，WebM 逐片） | verify-file + recorder + background | 真实文件选择、过期核验拒绝、文件移除后拒绝、正常清理通过；v2.4 改动一个字节即拒绝 |
| F14 | 兼容旧 OPFS 暂存导出 | exporter listLegacy/exportLegacy | 导出前后 SHA-256 一致，原暂存仍保留 |
| F15 | 本人麦克风可选混录、设备选择、双路电平 | microphone + engine + popup | 权限拒绝、资源释放、双频成品、房间静音仍保留本人；用户实际使用确认正常，范围见 VERIFY |
| F16 | 麦克风结束及混音暂停异常收尾 | engine | 已录内容保留，活动状态结束 |
| F17 | 明确选择并记住设备、录制面板显示实际输入 | microphone-settings + background + popup | 缺失设备拒绝、旧版默认重选、显式设备保留；见 VERIFY 的 v2.2 验证摘要 |
| F18 | 10 秒本地试录、释放后回听、自动增益开关与实际处理状态 | microphone-settings + microphone | 拒绝授权、自动结束、断开、页面关闭晚到流释放及正常解码；见 VERIFY 的 v2.2 验证摘要 |
| F19 | 正式录音与试录互斥，跨 SW 重启锁 | background storage.session + documentId | 重启/错误令牌/页面消失/录制中设置拒绝；控制层模拟测试，见 VERIFY |
| F20 | 可选持续无声自动停止并保存 | silence + engine + background + popup | 20 分钟边界、双路有声重置、失效不误停、最后片提交及下载失败保留 |
| F21 | 扩展管理页与工具栏图标 | manifest + icons | PNG 实际尺寸与声明一致 |
| F22 | 设置主次、明确关闭对象、核验前引导与键盘焦点恢复 | microphone-settings + recorder | 真实页面和模拟扩展状态回归；清理保护、焦点恢复及不抢焦点通过 |
| F23 | 录 AAC 分片 MP4，导出整理为带时长、可拖动的 M4A；不支持时退回 WebM | engine + mp4 + exporter | 单元测试；隔离浏览器真扩展录音、崩溃恢复导出、一小时规模导出；用户实录确认 |
| F24 | 文件名使用本机开始时间 | engine | 单元测试；真扩展导出文件名 |
| F25 | 下载结束后删除浏览器内临时成品 | exporter + offscreen + background | 真扩展下载完成后 OPFS 为空 |

## 边界

麦克风默认关闭，开启需用户授权；无按人分轨、无服务器录像、无云上传。捕获页离开会议后可能继续捕获同标签页其他声音；关闭标签页才停止来源。系统睡眠或浏览器崩溃期间不能补录。M4A 在 Windows、Mac 自带播放器均可播放和拖动；退回或旧版 WebM 的拖动兼容性不作承诺。
