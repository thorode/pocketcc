// 战备坞 P4 补员试算（纯函数）单测：缺口计数、渠道顺序、即时完成闸、跨槽保护与降级。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPlan,
  planHasGap,
  repairLanded,
  NO_HOME_NOTE,
} from '../../extension/src/feats/battle/war-dock/troop/plan/index.js';
import { fmtCost } from '../../extension/src/feats/battle/war-dock/troop/view.js';
import {
  sceneGate,
  WUSHUANG_NOTE,
} from '../../extension/src/feats/battle/war-dock/troop/scene-gate.js';
import { KIND } from '../../extension/src/core/world/contracts.js';
import { cooldownGoldCost, parseCooldownPrice } from '../../extension/src/core/repair-math.js';

const ROUTES = [
  'freeRepair',
  'hospitalItem',
  'hospitalCoin',
  'armyCard',
  'trainItem',
  'trainCoin',
  'merge',
  'thor',
];

const slot = (target) => ({ id: 's1', kind: 'troop', ref: 101001, target, enabled: true });

function snap(over) {
  const base = {
    name: '轻步兵',
    arm: 'land',
    tier: 'normal',
    counters: { combat: 100, hurt: 20, hospital: 10, producing: 0, recast: 0, boxed: 0 },
    hospital: { wait: 0, repairing: 0, leftList: [], leftSec: 0 },
    quota: {
      commonFreeLeft: 0,
      thorFreeLeft: 0,
      landThorFreeLeft: 0,
      navyThorFreeLeft: 0,
      airThorFreeLeft: 0,
    },
    itemPool: null,
    gold: 0,
    hospitalPrice: { a: 10, b: 5, c: 2 },
    avaVenue: false,
    capability: true,
    camps: null,
    thor: null,
    merge: null,
    protect: (n) => n,
    routes: ROUTES,
    routesOff: {},
    serverTime: 1000,
    ready: {
      acl: true,
      quota: true,
      repairQueues: true,
      items: false,
      gold: true,
      camps: false,
      thor: false,
      merge: false,
      serverTime: true,
    },
  };
  return Object.assign(base, over || {});
}

const byKey = (plan, key) => plan.channels.find((c) => c.key === key);

test('plan：免费链与道具链同一计划内依次试算，共享缺口记账不重复覆盖', () => {
  const base = {
    counters: { combat: 100, hurt: 20, hospital: 10, producing: 0, recast: 0, boxed: 5 },
    itemPool: { itemId: 510002, amount: 10, usable: 10, secPerUse: 28800, useMax: 0 },
    hospital: {
      wait: 20,
      repairing: 10,
      leftList: [60, 120, 600, 1200, 3600, 7200, 10800, 14400, 18000, 21600],
    },
    ready: Object.assign(snap({}).ready, { items: true }),
  };
  const plan = buildPlan(slot(130), snap(Object.assign({ quota: { commonFreeLeft: 10 } }, base)));
  assert.equal(plan.counters.need, 30);
  // 免费链只开 10 条免费额度；材料修理不再走免费链（避免留下无人加速的慢队列）
  assert.equal(byKey(plan, 'freeRepair').take, 10);
  assert.deepEqual(byKey(plan, 'freeRepair').exec.repair, { free: 10, material: 0 });
  assert.equal(byKey(plan, 'freeRepair').confidence, 'exact');
  // 顺序执行：后续渠道按剩余缺口继续试算，不再产生「让位」行
  assert.equal(byKey(plan, 'repairItem').status, 'use');
  assert.equal(byKey(plan, 'repairItem').take, 10);
  assert.equal(byKey(plan, 'repairGold').status, 'skip');
  assert.equal(byKey(plan, 'repairGold').reason, '伤兵不足');
  assert.equal(byKey(plan, 'armyBox').status, 'use');
  assert.equal(byKey(plan, 'armyBox').take, 5);
  assert.equal(plan.summary.covered, 25);
  assert.equal(plan.summary.stillGap, 5);
  assert.ok(!plan.notes.some((n) => n.indexOf('材料修理段') >= 0));

  // 下一轮：免费额度耗尽后道具链与兵卡照常依次试算
  const next = buildPlan(slot(130), snap(Object.assign({ quota: { commonFreeLeft: 0 } }, base)));
  assert.equal(byKey(next, 'freeRepair').status, 'skip');
  assert.equal(byKey(next, 'repairItem').status, 'use');
  assert.equal(byKey(next, 'repairItem').take, 10);
  assert.equal(byKey(next, 'repairItem').healTake, 0);
  assert.equal(byKey(next, 'armyBox').status, 'use');
  assert.equal(byKey(next, 'armyBox').take, 5);
  assert.equal(next.summary.covered, 15);
  assert.equal(next.summary.stillGap, 15);
});

test('plan：道具池多类型时按累计秒数选型——5min 枚数不够自动切 8h，不再把长队列推给钻石', () => {
  const leftList = new Array(144).fill(27520);
  const plan = buildPlan(
    slot(144),
    snap({
      counters: { combat: 0, hurt: 0, hospital: 144, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 0 },
      itemPool: {
        itemId: 510002,
        amount: 1763,
        usable: 1763,
        secPerUse: 28800,
        useMax: 10000,
        items: [
          { itemId: 510000, amount: 2767, secPerUse: 300, useMax: 10000 },
          { itemId: 510002, amount: 1763, secPerUse: 28800, useMax: 10000 },
        ],
      },
      hospital: { wait: 0, repairing: 144, leftList: leftList },
      gold: 999999,
      ready: Object.assign(snap({}).ready, { items: true }),
    }),
  );
  const item = byKey(plan, 'repairItem');
  assert.equal(item.status, 'use');
  assert.equal(item.take, 144);
  // 144×27,520s：5min 需 13,210 枚 > 2,767 → 选 8h×138
  assert.equal(item.cost.items['510002'], Math.ceil((144 * 27520) / 28800));
  assert.equal(item.cost.items['510000'], undefined);
  // 道具已覆盖全部缺口：钻石渠道按剩余缺口判为 skip，不再进入统计
  assert.equal(byKey(plan, 'repairGold').status, 'skip');
  assert.equal(byKey(plan, 'repairGold').reason, '伤兵不足');
  assert.equal(plan.summary.covered, 144);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：在修队列已够排产缺口时，剩余待修不再落到钻石链（覆盖不越过 need）', () => {
  // 线上复刻：目标 151，医院 158（151 在修 + 7 待修），道具充足
  const plan = buildPlan(
    slot(151),
    snap({
      counters: { combat: 0, hurt: 0, hospital: 158, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 0 },
      itemPool: {
        itemId: 510002,
        amount: 1763,
        usable: 1763,
        secPerUse: 28800,
        useMax: 10000,
        items: [
          { itemId: 510000, amount: 2773, secPerUse: 300, useMax: 10000 },
          { itemId: 510001, amount: 565, secPerUse: 3600, useMax: 10000 },
          { itemId: 510002, amount: 1763, secPerUse: 28800, useMax: 10000 },
        ],
      },
      gold: 20651,
      hospitalPrice: { a: 0.1, b: 0.02, c: 0.005 },
      hospital: {
        wait: 7,
        repairing: 151,
        leftList: new Array(151).fill(23610),
        waitList: new Array(7).fill(28800),
      },
      tier: 'thor',
      arm: 'air',
      ready: Object.assign(snap({}).ready, { items: true, gold: true }),
    }),
  );
  const item = byKey(plan, 'repairItem');
  assert.equal(item.status, 'use');
  assert.equal(item.take, 151);
  assert.equal(item.healTake, 0);
  // 缺口已被道具链吃满：钻石渠道按剩余缺口判为 skip
  assert.equal(byKey(plan, 'repairGold').status, 'skip');
  assert.equal(byKey(plan, 'repairGold').reason, '伤兵不足');
  assert.equal(plan.summary.covered, 151);
  assert.equal(plan.summary.stillGap, 0);
  assert.equal(plan.summary.cost.gold, 0);
});

