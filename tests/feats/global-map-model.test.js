// 全局地图 A/B 表格的领域模型回归：雪花 ID、外来船判据、133/157 拆分与 fmt 10 持久化。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  int64String,
  decodeShipStartMs,
  isIncomingLocalShip,
  pickShipEntries,
  estimateShipRounds,
} from '../../extension/src/feats/system/map/ship-model.js';
import {
  normalizeSubs,
  classifyPoint,
  isSoloEnemy,
} from '../../extension/src/feats/system/map/map-meta.js';

const SHIP_ID = '4949456280778406913';

test('Int64 高低位用 BigInt 拼装，19 位 ID 不经过 Number', () => {
  assert.equal(int64String(SHIP_ID), SHIP_ID);
  assert.equal(int64String(4949456280778406913n), SHIP_ID);
  // 与 BigInt(SHIP_ID) 等价的 {_low,_high}，断言往返后仍逐字相等。
  const n = BigInt(SHIP_ID);
  const low = Number(BigInt.asIntN(32, n & 0xffffffffn));
  const high = Number(BigInt.asIntN(32, (n >> 32n) & 0xffffffffn));
  assert.equal(int64String({ _low: low, _high: high }), SHIP_ID);
});

test('雪花 ID 解码开始时间与 11-28 11:23:03 真值一致', () => {
  const expected = Date.parse('2026-11-28T11:23:03+08:00');
  const actual = decodeShipStartMs(SHIP_ID);
  assert.ok(Math.abs(actual - expected) < 1000, `actual=${actual}, expected=${expected}`);
  assert.equal(decodeShipStartMs('not-a-snowflake'), 0);
});

test('外来本区飞船必须同时满足 133、k=本服、fSid 外服', () => {
  const point = { pointType: 133, k: 4402, extData: { marchId: SHIP_ID, fSid: 4030 } };
  assert.equal(isIncomingLocalShip(point, 4402), true);
  assert.equal(isIncomingLocalShip(point, 4336), false);
  assert.equal(isIncomingLocalShip({ ...point, extData: { fSid: 4402 } }, 4402), false);
  assert.equal(isIncomingLocalShip({ ...point, pointType: 157 }, 4402), false);
  assert.equal(isIncomingLocalShip({ ...point, m: { marchId: SHIP_ID, fSid: 4030 } }, 4402), true);
});

test('133/157 拆分，旧 p_treasure 偏好迁移为两个独立开关', () => {
  assert.deepEqual(normalizeSubs(['p_treasure']), ['p_treasure_ship', 'p_sea_treasure']);
  assert.deepEqual(normalizeSubs(['p_treasure_ship', 'bad-key']), ['p_treasure_ship']);
  assert.equal(classifyPoint({ pointType: 133 }).key, 'p_treasure_ship');
  assert.equal(classifyPoint({ pointType: 157 }).key, 'p_sea_treasure');
});

test('落单敌人：100 级、有主野外、非本人非本盟、距群体定位至少 180 格', () => {
  const e = { pointType: 1, level: 100, oid: 9, aid: null, cellX: 190, cellY: 100 };
  const group = { x: 200, y: 100 };
  assert.equal(isSoloEnemy(e, { selfPid: 1, selfAid: 2 }, group), true);
  assert.equal(isSoloEnemy({ ...e, level: 99 }, { selfPid: 1, selfAid: 2 }, group), false);
  assert.equal(isSoloEnemy({ ...e, aid: 3 }, { selfPid: 1, selfAid: 2 }, group), false);
  assert.equal(isSoloEnemy(e, { selfPid: 9, selfAid: 2 }, group), false);
  assert.equal(isSoloEnemy({ ...e, cellX: 179 }, { selfPid: 1, selfAid: 2 }, group), false);
  assert.equal(isSoloEnemy(e, { selfPid: 1, selfAid: 2 }, null), false);
});

test('fmt 10 持久化保留联盟 tag、字符串飞船 ID 与飞船最后确认时间，并兼容旧 fmt', async () => {
  globalThis.window = { addEventListener() {} };
  const { MapStore } = await import('../../extension/src/feats/system/map/store.js');
  const store = new MapStore();
  store.loadedVk = 4402;
  store.upsertPoint(
    {
      x: 70,
      y: 528,
      k: 4402,
      pointType: 133,
      v: 1,
      extData: { marchId: SHIP_ID, fSid: 4030, hideEndTime: 1795836676, marchSize: 2 },
    },
    4402,
  );
  store.upsertPoint(
    {
      x: 388,
      y: 402,
      k: 4402,
      pointType: 1,
      v: 1,
      p: { pid: 15634285891828, aid: 401082764, a_tag: 'HIOI', playerInfo: '{"username":"灰狼"}' },
    },
    4402,
  );
  const saved = store.serialize();
  assert.equal(saved.fmt, 10);
  // 只有 133 写 tt 列：飞船跨重启仍能按最后确认时间做 5 分钟老化。
  const savedShipIdx = saved.t.indexOf(133);
  const savedCityIdx = saved.t.indexOf(1);
  assert.ok(saved.tt[savedShipIdx] > 0);
  assert.equal(saved.tt[savedCityIdx], 0);
  const restored = new MapStore();
  restored.loadedVk = 4402;
  restored.deserialize(saved, 4402);
  const ship = Array.from(restored.entities.values()).find((e) => e.pointType === 133);
  const city = Array.from(restored.entities.values()).find((e) => e.pointType === 1);
  assert.equal(ship.ext.marchId, SHIP_ID);
  assert.equal(ship.ext.fSid, 4030);
  assert.equal(ship.ts, saved.tt[savedShipIdx]);
  assert.equal(city.atag, 'HIOI');

  const legacy = new MapStore();
  legacy.loadedVk = 4402;
  legacy.meta.buckets = { 4402: { ts: 1795836000000 } };
  legacy.deserialize({ ...saved, fmt: 8, at: undefined, ex: undefined, tt: undefined }, 4402);
  const legacyCity = Array.from(legacy.entities.values()).find((e) => e.pointType === 1);
  const legacyShip = Array.from(legacy.entities.values()).find((e) => e.pointType === 133);
  assert.equal(legacyCity.atag, null);
  assert.equal(legacyShip.ext, null);
  // 旧档缺 tt：飞船按桶索引的最后落盘时刻兜底，升级后立即恢复老化能力。
  assert.equal(legacyShip.ts, 1795836000000);
});

test('133 同版本重复确认也刷新最后确认时间，活船不会被 5 分钟老化误删', async () => {
  globalThis.window = { addEventListener() {} };
  const { MapStore } = await import('../../extension/src/feats/system/map/store.js');
  const store = new MapStore();
  store.loadedVk = 4402;
  const point = {
    x: 70,
    y: 528,
    k: 4402,
    pointType: 133,
    v: 1,
    extData: { marchId: SHIP_ID, fSid: 4030 },
  };
  store.upsertPoint(point, 4402, 1);
  const first = Array.from(store.entities.values())[0].ts;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(store.upsertPoint({ ...point }, 4402, 2), false);
  const second = Array.from(store.entities.values())[0].ts;
  assert.ok(second > first, `first=${first}, second=${second}`);
  assert.equal(Array.from(store.entities.values())[0].rnd, 2);
});

test('夺宝页取消 8 秒自动轮询，只在主动扫描或游戏自发应答时更新', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  assert.equal(src.includes('pollActivityViewport'), false);
  assert.equal(src.includes('}, 8000)'), false);
  assert.match(src, /检测到新的夺宝飞船汇入，请点击「开始扫描」更新/);
});

test('地图恢复常驻停止按钮与原 Canvas 网格，不再使用 SVG 图表', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  assert.match(src, /act-stop" type="button" disabled>停止扫描/);
  assert.equal(src.includes('pcg-mapsvg'), false);
  assert.equal(src.includes('每 8 秒刷新'), false);
  assert.match(src, /this\.view\.setAllowedPoints/);
  assert.match(src, /pcg-player-namewrap/);
  assert.equal(src.includes('pcg-avatar'), false);
  assert.match(src, /role="separator" aria-orientation="horizontal"/);
  assert.match(src, /setPointerCapture/);
});

test('列表作用域生效时 Canvas 只绘制允许的点位', async () => {
  const { MapView } = await import('../../extension/src/feats/system/map/render.js');
  const draws = [];
  const context = {
    setTransform() {},
    clearRect() {},
    beginPath() {},
    arc() {
      draws.push(1);
    },
    fill() {},
  };
  const oldDocument = globalThis.document;
  globalThis.document = {
    createElement() {
      return { width: 0, height: 0, getContext: () => context };
    },
  };
  try {
    const view = {
      store: {
        entities: new Map([
          ['keep', { cellX: 1, cellY: 2, vk: 4402, k: 4402, pointType: 1, oid: 9, level: 100 }],
          ['drop', { cellX: 3, cellY: 4, vk: 4402, k: 4402, pointType: 1, oid: 9, level: 100 }],
          [
            'other-server',
            { cellX: 1, cellY: 2, vk: 4336, k: 4336, pointType: 1, oid: 9, level: 100 },
          ],
        ]),
      },
      allowedPoints: null,
      activeVk: 4402,
      shieldMode: 'has',
      shieldMs: null,
      levelMin: 101,
      _ctx: { selfPid: 1, selfAid: 2, selfServer: 4402 },
      enabledSubs: new Set(),
      showOther: false,
      selfPid: 1,
      selfAid: 2,
      ownerMode: 'self',
      _w: 20,
      _h: 20,
      _dpr: 1,
      entityCanvas: null,
      _entityDirty: true,
      _viewSig: '',
      _pointKey: MapView.prototype._pointKey,
      _w2s: () => ({ x: 5, y: 5 }),
      _viewSigNow: () => 'test',
      invalidate() {},
    };
    MapView.prototype.setAllowedPoints.call(view, [{ cx: 1, cy: 2, k: 4402 }]);
    MapView.prototype._rebuildEntities.call(view);
    assert.equal(draws.length, 1);
  } finally {
    globalThis.document = oldDocument;
  }
});

test('地图按视口长宽分别适配：最小缩放整图铺满，格子横向拉宽', async () => {
  const { MapView } = await import('../../extension/src/feats/system/map/render.js');
  const view = {
    _fitWidth: true,
    _gridSpan: () => ({ top: 0, bot: 988 }),
    _w: 816,
    _h: 400,
    cols: 204,
    zoom: 1,
  };
  // y：整图（含图外 padding）高度贴合视口
  assert.equal(MapView.prototype._scale.call(view), 400 / 988);
  // x：整图宽度贴合视口（格子随视口比例拉宽，不再按 CELL_ASPECT 保真）
  assert.equal(MapView.prototype._scaleX.call(view), 816 / 204);
});

