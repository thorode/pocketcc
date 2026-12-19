// battle.js「缺格补兵 autoFill / 英雄闸 heroStatus」单测（docs/core/battle.md §3.1/§5/§6 的可执行契约）。
// 覆盖：① 未调 autoFill 零回归；② 空缺格用本队军种最高级补满；③ 规格表缺失回落旧口径（默认排除雷神，
// allowThor 显式覆盖时参与）；④ 无英雄不设军种优先、按全局参考照常补；④b 预设推导封顶（军种内最高级、
// 顶部是雷神才补雷神、跨军种同受上限、无英雄用全局上限）；⑤ minimal 与满编快照不受影响；
// ⑥ heroStatus 可派差集五形态；
// ⑦ 军种投票（票数/平票比战力/再平按军种号）；⑧ 本队军种无兵跨军种兜底（cross=true）；
// ⑨ 预设 num<=0 的格不补；⑩ 多格空缺按 pos 升序定案且重复 build 结果确定。
// 桩法：先挂 globalThis.__require 假游戏模块，再动态 import battle.js——acl-engine 的 probe 成功即缓存、
// 失败自愈，故本文件共用一个可变 world（fake 壳引用固定，状态在每个用例开头 resetWorld()）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

/**
 * 当前用例的假游戏态。fake 模块壳的引用固定（probe 成功后页面级缓存），可变状态全挂在这里——
 * resetWorld() 换掉各字段即完成用例隔离。
 */
const world = {
  /** @type {object[]} PresetMarchController.getPreMarchByIndex 返回的预设 */
  presets: [],
  /** @type {object|null} HeroController.getInstance() 的返回值（null=控制器不可用） */
  heroCtl: null,
  /** @type {object[]} getHaveHeroCanMarchList() 的可派英雄（元素含 _id） */
  heroMarchable: [],
  /** @type {Object<string, Object<string, object>>} 配置表：表名 → {行 id → 行} */
  tables: {},
  /** @type {Object<number, number>} 兵池：armyId → 在家可派数（0=全部在外） */
  pool: {},
  /** @type {object[]} userArmyForEach 的部队清单 */
  armies: [],
  /** @type {Object<number, number>} 英雄战力：heroId → Power */
  heroPower: {},
  /** @type {number} 重算器单格容量（发满语义的上限） */
  cellCap: 100,
};

/** PresetMarchController.instance 形态的固定壳（读 world.presets） */
const presetCtlShell = {
  getPreMarchByIndex(index) {
    return world.presets[index] || null;
  },
};

/** TableManager.TABLE 形态的固定壳（读 world.tables） */
const tableShell = {
  getTableDataById(tableName, id) {
    const t = world.tables[tableName];
    return (t && t[String(id)]) || null;
  },
};

/**
 * 重算器假实现（checkPreMarchExtraList 语义）：兵池是**单次调用的局部副本**（重算只读、不改写游戏数据），
 * 按传入数组序逐格扣池、发满到格容量（min(cellCap, 可派数)），num<=0 / 可派 0 的条目被剔；
 * checkMarch=true 时把 heroIds 截断为可派名单。不自己排序——数组序就是 battle.js 承诺的 pos 升序。
 */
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
        if ((a.num | 0) <= 0) return; // 预设空格不参与重算（与游戏侧一致，整条被剔）
        const avail = pool[a.armyId] | 0;
        if (avail <= 0) return; // 该兵种全部在外 → 整格被剔
        const take = Math.min(world.cellCap, avail);
        pool[a.armyId] = avail - take;
        out.push({ armyId: a.armyId, num: take, pos: a.pos, heroCap: a.heroCap || 0 });
      });
      entry.armyInfo = out;
      if (can) entry.heroIds = (entry.heroIds || []).filter((id) => can.has(id));
    });
  },
};

/** DataCenter.DATA.UserData 的固定壳（读 world；Heros 每次现组装，模拟游戏实时读） */
const userDataShell = {
  userArmyForEach(cb) {
    (world.armies || []).forEach((a) => cb(a));
  },
  getCanUseArmyLenByArmyId(id) {
    return world.pool[id] | 0;
  },
  get Heros() {
    const out = {};
    Object.keys(world.heroPower).forEach((id) => {
      out[id] = { Power: world.heroPower[id] };
    });
    return out;
  },
};

