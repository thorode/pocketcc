// 战备坞 P5c 执行层（101/163/205 载荷与编排）单测：fake net + 只读 ACL 依赖注入。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  executePlan,
  runCard,
  runHeal,
  runMerge,
  runThor,
  runTrain,
} from '../../extension/src/feats/battle/war-dock/troop/exec/index.js';
import {
  buildCardPlace,
  buildHealAll,
  buildMerge,
  buildOrder,
  buildSpeedByGold,
  buildSpeedByItem,
  buildThorImmediate,
  buildThorStart,
  buildWarehouseInfo,
  buildWarehouseMerge,
} from '../../extension/src/feats/battle/war-dock/troop/exec/payloads.js';
import { unitTimeOf } from '../../extension/src/feats/battle/war-dock/troop/unit-time.js';

const OK101 = { ok: true, code: 0, data: { building: { curProductNum: 0 } } };

function netOf(handler) {
  const sent = [];
  const calls = [];
  return {
    sent,
    calls,
    sendGuarded: async (cmd, body, opts) => {
      sent.push({ cmd, body });
      calls.push({ cmd, body, opts });
      const out = handler ? handler(cmd, body, sent.length) : null;
      if (!out) return { ok: true, code: 0, data: { res: 'suc' } };
      if (out instanceof Error) throw out;
      return out;
    },
  };
}

const poolOf = (map, store) => ({
  total: (map || []).length + (store || []).reduce((n, g) => n + g.ids.length, 0),
  map: map || [],
  store: store || [],
});

function depsWith(camps, over) {
  return Object.assign(
    {
      campApi: {
        forArmy(armyId) {
          return camps[armyId] || null;
        },
        freePos(pos, armyId, occupied) {
          const i = occupied.length;
          const sp = { x: 10 + i, y: 20 + i, posId: 100000 + i };
          occupied.push(sp.posId);
          return sp;
        },
      },
      armyApi: {
        mergePool: () => ({ total: 0, map: [], store: [] }),
        spec: (id) => (Number(id) === 101001 ? { level: 1 } : null),
      },
      now: 1000,
      log: { warn() {}, info() {} },
      wait: async () => {},
    },
    over || {},
  );
}

const camp = (over) =>
  Object.assign(
    {
      id: 'b1',
      pos: 500,
      prodArmyId: 101001,
      queueIds: [],
      cur: 0,
      max: 5,
      totalTime: 60,
      productTime: 0,
      coin: 1000,
      oil: 0,
      speedItem: null,
      cooldownPriceRaw: null,
      gold: 0,
    },
    over || {},
  );

test('exec payload：101/163/205/137/232/218/244 协议体', () => {
  assert.deepEqual(buildWarehouseInfo(27001), { buildId: '27001' });
  assert.deepEqual(buildCardPlace(30100, 3.9), { armyId: 30100, num: 3, posList: [] });
  assert.deepEqual(buildOrder(123, 4.9, 7.1), { id: '123', x: 4, y: 7 });
  assert.deepEqual(buildHealAll(301), { armyType: 301 });
  assert.deepEqual(buildSpeedByItem(['a', 'b'], 5, 3), {
    buildingIds: ['a', 'b'],
    items: [{ itemId: 5, itemCount: 3 }],
  });
  assert.deepEqual(buildSpeedByGold(['a']), { buildingIds: ['a'], isUseGold: 1 });
  assert.deepEqual(buildWarehouseMerge('w1', '7', '8'), {
    buildId: 'w1',
    delId: '7',
    targetId: '8',
  });
  assert.deepEqual(buildThorStart(9001, 3.9), {
    header: {},
    startGloriousWorldTraining: { id: 9001, num: 3 },
  });
  assert.deepEqual(buildThorImmediate(9001, 2), {
    header: {},
    immediatelyGloriousWorldTraining: { id: 9001, num: 2 },
  });
  const many = Array.from({ length: 60 }, (_, i) => String(i + 1));
  assert.equal(buildMerge(many).armyIds.length, 50);
});

test('exec 训练 · 免费额度：逐兵 101，回执 curProductNum=0 时不发加速', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
    },
  };
  const net = netOf(() => OK101);
  const r = await runTrain(
    net,
    { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }] },
    depsWith(camps),
  );
  assert.equal(r.ok, true);
  assert.equal(net.sent.length, 2);
  assert.deepEqual(net.sent[0], { cmd: 101, body: { id: 'b1', x: 10, y: 20 } });
  assert.deepEqual(net.sent[1], { cmd: 101, body: { id: 'b1', x: 11, y: 21 } });
});

test('exec 训练 · 主城占位数据未就绪 → 直接拒绝', async () => {
  const camps = { 101001: { ready: true, list: [camp()] } };
  const net = netOf();
  const base = depsWith(camps);
  const deps = Object.assign(base, {
    campApi: Object.assign({}, base.campApi, { homeReady: () => false }),
  });
  const r = await runTrain(
    net,
    { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 1 }] },
    deps,
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, '主城占位数据未就绪：请稍候片刻再试');
  assert.equal(net.sent.length, 0);
});

test('exec 训练 · 免费额度未生效（回执仍排队）→ 停止', async () => {
  const camps = { 101001: { ready: true, list: [camp()] } };
  const net = netOf(() => ({ ok: true, code: 0, data: { building: { curProductNum: 1 } } }));
  const r = await runTrain(
    net,
    { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 1 }] },
    depsWith(camps),
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, '免费立即完成未生效');
});

test('exec 训练 · 道具加速按回执队列时间即时重算枚数', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000, name: '测试加速' },
    },
  };
  let n = 0;
  const net = netOf((cmd) => {
    if (cmd === 101) {
      n++;
      return {
        ok: true,
        code: 0,
        data: { building: { curProductNum: n, proLastTime: 60, proTime: 1060 } },
      };
    }
    return null;
  });
  const r = await runTrain(
    net,
    { mode: 'item', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }] },
    depsWith(camps),
  );
  assert.equal(r.ok, true);
  assert.equal(net.sent.length, 3);
  assert.deepEqual(net.sent[2], {
    cmd: 163,
    body: { buildingIds: ['b1'], items: [{ itemId: 5, itemCount: 4 }] },
  });
  // 实际消耗带道具名，toast/日志不再只有「道具#5」
  assert.equal(r.cost.itemNames['5'], '测试加速');
  // 回执 proLastTime 被记住（按等级），供后续计划预估算
  assert.equal(unitTimeOf(1), 60);
});

