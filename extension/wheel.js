// 滚筒：一圈数字绕成圆柱，居中的就是选中值，上下都能一直转下去。
// 支持鼠标滚轮、拖动甩动、点上下相邻的数字、键盘（↑↓、PageUp/PageDown、Home/End、直接键入数字）。
// 手感参考 iOS 时间滚筒和开源的 react-wheel-picker；扩展不带 React，所以自己实现。
const ROW = 39;
const ANGLE = 20;
const RADIUS = ROW / 2 / Math.tan((ANGLE * Math.PI) / 360);
const REACH = 4;
// 限制快甩时的惯性，短列表不会一甩就过一圈。
const STEP_MS = 178;
const MAX_GLIDE = 10;
const BURST_MS = 105;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const wrap = (index, size) => ((index % size) + size) % size;

export class Wheel {
  // onTurn(±1)：转过一整圈（从最后一个到第一个，或反过来），用来让分钟带动小时。
  constructor(root, { label, options, onTick, onChange = () => {}, onTurn = () => {} }) {
    this.root = root;
    this.options = options;
    this.onChange = onChange;
    this.onTick = onTick;
    this.onTurn = onTurn;
    this.position = 0;
    this.target = 0;
    // 不取余的格数：-1 和 11 在 12 格的滚筒上是同一个数字，但差一整圈。
    this.index = 0;
    this.frame = 0;
    this.snapTimer = 0;
    this.burst = null;
    this.typed = '';
    this.typedAt = 0;
    this.disabled = false;
    root.classList.add('wheel');
    root.tabIndex = 0;
    root.setAttribute('role', 'spinbutton');
    root.setAttribute('aria-label', label);
    root.setAttribute('aria-valuemin', String(Math.min(...options.map((o) => o.value))));
    root.setAttribute('aria-valuemax', String(Math.max(...options.map((o) => o.value))));
    this.cylinder = document.createElement('div');
    this.cylinder.className = 'wheel-cylinder';
    this.cylinder.setAttribute('aria-hidden', 'true');
    this.items = Array.from({ length: REACH * 2 + 1 }, () => {
      const item = document.createElement('div');
      item.className = 'wheel-item';
      return item;
    });
    this.cylinder.append(...this.items);
    root.replaceChildren(this.cylinder);
    root.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    root.addEventListener('keydown', (event) => this.onKey(event));
    root.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.describe();
    this.render();
  }

  get value() {
    return this.options[wrap(this.index, this.options.length)].value;
  }

  get moving() {
    return !!this.snapTimer || !!this.frame || !!this.root.dataset.dragging;
  }

  setDisabled(disabled) {
    this.disabled = !!disabled;
    this.root.setAttribute('aria-disabled', String(this.disabled));
    this.root.tabIndex = this.disabled ? -1 : 0;
  }

  // 由面板设值（默认值、后台设置），不当成用户的选择，也不打断手上的动作。
  set(value) {
    if (this.moving || value === this.value) return;
    const found = this.options.findIndex((o) => o.value === value);
    if (found < 0) return;
    this.index = this.position = this.target = found;
    this.describe();
    this.render();
  }

  // 转动若干格；连续拨动时在原来的目标上累加。
  spin(steps, { instant = false, silent = false } = {}) {
    this.glide(Math.round(this.target) + steps, instant ? 0 : STEP_MS, silent);
  }

  // 收起、关掉或提交时以正中数字为准，避免惯性改变已经提交的选择。
  land() {
    this.burst = null;
    if (this.moving) this.glide(this.index, 0);
  }

  glide(target, time, silent = false) {
    clearTimeout(this.snapTimer);
    this.snapTimer = 0;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.target = target;
    if (!time || still.matches || document.hidden) return this.move(target, silent);
    const start = performance.now(),
      distance = target - this.position;
    const tick = (now) => {
      const progress = Math.min(1, Math.max(0, now - start) / time);
      const rest = distance * (1 - progress) ** 2.6;
      this.frame = progress === 1 ? 0 : requestAnimationFrame(tick);
      this.move(this.frame ? this.target - rest : this.target);
      if (!this.frame)
        this.root.parentElement
          .querySelector('.band')
          .animate(
            [
              { transform: 'scaleY(.94)' },
              { transform: 'scaleY(1.035)', offset: 0.44 },
              { transform: 'scaleY(1)' },
            ],
            { duration: 170, easing: 'ease-out' },
          );
    };
    this.frame = requestAnimationFrame(tick);
  }

