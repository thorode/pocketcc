// 战斗预设纯逻辑（model.js）：目标与缺口口径、机甲格补位、指纹匹配与一对一分配、战损口径与定位插值。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  computePresetStatus,
  scoreMarch,
  assignMarches,
  matchMarch,
  matchMarches,
  ownMarchCounts,
  marchPos,
  presetName,
  heroWarnIds,
} from '../../extension/src/feats/battle/war-dock/preset/model.js';

const specOf = (id) => ({ name: '兵种' + id, level: 80, type: 1, iconPath: 'p' + id });

test('computePresetStatus：目标含 extraArmy，缺口按可派数 + 本预设行军回加计算', () => {
  const preset = {
    armys: [{ armyId: 10, num: 100, isMecha: false, mechaId: 0 }],
    extraArmy: { armyId: 20, armyNum: 30 },
  };
  const st = computePresetStatus(preset, {
    specOf,
    available: { 10: 80, 20: 30 },
    ownMarch: {},
  });
  assert.equal(st.target, 130);
  assert.equal(st.covered, 110);
  assert.equal(st.gap, 20);
  assert.equal(st.deficient.length, 1);
  assert.deepEqual(
    {
      armyId: st.deficient[0].armyId,
      need: st.deficient[0].need,
      have: st.deficient[0].have,
      gap: st.deficient[0].gap,
      name: st.deficient[0].name,
    },
    { armyId: 10, need: 100, have: 80, gap: 20, name: '兵种10' },
  );

  const own = computePresetStatus(preset, {
    specOf,
    available: { 10: 80, 20: 30 },
    ownMarch: { 10: 20 },
  });
  assert.equal(own.covered, 130);
  assert.equal(own.gap, 0);
  assert.equal(own.deficient.length, 0);
});

test('computePresetStatus：其他队伍拉走兵员不回加，仍提示缺口', () => {
  const preset = { armys: [{ armyId: 10, num: 100 }], extraArmy: null };
  const st = computePresetStatus(preset, {
    specOf,
    available: { 10: 50 },
    ownMarch: {},
  });
  assert.equal(st.gap, 50);
  assert.equal(st.deficient[0].gap, 50);
});

test('computePresetStatus：健康机甲计可派；损坏机甲格按候选兵源补位并占用候选余量', () => {
  const healthy = computePresetStatus(
    { armys: [{ armyId: 90, num: 1, isMecha: true, mechaId: 9 }] },
    {
      specOf,
      mechaCanFight: (mid) => mid === 9,
      candidates: [{ armyId: 101 }],
      available: {},
    },
  );
  assert.equal(healthy.target, 1);
  assert.equal(healthy.covered, 1);
  assert.equal(healthy.gap, 0);
  assert.equal(healthy.replacements.length, 0);

  const damaged = computePresetStatus(
    {
      armys: [
        { armyId: 90, num: 2, isMecha: true, mechaId: 9, pos: 1 },
        { armyId: 90, num: 2, isMecha: true, mechaId: 9, pos: 2 },
      ],
    },
    {
      specOf,
      mechaCanFight: () => false,
      candidates: [{ armyId: 101 }, { armyId: 102 }],
      available: { 101: 0, 102: 3 },
    },
  );
  assert.equal(damaged.target, 4);
  // 两格都命中 102；可派 3 → 缺 1
  assert.equal(damaged.covered, 3);
  assert.equal(damaged.gap, 1);
  assert.deepEqual(
    damaged.replacements.map((r) => ({ armyId: r.armyId, num: r.num, pos: r.pos })),
    [
      { armyId: 102, num: 2, pos: 1 },
      { armyId: 102, num: 2, pos: 2 },
    ],
  );
  assert.equal(damaged.deficient.length, 1);
  assert.equal(damaged.deficient[0].armyId, 102);
  assert.equal(damaged.deficient[0].gap, 1);

  // 优先选有可派余量的候选：101 有 5 时先吃 101
  const prefer = computePresetStatus(
    { armys: [{ armyId: 90, num: 2, isMecha: true, mechaId: 9, pos: 1 }] },
    {
      specOf,
      mechaCanFight: () => false,
      candidates: [{ armyId: 101 }, { armyId: 102 }],
      available: { 101: 5, 102: 9 },
    },
  );
  assert.equal(prefer.replacements[0].armyId, 101);
  assert.equal(prefer.gap, 0);
});