test('plan：免费额度覆盖全缺口时只出免费行且 stillGap=0', () => {
  const plan = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 10, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 20 },
      hospital: { wait: 10, repairing: 0, leftList: [], leftSec: 0 },
    }),
  );
  assert.equal(byKey(plan, 'freeRepair').take, 10);
  assert.equal(plan.summary.covered, 10);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：免费额度未知 → 免费链 blocked 不装懂；待修无预估时长 → 加速链 limited 不猜', () => {
  const plan = buildPlan(
    slot(110),
    snap({
      quota: null,
      counters: { combat: 100, hurt: 10, hospital: 0, producing: 0, recast: 0, boxed: 2 },
      hospital: { wait: 10, repairing: 0, leftList: [], leftSec: 0 },
      ready: Object.assign(snap({}).ready, { quota: false }),
    }),
  );
  const free = byKey(plan, 'freeRepair');
  assert.equal(free.status, 'skip');
  assert.equal(free.confidence, 'blocked');
  assert.match(free.reason, /免费额度未就绪/);
  for (const key of ['repairItem', 'repairGold']) {
    const ch = byKey(plan, key);
    assert.equal(ch.status, 'limited');
    assert.equal(ch.confidence, 'estimated');
    assert.match(ch.reason, /待修队列时长未就绪/);
  }
  assert.equal(byKey(plan, 'armyBox').take, 2);
  assert.equal(plan.summary.covered, 2);
  assert.equal(plan.summary.stillGap, 8);
  assert.ok(!plan.notes.some((n) => n.indexOf('材料修理段') >= 0));
});

test('plan：道具不足时按剩余秒短→长裁剪；1 枚覆盖不了首条则整条 skip', () => {
  const plan = buildPlan(
    slot(120),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 10, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 0 },
      itemPool: { itemId: 510002, amount: 1, usable: 1, secPerUse: 28800, useMax: 0 },
      hospital: { wait: 0, repairing: 1, leftList: [100000] },
      ready: Object.assign(snap({}).ready, { items: true }),
    }),
  );
  const ch = byKey(plan, 'repairItem');
  assert.equal(ch.status, 'skip');
  assert.match(ch.reason, /道具不足/);
});

test('plan：金币不足 → repairGold skip，不影响其它渠道', () => {
  const plan = buildPlan(
    slot(120),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 10, producing: 0, recast: 0, boxed: 1 },
      quota: { commonFreeLeft: 0 },
      gold: 1,
      hospital: { wait: 0, repairing: 1, leftList: [600] },
    }),
  );
  assert.equal(byKey(plan, 'repairGold').status, 'skip');
  assert.equal(byKey(plan, 'armyBox').take, 1);
});

test('plan：待修队列有四级预估时长时，道具链同拍开修+加速，整批覆盖才开', () => {
  const plan = buildPlan(
    slot(120),
    snap({
      counters: { combat: 100, hurt: 10, hospital: 10, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 0 },
      itemPool: { itemId: 510002, amount: 10, usable: 10, secPerUse: 28800, useMax: 0 },
      hospital: {
        wait: 10,
        repairing: 0,
        leftList: [],
        waitList: [3600, 3600, 3600, 3600, 3600, 7200, 7200, 7200, 7200, 7200],
      },
      ready: Object.assign(snap({}).ready, { items: true }),
    }),
  );
  const item = byKey(plan, 'repairItem');
  assert.equal(item.status, 'use');
  assert.equal(item.take, 10);
  assert.equal(item.healTake, 10);
  // 54,000s 预估 → 2 枚 8h；待修段是上界口径，成本与覆盖都标预估
  assert.equal(item.confidence, 'estimated');
  assert.equal(item.cost.items['510002'], 2);
  assert.equal(item.timeSec, 54000);
  assert.equal(item.accelSec, 2 * 28800);
  assert.equal(plan.summary.covered, 10);
  assert.equal(plan.summary.stillGap, 10);
});

test('plan：钻石链同样同拍开修+加速，只用余额整批覆盖的队列', () => {
  const plan = buildPlan(
    slot(120),
    snap({
      counters: { combat: 100, hurt: 10, hospital: 10, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 0 },
      gold: 100000,
      hospital: { wait: 10, repairing: 0, leftList: [], waitList: [600, 600, 600] },
      routesOff: { hospitalItem: true },
    }),
  );
  const gold = byKey(plan, 'repairGold');
  assert.equal(gold.status, 'use');
  assert.equal(gold.take, 3);
  assert.equal(gold.healTake, 3);
  assert.equal(gold.confidence, 'estimated');
  assert.ok(gold.cost.gold > 0);
  assert.equal(plan.summary.covered, 3);
});

test('plan：雷神待修同拍开修时按 repair_cost 预估材料并按资源名列账', () => {
  const base = {
    counters: { combat: 100, hurt: 10, hospital: 10, producing: 0, recast: 0, boxed: 0 },
    tier: 'thor',
    arm: 'air',
    quota: { thorFreeLeft: 0, airThorFreeLeft: 0, commonFreeLeft: 0 },
    hospital: {
      wait: 3,
      repairing: 0,
      leftList: [],
      waitList: [3600, 3600, 3600],
      material: { 20: 12, 5: 6 },
      materialWait: 3,
    },
  };
  const itemPlan = buildPlan(
    slot(120),
    snap(
      Object.assign({}, base, {
        itemPool: {
          itemId: 510002,
          amount: 10,
          usable: 10,
          secPerUse: 28800,
          useMax: 0,
          name: '训练加速8小时',
        },
        ready: Object.assign(snap({}).ready, { items: true }),
      }),
    ),
  );
  const item = byKey(itemPlan, 'repairItem');
  assert.equal(item.status, 'use');
  assert.equal(item.healTake, 3);
  // 3 台全部开修 → 材料按全量：雷神元素 12、石油 6
  assert.equal(item.cost.res['20'], 12);
  assert.equal(item.cost.res['5'], 6);
  assert.equal(item.cost.itemNames['510002'], '训练加速8小时');
  assert.match(fmtCost(item.cost), /训练加速8小时 ×1/);
  assert.match(fmtCost(item.cost), /雷神元素 12/);
  assert.match(fmtCost(item.cost), /石油 6/);
  // 汇总同样带材料
  assert.equal(itemPlan.summary.cost.res['20'], 12);
  assert.ok(itemPlan.notes.some((n) => n.indexOf('repair_cost') >= 0));

  // 只开修 2 台 → 材料按比例折算（12×2/3=8、6×2/3=4）
  const goldPlan = buildPlan(
    slot(120),
    snap(
      Object.assign({}, base, {
        gold: 200,
        hospital: Object.assign({}, base.hospital, { waitList: [600, 600, 9000] }),
        routesOff: { hospitalItem: true },
      }),
    ),
  );
  const gold = byKey(goldPlan, 'repairGold');
  assert.equal(gold.status, 'use');
  assert.equal(gold.healTake, 2);
  assert.equal(gold.cost.res['20'], 8);
  assert.equal(gold.cost.res['5'], 4);
});

test('plan：普通兵待修无材料（repair_cost 空）不虚列资源', () => {
  const plan = buildPlan(
    slot(120),
    snap({
      counters: { combat: 100, hurt: 10, hospital: 10, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 0 },
      itemPool: { itemId: 510002, amount: 10, usable: 10, secPerUse: 28800, useMax: 0 },
      hospital: { wait: 2, repairing: 0, leftList: [], waitList: [600, 600] },
      ready: Object.assign(snap({}).ready, { items: true }),
    }),
  );
  const item = byKey(plan, 'repairItem');
  assert.equal(item.status, 'use');
  assert.equal(item.healTake, 2);
  assert.deepEqual(Object.keys(item.cost.res), []);
});

test('plan：跨槽保护 — 合兵只用低一级富余，富余 3 个只能合 1 个', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: { srcMaxLevel: 10, srcArmyId: 101000, srcLevel: 4, targetLevel: 5, srcCombat: 10 },
      protect: (id) => (id === 101000 ? 3 : 0),
      ready: Object.assign(snap({}).ready, { merge: true }),
    }),
  );
  assert.equal(byKey(plan, 'merge').take, 1);
  assert.equal(plan.summary.covered, 1);
});

test('plan：合兵达上限 / 雷神规格判定', () => {
  const capped = buildPlan(
    slot(105),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: { srcMaxLevel: 4, srcArmyId: 101000, srcLevel: 4, targetLevel: 5, srcCombat: 10 },
    }),
  );
  assert.equal(byKey(capped, 'merge').status, 'skip');
  assert.equal(byKey(capped, 'merge').reason, '已达合兵上限');

  const normalThor = buildPlan(slot(105), snap({ routes: ['thor'] }));
  assert.equal(byKey(normalThor, 'thor').reason, '非雷神规格');

  const thor = buildPlan(
    slot(105),
    snap({
      tier: 'thor',
      routes: ['thor'],
      thor: null,
      ready: Object.assign(snap({}).ready, { thor: false }),
    }),
  );
  assert.equal(byKey(thor, 'thor').confidence, 'blocked');
  assert.equal(byKey(thor, 'thor').reason, '雷神特训数据未就绪');
});

