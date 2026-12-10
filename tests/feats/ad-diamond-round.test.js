// 广告奖励领取（AD_NEW 9706/9707 全档领取）回归测试。
// 公开客户端源码口径：全档不按 reward 筛、CD=floor(lastViewTime/1000)+cd、日切重置；
// 重点锁定单槽排干、瞬态跳过不牵连、业务拒绝按槽静默、跨日清静默、至尊月卡开启退位。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '', reload() {} },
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

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { gameData, l10n } = await import('../../extension/src/core/game-api.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
// 仅为了把 monthlyCard 注册进 reactor（退位判据读 isEnabled('monthlyCard')）。
await import('../../extension/src/feats/player/monthly-card/index.js');
const ad = await import('../../extension/src/feats/player/ad-diamond/index.js');
const { CODE_NOT_SENT } = await import('../../extension/src/core/util.js');

const orig = {
  serverTime: gameData.serverTime,
  nextDailyResetTs: gameData.nextDailyResetTs,
  rewardItems: gameData.rewardItems,
  level: gameData.level,
  monthlyCard: gameData.monthlyCard,
  tableReady: l10n.tableReady,
  tableRows: l10n.tableRows,
};

const DAY_START = 1794585600; // 2026-11-14 00:00:00 服务器秒（UTC+8）
const NOW = DAY_START + 300;
const IDLE_TICK_MS = 15 * 60 * 1000;

let now;
let rows;
let srv;
let sent;
let alive;
let claimRespond;
let infoRespond;
let roundController;

function nextReset(from) {
  const t = from == null ? now : Number(from) || 0;
  return t ? t - ((t - 57600) % 86400) + 86400 : 0;
}

function infoList() {
  return [...srv.entries()].map(([id, st]) => ({
    adNewId: id,
    viewCount: st.viewCount,
    lastViewTime: st.lastSec * 1000,
  }));
}

function defaultClaim(data) {
  const id = Number(data.adNewId) || 0;
  const st = srv.get(id) || { viewCount: 0, lastSec: 0 };
  const next = { viewCount: st.viewCount + 1, lastSec: now };
  srv.set(id, next);
  return {
    ok: true,
    code: 0,
    data: {
      adMonthCardInfo: { adNewId: id, viewCount: next.viewCount, lastViewTime: now * 1000 },
      reward: { resource: { gold: 10 }, items: [{ itemId: 600001, itemCount: 1 }] },
    },
  };
}

const fakeNet = {
  install: () => true,
  sendGuarded: async (cmd, data, opts) => {
    sent.push({ cmd, data, protocol: opts && opts.protocol, gate: opts && opts.gate });
    if (cmd === 9706) return infoRespond();
    if (cmd === 9707) return claimRespond(data);
    return { ok: true, code: 0, data: {} };
  },
};

// signal 常驻 aborted：sleep() 立即 resolve，测试不花真实等待；alive 与取消信号解耦。
const fakeCtx = {
  alive: () => alive,
  get signal() {
    return roundController ? roundController.signal : null;
  },
  net: fakeNet,
  on: { push() {} },
};

beforeEach(() => {
  gameData.serverTime = () => now;
  gameData.nextDailyResetTs = nextReset;
  gameData.rewardItems = () => [];
  gameData.level = () => 10;
  gameData.monthlyCard = () => null;
  l10n.tableReady = () => true;
  l10n.tableRows = (name) => (name === 'AD_NEW' ? rows : []);

  now = NOW;
  rows = [];
  srv = new Map();
  sent = [];
  alive = true;
  claimRespond = defaultClaim;
  infoRespond = () => ({ ok: true, code: 0, data: { adMonthCardWatchInfos: infoList() } });
  roundController = new AbortController();
  roundController.abort();
  ad.resetForTest();
  ad.installForTest(fakeCtx);
  reactor.setConfig('monthlyCard', { enabled: false });
  reactor.setConfig('adDiamond', { enabled: false });
});

afterEach(() => {
  reactor.setConfig('monthlyCard', { enabled: false });
  reactor.setConfig('adDiamond', { enabled: false });
  Object.assign(gameData, {
    serverTime: orig.serverTime,
    nextDailyResetTs: orig.nextDailyResetTs,
    rewardItems: orig.rewardItems,
    level: orig.level,
    monthlyCard: orig.monthlyCard,
  });
  Object.assign(l10n, { tableReady: orig.tableReady, tableRows: orig.tableRows });
});

function claimsOf(id) {
  return sent.filter((s) => s.cmd === 9707 && Number(s.data.adNewId) === id);
}

test('全档领取：不按 reward 配置筛选，所有可见槽位逐一 9707', async () => {
  rows = [
    { id: 1, times: 1, cd: 0, level: 1, reward: 501 },
    { id: 2, times: 1, cd: 0, level: 1, reward: 0 },
    { id: 3, times: 1, cd: 0, level: 1, reward: 502 },
  ];
  await ad.roundForTest();
  assert.deepEqual(
    sent.filter((s) => s.cmd === 9707).map((s) => s.data.adNewId),
    [1, 2, 3],
  );
  for (const s of sent.filter((x) => x.cmd === 9707)) {
    assert.deepEqual(s.data, { adNewId: s.data.adNewId, cnt: 1 });
    assert.equal(s.protocol, 'sendPBV2');
  }
});

test('等级门槛：未达 level 的行不参与领取', async () => {
  rows = [
    { id: 1, times: 1, cd: 0, level: 1 },
    { id: 2, times: 1, cd: 0, level: 99 },
  ];
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);
  assert.equal(claimsOf(2).length, 0);
});

