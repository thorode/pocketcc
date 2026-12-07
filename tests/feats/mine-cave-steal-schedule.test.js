// mine-cave 裂隙广场调度回归：endTime 过期不连环换矿、偷/封双满长睡、双时间驱动刷新。
// 口径：换矿（refresh:1）只在「本段内无可收获/将收获的矿」时花预算；自动刷新（endTime）前后静默，
//   矿完成（gatherEndTime）驱动检测读池。
// 全程不发真包：env.ask 走桩；假时钟只替换 Date（引擎节流/计划用 Date.now），setTimeout 保持真实。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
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

// core 链里的常驻模块在 import 期就挂 setInterval——只对测试 harness 的定时器 unref，不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};
// 引擎自调度 setTimeout 登记在册：用例收尾统一清掉，防扫描链把测试进程挂住。
const realSetTimeout = globalThis.setTimeout;
const pendingTimers = new Set();
globalThis.setTimeout = (fn, ms, ...rest) => {
  const h = realSetTimeout(fn, ms, ...rest);
  pendingTimers.add(h);
  return h;
};
const realClearTimeout = globalThis.clearTimeout;
globalThis.clearTimeout = (h) => {
  pendingTimers.delete(h);
  return realClearTimeout(h);
};
// 假时钟只 mock Date：带参 new Date(ts) 不受影响；轮询超时必须用真实时钟，否则 deadline 不推进。
const realNow = Date.now.bind(Date);

const { StealEngine } = await import('../../extension/src/feats/player/mine-cave/steal-pack.js');
const { gameData } = await import('../../extension/src/core/acl/game-data.js');
// 矿种表桩：specId 72 → type 72（测试规则按 type 命中/不命中）；真实表未就绪时 本就要桩。
gameData.mineSpecs = () => [{ id: 72, type: 72, level: 6, star: 6 }];
const { storage } = await import('../../extension/src/core/storage.js');
// 拉黑集读盘桩：测试不出真 storage；直接返回空集促成 loaded=true，偷取任务不被 gate-wait 拦住。
storage.data.get = () => Promise.resolve(undefined);
storage.data.set = () => Promise.resolve();

// 秒级 epoch → Int64 对象（endTime 喂秒级，引擎内部按 >1e11 判秒/毫秒）
function int64Sec(sec) {
  return { _low: sec | 0, _high: 0, _unsigned: false };
}

// 毫秒级 epoch → Int64 对象（gatherEndTime 实录即毫秒，引擎不做秒换算）
function int64Ms(ms) {
  const high = Math.floor(ms / 4294967296);
  const low = ms - high * 4294967296;
  return { _low: low | 0, _high: high | 0, _unsigned: false };
}

function worldInfo(endSec, canRefresh, infos, over) {
  return Object.assign(
    {
      endTime: int64Sec(endSec),
      canRefreshNum: canRefresh,
      stealNum: 2,
      stealAllNum: 7,
      packNum: 0,
      packAllNum: 5,
      infos,
    },
    over,
  );
}

// 单个矿：只用于提供 gatherEndTime 检测点；canSteal/canPack/canHelp 全 0，不产生动作任务。
function mineEntry(lowId, gatherEndMs) {
  return {
    simpleInfo: {
      id: { _low: lowId, _high: 288516880 },
      specId: 72,
      state: 2,
      gatherEndTime: int64Ms(gatherEndMs),
      canSteal: 0,
      canPack: 0,
      canHelp: 0,
    },
    ownerUid: '15972694790450',
    serverId: 4402,
    stealNum: 0,
    inOtherWorld: 0,
  };
}

// 可封候选矿：canPack=1、未满额、规则命中（specId 72）→ 出 pack 任务。
function packableEntry(lowId) {
  const e = mineEntry(lowId, 0);
  e.simpleInfo.canPack = 1;
  return e;
}

// 可偷候选矿：canSteal=1、未满额、规则命中（specId 72）→ 视战区闸门决定是否出 steal 任务。
function stealableEntry(lowId, over) {
  const e = mineEntry(lowId, 0);
  e.simpleInfo.canSteal = 1;
  return Object.assign(e, over);
}

