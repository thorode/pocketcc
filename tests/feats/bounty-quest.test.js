// 悬赏任务/进度宝箱自动领取回归测试。
// 协议形态来自公开游戏客户端源码；不连接服务器，重点锁定原生回调透传、防重领、跨日与 pause/resume。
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

const { gameData } = await import('../../extension/src/core/game-api.js');
const { MENU, collectFeatureIds } = await import('../../extension/src/core/menu.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const bounty = await import('../../extension/src/feats/player/bounty-quest/index.js');
const { CODE_NOT_SENT } = await import('../../extension/src/core/util.js');

const orig = {
  serverTime: gameData.serverTime,
  nextDailyResetTs: gameData.nextDailyResetTs,
  dailyQuests: gameData.dailyQuests,
  dailyQuestFinishCount: gameData.dailyQuestFinishCount,
  dailyQuestBoxStates: gameData.dailyQuestBoxStates,
  myUidStr: gameData.myUidStr,
  functionOn: gameData.functionOn,
};

const DAY_START = 1794585600; // 2026-11-14 00:00:00 服务器秒（UTC+8）
const NOW = DAY_START + 300;

let now;
let quests;
let boxes;
let oneClick;
let uid;
let sent;
let respond;
let nativeCalls;
let nativeOpts;
let nativePrepareFails;
let nativeFailBoxId;
let nativeRefreshes;
let nativeDismissCalls;
let nativeDismissResult;
let timers;
let timerNow;
let nextTimerId;
let alive;
let roundController;
const nativeTarget = { name: 'QuestController' };
const nativeCallback = function () {};

function nativeRequest(cmd, data, protocol) {
  return { cmd, data, protocol, target: nativeTarget, callback: nativeCallback };
}

const fakeNative = {
  prepareTasks() {
    nativeCalls.push(['tasks']);
    return nativePrepareFails ? null : nativeRequest(315, {}, 'send');
  },
  prepareBox(boxId, all) {
    nativeCalls.push(['box', boxId, all]);
    return nativePrepareFails || boxId === nativeFailBoxId
      ? null
      : all
        ? nativeRequest(316, {}, 'sendPBV2')
        : nativeRequest(304, { boxId }, 'send');
  },
  refresh() {
    nativeRefreshes++;
    return true;
  },
  dismissReward() {
    nativeDismissCalls++;
    return nativeDismissResult;
  },
};

function nextReset(from) {
  const t = from == null ? now : Number(from) || 0;
  return t ? t - ((t - 57600) % 86400) + 86400 : 0;
}

function applyStubs() {
  gameData.serverTime = () => now;
  gameData.nextDailyResetTs = nextReset;
  gameData.dailyQuests = () => quests;
  gameData.dailyQuestFinishCount = () => 10;
  gameData.dailyQuestBoxStates = () => boxes;
  gameData.myUidStr = () => uid;
  gameData.functionOn = (key) => (key === 'dailytask_one_click' ? oneClick : false);
}

const fakeNet = {
  install: () => true,
  sendGuarded: async (cmd, data, opts) => {
    sent.push({ cmd, data, protocol: opts && opts.protocol });
    nativeOpts.push(opts);
    return respond(cmd, data);
  },
};
const fakeCtx = {
  alive: () => alive,
  get signal() {
    return roundController ? roundController.signal : null;
  },
  net: fakeNet,
  bountyNative: fakeNative,
  setTimeout(fn, ms) {
    if (!alive) return -1;
    const id = nextTimerId++;
    timers.set(id, { fn, due: timerNow + ms });
    return id;
  },
  clearTimeout(id) {
    timers.delete(id);
  },
};
bounty.installForTest(fakeCtx);

function advanceTimers(ms) {
  timerNow += ms;
  for (;;) {
    const due = [...timers.entries()]
      .filter(([, timer]) => timer.due <= timerNow)
      .sort((a, b) => a[1].due - b[1].due || a[0] - b[0]);
    if (!due.length) return;
    for (const [id, timer] of due) {
      timers.delete(id);
      timer.fn();
    }
  }
}

function task(id, progress = 1, state = 1) {
  return { id: String(id), progress, state };
}

function taskAck(ids, extra = {}) {
  return {
    ok: true,
    code: 0,
    data: JSON.stringify({
      dailyQuestDelIds: ids,
      newDailyQuests: [],
      dailyQuestFinishCount: 10,
      box1: 2,
      box2: 2,
      box3: 2,
      box4: 2,
      ...extra,
    }),
  };
}

beforeEach(() => {
  applyStubs();
  now = NOW;
  quests = [];
  boxes = [0, 0, 0, 0];
  oneClick = false;
  uid = 'uid-a';
  sent = [];
  nativeCalls = [];
  nativeOpts = [];
  nativePrepareFails = false;
  nativeFailBoxId = null;
  nativeRefreshes = 0;
  nativeDismissCalls = 0;
  nativeDismissResult = { ok: true, name: 'rewardOutPanel' };
  timers = new Map();
  timerNow = 0;
  nextTimerId = 1;
  alive = true;
  roundController = new AbortController();
  respond = (cmd, data) => {
    if (cmd === 315) return taskAck(quests.filter((q) => q.state === 1).map((q) => q.id));
    if (cmd === 316)
      return {
        ok: true,
        code: 0,
        data: { rewardInfos: [{ boxId: 1, boxStatus: 2 }], rewardResult: {} },
      };
    if (cmd === 304)
      return { ok: true, code: 0, data: JSON.stringify({ boxId: data.boxId, status: 2 }) };
    return { ok: true, code: 0, data: {} };
  };
  bounty.resetForTest();
});

afterEach(() => {
  bounty.pauseForTest();
  Object.assign(gameData, {
    serverTime: orig.serverTime,
    nextDailyResetTs: orig.nextDailyResetTs,
    dailyQuests: orig.dailyQuests,
    dailyQuestFinishCount: orig.dailyQuestFinishCount,
    dailyQuestBoxStates: orig.dailyQuestBoxStates,
    myUidStr: orig.myUidStr,
    functionOn: orig.functionOn,
  });
});

test('面板集成：悬赏任务自动领取已注册并挂入玩家基础设置', () => {
  const ids = new Set(collectFeatureIds({ children: MENU }));
  const spec = reactor.list().find((item) => item.id === 'bountyQuest');
  assert.ok(ids.has('bountyQuest'));
  assert.ok(spec);
  assert.equal(spec.defaults.enabled, false);
  assert.equal(spec.places, undefined);
  assert.equal(spec.kinds, undefined);
  assert.equal(spec.offInCombat, false);
  assert.deepEqual(spec.toModuleCfg({ enabled: true }), { enabled: true });
});

test('面板内联状态按「任务 已领/当天任务数 · 奖励 已领宝箱/宝箱数」展示', () => {
  quests = Array.from({ length: 13 }, (_, i) => task(4001 + i, 0, 0));
  boxes = [2, 2, 0, 0];
  const spec = reactor.list().find((item) => item.id === 'bountyQuest');
  assert.equal(spec.fields[0].get({}), '任务 10/13 · 奖励 2/4');
});

test('已领任务数超过当天任务数时钳到上限，不冒出 15/13', () => {
  quests = Array.from({ length: 13 }, (_, i) => task(4001 + i, 0, 0));
  boxes = [2, 2, 2, 2];
  gameData.dailyQuestFinishCount = () => 15;
  const spec = reactor.list().find((item) => item.id === 'bountyQuest');
  assert.equal(spec.fields[0].get({}), '任务 13/13 · 奖励 4/4');
});

test('任务与宝箱数据都读不到时回 —', () => {
  quests = [];
  boxes = [];
  const spec = reactor.list().find((item) => item.id === 'bountyQuest');
  assert.equal(spec.fields[0].get({}), '—');
});

test('没有可领任务或宝箱时不发包', async () => {
  quests = [task(101, 0, 0), task(102, 1, 2)];
  assert.equal(await bounty.cycleRun(), 30 * 1000);
  assert.equal(sent.length, 0);
});

test('已完成任务走 315/{}，成功后同一状态不重复领取', async () => {
  quests = [task(101), task(102, 0, 0)];
  assert.equal(await bounty.cycleRun(), 1000);
  assert.deepEqual(sent, [{ cmd: 315, data: {}, protocol: 'send' }]);
  await bounty.cycleRun();
  assert.equal(sent.length, 1);
});

test('315 使用原生请求描述符，并把 target/callback 透传网络底座', async () => {
  quests = [task(101)];
  await bounty.cycleRun();
  assert.deepEqual(nativeCalls, [['tasks']]);
  assert.equal(nativeOpts.length, 1);
  assert.equal(nativeOpts[0].nativeTarget, nativeTarget);
  assert.equal(nativeOpts[0].nativeCallback, nativeCallback);
});

test('315 原生请求捕获失败时不发包，下一轮仍可重试', async () => {
  quests = [task(101)];
  nativePrepareFails = true;
  assert.equal(await bounty.cycleRun(), 20 * 1000);
  assert.equal(sent.length, 0);
  assert.equal(nativeCalls.length, 1);
  nativePrepareFails = false;
  assert.equal(await bounty.cycleRun(), 1000);
  assert.equal(sent.length, 1);
});

test('315 原生捕获连续失败 3 轮后转长退避，避免确定性失败热循环', async () => {
  quests = [task(101)];
  nativePrepareFails = true;
  assert.equal(await bounty.cycleRun(), 20 * 1000);
  assert.equal(await bounty.cycleRun(), 20 * 1000);
  assert.equal(await bounty.cycleRun(), 10 * 60 * 1000);
  assert.equal(await bounty.cycleRun(), 10 * 60 * 1000);
  assert.equal(sent.length, 0);
});

test('315 原生捕获恢复后连续失败计数清零', async () => {
  quests = [task(101)];
  nativePrepareFails = true;
  await bounty.cycleRun();
  await bounty.cycleRun();
  assert.equal(await bounty.cycleRun(), 10 * 60 * 1000);
  nativePrepareFails = false;
  quests = [task(102)];
  assert.equal(await bounty.cycleRun(), 1000);
  quests = [task(103)];
  nativePrepareFails = true;
  assert.equal(await bounty.cycleRun(), 20 * 1000, '恢复成功后重新从短重试开始');
});

test('304 单箱捕获失败只跳过该箱，不阻断其余宝箱', async () => {
  boxes = [1, 1, 0, 0];
  nativeFailBoxId = 1;
  assert.equal(await bounty.cycleRun(), 1000);
  assert.deepEqual(
    sent.map((item) => item.data.boxId),
    [2],
  );
});

test('304 箱子捕获连续失败 3 轮后转长退避', async () => {
  boxes = [1, 0, 0, 0];
  nativeFailBoxId = 1;
  assert.equal(await bounty.cycleRun(), 20 * 1000);
  assert.equal(await bounty.cycleRun(), 20 * 1000);
  assert.equal(await bounty.cycleRun(), 10 * 60 * 1000);
  assert.equal(sent.length, 0);
});

test('315 成功后奖励展示 1.2 秒再关闭，期间不提前收窗', async () => {
  quests = [task(101)];
  await bounty.cycleRun();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].due, 1200);
  advanceTimers(1199);
  assert.equal(nativeDismissCalls, 0);
  advanceTimers(1);
  assert.equal(nativeDismissCalls, 1);
  assert.equal(timers.size, 0);
});

