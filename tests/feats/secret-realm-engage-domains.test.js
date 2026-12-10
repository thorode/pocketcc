// 异能秘境「迎敌分域 + 交战锁」专项回归（用户拍板）：
//   D1 四格矩阵：野外/BOSS × 硬刚/避战——警告验真后只有避战档派 evade，硬刚档原地应战；
//   D2 交战锁（21523 路径）：正式交战后避战档暂停 evade 奉陪到底；出口② num=0 清锁恢复避战；
//   D3 交战锁（瓦片 state=12 路径）+ 出口①：连输 2 场 ⓪败退闸接管派发 evade 并清锁；
//   D4 BOSS 硬刚档败后回攻补记：本体 HOLD 驻留受击不撤 → 被打回商店复活（出口③清锁）→ returnPending 补记 → ②回攻发车；
//   D5 captureBusy 分域：野外拍宠中受击不再豁免（警告第一优先级）；BOSS 捕获窗仍不打断；
//   D6 v4 迁移契约：driveWarnStand 布尔 → 野外/BOSS 双域 select（勾过=两域 stand，未勾=野外 evade/BOSS stand）。
// 手法：mock env + node:test mock timers（同 secret-realm-reroute.test.js 范式），经 start() 真跑 createCycle。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const here = path.dirname(fileURLToPath(import.meta.url));
const featDir = path.join(here, '../../extension/src/feats/activity/secret-realm');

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

/** 10018 瓦片推送里的单点形态（teams/state/iNum/esrId 可控）。 */
const tile = (x, y, pt, teams, state, iNum, esr) => ({
  x,
  y,
  pointType: pt,
  m: { teams: teams || [], state: state || 0, esrId: esr || 14, iNum: iNum || 0 },
});

/** 21523 遭遇战推送（info 回合账）。 */
const pvpEv = (x, y, round, left, right, isEnd) => ({
  data: { x, y, info: { round, leftWinNum: left, rightWinNum: right, isEnd: isEnd ? 1 : 0 } },
});

