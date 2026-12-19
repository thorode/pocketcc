// player/armory-material 选料纯判据单测：材料选项生成、勾选归一（未勾选回退全自动）、
// 选中集合内均衡补产、逐级合成计划。不触游戏态/浏览器全局，直接 import model.js。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildMaterialOptions,
  pickFromSelected,
  planCompose,
  resolveSelection,
} from '../../extension/src/feats/player/armory-material/model.js';

test('buildMaterialOptions：按 id 升序、去重、跳过非法行；label 走注入解析', () => {
  const rows = [
    { id: 30, name: 'loc_a' },
    { id: 10, name: 'loc_b' },
    { id: 10, name: 'dup' },
    { id: 0, name: 'x' },
    null,
  ];
  const opts = buildMaterialOptions(rows, (rawName, id) => rawName.toUpperCase() + '#' + id);
  assert.deepEqual(opts, [
    { value: 10, label: 'LOC_B#10' },
    { value: 30, label: 'LOC_A#30' },
  ]);
});

test('buildMaterialOptions：无 labelOf / 解析空 → 「材料 <id>」兜底', () => {
  assert.deepEqual(buildMaterialOptions([{ id: 7 }]), [{ value: 7, label: '材料 7' }]);
  assert.deepEqual(
    buildMaterialOptions([{ id: 8, name: 'k' }], () => ''),
    [{ value: 8, label: '材料 8' }],
  );
  assert.deepEqual(buildMaterialOptions(null), []);
});

test('resolveSelection：真未勾选（null/空/全非法）→ null（调用方回退全自动）', () => {
  const allowed = [10, 20, 30];
  assert.equal(resolveSelection([], allowed), null);
  assert.equal(resolveSelection(null, allowed), null);
  assert.equal(resolveSelection([0, -1, NaN], allowed), null);
  assert.equal(resolveSelection(undefined, undefined), null);
});

test('resolveSelection：勾选与可生产集求交，保勾选顺序、去重', () => {
  assert.deepEqual(resolveSelection([30, 10, 10, 99], [10, 20, 30]), [30, 10]);
  assert.deepEqual(resolveSelection([20], [10, 20, 30]), [20]);
});

test('resolveSelection：勾了但全部不可生产 → []（不静默放大成全自动）', () => {
  assert.deepEqual(resolveSelection([99, 100], [10, 20, 30]), []);
  assert.deepEqual(resolveSelection([99], []), []);
});

test('pickFromSelected：空集/全非法 → null（无候选可产）', () => {
  assert.equal(
    pickFromSelected([], [], () => 0, 10),
    null,
  );
  assert.equal(
    pickFromSelected([0, -1], [], () => 0, 10),
    null,
  );
  assert.equal(
    pickFromSelected(null, [], () => 0, 10),
    null,
  );
});

test('pickFromSelected：单选恒取该料', () => {
  assert.equal(
    pickFromSelected([20], [], () => 999, 10),
    20,
  );
});

test('pickFromSelected：多选取持有最少者（自动均衡）', () => {
  const hold = { 10: 100, 20: 50 };
  assert.equal(
    pickFromSelected([10, 20], [], (id) => hold[id], 60),
    20,
  );
});

test('pickFromSelected：在途投影计入，把刚排的料权重抬高后改选另一种', () => {
  const hold = { 10: 100, 20: 50 };
  // wait 里已有 1 条 20，每单产量 60 → 20 投影后 50+60=110 > 10 的 100 → 改选 10
  assert.equal(
    pickFromSelected([10, 20], [20], (id) => hold[id], 60),
    10,
  );
});

test('pickFromSelected：并列取 id 较小者（确定性）；重复选中去重', () => {
  assert.equal(
    pickFromSelected([30, 10, 10], [], () => 0, 10),
    10,
  );
});

test('planCompose：单级够量 → floor(持有/比) 次合成', () => {
  assert.deepEqual(planCompose([{ id: 11, quality: 1, amount: 8, ratio: 4 }], 4), [
    { itemId: 11, num: 2 },
  ]);
});

test('planCompose：64 基础料 → 逐级级联熔出 1 个紫(质量4)，步骤升序', () => {
  const tiers = [
    { id: 14, quality: 4, amount: 0, ratio: 4 }, // 紫
    { id: 11, quality: 1, amount: 64, ratio: 4 },
    { id: 13, quality: 3, amount: 0, ratio: 4 },
    { id: 12, quality: 2, amount: 0, ratio: 4 },
  ];
  // q1:64/4=16 → q2 +16; q2:16/4=4 → q3 +4; q3:4/4=1 → q4 +1; q4=目标级不再合
  assert.deepEqual(planCompose(tiers, 4), [
    { itemId: 11, num: 16 },
    { itemId: 12, num: 4 },
    { itemId: 13, num: 1 },
  ]);
});

test('planCompose：紫色(质量4)及以上不熔（不熔成金）', () => {
  assert.deepEqual(planCompose([{ id: 14, quality: 4, amount: 999, ratio: 4 }], 4), []);
  assert.deepEqual(
    planCompose(
      [
        { id: 13, quality: 3, amount: 4, ratio: 4 },
        { id: 14, quality: 4, amount: 100, ratio: 4 },
      ],
      4,
    ),
    [{ itemId: 13, num: 1 }],
  );
});

test('planCompose：不够一次 / ratio 缺省按 4', () => {
  assert.deepEqual(planCompose([{ id: 11, quality: 1, amount: 3, ratio: 4 }], 4), []);
  assert.deepEqual(planCompose([{ id: 11, quality: 1, amount: 8, ratio: 0 }], 4), [
    { itemId: 11, num: 2 },
  ]);
  assert.deepEqual(planCompose(null, 4), []);
});