test('CD 未到：只读 9706 不发包，按最早到点排程', async () => {
  rows = [{ id: 1, times: 2, cd: 600, level: 1 }];
  srv.set(1, { viewCount: 1, lastSec: now - 30 });
  const delay = await ad.roundForTest();
  assert.equal(sent.filter((s) => s.cmd === 9707).length, 0);
  assert.equal(delay, (600 - 30 + 3) * 1000);
});

test('CD=0 也要守同槽最小间隔：一轮只领一条，15 秒后再领下一条', async () => {
  rows = [{ id: 1, times: 2, cd: 0, level: 1 }];
  const delay = await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);
  assert.equal(srv.get(1).viewCount, 1);
  assert.equal(delay, (15 + 3) * 1000);

  now += 15;
  sent = [];
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);
  assert.equal(srv.get(1).viewCount, 2);
});

test('瞬态未发出：该槽跳过不牵连其它槽，本轮其余槽照常领', async () => {
  rows = [
    { id: 1, times: 1, cd: 0, level: 1 },
    { id: 2, times: 1, cd: 0, level: 1 },
  ];
  claimRespond = (data) =>
    Number(data.adNewId) === 1 ? { ok: false, code: CODE_NOT_SENT } : defaultClaim(data);
  await ad.roundForTest();
  // 槽 1 首发 + 2 次原地重试
  assert.equal(claimsOf(1).length, 3);
  assert.equal(claimsOf(2).length, 1);
  assert.equal(srv.get(2).viewCount, 1);
  assert.equal(srv.get(1), undefined, '瞬态不得推进服务器态');
});

test('业务拒绝：按槽静默 30 分钟，静默期内不再重试该槽', async () => {
  rows = [{ id: 1, times: 2, cd: 0, level: 1 }];
  claimRespond = () => ({ ok: false, code: 2001, reason: 'not ready' });
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);

  sent = [];
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 0, '静默期内只读不发');

  now += 1801;
  sent = [];
  claimRespond = defaultClaim;
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1, '静默到期后先领一条');
  now += 15;
  sent = [];
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1, '同槽间隔到点再领下一条');
  assert.equal(srv.get(1).viewCount, 2);
});

test('同轮复核：领取后重读 9706 校正服务器态', async () => {
  rows = [{ id: 1, times: 1, cd: 0, level: 1 }];
  await ad.roundForTest();
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [9706, 9707, 9706],
  );
});

test('9706 畸形应答：按巡检排程且绝不发 9707', async () => {
  rows = [{ id: 1, times: 1, cd: 0, level: 1 }];
  infoRespond = () => ({ ok: true, code: 0, data: {} });
  const delay = await ad.roundForTest();
  assert.equal(delay, IDLE_TICK_MS);
  assert.equal(sent.filter((s) => s.cmd === 9707).length, 0);
});

