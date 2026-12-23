// 录制时的画面：海上的月光。远处是开头，近处是此刻，声音越大光铺得越宽。
// 这里只管传数，真正的绘制在 moon-worker.js。画不了时返回 null，面板退回声柱。
export function createMoon(canvas, { onLost } = {}) {
  return new Promise((resolve) => {
    let worker;
    const send = (type, value, transfer = []) => worker.postMessage({ type, value }, transfer);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const view = { width: 344, height: 248, scale: devicePixelRatio, reduced: reduced.matches };
    const fail = () => {
      worker?.terminate();
      resolve(null);
      onLost?.();
    };
    try {
      worker = new Worker('moon-worker.js', { type: 'module' });
      worker.addEventListener('error', fail);
      worker.addEventListener('message', ({ data }) => {
        if (data.type !== 'ready') return fail();
        // 画布显示出来才有尺寸；开关麦克风会改变高度。
        new ResizeObserver(([entry]) => {
          const { width, height } = entry.contentRect;
          if (width) send('view', { width, height, scale: devicePixelRatio });
        }).observe(canvas);
        reduced.addEventListener('change', () => send('view', { reduced: reduced.matches }));
        resolve({
          show: (time) => send('show', time),
          hold: () => send('hold'),
          settle: (session) => send('settle', session),
          hide: () => send('hide'),
          level: (db) => send('level', db),
          history: (levels) => send('history', levels),
        });
      });
      const offscreen = canvas.transferControlToOffscreen();
      send('init', { canvas: offscreen, view }, [offscreen]);
    } catch {
      fail();
    }
  });
}

// 录音库用：一个绘制线程给每场拍一张。拍不了就返回 null，列表照常显示。
export function createCamera(width, height, onPhoto) {
  return new Promise((resolve) => {
    let worker;
    const fail = () => {
      worker?.terminate();
      resolve(null);
    };
    try {
      worker = new Worker('moon-worker.js', { type: 'module' });
      worker.addEventListener('error', fail);
      worker.addEventListener('message', ({ data }) => {
        if (data.type === 'photo') return onPhoto(data.id, data.bitmap);
        if (data.type !== 'ready') return fail();
        resolve((session) => worker.postMessage({ type: 'photo', value: session }));
      });
      const view = { width, height, scale: 2, reduced: true };
      worker.postMessage({ type: 'init', value: { view } });
    } catch {
      fail();
    }
  });
}