/** 桩 env：7415 回给定 world。rules 默认非空但不匹配任何矿（有换矿资格，不出偷/封任务）。 */
function makeEnv(worldRef, rules = [{ type: 999, level: 0, star: 0 }]) {
  const calls = [];
  let alive = true;
  const env = {
    ask: async (cmd, payload) => {
      calls.push({ cmd, payload });
      if (cmd === 7415) return { ok: true, code: 0, data: worldRef.world };
      return { ok: true, code: 0, data: {} };
    },
    cfgSeg: () => 30, // dataConfig 1062 每日刷新总预算
    alive: () => alive,
    getRules: () => rules,
    getData: () => ({ UserData: {} }),
    inAlliance: () => true,
    myUid: () => 1,
    tuning: { hotSlots: [] },
  };
  return { env, calls, stop: () => (alive = false) };
}

async function waitUntil(pred, timeoutMs = 8000) {
  const deadline = realNow() + timeoutMs;
  while (realNow() < deadline) {
    if (pred()) return;
    await new Promise((r) => realSetTimeout(r, 25));
  }
  throw new Error('waitUntil timeout');
}

function cleanup() {
  for (const h of pendingTimers) realClearTimeout(h);
  pendingTimers.clear();
}

// 等该轮扫描把应答处理完：7415 发出≠处理完，tick 若抢在 #doScan 的 await 间隙里推进假时钟，
// 首轮会把 lastWorldTs 记成推进后的时刻，最小读间隔 60s 将挡住下一次检测轮。
function settleRound() {
  return new Promise((r) => realSetTimeout(r, 150));
}

test('endTime 过期但值不变：检测轮保持 refresh:0，不连环换矿', async () => {
  const T0 = new Date(2026, 11, 3, 8, 0, 0, 0).getTime(); // 本地 08:00，20:00 前有完整加权窗口
  const T0Sec = Math.round(T0 / 1000);
  // endTime 比 T0 早 1 小时：首轮读回即「已过期」，且后续每轮保持同值。
  const world = worldInfo(T0Sec - 3600, 30, [
    mineEntry(101, T0 + 65_000), // 首轮计划出 T0+80s 的检测点
    mineEntry(102, T0 + 200_000), // 第二轮计划出 T0+215s 的检测点
  ]);
  const { env, calls, stop } = makeEnv({ world });
  const engine = new StealEngine(env);
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    engine.start({ on: { push() {} } });
    await waitUntil(() => calls.filter((c) => c.cmd === 7415).length >= 1);
    await settleRound();

    // 第二轮：越过 T0+80s 检测点，推进假时钟后手动 kick（真实定时器不会等 80s）
    mock.timers.tick(85_000);
    engine.kick();
    await waitUntil(() => calls.filter((c) => c.cmd === 7415).length >= 2);
    await settleRound();

    // 第三轮：越过 T0+215s 检测点
    mock.timers.tick(150_000);
    engine.kick();
    await waitUntil(() => calls.filter((c) => c.cmd === 7415).length >= 3);

    stop();
    const refreshes = calls.filter((c) => c.cmd === 7415).map((c) => c.payload.refresh);
    assert.deepEqual(
      refreshes,
      [0, 0, 0],
      '过期 endTime 不得把检测轮升级为 refresh:1（否则每 5min 烧一次预算）',
    );

    // 面板额度：首轮应答后即带上刷新剩余/总量
    const s = engine.panelStatus();
    assert.equal(s.hasSnap, true);
    assert.equal(s.refreshLeft, 30);
    assert.equal(s.refreshMax, 30);
  } finally {
    stop();
    mock.timers.reset();
    cleanup();
  }
});

