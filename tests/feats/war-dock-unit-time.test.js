// 战备坞单兵训练时长缓存单测：等级键、8h 默认、回灌/快照。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_UNIT_SEC,
  learnUnitTime,
  unitTimeOf,
  hydrateUnitTimes,
  unitTimesSnapshot,
} from '../../extension/src/feats/battle/war-dock/troop/unit-time.js';

test('unit-time：未学等级按 8h 兜底，等级未知不猜', () => {
  assert.equal(DEFAULT_UNIT_SEC, 28800);
  assert.equal(unitTimeOf(199), 28800);
  assert.equal(unitTimeOf(0), 0);
  assert.equal(unitTimeOf(null), 0);
});

test('unit-time：按等级学习并覆盖，跨军种共用', () => {
  learnUnitTime(198, 32400);
  assert.equal(unitTimeOf(198), 32400);
  learnUnitTime(198, 30000);
  assert.equal(unitTimeOf(198), 30000);
  learnUnitTime(0, 100);
  learnUnitTime(197, 0);
  assert.equal(unitTimeOf(197), 28800);
});

test('unit-time：回灌只收 levels，快照是浅拷贝', () => {
  hydrateUnitTimes({ levels: { 196: 4500 } });
  assert.equal(unitTimeOf(196), 4500);
  hydrateUnitTimes({ 196: 1, levels: null });
  assert.equal(unitTimeOf(196), 4500);
  const snap = unitTimesSnapshot();
  snap.levels[196] = 99;
  assert.equal(unitTimeOf(196), 4500);
});