const dataCenterShell = {
  get DATA() {
    return { UserData: userDataShell };
  },
};

// 先布桩、后动态 import：battle.js 的 acl 依赖在调用时经 __require 取模块（probe 成功会缓存引用）。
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

const { Battle } = await import('../../extension/src/core/battle.js');

/** 重置假游戏态（用例隔离） */
function resetWorld() {
  world.presets = [];
  world.heroMarchable = [];
  world.heroCtl = { getHaveHeroCanMarchList: () => world.heroMarchable.slice() };
  world.tables = {};
  world.pool = {};
  world.armies = [];
  world.heroPower = {};
  world.cellCap = 100;
}

/**
 * 造一条 userArmyForEach 部队对象（Normal && CanBattle 的三军种部队）。
 * @param {number} armyId 兵种 id
 * @param {{type?:number, level?:number, power?:number, thor?:boolean}} [o] type 缺省 101（陆）
 * @returns {object}
 */
function army(armyId, o) {
  o = o || {};
  return {
    ArmyId: armyId,
    Normal: true,
    CanBattle: true,
    Data: {
      type: o.type == null ? 101 : o.type,
      level: o.level | 0,
      power: o.power | 0,
      thor_group: o.thor ? 1 : 0,
      glorious_science_group: 0,
    },
  };
}

/**
 * 造一份预设（PresetMarchController.getPreMarchByIndex 的返回形态）。
 * @param {{armyId:number, num:number, pos:number}[]} armys 战斗预设（pos 为 grid 0..8）
 * @param {number[]} heroIds 预设英雄
 * @returns {object}
 */
function preset(armys, heroIds) {
  return {
    Armys: armys.map((a) => ({ ArmyId: a.armyId, Num: a.num, Pos: a.pos })),
    HeroIds: heroIds.slice(),
    extraArmy: null,
  };
}

/** 造 ARMY 规格行（arc.spec 推导用）：type 101/201/301、level、thor=true → thor_group=1 */
function specRow(type, level, thor) {
  return {
    type,
    level,
    thor_group: thor ? 1 : 0,
    glorious_science_group: 0,
  };
}

/** 把规格行写进假 ARMY 表（语义表名 'ARMY' → { 行 id: 行 }） */
function armyTable(map) {
  const t = {};
  Object.keys(map).forEach((id) => {
    t[String(id)] = map[id];
  });
  world.tables.ARMY = t;
}

/**
 * 观测军种投票结果的场景：预设两格（格 1 的兵种全在外 → 空缺），候选充足，返回 autoFillInfo.branch。
 * @param {number[]} heroIds 出征英雄
 * @param {Object<string, object>} rows hero 表行（表名 hero）
 * @param {Object<number, number>} powers 英雄战力
 * @returns {number}
 */
function branchOf(heroIds, rows, powers) {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      heroIds,
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 0, 13: 100 };
  world.heroMarchable = heroIds.map((id) => ({ _id: id }));
  world.tables = { hero: rows };
  world.heroPower = powers || {};
  return new Battle().plan().preset(1).adjust().autoFill().build().autoFillInfo.branch;
}

// ── ① 零回归：未调 autoFill() ─────────────────────────────────────────
test('未调 autoFill()：校准载荷保持原状，不挂 autoFillInfo', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 })];
  world.pool = { 11: 100, 12: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 12, armyNum: 100 },
  ]);
  assert.deepEqual(d.heroList, [1]);
  assert.equal(d.presetHasHeroes, true);
  assert.deepEqual(d.presetHeroIds, [1]);
  assert.deepEqual(d.extraArmy, {});
  assert.ok(!('autoFillInfo' in d), '未调 autoFill() 不得挂 autoFillInfo');
});

// ── ② 空缺格 → 本队军种最高级、发满 ──────────────────────────────────
test('空缺格：用本队军种（陆军）等级最高的闲置部队补满', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 0, 13: 100 }; // 12 全在外 → 格 pos1 被重算剔除
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 13, armyNum: 100 }, // 补位格发满（格容量 100）
  ]);
  assert.deepEqual(d.autoFillInfo, {
    branch: 101,
    filled: [{ pos: 2, armyId: 13, cross: false }],
    skipped: [],
  });
});