test('偷/封双满：长睡到次日 0 点首探，0–6 点续探直到额度恢复', async () => {
  // 双满后当日无任何可做（偷/封额度耗尽、换矿无收益），整天不再检测；
  //   次日 0 点后首探是否重置（日界未实证）；0–6 点内仍双满则按小时续探，直到额度恢复。
  const T0 = new Date(2026, 11, 3, 8, 0, 0, 0).getTime(); // 本地 12-03 08:00
  const T0Sec = Math.round(T0 / 1000);
  const fullWorld = worldInfo(T0Sec - 3600, 0, [], { stealNum: 7, packNum: 5 });
  const resetWorld = worldInfo(T0Sec - 3600, 30, [], { stealNum: 0, packNum: 0 });
  const worldRef = { world: fullWorld };
  const { env, calls, stop } = makeEnv(worldRef);
  const engine = new StealEngine(env);
  const world7415 = () => calls.filter((c) => c.cmd === 7415).length;
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    engine.start({ on: { push() {} } });
    await waitUntil(() => world7415() >= 1);
    await settleRound(); // 首轮应答即双满 → 转入长睡（次日 0:00 + ≤3min 抖动）

    // 当天剩余 16 小时不再检测（5min 兜底轮询在此不得生效）
    mock.timers.tick(57_540_000); // 12-03 23:59
    engine.kick();
    await settleRound();
    assert.equal(world7415(), 1, '双满长睡期间不得按 5min 兜底轮询');

    // 次日 0:04：越过 0 点 + 抖动上界 → 首探
    mock.timers.tick(300_000);
    engine.kick();
    await waitUntil(() => world7415() >= 2);
    await settleRound(); // 仍双满，计划 0:04+1h 续探

    // 次日 1:04:30：续探窗口（0–6 点）内按小时复读
    mock.timers.tick(3_630_000);
    engine.kick();
    await waitUntil(() => world7415() >= 3);
    await settleRound();

    // 次日 2:05：日界重置已生效，续探点读到新额度后恢复正常调度
    worldRef.world = resetWorld;
    mock.timers.tick(3_630_000);
    engine.kick();
    await waitUntil(() => engine.panelStatus().stealDone === 0);

    stop();
    const refreshes = calls.filter((c) => c.cmd === 7415).map((c) => c.payload.refresh);
    assert.deepEqual(refreshes, [0, 0, 0, 0], '双满休眠与续探全程走免费读池，不烧换矿预算');
    const s = engine.panelStatus();
    assert.equal(s.packDone, 0);
    assert.equal(s.refreshLeft, 30, '日界重置后刷新余额回到满额');
  } finally {
    stop();
    mock.timers.reset();
    cleanup();
  }
});

