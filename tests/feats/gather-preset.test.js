// 采集编队本地托管（feats/player/gather-preset）离线回归：门控补丁、槽位注入、保存拦截、
// 本地数据回放、暂停还原。全部跑在 Node 环境，游戏侧用最小设桩。
import test from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（storage/net 等模块加载期需要，函数体不触碰）─────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '', reload() {} },
  document: {},
  postMessage() {},
  pocketcc: undefined,
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

// ── 游戏侧最小桩 ────────────────────────────────────────────────
/** 简版采集数据类：与游戏 _gatherPresetMarchData 形状一致 */
class GatherData {
  constructor() {
    this._MarchList = [];
    this._formationList = [0, 0, 0, 0];
    this._formationV2List = [0, 0, 0, 0];
  }
  getPresetMarchList() {
    return this._MarchList;
  }
}

/** PresetMarchController 桩：原型 getter 有军级门控，采集保存记录调用 */
class PresetCtl {
  constructor() {
    this._gatherPresetMarchData = new GatherData();
    this.useGatherMarch = 0;
    this.saved = [];
    this._vipLevel = 4;
  }
  get gatherPresetMarchOpen() {
    return this._vipLevel >= 10;
  }
  get gatherPresetMarchBattleOpen() {
    return this.gatherPresetMarchOpen && !!this.useGatherMarch;
  }
  requestSavePresetMarchData(type, body) {
    this.saved.push({ type: type, body: body });
  }
  requestSavePreMarchIcon(_, __, ___) {
    // 原实现：发图标保存协议（字符串实参，v8 探针实证）
    this.iconSends = (this.iconSends || 0) + 1;
  }
  requesetUseGatherMarch(use, cb) {
    // 原实现：发 USE_EXTEND_PRE_MARCH pbv2 并写 useGatherMarch
    this.useSends = (this.useSends || 0) + 1;
    this.useGatherMarch = Number(use) ? 1 : 0;
    if (typeof cb === 'function') cb(this.useGatherMarch);
  }
}

const state = { ctl: new PresetCtl() };
state.ctl.constructor.instance = state.ctl;

// 在 import 前设桩 game.get（gather-preset 模块顶层不取 game，只有调用时取）
const { game } = await import('../../extension/src/core/game.js');
/** ARMY 表行桩（机甲判定用；probe 成功后缓存 TABLE 单例，行数据按 id 动态取） */
const armyRows = {};
test.mock.method(game, 'get', (name) => {
  if (name === 'PresetMarchController') return { default: { instance: state.ctl } };
  if (name === 'TableManager') {
    return { TABLE: { getTableDataById: (tn, id) => (tn === 'army' ? armyRows[id] || null : null) } };
  }
  if (name === 'TableName') return { TableName: { ARMY: 'army' } };
  return null;
});

const { gatherPreset } = await import('../../extension/src/core/acl/gather-preset.js');
const feat = await import('../../extension/src/feats/player/gather-preset/index.js');
const { storage } = await import('../../extension/src/core/storage.js');

// ── 扩展存储替身（feat 的本地托管数据走 storage.data）────────────────
const store = new Map();
storage.data.get = async (k) => store.get(k);
storage.data.set = async (k, v) => {
  store.set(k, v);
};
/** 保存请求体样例（与游戏 requestSavePresetMarchData 第二参同形） */
function saveBody(over) {
  return Object.assign(
    {
      index: 0,
      armyInfo: [{ armyId: 903103, pos: 0, num: 22 }],
      heroIds: [237],
      formation: 1,
      formationV2: 1003,
    },
    over,
  );
}

function freshCtl() {
  state.ctl = new PresetCtl();
  state.ctl.constructor.instance = state.ctl;
  return state.ctl;
}

test('gatherPreset.isOpen：默认门控关（军级不足），open() 后为真，restore 后复原', () => {
  freshCtl();
  assert.equal(gatherPreset.isOpen(), false);
  const r = gatherPreset.open();
  assert.equal(r.ok, true);
  assert.ok(r.patched.length >= 1);
  assert.equal(gatherPreset.isOpen(), true);
  r.restore();
  assert.equal(gatherPreset.isOpen(), false);
});

test('gatherPreset.open 幂等：重复调用不重复 patch、仍返回可用 restore', () => {
  freshCtl();
  const a = gatherPreset.open();
  const b = gatherPreset.open();
  assert.equal(b.ok, true);
  assert.equal(b.patched.length, 0);
  a.restore();
  assert.equal(gatherPreset.isOpen(), false);
});