// ── ③ 雷神兵默认排除 / allowThor 参与 ────────────────────────────────
test('雷神兵：默认不参与补位，allowThor 时按等级优先选中', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [
    army(11, { level: 5 }),
    army(12, { level: 4 }),
    army(13, { level: 9 }),
    army(91, { level: 12, thor: true }), // 雷神·陆军 12 级（等级最高）
  ];
  world.pool = { 11: 100, 12: 0, 13: 100, 91: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const off = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.equal(off.autoFillInfo.filled[0].armyId, 13, '默认排除雷神，取普通兵最高级');

  const on = new Battle().plan().preset(1).adjust().autoFill({ allowThor: true }).build();
  assert.equal(on.autoFillInfo.filled[0].armyId, 91, 'allowThor 后雷神按等级优先');
});

// ④ 无英雄（军种判不出）→ 不设军种优先，按全局参考照常补（规格表缺失时回落旧口径：不补雷神、不封顶）
test('无英雄：军种判不出时仍按全局参考补位（不猜军种优先）', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 0, 13: 100 };
  world.heroMarchable = [];
  world.tables = {}; // hero 表缺失 → army_type/hero_type 都读不到 → 军种 0

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 100 },
    { pos: 2, armyId: 13, armyNum: 100 },
  ]);
  assert.deepEqual(d.autoFillInfo, {
    branch: 0,
    filled: [{ pos: 2, armyId: 13, cross: true }],
    skipped: [],
  });
});

// ── ④b 预设推导补位范围：军种内最高级封顶 + 仅顶部是雷神才补雷神 ───────
test('预设推导：本队军种最高级封顶，更高等级与雷神都不参与', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 21, num: 100, pos: 0 }, // 陆 20 级（预设顶部）
        { armyId: 22, num: 100, pos: 1 }, // 陆 18 级，全在外 → 空缺
      ],
      [1],
    ),
  ];
  world.armies = [
    army(21, { level: 20 }),
    army(22, { level: 18 }),
    army(23, { level: 19 }),
    army(24, { level: 30 }), // 高于预设顶部 → 不得补入
    army(25, { level: 19, thor: true }), // 顶部是普通兵 → 雷神不参与
  ];
  world.pool = { 21: 100, 22: 0, 23: 100, 24: 100, 25: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({ 21: specRow(101, 20), 22: specRow(101, 18) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 23, cross: false }]);
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 21, armyNum: 100 },
    { pos: 2, armyId: 23, armyNum: 100 },
  ]);
});

test('预设推导：本队军种顶部是雷神 → 雷神参与且按该等级封顶', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 31, num: 100, pos: 0 }, // 雷神·陆 25 级（预设顶部）
        { armyId: 32, num: 100, pos: 1 }, // 陆 20 级，全在外 → 空缺
      ],
      [1],
    ),
  ];
  world.armies = [
    army(31, { level: 25, thor: true }),
    army(32, { level: 20 }),
    army(33, { level: 22, thor: true }),
    army(34, { level: 18 }),
  ];
  world.pool = { 31: 100, 32: 0, 33: 100, 34: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({ 31: specRow(101, 25, true), 32: specRow(101, 20) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 33, cross: false }]);
});

test('预设推导：跨军种兜底同受本队军种上限约束', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 21, num: 100, pos: 0 }, // 陆 20 级（本队军种顶部）
        { armyId: 22, num: 100, pos: 1 }, // 陆 18 级，全在外 → 空缺
      ],
      [1],
    ),
  ];
  world.armies = [
    army(21, { level: 20 }),
    army(22, { level: 18 }),
    army(41, { type: 201, level: 25 }), // 超上限的海军 → 不得跨军种补入
    army(42, { type: 201, level: 17 }),
  ];
  world.pool = { 21: 100, 22: 0, 41: 100, 42: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };
  armyTable({ 21: specRow(101, 20), 22: specRow(101, 18) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 42, cross: true }]);
});