test('双时间驱动刷新：池子无货才花预算，静默/有货/等收获时都不换矿', async () => {
  const T0 = new Date(2026, 11, 3, 10, 0, 0, 0).getTime(); // 本地 10:00
  const T0Sec = Math.round(T0 / 1000);
  const END = T0Sec + 3 * 3600; // 13:00 自动刷新（距首轮 3h，静默期外）
  const worldRef = { world: worldInfo(END, 30, [], { stealNum: 2, packNum: 0 }) };
  const { env, calls, stop } = makeEnv(worldRef, [{ type: 72, level: 0, star: 0 }]);
  const engine = new StealEngine(env);
  const world7415 = () => calls.filter((c) => c.cmd === 7415);
  const lastRefresh = () => world7415()[world7415().length - 1].payload.refresh;
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    engine.start({ on: { push() {} } });
    await waitUntil(() => world7415().length >= 1);
    await settleRound(); // 首轮 refresh:0 建立预算快照，下一检测轮起可换矿

    // 越过 60s 最小读间隔：无货且距自动刷新远 → 换矿首刷
    mock.timers.tick(61_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 2);
    await settleRound();
    assert.equal(lastRefresh(), 1, '静默期外且池子无货 → 到点花预算换矿');

    // 5min 后：两次换矿最小间隔 15min 内不得二刷
    mock.timers.tick(300_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 3);
    await settleRound();
    assert.equal(lastRefresh(), 0, '换矿最小间隔 15min 内只读池不换矿');

    // 10min 后越过间隔：池子仍无货 → 再换
    mock.timers.tick(600_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 4);
    await settleRound();
    assert.equal(lastRefresh(), 1, '间隔已过且池子仍无货 → 继续换矿');

    // 池子出现可封候选：读完本轮后不再换矿
    worldRef.world = worldInfo(END, 30, [packableEntry(201)], { stealNum: 2, packNum: 0 });
    mock.timers.tick(300_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 5);
    await settleRound();
    assert.equal(lastRefresh(), 0, '到点但有候选：本轮先免费读池不花预算');

    mock.timers.tick(900_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 6);
    await settleRound();
    assert.equal(lastRefresh(), 0, '池子有可封候选 → 不换矿（等收获）');

    // 候选消失但有本段内将完成矿（11:30）：等它完成，不换矿
    worldRef.world = worldInfo(END, 30, [mineEntry(202, T0 + 5_400_000)], {
      stealNum: 2,
      packNum: 0,
    });
    mock.timers.tick(300_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 7);
    await settleRound();
    assert.equal(lastRefresh(), 0, '上轮有候选：本轮不刷');

    mock.timers.tick(960_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 8);
    await settleRound();
    assert.equal(lastRefresh(), 0, '池子有本段内将完成矿 → 等收获，不换矿');

    // 自动刷新临近（20min 后）且新段开始不足 30min → 前后双静默
    worldRef.world = worldInfo(T0Sec + 4620, 30, [], { stealNum: 2, packNum: 0 });
    mock.timers.tick(300_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 9);
    await settleRound();
    assert.equal(lastRefresh(), 0, '距自动刷新 <30min：即将免费整批换，不花预算');

    // endTime 过期（自动刷新已发生、服务器未回传新段）→ 继续不刷
    mock.timers.tick(1_320_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 10);

    stop();
    const refreshes = world7415().map((c) => c.payload.refresh);
    assert.deepEqual(
      refreshes,
      [0, 1, 0, 1, 0, 0, 0, 0, 0, 0],
      '只有池子无货且远离自动刷新时才花预算：静默期/有货/等收获/段未知全程免费读池',
    );
  } finally {
    stop();
    mock.timers.reset();
    cleanup();
  }
});

test('异战区闸门分口径：偷取放行跨服非盟友矿，封存/帮助仍拦异战区盟友', async () => {
  // 12-04 手动样本：inOtherWorld=1 且 sameAlliance=0 的雷神矿 7419 偷取成功（跨服非盟友可偷）；
  //   mine_cave105「您与该盟友不在相同战区」只针对盟友目标 → 封/帮线保留整段异战区拦截。
  const T0 = new Date(2026, 11, 4, 3, 0, 0, 0).getTime();
  const T0Sec = Math.round(T0 / 1000);
  const allyPack = packableEntry(304); // 异战区盟友可封矿 → 封存线拦
  allyPack.inOtherWorld = 1;
  allyPack.sameAlliance = 1;
  const localPack = packableEntry(305); // 本服盟友可封矿 → 照常出任务
  localPack.sameAlliance = 1;
  const offAllyHelp = mineEntry(306, 0); // 异战区盟友可帮矿 → 帮助线拦
  offAllyHelp.simpleInfo.canHelp = 1;
  offAllyHelp.inOtherWorld = 1;
  offAllyHelp.sameAlliance = 1;
  const localHelp = mineEntry(307, 0); // 本服盟友可帮矿 → 照常出任务
  localHelp.simpleInfo.canHelp = 1;
  localHelp.sameAlliance = 1;
  const world = worldInfo(
    T0Sec + 3 * 3600,
    30,
    [
      stealableEntry(301, { inOtherWorld: 1, sameAlliance: 0, serverId: 1316 }), // 跨服非盟友 → 偷
      stealableEntry(302, { inOtherWorld: 1, sameAlliance: 1, serverId: 1316 }), // 异战区盟友 → 拦
      stealableEntry(303, { inOtherWorld: 0, sameAlliance: 0, serverId: 4402 }), // 本服非盟友 → 偷
      allyPack,
      localPack,
      offAllyHelp,
      localHelp,
    ],
    { stealNum: 0, packNum: 0 },
  );
  const { env, calls, stop } = makeEnv({ world }, [{ type: 72, level: 0, star: 0 }]);
  const engine = new StealEngine(env);
  const sent = (cmd) => calls.filter((c) => c.cmd === cmd).map((c) => Number(c.payload.id._low));
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    engine.start({ on: { push() {} } });
    await waitUntil(
      () => sent(7419).length >= 2 && sent(7420).length >= 1 && sent(7418).length >= 1,
    );

    assert.deepEqual(
      sent(7419).sort((a, b) => a - b),
      [301, 303],
      '异战区非盟友照常偷取，异战区盟友被拦',
    );
    assert.deepEqual(sent(7420), [305], '封存线保留整段异战区拦截，只封本服盟友矿');
    assert.deepEqual(sent(7418), [307], '帮助线保留整段异战区拦截，只帮本服盟友矿');
  } finally {
    stop();
    mock.timers.reset();
    cleanup();
  }
});

