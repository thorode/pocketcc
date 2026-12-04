// 特惠礼包（gift points）判据回归单测：可领档位纯函数 + 免费线日戳闸 + 档位线退避/拉黑。
// 断言的是「决策」而非择时曲线与真实报文形态（后者由 dashcam 实证与 replay 对拍覆盖）：
//   - computeClaimable：与游戏 UI 同口径（741 未列/已领/未达标一律排除），按 point 升序；
//   - 免费线：日戳未过零发包（刷新后同日不重发）、成功 claimed=true、真拒绝也落日戳、瞬态不落；
//     字段=已领且日戳已过仍每日探一次兜底（0 点重置推送可能迟到/丢失）；字段未同步 null → 不探测；
//   - 档位线：表未就绪/741 应答异常退避不误发 743；743 被拒入会话拉黑，周界变更清空重试。
// feat 模块 import 链会触到浏览器全局（reactor/storage/bus），故先最小桩化 window/document/chrome，再动态 import。
import { test, beforeEach, afterEach } from 'node:test';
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

// core 链里的 session/cycle 等模块在 import 期就挂常驻 setInterval——只对测试 harness 的定时器
// unref（否则 node --test 进程永不退出），不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { gameData, l10n } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { CODE_NOT_SENT } = await import('../../extension/src/core/util.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const { dailyText } = await import('../../extension/src/core/daily-stats.js');
const feat = await import('../../extension/src/feats/player/limited-time-offer/index.js');
const { CMD_OFFER_INFO, CMD_FREE_REWARD, CMD_CLAIM_REWARD } =
  await import('../../extension/src/feats/player/limited-time-offer/constants.js');

/** 15min 巡检间隔（feat IDLE_TICK_MS，测试侧独立字面量，防 feat 改值被静默跟随） */
const IDLE_TICK_MS = 900000;

// ── ACL 方法桩：feat 与测试共享同一 gameData/l10n 对象引用，改方法即生效 ──
const orig = {
  limitedTimeOffer: gameData.limitedTimeOffer,
  serverTime: gameData.serverTime,
  nextDailyResetTs: gameData.nextDailyResetTs,
  nextWeeklyResetTs: gameData.nextWeeklyResetTs,
  tableReady: l10n.tableReady,
  tableRows: l10n.tableRows,
};
/**
 * @type {{offer:object, serverTime:number, exchange:object[], tableReady:boolean, rows:object[], weekTs:number}}
 * offer 为 gameData.limitedTimeOffer() 快照桩；weekTs 为周界绝对秒桩（>0 时直接返回）
 */
const stub = { offer: null, serverTime: 0, exchange: [], tableReady: true, rows: [], weekTs: 0 };
/** 应用 ACL 方法桩；afterEach 还原，故每测重应用 */
function applyStubs() {
  gameData.limitedTimeOffer = () => stub.offer;
  gameData.serverTime = () => stub.serverTime;
  // 真实日界换算（GAME_DAY_RESET_OFFSET=57600），不桩逻辑只桩时钟
  gameData.nextDailyResetTs = (fromTs) => {
    const t = fromTs == null ? stub.serverTime : Number(fromTs) || 0;
    if (!t) return 0;
    return t - ((t - 57600) % 86400) + 86400;
  };
  gameData.nextWeeklyResetTs = () => stub.weekTs;
  l10n.tableReady = () => stub.tableReady;
  l10n.tableRows = (name) => (name === 'gift_points' ? stub.rows : []);
}

// ── 网络桩：记录发包、按脚本应答 ──────────────────────────────────────
/** @type {Array<{cmd:number, data:*}>} 发包流水 */
const sent = [];
/** 缺省应答：741 回 exchangeList 桩，其余回领成 {ret:1} */
function defaultRespond(cmd) {
  if (cmd === CMD_OFFER_INFO) return { ok: true, code: 0, data: { exchangeList: stub.exchange } };
  return { ok: true, code: 0, data: { ret: 1, reward: {} } };
}
/** @type {function(number):*} 应答脚本（缺省成功） */
let respond = defaultRespond;
/** 发包流水中的 cmd 序列 */
function cmds() {
  return sent.map((s) => s.cmd);
}
const fakeNet = {
  install: () => true,
  sendGuarded: async (cmd, data) => {
    sent.push({ cmd, data });
    return respond(cmd);
  },
};
// ctx.alive 恒 true：在飞流程正常走完；测试直接驱动 cycleRun 不经 exec，
// 看门狗扫子 60s 才跑一轮，短测内不会介入（定时器已 unref）
const fakeCtx = { alive: () => true, net: fakeNet, on: { push() {} } };
feat.installForTest(fakeCtx);

