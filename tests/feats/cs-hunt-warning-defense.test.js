// 夺宝奇兵预警式防御回归：readTeam/readState 队伍快照必须含 maxMemberPower（否则 901 侦察提前返回）、
// 630 PLAYER_INFO 战力取顶层 data.power（非 playerInfo JSON），以及 FlowEngine 预警防御链路能选中动态隐形(10)。
import { test, after } from 'node:test';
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

const MY_UID = '14179309129759';
const SERVER_SEC = 1797534000;
const TREASURE_ID = '4978057432558363651';
const dataCenterModule = {
  DATA: {
    ServerTime: SERVER_SEC,
    UserData: { UID: MY_UID },
  },
};
let ctrlInstance = null;
class FakeCSHuntController {
  static getInstance() {
    return ctrlInstance;
  }
}
globalThis.__require = (name) => {
  if (name === 'DataCenter') return dataCenterModule;
  if (name === 'CSHuntController') return { CSHuntController: FakeCSHuntController };
  return null;
};
after(() => {
  delete globalThis.__require;
});

await import('../../extension/src/core/game-api.js');
const { csHunt } = await import('../../extension/src/feats/activity/cs-hunt/api.js');
const { parsePlayerPower } =
  await import('../../extension/src/feats/activity/cs-hunt/engine-team.js');
const { FlowEngine } = await import('../../extension/src/feats/activity/cs-hunt/engine-flow.js');
const { HUNT_STATUS, REQ_HUNT_INFO, REQ_SKILL_BACKPACK_OPEN, REQ_SKILL_USE, SKILL_STEALTH } =
  await import('../../extension/src/feats/activity/cs-hunt/constants.js');

const rawTeam = {
  id: TREASURE_ID,
  uid: MY_UID,
  cfg: 1,
  status: 3,
  treasureId: TREASURE_ID,
  member: [
    { uid: MY_UID, power: 48063926, marchId: '504401' },
    { uid: '15975738020146', power: 19648714, marchId: '0' },
    { uid: '15597749637360', power: 44596409, marchId: '504402' },
    { uid: '15591945081072', power: '46981983', marchId: '504403' },
  ],
  readyMember: [{ uid: MY_UID }],
  readyStartTimeMill: 1797534000000,
  marchStartTimeMill: 1797534000000,
  marchArriveTimeMill: 1797534180000,
  marchReturnArriveTimeMill: 1797535000000,
};

test('readTeam 与 readState().team 同形且都计算 maxMemberPower', () => {
  ctrlInstance = {
    team: rawTeam,
    csHuntInfo: {
      treasureId: TREASURE_ID,
      round: 6,
      status: 2,
      tInfo: { sid: 3333, x: 100, y: 200 },
      eventInfo: null,
    },
    open: 1,
    huntCount: 2,
    lastRecoverTimeMill: 0,
    lastRound: false,
    isOpenCSTeamHunt: () => true,
  };
  const fromTeam = csHunt.readTeam(rawTeam);
  const st = csHunt.readState();
  assert.equal(fromTeam.maxMemberPower, 48063926);
  assert.equal(st.team.maxMemberPower, 48063926);
  assert.deepEqual(fromTeam, st.team);
  assert.equal(fromTeam.selfMarchId, '504401');
  assert.equal(fromTeam.marchedCount, 3);
  assert.equal(fromTeam.memberCount, 4);

  assert.equal(csHunt.readTeam({ id: '1', member: [{ uid: '2' }] }).maxMemberPower, 0);
  assert.equal(csHunt.readTeam({ id: '1' }).maxMemberPower, 0);
  assert.equal(csHunt.readTeam(null), null);
});