test('gatherPreset.inject：补齐 8 个空槽位 + formation 表，已有数据不动，幂等', () => {
  const ctl = freshCtl();
  ctl._gatherPresetMarchData._MarchList.push({
    icon: 1,
    _Armys: [{ ArmyId: 101, Pos: 0, Num: 5 }],
    _HeroIds: [237],
    _extraArmy: [],
  });
  const r1 = gatherPreset.inject();
  assert.equal(r1.ok, true);
  assert.equal(r1.len, 8);
  assert.equal(r1.injected, 7);
  assert.equal(ctl._gatherPresetMarchData._formationList.length, 8);
  assert.equal(ctl._gatherPresetMarchData._formationV2List.length, 8);
  const r2 = gatherPreset.inject();
  assert.equal(r2.injected, 0);
});

test('gatherPreset.snapshot：报告每槽兵/英雄数与空态', () => {
  const ctl = freshCtl();
  ctl._gatherPresetMarchData._MarchList.push({
    icon: 1,
    _Armys: [
      { ArmyId: 101, Num: 5 },
      { ArmyId: 0, Num: 0 },
    ],
    _HeroIds: [237, 232],
    _extraArmy: [],
  });
  gatherPreset.inject();
  const snap = gatherPreset.snapshot();
  assert.equal(snap.length, 8);
  assert.deepEqual(snap[0], { idx: 0, armys: 1, heroes: 2, empty: false });
  assert.equal(snap[1].empty, true);
});

test('gatherPreset.interceptSave：type=1 走旁路不发服务器，type=0 原样透传', () => {
  const ctl = freshCtl();
  const got = [];
  const r = gatherPreset.interceptSave((type, body) => got.push({ type: type, body: body }));
  assert.equal(r.ok, true);
  ctl.requestSavePresetMarchData(1, { index: 0, armyInfo: [] });
  assert.equal(got.length, 1);
  assert.equal(got[0].type, 1);
  assert.equal(ctl.saved.length, 0, '采集保存不得发到游戏原方法');
  ctl.requestSavePresetMarchData(0, { index: 2 });
  assert.equal(ctl.saved.length, 1);
  assert.equal(ctl.saved[0].type, 0);
  r.restore();
  ctl.requestSavePresetMarchData(1, { index: 1 });
  assert.equal(ctl.saved.length, 2, '还原后回到游戏原方法');
});

test('gatherPreset.applyLocal：整表替换采集列表', () => {
  const ctl = freshCtl();
  gatherPreset.inject();
  const slot = { icon: 2, _Armys: [{ ArmyId: 202, Pos: 1, Num: 9 }], _HeroIds: [11], _extraArmy: [] };
  const ok = gatherPreset.applyLocal([slot, slot, slot]);
  assert.equal(ok, true);
  assert.equal(ctl._gatherPresetMarchData._MarchList.length, 3);
  assert.equal(ctl._gatherPresetMarchData._MarchList[1]._HeroIds[0], 11);
});

test('gatherPreset.applyLocal：null 槽位以空槽对象填充（列表不得含 null）', () => {
  const ctl = freshCtl();
  gatherPreset.inject();
  gatherPreset.applyLocal([null, null]);
  const list = ctl._gatherPresetMarchData._MarchList;
  assert.equal(list.length, 2);
  for (const it of list) {
    assert.ok(it && typeof it === 'object');
    assert.deepEqual(it.Armys, []);
    assert.deepEqual(it.HeroIds, []);
  }
});

test('gatherPreset.interceptUseGather：开关本地生效、不发服务器、回调与原还原', () => {
  const ctl = freshCtl();
  const local = [];
  const r = gatherPreset.interceptUseGather((v) => local.push(v));
  assert.equal(r.ok, true);
  let cbVal = null;
  ctl.requesetUseGatherMarch(1, (v) => {
    cbVal = v;
  });
  assert.equal(ctl.useSends, undefined, '拦截后不得走原发包实现');
  assert.equal(ctl.useGatherMarch, 1);
  assert.equal(cbVal, 1);
  assert.deepEqual(local, [1]);
  assert.equal(gatherPreset.isUseGather(), true);
  r.restore();
  ctl.requesetUseGatherMarch(0);
  assert.equal(ctl.useSends, 1, '还原后回到原实现');
});

test('gatherPreset.setUseGather：本地直写，不发协议', () => {
  const ctl = freshCtl();
  assert.equal(gatherPreset.setUseGather(1), true);
  assert.equal(ctl.useGatherMarch, 1);
  assert.equal(ctl.useSends, undefined);
  assert.equal(gatherPreset.setUseGather(0), true);
  assert.equal(gatherPreset.isUseGather(), false);
});

