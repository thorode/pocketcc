// 异能秘境组队回归：TeamEngine 真跑 createCycle，node:test mock timers 驱动，
// net.sendGuarded 按 cmd 返回可控 Promise；只覆写游戏 ACL/预设读取边界，不改生产接口。
// Int64 用可精确 toString 的 Long 桩（toNumber 故意抛错），锁定字符串比较与请求原对象透传。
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

const { TeamEngine, sanitizeTeamUids, sanitizeTeamPresets, teamMarchPayload } =
  await import('../../extension/src/feats/activity/secret-realm/team.js');
const { Battle } = await import('../../extension/src/core/battle.js');
const { battlePreset } = await import('../../extension/src/core/game-api.js');
const { game } = await import('../../extension/src/core/game.js');
const { reprobe } = await import('../../extension/src/core/acl-engine.js');
const { secretRealm } = await import('../../extension/src/feats/activity/secret-realm/api.js');

const P = Object.freeze({
  info: 9475,
  teams: 9476,
  create: 9477,
  apply: 9478,
  applyList: 9479,
  approve: 9480,
  march: 9487,
  pushTeam: 21512,
  pushMember: 21513,
  pushApply: 21511,
});
const SELF = '900000000000000001';
const UID_A = '9223372036854775807';
const UID_B = '9223372036854775806';
const UID_C = '9223372036854775805';
const UID_D = '9223372036854775804';
const MEMBER = '900000000000000002';
const OK = Object.freeze({ ok: true, code: 0, data: { ok: 1 } });
const silentLog = { info() {}, debug() {}, warn() {}, error() {} };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function long(text) {
  return {
    toString: () => text,
    toNumber() {
      throw new Error('Int64 UID must not be coerced through Number');
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function ownTeam(id, round, sendTroops = false) {
  return {
    id: long(id),
    uid: long(SELF),
    openTimeMill: long(round),
    member: [{ uid: long(SELF), sendTroops }],
  };
}

function mkRig(over = {}) {
  const sent = [];
  const handlers = over.handlers || {};
  const cfg = Object.assign(
    {
      mode: 'leader',
      uids: [{ uid: MEMBER, name: 'member', on: true }],
      autoMarch: false,
      presets: [1, 2, 3],
    },
    over.cfg,
  );
  cfg.uids = sanitizeTeamUids(cfg.uids); // 与 index.js toModuleCfg 的运行时口径一致
  const context = over.context || { ok: true, team: null, selfUid: SELF, leaderUid: '' };
  /**
   * 活动快照桩：activitySnapshot 返回归一快照（与 api.parseActivityInfo 同字段口径）；
   * 9470 回包的 data.info 经 noteActivityInfo 落此。缺省 null ⇒ 引擎退回活动期外的旧节拍（不参与长睡计算）。
   */
  const snapshotRef = { value: over.snapshot || null };
  let alive = over.alive !== false;
  const env = {
    alive: () => alive,
    teamActive: over.teamActive || (() => true),
    secret: {
      teamProtocols: () => over.protocols || P,
      teamContext: () => context,
      activitySnapshot: () => snapshotRef.value,
      noteActivityInfo: (info) => {
        if (info) snapshotRef.value = info;
        return snapshotRef.value;
      },
    },
    net: {
      sendGuarded(cmd, body, options) {
        sent.push({ cmd, body, options });
        const handler = handlers[cmd];
        const result = typeof handler === 'function' ? handler(cmd, body, options) : handler || OK;
        return Promise.resolve(result);
      },
    },
    cfg: () => ({ team: cfg }),
    log: silentLog,
  };
  return {
    env,
    sent,
    cfg,
    context,
    snapshotRef,
    setAlive(value) {
      alive = value;
    },
  };
}

function startEngine(t, rig) {
  const engine = new TeamEngine(rig.env);
  const pushes = new Map();
  engine.start({ on: { push: (cmd, fn) => pushes.set(cmd, fn) } });
  t.after(() => engine.stop());
  return { engine, pushes };
}

async function boot(t, over) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const rig = mkRig(over);
  const started = startEngine(t, rig);
  await flush();
  return {
    ...rig,
    ...started,
    async step(ms) {
      t.mock.timers.tick(ms);
      await flush();
    },
    async wake() {
      started.engine.kick();
      await flush();
    },
  };
}

/** 稳定运行时桩：只替换 PresetMarchController 读取与 battlePreset 重算边界。 */
function stubBattlePresets(t, recalcMany) {
  const raws = [
    {
      Armys: [{ ArmyId: 101, Num: 10, Pos: 0, heroCap: 2, skinId: 7 }],
      HeroIds: [11],
      extraArmy: [{ ArmyId: 901, Num: 1 }],
    },
    {
      Armys: [{ ArmyId: 102, Num: 20, Pos: 4, heroCap: 3, skinId: 8 }],
      HeroIds: [12],
      extraArmy: [],
    },
    {
      Armys: [{ ArmyId: 103, Num: 30, Pos: 8, heroCap: 4, skinId: 9 }],
      HeroIds: [13],
      extraArmy: [],
    },
  ];
  const controller = {
    getPreMarchByIndex: (index) => raws[index],
    getFormationByIndex: (index) => index + 1,
    getFormationV2ByIndex: (index) => index + 11,
  };
  t.mock.method(game, 'get', (name) =>
    name === 'PresetMarchController' ? { default: { instance: controller } } : null,
  );
  t.mock.method(battlePreset, 'ok', () => true);
  const recalc = t.mock.method(
    battlePreset,
    'recalcMany',
    recalcMany ||
      ((entries) => {
        entries.forEach((entry, index) => {
          entry.armyInfo.forEach((army) => {
            army.num += index + 1;
          });
        });
        return entries;
      }),
  );
  return { raws, recalc };
}

function cmds(rig, cmd) {
  return rig.sent.filter((row) => row.cmd === cmd);
}

function assertMarchProjection(body) {
  assert.equal(body.marchList.length, 3);
  for (const march of body.marchList) {
    assert.deepEqual(Object.keys(march).sort(), [
      'armyList',
      'armyListNew',
      'extraArmy',
      'formation',
      'formationV2',
      'heroList',
      'marchType',
      'trapList',
    ]);
    assert.equal(march.marchType, 172);
    assert.ok(march.armyListNew.length > 0);
    for (const army of march.armyListNew) {
      assert.deepEqual(Object.keys(army).sort(), ['armyId', 'armyNum', 'pos']);
    }
  }
  const wire = JSON.stringify(body);
  for (const forbidden of ['heroCap', 'skinId', 'presetHasHeroes', 'presetHeroIds']) {
    assert.equal(wire.includes(forbidden), false, `9487 不得泄漏 ${forbidden}`);
  }
}

test('sanitizeTeamUids：Int64 精确字符串、去重、取消勾选与空值过滤', () => {
  const raw = [
    { uid: long(UID_A), name: 'A' },
    { uid: UID_A, name: 'duplicate' },
    { uid: long(UID_B), name: 'B' },
    { uid: long(UID_C), name: 'off', on: false },
    { uid: '', name: 'empty' },
    null,
  ];
  assert.deepEqual(sanitizeTeamUids(raw), [
    { uid: UID_A, name: 'A', on: true },
    { uid: UID_B, name: 'B', on: true },
  ]);
  assert.notEqual(sanitizeTeamUids(raw)[0].uid, String(Number(UID_A)));
  assert.deepEqual(sanitizeTeamUids(null), []);
});

test('sanitizeTeamPresets：固定三槽、1~8 归一、空槽补零且保留重复', () => {
  assert.deepEqual(sanitizeTeamPresets(['2.9', 'bad', 9, 1]), [2, 0, 0]);
  assert.deepEqual(sanitizeTeamPresets([3, 3, 8]), [3, 3, 8]);
  assert.deepEqual(sanitizeTeamPresets([0, -1, 1.8]), [0, 0, 1]);
  assert.deepEqual(sanitizeTeamPresets(null), [0, 0, 0]);
});

test('teamMarchPayload：只投影线上字段并丢弃英雄/皮肤/预设内部字段', () => {
  const payload = teamMarchPayload({
    armyList: [{ pos: 1, armyId: 101, armyNum: 10, heroCap: 2, skinId: 7, preset: 1 }],
    heroList: [11],
    trapList: [1],
    formation: 2,
    formationV2: 3,
    extraArmy: { armyId: 901, armyNum: 4, skinId: 8 },
    presetHasHeroes: true,
    presetHeroIds: [11],
  });
  assert.deepEqual(payload, {
    marchType: 172,
    armyList: [{ pos: 1, armyId: 101, armyNum: 10 }],
    armyListNew: [{ pos: 1, armyId: 101, armyNum: 10 }],
    heroList: [11],
    trapList: [],
    formation: 2,
    formationV2: 3,
    extraArmy: { armyId: 901, armyNum: 4 },
  });
  assert.deepEqual(teamMarchPayload({ armyListNew: [], armyList: [{ armyId: 1 }] }).armyList, []);
});

test('battlePreset.recalcMany：三槽一次批量调用并显式 checkMarch=false', (t) => {
  const calls = [];
  const instance = {
    checkPreMarchExtraList(entries, options) {
      calls.push({ entries, options });
      entries[0].armyInfo[0].num = 7;
      return entries;
    },
  };
  t.mock.method(game, 'get', (name) =>
    name === 'MarchStorageController'
      ? { MarchStorageController: { getInstance: () => instance } }
      : null,
  );
  reprobe('MarchStorageController.instance');
  try {
    const entries = [
      { index: 0, armyInfo: [{ armyId: 101, num: 10, pos: 0 }] },
      { index: 1, armyInfo: [{ armyId: 102, num: 20, pos: 0 }] },
      { index: 2, armyInfo: [{ armyId: 101, num: 10, pos: 0 }] },
    ];
    assert.equal(battlePreset.recalcMany(entries, false), entries);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].entries, entries);
    assert.deepEqual(calls[0].options, { checkMarch: false });
    assert.equal(entries[0].armyInfo[0].num, 7);
    assert.deepEqual(battlePreset.recalcMany([], false), []);
    assert.equal(calls.length, 1, '空数组不得调用游戏重算器');
  } finally {
    t.mock.restoreAll();
    reprobe('MarchStorageController.instance');
  }
});

