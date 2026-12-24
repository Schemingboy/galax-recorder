// 用途：从唯一真源生成产品页里会过期的部分。
//   site/changelog.html、site/en/changelog.html  ← CHANGELOG.md / site/changelog.en.md
//   两个首页的「更新和修过的故障」区块           ← 同上
//   site/assets/sea.js                           ← extension/light.js + extension/moon-worker.js
// 用法：node scripts/build-site.mjs          重新生成
//       node scripts/build-site.mjs --check  只检查是否过期（过期时退出码 1，npm test 会跑）
// 为什么这样做：更新记录和月光画面都只维护一份；页面要能双击打开，
// 而 file:// 下不能启动模块 Worker，所以把绘制代码拼成一个普通脚本。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
const fail = (message) => {
  throw new Error(message);
};
const REPO = 'https://github.com/Schemingboy/galax-recorder';

function parse(file) {
  const releases = [];
  const intro = [];
  let release, section;
  for (const line of read(file).split('\n')) {
    let m;
    if (line.startsWith('# ') || !line.trim()) continue;
    if ((m = line.match(/^## (v[\d.]+) · (\d{4}-\d{2}-\d{2})(（未公开发布）)?$/))) {
      releases.push((release = { version: m[1], date: m[2], note: m[3] ?? '', summary: [], sections: [] }));
      section = null;
    } else if (line.startsWith('## ')) fail(`${file}：版本标题格式应为「## vX.Y.Z · YYYY-MM-DD」：${line}`);
    else if (line.startsWith('### '))
      release.sections.push((section = { title: line.slice(4), items: [], text: [] }));
    else if (line.startsWith('- ')) (section || fail(`${file}：列表要放在「###」小节下：${line}`)).items.push(line.slice(2));
    else if (!release) intro.push(line);
    else (section ? section.text : release.summary).push(line);
  }
  if (!releases.length) fail(`${file}：没有读到任何版本`);
  for (const r of releases) if (!r.summary.length) fail(`${file}：${r.version} 缺一句话说明`);
  return { intro, releases };
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// 相对链接指向仓库里的文件，静态站上没有，改到 GitHub。
const inline = (text) =>
  escape(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => `<a href="${/^https?:/.test(href) ? href : `${REPO}/blob/main/${href}`}">${label}</a>`);

const LANG = {
  zh: {
    html: 'zh-CN', source: 'CHANGELOG.md', dir: 'site', up: '', title: '更新记录 · 拾音', heading: '更新记录',
    brand: '拾音', back: '回产品页', other: ['en/changelog.html', 'English'], fixed: '修复',
    all: '看全部更新记录', faults: '出过的故障和修好的版本', more: (n) => `展开更早的 ${n} 条`,
    latest: '最近三版', by: '拾音由 <a href="https://zgragon.pages.dev/">Gragon</a> 制作',
  },
  en: {
    html: 'en', source: 'site/changelog.en.md', dir: 'site/en', up: '../', title: 'Changelog · Shiyin', heading: 'Changelog',
    brand: 'Shiyin', back: 'Product page', other: ['../changelog.html', '中文'], fixed: 'Fixed',
    all: 'Read the changelog', faults: 'Bugs that happened, and the release that fixed them', more: (n) => `Show ${n} older`,
    latest: 'Latest three releases', by: 'Shiyin by <a href="https://zgragon.pages.dev/">Gragon</a>',
  },
};

function changelogPage(lang, log) {
  const t = LANG[lang];
  const assets = `${t.up}assets`;
  const body = log.releases
    .map(
      (r) => `      <h2 id="${r.version}">${r.version}<time datetime="${r.date}">${r.date}${r.note}</time></h2>
${r.summary.map((p) => `      <p>${inline(p)}</p>`).join('\n')}
${r.sections
  .map((s) =>
    [
      `      <h3>${escape(s.title)}</h3>`,
      ...s.text.map((p) => `      <p>${inline(p)}</p>`),
      s.items.length ? `      <ul class="ticks">\n${s.items.map((i) => `        <li>${inline(i)}</li>`).join('\n')}\n      </ul>` : '',
    ].filter(Boolean).join('\n'),
  )
  .join('\n')}`,
    )
    .join('\n');
  return `<!doctype html>
<!-- 由 scripts/build-site.mjs 从 ${t.source} 生成，不要手改。 -->
<html lang="${t.html}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${t.title}</title>
    <meta name="color-scheme" content="light dark" />
    <meta property="og:title" content="${t.title}" />
    <meta property="og:image" content="https://schemingboy.github.io/galax-recorder/assets/og-${lang}.jpg" />
    <link rel="icon" href="${assets}/icon.svg" type="image/svg+xml" />
    <link rel="stylesheet" href="${assets}/site.css" />
  </head>
  <body>
    <nav class="page-top wrap log">
      <a class="brand" href="./index.html"><img src="${assets}/icon.svg" alt="" width="28" height="28" />${t.brand}</a>
      <span><a href="./index.html">${t.back}</a> · <a href="${t.other[0]}">${t.other[1]}</a></span>
    </nav>
    <main class="wrap log">
      <h1>${t.heading}</h1>
${log.intro.map((p) => `      <p>${inline(p)}</p>`).join('\n')}
${body}
    </main>
    <footer class="wrap log">
      <p>${t.by} · <a href="${REPO}/releases">GitHub Releases</a></p>
    </footer>
  </body>
</html>
`;
}

function latestBlock(lang, log) {
  const t = LANG[lang];
  const latest = log.releases
    .slice(0, 3)
    .map(
      (r) => `          <article class="release">
            <h3><a href="changelog.html#${r.version}">${r.version}</a><time datetime="${r.date}">${r.date}</time></h3>
            <p>${inline(r.summary.join(' '))}</p>
          </article>`,
    )
    .join('\n');
  const faults = log.releases.flatMap((r) =>
    r.sections.filter((s) => s.title === t.fixed).flatMap((s) => s.items.map((item) => `            <li><b>${r.version}</b><span>${inline(item)}</span></li>`)),
  );
  const shown = 6;
  return `<!-- build:latest -->
          <p class="note">${t.latest}</p>
${latest}
          <p><a href="changelog.html">${t.all}</a></p>
          <h3>${t.faults}</h3>
          <ul class="faults">
${faults.slice(0, shown).join('\n')}
          </ul>
${
  faults.length > shown
    ? `          <details>
            <summary>${t.more(faults.length - shown)}</summary>
            <ul class="faults">
${faults.slice(shown).join('\n')}
            </ul>
          </details>
`
    : ''
}          <!-- /build:latest -->`;
}

function seaScript() {
  const light = read('extension/light.js').replace(/^export /gm, '');
  let worker = read('extension/moon-worker.js');
  const swap = (from, to) => {
    if (!worker.includes(from)) fail(`extension/moon-worker.js 改过了，找不到：${from}`);
    worker = worker.replace(from, to);
  };
  swap("import { LIGHT_POINTS, reach, shape, sky } from './light.js';\n", '');
  // 宽画面上按宽度算的月亮会压过海平线，这里按高度封顶；抗锯齿固定 2 次采样。
  swap('smoothstep(.075-w,.075+w,r)', 'smoothstep(min(.075,.11*k)-w,min(.075,.11*k)+w,r)');
  swap('fragment(view.scale >= 2 ? 2 : 4)', 'fragment(2)');
  swap("postMessage({ type: 'lost' });\n  });", "dispatchEvent(new Event('shiyin-sea-lost'));\n  });");
  const cut = worker.indexOf('let moon = null;');
  if (cut < 0) fail('extension/moon-worker.js 改过了，找不到消息入口');
  return `// 由 scripts/build-site.mjs 从 extension/light.js 和 extension/moon-worker.js 生成，不要手改。
(() => {
${light}
${worker.slice(0, cut)}window.shiyinSea = createMoon;
})();
`;
}

function build() {
  const logs = { zh: parse(LANG.zh.source), en: parse(LANG.en.source) };
  const version = 'v' + JSON.parse(read('extension/manifest.json')).version;
  for (const [lang, log] of Object.entries(logs))
    if (log.releases[0].version !== version) fail(`${LANG[lang].source} 最新版本是 ${log.releases[0].version}，扩展是 ${version}`);
  const files = { 'site/assets/sea.js': seaScript() };
  for (const [lang, log] of Object.entries(logs)) {
    const dir = LANG[lang].dir;
    files[`${dir}/changelog.html`] = changelogPage(lang, log);
    const index = read(`${dir}/index.html`);
    const marker = /<!-- build:latest -->[\s\S]*?<!-- \/build:latest -->/;
    if (!marker.test(index)) fail(`${dir}/index.html 缺少 build:latest 标记`);
    if (!index.includes(`shiyin-${version}.zip`)) fail(`${dir}/index.html 里的安装包版本和指纹还没更新到 ${version}`);
    files[`${dir}/index.html`] = index.replace(marker, () => latestBlock(lang, log));
  }
  return files;
}

const files = build();
const stale = Object.entries(files).filter(([file, text]) => !fs.existsSync(path.join(root, file)) || read(file) !== text);
if (process.argv.includes('--check')) {
  if (stale.length) {
    console.error(`过期：${stale.map(([f]) => f).join('、')}。运行 node scripts/build-site.mjs`);
    process.exit(1);
  }
  console.log('产品页是最新的');
} else {
  for (const [file, text] of stale) fs.writeFileSync(path.join(root, file), text);
  console.log(stale.length ? `已更新：${stale.map(([f]) => f).join('、')}` : '没有变化');
}