test('plan：合兵闸门看源规格 ARMY.max_level（100→101 可达即出渠道）', () => {
  const plan = buildPlan(
    slot(101),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 180,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 2,
      },
    }),
  );
  assert.equal(byKey(plan, 'merge').status, 'use');
  assert.equal(byKey(plan, 'merge').take, 1);
});

test('plan：雷神规格不可合兵（源或目标任一侧为雷神）', () => {
  const plan = buildPlan(
    slot(101),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 180,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'thor',
        targetLevel: 101,
        targetTier: 'thor',
        srcCombat: 2,
      },
    }),
  );
  assert.equal(byKey(plan, 'merge').status, 'skip');
  assert.equal(byKey(plan, 'merge').reason, '雷神规格不可合兵');
});

test('plan：合成链（同仓）— -2 级 4 件推演出 1 个目标，本拍只发库存凑得齐的材料步', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 104, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcCombat: 0,
        srcEligible: 0,
        srcPairs: 0,
        srcMapN: 0,
        srcStoreN: [],
        chain: [{ armyId: 100000, level: 3, mapN: 0, store: [{ buildId: 'w1', n: 4 }] }],
      },
    }),
  );
  const ch = byKey(plan, 'merge');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 1);
  assert.equal(ch.confidence, 'estimated');
  assert.equal(ch.label, '同阶合兵');
  assert.deepEqual(ch.exec.merges, [{ srcArmyId: 100000, pairs: 2 }]);
  assert.equal(ch.exec.merge, undefined);
  assert.equal(plan.summary.covered, 1);
  assert.equal(plan.summary.confidence, 'estimated');
});

test('plan：合成链（图上）— 205 可跨点，map 4 件同样上浮', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 104, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcCombat: 0,
        srcEligible: 0,
        srcPairs: 0,
        srcMapN: 0,
        srcStoreN: [],
        chain: [{ armyId: 100000, level: 3, mapN: 4, store: [] }],
      },
    }),
  );
  const ch = byKey(plan, 'merge');
  assert.equal(ch.status, 'use');
  assert.deepEqual(ch.exec.merges, [{ srcArmyId: 100000, pairs: 2 }]);
});

test('plan：合成链跨仓落单不可拼 — 两个仓各 1 件不出渠道', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 104, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcCombat: 0,
        srcEligible: 0,
        srcPairs: 0,
        srcMapN: 0,
        srcStoreN: [],
        chain: [
          {
            armyId: 100000,
            level: 3,
            mapN: 0,
            store: [
              { buildId: 'w1', n: 1 },
              { buildId: 'w2', n: 1 },
            ],
          },
        ],
      },
    }),
  );
  const ch = byKey(plan, 'merge');
  assert.equal(ch.status, 'skip');
  assert.equal(ch.take, 0);
  assert.equal(ch.reason, '低一级可合实例不足 2');
});

test('plan：三层链 — 本拍只发最深且凑得齐的材料步（-3→-2），不预支未来材料', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 104, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcCombat: 0,
        srcEligible: 0,
        srcPairs: 0,
        srcMapN: 0,
        srcStoreN: [],
        chain: [
          { armyId: 100000, level: 3, mapN: 0, store: [] },
          { armyId: 99000, level: 2, mapN: 0, store: [{ buildId: 'w1', n: 8 }] },
        ],
      },
    }),
  );
  const ch = byKey(plan, 'merge');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 1);
  assert.equal(ch.confidence, 'estimated');
  assert.deepEqual(ch.exec.merges, [{ srcArmyId: 99000, pairs: 4 }]);
});

test('plan：合成链受跨槽保护裁剪 — 链源被其它目标占满则不推演', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 104, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcCombat: 0,
        srcEligible: 0,
        srcPairs: 0,
        srcMapN: 0,
        srcStoreN: [],
        chain: [{ armyId: 100000, level: 3, mapN: 0, store: [{ buildId: 'w1', n: 4 }] }],
      },
      protect: (id) => (id === 100000 ? 0 : 1000),
    }),
  );
  const ch = byKey(plan, 'merge');
  assert.equal(ch.status, 'skip');
  assert.equal(ch.take, 0);
});

test('plan：训练 = 免费立即完成计入汇总 + 付费队列 limited', () => {
  const plan = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem'],
      camps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 100, produceOil: 0, cur: 0, max: 2, totalTime: 60 }],
        coin: 1000,
        oil: 0,
        freeBuild: 1,
      },
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  const free = byKey(plan, 'trainFree');
  assert.equal(free.status, 'use');
  assert.equal(free.take, 1);
  assert.equal(free.timeSec, 0);
  assert.equal(free.cost.res.coin, 100);
  const ch = byKey(plan, 'trainItem');
  assert.equal(ch.status, 'limited');
  assert.equal(ch.take, 2);
  assert.equal(ch.cost.res.coin, 200);
  assert.equal(plan.summary.covered, 1);
  assert.equal(plan.summary.stillGap, 9);
  assert.equal(plan.summary.cost.res.coin, 100);
  assert.equal(plan.summary.confidence, 'partial');
});

test('plan：免费立即完成覆盖全缺口 → 队列行 skip，stillGap=0', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem'],
      camps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 50, produceOil: 0, cur: 2, max: 2 }],
        coin: 1000,
        oil: 0,
        freeBuild: 5,
      },
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  assert.equal(byKey(plan, 'trainFree').take, 5);
  assert.equal(byKey(plan, 'trainItem').status, 'skip');
  assert.equal(plan.summary.covered, 5);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：免费额度未知 → 不出 trainFree，队列行仍 limited', () => {
  const plan = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem'],
      camps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 100, produceOil: 0, cur: 0, max: 2, totalTime: 60 }],
        coin: 1000,
        oil: 0,
        freeBuild: -1,
      },
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  assert.equal(byKey(plan, 'trainFree'), undefined);
  assert.equal(byKey(plan, 'trainItem').status, 'limited');
  assert.equal(byKey(plan, 'trainItem').take, 2);
});

test('plan：目标不可直接训练时，训练下级 1 个 + 合兵补齐缺口', () => {
  const plan = buildPlan(
    slot(102),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 10100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 3,
      },
      protect: () => 3,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 100, produceOil: 0, cur: 0, max: 2 }],
        coin: 1000,
        oil: 0,
        freeBuild: 48,
      },
    }),
  );
  assert.equal(byKey(plan, 'merge').take, 1);
  const lower = byKey(plan, 'trainLower');
  assert.equal(lower.status, 'use');
  assert.equal(lower.take, 1);
  assert.equal(lower.timeSec, 0);
  assert.equal(lower.cost.res.coin, 100);
  assert.equal(plan.summary.covered, 2);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：渠道顺序严格按配置试算，关闭/场景排除后保持相对顺序', () => {
  const plan = buildPlan(
    slot(101),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['armyCard', 'freeRepair', 'merge', 'hospitalItem'],
    }),
  );
  assert.deepEqual(
    plan.routes.map((r) => r.route),
    ['armyCard', 'freeRepair', 'merge', 'hospitalItem'],
  );
  assert.deepEqual(
    plan.channels.map((c) => c.key),
    ['armyBox', 'freeRepair', 'merge', 'repairItem'],
  );

  const cut = buildPlan(
    slot(101),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['armyCard', 'freeRepair', 'merge', 'hospitalItem'],
      routesOff: { merge: true },
    }),
  );
  assert.deepEqual(
    cut.routes.map((r) => r.route),
    ['armyCard', 'freeRepair', 'hospitalItem'],
  );
});

test('plan：免费/道具/钻石维修均 use 时按配置顺序保留三条维修行，不互相吞并', () => {
  const plan = buildPlan(
    slot(150),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 50, producing: 0, recast: 0, boxed: 0 },
      routes: ['freeRepair', 'hospitalItem', 'hospitalCoin'],
      quota: { commonFreeLeft: 10 },
      hospital: {
        wait: 50,
        repairing: 0,
        leftList: [],
        waitList: new Array(50).fill(60),
      },
      itemPool: { itemId: 510000, amount: 2, usable: 2, secPerUse: 300, useMax: 10000 },
      gold: 1e6,
      ready: Object.assign(snap({}).ready, { items: true }),
    }),
  );
  assert.equal(byKey(plan, 'freeRepair').status, 'use');
  assert.equal(byKey(plan, 'repairItem').status, 'use');
  assert.equal(byKey(plan, 'repairGold').status, 'use');
  assert.deepEqual(
    plan.channels.map((c) => c.key),
    ['freeRepair', 'repairItem', 'repairGold'],
  );
  assert.equal(byKey(plan, 'freeRepair').take, 10);
  assert.equal(byKey(plan, 'repairItem').take, 10);
  assert.equal(byKey(plan, 'repairGold').take, 10);
  assert.equal(plan.summary.covered, 30);
});