test('Battle.buildMany：保留三槽顺序与重复预设，一次重算且不污染原预设', (t) => {
  const { raws, recalc } = stubBattlePresets(t);
  const plan = new Battle().plan().presets([1, 2, 1]);
  const plans = plan.buildMany();
  assert.equal(plans.length, 3);
  assert.deepEqual(
    plans.map((p) => p.armyListNew[0].armyId),
    [101, 102, 101],
  );
  assert.deepEqual(
    plans.map((p) => p.armyListNew[0].armyNum),
    [11, 22, 13],
  );
  assert.equal(recalc.mock.callCount(), 1);
  assert.deepEqual(recalc.mock.calls[0].arguments[1], false);
  assert.deepEqual(
    recalc.mock.calls[0].arguments[0].map((entry) => entry.index),
    [0, 1, 2],
  );
  assert.deepEqual(
    raws.map((raw) => raw.Armys[0].Num),
    [10, 20, 30],
  );
  assert.equal(plan.build().armyListNew.length, 0, '多槽计划不得退化成单槽误发');
  assertMarchProjection({ marchList: plans.map(teamMarchPayload) });
});

test('Battle.buildMany：重算不可用时 fail closed，不降级拼接三份满编', (t) => {
  const { recalc } = stubBattlePresets(t, () => null);
  assert.deepEqual(new Battle().plan().presets([1, 2, 3]).buildMany(), []);
  assert.equal(recalc.mock.callCount(), 1);
});