test('exec 训练 · 逐单播报已受理数（进度条按单推进，不等整批下单完）', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
    },
  };
  let n = 0;
  const net = netOf((cmd) => {
    if (cmd === 101) {
      n++;
      return {
        ok: true,
        code: 0,
        data: { building: { curProductNum: n, proLastTime: 60, proTime: 1060 } },
      };
    }
    return null;
  });
  const live = [];
  const r = await runTrain(
    net,
    { mode: 'item', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 3 }] },
    depsWith(camps, { onTrainLive: (v) => live.push(v) }),
  );
  assert.equal(r.ok, true);
  // 探针 1 单 → 补单 2 单逐单播报，收尾再播一次绝对量
  assert.deepEqual(live, [1, 2, 3, 3]);
});

test('exec 训练 · 金币加速按 5030 逐兵计价', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      cooldownPriceRaw: '10|5|2',
      gold: 1000,
    },
  };
  let n = 0;
  const net = netOf((cmd) => {
    if (cmd === 101) {
      n++;
      return {
        ok: true,
        code: 0,
        data: { building: { curProductNum: n, proLastTime: 60, proTime: 1060 } },
      };
    }
    return null;
  });
  const r = await runTrain(
    net,
    { mode: 'gold', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }] },
    depsWith(camps),
  );
  assert.equal(r.ok, true);
  assert.deepEqual(net.sent[2], { cmd: 163, body: { buildingIds: ['b1'], isUseGold: 1 } });
});

test('exec 训练 · 无落点/下单拒绝 → 不发加速', async () => {
  const camps = { 101001: { ready: true, list: [camp()] } };
  const noSpot = depsWith(camps, {
    campApi: { forArmy: () => camps[101001], freePos: () => null },
  });
  const net1 = netOf();
  const r1 = await runTrain(
    net1,
    { mode: 'item', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 1 }] },
    noSpot,
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, '无可用落兵点');
  assert.equal(net1.sent.length, 0);

  const net2 = netOf(() => ({ ok: false, code: 7, reason: 'param error' }));
  const r2 = await runTrain(
    net2,
    { mode: 'item', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }] },
    depsWith(camps),
  );
  assert.equal(r2.ok, false);
  assert.equal(net2.sent.length, 1);
});

test('exec 训练 · 时长未知：探针回执核算后可整批加速', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
    },
  };
  let n = 0;
  const net = netOf((cmd) => {
    if (cmd === 101) {
      n++;
      const ids = Array.from({ length: n }, (_, i) => 9001 + i);
      return {
        ok: true,
        code: 0,
        data: { building: { curProductNum: n, proLastTime: 60, proTime: 1060, productIds: ids } },
      };
    }
    return null;
  });
  const r = await runTrain(
    net,
    {
      mode: 'item',
      timeUnknown: true,
      byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }],
    },
    depsWith(camps),
  );
  assert.equal(r.ok, true);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 101, 163],
  );
  assert.deepEqual(net.sent[2], {
    cmd: 163,
    body: { buildingIds: ['b1'], items: [{ itemId: 5, itemCount: 4 }] },
  });
});

test('exec 训练 · 时长未知且池不够：207 撤销探针实例，不发加速', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      speedItem: { itemId: 5, amount: 1, secPerUse: 30, useMax: 500000 },
    },
  };
  const net = netOf((cmd) => {
    if (cmd === 101) {
      return {
        ok: true,
        code: 0,
        data: {
          building: { curProductNum: 1, proLastTime: 60, proTime: 1060, productIds: [9001] },
        },
      };
    }
    return null;
  });
  const r = await runTrain(
    net,
    {
      mode: 'item',
      timeUnknown: true,
      byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }],
    },
    depsWith(camps),
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, '训练加速道具不足');
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 207],
  );
  assert.deepEqual(net.sent[1].body, { buildingid: 'b1', armyid: '9001' });
});

test('exec 训练 · 时长未知且池只够部分：按可覆盖批次裁剪下单，不整单撤销', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp({ max: 8 })],
      // 4 枚 × 30 秒 = 120 秒，只够覆盖 2 个 60 秒兵
      speedItem: { itemId: 5, amount: 4, secPerUse: 30, useMax: 500000 },
    },
  };
  let n = 0;
  const net = netOf((cmd) => {
    if (cmd === 101) {
      n++;
      return {
        ok: true,
        code: 0,
        data: {
          building: {
            curProductNum: n,
            proLastTime: 60,
            proTime: 1060,
            productIds: [9000 + n],
          },
        },
      };
    }
    return null;
  });
  const r = await runTrain(
    net,
    {
      mode: 'item',
      timeUnknown: true,
      byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 4 }],
    },
    depsWith(camps),
  );
  assert.equal(r.ok, true);
  assert.equal(r.trained, 2);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 101, 163],
  );
  assert.deepEqual(net.sent[2], {
    cmd: 163,
    body: { buildingIds: ['b1'], items: [{ itemId: 5, itemCount: 4 }] },
  });
  assert.equal(r.cost.items['5'], 4);
});

test('exec 训练 · 207 撤销保留 int64 实例 id 精度（不转 Number）', async () => {
  const bigId = '4969778553573990641';
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      speedItem: { itemId: 5, amount: 1, secPerUse: 30, useMax: 500000 },
    },
  };
  const net = netOf((cmd) => {
    if (cmd === 101) {
      return {
        ok: true,
        code: 0,
        data: {
          building: { curProductNum: 1, proLastTime: 60, proTime: 1060, productIds: [bigId] },
        },
      };
    }
    return null;
  });
  const r = await runTrain(
    net,
    {
      mode: 'item',
      timeUnknown: true,
      byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }],
    },
    depsWith(camps),
  );
  assert.equal(r.ok, false);
  assert.deepEqual(net.sent[1], { cmd: 207, body: { buildingid: 'b1', armyid: bigId } });
});