test('预设推导：无英雄时按全部预设兵种最高级（全局）封顶', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 21, num: 100, pos: 0 }, // 陆 20 级
        { armyId: 61, num: 100, pos: 1 }, // 空 10 级，全在外 → 空缺
      ],
      [],
    ),
  ];
  world.armies = [
    army(21, { level: 20 }),
    army(51, { type: 301, level: 25 }), // 超全局上限 → 不得补入
    army(52, { type: 301, level: 18 }),
    army(53, { level: 15 }),
  ];
  world.pool = { 21: 100, 61: 0, 51: 100, 52: 100, 53: 100 };
  world.heroMarchable = [];
  world.tables = {};
  armyTable({ 21: specRow(101, 20), 61: specRow(301, 10) });

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo, {
    branch: 0,
    filled: [{ pos: 2, armyId: 52, cross: true }],
    skipped: [],
  });
});

// ── ⑤ minimal / 满编快照不受影响 ─────────────────────────────────────
test('minimal() 与 preset(n).build()（满编快照）不受 autoFill 影响', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 80, pos: 0 },
        { armyId: 12, num: 0, pos: 1 },
      ],
      [],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 })];
  world.pool = { 11: 0, 12: 0 }; // 全在外

  const min = new Battle().plan().minimal().build();
  assert.deepEqual(min.armyListNew, [{ pos: 1, armyId: 12, armyNum: 1 }]); // 最低级 1 支
  assert.ok(!('autoFillInfo' in min));

  const raw = new Battle().plan().preset(1).autoFill({ allowThor: true }).build();
  assert.deepEqual(raw.armyListNew, [
    { pos: 1, armyId: 11, armyNum: 80 },
    { pos: 2, armyId: 12, armyNum: 0 },
  ]); // 满编原样：不 filter 不重算
  assert.ok(!('autoFillInfo' in raw), '无 adjust 时 autoFill 静默无效');
});

// ── ⑥ heroStatus：可派差集（唯一英雄闸口径） ────────────────────────
test('heroStatus()：可派差集五形态（全可派/部分缺/全缺/无英雄与控制器不可用/非 preset）', () => {
  resetWorld();
  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [1, 2])];
  world.armies = [army(11, { level: 5 })];
  world.pool = { 11: 100 };

  world.heroMarchable = [{ _id: 1 }, { _id: 2 }];
  assert.deepEqual(new Battle().plan().preset(1).heroStatus(), {
    expected: 2,
    ready: 2,
    missing: [],
  });

  world.heroMarchable = [{ _id: 1 }];
  assert.deepEqual(new Battle().plan().preset(1).heroStatus(), {
    expected: 2,
    ready: 1,
    missing: [2],
  });

  world.heroMarchable = [];
  assert.deepEqual(new Battle().plan().preset(1).heroStatus(), {
    expected: 2,
    ready: 0,
    missing: [1, 2],
  });

  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [])];
  assert.equal(new Battle().plan().preset(1).heroStatus(), null, '预设没配英雄不拦');

  world.presets = [preset([{ armyId: 11, num: 100, pos: 0 }], [1])];
  world.heroCtl = null;
  assert.equal(new Battle().plan().preset(1).heroStatus(), null, 'HeroController 不可用不拦');

  assert.equal(new Battle().plan().minimal().heroStatus(), null, '非 preset 源无英雄闸');
});

// ── ⑦ 军种投票：票数优先、平票比战力、再平按军种号 ──────────────────
test('军种投票：2:1 取多数、1:1:1 取战力最高英雄军种、2:2 取并列军中最高战力英雄所属', () => {
  // 2:1 → 陆军
  assert.equal(
    branchOf(
      [1, 2, 3],
      { 1: { army_type: 101 }, 2: { army_type: 101 }, 3: { army_type: 201 } },
      {},
    ),
    101,
  );
  // 1:1:1 → 全体战力最高英雄（空 30）的军种
  assert.equal(
    branchOf(
      [1, 2, 3],
      { 1: { army_type: 101 }, 2: { army_type: 201 }, 3: { army_type: 301 } },
      { 1: 10, 2: 20, 3: 30 },
    ),
    301,
  );
  // 2:2 → 并列军种内最高战力英雄：海 20 > 陆 15
  assert.equal(
    branchOf(
      [1, 2, 3, 4],
      {
        1: { army_type: 101 },
        2: { army_type: 101 },
        3: { army_type: 201 },
        4: { army_type: 201 },
      },
      { 1: 10, 2: 15, 3: 20, 4: 9 },
    ),
    201,
  );
  // 战力再相等 → 军种号小者（101）兜底，保证确定性
  assert.equal(
    branchOf([1, 2], { 1: { army_type: 201 }, 2: { army_type: 101 } }, { 1: 20, 2: 20 }),
    101,
  );
});