test('gatherPreset.setSlotIcon：本地直写槽位图标，不发协议', () => {
  const ctl = freshCtl();
  gatherPreset.inject();
  assert.equal(gatherPreset.setSlotIcon(2, 5), true);
  assert.equal(ctl._gatherPresetMarchData._MarchList[2].icon, 5);
  assert.equal(gatherPreset.setSlotIcon(99, 1), false, '越界索引拒绝');
});

test('gatherPreset.open 只补页签 getter：battleOpen 仍按 open && useGatherMarch', () => {
  const ctl = freshCtl();
  const r = gatherPreset.open();
  assert.deepEqual(r.patched, ['gatherPresetMarchOpen']);
  assert.equal(ctl.gatherPresetMarchBattleOpen, false, '开关关着时战斗弹窗不走采集预设');
  gatherPreset.setUseGather(1);
  assert.equal(ctl.gatherPresetMarchBattleOpen, true);
  r.restore();
  assert.equal(ctl.gatherPresetMarchBattleOpen, false);
});

test('gatherPreset.open 已补丁态（热重载）：patched=[] 仍返回可用 restore', () => {
  freshCtl();
  const r1 = gatherPreset.open();
  const r2 = gatherPreset.open();
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.patched, []);
  assert.equal(typeof r2.restore, 'function');
  r2.restore();
  assert.equal(gatherPreset.isOpen(), false);
  r1.restore();
});

test('gatherPreset.inject：槽位数读原生 getPresetMarchCount(GATHER)，缺方法回退 8', () => {
  const ctl = freshCtl();
  ctl.getPresetMarchCount = (t) => (t === 1 ? 10 : 3);
  const r = gatherPreset.inject();
  assert.equal(r.len, 10);
  assert.equal(ctl._gatherPresetMarchData._formationList.length, 10);
  assert.equal(ctl._gatherPresetMarchData._formationV2List.length, 10);
  ctl.getPresetMarchCount = undefined;
  const r2 = gatherPreset.inject();
  assert.equal(r2.len, 10, '已补到 10 槽不回收');
});

test('gatherPreset.slotFromStored：补位对象转 Pos=30 单元素数组，剔除空兵/空英雄', () => {
  const s = gatherPreset.slotFromStored({
    icon: 4,
    armyInfo: [
      { armyId: 903103, pos: 0, num: 22, heroCap: 1 },
      { armyId: 0, num: 0 },
    ],
    heroIds: [237, 0, 232],
    extraArmy: { armyId: 903104, armyNum: 9 },
  });
  assert.equal(s.Armys.length, 1);
  assert.deepEqual(s.Armys[0], {
    ArmyId: 903103,
    Pos: 0,
    Num: 22,
    heroCap: 1,
    isMecha: false,
    mechaId: 0,
  });
  assert.deepEqual(s.HeroIds, [237, 232]);
  assert.deepEqual(s.extraArmy, [{ ArmyId: 903104, Pos: 30, Num: 9, heroCap: 0 }]);
});

test('gatherPreset.slotFromStored：机甲条目按 ARMY 表 mecha_id 反推 isMecha/mechaId', () => {
  armyRows['504401'] = { id: 504401, mecha_id: 5044, level: 30 };
  const s = gatherPreset.slotFromStored({
    icon: 0,
    armyInfo: [
      { armyId: 504401, pos: 0, num: 19 },
      { armyId: 903103, pos: 1, num: 22 },
    ],
    heroIds: [],
  });
  assert.equal(s.Armys.length, 2);
  assert.deepEqual(s.Armys[0], {
    ArmyId: 504401,
    Pos: 0,
    Num: 19,
    heroCap: 0,
    isMecha: true,
    mechaId: 5044,
  });
  assert.equal(s.Armys[1].isMecha, false, '普通兵行无 mecha_id 不判机甲');
  assert.equal(s.Armys[1].mechaId, 0);
});

test('feat：纯机甲编队保存后回放带 isMecha（面板机甲分支可渲染）', () => {
  store.clear();
  armyRows['504401'] = { id: 504401, mecha_id: 5044, level: 30 };
  const ctl = freshCtl();
  feat.resetForTest();
  feat.setAliveForTest(true);
  feat.onGatherSaveForTest(1, {
    index: 0,
    armyInfo: [{ armyId: 504401, pos: 0, num: 19 }],
    heroIds: [],
    formation: 0,
    formationV2: 0,
  });
  const slot = ctl._gatherPresetMarchData._MarchList[0];
  assert.equal(slot.Armys.length, 1);
  assert.equal(slot.Armys[0].ArmyId, 504401);
  assert.equal(slot.Armys[0].isMecha, true);
  assert.equal(slot.Armys[0].mechaId, 5044);
});

