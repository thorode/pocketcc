// 沙盘演习离线回归：静默模式——只发 1661 查询 + 自行组装 1660/3223，不打开任何游戏面板。
import { test, beforeEach, afterEach } from 'node:test';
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
const realSetInterval = globalThis.setInterval;
/** @type {number[]} setInterval 句柄收集（cycle.js 看门狗扫子在此创建；测试直接调 cycleRun 不走 kick，
 *  扫子会误判「链条孤儿」自愈补跑污染状态，beforeEach 统一清掉） */
const intervalHandles = [];
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  intervalHandles.push(h);
  return h;
};

const { gameData, gameConf } = await import('../../extension/src/core/game-api.js');
const { storage } = await import('../../extension/src/core/storage.js');
const { MENU, collectFeatureIds } = await import('../../extension/src/core/menu.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const { sandboxArena } = await import('../../extension/src/feats/player/sandbox-drill/api.js');
const feat = await import('../../extension/src/feats/player/sandbox-drill/index.js');
const { CODE_NOT_SENT } = await import('../../extension/src/core/util.js');

const orig = {
  serverTime: gameData.serverTime,
  nextDailyResetTs: gameData.nextDailyResetTs,
  functionOnValue: gameData.functionOnValue,
  dataConfig: gameConf.dataConfig,
  dataGet: storage.data.get,
  dataSet: storage.data.set,
  buildChallenge: sandboxArena.buildChallenge,
};
const NOW = 1794585900;
let now;
let sent;
let respond;
let stamps;
let alive;
let inFlight;
let remaining;
const fakeNet = {
  install: () => true,
  isSending: () => inFlight,
  sendGuarded: async (cmd, data, opts) => {
    sent.push({ cmd, data, protocol: opts.protocol });
    return respond(cmd, data);
  },
};
const fakeCtx = {
  alive: () => alive,
  signal: new AbortController().signal,
  net: fakeNet,
};
feat.installForTest(fakeCtx);

function nextReset(from) {
  const t = from == null ? now : Number(from) || 0;
  return t ? t - ((t - 57600) % 86400) + 86400 : 0;
}

beforeEach(() => {
  intervalHandles.forEach((h) => clearInterval(h));
  now = NOW;
  sent = [];
  stamps = new Map();
  alive = true;
  inFlight = false;
  remaining = 5;

  gameData.serverTime = () => now;
  gameData.nextDailyResetTs = nextReset;
  gameData.functionOnValue = () => null;
  gameConf.dataConfig = (id) => (id === 930004 ? 5 : '');
  storage.data.get = async (key) => stamps.get(key);
  storage.data.set = async (key, value) => stamps.set(key, value);
  respond = () => ({ ok: true, code: 0, data: '{"time":5,"type":101,"rankArray":[]}' });
  sandboxArena.buildChallenge = (c) => ({
    ok: true,
    cmd: 3223,
    body: {
      armyListNew: [{ pos: 1, armyId: 903103, armyNum: 22 }],
      heroList: [237],
      type: c.enemyType,
      challenge: 0,
      formation: 0,
      formationV2: 1003,
    },
  });
  feat.resetForTest();
});
afterEach(() => {
  alive = false;
  Object.assign(gameData, {
    serverTime: orig.serverTime,
    nextDailyResetTs: orig.nextDailyResetTs,
    functionOnValue: orig.functionOnValue,
  });
  gameConf.dataConfig = orig.dataConfig;
  storage.data.get = orig.dataGet;
  storage.data.set = orig.dataSet;
  sandboxArena.buildChallenge = orig.buildChallenge;
});

test('面板集成：注册、默认关闭、静默模式不依赖任何 UI 观察钩子', () => {
  assert.ok(collectFeatureIds({ children: MENU }).includes('sandboxDrill'));
  const spec = reactor.list().find((s) => s.id === 'sandboxDrill');
  assert.equal(spec.defaults.enabled, false);
  assert.equal(spec.defaults.presetIndex, 1);
  assert.equal(spec.defaults.enemyType, 101);
});

test('静默发起：1661 查询后直接发 3223，正文逐键对齐真实报文', async () => {
  assert.equal(await feat.cycleRun(), 5000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 3223],
  );
  const body = sent[1].data;
  assert.deepEqual(Object.keys(body).sort(), [
    'armyListNew',
    'challenge',
    'formation',
    'formationV2',
    'heroList',
    'type',
  ]);
  assert.equal(body.challenge, 0);
  assert.equal(body.type, 101);
  assert.deepEqual(body.heroList, [237]);
});

