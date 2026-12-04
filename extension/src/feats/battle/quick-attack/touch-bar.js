/**
 * 快捷攻击 · 触屏快捷条（feat 私有模块，单消费者）
 *
 * 移动端没有键盘，1-8 / Shift+1-8 的触屏入口：目标面板（城市/野怪/矿点/建筑等，见 index.js 的
 * QUICK_ATTACK_TARGETS）在场时，屏幕右侧浮出快捷按钮条——
 *   - 布局由 3×3 槽位（touchBarSlots，面板「按钮布局」可拖拽排布）决定：只渲染槽位里有数字的格子，
 *     全空的行/列不占空间（尺寸随内容自适应，所见即所得地变大变小）；
 *   - 单击 = 以对应预设编队发一波（等价按一下数字键）；
 *   - 长按 HOLD_MS（0.4s，按钮底部进度条走完）= 连发三波（先派预设编队、再补两波最小出征；
 *     触屏没有 Shift，长按是最自然的「加重」手势）；
 *   - 顶部把手拖动可挪位置，位置按 UID 命名空间落盘（与浮动图标位置同范式，换视口时夹回可见范围）；
 *   - 右下角斜纹手柄拖动可缩放按钮尺寸（聊天/地图浮窗同款 resize 交互），尺寸同样按账号落盘。
 *
 * 职责边界：本模块只产出 DOM 与手势，**不决定何时显示**（由 index.js 按 activePanel + 面板配置 touchBar
 * 三态驱动：auto=粗指针设备显示/on=始终/off=关闭），也**不发包**——点击经 onFire 回调回到 index.js 的
 * dispatchFire，与键盘共用同一条 attackFlow（归属分流、容量闸、切皮、节奏零差异）。
 *
 * DOM 生命周期跟 feat 的 run/pause：run 里 createTouchBar（惰性建 host）、pause 里 destroy（摘 host +
 * 清按压定时器），不常驻。手势判定（点按 vs 拖动 vs 长按）全部用 Pointer Events + setPointerCapture，
 * 触屏/鼠标同源；容器 touch-action:none 防拖动时带滚页面，按钮 touch-action:manipulation 防双击缩放。
 */
import { createLog } from '../../../core/log.js';
import { storage } from '../../../core/storage.js';
import { STORAGE_ROOT } from '../../../core/constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag 与 feat 同源，便于按 QUICK_ATTACK 过滤整场） */
const log = createLog('QUICK_ATTACK');

/** @type {string} 快捷条位置存储键（UID 命名空间；越界值由 clampBarPos 夹回，读写失败只降级为默认位） */
const BAR_POS_KEY = `${STORAGE_ROOT}.ui.qattackBarPos`;
/** @type {string} 按钮尺寸存储键（UID 命名空间；存 {n:边长px}，与位置同范式） */
const BAR_SIZE_KEY = `${STORAGE_ROOT}.ui.qattackBarSize`;

/** @type {number} 预设按钮默认边长（px）：40 兼顾紧凑与可点（WCAG 2.5.5 AAA 舒适值 44，
 * 2.5.8 AA 底线 24；快捷条是高频主操作且密排，默认取两者之间的 40，玩家可拖拽缩放） */
const BTN_PX = 40;
/** @type {number} 按钮边长缩放下限/上限（px）：下限 28 仍高于 WCAG AA 的 24，上限防整条盖屏 */
const MIN_BTN_PX = 28;
const MAX_BTN_PX = 56;
/** @type {number} 按钮网格间距（px） */
const GAP_PX = 6;
/** @type {number} 快捷条内边距（px） */
const PAD_PX = 6;
/** @type {number} 长按判三连阈值（ms）；测试可经 createTouchBar({holdMs}) 注入更短值 */
export const HOLD_MS = 400;
/** @type {number} 拖动起始阈值（px）：小于它视为手抖，不挪 bar */
const DRAG_SLOP_PX = 6;
/** @type {number} 默认贴边距（px） */
const EDGE_PX = 8;
/** @type {number} 预设数量（与键盘 1-8 同口径） */
const PRESET_COUNT = 8;
/** @type {number} 槽位行数（3×3 九宫格） */
const GRID_ROWS = 3;
/** @type {number} 槽位列数 */
const GRID_COLS = 3;
/** @type {number} 槽位总数 */
const SLOT_COUNT = GRID_ROWS * GRID_COLS;
/** @type {number} 把手高度（px，与 STYLE 的 .qb-grip height 对齐） */
const GRIP_H = 18;
/** @type {number} 把手与网格间距（px，与 STYLE 的 .qb-grip margin 对齐） */
const GRIP_GAP = 4;

