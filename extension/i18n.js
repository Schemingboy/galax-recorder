// 界面中英切换：仅在浏览器语言为 en* 时翻译，默认与 Node 单测环境保持原中文。
export const isEn = () =>
  String(globalThis.chrome?.i18n?.getUILanguage?.() || '')
    .toLowerCase()
    .startsWith('en');

export const locale = () => (isEn() ? 'en-US' : 'zh-CN');

export const t = (zh, en) => (isEn() ? en : zh);

export function localizeDocument(root = document) {
  if (!isEn()) return;
  if (root === document) document.documentElement.lang = 'en';
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = el.dataset.i18n;
  for (const el of root.querySelectorAll('[data-i18n-aria]'))
    el.setAttribute('aria-label', el.dataset.i18nAria);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]'))
    el.setAttribute('placeholder', el.dataset.i18nPlaceholder);
}

const EXACT_EN = {
  '后台暂未响应，录音状态未确认':
    'Extension background is not responding; recording status is unconfirmed.',
  '录音后台没有响应；备份还在': 'Recording worker is not responding; your backup is still safe.',
  '录音进程中断；已提交的部分仍可导出':
    'Recording was interrupted; already captured audio can still be saved.',
  '录音进程中断，定时开始已取消': 'Recording process stopped; scheduled start was canceled.',
  '麦克风正在设置或试录，请结束后再开始录音':
    'Finish microphone setup or test recording before starting.',
  '已有录音正在进行，请先停止': 'A recording is already in progress. Stop it first.',
  已有录音正在进行: 'A recording is already in progress.',
  没有选中标签页: 'No active tab selected.',
  '浏览器设置页、扩展页和应用商店页不能录制，请在普通网页上启动':
    'Browser settings, extension, and store pages cannot be recorded. Open a regular web page.',
  '请先打开麦克风设置，选择耳机或明确选择系统默认':
    'Open microphone settings first to select a headset or system default.',
  请先打开麦克风设置并选择设备: 'Open microphone settings and choose a device first.',
  '麦克风未获授权，请打开麦克风设置允许访问':
    'Microphone permission denied. Allow access in microphone settings.',
  请先允许麦克风访问: 'Allow microphone access first.',
  定时开始时间无效: 'Invalid scheduled start time.',
  '定时开始最远 24 小时': 'Scheduled start can be up to 24 hours ahead.',
  定时开始已取消: 'Scheduled start canceled.',
  '网页已关闭，定时开始已取消': 'Tab closed; scheduled start was canceled.',
  '录音文件已移走或改名，备份还在': 'Recording file was moved or renamed; backup is still safe.',
  录音文件大小不一致: 'Saved file size does not match.',
  录音文件大小与备份不一致: 'Saved file size does not match the backup.',
  录音文件大小校验失败: 'Saved file size check failed.',
  '没找到当初保存的文件，备份继续留着': 'Original saved file not found; backup kept.',
  '保存被中断，备份还在，可以重新保存':
    'Saving was interrupted; backup is safe and can be saved again.',
  录音尚未结束: 'Recording has not finished yet.',
  录音尚未完成: 'Recording is not complete yet.',
  没有可保存的音频: 'No audio available to save.',
  没有录到可保存的音频: 'No audio was captured to save.',
  '录音文件生成失败，备份还在': 'Could not build the audio file; backup is still safe.',
  这条录音不能清理: 'This recording cannot be cleaned up.',
  '请重新选择录音文件核对，备份还在':
    'Select the saved file again to verify; backup is still safe.',
  '录音文件尚未确认存在，备份还在':
    'Could not confirm the saved file exists; backup is still safe.',
  这条录音不能删除: 'This recording cannot be deleted.',
  '这条录音正在使用，没有删除': 'This recording is in use and was not deleted.',
  只能清理已确认保存的录音: 'Only verified saved recordings can be cleaned up.',
  无声停止时长无效: 'Invalid silence auto-stop duration.',
  录制或预约中不能更改无声停止: 'Cannot change silence auto-stop while recording or scheduled.',
  '请先停止录音，再更改麦克风设置': 'Stop recording before changing microphone settings.',
  请先结束麦克风试录: 'Finish the microphone test recording first.',
  '请先停止录音，再设置或试录麦克风': 'Stop recording before setting up or testing the microphone.',
  另一个页面正在设置或试录麦克风: 'Another tab is setting up or testing the microphone.',
  请在麦克风设置页试录: 'Run the test recording from microphone settings.',
  '录音文件未保存完或已被移走，请重新保存': 'File is incomplete or moved. Save it again.',
  未知操作: 'Unknown action.',
  '磁盘暂时写不进去，录音没有停，恢复后自动补上':
    'Disk write paused; recording continues and will catch up automatically.',
  '磁盘长时间写不进去，已停止录制，备份还在':
    'Disk stayed unwritable; recording stopped and backup is kept.',
  '超过 30 秒没有收到新的录音数据': 'No new audio data received for over 30 seconds.',
  麦克风未提供有效音轨: 'Microphone provided no active audio track.',
  标签页未提供有效音轨: 'Tab provided no active audio track.',
  标签页音轨在启动时已结束: 'Tab audio ended while starting.',
  麦克风在启动时已断开: 'Microphone disconnected while starting.',
  当前浏览器不支持录音编码: 'This browser does not support audio recording encoding.',
  '浏览器未允许混音处理，请重新点击录制':
    'Audio mixing was blocked by the browser. Click Record again.',
  '麦克风已断开，已停止录制并保留已录内容':
    'Microphone disconnected. Recording stopped and captured audio is kept.',
  '混音处理已中断，已停止录制并保留已录内容':
    'Audio mixing interrupted. Recording stopped and captured audio is kept.',
  本机播放不可用: 'Local playback is unavailable.',
  当前没有录音: 'No active recording.',
  '监听不可用；录音仍继续': 'Local playback unavailable; recording continues.',
  '浏览器未允许声音监听；录音仍继续': 'Local playback blocked; recording continues.',
  '编码器没有正常结束，已按已写入的部分收尾':
    'Encoder did not close cleanly; finalized with captured audio.',
  录音数据库升级被其他页面阻挡: 'Database upgrade blocked by another tab.',
  录音写入事务已中止: 'Backup write transaction aborted.',
  找不到这条录音的备份: 'Backup for this recording was not found.',
  无效的录音编号: 'Invalid recording ID.',
  分片字节总数与记录不一致: 'Backup chunk total does not match record.',
  无效的旧版录音文件名: 'Invalid legacy recording filename.',
  旧版录音为空: 'Legacy recording is empty.',
  '所选文件大小不符，已保留备份': 'Selected file size does not match; backup kept.',
  '所选文件内容不符，已保留备份': 'Selected file content does not match; backup kept.',
  '备份不完整，已保留备份': 'Backup is incomplete; backup kept.',
  '备份大小不符，已保留备份': 'Backup size does not match; backup kept.',
  '录音还没存成文件，备份还在，可到录音库重新保存':
    'Recording was not saved to a file yet; backup is safe in the Library.',
  编码出错: 'encoder error',
  写不进磁盘: 'disk write failed',
  磁盘长时间写不进去: 'disk stayed unwritable',
  麦克风断开了: 'microphone disconnected',
  混音中断: 'audio mixing stopped',
  网页不再提供声音: 'tab audio ended',
  录音进程中断: 'recording process stopped',
  '录音中断了，已录的部分还能保存': 'Recording stopped early; captured audio can still be saved.',
  长时间没有收到录音数据: 'no audio data received for a while',
  写入备份失败: 'backup write failed',
  磁盘写入跟不上: 'disk write fell behind',
  混音处理中断: 'audio mixing stopped',
  启动失败: 'failed to start',
  '这场的备份已经清理，请打开文件夹播放':
    'The backup for this recording has been cleaned up. Open the folder to play the file.',
  浏览器被关闭或录音进程中断: 'Browser closed or recording process stopped',
  已录部分会自动保存: 'captured audio will be saved automatically',
  '浏览器被关闭或录音进程中断，没有录到音频':
    'Browser closed or recording process stopped; no audio was captured.',
  不能清理活动录音: 'Cannot clean up an active recording.',
  不支持的录音操作: 'Unsupported recording operation.',
  录音应只包含一条音轨: 'Recording should contain only one audio track.',
  录音缺少音轨描述: 'Recording is missing audio track metadata.',
  录音时间刻度无效: 'Invalid recording timescale.',
  '录音分片缺少 tfhd': 'Recording chunk is missing tfhd metadata.',
  录音分片样本表不完整: 'Incomplete sample table in recording chunk.',
  编码器重启前后的音频格式不同: 'Audio format changed across encoder restart.',
  录音缺少开头的音轨描述: 'Recording is missing initial audio track metadata.',
  录音索引过大: 'Recording index is too large.',
  样本位置无效: 'Invalid sample offset.',
  录音中没有完整的音频样本: 'No complete audio samples found.',
};

