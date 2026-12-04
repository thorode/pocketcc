// welcome「不再显示」契约单测：勾选立即写盘（取消即删键）、下次进入读标记后跳过挂载、读盘失败仍展示（fail-open）。
// DOM 与存储桥走最小桩（同 tests/core/storage-merge-config.test.js 的假 bridge 范式，不引 DOM 库）：
// storage.js 的 import 链有 window 副作用，先桩全局再动态 import；welcome 用 query 后缀分实例加载，
// 以绕过模块级 decided 记忆（模拟「下一次进入页面」）。ui-snapshot 锁卡片逐字 HTML，本文件锁行为分支。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NS } from '../../../extension/src/core/constants.js';

const messageHandlers = [];
/** @type {Map<string,*>} 字面键（raw 通道不拼 UID 前缀）-> 值 */
const fakeStore = new Map();
/** @type {boolean} 下一笔 get 返回 bridge 异常（模拟读盘失败） */
let failNextGet = false;

globalThis.window = globalThis.window || {
  addEventListener(type, fn) {
    if (type === 'message') messageHandlers.push(fn);
  },
  removeEventListener() {},
  location: { href: '' },
  document: {},
  postMessage(msg) {
    if (!msg || msg.__ns !== NS || msg.dir !== 'main->bridge') return;
    queueMicrotask(() => {
      const data = { __ns: NS, dir: 'bridge->main', id: msg.id };
      if (msg.op === 'get') {
        if (failNextGet) {
          failNextGet = false;
          data.error = 'fake bridge read failure';
        } else data.result = fakeStore.get(msg.key);
      } else if (msg.op === 'set') {
        fakeStore.set(msg.key, JSON.parse(JSON.stringify(msg.value == null ? null : msg.value)));
      } else if (msg.op === 'remove') fakeStore.delete(msg.key);
      for (const h of messageHandlers) h({ source: globalThis.window, data });
    });
  },
};

/** @type {object[]} 已挂到 body 的 host（等价「浮层是否在场」） */
const mountedHosts = [];
/** @type {object} 卡内假控件：querySelector 按选择器返回同一份实例 */
const controls = {
  '.pcw-btn': { addEventListener() {} },
  '.pcw-close': { addEventListener() {} },
  '.pcw-remember-box': {
    checked: false,
    handlers: [],
    addEventListener(type, fn) {
      if (type === 'change') this.handlers.push(fn);
    },
  },
};

/** @param {string} tag @returns {object} 最小元素桩 */
function fakeEl(tag) {
  const el = {
    tagName: tag,
    id: '',
    className: '',
    style: {},
    textContent: '',
    innerHTML: '',
    appendChild() {},
    addEventListener() {},
    querySelector: (sel) => controls[sel] || null,
    attachShadow: () => ({ appendChild() {} }),
    remove() {
      const i = mountedHosts.indexOf(el);
      if (i >= 0) mountedHosts.splice(i, 1);
    },
  };
  return el;
}

globalThis.document = globalThis.document || {
  createElement: (tag) => fakeEl(tag),
  getElementById: (id) => mountedHosts.find((h) => h.id === id) || null,
  head: { appendChild() {} },
  body: {
    appendChild(node) {
      mountedHosts.push(node);
    },
  },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const { WELCOME_KEY } = await import('../../../extension/src/core/ui/consts.js');

/** 等两轮宏任务让「读盘 → 挂载」走完（postMessage 回执在 microtask，挂载串在 then） */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 模拟下一轮页面加载：query 后缀给 welcome 一份新模块实例 */
const loadFresh = (tag) => import(`../../../extension/src/core/ui/welcome.js?case=${tag}`);

test('未标记时照常展示；勾选立即写盘，取消勾选即删键', async () => {
  fakeStore.clear();
  mountedHosts.length = 0;
  controls['.pcw-remember-box'].checked = false;
  controls['.pcw-remember-box'].handlers.length = 0;

  const { showWelcome } = await loadFresh('shown');
  showWelcome();
  showWelcome(); // 幂等：读盘期间的重复调用不应挂第二个
  await flush();
  assert.equal(mountedHosts.length, 1, '未标记 → 挂载且只挂一个');

  const box = controls['.pcw-remember-box'];
  box.checked = true;
  for (const h of box.handlers) h();
  await flush();
  assert.equal(fakeStore.get(WELCOME_KEY), true, '勾选即落盘');

  box.checked = false;
  for (const h of box.handlers) h();
  await flush();
  assert.equal(fakeStore.has(WELCOME_KEY), false, '取消勾选删键，不做 set false');
});

test('已标记「不再显示」时，下一次进入不再挂载', async () => {
  fakeStore.clear();
  mountedHosts.length = 0;
  fakeStore.set(WELCOME_KEY, true);

  const { showWelcome } = await loadFresh('skipped');
  showWelcome();
  await flush();
  assert.equal(mountedHosts.length, 0, '标记命中 → 整页不挂载');
});

test('读盘失败按未标记处理：告知宁可多弹一次也不静默吞掉', async () => {
  fakeStore.clear();
  mountedHosts.length = 0;
  failNextGet = true;

  const { showWelcome } = await loadFresh('fail-open');
  showWelcome();
  await flush();
  assert.equal(mountedHosts.length, 1, '读失败 → 仍然展示');
  assert.equal(failNextGet, false, '假 bridge 的失败恰好被消费一次');
});