test('computePresetStatus：损坏机甲格无候选兵源时记 unfillable 并计入缺口', () => {
  const st = computePresetStatus(
    { armys: [{ armyId: 90, num: 3, isMecha: true, mechaId: 9, pos: 1 }] },
    { specOf, mechaCanFight: () => false, candidates: [], available: {} },
  );
  assert.equal(st.target, 3);
  assert.equal(st.covered, 0);
  assert.equal(st.gap, 3);
  assert.equal(st.unfillable, 3);
  assert.equal(st.replacements.length, 0);
  assert.equal(st.deficient.length, 0);
});

test('computePresetStatus：缺口兵种按 gap 降序、同 gap 按 armyId 升序', () => {
  const st = computePresetStatus(
    {
      armys: [
        { armyId: 30, num: 10 },
        { armyId: 20, num: 10 },
        { armyId: 10, num: 5 },
      ],
    },
    { specOf, available: {} },
  );
  assert.deepEqual(
    st.deficient.map((d) => [d.armyId, d.gap]),
    [
      [20, 10],
      [30, 10],
      [10, 5],
    ],
  );
});

test('heroWarnIds：随本编队匹配行军出征的英雄不算缺员，其余照常提示', () => {
  const march = { id: 'm1', heroIds: [1, 3] };
  assert.deepEqual(heroWarnIds([1, 2, 3], march), [2]);
  assert.deepEqual(heroWarnIds([1, 3], march), []);
  assert.deepEqual(heroWarnIds([2], null), [2]);
  assert.deepEqual(heroWarnIds([], march), []);
  assert.deepEqual(heroWarnIds(null, march), []);
  assert.deepEqual(heroWarnIds([0, 2], { heroIds: [] }), [2]);
});

test('matchMarch：有英雄按全英雄包含匹配，英雄重叠的预设可同时命中', () => {
  const p1 = { heroIds: [1, 2], armys: [{ armyId: 10, num: 1 }] };
  const p2 = { heroIds: [2, 3], armys: [{ armyId: 10, num: 1 }] };
  const march = { heroIds: [1, 2, 3, 4], armies: [] };
  assert.equal(matchMarch(p1, march), true);
  assert.equal(matchMarch(p2, march), true);
  assert.equal(matchMarch(p1, { heroIds: [1, 2] }), true);
  assert.equal(matchMarch(p1, { heroIds: [1, 4] }), false);
  const matched = matchMarches(p1, [march, { heroIds: [1, 4] }]);
  assert.equal(matched.length, 1);
});

test('matchMarch：无英雄预设不参与行军匹配（兵种构成相同也不命中）', () => {
  const preset = {
    heroIds: [],
    armys: [{ armyId: 10, num: 10 }],
    extraArmy: { armyId: 20, armyNum: 5 },
  };
  const same = {
    heroIds: [],
    armies: [
      { armyId: 10, armyNum: 10 },
      { armyId: 20, armyNum: 2 },
      { armyId: 20, armyNum: 3 },
    ],
  };
  assert.equal(matchMarch(preset, same), false);
  assert.equal(matchMarch({ heroIds: [], armys: [] }, same), false);
  assert.equal(matchMarch(undefined, same), false);
});

test('ownMarchCounts：仅汇总本预设匹配行军携带兵员', () => {
  const counts = ownMarchCounts([
    { armies: [{ armyId: 10, armyNum: 4 }] },
    {
      armies: [
        { armyId: 10, armyNum: 6 },
        { armyId: 20, armyNum: 2 },
      ],
    },
  ]);
  assert.equal(counts[10], 10);
  assert.equal(counts[20], 2);
  assert.deepEqual(Object.keys(counts).sort(), ['10', '20']);
});

test('ownMarchCounts：PowerLack 行军按有效战斗单位回加', () => {
  const counts = ownMarchCounts([{ armies: [{ armyId: 10, armyNum: 5, powerLack: 1 }] }]);
  assert.equal(counts[10], 4);
});