/** @type {number[]} 默认槽位：只放常用的 1-3 一排（玩家可在面板「按钮布局」里拖入更多） */
export const DEFAULT_SLOTS = [1, 2, 3, 0, 0, 0, 0, 0, 0];

/**
 * 面板配置三态归一：非法值一律回 auto（「没配过」与「配错了」都按触屏自动判定，不静默关掉入口）。
 * @param {*} v 面板值（auto/on/off 或任意非法值）
 * @returns {'auto'|'on'|'off'} 归一后的显示档
 */
export function normalizeTouchBarMode(v) {
  return v === 'on' || v === 'off' ? v : 'auto';
}

/**
 * 槽位数组归一：固定 9 个位置，元素为预设号 1-8 或 0（空）；越界/重复/非数字一律归 0，
 * 全空（玩家把数字全拖进池子）回落默认布局——空布局等于入口消失，不如用「显示方式=关」表达。
 * @param {*} v 面板值（期望是长度 ≤9 的数组，容忍字符串数字等脏数据）
 * @returns {number[]} 新的 9 位数组（不与入参共享引用）
 */
export function normalizeTouchBarSlots(v) {
  const out = new Array(SLOT_COUNT).fill(0);
  if (Array.isArray(v)) {
    const seen = Object.create(null);
    for (let i = 0; i < SLOT_COUNT; i++) {
      const n = Math.floor(Number(v[i])) || 0;
      if (n >= 1 && n <= PRESET_COUNT && !seen[n]) {
        out[i] = n;
        seen[n] = 1;
      }
    }
  }
  return out.some(function (n) {
    return n;
  })
    ? out
    : DEFAULT_SLOTS.slice();
}

/**
 * 把快捷条左上角坐标夹回视口内（整条可见；视口小于 bar 时钉在左上 0,0）。
 * @param {{x:number, y:number}} pos 期望位置
 * @param {number} viewW 视口宽
 * @param {number} viewH 视口高
 * @param {number} barW bar 宽
 * @param {number} barH bar 高
 * @returns {{x:number, y:number}} 夹回后的坐标（取整）
 */
export function clampBarPos(pos, viewW, viewH, barW, barH) {
  return {
    x: Math.max(0, Math.min(Math.round(pos.x), viewW - barW)),
    y: Math.max(0, Math.min(Math.round(pos.y), viewH - barH)),
  };
}

/**
 * 默认位置：贴右侧、垂直居中（避开游戏面板底部的主操作按钮区）。
 * @param {number} viewW 视口宽
 * @param {number} viewH 视口高
 * @param {number} barW bar 宽
 * @param {number} barH bar 高
 * @returns {{x:number, y:number}}
 */
export function defaultBarPos(viewW, viewH, barW, barH) {
  return clampBarPos(
    { x: viewW - barW - EDGE_PX, y: (viewH - barH) / 2 },
    viewW,
    viewH,
    barW,
    barH,
  );
}

/**
 * 有效行列：只保留有数字的槽位行/列（全空的行列不渲染，格子按剩余行列紧凑排列）。
 * @param {number[]} list 归一后的 9 位槽位数组
 * @returns {{rows:number[], cols:number[]}} 行/列下标（升序）
 */