test('plan：训练渠道排在合兵之前且既有同仓对够用时，合兵不被下级派生跳过', () => {
  const plan = buildPlan(
    slot(101),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem', 'merge'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 10100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 2,
      },
      protect: () => 2,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 10100,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 4,
            totalTime: 60,
            productTime: 0,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: 1000,
        speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
        cooldownPriceRaw: '10|5|2',
      },
    }),
  );
  const lower = byKey(plan, 'trainLower');
  assert.equal(lower.status, 'skip');
  assert.equal(lower.take, 0);
  const merge = byKey(plan, 'merge');
  assert.equal(merge.status, 'use');
  assert.equal(merge.take, 1);
  assert.equal(merge.exec.merge.pairs, 1);
  assert.equal(plan.summary.covered, 1);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：训练 · 道具加速整批覆盖 → trainItem use，计入道具成本', () => {
  const plan = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem'],
      camps: {
        ready: true,
        list: [
          {
            id: 'b1',
            prodArmyId: 101001,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 2,
            totalTime: 60,
            productTime: 0,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: 1000,
        speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
        cooldownPriceRaw: '10|5|2',
      },
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  const ch = byKey(plan, 'trainItem');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 2);
  assert.equal(ch.timeSec, 0);
  assert.equal(ch.accelSec, 120);
  assert.equal(ch.cost.res.coin, 200);
  assert.equal(ch.cost.items['5'], 4);
  assert.deepEqual(ch.exec.train.mode, 'item');
  assert.equal(plan.summary.covered, 2);
  assert.equal(plan.summary.confidence, 'exact');
});

test('plan：训练 · 金币加速整批覆盖 → trainGold use，按 5030 逐兵计价', () => {
  const plan = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainCoin'],
      camps: {
        ready: true,
        list: [
          {
            id: 'b1',
            prodArmyId: 101001,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 2,
            totalTime: 60,
            productTime: 0,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: 1000,
        speedItem: null,
        cooldownPriceRaw: '10|5|2',
      },
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  const ch = byKey(plan, 'trainGold');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 2);
  assert.equal(ch.accelSec, 120);
  assert.equal(ch.cost.gold, 20);
  assert.deepEqual(ch.exec.train.mode, 'gold');
  assert.equal(plan.summary.covered, 2);
});

test('plan：付费队列单兵时长未知 → 不估算、不进入汇总', () => {
  const plan = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem'],
      camps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 100, produceOil: 0, cur: 0, max: 2 }],
        coin: 1000,
        oil: 0,
        freeBuild: 2,
      },
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  const ch = byKey(plan, 'trainItem');
  assert.equal(ch.status, 'skip');
  assert.equal(ch.take, 0);
  assert.equal(plan.summary.covered, 2);
});

test('plan：训练下级链归训练渠道——合兵只做既有对，训练渠道启用时才派生练兵', () => {
  const build = (routes) =>
    buildPlan(
      slot(102),
      snap({
        counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
        routes: routes,
        merge: {
          srcMaxLevel: 110,
          srcArmyId: 10100,
          srcLevel: 100,
          srcTier: 'normal',
          targetLevel: 101,
          targetTier: 'normal',
          srcCombat: 2,
        },
        protect: () => 2,
        camps: null,
        lowerCamps: {
          ready: true,
          list: [
            {
              id: 'b1',
              pos: 1,
              prodArmyId: 10100,
              queueIds: [],
              produceCoin: 100,
              produceOil: 0,
              cur: 0,
              max: 4,
              totalTime: 60,
              productTime: 0,
            },
          ],
          coin: 1000,
          oil: 0,
          freeBuild: 0,
          gold: 1000,
          speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
          cooldownPriceRaw: '10|5|2',
        },
      }),
    );

  // 只开合兵：只合既有同仓对，不再替玩家派生练兵链
  const mergeOnly = build(['merge']);
  assert.equal(byKey(mergeOnly, 'merge').take, 1);
  assert.equal(byKey(mergeOnly, 'trainLowerItem'), undefined);
  assert.equal(mergeOnly.summary.covered, 1);
  assert.equal(mergeOnly.summary.stillGap, 1);

  // 启用训练：下级训练派生行归训练渠道，付费段计入道具成本
  const plan = build(['merge', 'trainItem']);
  assert.equal(byKey(plan, 'merge').take, 1);
  const lower = byKey(plan, 'trainLowerItem');
  assert.equal(lower.status, 'use');
  assert.equal(lower.label, '训练 · 道具加速');
  assert.equal(lower.take, 1);
  assert.equal(lower.timeSec, 0);
  assert.equal(lower.accelSec, 120);
  assert.equal(lower.cost.res.coin, 200);
  assert.equal(lower.cost.items['5'], 4);
  assert.equal(lower.exec.merge.srcArmyId, 10100);
  assert.equal(plan.summary.covered, 2);
  assert.equal(plan.summary.stillGap, 0);
  // 展示聚合：既有合兵与训练派生分别归各自渠道，派生动作不再并回合兵
  assert.deepEqual(
    plan.groups.used.map((g) => [g.key, g.label, g.take]),
    [
      ['merge', '同阶合兵', 1],
      ['trainItem', '训练 · 道具加速', 1],
    ],
  );
});

test('plan：合兵无既有对时不自造下级兵；训练渠道启用后才由训练渠道派生', () => {
  const build = (routes) =>
    buildPlan(
      slot(2),
      snap({
        counters: { combat: 0, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
        routes: routes,
        merge: {
          srcMaxLevel: 110,
          srcArmyId: 10100,
          srcLevel: 100,
          srcTier: 'normal',
          targetLevel: 101,
          targetTier: 'normal',
          srcCombat: 1,
        },
        protect: (n) => n,
        camps: null,
        lowerCamps: {
          ready: true,
          list: [
            {
              id: 'b1',
              pos: 1,
              prodArmyId: 10100,
              queueIds: [],
              produceCoin: 100,
              produceOil: 0,
              cur: 0,
              max: 4,
              totalTime: 60,
              productTime: 0,
            },
          ],
          coin: 1000,
          oil: 0,
          freeBuild: 0,
          gold: 1000,
          speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
          cooldownPriceRaw: '10|5|2',
        },
      }),
    );

  // 只开合兵：没有既有对就跳过，不替玩家练下级兵
  const mergeOnly = build(['merge']);
  const mergeRow = byKey(mergeOnly, 'merge');
  assert.equal(mergeRow.status, 'skip');
  assert.equal(mergeRow.reason, '低一级可合实例不足 2');
  assert.equal(byKey(mergeOnly, 'trainLowerItem'), undefined);
  assert.equal(mergeOnly.summary.covered, 0);
  assert.equal(mergeOnly.summary.stillGap, 2);

  // 启用训练：派生链由训练渠道承接
  const plan = build(['merge', 'trainItem']);
  assert.equal(byKey(plan, 'merge').status, 'skip');
  const lower = byKey(plan, 'trainLowerItem');
  assert.equal(lower.status, 'use');
  assert.equal(lower.take, 2);
  assert.deepEqual(
    plan.groups.used.map((g) => [g.key, g.label, g.take]),
    [['trainItem', '训练 · 道具加速', 2]],
  );
  assert.equal(
    plan.groups.missed.some((g) => g.key === 'merge'),
    true,
  );
});

test('plan：合兵可按 205 实例数低于可战数（仓库/出征不算源）', () => {
  const plan = buildPlan(
    slot(121),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 180,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 4,
        srcEligible: 1,
      },
      protect: () => 4,
      ready: Object.assign(snap({}).ready, { merge: true }),
    }),
  );
  const ch = byKey(plan, 'merge');
  assert.equal(ch.status, 'skip');
  assert.equal(ch.reason, '低一级可合实例不足 2');
});

