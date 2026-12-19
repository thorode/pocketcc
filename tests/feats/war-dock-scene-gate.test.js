// 战备坞场景闸单测：无双族只保留维修渠道，其它场景不追加禁用。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  sceneGate,
  WUSHUANG_OFF,
  WUSHUANG_NOTE,
} from '../../extension/src/feats/battle/war-dock/troop/scene-gate.js';
import { KIND } from '../../extension/src/core/world/contracts.js';

test('scene-gate：无双族关闭造兵/合兵/雷神/兵卡/重伤治疗，维修渠道保留', () => {
  const g = sceneGate({ kind: KIND.wushuang });
  assert.equal(g.wushuang, true);
  assert.equal(g.note, WUSHUANG_NOTE);
  assert.deepEqual(Object.keys(g.sceneOff).sort(), WUSHUANG_OFF.slice().sort());
  for (const k of ['healWounded', 'merge', 'armyCard']) {
    assert.equal(g.sceneOff[k], true);
  }
  for (const k of ['freeRepair', 'hospitalItem', 'hospitalCoin']) {
    assert.equal(!!g.sceneOff[k], false);
  }
});

test('scene-gate：非无双/信号缺失不追加场景禁用', () => {
  const cases = [
    { kind: KIND.homeland },
    { kind: KIND.kvk_c8 },
    { kind: KIND.unknown },
    { kind: '' },
    null,
  ];
  for (const st of cases) {
    const g = sceneGate(st);
    assert.equal(g.wushuang, false);
    assert.equal(g.sceneOff, null);
    assert.equal(g.note, '');
  }
});
