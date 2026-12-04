// 军火库材料收割原生应答桥回归：1645 必须重放游戏回调，刷新队列镜像与红点事件。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const state = {
  material: { st: 100, wait: [1, 2, 3, 4, 5] },
  throwOnHarvest: false,
  omitCallback: false,
};
const eventCalls = [];
const uiOpenCalls = [];
const rewardInfo = { name: 'CommonRewardPanel' };
const otherInfo = { name: 'OtherPanel' };
const userData = {
  updateArmyEquipSystemMeterial(value) {
    state.material.st = value.st;
    state.material.wait = value.wait.slice();
    eventCalls.push('ArmyEquipNewMaterialUpdata');
    eventCalls.push('ArmyEquipRedPointUpdate');
  },
};
const uiManager = {
  OpenUI(info, args) {
    uiOpenCalls.push({ info, args });
  },
};

let transport;
let sent;
let pending;

function ArmyEquipNewController() {}
ArmyEquipNewController.prototype.harvestItem = function () {
  if (state.throwOnHarvest) throw new Error('native drift');
  if (this.isHarvest) return;
  this.isHarvest = true;
  const callback = state.omitCallback
    ? null
    : function (ret) {
        const data = JSON.parse(ret.d);
        if (data.reward) {
          uiManager.OpenUI(rewardInfo, { serverReward: data.reward });
          userData.updateArmyEquipSystemMeterial(data);
        }
      };
  transport.send(1645, {}, this, callback);
};

const originalHarvest = ArmyEquipNewController.prototype.harvestItem;

const modules = {
  ArmyEquipNewController: { default: ArmyEquipNewController },
  NetMgr: { NET: null },
  NetReciver: { getInstance: () => ({ onMessage() {} }) },
  UIManager: { default: { Instance: () => uiManager } },
  UIDataInfo: { UIDataInfo: { CommonRewardPanel: rewardInfo, OtherPanel: otherInfo } },
  TableManager: { TABLE: {} },
  TableName: { TableName: { ITEM: 'item' } },
  DataCenter: { DATA: { UserData: userData, ServerTime: 100 } },
  GameTools: { default: { getDataConfigData: (key) => (key === 920001 ? 10 : 0) } },
};
globalThis.__require = (name) => modules[name] || null;

const { netApi } = await import('../../extension/src/core/net.js');
const { reprobe } = await import('../../extension/src/core/acl-engine.js');
const { armoryNative } = await import('../../extension/src/feats/player/armory-material/api.js');

beforeEach(() => {
  state.material = { st: 100, wait: [1, 2, 3, 4, 5] };
  state.throwOnHarvest = false;
  state.omitCallback = false;
  ArmyEquipNewController.prototype.harvestItem = originalHarvest;
  eventCalls.length = 0;
  uiOpenCalls.length = 0;
  sent = [];
  pending = null;
  transport = {
    _heartbeatCode: 0,
    checkRequestIdNoRes: () => false,
    send(cmd, data, target, callback) {
      sent.push({ cmd, data, target, callback });
      pending = callback;
      return true;
    },
    sendPBV2() {
      throw new Error('armory harvest must use V1 send');
    },
  };
  modules.NetMgr.NET = transport;
  reprobe('NetMgr.NET');
  reprobe('ArmyEquipNewController.prototype.harvestItem');
  reprobe('UIManager.default');
  reprobe('UIDataInfo.UIDataInfo');
  assert.equal(netApi.install(), true);
});

afterEach(() => netApi.uninstall());

test('准备 1645 零发包，保留原生 target/callback 并恢复发送入口', () => {
  const originalSend = transport.send;
  const native = armoryNative.prepareHarvest();
  assert.ok(native);
  assert.equal(native.cmd, 1645);
  assert.deepEqual(native.data, {});
  assert.equal(native.protocol, 'send');
  assert.ok(native.target instanceof ArmyEquipNewController);
  assert.equal(native.target.isHarvest, true);
  assert.equal(typeof native.callback, 'function');
  assert.equal(transport.send, originalSend);
  assert.equal(sent.length, 0);
});

test('应答重放原生回调：更新队列镜像与红点事件，但不弹奖励窗', async () => {
  const native = armoryNative.prepareHarvest();
  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].target, native.target);
  pending({
    s: 0,
    d: JSON.stringify({
      reward: { resource: { item: { 10101: 120 } } },
      st: 200,
      wait: [2, 3, 4, 5],
    }),
  });
  assert.equal((await promise).ok, true);
  assert.deepEqual(state.material, { st: 200, wait: [2, 3, 4, 5] });
  assert.deepEqual(eventCalls, ['ArmyEquipNewMaterialUpdata', 'ArmyEquipRedPointUpdate']);
  assert.deepEqual(uiOpenCalls, [], '自动收割不得弹出奖励面板');
});