test('plan：训练下级可下单但无法整批加速 → limited 展示，不参与汇总', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 10100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 2,
        srcEligible: 2,
      },
      protect: () => 2,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 10100,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 4,
            totalTime: 60,
            productTime: 0,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: null,
        speedItem: null,
        cooldownPriceRaw: null,
      },
    }),
  );
  assert.equal(byKey(plan, 'merge').take, 1);
  const lower = byKey(plan, 'trainLowerPaid');
  assert.equal(lower.status, 'limited');
  assert.equal(lower.take, 2);
  assert.equal(lower.timeSec, 240);
  assert.equal(plan.summary.covered, 1);
  assert.equal(plan.summary.stillGap, 4);
});

test('plan：下级营地空队列（单兵时长未就绪）→ 升级为可执行预估行（回执核算）', () => {
  const plan = buildPlan(
    slot(226),
    snap({
      counters: { combat: 205, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 4,
        srcEligible: 4,
      },
      protect: () => 4,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 30100,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 5,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: 100000,
        speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
        cooldownPriceRaw: '10|5|2',
      },
    }),
  );
  assert.equal(byKey(plan, 'merge').take, 2);
  const lower = byKey(plan, 'trainLowerItem');
  assert.equal(lower.status, 'use');
  assert.equal(lower.confidence, 'estimated');
  // 已有 4 个可合源 ×2；再排 5 个下级 → floor(9/2)-2 = 2 个目标兵
  assert.equal(lower.take, 2);
  assert.equal(lower.exec.train.timeUnknown, true);
  assert.equal(lower.exec.train.mode, 'item');
  assert.equal(lower.exec.train.byCamp[0].units, 5);
  assert.equal(lower.exec.merge.pairs, 2);
  // limited 行被可执行行替代
  assert.equal(byKey(plan, 'trainLowerPaid'), undefined);
  assert.equal(plan.summary.covered, 4);
  assert.equal(plan.summary.stillGap, 17);
  assert.equal(plan.summary.confidence, 'estimated');
});

test('plan：已学单兵时长 → 预估加速道具名称与枚数', () => {
  const plan = buildPlan(
    slot(226),
    snap({
      counters: { combat: 205, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 4,
        srcEligible: 4,
      },
      protect: () => 4,
      camps: null,
      lowerCamps: {
        ready: true,
        unitTime: 600,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 30100,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 5,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: 100000,
        speedItem: {
          itemId: 5,
          amount: 200,
          secPerUse: 30,
          useMax: 500000,
          name: '测试加速',
        },
        cooldownPriceRaw: '10|5|2',
      },
    }),
  );
  const lower = byKey(plan, 'trainLowerItem');
  assert.equal(lower.status, 'use');
  assert.equal(lower.confidence, 'exact');
  assert.equal(lower.exec.train.byCamp[0].units, 5);
  // 空队列按已学/8h 的单兵时长直接试算：5 兵 × 600 秒 / 单枚 30 秒 = 100 枚
  assert.equal(lower.cost.items['5'], 100);
  assert.equal(lower.cost.itemNames['5'], '测试加速');
  // 汇总沿渠道成本带上道具名与枚数
  assert.equal(plan.summary.cost.itemNames['5'], '测试加速');
  assert.equal(plan.summary.cost.items['5'], 100);
  assert.equal(fmtCost(lower.cost), '测试加速 ×100 · 金币 500');
});

test('plan：下级营地队列已满且无免费额度 → 明示无法再排兵', () => {
  const plan = buildPlan(
    slot(226),
    snap({
      counters: { combat: 205, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 4,
        srcEligible: 4,
      },
      protect: () => 4,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 30100,
            queueIds: [30100, 30100, 30100, 30100, 30100],
            produceCoin: 100,
            produceOil: 0,
            cur: 5,
            max: 5,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
      },
    }),
  );
  assert.equal(byKey(plan, 'merge').take, 2);
  const lower = byKey(plan, 'trainLower');
  assert.equal(lower.status, 'skip');
  assert.equal(plan.summary.covered, 2);
  assert.equal(plan.summary.stillGap, 19);
});

test('plan：下级在产队列计入供给（不重复造兵），旧营地进 163 加速清扫', () => {
  const plan = buildPlan(
    slot(226),
    snap({
      counters: { combat: 207, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 8,
        srcProducing: 8,
        srcEligible: 0,
      },
      protect: () => 0,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 30100,
            queueIds: Array(8).fill(30100),
            produceCoin: 100,
            produceOil: 0,
            cur: 8,
            max: 40,
          },
        ],
        coin: 1e6,
        oil: 0,
        freeBuild: 0,
        gold: 0,
        speedItem: { itemId: 5, amount: 100, secPerUse: 30, useMax: 500000 },
      },
    }),
  );
  const lower = byKey(plan, 'trainLowerItem');
  assert.equal(lower.status, 'use');
  // 已补 19 对需要 38 个下级兵，在产 8 个 → 只需再排 30 个
  assert.equal(lower.exec.train.byCamp[0].units, 30);
  assert.equal(lower.exec.merge.pairs, 19);
  // 旧队列营地必须一起扫掉，否则在产兵进不了 205
  assert.deepEqual(lower.exec.train.sweep, [{ id: 'b1', armyId: 30100 }]);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：训练下级跟随「训练·道具/钻石加速」开关（钻石关闭不再排钻石段）', () => {
  const mk = (routes, routesOff) =>
    buildPlan(
      slot(226),
      snap({
        counters: { combat: 207, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
        routes: routes,
        routesOff: routesOff,
        merge: {
          srcMaxLevel: 110,
          srcArmyId: 30100,
          srcLevel: 100,
          srcTier: 'normal',
          targetLevel: 101,
          targetTier: 'normal',
          srcCombat: 8,
          srcProducing: 8,
          srcEligible: 0,
        },
        protect: () => 0,
        camps: null,
        lowerCamps: {
          ready: true,
          list: [
            {
              id: 'b1',
              pos: 1,
              prodArmyId: 30100,
              queueIds: Array(8).fill(30100),
              produceCoin: 100,
              produceOil: 0,
              cur: 8,
              max: 40,
            },
          ],
          coin: 1e6,
          oil: 0,
          freeBuild: 0,
          gold: 1e6,
          speedItem: { itemId: 5, amount: 100, secPerUse: 30, useMax: 500000 },
          cooldownPriceRaw: '10|5|2',
        },
      }),
    );
  // 钻石开关关闭：道具段仍可用，但不许再排钻石段（真机越权消耗回归）
  const noGold = mk(['merge', 'trainItem'], { trainCoin: true });
  assert.equal(byKey(noGold, 'trainLowerGold'), undefined);
  assert.equal(byKey(noGold, 'trainLowerItem').status, 'use');
  assert.equal(noGold.summary.cost.gold, 0);

  // 训练渠道关闭：不再派生下级训练链，合兵只做既有同仓对
  const offAll = mk(['merge'], { trainItem: true, trainCoin: true });
  for (const k of ['trainLower', 'trainLowerItem', 'trainLowerGold', 'trainLowerPaid']) {
    assert.equal(byKey(offAll, k), undefined, k + ' 不应生成渠道行');
  }
});

test('plan：下级在产已够缺口 → 只展示在产、不再下单', () => {
  const plan = buildPlan(
    slot(226),
    snap({
      counters: { combat: 207, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 38,
        srcProducing: 38,
        srcEligible: 0,
      },
      protect: () => 0,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 30100,
            queueIds: Array(38).fill(30100),
            produceCoin: 100,
            produceOil: 0,
            cur: 38,
            max: 60,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: 0,
        speedItem: { itemId: 5, amount: 100, secPerUse: 30, useMax: 500000 },
      },
    }),
  );
  const lower = byKey(plan, 'trainLower');
  assert.equal(lower.status, 'skip');
  assert.equal(lower.take, 19);
  assert.equal(byKey(plan, 'trainLowerItem'), undefined);
  assert.equal(plan.summary.covered, 19);
  assert.equal(plan.summary.stillGap, 0);
});

test('repair-math：通用冷却价 5030 阶梯与封顶', () => {
  const price = parseCooldownPrice('10|5|2');
  assert.deepEqual(price, { a: 10, b: 5, c: 2 });
  assert.equal(cooldownGoldCost(0, price), 1);
  assert.equal(cooldownGoldCost(30 * 60, price), 300);
  assert.equal(cooldownGoldCost(120 * 60, price), 900);
  assert.equal(cooldownGoldCost(1500 * 60, price), 1000);
  assert.equal(cooldownGoldCost(60, null), 0);
  assert.equal(cooldownGoldCost(60, { a: 0, b: 0, c: 0 }), 0);
});