test('基地兵力复用战力大数字方案，914gg 且最多保留两位小数', async () => {
  const { formatTroops } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const { fmtLargeNum } = await import('../../extension/src/core/map.js');
  const samples = [
    Number('9.146530424947573e35'),
    Number('9.146530424947573e34'),
    Number('9.146530424947573e33'),
    123456,
    0,
    null,
  ];
  for (const value of samples) assert.equal(formatTroops(value), fmtLargeNum(value));
  assert.equal(formatTroops(samples[0]), '914gg');
  assert.equal(formatTroops(samples[1]), '91.4gg');
  assert.equal(formatTroops(samples[2]), '9.14gg');
  assert.equal(formatTroops(0), '0');
});

test('地图与表格分隔条按比例调整，并保留表格最小可用高度', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const attrs = {};
  const overlay = {
    _body: { clientHeight: 1000 },
    _wrap: { style: {} },
    _splitter: {
      offsetHeight: 10,
      style: {},
      setAttribute: (key, value) => {
        attrs[key] = value;
      },
    },
    _mapRatio: 0.58,
    _syncCanvas() {},
  };
  MapOverlay.prototype._applyMapRatio.call(overlay);
  assert.equal(overlay._wrap.style.height, '549px');
  assert.equal(attrs['aria-valuenow'], '549');

  overlay._mapRatio = 1;
  MapOverlay.prototype._applyMapRatio.call(overlay);
  assert.equal(overlay._wrap.style.height, '696px');

  overlay._mapRatio = 0;
  MapOverlay.prototype._applyMapRatio.call(overlay);
  assert.equal(overlay._wrap.style.height, '160px');
});

test('MapIntel 解析 630 的 JSON 字符串应答并补全联盟全名', async () => {
  const { MapIntel } = await import('../../extension/src/feats/system/map/map-intel.js');
  const sent = [];
  const intel = new MapIntel({
    sendGuarded: async (cmd, body) => {
      sent.push([cmd, body]);
      return {
        ok: true,
        data: JSON.stringify({ allianceName: '测试联盟全名', allianceTag: 'TEST' }),
      };
    },
    onChange() {},
  });
  intel.ensurePlayers([{ id: '42', aid: 7 }]);
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.deepEqual(sent, [[630, { uid: '42' }]]);
  assert.equal(intel.player('42').allianceName, '测试联盟全名');
});

test('MapIntel 外来船 marchSize 为 0 时按 7571 infos 名单计算真实人数', async () => {
  const { MapIntel } = await import('../../extension/src/feats/system/map/map-intel.js');
  const intel = new MapIntel({
    sendGuarded: async (cmd) => {
      if (cmd === 7571) {
        return {
          ok: true,
          data: {
            crossTreasurePointInfo: {
              mainUid: '42',
              infos: [
                { uid: '42', playerInfo: JSON.stringify({ username: '玩家甲' }) },
                { uid: '43', playerInfo: JSON.stringify({ username: '玩家乙' }) },
              ],
              marchSize: 0,
              round: 0,
            },
          },
        };
      }
      return { ok: false };
    },
    onChange() {},
  });
  intel.ensureShips([{ id: SHIP_ID }], 4402);
  // 7571 应答即入缓存（7578 串行延后，不影响人数）。
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(intel.ship(SHIP_ID).detail.memberCount, 2);
});

test('MapIntel 7571 业务拒绝时不再追问 7578，并通知本地收口', async () => {
  const { MapIntel } = await import('../../extension/src/feats/system/map/map-intel.js');
  const sent = [];
  const gone = [];
  const intel = new MapIntel({
    sendGuarded: async (cmd) => {
      sent.push(cmd);
      // 服务器对已消失的船返回 header.s=3；Ok 为 false 且无 data。
      return {
        ok: false,
        reason: 'cs_treasure394',
        data: { header: { s: 3, d: 'cs_treasure394' } },
      };
    },
    onChange() {},
    onShipGone: (id) => gone.push(id),
  });
  intel.ensureShips([{ id: SHIP_ID }], 4402);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.deepEqual(sent, [7571]);
  assert.equal(intel.ship(SHIP_ID), null);
  assert.equal(intel.isGone(SHIP_ID), true);
  assert.deepEqual(gone, [SHIP_ID]);
  // 已判死的船在本会话内永不再查（扫图反复刷新也不会重撞业务拒绝）。
  intel.ensureShips([{ id: SHIP_ID }], 4402);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(sent, [7571]);
});

test('MapIntel 7571 成功先入缓存，7578 迟迟未归也保留人数', async () => {
  const { MapIntel } = await import('../../extension/src/feats/system/map/map-intel.js');
  const intel = new MapIntel({
    sendGuarded: async (cmd) => {
      if (cmd === 7571) {
        return {
          ok: true,
          data: {
            crossTreasurePointInfo: {
              mainUid: '42',
              infos: [{ uid: '42', playerInfo: JSON.stringify({ username: '玩家甲' }) }],
              marchSize: 0,
            },
          },
        };
      }
      // 7578 永不应答：不能拖住 7571 已到的人数/船名。
      return new Promise(() => {});
    },
    onChange() {},
  });
  intel.ensureShips([{ id: SHIP_ID }], 4402);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const rec = intel.ship(SHIP_ID);
  assert.ok(rec && rec.detail);
  assert.equal(rec.detail.memberCount, 1);
});