  move(position, silent = false) {
    this.position = position;
    const next = Math.round(position);
    if (next !== this.index) {
      const size = this.options.length;
      const turns = Math.floor(next / size) - Math.floor(this.index / size);
      this.index = next;
      if (!silent) this.onTick();
      this.describe();
      if (turns) this.onTurn(turns);
      this.onChange(this.value);
    }
    this.render();
  }

  describe() {
    this.root.setAttribute('aria-valuenow', String(this.value));
  }

  render() {
    const center = Math.round(this.position);
    this.cylinder.style.transform = `translateZ(${-RADIUS}px) rotateX(${(this.position - center) * ANGLE}deg)`;
    for (let i = -REACH; i <= REACH; i++) {
      const index = center + i,
        // 每个元素固定跟一格走，滚动时只有转到背面的那个换数字。
        item = this.items[wrap(index, this.items.length)],
        offset = index - this.position,
        text = this.options[wrap(index, this.options.length)].text;
      if (item.textContent !== text) item.textContent = text;
      item.style.transform = `rotateX(${-i * ANGLE}deg) translateZ(${RADIUS}px)`;
      item.style.opacity = String(
        Math.max(
          0,
          1 - 0.51 * Math.min(1, Math.abs(offset)) - 0.118 * Math.max(0, Math.abs(offset) - 1),
        ),
      );
      item.toggleAttribute('data-selected', i === 0);
    }
  }

  // 一串同向输入只投射一次余程。反拨、按住或按键都从眼前的数字接手。
  coast(speed, base = this.position) {
    const limit = Math.min(MAX_GLIDE, this.options.length * 0.55);
    const distance =
      Math.sign(speed) * Math.min(limit, Math.max(0, Math.abs(speed) - 0.0025) * 210);
    const target = Math.round(base + distance);
    const travel = Math.abs(target - this.position);
    this.glide(target, Math.min(860, 190 + travel * 89));
  }

  onWheel(event) {
    if (this.disabled || event.ctrlKey || this.root.dataset.dragging || !event.deltaY) return;
    event.preventDefault();
    const discrete = event.deltaMode !== 0 || Math.abs(event.deltaY) >= 80;
    const step = discrete ? Math.sign(event.deltaY) : event.deltaY / ROW;
    const previous = this.burst;
    const gap = event.timeStamp - (previous?.time ?? -Infinity);
    const same = gap < BURST_MS && previous.discrete === discrete && previous.step * step > 0;
    const count = same ? previous.count + 1 : 1;
    const speed = step / Math.max(16, gap);
    if (discrete) {
      // 只累计实体刻度，不能把尚未走完的惯性叠加到下一次输入。
      const base = (same ? previous.base : this.index) + step;
      this.burst = { time: event.timeStamp, step, discrete, count, base };
      if (count >= 3 && !still.matches) this.coast(speed, base);
      else this.glide(base, STEP_MS);
      return;
    }
    this.burst = { time: event.timeStamp, step, discrete, count };
    clearTimeout(this.snapTimer);
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.target = this.position + step;
    // 触控板通常自带惯性尾巴。只在高速输入突然结束时补滑，避免二次加速。
    this.snapTimer = setTimeout(() => {
      if (count >= 2 && Math.abs(step) > 0.2 && !still.matches) this.coast(speed);
      else this.glide(Math.round(this.position), STEP_MS);
    }, 48);
    this.move(this.target);
  }