test('exec 训练 · 时长未知且回执缺时长：撤销并拒绝', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
    },
  };
  const net = netOf((cmd) => {
    if (cmd === 101) {
      return {
        ok: true,
        code: 0,
        data: { building: { curProductNum: 1, proLastTime: 0, proTime: 0, productIds: [9001] } },
      };
    }
    return null;
  });
  const r = await runTrain(
    net,
    {
      mode: 'item',
      timeUnknown: true,
      byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }],
    },
    depsWith(camps),
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, '单兵时长回执缺失');
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 207],
  );
});

test('exec 训练 · sweep 营地无新单也进 163，并回报实际消耗', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [
        camp({ id: 'b2', pos: 501, cur: 0, queueIds: [], produceCoin: 100 }),
        camp({ id: 'b1', pos: 500, cur: 2, queueIds: ['1', '2'], productTime: 1000 }),
      ],
      speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
    },
  };
  const net = netOf(() => OK101);
  const r = await runTrain(
    net,
    {
      mode: 'item',
      byCamp: [{ id: 'b2', pos: 501, armyId: 101001, units: 1 }],
      sweep: [{ id: 'b1', armyId: 101001 }],
    },
    depsWith(camps),
  );
  assert.equal(r.ok, true);
  assert.equal(r.trained, 1);
  assert.equal(r.cost.res.coin, 100);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 163],
  );
  assert.deepEqual(net.sent[1], {
    cmd: 163,
    body: { buildingIds: ['b1'], items: [{ itemId: 5, itemCount: 2 }] },
  });
  assert.equal(r.cost.items['5'], 2);
});

test('exec 训练 · 探针闸把在产哨兵营地旧队列也算进加速池', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [
        camp({ id: 'b2', pos: 501, cur: 0, queueIds: [] }),
        camp({ id: 'b1', pos: 500, cur: 2, queueIds: ['1', '2'], productTime: 1000 }),
      ],
      speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
    },
  };
  let n = 0;
  const net = netOf((cmd) => {
    if (cmd !== 101) return null;
    n++;
    return {
      ok: true,
      code: 0,
      data: { building: { curProductNum: n, proLastTime: 60, proTime: 1060 } },
    };
  });
  const r = await runTrain(
    net,
    {
      mode: 'item',
      timeUnknown: true,
      byCamp: [{ id: 'b2', pos: 501, armyId: 101001, units: 2 }],
      sweep: [{ id: 'b1', armyId: 101001 }],
    },
    depsWith(camps),
  );
  assert.equal(r.ok, true);
  // b2 探针 60 + 第二单 60；b1 旧队列 2 兵 × 60 → 合计 180 秒 → 6 枚
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 101, 163],
  );
  assert.deepEqual(net.sent[2], {
    cmd: 163,
    body: { buildingIds: ['b2', 'b1'], items: [{ itemId: 5, itemCount: 6 }] },
  });
});

test('exec 合兵 · 单批 ≤50、发后重读并使用 shared used 去重', async () => {
  let remaining = Array.from({ length: 60 }, (_, i) => String(1000 + i));
  const net = netOf((cmd, body) => {
    if (cmd !== 205) return null;
    const used = new Set(body.armyIds);
    remaining = remaining.filter((id) => !used.has(id));
    return { ok: true, code: 0, data: { res: 'suc' } };
  });
  const deps = depsWith({}, { armyApi: { mergePool: () => poolOf(remaining.slice(), []) } });
  const used = Object.create(null);
  const r = await runMerge(
    net,
    { srcArmyId: 30100, pairs: 30 },
    Object.assign(deps, { mergeUsed: used }),
  );
  assert.equal(r.ok, true);
  assert.equal(r.merged, 30);
  assert.equal(net.sent.length, 2);
  assert.equal(net.sent[0].body.armyIds.length, 50);
  assert.equal(net.sent[1].body.armyIds.length, 10);
  // 第二批不会重发第一批实例
  const first = new Set(net.sent[0].body.armyIds);
  assert.equal(
    net.sent[1].body.armyIds.some((id) => first.has(id)),
    false,
  );
});

test('exec 合兵 · 无源/业务拒绝都只收短，不判失败', async () => {
  const net = netOf();
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 1 }, depsWith({}));
  assert.equal(r.ok, true);
  assert.equal(r.merged, 0);
  assert.equal(r.short, true);

  const net2 = netOf(() => ({ ok: false, code: 9, reason: 'merge refused' }));
  const deps = depsWith({}, { armyApi: { mergePool: () => poolOf(['1', '2'], []) } });
  const r2 = await runMerge(net2, { srcArmyId: 30100, pairs: 1 }, deps);
  assert.equal(r2.ok, true);
  assert.equal(r2.merged, 0);
  assert.equal(r2.short, true);
});

test('exec 合兵 · 两仓各一个实例配不成对：零对收短，不发 218', async () => {
  const net = netOf();
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: () =>
          poolOf(
            [],
            [
              { buildId: 'w1', ids: ['7'] },
              { buildId: 'w2', ids: ['8'] },
            ],
          ),
      },
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 1 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 0);
  assert.equal(r.short, true);
  assert.equal(net.sent.length, 0);
});

test('exec 编排 · 合兵零对后训练仍继续，按收短记账', async () => {
  const camps = { 101000: { ready: true, list: [camp({ prodArmyId: 101000 })] } };
  const net = netOf((cmd) => (cmd === 101 ? OK101 : null));
  const deps = depsWith(camps, { armyApi: { mergePool: () => poolOf([], []) } });
  const r = await executePlan(
    net,
    {
      channels: [
        { status: 'use', exec: { merge: { srcArmyId: 30100, pairs: 1 } } },
        {
          status: 'use',
          exec: {
            train: { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101000, units: 1 }] },
          },
        },
      ],
    },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.merged, 0);
  assert.equal(r.trained, 1);
  assert.equal(r.short, true);
});

