// 把 MediaRecorder 的分片 MP4（moov + 多组 moof/mdat）整理成普通 M4A。
// 只重排文件结构、补齐时长与索引，不重新编码音频。
// 末尾不完整的分片（崩溃或断电时可能出现）会被舍弃，其余样本照常保留。

const MAX_HEADER_READ = 4 * 1024 * 1024;
// 顺序扫描按 8 MB 窗口读取：5 小时录音有 7000 多个 box，逐个读 Blob 会慢一个数量级。
const READ_WINDOW = 8 * 1024 * 1024;
// 写出时攒到约 4 MB 再写一次。
const WRITE_BATCH = 4 * 1024 * 1024;

const text = (bytes, at) =>
  String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);

async function readBytes(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function windowReader(blob) {
  let base = 0,
    cache = new Uint8Array(0);
  return async (start, end) => {
    if (start >= base && end <= base + cache.length)
      return cache.subarray(start - base, end - base);
    base = start;
    cache = await readBytes(blob, start, Math.min(blob.size, Math.max(end, start + READ_WINDOW)));
    return cache.subarray(0, end - start);
  };
}

function u64(view, at) {
  const value = view.getBigUint64(at);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('MP4 数值超出范围');
  return Number(value);
}

// 解析内存中的 box 序列，返回 [{type, start, end, body}]，start/end 为在 bytes 中的位置。
function boxes(bytes, start = 0, end = bytes.length) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const list = [];
  let at = start;
  while (at + 8 <= end) {
    let size = view.getUint32(at),
      header = 8;
    if (size === 1) {
      if (at + 16 > end) break;
      size = u64(view, at + 8);
      header = 16;
    } else if (size === 0) size = end - at;
    if (size < header || at + size > end) break;
    list.push({ type: text(bytes, at + 4), start: at, body: at + header, end: at + size });
    at += size;
  }
  return list;
}

function child(bytes, parent, type) {
  return boxes(bytes, parent.body, parent.end).find((box) => box.type === type);
}

function path(bytes, parent, ...types) {
  let box = parent;
  for (const type of types) {
    box = box && child(bytes, box, type);
    if (!box) return null;
  }
  return box;
}

function parseInit(bytes, moov) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const traks = boxes(bytes, moov.body, moov.end).filter((box) => box.type === 'trak');
  if (traks.length !== 1) throw new Error('录音应只包含一条音轨');
  const trak = traks[0];
  const tkhd = child(bytes, trak, 'tkhd');
  const mdhd = path(bytes, trak, 'mdia', 'mdhd');
  const stsd = path(bytes, trak, 'mdia', 'minf', 'stbl', 'stsd');
  const hdlr = path(bytes, trak, 'mdia', 'hdlr');
  if (!tkhd || !mdhd || !stsd || !hdlr) throw new Error('录音缺少音轨描述');
  if (text(bytes, hdlr.body + 8) !== 'soun') throw new Error('录音轨不是音频');
  const trackId = view.getUint32(tkhd.body + (bytes[tkhd.body] === 1 ? 20 : 12));
  const v1 = bytes[mdhd.body] === 1;
  const timescale = view.getUint32(mdhd.body + (v1 ? 20 : 12));
  const language = view.getUint16(mdhd.body + (v1 ? 32 : 20));
  if (!timescale) throw new Error('录音时间刻度无效');
  const defaults = { duration: 0, size: 0 };
  const trex = boxes(
    bytes,
    child(bytes, moov, 'mvex')?.body ?? 0,
    child(bytes, moov, 'mvex')?.end ?? 0,
  )
    .filter((box) => box.type === 'trex')
    .find((box) => view.getUint32(box.body + 4) === trackId);
  if (trex) {
    defaults.duration = view.getUint32(trex.body + 12);
    defaults.size = view.getUint32(trex.body + 16);
  }
  return {
    trackId,
    timescale,
    language,
    defaults,
    stsd: bytes.slice(stsd.start, stsd.end),
  };
}

