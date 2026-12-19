// 顺序通道执行器（纯编排）：维修路由参数/摘要与 runLane 边界行为。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CAP_REPAIR_KEYS,
  prepRepair,
  firstChannelReason,
  repairBrief,
  planRunGain,
  runLane,
} from '../../extension/src/feats/battle/war-dock/troop/exec/lane.js';

test('prepRepair：按单路由渠道行折算免费/道具/钻石维修执行参数', () => {
  assert.deepEqual(prepRepair([{ key: 'freeRepair', status: 'use', take: 10 }]), {
    speed: null,
    speedMax: 0,
    healMax: 10,
  });
  assert.deepEqual(prepRepair([{ key: 'repairItem', status: 'use', take: 6, healTake: 4 }]), {
    speed: 'item',
    speedMax: 6,
    healMax: 4,
  });
  assert.deepEqual(prepRepair([{ key: 'repairGold', status: 'use', take: 5, healTake: 2 }]), {
    speed: 'gold',
    speedMax: 5,
    healMax: 2,
  });
  // skip 行不参与；只有免费额度时走纯免费维修
  assert.deepEqual(
    prepRepair([
      { key: 'repairItem', status: 'skip', take: 9, healTake: 9 },
      { key: 'freeRepair', status: 'use', take: 3 },
    ]),
    { speed: null, speedMax: 0, healMax: 3 },
  );
});

test('firstChannelReason/repairBrief：只读指定维修路由行并保留跳过原因', () => {
  const rows = [
    { key: 'freeRepair', status: 'skip', reason: '免费额度已用尽' },
    { key: 'repairItem', status: 'use', take: 3, healTake: 1 },
    { key: 'repairGold', status: 'skip', reason: '伤兵不足' },
  ];
  assert.equal(firstChannelReason(rows, CAP_REPAIR_KEYS), '免费额度已用尽');
  assert.equal(
    repairBrief(rows),
    'freeRepair:skip(免费额度已用尽),repairItem:use,repairGold:skip(伤兵不足)',
  );
  assert.equal(repairBrief([{ key: 'armyBox', status: 'skip', reason: 'x' }]), 'none');
});

test('planRunGain：下级训练行只按合兵对数计贡献，其余行累加动作数', () => {
  assert.equal(
    planRunGain({
      report: [
        { key: 'trainLowerItem', trained: 20, merged: 9 },
        { key: 'trainItem', trained: 10 },
        { key: 'armyBoxMerge', placed: 2, merged: 1 },
      ],
    }),
    22,
  );
  assert.equal(planRunGain({ healed: 2, trained: 3, placed: 1, merged: 4 }), 10);
});

test('runLane：不吞掉后续可用轮次，渠道耗尽/无进展时收短并返回原因', async () => {
  let round = 0;
  const result = await runLane({
    aborted: () => false,
    gapDone: (p) => p.need <= 0,
    readPlan: async () => ({
      need: round >= 2 ? 0 : 5,
      channels: [{ key: 'trainItem', status: 'use', exec: { train: { mode: 'free' } } }],
    }),
    rowsOf: (p) => p.channels,
    exec: async () => {
      round++;
      return { ok: true, trained: 2, report: [{ key: 'trainItem', trained: 2 }] };
    },
    progressed: (ex) => ex.trained > 0,
    onPass: () => {},
  });
  assert.equal(round, 2);
  assert.equal(result.state, 'done');
  assert.equal(result.take, 4);
  assert.equal(result.passes, 2);
  assert.equal(result.reason, '');

  const skip = await runLane({
    aborted: () => false,
    readPlan: async () => ({
      need: 5,
      channels: [{ key: 'trainItem', status: 'skip', reason: '营地队列已满' }],
    }),
    rowsOf: (p) => p.channels,
    exec: async () => {
      throw new Error('不应执行');
    },
  });
  assert.equal(skip.state, 'skip');
  assert.equal(skip.take, 0);
  assert.equal(skip.reason, '营地队列已满');
});
