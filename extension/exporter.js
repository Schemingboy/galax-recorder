import { getSession, getChunk, ACTIVE_STATES } from './store.js';
const urls = new Map();
const operations = new Map();
const validId = (id) => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
export async function exportRecording(id, token) {
  if (!validId(id)) throw new Error('无效的录音编号');
  if (operations.has(id)) return operations.get(id);
  const operation = build(id, token).finally(() => operations.delete(id));
  operations.set(id, operation);
  return operation;
}
async function build(id, token) {
  const session = await getSession(id);
  if (!session || ACTIVE_STATES.has(session.state)) throw new Error('录音尚未完成');
  if (!session.bytes || !session.nextSeq) throw new Error('没有可导出的音频分片');
  const root = await navigator.storage.getDirectory();
  const fileHandle = await root.getFileHandle('export-' + id + '.webm', { create: true });
  const writer = await fileHandle.createWritable();
  let size = 0;
  try {
    for (let seq = 0; seq < session.nextSeq; seq++) {
      const chunk = await getChunk(id, seq);
      if (!chunk?.blob?.size) throw new Error(`暂存缺少第 ${seq + 1} 片，已停止导出`);
      await writer.write(chunk.blob);
      size += chunk.blob.size;
    }
    if (size !== session.bytes) throw new Error('分片字节总数与记录不一致');
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
  const file = await fileHandle.getFile();
  if (file.size !== size) throw new Error('导出文件大小校验失败');
  releaseUrl(id);
  const url = URL.createObjectURL(file);
  urls.set(id, { url, token });
  return { url, size, name: session.name, id };
}
export function releaseUrl(id, token) {
  const entry = urls.get(id);
  if (entry && (token === undefined || entry.token === token)) {
    URL.revokeObjectURL(entry.url);
    urls.delete(id);
  }
}
export async function removeExportFile(id) {
  if (!validId(id)) throw new Error('无效的录音编号');
  releaseUrl(id);
  const root = await navigator.storage.getDirectory();
  try {
    await root.removeEntry('export-' + id + '.webm');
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
  urls.set(id, { url, token });
  return { url, size: file.size, name, id };
}
