// 每日补给原生应答桥回归：825 必须重放游戏回调，同步 timeReward、红点事件并打开奖励面板。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const state = { timeReward: { times: 0, rewardTime: 100 }, unlocked: true, throwOnClaim: false };
const eventCalls = [];
const uiOpenCalls = [];
const uiCloseCalls = [];
const rewardInfo = { name: 'rewardOutPanel' };
const userData = {
  checkBuildingGroupExists: () => state.unlocked,
  updateTimeReward(value) {
    state.timeReward = { times: Number(value.times), rewardTime: Number(value.rewardTime) };
    eventCalls.push('UpdateTimeReward');
  },
};
const uiManager = {
  CurrentUIDataInfo: null,
  DataPool: {},
  LoadingPanel: {},
  OpenUI(info, args) {
    uiOpenCalls.push({ info, args });
    this.CurrentUIDataInfo = info;
    this.DataPool[info.name] = {};
  },
  CloseUI(info) {
    uiCloseCalls.push(info.name);
    this.CurrentUIDataInfo = null;
    delete this.DataPool[info.name];
  },
};

let transport;
let sent;
let pending;

function DailyGift() {}
DailyGift.prototype.onBtnGetFreeReward = function () {
  if (!userData.checkBuildingGroupExists(2000)) return;
  if (state.throwOnClaim) throw new Error('native drift');
  if (this._netMsgLock) return;
  this._netMsgLock = true;
  this.cpnScheduleOnce(this, function () {}, 5);
  transport.send(825, { isAll: this._giftAllBuyed ? 1 : 0 }, this, function (ret) {
    const data = JSON.parse(ret.d);
    if (data.reward != null) {
      uiManager.OpenUI(rewardInfo, { serverReward: data.reward, titleType: 3 });
    }
    if (data.timeReward != null) userData.updateTimeReward(data.timeReward);
    eventCalls.push('CHECK_SHOP_RED_DOT');
    eventCalls.push('FinancialCenterRedPointUpdate');
  });
};

const modules = {
  DataCenter: { DATA: { UserData: userData, ServerTime: 200 } },
  DailyGift: { default: DailyGift },
  NetMgr: { NET: null },
  NetReciver: { getInstance: () => ({ onMessage() {} }) },
  UIManager: { default: { Instance: () => uiManager } },
  UIDataInfo: { UIDataInfo: { CommonRewardPanel: rewardInfo } },
};
globalThis.__require = (name) => modules[name] || null;

const { netApi } = await import('../../extension/src/core/net.js');
const { reprobe } = await import('../../extension/src/core/acl-engine.js');
const { supplyNative } = await import('../../extension/src/feats/player/daily-supply/api.js');

beforeEach(() => {
  state.timeReward = { times: 0, rewardTime: 100 };
  state.unlocked = true;
  state.throwOnClaim = false;
  eventCalls.length = 0;
  uiOpenCalls.length = 0;
  uiCloseCalls.length = 0;
  uiManager.CurrentUIDataInfo = null;
  uiManager.DataPool = {};
  uiManager.LoadingPanel = {};
  sent = [];
  pending = null;
  transport = {
    _heartbeatCode: 0,
    checkRequestIdNoRes: () => false,
    send(cmd, data, target, callback) {
      sent.push({ cmd, data, target });
      pending = callback;
      return true;
    },
    sendPBV2() {
      throw new Error('daily supply must use V1 send');
    },
  };
  modules.NetMgr.NET = transport;
  reprobe('NetMgr.NET');
  assert.equal(netApi.install(), true);
});

afterEach(() => netApi.uninstall());

test('准备 825 零发包，保留原生 isAll 载荷与回调并恢复发送入口', () => {
  const originalSend = transport.send;
  const native = supplyNative.prepare();
  assert.ok(native);
  assert.equal(native.cmd, 825);
  assert.deepEqual(native.data, { isAll: 0 });
  assert.equal(native.protocol, 'send');
  assert.ok(native.target instanceof DailyGift);
  assert.equal(typeof native.callback, 'function');
  assert.equal(transport.send, originalSend);
  assert.equal(sent.length, 0);
});

test('应答重放原生回调：更新 timeReward、红点事件并打开奖励面板', async () => {
  const native = supplyNative.prepare();
  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  assert.equal(sent.length, 1);
  pending({
    s: 0,
    d: JSON.stringify({
      reward: { resource: { gold: 100 } },
      timeReward: { times: 1, rewardTime: 200 },
    }),
  });
  assert.equal((await promise).ok, true);
  assert.deepEqual(state.timeReward, { times: 1, rewardTime: 200 });
  assert.deepEqual(eventCalls, [
    'UpdateTimeReward',
    'CHECK_SHOP_RED_DOT',
    'FinancialCenterRedPointUpdate',
  ]);
  assert.equal(uiOpenCalls.length, 1);
  assert.equal(uiOpenCalls[0].info, rewardInfo);
  assert.deepEqual(uiOpenCalls[0].args, {
    serverReward: { resource: { gold: 100 } },
    titleType: 3,
  });
});