test('队长只审批勾选 UID；已加入 applicants 下一轮不再重复审批', async (t) => {
  const team = ownTeam('920000000000000101', '180000000000101');
  team.member.push({ uid: long(MEMBER), sendTroops: false });
  const rows = [
    { uid: long(UID_A), name: 'not selected' },
    { uid: long(MEMBER), name: 'already joined' },
    { uid: long(UID_B), name: 'selected' },
  ];
  const rig = await boot(t, {
    context: { ok: true, team, selfUid: SELF, leaderUid: SELF },
    cfg: {
      mode: 'leader',
      uids: [
        { uid: UID_A, name: 'not selected', on: false },
        { uid: MEMBER, name: 'already joined', on: true },
        { uid: UID_B, name: 'selected', on: true },
      ],
    },
    handlers: {
      [P.applyList]: { ok: true, code: 0, data: { apply: rows } },
      [P.approve]: OK,
    },
  });
  assert.equal(cmds(rig, P.approve).length, 1);
  assert.equal(cmds(rig, P.approve)[0].body.uid, rows[2].uid, '审批透传原 Int64 对象');
  assert.deepEqual(cmds(rig, P.approve)[0].body, { uid: rows[2].uid, op: 1 });

  team.member.push({ uid: rows[2].uid, sendTroops: false });
  await rig.step(60000);
  assert.equal(cmds(rig, P.approve).length, 1, '已加入成员不得重复审批');
  assert.equal(cmds(rig, P.create).length, 0);
  assert.equal(cmds(rig, P.apply).length, 0);
});