// 返回该 moof 内样本的 [{offset, size, duration}]，offset 为整段数据中的绝对位置。
function parseFragment(bytes, moofStart, init) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = [];
  const [moof] = boxes(bytes);
  for (const traf of boxes(bytes, moof.body, moof.end).filter((box) => box.type === 'traf')) {
    const tfhd = child(bytes, traf, 'tfhd');
    if (!tfhd) throw new Error('录音分片缺少 tfhd');
    const flags = view.getUint32(tfhd.body) & 0xffffff;
    if (view.getUint32(tfhd.body + 4) !== init.trackId) continue;
    let at = tfhd.body + 8,
      base = moofStart;
    if (flags & 0x1) {
      base = u64(view, at);
      at += 8;
    }
    if (flags & 0x2) at += 4;
    let defaultDuration = init.defaults.duration,
      defaultSize = init.defaults.size;
    if (flags & 0x8) {
      defaultDuration = view.getUint32(at);
      at += 4;
    }
    if (flags & 0x10) defaultSize = view.getUint32(at);
    let next = null;
    for (const trun of boxes(bytes, traf.body, traf.end).filter((box) => box.type === 'trun')) {
      const trunFlags = view.getUint32(trun.body) & 0xffffff;
      const count = view.getUint32(trun.body + 4);
      let p = trun.body + 8,
        offset = next ?? base;
      if (trunFlags & 0x1) {
        offset = base + view.getInt32(p);
        p += 4;
      }
      if (trunFlags & 0x4) p += 4;
      for (let i = 0; i < count; i++) {
        let duration = defaultDuration,
          size = defaultSize;
        if (trunFlags & 0x100) {
          duration = view.getUint32(p);
          p += 4;
        }
        if (trunFlags & 0x200) {
          size = view.getUint32(p);
          p += 4;
        }
        if (trunFlags & 0x400) p += 4;
        if (trunFlags & 0x800) p += 4;
        if (p > trun.end) throw new Error('录音分片样本表不完整');
        samples.push({ offset, size, duration });
        offset += size;
      }
      next = offset;
    }
  }
  return samples;
}

const sameTrack = (a, b) =>
  a.timescale === b.timescale &&
  a.stsd.length === b.stsd.length &&
  a.stsd.every((value, i) => value === b.stsd[i]);

// 扫描整场录音，取得音轨描述与全部完整样本。
// segments：编码器中途重启过时，后面几段各自的起点。每段自带文件头、各自处理末尾不完整，
// 前一段的残尾不会让后一段读错位。
export async function scanFragmented(blob, segments = []) {
  const read = windowReader(blob);
  const starts = [0, ...segments];
  const result = { init: null, samples: [], dropped: 0, damaged: 0 };
  for (let i = 0; i < starts.length; i++) {
    const part = await scanSegment(read, starts[i], starts[i + 1] ?? blob.size);
    // 刚换上就又坏掉的编码器，可能连文件头都没写出来，这段没有声音可取。
    if (!part.init) continue;
    if (result.init && !sameTrack(result.init, part.init))
      throw new Error('编码器重启前后的音频格式不同');
    result.init ||= part.init;
    for (const sample of part.samples) result.samples.push(sample);
    result.dropped += part.dropped;
    result.damaged += part.damaged;
  }
  if (!result.init) throw new Error('录音缺少开头的音轨描述');
  return result;
}

