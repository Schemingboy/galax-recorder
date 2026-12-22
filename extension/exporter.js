import { getSession, getChunks, ACTIVE_STATES } from './store.js';
import { finalizeFragmented } from './mp4.js';
import { blockDigests } from './verify-file.js';
const urls = new Map();
const EXPORT_NAMES = (id) => ['export-' + id + '.m4a', 'export-' + id + '.webm'];
export const fragmentedMp4 = (session) => /^audio\/mp4/.test(session.mime || '');
const operations = new Map();
const validId = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
export function exportingIds() {
  return [...operations.keys()];
}
export async function exportRecording(id, token) {
  if (!validId(id)) throw new Error('无效的录音编号');
  // 同一录音已在整理：沿用它，但改认这次的令牌，否则之后按新令牌释放会对不上，临时文件留在浏览器里。
  const running = operations.get(id);
  if (running) {
    running.owner.token = token;
    return running.promise;
  }
  const owner = { token };
  const promise = build(id, owner).finally(() => operations.delete(id));
  operations.set(id, { promise, owner });
  return promise;
}
// 把一场的分片按顺序接起来；缺片、少字节都直接报错。录音库里播放也用它。
export async function recordedBlob(session) {
  const chunks = await getChunks(session.id, session.nextSeq);
  const blobs = [];
  for (let seq = 0; seq < session.nextSeq; seq++) {
    const chunk = chunks[seq];
    if (chunk?.seq !== seq || !chunk.blob?.size)
      throw new Error(`备份缺少第 ${seq + 1} 段，已停止保存`);
    blobs.push(chunk.blob);
  }
  const recorded = new Blob(blobs, { type: (session.mime || '').split(';')[0] });
  if (recorded.size !== session.bytes) throw new Error('分片字节总数与记录不一致');
  return recorded;
}
async function build(id, owner) {
  const session = await getSession(id);
  if (!session || ACTIVE_STATES.has(session.state)) throw new Error('录音尚未完成');
  if (!session.bytes || !session.nextSeq) throw new Error('没有可保存的音频');
  const recorded = await recordedBlob(session);
  releaseUrl(id);
  // 成品只是把备份里的声音片段按新顺序引用起来，不在浏览器里再写一份：
  // 备份所在的盘满了，也照样能存到下载文件夹（2026-12-11 C 盘写满时旧做法存不出来）。
  let file = recorded,
    blocks,
    note;
  if (fragmentedMp4(session))
    try {
      const parts = [];
      const report = await finalizeFragmented(
        recorded,
        (part) => parts.push(part),
        session.segments,
      );
      const finalized = new Blob(parts, { type: 'audio/mp4' });
      if (finalized.size !== report.size) throw new Error('录音文件大小校验失败');
      // 整理过的成品用分块指纹核对；原样保存的与备份逐段核对。
      blocks = await blockDigests(finalized);
      file = finalized;
      if (report.damaged) note = `有 ${report.damaged} 段备份损坏，已跳过`;
    } catch (error) {
      // 整理不成标准 M4A 时，按录制时的原始分片格式保存，至少把声音交到用户手里。
      note = '未能整理成标准 M4A，已按原始格式保存（' + (error?.message || error) + '）';
    }
  const url = URL.createObjectURL(file);
  urls.set(id, { url, owner });
  return { url, size: file.size, name: session.name, id, blocks, note };
}
// 返回是否真的释放了该次导出；令牌不符说明已有更新的导出，不能动它。
export function releaseUrl(id, token) {
  const entry = urls.get(id);
  if (entry && (token === undefined || entry.owner.token === token)) {
    URL.revokeObjectURL(entry.url);
    urls.delete(id);
    return true;
  }
  return false;
}
// 下载结束后释放成品；2.5.0 及更早版本会在浏览器里留一份临时文件，一并删掉。分片备份不受影响。
export async function releaseExport(id, token) {
  if (!validId(id)) return false;
  if (!releaseUrl(id, token)) {
    // 有记录但令牌不符：是更新的一次保存，不能动。没有记录也没在整理：临时文件已无人使用，删掉。
    if (urls.has(id) || operations.has(id)) return false;
  }
  await removeExportFile(id);
  return true;
}
// 录音进程重启后，旧进程留下的临时成品都已失去下载地址，启动时清掉。
export async function sweepExports() {
  const root = await navigator.storage.getDirectory();
  const stale = [];
  for await (const [name, handle] of root.entries())
    if (handle.kind === 'file' && /^export-[a-f0-9-]{36}\.(m4a|webm)$/.test(name)) stale.push(name);
  for (const name of stale) await root.removeEntry(name).catch(() => {});
  return stale.length;
}
export async function removeExportFile(id) {
  if (!validId(id)) throw new Error('无效的录音编号');
  releaseUrl(id);
  const root = await navigator.storage.getDirectory();
  for (const name of EXPORT_NAMES(id))
    try {
      await root.removeEntry(name);
    } catch (error) {
      if (error.name !== 'NotFoundError') throw error;
    }
}
export async function listLegacy() {
  const root = await navigator.storage.getDirectory(),
    items = [];
  for await (const [name, handle] of root.entries()) {
    if (handle.kind === 'file' && /^dukang-[\w.-]+\.(webm|mp4|ogg)$/.test(name)) {
      const file = await handle.getFile();
      if (file.size)
        items.push({
          id: 'legacy:' + name,
          name,
          bytes: file.size,
          startedAt: file.lastModified,
          state: 'legacy',
          exportState: 'none',
        });
    }
  }
  return items;
}
export async function exportLegacy(name, token) {
  if (!/^dukang-[\w.-]+\.(webm|mp4|ogg)$/.test(name)) throw new Error('无效的旧版录音文件名');
  const root = await navigator.storage.getDirectory(),
    file = await (await root.getFileHandle(name)).getFile();
  if (!file.size) throw new Error('旧版录音为空');
  const id = 'legacy:' + name;
  releaseUrl(id);
  const url = URL.createObjectURL(file);
  urls.set(id, { url, owner: { token } });
  return { url, size: file.size, name, id };
}