test('exec 编排 · report 只记实际落地的渠道动作', async () => {
  const camps = { 101000: { ready: true, list: [camp({ prodArmyId: 101000 })] } };
  const net = netOf((cmd) => (cmd === 101 ? OK101 : null));
  const deps = depsWith(camps, { armyApi: { mergePool: () => poolOf([], []) } });
  const r = await executePlan(
    net,
    {
      channels: [
        {
          key: 'merge',
          label: '合兵',
          status: 'use',
          exec: { merge: { srcArmyId: 30100, pairs: 1 } },
        },
        {
          key: 'trainItem',
          label: '训练',
          status: 'use',
          exec: {
            train: { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101000, units: 1 }] },
          },
        },
      ],
    },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.report.length, 1);
  assert.equal(r.report[0].key, 'trainItem');
  assert.equal(r.report[0].label, '训练');
  assert.equal(r.report[0].trained, 1);
  assert.ok(r.report[0].cost);
});

test('exec 合兵 · 训练后实例推送滞后：轮询等上账再合', async () => {
  let reads = 0;
  const net = netOf();
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: () => {
          reads++;
          return poolOf(reads >= 3 ? ['11', '22'] : [], []);
        },
      },
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 1, afterTrain: true }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(net.sent.length, 1);
  assert.deepEqual(net.sent[0].body, { armyIds: ['11', '22'] });
});

test('exec 合兵 · 半批先合、剩余实例后续上账继续合满', async () => {
  let polls = 0;
  const pool = [['1', '2'], [], ['3', '4']];
  const net = netOf();
  const deps = depsWith(
    {},
    {
      armyApi: { mergePool: () => poolOf(pool[Math.min(polls++, pool.length - 1)], []) },
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 2, afterTrain: true }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 2);
  assert.deepEqual(
    net.sent.map((s) => s.body.armyIds),
    [
      ['1', '2'],
      ['3', '4'],
    ],
  );
});

test('exec 进度 · runMerge 每批落地即播报 onMergeLive（不等渠道结束）', async () => {
  let polls = 0;
  const pool = [['1', '2'], [], ['3', '4']];
  const net = netOf();
  const ticks = [];
  const deps = depsWith(
    {},
    {
      armyApi: { mergePool: () => poolOf(pool[Math.min(polls++, pool.length - 1)], []) },
      onMergeLive: (n) => ticks.push(n),
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 2, afterTrain: true }, deps);
  assert.equal(r.merged, 2);
  assert.deepEqual(ticks, [1, 2]);
});

test('exec 进度 · executePlan 逐渠道播报本轮计数（训练下单即 tick，结束为渠道合计）', async () => {
  const camps = { 101000: { ready: true, list: [camp({ prodArmyId: 101000 })] } };
  const net = netOf((cmd) => (cmd === 101 ? OK101 : null));
  const seen = [];
  const deps = depsWith(camps, {
    armyApi: { mergePool: () => poolOf([], []) },
    onProgress: (p) => seen.push(p),
  });
  const r = await executePlan(
    net,
    {
      channels: [
        {
          key: 'merge',
          label: '合兵',
          status: 'use',
          exec: { merge: { srcArmyId: 30100, pairs: 1 } },
        },
        {
          key: 'trainItem',
          label: '训练',
          status: 'use',
          exec: {
            train: { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101000, units: 2 }] },
          },
        },
      ],
    },
    deps,
  );
  assert.equal(r.trained, 2);
  assert.ok(
    seen.some((p) => p.trained === 1),
    '第一单落地就应有中间进度',
  );
  assert.equal(seen[seen.length - 1].trained, 2);
  assert.ok(seen.every((p) => typeof p.merged === 'number'));
});

test('exec 合兵 · 上账后长时间无新源：按已合数收工并标记 short', async () => {
  const net = netOf();
  const deps = depsWith({}, { armyApi: { mergePool: () => poolOf(['1', '2'], []) } });
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 3, afterTrain: true }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(r.short, true);
  assert.equal(net.sent.length, 1);
});

test('exec 合兵 · 仓库同仓逐对走 218，并按应答回写目标升级', async () => {
  const net = netOf((cmd) =>
    cmd === 218 ? { ok: true, code: 0, data: { res: 'suc', targetId: '8', armyId: 30101 } } : null,
  );
  const writes = [];
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: () => poolOf([], [{ buildId: 'w1', ids: ['7', '8'] }]),
        applyMergeUpgrade(targetId, armyId) {
          writes.push([String(targetId), armyId]);
          return true;
        },
      },
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 1 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.deepEqual(net.sent, [{ cmd: 218, body: { buildId: 'w1', delId: '7', targetId: '8' } }]);
  assert.deepEqual(writes, [['8', 30101]]);
});

test('exec 合兵 · 218 应答缺 armyId：不回写并收短回执', async () => {
  const net = netOf((cmd) =>
    cmd === 218 ? { ok: true, code: 0, data: { res: 'suc', targetId: '8' } } : null,
  );
  const writes = [];
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: () => poolOf([], [{ buildId: 'w1', ids: ['7', '8'] }]),
        applyMergeUpgrade(targetId, armyId) {
          writes.push([String(targetId), armyId]);
          return true;
        },
      },
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 1 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(r.short, true);
  assert.equal(writes.length, 0);
});

test('exec 合兵 · 205 按应答 targetIds 计对数（部分落地不收满）', async () => {
  const net = netOf((cmd) =>
    cmd === 205 ? { ok: true, code: 0, data: { res: 'suc', targetIds: ['t1'] } } : null,
  );
  const deps = depsWith({}, { armyApi: { mergePool: () => poolOf(['1', '2', '3', '4'], []) } });
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 2 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(r.short, true);
  assert.equal(net.sent.length, 1);
});

test('exec 合兵 · 205 应答 res≠suc：不计对数并收短回执', async () => {
  const net = netOf((cmd) => (cmd === 205 ? { ok: true, code: 0, data: { res: 'fail' } } : null));
  const deps = depsWith({}, { armyApi: { mergePool: () => poolOf(['1', '2'], []) } });
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 1 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 0);
  assert.equal(r.short, true);
  assert.equal(net.sent.length, 1);
});