  // 键盘操作不加动画：按多快就走多快。
  onKey(event) {
    if (this.disabled || event.ctrlKey || event.altKey || event.metaKey) return;
    if (this.burst) this.land();
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -3, PageDown: 3 };
    if (event.key in moves) this.spin(moves[event.key], { instant: true });
    else if (event.key === 'Home') this.pick(0);
    else if (event.key === 'End') this.pick(this.options.length - 1);
    else if (/^\d$/.test(event.key)) this.type(event.key, event.timeStamp);
    else return;
    event.preventDefault();
  }

  // 键入 2、1 就是 21；没有正好那一档时取最近的。
  type(digit, now) {
    const max = Math.max(...this.options.map((o) => o.value));
    const joined = now - this.typedAt < 1000 ? this.typed + digit : digit;
    this.typed = joined.length < 3 && Number(joined) <= max ? joined : digit;
    this.typedAt = now;
    const wanted = Number(this.typed);
    const distance = (o) => Math.abs(o.value - wanted);
    this.pick(
      this.options.reduce(
        (best, o, i) => (distance(o) < distance(this.options[best]) ? i : best),
        0,
      ),
    );
  }

  // 直接跳到某个数字，不算转圈，不带动小时。
  pick(found) {
    clearTimeout(this.snapTimer);
    this.snapTimer = 0;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (found !== wrap(this.index, this.options.length)) this.onTick();
    this.index = this.position = this.target = found;
    this.describe();
    this.render();
    this.onChange(this.value);
  }

  onPointerDown(event) {
    if (this.disabled || event.button !== 0) return;
    this.burst = null;
    const braking = this.moving;
    // 正在滑行时按住，就停在手下。
    clearTimeout(this.snapTimer);
    this.snapTimer = 0;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    const startY = event.clientY,
      startPosition = this.position;
    let moved = false,
      trail = [{ at: event.timeStamp, y: startY }];
    this.root.setPointerCapture(event.pointerId);
    this.root.dataset.dragging = 'true';
    const drag = (e) => {
      if (Math.abs(startY - e.clientY) > 3) moved = true;
      if (!moved) return;
      trail = [...trail.filter((p) => e.timeStamp - p.at < 125), { at: e.timeStamp, y: e.clientY }];
      this.move(startPosition + (startY - e.clientY) / ROW);
    };
    const drop = (e) => {
      for (const type of ['pointermove', 'pointerup', 'pointercancel'])
        this.root.removeEventListener(type, type === 'pointermove' ? drag : drop);
      delete this.root.dataset.dragging;
      if (!moved) {
        // 没拖动就是点击：点哪个数字，哪个转到中间；点中间的就是选它。
        if (braking) return this.glide(Math.round(this.position), STEP_MS);
        // 用实际投影后的行中心做命中测试，靠边的两行间距更小。
        const middle = this.items[wrap(this.index, this.items.length)];
        function distance(item) {
          const rect = item.getBoundingClientRect();
          return Math.abs(rect.top + rect.height / 2 - e.clientY);
        }
        const closest = this.items
          .filter((item) => Number(item.style.opacity) > 0.08)
          .reduce((a, b) => (distance(a) < distance(b) ? a : b), middle);
        const row =
          wrap(
            this.items.indexOf(closest) - this.items.indexOf(middle) + REACH,
            this.items.length,
          ) - REACH;
        const picked = e.type === 'pointerup';
        if (picked && !row) {
          this.onTick();
          this.onChange(this.value);
        }
        return this.glide(Math.round(this.position) + (picked ? row : 0), STEP_MS);
      }
      // 用实际移动区间估速度，松开事件在忙碌时可能晚到。
      const first = trail[0],
        last = trail.at(-1);
      const age = e.timeStamp - last.at;
      if (first === last || age > 95 || still.matches || e.type !== 'pointerup')
        return this.glide(this.index, STEP_MS);
      const elapsed = Math.max(16, last.at - first.at);
      this.coast(((first.y - last.y) / ROW / elapsed) * Math.min(1, (95 - age) / 45));
    };
    this.root.addEventListener('pointermove', drag);
    this.root.addEventListener('pointerup', drop);
    this.root.addEventListener('pointercancel', drop);
  }
}
