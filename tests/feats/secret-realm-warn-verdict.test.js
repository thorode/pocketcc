// 异能秘境 21534 攻击警告四段门控单测（确真 → 证伪 → 降噪 → fail-safe）。
// 实证口径（1115/1128 场录制）：
//   • 21523 只推给参战方（8 场 195 条 inBasePVP 全 mine=true），542 条 BOSS 计数波 0 条 21523；
//   • 1115 误告 = 176 停泊平台 num=1 与 21529 到达同拍（arrDt=0.0ms）；
//   • 1128 误告 = 178 本体 num=34→…→2 的争夺计数波；13:39 两处为到达/出发回声（13ms / 同毫秒）。
// 桩化口径与 secret-realm-pilot-1115.test.js 相同。
import { test } from 'node:test';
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

const { PilotEngine } = await import('../../extension/src/feats/activity/secret-realm/pilot.js');
const C = await import('../../extension/src/feats/activity/secret-realm/constants.js');

/** 最小 env：cfg/log/alive/marchIntentMatch 可控，logs 收格式化后的 info+debug。 */
function mkEngine(driveOver, envOver) {
  const logs = [];
  // 日志桩做 printf 最小替换（%d/%s），reason 才能进断言样本
  const fmt = (a) => {
    let i = 1;
    return String(a[0]).replace(/%[ds]/g, () => String(a[i++]));
  };
  const drive = Object.assign({ enabled: true }, driveOver);
  const env = Object.assign(
    {
      cfg: () => ({ drive }),
      log: {
        info: (...a) => logs.push(fmt(a)),
        warn: () => {},
        error: () => {},
        debug: (...a) => logs.push(fmt(a)),
      },
      alive: () => true,
      marchIntentMatch: () => false,
    },
    envOver,
  );
  return { eng: new PilotEngine(env), logs, drive };
}
/** 带 secret ACL 的引擎：base（点型/坐标/成员/targetPoint）可控；其余 ACL 方法一律回 null。 */
function mkEngineBase(base, driveOver) {
  const secret = new Proxy(
    { getRoomBaseInfo: () => base },
    { get: (t, k) => (k in t ? t[k] : () => null) },
  );
  return mkEngine(driveOver, { secret });
}
/** 10018 瓦片推送（teams 带 uid，验真料源）。 */
function tileEv(x, y, pt, teams) {
  return { data: { pointInfos: [{ x, y, pointType: pt, m: { teams, state: 0, esrId: 14 } }] } };
}
/** 21523 推送（实录载荷 {x,y,info:{round,leftWinNum,rightWinNum,isEnd}}）。 */
function pvpEv(x, y, round, left, right, isEnd) {
  return {
    data: { x, y, info: { round, leftWinNum: left, rightWinNum: right, isEnd: isEnd || 0 } },
  };
}
const ignored = (logs) => logs.filter((s) => s.includes('ignored:'));
const reasonLogs = (logs, reason) => logs.filter((s) => s.includes('reason=' + reason));

test('L0-1 确真优先：本点 21523 在窗内 → 即使与 21529 到点同拍也置威胁', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 92, y: 170 }, pointType: 173 });
  eng.onPvpInfo(pvpEv(92, 170, 1, 0, 0));
  eng.onArriveWake(); // 到点同拍（L2 降噪条件成立）
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(ignored(logs).length, 0, '确真层不得被降噪层改写');
  assert.equal(reasonLogs(logs, 'warn_pvp_here').length, 1);
  assert.equal(eng.debugState().phase.threat, true);
});

test('L0-1 窗过期：同一点 21523 超过 warnPvpRecallMs → 到点同拍 num=1 落 L2 降噪', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 92, y: 170 }, pointType: 173 });
  const realNow = Date.now;
  let fake = realNow();
  try {
    Date.now = () => fake;
    eng.onPvpInfo(pvpEv(92, 170, 1, 0, 0));
    fake += C.tuning.warnPvpRecallMs + 1000;
    eng.onArriveWake();
    eng.onWarnPush({ data: { num: 1 } });
  } finally {
    Date.now = realNow;
  }
  assert.equal(reasonLogs(logs, 'warn_self_echo').length, 1);
  assert.equal(eng.debugState().phase.threat, false);
});