// 指纹匹配：英雄门槛通过后按「构成 F1 + 阵位序（军阵）」打分，一对一贪心归属。
const FP_HEROES = [1, 2, 3];
const fpMecha = (num, pos) => ({ armyId: 20, num, pos, isMecha: true, mechaId: 900 });
const FP_P6 = {
  index: 6,
  heroIds: FP_HEROES,
  armys: [{ armyId: 10, num: 95, pos: 1 }, fpMecha(19, 2), { armyId: 30, num: 55, pos: 3 }],
};
const FP_P7 = {
  index: 7,
  heroIds: FP_HEROES,
  armys: [{ armyId: 10, num: 150, pos: 1 }, fpMecha(19, 2)],
};
const FP_P8 = {
  index: 8,
  heroIds: FP_HEROES,
  armys: [{ armyId: 10, num: 95, pos: 1 }, fpMecha(19, 2)],
};
const FP_MARCH = {
  id: 'm8',
  heroIds: FP_HEROES,
  armies: [
    { armyId: 10, armyNum: 95 },
    { armyId: 20, armyNum: 19 },
  ],
};

test('scoreMarch：与 8 编队构成一致判定精确同构；6/7 只部分覆盖', () => {
  const s8 = scoreMarch(FP_P8, FP_MARCH);
  assert.equal(s8.exact, true);
  assert.equal(s8.f1, 1);
  assert.equal(s8.layout, 1);
  assert.equal(s8.formationMatch, null);

  const s6 = scoreMarch(FP_P6, FP_MARCH);
  assert.equal(s6.exact, false);
  assert.equal(s6.inter, 114);
  assert.equal(s6.pTotal, 169);
  // 6 编队多一格 30×55：阵位序只对上前两格
  assert.equal(s6.layout, 2 / 3);

  const s7 = scoreMarch(FP_P7, FP_MARCH);
  assert.equal(s7.exact, false);
  assert.equal(s7.inter, 114);
  // 7 编队只有两格且顺序全对：军阵序比 6 更贴
  assert.equal(s7.layout, 1);

  assert.equal(scoreMarch({ index: 9, heroIds: [9], armys: FP_P8.armys }, FP_MARCH), null);
  assert.equal(scoreMarch(FP_P8, { id: 'x', heroIds: FP_HEROES, armies: [] }), null);
});

test('scoreMarch：formationV2 两侧都有时作为军阵强信号', () => {
  const preset = Object.assign({}, FP_P8, { formationV2: 1003 });
  const same = scoreMarch(preset, Object.assign({}, FP_MARCH, { formationV2: 1003 }));
  assert.equal(same.formationMatch, true);
  const diff = scoreMarch(preset, Object.assign({}, FP_MARCH, { formationV2: 1004 }));
  assert.equal(diff.formationMatch, false);
  const unknown = scoreMarch(preset, FP_MARCH);
  assert.equal(unknown.formationMatch, null);
});

test('scoreMarch：指纹包含 extraArmy 兵力', () => {
  const preset = {
    index: 1,
    heroIds: [7],
    armys: [{ armyId: 10, num: 50, pos: 1 }],
    extraArmy: { armyId: 30, armyNum: 20 },
  };
  const full = {
    id: 'm1',
    heroIds: [7],
    armies: [
      { armyId: 10, armyNum: 50 },
      { armyId: 30, armyNum: 20 },
    ],
  };
  const s = scoreMarch(preset, full);
  assert.equal(s.exact, true);
  assert.equal(s.f1, 1);
  assert.equal(s.pTotal, 70);
  assert.equal(s.mTotal, 70);

  const noExtra = { id: 'm2', heroIds: [7], armies: [{ armyId: 10, armyNum: 50 }] };
  const s2 = scoreMarch(preset, noExtra);
  assert.equal(s2.exact, false);
  assert.equal(s2.inter, 50);
  assert.equal(s2.pTotal, 70);
});

test('assignMarches：8 编队在场时独占指纹一致的行军，6/7 不重复认领', () => {
  const assign = assignMarches([FP_P6, FP_P7, FP_P8], [FP_MARCH]);
  assert.equal(assign[8], FP_MARCH);
  assert.equal(assign[6], undefined);
  assert.equal(assign[7], undefined);
});

test('assignMarches：8 编队缺席时军阵序更贴的 7 编队接走行军', () => {
  const assign = assignMarches([FP_P6, FP_P7], [FP_MARCH]);
  assert.equal(assign[7], FP_MARCH);
  assert.equal(assign[6], undefined);
});