test('gatherPreset.setFormation/formations：阵型两表按索引写回', () => {
  const ctl = freshCtl();
  gatherPreset.inject();
  assert.equal(gatherPreset.setFormation(2, 1, 1003), true);
  assert.deepEqual(ctl._gatherPresetMarchData._formationList.slice(0, 3), [0, 0, 1]);
  assert.equal(ctl._gatherPresetMarchData._formationV2List[2], 1003);
  assert.deepEqual(gatherPreset.formations()[2], [1, 1003]);
});

test('拦截器重复包装：第二次返回的 restore 可将原方法卸回', () => {
  const ctl = freshCtl();
  const s1 = gatherPreset.interceptSave(() => {});
  const s2 = gatherPreset.interceptSave(() => {});
  assert.equal(typeof s2.restore, 'function');
  s2.restore();
  ctl.requestSavePresetMarchData(1, { index: 0 });
  assert.equal(ctl.saved.length, 1, '还原后回到原方法');
  s1.restore();
  const u1 = gatherPreset.interceptUseGather(() => {});
  const u2 = gatherPreset.interceptUseGather(() => {});
  u2.restore();
  ctl.requesetUseGatherMarch(0);
  assert.equal(ctl.useSends, 1, '开关还原后回到原实现');
  u1.restore();
  gatherPreset.inject();
  const i1 = gatherPreset.interceptIcon(() => {});
  const i2 = gatherPreset.interceptIcon(() => {});
  i2.restore();
  ctl.requestSavePreMarchIcon('1', '0', '5');
  assert.equal(ctl.iconSends, 1, '图标还原后回到原实现');
  i1.restore();
});

test('gatherPreset.interceptIcon：采集（"1"）本地生效不发服务器，战斗原样透传', () => {
  const ctl = freshCtl();
  gatherPreset.inject();
  const local = [];
  const r = gatherPreset.interceptIcon((index, icon) => local.push({ index: index, icon: icon }));
  assert.equal(r.ok, true);
  // 采集：字符串实参 "1","0","5"（v8 探针实测形态）
  ctl.requestSavePreMarchIcon('1', '0', '5');
  assert.equal(ctl.iconSends, undefined, '采集图标不得发原实现');
  assert.deepEqual(local, [{ index: 0, icon: 5 }]);
  // 战斗：透传原实现
  ctl.requestSavePreMarchIcon('0', '1', '3');
  assert.equal(ctl.iconSends, 1, '战斗图标走原实现');
  r.restore();
  ctl.requestSavePreMarchIcon('1', '2', '7');
  assert.equal(ctl.iconSends, 2, '还原后回到原实现');
});

test('feat.onGatherSaveForTest：保存请求体并入本地数据并回放，非法体被丢弃', async () => {
  freshCtl();
  feat.resetForTest();
  feat.setAliveForTest(true);
  // 直接调用内部旁路回调：localData 为 null 时也应能建立数组并落位
  const body = {
    index: 2,
    armyInfo: [
      { armyId: 903103, pos: 0, num: 22, heroCap: 0 },
      { armyId: 0, pos: 1, num: 0 },
    ],
    heroIds: [237, 232],
    formation: 1,
    formationV2: 1003,
  };
  feat.onGatherSaveForTest(1, body);
  assert.ok(typeof feat.tickForTest === 'function');
  // 空槽位回放后取 index=2 槽位
  const list = state.ctl._gatherPresetMarchData._MarchList;
  assert.ok(list.length >= 3);
  const slot = list[2];
  const armys = slot.Armys || slot._Armys;
  assert.equal(armys.length, 1, 'armyId=0 的条目应被剔除');
  assert.equal(armys[0].ArmyId, 903103);
  assert.equal(armys[0].Num, 22);
  assert.deepEqual(slot._HeroIds, [237, 232]);
  // 非法体重不炸、不改变列表
  const before = list.length;
  feat.onGatherSaveForTest(1, null);
  feat.onGatherSaveForTest(1, { index: -1 });
  assert.equal(state.ctl._gatherPresetMarchData._MarchList.length, before);
});

