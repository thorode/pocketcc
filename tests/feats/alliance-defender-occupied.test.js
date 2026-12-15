// alliance-defender（联盟保卫战）100488 占位 latch 单测。
// 背景：页面刷新后本地 type30 占位账本清零（856/10019 对 type30 全盲、10007 不重放），
//   feat 会重复向同一堡垒派兵，被服务器以「行军失败！(100488)」连拒并连弹 toast。
// 锁定两条口径：① 只有 code=3 + reason/data=100488 才算「本人已在该点驻防」；
//   ② latch 一经设置本场停派，只能由本人 type30 返程/到家（3/4）边沿解锁（保留打光后补派）。
// feat 模块 import 链会触浏览器全局（reactor/storage），沿用 aureole-slot 口径先最小桩化再动态 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

// core 链里的常驻 setInterval 只对测试 harness unref，避免 node --test 进程不退出。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const mod = await import('../../extension/src/feats/alliance/alliance-defender/index.js');
const { isOccupiedReject, createOccupiedLatch } = mod;

test('100488 识别：code=3 且 reason/data 为 100488 才算「已驻防」', () => {
  assert.equal(isOccupiedReject({ ok: false, code: 3, reason: '100488' }), true);
  assert.equal(isOccupiedReject({ ok: false, code: 3, reason: 100488 }), true);
  // 回包只带业务体（reason 缺失）时按 data 文本比对
  assert.equal(isOccupiedReject({ ok: false, code: 3, data: 100488 }), true);
});

test('其它拒绝不误判为已驻防', () => {
  assert.equal(isOccupiedReject(null), false);
  assert.equal(isOccupiedReject(undefined), false);
  assert.equal(isOccupiedReject({ ok: true, code: 0 }), false);
  // CODE_NOT_SENT（-1）是发送异常/在途闸，不能当占位
  assert.equal(isOccupiedReject({ ok: false, code: -1 }), false);
  // 状态码不是 3（非业务拒绝）
  assert.equal(isOccupiedReject({ ok: false, code: 2, reason: '100488' }), false);
  // 别的行军失败原因
  assert.equal(isOccupiedReject({ ok: false, code: 3, reason: '100489' }), false);
});

test('latch：拒绝置位后本场持有，返程/到家边沿解锁', () => {
  const latch = createOccupiedLatch();
  assert.equal(latch.active(), false);
  latch.set();
  assert.equal(latch.active(), true);
  // 本身 type30 返程边沿：清除并回报「本次由它解锁」
  assert.equal(latch.clearOnOwnReturn(), true);
  assert.equal(latch.active(), false);
  // 未置位时返程边沿不误报
  assert.equal(latch.clearOnOwnReturn(), false);
  // 换场/停用复位
  latch.set();
  latch.reset();
  assert.equal(latch.active(), false);
});