// 固定时钟：2026-11-14 00:05:00（本地 UTC+8）= 日切后 5 分钟
const DAY_START = 1794585600; // 11-14 00:00:00 服务器秒（与 daily-midnight 事故窗口对齐）
const NOW = DAY_START + 300;

/**
 * 临时接管 storage.data（回读恒返回上次写入值），用于断言日戳落盘形态。
 * @param {function({saved:*}) : Promise<void>} fn 测试体（saved 为落盘值容器）
 * @returns {Promise<void>}
 */
async function withSavedStamp(fn) {
  const origGet = storage.data.get;
  const origSet = storage.data.set;
  const box = { saved: null };
  storage.data.get = async () => box.saved;
  storage.data.set = async (k, v) => {
    box.saved = v;
  };
  try {
    await fn(box);
  } finally {
    storage.data.get = origGet;
    storage.data.set = origSet;
  }
}

beforeEach(() => {
  applyStubs();
  sent.length = 0;
  respond = defaultRespond;
  stub.offer = { score: 0, freeRewardReady: null, freeRewardRaw: null };
  stub.serverTime = NOW;
  stub.exchange = [];
  stub.tableReady = true;
  stub.rows = [];
  stub.weekTs = NOW + 3 * 86400;
  feat.resetForTest();
});
afterEach(() => {
  // 还原 ACL，避免污染同进程后续测试文件
  Object.assign(gameData, {
    limitedTimeOffer: orig.limitedTimeOffer,
    serverTime: orig.serverTime,
    nextDailyResetTs: orig.nextDailyResetTs,
    nextWeeklyResetTs: orig.nextWeeklyResetTs,
  });
  Object.assign(l10n, { tableReady: orig.tableReady, tableRows: orig.tableRows });
});

// ── 可领档位纯函数 ───────────────────────────────────────────────────
test('档位：score 达标且 buyTimes=0 → 可领；乱序表行按 point 升序出队', () => {
  const rows = [
    { id: 12, point: 30 },
    { id: 10, point: 5 },
    { id: 11, point: 10 },
  ];
  const exchange = [
    { giftId: 12, buyTimes: 0 },
    { giftId: 10, buyTimes: 0 },
    { giftId: 11, buyTimes: 0 },
  ];
  const out = feat.computeClaimable(rows, exchange, 30);
  assert.deepEqual(
    out.map((x) => x.giftId),
    [10, 11, 12],
  );
  assert.equal(out[2].point, 30);
});

test('档位：741 已领 / 未达标 / 未列出的档一律排除（与游戏 UI 同口径）', () => {
  const rows = [
    { id: 10, point: 5 }, // 741 说已领
    { id: 11, point: 10 }, // score=7 未达标
    { id: 12, point: 5 }, // 741 未列出（未开放）
  ];
  const exchange = [
    { giftId: 10, buyTimes: 1 },
    { giftId: 11, buyTimes: 0 },
  ];
  assert.deepEqual(feat.computeClaimable(rows, exchange, 7), []);
  assert.deepEqual(
    feat.computeClaimable(rows, exchange, 10).map((x) => x.giftId),
    [11],
  );
});

test('档位：表行/应答缺失（非数组）→ 空列表，不误判可领', () => {
  assert.deepEqual(feat.computeClaimable(null, [], 99), []);
  assert.deepEqual(feat.computeClaimable([], null, 99), []);
});

// ── 免费线 ───────────────────────────────────────────────────────────
test('免费线：字段可领 → 发 1 条 742 并落日戳；同日第二拍不再发', async () => {
  stub.offer = { score: 0, freeRewardReady: true, freeRewardRaw: 1 };
  stub.rows = [{ id: 10, point: 100 }];
  stub.exchange = [{ giftId: 10, buyTimes: 0 }];
  const delay = await feat.cycleRun();
  // 免费线先发 742，再查一次 741 算档位（0 档可领 → 全清睡日界）
  assert.deepEqual(cmds(), [CMD_FREE_REWARD, CMD_OFFER_INFO]);
  assert.equal(delay, (DAY_START + 86400 - NOW) * 1000 + 60000);
  sent.length = 0;
  stub.offer = { score: 1, freeRewardReady: false, freeRewardRaw: 0 }; // push 10053 回写已领
  const delay2 = await feat.cycleRun();
  assert.deepEqual(cmds(), [CMD_OFFER_INFO]); // 日戳闸生效：只剩档位巡检
  assert.equal(delay2, (DAY_START + 86400 - NOW) * 1000 + 60000);
});

