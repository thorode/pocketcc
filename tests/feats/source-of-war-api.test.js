import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

let claimed;
let updateCalls;
let refreshCalls;
let emitCalls;
let wireSends;
let rewardOpens;
let manager;
let currentUserData;
let updateThrows;

const activityInfo = { name: 'ActivityPanel' };
const rewardInfo = { name: 'CommonRewardPanel' };

class NativeSourceOfWar {
  onClickBox(event, rawTier) {
    const tier = Number(rawTier);
    const u = modules.DataCenter.DATA.UserData;
    if (u.worldBossV2ClaimedAttackCountRewardIds.includes(tier)) return;
    modules.NetMgr.NET.sendPBV2(9952, { attackCount: tier }, this, function (ack) {
      if (!ack.pbAckV2.header || ack.pbAckV2.header.s !== 0 || !ack.pbAckV2.data) return;
      const data = ack.pbAckV2.data;
      u.updateWorldBossV2ClaimedAttackCountRewardIds([data.attackCount]);
      manager.OpenUI(rewardInfo, { serverReward: data.reward });
      if (typeof this.setupBoxDisplay === 'function') this.setupBoxDisplay();
      modules.EventTool.emit('ACTIVITY_ICON_UPDATE');
    });
  }
}

const modules = {
  DataCenter: { DATA: { UserData: null } },
  UIDataInfo: {
    UIDataInfo: {
      ActivityPanel: activityInfo,
      CommonRewardPanel: rewardInfo,
    },
  },
  UIManager: {
    default: {
      Instance: () => manager,
    },
  },
  EventId: {
    EventId: {
      ACTIVITY_ICON_UPDATE: 'ACTIVITY_ICON_UPDATE',
    },
  },
  EventTool: {
    emit(name) {
      emitCalls.push(name);
    },
  },
  PrefabActivitySourceOfWar: { default: NativeSourceOfWar },
  NetMgr: {
    NET: {
      sendPBV2() {
        wireSends++;
        return true;
      },
    },
  },
};
globalThis.__require = (name) => modules[name] || null;

const { sowReward } = await import('../../extension/src/feats/player/source-of-war/api.js');
const { CAPS } = await import('../../extension/src/core/acl-engine.js');

function makeUserData() {
  return {
    attackBossCnt: 5,
    get worldBossV2ClaimedAttackCountRewardIds() {
      return claimed;
    },
    updateWorldBossV2ClaimedAttackCountRewardIds(ids) {
      updateCalls.push(ids.slice());
      if (updateThrows) throw new Error('native update failed');
      for (const id of ids) {
        if (!claimed.includes(id)) claimed.push(id);
      }
    },
  };
}

function makePanel(active = true) {
  const component = {
    boxContainer: {},
    progressLabelContainer: {},
    onClickBox: NativeSourceOfWar.prototype.onClickBox,
    setupBoxDisplay() {
      refreshCalls++;
    },
  };
  const child = { activeInHierarchy: active, _components: [component], children: [] };
  const root = { activeInHierarchy: true, _components: [], children: [child] };
  manager = {
    CurrentUIDataInfo: null,
    DataPool: { ActivityPanel: root },
    OpenUI(info) {
      if (info === rewardInfo) rewardOpens++;
    },
    CloseUI() {},
  };
}

beforeEach(() => {
  // 先清空上一用例遗留的 pending，再重置观测计数。
  currentUserData = makeUserData();
  modules.DataCenter.DATA.UserData = currentUserData;
  makePanel();
  sowReward.flushClaimedTiers([]);

  claimed = [];
  updateCalls = [];
  refreshCalls = 0;
  emitCalls = [];
  wireSends = 0;
  rewardOpens = 0;
  updateThrows = false;
  currentUserData = makeUserData();
  modules.DataCenter.DATA.UserData = currentUserData;
  makePanel();
});

test('成功后由游戏原生回调追加档位、重画宝箱并通知活动红点', () => {
  const ret = sowReward.syncClaimedTier(1, { attackCount: 1, reward: { id: 1001 } });
  assert.deepEqual(ret, { ok: true, refreshed: 1, notified: true });
  assert.deepEqual(updateCalls, [[1]]);
  assert.deepEqual(claimed, [1]);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(emitCalls, ['ACTIVITY_ICON_UPDATE']);
  assert.equal(rewardOpens, 0, '自动领取不弹奖励窗');
  assert.equal(wireSends, 0, '捕获阶段不得真正发包');
});

test('多次领取由原生回调追加去重，不替换其它已领档位', () => {
  assert.equal(sowReward.syncClaimedTier(1, { attackCount: 1 }).ok, true);
  assert.equal(sowReward.syncClaimedTier(3, { attackCount: 3 }).ok, true);
  assert.equal(sowReward.syncClaimedTier(1, { attackCount: 1 }).ok, true);
  assert.deepEqual(updateCalls, [[1], [3]]);
  assert.deepEqual(claimed, [1, 3]);
  assert.equal(wireSends, 0);
});

