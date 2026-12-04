// 悬赏原生应答桥回归：捕获游戏 target/callback，经 pocketcc.net 重放后必须同步 UserData/MVC。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const state = {
  tasks: [],
  boxes: [0, 0, 0, 0],
  finish: 7,
  oneClick: false,
};
const userData = {
  UID: 'uid-native',
  DailyQuests: [],
  dailyQuestBoxStateArray: [],
  getDailyQuestFinishCount: () => state.finish,
  FunctionOn: (key) => (key === 'dailytask_one_click' ? state.oneClick : false),
};
const mvcCalls = [];
const uiCloseCalls = [];
const rewardInfo = { name: 'rewardOutPanel' };
const uiManager = {
  CurrentUIDataInfo: null,
  DataPool: {},
  LoadingPanel: {},
  CloseUI(info) {
    uiCloseCalls.push(info.name);
    this.CurrentUIDataInfo = null;
    delete this.DataPool[info.name];
  },
};
let transport;
let sent;
let pending;
const receiver = { onMessage() {} };

function syncTasks(data) {
  const del = new Set((data.dailyQuestDelIds || []).map(String));
  state.tasks = state.tasks.filter((q) => !del.has(String(q.Id)));
  for (const q of data.newDailyQuests || []) {
    state.tasks.push({ Id: q.id, Num: q.progress, State: q.status });
  }
  for (let i = 1; i <= 4; i++) {
    if (data['box' + i] != null) state.boxes[i - 1] = Number(data['box' + i]);
  }
  if (data.dailyQuestFinishCount != null) state.finish = Number(data.dailyQuestFinishCount);
  mvcCalls.push('MVC_UPDATE_ALL_DAILY_QUEST');
  mvcCalls.push('MVC_DAILY_QUEST_MAINUI_UPDATE');
}

const controller = {
  requestGetDailyQuestRewardAll() {
    transport.send(315, {}, this, function (ret) {
      syncTasks(JSON.parse(ret.d));
    });
  },
  requestGetDailyQuestBoxRewawrd(boxId) {
    if (userData.dailyQuestBoxStateArray[boxId - 1] !== 1) return;
    if (state.oneClick) {
      transport.sendPBV2(316, {}, this, function (ret) {
        for (const info of ret.pbAckV2.data.rewardInfos) {
          state.boxes[Number(info.boxId) - 1] = Number(info.boxStatus);
        }
        // 与公开客户端一致：316 原生回调此处不发 MVC，留给适配器补刷新。
      });
    } else {
      transport.send(304, { boxId }, this, function (ret) {
        const data = JSON.parse(ret.d);
        state.boxes[Number(data.boxId) - 1] = Number(data.status);
        mvcCalls.push('MVC_DAILY_QUEST_BOX_UPDATE');
        mvcCalls.push('MVC_DAILY_QUEST_MAINUI_UPDATE');
      });
    }
  },
};

const modules = {
  DataCenter: { DATA: { UserData: userData, ServerTime: 1794585900 } },
  QuestController: { QuestController: { Instance: controller } },
  NetMgr: { NET: null },
  NetReciver: { getInstance: () => receiver },
  UIManager: { default: { Instance: () => uiManager } },
  UIDataInfo: { UIDataInfo: { CommonRewardPanel: rewardInfo } },
  MvcMsgs: {
    Names: {
      MVC_UPDATE_ALL_DAILY_QUEST: 'MVC_UPDATE_ALL_DAILY_QUEST',
      MVC_DAILY_QUEST_MAINUI_UPDATE: 'MVC_DAILY_QUEST_MAINUI_UPDATE',
    },
    send(name) {
      mvcCalls.push(name);
    },
  },
};
globalThis.__require = (name) => modules[name] || null;

const { netApi } = await import('../../extension/src/core/net.js');
const { reprobe } = await import('../../extension/src/core/acl-engine.js');
const { bountyNative } = await import('../../extension/src/feats/player/bounty-quest/api.js');

