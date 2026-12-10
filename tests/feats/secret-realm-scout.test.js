// 异能秘境四星主动猎手·侦察引擎（scout.js）行为单测。
// 契约（用户拍板口径）：
//   · 主动 901 扫图只收「单跳车程内」（hopMaxSec×driveMapUPS，与打野派车同尺）的 172/state=0 野生点，
//     不为打四星扩圈、不改最长车程限制；扫图受 scoutViewGapMs 间隔闸；
//   · 真「先 8536 后 8537」链：新点恒先免费预检；应答带 beastId 直接囤（不花道具）；
//     有兽无 beastId（{beastType,pveId}）记 paidPending，花道具闸（速率+库存）开时 8537 补探；
//     空应答（场上无兽）进 scoutReQueryMs 重查冷却；
//   · 41001 产量巨大不设余量预算：库存>0 即可花，库存 0 只免费预检不烧道具；
//   · 8537 撞 enigma_realm159 → 删快照+本场拉黑，陈旧 push 不复活（问题18）。
// 手法：mock env + node:test mock timers（同 secret-realm-heal-default.test.js 范式），
//   经 start() 真跑 createCycle 电平循环（start 即 kick 首拍）；先最小桩 window/document/chrome 再动态 import。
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

const { ScoutEngine } = await import('../../extension/src/feats/activity/secret-realm/scout.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

const FB = 1700000000000; // fightBeginTime 基准（毫秒）
const T = C.tuning;

/** enigma_beast 表桩：39=四星、24=三星（与实录 8536 应答 beastId 对齐）。 */
const BEAST_ROWS = { 39: { quality: 4 }, 24: { quality: 3 } };

/** 172 野生瓦片（10018/901 同构）。 */
function tile(x, y, state = 0, m = {}) {
  return { x, y, pointType: C.PAB_MONSTER, m: Object.assign({ state, teams: [], esrId: 14 }, m) };
}

/**
 * mock 运行底座：sent 记全部 8536/8537 发包，views 记主动 901 扫图；
 *   over.resp(cmd,data) 定制应答；over.view=false 撤掉 queryWorldView（隔离扫图噪声）；
 *   over.stock 控 41001 库存；over.drive 覆写派生闸/单跳秒数。
 * @param {object} [over] 覆写项
 * @returns {object} rig {env, sent, views, push, base, stock}
 */
function mkRig(over = {}) {
  const sent = [];
  const views = [];
  const logs = [];
  const handlers = new Map();
  const base = {
    startPoint: { x: 100, y: 100 },
    marchState: over.marchState != null ? over.marchState : 2,
    teamId: 123,
    fightBeginTime: FB,
  };
  const drive = Object.assign({ enabled: true, petLevel: 4 }, over.drive);
  const resp =
    over.resp || (() => ({ code: 0, data: { beastType: 2, pveId: 502119, beastId: 39 } })); // 缺省：已侦察四星（免费雷达）
  const secret = {
    getRoomBaseInfo: () => base,
    getNMarchState: () => ({ ARRIVED: 2 }),
    getItemNumById: (id) => (id === C.ITEM_SCOUT_TOOL ? (over.stock != null ? over.stock : 5) : 0),
    sendSecret: (cmd, data) => {
      sent.push({ cmd, data });
      return Promise.resolve(resp(cmd, data));
    },
  };
  if (over.view !== false) {
    secret.queryWorldView = (x, y, opt) => {
      views.push({ x, y, opt });
      return Promise.resolve({ points: over.viewPoints || [] });
    };
  }
  const push = (msg) => logs.push(msg);
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ drive }),
    secret,
    l10n: { tableRow: (t, id) => (t === C.TABLE_BEAST ? BEAST_ROWS[id] || null : null) },
    log: { info: push, debug: push, warn: push, error: push },
  };
  return {
    env,
    sent,
    views,
    logs,
    base,
    push: (points) => {
      const fn = handlers.get(C.PUSH_TILE_INFO);
      if (fn) fn({ data: { pointInfos: points } });
    },
    handlers,
  };
}

/** 微任务全 flush（setImmediate 不被 mock，落在所有 .then 之后）。 */
const flush = () => new Promise((r) => setImmediate(r));

/**
 * 起引擎并跑完首拍；返回逐拍推进器 step(ms)。
 * @param {object} t node:test 上下文（mock timers 随测试自动复位）
 * @param {object} [over] mkRig 选项
 * @returns {Promise<object>} rig + {eng, step}
 */
