// 维修拍报告记账：加速完成队列并入修复台数（开修 ∪ 加速，按队列 id 去重）
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  speedQueueIds,
  addReportQueues,
  addReportMaterials,
  settleReportRepaired,
} from '../../extension/src/core/repair/model/report.js';

test('speedQueueIds：逐队列取 dedup，全量取 coverIds（缺失退回 pendingTokens），非加速为空', () => {
  assert.deepEqual(speedQueueIds({ kind: 'speed-item-csb', dedup: ['q1'], pendingTokens: ['x'] }), [
    'q1',
  ]);
  assert.deepEqual(
    speedQueueIds({
      kind: 'speed-gold-base',
      all: true,
      coverIds: ['a'],
      pendingTokens: ['a', 'b'],
    }),
    ['a'],
  );
  assert.deepEqual(speedQueueIds({ kind: 'speed-gold-csb', all: true, pendingTokens: ['a'] }), [
    'a',
  ]);
  assert.deepEqual(speedQueueIds({ kind: 'heal-local', ids: ['q1'] }), []);
  assert.deepEqual(speedQueueIds(null), []);
});

test('settleReportRepaired：开修与加速队列按 id 取并集（同拍开修+加速不重复计台数）', () => {
  const report = { queues: Object.create(null) };
  addReportQueues(report, ['q1', 'q2']);
  addReportQueues(report, ['q2', 'q3']);
  assert.equal(settleReportRepaired(report), 3);
  assert.equal(report.repaired, 3);
  assert.deepEqual(Object.keys(report.queues).sort(), ['q1', 'q2', 'q3']);
});

test('addReportMaterials：按发包前后余额差值记实扣材料（负差/缺键不计，多次累加）', () => {
  const report = {};
  const n = addReportMaterials(report, { 3: 1000, 20: 500, 1: 800 }, { 3: 400, 20: 500, 1: 900 });
  assert.equal(n, 1);
  assert.deepEqual(Object.assign({}, report.res), { 3: 600 });
  // 再来一笔（同拍本地 + 跨服两次开修）：同资源累加
  addReportMaterials(report, { 3: 100, 20: 50 }, { 3: 10, 20: 20 });
  assert.deepEqual(Object.assign({}, report.res), { 3: 690, 20: 30 });
  // 读不到任一侧 / 空输入：不记
  assert.equal(addReportMaterials(report, null, { 3: 1 }), 0);
  assert.equal(addReportMaterials(report, { 3: 1 }, null), 0);
  assert.equal(addReportMaterials(null, { 3: 2 }, { 3: 1 }), 0);
  // after 缺键（资源被并发花光后接口缺失）不计，不猜
  assert.equal(addReportMaterials(report, { 7: 5 }, { 3: 1 }), 0);
});

test('settleReportRepaired：空报告/缺失队列集计 0', () => {
  assert.equal(settleReportRepaired(null), 0);
  const report = {};
  assert.equal(settleReportRepaired(report), 0);
  assert.equal(report.repaired, 0);
});
