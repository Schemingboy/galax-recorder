// 轮盘选择器：一列选项上下滚动，居中的就是选中值。
// 支持鼠标滚轮、拖动、点击上下相邻项和键盘（↑↓、PageUp/PageDown、Home/End）。
// 读屏按 spinbutton 读出当前文字。
const ROW = 26;

export class Wheel {
  constructor(root, { label, onChange = () => {} }) {
    this.root = root;
    this.onChange = onChange;
    this.options = [];
    this.index = 0;
    this.disabled = false;
    root.classList.add('wheel');
    root.tabIndex = 0;
    root.setAttribute('role', 'spinbutton');
    root.setAttribute('aria-label', label);
    this.track = document.createElement('div');
    this.track.className = 'wheel-track';
    root.replaceChildren(this.track);
    this.wheelDelta = 0;
    root.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    root.addEventListener('keydown', (event) => this.onKey(event));
    root.addEventListener('pointerdown', (event) => this.onPointerDown(event));
  }

  setOptions(options, value) {
    // 拖动中不换选项，免得手下的位置跳走；松手后下一次刷新再同步。
    if (this.root.dataset.dragging) return;
    const same =
      options.length === this.options.length &&
      options.every((o, i) => o.value === this.options[i].value && o.text === this.options[i].text);
    this.options = options;
    if (!same) {
      this.track.replaceChildren(
        ...options.map((option, i) => {
          const item = document.createElement('div');
          item.className = 'wheel-item';
          item.dataset.index = String(i);
          item.textContent = option.text;
          return item;
        }),
      );
    }
    const found = options.findIndex((o) => o.value === value);
    this.select(found < 0 ? 0 : found, false, !same);
  }

  get value() {
    return this.options[this.index]?.value;
  }

  get text() {
    return this.options[this.index]?.text || '';
  }

  setDisabled(disabled) {
    this.disabled = !!disabled;
    this.root.setAttribute('aria-disabled', String(this.disabled));
    this.root.tabIndex = this.disabled ? -1 : 0;
  }

  select(index, notify = true, instant = false) {
    const next = Math.max(0, Math.min(this.options.length - 1, index));
    const changed = next !== this.index;
    this.index = next;
    if (instant) this.track.style.transition = 'none';
    this.track.style.transform = `translateY(${ROW * (1 - next)}px)`;
    if (instant) {
      this.track.getBoundingClientRect();
      this.track.style.transition = '';
    }
    for (const item of this.track.children)
      item.toggleAttribute('data-selected', Number(item.dataset.index) === next);
    this.root.setAttribute('aria-valuemin', '0');
    this.root.setAttribute('aria-valuemax', String(Math.max(0, this.options.length - 1)));
    this.root.setAttribute('aria-valuenow', String(next));
    this.root.setAttribute('aria-valuetext', this.text);
    if (changed && notify) this.onChange(this.value);
  }

  onWheel(event) {
    if (this.disabled) return;
    event.preventDefault();
    // 鼠标滚轮一格走一档；触控板给出连续小位移，累计到一行高度才走一档。
    this.wheelDelta += event.deltaMode === 1 ? event.deltaY * ROW : event.deltaY;
    if (Math.abs(this.wheelDelta) < ROW) return;
    const step = Math.sign(this.wheelDelta);
    this.wheelDelta = 0;
    this.select(this.index + step);
  }

  onKey(event) {
    if (this.disabled) return;
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -4, PageDown: 4 };
    let next;
    if (event.key in moves) next = this.index + moves[event.key];
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = this.options.length - 1;
    else return;
    event.preventDefault();
    this.select(next);
  }

  onPointerDown(event) {
    if (this.disabled || event.button !== 0) return;
    const startY = event.clientY,
      startIndex = this.index;
    let moved = false;
    this.root.setPointerCapture(event.pointerId);
    this.root.dataset.dragging = 'true';
    const move = (e) => {
      const offset = startY - e.clientY;
      if (Math.abs(offset) > 4) moved = true;
      if (moved) this.select(startIndex + Math.round(offset / ROW));
    };
    const up = (e) => {
      this.root.removeEventListener('pointermove', move);
      this.root.removeEventListener('pointerup', up);
      this.root.removeEventListener('pointercancel', up);
      delete this.root.dataset.dragging;
      // 没拖动就是点击：点上一行或下一行，就选那一行。
      if (!moved && e.type === 'pointerup') {
        const top = this.root.getBoundingClientRect().top;
        const row = Math.floor((e.clientY - top) / ROW);
        if (row === 0) this.select(this.index - 1);
        if (row === 2) this.select(this.index + 1);
      }
    };
    this.root.addEventListener('pointermove', move);
    this.root.addEventListener('pointerup', up);
    this.root.addEventListener('pointercancel', up);
  }
}
