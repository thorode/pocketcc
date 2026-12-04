import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const modules = {
  TableUtils: {
    __esModule: true,
    default: {
      getDataConfigData(id) {
        return id === 82000001 ? '1|1001;3|1002;5|1003' : '';
      },
    },
  },
};
globalThis.__require = (name) => modules[name] || null;

const { RewardFlow } = await import('../../extension/src/feats/player/source-of-war/reward.js');
const { CMD_CLAIM_ATTACK_REWARD } =
  await import('../../extension/src/feats/player/source-of-war/constants.js');

let sends;
let synced;
let syncData;
let flushed;
let pendingProjection;
let userData;
let alive;
let respond;

function makeFlow() {
  sends = [];
  synced = [];
  syncData = [];
  flushed = [];
  pendingProjection = false;
  alive = true;
  userData = {
    attackBossCnt: 5,
    worldBossV2ClaimedAttackCountRewardIds: [],
  };
  respond = (cmd, body) => ({ ok: true, code: 0, data: { attackCount: body.attackCount } });
  const net = {
    isSending: () => false,
    async sendGuarded(cmd, body) {
      sends.push({ cmd, body });
      return respond(cmd, body);
    },
  };
  const flow = new RewardFlow({
    getNet: () => net,
    getData: () => ({ UserData: userData }),
    alive: () => alive,
    syncClaim(tier, data) {
      synced.push(tier);
      syncData.push(data);
      if (!userData.worldBossV2ClaimedAttackCountRewardIds.includes(tier)) {
        userData.worldBossV2ClaimedAttackCountRewardIds.push(tier);
      }
      return { ok: true, refreshed: 1, notified: true };
    },
    flushClaims(tiers) {
      flushed.push(tiers.slice());
      return 0;
    },
    hasPendingClaims: () => pendingProjection,
  });
  return flow;
}

beforeEach(() => {
  makeFlow();
});

test('9952 成功后同时更新游戏已领状态、扩展面板并收敛三档发包', async () => {
  const flow = makeFlow();
  await flow.claimAttackRewards();

  assert.deepEqual(
    sends.map((x) => x.body.attackCount),
    [1, 3, 5],
  );
  assert.ok(sends.every((x) => x.cmd === CMD_CLAIM_ATTACK_REWARD));
  assert.deepEqual(synced, [1, 3, 5]);
  assert.deepEqual(syncData, [{ attackCount: 1 }, { attackCount: 3 }, { attackCount: 5 }]);
  assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, [1, 3, 5]);
  assert.equal(flow.formatRewardToday(), '3 / 3');
  assert.deepEqual(flow.pendingTiers(), []);

  await flow.claimAttackRewards();
  assert.equal(sends.length, 3, '已领状态不再重复发送 9952');
});

test('待领判据使用 UserData 与本地镜像并集', async () => {
  const flow = makeFlow();
  userData.worldBossV2ClaimedAttackCountRewardIds = [1];
  flow.ensureClaimDay();
  flow.sowClaimedIds = [3];
  assert.deepEqual(flow.pendingTiers(), [5]);
});

test('code=3 已领拒绝也同步游戏宝箱状态并停止重发', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 1;
  respond = () => ({ ok: false, code: 3, data: null });

  await flow.claimAttackRewards();
  assert.deepEqual(synced, [1]);
  assert.deepEqual(syncData, [{ attackCount: 1 }]);
  assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, [1]);
  assert.equal(flow.formatRewardToday(), '1 / 3');
  assert.deepEqual(flow.pendingTiers(), []);

  await flow.claimAttackRewards();
  assert.equal(sends.length, 1);
});

test('其他业务拒绝不写游戏已领状态，当日拉黑不再续发', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 1;
  respond = () => ({ ok: false, code: 4, data: null });

  await flow.claimAttackRewards();
  assert.deepEqual(synced, []);
  assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, []);
  assert.deepEqual(flow.pendingTiers(), []);

  await flow.claimAttackRewards();
  assert.equal(sends.length, 1);
});

test('发送失败不写游戏状态，下一轮仍可重试', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 1;
  respond = () => ({ ok: false, code: -1, data: null });

  await flow.claimAttackRewards();
  assert.deepEqual(synced, []);
  assert.deepEqual(flow.pendingTiers(), [1]);

  respond = (cmd, body) => ({ ok: true, code: 0, data: { attackCount: body.attackCount } });
  await flow.claimAttackRewards();
  assert.equal(sends.length, 2);
  assert.deepEqual(synced, [1]);
});

test('原生状态投影失败时保留本地镜像兜底，不重复领取', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 1;
  flow.env.syncClaim = () => ({ ok: false, err: 'unavailable' });

  await flow.claimAttackRewards();
  assert.deepEqual(flow.sowClaimedIds, [1]);
  assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, []);
  assert.equal(flow.formatRewardToday(), '1 / 3');

  await flow.claimAttackRewards();
  assert.equal(sends.length, 1);
});

test('pause 后到达的成功应答不投影游戏状态', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 1;
  respond = () => {
    alive = false;
    return { ok: true, code: 0, data: { attackCount: 1 } };
  };

  await flow.claimAttackRewards();
  assert.deepEqual(synced, []);
  assert.deepEqual(flow.sowClaimedIds, []);
  assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, []);
});

test('跨日应答丢弃昨日档位，不污染今日 UserData 或镜像', async () => {
  const originalNow = Date.now;
  let now = new Date(2026, 10, 28, 12).getTime();
  Date.now = () => now;
  try {
    const flow = makeFlow();
    userData.attackBossCnt = 1;
    respond = () => {
      now += 48 * 60 * 60 * 1000;
      return { ok: true, code: 0, data: { attackCount: 1 } };
    };

    await flow.claimAttackRewards();
    assert.deepEqual(synced, []);
    assert.deepEqual(flow.sowClaimedIds, []);
    assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, []);
  } finally {
    Date.now = originalNow;
  }
});

test('成功应答档位缺失或错配时只标记本次请求档位', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 1;
  respond = () => ({ ok: true, code: 0, data: { attackCount: 99 } });

  await flow.claimAttackRewards();
  assert.deepEqual(synced, [1]);
  assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, [1]);
  assert.deepEqual(flow.sowClaimedIds, [1]);
});

test('每轮先补放晚到的原生投影，不重复发送 9952', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 5;
  userData.worldBossV2ClaimedAttackCountRewardIds = [1, 3, 5];
  flow.ensureClaimDay();
  flow.sowClaimedIds = [1];
  pendingProjection = true;

  await flow.claimAttackRewards();
  assert.deepEqual(flushed, [[1]]);
  assert.deepEqual(sends, []);
  assert.equal(flow.claimAllDone(), false, 'pending 未收敛时领奖轮询不能收摊');

  pendingProjection = false;
  assert.equal(flow.claimAllDone(), true);
});

test('原生投影入 pending 时仍保留镜像并继续等待补放', async () => {
  const flow = makeFlow();
  userData.attackBossCnt = 1;
  flow.env.syncClaim = () => ({ ok: false, queued: true, err: 'unavailable' });
  pendingProjection = true;

  await flow.claimAttackRewards();
  assert.deepEqual(flow.sowClaimedIds, [1]);
  assert.deepEqual(userData.worldBossV2ClaimedAttackCountRewardIds, []);
  assert.equal(flow.claimAllDone(), false);

  await flow.claimAttackRewards();
  assert.equal(sends.length, 1);
  assert.deepEqual(flushed, [[], [1]]);
});