test('协议门控按模式与派兵开关取用：无关协议缺失不阻断队长审批', async (t) => {
  const team = ownTeam('920000000000000111', '180000000000111');
  const rig = await boot(t, {
    context: { ok: true, team, selfUid: SELF, leaderUid: SELF },
    protocols: { ...P, teams: 0, apply: 0, march: 0 },
    handlers: {
      [P.applyList]: { ok: true, code: 0, data: { apply: [{ uid: long(MEMBER) }] } },
      [P.approve]: OK,
    },
  });
  assert.equal(cmds(rig, P.approve).length, 1);
});

test('队长审批记账随权威名单收敛：队员离队后重新申请可再次审批', async (t) => {
  const team = ownTeam('920000000000000109', '180000000000109');
  const rows = [{ uid: long(MEMBER) }];
  const rig = await boot(t, {
    context: { ok: true, team, selfUid: SELF, leaderUid: SELF },
    handlers: {
      [P.applyList]: { ok: true, code: 0, data: { apply: rows } },
      [P.approve]: OK,
    },
  });
  assert.equal(cmds(rig, P.approve).length, 1);

  rows.length = 0; // 权威名单已无该申请，成员快照也尚未同步：旧审批键应收敛
  await rig.step(60000);
  assert.equal(cmds(rig, P.approve).length, 1);

  rows.push({ uid: long(MEMBER) }); // 模拟离队后重新申请
  await rig.step(60000);
  assert.equal(cmds(rig, P.approve).length, 2, '重新申请不应被上一次审批永久屏蔽');
});

test('队员只申请白名单队长，跳过 applied/full 且下轮不重复申请', async (t) => {
  const teams = [
    { id: 'team-unselected', uid: long(UID_A), members: 0, maxMembers: 4 },
    { id: 'team-applied', uid: long(UID_B), members: 1, maxMembers: 4, applied: true },
    { id: 'team-full', uid: long(UID_C), members: 4, maxMembers: 4 },
    { id: 'team-target', uid: long(UID_D), members: 1, maxMembers: 4 },
    { id: 'team-self', uid: long(SELF), members: 1, maxMembers: 4 },
  ];
  const rig = await boot(t, {
    cfg: {
      mode: 'member',
      uids: [UID_B, UID_C, UID_D].map((uid) => ({ uid, name: uid, on: true })),
    },
    handlers: {
      [P.info]: { ok: true, code: 0, data: {} },
      [P.teams]: { ok: true, code: 0, data: { team: teams } },
      [P.apply]: OK,
    },
  });
  assert.deepEqual(
    rig.sent.map((row) => row.cmd),
    [P.info, P.teams, P.apply],
  );
  assert.deepEqual(cmds(rig, P.apply)[0].body, { teamId: 'team-target', op: 1 });

  teams[3].applied = false; // 模拟 applied 推送丢失后的旧列表
  await rig.step(1200);
  assert.equal(cmds(rig, P.apply).length, 1, '已申请闩应跨轮保留');
  assert.equal(cmds(rig, P.create).length, 0);
});