test('315 与 316 连续领取只保留最后一次关闭计划', async () => {
  quests = [task(101)];
  oneClick = true;
  respond = (cmd) =>
    cmd === 315
      ? taskAck(['101'], { box1: 1, box2: 1, box3: 1, box4: 1 })
      : {
          ok: true,
          code: 0,
          data: {
            rewardInfos: [1, 2, 3, 4].map((boxId) => ({ boxId, boxStatus: 2 })),
          },
        };
  await bounty.cycleRun();
  assert.equal(timers.size, 1, '连续成功必须 debounce 成一个关闭计划');
  advanceTimers(1200);
  assert.equal(nativeDismissCalls, 1);
});

test('连续 304 成功后只关闭最后一张奖励弹窗', async () => {
  boxes = [1, 1, 0, 0];
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.equal(timers.size, 1);
  advanceTimers(1200);
  assert.equal(nativeDismissCalls, 1);
});

test('领取被服务器拒绝时不安排关闭奖励弹窗', async () => {
  quests = [task(101)];
  respond = () => ({ ok: false, code: 2001, reason: 'not ready' });
  await bounty.cycleRun();
  assert.equal(timers.size, 0);
  advanceTimers(1200);
  assert.equal(nativeDismissCalls, 0);
});

test('奖励面板已被手动关闭时静默跳过，不重复关闭', async () => {
  quests = [task(101)];
  nativeDismissResult = { ok: false, err: 'not_open', name: 'rewardOutPanel' };
  await bounty.cycleRun();
  advanceTimers(1200);
  assert.equal(nativeDismissCalls, 1);
  assert.equal(timers.size, 0);
});

