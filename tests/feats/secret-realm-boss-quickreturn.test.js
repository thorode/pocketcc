// BOSS 攻打「秒回连败 → 温和退避」纯函数离线单测（P0-3：1128 场 27 连败无退避）。
// 实证：1128 大BOSS 一轮约 2.0s（marchState 2→1 仅 41ms），正常小BOSS 4.6~5.4s、大BOSS 8~11s
//   → 阈值 3.5s 记一次秒回，连续 3 次后按 3s/6s/10s 封顶退避（不清目标、不拉黑，只降送兵频率）。
// boss.js 的依赖链（constants.js → core/util.js）会触浏览器全局，故先最小桩化再动态 import。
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

const { nextQuickStreak, quickBackoffMs } =
  await import('../../extension/src/feats/activity/secret-realm/boss.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

test('tuning 契约：秒回阈值 3.5s / 连 3 次 / 退避 3s 起 10s 封顶（实证注释在 constants.js）', () => {
  assert.equal(C.tuning.bossQuickReturnMs, 3500);
  assert.equal(C.tuning.bossQuickReturnStreak, 3);
  assert.equal(C.tuning.bossQuickBackoffBaseMs, 3000);
  assert.equal(C.tuning.bossQuickBackoffMaxMs, 10000);
});

test('nextQuickStreak：trip 2000ms 连 3 次 → 1/2/3；1128 实测 2.0s 命中', () => {
  const th = C.tuning.bossQuickReturnMs;
  let s = 0;
  for (const want of [1, 2, 3]) {
    s = nextQuickStreak(s, 2000, th);
    assert.equal(s, want);
  }
});

test('nextQuickStreak：正常轮（小BOSS 4.6s+ / 大BOSS 8s+）清零；41ms 翻转也记秒回', () => {
  const th = C.tuning.bossQuickReturnMs;
  assert.equal(nextQuickStreak(2, 4600, th), 0, '正常小BOSS 轮 → 清零');
  assert.equal(nextQuickStreak(2, 8000, th), 0, '正常大BOSS 轮 → 清零');
  assert.equal(nextQuickStreak(0, 41, th), 1, '1128 marchState 2→1 仅 41ms → 记秒回');
  // 恰等于阈值不记（严格小于）：3.5s 是「慢于它才算正常轮」的分界
  assert.equal(nextQuickStreak(1, th, th), 0);
});

test('nextQuickStreak：非法入参回 0（NaN / 负 trip / 非正阈值 / 负 streak）', () => {
  const th = C.tuning.bossQuickReturnMs;
  assert.equal(nextQuickStreak(2, NaN, th), 0);
  assert.equal(nextQuickStreak(2, -1, th), 0);
  assert.equal(nextQuickStreak(2, 1000, 0), 0);
  assert.equal(nextQuickStreak(2, 1000, NaN), 0);
  assert.equal(nextQuickStreak(-5, 1000, th), 1, '负 streak 归 0 再 +1');
});

test('quickBackoffMs：未达阈值回 0；连 3 次后 3s → 6s → 10s 封顶', () => {
  const {
    bossQuickReturnStreak: th,
    bossQuickBackoffBaseMs: base,
    bossQuickBackoffMaxMs: max,
  } = C.tuning;
  assert.equal(quickBackoffMs(0, th, base, max), 0);
  assert.equal(quickBackoffMs(2, th, base, max), 0, '未达阈值不退避');
  assert.equal(quickBackoffMs(3, th, base, max), 3000);
  assert.equal(quickBackoffMs(4, th, base, max), 6000);
  assert.equal(quickBackoffMs(5, th, base, max), 10000, '3000×2²=12000 → 封顶 10000');
  assert.equal(quickBackoffMs(99, th, base, max), 10000, '超大 streak 也不溢出');
});

test('quickBackoffMs：非法入参兜底（阈值归 1、base 归 1、max≥base）', () => {
  assert.equal(quickBackoffMs(1, 0, 3000, 10000), 3000, '阈值非法归 1 → streak=1 即触发');
  assert.equal(quickBackoffMs(3, 3, NaN, NaN), 1, 'base 非法归 1、max 非法回 base');
  assert.equal(quickBackoffMs(4, 3, 1000, NaN), 1000, 'max 非法回 base → 封顶在 base');
});