test('无队伍先查 info 再 create；create 超时后宽限期内不立即重建', async (t) => {
  const create = deferred();
  const rig = await boot(t, {
    handlers: {
      [P.info]: { ok: true, code: 0, data: {} },
      [P.create]: create.promise,
    },
  });
  assert.deepEqual(
    rig.sent.map((row) => row.cmd),
    [P.info, P.create],
  );
  create.resolve({ ok: false, code: -1, reason: 'timeout' });
  await flush();
  await rig.step(2000);
  await rig.step(2000);
  assert.equal(cmds(rig, P.create).length, 1);
  assert.equal(cmds(rig, P.info).length, 3, '每次对账都必须先读权威 info');
  assert.equal(cmds(rig, P.teams).length, 0);
});

test('已在队伍不重新 create/apply；队长切队员模式亦不越权申请', async (t) => {
  const team = ownTeam('920000000000000102', '180000000000102');
  const rig = await boot(t, {
    context: { ok: true, team, selfUid: SELF, leaderUid: SELF },
    handlers: { [P.applyList]: { ok: true, code: 0, data: { apply: [] } } },
  });
  assert.deepEqual(
    rig.sent.map((row) => row.cmd),
    [P.applyList],
  );

  rig.cfg.mode = 'member';
  rig.cfg.uids = [{ uid: UID_B, name: 'leader', on: true }];
  rig.context.team = {
    id: long('920000000000000103'),
    uid: long(UID_B),
    member: [{ uid: long(SELF), sendTroops: false }],
  };
  await rig.step(60000);
  assert.equal(cmds(rig, P.info).length, 0);
  assert.equal(cmds(rig, P.create).length, 0);
  assert.equal(cmds(rig, P.apply).length, 0);
  assert.equal(cmds(rig, P.march).length, 0);
});

test('teamActive=false（秘境战场内）不查 info/不写包；离开战场恢复', async (t) => {
  let active = false;
  const rig = await boot(t, { teamActive: () => active });
  await rig.step(6000);
  assert.equal(rig.sent.length, 0, '战场内队伍已定型：info/建队/审批/派兵全部空转');
  active = true;
  await rig.wake();
  assert.equal(cmds(rig, P.info).length, 1, '离开战场后首轮先读权威 info');
});

test('autoMarch 关闭时不发 9487，也不进入多槽重算', async (t) => {
  const { recalc } = stubBattlePresets(t);
  const rig = await boot(t, {
    context: {
      ok: true,
      team: ownTeam('920000000000000104', '180000000000104'),
      selfUid: SELF,
      leaderUid: SELF,
    },
    cfg: { mode: 'leader', autoMarch: false, presets: [1, 2, 3] },
  });
  assert.equal(cmds(rig, P.march).length, 0);
  assert.equal(recalc.mock.callCount(), 0);
});

test('sendTroops=true 表示已派兵，不发 9487 也不进入多槽重算', async (t) => {
  const { recalc } = stubBattlePresets(t);
  const rig = await boot(t, {
    context: {
      ok: true,
      team: ownTeam('920000000000000105', '180000000000105', true),
      selfUid: SELF,
      leaderUid: SELF,
    },
    cfg: { mode: 'leader', autoMarch: true, presets: [1, 2, 3] },
  });
  assert.equal(cmds(rig, P.march).length, 0);
  assert.equal(recalc.mock.callCount(), 0);
});

