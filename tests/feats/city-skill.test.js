// 城市技能纯函数单测：两种 1753 形态的归一与载荷构造（送礼 vs 自身施放）。
// 只断言决策本身，不解 index.js 的 reactor 链。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normSkill, needsUid, useBody } from '../../extension/src/feats/player/city-skill/rules.js';

test('normSkill：mode 缺省为 gift（兼容无 mode 的存量配置）', function () {
  assert.deepEqual(normSkill({ skinId: 1771000, enabled: true, uid: 123 }), {
    skinId: 1771000,
    enabled: true,
    mode: 'gift',
    uid: '123',
  });
  assert.equal(normSkill({ skinId: 1768000, enabled: 1 }).mode, 'gift');
});

test('normSkill：未知 mode 一律回落 gift，uid 去空白且缺省为空串', function () {
  assert.equal(normSkill({ skinId: 1773000, mode: 'weird' }).mode, 'gift');
  assert.equal(normSkill({ skinId: 1773000, mode: 'self' }).mode, 'self');
  assert.equal(normSkill({ skinId: 1, uid: '  ' }).uid, '');
  assert.equal(normSkill({}).skinId, 0);
  assert.equal(normSkill(null).enabled, false);
});

test('needsUid：自身施放不需要 UID，送礼必须填', function () {
  assert.equal(needsUid(normSkill({ skinId: 1768000, mode: 'self' })), false);
  assert.equal(needsUid(normSkill({ skinId: 1771000, mode: 'gift' })), true);
});

test('useBody：自身施放只带 skinId（报文实证 20261216T170630），送礼带 targetUid 字符串', function () {
  assert.deepEqual(useBody(normSkill({ skinId: 1768000, mode: 'self' })), { skinId: 1768000 });
  assert.deepEqual(useBody(normSkill({ skinId: 1773000, mode: 'self' })), { skinId: 1773000 });
  assert.deepEqual(useBody(normSkill({ skinId: 1771000, mode: 'gift', uid: ' 725181749134 ' })), {
    skinId: 1771000,
    targetUid: '725181749134',
  });
  // 送礼形态即使 uid 为空也照样带出（uid 空由 tick 的门控拦截，不在载荷层伪造）
  assert.deepEqual(useBody(normSkill({ skinId: 1772000, mode: 'gift' })), {
    skinId: 1772000,
    targetUid: '',
  });
});
