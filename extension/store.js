// 原子持久化：音频分片和账本在同一个事务中推进。
const DB_NAME = 'dukang-recordings-v2';
let connection;
export const ACTIVE_STATES = new Set(['starting', 'recording', 'stopping']);
export function openStore() {
  return (connection ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('sessions', { keyPath: 'id' });
      db.createObjectStore('chunks', { keyPath: ['sessionId', 'seq'] });
    };
    request.onerror = () => {
      connection = null;
      reject(request.error);
    };
    request.onblocked = () => {
      connection = null;
      reject(new Error('录音数据库升级被其他页面阻挡'));
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        connection = null;
      };
      // 存储后端异常关闭连接时，下次重新打开，而不是一直报 InvalidStateError。
      request.result.onclose = () => {
        connection = null;
      };
      resolve(request.result);
    };
  }));
}
function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('录音写入事务已中止'));
    tx.onerror = () => {}; // 以 onabort 作为事务失败的最终信号。
  });
}
const requestValue = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
function writeTransaction(db, stores) {
  try {
    return db.transaction(stores, 'readwrite', { durability: 'strict' });
  } catch (error) {
    // 连接已失效：下次重新打开，否则重试多少次都是同一个坏连接。
    connection = null;
    throw error;
  }
}
// 重试也不会好的错误（账本对不上），与磁盘一时写不进去区分开。
const permanent = (message) => Object.assign(new Error(message), { permanent: true });
export async function getSession(id) {
  const db = await openStore();
  return requestValue(db.transaction('sessions').objectStore('sessions').get(id));
}
export async function listSessions() {
  const db = await openStore();
  const items = await requestValue(db.transaction('sessions').objectStore('sessions').getAll());
  return items.sort((a, b) => b.startedAt - a.startedAt);
}
export async function createSession(session) {
  const db = await openStore(),
    tx = writeTransaction(db, ['sessions']);
  const done = transactionDone(tx);
  tx.objectStore('sessions').add(session);
  await done;
  return session;
}
export async function updateSession(id, change) {
  const db = await openStore(),
    tx = writeTransaction(db, ['sessions']);
  const done = transactionDone(tx);
  let result, failure;
  const store = tx.objectStore('sessions'),
    read = store.get(id);
  read.onsuccess = () => {
    try {
      if (!read.result) throw new Error('找不到这条录音的备份');
      result = typeof change === 'function' ? change(read.result) : { ...read.result, ...change };
      store.put(result);
    } catch (error) {
      failure = error;
      tx.abort();
    }
  };
  try {
    await done;
  } catch (error) {
    throw failure || error;
  }
  return result;
}
// light：到这一片为止的月光，浏览器突然被关掉也留得住。
// restarted：编码器中途重启后的第一片。记下它在整场数据里的起点，整理成品时分段读取，
// 上一段末尾若不完整，不会连累后面的声音。
export async function appendChunk(id, seq, blob, capturedAt, timecode, restarted = false, light) {
  if (!(blob instanceof Blob) || !blob.size || !Number.isSafeInteger(seq) || seq < 0)
    throw permanent('无效的录音分片');
  const db = await openStore(),
    tx = writeTransaction(db, ['sessions', 'chunks']);
  const done = transactionDone(tx);
  let result, failure;
  const store = tx.objectStore('sessions'),
    read = store.get(id);
  read.onsuccess = () => {
    try {
      const session = read.result;
      if (!session || !ACTIVE_STATES.has(session.state)) throw permanent('会话已经结束，拒绝追加');
      if (session.nextSeq !== seq)
        throw permanent(`分片顺序错误：需要 ${session.nextSeq}，收到 ${seq}`);
      tx.objectStore('chunks').add({ sessionId: id, seq, blob });
      result = {
        ...session,
        nextSeq: seq + 1,
        bytes: session.bytes + blob.size,
        ...(light ? { light } : {}),
        ...(restarted ? { segments: [...(session.segments || []), session.bytes] } : {}),
        lastCommittedAt: capturedAt,
        lastTimecode: timecode,
        updatedAt: Date.now(),
      };
      store.put(result);
    } catch (error) {
      failure = error;
      tx.abort();
    }
  };
  try {
    await done;
  } catch (error) {
    throw failure || error;
  }
  return result;
}
export async function getChunk(id, seq) {
  const db = await openStore();
  return requestValue(db.transaction('chunks').objectStore('chunks').get([id, seq]));
}
// 一个只读事务取出整场的分片（5 小时约 3600 片），按序号排好；缺片由调用方核对。
export async function getChunks(id, count) {
  const db = await openStore();
  return requestValue(
    db
      .transaction('chunks')
      .objectStore('chunks')
      .getAll(IDBKeyRange.bound([id, 0], [id, Math.max(0, count - 1)])),
  );
}
// 没有正常收尾的录音：有音频的标为中断并交给自动保存；一段都没提交的标为失败。
// 原有说明（如定时开始时麦克风没打开）保留在前面。
export function abandonedPatch(session, now = Date.now()) {
  const reason = session.bytes
    ? '浏览器被关闭或录音进程中断；已录部分会自动保存'
    : '浏览器被关闭或录音进程中断，没有录到音频';
  return {
    state: session.bytes ? 'interrupted' : 'failed',
    endedAt: session.lastCommittedAt || session.startedAt,
    issue: [session.issue, reason].filter(Boolean).join('；'),
    recoveredAt: now,
  };
}
export async function recoverAbandoned() {
  for (const session of await listSessions()) {
    if (ACTIVE_STATES.has(session.state))
      await updateSession(session.id, (current) =>
        ACTIVE_STATES.has(current.state) ? { ...current, ...abandonedPatch(current) } : current,
      );
  }
}
// discard：用户确认不要的，没存成或文件已不在也删；平时只删已确认保存的。
export async function removeSession(id, { discard = false } = {}) {
  const db = await openStore(),
    tx = writeTransaction(db, ['sessions', 'chunks']);
  const done = transactionDone(tx);
  let failure;
  const read = tx.objectStore('sessions').get(id);
  read.onsuccess = () => {
    const session = read.result;
    const busy = ['preparing', 'downloading'].includes(session?.exportState);
    if (
      !session ||
      ACTIVE_STATES.has(session.state) ||
      (discard ? busy : session.exportState !== 'complete')
    ) {
      failure = new Error(discard ? '这条录音正在使用，没有删除' : '只能清理已确认保存的录音');
      tx.abort();
      return;
    }
    tx.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
    tx.objectStore('sessions').delete(id);
  };
  try {
    await done;
  } catch (error) {
    throw failure || error;
  }
}