// ── ⑧ 跨军种兜底 ─────────────────────────────────────────────────────
test('跨军种兜底：本队军种无兵时用其它军种最高级，autoFillInfo.filled[].cross=true', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [
    army(11, { level: 5 }), // 陆（本队军种），格 0 正在用
    army(12, { level: 4 }), // 陆，全在外 → 格 1 空缺
    army(21, { type: 201, level: 7 }), // 海
    army(31, { type: 301, level: 8 }), // 空（跨军种里等级最高）
  ];
  world.pool = { 11: 100, 12: 0, 21: 100, 31: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.autoFillInfo.filled, [{ pos: 2, armyId: 31, cross: true }]);
  assert.deepEqual(d.armyListNew[1], { pos: 2, armyId: 31, armyNum: 100 });
});

// ── ⑨ 预设 num<=0 的格不算预设格 ────────────────────────────────────
test('预设里 num<=0 的格不被补（loadPreset 不过滤 Num，空缺识别限定 num>0）', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 0, pos: 1 },
      ],
      [1],
    ),
  ];
  world.armies = [army(11, { level: 5 }), army(12, { level: 4 }), army(13, { level: 9 })];
  world.pool = { 11: 100, 12: 100, 13: 100 }; // 有兵也不补 num=0 的格
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 101, power: 10 } } };

  const d = new Battle().plan().preset(1).adjust().autoFill().build();
  assert.deepEqual(d.armyListNew, [{ pos: 1, armyId: 11, armyNum: 100 }]);
  assert.deepEqual(d.autoFillInfo, { branch: 0, filled: [], skipped: [] });
});

// ── ⑩ 多格空缺：pos 升序定案 + 确定性 ───────────────────────────────
test('多格空缺：按 pos 升序逐格定案（后格只能吃剩余），重复 build 结果一致', () => {
  resetWorld();
  world.presets = [
    preset(
      [
        { armyId: 11, num: 100, pos: 0 },
        { armyId: 12, num: 100, pos: 1 },
        { armyId: 13, num: 100, pos: 2 },
      ],
      [1],
    ),
  ];
  world.armies = [
    army(11, { level: 5 }),
    army(12, { level: 4 }),
    army(13, { level: 3 }), // 三格预设兵全在外
    army(21, { type: 201, level: 9 }),
    army(22, { type: 201, level: 8 }),
    army(23, { type: 201, level: 7 }),
  ];
  world.pool = { 11: 0, 12: 0, 13: 0, 21: 100, 22: 100, 23: 100 };
  world.heroMarchable = [{ _id: 1 }];
  world.tables = { hero: { 1: { army_type: 201, power: 10 } } }; // 本队军种=海

  const build = () => new Battle().plan().preset(1).adjust().autoFill().build();
  const d = build();
  assert.deepEqual(d.armyListNew, [
    { pos: 1, armyId: 21, armyNum: 100 },
    { pos: 2, armyId: 22, armyNum: 100 },
    { pos: 3, armyId: 23, armyNum: 100 },
  ]);
  assert.deepEqual(d.autoFillInfo, {
    branch: 201,
    filled: [
      { pos: 1, armyId: 21, cross: false },
      { pos: 2, armyId: 22, cross: false },
      { pos: 3, armyId: 23, cross: false },
    ],
    skipped: [],
  });
  assert.deepEqual(build().armyListNew, d.armyListNew, '同一 fake 重复 build 结果确定');
});