test('exec 合兵 · 图上优先 205，再仓库 218，对数不超计划', async () => {
  const net = netOf(() => ({ ok: true, code: 0, data: { res: 'suc' } }));
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: () => poolOf(['1', '2'], [{ buildId: 'w1', ids: ['7', '8', '9', '10'] }]),
      },
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 2 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 2);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [205, 218],
  );
  assert.deepEqual(net.sent[0].body, { armyIds: ['1', '2'] });
  assert.deepEqual(net.sent[1].body, { buildId: 'w1', delId: '7', targetId: '8' });
});

test('exec 合兵 · 仓库对被拒 → 保留已合数收短回执', async () => {
  const net = netOf((cmd) => (cmd === 218 ? { ok: false, code: 9, reason: 'refused' } : null));
  const deps = depsWith(
    {},
    {
      armyApi: { mergePool: () => poolOf(['1', '2'], [{ buildId: 'w1', ids: ['7', '8'] }]) },
    },
  );
  const r = await runMerge(net, { srcArmyId: 30100, pairs: 2 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(r.short, true);
});

test('exec 编排 · 合兵未满时透出 mergePlanned/short', async () => {
  const net = netOf();
  const deps = depsWith({}, { armyApi: { mergePool: () => poolOf(['1', '2'], []) } });
  const r = await executePlan(
    net,
    { channels: [{ status: 'use', exec: { merge: { srcArmyId: 30100, pairs: 2 } } }] },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(r.mergePlanned, 2);
  assert.equal(r.short, true);
});

test('exec 编排 · 合成链材料步按计划顺序下发并回报 chainSteps/chainSrcs', async () => {
  const pools = {
    30100: poolOf(['1', '2'], []),
    30000: poolOf(['3', '4', '5', '6'], []),
  };
  const net = netOf((cmd, body) => {
    if (cmd === 205) {
      const tids = body.armyIds.map((_, i) => 't' + i);
      return { ok: true, code: 0, data: { res: 'suc', targetIds: tids } };
    }
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: (id) => pools[id] || poolOf([], []),
        states: (id) => ({ combat: id === 30000 ? 6 : 0 }),
      },
    },
  );
  const r = await executePlan(
    net,
    {
      channels: [
        {
          status: 'use',
          exec: {
            merge: { srcArmyId: 30100, pairs: 1 },
            merges: [{ srcArmyId: 30000, pairs: 2 }],
          },
        },
      ],
    },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.merged, 3);
  assert.equal(r.chainSteps, 2);
  assert.equal(r.mergePlanned, 3);
  assert.equal(r.chainSrcs.length, 1);
  assert.deepEqual(r.chainSrcs[0], { armyId: 30000, merged: 2, beforeCombat: 6 });
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [205, 205],
  );
});

test('exec 编排 · 仅合成链（无直接合兵）也能单独执行', async () => {
  const net = netOf((cmd, body) => {
    if (cmd === 205) {
      const tids = body.armyIds.map((_, i) => 'x' + i);
      return { ok: true, code: 0, data: { res: 'suc', targetIds: tids } };
    }
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: () => poolOf(['1', '2'], []),
        states: () => ({ combat: 2 }),
      },
    },
  );
  const r = await executePlan(
    net,
    { channels: [{ status: 'use', exec: { merges: [{ srcArmyId: 30000, pairs: 1 }] } }] },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.equal(r.chainSteps, 1);
  assert.equal(r.mergePlanned, 1);
});

test('exec 兵卡 · 137 查空位后 232 放置，posList 为空（仓库优先）', async () => {
  const net = netOf((cmd) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 10 } };
    if (cmd === 232) {
      return { ok: true, code: 0, data: { armies: [{ warehouseId: 'w1' }, {}, {}] } };
    }
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 4,
      },
    },
  );
  const r = await runCard(net, { armyId: 30101, num: 3 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.placed, 3);
  assert.equal(r.short, false);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [137, 232],
  );
  assert.deepEqual(net.sent[0].body, { buildId: 'w1' });
  assert.deepEqual(net.sent[1].body, { armyId: 30101, num: 3, posList: [] });
});

test('exec 兵卡 · 空位不足按空位收短，不超发', async () => {
  const net = netOf((cmd) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 5 } };
    if (cmd === 232) {
      return {
        ok: true,
        code: 0,
        data: { armies: [{ warehouseId: 'w1' }, { warehouseId: 'w1' }] },
      };
    }
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 3,
      },
    },
  );
  const r = await runCard(net, { armyId: 30101, num: 4 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.placed, 2);
  assert.equal(r.short, true);
  assert.deepEqual(net.sent[1].body, { armyId: 30101, num: 2, posList: [] });
});

test('exec 兵卡 · 驻兵仓已满：直接拒绝，不发 232', async () => {
  const net = netOf((cmd) => (cmd === 137 ? { ok: true, code: 0, data: { latticeNum: 2 } } : null));
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 2,
      },
    },
  );
  const r = await runCard(net, { armyId: 30101, num: 1 }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.reason, '驻兵仓库已满，无法开箱');
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [137],
  );
});

test('exec 兵卡 · 232 应答 armies 为空：判未落地', async () => {
  const net = netOf((cmd) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 10 } };
    if (cmd === 232) return { ok: true, code: 0, data: { armies: [] } };
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 0,
      },
    },
  );
  const r = await runCard(net, { armyId: 30101, num: 1 }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.reason, '兵卡放置未落地');
});

test('exec 兵卡 · 下级兵卡开箱后 218 同仓逐对合兵并回写目标升级', async () => {
  const net = netOf((cmd, body) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 10 } };
    if (cmd === 232) {
      return {
        ok: true,
        code: 0,
        data: {
          armies: [
            { warehouseId: 'w1' },
            { warehouseId: 'w1' },
            { warehouseId: 'w1' },
            { warehouseId: 'w1' },
          ],
        },
      };
    }
    if (cmd === 218) {
      return { ok: true, code: 0, data: { res: 'suc', targetId: body.targetId, armyId: 30101 } };
    }
    return null;
  });
  const writes = [];
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 0,
        mergePool: () => poolOf([], [{ buildId: 'w1', ids: ['1', '2', '3', '4'] }]),
        applyMergeUpgrade(targetId, armyId) {
          writes.push([String(targetId), armyId]);
          return true;
        },
      },
    },
  );
  const r = await runCard(
    net,
    { armyId: 30100, num: 4, merge: { srcArmyId: 30100, pairs: 2 } },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.placed, 4);
  assert.equal(r.merged, 2);
  assert.equal(r.mergePlanned, 2);
  assert.equal(r.short, false);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [137, 232, 218, 218],
  );
  assert.deepEqual(writes, [
    ['2', 30101],
    ['4', 30101],
  ]);
});

