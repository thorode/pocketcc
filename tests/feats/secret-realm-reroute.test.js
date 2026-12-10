// 异能秘境「服务器改道」专项回归（1206 场 20:22 小BOSS 平台被打回商店后久不发车）：
//   R1 TO 相位 arrived_elsewhere 出口：marchState 已 ARRIVED 但 curKey≠在途目标（同一 marchId 被游戏改道）
//      → 宽限一个兜底拍后撤单当拍重评，WORK 字段连带清（陈旧 dwell 不复活、不抬离店锁）；
//   R2 ②回攻商店分支：已被打出停在商店且 BOSS 窗 open → 先 #pickPlane 回 BOSS 平台重新落脚，
//      选不到平台才回落打本体（用户策略：从大小BOSS平台被打出回商店的，立即在 BOSS 平台找落脚点）。
// 手法：mock env + node:test mock timers（同 secret-realm-petoff.test.js 范式），经 start() 真跑 createCycle。
// 桩化口径：先最小桩 window/document/chrome 再动态 import。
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

/** 微任务全 flush（setImmediate 不被 mock，落在所有 .then 之后）。 */
const flush = () => new Promise((r) => setImmediate(r));

/** 与 createLog 同口径的 printf 展开（%s/%d），否则断言抓不到日志文案。 */
function mkLog(logs) {
  return (...a) => {
    let i = 1;
    logs.push(String(a[0]).replace(/%[sd]/g, () => String(a[i++])));
  };
}

/** 本场 fightBeginTime（毫秒，>1e11：写闩/换场复位双守卫都认它）。 */
const FB = 1700000000000;

/** 10018 瓦片推送里的单点形态（teams/state/iNum 可控）。 */
const tile = (x, y, pt, teams, state, iNum) => ({
  x,
  y,
  pointType: pt,
  m: { teams: teams || [], state: state || 0, esrId: 14, iNum: iNum || 0 },
});

/**
 * mock 底座：base/drive/bossList 可变（模拟服务器权威现场），sent 记全部发包。
 *   drive 缺省 enabled=false——boot 首拍走 cfg-off 早退，喂料后再开档补拍。
 * @param {object} [over] {drive, base, tiles, bossList}
 */
function mkRig(over = {}) {
  const sent = [];
  const logs = [];
  const drive = Object.assign(
    { enabled: false, petLevel: 2, wildEngage: 'evade', bossEngage: 'stand' },
    over.drive,
  );
  const base = Object.assign(
    {
      teamId: '7700000012345678',
      startPoint: { x: 50, y: 50 },
      pointType: C.PAB_TENT,
      marchState: 2,
      fightBeginTime: FB,
      group: 1,
      members: [],
    },
    over.base || {},
  );
  const bossList = over.bossList || [];
  const push = mkLog(logs);
  const env = {
    alive: () => true,
    realmActive: () => true,
    cfg: () => ({ drive }),
    secret: {
      getRoomBaseInfo: () => base,
      getNMarchState: () => ({ ARRIVED: 2, GATHERING: 5 }),
      teamIsMooring: () => true,
      isTeamLeader: () => true,
      getPabController: () => ({ myTeam: { group: 1 }, capturingPetPos: null }),
      getItemNumById: () => 0,
      isSecretSending: () => false,
      getBossBaseInfo: () => bossList,
      getBossGuardRewardInfo: () => [],
      sendMarch: (x, y) => {
        sent.push({ cmd: C.CMD_MARCH_MOVE, data: { x, y } });
        return Promise.resolve({ ok: true, code: 0 });
      },
      sendSecret: (cmd, data) => {
        sent.push({ cmd, data });
        return Promise.resolve({ ok: false, code: 161 });
      },
      // 日常链窄筛只吃 901 快照（#viewPointsFresh）：把喂过的瓦片原样回出去当本刀视口
      queryWorldView: async () => ({ points: over.tiles || [], marches: [] }),
    },
    l10n: {
      tableRows: () => [],
      // 回合开门闸（#roundOpen）：esrId14 → round1 → start0，开战即开门
      tableRow: (tb, id) =>
        tb === C.TABLE_REALM && Number(id) === 14
          ? { roundid: 1 }
          : tb === C.TABLE_TIMER && Number(id) === 1
            ? { start: 0 }
            : null,
      text: (k) => k,
    },
    gameData: { myUidStr: () => '111', serverTime: () => Math.floor(Date.now() / 1000) },
    gameConf: { dataConfig: () => null },
    log: { info: push, debug: push, warn: push, error: push },
    marchIntentMatch: () => true,
    kickShop: () => {},
  };
  return { env, sent, logs, drive, base, bossList };
}

