// 夺宝飞船「个人奖励」纯函数测试（ship-model.js）：档位解析/无限宝箱参数/可领计划。
// 零 DOM 依赖：ship-model.js 无 import，node 直测；口径对齐公开客户端 SnatchTreasureRewardNode（见文件头）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseInfiniteBox,
  parseRewardTiers,
  planShipClaims,
} from '../../extension/src/feats/activity/cs-hunt/ship-model.js';

test('parseRewardTiers：合法行保留、非法过滤、按 id 升序', () => {
  const rows = [
    { id: 3, treasure_build_personal_score: 600 },
    { id: 1, treasure_build_personal_score: 200 },
    { id: 2, treasure_build_personal_score: '400' },
    { id: 0, treasure_build_personal_score: 100 },
    { id: 4, treasure_build_personal_score: -1 },
    { id: '5' },
    null,
  ];
  assert.deepEqual(parseRewardTiers(rows), [
    { id: 1, score: 200 },
    { id: 2, score: 400 },
    { id: 3, score: 600 },
  ]);
  assert.deepEqual(parseRewardTiers(null), []);
});

test('parseInfiniteBox：三段合法才生效，t>0 且 o>=0', () => {
  assert.deepEqual(parseInfiniteBox('9900001|100|5'), { step: 100, max: 5 });
  assert.equal(parseInfiniteBox('9900001|100'), null);
  assert.equal(parseInfiniteBox('9900001|0|5'), null);
  assert.equal(parseInfiniteBox('9900001|100|-1'), null);
  assert.equal(parseInfiniteBox(123), null);
});

test('planShipClaims：按积分门槛领取且跳过已领（receiveList + 本会话已发）', () => {
  const tiers = [
    { id: 1, score: 200 },
    { id: 2, score: 400 },
    { id: 3, score: 600 },
  ];
  const info = { myScore: 500, receiveList: [1], overReceive: 0 };
  assert.deepEqual(planShipClaims(info, tiers, null, new Set(), 0), { tiers: [2], boxes: 0 });
  // 本会话已发（7989 的 receiveList 可能滞后）同样去重
  assert.deepEqual(planShipClaims(info, tiers, null, new Set([2]), 0), { tiers: [], boxes: 0 });
  // 积分不足不领
  assert.deepEqual(planShipClaims({ myScore: 199, receiveList: [] }, tiers, null, new Set(), 0), {
    tiers: [],
    boxes: 0,
  });
});

test('planShipClaims：receiveList 字符串数字也能归一判重', () => {
  const tiers = [{ id: 1, score: 100 }];
  assert.deepEqual(
    planShipClaims({ myScore: 100, receiveList: ['1'] }, tiers, null, new Set(), 0),
    {
      tiers: [],
      boxes: 0,
    },
  );
});

test('planShipClaims：无限宝箱按 (myScore-maxScore)/step 计次并封顶，扣已领 overReceive', () => {
  const tiers = [{ id: 1, score: 1000 }];
  const box = { step: 100, max: 5 };
  // 1200 分 → 超出 200 → 2 次
  assert.equal(
    planShipClaims({ myScore: 1200, receiveList: [1] }, tiers, box, new Set(), 0).boxes,
    2,
  );
  // 已领 1 次 → 剩 1 次
  assert.equal(
    planShipClaims({ myScore: 1200, receiveList: [1] }, tiers, box, new Set(), 1).boxes,
    1,
  );
  // 上限 5 封顶
  assert.equal(
    planShipClaims({ myScore: 5000, receiveList: [1] }, tiers, box, new Set(), 0).boxes,
    5,
  );
  // 必须严格大于最大档位分
  assert.equal(
    planShipClaims({ myScore: 1000, receiveList: [1] }, tiers, box, new Set(), 0).boxes,
    0,
  );
  // 已领超过可领 → 不为负
  assert.equal(
    planShipClaims({ myScore: 1200, receiveList: [1] }, tiers, box, new Set(), 9).boxes,
    0,
  );
});

test('planShipClaims：档位表/宝箱配置缺失或应答畸形时 fail-closed', () => {
  const tiers = [{ id: 1, score: 100 }];
  assert.deepEqual(planShipClaims(null, tiers, { step: 10, max: 3 }, new Set(), 0), {
    tiers: [],
    boxes: 0,
  });
  assert.deepEqual(planShipClaims({ myScore: 'x', receiveList: [] }, tiers, null, new Set(), 0), {
    tiers: [],
    boxes: 0,
  });
  assert.deepEqual(
    planShipClaims({ myScore: 100, receiveList: [] }, [], { step: 10, max: 3 }, new Set(), 0),
    {
      tiers: [],
      boxes: 0,
    },
  );
  // 宝箱配置为 null：档位照领、宝箱不计
  assert.deepEqual(planShipClaims({ myScore: 200, receiveList: [] }, tiers, null, new Set(), 0), {
    tiers: [1],
    boxes: 0,
  });
});
