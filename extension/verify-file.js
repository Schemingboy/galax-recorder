import { getSession, getChunk, ACTIVE_STATES } from './store.js';

// 整理后的 M4A 与分片字节不同，用导出时记下的分块指纹核对成品。
export const BLOCK_BYTES = 4 * 1024 * 1024;
const hex = (buffer) =>
  [...new Uint8Array(buffer)].map((v) => v.toString(16).padStart(2, '0')).join('');
export async function blockDigests(file) {
  const blocks = [];
  for (let offset = 0; offset < file.size; offset += BLOCK_BYTES)
    blocks.push(
      hex(
        await crypto.subtle.digest(
          'SHA-256',
          await file.slice(offset, offset + BLOCK_BYTES).arrayBuffer(),
        ),
      ),
    );
  return blocks;
}

export async function verifySavedFile(id, file) {
  const session = await getSession(id);
  if (!session || ACTIVE_STATES.has(session.state) || session.state === 'legacy')
    throw new Error('这条录音不能清理');
  if (session.exportBlocks?.length) {
    if (!file || file.size !== session.exportBytes) throw new Error('所选文件大小不符，已保留备份');
    const blocks = await blockDigests(file);
    if (
      blocks.length !== session.exportBlocks.length ||
      blocks.some((v, i) => v !== session.exportBlocks[i])
    )
      throw new Error('所选文件内容不符，已保留备份');
    return { id, bytes: file.size, chunks: blocks.length, verifiedAt: Date.now() };
  }
  if (!file || file.size !== session.bytes) throw new Error('所选文件大小不符，已保留备份');
  let offset = 0;
  for (let seq = 0; seq < session.nextSeq; seq++) {
    const chunk = await getChunk(id, seq);
    if (!chunk?.blob?.size) throw new Error('暂存分片缺失，已保留备份');
    const expected = await chunk.blob.arrayBuffer(),
      actual = await file.slice(offset, offset + chunk.blob.size).arrayBuffer();
    const [a, b] = await Promise.all([
      crypto.subtle.digest('SHA-256', expected),
      crypto.subtle.digest('SHA-256', actual),
    ]);
    if (new Uint8Array(a).some((v, i) => v !== new Uint8Array(b)[i]))
      throw new Error('所选文件内容不符，已保留备份');
    offset += chunk.blob.size;
  }
  if (offset !== session.bytes) throw new Error('暂存大小不符，已保留备份');
  return { id, bytes: offset, chunks: session.nextSeq, verifiedAt: Date.now() };
}