test('跨日：日序翻转清空拒绝静默，冷却/静默不拖过日切', async () => {
  rows = [{ id: 1, times: 2, cd: 0, level: 1 }];
  now = nextReset(NOW) - 600; // 23:50
  claimRespond = () => ({ ok: false, code: 2001, reason: 'not ready' });
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);

  now = nextReset(now) + 300; // 次日 00:05，静默钟面未满 30 分钟，但日序已翻
  sent = [];
  claimRespond = defaultClaim;
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1, '日切后静默清空，先领新配额一条');
  now += 15;
  sent = [];
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);
  assert.equal(srv.get(1).viewCount, 2);
});

test('面板进度：已完成=各槽 viewCount 之和，钳到配额上限', async () => {
  rows = [
    { id: 1, times: 1, cd: 0, level: 1 },
    { id: 2, times: 2, cd: 0, level: 1 },
  ];
  await ad.roundForTest();
  const spec = reactor.list().find((s) => s.id === 'adDiamond');
  assert.equal(spec.label, '广告奖励领取');
  assert.equal(spec.fields[0].get({ enabled: true }), '已完成 2/3');
  assert.equal(spec.fields[0].get({ enabled: false }), '未开启');

  now += 15;
  sent = [];
  await ad.roundForTest();
  assert.equal(spec.fields[0].get({ enabled: true }), '已完成 3/3');

  srv.set(1, { viewCount: 5, lastSec: now }); // 权威值超限（理论不可达）
  assert.equal(spec.fields[0].get({ enabled: true }), '已完成 3/3');
});

test('面板同步：9706/9707 应答回灌 MonthCardController，无需刷新页面', async () => {
  rows = [{ id: 1, times: 2, cd: 0, level: 1 }];
  const synced = [];
  const required = [];
  const prev = globalThis.__require;
  const fake = {
    default: {
      Instance: {
        updateAdMonthCardInfo: (infos) => synced.push(infos),
      },
    },
  };
  globalThis.__require = (name) => {
    required.push(name);
    return fake;
  };
  try {
    await ad.roundForTest();
  } finally {
    if (prev === undefined) delete globalThis.__require;
    else globalThis.__require = prev;
  }
  assert.ok(required.includes('MonthCardController'), '应按官方模块名取控制器');
  assert.ok(
    synced.some((l) => l.length === 1 && l[0].adNewId === 1 && l[0].viewCount === 1),
    '9707 成功后应把 adMonthCardInfo 回灌控制器',
  );
  assert.equal(synced.length, 2, '9707 应答与随后的 9706 复核各回灌一次');
});

test('至尊月卡退位只认卡生效：开关开但卡未生效/过期时照领', async () => {
  rows = [{ id: 1, times: 1, cd: 0, level: 1 }];
  const spec = reactor.list().find((s) => s.id === 'adDiamond');
  reactor.setConfig('monthlyCard', { enabled: true });

  // 开关开但卡未买/未生效：本 feat 必须自己领（旧逻辑只看开关会误退位）
  gameData.monthlyCard = () => null;
  assert.equal(spec.available(), true);
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);

  // 卡真正生效：置灰 + 运行期退位
  sent = [];
  srv.clear();
  gameData.monthlyCard = (id) => ({
    cardId: String(id),
    endTime: now + 3600,
    nextRewardTime: 0,
  });
  assert.deepEqual(spec.available(), {
    ok: false,
    reason: '至尊月卡生效中，广告奖励由其一键领取',
  });
  assert.equal(spec.fields[0].get({ enabled: true }), '已交至尊月卡');
  const delay = await ad.roundForTest();
  assert.equal(delay, IDLE_TICK_MS);
  assert.equal(sent.length, 0);

  // 卡过期：自动恢复自领（不依赖开关/场景事件）
  gameData.monthlyCard = (id) => ({
    cardId: String(id),
    endTime: now - 1,
    nextRewardTime: 0,
  });
  assert.equal(spec.available(), true);
  sent = [];
  await ad.roundForTest();
  assert.equal(claimsOf(1).length, 1);
});
