import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

test('Manifest 图标存在且 PNG 实际尺寸与声明一致', async () => {
  const base = new URL('../extension/', import.meta.url);
  const manifest = JSON.parse(await fs.readFile(new URL('manifest.json', base), 'utf8'));
  for (const icons of [manifest.icons, manifest.action.default_icon]) {
    assert(icons && Object.keys(icons).length > 0);
    for (const [size, path] of Object.entries(icons)) {
      const bytes = await fs.readFile(new URL(path, base));
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes.readUInt32BE(16), Number(size));
      assert.equal(bytes.readUInt32BE(20), Number(size));
    }
  }
});