function layoutOf(list) {
  const rows = [];
  const cols = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      if (list[r * GRID_COLS + c]) {
        if (rows.indexOf(r) === -1) rows.push(r);
        if (cols.indexOf(c) === -1) cols.push(c);
      }
    }
  }
  return { rows: rows, cols: cols };
}

/**
 * 按有效行列算条体尺寸（与 STYLE 的盒模型对齐：padding + 按钮 + 间距 + 边框；含把手行）。
 * @param {{rows:number[], cols:number[]}} layout 有效行列
 * @param {number} [btnPx] 按钮边长（缺省 BTN_PX）
 * @returns {{w:number, h:number}}
 */
function sizeOf(layout, btnPx) {
  const n = btnPx || BTN_PX;
  const w = PAD_PX * 2 + layout.cols.length * n + Math.max(0, layout.cols.length - 1) * GAP_PX + 2;
  const h =
    PAD_PX * 2 +
    GRIP_H +
    GRIP_GAP +
    layout.rows.length * n +
    Math.max(0, layout.rows.length - 1) * GAP_PX +
    2;
  return { w: w, h: h };
}

/** @type {string} shadow 内样式（独立 host，不继承页面/面板样式；深色观感与面板一致） */
const STYLE = `
  :host { all: initial; }
  .qb {
    box-sizing: border-box;
    position: relative;
    padding: ${PAD_PX + GRIP_H + GRIP_GAP}px ${PAD_PX}px ${PAD_PX}px;
    background: rgba(16, 22, 30, .94);
    border: 1px solid rgba(94, 179, 232, .3);
    border-radius: 12px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, .5);
    font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
    user-select: none;
    -webkit-user-select: none;
    touch-action: none;
  }
  /* 把手绝对定位：不参与条宽计算（条宽只看按钮网格），文案超宽时省略号截断 */
  .qb-grip {
    position: absolute;
    left: ${PAD_PX}px;
    right: ${PAD_PX}px;
    top: ${PAD_PX}px;
    height: ${GRIP_H}px;
    border-radius: 6px;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 4px;
    overflow: hidden;
    padding: 0 2px;
    font-size: 10px;
    font-weight: 500;
    letter-spacing: .5px;
    color: #7d8ca0;
    cursor: grab;
    white-space: nowrap;
  }
  .qb-grip > span:first-child { flex: 0 0 auto; }
  .qb-grip > span:last-child {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .qb.dragging .qb-grip { cursor: grabbing; }
  .qb.dragging { opacity: .85; }
  .qb-grid {
    display: grid;
    gap: ${GAP_PX}px;
    width: 100%;
  }
  .qb-btn {
    position: relative;
    width: 100%;
    height: var(--qb-btn, ${BTN_PX}px);
    margin: 0;
    padding: 0;
    border: 0;
    border-radius: 9px;
    background: #232d3a;
    color: #e8eef7;
    font-weight: 700;
    font-family: system-ui, sans-serif;
    font-size: calc(var(--qb-btn, ${BTN_PX}px) * 0.36);
    line-height: 1;
    overflow: hidden;
    cursor: pointer;
    touch-action: manipulation;
    -webkit-tap-highlight-color: transparent;
  }
  .qb-btn:active { background: #2e3b4c; }
  .qb-hold {
    position: absolute;
    left: 0;
    bottom: 0;
    width: 0;
    height: 3px;
    border-radius: 2px;
    background: #5eb3e8;
  }
  .qb-btn.holding .qb-hold { width: 100%; transition: width ${HOLD_MS}ms linear; }
  .qb-hole { height: var(--qb-btn, ${BTN_PX}px); }
  /* 右下角缩放手柄：聊天/地图浮窗同款 resize 手势，拖动改按钮边长（尺寸写 --qb-btn） */
  .qb-resize {
    position: absolute;
    right: 1px;
    bottom: 1px;
    width: 14px;
    height: 14px;
    border-radius: 0 0 11px 0;
    background: linear-gradient(135deg, transparent 52%, rgba(125, 140, 160, .85) 52%);
    cursor: nwse-resize;
    touch-action: none;
  }
`;