async function scanSegment(read, start, limit) {
  let at = start,
    init = null,
    damaged = 0,
    pending = null;
  const samples = [];
  // 中间某个分片出现 0 字节或越界样本时只跳过这一段，不把后面正常分片一起截掉；
  // 只有文件最后一个分片才按末尾不完整做截断。
  const commitPending = () => {
    if (!pending) return;
    if (pending.some((s) => s.size <= 0 || s.offset + s.size > limit)) damaged++;
    else for (const s of pending) samples.push(s);
    pending = null;
  };
  while (at + 8 <= limit) {
    const head = await read(at, Math.min(limit, at + 16));
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let size = view.getUint32(0);
    if (size === 1 && head.length >= 16) size = u64(view, 8);
    else if (size === 0) size = limit - at;
    if (size < 8 || at + size > limit) break; // 末尾不完整，舍弃
    const type = text(head, 4);
    if (type === 'moov' || type === 'moof') {
      if (size > MAX_HEADER_READ) throw new Error('录音索引过大');
      const bytes = await read(at, at + size);
      if (type === 'moov') init = parseInit(bytes, boxes(bytes)[0]);
      else if (init) {
        commitPending();
        // 单个分片损坏（字段残缺、样本位置为负）只跳过这一段，不让整场保存失败。
        try {
          const parsed = parseFragment(bytes, at, init);
          if (parsed.some((sample) => sample.offset < 0)) throw new Error('样本位置无效');
          pending = parsed;
        } catch {
          damaged++;
        }
      }
    }
    at += size;
  }
  // 最后一个分片可能因崩溃截断：只保留从头开始连续完整的样本。
  let dropped = 0;
  if (pending) {
    let keep = 0;
    while (
      keep < pending.length &&
      pending[keep].size > 0 &&
      pending[keep].offset + pending[keep].size <= limit
    )
      keep++;
    dropped = pending.length - keep;
    for (let i = 0; i < keep; i++) samples.push(pending[i]);
  }
  return { init, samples, dropped, damaged };
}

// ---- 输出 ----

function box(type, ...parts) {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, size);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function fields(...items) {
  // items: [bits, value]，bits 为 8/16/32/64
  const size = items.reduce((n, [bits]) => n + bits / 8, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [bits, value] of items) {
    if (bits === 8) view.setUint8(at, value);
    else if (bits === 16) view.setUint16(at, value);
    else if (bits === 32) view.setUint32(at, value);
    else view.setBigUint64(at, BigInt(value));
    at += bits / 8;
  }
  return out;
}

const MATRIX = fields(
  [32, 0x10000],
  [32, 0],
  [32, 0],
  [32, 0],
  [32, 0x10000],
  [32, 0],
  [32, 0],
  [32, 0],
  [32, 0x40000000],
);

// 32 位表：先写条目数，再逐行写入；避免大数组展开成函数参数。
function table(rows) {
  const width = rows[0]?.length || 0;
  const out = new Uint8Array(4 + rows.length * width * 4);
  const view = new DataView(out.buffer);
  view.setUint32(0, rows.length);
  rows.forEach((row, i) =>
    row.forEach((value, j) => view.setUint32(4 + (i * width + j) * 4, value)),
  );
  return out;
}

function fullBox(type, version, flags, ...parts) {
  return box(type, fields([8, version], [8, (flags >> 16) & 255], [16, flags & 0xffff]), ...parts);
}

