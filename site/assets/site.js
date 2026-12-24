// 用途：首屏海面，以及按访客浏览器把对应的安装入口排到最前。
// 不联网、不读写任何存储。没有脚本时页面照常可读，默认把 Edge 商店放在最前。
(() => {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|Mobile/.test(ua);
  const chromium = /Chrome\/\d+/.test(ua);
  const kind = /Edg\//.test(ua) ? 'edge' : /OPR\/|Firefox\//.test(ua) ? 'zip' : 'chrome';
  const install = document.querySelector('[data-install]');
  if (install) {
    if (mobile || !chromium) document.querySelector('[data-unsupported]').hidden = false;
    else {
      const first = install.querySelector(`[data-for="${kind}"]`);
      install.querySelectorAll('.btn').forEach((b) => b.classList.toggle('primary', b === first));
      install.prepend(first);
    }
  }

  const sea = document.querySelector('[data-sea]');
  if (!sea || !window.shiyinSea) return;
  const canvas = sea.querySelector('canvas');
  const tools = sea.querySelector('[data-sea-tools]');
  const pause = sea.querySelector('[data-pause]');
  const hour = sea.querySelector('[data-hour]');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  // 模拟一场的响度起伏：说话一阵、停一阵。固定算式，每次打开画面一致。
  const levels = Array.from({ length: 660 }, (_, i) => {
    const phrase = Math.sin(i / 23) + Math.sin(i / 7.3) * 0.6 + Math.sin(i / 2.1) * 0.35;
    return Math.round(Math.max(40, Math.min(210, 135 + phrase * 45)));
  });
  const view = () => ({
    width: canvas.clientWidth,
    height: canvas.clientHeight,
    // 半屏大画面不需要按设备像素画，省显卡。
    scale: Math.min(devicePixelRatio, 1.25),
    reduced: reduced.matches,
  });
  let moon = null,
    paused = false,
    visible = true,
    timer = 0;
  // 开录时间取昨天的该钟点：光已经铺到岸边。
  const startedAt = () => {
    const d = new Date(Date.now() - 24 * 3600_000);
    d.setHours(Number(hour.value), 30, 0, 0);
    return d.getTime();
  };
  function run() {
    // 「减少动态效果」或暂停时按静止画：绘制代码每秒重画同一帧，画面不动。
    const still = reduced.matches || paused || !visible;
    clearInterval(timer);
    moon.hide();
    moon.history(levels);
    moon.view({ ...view(), reduced: still });
    moon.show(startedAt());
    if (still) return;
    let t = 0;
    timer = setInterval(() => {
      t += 0.25;
      moon.level(-32 + Math.sin(t * 1.7) * 9 + Math.sin(t * 4.3) * 5);
    }, 250);
  }
  // 首次编译着色器可能要几百毫秒，让页面先显示出来。
  setTimeout(async () => {
    moon = await window.shiyinSea(canvas, view()).catch(() => null);
    if (!moon) return canvas.remove();
    tools.hidden = false;
    pause.hidden = reduced.matches;
    run();
    hour.addEventListener('change', run);
    pause.addEventListener('click', () => {
      paused = !paused;
      pause.setAttribute('aria-pressed', String(paused));
      if (!paused) return run();
      // 暂停就停在眼前这一帧。
      clearInterval(timer);
      moon.hide();
    });
    reduced.addEventListener('change', () => {
      pause.hidden = reduced.matches;
      run();
    });
    new ResizeObserver(run).observe(canvas);
    new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting === visible) return;
      visible = entry.isIntersecting;
      if (visible) return run();
      clearInterval(timer);
      moon.hide();
    }).observe(sea);
  });
  addEventListener('shiyin-sea-lost', () => {
    clearInterval(timer);
    canvas.remove();
    tools.hidden = true;
  });
})();
