// 录音库里直接听：从浏览器备份拼出这一场。放在单独线程里，几小时的录音也不拖慢正在录的那场。
import { getSession } from './store.js';
import { recordedBlob, fragmentedMp4 } from './exporter.js';
import { finalizeFragmented } from './mp4.js';
addEventListener('message', async ({ data: id }) => {
  try {
    const session = await getSession(id);
    if (!session?.bytes) throw new Error('这场的备份已经清理，请打开文件夹播放');
    let blob = await recordedBlob(session);
    if (fragmentedMp4(session))
      try {
        // 整理后才有总时长，进度条才能拖。整理不成就直接放原始数据。
        const parts = [];
        await finalizeFragmented(blob, (part) => parts.push(part), session.segments);
        blob = new Blob(parts, { type: 'audio/mp4' });
      } catch {}
    postMessage({ id, blob });
  } catch (error) {
    postMessage({ id, error: error.message });
  }
});
