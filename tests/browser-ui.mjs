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
}
async function size(width, height = 760) {
  await b.call('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
}
async function snap(name) {
  assert.equal(await b.evaluate('document.documentElement.scrollWidth>innerWidth'), false);
  await b.screenshot(new URL(name + '.png', dir));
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
Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{const c=new AudioContext();contexts.push(c);await c.resume();const s=c.createMediaStreamDestination().stream;streams.push(s);const t=s.getAudioTracks()[0];Object.defineProperty(t,'label',{value:'耳机麦克风'});Object.defineProperty(t,'getSettings',{value:()=>({deviceId:'headset',noiseSuppression:true,echoCancellation:true,autoGainControl:true})});return s;}});
window.chrome={tabs:{query:async()=>[{id:4,url:sessionStorage.tabUrl||'https://galax.lonelyreader.com/room',title:'杜康坊'}]},runtime:{sendMessage:async m=>{calls.push(m);
 if(m.type==='status')return{ok:true,data:m.target==='offscreen'?snapshot.state:snapshot};if(m.type==='library')return{ok:true,data:items};
 if(m.type==='export')return await new Promise(r=>{window.finishExport=()=>{window.finishExport=null;r({ok:false,error:'保存已取消，备份还在'})}});
 if(m.type==='clean')items=items.filter(x=>x.id!==m.sessionId);
 if(m.type==='silence-setting')snapshot.silenceStopMinutes=m.minutes;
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
  assert.equal(await b.evaluate(`document.querySelector('h2').textContent`), '麦克风');
  await until(`document.querySelector('#status').textContent.startsWith('已开启')`);
  assert.equal(
    await b.evaluate(`document.querySelector('#status').parentElement.className`),
    'section-head',
  );
  assert.deepEqual(
    await b.evaluate(`[...document.querySelectorAll('.field-label')].map(n=>n.textContent)`),
    ['设备', '音量', '试录'],
  );
  assert.equal(await b.evaluate(`document.querySelectorAll('#silence-options').length`), 0);
  checks.push({ case: 'settings-microphone-rows-status-in-heading', passed: true });
  const settingsHeight = await b.evaluate('document.documentElement.scrollHeight');
  await snap('microphone-ready');
  await b.evaluate(
    `document.querySelector('#device').value='';document.querySelector('#device').dispatchEvent(new Event('change'))`,
  );
  assert.equal(await b.evaluate(`document.querySelector('#default-note').hidden`), false);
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
  // 录音库：标题只有「录音库」；每条顺序为 标题/状态 → 文件名 → 信息 → 提示 → 操作。
  assert.equal(await b.evaluate(`document.querySelector('h1').textContent`), '录音库');
  assert.deepEqual(
    await b.evaluate(`[...document.querySelector('[data-id=retry]').children].map(n=>n.className)`),
    ['recording-top', 'filename', 'meta', 'issue', 'utility'],
  );
  // 录音库与设置页同宽。
  const libraryWidth = await b.evaluate(
    `document.querySelector('main').getBoundingClientRect().width`,
  );
  await go('microphone');
  assert.equal(
    await b.evaluate(`document.querySelector('main').getBoundingClientRect().width`),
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

  await size(344, 650);
  await go('popup');
  // 空闲可录：右上角不显示状态；四个开关同一种排法；滚筒读后台设置。
  const now = (id) =>
    b.evaluate(`Number(document.querySelector('${id}').getAttribute('aria-valuenow'))`);
  const shown = `[...document.querySelectorAll('#schedule [role=spinbutton]')].map(n=>n.querySelector('[data-selected]').textContent).join(':')`;
  await until(`document.querySelector('#silence-on').checked`);
  assert.equal(await now('#silence-minutes'), 20);
  assert.equal(await b.evaluate(`document.querySelector('.state').hidden`), true);
  assert.deepEqual(
    await b.evaluate(`[...document.querySelectorAll('.option label span')].map(n=>n.textContent)`),
    ['麦克风', '本机播放', '定时开始', '无声停止'],
  );
  // 对齐：同一列的方框左边缘一致；文字、设备名、滚筒数字的左边缘一致（容差 1 像素）。
  const columns = await b.evaluate(`(()=>{
    const text=n=>{const r=document.createRange();r.selectNodeContents(n);return r.getBoundingClientRect().left};
    const $=s=>document.querySelector(s),left=s=>$(s).getBoundingClientRect().left;
    return [
      [left('#microphone'),left('#schedule-on')],[left('#monitor'),left('#silence-on')],
      [text($('#microphone+span')),text($('#microphone-source')),text($('#schedule-on+span')),left('#schedule-hour')],
      [text($('#monitor+span')),text($('#silence-on+span')),left('#silence-minutes')]];
  })()`);
  for (const edges of columns)
    assert.ok(Math.max(...edges) - Math.min(...edges) <= 1, JSON.stringify(columns));
  checks.push({ case: 'popup-options-left-edges-aligned', passed: true, columns });
  // 没勾选时滚筒停在下一个半点，主按钮仍是「录制」。
  assert.equal(await b.evaluate(`document.querySelector('#schedule-on').checked`), false);
  assert.equal((await now('#schedule-minute')) % 30, 0);
  assert.equal(await b.evaluate(`document.querySelector('#record-label').textContent`), '录制');
  await snap('popup-idle');
  // 无声停止：六档首尾相接，30 再往下是 5；滚轮往回拨又是 30；只存停下来的那一档。
  await b.evaluate(`document.querySelector('#silence-minutes').focus()`);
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
  await b.evaluate(`document.querySelector('#schedule-hour').focus()`);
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
    await mouse('mouseMoved', grip.y + i * 4);
    await wait(16);
  }
  await snap('popup-wheel-dragging');
  await wait(120);
  // 停住再松手，不该再滑。面板每秒刷新也不能把手下的位置换掉。
  await wait(1100);
  assert.equal(await now('#schedule-hour'), 21);
  await mouse('mouseMoved', grip.y + 53);
  await wait(100);
  await mouse('mouseReleased', grip.y + 53);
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
  assert.equal(
    await b.evaluate(`document.querySelector('#silence-status').textContent`),
    '无声停止 · 20 分钟',
  );
  assert.equal(await b.evaluate(`document.querySelector('#monitor').disabled`), false);
  assert.equal(await b.evaluate(`document.querySelector('#microphone').disabled`), true);
  // 状态与产品名左右对称：状态贴右边。
  const edges = await b.evaluate(
    `(()=>{const h=document.querySelector('header').getBoundingClientRect(),s=document.querySelector('.state').getBoundingClientRect();return Math.round(h.right-s.right)})()`,
  );
  assert.equal(edges, 0);
  // 等待中：倒计时读作「距开始」；还没有声音，不显示空电平条。
  assert.equal(
    await b.evaluate(`document.querySelector('#elapsed').getAttribute('aria-label')`),
    '距开始',
  );
  assert.equal(await b.evaluate(`document.querySelector('[data-meter="level"]').hidden`), true);
  await snap('popup-waiting');
  checks.push({ case: 'popup-dials-schedule-waiting-status-corner', passed: true });
  await b.evaluate(
    `snapshot.state={active:true,phase:'recording',tabId:4,startedAt:Date.now()-600000,levelDb:-25,microphone:true,microphoneLabel:'耳机麦克风',roomLevelDb:-25,microphoneLevelDb:-24,silenceStopMinutes:20,silenceRemainingMs:1199000,silenceMonitoring:true}`,
  );
  await until(`document.querySelector('#status').textContent==='录制中'`);
  await snap('popup-recording');
  assert.match(
    await b.evaluate(`document.querySelector('#silence-status').textContent`),
    /^距自动停止 /,
  );
  assert.equal(
    await b.evaluate(`document.querySelector('#monitor').closest('label').textContent.trim()`),
    '本机播放',
  );
  // 录制中：无声停止进度在开关下方；只有一个状态点；标题只有产品名；面板不用悬停提示。
  assert.equal(await b.evaluate(`document.querySelector('h1').textContent`), '拾音');
  assert.equal(await b.evaluate(`document.querySelectorAll('#connection, .connection').length`), 0);
  assert.equal(await b.evaluate(`document.querySelector('#state-dot').dataset.tone`), 'recording');
  assert.equal(
    await b.evaluate(
      `document.querySelectorAll('[title]:not(#microphone-source), [role=tooltip], #silence-stop').length`,
    ),
    0,
  );
  // 底部只有两个去处：录音库和设置；没有「详情」折叠和「刷新」（面板每秒自动更新）。
  assert.deepEqual(
    await b.evaluate(`[...document.querySelectorAll('.footer button')].map(n=>n.id)`),
    ['file', 'microphone-settings'],
  );
  assert.equal(await b.evaluate(`document.querySelectorAll('#refresh, main > details').length`), 0);
  checks.push({ case: 'popup-recording-single-dot-no-tooltips-footer', passed: true });
  // 开着麦克风：只显示网页、麦克风两条，不再重复总电平；只录网页时才显示总电平。
  assert.equal(await b.evaluate(`document.querySelector('[data-meter="level"]').hidden`), true);
  assert.equal(await b.evaluate(`document.querySelector('#inputs').hidden`), false);
  await b.evaluate(`snapshot.state.microphone=false`);
  await until(`!document.querySelector('[data-meter="level"]').hidden`);
  checks.push({ case: 'popup-levels-no-duplicate-with-microphone', passed: true });
  // 电平缺失或无效时立即清空，不能继续显示有声状态。
  await b.evaluate(`snapshot.state.levelDb=null`);
  await until(`document.querySelector('[data-meter="level"]').dataset.valid==='false'`);
  assert.equal(await b.evaluate(`document.querySelector('#level').value`), -100);
  await b.evaluate(`snapshot.state.levelDb=-80`);
  await wait(400);
  const frames = await b.evaluate(`(async()=>{
    const fill=document.querySelector('[data-meter="level"] .meter-fill');
    const values=[];
    snapshot.state.levelDb=-20;
    const start=performance.now();
    while(performance.now()-start<600){
      await new Promise(requestAnimationFrame);
      values.push(new DOMMatrix(getComputedStyle(fill).transform).a);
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
    await b.evaluate(`getComputedStyle(document.querySelector('.meter-fill')).transitionDuration`),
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
