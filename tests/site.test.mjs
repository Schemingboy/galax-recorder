import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('产品页与更新记录、月光代码一致', () => {
  execFileSync(process.execPath, [path.join(root, 'scripts/build-site.mjs'), '--check'], {
    stdio: 'pipe',
  });
});

test('产品页只用相对资源地址，引用的本地文件都在', () => {
  for (const page of [
    'site/index.html',
    'site/en/index.html',
    'site/changelog.html',
    'site/en/changelog.html',
  ]) {
    const file = path.join(root, page);
    const html = fs.readFileSync(file, 'utf8');
    for (const [, tag, url] of html.matchAll(
      /<(img|script|source|link|video)\b[^>]*?\s(?:src|href|poster)="([^"]+)"/g,
    )) {
      assert.ok(!/^(https?:)?\//.test(url), `${page} 的 <${tag}> 用了外部或绝对地址：${url}`);
      assert.ok(fs.existsSync(path.join(path.dirname(file), url)), `${page} 缺文件：${url}`);
    }
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g))
      assert.ok(html.includes(`id="${id}"`), `${page} 的锚点不存在：#${id}`);
  }
});