test('免费线：字段=已领且日戳已过（重置推送迟到/丢失）→ 每日仍探一次兜底，被拒落日戳', async () => {
  await withSavedStamp(async (box) => {
    stub.offer = { score: 5, freeRewardReady: false, freeRewardRaw: 0 };
    stub.rows = [{ id: 10, point: 100 }];
    stub.exchange = [{ giftId: 10, buyTimes: 0 }];
    respond = (cmd) =>
      cmd === CMD_FREE_REWARD
        ? { ok: false, code: 4, reason: 'already received' }
        : defaultRespond(cmd);
    const delay = await feat.cycleRun();
    assert.deepEqual(cmds(), [CMD_FREE_REWARD, CMD_OFFER_INFO]);
    assert.ok(box.saved && box.saved.claimed === false);
    assert.equal(delay, (DAY_START + 86400 - NOW) * 1000 + 60000);
    sent.length = 0;
    await feat.cycleRun(); // 日戳闸：同日不再探测
    assert.deepEqual(cmds(), [CMD_OFFER_INFO]);
  });
});

test('免费线：服务器真拒绝 → claimed=false 日戳落盘，同日不重发', async () => {
  await withSavedStamp(async (box) => {
    stub.offer = { score: 0, freeRewardReady: true, freeRewardRaw: 1 };
    stub.rows = [{ id: 10, point: 100 }];
    stub.exchange = [{ giftId: 10, buyTimes: 0 }];
    respond = (cmd) =>
      cmd === CMD_FREE_REWARD
        ? { ok: false, code: 3, reason: 'already received' }
        : defaultRespond(cmd);
    await feat.cycleRun();
    assert.deepEqual(cmds(), [CMD_FREE_REWARD, CMD_OFFER_INFO]);
    assert.ok(box.saved && box.saved.claimed === false);
    assert.equal(box.saved.resetTs, DAY_START + 86400);
    sent.length = 0;
    await feat.cycleRun();
    assert.deepEqual(cmds(), [CMD_OFFER_INFO]);
  });
});

test('免费线：瞬态未发出（CODE_NOT_SENT）→ 20s 短重试，不落日戳', async () => {
  await withSavedStamp(async (box) => {
    stub.offer = { score: 0, freeRewardReady: true, freeRewardRaw: 1 };
    stub.rows = [{ id: 10, point: 100 }];
    stub.exchange = [{ giftId: 10, buyTimes: 0 }];
    respond = (cmd) =>
      cmd === CMD_FREE_REWARD ? { ok: false, code: CODE_NOT_SENT } : defaultRespond(cmd);
    const delay = await feat.cycleRun();
    assert.equal(delay, 20000);
    assert.equal(box.saved, null); // 未落日戳
    sent.length = 0;
    respond = defaultRespond;
    await feat.cycleRun();
    assert.ok(cmds().includes(CMD_FREE_REWARD)); // 下一拍照发
  });
});

test('免费线：落盘日戳同日恢复 → 刷新首拍零 742；跨日作废照发', async () => {
  await withSavedStamp(async (box) => {
    stub.offer = { score: 0, freeRewardReady: true, freeRewardRaw: 1 };
    stub.rows = [{ id: 10, point: 100 }];
    stub.exchange = [{ giftId: 10, buyTimes: 0 }];
    await feat.cycleRun(); // 会话 A：领成落日戳
    assert.ok(box.saved && box.saved.claimed === true && box.saved.resetTs > NOW);
    // 会话 B（刷新）：内存态复位、盘保留 → 回读后首拍零 742
    feat.resetForTest();
    sent.length = 0;
    await feat.loadStampForTest();
    stub.offer = { score: 1, freeRewardReady: false, freeRewardRaw: 0 };
    await feat.cycleRun();
    assert.ok(!cmds().includes(CMD_FREE_REWARD));
    // 日戳过期 → 新日照发（0 点漏领防护不回退）
    stub.serverTime = box.saved.resetTs + 60;
    feat.resetForTest();
    sent.length = 0;
    await feat.loadStampForTest();
    stub.offer = { score: 1, freeRewardReady: true, freeRewardRaw: 1 };
    await feat.cycleRun();
    assert.ok(cmds().includes(CMD_FREE_REWARD));
  });
});

test('未同步（score/freeRewardReady 全 null）→ 巡检 15min，零发包', async () => {
  stub.offer = { score: null, freeRewardReady: null, freeRewardRaw: null };
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.equal(sent.length, 0);
});