const STOP_REASON_EN = {
  编码出错: 'encoder error',
  写不进磁盘: 'disk write failed',
  磁盘长时间写不进去: 'disk stayed unwritable',
  麦克风断开了: 'microphone disconnected',
  混音中断: 'audio mixing stopped',
  网页不再提供声音: 'tab audio ended',
  录音进程中断: 'recording process stopped',
  来源已结束: 'tab audio ended',
  麦克风已断开: 'microphone disconnected',
  长时间没有收到录音数据: 'no audio data received for a while',
  写入备份失败: 'backup write failed',
  磁盘写入跟不上: 'disk write fell behind',
  混音处理中断: 'audio mixing stopped',
  启动失败: 'failed to start',
};

export function trMsg(message) {
  if (!isEn() || !message) return message;
  const text = String(message);
  if (EXACT_EN[text]) return EXACT_EN[text];
  let m;
  if ((m = text.match(/^(\d{2}:\d{2}) 录音停了：(.+?)，(之前录的都在|没有录到声音)$/))) {
    const why = STOP_REASON_EN[m[2]] || EXACT_EN[m[2]] || m[2];
    const kept = m[3] === '之前录的都在' ? 'captured audio is kept' : 'no audio was captured';
    return `${m[1]} Recording stopped: ${why}, ${kept}.`;
  }
  if ((m = text.match(/^备份缺少第 (\d+) 段，已停止保存$/)))
    return `Backup chunk #${m[1]} is missing; saving stopped.`;
  if ((m = text.match(/^有 (\d+) 段备份损坏，已跳过$/)))
    return `${m[1]} damaged backup chunk(s) skipped.`;
  if ((m = text.match(/^未能整理成标准 M4A，已按原始格式保存（(.+)）$/)))
    return `Could not finalize as standard M4A; saved in original format (${m[1]}).`;
  if ((m = text.match(/^编码失败：(.+)$/))) return `Encoding failed: ${EXACT_EN[m[1]] || m[1]}`;
  if ((m = text.match(/^写入失败：(.+)$/))) return `Write failed: ${m[1]}`;
  if ((m = text.match(/^录音中断：(.+)$/)))
    return `Recording interrupted: ${STOP_REASON_EN[m[1]] || EXACT_EN[m[1]] || m[1]}`;
  if ((m = text.match(/^定时开始失败：(.+)$/)))
    return `Scheduled start failed: ${EXACT_EN[m[1]] || m[1]}`;
  if ((m = text.match(/^麦克风没有打开，本场只录了网页声音（(.+)）$/)))
    return `Microphone unavailable; recorded tab audio only (${trMsg(m[1])}).`;
  if ((m = text.match(/^麦克风没有接入（(.+)），本场只录了网页声音$/)))
    return `Microphone did not connect (${trMsg(m[1])}); recorded tab audio only.`;
  if ((m = text.match(/^麦克风启动失败：(.+)$/)))
    return `Microphone failed to start: ${trMsg(m[1])}`;
  if ((m = text.match(/^(.+)启动超时，请重试$/)))
    return `${m[1] === '麦克风' ? 'Microphone' : m[1]} timed out while starting. Try again.`;
  if ((m = text.match(/^(.+)已取消$/)))
    return `${m[1] === '麦克风' ? 'Microphone' : m[1]} canceled.`;
  if (text.includes('；'))
    return text
      .split('；')
      .map((part) => trMsg(part))
      .join('; ');
  return text;
}