test('空窗容忍：soon 在 90min 内等收获，最早完成超出容忍窗才花预算换现货', async () => {
  // 竞品B 的「2h 干等就换池」思路收敛为 WORLD_REFRESH_BORED_MS=90min：
  //   池内规则矿都还要更久才完成时不再傻等，花一次刷新赌下一个池；窗内则照旧等收获。
  const T0 = new Date(2026, 11, 4, 10, 0, 0, 0).getTime(); // 本地 10:00
  const T0Sec = Math.round(T0 / 1000);
  const END = T0Sec + 3 * 3600; // 13:00 自动刷新（超出前后静默期）
  // 首轮：唯一规则矿 2h 后才完成 → 最早完成点在 90min 容忍窗外 → 值得换矿
  const worldRef = {
    world: worldInfo(END, 30, [mineEntry(401, T0 + 7_200_000)], { stealNum: 2, packNum: 0 }),
  };
  const { env, calls, stop } = makeEnv(worldRef, [{ type: 72, level: 0, star: 0 }]);
  const engine = new StealEngine(env);
  const world7415 = () => calls.filter((c) => c.cmd === 7415);
  const lastRefresh = () => world7415()[world7415().length - 1].payload.refresh;
  mock.timers.enable({ apis: ['Date'], now: T0 });
  try {
    engine.start({ on: { push() {} } });
    await waitUntil(() => world7415().length >= 1);
    await settleRound(); // 首轮免费读池建立预算快照，soon=1 但最早完成在 2h 后

    // 越过 60s 最小读间隔：空窗超容忍 → 花一次预算换现货
    mock.timers.tick(61_000);
    engine.kick();
    await waitUntil(() => world7415().length >= 2);
    await settleRound();
    assert.equal(lastRefresh(), 1, 'soon 最早完成在 90min 容忍窗外 → 换矿，不干等');

    // 换出的新池：规则矿 ~45min 后完成（窗内）→ 等收获
    worldRef.world = worldInfo(END, 30, [mineEntry(402, T0 + 2_761_000)], {
      stealNum: 2,
      packNum: 0,
    });
    mock.timers.tick(300_000); // 距上次换矿不足 15min 硬间隔
    engine.kick();
    await waitUntil(() => world7415().length >= 3);
    await settleRound();
    assert.equal(lastRefresh(), 0, '换矿最小间隔未到：只免费读池');

    mock.timers.tick(600_000); // 越过 15min 硬间隔，但 soon 仍在 90min 窗内
    engine.kick();
    await waitUntil(() => world7415().length >= 4);
    await settleRound();
    assert.equal(lastRefresh(), 0, 'soon 在 90min 容忍窗内 → 等收获，硬间隔过了也不换');

    stop();
    assert.deepEqual(
      world7415().map((c) => c.payload.refresh),
      [0, 1, 0, 0],
      '只有空窗超出容忍上限才花预算：窗内 soon 全程免费读池等收获',
    );
  } finally {
    stop();
    mock.timers.reset();
    cleanup();
  }
});
