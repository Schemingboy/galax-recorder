import { getSession, getChunks, ACTIVE_STATES } from './store.js';
import { finalizeFragmented } from './mp4.js';
import { blockDigests } from './verify-file.js';
const urls = new Map();
const EXPORT_NAMES = (id) => ['export-' + id + '.m4a', 'export-' + id + '.webm'];
const fragmentedMp4 = (session) => /^audio\/mp4/.test(session.mime || '');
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
async function build(id, owner) {
  const session = await getSession(id);
  if (!session || ACTIVE_STATES.has(session.state)) throw new Error('录音尚未完成');
  if (!session.bytes || !session.nextSeq) throw new Error('没有可保存的音频');
  const finalize = fragmentedMp4(session);
  const chunks = await getChunks(id, session.nextSeq);
  const blobs = [];
  for (let seq = 0; seq < session.nextSeq; seq++) {
    const chunk = chunks[seq];
    if (chunk?.seq !== seq || !chunk.blob?.size)
      throw new Error(`备份缺少第 ${seq + 1} 段，已停止保存`);
    blobs.push(chunk.blob);
  }
  const recorded = new Blob(blobs);
  if (recorded.size !== session.bytes) throw new Error('分片字节总数与记录不一致');
  releaseUrl(id);
  await removeExportFile(id);
  const root = await navigator.storage.getDirectory();
  const fileHandle = await root.getFileHandle(EXPORT_NAMES(id)[finalize ? 0 : 1], {
    create: true,
  });
  let size,
    blocks,
    note,
    finalized = false;
  try {
    let report;
    if (finalize)
      try {
        report = await writeFile(fileHandle, (write) => finalizeFragmented(recorded, write));
        size = report.size;
        finalized = true;
      } catch (error) {
        // 整理不成标准 M4A 时，按录制时的原始分片格式保存，至少把声音交到用户手里。
        await writeFile(fileHandle, (write) => write(recorded));
        size = recorded.size;
        note = '未能整理成标准 M4A，已按原始格式保存（' + (error?.message || error) + '）';
      }
    else {
      await writeFile(fileHandle, (write) => write(recorded));
      size = recorded.size;
    }
    if (report?.damaged) note = `有 ${report.damaged} 段备份损坏，已跳过`;
    const file = await fileHandle.getFile();
    if (file.size !== size) throw new Error('录音文件大小校验失败');
    // 整理过的成品用分块指纹核对；原样保存的与备份逐段核对。
    blocks = finalized ? await blockDigests(file) : undefined;
    const url = URL.createObjectURL(file);
    urls.set(id, { url, owner });
    return { url, size, name: session.name, id, blocks, note };
  } catch (error) {
    await removeExportFile(id).catch(() => {});
    throw error;
  }
}
async function writeFile(fileHandle, fill) {
  const writer = await fileHandle.createWritable();
  try {
    const result = await fill((part) => writer.write(part));
    await writer.close();
    return result;
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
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
// 下载结束后删除浏览器内的临时成品；分片备份不受影响，需要时可重新导出。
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
