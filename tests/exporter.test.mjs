import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { blockDigests } from '../extension/verify-file.js';

const source =
  (await fs.readFile(new URL('../extension/exporter.js', import.meta.url), 'utf8'))
    .replace(/^import[\s\S]*?;\r?\n/gm, '')
    .replace(/^export (async function|function|const) /gm, '$1 ') +
  '\nglobalThis.api = { exportRecording, releaseExport, sweepExports };';

const ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const chunks = [new Blob(['first-']), new Blob(['second'])];
const session = {
  id: ID,
  state: 'ready',
  bytes: 12,
  nextSeq: 2,
  name: 'x.m4a',
  mime: 'audio/mp4;codecs=mp4a.40.2',
};

// 浏览器内的私有文件区（OPFS）用内存 Map 模拟；files 可在两个“进程”之间共用，模拟录音进程重启。
function opfs(files = new Map()) {
  const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });
  const handle = (name) => ({
    kind: 'file',
    // 备份所在的盘满了：浏览器里一个字节都写不进去。保存不能依赖它。
    async createWritable() {
      throw Object.assign(new Error('disk full'), { name: 'QuotaExceededError' });
    },
    async getFile() {
      return files.get(name);
    },
  });
  return {
    files,
    root: {
      async getFileHandle(name, { create } = {}) {
        if (!files.has(name)) {
          if (!create) throw notFound();
          files.set(name, new Blob([]));
        }
        return handle(name);
      },
      async removeEntry(name) {
        if (!files.delete(name)) throw notFound();
      },
      async *entries() {
        for (const name of [...files.keys()]) yield [name, handle(name)];
      },
    },
  };
}

function load({ files, finalize, recording = session } = {}) {
  const store = opfs(files);
  const context = vm.createContext({
    getSession: async () => recording,
    getChunks: async () => chunks.map((blob, seq) => ({ sessionId: ID, seq, blob })),
    getChunk: async (id, seq) => ({ sessionId: ID, seq, blob: chunks[seq] }),
    ACTIVE_STATES: new Set(['recording']),
    finalizeFragmented:
      finalize ||
      (async (blob, write) => {
        await write(new Blob(['M4A:', blob]));
        return { size: 4 + blob.size, damaged: 0 };
      }),
    blockDigests,
    navigator: { storage: { getDirectory: async () => store.root } },
    URL,
    Blob,
    crypto: globalThis.crypto,
    Map,
    Promise,
    Error,
  });
  new vm.Script(source).runInContext(context);
  return { api: context.api, files: store.files };
}

test('整理中再次保存换了令牌：按新令牌释放', async () => {
  let open;
  const gate = new Promise((resolve) => {
    open = resolve;
  });
  const { api, files } = load({
    finalize: async (blob, write) => {
      await gate;
      await write(blob);
      return { size: blob.size, damaged: 0 };
    },
  });
  const first = api.exportRecording(ID, 1);
  const second = api.exportRecording(ID, 2);
  open();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b, '同一次整理');
  assert.equal(await api.releaseExport(ID, 1), false, '旧令牌不能释放');
  assert.equal(await api.releaseExport(ID, 2), true);
  assert.equal(files.size, 0, '临时文件不留在浏览器里');
});

test('录音进程重启后：没人记得的临时文件可按编号释放，启动清扫也会清掉', async () => {
  const files = new Map();
  // 2.5.0 及更早版本会留下这种临时文件；新进程里下载地址记录已随旧进程消失。
  files.set('export-' + ID + '.m4a', new Blob(['stale']));
  assert.equal(await load({ files }).api.releaseExport(ID, 1), true);
  assert.equal(files.size, 0);
  files.set('export-' + ID + '.m4a', new Blob(['stale']));
  files.set('dukang-old.webm', new Blob(['legacy']));
  assert.equal(await load({ files }).api.sweepExports(), 1);
  assert.deepEqual([...files.keys()], ['dukang-old.webm'], '旧版录音不动');
});

test('整理成 M4A 失败：按原始格式保存并说明，不让声音拿不出来', async () => {
  const { api, files } = load({
    finalize: async () => {
      throw new Error('录音索引过大');
    },
  });
  const result = await api.exportRecording(ID, 1);
  assert.match(result.note, /原始格式/);
  assert.equal(result.size, session.bytes);
  assert.equal(result.blocks, undefined, '原样保存的按备份逐段核对');
  assert.equal(await (await fetch(result.url)).text(), 'first-second');
});

test('备份所在的盘满了也能保存：成品直接引用备份，不在浏览器里再写一份', async () => {
  const { api, files } = load();
  const result = await api.exportRecording(ID, 1);
  assert.equal(await (await fetch(result.url)).text(), 'M4A:first-second');
  assert.equal(result.size, 16);
  assert.equal(result.blocks.length, 1);
  assert.equal(result.note, undefined);
  assert.equal(files.size, 0);
});

test('编码器中途重启过：把各段起点交给整理步骤', async () => {
  let seen;
  const { api } = load({
    recording: { ...session, segments: [6] },
    finalize: async (blob, write, segments) => {
      seen = segments;
      await write(blob);
      return { size: blob.size, damaged: 0 };
    },
  });
  await api.exportRecording(ID, 1);
  assert.deepEqual(seen, [6]);
});