test('exec 兵卡 · 只落 1 张无法合兵：保留放置数并收短', async () => {
  const net = netOf((cmd) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 10 } };
    if (cmd === 232) return { ok: true, code: 0, data: { armies: [{ warehouseId: 'w1' }] } };
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 0,
        mergePool: () => poolOf([], [{ buildId: 'w1', ids: ['1', '2'] }]),
      },
    },
  );
  const r = await runCard(
    net,
    { armyId: 30100, num: 2, merge: { srcArmyId: 30100, pairs: 1 } },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.placed, 1);
  assert.equal(r.merged, 0);
  assert.equal(r.short, true);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [137, 232],
  );
});

test('exec 兵卡 · 先合仓内已有下级对，无需开箱', async () => {
  const net = netOf((cmd, body) => {
    if (cmd === 218)
      return { ok: true, code: 0, data: { res: 'suc', targetId: body.targetId, armyId: 30101 } };
    return null;
  });
  const writes = [];
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 0,
        mergePool: () => poolOf([], [{ buildId: 'w1', ids: ['7', '8'] }]),
        applyMergeUpgrade(targetId, armyId) {
          writes.push([String(targetId), armyId]);
          return true;
        },
      },
    },
  );
  const r = await runCard(
    net,
    { armyId: 30100, num: 0, merge: { srcArmyId: 30100, pairs: 1, existing: 1 } },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.placed, 0);
  assert.equal(r.merged, 1);
  assert.equal(r.short, false);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [218],
  );
  assert.deepEqual(writes, [['8', 30101]]);
});

test('exec 兵卡 · 仓内对先合腾格，再开箱合新对', async () => {
  const net = netOf((cmd, body) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 10 } };
    if (cmd === 232) return { ok: true, code: 0, data: { armies: [{}, {}] } };
    if (cmd === 218)
      return { ok: true, code: 0, data: { res: 'suc', targetId: body.targetId, armyId: 30101 } };
    return null;
  });
  const writes = [];
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 0,
        mergePool: () => poolOf([], [{ buildId: 'w1', ids: ['7', '8', '1', '2'] }]),
        applyMergeUpgrade(targetId, armyId) {
          writes.push([String(targetId), armyId]);
          return true;
        },
      },
    },
  );
  const r = await runCard(
    net,
    { armyId: 30100, num: 2, merge: { srcArmyId: 30100, pairs: 2, existing: 1 } },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.placed, 2);
  assert.equal(r.merged, 2);
  assert.equal(r.short, false);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [218, 137, 232, 218],
  );
  assert.deepEqual(writes, [
    ['8', 30101],
    ['2', 30101],
  ]);
});

test('exec 编排：兵卡行失败只收短，不阻断后续训练', async () => {
  const camps = { 101000: { ready: true, list: [camp({ id: 'b1', prodArmyId: 101000 })] } };
  const net = netOf((cmd) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 2 } };
    if (cmd === 101) return OK101;
    return null;
  });
  const deps = depsWith(camps, {
    armyApi: {
      warehouseBuildings: () => [{ id: 'w1' }],
      warehouseOccupancy: () => 2,
      mergePool: () => poolOf([], []),
    },
  });
  const r = await executePlan(
    net,
    {
      channels: [
        { status: 'use', exec: { card: { armyId: 30101, num: 1 } } },
        {
          status: 'use',
          exec: {
            train: { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101000, units: 1 }] },
          },
        },
      ],
    },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.placed, 0);
  assert.equal(r.trained, 1);
  assert.equal(r.short, true);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [137, 101],
  );
});

test('exec 编排：兵卡行结果并入 placed/merged', async () => {
  const net = netOf((cmd) => {
    if (cmd === 137) return { ok: true, code: 0, data: { latticeNum: 10 } };
    if (cmd === 232) return { ok: true, code: 0, data: { armies: [{}, {}] } };
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        warehouseBuildings: () => [{ id: 'w1' }],
        warehouseOccupancy: () => 0,
        mergePool: () => poolOf([], []),
      },
    },
  );
  const r = await executePlan(
    net,
    { channels: [{ status: 'use', exec: { card: { armyId: 30101, num: 2 } } }] },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.placed, 2);
  assert.equal(r.merged, 0);
});

test('exec 编排：复用调用方 mergeUsed，接力轮不重复选已发实例', async () => {
  const net = netOf();
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: () => poolOf(['1', '2', '3', '4'], []),
        applyMergeUpgrade: () => true,
      },
    },
  );
  deps.mergeUsed = { '30100#1': 1, '30100#2': 1 };
  const plan = { channels: [{ status: 'use', exec: { merge: { srcArmyId: 30100, pairs: 1 } } }] };
  const r = await executePlan(net, plan, deps);
  assert.equal(r.ok, true);
  assert.equal(r.merged, 1);
  assert.deepEqual(net.sent[0], { cmd: 205, body: { armyIds: ['3', '4'] } });
  assert.equal(deps.mergeUsed['30100#3'], 1);
  assert.equal(deps.mergeUsed['30100#4'], 1);
});