async function boot(t, over) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: FB + 120000 });
  const rig = mkRig(over);
  const eng = new ScoutEngine(rig.env);
  eng.start({ on: { push: (cmd, fn) => rig.handlers.set(cmd, fn) } });
  const step = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  await step(0); // 首拍（start 即 kick）
  await flush();
  return Object.assign(rig, { eng, step });
}

const infos = (rig) => rig.sent.filter((s) => s.cmd === C.CMD_BEAST_INFO);
const scouts = (rig) => rig.sent.filter((s) => s.cmd === C.CMD_BEAST_SCOUT);

test('S1 主动扫图单跳圈：无 push 候选→901 以当前位置为中心，只收圈内 172/state=0，圈外/非野/占用不探', async (t) => {
  const rig = await boot(t, {
    view: true,
    viewPoints: [
      tile(110, 100), // d=10 圈内
      tile(150, 100), // d=50 圈外（>28）→ 不探
      tile(105, 100, 1), // 圈内但 state=1 占用 → 不探
      { x: 108, y: 100, pointType: 173, m: { state: 0 } }, // 非 172 → 不探
    ],
  });
  try {
    assert.equal(rig.views.length, 1, '无候选首拍即主动扫图');
    assert.deepEqual(
      { x: rig.views[0].x, y: rig.views[0].y },
      { x: 100, y: 100 },
      '以当前停泊点为中心',
    );
    assert.deepEqual(rig.views[0].opt, { width: 20, height: 30, viewLevel: 1 }, '与 pilot 同参');
    await rig.step(600); // 过 in-flight 退避 → 候选择优发 8536
    assert.equal(infos(rig).length, 1, '只有圈内空闲野生点进候选');
    assert.deepEqual(infos(rig)[0].data, { x: 110, y: 100 });
    assert.equal(scouts(rig).length, 0, '缺省应答已侦察（带 beastId）→ 不花道具');
    assert.equal(rig.eng.qualityAt(110, 100), 4, '免费预检囤到四星情报');
    assert.equal(rig.eng.qualityAt(150, 100), null, '圈外点不探不囤');
  } finally {
    rig.eng.stop();
  }
});

test('S2 扫图间隔闸：scoutViewGapMs 内不重复拉 901，到点才扫第二刀', async (t) => {
  const rig = await boot(t, { view: true, viewPoints: [] });
  try {
    assert.equal(rig.views.length, 1);
    await rig.step(5000);
    await rig.step(5000);
    assert.equal(rig.views.length, 1, '15s 间隔闸内只扫一刀');
    await rig.step(5000);
    assert.equal(rig.views.length, 2, '间隔到点扫第二刀');
  } finally {
    rig.eng.stop();
  }
});

test('S3 单跳圈随面板 hopMaxSec 收放：5s×2.8=14 格，d=20 的点即使圈内视野也不探', async (t) => {
  const rig = await boot(t, {
    drive: { hopMaxSec: 5 },
    viewPoints: [tile(110, 100), tile(120, 100)],
  });
  try {
    await rig.step(600);
    assert.equal(infos(rig).length, 1);
    assert.deepEqual(infos(rig)[0].data, { x: 110, y: 100 }, 'd=10≤14 探；d=20>14 不探');
  } finally {
    rig.eng.stop();
  }
});

test('S4 8536 优先链：预检带 beastId 直接囤不花道具；有兽无 beastId 才 paidPending→8537 补探', async (t) => {
  const rig = await boot(t, {
    view: false,
    resp: (cmd) =>
      cmd === C.CMD_BEAST_INFO
        ? { code: 0, data: { beastType: 2, pveId: 502119 } } // 有兽未侦察
        : { code: 0, data: { beastType: 2, pveId: 502119, beastId: 39 } },
  });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs); // push 不 kick，兜底拍到点择优
    assert.equal(infos(rig).length, 1, '新点恒先免费预检');
    assert.equal(scouts(rig).length, 0, '预检在途/刚落地，尚未补探');
    await rig.step(600); // 过 in-flight 退避 → paidPending 且花道具闸开 → 8537
    assert.equal(scouts(rig).length, 1, '有兽未侦察 → 花道具补探');
    assert.deepEqual(scouts(rig)[0].data, { x: 110, y: 100 });
    assert.equal(rig.eng.qualityAt(110, 100), 4);
    await rig.step(T.scoutGapMs + T.scoutScanMs);
    assert.equal(rig.sent.length, 2, '已侦察是终态：速率闸到点也不重探同点');
  } finally {
    rig.eng.stop();
  }
});

