// 异能秘境商店「余额不足≠永久降级」与「降级账按店隔离」行为单测（dashcam 20261129 实证回归）。
// 契约：done 只记「本店确实不可得」（额度尽/无价/买满/携带满/被拒）；余额不足是暂时态（晶块会随打野/拾取增长），
//   不写 done；四家店货品独立 → 到店 8540 装载时 done 整体清空，换店/余额恢复后必须能重新买。
// 手法与 secret-realm-shop-floor.test.js 同：mock env + node:test mock timers，经 start() 真跑 createCycle。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const { ShopEngine } = await import('../../extension/src/feats/activity/secret-realm/shop.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

// 首扫延迟归零：测试里 boot 后第一拍即 INFO（真机 15s 是避玩家操作窗，离线无此冲突）
C.tuning.shopFirstDelayMs = 0;

/** 货表默认两行：spec19 香肠（500/件、本店额度 10）、spec20 低保（2000/件、type3 全场额度 1）。 */
const ROWS_BASE = [
  { id: 19, type: 1, item_id: 41011, item_num: 1, cost: 500, buy_times: 10 },
  { id: 20, type: 3, item_id: 38006601, item_num: 1, cost: 2000, buy_times: 1 },
];
/** 多行形态：另一家店的香肠货行 spec18（本店永不上架），复现 dashcam 里 specs=[18,19] 的「全降级」漏判面。 */
const ROWS_MULTI = [
  { id: 18, type: 1, item_id: 41011, item_num: 1, cost: 500, buy_times: 10 },
  ...ROWS_BASE,
];

/**
 * mock 运行底座：bag/shelf/base 可变（模拟服务器应答回带、余额变化与换店），sent 记全部发包。
 * @param {object} [over] {rows, bag, base}
 * @returns {object} rig {env, sent, logs, bag, shelf, base}
 */
function mkRig(over = {}) {
  const sent = [];
  const logs = [];
  const rows = over.rows || ROWS_BASE;
  const bag = Object.assign({ 41009: 0, 41010: 10, 41011: 2, 38006601: 0 }, over.bag);
  // 低保 20:1（跨店共享额度回带）：跳过低保闸，直达香肠补货路径（本测试的主对象）
  const shelf = [
    { specId: 19, getTime: 0 },
    { specId: 20, getTime: 1 },
  ];
  const base = Object.assign(
    { startPoint: { x: 95, y: 163 }, pointType: 161, marchState: 2, fightBeginTime: 1700000000000 },
    over.base || {},
  );
  const snap = () => shelf.map((s) => ({ specId: s.specId, getTime: s.getTime }));
  const cfg = {
    pickItems: {},
    shop: { enabled: false },
    drive: { enabled: true, petLevel: 4 },
  };
  // 与 createLog 同口径的 printf 展开（%s/%d），否则断言抓不到日志文案
  const push = (...a) => {
    let i = 1;
    logs.push(String(a[0]).replace(/%[sd]/g, () => String(a[i++])));
  };
  let buyCalls = 0;
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => cfg,
    secret: {
      getRoomBaseInfo: () => base,
      getNMarchState: () => ({ ARRIVED: 2 }),
      teamIsMooring: () => true,
      getItemNumById: (id) => bag[id] || 0,
      isSecretSending: () => false,
      sendSecret: (cmd, data) => {
        sent.push({ cmd: cmd, data: data });
        if (cmd === C.CMD_SHOP_BUY) {
          buyCalls++;
          // over.rejectFirstBuy：首笔 8542 被服务器拒绝（done 写入口），后续放行
          if (over.rejectFirstBuy && buyCalls === 1) {
            return Promise.resolve({ code: 161, reason: 'enigma_realm-test' });
          }
          const row = rows.find((r) => r.id === Number(data.specId));
          const slot = shelf.find((s) => s.specId === Number(data.specId));
          if (row && slot) {
            slot.getTime += Number(data.num);
            bag[41009] -= row.cost * Number(data.num);
            bag[row.item_id] = (bag[row.item_id] || 0) + row.item_num * Number(data.num);
          }
        }
        if (cmd === C.CMD_SHOP_REFRESH) {
          for (const s of shelf) {
            const row = rows.find((r) => r.id === s.specId);
            if (row && Number(row.type) !== 3) s.getTime = 0;
          }
        }
        return Promise.resolve({ code: 0, data: { items: snap() } });
      },
    },
    gameConf: {
      dataConfig: (k) => (k === C.CFG_SHOP_CURRENCY ? '41009|41010' : 1),
    },
    l10n: {
      tableRows: (t) => (t === C.TABLE_SHOP ? rows : []),
      tableRow: (t, id) => {
        if (t === C.TABLE_SHOP) return rows.find((r) => r.id === Number(id)) || null;
        if (t === C.TABLE_ITEM && Number(id) === 41011) return { type: 171, para1_v1: 10 };
        return null;
      },
    },
    log: { info: push, debug: push, warn: push, error: push },
    markShopLedger: () => {},
    shopRefreshGiveUp: () => {},
  };
  return { env: env, sent: sent, logs: logs, bag: bag, shelf: shelf, base: base };
}

