// 快捷战斗触屏快捷条：槽位归一/位置夹取纯函数 + DOM 手势（单击单发/长按三连/取消不发/destroy 摘净）
// 与槽位渲染（默认 1-3、空行空列裁剪、setSlots 热更）。
// DOM 与存储桥走最小桩（同 tests/core/ui/welcome.test.js 的假 bridge 范式，不引 DOM 库）：
// storage.js 的 import 链有 window 副作用，先桩全局再动态 import；touch-bar 内部惰性建 host，
// 桩的 innerHTML setter 需要按 HTML 里的 data-n 动态生成按钮（渲染已从固定 8 个改为按槽位裁剪）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { NS, STORAGE_ROOT } from '../../extension/src/core/constants.js';

const messageHandlers = [];
/** @type {Map<string, *>} 字面键（含 UID 前缀）-> 值 */
const fakeStore = new Map();

globalThis.window = globalThis.window || {
  addEventListener(type, fn) {
    if (type === 'message') messageHandlers.push(fn);
  },
  removeEventListener() {},
  innerWidth: 360,
  innerHeight: 640,
  location: { href: '' },
  document: {},
  postMessage(msg) {
    if (!msg || msg.__ns !== NS || msg.dir !== 'main->bridge') return;
    queueMicrotask(() => {
      const data = { __ns: NS, dir: 'bridge->main', id: msg.id };
      if (msg.op === 'get') data.result = fakeStore.get(msg.key);
      else if (msg.op === 'set') fakeStore.set(msg.key, msg.value);
      else if (msg.op === 'remove') fakeStore.delete(msg.key);
      for (const h of messageHandlers) h({ source: globalThis.window, data });
    });
  },
};

/** @type {object[]} 已挂到 body 的节点（等价「浮层是否在场」） */
const mountedHosts = [];

/** @param {string} tag @returns {object} 最小元素桩 */
function fakeEl(tag) {
  const el = {
    tagName: tag,
    id: '',
    style: {
      setProperty(k, v) {
        this[k] = v;
      },
    },
    attrs: {},
    children: [],
    parentNode: null,
    listeners: {},
    _class: new Set(),
    _btns: [],
    classList: {
      add(c) {
        el._class.add(c);
      },
      remove(c) {
        el._class.delete(c);
      },
      contains(c) {
        return el._class.has(c);
      },
    },
    addEventListener(type, fn) {
      (el.listeners[type] || (el.listeners[type] = [])).push(fn);
    },
    removeEventListener() {},
    setPointerCapture() {},
    getAttribute(k) {
      return el.attrs[k] != null ? el.attrs[k] : null;
    },
    setAttribute(k, v) {
      el.attrs[k] = v;
    },
    attachShadow() {
      const bar = fakeEl('div');
      const grip = fakeEl('div');
      const rz = fakeEl('div');
      el._bar = bar;
      el._grip = grip;
      el._rz = rz;
      return {
        set innerHTML(v) {
          el._html = v;
          // 渲染已按槽位裁剪：按钮从 HTML 的 data-n 解析（不是固定 8 个）
          const btns = [];
          const re = /data-n="(\d+)"/g;
          let m;
          while ((m = re.exec(v))) {
            const b = fakeEl('button');
            b.attrs['data-n'] = m[1];
            btns.push(b);
          }
          el._btns = btns;
        },
        get innerHTML() {
          return el._html || '';
        },
        querySelector(sel) {
          if (sel === '.qb') return bar;
          if (sel === '.qb-grip') return grip;
          if (sel === '.qb-resize') return rz;
          return null;
        },
        querySelectorAll(sel) {
          return sel === '.qb-btn' ? el._btns : [];
        },
      };
    },
    appendChild(c) {
      c.parentNode = el;
      el.children.push(c);
    },
    removeChild(c) {
      const i = el.children.indexOf(c);
      if (i >= 0) el.children.splice(i, 1);
      c.parentNode = null;
    },
    offsetWidth: 0,
    offsetHeight: 0,
  };
  return el;
}

globalThis.document = globalThis.document || {
  createElement: (tag) => fakeEl(tag),
  body: {
    // 真 DOM 的 appendChild 会回填 parentNode（destroy 靠它摘 host）
    appendChild(node) {
      node.parentNode = this;
      mountedHosts.push(node);
    },
    removeChild(node) {
      const i = mountedHosts.indexOf(node);
      if (i >= 0) mountedHosts.splice(i, 1);
      node.parentNode = null;
    },
  },
};

const { setNamespace } = await import('../../extension/src/core/storage.js');
const {
  createTouchBar,
  normalizeTouchBarMode,
  normalizeTouchBarSlots,
  clampBarPos,
  defaultBarPos,
  DEFAULT_SLOTS,
  HOLD_MS,
} = await import('../../extension/src/feats/battle/quick-attack/touch-bar.js');