test('plan：目标已满足 → 无渠道、stillGap=0', () => {
  const plan = buildPlan(
    slot(90),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
    }),
  );
  assert.equal(plan.channels.length, 0);
  assert.equal(plan.summary.covered, 0);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：维修能力未注册 → 修复类渠道全部「维修能力未就绪」', () => {
  const plan = buildPlan(
    slot(120),
    snap({
      capability: false,
      quota: null,
      counters: { combat: 100, hurt: 20, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      ready: Object.assign(snap({}).ready, { quota: false, repairQueues: false }),
    }),
  );
  assert.equal(byKey(plan, 'freeRepair').reason, '维修能力未就绪');
  assert.equal(byKey(plan, 'repairItem').reason, '维修能力未就绪');
  assert.equal(byKey(plan, 'repairGold').reason, '维修能力未就绪');
});

test('exec 对账：可战上升、伤兵+医院下降 → 已落地；仅内部搬运（伤兵→医院）不算', () => {
  const base = { combat: 100, hurt: 20, hospital: 10 };
  assert.equal(repairLanded(base, { combat: 101, hurt: 20, hospital: 10 }), true);
  assert.equal(repairLanded(base, { combat: 100, hurt: 15, hospital: 10 }), true);
  assert.equal(repairLanded(base, { combat: 100, hurt: 20, hospital: 5 }), true);
  // 伤兵转医院：合计不变，未修复
  assert.equal(repairLanded(base, { combat: 100, hurt: 5, hospital: 25 }), false);
  assert.equal(repairLanded(base, { combat: 100, hurt: 20, hospital: 10 }), false);
  // 缺基线/缺计数一律不认
  assert.equal(repairLanded(null, base), false);
  assert.equal(repairLanded(base, null), false);
});

test('plan：训练道具与钻石同一计划内依次试算，各自按剩余缺口计覆盖', () => {
  const camps = {
    ready: true,
    list: [
      {
        id: 'b1',
        prodArmyId: 101001,
        queueIds: [],
        produceCoin: 100,
        produceOil: 0,
        cur: 0,
        max: 8,
        totalTime: 60,
        productTime: 0,
      },
    ],
    coin: 10000,
    oil: 0,
    freeBuild: 0,
    gold: 1000,
    speedItem: { itemId: 5, amount: 4, secPerUse: 30, useMax: 500000 },
    cooldownPriceRaw: '10|5|2',
  };
  const plan = buildPlan(
    slot(104),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem', 'trainCoin'],
      camps: camps,
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  const item = byKey(plan, 'trainItem');
  const gold = byKey(plan, 'trainGold');
  assert.equal(item.status, 'use');
  assert.equal(item.take, 2);
  assert.equal(item.cost.items['5'], 4);
  assert.equal(gold.status, 'use');
  assert.equal(gold.take, 2);
  assert.equal(gold.cost.gold, 20);
  assert.equal(plan.summary.covered, 4);
  assert.equal(plan.summary.stillGap, 0);

  // 下一轮：道具耗尽、在产 2 兵计入排产，钻石渠道把剩余 2 兵补齐
  const next = buildPlan(
    slot(104),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 2, recast: 0, boxed: 0 },
      routes: ['trainItem', 'trainCoin'],
      camps: Object.assign({}, camps, {
        speedItem: { itemId: 5, amount: 0, secPerUse: 30, useMax: 500000 },
      }),
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  const itemNext = byKey(next, 'trainItem');
  const goldNext = byKey(next, 'trainGold');
  assert.equal(itemNext.status, 'limited');
  assert.equal(goldNext.status, 'use');
  assert.equal(goldNext.take, 2);
  assert.equal(goldNext.cost.gold, 20);
  assert.equal(next.summary.covered, 2);
  assert.equal(next.summary.stillGap, 0);
});

test('plan：道具渠道按单类型最少浪费选型（同浪费取单枚秒数大）', () => {
  const plan = buildPlan(
    slot(102),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['trainItem'],
      camps: {
        ready: true,
        list: [
          {
            id: 'b1',
            prodArmyId: 101001,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 4,
            totalTime: 60,
            productTime: 0,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
        gold: 1000,
        speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
        speedItems: [
          { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
          { itemId: 6, amount: 5, secPerUse: 60, useMax: 500000 },
        ],
        cooldownPriceRaw: '10|5|2',
      },
      ready: Object.assign(snap({}).ready, { camps: true }),
    }),
  );
  const ch = byKey(plan, 'trainItem');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 2);
  assert.equal(ch.cost.items['6'], 2);
  assert.equal(ch.cost.items['5'], undefined);
});

test('plan：无双场景只保留维修渠道，训练/合兵/雷神/兵卡即使数据齐全也不进入计划', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 10, producing: 0, recast: 0, boxed: 5 },
      quota: { commonFreeLeft: 10 },
      itemPool: { itemId: 510002, amount: 10, usable: 10, secPerUse: 28800, useMax: 0 },
      hospital: { wait: 20, repairing: 10, leftList: [60, 120, 600] },
      gold: 1000,
      avaVenue: true,
      routes: ROUTES,
      sceneGate: sceneGate({ kind: KIND.wushuang }),
      camps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 100, produceOil: 0, cur: 0, max: 2, totalTime: 60 }],
        coin: 1000,
        oil: 0,
        freeBuild: 5,
      },
      lowerCamps: {
        ready: true,
        list: [{ id: 'b2', produceCoin: 100, produceOil: 0, cur: 0, max: 2, totalTime: 60 }],
        coin: 1000,
        oil: 0,
        freeBuild: 5,
      },
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcCombat: 10,
        srcEligible: 10,
      },
      ready: Object.assign(snap({}).ready, { items: true, camps: true, merge: true }),
    }),
  );
  const use = plan.channels.filter((c) => c.status === 'use').map((c) => c.key);
  assert.deepEqual(use, ['freeRepair', 'repairItem']);
  // 维修链按剩余缺口依次试算：免费额度之后道具链接着补，不再产生让位行
  assert.equal(byKey(plan, 'repairItem').status, 'use');
  assert.equal(byKey(plan, 'repairItem').take, 3);
  for (const k of [
    'armyBox',
    'trainItem',
    'trainFree',
    'trainGold',
    'merge',
    'thor',
    'trainLower',
    'trainLowerItem',
    'trainLowerGold',
    'trainLowerPaid',
  ]) {
    assert.equal(byKey(plan, k), undefined, k + ' 不应生成渠道行');
  }
  // 免费 10 + 道具 3 计入覆盖；待修 10 条（无时长预估）留给下一轮
  assert.equal(plan.summary.covered, 13);
  assert.equal(plan.summary.stillGap, 17);
  assert.ok(plan.notes.indexOf(WUSHUANG_NOTE) >= 0);
});

test('plan：同规格兵卡带 232 执行句柄（不再只试算）', () => {
  const plan = buildPlan(
    slot(105),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 5 },
      routes: ['armyCard'],
    }),
  );
  const ch = byKey(plan, 'armyBox');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 5);
  assert.deepEqual(ch.exec, { card: { armyId: 101001, num: 5 } });
});

test('plan：下级兵卡开箱合兵，排在训练之前并按对数计覆盖', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ROUTES,
      camps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 100, produceOil: 0, cur: 0, max: 10, totalTime: 60 }],
        coin: 1000,
        oil: 0,
        freeBuild: 0,
      },
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        srcTier: 'normal',
        targetLevel: 5,
        targetTier: 'normal',
        srcCombat: 0,
        srcEligible: 0,
        srcBoxed: 12,
      },
      ready: Object.assign(snap({}).ready, { camps: true, merge: true }),
    }),
  );
  const idx = (k) => plan.channels.findIndex((c) => c.key === k);
  const ch = byKey(plan, 'armyBoxMerge');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 6);
  assert.deepEqual(ch.exec, {
    card: { armyId: 101000, num: 12, merge: { srcArmyId: 101000, pairs: 6, existing: 0 } },
  });
  assert.ok(idx('armyBoxMerge') < idx('trainItem'));
  assert.equal(plan.summary.covered, 6);
  // 展示聚合：两个兵卡动作并回「背包/兵卡」一个渠道
  const cardRows = plan.groups.used.filter((g) => g.label === '背包/兵卡');
  assert.equal(cardRows.length, 1);
  assert.equal(cardRows[0].take, 6);
  assert.equal(
    plan.groups.used.some((g) => /开箱|合兵升级/.test(g.label)),
    false,
  );
  // 雷神渠道本轮不适用（普通槽位），进入「未采用」
  assert.ok(plan.groups.missed.some((g) => g.label === '训练 · 雷神特训'));
});

