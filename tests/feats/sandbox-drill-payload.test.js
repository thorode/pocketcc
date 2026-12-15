// 沙盘演习静默载荷口径回归：arena PVE 是快照战斗，出征队列**不排除已外派单位**。
// 原生证据：ArenaTablePvePanel 取兵走 getAttackerMyArmys(!1,!1)（Normal 即收、不看 March）；
// 英雄选择器因 ARENA_PVE_BATTLE ∈ enableAllHeroBattleTypes 取 getHeroAll()；
// 对应重算 checkPreMarchExtraList({checkMarch:false})。桩法同 tests/core/battle-refill.test.js：
// 先挂 globalThis.__require 假游戏模块，再动态 import（probe 成功即缓存）。
import { test, beforeEach } from 'node:test';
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

/**
 * 假游戏态：预设一份 1 格兵 + 1 英雄；marched 标记已外派。
 * 口径差异只在重算器：checkMarch=true → 外派兵/英雄被剔；false → 全量池放行。
 */
const world = {
  presets: [],
  cellCap: 100,
  /** @type {Object<number, boolean>} armyId → 是否已外派（行军中） */
  marched: {},
};

const presetCtl = {
  getPreMarchByIndex(index) {
    return world.presets[index] || null;
  },
};

const userDataShell = {
  FunctionOn() {
    return true;
  },
};

const dataCenterShell = {
  get DATA() {
    return { UserData: userDataShell };
  },
};

const heroCtlShell = {
  /** 可派遣（未外派）英雄；空 = 全部在外 */
  getHaveHeroCanMarchList() {
    return [];
  },
  /** 全量英雄（arena 口径） */
  getHeroAll() {
    return [{ Id: 1, _id: 1 }];
  },
};

/**
 * 重算器假实现：checkMarch=true 时已外派兵整格被剔、heroIds 截断为可派名单；
 * checkMarch=false（arena 口径）时不看外派，按格容量发满。
 */
const marchStorageShell = {
  checkPreMarchExtraList(entries, opts) {
    const checkMarch = !opts || opts.checkMarch !== false;
    entries.forEach((entry) => {
      if (checkMarch) entry.heroIds = (entry.heroIds || []).filter(() => false);
      const out = [];
      (entry.armyInfo || []).forEach((a) => {
        if ((a.num | 0) <= 0) return;
        if (checkMarch && world.marched[a.armyId]) return;
        out.push({
          armyId: a.armyId,
          num: Math.min(world.cellCap, 100),
          pos: a.pos,
          heroCap: a.heroCap || 0,
        });
      });
      entry.armyInfo = out;
    });
  },
};

globalThis.__require = function (name) {
  switch (name) {
    case 'PresetMarchController':
      return { default: { instance: presetCtl } };
    case 'DataCenter':
      return dataCenterShell;
    case 'HeroController':
      return { HeroController: { getInstance: () => heroCtlShell } };
    case 'MarchStorageController':
      return { MarchStorageController: { getInstance: () => marchStorageShell } };
    case 'TableManager':
      return { TABLE: { getTableDataById: () => null } };
    case 'TableName':
      return { TableName: {} };
    case 'GameDefine':
      return { FunctionKey: {} };
    default:
      return null;
  }
};

const { sandboxArena } = await import('../../extension/src/feats/player/sandbox-drill/api.js');

beforeEach(() => {
  world.marched = {};
  world.presets = [
    {
      Armys: [{ ArmyId: 11, Num: 50, Pos: 0 }],
      HeroIds: [1],
      extraArmy: null,
    },
  ];
});

test('预设兵与英雄全部外派：buildChallenge 仍产出载荷（不判 empty-army/empty-heroes）', () => {
  world.marched = { 11: true };
  const r = sandboxArena.buildChallenge({ presetIndex: 1, enemyType: 101 });
  assert.equal(r.ok, true);
  assert.equal(r.body.armyListNew.length, 1);
  assert.equal(r.body.armyListNew[0].armyId, 11);
  assert.deepEqual(r.body.heroList, [1]);
});

test('对照：排除在途口径会剔光外派兵/英雄（旧行为即“不打”的根因）', async () => {
  world.marched = { 11: true };
  const { Battle } = await import('../../extension/src/core/battle.js');
  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, []);
  assert.deepEqual(d.heroList, []);
});