beforeEach(() => {
  state.tasks = [{ Id: '101', Num: 1, State: 1 }];
  state.boxes = [1, 0, 0, 0];
  state.finish = 7;
  state.oneClick = false;
  userData.DailyQuests = state.tasks;
  userData.dailyQuestBoxStateArray = state.boxes;
  mvcCalls.length = 0;
  uiCloseCalls.length = 0;
  uiManager.CurrentUIDataInfo = null;
  uiManager.DataPool = {};
  uiManager.LoadingPanel = {};
  sent = [];
  pending = null;
  transport = {
    _heartbeatCode: 0,
    checkRequestIdNoRes: () => false,
    send(cmd, data, target, cb) {
      sent.push({ protocol: 'send', cmd, data, target });
      pending = cb;
      return true;
    },
    sendPBV2(cmd, data, target, cb) {
      sent.push({ protocol: 'sendPBV2', cmd, data, target });
      pending = cb;
      return true;
    },
  };
  modules.NetMgr.NET = transport;
  reprobe('NetMgr.NET');
  receiver.onMessage = function () {};
  assert.equal(netApi.install(), true);
});

afterEach(() => {
  netApi.uninstall();
});

test('315：准备阶段零发包，重放原生回调后任务/完成数/宝箱与 MVC 同步', async () => {
  const originalSend = transport.send;
  const originalSendPBV2 = transport.sendPBV2;
  const native = bountyNative.prepareTasks();
  assert.ok(native);
  assert.equal(native.cmd, 315);
  assert.deepEqual(native.data, {});
  assert.equal(native.target, controller);
  assert.equal(transport.send, originalSend, '捕获结束必须还原发送入口');
  assert.equal(transport.sendPBV2, originalSendPBV2);
  assert.equal(sent.length, 0, '准备阶段不得真正发包');

  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].target, controller);
  pending({
    s: 0,
    d: JSON.stringify({
      dailyQuestDelIds: ['101'],
      newDailyQuests: [],
      dailyQuestFinishCount: 8,
      box1: 2,
      box2: 2,
      box3: 2,
      box4: 0,
    }),
  });
  const ret = await promise;
  assert.equal(ret.ok, true);
  assert.deepEqual(state.tasks, []);
  assert.equal(state.finish, 8);
  assert.deepEqual(state.boxes, [2, 2, 2, 0]);
  assert.deepEqual(mvcCalls, ['MVC_UPDATE_ALL_DAILY_QUEST', 'MVC_DAILY_QUEST_MAINUI_UPDATE']);
});

test('316：重放原生回调更新宝箱，并补发原生 MVC 全量刷新', async () => {
  state.oneClick = true;
  const native = bountyNative.prepareBox(1, true);
  assert.ok(native);
  assert.equal(native.protocol, 'sendPBV2');
  assert.equal(native.cmd, 316);
  assert.deepEqual(native.data, {});
  assert.equal(sent.length, 0);

  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  pending({
    pbAckV2: {
      header: { s: 0 },
      data: { rewardInfos: [{ boxId: 1, boxStatus: 2 }], rewardResult: {} },
    },
  });
  assert.equal((await promise).ok, true);
  assert.deepEqual(state.boxes, [2, 0, 0, 0]);
  assert.deepEqual(mvcCalls, [], '316 原生回调本身不发 MVC');
  assert.equal(bountyNative.refresh(), true);
  assert.deepEqual(mvcCalls, ['MVC_UPDATE_ALL_DAILY_QUEST', 'MVC_DAILY_QUEST_MAINUI_UPDATE']);
});

test('304：逐箱载荷与 this 绑定来自原生请求，回调推进对应宝箱', async () => {
  const native = bountyNative.prepareBox(1, false);
  assert.ok(native);
  assert.equal(native.protocol, 'send');
  assert.equal(native.cmd, 304);
  assert.deepEqual(native.data, { boxId: 1 });
  assert.equal(native.target, controller);

  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  pending({ s: 0, d: JSON.stringify({ boxId: 1, status: 2 }) });
  assert.equal((await promise).ok, true);
  assert.deepEqual(state.boxes, [2, 0, 0, 0]);
  assert.deepEqual(mvcCalls, ['MVC_DAILY_QUEST_BOX_UPDATE', 'MVC_DAILY_QUEST_MAINUI_UPDATE']);
});

test('原生方法判定宝箱不可领时捕获失败，绝不回退直发', () => {
  state.boxes[0] = 2;
  assert.equal(bountyNative.prepareBox(1, false), null);
  assert.equal(sent.length, 0);
});

