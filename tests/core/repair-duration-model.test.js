// 医院维修时长模型单测：等级键样本存取、8h 默认、回灌/快照、条目排序键。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_REPAIR_SEC,
  noteRepairSample,
  repairSecOf,
  sampleOf,
  hydrateDurationModel,
  durationModelSnapshot,
} from '../../extension/src/core/repair/duration-model.js';
import { waitEstKey } from '../../extension/src/core/repair/model/entries.js';

test('duration-model：未学等级按 8h 兜底，等级未知不猜', () => {
  assert.equal(DEFAULT_REPAIR_SEC, 28800);
  assert.equal(repairSecOf(199), 28800);
  assert.equal(repairSecOf(0), 0);
  assert.equal(repairSecOf(null), 0);
  assert.equal(sampleOf(199), 0);
});

test('duration-model：样本按等级记录，同级覆盖、跨军种共用', () => {
  assert.equal(noteRepairSample(198, 27600), true);
  assert.equal(sampleOf(198), 27600);
  assert.equal(repairSecOf(198), 27600);
  // 同值不重复写
  assert.equal(noteRepairSample(198, 27600), false);
  // 同级新值覆盖
  assert.equal(noteRepairSample(198, 30000), true);
  assert.equal(repairSecOf(198), 30000);
  // 非法输入忽略
  assert.equal(noteRepairSample(0, 100), false);
  assert.equal(noteRepairSample(197, 0), false);
  assert.equal(repairSecOf(197), 28800);
});

test('duration-model：回灌只收正有限数，快照是浅拷贝', () => {
  hydrateDurationModel({ levels: { 196: 4500, 195: -3 } });
  assert.equal(sampleOf(196), 4500);
  assert.equal(repairSecOf(195), 28800);
  hydrateDurationModel({ ratios: { 196: 1.25 }, samples: { 196: 1 } });
  assert.equal(sampleOf(196), 4500);
  hydrateDurationModel(null);
  const snap1 = durationModelSnapshot();
  snap1.levels[196] = 99;
  assert.equal(sampleOf(196), 4500);
  assert.equal(durationModelSnapshot().levels[196], 4500);
});

test('waitEstKey：有预估按秒升序，未知排最后', () => {
  assert.equal(waitEstKey({ estSec: 600 }), 600);
  assert.equal(waitEstKey({}), Infinity);
  assert.equal(waitEstKey(null), Infinity);
});