test('任一预设有英雄无兵时整单不发，避免已重算额度与部分队列落单', async (t) => {
  const { raws } = stubBattlePresets(t);
  raws[1].Armys = [];
  const rig = await boot(t, {
    context: {
      ok: true,
      team: ownTeam('920000000000000110', '180000000000110'),
      selfUid: SELF,
      leaderUid: SELF,
    },
    cfg: { mode: 'leader', autoMarch: true, presets: [1, 2] },
    handlers: { [P.march]: OK },
  });
  assert.equal(cmds(rig, P.march).length, 0);
});

test('成功 9487 发三槽纯投影；sendTroops 仍 false 时跨轮与引擎重建不重发', async (t) => {
  stubBattlePresets(t);
  const rig = await boot(t, {
    context: {
      ok: true,
      team: ownTeam('920000000000000106', '180000000000106'),
      selfUid: SELF,
      leaderUid: SELF,
    },
    cfg: { mode: 'leader', autoMarch: true, presets: [1, 2, 3] },
    handlers: { [P.march]: OK },
  });
  assert.equal(cmds(rig, P.march).length, 1);
  assert.equal(cmds(rig, P.march)[0].options.protocol, 'send');
  assertMarchProjection(cmds(rig, P.march)[0].body);

  await rig.step(60000);
  assert.equal(cmds(rig, P.march).length, 1, '成功闩应挡住 sendTroops 滞留 false 的下一轮');

  rig.engine.stop();
  const restarted = startEngine(t, rig);
  await flush();
  assert.equal(cmds(rig, P.march).length, 1, '成功闩必须跨 TeamEngine 重建保留');
  restarted.engine.stop();
});

test('9487 超时不盲重发；同一轮次下轮仍 false 也只等推送对账', async (t) => {
  stubBattlePresets(t);
  const rig = await boot(t, {
    context: {
      ok: true,
      team: ownTeam('920000000000000107', '180000000000107'),
      selfUid: SELF,
      leaderUid: SELF,
    },
    cfg: { mode: 'leader', autoMarch: true, presets: [1, 2, 3] },
    handlers: { [P.march]: { ok: false, code: -1, reason: 'timeout' } },
  });
  assert.equal(cmds(rig, P.march).length, 1);
  await rig.step(60000);
  assert.equal(cmds(rig, P.march).length, 1);
});

test('pause/stop 后迟到的 info/applyList 结果不再触发 create/approve 写请求', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  const info = deferred();
  const paused = mkRig({ handlers: { [P.info]: info.promise } });
  const first = startEngine(t, paused);
  await flush();
  assert.deepEqual(
    paused.sent.map((row) => row.cmd),
    [P.info],
  );
  paused.setAlive(false); // reactor pause 的 alive 语义
  info.resolve({ ok: true, code: 0, data: {} });
  await flush();
  assert.equal(cmds(paused, P.create).length, 0, 'pause 后迟到 info 不得建队');
  first.engine.stop();

  const applyList = deferred();
  const team = ownTeam('920000000000000108', '180000000000108');
  const stopped = mkRig({
    context: { ok: true, team, selfUid: SELF, leaderUid: SELF },
    handlers: { [P.applyList]: applyList.promise },
  });
  const second = startEngine(t, stopped);
  await flush();
  assert.deepEqual(
    stopped.sent.map((row) => row.cmd),
    [P.applyList],
  );
  second.engine.stop();
  applyList.resolve({ ok: true, code: 0, data: { apply: [{ uid: long(MEMBER) }] } });
  await flush();
  assert.equal(cmds(stopped, P.approve).length, 0, 'stop 后迟到 applyList 不得审批');
});