test('pause 清理关闭计划，旧回调不会误关恢复后的新奖励弹窗', async () => {
  quests = [task(101)];
  await bounty.cycleRun();
  const stale = [...timers.values()][0].fn;
  assert.equal(timers.size, 1);
  bounty.pauseForTest();
  assert.equal(timers.size, 0);

  bounty.resetForTest();
  quests = [task(102)];
  await bounty.cycleRun();
  assert.equal(timers.size, 1);
  stale();
  assert.equal(nativeDismissCalls, 0, '旧代次回调必须失效');
  advanceTimers(1200);
  assert.equal(nativeDismissCalls, 1);
});

test('315 应答暴露新可领宝箱时，同一轮继续按 316 一键领取', async () => {
  quests = [task(101)];
  oneClick = true;
  respond = (cmd) =>
    cmd === 315
      ? taskAck(['101'], { box1: 1 })
      : {
          ok: true,
          code: 0,
          data: { rewardInfos: [{ boxId: 1, boxStatus: 2 }], rewardResult: {} },
        };
  await bounty.cycleRun();
  assert.deepEqual(
    sent.map((item) => [item.cmd, item.data, item.protocol]),
    [
      [315, {}, 'send'],
      [316, {}, 'sendPBV2'],
    ],
  );
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.equal(nativeRefreshes, 1, '316 成功后必须补发任务面板 MVC 刷新');
  assert.deepEqual(nativeCalls, [['tasks'], ['box', 1, true]]);
  assert.equal(nativeOpts[1].nativeTarget, nativeTarget);
  assert.equal(nativeOpts[1].nativeCallback, nativeCallback);
});