test('S5 库存 0 不烧道具：paidPending 让位，新点仍走免费预检（不设余量预算但库存闸是物理闸）', async (t) => {
  const rig = await boot(t, {
    stock: 0,
    view: false,
    resp: () => ({ code: 0, data: { beastType: 2, pveId: 502119 } }),
  });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs);
    await rig.step(600);
    assert.equal(infos(rig).length, 1);
    assert.equal(scouts(rig).length, 0, '库存 0 → 永不 8537');
    rig.push([tile(112, 100)]);
    await rig.step(T.scoutScanMs + 600); // 发包后链有 500ms in-flight 退避，兜底拍顺延，多走一拍确保重评
    assert.equal(infos(rig).length, 2, 'paidPending 让位：新点免费预检照常');
    assert.deepEqual(infos(rig)[1].data, { x: 112, y: 100 });
    await rig.step(T.scoutGapMs);
    assert.equal(scouts(rig).length, 0);
  } finally {
    rig.eng.stop();
  }
});

test('S6 空应答（场上无兽）进重查冷却：不烧道具、冷却内不重发 8536', async (t) => {
  const rig = await boot(t, { view: false, resp: () => ({ code: 0, data: {} }) });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs);
    assert.equal(infos(rig).length, 1);
    await rig.step(T.scoutGapMs + T.scoutScanMs);
    assert.equal(rig.sent.length, 1, '无兽点进 scoutReQueryMs 冷却，不逐拍重查也不花道具');
    assert.equal(rig.eng.qualityAt(110, 100), null);
  } finally {
    rig.eng.stop();
  }
});

test('S7 8537 撞 159：删快照+本场拉黑，陈旧 push 不复活（问题18）', async (t) => {
  const rig = await boot(t, {
    view: false,
    resp: (cmd) =>
      cmd === C.CMD_BEAST_INFO
        ? { code: 0, data: { beastType: 2, pveId: 502119 } }
        : { code: 1, reason: C.REJ_POINT_NOT_EXIST },
  });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs);
    await rig.step(600);
    assert.equal(scouts(rig).length, 1);
    rig.push([tile(110, 100)]); // 陈旧 push 复活同点
    await rig.step(T.scoutGapMs + T.scoutScanMs);
    assert.equal(rig.sent.length, 2, '159 拉黑后同点不再进候选（8536/8537 都不发）');
  } finally {
    rig.eng.stop();
  }
});

test('S8a 派生闸：drive 关 → 零发包零扫图（情报无消费者）', async (t) => {
  const rig = await boot(t, {
    drive: { enabled: false, petLevel: 4 },
    viewPoints: [tile(110, 100)],
  });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs * 2);
    assert.equal(rig.sent.length, 0, 'drive 关应零发包');
    assert.equal(rig.views.length, 0, '派生闸关时也不扫图');
  } finally {
    rig.eng.stop();
  }
});

test('S8b 派生闸：petLevel=0（不抓宠）→ 零发包零扫图', async (t) => {
  const rig = await boot(t, {
    drive: { enabled: true, petLevel: 0 },
    viewPoints: [tile(110, 100)],
  });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs * 2);
    assert.equal(rig.sent.length, 0, '不抓宠应零发包');
    assert.equal(rig.views.length, 0);
  } finally {
    rig.eng.stop();
  }
});

test('S9 在途行军闸保留：marchState≠ARRIVED 时不打扰（坐标/视野在动）', async (t) => {
  const rig = await boot(t, { marchState: 1, viewPoints: [tile(110, 100)] });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs * 2);
    assert.equal(rig.sent.length, 0);
    assert.equal(rig.views.length, 0);
  } finally {
    rig.eng.stop();
  }
});

test('S10 换场复位：fightBeginTime 变化清缓存/拉黑，同坐标可重新侦察', async (t) => {
  const rig = await boot(t, { view: false });
  try {
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs);
    assert.equal(rig.eng.qualityAt(110, 100), 4);
    rig.base.fightBeginTime = FB + 3600000; // 新一场
    rig.push([tile(110, 100)]);
    await rig.step(T.scoutScanMs + 1000); // 发包后链有 in-flight 退避，多走一拍确保换场复位被评到
    // 复位拍同拍即重探（快照仍新鲜）：已侦察终态本永不重探，同坐标再发 8536 即证旧缓存已清
    assert.equal(infos(rig).length, 2, '换场后同坐标允许重探（旧情报不作数）');
    assert.equal(rig.eng.qualityAt(110, 100), 4, '重探后囤的是新一场情报');
  } finally {
    rig.eng.stop();
  }
});