/**
 * mock 底座：base/drive/bossList 可变（模拟服务器权威现场），sent 记全部发包。
 *   drive 缺省 enabled=false——boot 首拍走 cfg-off 早退，喂料后再开档补拍。
 * @param {object} [over] {drive, base, tiles, bossList, pab}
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
      reviveNum: 0,
    },
    over.base || {},
  );
  const bossList = over.bossList || [];
  const view = (over.tiles || []).slice();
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
      getPabController: () => over.pab || { myTeam: { group: 1 }, capturingPetPos: null },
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
      queryWorldView: async () => ({ points: view, marches: [] }),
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
  return { env, sent, logs, drive, base, bossList, view };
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

// ── D1 四格矩阵：域 × 档 ─────────────────────────────────────────────────
for (const cell of [
  { name: '野外×避战', pt: C.PAB_RESOURCE, drive: { wildEngage: 'evade' }, evade: true },
  { name: '野外×硬刚', pt: C.PAB_RESOURCE, drive: { wildEngage: 'stand' }, evade: false },
  { name: 'BOSS×避战', pt: C.PAB_BOSS_PLANE, drive: { bossEngage: 'evade' }, evade: true },
  { name: 'BOSS×硬刚（缺省）', pt: C.PAB_BOSS_PLANE, drive: {}, evade: false },
]) {
  test(`D1 迎敌分域 ${cell.name}：验真警告后${cell.evade ? '派 evade 撤往营帐' : '原地应战不派车'}`, async (t) => {
    const rig = await boot(t, {
      drive: cell.drive,
      base: { pointType: cell.pt },
      tiles: [
        tile(50, 50, cell.pt, [{ uid: '222' }], cell.pt === C.PAB_BOSS_PLANE ? 22 : 0, 8),
        tile(54, 50, C.PAB_TENT, []), // 逃袭落点
      ],
    });
    try {
      rig.eng.onWarnPush({ data: { num: 1 } });
      await rig.wake();
      assert.equal(rig.eng.debugState().phase.threat, true, '敌方 UID 验真必须置威胁');
      const ms = marches(rig.sent);
      if (cell.evade) {
        assert.equal(ms.length, 1, '避战档派一笔 evade');
        assert.deepEqual(ms[0].data, { x: 54, y: 50 }, '落点=就近营帐');
        assert.equal(
          rig.eng.debugState().phase.returnPending,
          cell.pt === C.PAB_BOSS_PLANE,
          'BOSS 相关点撤出记回攻意图，野外不记',
        );
      } else {
        assert.equal(ms.length, 0, '硬刚档不派 evade（原地应战）');
      }
    } finally {
      rig.eng.stop();
    }
  });
}

// ── D2 交战锁（21523 路径）+ 出口② ──────────────────────────────────────
test('D2 交战锁：正式交战后避战档不逃（fight_lock）；num=0 清锁后恢复避战', async (t) => {
  const rig = await boot(t, {
    base: { pointType: C.PAB_RESOURCE },
    tiles: [tile(50, 50, C.PAB_RESOURCE, [], 0, 8), tile(54, 50, C.PAB_TENT, [])],
  });
  try {
    // 本点非终局 21523 = 正式交战 → 记锁；随后警告验真（warn_pvp_here）
    rig.eng.onPvpInfo(pvpEv(50, 50, 1, 0, 0));
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(rig.eng.debugState().phase.fightLockKey, '50,50', '正式交战记锁');
    assert.equal(marches(rig.sent).length, 0, '交战锁下避战档暂停 evade');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=fight_lock')),
      '奉陪到底留痕（dashcam 单轨定责）',
    );
    // 出口②：威胁解除 → 锁清；再受击（交战前形态）恢复避战
    rig.eng.onWarnPush({ data: { num: 0 } });
    assert.equal(rig.eng.debugState().phase.fightLockKey, '', 'num=0 清锁');
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(marches(rig.sent).length, 1, '锁清后避战档恢复 evade');
  } finally {
    rig.eng.stop();
  }
});

// ── D3 交战锁（瓦片 state=12 路径）+ 出口①连输败退 ───────────────────────
test('D3 交战锁：state=12 记锁不逃；连输 2 场 ⓪败退接管派发并清锁', async (t) => {
  const rig = await boot(t, {
    base: { pointType: C.PAB_RESOURCE },
    tiles: [
      tile(50, 50, C.PAB_RESOURCE, [{ uid: '222' }], C.ST_PVP_FIGHTING, 8),
      tile(54, 50, C.PAB_TENT, []),
    ],
  });
  try {
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(rig.eng.debugState().phase.fightLockKey, '50,50', '瓦片 state=12 记锁');
    assert.equal(marches(rig.sent).length, 0, '交战中避战档不逃（奉陪到底）');
    // 连输 2 场（对手胜场 0→1→2）→ ⓪败退闸先于威胁块派发
    rig.eng.onPvpInfo(pvpEv(50, 50, 1, 0, 0));
    rig.eng.onPvpInfo(pvpEv(50, 50, 2, 0, 1));
    rig.eng.onPvpInfo(pvpEv(50, 50, 3, 0, 2));
    await rig.wake();
    const ms = marches(rig.sent);
    assert.equal(ms.length, 1, '连输达阈派一笔败退 evade');
    assert.deepEqual(ms[0].data, { x: 54, y: 50 });
    const ph = rig.eng.debugState().phase;
    assert.equal(ph.fightLockKey, '', '出口①：败退派发清锁');
    assert.equal(ph.pvpFleePending, false, '败退待办销账');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=pvp_loss_streak')),
      '败退留痕',
    );
  } finally {
    rig.eng.stop();
  }
});

// ── D4 BOSS 硬刚档败后回攻补记（出口③）──────────────────────────────────
// 硬刚档在 BOSS 相关点的常态是 ④HOLD（攻打归 boss.js，pilot 不进 WORK）：
// 败后补记靠 #holdPt 锁存认出「败前在 BOSS 相关点」，不依赖 workPt。
test('D4 BOSS 硬刚：本体 HOLD 驻留被打回商店复活 → 清锁 + 回攻意图补记 → ②回攻发车', async (t) => {
  const rig = await boot(t, {
    drive: { wildEngage: 'stand' }, // 硬刚用户两域皆 stand：威胁未消时商店也不逃，回攻当拍即发
    base: { startPoint: { x: 55, y: 55 }, pointType: C.PAB_BOSS },
    tiles: [
      tile(50, 50, C.PAB_BOSS_PLANE, [], 22, 0, 14),
      // 同区本体 state21（#bossTileVeto 要求瓦片 state 与权威 21 一致）：④HOLD 成立
      tile(55, 55, C.PAB_BOSS, [], 21, 0, 14),
    ],
  });
  try {
    rig.bossList.push({
      pos: { x: 55, y: 55 },
      state: 21,
      stateEndTime: Date.now() + 600000,
      bossId: 9001,
    });
    await rig.wake();
    assert.equal(
      marches(rig.sent).length,
      0,
      '本体同区窗开 → HOLD（攻打归 boss.js，pilot 不发车）',
    );
    assert.ok(
      rig.logs.some((s) => s.includes('reason=hold')),
      'HOLD 留痕',
    );
    // 硬刚档受击：不派 evade（本点 21523 验真），交战锁记上
    rig.eng.onPvpInfo(pvpEv(55, 55, 1, 0, 0));
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(rig.eng.debugState().phase.threat, true, '本点 21523 验真置威胁');
    assert.equal(rig.eng.debugState().phase.fightLockKey, '55,55', '正式交战记锁');
    assert.equal(marches(rig.sent).length, 0, 'BOSS 硬刚档受击不撤');
    // 战败被打回商店复活（reviveNum 0→1，威胁 num=1 仍在）：出口③清锁 + 补记，
    //   硬刚档 quiet=false → ②回攻当拍即消费意图发车（同区空闲平台仍在 → 先回平台落脚）
    rig.base.reviveNum = 1;
    rig.base.startPoint = { x: 60, y: 50 };
    rig.base.pointType = C.PAB_SHOP;
    await rig.wake();
    const ph = rig.eng.debugState().phase;
    assert.equal(ph.fightLockKey, '', '出口③：被迫离场清锁（num=1 仍在，非出口②）');
    assert.equal(ph.returnPending, true, '回攻在途意图保持（到站才销账，失败可重试）');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=revive_reset')),
      '复活清锁留痕',
    );
    const ms = marches(rig.sent);
    assert.equal(ms.length, 1, '复活当拍恰补一笔回攻车');
    assert.deepEqual(ms[0].data, { x: 50, y: 50 }, '回攻先回空闲平台落脚（用户策略）');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=return')),
      '回攻档发车留痕',
    );
  } finally {
    rig.eng.stop();
  }
});

// ── D5 captureBusy 分域 ──────────────────────────────────────────────────
test('D5 野外拍宠中受击：警告第一优先级，不再豁免（照派 evade）', async (t) => {
  const rig = await boot(t, {
    base: { pointType: C.PAB_MONSTER },
    pab: { myTeam: { group: 1 }, capturingPetPos: { x: 50, y: 50 } },
    tiles: [tile(50, 50, C.PAB_MONSTER, [{ uid: '222' }]), tile(54, 50, C.PAB_TENT, [])],
  });
  try {
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(marches(rig.sent).length, 1, '野外拍宠中受击照逃（让位警告）');
    assert.ok(
      !rig.logs.some((s) => s.includes('reason=threat_during_capture')),
      '野外域不再走拍宠豁免',
    );
  } finally {
    rig.eng.stop();
  }
});

test('D5 BOSS 捕获窗受击（避战档）：不打断捕获，保持让路', async (t) => {
  const rig = await boot(t, {
    drive: { bossEngage: 'evade' },
    base: { pointType: C.PAB_BOSS_PLANE },
    pab: { myTeam: { group: 1 }, capturingPetPos: { x: 55, y: 55 } },
    tiles: [tile(50, 50, C.PAB_BOSS_PLANE, [{ uid: '222' }], 22), tile(54, 50, C.PAB_TENT, [])],
  });
  try {
    rig.eng.onWarnPush({ data: { num: 1 } });
    await rig.wake();
    assert.equal(marches(rig.sent).length, 0, 'BOSS 捕获窗不打断（挪队丢捕获进度）');
    assert.ok(
      rig.logs.some((s) => s.includes('reason=threat_during_capture')),
      'BOSS 域拍宠豁免留痕',
    );
  } finally {
    rig.eng.stop();
  }
});

// ── D6 v4 迁移契约（源码断言，同 1115 面板收口范式）──────────────────────
test('D6 v4 迁移：driveWarnStand → 双域 select（勾过=两域 stand / 未勾=野外 evade+BOSS stand），旧键删除', () => {
  const idx = readFileSync(path.join(featDir, 'index.js'), 'utf8');
  assert.ok(idx.includes('if (from >= 4) return c;'), 'v4 迁移闸在位');
  assert.ok(
    idx.includes("out.driveWildEngage = out.driveWarnStand === true ? 'stand' : 'evade';"),
    '勾过硬刚 → 野外 stand；未勾 → 野外 evade',
  );
  assert.ok(idx.includes("out.driveBossEngage = 'stand';"), 'BOSS 落新缺省硬刚');
  assert.ok(idx.includes('delete out.driveWarnStand;'), '旧布尔键迁移后删除');
  assert.ok(!idx.includes("key: 'driveWarnStand'"), '旧 checkbox 不得残留');
  const pilot = readFileSync(path.join(featDir, 'pilot.js'), 'utf8');
  assert.ok(!pilot.includes('warnStand'), 'pilot 不再读旧布尔档');
});
