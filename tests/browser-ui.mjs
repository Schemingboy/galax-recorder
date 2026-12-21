// 浏览器界面回归：只用模拟权限、数据和本地合成音，不访问真实麦克风。
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { lab } from './browser-helpers.mjs';
const dir = new URL('../work/browser-ui/', import.meta.url);
await fs.mkdir(dir, { recursive: true });
const env = await lab(),
  { b } = env,
  checks = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(expression, ms = 2500) {
  for (let n = 0; n < ms / 25; n++) {
    if (await b.evaluate(expression)) return;
    await wait(25);
  }
  throw new Error('Timed out: ' + expression);
}
async function go(page) {
  await b.call('Page.navigate', { url: env.origin + '/' + page + '.html' });
  await until(`document.readyState==='complete'`);
  await wait(200);
  // 模拟扩展页自带的 body 字体，防止普通 HTTP 页面漏掉继承问题。
  const family = await b.evaluate(`(() => {
    const style = document.createElement('style');
    style.textContent = 'body { font-family: "Segoe UI", sans-serif; }';
    document.head.prepend(style);
    return getComputedStyle(document.body).fontFamily;
  })()`);
  assert.match(family, /^Allo,/);
}
async function size(width, height = 760, screenHeight = 900) {
  await b.call('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    screenWidth: 1440,
    screenHeight,
    deviceScaleFactor: 1,
    mobile: false,
  });
}
async function snap(name) {
  assert.equal(await b.evaluate('document.documentElement.scrollWidth>innerWidth'), false);
  await b.screenshot(new URL(name + '.png', dir));
}
async function checkType(control, caption, sizes) {
  assert.deepEqual(
    await b.evaluate(
      `['h1','h2','${control}','${caption}'].map(s=>parseFloat(getComputedStyle(document.querySelector(s)).fontSize))`,
    ),
    sizes,
  );
}
async function hover(selector) {
  const point = await b.evaluate(`(() => {
    const r = document.querySelector('${selector}').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
}
async function leave() {
  await b.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 });
}
async function key(key, code) {
  await b.call('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code: key,
    windowsVirtualKeyCode: code,
    ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
  });
  await b.call('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code: key,
    windowsVirtualKeyCode: code,
  });
}
const mock = `window.calls=[];window.permission='granted';window.contexts=[];window.streams=[];
window.snapshot={state:{active:false},recent:[],monitor:false,microphone:true,microphoneConfigured:true,microphoneDeviceId:'headset',microphoneDeviceLabel:'耳机麦克风',microphoneAutoGainControl:true,silenceStopMinutes:20};
window.items=[{id:'saved',title:'周五读书会',state:'ready',exportState:'complete',bytes:6,startedAt:1796342400000,endedAt:1796346000000,name:'dukang-saved.webm'}, {id:'retry',title:'中断后的录音',state:'interrupted',exportState:'interrupted',bytes:12345,startedAt:1796342400000,name:'dukang-retry.webm',exportError:'USER_CANCELED'}, {id:'empty',title:'未收到录音',state:'failed',exportState:'none',bytes:0,startedAt:1796342400000,name:'dukang-empty.webm',microphone:true,issue:'没有录到可保存的音频'}];
Object.defineProperty(navigator.permissions,'query',{value:async()=>({state:permission})});
Object.defineProperty(navigator.mediaDevices,'enumerateDevices',{value:async()=>[{kind:'audioinput',deviceId:'headset',label:'耳机麦克风'}]});
Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{const c=new AudioContext();contexts.push(c);await c.resume();const dest=c.createMediaStreamDestination(),osc=c.createOscillator(),gain=c.createGain();gain.gain.value=0.025;osc.connect(gain).connect(dest);osc.start();const s=dest.stream;streams.push(s);const t=s.getAudioTracks()[0];Object.defineProperty(t,'label',{value:'耳机麦克风'});Object.defineProperty(t,'getSettings',{value:()=>({deviceId:'headset',noiseSuppression:true,echoCancellation:true,autoGainControl:true})});return s;}});
window.chrome={tabs:{query:async()=>[{id:4,url:sessionStorage.tabUrl||'https://galax.lonelyreader.com/room',title:'杜康坊'}]},runtime:{sendMessage:async m=>{calls.push(m);
 if(m.type==='status')return{ok:true,data:m.target==='offscreen'?snapshot.state:snapshot};if(m.type==='library')return{ok:true,data:items};
 if(m.type==='export')return await new Promise(r=>{window.finishExport=()=>{window.finishExport=null;r({ok:false,error:'保存已取消，备份还在'})}});
 if(m.type==='clean')items=items.filter(x=>x.id!==m.sessionId);
 if(m.type==='silence-setting')snapshot.silenceStopMinutes=m.minutes;
 if(m.type==='monitor'){snapshot.monitor=m.on;if(snapshot.state.active)snapshot.state.monitor=m.on;}
 if(m.type==='microphone'){snapshot.microphone=m.on;if(m.on){snapshot.microphoneConfigured=true;snapshot.microphoneDeviceId=m.deviceId;snapshot.microphoneDeviceLabel=m.deviceLabel;}}
 if(m.type==='microphone-preview-start')return{ok:true,data:'preview-token'};
 return{ok:true,data:true};}}};`;
try {
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: mock });
  await size(900);
  await go('microphone');
  assert.equal(await b.evaluate(`document.querySelector('#disable').textContent`), '关闭麦克风');
  assert.equal(await b.evaluate(`document.querySelector('#authorize').textContent`), '保存并开启');
  assert.equal(await b.evaluate(`document.querySelector('#processing-details').hidden`), true);
  // 设置页：标题「设置」；「麦克风」一节，状态在节标题右侧；各项按 设备 → 音量 → 试录 排成行；
  // 无声停止已回到面板，设置页不再出现。
  assert.equal(await b.evaluate(`document.querySelector('h1').textContent`), '设置');
  assert.equal(await b.evaluate(`document.querySelector('h2').textContent.trim()`), '麦克风');
  await until(`document.querySelector('#status').textContent.startsWith('已开启')`);
  assert.equal(
    await b.evaluate(`document.querySelector('#status').parentElement.className`),
    'section-head',
  );
  assert.deepEqual(
    await b
      .evaluate(`[...document.querySelectorAll('.field')].map(n=>n.innerText.trim())`)
      .then((parts) => [parts[0].startsWith('输入设备'), parts[1], parts[2]]),
    [true, '自动调节音量', '试录 10 秒'],
  );
  assert.equal(await b.evaluate(`document.querySelectorAll('#silence-options').length`), 0);
  const deviceColors = `[getComputedStyle(document.querySelector('#device')).backgroundColor,
    getComputedStyle(document.querySelector('.device-field'), '::after').borderRightColor]`;
  const idleColors = await b.evaluate(deviceColors);
  await hover('#device');
  await until(`!document.querySelector('.device-field').getAnimations({subtree:true}).length`);
  const hoveredColors = await b.evaluate(deviceColors);
  assert.ok(hoveredColors.every((color, i) => color !== idleColors[i]));
  await leave();
  await until(`JSON.stringify(${deviceColors}) === '${JSON.stringify(idleColors)}'`);
  checks.push({ case: 'device-hover-surface-and-arrow-return', passed: true });
  checks.push({ case: 'settings-microphone-rows-status-in-heading', passed: true });
  assert.equal(
    await b.evaluate("document.querySelector('#auto-gain').getAttribute('role')"),
    'switch',
  );
  await b.evaluate("document.querySelector('#preview').click()");
  await until("document.querySelector('#preview').hasAttribute('data-live')");
  assert.equal(
    await b.evaluate("getComputedStyle(document.querySelector('.gain-option')).cursor"),
    'default',
  );
  await until("document.querySelector('[data-meter=preview-level]').dataset.valid==='true'");
  await until("document.querySelector('#preview-level').value>-60 && contexts[0].currentTime>0.9");
  await snap('microphone-live');
  await b.evaluate("document.querySelector('#preview').click()");
  await until(
    "!document.querySelector('#playback').hidden && !document.querySelector('#preview').disabled",
  );
  await b.evaluate(
    "(()=>{const a=document.querySelector('#playback');a.muted=true;return a.play()})()",
  );
  await until("document.querySelector('#playback').currentTime>0");
  assert.equal(
    await b.evaluate("streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))"),
    true,
  );
  checks.push({ case: 'settings-preview-meter-audio-and-release', passed: true });
  await go('microphone');
  await until("document.querySelector('#status').textContent.startsWith('已开启')");
  const settingsHeight = await b.evaluate('document.documentElement.scrollHeight');
  await checkType('#device', '#status', [24, 17, 15, 13]);
  await snap('microphone-ready');
  const deviceLayout = await b.evaluate(`(()=>{
    const select=document.querySelector('#device'), option=select.selectedOptions[0];
    const label=option.textContent, right=document.querySelector('#auto-gain').getBoundingClientRect().right;
    const results=['耳机麦克风','麦克风阵列 (Realtek Audio)','HyperX QuadCast S (USB Advanced Audio Device)'].map(name=>{
      option.textContent=name;
      const rect=select.getBoundingClientRect();
      return [rect.width,Math.abs(rect.right-right)];
    });
    option.textContent=label;
    return results;
  })()`);
  assert.equal(deviceLayout[0][0], 144);
  assert(deviceLayout[1][0] > 144 && deviceLayout[1][0] < 320);
  assert.equal(deviceLayout[2][0], 320);
  assert(deviceLayout.every(([, offset]) => offset < 1));
  checks.push({ case: 'device-width-follows-selected-name', passed: true });
  await b.evaluate(
    `document.querySelector('#device').value='';document.querySelector('#device').dispatchEvent(new Event('change'))`,
  );
  assert.equal(await b.evaluate(`document.querySelector('#device').value`), '');
  await b.evaluate(
    `document.querySelector('#device').value='headset';document.querySelector('#device').dispatchEvent(new Event('change'));document.querySelector('#authorize').click()`,
  );
  await until(`document.querySelector('#notice').textContent.includes('已保存')`);
  assert.equal(
    await b.evaluate(`streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))`),
    true,
  );
  assert.equal(await b.evaluate(`document.querySelector('#processing-details').hidden`), false);
  assert.equal(await b.evaluate(`document.querySelector('#processing-details').open`), false);
  await snap('microphone-saved');
  await size(390, 844);
  await checkType('#device', '#status', [20, 16, 14, 13]);
  await snap('microphone-narrow');
  await b.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'dark' }],
  });
  await snap('microphone-dark');
  await b.evaluate(`Promise.all(contexts.map(c=>c.close()))`);
  await b.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  checks.push({
    case: 'settings-primary-action-device-help-details-and-release',
    passed: true,
    settingsHeight,
  });

  await size(900);
  await go('recorder');
  // 录音库：标题只有「录音库」；每条顺序为 标题/状态 → 信息（展开查看文件名） → 提示 → 操作。
  assert.equal(await b.evaluate(`document.querySelector('h1').textContent`), '录音库');
  assert.deepEqual(
    await b.evaluate(`[...document.querySelector('[data-id=retry]').children].map(n=>n.className)`),
    ['recording-top', 'file-info', 'utility'],
  );
  assert.equal(
    await b.evaluate(`document.querySelector('[data-id=retry] .state').textContent`),
    '保存已取消',
  );
  // 录音库与设置页同宽。
  await checkType('.recording button', '.date', [24, 17, 15, 13]);
  await snap('library-ready');
  // 字体替换后，窄屏的常见时长和文件大小仍应同排，不限制长标题自然换行。
  await size(320);
  const compact = await b.evaluate(`(async () => {
    const item = document.querySelector('.recording');
    const copy = item.cloneNode(true);
    item.after(copy);
    copy.querySelector('h2').textContent = 'Design Review · 周五读书会';
    copy.querySelector('.duration').nextElementSibling.textContent = '17.4 MB';
    await document.fonts.ready;
    const height = selector => copy.querySelector(selector).getBoundingClientRect().height;
    const heights = [height('h2'), height('summary.meta')];
    copy.remove();
    return heights;
  })()`);
  assert.deepEqual(compact, [24, 32]);
  await size(900);
  assert.equal(await b.evaluate("document.querySelector('.file-info').open"), false);
  await b.evaluate(
    "document.querySelector('.file-info summary').click();document.querySelector('#refresh').click()",
  );
  await until("!!document.querySelector('.file-info[open] .filename')");
  await b.evaluate("document.querySelector('.file-info summary').click()");
  checks.push({ case: 'library-filename-disclosure-survives-refresh', passed: true });
  await b.evaluate("document.querySelector('#settings').click()");
  await until("calls.some(m=>m.type==='open-microphone')");
  await size(320);
  await checkType('.recording button', '.date', [20, 16, 14, 13]);
  await snap('library-compact');
  await size(900);
  const libraryWidth = await b.evaluate(
    `document.querySelector('.recording').getBoundingClientRect().width`,
  );
  assert.equal(libraryWidth, 560);
  await go('microphone');
  assert.equal(
    await b.evaluate(`document.querySelector('.settings-section').getBoundingClientRect().width`),
    libraryWidth,
  );
  await go('recorder');
  checks.push({
    case: 'library-title-and-row-order-same-width-as-settings',
    passed: true,
    libraryWidth,
  });
  await b.evaluate(`document.querySelector('[data-id=retry] button').focus()`);
  await key('Enter', 13);
  await until(`typeof finishExport==='function'`);
  await b.evaluate('finishExport()');
  await until(`document.activeElement.textContent==='重新保存'`);
  assert.equal(
    await b.evaluate(`document.activeElement.closest('.recording').dataset.id`),
    'retry',
  );
  checks.push({ case: 'keyboard-enter-retry-failure-restores-focus', passed: true });
  await key('Enter', 13);
  await until(`typeof finishExport==='function'`);
  await key('Tab', 9);
  const next = await b.evaluate(
    `({id:document.activeElement.id,text:document.activeElement.textContent})`,
  );
  await b.evaluate('finishExport()');
  await until(`!document.querySelector('[data-id=retry] button').disabled`);
  assert.deepEqual(
    await b.evaluate(`({id:document.activeElement.id,text:document.activeElement.textContent})`),
    next,
  );
  checks.push({ case: 'async-retry-does-not-steal-user-moved-focus', passed: true });

  // 已保存的录音：先「定位」，再「重新保存」「清理」；很小的文件不显示成 0 KB。
  assert.deepEqual(
    await b.evaluate(
      `[...document.querySelectorAll('[data-id=saved] .utility button')].map(n=>n.textContent)`,
    ),
    ['定位', '重新保存', '清理'],
  );
  assert.match(
    await b.evaluate(`document.querySelector('[data-id=saved] .meta').textContent`),
    /<1 KB/,
  );
  checks.push({ case: 'library-saved-actions-order-and-tiny-size', passed: true });
  await b.evaluate(
    `window.pickers=0;document.querySelector('#saved-file').addEventListener('click',e=>{pickers++;e.preventDefault()});document.querySelector('[data-id=saved] .utility button:last-child').click()`,
  );
  await until(`!!document.querySelector('[data-id=saved] .cleanup')`);
  assert.equal(await b.evaluate('pickers'), 0);
  assert.match(
    await b.evaluate(`document.querySelector('.cleanup').textContent`),
    /选中已保存的录音文件/,
  );
  await snap('library-cleanup-start');
  await b.evaluate(`document.querySelector('.cleanup button:first-child').click()`);
  assert.equal(await b.evaluate('pickers'), 1);
  await b.evaluate(
    `(async()=>{const s=await import('/store.js');await s.createSession({id:'saved',bytes:0,nextSeq:0,state:'recording'});await s.appendChunk('saved',0,new Blob(['abc']),Date.now(),0);await s.appendChunk('saved',1,new Blob(['def']),Date.now(),1);await s.updateSession('saved',{state:'ready',exportState:'complete'});window.choose=content=>{const dt=new DataTransfer();dt.items.add(new File([content],'saved.webm'));document.querySelector('#saved-file').files=dt.files;document.querySelector('#saved-file').dispatchEvent(new Event('change'));};choose('wrong!');})()`,
  );
  // 核对结果写在这条录音里，不在页面顶部。
  await until(
    `(t=>t&&t!=='核对文件中')(document.querySelector('[data-id=saved] .notes, [data-id=saved]').querySelector('.issue:not(.info)')?.textContent)`,
  );
  assert.equal(await b.evaluate(`document.querySelector('#notice').hidden`), true);
  assert.equal(await b.evaluate(`calls.some(m=>m.type==='clean')`), false);
  assert.equal(await b.evaluate(`document.querySelector('.cleanup button').textContent`), '选择');
  await b.evaluate(`choose('abcdef')`);
  await until(`document.querySelector('.cleanup')?.textContent.includes('录音文件仍保留')`);
  assert.equal(await b.evaluate(`calls.some(m=>m.type==='clean')`), false);
  assert.equal(
    await b.evaluate(
      `document.querySelector('.cleanup button:last-child').classList.contains('danger')`,
    ),
    true,
  );
  await snap('library-cleanup-confirm');
  await b.evaluate(`document.querySelector('.cleanup button:first-child').click()`);
  await until(`!document.querySelector('.cleanup')`);
  assert.equal(await b.evaluate(`calls.some(m=>m.type==='clean')`), false);
  await b.evaluate(`document.querySelector('[data-id=saved] .utility button:last-child').click()`);
  await until(`!!document.querySelector('.cleanup')`);
  await b.evaluate(`choose('abcdef')`);
  await until(`document.querySelector('.cleanup')?.textContent.includes('录音文件仍保留')`);
  await b.evaluate(`document.querySelector('.cleanup button:last-child').click()`);
  await until(`!document.querySelector('[data-id=saved]')`);
  assert.equal(await b.evaluate(`calls.filter(m=>m.type==='clean').length`), 1);
  assert.equal(await b.evaluate(`calls.find(m=>m.type==='clean').proof.bytes`), 6);
  checks.push({
    case: 'cleanup-explicit-picker-mismatch-rejection-keep-and-confirm',
    passed: true,
  });
  await b.evaluate(`document.querySelector('.recovery-help').open=true`);
  await snap('library-recovery');
  assert.match(
    await b.evaluate(`document.querySelector('[data-id=empty]').textContent`),
    /本次没有可找回的录音/,
  );
  await size(390, 844);
  await snap('library-narrow');

  // 工具栏先在窄视口测量内容。直接给出最终宽度会掩盖弹窗被初始视口锁窄的问题。
  await size(188, 650);
  await go('popup');
  const popupWidth = await b.evaluate(`(() => {
    const root = document.documentElement;
    root.style.width = 'max-content';
    const width = document.body.offsetWidth;
    root.style.removeProperty('width');
    return width;
  })()`);
  assert.equal(popupWidth, 344);
  await size(popupWidth, 650);
  checks.push({ case: 'popup-intrinsic-width', passed: true, popupWidth });
  // 空闲可录：右上角不显示状态；四个开关同一种排法；滚筒读后台设置。
  const now = (id) =>
    b.evaluate(`Number(document.querySelector('${id}').getAttribute('aria-valuenow'))`);
  const shown = `[...document.querySelectorAll('#schedule [role=spinbutton]')].map(n=>n.querySelector('[data-selected]').textContent).join(':')`;
  await until(`document.querySelector('#silence-on').checked`);
  assert.equal(await now('#silence-minutes'), 20);
  assert.equal(await b.evaluate(`document.querySelector('.state').hidden`), true);
  assert.equal(await b.evaluate("document.querySelectorAll('.dial:not([hidden])').length"), 0);
  const columns = await b.evaluate(`(()=>{const left=n=>n.getBoundingClientRect().left;
    return [[...document.querySelectorAll('.row input')].map(left),[...document.querySelectorAll('.row:has(input) span:not(.value), .fold span:not(.value)')].map(left)]})()`);
  for (const edges of columns) {
    assert.equal(edges.length, 4);
    assert.ok(Math.max(...edges) - Math.min(...edges) <= 1, JSON.stringify(columns));
  }
  checks.push({ case: 'popup-switches-aligned-folds-closed', passed: true, columns });
  // 没勾选时滚筒停在下一个半点，主按钮仍是「录制」。
  assert.equal(await b.evaluate(`document.querySelector('#schedule-on').checked`), false);
  assert.equal((await now('#schedule-minute')) % 30, 0);
  assert.equal(await b.evaluate(`document.querySelector('#record-label').textContent`), '录制');
  await snap('popup-idle');
  // 固定后台回执顺序，覆盖短暂的整屏禁用、旧轮询回写和连点。
  await b.evaluate(`(() => {
    const send = chrome.runtime.sendMessage;
    window.replies = {};
    window.toggle = id => document.getElementById(id).click();
    chrome.runtime.sendMessage = async m => {
      if (['monitor','microphone'].includes(m.type)) {
        const ok = await new Promise(resolve => replies[m.type] = resolve);
        delete replies[m.type];
        if (!ok) return {ok:false,error:'设置保存失败'};
      }
      const result = structuredClone(await send(m));
      if (m.type === 'status' && window.holdStatus) {
        window.holdStatus = false;
        await new Promise(resolve => window.releaseStatus = resolve);
      }
      return result;
    };
    window.holdStatus = true;
  })()`);
  await until('!!window.releaseStatus');
  await b.evaluate("toggle('monitor');toggle('microphone')");
  await until('!!replies.monitor && !!replies.microphone');
  const stableSwitches = `!document.querySelector('.transport :disabled') &&
    document.querySelector('#monitor').checked && !document.querySelector('#microphone').checked`;
  assert.equal(await b.evaluate(stableSwitches), true);
  await b.evaluate('replies.monitor(true);replies.microphone(true)');
  await until('snapshot.monitor && !snapshot.microphone');
  await b.evaluate('releaseStatus()');
  await wait(50);
  assert.equal(await b.evaluate(stableSwitches), true);
  await b.evaluate("toggle('monitor')");
  await until('!!replies.monitor');
  await b.evaluate("toggle('monitor');toggle('monitor')");
  await b.evaluate('replies.monitor(true)');
  await until('!snapshot.monitor && !!replies.monitor');
  await b.evaluate('replies.monitor(true)');
  await until('!replies.monitor');
  assert.equal(await b.evaluate("document.querySelector('#monitor').checked"), false);
  await b.evaluate("toggle('microphone');toggle('record')");
  await until('!!replies.microphone');
  assert.equal(await b.evaluate("calls.some(m => m.type==='start')"), false);
  await b.evaluate('replies.microphone(false)');
  await until("document.querySelector('#notice').textContent==='设置保存失败'");
  await until("!document.querySelector('#record').disabled");
  assert.equal(
    await b.evaluate(
      "calls.some(m => m.type==='start') || document.querySelector('#microphone').checked",
    ),
    false,
  );
  await b.evaluate("permission='denied';toggle('microphone')");
  await until("calls.some(m => m.type==='open-microphone')");
  assert.equal(await b.evaluate("document.querySelector('#microphone').checked"), false);
  await go('popup');
  checks.push({ case: 'popup-switches-no-flicker-ordered-writes-failed-start', passed: true });
  // 通过真实点击区分鼠标与键盘。定格在同一帧，避免用机器快慢判断曲线。
  async function clickDial(id) {
    const point = await b.evaluate(`(() => {
      const rect = document.getElementById('${id}').getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    for (const type of ['mousePressed', 'mouseReleased'])
      await b.call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  }
  await b.evaluate(`window.foldMotions = () => [...document.querySelectorAll('.dial-clip')].flatMap(n => n.getAnimations());
    window.recordY = () => document.getElementById('record').getBoundingClientRect().top;
    window.hold = () => foldMotions().forEach(a => a.pause());
    document.addEventListener('click', hold)`);
  await clickDial('schedule-fold');
  const early = await b.evaluate(`(() => {
    const [a] = foldMotions();
    a.currentTime = 50;
    return [a.effect.getTiming().duration, a.effect.getTiming().easing, recordY()];
  })()`);
  assert.deepEqual(early.slice(0, 2), [180, 'ease-out']);
  assert.ok(Math.abs(early[2] - 362.9) < 0.2, JSON.stringify(early));
  await clickDial('schedule-fold');
  assert.ok(Math.abs((await b.evaluate('recordY()')) - early[2]) < 0.1);
  assert.equal(await b.evaluate("document.getElementById('schedule').inert"), true);
  await clickDial('schedule-fold');
  await b.evaluate('foldMotions().forEach(a => a.finish())');
  await until('recordY() === 478');
  await clickDial('silence-fold');
  const span = await b.evaluate(`(() => {
    const motions = foldMotions(), y = [];
    for (let t = 0; t < 180; t++) {
      motions.forEach(a => a.currentTime = t);
      y.push(recordY());
    }
    document.removeEventListener('click', hold);
    motions.forEach(a => a.finish());
    return [motions.length, Math.min(...y), Math.max(...y)];
  })()`);
  assert.ok(span[0] === 2 && span[1] >= 474.9 && span[2] <= 478.1, JSON.stringify(span));
  await until("document.getElementById('schedule').hidden && recordY() === 475");
  await key('Enter', 13);
  assert.equal(await b.evaluate('recordY() === 281 && !foldMotions().length'), true);
  // 键盘即时展开不能把下次鼠标移入的过渡也关掉。
  const arrow = "document.querySelector('#schedule-fold svg:last-child')";
  await hover('#schedule-fold');
  assert.equal(await b.evaluate(`getComputedStyle(${arrow}).transitionDuration`), '0.16s, 0.12s');
  await until(`getComputedStyle(${arrow}).transform.endsWith(', 1.5)')`);
  await leave();
  await until(`getComputedStyle(${arrow}).transform === 'none'`);
  await b.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await hover('#schedule-fold');
  assert.equal(await b.evaluate(`getComputedStyle(${arrow}).transform`), 'none');
  await clickDial('schedule-fold');
  assert.equal(await b.evaluate('recordY() === 478 && !foldMotions().length'), true);
  await leave();
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: true });
  const recordColor = "getComputedStyle(document.querySelector('#record')).backgroundColor";
  // 切换系统偏好也会改变主题色，先等它稳定再比较触屏悬停。
  const recordSettled = "!document.querySelector('#record').getAnimations().length";
  await until(recordSettled);
  const touchColor = await b.evaluate(recordColor);
  await hover('#record');
  await until("document.querySelector('#record').matches(':hover')");
  assert.equal(await b.evaluate("matchMedia('(hover: hover) and (pointer: fine)').matches"), false);
  await until(recordSettled);
  assert.equal(await b.evaluate(recordColor), touchColor);
  await leave();
  await b.call('Emulation.setTouchEmulationEnabled', { enabled: false });
  checks.push({ case: 'hover-after-keyboard-reduced-and-touch', passed: true });
  await size(344, 511, 600);
  await go('popup');
  await clickDial('schedule-on');
  await until("document.getElementById('schedule-on').checked");
  assert.equal(await b.evaluate('document.body.offsetHeight'), 505);
  await b.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await size(popupWidth, 650);
  await go('popup');
  checks.push({
    case: 'dial-motion-reverse-switch-keyboard-reduced-short-screen',
    passed: true,
    early,
    span,
  });
  // 无声停止：六档首尾相接，30 再往下是 5；滚轮往回拨又是 30；只存停下来的那一档。
  await b.evaluate(
    `document.querySelector('#silence-fold').click();document.querySelector('#silence-minutes').focus()`,
  );
  for (let i = 0; i < 3; i++) await key('ArrowDown', 40);
  assert.equal(await now('#silence-minutes'), 5);
  await until(`calls.some(m=>m.type==='silence-setting'&&m.minutes===5)`);
  assert.equal(
    await b.evaluate(`calls.some(m=>m.type==='silence-setting'&&m.minutes===30)`),
    false,
  );
  await b.evaluate(
    `document.querySelector('#silence-minutes').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true}))`,
  );
  await until(`calls.some(m=>m.type==='silence-setting'&&m.minutes===30)`, 2000);
  // 取消勾选就是关；再勾上回到刚才的分钟数。
  await b.evaluate(`calls.length=0;document.querySelector('#silence-on').click()`);
  await until(`calls.some(m=>m.type==='silence-setting'&&m.minutes===0)`);
  assert.equal(await now('#silence-minutes'), 30);
  await wait(1200);
  await snap('popup-silence-off');
  await b.evaluate(`document.querySelector('#silence-on').click()`);
  await until(`calls.some(m=>m.type==='silence-setting'&&m.minutes===30)`);
  checks.push({ case: 'silence-wheel-loops-and-toggles', passed: true });
  // 定时开始：直接键入钟点，自动勾选；分钟从 55 转到 00，小时跟着进一格，23 点之后是 0 点。
  await b.evaluate(
    `document.querySelector('#schedule-fold').click();document.querySelector('#schedule-hour').focus()`,
  );
  await key('2', 50);
  await key('3', 51);
  await b.evaluate(`document.querySelector('#schedule-minute').focus()`);
  await key('End', 35);
  assert.equal(await b.evaluate(shown), '23:55');
  assert.equal(await b.evaluate(`document.querySelector('#schedule-on').checked`), true);
  await key('ArrowDown', 40);
  await until(`${shown}==='00:00'`);
  await until(`document.querySelector('#record-label').textContent==='预约 明天 00:00'`);
  await key('ArrowUp', 38);
  await until(`${shown}==='23:55'`);
  // 用手拖：跟手走两格，松手后准确停在格子上。
  const grip = await b.evaluate(
    `(()=>{const r=document.querySelector('#schedule-hour').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()`,
  );
  const mouse = (type, y) =>
    b.call('Input.dispatchMouseEvent', {
      ...{ type, x: grip.x, y, button: 'left', clickCount: 1 },
      buttons: type === 'mouseReleased' ? 0 : 1,
    });
  await mouse('mousePressed', grip.y);
  for (let i = 1; i <= 13; i++) {
    await mouse('mouseMoved', grip.y + i * 6);
    await wait(16);
  }
  await snap('popup-wheel-dragging');
  await wait(120);
  // 停住再松手，不该再滑。面板每秒刷新也不能把手下的位置换掉。
  await wait(1100);
  assert.equal(await now('#schedule-hour'), 21);
  await mouse('mouseMoved', grip.y + 79);
  await wait(100);
  await mouse('mouseReleased', grip.y + 79);
  await wait(500);
  assert.equal(await b.evaluate(shown), '21:55');
  checks.push({ case: 'schedule-typing-carry-and-drag', passed: true });
  // 取消勾选回到「录制」，滚筒退回下一个半点；点中间的数字就是选它。
  await b.evaluate(`document.querySelector('#schedule-on').click()`);
  await until(`document.querySelector('#record-label').textContent==='录制'`);
  assert.equal((await now('#schedule-minute')) % 30, 0);
  await mouse('mousePressed', grip.y);
  await mouse('mouseReleased', grip.y);
  await until(`document.querySelector('#schedule-on').checked`);
  await until(`document.querySelector('#record-label').textContent.startsWith('预约 ')`);
  await wait(300);
  assert.equal(await b.evaluate(`document.querySelector('#record').dataset.kind`), 'schedule');
  await snap('popup-schedule-picked');
  await b.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'dark' }],
  });
  await snap('popup-schedule-dark');
  await b.call('Emulation.setEmulatedMedia', { features: [] });
  await b.evaluate(`document.querySelector('#record').click()`);
  await until(`calls.some(m=>m.type==='start')`);
  const startAt = await b.evaluate(`calls.find(m=>m.type==='start').startAt`);
  assert.ok(startAt > Date.now() && startAt <= Date.now() + 3600_000, String(startAt));
  assert.equal(new Date(startAt).getMinutes() % 30, 0);
  // 等待开始：右上角「hh:mm 开始」空心红点；大数字倒计时；主按钮「取消」；轮盘收起。
  await b.evaluate(
    `snapshot.state={active:true,phase:'waiting',tabId:4,title:'周会',startAt:${startAt},monitor:false,microphone:false,silenceStopMinutes:20}`,
  );
  await until(`document.querySelector('#record-label').textContent==='取消'`);
  assert.match(
    await b.evaluate(`document.querySelector('#status').textContent`),
    /^(明天 )?\d\d:\d\d 开始$/,
  );
  assert.equal(await b.evaluate(`document.querySelector('#state-dot').dataset.tone`), 'waiting');
  assert.equal(await b.evaluate(`document.querySelector('#dials').hidden`), true);
  assert.equal(await b.evaluate("document.querySelector('#quiet-time').textContent"), '20′');
  assert.equal(await b.evaluate("document.querySelector('#monitor').disabled"), false);
  assert.equal(await b.evaluate("document.querySelector('#mic-setting').hidden"), true);
  assert.equal(
    await b.evaluate("document.querySelector('.state').nextElementSibling.id"),
    'elapsed',
  );
  // 等待中：倒计时读作「距开始」；还没有声音，不显示空电平条。
  assert.equal(
    await b.evaluate(`document.querySelector('#elapsed').getAttribute('aria-label')`),
    '距开始',
  );
  assert.equal(await b.evaluate(`document.querySelector('#inputs').hidden`), true);
  await snap('popup-waiting');
  checks.push({ case: 'popup-dials-schedule-waiting-status', passed: true });
  await b.evaluate(
    `snapshot.state={active:true,phase:'recording',tabId:4,startedAt:Date.now()-600000,levelDb:-25,microphone:true,microphoneLabel:'耳机麦克风',roomLevelDb:-25,microphoneLevelDb:-24,silenceStopMinutes:20,silenceRemainingMs:1199000,silenceMonitoring:true}`,
  );
  await until(`document.querySelector('#status').textContent==='录制中'`);
  assert.equal(
    await b.evaluate(
      "document.querySelector('#readout #elapsed')!==null && document.body.hasAttribute('data-running')",
    ),
    true,
  );
  assert.equal(
    await b.evaluate("document.querySelector('.state').getBoundingClientRect().width<=1"),
    true,
  );
  const measureRecording = () =>
    b.evaluate(`(()=>{
    const rect=s=>document.querySelector(s).getBoundingClientRect();
    const middle=b=>b.left+b.width/2;
    const timer=rect('#elapsed'),inputs=rect('#inputs'),header=rect('#heading');
    return {top:timer.top,bottom:timer.bottom,center:middle(timer),gap:inputs.top-timer.bottom,headerGap:timer.top-header.bottom,offset:Math.abs(middle(inputs)-middle(timer)),width:timer.width,available:inputs.width};
  })()`);
  const dual = await measureRecording();
  const timerWidths = await b.evaluate(`(async () => {
    const timer = document.querySelector('#elapsed');
    const face = await document.fonts.load('350 44px Allo', '0123456789:');
    if (!face.length || face[0].status !== 'loaded') throw Error('Allo 未加载');
    const saved = timer.textContent;
    const widths = ['11:11:11', '00:00:00', '88:88:88'].map(text => {
      timer.textContent = text;
      return timer.getBoundingClientRect().width;
    });
    timer.textContent = saved;
    return widths;
  })()`);
  assert.equal(new Set(timerWidths).size, 1);
  checks.push({
    case: 'allo-tabular-timer-and-compact-library',
    passed: true,
    timerWidths,
    compact,
  });
  assert.ok(
    dual.offset < 1 && dual.headerGap >= 16 && dual.gap >= 12 && dual.width <= dual.available,
    JSON.stringify(dual),
  );
  await snap('popup-recording');
  assert.equal(
    await b.evaluate("document.querySelector('#quiet-label').textContent"),
    '距自动停止',
  );
  assert.equal(await b.evaluate("document.querySelector('#quiet-time').textContent"), '19:59');
  await b.evaluate('snapshot.state.silenceRemainingMs=1200000');
  await until("document.querySelector('#quiet-label').textContent==='无声停止'");
  assert.equal(await b.evaluate("document.querySelector('#quiet-time').textContent"), '20′');
  await b.evaluate(
    'Object.assign(snapshot.state,{silenceWaitingForSound:true,silenceMonitoring:false,silenceRemainingMs:null})',
  );
  await until("document.querySelector('#quiet-time').hidden");
  assert.equal(await b.evaluate("document.querySelector('#quiet-label').textContent"), '无声停止');
  assert.equal(await b.evaluate("document.querySelector('#quiet-time').textContent"), '');
  checks.push({ case: 'popup-silence-countdown-reset-and-wait', passed: true });
  assert.equal(
    await b.evaluate(`document.querySelector('#monitor').closest('label').textContent.trim()`),
    '本机播放',
  );
  // 录制中：无声停止进度在播放开关上方；只有一个状态点；标题只有产品名；面板不用悬停提示。
  assert.equal(await b.evaluate(`document.querySelector('h1').textContent`), '拾音');
  assert.equal(await b.evaluate(`document.querySelectorAll('#connection, .connection').length`), 0);
  assert.equal(await b.evaluate(`document.querySelector('#state-dot').dataset.tone`), 'recording');
  assert.equal(
    await b.evaluate(`document.querySelectorAll('[title], [role=tooltip], #silence-stop').length`),
    0,
  );
  // 顶部只有两个去处：录音库和设置；没有「详情」折叠和「刷新」（面板每秒自动更新）。
  assert.deepEqual(
    await b.evaluate(`[...document.querySelectorAll('.footer button')].map(n=>n.id)`),
    ['file', 'microphone-settings'],
  );
  assert.equal(await b.evaluate(`document.querySelectorAll('#refresh, main > details').length`), 0);
  checks.push({ case: 'popup-recording-single-dot-no-tooltips-footer', passed: true });
  assert.equal(await b.evaluate("document.querySelectorAll('#inputs .bars i').length"), 34);
  assert.equal(await b.evaluate("document.querySelector('#inputs').hidden"), false);
  assert.equal(await b.evaluate("!document.querySelector('#mic-channel').hidden"), true);
  assert.equal(
    await b.evaluate(
      "document.body.innerText.includes('当前网页')||document.body.innerText.includes('耳机麦克风')",
    ),
    false,
  );
  await until(
    "document.querySelector('#microphone-level').value===-24&&document.querySelector('#level').value===-25",
  );
  await b.evaluate('snapshot.state.microphone=false');
  await until(
    "document.querySelector('#mic-channel').hidden&&document.querySelector('#microphone-level').value===-100",
  );
  assert.equal(
    await b.evaluate(`(()=>{
const centered=node=>{const box=node.getBoundingClientRect();return box.left+box.width/2};
const panel=centered(document.querySelector('#inputs'));
return Math.abs(centered(document.querySelector('[data-meter=level]'))-panel)<1&&document.querySelector('#mic-channel').getBoundingClientRect().width===0;
})()`),
    true,
  );
  const web = await measureRecording();
  assert.ok(Math.abs(dual.top - web.top) < 1 && Math.abs(dual.center - web.center) < 1);
  await snap('popup-web-only');
  await size(320);
  await b.evaluate('snapshot.state.startedAt=Date.now()-360000000');
  await until("document.querySelector('#elapsed').textContent.startsWith('100:')");
  const long = await measureRecording();
  assert.ok(
    long.offset < 1 && long.gap >= 12 && long.width <= long.available,
    JSON.stringify(long),
  );
  await snap('popup-long-web');
  await size(344);
  checks.push({
    case: 'popup-stable-centered-duration-below-header',
    passed: true,
    dual,
    web,
    long,
  });
  checks.push({ case: 'popup-two-inputs-no-subtitles-web-only-centered', passed: true });
  // 电平缺失或无效时立即清空，不能继续显示有声状态。
  await b.evaluate(`snapshot.state.levelDb=null`);
  await until(`document.querySelector('[data-meter="level"]').dataset.valid==='false'`);
  assert.equal(await b.evaluate(`document.querySelector('#level').value`), -100);
  await b.evaluate(`snapshot.state.levelDb=-80`);
  await wait(400);
  const frames = await b.evaluate(`(async()=>{
    const fill=document.querySelector('[data-meter="level"] i:last-child');
    const values=[];
    snapshot.state.levelDb=-20;
    const start=performance.now();
    while(performance.now()-start<600){
      await new Promise(requestAnimationFrame);
      values.push(new DOMMatrix(getComputedStyle(fill).transform).d);
    }
    return values;
  })()`);
  const intermediate = frames.filter((value) => value > 0.21 && value < 0.79);
  assert(intermediate.length >= 3, 'Real frames must interpolate, not jump to the next sample');
  assert(Math.abs(frames.at(-1) - 0.8) < 0.01, 'Meter must reach the real input');
  await b.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  assert.equal(
    await b.evaluate(
      `getComputedStyle(document.querySelector('.bars i:last-child')).transitionDuration`,
    ),
    '0s',
  );
  await b.evaluate(`snapshot.state={active:false}`);
  await until(`document.querySelector('#level').value===-100`);
  await wait(300);
  const count = await b.evaluate(`calls.filter(m=>m.target==='offscreen').length`);
  await wait(600);
  assert.equal(await b.evaluate(`calls.filter(m=>m.target==='offscreen').length`), count);
  checks.push({
    case: 'meter-invalid-normal-interpolation-reduced-motion-idle',
    passed: true,
    intermediateFrames: intermediate.length,
    maxFrameStep: Math.max(
      ...frames.slice(1).map((value, index) => Math.abs(value - frames[index])),
    ),
  });
  // 浏览器内部页：右上角「不支持此页」，主按钮与定时开始不可用，无声停止仍可设。
  await b.call('Emulation.setEmulatedMedia', { features: [] });
  await b.evaluate(`sessionStorage.tabUrl='chrome://version'`);
  await go('popup');
  await until(`document.querySelector('#status').textContent==='不支持此页'`);
  assert.equal(
    await b.evaluate("getComputedStyle(document.querySelector('#dials .toggle')).cursor"),
    'default',
  );
  assert.equal(await b.evaluate(`document.querySelector('#record').disabled`), true);
  assert.equal(
    await b.evaluate(`document.querySelector('#schedule-hour').getAttribute('aria-disabled')`),
    'true',
  );
  assert.equal(
    await b.evaluate(`document.querySelector('#silence-minutes').getAttribute('aria-disabled')`),
    'false',
  );
  await snap('popup-unsupported');
  await b.evaluate(`sessionStorage.removeItem('tabUrl')`);
  // 录音自己停过：面板用一行橙字说清楚。
  await go('popup');
  await b.evaluate(`snapshot.alert='20:15 录音停了：编码出错，之前录的都在'`);
  await until(`document.querySelector('#notice').textContent.startsWith('20:15 录音停了')`);
  await snap('popup-alert');
  checks.push({ case: 'popup-alert-after-unexpected-stop', passed: true });
  checks.push({ case: 'popup-unsupported-page', passed: true });
  await fs.writeFile(new URL('ui-tests.json', dir), JSON.stringify(checks, null, 2));
  console.log(JSON.stringify(checks, null, 2));
} finally {
  await env.close();
}