setNamespace('pocketcc.u1.');

/** 派发一个假 PointerEvent 给元素 */
function fire(el, type, props) {
  const evt = {
    type,
    pointerId: 1,
    cancelable: true,
    currentTarget: el,
    clientX: 0,
    clientY: 0,
    preventDefault() {},
    ...props,
  };
  for (const fn of el.listeners[type] || []) fn(evt);
}

/** 取 host 内渲染出的按钮（渲染时按槽位生成） */
function btnsOf(host) {
  return host._btns;
}

/** 按预设号找按钮 */
function btnOf(host, digit) {
  return btnsOf(host).find((b) => b.getAttribute('data-n') === String(digit));
}

test('normalizeTouchBarMode: on/off 直通，其余（含未配置）回落 auto', () => {
  assert.equal(normalizeTouchBarMode('on'), 'on');
  assert.equal(normalizeTouchBarMode('off'), 'off');
  assert.equal(normalizeTouchBarMode('auto'), 'auto');
  assert.equal(normalizeTouchBarMode(undefined), 'auto');
  assert.equal(normalizeTouchBarMode('bogus'), 'auto');
});

test('normalizeTouchBarSlots: 固定 9 位、越界/重复归 0、全空回落默认、不共享引用', () => {
  assert.deepEqual(normalizeTouchBarSlots(undefined), DEFAULT_SLOTS);
  assert.deepEqual(normalizeTouchBarSlots([1, 2, 3]), [1, 2, 3, 0, 0, 0, 0, 0, 0]);
  // 越界（9）、重复（2 出现两次）、字符串数字（'4'）与负数
  assert.deepEqual(normalizeTouchBarSlots([9, 2, 2, '4', -1]), [0, 2, 0, 4, 0, 0, 0, 0, 0]);
  // 全空（玩家把数字全拖进池子）→ 回落默认，不让入口静默消失
  assert.deepEqual(normalizeTouchBarSlots([0, 0, 0, 0, 0, 0, 0, 0, 0]), DEFAULT_SLOTS);
  // 不与 DEFAULT_SLOTS 共享引用
  const out = normalizeTouchBarSlots(undefined);
  out[0] = 9;
  assert.equal(DEFAULT_SLOTS[0], 1);
});

test('clampBarPos/defaultBarPos: 夹回视口、默认贴右居中', () => {
  // 示例尺寸 158×80（任意 bar 尺寸的夹取行为）
  assert.deepEqual(clampBarPos({ x: -20, y: -8 }, 360, 640, 158, 80), { x: 0, y: 0 });
  assert.deepEqual(clampBarPos({ x: 999, y: 999 }, 360, 640, 158, 80), { x: 202, y: 560 });
  // 视口比 bar 还窄：宽钉左上 0，高仍可落在 20（100-80）
  assert.deepEqual(clampBarPos({ x: 20, y: 20 }, 100, 100, 158, 80), { x: 0, y: 20 });
  // 默认贴右居中
  assert.deepEqual(defaultBarPos(360, 640, 158, 80), { x: 194, y: 280 });
});

test('show/hide/destroy：默认槽位只渲染 1-3，host 挂载与摘除', () => {
  const bar = createTouchBar({ onFire() {} });
  bar.show();
  assert.equal(mountedHosts.length, 1);
  const host = mountedHosts[0];
  assert.equal(host.id, 'pocketcc-qattack-host');
  assert.equal(host.style.display, 'block');
  // 默认 [1,2,3,0...]：只有 3 个按钮（不是 8 个）
  assert.deepEqual(
    btnsOf(host).map((b) => b.getAttribute('data-n')),
    ['1', '2', '3'],
  );
  // 默认贴右：innerWidth 360、bar 宽 146（3 列 × 40）→ left 206
  assert.equal(host.style.left, '206px');
  bar.hide();
  assert.equal(host.style.display, 'none');
  bar.show();
  assert.equal(host.style.display, 'block');
  bar.destroy();
  assert.equal(mountedHosts.length, 0);
});

test('槽位裁剪：空行空列不渲染，尺寸随内容收缩', () => {
  // 只占 (1,1)=5 与 (2,2)=8：有效行 [1,2]、有效列 [1,2] → 渲染 2×2（2 个空占位）
  const bar = createTouchBar({ onFire() {}, slots: [0, 0, 0, 0, 5, 0, 0, 0, 8] });
  bar.show();
  const host = mountedHosts[0];
  assert.deepEqual(
    btnsOf(host).map((b) => b.getAttribute('data-n')),
    ['5', '8'],
  );
  // 2 列宽 = 6*2 + 40*2 + 6 + 2 = 100 → left = 360 - 100 - 8 = 252
  assert.equal(host.style.left, '252px');
  // 网格里应有 2 个空占位（4 格 - 2 个数字）；只数真实占位 span，排除 STYLE 里的 .qb-hole 选择器
  assert.equal((host._html.match(/class="qb-hole"/g) || []).length, 2);
  bar.destroy();
});

