// 滚筒：一圈数字绕成圆柱，居中的就是选中值，上下都能一直转下去。
// 支持鼠标滚轮、拖动甩动、点上下相邻的数字、键盘（↑↓、PageUp/PageDown、Home/End、直接键入数字）。
// 手感参考 iOS 时间滚筒和开源的 react-wheel-picker；扩展不带 React，所以自己实现。
const ROW = 26;
const ANGLE = 22;
const RADIUS = ROW / 2 / Math.tan((ANGLE * Math.PI) / 360);
const REACH = 3;
// 松手后滑行的时间常数和最多滑过的格数：够顺手，又不会甩过头。
const GLIDE_MS = 110;
const STEP_MS = 55;
const MAX_GLIDE = 8;
const still = matchMedia('(prefers-reduced-motion: reduce)');
const wrap = (index, size) => ((index % size) + size) % size;

export class Wheel {
  // onTurn(±1)：转过一整圈（从最后一个到第一个，或反过来），用来让分钟带动小时。
  constructor(root, { label, options, onChange = () => {}, onTurn = () => {} }) {
    this.root = root;
    this.options = options;
    this.onChange = onChange;
    this.onTurn = onTurn;
    this.position = 0;
    this.target = 0;
    // 不取余的格数：-1 和 11 在 12 格的滚筒上是同一个数字，但差一整圈。
    this.index = 0;
    this.frame = 0;
    this.notch = 0;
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
    this.cylinder.style.transform = `translateZ(${-RADIUS}px)`;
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
    return !!this.frame || !!this.root.dataset.dragging;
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
  spin(steps, { instant = false } = {}) {
    this.glide(Math.round(this.target) + steps, instant ? 0 : STEP_MS);
  }

  // 主按钮按下时滚筒可能还在滑：立即停到它要去的数字。
  land() {
    if (this.frame) this.glide(this.target, 0);
  }

  glide(target, time) {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.target = target;
    if (!time || still.matches || document.hidden) return this.move(target);
    let last = performance.now();
    const tick = (now) => {
      // 按经过的时间逼近目标：不同刷新率手感一致，最后准确停在格子上。
      const rest = (this.target - this.position) * Math.exp(-Math.max(0, now - last) / time);
      last = now;
      this.frame = Math.abs(rest) < 0.004 ? 0 : requestAnimationFrame(tick);
      this.move(this.frame ? this.target - rest : this.target);
    };
    this.frame = requestAnimationFrame(tick);
  }

  move(position) {
    this.position = position;
    const next = Math.round(position);
    if (next !== this.index) {
      const size = this.options.length;
      const turns = Math.floor(next / size) - Math.floor(this.index / size);
      this.index = next;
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
    for (let i = -REACH; i <= REACH; i++) {
      const index = center + i,
        // 每个元素固定跟一格走，滚动时只有转到背面的那个换数字。
        item = this.items[wrap(index, this.items.length)],
        offset = index - this.position,
        text = this.options[wrap(index, this.options.length)].text;
      if (item.textContent !== text) item.textContent = text;
      item.style.transform = `rotateX(${-offset * ANGLE}deg) translateZ(${RADIUS}px)`;
      item.style.opacity = String(Math.max(0, 1 - Math.abs(offset) * 0.36));
      item.toggleAttribute('data-selected', i === 0);
    }
  }

  onWheel(event) {
    if (this.disabled) return;
    event.preventDefault();
    // 鼠标滚轮一格走一档；触控板给出连续小位移，累计到一行高度才走一档。
    this.notch += event.deltaMode === 1 ? event.deltaY * ROW : event.deltaY;
    if (Math.abs(this.notch) < ROW) return;
    const step = Math.sign(this.notch);
    this.notch = 0;
    this.spin(step);
  }

  // 键盘操作不加动画：按多快就走多快。
  onKey(event) {
    if (this.disabled || event.ctrlKey || event.altKey || event.metaKey) return;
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
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.index = this.position = this.target = found;
    this.describe();
    this.render();
    this.onChange(this.value);
  }

  onPointerDown(event) {
    if (this.disabled || event.button !== 0) return;
    // 正在滑行时按住，就停在手下。
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    const startY = event.clientY,
      startPosition = this.position;
    let moved = false,
      trail = [];
    this.root.setPointerCapture(event.pointerId);
    this.root.dataset.dragging = 'true';
    const drag = (e) => {
      if (Math.abs(startY - e.clientY) > 3) moved = true;
      if (!moved) return;
      trail = [...trail.filter((p) => e.timeStamp - p.at < 80), { at: e.timeStamp, y: e.clientY }];
      this.move(startPosition + (startY - e.clientY) / ROW);
    };
    const drop = (e) => {
      for (const type of ['pointermove', 'pointerup', 'pointercancel'])
        this.root.removeEventListener(type, type === 'pointermove' ? drag : drop);
      delete this.root.dataset.dragging;
      if (!moved) {
        // 没拖动就是点击：点哪个数字，哪个转到中间；点中间的就是选它。
        const box = this.root.getBoundingClientRect();
        const row = Math.round((e.clientY - box.top - box.height / 2) / ROW);
        const picked = e.type === 'pointerup';
        if (picked && !row) this.onChange(this.value);
        return this.glide(Math.round(this.position) + (picked ? row : 0), STEP_MS);
      }
      const first = trail[0];
      const elapsed = first ? e.timeStamp - first.at : 0;
      const speed = elapsed > 8 ? (first.y - e.clientY) / ROW / elapsed : 0;
      const slide = Math.max(-MAX_GLIDE, Math.min(MAX_GLIDE, speed * GLIDE_MS));
      this.glide(Math.round(this.position + slide), GLIDE_MS);
    };
    this.root.addEventListener('pointermove', drag);
    this.root.addEventListener('pointerup', drop);
    this.root.addEventListener('pointercancel', drop);
  }
}