test('exec 编排：账本按 armyId#实例记账，链材料升级实例同会话可被下一级复用', async () => {
  // 复现 20261213 真机问题：第一次点击 218 升级出的 20099 实例被全局 used 封杀，
  // 20100 合兵要第二次点击才补齐。账本按规格作用域后，接力轮应直接拿它配对。
  let upgraded = false;
  const net = netOf((cmd, body) => {
    if (cmd !== 218) return null;
    upgraded = true;
    return { ok: true, code: 0, data: { res: 'suc', armyId: 20099, targetId: body.targetId } };
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        mergePool: (armyId) => {
          if (armyId === 20098) return poolOf([], [{ buildId: 'w1', ids: ['a1', 'a2'] }]);
          if (armyId === 20099) {
            return poolOf([], upgraded ? [{ buildId: 'w1', ids: ['a2', 'b2'] }] : []);
          }
          return poolOf([], []);
        },
        applyMergeUpgrade: () => true,
      },
    },
  );
  const merged1 = await executePlan(
    net,
    { channels: [{ status: 'use', exec: { merges: [{ srcArmyId: 20098, pairs: 1 }] } }] },
    deps,
  );
  assert.equal(merged1.ok, true);
  assert.equal(merged1.merged, 1);
  assert.equal(merged1.chainSteps, 1);
  const merged2 = await executePlan(
    net,
    { channels: [{ status: 'use', exec: { merge: { srcArmyId: 20099, pairs: 1 } } }] },
    deps,
  );
  assert.equal(merged2.ok, true);
  assert.equal(merged2.merged, 1);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [218, 218],
  );
});

test('exec 编排：按计划行顺序执行训练与合兵', async () => {
  const camps = { 101001: { ready: true, list: [camp()] } };
  const net = netOf((cmd) => {
    if (cmd === 101) return OK101;
    return null;
  });
  const deps = depsWith(camps, { armyApi: { mergePool: () => poolOf(['1', '2'], []) } });
  const plan = {
    channels: [
      {
        status: 'use',
        exec: {
          train: { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 1 }] },
        },
      },
      { status: 'use', exec: { merge: { srcArmyId: 30100, pairs: 1 } } },
      { status: 'limited', exec: { merge: { srcArmyId: 30100, pairs: 9 } } },
    ],
  };
  const r = await executePlan(net, plan, deps);
  assert.equal(r.ok, true);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 205],
  );
});

test('exec 中断 · 开跑前已中断：不发任何包，按空结果收尾', async () => {
  const camps = { 101001: { ready: true, list: [camp()] } };
  const net = netOf(() => OK101);
  const deps = depsWith(camps, { abort: { aborted: true } });
  const r = await executePlan(
    net,
    {
      channels: [
        {
          status: 'use',
          exec: {
            train: { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 1 }] },
          },
        },
        { status: 'use', exec: { merge: { srcArmyId: 30100, pairs: 1 } } },
      ],
    },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.aborted, true);
  assert.equal(net.sent.length, 0);
});

test('exec 中断 · 免费训练段中断：已下单即停，后续渠道不发包', async () => {
  const camps = { 101001: { ready: true, list: [camp()] } };
  const abort = { aborted: false };
  const net = netOf((cmd) => {
    if (cmd === 101) abort.aborted = true;
    return OK101;
  });
  const deps = depsWith(camps, {
    abort,
    armyApi: { mergePool: () => poolOf(['1', '2'], []) },
  });
  const r = await executePlan(
    net,
    {
      channels: [
        {
          status: 'use',
          exec: {
            train: { mode: 'free', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }] },
          },
        },
        { status: 'use', exec: { merge: { srcArmyId: 30100, pairs: 1 } } },
      ],
    },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.aborted, true);
  assert.equal(r.trained, 1);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101],
  );
});

test('exec 中断 · 道具加速按渠道原子：已下单必须把 163 发完，不留慢队列', async () => {
  const camps = {
    101001: {
      ready: true,
      list: [camp()],
      speedItem: { itemId: 5, amount: 10, secPerUse: 30, useMax: 500000 },
    },
  };
  const abort = { aborted: false };
  let n = 0;
  const net = netOf((cmd) => {
    if (cmd !== 101) return null;
    n++;
    abort.aborted = true; // 模拟发送途中用户点「中断」
    return {
      ok: true,
      code: 0,
      data: { building: { curProductNum: n, proLastTime: 60, proTime: 1060 } },
    };
  });
  const r = await executePlan(
    net,
    {
      channels: [
        {
          status: 'use',
          exec: {
            train: { mode: 'item', byCamp: [{ id: 'b1', pos: 500, armyId: 101001, units: 2 }] },
          },
        },
      ],
    },
    depsWith(camps, { abort }),
  );
  assert.equal(r.ok, true);
  assert.equal(r.aborted, true);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [101, 101, 163],
  );
});

test('exec 治疗 · 244 按军种发包，伤兵下降后回执 healed', async () => {
  let hurt = 6;
  const net = netOf((cmd) => {
    if (cmd === 244) {
      hurt = 4;
      return { ok: true, code: 0 };
    }
    return null;
  });
  const deps = depsWith({}, { armyApi: { states: () => ({ hurt }) } });
  const r = await runHeal(net, { armyType: 101, ref: 101001 }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.healed, 2);
  assert.equal(r.pending, false);
  assert.deepEqual(net.sent, [{ cmd: 244, body: { armyType: 101 } }]);
  // 244 是 PBV2 命令：走 V1 send 会被服务器断链（dashcam 20261213）
  assert.equal(net.calls[0].opts && net.calls[0].opts.protocol, 'sendPBV2');
});

test('exec 治疗 · 同军种 15 秒内重复点击不再发包，按 pending 收短', async () => {
  let hurt = 4;
  let sends = 0;
  const net = netOf((cmd) => {
    if (cmd === 244) {
      sends++;
      hurt = 2;
      return { ok: true, code: 0 };
    }
    return null;
  });
  const deps = depsWith({}, { armyApi: { states: () => ({ hurt }) } });
  const r1 = await runHeal(net, { armyType: 201, ref: 201001 }, deps);
  assert.equal(r1.healed, 2);
  const r2 = await runHeal(net, { armyType: 201, ref: 201001 }, deps);
  assert.equal(r2.ok, true);
  assert.equal(r2.healed, 0);
  assert.equal(r2.pending, true);
  assert.equal(sends, 1);
});