function buildMoov(init, samples, chunks, duration) {
  const long = duration > 0xffffffff ? 1 : 0;
  const time = (value) => (long ? [64, value] : [32, value]);
  const mvhd = fullBox(
    'mvhd',
    long,
    0,
    fields(time(0), time(0), [32, init.timescale], time(duration), [32, 0x10000], [16, 0x100]),
    new Uint8Array(10),
    MATRIX,
    new Uint8Array(24),
    fields([32, 2]),
  );
  const tkhd = fullBox(
    'tkhd',
    long,
    3,
    fields(time(0), time(0), [32, 1], [32, 0], time(duration)),
    new Uint8Array(8),
    fields([16, 0], [16, 0], [16, 0x100], [16, 0]),
    MATRIX,
    fields([32, 0], [32, 0]),
  );
  const mdhd = fullBox(
    'mdhd',
    long,
    0,
    fields(time(0), time(0), [32, init.timescale], time(duration), [16, init.language], [16, 0]),
  );
  const hdlr = fullBox(
    'hdlr',
    0,
    0,
    fields([32, 0], [32, 0x736f756e], [32, 0], [32, 0], [32, 0]),
    new TextEncoder().encode('SoundHandler\0'),
  );
  // 时长表：连续相同时长合并
  const stts = [];
  for (const s of samples) {
    const last = stts[stts.length - 1];
    if (last && last[1] === s.duration) last[0]++;
    else stts.push([1, s.duration]);
  }
  const stsc = [];
  chunks.forEach((chunk, i) => {
    const last = stsc[stsc.length - 1];
    if (!last || last[1] !== chunk.count) stsc.push([i + 1, chunk.count]);
  });
  const sizes = new Uint8Array(samples.length * 4);
  const sizeView = new DataView(sizes.buffer);
  samples.forEach((s, i) => sizeView.setUint32(i * 4, s.size));
  const offsets = new Uint8Array(chunks.length * 8);
  const offsetView = new DataView(offsets.buffer);
  chunks.forEach((c, i) => offsetView.setBigUint64(i * 8, BigInt(c.output)));
  const stbl = box(
    'stbl',
    init.stsd,
    fullBox('stts', 0, 0, table(stts)),
    fullBox('stsc', 0, 0, table(stsc.map(([first, n]) => [first, n, 1]))),
    fullBox('stsz', 0, 0, fields([32, 0], [32, samples.length]), sizes),
    fullBox('co64', 0, 0, fields([32, chunks.length]), offsets),
  );
  const minf = box(
    'minf',
    fullBox('smhd', 0, 0, fields([16, 0], [16, 0])),
    box('dinf', fullBox('dref', 0, 0, fields([32, 1]), fullBox('url ', 0, 1))),
    stbl,
  );
  return box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, minf)));
}

// 生成普通 M4A。write(part) 依次接收 Uint8Array 或 Blob；返回总字节数与时长。
export async function finalizeFragmented(blob, write, segments = []) {
  const { init, samples, dropped, damaged } = await scanFragmented(blob, segments);
  if (!samples.length) throw new Error('录音中没有完整的音频样本');
  const ftyp = box(
    'ftyp',
    new TextEncoder().encode('M4A '),
    fields([32, 0]),
    new TextEncoder().encode('M4A isommp42'),
  );
  const payload = samples.reduce((n, s) => n + s.size, 0);
  const large = payload + 8 > 0xffffffff;
  const mdatHeader = large
    ? fields([32, 1], [32, 0x6d646174], [64, payload + 16])
    : fields([32, payload + 8], [32, 0x6d646174]);
  // 原文件中相邻的样本合并为一次复制，同时作为输出的 chunk。
  const chunks = [];
  let output = ftyp.length + mdatHeader.length;
  for (const s of samples) {
    const last = chunks[chunks.length - 1];
    if (last && last.source + last.bytes === s.offset) {
      last.bytes += s.size;
      last.count++;
    } else chunks.push({ source: s.offset, bytes: s.size, count: 1, output });
    output += s.size;
  }
  const duration = samples.reduce((n, s) => n + s.duration, 0);
  const moov = buildMoov(init, samples, chunks, duration);
  await write(ftyp);
  await write(mdatHeader);
  let batch = [],
    batchBytes = 0;
  for (const c of chunks) {
    batch.push(blob.slice(c.source, c.source + c.bytes));
    batchBytes += c.bytes;
    if (batchBytes >= WRITE_BATCH) {
      await write(new Blob(batch));
      batch = [];
      batchBytes = 0;
    }
  }
  if (batch.length) await write(new Blob(batch));
  await write(moov);
  return {
    size: output + moov.length,
    seconds: duration / init.timescale,
    samples: samples.length,
    dropped,
    damaged,
  };
}