test('plan：兵卡行先合仓内下级对，再开箱补剩余对（不从合兵渠道重复计）', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['armyCard', 'merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        srcTier: 'normal',
        targetLevel: 5,
        targetTier: 'normal',
        srcCombat: 4,
        srcEligible: 4,
        srcWarehouse: 4,
        srcBoxed: 0,
      },
      ready: Object.assign(snap({}).ready, { merge: true }),
    }),
  );
  const ch = byKey(plan, 'armyBoxMerge');
  assert.equal(ch.status, 'use');
  assert.equal(ch.take, 2);
  assert.deepEqual(ch.exec, {
    card: { armyId: 101000, num: 0, merge: { srcArmyId: 101000, pairs: 2, existing: 2 } },
  });
  const mg = byKey(plan, 'merge');
  assert.equal(mg.status, 'skip');
  assert.equal(mg.reason, '合兵源已被前序渠道使用');
  assert.equal(plan.summary.covered, 2);
});

test('plan：合兵对数按同仓成对计，跨仓零散实例不虚估成对数', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        srcTier: 'normal',
        targetLevel: 5,
        targetTier: 'normal',
        srcCombat: 4,
        srcEligible: 4,
        srcPairs: 1,
        srcStorePairs: 1,
        srcWarehouse: 4,
      },
      ready: Object.assign(snap({}).ready, { merge: true }),
    }),
  );
  const mg = byKey(plan, 'merge');
  assert.equal(mg.status, 'use');
  assert.equal(mg.take, 1);

  const split = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        srcTier: 'normal',
        targetLevel: 5,
        targetTier: 'normal',
        srcCombat: 2,
        srcEligible: 2,
        srcPairs: 0,
        srcStorePairs: 0,
        srcWarehouse: 2,
      },
      ready: Object.assign(snap({}).ready, { merge: true }),
    }),
  );
  const mg2 = byKey(split, 'merge');
  assert.equal(mg2.status, 'skip');
  assert.equal(mg2.reason, '实例未同仓成对或已被跨槽目标保护');
});

test('plan：跨仓各 1 件不成对时，训练渠道按真实可成对量补 2 兵并合 1 对，不虚记覆盖', () => {
  const plan = buildPlan(
    slot(226),
    snap({
      counters: { combat: 225, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['merge', 'trainItem'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 30100,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 2,
        srcEligible: 2,
        srcPairs: 0,
        srcStorePairs: 0,
        srcWarehouse: 2,
      },
      protect: () => 2,
      camps: null,
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 30100,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 5,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 5,
      },
    }),
  );
  const mg = byKey(plan, 'merge');
  assert.equal(mg.status, 'skip');
  assert.equal(mg.reason, '实例未同仓成对或已被跨槽目标保护');
  const lower = byKey(plan, 'trainLower');
  assert.equal(lower.status, 'use');
  assert.equal(lower.take, 1);
  assert.equal(lower.cost.res.coin, 200);
  assert.equal(plan.summary.covered, 1);
  assert.equal(plan.summary.stillGap, 0);
});

test('plan：下级兵卡单次最多 50 对；达合兵上限/库存不足给出原因', () => {
  const capped = buildPlan(
    slot(1000),
    snap({
      counters: { combat: 0, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['armyCard'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        srcTier: 'normal',
        targetLevel: 5,
        targetTier: 'normal',
        srcCombat: 0,
        srcEligible: 0,
        srcBoxed: 300,
      },
    }),
  );
  assert.equal(byKey(capped, 'armyBoxMerge').take, 50);
  assert.deepEqual(byKey(capped, 'armyBoxMerge').exec.card.merge, {
    srcArmyId: 101000,
    pairs: 50,
    existing: 0,
  });

  const noStock = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['armyCard'],
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcBoxed: 1,
      },
    }),
  );
  assert.equal(byKey(noStock, 'armyBoxMerge').status, 'skip');
  assert.equal(byKey(noStock, 'armyBoxMerge').reason, '下级兵卡/同仓兵不足 2 张');

  const cappedLevel = buildPlan(
    slot(110),
    snap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['armyCard'],
      merge: {
        srcMaxLevel: 4,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcBoxed: 20,
      },
    }),
  );
  assert.equal(byKey(cappedLevel, 'armyBoxMerge').status, 'skip');
  assert.equal(byKey(cappedLevel, 'armyBoxMerge').reason, '已达合兵上限');
});

test('plan：主城选点源缺失时训练渠道整条不参与，纯合兵仍可执行', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 10, producing: 0, recast: 0, boxed: 0 },
      hospital: { wait: 20, repairing: 10, leftList: [] },
      gold: 1000,
      routes: ROUTES,
      camps: {
        ready: true,
        list: [{ id: 'b1', produceCoin: 100, produceOil: 0, cur: 0, max: 2, totalTime: 60 }],
        coin: 1000,
        oil: 0,
        freeBuild: 5,
      },
      lowerCamps: {
        ready: true,
        list: [{ id: 'b2', produceCoin: 100, produceOil: 0, cur: 0, max: 2, totalTime: 60 }],
        coin: 1000,
        oil: 0,
        freeBuild: 5,
      },
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        targetLevel: 5,
        srcCombat: 10,
        srcEligible: 10,
      },
      ready: Object.assign(snap({}).ready, { camps: true, merge: true, homeSpot: false }),
    }),
  );
  for (const k of [
    'trainItem',
    'trainFree',
    'trainGold',
    'trainLower',
    'trainLowerItem',
    'trainLowerGold',
    'trainLowerPaid',
  ]) {
    assert.equal(byKey(plan, k), undefined, k + ' 不应生成渠道行');
  }
  assert.equal(byKey(plan, 'merge').status, 'use');
  assert.ok(plan.notes.indexOf(NO_HOME_NOTE) >= 0);
});

const healOf = (over) =>
  Object.assign(
    { ready: true, reason: '', armyType: 101, armWounded: 20, mergeable: true },
    over || {},
  );

test('plan：治疗先于兵卡开箱；治疗只做自己的量，后续渠道照常试算', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 0, producing: 0, recast: 0, boxed: 4 },
      routes: ['freeRepair', 'healWounded', 'armyCard', 'merge'],
      heal: healOf({ armWounded: 25 }),
      merge: {
        srcMaxLevel: 10,
        srcArmyId: 101000,
        srcLevel: 4,
        srcTier: 'normal',
        targetLevel: 5,
        targetTier: 'normal',
        srcCombat: 0,
        srcEligible: 0,
      },
      ready: Object.assign(snap({}).ready, { merge: true }),
    }),
  );
  const keys = plan.channels.map((c) => c.key);
  const hi = keys.indexOf('healWounded');
  assert.ok(hi > 0, '治疗不得排在免费维修之前');
  assert.ok(hi < keys.indexOf('armyBox'), '治疗必须先于兵卡开箱');
  const h = byKey(plan, 'healWounded');
  assert.equal(h.status, 'use');
  assert.equal(h.take, 10);
  assert.deepEqual(h.exec, { heal: { armyType: 101, ref: 101001 } });
  // 兵卡按剩余缺口接着开箱；合兵没有既有对则跳过（不替玩家派生练兵）
  assert.equal(byKey(plan, 'armyBox').status, 'use');
  assert.equal(byKey(plan, 'armyBox').take, 4);
  assert.equal(byKey(plan, 'merge').status, 'skip');
  assert.equal(plan.summary.covered, 14);
  assert.equal(plan.summary.stillGap, 16);
  assert.ok(
    plan.notes.some((n) => n.indexOf('含其它规格 5 个') >= 0),
    '军种全量作用面要在 notes 里说明',
  );
});

test('plan：一键治疗门槛未开 → blocked 并透出原因', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['healWounded'],
      heal: healOf({ ready: false, reason: '当前区服未开放一键治疗' }),
    }),
  );
  const h = byKey(plan, 'healWounded');
  assert.equal(h.status, 'skip');
  assert.equal(h.confidence, 'blocked');
  assert.equal(h.reason, '当前区服未开放一键治疗');
  assert.equal(plan.summary.covered, 0);
});

test('plan：雷神规格 / 降级后合不回目标 → 治疗不进入计划', () => {
  const thor = buildPlan(
    slot(130),
    snap({
      tier: 'thor',
      counters: { combat: 100, hurt: 20, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['healWounded'],
      heal: healOf(),
    }),
  );
  assert.equal(byKey(thor, 'healWounded').reason, '降级后无法合回目标规格');

  const noMerge = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['healWounded'],
      heal: healOf({ mergeable: false }),
    }),
  );
  assert.equal(byKey(noMerge, 'healWounded').reason, '降级后无法合回目标规格');
});