test('exec 治疗 · 无伤兵不发包；被拒绝透出原因', async () => {
  const net0 = netOf();
  const r0 = await runHeal(
    net0,
    { armyType: 301, ref: 30101 },
    depsWith({}, { armyApi: { states: () => ({ hurt: 0 }) } }),
  );
  assert.equal(r0.ok, true);
  assert.equal(r0.healed, 0);
  assert.equal(net0.sent.length, 0);

  const net1 = netOf(() => ({ ok: false, code: 9, reason: 'gate' }));
  const r1 = await runHeal(
    net1,
    { armyType: 301, ref: 30101 },
    depsWith({}, { armyApi: { states: () => ({ hurt: 3 }) } }),
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, '重伤治疗被拒绝');
  assert.equal(r1.code, 9);
});

test('exec 编排：重伤治疗行先于合兵执行，healed 计入汇总并允许单独成功', async () => {
  let hurt = 3;
  const net = netOf((cmd) => {
    if (cmd === 244) {
      hurt = 1;
      return { ok: true, code: 0 };
    }
    return null;
  });
  const deps = depsWith(
    {},
    {
      armyApi: {
        states: () => ({ hurt }),
        mergePool: () => poolOf(['1', '2'], []),
        applyMergeUpgrade: () => true,
      },
    },
  );
  const r = await executePlan(
    net,
    {
      channels: [
        { status: 'use', exec: { heal: { armyType: 401, ref: 30101 } } },
        { status: 'use', exec: { merge: { srcArmyId: 30100, pairs: 1 } } },
      ],
    },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.healed, 2);
  assert.equal(r.merged, 1);
  assert.equal(r.short, false);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [244, 205],
  );

  // 只用独立军种键：同军种 15 秒抑制是模块级状态，避免与上一段共键
  const only = await executePlan(
    netOf((cmd) => {
      if (cmd === 244) {
        hurt = 0;
        return { ok: true, code: 0 };
      }
      return null;
    }),
    { channels: [{ status: 'use', exec: { heal: { armyType: 402, ref: 30101 } } }] },
    deps,
  );
  assert.equal(only.ok, true);
  assert.equal(only.healed, 1);
});

// ---- 雷神特训（4187/4184/4186）----

const thorDeps = (state) =>
  depsWith(
    {},
    {
      armyApi: {
        spec: () => ({ type: 301 }),
        states: () => ({ combat: state.combat }),
      },
      wait: async () => {},
    },
  );

const thorSpec = (over) =>
  Object.assign(
    {
      mode: 'free',
      rowId: 9001,
      outArmyId: 504401,
      num: 3,
      timeSec: 4920,
      batchMax: 10,
      res: [{ type: 20, amount: 800 }],
      ratio: 1,
    },
    over || {},
  );

test('exec 雷神 · 免费即时：4187 空队列 → 4184 一次发出，按可战上升核账', async () => {
  const state = { combat: 5 };
  const net = netOf((cmd, body) => {
    if (cmd === 4187) {
      return {
        ok: true,
        code: 0,
        data: { getGloriousWorldTraining: { list: [{ t: 301, ids: [] }] } },
      };
    }
    if (cmd === 4184) {
      state.combat += body.startGloriousWorldTraining.num;
      return { ok: true, code: 0, data: {} };
    }
    return null;
  });
  const r = await runThor(net, thorSpec(), thorDeps(state));
  assert.equal(r.ok, true);
  assert.equal(r.trained, 3);
  assert.equal(r.cost.res['20'], 2400);
  assert.equal(r.cost.gold, 0);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [4187, 4184],
  );
  assert.deepEqual(net.sent[1].body, {
    header: {},
    startGloriousWorldTraining: { id: 9001, num: 3 },
  });
  assert.equal(net.calls[1].opts.protocol, 'sendPB');
});

test('exec 雷神 · 钻石即时：按批量上限分批 4186，钻石按批计价', async () => {
  const state = { combat: 0 };
  const net = netOf((cmd, body) => {
    if (cmd === 4187)
      return { ok: true, code: 0, data: { getGloriousWorldTraining: { list: [] } } };
    if (cmd === 4186) {
      state.combat += body.immediatelyGloriousWorldTraining.num;
      return { ok: true, code: 0, data: {} };
    }
    return null;
  });
  const r = await runThor(
    net,
    thorSpec({ mode: 'gold', num: 12, timeSec: 60, res: [] }),
    thorDeps(state),
  );
  assert.equal(r.ok, true);
  assert.equal(r.trained, 12);
  // 10 + 2 两批：10 + 2 = 12 钻
  assert.equal(r.cost.gold, 12);
  const sends = net.sent.filter((s) => s.cmd === 4186);
  assert.deepEqual(
    sends.map((s) => s.body.immediatelyGloriousWorldTraining.num),
    [10, 2],
  );
});

test('exec 雷神 · 目标军种已有队列 → 不发包按收短跳过', async () => {
  const net = netOf((cmd) => {
    if (cmd === 4187) {
      return {
        ok: true,
        code: 0,
        data: { getGloriousWorldTraining: { list: [{ t: 301, ids: ['123'] }] } },
      };
    }
    return null;
  });
  const r = await runThor(net, thorSpec(), thorDeps({ combat: 5 }));
  assert.equal(r.ok, true);
  assert.equal(r.trained, 0);
  assert.equal(r.queued, true);
  assert.equal(r.short, true);
  assert.deepEqual(
    net.sent.map((s) => s.cmd),
    [4187],
  );
});

test('exec 雷神 · 其它军种队列不拦截本军种', async () => {
  const state = { combat: 0 };
  const net = netOf((cmd, body) => {
    if (cmd === 4187) {
      return {
        ok: true,
        code: 0,
        data: { getGloriousWorldTraining: { list: [{ t: 101, ids: ['9'] }] } },
      };
    }
    if (cmd === 4184) {
      state.combat += body.startGloriousWorldTraining.num;
      return { ok: true, code: 0, data: {} };
    }
    return null;
  });
  const r = await runThor(net, thorSpec(), thorDeps(state));
  assert.equal(r.ok, true);
  assert.equal(r.trained, 3);
  assert.ok(net.sent.some((s) => s.cmd === 4184));
});