test('assignMarches：同构成时军阵一致优先', () => {
  const pA = {
    index: 1,
    heroIds: [7],
    formationV2: 1003,
    armys: [
      { armyId: 10, num: 10, pos: 1 },
      { armyId: 20, num: 5, pos: 2 },
    ],
  };
  const pB = Object.assign({}, pA, { index: 2, formationV2: 1004 });
  const march = {
    id: 'm1',
    heroIds: [7],
    formationV2: 1004,
    armies: [
      { armyId: 10, armyNum: 10 },
      { armyId: 20, armyNum: 5 },
    ],
  };
  const assign = assignMarches([pA, pB], [march]);
  assert.equal(assign[2], march);
  assert.equal(assign[1], undefined);
});

test('assignMarches：同构成按阵位序优先，多预设一对一不重复', () => {
  const pA = {
    index: 1,
    heroIds: [7],
    armys: [
      { armyId: 10, num: 10, pos: 1 },
      { armyId: 20, num: 5, pos: 2 },
    ],
  };
  const pB = {
    index: 2,
    heroIds: [7],
    armys: [
      { armyId: 20, num: 5, pos: 1 },
      { armyId: 10, num: 10, pos: 2 },
    ],
  };
  const m1 = {
    id: 'm1',
    heroIds: [7],
    armies: [
      { armyId: 10, armyNum: 10 },
      { armyId: 20, armyNum: 5 },
    ],
  };
  const m2 = {
    id: 'm2',
    heroIds: [7],
    armies: [
      { armyId: 10, armyNum: 10 },
      { armyId: 20, armyNum: 5 },
    ],
  };
  const one = assignMarches([pA, pB], [m1]);
  assert.equal(one[1], m1);
  assert.equal(one[2], undefined);

  const both = assignMarches([pA, pB], [m1, m2]);
  assert.equal(both[1], m1);
  assert.equal(both[2], m2);
});

test('computePresetStatus：匹配行军按有效战斗单位计战损（PowerLack 扣 1）', () => {
  const preset = { index: 1, armys: [{ armyId: 10, num: 100, pos: 1 }] };
  const march = { id: 'm1', armies: [{ armyId: 10, armyNum: 100, powerLack: 1 }] };
  const st = computePresetStatus(preset, { specOf, available: { 10: 0 }, march });
  assert.equal(st.marching, true);
  assert.equal(st.target, 100);
  assert.equal(st.marchCovered, 99);
  assert.equal(st.marchGap, 1);
  assert.equal(st.covered, 99);
  assert.equal(st.gap, 1);
});

test('computePresetStatus：随行军的机甲计入战损覆盖且不触发补位', () => {
  const preset = {
    index: 1,
    armys: [{ armyId: 20, num: 19, pos: 1, isMecha: true, mechaId: 900 }],
  };
  const march = { id: 'm1', armies: [{ armyId: 20, armyNum: 19, powerLack: 1 }] };
  const st = computePresetStatus(preset, {
    specOf,
    mechaCanFight: () => false,
    candidates: [{ armyId: 101 }],
    available: { 101: 100 },
    march,
  });
  assert.equal(st.replacements.length, 0);
  assert.equal(st.marchCovered, 18);
  assert.equal(st.marchGap, 1);
  assert.equal(st.covered, 18);
});

test('computePresetStatus：未匹配行军时 marching=false 且不带行军中兵员', () => {
  const st = computePresetStatus(
    { index: 1, armys: [{ armyId: 10, num: 100 }] },
    { specOf, available: { 10: 40 } },
  );
  assert.equal(st.marching, false);
  assert.equal(st.marchCovered, 0);
  assert.equal(st.marchGap, 0);
  assert.equal(st.covered, 40);
  assert.equal(st.gap, 60);
});

test('marchPos：去程/返程按起止时间插值，驻留取目标点', () => {
  const march = {
    st: 1,
    bx: 0,
    by: 0,
    tx: 100,
    ty: 200,
    startAt: 1000,
    arriveAt: 2000,
  };
  assert.deepEqual(marchPos(march, 1500), { x: 50, y: 100 });
  assert.deepEqual(
    marchPos(Object.assign({}, march, { st: 3, retStart: 1000, retArrive: 2000 }), 1500),
    {
      x: 50,
      y: 100,
    },
  );
  assert.deepEqual(marchPos(Object.assign({}, march, { st: 2 }), 1500), { x: 100, y: 200 });
});

test('presetName：无英雄回退「战斗N」', () => {
  assert.equal(presetName(1), '战斗1');
  assert.equal(presetName(3), '战斗3');
  assert.equal(presetName(0), '战斗0');
});