test('无 reward 的权威读不改队列镜像，也不弹窗', async () => {
  const native = armoryNative.prepareHarvest();
  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  pending({ s: 0, d: JSON.stringify({ st: 100, wait: [1, 2, 3, 4, 5] }) });
  assert.equal((await promise).ok, true);
  assert.deepEqual(state.material, { st: 100, wait: [1, 2, 3, 4, 5] });
  assert.deepEqual(eventCalls, []);
  assert.deepEqual(uiOpenCalls, []);
});

test('原生方法抛错时捕获失败且发送入口必还原', () => {
  state.throwOnHarvest = true;
  const originalSend = transport.send;
  const originalSendPBV2 = transport.sendPBV2;
  assert.equal(armoryNative.prepareHarvest(), null);
  assert.equal(transport.send, originalSend);
  assert.equal(transport.sendPBV2, originalSendPBV2);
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
    assert.equal(armoryNative.prepareHarvest(), null);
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

test('回调缺失（形态漂移）时透传，不吞掉游戏原生收割', () => {
  state.omitCallback = true;
  assert.equal(armoryNative.prepareHarvest(), null);
  assert.deepEqual(
    sent.map((item) => item.cmd),
    [1645],
  );
});

test('改版后 1645 走 PBV2 时同样可捕获', () => {
  const pbv2 = [];
  transport.sendPBV2 = function (cmd, data, target, callback) {
    pbv2.push({ cmd, data, target, callback });
    return true;
  };
  ArmyEquipNewController.prototype.harvestItem = function () {
    this.isHarvest = true;
    transport.sendPBV2(1645, {}, this, function () {});
  };
  try {
    const native = armoryNative.prepareHarvest();
    assert.ok(native);
    assert.equal(native.protocol, 'sendPBV2');
    assert.deepEqual(pbv2, [], '捕获阶段不得真正发出 PBV2 请求');
  } finally {
    ArmyEquipNewController.prototype.harvestItem = originalHarvest;
  }
});

test('回调抛错时奖励弹窗屏蔽窗口仍被还原', async () => {
  const originalOpenUI = uiManager.OpenUI;
  const interceptedOpenUI = function (info) {
    uiOpenCalls.push({ info });
    if (info === otherInfo) throw new Error('UI drift');
  };
  uiManager.OpenUI = interceptedOpenUI;
  ArmyEquipNewController.prototype.harvestItem = function () {
    transport.send(1645, {}, this, function (ret) {
      const data = JSON.parse(ret.d);
      uiManager.OpenUI(rewardInfo, { serverReward: data.reward });
      uiManager.OpenUI(otherInfo, {});
      userData.updateArmyEquipSystemMeterial(data);
    });
  };
  try {
    const native = armoryNative.prepareHarvest();
    const promise = netApi.sendGuarded(native.cmd, native.data, {
      protocol: native.protocol,
      nativeTarget: native.target,
      nativeCallback: native.callback,
    });
    pending({ s: 0, d: JSON.stringify({ reward: {}, st: 200, wait: [] }) });
    assert.equal((await promise).ok, true, '原生回调异常由 net 记录，不应丢掉服务器应答');
    assert.equal(uiManager.OpenUI, interceptedOpenUI, 'OpenUI 屏蔽桩必须还原');
    assert.deepEqual(
      uiOpenCalls.map((item) => item.info),
      [otherInfo],
      '奖励面板被屏蔽，其它 UI 调用仍透传',
    );
    assert.deepEqual(eventCalls, [], 'UI 漂移中断了原生回调，游戏镜像未被伪写');
  } finally {
    uiManager.OpenUI = originalOpenUI;
    ArmyEquipNewController.prototype.harvestItem = originalHarvest;
  }
});

test('收割路径把原生 target/callback 交给 pocketcc.net，并保留直发兜底', () => {
  const source = readFileSync(
    new URL('../../extension/src/feats/player/armory-material/index.js', import.meta.url),
    'utf8',
  );
  assert.match(source, /nativeBridge\.prepareHarvest\(\)/);
  assert.match(source, /sendOpts\.nativeTarget = native\.target/);
  assert.match(source, /sendOpts\.nativeCallback = native\.callback/);
  assert.match(source, /native \? native\.data : \{\}/);
});