// 真实 teamContext 门控契约：假 PabController 驱动，不经 teamContext stub。
// 组队协议是 TES/V1 族（9475-9487），仅联盟秘境 type=1、state 3（组队窗口）、活动未结束（endTime）
// 且未过 currStageEndTimeMs 才放行；state 1（休赛）/2（匹配中）/4（战斗中）/5（本场结束）与普通秘境 type=0 均不放行。
test('teamContext：仅 type=1 且 state 3、活动期内且未过阶段边界才放行', () => {
  const realGameGet = game.get;
  const myTeam = { id: long('7001'), uid: long(SELF), member: [] };
  const fake = {
    myTeam,
    getV1RequestReplaceId: (id) => id,
  };
  let info = null;
  Object.defineProperty(fake, 'baseActivityInfo', { get: () => info });
  game.get = (name) => {
    if (name === 'PabController') return { __esModule: true, default: { getInstance: () => fake } };
    if (name === 'DataCenter') return { DATA: { UserData: { UID: long(SELF) } } };
    return realGameGet ? realGameGet(name) : null;
  };
  reprobe('PabController');
  const now = Date.now();
  try {
    for (const row of [
      { type: 1, state: 3, end: now + 3600e3, stage: now + 600e3, ok: true },
      { type: 1, state: 2, end: now + 3600e3, stage: now + 600e3, ok: false, why: '匹配中不放行' },
      { type: 1, state: 1, end: now + 3600e3, stage: now + 600e3, ok: false },
      { type: 1, state: 4, end: now + 3600e3, stage: now + 600e3, ok: false },
      { type: 1, state: 5, end: now + 3600e3, stage: 0, ok: false },
      { type: 1, state: 3, end: now - 1000, stage: now + 600e3, ok: false, why: '活动已结束' },
      { type: 1, state: 3, end: now + 3600e3, stage: now - 1000, ok: false, why: '阶段边界已过' },
      { type: 0, state: 3, end: now + 3600e3, stage: now + 600e3, ok: false },
      { type: 2, state: 3, end: now + 3600e3, stage: now + 600e3, ok: false },
    ]) {
      info = {
        type: row.type,
        state: row.state,
        startTimeMs: now - 7200e3,
        endTime: row.end,
        currStageEndTimeMs: row.stage,
        battleTimeMsList: [row.end],
      };
      const tc = secretRealm.teamContext();
      assert.equal(tc.ok, row.ok, `type=${row.type} state=${row.state} ${row.why || ''}`);
      assert.equal(secretRealm.activityState(), row.state, '面板可用性读同一份活动阶段');
      assert.equal(tc.type, row.type);
      assert.equal(tc.state, row.state);
      // Int64 只经 String 比较：Long 桩的 toNumber 抛错，任何 Number 化都会炸
      assert.equal(tc.selfUid, SELF);
      assert.equal(tc.leaderUid, SELF);
      assert.equal(tc.team, myTeam);
    }

    // subpack2 未接管（getInstance 返回 null）：静默不放行，不抛错
    game.get = (name) =>
      name === 'PabController'
        ? { __esModule: true, default: { getInstance: () => null } }
        : realGameGet
          ? realGameGet(name)
          : null;
    reprobe('PabController');
    const none = secretRealm.teamContext();
    assert.equal(none.ok, false);
    assert.equal(none.type, 0);
    assert.equal(none.team, null);
    assert.equal(secretRealm.activityState(), null, '实例未接管：无从判定');
  } finally {
    game.get = realGameGet;
    reprobe('PabController');
  }
});

// 活动期/窗口节拍：与游戏 PabActivityTimeBar 同范式——快照缺失/过期/刚跨边界才补拉 9470，
// 其余时间睡到 currStageEndTimeMs（封顶 6h），不按 2s 拍空转。
test('活动快照缺失时按 {uid} 拉 9470，落地后睡到 stageEnd 不再逐拍重拉', async (t) => {
  const rig = await boot(t, {
    context: { ok: false, team: null, selfUid: SELF, state: 1 },
    protocols: { ...P, infoGet: 9470, pushInfo: 21538 },
    handlers: {
      [9470]: () => ({
        ok: true,
        code: 0,
        data: {
          info: {
            type: 1,
            state: 1,
            startMs: Date.now() - 3600e3,
            endMs: Date.now() + 7200e3,
            fightMs: 0,
            stageEndMs: Date.now() + 600e3,
            battlesMs: [],
            prepareSec: 1800,
            fightDurSec: 3300,
          },
        },
      }),
    },
  });
  assert.equal(cmds(rig, 9470).length, 1, '首拍快照缺失应补拉一次');
  assert.deepEqual(cmds(rig, 9470)[0].body, { uid: SELF });
  assert.equal(cmds(rig, P.info).length, 0, '窗口外不得发 9475 等组队读包');

  await rig.step(599000);
  assert.equal(cmds(rig, 9470).length, 1, 'stageEnd 前不重拉');
  await rig.step(1000);
  assert.equal(cmds(rig, 9470).length, 2, '到点边界补拉一次，由新 stageEnd 重算长睡');
  assert.equal(cmds(rig, P.info).length, 0);
});