test('奖励弹窗只关闭顶层 CommonRewardPanel', () => {
  uiManager.CurrentUIDataInfo = rewardInfo;
  uiManager.DataPool[rewardInfo.name] = {};
  assert.deepEqual(bountyNative.dismissReward(), {
    ok: true,
    name: 'rewardOutPanel',
  });
  assert.deepEqual(uiCloseCalls, ['rewardOutPanel']);
  assert.equal(uiManager.CurrentUIDataInfo, null);
});

test('玩家已切到其他面板时不关闭后台奖励弹窗', () => {
  uiManager.CurrentUIDataInfo = { name: 'OtherPanel' };
  uiManager.DataPool[rewardInfo.name] = {};
  assert.deepEqual(bountyNative.dismissReward(), {
    ok: false,
    err: 'not_top',
    name: 'rewardOutPanel',
  });
  assert.deepEqual(uiCloseCalls, []);
  assert.ok(uiManager.DataPool[rewardInfo.name]);
});

test('奖励弹窗已被手动关闭时不重复调用 CloseUI', () => {
  uiManager.CurrentUIDataInfo = rewardInfo;
  assert.deepEqual(bountyNative.dismissReward(), {
    ok: false,
    err: 'not_open',
    name: 'rewardOutPanel',
  });
  assert.deepEqual(uiCloseCalls, []);
});

test('非目标 cmd 透传给原生实现，原生方法抛错时捕获失败且发送入口必然还原', () => {
  const original = controller.requestGetDailyQuestRewardAll;
  const originalSend = transport.send;
  const originalSendPBV2 = transport.sendPBV2;
  controller.requestGetDailyQuestRewardAll = function () {
    transport.send(999, {}, this, function () {});
    throw new Error('native signature drift');
  };
  try {
    assert.equal(bountyNative.prepareTasks(), null);
    assert.equal(transport.send, originalSend);
    assert.equal(transport.sendPBV2, originalSendPBV2);
    assert.deepEqual(
      sent.map((item) => item.cmd),
      [999],
      '捕获窗口内非目标请求必须走原生入口，不能被静默吞掉',
    );
  } finally {
    controller.requestGetDailyQuestRewardAll = original;
  }
});

test('目标 cmd 重复发送时首条接管、其余透传', () => {
  const original = controller.requestGetDailyQuestRewardAll;
  controller.requestGetDailyQuestRewardAll = function () {
    transport.send(315, { round: 1 }, this, function () {});
    transport.send(315, { round: 2 }, this, function () {});
  };
  try {
    const native = bountyNative.prepareTasks();
    assert.ok(native);
    assert.deepEqual(native.data, { round: 1 });
    assert.deepEqual(
      sent.map((item) => item.data),
      [{ round: 2 }],
      '第二条目标请求应原样透传，避免游戏批量路径被吞',
    );
  } finally {
    controller.requestGetDailyQuestRewardAll = original;
  }
});

test('目标 cmd 回调缺失（形态漂移）时透传，不吞掉游戏原生领取', () => {
  const original = controller.requestGetDailyQuestRewardAll;
  controller.requestGetDailyQuestRewardAll = function () {
    transport.send(315, {}, this, null);
  };
  try {
    assert.equal(bountyNative.prepareTasks(), null);
    assert.deepEqual(
      sent.map((item) => item.cmd),
      [315],
      '无法接管的请求必须放行给游戏自己完成',
    );
  } finally {
    controller.requestGetDailyQuestRewardAll = original;
  }
});

test('打桩中途不可写时捕获失败，已装的发送入口仍被还原', () => {
  const originalSend = transport.send;
  const originalSendPBV2 = transport.sendPBV2;
  Object.defineProperty(transport, 'sendPBV2', {
    get: () => originalSendPBV2,
    configurable: true,
  });
  try {
    assert.equal(bountyNative.prepareTasks(), null);
  } finally {
    Object.defineProperty(transport, 'sendPBV2', {
      value: originalSendPBV2,
      writable: true,
      configurable: true,
    });
  }
  assert.equal(transport.send, originalSend, '半装状态不得残留 send 桩');
  assert.equal(transport.sendPBV2, originalSendPBV2);
  assert.equal(sent.length, 0);
});