test('A1 1128 回放：178 本体 num=34 且本点无 21523 史 → 判计数波忽略', () => {
  const { eng, logs } = mkEngineBase({
    startPoint: { x: 175, y: 177 },
    targetPoint: { x: 175, y: 177 },
    pointType: 178,
    marchState: 2,
  });
  eng.onWarnPush({ data: { num: 34 } });
  assert.equal(reasonLogs(logs, 'warn_boss_count').length, 1);
  assert.equal(eng.debugState().phase.threat, false, '计数波不得置威胁');
});

test('A1 全量：177/178 的 num=1/2 同样忽略（不再有最小 num 门槛）', () => {
  for (const num of [1, 2]) {
    const { eng, logs } = mkEngineBase({ startPoint: { x: 175, y: 177 }, pointType: 177 });
    eng.onWarnPush({ data: { num } });
    assert.equal(reasonLogs(logs, 'warn_boss_count').length, 1, 'num=' + num + ' 应判计数波');
    assert.equal(eng.debugState().phase.threat, false);
  }
});

test('A1 优先于 21523 回看窗过期：过期后本体 num 仍忽略', () => {
  const { eng, logs } = mkEngineBase({
    startPoint: { x: 175, y: 177 },
    targetPoint: { x: 175, y: 177 },
    pointType: 178,
    marchState: 2,
  });
  const realNow = Date.now;
  let fake = realNow();
  try {
    Date.now = () => fake;
    eng.onPvpInfo(pvpEv(175, 177, 1, 0, 0));
    fake += C.tuning.warnPvpRecallMs + 1000;
    eng.onWarnPush({ data: { num: 34 } });
  } finally {
    Date.now = realNow;
  }
  assert.equal(reasonLogs(logs, 'warn_boss_count').length, 1, '本体计数波全量忽略');
  assert.equal(eng.debugState().phase.threat, false);
});

test('A1 窗内 21523：本体 num 仍按确真处理', () => {
  const { eng, logs } = mkEngineBase({
    startPoint: { x: 175, y: 177 },
    targetPoint: { x: 175, y: 177 },
    pointType: 178,
    marchState: 2,
  });
  eng.onPvpInfo(pvpEv(175, 177, 1, 0, 0));
  eng.onWarnPush({ data: { num: 34 } });
  assert.equal(reasonLogs(logs, 'warn_pvp_here').length, 1);
  assert.equal(reasonLogs(logs, 'warn_boss_count').length, 0);
  assert.equal(eng.debugState().phase.threat, true);
});

test('176 sp≠tp 不再判计数波：无在途/无敌人证据 → fail-safe 置威胁', () => {
  const flying = mkEngineBase({
    startPoint: { x: 175, y: 177 },
    targetPoint: { x: 176, y: 178 },
    pointType: 176,
    marchState: 1,
  });
  flying.eng.onWarnPush({ data: { num: 5 } });
  assert.equal(reasonLogs(flying.logs, 'warn_boss_count').length, 0);
  assert.equal(flying.eng.debugState().phase.threat, true);
});

test('L1-2 回归：176 新鲜快照全本队 UID 且无在途 → 忽略（warn_no_foe 保留）', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 175, y: 177 }, pointType: 176 });
  eng.onTilePush(tileEv(175, 177, 176, []));
  eng.onWarnPush({ data: { num: 25 } });
  assert.equal(reasonLogs(logs, 'warn_no_foe').length, 1);
  assert.equal(eng.debugState().phase.threat, false);
});

test('L1 在途确真：176 本队驻军空，但敌方 10007 state=1 指向本点 → 接受', () => {
  const { eng, logs } = mkEngineBase({
    startPoint: { x: 225, y: 233 },
    pointType: 176,
    leaderUid: '100',
    members: [{ uid: '100' }],
  });
  eng.onTilePush(tileEv(225, 233, 176, [{ uid: '100' }]));
  eng.onMarchPush({
    data: {
      marchId: 'm-enemy',
      state: 1,
      target: { tx: 225, ty: 233 },
      info: { leaderUid: '999' },
    },
  });
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_enemy_inbound').length, 1);
  assert.equal(reasonLogs(logs, 'warn_no_foe').length, 0);
  assert.equal(eng.debugState().phase.threat, true);
});