/**
 * 创建触屏快捷条实例（惰性建 DOM；一个 feat 实例只建一个）。
 * @param {{onFire: (digit:number, triple:boolean) => void, holdMs?: number, slots?: number[]}} opts
 *   触发回调、长按阈值注入与初始槽位（缺省 DEFAULT_SLOTS）
 * @returns {{show: () => void, hide: () => void, destroy: () => void, setSlots: (slots:number[]) => void}}
 *   显隐、销毁与布局热更接口
 */
export function createTouchBar(opts) {
  const onFire = opts && opts.onFire;
  const holdMs = opts && typeof opts.holdMs === 'number' ? opts.holdMs : HOLD_MS;

  /** @type {number[]} 当前槽位（9 位，0=空） */
  let slots = normalizeTouchBarSlots(opts && opts.slots);
  /** @type {{rows:number[], cols:number[]}} 当前有效行列（尺寸与渲染共用） */
  let layout = layoutOf(slots);
  /** @type {number} 当前按钮边长（px；右下角手柄拖拽改，随尺寸盘恢复） */
  let btnPx = BTN_PX;

  /** @type {HTMLElement|null} 覆盖层 host（fixed 定位；null=未建/已销毁） */
  let host = null;
  /** @type {ShadowRoot|null} shadow 根 */
  let root = null;
  /** @type {HTMLElement|null} 条容器（拖动 class 挂这里） */
  let bar = null;
  /** @type {HTMLElement|null} 顶部拖动把手 */
  let grip = null;
  /** @type {HTMLElement|null} 右下角缩放手柄 */
  let rzEl = null;
  /** @type {HTMLElement[]} 当前渲染出的数字按钮 */
  let btns = [];
  /** @type {boolean} 当前是否显示（幂等守卫） */
  let visible = false;
  /** @type {{x:number, y:number}|null} 当前左上角坐标；null=未定位（首次 show 落默认位） */
  let pos = null;
  /** @type {boolean} 用户拖过 = 读盘结果不再覆盖当前位置 */
  let posDirty = false;
  /** @type {Map<number, {digit:number, fired:boolean, timer:number}>} pointerId -> 按压态 */
  const presses = new Map();
  /** @type {{pid:number, sx:number, sy:number, ox:number, oy:number, moved:boolean}|null} 把手拖动态 */
  let drag = null;
  /** @type {{pid:number, sx:number, sy:number, start:number, moved:boolean}|null} 缩放拖拽态 */
  let rz = null;
  /** @type {boolean} 用户已手动调过尺寸 = 读盘结果不再覆盖当前值 */
  let sizeDirty = false;

  /** bar 实际尺寸（未布局时按槽位计算，避免首帧读 0） */
  function barSize() {
    if (host && host.offsetWidth) return { w: host.offsetWidth, h: host.offsetHeight };
    return sizeOf(layout, btnPx);
  }

  /** 把当前 pos 写进 host 的 left/top */
  function applyPos() {
    if (!host || !pos) return;
    host.style.left = pos.x + 'px';
    host.style.top = pos.y + 'px';
  }

  /** 位置落盘（失败只降级为「下次回默认位」，不弹错） */
  function writePos() {
    if (!pos) return;
    storage.set(BAR_POS_KEY, { x: pos.x, y: pos.y }).catch((err) => {
      log.warn('write touch bar pos failed: %s', err && err.message);
    });
  }

  /** 读位置（异步；用户已拖动/已销毁则丢弃本次结果） */
  function loadPos() {
    storage
      .get(BAR_POS_KEY)
      .then((v) => {
        if (posDirty || !host || !v || typeof v.x !== 'number' || typeof v.y !== 'number') return;
        const s = barSize();
        pos = clampBarPos(v, window.innerWidth, window.innerHeight, s.w, s.h);
        if (visible) applyPos();
      })
      .catch((err) => {
        log.warn('read touch bar pos failed: %s', err && err.message);
      });
  }

  /** 尺寸落盘（失败只降级为「下次回默认尺寸」，不弹错） */
  function writeSize() {
    storage.set(BAR_SIZE_KEY, { n: btnPx }).catch((err) => {
      log.warn('write touch bar size failed: %s', err && err.message);
    });
  }

  /**
   * 把当前 btnPx 写进 CSS 变量（host 继承进 shadow）并按新尺寸夹回视口。
   * host 未建时只留内存值，build 时再写入。
   */
  function applyBtnSize() {
    if (!host) return;
    host.style.setProperty('--qb-btn', btnPx + 'px');
    if (!pos) return;
    const s = barSize();
    pos = clampBarPos(pos, window.innerWidth, window.innerHeight, s.w, s.h);
    if (visible) applyPos();
  }

  /** 读尺寸（异步；用户已手动调过/已销毁则丢弃本次结果） */
  function loadSize() {
    storage
      .get(BAR_SIZE_KEY)
      .then((v) => {
        if (sizeDirty || !v || typeof v.n !== 'number') return;
        const n = Math.max(MIN_BTN_PX, Math.min(MAX_BTN_PX, Math.round(v.n)));
        if (n === btnPx) return;
        btnPx = n;
        applyBtnSize();
      })
      .catch((err) => {
        log.warn('read touch bar size failed: %s', err && err.message);
      });
  }

  /** 清掉全部按压定时器与进度态（hide/destroy 共用） */
  function clearPresses() {
    presses.forEach((st) => clearTimeout(st.timer));
    presses.clear();
    btns.forEach((b) => b.classList.remove('holding'));
  }

  /** 触发一次发车（按钮动作的最后一跳；异常只 warn，不让手势链带着异常退出） */
  function fire(digit, triple) {
    try {
      onFire(digit, triple);
    } catch (err) {
      log.warn('touch bar fire threw. digit=%d;triple=%s', digit, triple ? 1 : 0, err);
    }
  }

  /** 按钮按下：起长按计时（到点=三连）；抬起未到点=单击 */
  function onBtnDown(e) {
    if (!visible || !e || e.pointerId == null) return;
    const btn = e.currentTarget;
    const digit = Number(btn.getAttribute('data-n'));
    if (!digit) return;
    if (e.cancelable) e.preventDefault();
    const pid = e.pointerId;
    if (presses.has(pid)) return;
    try {
      if (btn.setPointerCapture) btn.setPointerCapture(pid);
    } catch (err) {
      /* 合成事件/老内核无捕获能力：不致命，抬起事件仍会落在按钮上 */
    }
    const st = {
      digit,
      fired: false,
      timer: setTimeout(() => {
        if (presses.get(pid) !== st) return;
        st.fired = true;
        btn.classList.remove('holding');
        fire(digit, true);
      }, holdMs),
    };
    presses.set(pid, st);
    btn.classList.add('holding');
  }

  /** 按钮抬起：未到长按阈值即单击；到点已发三连则不再补单发 */
  function onBtnUp(e) {
    if (!e || e.pointerId == null) return;
    const st = presses.get(e.pointerId);
    if (!st) return;
    presses.delete(e.pointerId);
    clearTimeout(st.timer);
    e.currentTarget.classList.remove('holding');
    if (!st.fired) fire(st.digit, false);
  }

  /** 按压被系统取消（来电/手势接管）：只清理，不发车 */
  function onBtnCancel(e) {
    if (!e || e.pointerId == null) return;
    const st = presses.get(e.pointerId);
    if (!st) return;
    presses.delete(e.pointerId);
    clearTimeout(st.timer);
    e.currentTarget.classList.remove('holding');
  }

  /** 把手按下：开始拖动（锚点记 bar 当前坐标） */
  function onGripDown(e) {
    if (!e || e.pointerId == null || drag) return;
    if (e.cancelable) e.preventDefault();
    drag = {
      pid: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: pos ? pos.x : 0,
      oy: pos ? pos.y : 0,
      moved: false,
    };
    try {
      if (grip.setPointerCapture) grip.setPointerCapture(e.pointerId);
    } catch (err) {
      /* 同按钮：无捕获不致命 */
    }
    bar.classList.add('dragging');
  }

  /** 把手移动：越过手抖阈值后按位移改坐标（夹回视口内） */
  function onGripMove(e) {
    if (!drag || !e || e.pointerId !== drag.pid) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < DRAG_SLOP_PX) return;
    drag.moved = true;
    posDirty = true;
    const s = barSize();
    pos = clampBarPos(
      { x: drag.ox + dx, y: drag.oy + dy },
      window.innerWidth,
      window.innerHeight,
      s.w,
      s.h,
    );
    applyPos();
  }

  /** 把手抬起：真拖动过才落盘（纯点按把手不写盘） */
  function onGripUp(e) {
    if (!drag || !e || e.pointerId !== drag.pid) return;
    const moved = drag.moved;
    drag = null;
    bar.classList.remove('dragging');
    if (moved) writePos();
  }

  /** 缩放手柄按下：记住起点与当前边长 */
  function onRzDown(e) {
    if (!e || e.pointerId == null || rz) return;
    if (e.cancelable) e.preventDefault();
    rz = { pid: e.pointerId, sx: e.clientX, sy: e.clientY, start: btnPx, moved: false };
    try {
      if (rzEl.setPointerCapture) rzEl.setPointerCapture(e.pointerId);
    } catch (err) {
      /* 无捕获不致命：手柄仍能收到冒泡的 move/up */
    }
  }

  /** 缩放手柄移动：按位移均值缩放边长（下限保可点、上限防盖屏），实时重排并夹回视口 */
  function onRzMove(e) {
    if (!rz || !e || e.pointerId !== rz.pid) return;
    const dx = e.clientX - rz.sx;
    const dy = e.clientY - rz.sy;
    if (!rz.moved) {
      if (Math.abs(dx) + Math.abs(dy) < DRAG_SLOP_PX) return;
      rz.moved = true;
      sizeDirty = true;
    }
    if (e.cancelable) e.preventDefault();
    const next = Math.max(MIN_BTN_PX, Math.min(MAX_BTN_PX, rz.start + Math.round((dx + dy) / 2)));
    if (next === btnPx) return;
    btnPx = next;
    applyBtnSize();
  }

  /** 缩放手柄抬起：真缩放变更过才落盘（纯点按不写盘） */
  function onRzUp(e) {
    if (!rz || !e || e.pointerId !== rz.pid) return;
    const moved = rz.moved;
    rz = null;
    if (moved) writeSize();
  }

  /** 视口变化：夹回可见范围（横竖屏切换、地址栏伸缩） */
  function onResize() {
    if (!host || !pos) return;
    const s = barSize();
    pos = clampBarPos(pos, window.innerWidth, window.innerHeight, s.w, s.h);
    if (visible) applyPos();
  }

  /**
   * 网格 HTML：按有效行列渲染（全空行列已裁掉）；空槽位用等宽占位（保持网格对齐）。
   * 按钮 data-n = 预设号本身（槽位可以乱序，数字才是发包依据）。
   * @returns {string}
   */
  function gridHTML() {
    let cells = '';
    for (let r = 0; r < layout.rows.length; r++) {
      for (let c = 0; c < layout.cols.length; c++) {
        const v = slots[layout.rows[r] * GRID_COLS + layout.cols[c]];
        cells += v
          ? `<button class="qb-btn" type="button" data-n="${v}" ` +
            `aria-label="预设 ${v}：单击发一波兵，长按三连">${v}<span class="qb-hold"></span></button>`
          : '<span class="qb-hole" aria-hidden="true"></span>';
      }
    }
    return (
      `<div class="qb-grid" style="grid-template-columns:repeat(${layout.cols.length}, var(--qb-btn, ${BTN_PX}px))">` +
      `${cells}</div>`
    );
  }

  /** 惰性建 DOM：host + shadow + 条体，一次绑好全部手势 */
  function build() {
    host = document.createElement('div');
    host.id = 'pocketcc-qattack-host';
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;z-index:2147483644;display:none;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML =
      `<style>${STYLE}</style>` +
      `<div class="qb"><div class="qb-grip" title="按住拖动可挪位置"><span>⣿</span>` +
      `<span>长按三连</span></div>` +
      gridHTML() +
      `<div class="qb-resize" aria-hidden="true"></div></div>`;
    bar = root.querySelector('.qb');
    grip = root.querySelector('.qb-grip');
    rzEl = root.querySelector('.qb-resize');
    btns = Array.prototype.slice.call(root.querySelectorAll('.qb-btn'));
    btns.forEach((btn) => {
      btn.addEventListener('pointerdown', onBtnDown);
      btn.addEventListener('pointerup', onBtnUp);
      btn.addEventListener('pointercancel', onBtnCancel);
    });
    grip.addEventListener('pointerdown', onGripDown);
    grip.addEventListener('pointermove', onGripMove);
    grip.addEventListener('pointerup', onGripUp);
    grip.addEventListener('pointercancel', onGripUp);
    if (rzEl) {
      rzEl.addEventListener('pointerdown', onRzDown);
      rzEl.addEventListener('pointermove', onRzMove);
      rzEl.addEventListener('pointerup', onRzUp);
      rzEl.addEventListener('pointercancel', onRzUp);
    }
    host.style.setProperty('--qb-btn', btnPx + 'px');
    document.body.appendChild(host);
  }

  /** 摘掉 DOM 与引用（不动 pos/位置盘；window resize 监听留着复用） */
  function teardown() {
    clearPresses();
    drag = null;
    rz = null;
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    root = null;
    bar = null;
    grip = null;
    rzEl = null;
    btns = [];
    visible = false;
  }

  /** 显示（幂等；首次显示落默认位，此后沿用上次坐标） */
  function show() {
    if (!host) build();
    if (visible) return;
    visible = true;
    host.style.display = 'block';
    const s = barSize();
    if (!pos) pos = defaultBarPos(window.innerWidth, window.innerHeight, s.w, s.h);
    pos = clampBarPos(pos, window.innerWidth, window.innerHeight, s.w, s.h);
    applyPos();
  }

  /** 隐藏（幂等；进行中的按压一并作废——面板期间消失再出现的半截长按不能补发） */
  function hide() {
    if (!visible) return;
    visible = false;
    clearPresses();
    if (host) host.style.display = 'none';
  }

  /**
   * 布局热更（面板拖拽排布后调用）：槽位变了就按新行列重渲染；
   * 显示中重建 DOM 保持显示态，位置按新尺寸夹回视口（尺寸可能缩小或变大）。
   * @param {number[]} next 新的 9 位槽位
   */
  function setSlots(next) {
    const norm = normalizeTouchBarSlots(next);
    if (norm.join(',') === slots.join(',')) return;
    slots = norm;
    layout = layoutOf(slots);
    if (!host) return;
    const wasVisible = visible;
    teardown();
    if (wasVisible) show();
    else if (pos) {
      const s = sizeOf(layout, btnPx);
      pos = clampBarPos(pos, window.innerWidth, window.innerHeight, s.w, s.h);
    }
  }

  /** 销毁：摘 host、清定时器与监听（pause 调用；位置坐标保留在内存，resume 重建后沿用） */
  function destroy() {
    teardown();
    window.removeEventListener('resize', onResize);
  }

  window.addEventListener('resize', onResize);
  loadPos();
  loadSize();
  return { show: show, hide: hide, destroy: destroy, setSlots: setSlots };
}