test('配置的霸主类别与预设号进入挑战正文', async () => {
  feat.installForTest(fakeCtx);
  const spec = reactor.list().find((s) => s.id === 'sandboxDrill');
  spec.configure({ presetIndex: 3, enemyType: 201 });
  await feat.cycleRun();
  assert.equal(sent[1].data.type, 201);
  spec.configure({ presetIndex: 1, enemyType: 101 });
});

test('time=0 且 attempts=0：短重查 3 次（约 90s）仍为 0 才判已满', async () => {
  respond = () => ({ ok: true, code: 0, data: { time: 0 } });
  assert.equal(await feat.cycleRun(), 30000);
  assert.equal(await feat.cycleRun(), 30000);
  assert.equal(await feat.cycleRun(), 30000);
  assert.ok((await feat.cycleRun()) > 0);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 1661, 1661, 1661],
  );
  sent = [];
  assert.ok((await feat.cycleRun()) > 0);
  assert.equal(sent.length, 0);
});

test('time=0 且 attempts=0：滞后恢复后正常挑战、不判已满', async () => {
  respond = () => ({ ok: true, code: 0, data: { time: 0 } });
  assert.equal(await feat.cycleRun(), 30000);
  assert.equal(await feat.cycleRun(), 30000);
  respond = () => ({ ok: true, code: 0, data: { time: 5 } });
  assert.equal(await feat.cycleRun(), 5000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 1661, 1661, 3223],
  );
});

test('time=0 且 attempts>0：真正完成，落日戳', async () => {
  respond = (cmd) =>
    cmd === 1661
      ? { ok: true, code: 0, data: { time: 1 } }
      : { ok: true, code: 0, data: '{}' };
  await feat.cycleRun();
  respond = () => ({ ok: true, code: 0, data: { time: 0 } });
  assert.ok((await feat.cycleRun()) > 0);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 3223, 1661],
  );
  sent = [];
  assert.ok((await feat.cycleRun()) > 0);
  assert.equal(sent.length, 0);
});

test('CODE_NOT_SENT/畸形应答：不挑战、不落成功日戳', async () => {
  respond = () => ({ ok: false, code: CODE_NOT_SENT });
  assert.equal(await feat.cycleRun(), 20000);
  respond = () => ({ ok: true, code: 0, data: '{}' });
  assert.equal(await feat.cycleRun(), 15 * 60 * 1000);
  assert.equal(stamps.size, 0);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 1661],
  );
});

test('跨日短重查中的瞬态失败不消耗重试次数', async () => {
  respond = () => ({ ok: false, code: CODE_NOT_SENT });
  assert.equal(await feat.cycleRun(), 20000);
  assert.equal(await feat.cycleRun(), 20000);
  respond = () => ({ ok: true, code: 0, data: { time: 0 } });
  assert.equal(await feat.cycleRun(), 30000);
  assert.equal(await feat.cycleRun(), 30000);
  assert.equal(await feat.cycleRun(), 30000);
  assert.ok((await feat.cycleRun()) > 0);
});

test('业务拒绝（查询）：带 code 重试，不谎报完成', async () => {
  respond = () => ({ ok: false, code: 1001, data: '<not_open>' });
  assert.equal(await feat.cycleRun(), 15 * 60 * 1000);
  assert.equal(stamps.size, 0);
});

test('挑战在途：不查询也不重复发起', async () => {
  inFlight = true;
  assert.equal(await feat.cycleRun(), 5000);
  assert.equal(sent.length, 0);
});

test('预设不可用：不组装不发包、不增加次数', async () => {
  sandboxArena.buildChallenge = () => ({ ok: false, reason: 'empty-army' });
  assert.equal(await feat.cycleRun(), 15 * 60 * 1000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661],
  );
  sent = [];
  assert.equal(await feat.cycleRun(), 15 * 60 * 1000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661],
  );
});

