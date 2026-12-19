// source-of-war attackOnce 英雄闸回归：planner（MarchPlan，heroStatus 在它身上）与 build() 投影出的 MarchData 分离，
// heroStatus 误调在 MarchData 上会抛 TypeError 导致每分钟 attack flow threw、永远发不出 902
// （真机实证 14179309129759：04:34:20 起每分钟 warn attack flow threw. {}，全程无 902）。
// 桩法同 tests/core/battle-refill.test.js：先挂 globalThis.__require 假游戏模块，再动态 import；
// march 单例的 canMarch/list/attack 按用例替换，不触网。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const HEROES = [169, 174, 170];

/** 当前用例假游戏态（壳引用固定，状态由 resetWorld() 重置） */
const world = {
  presets: [],
  heroMarchable: [],
  heroCtl: null,
  tables: {},
  pool: {},
  armies: [],
  cellCap: 100,
  busyMarches: [],
  attackCalls: [],
};

const presetCtlShell = {
  getPreMarchByIndex(index) {
    return world.presets[index] || null;
  },
};

const tableShell = {
  getTableDataById(tableName, id) {
    const t = world.tables[tableName];
    return (t && t[String(id)]) || null;
  },
};

/** 重算器假实现：按传入数组序逐格扣池、发满到 cellCap；checkMarch=true 时 heroIds 截断为可派名单 */
const marchStorageShell = {
  checkPreMarchExtraList(entries, opts) {
    const checkMarch = !opts || opts.checkMarch !== false;
    const can =
      checkMarch && world.heroCtl
        ? new Set(world.heroCtl.getHaveHeroCanMarchList().map((h) => h && h._id))
        : null;
    entries.forEach((entry) => {
      const pool = Object.assign({}, world.pool);
      const out = [];
      (entry.armyInfo || []).forEach((a) => {
        if ((a.num | 0) <= 0) return;
        const avail = pool[a.armyId] | 0;
        if (avail <= 0) return;
        const take = Math.min(world.cellCap, avail);
        pool[a.armyId] = avail - take;
        out.push({ armyId: a.armyId, num: take, pos: a.pos, heroCap: a.heroCap || 0 });
      });
      entry.armyInfo = out;
      if (can) entry.heroIds = (entry.heroIds || []).filter((id) => can.has(id));
    });
  },
};

const userDataShell = {
  userArmyForEach(cb) {
    (world.armies || []).forEach((a) => cb(a));
  },
  getCanUseArmyLenByArmyId(id) {
    return world.pool[id] | 0;
  },
};

const dataCenterShell = {
  get DATA() {
    return { UserData: userDataShell };
  },
};

globalThis.__require = function (name) {
  switch (name) {
    case 'PresetMarchController':
      return { default: { instance: presetCtlShell } };
    case 'DataCenter':
      return dataCenterShell;
    case 'HeroController':
      return { HeroController: { getInstance: () => world.heroCtl } };
    case 'MarchStorageController':
      return { MarchStorageController: { getInstance: () => marchStorageShell } };
    case 'TableManager':
      return { TABLE: tableShell };
    case 'TableName':
      return { TableName: {} };
    default:
      return null;
  }
};

const { AttackFlow } = await import('../../extension/src/feats/player/source-of-war/attack.js');
const { march } = await import('../../extension/src/core/march.js');

const origMarch = { canMarch: march.canMarch, list: march.list, attack: march.attack };
afterEach(() => {
  march.canMarch = origMarch.canMarch;
  march.list = origMarch.list;
  march.attack = origMarch.attack;
});

function resetWorld() {
  world.presets = [
    {
      Armys: [
        { ArmyId: 901103, Num: 34, Pos: 2 },
        { ArmyId: 901103, Num: 33, Pos: 3 },
      ],
      HeroIds: HEROES.slice(),
      extraArmy: null,
    },
  ];
  world.heroMarchable = HEROES.map((id) => ({ _id: id }));
  world.heroCtl = { getHaveHeroCanMarchList: () => world.heroMarchable.slice() };
  world.tables = {};
  world.pool = { 901103: 100 };
  world.armies = [
    {
      ArmyId: 901103,
      Normal: true,
      CanBattle: true,
      Data: { type: 101, level: 5, power: 10, thor_group: 0, glorious_science_group: 0 },
    },
  ];
  world.cellCap = 100;
  world.busyMarches = [];
  world.attackCalls = [];
}

const BOSS = {
  bossId: 10000005,
  x: 415,
  y: 695,
  type: 0,
  costEnergy: 5,
  playerLevel: 0,
  finishTime: 0,
};

function makeFlow() {
  return new AttackFlow({
    getNet: () => ({ isSending: () => false }),
    getData: () => ({
      UserData: {
        Level: 100,
        getEnergy: () => ({ Point: 100 }),
      },
    }),
    getPresets: () => [1, 0, 0],
    alive: () => true,
  });
}

function stubMarch() {
  march.canMarch = () => true;
  march.list = async () => ({ ok: true, list: world.busyMarches });
  march.attack = async (opt) => {
    world.attackCalls.push(opt);
    return { ok: true, code: 0, data: {} };
  };
}

test('闸门全放行：heroStatus 走 MarchPlan 不抛错，正常发 902（marchType=298）', async () => {
  resetWorld();
  stubMarch();
  await makeFlow().attackOnce(BOSS);
  assert.equal(world.attackCalls.length, 1);
  assert.equal(world.attackCalls[0].marchType, 298);
  assert.deepEqual(world.attackCalls[0].data.heroList, HEROES);
});

test('856 显示预设英雄挂在未到家行军（夺宝 137）：不派 902、不抛错', async () => {
  resetWorld();
  stubMarch();
  world.busyMarches = [{ state: 20, raw: { heroStateInfo: { heroIds: HEROES } } }];
  await makeFlow().attackOnce(BOSS);
  assert.equal(world.attackCalls.length, 0);
});

test('本机可派名单缺英雄：heroStatus.missing 命中，不派 902、不抛错', async () => {
  resetWorld();
  stubMarch();
  world.heroMarchable = [{ _id: 169 }];
  await makeFlow().attackOnce(BOSS);
  assert.equal(world.attackCalls.length, 0);
});

test('本机可派名单英雄全无（heroList 空）：不派 902、不抛错', async () => {
  resetWorld();
  stubMarch();
  world.heroMarchable = [];
  await makeFlow().attackOnce(BOSS);
  assert.equal(world.attackCalls.length, 0);
});
