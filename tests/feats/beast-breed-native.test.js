// 异能兽培育领取原生应答桥回归：1584/1599 重放游戏回调，刷新列表且不弹奖励面板。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const state = {
  throwPet: false,
  omitPetCallback: false,
  throwHelp: false,
  omitHelpCallback: false,
};
const eventCalls = [];
const uiOpenCalls = [];
const rewardInfo = { name: 'EnigmaBeastRewardPanel' };
const helpRewardInfo = { name: 'EnigmaBeastBreedRewardPanel' };
const otherInfo = { name: 'OtherPanel' };
const controller = {
  breedData: { helpBornRewardCnt: 2 },
  requestBreedBorn(uid, done) {
    if (state.throwPet) throw new Error('pet drift');
    const callback = state.omitPetCallback
      ? null
      : function (ret) {
          if (ret.pbAckV2.header.s === 0 && ret.pbAckV2.data) {
            uiManager.OpenUI(rewardInfo, { data: ret.pbAckV2.data.beast });
            done(true);
          }
        };
    transport.sendPBV2(1584, { uid }, this, callback);
  },
};

function EnigmaBeastController() {}
EnigmaBeastController.getInstance = () => controller;

function EnigmaBeastBreedMainPop() {}
EnigmaBeastBreedMainPop.prototype.onHelpRewardClick = function () {
  if (state.throwHelp) throw new Error('help drift');
  if (!this._data || this._data.helpBornRewardCnt === 0) return;
  const callback = state.omitHelpCallback
    ? null
    : function (ret) {
        if (ret.pbAckV2.header.s === 0 && ret.pbAckV2.data) {
          controller.breedData.helpBornRewardCnt = 0;
          eventCalls.push('UPDATE_ENIGMA_BEAST_BREED_INFO');
          uiManager.OpenUI(helpRewardInfo, ret.pbAckV2.data);
        }
      };
  transport.sendPBV2(1599, {}, this, callback);
};
const originalHelp = EnigmaBeastBreedMainPop.prototype.onHelpRewardClick;
const originalPet = controller.requestBreedBorn;

const uiManager = {
  OpenUI(info, args) {
    uiOpenCalls.push({ info, args });
  },
};
const originalOpenUI = uiManager.OpenUI;

const modules = {
  EnigmaBeastController: { default: EnigmaBeastController },
  EnigmaBeastBreedMainPop: { default: EnigmaBeastBreedMainPop },
  NetMgr: { NET: null },
  NetReciver: { getInstance: () => ({ onMessage() {} }) },
  UIManager: { default: { Instance: () => uiManager } },
  UIDataInfo: {
    UIDataInfo: {
      EnigmaBeastRewardPanel: rewardInfo,
      EnigmaBeastBreedRewardPanel: helpRewardInfo,
      OtherPanel: otherInfo,
    },
  },
  EventId: {
    EventId: { UPDATE_ENIGMA_BEAST_BREED_LIST_UI: 'list-refresh' },
  },
  EventTool: {
    emit(name, force) {
      eventCalls.push(name + (force ? ':force' : ''));
    },
  },
  DataCenter: { DATA: { UserData: { StrUid: '10001' }, ServerTime: 100 } },
  TableManager: { TABLE: {} },
  TableName: { TableName: {} },
};
globalThis.__require = (name) => modules[name] || null;

const { netApi } = await import('../../extension/src/core/net.js');
const { reprobe } = await import('../../extension/src/core/acl-engine.js');
const { beastBreedNative } = await import('../../extension/src/feats/player/beast-breed/api.js');

let transport;
let sent;
let pending;

beforeEach(() => {
  state.throwPet = false;
  state.omitPetCallback = false;
  state.throwHelp = false;
  state.omitHelpCallback = false;
  controller.breedData = { helpBornRewardCnt: 2 };
  EnigmaBeastBreedMainPop.prototype.onHelpRewardClick = originalHelp;
  controller.requestBreedBorn = originalPet;
  uiManager.OpenUI = originalOpenUI;
  eventCalls.length = 0;
  uiOpenCalls.length = 0;
  sent = [];
  pending = null;
  transport = {
    _heartbeatCode: 0,
    checkRequestIdNoRes: () => false,
    sendPBV2(cmd, data, target, callback) {
      sent.push({ cmd, data, target, callback });
      pending = callback;
      return true;
    },
  };
  modules.NetMgr.NET = transport;
  reprobe('NetMgr.NET');
  reprobe('EnigmaBeastController.getInstance');
  reprobe('EnigmaBeastBreedMainPop.prototype.onHelpRewardClick');
  reprobe('UIManager.default');
  reprobe('UIDataInfo.UIDataInfo');
  assert.equal(netApi.install(), true);
});