test('dailytask_one_click 未开启时逐箱走 304/{boxId}，成功后不重复', async () => {
  boxes = [1, 0, 1, 0];
  await bounty.cycleRun();
  assert.deepEqual(sent, [
    { cmd: 304, data: { boxId: 1 }, protocol: 'send' },
    { cmd: 304, data: { boxId: 3 }, protocol: 'send' },
  ]);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
});

test('304 应答仍为可领态时不伪标已领，下一轮继续重试', async () => {
  boxes = [1, 0, 0, 0];
  respond = () => ({ ok: true, code: 0, data: JSON.stringify({ boxId: 1, status: 1 }) });
  assert.equal(await bounty.cycleRun(), 30 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((item) => item.cmd === 304 && item.data.boxId === 1));
});

test('304 应答缺少 status 时不伪标已领，下一轮继续重试', async () => {
  boxes = [1, 0, 0, 0];
  respond = () => ({ ok: true, code: 0, data: JSON.stringify({ boxId: 1 }) });
  assert.equal(await bounty.cycleRun(), 30 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((item) => item.cmd === 304 && item.data.boxId === 1));
});

test('315 部分删除应答只标记实际返回的任务，剩余任务下一拍继续领取', async () => {
  quests = [task(101), task(102)];
  respond = (cmd) =>
    cmd === 315 ? taskAck(['101']) : taskAck(quests.filter((q) => q.state === 1).map((q) => q.id));
  await bounty.cycleRun();
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((item) => item.cmd === 315));
});

test('315 成功但删除列表为空时不伪标已领，下一轮继续重试', async () => {
  quests = [task(101)];
  respond = () => taskAck([]);
  assert.equal(await bounty.cycleRun(), 30 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((item) => item.cmd === 315));
});

test('315 应答缺少删除列表时不伪标已领，下一轮继续重试', async () => {
  quests = [task(101)];
  respond = () => ({ ok: true, code: 0, data: JSON.stringify({}) });
  assert.equal(await bounty.cycleRun(), 30 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((item) => item.cmd === 315));
});

test('315 应答中的 newly-ready 任务会在快速复扫时继续领取', async () => {
  quests = [task(101)];
  let round = 0;
  respond = (cmd) => {
    if (cmd !== 315) return { ok: true, code: 0, data: {} };
    round++;
    return round === 1
      ? taskAck(['101'], { newDailyQuests: [{ id: 103, progress: 1, status: 1 }] })
      : taskAck(['103']);
  };
  assert.equal(await bounty.cycleRun(), 1000);
  assert.equal(await bounty.cycleRun(), 1000);
  assert.equal(sent.length, 2);
});