test('原生方法抛错时捕获失败且发送入口必还原', () => {
  state.throwOnClaim = true;
  const originalSend = transport.send;
  assert.equal(supplyNative.prepare(), null);
  assert.equal(transport.send, originalSend);
  assert.equal(sent.length, 0);
});

test('打桩中途不可写时捕获失败，已装的发送入口仍被还原', () => {
  const originalSend = transport.send;
  const originalSendPBV2 = transport.sendPBV2;
  Object.defineProperty(transport, 'sendPBV2', {
    get: () => originalSendPBV2,
    configurable: true,
  });
  try {
    assert.equal(supplyNative.prepare(), null);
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

test('捕获窗口内非目标 cmd 透传给原生实现', () => {
  const original = DailyGift.prototype.onBtnGetFreeReward;
  DailyGift.prototype.onBtnGetFreeReward = function () {
    transport.send(999, { ping: 1 }, this, function () {});
    transport.send(825, { isAll: 0 }, this, function () {});
  };
  try {
    const native = supplyNative.prepare();
    assert.ok(native);
    assert.equal(native.cmd, 825);
    assert.deepEqual(
      sent.map((item) => item.cmd),
      [999],
      '非目标请求必须走游戏原生入口，不能被静默吞掉',
    );
  } finally {
    DailyGift.prototype.onBtnGetFreeReward = original;
  }
});

test('825 重复发送时首条接管、其余透传', () => {
  const original = DailyGift.prototype.onBtnGetFreeReward;
  DailyGift.prototype.onBtnGetFreeReward = function () {
    transport.send(825, { isAll: 0 }, this, function () {});
    transport.send(825, { isAll: 1 }, this, function () {});
  };
  try {
    const native = supplyNative.prepare();
    assert.ok(native);
    assert.deepEqual(native.data, { isAll: 0 });
    assert.deepEqual(
      sent.map((item) => item.data),
      [{ isAll: 1 }],
      '重复的目标请求应原样透传',
    );
  } finally {
    DailyGift.prototype.onBtnGetFreeReward = original;
  }
});

test('825 回调缺失（形态漂移）时透传，不吞掉游戏原生领取', () => {
  const original = DailyGift.prototype.onBtnGetFreeReward;
  DailyGift.prototype.onBtnGetFreeReward = function () {
    transport.send(825, { isAll: 0 }, this, null);
  };
  try {
    assert.equal(supplyNative.prepare(), null);
    assert.deepEqual(
      sent.map((item) => item.cmd),
      [825],
      '无法接管的请求必须放行给游戏自己完成',
    );
  } finally {
    DailyGift.prototype.onBtnGetFreeReward = original;
  }
});

test('改版后 825 走 PBV2 时同样可捕获', () => {
  const original = DailyGift.prototype.onBtnGetFreeReward;
  const pbv2 = [];
  transport.sendPBV2 = function (cmd, data, _target, _callback) {
    pbv2.push({ cmd, data });
    return true;
  };
  DailyGift.prototype.onBtnGetFreeReward = function () {
    transport.sendPBV2(825, { isAll: 0 }, this, function () {});
  };
  try {
    const native = supplyNative.prepare();
    assert.ok(native);
    assert.equal(native.protocol, 'sendPBV2');
    assert.deepEqual(pbv2, [], '捕获阶段不得真正发出 PBV2 请求');
  } finally {
    DailyGift.prototype.onBtnGetFreeReward = original;
  }
});

test('奖励弹窗只关闭顶层 CommonRewardPanel', () => {
  uiManager.CurrentUIDataInfo = rewardInfo;
  uiManager.DataPool[rewardInfo.name] = {};
  assert.deepEqual(supplyNative.dismissReward(), { ok: true, name: rewardInfo.name });
  assert.deepEqual(uiCloseCalls, [rewardInfo.name]);
});

test('玩家切到其他面板时不关闭后台奖励弹窗', () => {
  uiManager.CurrentUIDataInfo = { name: 'OtherPanel' };
  uiManager.DataPool[rewardInfo.name] = {};
  assert.deepEqual(supplyNative.dismissReward(), {
    ok: false,
    err: 'not_top',
    name: rewardInfo.name,
  });
  assert.deepEqual(uiCloseCalls, []);
});

test('奖励弹窗已被手动关闭时不重复调用 CloseUI', () => {
  uiManager.CurrentUIDataInfo = rewardInfo;
  assert.deepEqual(supplyNative.dismissReward(), {
    ok: false,
    err: 'not_open',
    name: rewardInfo.name,
  });
  assert.deepEqual(uiCloseCalls, []);
});