test('feat：保存体回放阵型两表与补位形状（Pos=30 单元素数组）', () => {
  store.clear();
  const ctl = freshCtl();
  feat.resetForTest();
  feat.setAliveForTest(true);
  feat.onGatherSaveForTest(
    1,
    saveBody({ index: 1, extraArmy: { armyId: 903104, armyNum: 9 } }),
  );
  const d = ctl._gatherPresetMarchData;
  const slot = d._MarchList[1];
  assert.equal(slot.Armys[0].ArmyId, 903103);
  assert.deepEqual(slot.extraArmy, [{ ArmyId: 903104, Pos: 30, Num: 9, heroCap: 0 }]);
  assert.equal(d._formationList[1], 1);
  assert.equal(d._formationV2List[1], 1003);
});

test('feat：保存编队不清除已持久化的 useGather（合并落盘并回放）', async () => {
  store.clear();
  store.set('gatherPreset.local', { slots: [], savedAt: 1, useGather: 1 });
  const ctl = freshCtl();
  feat.resetForTest();
  feat.setAliveForTest(true);
  await feat.loadLocalForTest();
  feat.onGatherSaveForTest(1, saveBody(), null, () => {});
  const saved = store.get('gatherPreset.local');
  assert.equal(saved.useGather, 1);
  assert.equal(saved.slots[0].index, 0);
  assert.equal(ctl.useGatherMarch, 1, '回放时开关本地生效');
});

test('feat：一个兵都没选时按原生口径拒存（不落盘、不关面板）', () => {
  store.clear();
  const ctl = freshCtl();
  feat.resetForTest();
  feat.setAliveForTest(true);
  let closed = 0;
  feat.onGatherSaveForTest(
    1,
    saveBody({ armyInfo: [{ armyId: 0, num: 0 }] }),
    null,
    () => closed++,
  );
  assert.equal(store.has('gatherPreset.local'), false);
  assert.equal(closed, 0);
  assert.equal(ctl._gatherPresetMarchData._MarchList.length, 0);
});

test('feat：服务器推送重置列表后 tick 按指纹漂移重放本地编队', async () => {
  store.clear();
  store.set('gatherPreset.local', { slots: [saveBody()], useGather: 1, savedAt: 1 });
  const ctl = freshCtl();
  feat.resetForTest();
  feat.setAliveForTest(true);
  await feat.loadLocalForTest();
  feat.tickForTest();
  assert.equal(ctl._gatherPresetMarchData._MarchList[0].Armys[0].ArmyId, 903103);
  assert.equal(ctl._gatherPresetMarchData._formationList[0], 1);
  assert.equal(ctl.useGatherMarch, 1);
  // 模拟 PushPresetMarchData → updatePresetMarchData：整体重置列表与开关
  ctl._gatherPresetMarchData._MarchList = [{ icon: 0, _Armys: [], _HeroIds: [], _extraArmy: [] }];
  ctl._gatherPresetMarchData._formationList = [0, 0, 0, 0];
  ctl._gatherPresetMarchData._formationV2List = [0, 0, 0, 0];
  ctl.useGatherMarch = 0;
  feat.tickForTest();
  assert.equal(ctl._gatherPresetMarchData._MarchList[0].Armys[0].ArmyId, 903103);
  assert.equal(ctl._gatherPresetMarchData._formationList[0], 1);
  assert.equal(ctl._gatherPresetMarchData._formationV2List[0], 1003);
  assert.equal(ctl.useGatherMarch, 1);
});

test('feat.ensureGate：上一代已打补丁时仍接住 restore，pause 可卸干净', () => {
  freshCtl();
  feat.resetForTest();
  feat.setAliveForTest(true);
  gatherPreset.open().restore(); // 确保原型回到原生态
  assert.equal(gatherPreset.isOpen(), false);
  const prev = gatherPreset.open(); // 模拟上一代补丁已装、本代 gateRestore 为空
  assert.ok(prev.patched.length > 0);
  assert.equal(feat.ensureGateForTest(), true);
  feat.pauseForTest();
  assert.equal(gatherPreset.isOpen(), false, 'pause 后原型 getter 还原');
});

test('feat 注册：默认启用、无面板字段；旧档 migrate（v2）强制拉起', async () => {
  const { reactor } = await import('../../extension/src/core/reactor.js');
  const spec = reactor.list().find((s) => s.id === 'gatherPreset');
  assert.ok(spec, 'gatherPreset 已注册');
  assert.equal(spec.defaults.enabled, true);
  assert.equal(spec.fields, undefined, '设置界面不再渲染字段');
  assert.equal(spec.version, 2);
  assert.equal(spec.migrate({ enabled: false }, 1).enabled, true, '旧档被关掉的也拉起');
});