test('L1 在途过滤本队：10007 队长是我方成员 → 仍按无敌人忽略', () => {
  const { eng, logs } = mkEngineBase({
    startPoint: { x: 225, y: 233 },
    pointType: 176,
    leaderUid: '100',
    members: [{ uid: '101' }],
  });
  eng.onTilePush(tileEv(225, 233, 176, [{ uid: '100' }]));
  eng.onMarchPush({
    data: {
      marchId: 'm-own',
      state: 1,
      target: { tx: 225, ty: 233 },
      info: { leaderUid: '101' },
    },
  });
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_enemy_inbound').length, 0);
  assert.equal(reasonLogs(logs, 'warn_no_foe').length, 1);
  assert.equal(eng.debugState().phase.threat, false);
});

test('L1 A1 优先于在途：177/178 本体即使有敌方在途也忽略', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 175, y: 177 }, pointType: 178 });
  eng.onMarchPush({
    data: {
      marchId: 'm-enemy',
      state: 1,
      target: { tx: 175, ty: 177 },
      info: { leaderUid: '999' },
    },
  });
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_boss_count').length, 1);
  assert.equal(reasonLogs(logs, 'warn_enemy_inbound').length, 0);
  assert.equal(eng.debugState().phase.threat, false);
});

test('L2 热台：176 isFight=1 后新鲜快照无敌人 → 不再被 nofoe 证伪', () => {
  const { eng, logs } = mkEngineBase({
    startPoint: { x: 225, y: 233 },
    pointType: 176,
    leaderUid: '100',
    members: [{ uid: '100' }],
  });
  eng.onTilePush({
    data: {
      pointInfos: [
        { x: 225, y: 233, pointType: 176, m: { teams: [{ uid: '100' }], state: 22, isFight: 1 } },
      ],
    },
  });
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_no_foe').length, 0);
  assert.equal(reasonLogs(logs, 'warn_hot').length, 1);
  assert.equal(eng.debugState().phase.threat, true);
});

test('L2 热台不跳过 selfEcho：1115 到点回声仍忽略', () => {
  const { eng, logs } = mkEngineBase({
    startPoint: { x: 225, y: 233 },
    pointType: 176,
    leaderUid: '100',
    members: [{ uid: '100' }],
  });
  eng.onTilePush({
    data: {
      pointInfos: [
        { x: 225, y: 233, pointType: 176, m: { teams: [{ uid: '100' }], state: 22, isFight: 1 } },
      ],
    },
  });
  eng.onArriveWake();
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_self_echo').length, 1);
  assert.equal(eng.debugState().phase.threat, false);
});

test('在途连续触发：10007 敌援军先于 21534 → 立即置威胁且标记来源', () => {
  const secret = new Proxy(
    {
      getRoomBaseInfo: () => ({ startPoint: { x: 225, y: 233 }, pointType: 176 }),
      isTeamLeader: () => true,
    },
    { get: (t, k) => (k in t ? t[k] : () => null) },
  );
  const { eng } = mkEngine({ enabled: true }, { realmActive: () => true, secret });
  eng.onMarchPush({
    data: {
      marchId: 'm-enemy',
      state: 1,
      target: { tx: 225, ty: 233 },
      info: { leaderUid: '999' },
    },
  });
  const d = eng.debugState().phase;
  assert.equal(d.threat, true);
  assert.equal(d.threatFromInbound, true);
});

test('L1-2 让位确真：快照空但本点 21523 在窗内 → 仍置威胁', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 92, y: 170 }, pointType: 173 });
  eng.onTilePush(tileEv(92, 170, 173, []));
  eng.onPvpInfo(pvpEv(92, 170, 1, 0, 0));
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_no_foe').length, 0);
  assert.equal(eng.debugState().phase.threat, true);
});

test('L2 1115 回放：176 停泊平台无快照，num=1 与 21529 同拍 → 忽略', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 175, y: 177 }, pointType: 176 });
  eng.onArriveWake();
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_self_echo').length, 1);
  assert.equal(eng.debugState().phase.threat, false);
});

test('L2 1128 出发回声：num=1 与本端 8521 发出同拍 → 忽略', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 175, y: 177 }, pointType: 176 });
  eng.onOwnMarch({});
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_self_echo').length, 1);
  assert.equal(eng.debugState().phase.threat, false);
});

test('L3 fail-safe：1108 形态（num=1、无快照、无同拍）→ 保守置威胁', () => {
  const { eng, logs } = mkEngineBase({ startPoint: { x: 175, y: 177 }, pointType: 176 });
  eng.onWarnPush({ data: { num: 1 } });
  assert.equal(reasonLogs(logs, 'warn_real').length, 1);
  assert.equal(eng.debugState().phase.threat, true);
});