test('setSlots：显示中热更布局，按钮随之增减', () => {
  const bar = createTouchBar({ onFire() {} });
  bar.show();
  assert.equal(btnsOf(mountedHosts[0]).length, 3);
  bar.setSlots([1, 2, 3, 4, 5, 6, 0, 0, 0]);
  assert.equal(mountedHosts.length, 1, '重建后仍只有一个 host');
  assert.equal(btnsOf(mountedHosts[0]).length, 6);
  bar.setSlots([1, 2, 3, 4, 5, 6, 0, 0, 0]); // 同值：不重建
  assert.equal(btnsOf(mountedHosts[0]).length, 6);
  bar.destroy();
  assert.equal(mountedHosts.length, 0);
});

test('单击按钮 = 单发（digit 与预设号一致）', () => {
  const calls = [];
  const bar = createTouchBar({ onFire: (d, t) => calls.push([d, t]), holdMs: 50 });
  bar.show();
  fire(btnOf(mountedHosts[0], 3), 'pointerdown');
  fire(btnOf(mountedHosts[0], 3), 'pointerup');
  assert.deepEqual(calls, [[3, false]]);
  bar.destroy();
});

test('长按到点 = 三连，抬起不再补单发', async () => {
  const calls = [];
  const bar = createTouchBar({ onFire: (d, t) => calls.push([d, t]), holdMs: 10 });
  bar.show();
  const btn = btnOf(mountedHosts[0], 1);
  fire(btn, 'pointerdown');
  await sleep(30);
  assert.deepEqual(calls, [[1, true]]);
  fire(btn, 'pointerup');
  assert.deepEqual(calls, [[1, true]], '长按已发三连，抬起不再补单发');
  bar.destroy();
});

test('按压被取消：不发车', async () => {
  const calls = [];
  const bar = createTouchBar({ onFire: (d, t) => calls.push([d, t]), holdMs: 10 });
  bar.show();
  fire(btnOf(mountedHosts[0], 1), 'pointerdown');
  fire(btnOf(mountedHosts[0], 1), 'pointercancel');
  await sleep(30);
  assert.deepEqual(calls, []);
  bar.destroy();
});

test('拖动把手：越过阈值改 left/top 并落盘位置', async () => {
  fakeStore.clear();
  const bar = createTouchBar({ onFire() {}, holdMs: 10 });
  bar.show();
  const host = mountedHosts[0];
  const grip = host._grip;
  const left0 = host.style.left;
  fire(grip, 'pointerdown', { clientX: 300, clientY: 300 });
  fire(grip, 'pointermove', { clientX: 250, clientY: 260 });
  fire(grip, 'pointerup', { clientX: 250, clientY: 260 });
  assert.notEqual(host.style.left, left0, '拖动后 x 应变化');
  await sleep(10);
  // storage.set 写的是配置 blob（pocketcc.u1.pocketcc.config）里的逻辑键，而不是独立字面键
  const blob = fakeStore.get('pocketcc.u1.pocketcc.config') || {};
  const saved = blob[`${STORAGE_ROOT}.ui.qattackBarPos`];
  assert.ok(saved && typeof saved.x === 'number' && typeof saved.y === 'number', '位置已落盘');
  bar.destroy();
});

test('拖右下角手柄：按钮尺寸缩放、限幅并落盘', async () => {
  fakeStore.clear();
  const bar = createTouchBar({ onFire() {} });
  bar.show();
  const host = mountedHosts[0];
  assert.equal(host.style['--qb-btn'], '40px', '默认 40');
  const rz = host._rz;
  fire(rz, 'pointerdown', { clientX: 300, clientY: 300 });
  // 位移均值 (10+10)/2=10 → 40+10=50
  fire(rz, 'pointermove', { clientX: 310, clientY: 310 });
  assert.equal(host.style['--qb-btn'], '50px', '随拖动实时变大');
  // 大幅拖出：封顶 56
  fire(rz, 'pointermove', { clientX: 400, clientY: 400 });
  assert.equal(host.style['--qb-btn'], '56px', '上限 56');
  fire(rz, 'pointerup', { clientX: 400, clientY: 400 });
  await sleep(10);
  const blob = fakeStore.get('pocketcc.u1.pocketcc.config') || {};
  const saved = blob[`${STORAGE_ROOT}.ui.qattackBarSize`];
  assert.ok(saved && saved.n === 56, '尺寸已落盘');
  bar.destroy();
  fakeStore.clear();
});

test('HOLD_MS 常量与文档口径一致（0.4s）', () => {
  assert.equal(HOLD_MS, 400);
});