test('parsePlayerPower：取 630 应答顶层 data.power，顶层缺失回退 playerInfo.power', () => {
  const realAck = {
    uid: '12838661689164',
    power: 68412616,
    armyPower: 1.9296887294744667e36,
    playerInfo: JSON.stringify({ nationalflag: 48, username: '書院龍行龘龘' }),
  };
  assert.equal(parsePlayerPower(realAck), 68412616);
  assert.equal(parsePlayerPower(JSON.stringify(realAck)), 68412616);
  assert.equal(parsePlayerPower({ playerInfo: JSON.stringify({ power: 12345 }) }), 12345);
  assert.equal(parsePlayerPower({ playerInfo: { power: 678 } }), 678);
  for (const bad of [null, undefined, {}, '{bad json', { power: 'abc', playerInfo: 'bad' }]) {
    assert.equal(parsePlayerPower(bad), 0);
  }
});

test('预警式防御：队伍战力/敌战力均可用时发 901 侦察并按 ETA 选动态隐形(10)', async () => {
  ctrlInstance = {
    team: rawTeam,
    csHuntInfo: {
      treasureId: TREASURE_ID,
      round: 6,
      status: 1,
      tInfo: { sid: 3333, x: 100, y: 200 },
      eventInfo: null,
    },
    open: 1,
    huntCount: 2,
    lastRecoverTimeMill: 0,
    lastRound: false,
    isOpenCSTeamHunt: () => true,
  };
  const team = csHunt.readTeam(rawTeam);
  const polls = [];
  const powerQueries = [];
  const calls = [];
  const enemyAck = {
    uid: '12838661689164',
    power: 68412616,
    playerInfo: JSON.stringify({ nationalflag: 48, username: 'enemy' }),
  };
  const enemyMarch = {
    marchId: '7712345',
    uid: '12838661689164',
    marchType: 138,
    state: 1,
    target: { tx: 100, ty: 200 },
    marchArrive: String(SERVER_SEC * 1000 + 30000),
  };
  const host = {
    alive: () => true,
    cfg: () => ({ mode: 'main', targetMemberNum: 5, skillPool: [], luckyRewards: {} }),
    team: () => team,
    isLeader: () => true,
    sendPB: async (cmd, inner) => {
      calls.push({ cmd: cmd, inner: inner });
      if (cmd === REQ_SKILL_BACKPACK_OPEN) {
        return {
          ok: true,
          code: 0,
          payload: {
            crossTreasureSkillBackpackOpen: {
              skillBackpack: {
                personalSkillInfoList: [],
                teamSkillInfoList: [{ skillSpecId: SKILL_STEALTH }],
                skillPendingEffectInfoList: [],
              },
            },
          },
        };
      }
      if (cmd === REQ_SKILL_USE) {
        return {
          ok: true,
          code: 0,
          payload: {
            crossTreasureSkillUse: {
              skillSpecId: inner.skillSpecId,
              skillBackpack: {
                personalSkillInfoList: [],
                teamSkillInfoList: [],
                skillPendingEffectInfoList: [{ skillSpecId: inner.skillSpecId }],
              },
            },
          },
        };
      }
      return { ok: true, code: 0, payload: {} };
    },
    onWake: () => {},
    worldMarches: async (x, y, k) => {
      polls.push({ x: x, y: y, k: k });
      return [enemyMarch];
    },
    playerPower: async (uidStr) => {
      powerQueries.push(uidStr);
      return parsePlayerPower(enemyAck);
    },
    chat: { send: async () => ({ ok: true }), normalize: () => null },
  };

  const flow = new FlowEngine(host);
  flow.onHuntInfo({ status: HUNT_STATUS.MARCHING, round: 1, eventInfo: null });
  await flow.tick();

  assert.deepEqual(polls, [{ x: 100, y: 200, k: 3333 }], '应向 tInfo 所在服 3333 拉 901');
  assert.deepEqual(powerQueries, ['12838661689164']);
  const uses = calls.filter((c) => c.cmd === REQ_SKILL_USE);
  assert.equal(uses.length, 1);
  assert.equal(uses[0].inner.skillSpecId, SKILL_STEALTH);
  assert.ok(calls.some((c) => c.cmd === REQ_HUNT_INFO));
});