test('挑战业务拒绝：不计数、不落日戳，下一轮可重试', async () => {
  respond = (cmd) =>
    cmd === 1661
      ? { ok: true, code: 0, data: { time: 5 } }
      : { ok: false, code: 1001, data: 'system_131840' };
  assert.equal(await feat.cycleRun(), 15 * 60 * 1000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 3223],
  );
  sent = [];
  respond = () => ({ ok: true, code: 0, data: { time: 5 } });
  assert.equal(await feat.cycleRun(), 5000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 3223],
  );
});

test('挑战投递失败（CODE_NOT_SENT）：短重试、不计数', async () => {
  respond = (cmd) =>
    cmd === 1661 ? { ok: true, code: 0, data: { time: 5 } } : { ok: false, code: CODE_NOT_SENT };
  assert.equal(await feat.cycleRun(), 20000);
  sent = [];
  assert.equal(await feat.cycleRun(), 20000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661, 3223],
  );
});

test('完整五次循环：日戳只由服务器 time=0 落定', async () => {
  respond = (cmd) =>
    cmd === 1661
      ? { ok: true, code: 0, data: { time: remaining } }
      : (remaining--, { ok: true, code: 0, data: '{}' });
  for (let i = 0; i < 5; i++) {
    assert.equal(await feat.cycleRun(), 5000);
  }
  // 第五次接受后仍未判完成，须等下一次 1661 确认余额为 0
  assert.ok((await feat.cycleRun()) > 5000);
  assert.equal(sent.filter((s) => s.cmd === 3223).length, 5);
  sent = [];
  assert.ok((await feat.cycleRun()) > 0);
  assert.equal(sent.length, 0);
});

test('面板显示今日剩余并落盘；刷新回读后首拍即可见', async () => {
  const spec = reactor.list().find((s) => s.id === 'sandboxDrill');
  const field = spec.fields.find((f) => f.key === '_sandboxInfo');
  assert.equal(field.get({}), '待查询');
  await feat.cycleRun();
  assert.equal(field.get({}), '4/5');
  assert.equal(stamps.get('sandboxDrill.remain').remain, 4);
  feat.resetForTest();
  assert.equal(field.get({}), '待查询');
  await feat.loadStampForTest();
  assert.equal(field.get({}), '4/5');
});

test('服务器余额未清零时本地保险上限只停发包，不落日戳', async () => {
  respond = (cmd) =>
    cmd === 1661 ? { ok: true, code: 0, data: { time: 1 } } : { ok: true, code: 0, data: '{}' };
  for (let i = 0; i < 5; i++) assert.equal(await feat.cycleRun(), 5000);
  assert.equal(await feat.cycleRun(), 15 * 60 * 1000);
  assert.equal(sent.filter((s) => s.cmd === 3223).length, 5);
  sent = [];
  assert.equal(await feat.cycleRun(), 15 * 60 * 1000);
  assert.deepEqual(
    sent.map((s) => s.cmd),
    [1661],
  );
});

test('海军霸主未解锁时回退陆军，读不到开关按放行', async () => {
  const spec = reactor.list().find((s) => s.id === 'sandboxDrill');
  spec.configure({ presetIndex: 1, enemyType: 201 });
  gameData.functionOnValue = (key) => (key === 'navy_boss_pve' ? false : null);
  await feat.cycleRun();
  assert.equal(sent[1].data.type, 101);
  sent = [];
  gameData.functionOnValue = () => true;
  await feat.cycleRun();
  assert.equal(sent[1].data.type, 201);
  spec.configure({ presetIndex: 1, enemyType: 101 });
});

test('刷新后 loadStamp 不恢复日戳，首拍重新查 1661；跨日自动解禁', async () => {
  respond = (cmd) =>
    cmd === 1661
      ? { ok: true, code: 0, data: { time: 1 } }
      : { ok: true, code: 0, data: '{}' };
  await feat.cycleRun();
  respond = () => ({ ok: true, code: 0, data: { time: 0 } });
  await feat.cycleRun();
  sent = [];
  feat.resetForTest();
  await feat.loadStampForTest();
  respond = () => ({ ok: true, code: 0, data: { time: 5 } });
  await feat.cycleRun();
  assert.equal(sent[0].cmd, 1661);
  assert.equal(sent[1].cmd, 3223);
  now = nextReset() + 120;
  respond = () => ({ ok: true, code: 0, data: { time: 5 } });
  sent = [];
  feat.resetForTest();
  await feat.cycleRun();
  assert.equal(sent[0].cmd, 1661);
  assert.equal(sent[1].cmd, 3223);
});
