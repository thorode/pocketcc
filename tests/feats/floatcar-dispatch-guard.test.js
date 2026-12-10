// floatcar 坐标派遣守卫单测：花车路线循环复用投放点，同坐标"新箱"必须能重新派遣；
// 同一箱的重复命中（退避 / pending / 保护窗内 / 我方在途）仍须挡住。
// 纯函数模块，不触游戏态与浏览器全局，直接 import。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  COORD_SHADOW_GUARD_MS,
  coordShadowReason,
} from '../../extension/src/feats/activity/floatcar/dispatch-guard.js';

const base = {
  since: undefined,
  now: 1_000_000_000,
  guardMs: COORD_SHADOW_GUARD_MS,
  pending: false,
  inBackoff: false,
  inTransit: false,
};

test('coordShadowReason：保护窗时长恒为 30s（一个箱周期）', () => {
  assert.equal(COORD_SHADOW_GUARD_MS, 30000);
});

test('coordShadowReason：首次命中（没派过）直接可派', () => {
  assert.equal(coordShadowReason({ ...base }), null);
});

test('coordShadowReason：退避中优先判 backoff，不当作新箱', () => {
  assert.equal(coordShadowReason({ ...base, since: base.now - 60000, inBackoff: true }), 'backoff');
  assert.equal(
    coordShadowReason({ ...base, inBackoff: true, pending: true, inTransit: true }),
    'backoff',
  );
});

test('coordShadowReason：同坐标仍按住待派（pending）视为同一箱', () => {
  assert.equal(coordShadowReason({ ...base, since: base.now - 60000, pending: true }), 'pending');
});

test('coordShadowReason：距上次派出不足保护窗视为同一箱（到账/快照未收尾）', () => {
  assert.equal(coordShadowReason({ ...base, since: base.now - 1000 }), 'recent');
  // 边界：恰好走满保护窗即解除影子
  assert.equal(coordShadowReason({ ...base, since: base.now - COORD_SHADOW_GUARD_MS }), null);
});

test('coordShadowReason：保护窗外但行军人仍在该坐标，仍挡住', () => {
  assert.equal(
    coordShadowReason({ ...base, since: base.now - 60000, inTransit: true }),
    'in-transit',
  );
});

test('回归：保护窗外且无在途/pending/退避 = 复用点新箱，必须可派', () => {
  // 这一例锁死旧缺陷：旧实现只看"坐标派过"，会把 10 箱车后段复用点的箱永久跳过
  assert.equal(coordShadowReason({ ...base, since: base.now - 240000 }), null);
  assert.equal(
    coordShadowReason({
      ...base,
      since: base.now - 240000,
      pending: false,
      inBackoff: false,
      inTransit: false,
    }),
    null,
  );
});