test('MapIntel 合并连续详情通知，reset 取消待发刷新', async () => {
  const { MapIntel } = await import('../../extension/src/feats/system/map/map-intel.js');
  let changes = 0;
  const intel = new MapIntel({
    sendGuarded: async () => ({ ok: true, data: { allianceName: '联盟' } }),
    onChange: () => changes++,
  });
  intel.ensurePlayers([
    { id: '1', aid: 1 },
    { id: '2', aid: 2 },
  ]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(changes, 0);
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.equal(changes, 1);
  intel.ensurePlayers([{ id: '3', aid: 3 }]);
  intel.reset();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(changes, 1);
});

test('表格列宽按内容生成共享像素模板，隐藏页不重建 DOM，时钟不逐秒重绘筛选表', async () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  assert.match(src, /_naturalColumnWidths\(tab, rows\)/);
  assert.match(src, /nameWidth \+ 'px'/);
  assert.match(src, /c\.width \+ 'px'/);
  assert.doesNotMatch(src, /Math\.max\(1, this\._widths\[tab\]\[c\.key\]\) \+ 'fr'/);
  assert.match(src, /if \(tab !== this\._tab\) return/);
  assert.match(src, /count !== this\._filterCounts\.player/);
  assert.match(src, /overflow-x:hidden/);
  assert.match(src, /\.pcg-titlebar\{/);
  assert.match(src, /\.pcg-toolbar\{/);
});

test('向下拖动分隔条放大地图，向上拖动收小地图', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const listeners = {};
  const el = {
    offsetHeight: 10,
    classList: { add() {}, remove() {} },
    setAttribute() {},
    hasPointerCapture: () => false,
    addEventListener: (name, fn) => {
      listeners[name] = fn;
    },
  };
  const overlay = {
    _splitter: el,
    _body: { clientHeight: 1000 },
    _mapRatio: 0.5,
    _applyMapRatio() {},
  };
  MapOverlay.prototype._wireSplitter.call(overlay);
  listeners.pointerdown({
    button: 0,
    pointerId: 1,
    clientY: 100,
    preventDefault() {},
    stopPropagation() {},
  });
  listeners.pointermove({ pointerId: 1, clientY: 160, preventDefault() {} });
  assert.ok(Math.abs(overlay._mapRatio - 0.5634) < 0.001);
  listeners.pointermove({ pointerId: 1, clientY: 40, preventDefault() {} });
  assert.ok(Math.abs(overlay._mapRatio - 0.4366) < 0.001);
  listeners.keydown({ key: 'ArrowDown', preventDefault() {} });
  assert.ok(Math.abs(overlay._mapRatio - 0.4566) < 0.001);
  listeners.keydown({ key: 'ArrowUp', preventDefault() {} });
  assert.ok(Math.abs(overlay._mapRatio - 0.4366) < 0.001);
});

test('窄屏地图默认紧凑可收起，折叠态同步无障碍状态', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const savedWindow = globalThis.window;
  try {
    globalThis.window = {
      innerWidth: 360,
      innerHeight: 780,
      addEventListener() {},
      removeEventListener() {},
    };
    const attrs = {};
    const toggleAttrs = {};
    const toggleText = { textContent: '' };
    const bodyClasses = new Set();
    const overlay = Object.create(MapOverlay.prototype);
    Object.assign(overlay, {
      _body: {
        clientHeight: 600,
        classList: {
          toggle(name, on) {
            if (on) bodyClasses.add(name);
            else bodyClasses.delete(name);
          },
        },
      },
      _wrap: { style: {} },
      _splitter: {
        tabIndex: 0,
        setAttribute(key, value) {
          attrs[key] = value;
        },
      },
      _mapToggle: {
        title: '',
        setAttribute(key, value) {
          toggleAttrs[key] = value;
        },
        querySelector: () => toggleText,
      },
      _mapCollapsed: false,
      _mapRatio: 0.58,
      _syncCanvas() {},
    });
    overlay._applyMapRatio();
    assert.equal(overlay._wrap.style.height, '144px');
    assert.equal(overlay._wrap.style.flexBasis, '144px');
    assert.equal(attrs['aria-valuemin'], '136');
    assert.equal(attrs['aria-valuemax'], '148');
    assert.equal(attrs['aria-valuenow'], '144');
    assert.equal(overlay._splitter.tabIndex, -1);
    assert.equal(toggleAttrs['aria-expanded'], 'true');
    assert.equal(toggleAttrs['aria-label'], '收起地图');
    assert.equal(toggleText.textContent, '收起地图');
    assert.equal(bodyClasses.has('is-map-collapsed'), false);

    overlay._mapCollapsed = true;
    overlay._applyMapRatio();
    assert.equal(overlay._wrap.style.height, '0px');
    assert.equal(overlay._wrap.style.flexBasis, '0px');
    assert.equal(attrs['aria-valuenow'], '0');
    assert.equal(attrs['aria-valuetext'], '地图已收起');
    assert.equal(toggleAttrs['aria-expanded'], 'false');
    assert.equal(toggleAttrs['aria-label'], '展开地图');
    assert.equal(toggleText.textContent, '展开地图');
    assert.equal(bodyClasses.has('is-map-collapsed'), true);

    overlay._mapCollapsed = false;
    overlay._body.clientHeight = 400;
    overlay._applyMapRatio();
    assert.equal(overlay._wrap.style.height, '136px');
    overlay._body.clientHeight = 700;
    overlay._applyMapRatio();
    assert.equal(overlay._wrap.style.height, '148px');
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
});

test('窄屏分隔条禁用拖拽，点击切换按钮折叠地图并提示', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const savedWindow = globalThis.window;
  try {
    globalThis.window = {
      innerWidth: 360,
      innerHeight: 780,
      addEventListener() {},
      removeEventListener() {},
    };
    const splitterListeners = {};
    const toggleListeners = {};
    const overlay = Object.create(MapOverlay.prototype);
    Object.assign(overlay, {
      _body: { clientHeight: 600, classList: { toggle() {} } },
      _wrap: { style: {} },
      _splitter: {
        tabIndex: 0,
        classList: { add() {}, remove() {} },
        setAttribute() {},
        addEventListener(name, fn) {
          splitterListeners[name] = fn;
        },
      },
      _mapToggle: {
        title: '',
        setAttribute() {},
        querySelector: () => ({ textContent: '' }),
        addEventListener(name, fn) {
          toggleListeners[name] = fn;
        },
      },
      _mapCollapsed: false,
      _mapRatio: 0.5,
      _splitDrag: null,
      _applyMapRatio() {
        this._ratioCalls = (this._ratioCalls || 0) + 1;
      },
      toast(msg) {
        this._toasts = (this._toasts || []).concat(msg);
      },
    });
    MapOverlay.prototype._wireSplitter.call(overlay);
    splitterListeners.pointerdown({
      button: 0,
      pointerId: 1,
      clientY: 100,
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(overlay._splitDrag, null, '窄屏不应进入分隔条拖拽');
    const ev = { preventDefault() {}, stopPropagation() {} };
    toggleListeners.click(ev);
    assert.equal(overlay._mapCollapsed, true);
    assert.equal(overlay._ratioCalls, 1);
    assert.deepEqual(overlay._toasts, ['地图已收起 · 点上方展开']);
    toggleListeners.click(ev);
    assert.equal(overlay._mapCollapsed, false);
    assert.equal(overlay._ratioCalls, 2);
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
});

test('筛选选项默认收起，按钮显示启用数量且所有宽度可展开', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  assert.match(src, /class="pcg-mfilterbtn"/);
  assert.match(src, /aria-expanded="false" aria-controls="pcg-player-filters"/);
  assert.match(src, /<div class="pcg-filters" id="pcg-player-filters"/);
  assert.match(src, /\.pcg-win \.pcg-filters\{display:none;flex-basis:100%;width:100%;\}/);
  assert.match(src, /\.pcg-win \.pcg-tools\.mf-open \.pcg-filters\{display:flex;\}/);
  assert.match(src, /\.pcg-win \.pcg-mfilterbtn\.has-active \.pcg-fcount\{display:inline-flex;\}/);
  assert.match(src, /class="pcg-maptoggle"/);
  assert.match(src, /\.pcg-win \.pcg-body\.is-map-collapsed \.pcg-cwrap\{display:none;\}/);

  const classes = new Set();
  const attrs = {};
  const badge = { textContent: '' };
  const overlay = Object.create(MapOverlay.prototype);
  Object.assign(overlay, {
    _filterBtn: {
      classList: {
        toggle(name, on) {
          if (on) classes.add(name);
          else classes.delete(name);
        },
      },
      querySelector: () => badge,
      setAttribute(key, value) {
        attrs[key] = value;
      },
    },
    _playerFilter: 'all',
    _playerLevelMin: null,
  });
  overlay._syncFilterToggle();
  assert.equal(classes.has('has-active'), false);
  assert.equal(badge.textContent, '');
  assert.equal(attrs['aria-label'], '筛选');
  overlay._playerFilter = 'has';
  overlay._syncFilterToggle();
  assert.equal(classes.has('has-active'), true);
  assert.equal(badge.textContent, '1');
  assert.equal(attrs['aria-label'], '筛选，已启用 1 项');
  overlay._playerLevelMin = 50;
  overlay._syncFilterToggle();
  assert.equal(badge.textContent, '2');
  overlay._playerFilter = 'all';
  overlay._playerLevelMin = null;
  overlay._syncFilterToggle();
  assert.equal(classes.has('has-active'), false);
  assert.equal(badge.textContent, '');
});

test('块内清扫只查矩形格子，并保留本轮已确认与块外点', async () => {
  globalThis.window = { addEventListener() {} };
  const { MapStore } = await import('../../extension/src/feats/system/map/store.js');
  const store = new MapStore();
  store.loadedVk = 4402;
  store.meta.cols = 20;
  store.meta.rows = 20;
  const point = (x, y) => ({ x: x * 2, y, pointType: 1, k: 4402, v: 1 });
  store.upsertPoint(point(2, 3), 4402, 1); // 块内旧点
  store.upsertPoint(point(3, 3), 4402, 2); // 块内但已在本轮确认
  store.upsertPoint(point(12, 13), 4402, 1); // 块外
  assert.equal(store.purgeRange(4402, 2, 3, 3, 2, 2), 1);
  assert.equal(store.entities.has('4402:62'), false);
  assert.equal(store.entities.has('4402:63'), true);
  assert.equal(store.entities.has('4402:272'), true);
});

test('相同筛选点位不重复标脏 Canvas；位置变化仍重建', async () => {
  const { MapView } = await import('../../extension/src/feats/system/map/render.js');
  let invalidations = 0;
  const view = {
    allowedPoints: null,
    _pointKey: MapView.prototype._pointKey,
    _entityDirty: false,
    invalidate: () => invalidations++,
  };
  MapView.prototype.setAllowedPoints.call(view, [{ cx: 1, cy: 2, k: 4402 }]);
  MapView.prototype.setAllowedPoints.call(view, [{ cx: 1, cy: 2, k: 4402 }]);
  assert.equal(invalidations, 1);
  MapView.prototype.setAllowedPoints.call(view, [{ cx: 2, cy: 2, k: 4402 }]);
  assert.equal(invalidations, 2);
});

test('静态底图缓存签名覆盖 DPR 与扫描网格几何', async () => {
  const { MapView } = await import('../../extension/src/feats/system/map/render.js');
  const view = {
    zoom: 1,
    panX: 0,
    panY: 0,
    _w: 800,
    _h: 500,
    _dpr: 1,
    cols: 204,
    rows: 476,
    showGrid: true,
    _gg: { nx: 7, ny: 13, gw: 116.57, gh: 76, offY: 0 },
    _viewSigNow: MapView.prototype._viewSigNow,
  };
  const initial = MapView.prototype._baseSigNow.call(view);
  view._dpr = 2;
  assert.notEqual(MapView.prototype._baseSigNow.call(view), initial);
  view._dpr = 1;
  view._gg = { ...view._gg, gh: 80 };
  assert.notEqual(MapView.prototype._baseSigNow.call(view), initial);
  view._gg = { ...view._gg, gh: 76 };
  view.showGrid = false;
  assert.notEqual(MapView.prototype._baseSigNow.call(view), initial);
});

test('扫描动画以 30ms 最小间隔绘制，减少动态效果时不限帧', async () => {
  const { MapView } = await import('../../extension/src/feats/system/map/render.js');
  const callbacks = [];
  const oldRaf = globalThis.requestAnimationFrame;
  const nowDescriptor = Object.getOwnPropertyDescriptor(performance, 'now');
  let now = 0;
  globalThis.requestAnimationFrame = (callback) => {
    callbacks.push(callback);
    return callbacks.length;
  };
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
  try {
    const drawTimes = [];
    const view = {
      _raf: null,
      _reduceMotion: false,
      scanning: true,
      _trail: [],
      _lastDrawAt: 0,
      _draw: () => drawTimes.push(now),
      invalidate: MapView.prototype.invalidate,
    };
    MapView.prototype.invalidate.call(view);
    now = 10;
    callbacks.shift()();
    now = 20;
    callbacks.shift()();
    assert.deepEqual(drawTimes, []);
    now = 40;
    callbacks.shift()();
    now = 55;
    MapView.prototype.invalidate.call(view);
    now = 70;
    callbacks.shift()();
    assert.deepEqual(drawTimes, [40, 70]);

    view._reduceMotion = true;
    now = 71;
    MapView.prototype.invalidate.call(view);
    callbacks.shift()();
    assert.deepEqual(drawTimes, [40, 70, 71]);
  } finally {
    if (oldRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = oldRaf;
    if (nowDescriptor) Object.defineProperty(performance, 'now', nowDescriptor);
    else delete performance.now;
  }
});

test('901 增量归并处理 addPoints/updatePoints，游戏应答不重复吃 pointList', async () => {
  const { ingestWorldInfo } = await import('../../extension/src/feats/system/map/scanner.js');
  const { mapStore } = await import('../../extension/src/feats/system/map/store.js');
  mapStore.entities.clear();
  mapStore.loadedVk = 4402;
  const p1 = {
    x: 70,
    y: 528,
    k: 4402,
    pointType: 133,
    v: 1,
    extData: { marchId: SHIP_ID, fSid: 4030 },
  };
  const p2 = {
    x: 72,
    y: 528,
    k: 4402,
    pointType: 133,
    v: 1,
    extData: { marchId: '4949454225317954053', fSid: 4353 },
  };
  assert.equal(ingestWorldInfo({ pointList: [p1], addPoints: [p2] }, 4402, 1, false), 1);
  assert.equal(mapStore.entities.size, 1);
  assert.equal(ingestWorldInfo({ updatePoints: [{ ...p2, v: 2 }] }, 4402, 1, false), 1);
  assert.equal(Array.from(mapStore.entities.values())[0].v, 2);
  assert.equal(ingestWorldInfo({ pointList: [p1] }, 4402, 1, false), 0);
});

test('搜索模式位于列表面板头部，工具栏不承载标签栏', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  const listAt = src.indexOf('<div class="pcg-list">');
  const headAt = src.indexOf('pcg-listhead', listAt);
  const paneAt = src.indexOf('id="pcg-pane-player"');
  assert.ok(listAt > 0 && headAt > listAt && headAt < paneAt);
  const head = src.slice(headAt, paneAt);
  assert.match(head, /pcg-mode-label">搜索模式/);
  assert.match(head, /class="pcg-modes" role="tablist"/);
  const toolbar = src.slice(src.indexOf('<div class="pcg-toolbar"'), listAt);
  assert.equal(toolbar.includes('pcg-modes'), false);
  assert.match(src, /modes\.addEventListener\('click'/);
  assert.match(src, /modes\.addEventListener\('keydown'/);
  assert.equal(src.includes('pcg-tabs'), false);
  assert.equal(src.includes('pcg-foot'), false);
  assert.equal(src.includes('pcg-window-letter'), false);
});

test('矩形实体查询只访问覆盖格，清扫后不返回已删点', async () => {
  globalThis.window = { addEventListener() {} };
  const { MapStore } = await import('../../extension/src/feats/system/map/store.js');
  const store = new MapStore();
  store.loadedVk = 4402;
  store.meta.cols = 20;
  store.meta.rows = 20;
  const point = (x, y, v) => ({ x: x * 2, y, pointType: 1, k: 4402, v });
  store.upsertPoint(point(2, 3, 1), 4402, 1);
  store.upsertPoint(point(3, 3, 1), 4402, 1);
  store.upsertPoint(point(12, 13, 1), 4402, 1);
  assert.deepEqual(
    store.entitiesInRange(4402, 2, 3, 2, 1).map((e) => e.cellX),
    [2, 3],
  );
  assert.equal(store.entitiesInRange(4336, 0, 0, 20, 20).length, 0);
  store.purgeRange(4402, 2, 3, 2, 1, 2);
  assert.equal(store.entitiesInRange(4402, 2, 3, 2, 1).length, 0);
  assert.equal(store.entitiesInRange(4402, 12, 13, 1, 1).length, 1);
});

test('列表作用域实体渲染按目标点反查，不再遍历整桶或视口全部点', async () => {
  const { MapView } = await import('../../extension/src/feats/system/map/render.js');
  const calls = [];
  let rangeCalls = 0;
  const context = { setTransform() {}, clearRect() {}, beginPath() {}, arc() {}, fill() {} };
  const oldDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => context }),
  };
  try {
    const view = {
      store: {
        loadedVk: 4402,
        entities: new Map(),
        pointAt(...args) {
          calls.push(args);
          return [{ cellX: 2, cellY: 3, vk: 4402, k: 4402, pointType: 1 }][0];
        },
        entitiesInRange() {
          rangeCalls++;
          return [];
        },
      },
      allowedPoints: new Set(['4402:2:3']),
      activeVk: 4402,
      _ctx: {},
      _w: 100,
      _h: 80,
      _dpr: 1,
      entityCanvas: null,
      _entityDirty: true,
      _viewSig: '',
      _pointKey: MapView.prototype._pointKey,
      _s2w: (x, y) => ({ x, y }),
      _w2s: () => ({ x: 10, y: 10 }),
      _viewSigNow: () => 'test',
    };
    MapView.prototype._rebuildEntities.call(view);
    assert.equal(rangeCalls, 0);
    assert.deepEqual(calls, [[4402, 2, 3]]);
  } finally {
    globalThis.document = oldDocument;
  }
});

test('详情查询失败后退避，不会每次列表刷新都重试', async () => {
  const { MapIntel } = await import('../../extension/src/feats/system/map/map-intel.js');
  let sent = 0;
  const intel = new MapIntel({
    sendGuarded: async () => {
      sent++;
      return { ok: false };
    },
    onChange() {},
  });
  intel.ensurePlayers([{ id: '42', aid: 7 }]);
  await new Promise((resolve) => setImmediate(resolve));
  intel.ensurePlayers([{ id: '42', aid: 7 }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent, 1);
  assert.ok(intel._playerRetryAt.get('42') > Date.now());
});

test('扫描中取消周期整桶快照，并跳过扫描 901 的二次消费', () => {
  const scanner = readFileSync(
    new URL('../../extension/src/feats/system/map/scanner.js', import.meta.url),
    'utf8',
  );
  const globalMap = readFileSync(
    new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  assert.equal(scanner.includes('doneCount % 10 === 0'), false);
  assert.match(scanner, /if \(!running\) await mapStore\.persist\(\)/);
  assert.match(globalMap, /ctx\.on\.req\(CMD_GET_WORLD_INFO/);
  assert.match(globalMap, /if \(isScanResponse\(ev\)\) return/);
  assert.match(globalMap, /scanReqLog\[i\]\.ts <= ev\.reqTime/);
  assert.match(globalMap, /scanReqLog\.splice\(index, 1\)/);
  assert.match(globalMap, /scanner\.isCurrentRequest\(ev\.data\)/);
  assert.match(scanner, /export function isCurrentRequest\(data\)/);
  assert.match(scanner, /activeRequestBody === data/);
  assert.match(globalMap, /refreshListBlock\(b\)/);
  assert.match(globalMap, /entitiesInRange\(env\.vk, b\.cx0/);
  assert.match(
    globalMap,
    /if \(scanner\.isRunning\(\)\) scanner\.stop\(\);\s*\/\/ 停扫只阻止下一块[\s\S]*?await scanner\.whenIdle\(\);[\s\S]*?await mapStore\.clearPersisted\(\)/,
  );
});

test('停止扫描后 whenIdle 仍等待在飞 901 归并和块内收尾', async () => {
  const scanner = await import('../../extension/src/feats/system/map/scanner.js');
  const { mapStore } = await import('../../extension/src/feats/system/map/store.js');
  mapStore.entities.clear();
  mapStore.loadedVk = 4402;
  let release;
  let blockDone = false;
  let sentBody = null;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const ctx = {
    net: {
      sendGuarded: (_cmd, body) => {
        sentBody = body;
        return pending;
      },
    },
  };
  assert.equal(
    scanner.start(
      ctx,
      { k: 4402, dwellMs: 800, jitterMs: 0 },
      {
        onBlock: () => {
          blockDone = true;
        },
      },
    ),
    true,
  );
  assert.equal(scanner.isBusy(), true);
  assert.equal(scanner.isCurrentRequest(sentBody), true);
  assert.equal(scanner.isCurrentRequest({ ...sentBody }), false);
  let idle = false;
  const firstWait = scanner.whenIdle().then(() => {
    idle = true;
  });
  const secondWait = scanner.whenIdle();
  scanner.stop();
  await Promise.resolve();
  assert.equal(scanner.isRunning(), false);
  assert.equal(idle, false);
  assert.equal(blockDone, false);

  release({ ok: true, code: 0, data: { pointList: [] } });
  await Promise.all([firstWait, secondWait]);
  assert.equal(idle, true);
  assert.equal(blockDone, true);
  assert.equal(scanner.isBusy(), false);
  await scanner.whenIdle(); // 收手后再次等待立即完成
});

test('扫描中定位不再停扫，非正视角号不触发切区换桶', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  const locate = src.slice(
    src.indexOf('async function locateCell'),
    src.indexOf('/** handlers 回调面'),
  );
  assert.equal(locate.includes('scanner.stop()'), false);
  assert.match(locate, /await scanner\.whenIdle\(\)/);
  assert.match(src, /if \(nk <= 0 \|\| nk === lastVk\) return;/);
  assert.match(src, /return v > 0 \? v : scanner\.currentK\(\) \|\| 0;/);
  assert.match(src, /if \(vk > 0 && vk !== lastVk\) onViewChange\(vk\);/);
  const world = readFileSync(
    new URL('../../extension/src/core/acl/world.js', import.meta.url),
    'utf8',
  );
  assert.match(world, /if \(v > 0\) return v;/);
});

test('地图默认展示扫描到的全部点位，只有搜索/筛选时才跟随列表收窄', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  const fn = src.slice(
    src.indexOf('_renderMapPoints(players, ships)'),
    src.indexOf('_paintTable(tab'),
  );
  assert.match(fn, /this\.view\.setAllowedPoints\(null\)/);
  assert.match(src, /_listScopeOn\(\)/);
});

test('扫描只入库玩家城池与夺宝飞船，地图按当前页类型收口', () => {
  const scanner = readFileSync(
    new URL('../../extension/src/feats/system/map/scanner.js', import.meta.url),
    'utf8',
  );
  assert.match(
    scanner,
    /KEEP_POINT_TYPES = new Set\(\[CITY_POINT_TYPE, TREASURE_SHIP_POINT_TYPE\]\)/,
  );
  assert.match(scanner, /KEEP_POINT_TYPES\.has\(Number\(p && p\.pointType\)\)/);
  const render = readFileSync(
    new URL('../../extension/src/feats/system/map/render.js', import.meta.url),
    'utf8',
  );
  assert.match(render, /setPointTypes\(types\)/);
  assert.match(render, /this\.pointTypes\.has\(Number\(e\.pointType\)\)/);
  const overlay = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  assert.match(overlay, /tab === 'ship' \? \[TREASURE_SHIP_POINT_TYPE\] : \[CITY_POINT_TYPE\]/);
  assert.match(overlay, /this\.view\.setPointTypes\(this\._pointTypesOf\(this\._tab\)\)/);
});

test('玩家表按昵称/等级/战力/兵力/护盾排列，最右侧为定位动作列', () => {
  const overlay = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  const cols = overlay.slice(
    overlay.indexOf('const PLAYER_COLS'),
    overlay.indexOf('const SHIP_COLS'),
  );
  const labels = ['玩家昵称', '等级', '战力', '兵力', '护盾', '定位'];
  let last = -1;
  for (const label of labels) {
    const at = cols.indexOf(`label: '${label}'`);
    assert.ok(at > last, `${label} 列缺失或顺序不对`);
    last = at;
  }
  assert.equal(cols.includes(`label: '坐标'`), false);
  assert.equal(cols.includes(`label: '联盟'`), false);
  assert.equal(cols.includes(`label: '护盾时间'`), false);
  assert.match(overlay, /class="arrow\$\{active \? ' on' : ''\}"/);
  assert.match(overlay, /'⇅'/);
  assert.match(cols, /key: 'locate'[\s\S]*sortable: false/);
  assert.match(overlay, /class="pcg-locate"[^>]*data-coord=/);
  assert.match(overlay, /it\.level == null \|\| it\.level === ''/);
  assert.doesNotMatch(overlay, /'Lv' \+ esc\(it\.level\)/);
});

test('玩家表右侧列按内容生成紧凑像素列宽，手动列宽优先且名称列承接剩余空间', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const proto = MapOverlay.prototype;
  const rows = [
    {
      name: '甲',
      level: 100,
      basePower: 123456,
      baseTroops: 123456,
      shieldEnd: Date.now() + 3600000,
    },
  ];

  const natural = proto._naturalColumnWidths.call({}, 'player', rows);
  assert.ok(natural.level > 0 && natural.level < 100, `等级列自适应过宽: ${natural.level}`);
  assert.ok(
    natural.basePower > 0 && natural.basePower < 140,
    `战力列自适应过宽: ${natural.basePower}`,
  );
  assert.ok(
    natural.baseTroops > 0 && natural.baseTroops < 140,
    `兵力列自适应过宽: ${natural.baseTroops}`,
  );
  assert.ok(
    natural.shieldEnd > 0 && natural.shieldEnd < 160,
    `护盾列自适应过宽: ${natural.shieldEnd}`,
  );
  assert.ok(natural.locate >= 58 && natural.locate <= 90, `定位列宽度不合理: ${natural.locate}`);

  const table = { clientWidth: 800, style: {}, querySelectorAll: () => [] };
  const overlay = {
    _win: { querySelector: () => table },
    _manualWidths: { player: {} },
    _naturalWidths: { player: null },
    _naturalColumnWidths: proto._naturalColumnWidths,
    _visibleRows: { player: [] },
    _gridTemplates: { player: '' },
    _widths: { player: { name: 220 } },
    _effectiveWidths: { player: {} },
    _syncOrientation: () => false,
    _availableTableWidth: proto._availableTableWidth,
    _ratioWidths: proto._ratioWidths,
  };

  proto._syncGrid.call(overlay, 'player', rows);
  const parts = overlay._gridTemplates.player.split(' ');
  assert.equal(parts.length, 6);
  assert.ok(
    parts.every((part) => /^\d+px$/.test(part)),
    `列模板未全部使用像素: ${overlay._gridTemplates.player}`,
  );
  assert.equal(
    parts.reduce((sum, part) => sum + Number.parseInt(part, 10), 0),
    798,
  );
  assert.ok(Number.parseInt(parts[0], 10) >= 120, '名称列必须承接剩余宽度且保留可读下限');

  overlay._manualWidths.player.basePower = 90;
  proto._syncGrid.call(overlay, 'player', [
    {
      name: '乙',
      level: 100,
      basePower: 987654321,
      baseTroops: 987654321,
      shieldEnd: Date.now() + 7200000,
    },
  ]);
  assert.ok(overlay._gridTemplates.player.includes(' 90px'), '手动拖宽的列不应被自适应宽度覆盖');
  assert.equal(proto._resizableWidth.call(overlay, 'player', 'basePower'), 90);

  proto._syncGrid.call(overlay, 'player', rows);
  const narrowTable = { clientWidth: 360, style: {}, querySelectorAll: () => [] };
  const narrowOverlay = {
    _win: { querySelector: () => narrowTable },
    _manualWidths: { player: {} },
    _naturalWidths: { player: null },
    _naturalColumnWidths: proto._naturalColumnWidths,
    _visibleRows: { player: [] },
    _gridTemplates: { player: '' },
    _widths: { player: { name: 220 } },
    _effectiveWidths: { player: {} },
    _syncOrientation: () => false,
    _availableTableWidth: proto._availableTableWidth,
    _ratioWidths: proto._ratioWidths,
  };
  proto._syncGrid.call(narrowOverlay, 'player', rows);
  const narrowParts = narrowOverlay._gridTemplates.player.split(' ');
  assert.equal(narrowParts.length, 6);
  assert.ok(
    narrowParts.every((part) => /^\d+px$/.test(part)),
    `窄屏模板仍应全部使用像素: ${narrowOverlay._gridTemplates.player}`,
  );
  assert.equal(
    narrowParts.reduce((sum, part) => sum + Number.parseInt(part, 10), 0),
    358,
  );
  assert.ok(Number.parseInt(narrowParts[0], 10) >= 120, '窄屏也必须保留名称列可读下限');
});

test('横屏与竖屏各自使用默认列宽比例，手动拖列只固化当前视口方向的比例', async () => {
  const savedWindow = globalThis.window;
  try {
    globalThis.window = {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
    };
    const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
    const overlay = new MapOverlay({});
    const defaults = overlay.getColWidths();
    assert.equal(defaults.version, 1);
    for (const orientation of ['landscape', 'portrait']) {
      for (const tab of ['player', 'ship']) {
        const ratios = defaults[orientation][tab];
        const values = Object.values(ratios);
        assert.equal(values.length, 5 + (tab === 'player' ? 1 : 0));
        assert.ok(values.every((value) => Number(value) > 0));
        assert.ok(Math.abs(values.reduce((sum, value) => sum + Number(value), 0) - 1) < 0.001);
      }
    }

    const rows = [{ name: '甲', level: 100, basePower: 123456, baseTroops: 654321 }];
    const useTable = (width) => {
      const table = { clientWidth: width, style: {}, querySelectorAll: () => [] };
      overlay._win = { querySelector: () => table };
      overlay._manualWidths = { player: {}, ship: {} };
      overlay._naturalWidths = { player: null, ship: null };
      overlay._effectiveWidths = { player: {}, ship: {} };
      overlay._gridTemplates = { player: '', ship: '' };
      overlay._visibleRows = { player: rows, ship: [] };
      return table;
    };

    globalThis.window = {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
    };
    useTable(800);
    overlay._syncGrid('player', rows);
    const landscapeTemplate = overlay._gridTemplates.player.split(' ');
    const landscapeWidths = landscapeTemplate.map((value) => Number.parseInt(value, 10));
    assert.equal(landscapeWidths.length, 6);
    assert.equal(
      landscapeWidths.reduce((sum, value) => sum + value, 0),
      798,
    );

    globalThis.window = {
      innerWidth: 500,
      innerHeight: 1000,
      addEventListener() {},
      removeEventListener() {},
    };
    useTable(800);
    overlay._syncGrid('player', rows);
    const portraitTemplate = overlay._gridTemplates.player.split(' ');
    const portraitWidths = portraitTemplate.map((value) => Number.parseInt(value, 10));
    assert.equal(portraitWidths.length, 6);
    assert.equal(
      portraitWidths.reduce((sum, value) => sum + value, 0),
      798,
    );
    assert.equal(overlay._orientation, 'portrait');
    assert.ok(
      portraitWidths[0] !== landscapeWidths[0],
      `横竖屏默认名称列宽度应不同: ${landscapeWidths[0]} vs ${portraitWidths[0]}`,
    );

    const dragged = {
      name: 300,
      level: 80,
      basePower: 120,
      baseTroops: 100,
      shieldEnd: 138,
      locate: 60,
    };
    overlay._effectiveWidths.player = Object.assign({}, dragged);
    overlay._captureColRatios('player');
    const portrait = overlay.getColWidths().portrait.player;
    for (const [key, value] of Object.entries(dragged)) {
      assert.ok(Math.abs(Number(portrait[key]) - value / 798) < 0.002, `${key}: ${portrait[key]}`);
    }
    assert.deepEqual(overlay._manualWidths.player, {});
    useTable(800);
    overlay._syncGrid('player', rows);
    const captured = overlay._gridTemplates.player
      .split(' ')
      .map((value) => Number.parseInt(value, 10));
    assert.equal(
      captured.reduce((sum, value) => sum + value, 0),
      798,
    );

    globalThis.window = {
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
    };
    useTable(800);
    overlay._syncGrid('player', rows);
    assert.equal(overlay._orientation, 'landscape');
    assert.equal(
      overlay._gridTemplates.player,
      landscapeTemplate.join(' '),
      '切回横屏必须恢复横屏比例档',
    );

    const globalMap = readFileSync(
      new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
      'utf8',
    );
    assert.match(globalMap, /const COL_WIDTH_KEY = 'pocketcc\.map\.colWidths';/);
    assert.match(globalMap, /onColWidthsChange: \(ratios\) => \{/);
    assert.match(globalMap, /storage\.set\(COL_WIDTH_KEY, ratios\)/);
    assert.match(globalMap, /storage\s*\.get\(COL_WIDTH_KEY\)/);
    assert.match(globalMap, /overlay\.setColWidths\(r\)/);
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
});

test('最小缩放整图铺满显示区域：横向按视口宽度拉宽，缩放与复位以 MIN_ZOOM 为下限', () => {
  const render = readFileSync(
    new URL('../../extension/src/feats/system/map/render.js', import.meta.url),
    'utf8',
  );
  // 宽度优先：y 基准 = 高度适配，x 基准 = 宽度适配（zoom=1 即整图长宽贴合面板）
  assert.match(
    render,
    /const base = this\._fitWidth \? heightFit : Math\.min\(widthFit, heightFit\)/,
  );
  assert.match(
    render,
    /_scaleX\(\) \{\s*return this\._fitWidth \? \(this\._w \/ this\.cols\) \* this\.zoom/,
  );
  assert.match(render, /x: this\._w \/ 2 \+ \(wx - this\.cols \/ 2\) \* this\._scaleX\(\)/);
  assert.match(render, /this\.zoom = Math\.max\(MIN_ZOOM, Math\.min\(MAX_ZOOM/);
  const fit = render.slice(render.indexOf('fit() {'), render.indexOf('toggleGrid()'));
  assert.match(fit, /this\.zoom = MIN_ZOOM/);
  // 不再存在动态最小缩放函数（最小缩放即全图铺满，无二次下限）
  assert.doesNotMatch(render, /_minZoom/);
});

test('工具栏改为状态胶囊 + 进度条两行，保留扫描状态按钮且不回归旧元素', () => {
  const overlay = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  const globalMap = readFileSync(
    new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  assert.match(overlay, /<span class="pcg-prog"><span class="pcg-text">/);
  assert.match(overlay, /\.pcg-win \.pcg-tl-progress \.pcg-track\{[^}]*height:5px/);
  // fill 必须 display:block，inline span 上 width/height 不生效会永远空条
  assert.match(overlay, /\.pcg-fill\{display:block;height:100%/);
  assert.match(overlay, /class="pcg-live is-ready">已就绪/);
  assert.match(overlay, /class="pcg-mapbtn primary act-scan" type="button">开始扫描/);
  assert.match(overlay, /class="pcg-mapbtn warn act-stop" type="button" disabled>停止扫描/);
  assert.match(
    overlay,
    /class="pcg-mapbtn act-clear" type="button" title="清空本区已扫点位">清空本区/,
  );
  assert.match(overlay, /this\._btnScan\.textContent = '扫描中…'/);
  assert.match(overlay, /this\._btnScan\.textContent = '开始扫描'/);
  assert.match(overlay, /this\._btnScan\.textContent = '重新扫描'/);
  assert.match(
    overlay,
    /this\._btnClear\.textContent = this\._clearing \? '确认清空？' : '清空本区'/,
  );
  assert.match(overlay, /this\._srvBadge\.textContent = k \+ '区'/);
  assert.match(overlay, /pcg-mapcontrols" role="group" aria-label="地图缩放"/);
  assert.match(overlay, /id="btnZoomIn"[^>]*aria-label="放大"/);
  assert.match(overlay, /id="btnZoomOut"[^>]*aria-label="缩小"/);
  assert.match(overlay, /id="btnFit"[^>]*aria-label="适应全图"/);
  assert.match(overlay, /id="btnPickStart"[^>]*aria-pressed="false"/);
  assert.match(overlay, /id="chipFilter"/);
  assert.match(overlay, /id="mobilebarPlayer"/);
  assert.match(overlay, /id="mobilebarShip"/);
  assert.doesNotMatch(
    overlay,
    /<div class="pcg-legend">[\s\S]*?玩家目标[\s\S]*?夺宝飞船[\s\S]*?<\/div>/,
  );
  assert.doesNotMatch(overlay, /class="pcg-mapbtn act-clear" title="清空本区已扫点位">清空/);
  assert.doesNotMatch(overlay, /'区 ' \+ k/);
  assert.doesNotMatch(overlay, /pcg-status/);
  assert.doesNotMatch(overlay, /setStatus\(/);
  assert.doesNotMatch(globalMap, /overlay\.setStatus/);
  assert.doesNotMatch(overlay, /class="pcg-dim"/);
  assert.doesNotMatch(overlay, /pcg-mapviewactions/);
  assert.doesNotMatch(overlay, /class="pcg-btn act-fit"/);
  assert.doesNotMatch(overlay, /class="pcg-btn act-zin"/);
  assert.doesNotMatch(overlay, /class="pcg-btn act-zout"/);
  assert.doesNotMatch(overlay, /class="pcg-btn act-grid"/);
  assert.doesNotMatch(overlay, /note \? ' · ' \+ note/);
  assert.doesNotMatch(overlay, /pcg-key-hint/);
});

test('隐藏网格按钮后 Canvas 网格仍默认开启', () => {
  const render = readFileSync(
    new URL('../../extension/src/feats/system/map/render.js', import.meta.url),
    'utf8',
  );
  assert.match(render, /this\.showGrid = !\(opts && opts\.showGrid === false\)/);
});

test('缺少进度条 DOM 时 setProgress 仍刷新扫描状态与开始/停止按钮', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const scanning = [];
  const overlay = {
    _fill: null,
    _progText: null,
    _livePill: { textContent: '' },
    _btnScan: { disabled: false },
    _btnStop: { disabled: true },
    view: { setScanning: (value) => scanning.push(value) },
  };
  MapOverlay.prototype.setProgress.call(overlay, { done: 2, total: 5, running: true }, '已存 9 点');
  assert.equal(overlay._livePill.textContent, '扫描中');
  assert.equal(overlay._btnScan.disabled, true);
  assert.equal(overlay._btnStop.disabled, false);
  assert.deepEqual(scanning, [true]);
  MapOverlay.prototype.setProgress.call(
    overlay,
    { done: 5, total: 5, running: false },
    '已存 9 点',
  );
  assert.equal(overlay._livePill.textContent, '已就绪');
  assert.equal(overlay._btnScan.disabled, false);
  assert.equal(overlay._btnStop.disabled, true);
  assert.deepEqual(scanning, [true, false]);
});

test('工具栏状态胶囊/新鲜度/进度条/按钮按扫描阶段切换', async () => {
  const { MapOverlay, relTime } =
    await import('../../extension/src/feats/system/map/map-overlay.js');
  const mkEl = () => {
    const classes = new Set();
    const el = {
      textContent: '',
      innerHTML: '',
      disabled: false,
      hidden: false,
      style: {},
      dataset: {},
      classes,
      classList: {
        toggle: (c, on) => {
          const next = on === undefined ? !classes.has(c) : !!on;
          if (next) classes.add(c);
          else classes.delete(c);
        },
        remove: (c) => classes.delete(c),
        add: (c) => classes.add(c),
        contains: (c) => classes.has(c),
      },
    };
    Object.defineProperty(el, 'className', {
      get: () => [...classes].join(' '),
      set: (v) => {
        classes.clear();
        String(v)
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
    });
    return el;
  };
  const overlay = Object.create(MapOverlay.prototype);
  Object.assign(overlay, {
    _win: mkEl(),
    _livePill: mkEl(),
    _progText: mkEl(),
    _progMeta: mkEl(),
    _fill: mkEl(),
    _btnScan: mkEl(),
    _btnStop: mkEl(),
    _btnClear: mkEl(),
    _clearing: false,
    _clearTimer: null,
    _scanView: null,
    _playerFilter: 'all',
    _playerLevelMin: null,
    _tab: 'player',
    _players: [],
    _paintTables() {},
    view: {
      calls: [],
      setScanning(v) {
        this.calls.push(v);
      },
    },
  });
  const now = Date.now();

  overlay.setProgress({ done: 0, total: 91, running: false, count: 0 });
  assert.equal(overlay._livePill.textContent, '未扫描');
  assert.equal(overlay._win.dataset.scan, 'idle');
  assert.equal(overlay._progText.textContent, '0/91');
  assert.equal(overlay._progMeta.textContent, '暂无点位');
  assert.equal(overlay._btnScan.textContent, '开始扫描');
  assert.equal(overlay._btnScan.disabled, false);
  assert.equal(overlay._btnStop.disabled, true);
  assert.equal(overlay._btnClear.disabled, true);
  assert.equal(overlay._fill.style.width, '0.0%');
  assert.equal(overlay._livePill.className, 'pcg-live is-idle');

  overlay.setProgress({ done: 12, total: 91, running: true, count: 5 });
  assert.equal(overlay._livePill.textContent, '扫描中');
  assert.equal(overlay._win.dataset.scan, 'scanning');
  assert.equal(overlay._progText.textContent, '进度 12/91');
  assert.equal(overlay._progMeta.innerHTML, '已存 <b>5</b> 点');
  assert.equal(overlay._btnScan.textContent, '扫描中…');
  assert.equal(overlay._btnScan.disabled, true);
  assert.equal(overlay._btnStop.disabled, false);
  assert.equal(overlay._btnClear.disabled, false);
  assert.equal(overlay._fill.style.width, '13.2%');

  overlay.setProgress({
    done: 42,
    total: 91,
    running: false,
    stopped: true,
    count: 30,
    updatedAt: now - 5 * 60 * 1000,
  });
  assert.equal(overlay._livePill.textContent, '已停止');
  assert.equal(overlay._win.dataset.scan, 'stopped');
  assert.equal(overlay._progText.textContent, '进度 42/91');
  assert.match(overlay._progMeta.innerHTML, /30<\/b> 点 · 5 分钟前/);
  assert.equal(overlay._btnScan.textContent, '重新扫描');
  assert.equal(overlay._btnScan.disabled, false);
  assert.equal(overlay._fill.style.width, '46.2%');

  overlay.setProgress({
    done: 91,
    total: 91,
    running: false,
    count: 120,
    updatedAt: now - 2 * 60 * 1000,
  });
  assert.equal(overlay._livePill.textContent, '已就绪');
  assert.equal(overlay._win.dataset.scan, 'done');
  assert.equal(overlay._progText.textContent, '已完成 91/91');
  assert.equal(overlay._progMeta.innerHTML, '<b>120</b> 点 · 2 分钟前');
  assert.equal(overlay._fill.style.width, '100.0%');
  assert.equal(overlay._btnScan.textContent, '重新扫描');
  assert.equal(overlay._btnClear.disabled, false);

  overlay.setProgress({
    done: 91,
    total: 91,
    running: false,
    count: 120,
    updatedAt: now - 25 * 3600 * 1000,
  });
  assert.equal(overlay._livePill.textContent, '已过期');
  assert.equal(overlay._win.dataset.scan, 'done');
  assert.match(overlay._progMeta.innerHTML, /已过期/);
  assert.ok(overlay._progMeta.classes.has('stale'));

  assert.equal(relTime(0, now), '');
  assert.equal(relTime(now - 30 * 1000, now), '刚刚');
  assert.equal(relTime(now - 2 * 60 * 1000, now), '2 分钟前');
  assert.equal(relTime(now - 3 * 3600 * 1000, now), '3 小时前');
  assert.equal(relTime(now - 2 * 24 * 3600 * 1000, now), '2 天前');
});

test('空状态分场景文案：未扫描/扫描中/筛选无结果/暂无飞船', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const overlay = Object.create(MapOverlay.prototype);
  Object.assign(overlay, {
    _scanView: { done: 0, total: 91, running: false, count: 0, updatedAt: 0, stopped: false },
    _playerFilter: 'all',
    _playerLevelMin: null,
    _players: [],
    _win: { querySelector: () => ({ value: '' }) },
  });
  let html = overlay._emptyHtml('player');
  assert.match(html, /本区还没有扫描数据/);
  assert.match(html, /采集当前区的玩家城池点位/);
  assert.match(html, /act-empty-scan/);
  assert.match(overlay._emptyHtml('ship'), /采集当前区的夺宝飞船点位/);

  overlay._scanView = { done: 6, total: 91, running: true, count: 0, updatedAt: 0, stopped: false };
  html = overlay._emptyHtml('player');
  assert.match(html, /正在扫描本区点位…/);
  assert.match(html, /扫完后玩家城池会自动出现在这里/);
  assert.match(overlay._emptyHtml('ship'), /扫完后夺宝飞船会自动出现在这里/);

  overlay._scanView = {
    done: 91,
    total: 91,
    running: false,
    count: 20,
    updatedAt: Date.now(),
    stopped: false,
  };
  overlay._playerFilter = 'has';
  html = overlay._emptyHtml('player');
  assert.match(html, /没有符合筛选的玩家/);
  assert.match(html, /act-empty-clear/);
  assert.match(html, /清除筛选/);
  assert.match(overlay._emptyHtml('ship'), /本区暂未发现外来夺宝飞船/);
  assert.match(overlay._emptyHtml('ship'), /点「重新扫描」更新/);
});

test('地图徽标联动：起扫块、拾取提示与筛选结果一键清除', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const overlay = Object.create(MapOverlay.prototype);
  Object.assign(overlay, {
    _win: {
      querySelector: () => ({ value: '' }),
      querySelectorAll: () => [],
    },
    _tab: 'player',
    _playerFilter: 'all',
    _playerLevelMin: null,
    _startBlock: null,
    _pickStart: false,
    _players: [
      { name: 'a', shieldEnd: 0 },
      { name: 'b', shieldEnd: Date.now() + 60000 },
    ],
    _chipStart: { hidden: true },
    _chipStartText: { textContent: '' },
    _chipPickHint: { hidden: true },
    _chipFilter: { hidden: true },
    _chipFilterCount: { textContent: '' },
    _fillSortControls() {},
    view: {
      calls: [],
      setStartBlock(b) {
        this.calls.push(b);
      },
    },
    _paintTables() {},
  });
  overlay.setStartBlock({ i: 3, j: 4 });
  assert.deepEqual(overlay._startBlock, { i: 3, j: 4 });
  assert.equal(overlay._chipStart.hidden, false);
  assert.equal(overlay._chipStartText.textContent, '3,4');
  assert.deepEqual(overlay.view.calls.at(-1), { i: 3, j: 4 });

  overlay._playerFilter = 'has';
  overlay._updateMapChips();
  assert.equal(overlay._chipFilter.hidden, false);
  assert.equal(overlay._chipFilterCount.textContent, '1');
  overlay._tab = 'ship';
  overlay._updateMapChips();
  assert.equal(overlay._chipFilter.hidden, true);

  overlay._pickStart = true;
  overlay._updateMapChips();
  assert.equal(overlay._chipPickHint.hidden, false);
  overlay._pickStart = false;
  overlay.setStartBlock(null);
  assert.equal(overlay._chipStart.hidden, true);
  assert.equal(overlay.view.calls.at(-1), null);

  // 清除筛选复位搜索/等级/护盾并重绘
  const input = { value: 'abc' };
  const lv = { value: '50' };
  const filters = [
    { dataset: { pfilter: 'has' }, classList: { toggle() {} }, setAttribute() {} },
    { dataset: { pfilter: 'all' }, classList: { toggle() {} }, setAttribute() {} },
  ];
  overlay._win = {
    querySelector: (sel) => (sel === '.pcg-lsearch' ? input : sel === '.pcg-lvmin' ? lv : null),
    querySelectorAll: (sel) => (sel === '[data-pfilter]' ? filters : []),
  };
  overlay._playerFilter = 'has';
  overlay._playerLevelMin = 50;
  let painted = 0;
  overlay._paintTables = () => painted++;
  overlay._clearPlayerFilters();
  assert.equal(overlay._playerFilter, 'all');
  assert.equal(overlay._playerLevelMin, null);
  assert.equal(input.value, '');
  assert.equal(lv.value, '');
  assert.equal(painted, 1);
});

test('选中态写入列表行并支持移动端单键排序', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const player = MapOverlay.prototype._renderRow.call(
    { _expandedShips: new Set(), _selectedKey: 'p:123' },
    {
      id: '123',
      name: '测试玩家',
      level: 100,
      basePower: 1,
      baseTroops: 2,
      shieldEnd: 0,
      gx: 1,
      gy: 2,
      cx: 1,
      cy: 2,
      k: 1,
    },
    0,
    true,
  );
  assert.match(player, /class="pcg-tr pcg-trow on" data-row="0" data-id="123"/);
  assert.match(player, /data-id="123" title="直达 X1 Y2"/);
  const ship = MapOverlay.prototype._renderShipRow.call(
    { _expandedShips: new Set(), _selectedKey: 's:s1' },
    { id: 's1', name: '船', members: 1, maxMembers: 5, cx: 1, cy: 2, gx: 3, gy: 4 },
    0,
  );
  assert.match(ship, /class="pcg-tr pcg-trow pcg-shiprow on" data-row="0" data-id="s1"/);

  const toggled = [];
  const rows = [
    {
      dataset: { id: '123' },
      classList: {
        contains: (c) => (c === 'pcg-shiprow' ? false : false),
        toggle: (c, on) => toggled.push(['123', c, on]),
      },
    },
  ];
  const selStub = Object.create(MapOverlay.prototype);
  Object.assign(selStub, {
    _selectedKey: 'p:123',
    _win: { querySelectorAll: () => rows },
  });
  selStub.refreshRowSelection();
  assert.deepEqual(toggled, [['123', 'on', true]]);

  const mob = Object.create(MapOverlay.prototype);
  Object.assign(mob, {
    _sort: {
      player: { keys: [{ key: 'name', dir: 1 }] },
      ship: { keys: [{ key: 'name', dir: 1 }] },
    },
    _paintTables() {},
  });
  mob._applyMobileSort('player', 'level', -1);
  assert.deepEqual(mob._sort.player.keys, [{ key: 'level', dir: -1 }]);
  mob._applyMobileSort('ship', 'troopsTotal', 1);
  assert.deepEqual(mob._sort.ship.keys, [{ key: 'troopsTotal', dir: 1 }]);

  const dirBtn = { textContent: '', title: '', setAttribute() {} };
  const select = { options: { length: 0 }, innerHTML: '', value: '' };
  mob._mbarSort = { player: select };
  mob._mbarDir = { player: dirBtn };
  mob._fillSortControls('player');
  assert.match(select.innerHTML, /昵称/);
  assert.match(select.innerHTML, /等级/);
  assert.match(select.innerHTML, /战力/);
  assert.match(select.innerHTML, /兵力/);
  assert.match(select.innerHTML, /护盾/);
  assert.equal(dirBtn.textContent, '↓');
  assert.match(dirBtn.title, /当前降序/);
});

test('地图定位环/起扫块命中块与双指缩放入口', async () => {
  const { MapView } = await import('../../extension/src/feats/system/map/render.js');
  const { SCAN_GRID } = await import('../../extension/src/feats/system/map/map-meta.js');
  let invalidated = 0;
  const view = {
    _gg: SCAN_GRID,
    selectedPoint: null,
    invalidate() {
      invalidated++;
    },
  };
  MapView.prototype.setSelectedPoint.call(view, 12.9, 34.1);
  assert.deepEqual(view.selectedPoint, { cx: 12, cy: 34 });
  MapView.prototype.setSelectedPoint.call(view, null, null);
  assert.equal(view.selectedPoint, null);
  assert.equal(invalidated, 2);

  const blk = MapView.prototype.blockIndexAt.call(view, 200, 100);
  assert.deepEqual(blk, { i: 3, j: 1 });
  const clamped = MapView.prototype.blockIndexAt.call(view, 9999, 9999);
  assert.deepEqual(clamped, { i: SCAN_GRID.nx - 1, j: SCAN_GRID.ny - 1 });

  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/render.js', import.meta.url),
    'utf8',
  );
  assert.match(src, /this\.onViewChange = \(opts && opts\.onViewChange\) \|\| null/);
  assert.match(src, /this\._pointers = new Map\(\)/);
  assert.match(src, /this\._pinch = /);
  assert.match(src, /is-dragging/);
  assert.match(src, /pointercancel', this\._onCancel/);
  assert.match(src, /setSelectedPoint\(cx, cy\)/);
  assert.match(src, /blockIndexAt\(cellX, cellY\)/);
  assert.match(src, /if \(this\.selectedPoint\) \{/);
});

test('scanner.resetProgress 清空已停扫描进度且运行中拒绝复位', async () => {
  const scanner = await import('../../extension/src/feats/system/map/scanner.js');
  const { mapStore } = await import('../../extension/src/feats/system/map/store.js');
  mapStore.entities.clear();
  mapStore.loadedVk = 4402;
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const ctx = { net: { sendGuarded: () => pending } };
  assert.equal(scanner.start(ctx, { k: 4402, dwellMs: 800, jitterMs: 0 }, {}), true);
  assert.equal(scanner.resetProgress(), false);
  scanner.stop();
  release({ ok: true, code: 0, data: { pointList: [] } });
  await scanner.whenIdle();
  assert.equal(scanner.progress().done, 1);
  assert.equal(scanner.progress().total, 91);
  assert.equal(scanner.resetProgress(), true);
  assert.deepEqual(scanner.progress(), { done: 0, total: 0, running: false });
});

test('全局地图分层刷新进度，清空与起扫块回调接入扫描生命周期', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  const refresh = src.slice(
    src.indexOf('function refreshBucket('),
    src.indexOf('function applyView('),
  );
  assert.match(refresh, /const fallbackTotal = SCAN_GRID\.nx \* SCAN_GRID\.ny;/);
  assert.match(refresh, /const sameBucket = !curK \|\| curK === key;/);
  assert.match(refresh, /done,\s*total,/);
  assert.match(refresh, /count: n,/);
  assert.match(refresh, /updatedAt: stamp,/);
  assert.match(refresh, /stopped,/);
  assert.match(src, /refreshBucket\(scanner\.currentK\(\) \|\| lastVk, Date\.now\(\)\)/);
  assert.match(src, /scanner\.resetProgress\(\)/);
  const clear = src.slice(
    src.indexOf('function clearCurrentBucket('),
    src.indexOf('/**\n * 定位：'),
  );
  assert.match(clear, /scanner\.stop\(\)/);
  assert.match(clear, /scanner\.whenIdle\(\)\.then\(finish\)/);
  assert.match(clear, /mapStore\.clearBucket\(vk\)/);
  assert.match(clear, /mapStore\.persist\(true\)/);
  assert.match(clear, /overlay\.clearPointState\(\)/);
  assert.match(src, /onCellPick: \(i, j\) => \{/);
  assert.match(src, /onStartBlockClear: clearStartBlock/);
});

test('玩家行等级只显示数字，坐标仅在定位按钮内作为提示', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const html = MapOverlay.prototype._renderRow.call(
    { _expandedShips: new Set() },
    {
      name: '测试玩家',
      level: 100,
      basePower: 123456,
      baseTroops: 1000,
      shieldEnd: Date.now() + 60000,
      gx: 814,
      gy: 402,
      cx: 407,
      cy: 402,
      k: 4340,
    },
    0,
    true,
  );
  assert.match(html, /class="pcg-td right pcg-level-numcell">100</);
  assert.doesNotMatch(html, /pcg-avatar/);
  assert.doesNotMatch(html, /Lv100/);
  assert.match(html, /class="pcg-locate"/);
  assert.match(html, /title="直达 X814 Y402"/);
  assert.equal((html.match(/class="pcg-td/g) || []).length, 6);
});

test('列表筛选分组：等级 ≥N 与护盾三态独立生效，落单筛选项移除', () => {
  const overlay = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  assert.match(overlay, /pcg-fgroup" role="group" aria-label="等级过滤"/);
  assert.match(overlay, /pcg-fnum pcg-lvmin/);
  assert.match(overlay, /pcg-fgroup" role="group" aria-label="护盾过滤"/);
  assert.doesNotMatch(overlay, /data-pfilter="solo"/);
  assert.match(
    overlay,
    /this\._playerLevelMin != null && !\(Number\(p\.level\) >= this\._playerLevelMin\)/,
  );
  assert.match(
    overlay,
    /this\._playerLevelMin = isFinite\(v\) && v >= 0 \? Math\.floor\(v\) : null/,
  );
  assert.match(overlay, /return this\._playerFilter !== 'all' \|\| this\._playerLevelMin != null/);
});

test('表头支持组合排序：Shift+点击追加次级键并标序号', () => {
  const overlay = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  assert.match(overlay, /player: \{ keys: \[\{ key: 'name', dir: 1 \}\] \}/);
  assert.match(overlay, /if \(e\.shiftKey\) \{/);
  assert.match(overlay, /st\.keys\.push\(\{ key, dir: this\._defaultDir\(key\) \}\)/);
  assert.match(overlay, /for \(const st of keys\)/);
  assert.match(overlay, /sortKeys\.length > 1 \? idx \+ 1 : ''/);
});

test('等级输入隐藏数字步进器，列表滚动条为细窄深色样式', () => {
  const overlay = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  // number 输入框：隐藏上下步进箭头，去掉外观控件
  assert.match(overlay, /\.pcg-fnum::-webkit-inner-spin-button[^{]*\{-webkit-appearance:none/);
  assert.match(overlay, /appearance:textfield/);
  // 列表滚动条：细窄、深色滑块、无两端箭头按钮
  assert.match(overlay, /\.pcg-tablewrap::-webkit-scrollbar\{width:8px/);
  assert.match(overlay, /\.pcg-tablewrap::-webkit-scrollbar-button\{display:none;\}/);
  assert.match(overlay, /scrollbar-width:thin/);
});

test('组合排序按主键→次键依次比较', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const view = {
    _sort: {
      player: {
        keys: [
          { key: 'name', dir: 1 },
          { key: 'level', dir: -1 },
        ],
      },
    },
    _compareBy: MapOverlay.prototype._compareBy,
  };
  const rows = [
    { name: 'b', level: 90 },
    { name: 'a', level: 90 },
    { name: 'a', level: 95 },
  ];
  const sorted = MapOverlay.prototype._sortRows.call(view, rows, 'player');
  assert.deepEqual(
    sorted.map((r) => r.name + r.level),
    ['a95', 'a90', 'b90'],
  );
});

test('飞船详情 7578 只用 type=1，且与 7571 串行间隔发送', () => {
  const intel = readFileSync(
    new URL('../../extension/src/feats/system/map/map-intel.js', import.meta.url),
    'utf8',
  );
  // 7578 type=1 是游戏队伍详情面板同款（成员列表）；type=2 是拦截列表，不适用于任意船。
  assert.match(intel, /const SHIP_MARCHES_CMD = 7578;/);
  assert.match(intel, /crossTreasureGetMarchInfos: \{ treasureId: bits\.int64\(id\), type: 1 \}/);
  assert.doesNotMatch(intel, /type:\s*2/);
  // 7571 与 7578 同毫秒并发曾触发服务器断连：必须先 7571、隔 SHIP_MARCH_DELAY_MS 再 7578。
  const infoAt = intel.indexOf('SHIP_INFO_CMD,');
  const marchAt = intel.indexOf('SHIP_MARCHES_CMD,');
  assert.ok(infoAt >= 0 && marchAt > infoAt);
  assert.match(intel, /await delay\(SHIP_MARCH_DELAY_MS\);/);
});

test('扫描期间发布列表会合并 7571 详情，人数不吃旧缓存', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  const publish = src.slice(src.indexOf('function publishList('));
  assert.match(publish, /applyShipDetail\(row\);/);
});

test('夺宝列表在人数前展示队伍总兵力，成员名单默认收起可展开', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/map-overlay.js', import.meta.url),
    'utf8',
  );
  const troopsIdx = src.indexOf("label: '队伍总兵力'");
  const membersIdx = src.indexOf("label: '人数'");
  assert.ok(troopsIdx >= 0 && membersIdx > troopsIdx);
  // 默认收起：展开集合初始为空，成员列表仅对该 id 展开时渲染。
  assert.match(src, /this\._expandedShips = new Set\(\);/);
  assert.match(src, /this\._expandedShips\.has\(String\(it\.id\)\)/);
  assert.match(src, /data-shipexp=/);
  assert.match(src, /const expanded = this\._expandedShips\.has\(String\(it\.id\)\);/);
  // 整条成员入口 + 纵向成员名单；旧小三角与「满编」筛选行已移除。
  assert.match(src, /class="pcg-shiptoggle"/);
  assert.match(src, /成员名单/);
  assert.match(src, /class="pcg-members"/);
  assert.match(src, /class="pcg-member"/);
  assert.match(src, /\.pcg-shiprow\[data-expanded="true"\]/);
  assert.doesNotMatch(src, /pcg-shipexp/);
  assert.doesNotMatch(src, /data-sfilter/);
  assert.doesNotMatch(src, /满编/);
  assert.doesNotMatch(src, /全部飞船/);
});

test('夺宝飞船成员名单渲染为纵向列表，整条入口可展开收起', async () => {
  const { MapOverlay } = await import('../../extension/src/feats/system/map/map-overlay.js');
  const proto = MapOverlay.prototype;
  const ship = {
    id: 's1',
    name: '测试飞船',
    troopsTotal: 240000000000,
    members: 2,
    maxMembers: 5,
    departAt: Date.now() - 60000,
    cx: 1,
    cy: 2,
    gx: 800,
    gy: 600,
    deployments: [
      { name: '甲', troops: 120000000000 },
      { name: '乙', troops: 120000000000 },
    ],
  };
  const collapsed = proto._renderShipRow.call({ _expandedShips: new Set() }, ship, 0);
  assert.match(collapsed, /class="pcg-tr pcg-trow pcg-shiprow"/);
  assert.match(collapsed, /class="pcg-shiptoggle"/);
  assert.match(collapsed, /data-shipexp="s1"/);
  assert.match(collapsed, /aria-expanded="false"/);
  assert.match(collapsed, /成员名单/);
  assert.match(collapsed, /class="pcg-count">2 \/ 5</);
  assert.match(collapsed, /data-toggle-text>展开</);
  assert.match(collapsed, /class="pcg-members" id="[^"]+" hidden/);
  assert.match(collapsed, /class="pcg-member-name">甲</);
  assert.match(collapsed, /class="pcg-member-power"><span class="lab">兵力<\/span>/);
  assert.equal((collapsed.match(/class="pcg-member"/g) || []).length, 2);

  const expanded = proto._renderShipRow.call({ _expandedShips: new Set(['s1']) }, ship, 0);
  assert.match(expanded, /data-expanded="true"/);
  assert.match(expanded, /aria-expanded="true"/);
  assert.match(expanded, /data-toggle-text>收起</);
  assert.doesNotMatch(expanded, /class="pcg-members"[^>]* hidden/);
});

test('901 不再推送的夺宝船按最后更新时间老化，不从列表与详情查询里复活', () => {
  const src = readFileSync(
    new URL('../../extension/src/feats/system/map/global-map.js', import.meta.url),
    'utf8',
  );
  assert.match(src, /const SHIP_STALE_MS = 5 \* 60 \* 1000;/);
  const shipRow = src.slice(src.indexOf('function shipRow('));
  assert.match(shipRow, /env\.now - e\.ts > SHIP_STALE_MS\) return null;/);
  assert.match(shipRow, /ensureIntel\(\)\.isGone\(id\)\) return null;/);
  const publish = src.slice(
    src.indexOf('function publishList('),
    src.indexOf('function refreshList('),
  );
  assert.match(publish, /mapStore\.pointAt\(Number\(row\.k\) \|\| env\.vk, row\.cx, row\.cy\)/);
  assert.match(publish, /listShips\.delete\(key\);/);
  // 7571 判死即删列表行 + 驻留桶实体，画布同步清幽灵点位。
  assert.match(src, /onShipGone: \(id\) => dropGoneShip\(id\)/);
  const drop = src.slice(
    src.indexOf('function dropGoneShip('),
    src.indexOf('function refreshList('),
  );
  assert.match(drop, /mapStore\.removePoint\(/);
  assert.match(drop, /listShips\.delete\(key\)/);
  assert.match(drop, /markEntitiesDirty\(\)/);
});

test('夺宝列表轮次以 21380 进入时刻为主锚点，旧 t0 模型与 21379 订阅不回归', () => {
  const read = (name) =>
    readFileSync(new URL(`../../extension/src/feats/system/map/${name}`, import.meta.url), 'utf8');
  const overlay = read('map-overlay.js');
  const model = read('ship-model.js');
  const globalMap = read('global-map.js');
  const intel = read('map-intel.js');
  // 旧 t0-only 轮次模型（无进入账本）不得回归；21379 仍不订阅。
  for (const name of [
    'estimateRoundRange',
    'deriveFieldDurationSeconds',
    'formatRoundRange',
    'ROUND_DURATION_SECONDS',
    'MAX_ROUND',
  ]) {
    assert.equal(model.includes(name), false, name);
  }
  assert.equal(globalMap.includes('applyShipTiming'), false);
  assert.equal(globalMap.includes('ctx.on.push(21379'), false);
  assert.equal(intel.includes('applyRewardPush'), false);
  assert.equal(intel.includes('fieldDurationPrior'), false);
  // 新模型：轮次列在人数列之后，单元格带秒级重算标记，进入账本挂在 21380 推送。
  const membersIdx = overlay.indexOf("label: '人数'");
  const roundIdx = overlay.indexOf("label: '轮次'");
  assert.ok(membersIdx >= 0 && roundIdx > membersIdx);
  assert.match(overlay, /data-shipround/);
  assert.match(model, /export function pickShipEntries/);
  assert.match(model, /export function estimateShipRounds/);
  assert.match(globalMap, /var shipEntryLedger = new Map\(\)/);
  assert.match(globalMap, /recordShipEntry\(sid, ts\)/);
  // 同 sid 多候选不得只取最近：多候选并列展示多个预估轮次。
  assert.match(globalMap, /row\.entryTsList = pickShipEntries\(entries, /);
  assert.match(overlay, /estimateShipRounds\(\s*\{\s*entryTsList: it\.entryTsList/);
  assert.match(overlay, /roundCellTip\(ests\)/);
  // 139 行军 marchId 与 133 飞船同源：901 应答入账 + 行绑定到达时刻（秒级锚点）。
  assert.match(globalMap, /var march139Ledger = new Map\(\)/);
  assert.match(globalMap, /function ingestMarchList\(data\)/);
  assert.match(globalMap, /ingestMarchList\(ev && ev\.data\)/);
  assert.match(globalMap, /row\.arriveTs =/);
  assert.match(overlay, /data-arrive="\$\{Number\(it\.arriveTs\) \|\| 0\}"/);
});

test('pickShipEntries 只认 t0 之后 10 分钟内的 21380，返回全部候选升序', () => {
  const t0 = 1792000000000;
  assert.deepEqual(pickShipEntries(undefined, t0), []);
  assert.deepEqual(pickShipEntries([], t0), []);
  // 船创建前不可能进入本区
  assert.deepEqual(pickShipEntries([t0 - 5000], t0), []);
  assert.deepEqual(pickShipEntries([t0 + 30000], t0), [t0 + 30000]);
  // 同 sid 多候选全部保留（可能多艘同服飞船），升序交给界面并列展示
  assert.deepEqual(pickShipEntries([t0 + 90000, t0 + 30000], t0), [t0 + 30000, t0 + 90000]);
  // 超 10 分钟窗：不是这艘船的进入事件
  assert.deepEqual(pickShipEntries([t0 + 601000], t0), []);
  // 无 t0 不绑定
  assert.deepEqual(pickShipEntries([t0 + 1000], 0), []);
  // 同一时刻重推只留一条
  assert.deepEqual(pickShipEntries([t0 + 1000, t0 + 1000], t0), [t0 + 1000]);
});

test('estimateShipRounds 以进入+40s 为首轮，38/50/61s 输出区间并夹到 1~10', () => {
  const base = 1792000000000;
  const r1 = base + 40000;
  // 首轮开始前夹到 1
  let ests = estimateShipRounds({ entryTsList: [base] }, r1 - 10000);
  assert.equal(ests.length, 1);
  assert.equal(ests[0].src, 'entry');
  assert.deepEqual([ests[0].r, ests[0].lo, ests[0].hi], [1, 1, 1]);
  // 首轮开始后 100s：中位 3 轮，慢节奏 2 轮，快节奏 3 轮；entry 优先于 t0
  ests = estimateShipRounds({ entryTsList: [base], t0: base - 49000 }, r1 + 100000);
  assert.equal(ests[0].src, 'entry');
  assert.deepEqual([ests[0].r, ests[0].lo, ests[0].hi], [3, 2, 3]);
  // 无 21380 绑定时按 t0+90s 粗估
  ests = estimateShipRounds({ t0: base }, base + 90000 + 50000);
  assert.equal(ests[0].src, 'snow');
  assert.equal(ests[0].r, 2);
  // 139 到达时刻最优先：多 entry 候选也压成一条
  ests = estimateShipRounds(
    { arriveTs: base, entryTsList: [base - 50000, base - 90000], t0: base - 100000 },
    base + 2000,
  );
  assert.equal(ests.length, 1);
  assert.equal(ests[0].src, 'arrive');
  // 夹到 10 轮上限
  ests = estimateShipRounds({ entryTsList: [base] }, base + 600000);
  assert.equal(ests[0].r, 10);
  // 无任何时间锚点
  assert.deepEqual(estimateShipRounds({}, base), []);
});

test('estimateShipRounds 多候选各出一条预估（同 sid 多船歧义并行展示）', () => {
  const base = 1792000000000;
  const r1a = base + 30000 + 40000;
  const r1b = base + 200000 + 40000;
  const ests = estimateShipRounds({ entryTsList: [base + 30000, base + 200000] }, r1b + 100000);
  assert.equal(ests.length, 2);
  assert.equal(ests[0].src, 'entry');
  assert.equal(ests[0].r1, r1a);
  assert.equal(ests[1].r1, r1b);
  // 早候选轮次更高（进入更早 → 轮次更老）
  assert.ok(ests[0].r >= ests[1].r);
});