test('num=0 只清威胁位：不清 21523 事实账，后续计数波仍被证伪', () => {
  const noPvp = mkEngineBase({
    startPoint: { x: 175, y: 177 },
    targetPoint: { x: 175, y: 177 },
    pointType: 178,
    marchState: 2,
  });
  noPvp.eng.onWarnPush({ data: { num: 34 } });
  noPvp.eng.onWarnPush({ data: { num: 0 } });
  assert.equal(noPvp.eng.debugState().phase.threat, false, 'num=0 清威胁');
  noPvp.eng.onWarnPush({ data: { num: 34 } });
  assert.equal(reasonLogs(noPvp.logs, 'warn_boss_count').length, 2, '本点无 PVP 史，仍证伪');

  const hadPvp = mkEngineBase({
    startPoint: { x: 175, y: 177 },
    targetPoint: { x: 175, y: 177 },
    pointType: 178,
    marchState: 2,
  });
  hadPvp.eng.onPvpInfo(pvpEv(175, 177, 1, 0, 0));
  hadPvp.eng.onWarnPush({ data: { num: 0 } });
  hadPvp.eng.onWarnPush({ data: { num: 34 } });
  assert.equal(reasonLogs(hadPvp.logs, 'warn_boss_count').length, 0, 'num=0 不得清 21523 事实账');
  assert.equal(hadPvp.eng.debugState().phase.threat, true);
});

test('debugState：warn 最近判定与 pvpSeen 计数可读（纯诊断）', () => {
  const { eng } = mkEngineBase({
    startPoint: { x: 175, y: 177 },
    targetPoint: { x: 175, y: 177 },
    pointType: 178,
    marchState: 2,
  });
  eng.onPvpInfo(pvpEv(92, 170, 1, 0, 0));
  eng.onWarnPush({ data: { num: 34 } });
  const d = eng.debugState();
  assert.equal(d.phase.pvpSeen, 1);
  assert.equal(d.phase.warn.reason, 'warn_boss_count');
  assert.equal(d.phase.warn.num, 34);
  assert.equal(d.phase.warn.key, '175,177');
});

test('在途连续触发租期：停留 176 且无 21534 确认 → 到期清威胁（inbound_expired）', async () => {
  // 真实循环跑一拍：cfg-off 分支在到期检查之后、任何派单之前返回，避免测试触发 8521。
  const realSetInterval = globalThis.setInterval;
  const driveScanMs = C.tuning.driveScanMs;
  const leaseMs = C.tuning.warnInboundThreatMs;
  globalThis.setInterval = () => 0; // createCycle 的 60s 看门狗不在测试里挂真定时器
  C.tuning.driveScanMs = 10;
  C.tuning.warnInboundThreatMs = 50;
  const logs = [];
  const handlers = new Map();
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ drive: { enabled: false } }),
    log: {
      info: (...a) => logs.push(String(a[0])),
      warn: (...a) => logs.push(String(a[0])),
      error: (...a) => logs.push(String(a[0])),
      debug: (...a) => logs.push(String(a[0])),
    },
    gameData: { myUidStr: () => '100' },
    secret: new Proxy(
      {
        getRoomBaseInfo: () => ({
          startPoint: { x: 225, y: 233 },
          pointType: 176,
          leaderUid: '100',
          members: [{ uid: '100' }],
        }),
        isTeamLeader: () => true,
      },
      { get: (t, k) => (k in t ? t[k] : () => null) },
    ),
  };
  const eng = new PilotEngine(env);
  try {
    eng.start({ on: { push: (cmd, fn) => handlers.set(cmd, fn) } });
    handlers.get(C.PUSH_MARCH_INFO)({
      data: {
        marchId: 'm-enemy',
        state: 1,
        target: { tx: 225, ty: 233 },
        info: { leaderUid: '999' },
      },
    });
    assert.equal(eng.debugState().phase.threat, true);
    assert.equal(eng.debugState().phase.threatFromInbound, true);
    assert.equal(reasonLogs(logs, 'inbound_threat').length, 1);

    await new Promise((r) => setTimeout(r, 250));

    assert.equal(eng.debugState().phase.threat, false, '租期到点必须清威胁');
    assert.equal(reasonLogs(logs, 'inbound_expired').length, 1);
  } finally {
    eng.stop();
    C.tuning.driveScanMs = driveScanMs;
    C.tuning.warnInboundThreatMs = leaseMs;
    globalThis.setInterval = realSetInterval;
  }
});