test('plan：合兵渠道关闭时治疗跳过（降级兵无处可合）', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 20, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['healWounded'],
      routesOff: { merge: true },
      heal: healOf(),
    }),
  );
  assert.equal(byKey(plan, 'healWounded').reason, '合兵渠道已关闭');
});

test('plan：免费维修只吃医院待修队列，不把重伤数当可修数', () => {
  const plan = buildPlan(
    slot(130),
    snap({
      counters: { combat: 100, hurt: 30, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      quota: { commonFreeLeft: 100 },
      hospital: { wait: 5, repairing: 0, leftList: [] },
      routes: ['freeRepair'],
    }),
  );
  const free = byKey(plan, 'freeRepair');
  assert.equal(free.status, 'use');
  assert.equal(free.take, 5);
  assert.equal(plan.summary.covered, 5);
});

test('plan：兵卡本轮 50 对之外仍有库存时，合兵按剩余源跳过、不下级造兵', () => {
  const plan = buildPlan(
    slot(200),
    snap({
      counters: { combat: 0, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
      routes: ['armyCard', 'merge'],
      merge: {
        srcMaxLevel: 110,
        srcArmyId: 101000,
        srcLevel: 100,
        srcTier: 'normal',
        targetLevel: 101,
        targetTier: 'normal',
        srcCombat: 0,
        srcEligible: 0,
        srcBoxed: 300,
      },
      lowerCamps: {
        ready: true,
        list: [
          {
            id: 'b1',
            pos: 1,
            prodArmyId: 101000,
            queueIds: [],
            produceCoin: 100,
            produceOil: 0,
            cur: 0,
            max: 10,
            totalTime: 60,
          },
        ],
        coin: 1000,
        oil: 0,
        freeBuild: 100,
      },
      ready: Object.assign(snap({}).ready, { merge: true }),
    }),
  );
  assert.equal(byKey(plan, 'armyBoxMerge').take, 50);
  const mg = byKey(plan, 'merge');
  assert.equal(mg.status, 'skip');
  assert.equal(mg.reason, '低一级可合实例不足 2');
  // 训练渠道未启用：不派生下级训练链
  assert.equal(byKey(plan, 'trainLower'), undefined);
  assert.equal(byKey(plan, 'trainLowerItem'), undefined);
  assert.equal(plan.summary.covered, 50);
});

test('plan：接力续跑以实际缺口 need 为准，不被「计划投影已覆盖」误导', () => {
  // 20261213 真机：新计划 covered=need=27（17 对兵卡 + 10 对下级训练），
  // stillGap=0 只代表「能覆盖」，这一轮没有执行，接力却按它收工。
  assert.equal(planHasGap({ counters: { need: 27 }, summary: { stillGap: 0 } }), true);
  assert.equal(planHasGap({ counters: { need: 0 }, summary: { stillGap: 0 } }), false);
  assert.equal(planHasGap({ counters: { need: 0 }, summary: { stillGap: 5 } }), false);
  assert.equal(planHasGap(null), false);
});

// ---- 雷神特训渠道（P5d）----

const thorRow = (over) =>
  Object.assign(
    {
      rowId: 9001,
      rowLevel: 1,
      outArmyId: 504401,
      materialId: 30100,
      avail: 10,
      timeSec: 4920,
      res: [
        { type: 20, amount: 800 },
        { type: 5, amount: 500000 },
      ],
      resBal: { 20: 10000, 5: 5000000 },
    },
    over || {},
  );

const thorOf = (over) =>
  Object.assign(
    {
      targetArmyId: 504401,
      targetLevel: 1,
      batchMax: 10,
      diamondRatio: 1,
      freeLeft: 0,
      gold: 100000,
      options: [thorRow()],
    },
    over || {},
  );

const thorSnap = (over) =>
  snap(
    Object.assign(
      {
        tier: 'thor',
        routes: ['thor'],
        counters: { combat: 100, hurt: 0, hospital: 0, producing: 0, recast: 0, boxed: 0 },
        hospital: { wait: 0, repairing: 0, leftList: [], leftSec: 0 },
        thor: thorOf(),
        ready: Object.assign(snap({}).ready, { thor: true }),
      },
      over || {},
    ),
  );

test('plan：雷神特训 —— 免费次数与钻石即时同时排，资源/钻石分别记账', () => {
  const plan = buildPlan(slot(105), thorSnap({ thor: thorOf({ freeLeft: 2 }), gold: 100000 }));
  const free = byKey(plan, 'thorFree');
  const gold = byKey(plan, 'thorGold');
  assert.equal(free.status, 'use');
  assert.equal(free.take, 2);
  assert.equal(free.cost.res['20'], 1600);
  assert.equal(free.cost.gold, 0);
  assert.equal(free.exec.thor.mode, 'free');
  assert.equal(free.exec.thor.rowId, 9001);
  assert.equal(free.exec.thor.materialId, 30100);
  assert.equal(gold.status, 'use');
  assert.equal(gold.take, 3);
  // ceil(ceil(4920*3/60)) = 246 钻
  assert.equal(gold.cost.gold, 246);
  assert.equal(gold.cost.res['5'], 1500000);
  assert.equal(gold.exec.thor.mode, 'gold');
  assert.equal(plan.summary.covered, 5);
  assert.equal(plan.summary.stillGap, 0);
  assert.equal(plan.summary.cost.gold, 246);
  assert.equal(plan.groups.used[0].label, '训练 · 雷神特训');
  assert.equal(plan.groups.used[0].take, 5);
});

test('plan：雷神特训 —— 今日免费次数未观测时只走钻石即时并给出备注', () => {
  const plan = buildPlan(slot(105), thorSnap({ thor: thorOf({ freeLeft: null }) }));
  const free = byKey(plan, 'thorFree');
  const gold = byKey(plan, 'thorGold');
  assert.equal(free.status, 'skip');
  assert.match(free.reason, /未观测/);
  assert.equal(gold.status, 'use');
  assert.equal(gold.take, 5);
  assert.ok(plan.notes.some((n) => /英雄即时次数未观测/.test(n)));
});

test('plan：雷神特训 —— 资源余额未知不排（未知不当 0 也不当足额）', () => {
  const plan = buildPlan(
    slot(105),
    thorSnap({ thor: thorOf({ freeLeft: 5, options: [thorRow({ resBal: { 20: null, 5: 1 } })] }) }),
  );
  assert.equal(plan.summary.covered, 0);
  assert.equal(byKey(plan, 'thorFree').status, 'skip');
  assert.equal(byKey(plan, 'thorGold').status, 'skip');
  assert.match(
    plan.groups.missed.find((g) => g.label === '训练 · 雷神特训').reason,
    /资源余额未就绪/,
  );
});

test('plan：雷神特训 —— 队列进行中不试算（4186 会被拒、4184 会转慢队列）', () => {
  const plan = buildPlan(
    slot(105),
    thorSnap({
      counters: { combat: 100, hurt: 0, hospital: 0, producing: 3, recast: 0, boxed: 0 },
    }),
  );
  const ch = byKey(plan, 'thor');
  assert.equal(ch.status, 'skip');
  assert.equal(ch.confidence, 'blocked');
  assert.match(ch.reason, /队列进行中/);
});

test('plan：雷神特训 —— 钻石按批量上限逐批计价，余额只够部分时按可负担数收短', () => {
  const opt = thorRow({
    avail: 20,
    timeSec: 60,
    res: [],
    resBal: {},
  });
  const plan = buildPlan(
    slot(112),
    thorSnap({
      thor: thorOf({ freeLeft: 0, gold: 12, options: [opt] }),
    }),
  );
  const gold = byKey(plan, 'thorGold');
  // 10+2 两批：ceil(60*10/60)=10 + ceil(60*2/60)=2 = 12
  assert.equal(gold.take, 12);
  assert.equal(gold.cost.gold, 12);
  assert.equal(plan.summary.covered, 12);
  // 余额只够 10：第二批放不下
  const poor = buildPlan(
    slot(112),
    thorSnap({ thor: thorOf({ freeLeft: 0, gold: 10, options: [opt] }) }),
  );
  assert.equal(byKey(poor, 'thorGold').take, 10);
  assert.equal(byKey(poor, 'thorGold').cost.gold, 10);
});
