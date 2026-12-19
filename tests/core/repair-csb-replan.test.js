// 同拍跨服修理→加速：1427 开出新队列后重读 1426 合并，读失败按计划预估秒兜底
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mergeOpenedRepair } from '../../extension/src/core/repair/model/entries.js';
import { planCsb } from '../../extension/src/core/repair/venues/csb.js';
import { makeBudget } from '../../extension/src/core/repair/venues/shared.js';

const openedOf = (over) =>
  Object.assign({ id: 'q1', armyId: 905103, arm: 'land', tier: 'thor', estSec: 28800 }, over || {});

test('mergeOpenedRepair：读失败按计划预估秒合成「刚开修」条目，并保留旧在修条目', () => {
  const base = [{ id: 'old', armyId: 1, arm: 'land', tier: 'normal', left: 600 }];
  const out = mergeOpenedRepair(null, [openedOf()], base);
  assert.deepEqual(
    out.map((e) => e.id),
    ['old', 'q1'],
  );
  assert.equal(out[1].left, 28800);
  assert.equal(out[1].armyId, 905103);
});

test('mergeOpenedRepair：权威重读为准（同 id 不重复，保留真实剩余秒），空读不回落旧条目', () => {
  const read = [{ id: 'q1', armyId: 905103, arm: 'land', tier: 'thor', left: 28790 }];
  const out = mergeOpenedRepair(
    read,
    [openedOf()],
    [{ id: 'stale', armyId: 1, arm: 'land', tier: 'normal', left: 60 }],
  );
  assert.equal(out.length, 1);
  assert.equal(out[0].left, 28790);

  const emptyRead = mergeOpenedRepair(
    [],
    [openedOf({ id: 'q2' })],
    [{ id: 'stale', armyId: 1, arm: 'land', tier: 'normal', left: 60 }],
  );
  assert.deepEqual(
    emptyRead.map((e) => e.id),
    ['q2'],
  );
});

test('mergeOpenedRepair：预估秒非正不合成（无从计枚数，宁不加速）', () => {
  const out = mergeOpenedRepair(null, [openedOf({ estSec: 0 })], []);
  assert.deepEqual(out, []);
});

test('planCsb：1427 开修动作带 opened（含预估秒），供同拍补读失败时兜底', () => {
  const snap = {
    csbSkipped: false,
    csbWait: [
      { id: 'q1', key: 'q1#army#1', armyId: 905103, arm: 'land', tier: 'thor', estSec: 28800 },
    ],
    csbRepair: [],
    speedItem: null,
    avaSpeedItem: null,
    gold: 0,
    goldRaw: 0,
  };
  const actions = [];
  const reasons = [];
  planCsb(snap, {}, makeBudget(snap, {}), actions, reasons, {
    armyId: 905103,
    speed: null,
    healLeft: 1,
  });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].kind, 'heal-cross');
  assert.deepEqual(actions[0].opened, [
    { id: 'q1', armyId: 905103, arm: 'land', tier: 'thor', estSec: 28800 },
  ]);
});