// ── 档位线 ───────────────────────────────────────────────────────────
test('档位线：gift_points 表未就绪 → 退避 15min；免费线不受影响', async () => {
  stub.tableReady = false;
  stub.offer = { score: 0, freeRewardReady: true, freeRewardRaw: 1 };
  const delay = await feat.cycleRun();
  assert.deepEqual(cmds(), [CMD_FREE_REWARD]); // 免费照发，档位既不 741 也不 743
  assert.equal(delay, IDLE_TICK_MS);
});

test('档位线：741 应答非 JSON / 无 exchangeList → 跳过本轮，不误发 743', async () => {
  stub.rows = [{ id: 10, point: 5 }];
  stub.exchange = [{ giftId: 10, buyTimes: 0 }];
  stub.offer = { score: 99, freeRewardReady: null, freeRewardRaw: null };
  respond = () => ({ ok: true, code: 0, data: 'boom' });
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.deepEqual(cmds(), [CMD_OFFER_INFO]);
  sent.length = 0;
  respond = () => ({ ok: true, code: 0, data: { ret: 1 } });
  assert.equal(await feat.cycleRun(), IDLE_TICK_MS);
  assert.deepEqual(cmds(), [CMD_OFFER_INFO]);
});

test('档位线：741 列出未领且达标 → 发 743 {giftId}，全批末重拉 741 权威确认', async () => {
  stub.rows = [
    { id: 11, point: 10 },
    { id: 10, point: 5 },
  ];
  stub.exchange = [
    { giftId: 10, buyTimes: 0 },
    { giftId: 11, buyTimes: 1 },
  ];
  stub.offer = { score: 10, freeRewardReady: null, freeRewardRaw: null };
  await feat.cycleRun();
  assert.deepEqual(cmds(), [CMD_OFFER_INFO, CMD_CLAIM_REWARD, CMD_OFFER_INFO]);
  assert.equal(sent[1].data.giftId, 10);
});

test('档位线：743 被拒 → 会话级拉黑不再敲门；周界变更后清空重试', async () => {
  stub.rows = [{ id: 10, point: 5 }];
  stub.exchange = [{ giftId: 10, buyTimes: 0 }];
  stub.offer = { score: 10, freeRewardReady: null, freeRewardRaw: null };
  respond = (cmd) =>
    cmd === CMD_CLAIM_REWARD ? { ok: false, code: 3, reason: 'pubilc911' } : defaultRespond(cmd);
  await feat.cycleRun();
  assert.deepEqual(cmds(), [CMD_OFFER_INFO, CMD_CLAIM_REWARD]);
  sent.length = 0;
  // 同一周：741 仍说未领，但已拉黑 → 不再逐拍敲门
  await feat.cycleRun();
  assert.deepEqual(cmds(), [CMD_OFFER_INFO]);
  sent.length = 0;
  // 跨周（周界变更 = 档位内容与领取状态重置）→ 清空拉黑重新尝试
  stub.weekTs = NOW + 10 * 86400;
  await feat.cycleRun();
  assert.deepEqual(cmds(), [CMD_OFFER_INFO, CMD_CLAIM_REWARD]);
});

// ── 面板只读行 ───────────────────────────────────────────────────────
test('面板：单行短文案——免费可领优先，其次周档位待领数，全清才报已完成', async () => {
  stub.rows = [{ id: 10, point: 5 }];
  stub.exchange = [{ giftId: 10, buyTimes: 0 }];
  stub.offer = { score: 10, freeRewardReady: true, freeRewardRaw: 1 };
  const spec = reactor.list().find((s) => s.id === 'limitedTimeOffer');
  assert.equal(spec.fields[0].get(), '可领取');
  await feat.cycleRun(); // 跑一轮：742 领免费 + 741 回填 exchangeList
  stub.offer = { score: 11, freeRewardReady: false, freeRewardRaw: 0 }; // push 10053 回写已领
  assert.equal(spec.fields[0].get(), '可领 1 档');
});

test('面板：免费领成且无待领档 → 「已完成 1/1」而非「—」', async () => {
  stub.rows = [{ id: 10, point: 100 }];
  stub.exchange = [{ giftId: 10, buyTimes: 0 }];
  stub.offer = { score: 0, freeRewardReady: true, freeRewardRaw: 1 };
  await feat.cycleRun();
  stub.offer = { score: 1, freeRewardReady: false, freeRewardRaw: 0 }; // push 10053 回写已领
  const spec = reactor.list().find((s) => s.id === 'limitedTimeOffer');
  assert.equal(spec.fields[0].get(), dailyText(1, 1));
});
