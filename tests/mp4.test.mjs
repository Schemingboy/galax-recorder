import test from 'node:test';
import assert from 'node:assert/strict';
import { finalizeFragmented, scanFragmented } from '../extension/mp4.js';

// ---- 构造与 Chrome MediaRecorder 同形的分片 MP4 ----
const u32 = (v) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  return b;
};
const u64 = (v) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(v));
  return b;
};
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]);
};
const full = (type, version, flags, ...parts) =>
  box(type, Buffer.from([version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts);

function init({ timescale = 48000 } = {}) {
  const esds = full(
    'esds',
    0,
    0,
    Buffer.from(
      '0380808022000000048080801440150000000001f40000019a3b0580808002119056e50680808001',
      'hex',
    ),
  );
  const mp4a = box(
    'mp4a',
    Buffer.alloc(6),
    Buffer.from([0, 1]),
    Buffer.alloc(8),
    Buffer.from([0, 2, 0, 16, 0, 0, 0, 0]),
    u32(timescale * 65536),
    esds,
  );
  const stsd = full('stsd', 0, 0, u32(1), mp4a);
  const empty = (t) => full(t, 0, 0, u32(0));
  const stbl = box(
    'stbl',
    stsd,
    empty('stts'),
    empty('stsc'),
    full('stsz', 0, 0, u32(0), u32(0)),
    empty('stco'),
  );
  const minf = box('minf', full('smhd', 0, 0, u32(0)), stbl);
  const hdlr = full('hdlr', 0, 0, u32(0), Buffer.from('soun'), Buffer.alloc(12), Buffer.from('\0'));
  const mdhd = full(
    'mdhd',
    1,
    0,
    u64(0),
    u64(0),
    u32(timescale),
    u64(0),
    Buffer.from([0x55, 0xc4, 0, 0]),
  );
  const tkhd = full('tkhd', 1, 3, u64(0), u64(0), u32(1), u32(0), u64(0), Buffer.alloc(60));
  const trex = full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0));
  return Buffer.concat([
    box('ftyp', Buffer.from('isom'), u32(0), Buffer.from('isomiso6')),
    box(
      'moov',
      full('mvhd', 1, 0, Buffer.alloc(96)),
      box('trak', tkhd, box('mdia', mdhd, hdlr, minf)),
      box('mvex', trex),
    ),
  ]);
}

// 与 Chrome 一致：tfhd 带 default-base-is-moof，trun 带 data_offset、时长与大小。
function fragment(seq, samples) {
  const payload = Buffer.concat(samples.map((s) => s.data));
  const make = (offset) =>
    box(
      'moof',
      full('mfhd', 0, 0, u32(seq)),
      box(
        'traf',
        full('tfhd', 0, 0x20020, u32(1), u32(0x2000000)),
        full('tfdt', 1, 0, u64(0)),
        full(
          'trun',
          1,
          0x301,
          u32(samples.length),
          u32(offset),
          Buffer.concat(samples.flatMap((s) => [u32(s.duration), u32(s.data.length)])),
        ),
      ),
    );
  const moofSize = make(0).length;
  return Buffer.concat([make(moofSize + 8), box('mdat', payload)]);
}

const sample = (byte, size, duration = 1024) => ({ data: Buffer.alloc(size, byte), duration });

function parse(buf, start = 0, end = buf.length) {
  const out = [];
  for (let p = start; p + 8 <= end;) {
    const size = buf.readUInt32BE(p);
    out.push({ type: buf.toString('latin1', p + 4, p + 8), start: p, body: p + 8, end: p + size });
    p += size;
  }
  return out;
}
const find = (buf, parent, ...types) => {
  let node = parent;
  for (const t of types) node = parse(buf, node.body, node.end).find((b) => b.type === t);
  return node;
};

async function finalize(input) {
  const parts = [];
  const info = await finalizeFragmented(new Blob([input]), async (part) =>
    parts.push(Buffer.from(part instanceof Blob ? await part.arrayBuffer() : part)),
  );
  return { info, out: Buffer.concat(parts) };
}