/** 微任务全 flush（setImmediate 不被 mock，落在所有 .then 之后）。 */
const flush = () => new Promise((r) => setImmediate(r));

/**
 * 起引擎并跑完首拍（INFO 装载货单）；返回逐拍推进器 step(ms)。
 * @param {object} t node:test 上下文（mock timers 随测试自动复位）
 * @param {object} [over] mkRig 选项
 * @returns {Promise<object>} rig + {eng, step}
 */
async function boot(t, over) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const rig = mkRig(over);
  const eng = new ShopEngine(rig.env);
  eng.start({});
  const step = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  await step(0); // 首扫延迟 0 → 8540 INFO 发出并落地
  await flush();
  return Object.assign(rig, { eng: eng, step: step });
}

const buys = (rig) => rig.sent.filter((s) => s.cmd === C.CMD_SHOP_BUY);
const infos = (rig) => rig.sent.filter((s) => s.cmd === C.CMD_SHOP_INFO);
const refreshes = (rig) => rig.sent.filter((s) => s.cmd === C.CMD_SHOP_REFRESH);

test('B1 余额不足不写 done：补齐晶块后同一家店下一巡照买香肠', async (t) => {
  const rig = await boot(t, { bag: { 41009: 100 } }); // 100 < 单价 500
  try {
    await rig.step(C.tuning.shopGapMs); // 首拍：在架但买不起 → 不买不刷、不误报全降级
    assert.equal(buys(rig).length, 0, '余额不足不买');
    assert.equal(refreshes(rig).length, 0, '余额不足也不刷店（刷新不改变余额）');
    assert.ok(
      rig.logs.some((s) => s.includes('sausage spec 19 unaffordable')),
      '暂时买不起留痕（dashcam 单轨定责）',
    );
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=sausage_all_degraded')),
      '余额不足不得触发「香肠货行全降级」误判',
    );
    // 在外面挣够晶块：同一家店不换场，下一巡必须重新尝试
    rig.bag[41009] = 1000;
    await rig.step(C.tuning.shopSweepMs);
    const b = buys(rig);
    assert.equal(b.length, 1, '余额恢复后重新开买');
    assert.equal(b[0].data.specId, 19);
    assert.ok(b[0].data.num >= 1, '按可负担量买（1000/500=2 封顶）');
  } finally {
    rig.eng.stop();
  }
});

test('B2 降级账按店隔离：上一家店被拒的货行，换店 INFO 后重新可买', async (t) => {
  const rig = await boot(t, { bag: { 41009: 1000 }, rejectFirstBuy: true });
  try {
    await rig.step(C.tuning.shopGapMs); // 首笔 8542 被拒 → done[19]
    assert.equal(buys(rig).length, 1, '首店发出过一笔（被拒）');
    assert.ok(
      rig.logs.some((s) => s.includes('buy spec 19 rejected')),
      '拒绝降级留痕',
    );
    // 换到另一家店（四家店货品独立）：到店 8540 装载时 done 必须整体清空
    rig.base.startPoint = { x: 55, y: 66 };
    await rig.step(C.tuning.shopSweepMs); // 唤醒 → 新店 INFO
    await rig.step(C.tuning.shopGapMs); // INFO 落地 → 重新尝试购买
    assert.equal(infos(rig).length, 2, '新店重新 INFO');
    const b = buys(rig);
    assert.equal(b.length, 2, '换店后重新尝试（不被上一家店的 done 锁死）');
    assert.equal(b[1].data.specId, 19);
    assert.equal(rig.bag[41011] > 2, true, '第二店买成（香肠到账）');
  } finally {
    rig.eng.stop();
  }
});

test('B3 未命中止损与购买路径同口径：在架但已降级的货行不算命中，3 刷即停（不烧满 12 次预算）', async (t) => {
  const rig = await boot(t, { bag: { 41009: 1000 }, rejectFirstBuy: true, rows: ROWS_MULTI });
  try {
    await rig.step(C.tuning.shopGapMs); // 首笔 8542 被拒 → done[19]（spec18 本店不上架）
    // 后续每拍：19 已降级、18 不在架 → 走刷店；刷新后 19 仍在架但已降级 → miss 必须累计
    await rig.step(C.tuning.shopGapMs); // 刷店 1
    await rig.step(C.tuning.shopRefreshGapMs); // 刷店 2
    await rig.step(C.tuning.shopRefreshGapMs); // 刷店 3 → 达 miss 阈 → 止损
    await rig.step(C.tuning.shopRefreshGapMs); // 停刷
    assert.ok(refreshes(rig).length <= 3, '连续未命中 3 次即停，不烧满 12 次预算');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=refresh_miss_stop')),
      '止损口径：在架但已降级不算命中',
    );
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=refresh_budget_spent')),
      '不得走到预算烧尽路径',
    );
  } finally {
    rig.eng.stop();
  }
});