test('315 CODE_NOT_SENT 短重试且不标记已领', async () => {
  quests = [task(101)];
  respond = () => ({ ok: false, code: CODE_NOT_SENT });
  assert.equal(await bounty.cycleRun(), 20 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
});

test('316 CODE_NOT_SENT 短重试且不标记宝箱', async () => {
  boxes = [1, 0, 0, 0];
  oneClick = true;
  respond = () => ({ ok: false, code: CODE_NOT_SENT });
  assert.equal(await bounty.cycleRun(), 20 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
});

test('任务真正业务拒绝按 info 语义退避，不伪标已领', async () => {
  quests = [task(101)];
  respond = () => ({ ok: false, code: 2001, reason: 'not ready' });
  assert.equal(await bounty.cycleRun(), 15 * 60 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
});

test('单箱业务拒绝不阻断其余宝箱领取', async () => {
  boxes = [1, 1, 0, 0];
  respond = (cmd, data) =>
    data.boxId === 1
      ? { ok: false, code: 2001, reason: 'not ready' }
      : { ok: true, code: 0, data: JSON.stringify({ boxId: 2, status: 2 }) };
  assert.equal(await bounty.cycleRun(), 1000);
  assert.deepEqual(
    sent.map((item) => item.data.boxId),
    [1, 2],
  );
});

test('315 成功但应答畸形时按发包快照抑制重复直发', async () => {
  quests = [task(101)];
  respond = () => ({ ok: true, code: 0, data: 'not-json' });
  await bounty.cycleRun();
  await bounty.cycleRun();
  assert.equal(sent.length, 1);
});

test('316 成功但缺少 rewardInfos 时按发包快照抑制重复直发', async () => {
  boxes = [1, 0, 0, 0];
  oneClick = true;
  respond = () => ({ ok: true, code: 0, data: {} });
  await bounty.cycleRun();
  await bounty.cycleRun();
  assert.equal(sent.length, 1);
});

test('316 成功但 rewardInfos 为空时不伪标已领，下一轮继续重试', async () => {
  boxes = [1, 0, 0, 0];
  oneClick = true;
  respond = () => ({ ok: true, code: 0, data: { rewardInfos: [] } });
  assert.equal(await bounty.cycleRun(), 30 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((item) => item.cmd === 316));
});

test('316 应答仍为可领态时不伪标已领，下一轮继续重试', async () => {
  boxes = [1, 0, 0, 0];
  oneClick = true;
  respond = () => ({
    ok: true,
    code: 0,
    data: { rewardInfos: [{ boxId: 1, boxStatus: 1 }] },
  });
  assert.equal(await bounty.cycleRun(), 30 * 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
  assert.ok(sent.every((item) => item.cmd === 316));
});

test('315 在飞时暂停仍保存成功回执，但不继续领取应答暴露的宝箱', async () => {
  quests = [task(101)];
  oneClick = true;
  respond = (cmd) => {
    if (cmd === 315) {
      alive = false;
      return taskAck(['101'], { box1: 1 });
    }
    return { ok: true, code: 0, data: { rewardInfos: [{ boxId: 1, boxStatus: 2 }] } };
  };
  assert.equal(await bounty.cycleRun(), 0);
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [315],
  );
  alive = true;
  await bounty.cycleRun();
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [315, 316],
  );
});

test('315 在飞时关闭再开启，旧轮回执不继续发宝箱请求', async () => {
  quests = [task(101)];
  oneClick = true;
  const stale = roundController;
  respond = (cmd) => {
    if (cmd === 315) {
      alive = false;
      stale.abort();
      alive = true;
      roundController = new AbortController();
      return taskAck(['101'], { box1: 1 });
    }
    return { ok: true, code: 0, data: { rewardInfos: [{ boxId: 1, boxStatus: 2 }] } };
  };
  assert.equal(await bounty.cycleRun(), 0);
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [315],
  );
});

test('315 回执跨午夜时丢弃旧日结果，次日重新扫描', async () => {
  quests = [task(101)];
  const roundReset = nextReset();
  respond = (cmd) => {
    if (cmd === 315) now = roundReset + 120;
    return taskAck(['101']);
  };
  assert.equal(await bounty.cycleRun(), 1000);
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
});

test('服务器日界变化后清空会话防重领集合', async () => {
  quests = [task(101)];
  await bounty.cycleRun();
  now = nextReset() + 120;
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
});

test('账号切换后清空会话防重领集合，避免跨 UID 漏领', async () => {
  quests = [task(101)];
  await bounty.cycleRun();
  uid = 'uid-b';
  await bounty.cycleRun();
  assert.equal(sent.length, 2);
});

test('315 应答把宝箱推进为已领态时，本地旧的可领态不会触发 304', async () => {
  quests = [task(101)];
  boxes = [1, 0, 0, 0];
  await bounty.cycleRun();
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [315],
  );
});

test('315 应答暴露本地数组之外的宝箱时仍按 boxId 领取', async () => {
  quests = [task(101)];
  boxes = [0, 0];
  respond = (cmd) =>
    cmd === 315
      ? taskAck(['101'], { box3: 1 })
      : { ok: true, code: 0, data: JSON.stringify({ boxId: 3, status: 2 }) };
  await bounty.cycleRun();
  assert.deepEqual(
    sent.map((item) => [item.cmd, item.data]),
    [
      [315, {}],
      [304, { boxId: 3 }],
    ],
  );
});
