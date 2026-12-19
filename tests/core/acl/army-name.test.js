// nameKey（acl/army.js）：MODEL.name 空串不得吞 ARMY.name —— 否则全量兵种回落「兵种 <id>」。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { nameKey } from '../../../extension/src/core/acl/army.js';

test('nameKey：MODEL.name 有值才覆盖 ARMY.name（空串按未填处理）', () => {
  assert.equal(nameKey({ name: 'army_key' }, { name: 'model_key' }), 'model_key');
  assert.equal(nameKey({ name: 'army_key' }, { name: '' }), 'army_key');
  assert.equal(nameKey({ name: 'army_key' }, { name: null }), 'army_key');
  assert.equal(nameKey({ name: 'army_key' }, null), 'army_key');
  assert.equal(nameKey({ name: '' }, { name: '' }), '');
  assert.equal(nameKey(null, null), '');
  // 非字符串真值同样取用（表列偶尔给数字），0 视为未填
  assert.equal(nameKey({ name: 123 }, { name: 0 }), '123');
});