afterEach(() => netApi.uninstall());

test('准备 1584 零发包，保留字符串 UID 与原生回调并恢复发送入口', () => {
  const original = transport.sendPBV2;
  const native = beastBreedNative.preparePetClaim('9007199254740993');
  assert.ok(native);
  assert.equal(native.cmd, 1584);
  assert.deepEqual(native.data, { uid: '9007199254740993' });
  assert.equal(native.target, controller);
  assert.equal(transport.sendPBV2, original);
  assert.equal(sent.length, 0);
});

test('1584 应答重放：不弹宠物奖励窗，并补发培育列表刷新事件', async () => {
  const native = beastBreedNative.preparePetClaim('10001');
  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  pending({
    pbAckV2: {
      header: { s: 0 },
      data: { beast: { cfgId: 1, id: { _low: 2, _high: 0 } } },
    },
  });
  assert.equal((await promise).ok, true);
  assert.deepEqual(uiOpenCalls, []);
  assert.deepEqual(eventCalls, ['list-refresh:force']);
});

test('准备 1599 零发包；应答归零帮助箱、刷新事件且不弹箱子奖励窗', async () => {
  const original = transport.sendPBV2;
  const native = beastBreedNative.prepareHelpClaim();
  assert.ok(native);
  assert.equal(native.cmd, 1599);
  assert.deepEqual(native.data, {});
  assert.equal(transport.sendPBV2, original);
  assert.equal(sent.length, 0);
  const promise = netApi.sendGuarded(native.cmd, native.data, {
    protocol: native.protocol,
    nativeTarget: native.target,
    nativeCallback: native.callback,
  });
  pending({ pbAckV2: { header: { s: 0 }, data: { reward: { items: [] } } } });
  assert.equal((await promise).ok, true);
  assert.equal(controller.breedData.helpBornRewardCnt, 0);
  assert.deepEqual(uiOpenCalls, []);
  assert.deepEqual(eventCalls, ['UPDATE_ENIGMA_BEAST_BREED_INFO', 'list-refresh:force']);
});

test('1584 回调缺失时捕获失败并原样透传游戏请求', () => {
  state.omitPetCallback = true;
  assert.equal(beastBreedNative.preparePetClaim('10001'), null);
  assert.deepEqual(
    sent.map((x) => x.cmd),
    [1584],
  );
});

test('1599 原生方法抛错时恢复发送入口', () => {
  state.throwHelp = true;
  const original = transport.sendPBV2;
  assert.equal(beastBreedNative.prepareHelpClaim(), null);
  assert.equal(transport.sendPBV2, original);
  assert.equal(sent.length, 0);
});

test('原生 callback 抛错时 OpenUI 屏蔽入口仍还原', async () => {
  const interceptedOpenUI = function (info) {
    uiOpenCalls.push({ info });
    if (info === otherInfo) throw new Error('UI drift');
  };
  uiManager.OpenUI = interceptedOpenUI;
  controller.requestBreedBorn = function (uid, done) {
    transport.sendPBV2(1584, { uid }, this, function (_ret) {
      uiManager.OpenUI(rewardInfo, {});
      uiManager.OpenUI(otherInfo, {});
      done(true);
    });
  };
  try {
    const native = beastBreedNative.preparePetClaim('10001');
    const promise = netApi.sendGuarded(native.cmd, native.data, {
      protocol: native.protocol,
      nativeTarget: native.target,
      nativeCallback: native.callback,
    });
    pending({ pbAckV2: { header: { s: 0 }, data: { beast: {} } } });
    assert.equal((await promise).ok, true);
    assert.equal(uiManager.OpenUI, interceptedOpenUI);
    assert.deepEqual(
      uiOpenCalls.map((x) => x.info),
      [otherInfo],
    );
    assert.deepEqual(eventCalls, [], '回调异常不得伪报列表已刷新');
  } finally {
    controller.requestBreedBorn = originalPet;
  }
});

test('领取路径传递原生 target/callback，并在成功后立即重读', () => {
  const source = readFileSync(
    new URL('../../extension/src/feats/player/beast-breed/index.js', import.meta.url),
    'utf8',
  );
  assert.match(source, /preparePetClaim\(uid\)/);
  assert.match(source, /prepareHelpClaim\(\)/);
  assert.match(source, /nativeTarget = native\.target/);
  assert.match(source, /nativeCallback = native\.callback/);
  assert.match(source, /claim\.claimed > 0/);
});