const first = [sample(1, 300), sample(2, 280), sample(3, 310, 1008)];
const second = [sample(4, 290), sample(5, 305)];
const recording = () => Buffer.concat([init(), fragment(1, first), fragment(2, second)]);

test('分片 MP4 整理成带时长、可定位的 M4A，音频字节原样保留', async () => {
  const { info, out } = await finalize(recording());
  assert.equal(info.size, out.length);
  assert.equal(info.samples, 5);
  assert.equal(info.dropped, 0);
  const top = parse(out);
  assert.deepEqual(
    top.map((b) => b.type),
    ['ftyp', 'mdat', 'moov'],
  );
  assert.equal(out.toString('latin1', 8, 12), 'M4A ');
  const mdat = top[1];
  const expected = Buffer.concat([...first, ...second].map((s) => s.data));
  assert.ok(out.subarray(mdat.body, mdat.end).equals(expected));
  const moov = top[2];
  const total = 1024 * 4 + 1008;
  const mvhd = find(out, moov, 'mvhd');
  assert.equal(out.readUInt32BE(mvhd.body + 12), 48000);
  assert.equal(out.readUInt32BE(mvhd.body + 16), total);
  const mdhd = find(out, moov, 'trak', 'mdia', 'mdhd');
  assert.equal(out.readUInt32BE(mdhd.body + 16), total);
  assert.equal(out.readUInt16BE(mdhd.body + 20), 0x55c4, '保留语言标记');
  const stbl = find(out, moov, 'trak', 'mdia', 'minf', 'stbl');
  assert.equal(
    out.toString('latin1', find(out, stbl, 'stsd').body + 12, find(out, stbl, 'stsd').body + 16),
    'mp4a',
  );
  const stsz = find(out, stbl, 'stsz');
  assert.equal(out.readUInt32BE(stsz.body + 8), 5);
  assert.deepEqual(
    [0, 1, 2, 3, 4].map((i) => out.readUInt32BE(stsz.body + 12 + i * 4)),
    [300, 280, 310, 290, 305],
  );
  const stts = find(out, stbl, 'stts');
  assert.equal(out.readUInt32BE(stts.body + 4), 3, '相同时长合并为一行');
  // 每个分片一个 chunk，偏移指向对应音频
  const co64 = find(out, stbl, 'co64');
  assert.equal(out.readUInt32BE(co64.body + 4), 2);
  const second0 = Number(out.readBigUInt64BE(co64.body + 16));
  assert.equal(out[second0], 4);
  assert.equal(Number(out.readBigUInt64BE(co64.body + 8)), mdat.body);
  assert.ok(Math.abs(info.seconds - total / 48000) < 1e-9);
});

test('整理结果可重复：同一份分片得到逐字节相同的文件', async () => {
  const a = await finalize(recording());
  const b = await finalize(recording());
  assert.ok(a.out.equals(b.out));
});

test('末尾分片不完整时只保留完整样本', async () => {
  const full = recording();
  const { info } = await finalize(full.subarray(0, full.length - 200));
  assert.equal(info.samples, 4);
  assert.equal(info.dropped, 1);
  const cutHeader = await finalize(full.subarray(0, full.length - 600));
  assert.equal(cutHeader.info.samples, 3, '第二组 mdat 不完整时整组舍弃');
});

test('跨多个录音分片拼接的数据同样可整理', async () => {
  const bytes = recording();
  const pieces = [bytes.subarray(0, 50), bytes.subarray(50, 777), bytes.subarray(777)];
  const parts = [];
  await finalizeFragmented(new Blob(pieces), async (p) =>
    parts.push(Buffer.from(p instanceof Blob ? await p.arrayBuffer() : p)),
  );
  assert.ok(Buffer.concat(parts).equals((await finalize(bytes)).out));
});