test('畸形应答档位错配时只投影本次请求档位', () => {
  const ret = sowReward.syncClaimedTier(1, { attackCount: 99, reward: { id: 1001 } });
  assert.equal(ret.ok, true);
  assert.deepEqual(claimed, [1]);
  assert.deepEqual(updateCalls, [[1]]);
});

test('活动面板未打开时由原生回调更新 UserData 和红点', () => {
  manager = { DataPool: {}, CurrentUIDataInfo: null, OpenUI() {}, CloseUI() {} };
  const ret = sowReward.syncClaimedTier(5, { attackCount: 5 });
  assert.deepEqual(ret, { ok: true, refreshed: 0, notified: true });
  assert.deepEqual(claimed, [5]);
  assert.equal(refreshCalls, 0);
  assert.deepEqual(emitCalls, ['ACTIVITY_ICON_UPDATE']);
});

test('隐藏活动节点不重画，但不阻断原生状态更新', () => {
  makePanel(false);
  const ret = sowReward.syncClaimedTier(3, { attackCount: 3 });
  assert.equal(ret.ok, true);
  assert.equal(ret.refreshed, 0);
  assert.deepEqual(claimed, [3]);
});

test('只识别 ActivityPanel 中具有完整宝箱特征的组件', () => {
  const decoy = {
    boxContainer: {},
    progressLabelContainer: {},
    onClickBox: NativeSourceOfWar.prototype.onClickBox,
    setupBoxDisplay() {
      refreshCalls += 100;
    },
  };
  manager.DataPool.OtherPanel = {
    activeInHierarchy: true,
    _components: [decoy],
    children: [],
  };
  const ret = sowReward.syncClaimedTier(1, { attackCount: 1 });
  assert.equal(ret.refreshed, 1);
  assert.equal(refreshCalls, 1);
});

test('原生更新方法缺失时 fail-closed 并入 pending，不伪造已领状态', () => {
  modules.DataCenter.DATA.UserData = { worldBossV2ClaimedAttackCountRewardIds: [] };
  const ret = sowReward.syncClaimedTier(1, { attackCount: 1 });
  assert.deepEqual(ret, { ok: false, queued: true, err: 'unavailable' });
  assert.equal(updateCalls.length, 0);
  assert.equal(refreshCalls, 0);
  assert.equal(emitCalls.length, 0);
  assert.equal(CAPS.sourceOfWarClaimState(), false);
  assert.equal(sowReward.hasPendingClaims(), true);
});

test('原生回调可用后补放 pending，且不重复发包', () => {
  modules.DataCenter.DATA.UserData = { worldBossV2ClaimedAttackCountRewardIds: [] };
  assert.equal(sowReward.syncClaimedTier(3, { attackCount: 3 }).queued, true);
  modules.DataCenter.DATA.UserData = currentUserData;

  assert.equal(sowReward.flushClaimedTiers([3]), 1);
  assert.deepEqual(claimed, [3]);
  assert.deepEqual(updateCalls, [[3]]);
  assert.equal(sowReward.hasPendingClaims(), false);
  assert.equal(wireSends, 0);
});

test('跨日 pending 自动作废，不把旧日档位写进今日 UserData', () => {
  const originalNow = Date.now;
  let now = new Date(2026, 10, 28, 12).getTime();
  Date.now = () => now;
  try {
    modules.DataCenter.DATA.UserData = { worldBossV2ClaimedAttackCountRewardIds: [] };
    assert.equal(sowReward.syncClaimedTier(1, { attackCount: 1 }).queued, true);
    now += 48 * 60 * 60 * 1000;
    modules.DataCenter.DATA.UserData = currentUserData;

    assert.equal(sowReward.flushClaimedTiers([1]), 0);
    assert.deepEqual(claimed, []);
    assert.equal(updateCalls.length, 0);
    assert.equal(sowReward.hasPendingClaims(), false);
  } finally {
    Date.now = originalNow;
  }
});

test('原生更新抛错时隔离异常并返回失败', () => {
  const originalOpen = manager.OpenUI;
  updateThrows = true;
  const ret = sowReward.syncClaimedTier(1, { attackCount: 1 });
  assert.deepEqual(ret, { ok: false, err: 'failed' });
  assert.deepEqual(claimed, []);
  assert.equal(refreshCalls, 0);
  assert.equal(emitCalls.length, 0);
  assert.equal(manager.OpenUI, originalOpen, '异常路径也必须还原 OpenUI');
});

test('非法档位不调用游戏原生链路', () => {
  assert.deepEqual(sowReward.syncClaimedTier(0), { ok: false, err: 'invalid-tier' });
  assert.deepEqual(sowReward.syncClaimedTier(1.5), { ok: false, err: 'invalid-tier' });
  assert.deepEqual(sowReward.syncClaimedTier(NaN), { ok: false, err: 'invalid-tier' });
  assert.equal(updateCalls.length, 0);
  assert.equal(wireSends, 0);
});

test('能力键随 ACL 自注册并反映原生回放能力可用性', () => {
  assert.equal(CAPS.sourceOfWarClaimState(), true);
  modules.DataCenter.DATA.UserData = null;
  assert.equal(CAPS.sourceOfWarClaimState(), false);
  modules.DataCenter.DATA.UserData = currentUserData;
});