/** 起 pilot：首拍 cfg-off 零副作用 → 喂瓦片 → 开档；wake()=公开 onArriveWake kick 补拍。 */
async function boot(t, over) {
  // mock 时钟从「开战后 2 分钟」起步：#roundOpen 要求 now > fightBeginTime + start
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: FB + 120000 });
  const rig = mkRig(over);
  const eng = new PilotEngine(rig.env);
  const subs = new Map();
  eng.start({ on: { push: (cmd, fn) => subs.set(cmd, fn), req: () => {} } });
  (over.tiles || []).forEach((p) => eng.onTilePush({ data: { pointInfos: [p] } }));
  rig.drive.enabled = true;
  const step = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  const wake = async () => {
    eng.onArriveWake();
    await flush();
  };
  return Object.assign(rig, { eng, subs, step, wake });
}

/** sent 里的 8521 序列（其余 cmd 是 8522 复拉等只读包，不参与断言）。 */
const marches = (sent) => sent.filter((s) => s.cmd === C.CMD_MARCH_MOVE);

test('R1 TO 改道出口：到站≠在途目标 → 宽限一拍后撤单重评（arrived_elsewhere），WORK 连带清', async (t) => {
  const rig = await boot(t, {
    tiles: [
      tile(50, 50, C.PAB_TENT, [{ uid: '111' }]),
      tile(55, 50, C.PAB_RESOURCE, [], 0, 8), // 近距活井：日常链首选
    ],
  });
  try {
    await rig.wake();
    const m0 = marches(rig.sent);
    assert.equal(m0.length, 1, '首拍派一笔采井车');
    assert.deepEqual(m0[0].data, { x: 55, y: 50 });
    assert.equal(rig.eng.debugState().phase.toXY, '55,50');
    // 服务器用同一 marchId 把队伍改道去商店（1206 场实证形态）
    rig.base.startPoint = { x: 60, y: 50 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.marchState = 2;
    // 宽限窗内（发车 <driveScanMs）：不得误撤刚发的单
    await rig.wake();
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=arrived_elsewhere')),
      '宽限窗内不撤单（marchState 还是旧点 ARRIVED 的时序不得误判）',
    );
    assert.equal(rig.eng.debugState().phase.toXY, '55,50', '宽限窗内 TO 保持');
    // 宽限满：撤单当拍重评
    await rig.step(C.tuning.driveScanMs + 200);
    await rig.wake();
    assert.ok(
      rig.logs.some((s) => s.includes('reason=arrived_elsewhere')),
      '到站≠在途目标必须留痕撤单（dashcam 单轨定责）',
    );
    const ph = rig.eng.debugState().phase;
    assert.notEqual(ph.toXY, '55,50', '陈旧在途目标已清');
    assert.equal(ph.workMode, '', 'WORK 字段连带清：陈旧 dwell 不复活');
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=march_timeout')),
      '改道出口先于 90s march_timeout，不走超时兜底',
    );
  } finally {
    rig.eng.stop();
  }
});

test('R2 ②回攻商店分支：被打出停在商店且 BOSS open → 先回 BOSS 平台落脚，不打本体', async (t) => {
  const rig = await boot(t, {
    // 分域迎敌后 BOSS 缺省硬刚不撤：本例验「避战档撤出→回攻」链路，显式选 BOSS 主动避战
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22), // 脚下平台有敌方 UID → 警告验真
      tile(52, 52, C.PAB_BOSS_PLANE, [], 22), // 空闲平台（state22 硬筛优先）
      tile(54, 50, C.PAB_TENT, []), // 逃袭落点
    ],
  });
  try {
    // 平台被攻击（21534 num=1，敌方 UID 验真）→ evade 撤出，回攻意图记账
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(marches(rig.sent).length, 1, '威胁拍派一笔 evade');
    assert.equal(rig.eng.debugState().phase.returnPending, true, 'BOSS 相关点撤出记回攻意图');
    // 游戏把队伍改道去商店；威胁解除；BOSS 转入 open（state21）
    rig.base.startPoint = { x: 60, y: 50 };
    rig.base.pointType = C.PAB_SHOP;
    rig.base.marchState = 2;
    rig.eng.onWarnPush({ data: { num: 0 } });
    rig.bossList.push({
      pos: { x: 55, y: 55 },
      state: 21,
      stateEndTime: Date.now() + 600000,
      bossId: 9001,
    });
    await rig.step(C.tuning.driveScanMs + 200);
    await rig.wake();
    assert.ok(
      rig.logs.some((s) => s.includes('reason=arrived_elsewhere')),
      '改道出口触发（TO 不再空等）',
    );
    const ms = marches(rig.sent);
    assert.equal(ms.length, 2, '撤单重评后恰补一笔回攻车');
    assert.deepEqual(
      ms[1].data,
      { x: 52, y: 52 },
      '商店人先回空闲 BOSS 平台落脚（52,52），不是直打本体（55,55）',
    );
    assert.ok(
      rig.logs.some((s) => s.includes('goto return|(52,52) reason=return')),
      '回攻档发车留痕',
    );
  } finally {
    rig.eng.stop();
  }
});