test('没有音轨描述或没有样本时拒绝导出', async () => {
  await assert.rejects(finalize(fragment(1, first)), /音轨描述/);
  await assert.rejects(finalize(init()), /没有完整的音频样本/);
  const scan = await scanFragmented(new Blob([init()]));
  assert.equal(scan.samples.length, 0);
});

// 把某个分片 trun 的样本数改大，模拟分片内部字段残缺。
function corruptCount(frag) {
  const out = Buffer.from(frag);
  const at = out.indexOf('trun', 0, 'latin1');
  out.writeUInt32BE(999, at + 8);
  return out;
}
// 把某个分片的 data_offset 改成远超开头的负数。
function negativeOffset(frag) {
  const out = Buffer.from(frag);
  const at = out.indexOf('trun', 0, 'latin1');
  out.writeInt32BE(-1_000_000, at + 12);
  return out;
}
// 把某个分片第一条样本大小改为 0。
function zeroSampleSize(frag) {
  const out = Buffer.from(frag);
  const at = out.indexOf('trun', 0, 'latin1');
  out.writeUInt32BE(0, at + 20);
  return out;
}
// 把某个分片第一条样本大小改成超出整文件长度。
function overflowSampleSize(frag) {
  const out = Buffer.from(frag);
  const at = out.indexOf('trun', 0, 'latin1');
  out.writeUInt32BE(9_999_999, at + 20);
  return out;
}
const third = [sample(6, 260), sample(7, 270)];

test('中间一个分片损坏只跳过这一段，前后音频照常保留', async () => {
  for (const damage of [corruptCount, negativeOffset, zeroSampleSize, overflowSampleSize]) {
    const input = Buffer.concat([
      init(),
      fragment(1, first),
      damage(fragment(2, second)),
      fragment(3, third),
    ]);
    const { info, out } = await finalize(input);
    assert.equal(info.samples, first.length + third.length, damage.name);
    assert.equal(info.damaged, 1, damage.name);
    // 保留下来的音频字节原样在成品里，跳过的那段不在。
    for (const s of [...first, ...third]) assert.ok(out.includes(s.data), damage.name);
    assert.ok(!out.includes(second[0].data), damage.name);
  }
});

test('大量样本的分片逐个收集，不因展开参数而栈溢出', async () => {
  const many = Array.from({ length: 200_000 }, () => sample(9, 1));
  const { info } = await finalize(Buffer.concat([init(), fragment(1, many)]));
  assert.equal(info.samples, 200_000);
});

test('编码器重启过：两段接成一个文件，前一段的残尾不影响后一段', async () => {
  const head = Buffer.concat([init(), fragment(1, first)]);
  // 报错时最后一个分片只写出一半；旧做法会把它的长度当真，从后一段中间读起。
  const torn = fragment(2, second).subarray(0, 60);
  const tail = Buffer.concat([init(), fragment(1, second)]);
  const joined = Buffer.concat([head, torn, tail]);
  const segments = [head.length + torn.length];
  const scan = await scanFragmented(new Blob([joined]), segments);
  assert.equal(scan.samples.length, first.length + second.length);
  const parts = [];
  const info = await finalizeFragmented(new Blob([joined]), (part) => parts.push(part), segments);
  const out = Buffer.from(await new Blob(parts).arrayBuffer());
  assert.equal(out.length, info.size);
  const mdat = parse(out).find((b) => b.type === 'mdat');
  assert.deepEqual(
    out.subarray(mdat.body, mdat.end),
    Buffer.concat([...first, ...second].map((s) => s.data)),
  );
  assert.equal(parse(out).filter((b) => b.type === 'moov').length, 1);
});

test('重启后音频格式变了不硬接：交给按原始格式保存', async () => {
  const head = Buffer.concat([init(), fragment(1, first)]);
  const tail = Buffer.concat([init({ timescale: 44100 }), fragment(1, second)]);
  await assert.rejects(
    scanFragmented(new Blob([Buffer.concat([head, tail])]), [head.length]),
    /格式不同/,
  );
});
