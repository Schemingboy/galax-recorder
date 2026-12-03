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
async function until(expression) {
  for (let n = 0; n < 100; n++) {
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
window.items=[{id:'saved',title:'周五读书会',state:'ready',exportState:'complete',bytes:6,startedAt:1796342400000,endedAt:1796346000000,name:'dukang-saved.webm'}, {id:'retry',title:'中断后的录音',state:'interrupted',exportState:'interrupted',bytes:12345,startedAt:1796342400000,name:'dukang-retry.webm',exportError:'USER_CANCELED'}, {id:'empty',title:'未收到录音',state:'failed',exportState:'none',bytes:0,startedAt:1796342400000,name:'dukang-empty.webm',microphone:true,issue:'没有收到可保存的音频分片'}];
Object.defineProperty(navigator.permissions,'query',{value:async()=>({state:permission})});
Object.defineProperty(navigator.mediaDevices,'enumerateDevices',{value:async()=>[{kind:'audioinput',deviceId:'headset',label:'耳机麦克风'}]});
Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{const c=new AudioContext();contexts.push(c);await c.resume();const s=c.createMediaStreamDestination().stream;streams.push(s);const t=s.getAudioTracks()[0];Object.defineProperty(t,'label',{value:'耳机麦克风'});Object.defineProperty(t,'getSettings',{value:()=>({deviceId:'headset',noiseSuppression:true,echoCancellation:true,autoGainControl:true})});return s;}});
window.chrome={tabs:{query:async()=>[{id:4,url:'https://galax.lonelyreader.com/room',title:'杜康坊'}]},runtime:{sendMessage:async m=>{calls.push(m);
 if(m.type==='status')return{ok:true,data:snapshot};if(m.type==='library')return{ok:true,data:items};
 if(m.type==='export')return await new Promise(r=>{window.finishExport=()=>{window.finishExport=null;r({ok:false,error:'下载已取消，暂存已保留'})}});
 if(m.type==='clean')items=items.filter(x=>x.id!==m.sessionId);
 if(m.type==='microphone'){snapshot.microphone=m.on;if(m.on){snapshot.microphoneConfigured=true;snapshot.microphoneDeviceId=m.deviceId;snapshot.microphoneDeviceLabel=m.deviceLabel;}}
 if(m.type==='microphone-preview-start')return{ok:true,data:'preview-token'};
 return{ok:true,data:true};}}};`;
try {
  await b.call('Page.addScriptToEvaluateOnNewDocument', { source: mock });
  await size(900);
  await go('microphone');
  assert.equal(await b.evaluate(`document.querySelector('#disable').textContent`), '关闭我的声音');
  assert.equal(await b.evaluate(`document.querySelector('#authorize').textContent`), '保存并开启');
  assert.equal(await b.evaluate(`document.querySelector('#processing-details').hidden`), true);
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
  await b.evaluate(`document.querySelector('[data-id=retry] button').focus()`);
  await key('Enter', 13);
  await until(`typeof finishExport==='function'`);
  await b.evaluate('finishExport()');
  await until(`document.activeElement.textContent==='重试'`);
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

  await b.evaluate(
    `window.pickers=0;document.querySelector('#saved-file').addEventListener('click',e=>{pickers++;e.preventDefault()});document.querySelector('[data-id=saved] .utility button:last-child').click()`,
  );
  await until(`!!document.querySelector('[data-id=saved] .cleanup')`);
  assert.equal(await b.evaluate('pickers'), 0);
  assert.match(
    await b.evaluate(`document.querySelector('.cleanup').textContent`),
    /选择已保存的原始录音/,
  );
  await snap('library-cleanup-start');
  await b.evaluate(`document.querySelector('.cleanup button:first-child').click()`);
  assert.equal(await b.evaluate('pickers'), 1);
  await b.evaluate(
    `(async()=>{const s=await import('/store.js');await s.createSession({id:'saved',bytes:0,nextSeq:0,state:'recording'});await s.appendChunk('saved',0,new Blob(['abc']),Date.now(),0);await s.appendChunk('saved',1,new Blob(['def']),Date.now(),1);await s.updateSession('saved',{state:'ready',exportState:'complete'});window.choose=content=>{const dt=new DataTransfer();dt.items.add(new File([content],'saved.webm'));document.querySelector('#saved-file').files=dt.files;document.querySelector('#saved-file').dispatchEvent(new Event('change'));};choose('wrong!');})()`,
  );
  await until(`document.querySelector('#notice').textContent!=='核验文件中'`);
  assert.equal(await b.evaluate(`calls.some(m=>m.type==='clean')`), false);
  assert.equal(await b.evaluate(`document.querySelector('.cleanup button').textContent`), '选择');
  await b.evaluate(`choose('abcdef')`);
  await until(`document.querySelector('.cleanup')?.textContent.includes('文件内容吻合')`);
  assert.equal(await b.evaluate(`calls.some(m=>m.type==='clean')`), false);
  await snap('library-cleanup-confirm');
  await b.evaluate(`document.querySelector('.cleanup button:first-child').click()`);
  await until(`!document.querySelector('.cleanup')`);
  assert.equal(await b.evaluate(`calls.some(m=>m.type==='clean')`), false);
  await b.evaluate(`document.querySelector('[data-id=saved] .utility button:last-child').click()`);
  await until(`!!document.querySelector('.cleanup')`);
  await b.evaluate(`choose('abcdef')`);
  await until(`document.querySelector('.cleanup')?.textContent.includes('文件内容吻合')`);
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
    /本次没有可恢复的录音/,
  );
  await size(390, 844);
  await snap('library-narrow');

  await size(344, 650);
  await go('popup');
  await b.evaluate(
    `snapshot.state={active:true,phase:'recording',tabId:4,startedAt:Date.now()-600000,levelDb:-25,microphone:true,microphoneLabel:'耳机麦克风',roomLevelDb:-25,microphoneLevelDb:-24,silenceStopMinutes:20,silenceRemainingMs:1199000,silenceMonitoring:true};document.querySelector('#refresh').click()`,
  );
  await until(`document.querySelector('#status').textContent==='录制中'`);
  await snap('popup-recording');
  assert.match(
    await b.evaluate(`document.querySelector('#silence-status').textContent`),
    /^距自动停止 /,
  );
  assert.equal(
    await b.evaluate(`document.querySelector('#monitor').closest('label').textContent.trim()`),
    '播放房间声',
  );
  checks.push({ case: 'popup-copy-and-normal-width', passed: true });
  await fs.writeFile(new URL('ui-tests.json', dir), JSON.stringify(checks, null, 2));
  console.log(JSON.stringify(checks, null, 2));
} finally {
  await env.close();
}