test('开战前 5 分钟停写：不再扫列表/申请，睡到窗口边界', async (t) => {
  const rig = await boot(t, {
    cfg: { mode: 'member', uids: [{ uid: UID_B, name: 'B', on: true }] },
    context: { ok: false, team: null, selfUid: SELF },
  });
  const now = Date.now();
  rig.snapshotRef.value = {
    type: 1,
    state: 3,
    startMs: now - 3600e3,
    endMs: now + 3600e3,
    fightMs: now + 120e3,
    stageEndMs: now + 120e3,
    battlesMs: [now + 120e3],
    prepareSec: 1800,
    fightDurSec: 3300,
  };
  rig.context.ok = true;
  await rig.wake();
  assert.equal(rig.sent.length, 0, '止损窗内不得发 9475/9476/9478');
});

test('队员 9476 无可加入队伍：主动退避 5s→10s→15s（固定抖动系数）', async (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const rig = await boot(t, {
    cfg: { mode: 'member', uids: [{ uid: UID_B, name: 'B', on: true }] },
    handlers: {
      [P.info]: { ok: true, code: 0, data: {} },
      [P.teams]: { ok: true, code: 0, data: { team: [] } },
    },
  });
  assert.deepEqual(
    rig.sent.map((row) => row.cmd),
    [P.info, P.teams],
  );
  await rig.step(4999);
  assert.equal(cmds(rig, P.teams).length, 1, '首档退避 5s 内不重扫');
  await rig.step(1);
  assert.equal(cmds(rig, P.teams).length, 2);
  await rig.step(9999);
  assert.equal(cmds(rig, P.teams).length, 2, '第二档 10s 内不重扫');
  await rig.step(1);
  assert.equal(cmds(rig, P.teams).length, 3);
  await rig.step(14999);
  assert.equal(cmds(rig, P.teams).length, 3, '第三档 15s 内不重扫');
  await rig.step(1);
  assert.equal(cmds(rig, P.teams).length, 4);
});

test('队长兜底 60s 轮询 + 21511 申请推送即时唤醒', async (t) => {
  const team = ownTeam('920000000000000112', '180000000000112');
  const rows = [];
  const rig = await boot(t, {
    context: { ok: true, team, selfUid: SELF, leaderUid: SELF },
    handlers: {
      [P.applyList]: () => ({ ok: true, code: 0, data: { apply: rows.slice() } }),
      [P.approve]: OK,
    },
  });
  assert.equal(cmds(rig, P.applyList).length, 1);

  rows.push({ uid: long(MEMBER) });
  await rig.step(59000);
  assert.equal(cmds(rig, P.applyList).length, 1, '60s 兜底前不轮询');
  await rig.step(1000);
  assert.equal(cmds(rig, P.applyList).length, 2, '60s 到点兜底轮询');
  assert.equal(cmds(rig, P.approve).length, 1);

  rows.push({ uid: long(UID_B) });
  rig.cfg.uids.push({ uid: UID_B, name: 'B', on: true });
  rig.pushes.get(P.pushApply)();
  await flush();
  assert.equal(cmds(rig, P.applyList).length, 3, '申请推送应立即唤醒对账');
  assert.equal(cmds(rig, P.approve).length, 2, '新申请人不需等满 60s');
});
