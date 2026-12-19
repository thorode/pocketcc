/**
 * 全局地图浮层外壳（Shadow DOM，样式与游戏双向隔离）。照搬 feats/system/chat/chat-overlay.js 的范式：
 * .pcg- 前缀 CSS、毛玻璃 backdrop-filter、position:fixed、标题栏拖拽 + 边/角 resize + 几何落盘回调、
 * 冒泡阶段 stopPropagation 屏蔽游戏输入、z-index 2147483640。本层只负责视图与交互，
 * 扫图/存储/渲染都在业务层（global-map.js）与本模块持有的 MapView 里，通过 handlers 回调面上报用户动作。
 *
 * handlers 回调面：
 *   onStartScan()               点「开始/重扫」
 *   onStopScan()                扫描中点「停止」
 *   onFilterChange(f)           图例/筛选变化（f={subs,showOther,owner}）
 *   onPick(cellX, cellY)        点画布某格（业务层调 view.jumpToCell 跳转）
 *   onCellContext(i, j)         右键画布命中块网格下标（选/取消起扫块）
 *   onListPick(cx, cy, k)       坐标列表行点击（跳转+回中）
 *   onVisibleChange(visible)    show/hide 之后
 *   onGeomChange(geom)          拖拽/resize 松手后落盘
 *   onColWidthsChange(ratios)   手动调整列宽后落盘，按横屏/竖屏分别保存比例
 */
import { createLog } from '../../../core/log.js';
import { esc as utilEsc } from '../../../core/util.js';
import { MapView } from './render.js';
import { fmtLargeNum, CITY_POINT_TYPE } from '../../../core/map.js';
import { FILTER_TREE, SUB_MAP } from './map-meta.js';
import { TREASURE_SHIP_POINT_TYPE, estimateShipRounds, ENTRY_TO_R1_MS } from './ship-model.js';
import { OverlayShell, clampGeom as overlayClamp } from '../../../core/overlay.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=MAPOVERLAY） */
const log = createLog('MAPOVERLAY');

/** @type {string} 工具栏按钮的选中态属性名 */
const ARIA_PRESSED = 'aria-pressed';
/** @type {string} 折叠/展开控件状态属性名 */
const ARIA_EXPANDED = 'aria-expanded';

/** @type {string} 坐标定位图标（列表与地图共用） */
const COORD_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 21s7-6.1 7-12a7 7 0 1 0-14 0c0 5.9 7 12 7 12Z"/><circle cx="12" cy="9" r="2.4"/></svg>';

/** @type {string} 表格行右侧定位动作图标 */
const COORD_LOCATE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="6.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/></svg>';

/** @type {string} 成员名单入口图标 */
const PEOPLE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';

/** @type {string} 成员入口展开/收起箭头图标 */
const CHEV_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

/** @type {string} 地图缩放/选择起扫点图标 */
const MAP_PLUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const MAP_MINUS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/></svg>';
const MAP_FIT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const PICK_TARGET_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none"/><path d="M12 2v3.2M12 18.8V22M2 12h3.2M18.8 12H22"/></svg>';

/** @type {string} 玩家筛选收纳按钮图标 */
const FILTER_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16l-6.2 7.4V19l-3.6 1.8v-8.4L4 5Z"/></svg>';

/** @type {string} 移动端排序与定位动作条图标 */
const SORT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 5v14M4 8l3-3 3 3M17 19V5M14 16l3 3 3-3"/></svg>';
const ARROW_RIGHT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

/** @type {string} 空状态图标 */
const EMPTY_MAP_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18M9 5v14"/></svg>';
const EMPTY_SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-3.8-3.8M8.5 11h5"/></svg>';

/** @type {number} 扫描结果新鲜度过期阈值（24h） */
const SCAN_STALE_MS = 24 * 3600 * 1000;

/** @type {string} 搜索框图标（空状态与工具条共用） */
const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';

/** @type {number} 最小宽/高（px，桌面设计下限；视口更小时按视口收敛，见 minSizeOfViewport） */
const MIN_W = 820;
const MIN_H = 680;
/** @type {number} 默认宽/高（px，地图需要空间，给得比聊天窗大） */
const DEFAULT_W = 1200;
const DEFAULT_H = 1000;
/** @type {number} 地图/表格分隔条高度与可调整范围（px） */
const SPLITTER_H = 10;
const MIN_MAP_H = 160;
const MIN_LIST_H = 250;
/** @type {number} 分隔条 + 地图上边距 + 表格上下边距/边框：比例计算须扣除，否则表格会被压到最小高度以下。 */
const BODY_CHROME_H = SPLITTER_H + 14 + 14 * 2 + 2;
/** @type {number} 默认地图区域占可用高度的比例 */
const DEFAULT_MAP_RATIO = 0.58;
/** @type {number} 窄屏（≤560px）紧凑地图高度范围与可用高度比例 */
const NARROW_MAX_W = 560;
const COMPACT_MAP_MIN_H = 136;
const COMPACT_MAP_MAX_H = 148;
const COMPACT_MAP_RATIO = 0.24;
/**
 * 与 CSS 的 @media (max-width:560px) 断点保持一致：窄屏用紧凑地图 + 可收起，
 * 桌面仍走原分隔条拖拽比例。
 * @returns {boolean}
 */
function isNarrowViewport() {
  return typeof window !== 'undefined' && Number(window.innerWidth) <= NARROW_MAX_W;
}

/**
 * 同步窄屏地图折叠态：body 折叠类、分隔条焦点归属与切换按钮文案/ARIA。
 * @param {MapOverlay} overlay
 */
function syncMapToggleState(overlay) {
  const narrow = isNarrowViewport();
  const collapsed = !!overlay._mapCollapsed;
  if (overlay._body && overlay._body.classList) {
    overlay._body.classList.toggle('is-map-collapsed', collapsed);
  }
  if (overlay._splitter) overlay._splitter.tabIndex = narrow ? -1 : 0;
  const btn = overlay._mapToggle;
  if (!btn) return;
  const label = collapsed ? '展开地图' : '收起地图';
  if (btn.setAttribute) {
    btn.setAttribute(ARIA_EXPANDED, String(!collapsed));
    btn.setAttribute('aria-label', label);
  }
  btn.title = label;
  const text = btn.querySelector && btn.querySelector('.pcg-maptoggle-label');
  if (text) text.textContent = label;
}

/** @type {number} 浮窗与视口边缘的最小留白（px，双端各 8） */
const VIEWPORT_GAP = 16;
/** @type {number} 视口收敛后的尺寸下限地板（px）：窗口再小也要保持可用的最小操作尺寸 */
const MIN_FLOOR = 240;

/**
 * 视口内的尺寸下限：竖屏手机视口（~390px）小于 820×680 设计下限，若仍按设计值钳制，
 * 面板会被强制撑到 820px 宽顶出屏幕右侧（地图/表格被裁）。下限收敛为「视口 − 16px」；
 * 桌面视口足够时与设计下限一致，行为不变。
 * @returns {{w:number,h:number}}
 */
function minSizeOfViewport() {
  return {
    w: Math.min(MIN_W, Math.max(MIN_FLOOR, window.innerWidth - VIEWPORT_GAP)),
    h: Math.min(MIN_H, Math.max(MIN_FLOOR, window.innerHeight - VIEWPORT_GAP)),
  };
}

/**
 * 默认几何：优先设计尺寸（桌面布局不变）；视口放不下时收进视口内（宽度居中、顶部保留 40px 余量），
 * 竖屏首开不再溢出。
 * @returns {{x:number,y:number,w:number,h:number}}
 */
function defaultGeom() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(MIN_FLOOR, Math.min(DEFAULT_W, vw - VIEWPORT_GAP));
  const h = Math.max(MIN_FLOOR, Math.min(DEFAULT_H, vh - VIEWPORT_GAP));
  return { x: Math.max(0, Math.round((vw - w) / 2)), y: Math.max(0, Math.min(40, vh - h)), w, h };
}

/** @type {Array<[string,string]>} 归属筛选模式（[值, 标签]），与 MapView.setOwner 对齐 */
const OWN_MODES = [
  ['all', '全部'],
  ['self', '我的'],
  ['ally', '联盟'],
  ['enemy', '敌方'],
  ['none', '无主'],
];

/** A/B 表格列定义：宽度可拖拽/键盘调整，排序与渲染共用 key。 */
const PLAYER_COLS = [
  { key: 'name', label: '玩家昵称', width: 220, type: 'text' },
  { key: 'level', label: '等级', width: 70, type: 'number', align: 'right' },
  { key: 'basePower', label: '战力', width: 130, type: 'number', align: 'right' },
  { key: 'baseTroops', label: '兵力', width: 130, type: 'number', align: 'right' },
  { key: 'shieldEnd', label: '护盾', width: 160, type: 'number', align: 'right' },
  {
    key: 'locate',
    label: '定位',
    width: 80,
    type: 'action',
    align: 'right',
    sortable: false,
  },
];
const SHIP_COLS = [
  { key: 'name', label: '飞船名称', width: 390, type: 'text' },
  { key: 'troopsTotal', label: '队伍总兵力', width: 130, type: 'number', align: 'right' },
  { key: 'members', label: '人数', width: 100, type: 'number', align: 'right' },
  { key: 'round', label: '轮次', width: 116, type: 'number', align: 'right' },
  { key: 'coord', label: '定位', width: 150, type: 'text', align: 'right' },
];
const COLS = { player: PLAYER_COLS, ship: SHIP_COLS };
const DEFAULT_WIDTHS = {
  player: Object.fromEntries(PLAYER_COLS.map((c) => [c.key, c.width])),
  ship: Object.fromEntries(SHIP_COLS.map((c) => [c.key, c.width])),
};

/** @type {number} 列宽比例存档版本；字段漂移时业务层可据此忽略旧档。 */
const COL_WIDTH_RATIO_VERSION = 1;
/** @type {string} 横屏视口标识 */
const ORIENTATION_LANDSCAPE = 'landscape';
/** @type {string} 竖屏视口标识 */
const ORIENTATION_PORTRAIT = 'portrait';
/**
 * 横屏/竖屏默认列宽比例：按用户真机截图里已调好的视觉比例收口。
 * 用户手动拖列时会在当前视口方向上覆写并落盘；未落盘的新窗口仍用这组默认比例。
 */
const DEFAULT_COL_RATIOS = {
  player: {
    [ORIENTATION_LANDSCAPE]: {
      name: 0.235,
      level: 0.125,
      basePower: 0.167,
      baseTroops: 0.167,
      shieldEnd: 0.195,
      locate: 0.111,
    },
    [ORIENTATION_PORTRAIT]: {
      name: 0.23,
      level: 0.108,
      basePower: 0.162,
      baseTroops: 0.135,
      shieldEnd: 0.185,
      locate: 0.18,
    },
  },
  ship: {
    [ORIENTATION_LANDSCAPE]: {
      name: 0.38,
      troopsTotal: 0.16,
      members: 0.12,
      round: 0.16,
      coord: 0.18,
    },
    [ORIENTATION_PORTRAIT]: {
      name: 0.22,
      troopsTotal: 0.18,
      members: 0.14,
      round: 0.18,
      coord: 0.28,
    },
  },
};

/** @returns {string} 当前视口方向；Node 测试环境无 window 时按横屏兜底。 */
function viewportOrientation() {
  if (typeof window === 'undefined') return ORIENTATION_LANDSCAPE;
  return window.innerWidth >= window.innerHeight ? ORIENTATION_LANDSCAPE : ORIENTATION_PORTRAIT;
}

/**
 * 深拷贝列宽比例档，避免调用方传入对象后继续持有内部状态。
 * @param {object} ratios 横竖屏 × A/B 页比例
 * @returns {object} 拷贝后的比例档
 */
function cloneColRatios(ratios) {
  const out = {};
  for (const orientation of [ORIENTATION_LANDSCAPE, ORIENTATION_PORTRAIT]) {
    out[orientation] = {};
    for (const tab of ['player', 'ship']) {
      out[orientation][tab] = Object.assign(
        {},
        (ratios && ratios[orientation] && ratios[orientation][tab]) || {},
      );
    }
  }
  return out;
}

/**
 * 把任意比例对象归一为当前列集合的完整比例；缺列或非法值回落到默认档。
 * @param {object[]} cols 当前页列定义
 * @param {object} ratios 列 key -> 比例
 * @param {object} fallback 缺列时使用的默认比例
 * @returns {object} 列 key -> 归一化比例
 */
function normalizeColRatios(cols, ratios, fallback) {
  const out = {};
  let sum = 0;
  for (const c of cols) {
    const raw = Number(ratios && ratios[c.key]);
    const fallbackRaw = Number(fallback && fallback[c.key]);
    const value = raw > 0 ? raw : fallbackRaw > 0 ? fallbackRaw : 1 / cols.length;
    out[c.key] = value;
    sum += value;
  }
  if (!(sum > 0)) return Object.assign({}, fallback);
  let acc = 0;
  cols.forEach((c, idx) => {
    if (idx === cols.length - 1) {
      out[c.key] = Math.max(0.02, Number((1 - acc).toFixed(5)));
    } else {
      out[c.key] = Math.max(0.02, Number((out[c.key] / sum).toFixed(5)));
      acc += out[c.key];
    }
  });
  return out;
}

/**
 * 创建默认横竖屏列宽比例档。
 * @returns {object} 横竖屏 × A/B 页比例
 */
function createDefaultColRatios() {
  const out = {};
  for (const orientation of [ORIENTATION_LANDSCAPE, ORIENTATION_PORTRAIT]) {
    out[orientation] = {};
    for (const tab of ['player', 'ship']) {
      out[orientation][tab] = normalizeColRatios(
        COLS[tab],
        DEFAULT_COL_RATIOS[tab][orientation],
        DEFAULT_COL_RATIOS[tab][orientation],
      );
    }
  }
  return out;
}

/** @type {string} Shadow DOM 样式（深色毛玻璃，延续 core/ui.js 风格） */
const CSS = `
  *{box-sizing:border-box;}
  .pcg-win{position:fixed;display:flex;flex-direction:column;overflow:hidden;border-radius:10px;
    background:rgba(18,22,30,.92);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
    border:1px solid rgba(255,255,255,.16);color:#e8eef7;
    font:13px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;
    box-shadow:0 10px 36px rgba(0,0,0,.55);z-index:2147483640;}
  .pcg-win[hidden]{display:none;}
  .pcg-head{flex:0 0 auto;padding:6px 8px 4px;}
  .pcg-titlebar{display:flex;align-items:center;cursor:move;user-select:none;touch-action:none;}
  .pcg-grip{opacity:.5;font-size:12px;letter-spacing:2px;margin-right:6px;}
  .pcg-title{font-size:12px;font-weight:600;color:#cfe8ff;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .pcg-tspacer{flex:1 1 auto;}
  .pcg-srvbadge{flex:0 0 auto;margin-left:6px;font-size:11px;color:#ffd98a;background:rgba(255,200,80,.14);
    border:1px solid rgba(255,200,80,.3);border-radius:8px;padding:0 7px;white-space:nowrap;}
  .pcg-close{border:none;background:transparent;color:#e8eef7;font:inherit;font-size:14px;cursor:pointer;padding:0 4px;opacity:.7;}
  .pcg-close:hover{opacity:1;}
  .pcg-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:4px;}
  .pcg-btn{border:1px solid rgba(255,255,255,.18);border-radius:6px;background:rgba(255,255,255,.06);
    color:#cdd8e6;font:inherit;font-size:12px;padding:3px 10px;cursor:pointer;white-space:nowrap;}
  .pcg-btn:hover{background:rgba(255,255,255,.14);}
  .pcg-btn.primary{background:rgba(70,140,255,.25);border-color:rgba(120,170,255,.45);color:#dbeaff;font-weight:600;}
  .pcg-btn.warn{background:rgba(224,70,59,.22);border-color:rgba(255,120,100,.4);}
  .pcg-btn.on{background:rgba(70,140,255,.3);border-color:rgba(120,170,255,.5);color:#dbeaff;}
  .pcg-btn[disabled]{opacity:.45;cursor:default;}
  .pcg-sel{border:1px solid rgba(255,255,255,.18);border-radius:6px;background:rgba(255,255,255,.06);
    color:#cdd8e6;font:inherit;font-size:12px;padding:2px 4px;cursor:pointer;}
  .pcg-sel option{background:#1a2028;color:#e8eef7;}
  .pcg-lbl{font-size:11px;color:#8b98a9;}
  .pcg-prog{flex:1 1 240px;min-width:160px;display:flex;align-items:center;gap:10px;font-size:11px;color:#8b98a9;}
  .pcg-track{flex:1 1 auto;height:9px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;
    box-shadow:inset 0 0 0 1px rgba(255,255,255,.06);}
  .pcg-fill{display:block;height:100%;width:0;background:linear-gradient(90deg,#3f8cff,#6fc0ff);transition:width .2s;}
  .pcg-legend{position:relative;display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:7px 0 3px;}
  .pcg-dot{width:9px;height:9px;border-radius:2px;display:inline-block;}
  .pcg-body{flex:1 1 auto;min-height:0;display:flex;background:#0c0f14;}
  .pcg-cwrap{flex:1 1 auto;min-width:0;position:relative;}
  .pcg-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;cursor:crosshair;}
  .pcg-toast{position:absolute;left:50%;top:44%;transform:translateX(-50%);max-width:86%;padding:5px 12px;
    border-radius:6px;background:rgba(8,10,14,.92);border:1px solid rgba(255,255,255,.2);color:#ffd0b8;
    font-size:12px;pointer-events:none;opacity:0;transition:opacity .2s;z-index:3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .pcg-toast.show{opacity:1;}
  .pcg-rz{position:absolute;z-index:2;touch-action:none;}
  .pcg-rz[data-dir="l"]{left:0;top:8px;bottom:8px;width:5px;cursor:ew-resize;}
  .pcg-rz[data-dir="r"]{right:0;top:8px;bottom:8px;width:5px;cursor:ew-resize;}
  .pcg-rz[data-dir="b"]{bottom:0;left:22px;right:22px;height:5px;cursor:ns-resize;}
  .pcg-rz[data-dir="bl"]{left:0;bottom:0;width:16px;height:16px;cursor:nesw-resize;}
  .pcg-rz[data-dir="br"]{right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;
    background:linear-gradient(315deg,transparent 50%,rgba(255,255,255,.35) 50%);border-radius:0 0 10px 0;}
  /* P1 图例（行2）：四大类 chip + 归属分段合并同一行（pop 锚定于此，需 position:relative；垂直居中对齐 chip 与归属） */
  /* 归属：不再 width:100% 另起一行——靠 margin-left:auto 推到图例行右端，左侧竖线分隔与 chip 分组；窄窗无位时随 flex-wrap 换行 */
  .pcg-own{display:flex;align-items:center;gap:4px;flex-wrap:wrap;font-size:11px;margin-left:auto;padding-left:10px;border-left:1px solid rgba(255,255,255,.14);}
  /* 行3 玩家筛选（仅玩家城池）：标题 + 护盾组（独立 panel）+ 等级组（≥N） */
  .pcg-shield{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:5px 0 2px;padding-top:5px;font-size:11px;
    border-top:1px solid rgba(255,255,255,.08);}
  .pcg-shield .pcg-lbl{color:#9fb6d4;}
  /* 护盾组：独立 panel 包裹（边框+淡底，与等级组区分） */
  .pcg-pf-shield{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;padding:2px 8px;
    border:1px solid rgba(255,255,255,.14);border-radius:7px;background:rgba(255,255,255,.04);}
  .pcg-pf-level{display:inline-flex;align-items:center;gap:4px;}
  /* 护盾三态分段 + 时间阈值子组（非 flex 项内部的 label/input/select 靠 flex 排版） */
  .pcg-shield-modes{display:flex;align-items:center;gap:3px;}
  .pcg-shield-thr{display:flex;align-items:center;gap:6px;}
  .pcg-shield-thr[hidden]{display:none;}
  .pcg-shield-num{width:52px;padding:2px 5px;border:1px solid rgba(255,255,255,.18);border-radius:6px;
    background:rgba(255,255,255,.06);color:#e8eef7;font:inherit;font-size:12px;}
  .pcg-level-num{width:48px;padding:2px 5px;border:1px solid rgba(255,255,255,.18);border-radius:6px;
    background:rgba(255,255,255,.06);color:#e8eef7;font:inherit;font-size:12px;}
  .pcg-shield-num::-webkit-inner-spin-button{opacity:.4;}
  .pcg-own .seg,.pcg-shield .seg{border:1px solid rgba(255,255,255,.18);border-radius:5px;background:rgba(255,255,255,.06);
    color:#cdd8e6;font:inherit;font-size:11px;padding:3px 7px;cursor:pointer;}
  .pcg-own .seg:hover,.pcg-shield .seg:hover{background:rgba(255,255,255,.14);}
  .pcg-own .seg.on,.pcg-shield .seg.on{background:rgba(70,140,255,.3);border-color:rgba(120,170,255,.5);color:#dbeaff;font-weight:600;}
  /* 四大类 chip + POP 细分类浮层（pop 绝对定位脱离 flex 流，不顶开工具栏/图例） */
  .pcg-cats{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
  .pcg-chip{display:flex;align-items:center;gap:3px;min-height:24px;font-size:11px;cursor:pointer;user-select:none;
    border:1px solid rgba(255,255,255,.16);border-radius:12px;padding:1px 7px;background:rgba(255,255,255,.05);}
  .pcg-chip:hover{background:rgba(255,255,255,.12);}
  .pcg-chip .pcg-dot{width:9px;height:9px;border-radius:2px;flex:0 0 auto;}
  .pcg-chip input{width:12px;height:12px;cursor:pointer;margin:0;}
  .pcg-chip .caret{font-size:9px;opacity:.65;margin-left:1px;}
  /* checkbox 本体 12×12，外包 24×24 label 命中区（2.5.8；input 不支持伪元素，用 label 扩）；文字/色点区为原生按钮（键盘可开 POP） */
  .pcg-cbwrap{display:inline-flex;flex:0 0 auto;align-items:center;justify-content:center;width:24px;height:24px;cursor:pointer;}
  .pcg-chipbtn{display:flex;align-items:center;gap:3px;border:none;background:transparent;padding:4px 2px;
    font:inherit;font-size:11px;color:inherit;cursor:pointer;}
  .pcg-pop{position:absolute;top:100%;left:8px;display:none;flex-direction:column;gap:3px;min-width:132px;max-width:230px;
    padding:6px 9px;margin-top:2px;background:rgba(12,16,22,.97);border:1px solid rgba(255,255,255,.2);border-radius:8px;
    box-shadow:0 8px 22px rgba(0,0,0,.5);z-index:6;}
  .pcg-pop.show{display:flex;}
  .pcg-pop-hd{font-size:11px;color:#8b98a9;}
  .pcg-pop-row{display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;user-select:none;padding:4px 0;}
  .pcg-pop-row input{width:13px;height:13px;cursor:pointer;margin:0;}
  .pcg-swatch{width:11px;height:11px;border-radius:2px;display:inline-block;flex:0 0 auto;border:1px solid rgba(255,255,255,.28);}
  /* 右侧坐标列表侧栏（搜索 + 计数 + 滚动行） */
  .pcg-list{flex:0 0 178px;display:flex;flex-direction:column;min-height:0;
    border-left:1px solid rgba(255,255,255,.12);background:rgba(10,14,20,.55);}
  .pcg-list[hidden]{display:none;}
  .pcg-lsearch{margin:6px 6px 3px;padding:3px 7px;border:1px solid rgba(255,255,255,.18);border-radius:5px;
    background:rgba(255,255,255,.06);color:#e8eef7;font:inherit;font-size:11px;}
  .pcg-lcount{padding:0 8px 3px;font-size:10px;color:#8b98a9;flex:0 0 auto;}
  .pcg-lrows{flex:1 1 auto;overflow-y:auto;overscroll-behavior:contain;min-height:0;padding:0 4px 6px;}
  .pcg-lrow{display:flex;align-items:center;gap:5px;width:100%;padding:3px 5px;border:none;border-radius:5px;background:transparent;
    font:inherit;font-size:11px;color:#c9d6e6;text-align:left;cursor:pointer;}
  .pcg-lrow:hover{background:rgba(255,255,255,.08);}
  .pcg-lrow.on{background:rgba(70,140,255,.22);}
  .pcg-lsw{width:8px;height:8px;border-radius:2px;flex:0 0 auto;}
  .pcg-lmain{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;line-height:1.25;}
  .pcg-lname{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .pcg-lcoord{font-size:10px;color:#9fb0c2;}
  .pcg-lshield{font-size:10px;color:#ffcf8f;}
  .pcg-lshield.none{color:#9fb0c2;}
  .pcg-lmeta{font-size:10px;color:#9fb6d4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .pcg-lk{flex:0 0 auto;font-size:9px;color:#ffd98a;background:rgba(255,200,80,.14);border-radius:6px;padding:0 4px;}
  .pcg-lempty{padding:10px;font-size:11px;color:#8b98a9;text-align:center;}
  .pcg-lempty-sub{display:block;margin-top:4px;}
  .pcg-lempty-act{border:none;background:transparent;padding:4px;font:inherit;font-size:11px;color:#9fb6d4;text-decoration:underline;cursor:pointer;}
  /* 固定表头表格（Dashboard 皮肤在下方覆盖） */
  .pcg-list{flex:0 0 54%;min-width:390px;background:rgba(10,14,20,.72);}
  .pcg-pane{display:flex;flex:1 1 auto;min-height:0;flex-direction:column;}
  .pcg-pane[hidden]{display:none;}
  .pcg-tools{display:flex;align-items:center;gap:8px;flex:0 0 auto;padding:7px 9px 5px;}
  .pcg-lsearch{flex:1 1 auto;min-width:80px;margin:0;padding:5px 9px;border:1px solid rgba(255,255,255,.18);border-radius:6px;
    background:rgba(255,255,255,.06);color:#e8eef7;font:inherit;font-size:12px;}
  .pcg-lsearch::placeholder{color:#778496;}
  .pcg-filters{display:flex;gap:4px;flex:0 0 auto;}
  .pcg-filter{border:1px solid rgba(255,255,255,.16);border-radius:6px;background:rgba(255,255,255,.05);color:#aebccd;
    font:inherit;font-size:11px;padding:3px 8px;cursor:pointer;white-space:nowrap;}
  .pcg-filter:hover{background:rgba(255,255,255,.12);color:#e5eef9;}
  .pcg-filter.on{background:rgba(70,140,255,.25);border-color:rgba(120,170,255,.5);color:#dceaff;font-weight:600;}
  .pcg-tablewrap{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;border-top:1px solid rgba(255,255,255,.08);}
  .pcg-table{min-width:100%;width:max-content;}
  .pcg-tr{display:grid;align-items:stretch;min-width:100%;width:max-content;border-bottom:1px solid rgba(255,255,255,.065);}
  .pcg-thead{position:sticky;top:0;z-index:2;background:rgba(20,26,35,.98);box-shadow:0 1px 0 rgba(255,255,255,.1);}
  .pcg-th{position:relative;display:flex;align-items:center;min-width:0;padding:0 6px;background:rgba(255,255,255,.015);}
  .pcg-th.right{justify-content:flex-end;}
  .pcg-th-static{display:flex;width:100%;min-width:0;padding:7px 2px;color:#9fb0c4;font-size:11px;white-space:nowrap;}
  .pcg-th.right .pcg-th-static{justify-content:flex-end;}
  .pcg-sort{display:flex;align-items:center;justify-content:inherit;gap:5px;width:100%;min-width:0;border:none;background:transparent;
    color:#9fb0c4;font:inherit;font-size:11px;padding:7px 2px;cursor:pointer;text-align:inherit;white-space:nowrap;}
  .pcg-sort:hover{color:#e4eefb;}
  .pcg-sort .arrow{font-size:9px;color:#5aa2ff;opacity:.32;}
  .pcg-sort .arrow.on{opacity:1;font-weight:700;}
  .pcg-resizer{position:absolute;top:3px;right:-3px;bottom:3px;width:7px;cursor:col-resize;touch-action:none;z-index:3;}
  .pcg-resizer::after{content:"";position:absolute;left:3px;top:3px;bottom:3px;width:1px;background:rgba(255,255,255,.14);}
  .pcg-resizer:hover::after,.pcg-resizer:focus-visible::after{width:2px;background:#5aa2ff;}
  .pcg-td{min-width:0;padding:6px;color:#cbd7e6;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .pcg-td.right{text-align:right;font-variant-numeric:tabular-nums;}
  .pcg-td.name{overflow:visible;}
  .pcg-name{display:block;overflow:hidden;text-overflow:ellipsis;}
  .pcg-uid{color:#8fa0b5;font-variant-numeric:tabular-nums;}
  .pcg-coord{border:none;background:transparent;color:#7db8ff;font:inherit;font-size:11px;padding:0;cursor:pointer;text-decoration:underline;
    text-decoration-color:rgba(125,184,255,.35);text-underline-offset:2px;font-variant-numeric:tabular-nums;}
  .pcg-coord:hover{color:#b5d7ff;text-decoration-color:currentColor;}
  .pcg-trow:hover{background:rgba(90,162,255,.07);}
  .pcg-trow.on{background:rgba(90,162,255,.14);}
  .pcg-lempty{padding:18px 10px;}
  /* v0.15 Dashboard 布局：顶部世界地图 + 下方通栏 A/B 标签页。旧样式保留在上方作为兼容兜底。 */
  .pcg-win{--bg:#09111f;--panel:#101c2d;--panel-2:#142338;--panel-3:#182a43;--text:#edf4ff;
    --text-2:#a9b8ce;--text-3:#71839e;--line:#273a55;--line-soft:#1d2d45;--blue:#62a8ff;
    --blue-bg:rgba(98,168,255,.14);--gold:#f2c66d;--gold-bg:rgba(242,198,109,.14);
    --green:#58d3a2;--green-bg:rgba(88,211,162,.14);--warning:#f2b35e;--warning-bg:rgba(242,179,94,.14);
    color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:14px;
    box-shadow:0 24px 70px rgba(0,0,0,.62);font:12px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;}
  .pcg-head{position:relative;inset:auto;z-index:5;display:flex;flex:0 0 auto;flex-direction:column;padding:0;
    pointer-events:none;background:var(--panel-2);}
  .pcg-titlebar{display:flex;height:38px;flex:0 0 38px;align-items:center;gap:8px;padding:0 10px 0 14px;
    border-bottom:1px solid var(--line);background:var(--panel-2);pointer-events:auto;cursor:move;user-select:none;touch-action:none;}
  .pcg-titlebar:hover{background:var(--panel-3);}
  .pcg-grip{display:inline;color:var(--text-3);font-size:13px;letter-spacing:1px;}
  .pcg-title{font-size:13px;font-weight:700;letter-spacing:.2px;color:var(--text);}
  .pcg-toolbar{display:flex;flex:0 0 auto;align-items:center;gap:6px;flex-wrap:wrap;padding:7px 14px;
    border-bottom:1px solid var(--line);background:var(--panel);pointer-events:auto;}
  .pcg-live{display:inline-flex;align-items:center;gap:5px;margin-left:0;padding:2px 8px;border-radius:999px;
    color:var(--green);background:var(--green-bg);font-size:10px;font-weight:600;vertical-align:2px;}
  .pcg-live::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor;box-shadow:0 0 8px currentColor;}
  .pcg-srvbadge{display:inline-flex;align-items:center;margin-left:0;padding:2px 7px;border:1px solid rgba(242,198,109,.3);
    border-radius:7px;color:var(--gold);background:var(--gold-bg);font-size:10px;white-space:nowrap;}
  .pcg-srvbadge[hidden]{display:none;}
  .pcg-legend{display:flex;align-items:center;gap:12px;margin:0 4px;color:var(--text-2);font-size:10px;}
  .pcg-legend span{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;}
  .pcg-legend-dot{width:7px;height:7px;border-radius:50%;background:var(--blue);box-shadow:0 0 0 3px var(--blue-bg);}
  .pcg-legend-dot.gold{background:var(--gold);box-shadow:0 0 0 3px var(--gold-bg);}
  .pcg-close{width:26px;height:26px;border:1px solid var(--line);border-radius:7px;background:var(--panel-2);
    color:var(--text-2);font-size:12px;opacity:1;}
  .pcg-close:hover{color:var(--text);border-color:#3a5274;background:var(--panel-3);}
  .pcg-mapactions{display:flex;align-items:center;gap:5px;margin:0 4px;}
  .pcg-mapbtn{height:26px;padding:0 9px;border:1px solid var(--line);border-radius:7px;color:var(--text-2);
    background:var(--panel-2);font:inherit;font-size:10px;cursor:pointer;white-space:nowrap;}
  .pcg-mapbtn:hover{color:var(--text);border-color:#3a5274;background:var(--panel-3);}
  .pcg-mapbtn.primary{border-color:rgba(98,168,255,.4);color:var(--blue);background:var(--blue-bg);font-weight:600;}
  .pcg-mapbtn.warn{border-color:rgba(242,179,94,.4);color:var(--warning);background:var(--warning-bg);}
  .pcg-mapbtn[hidden]{display:none;}
  .pcg-mapbtn[disabled]{opacity:.4;cursor:default;}
  .pcg-prog{flex:1 1 240px;min-width:170px;color:var(--text-3);font-size:10px;}
    .pcg-track{height:9px;border-radius:999px;background:var(--panel-3);box-shadow:inset 0 0 0 1px var(--line);}
    .pcg-fill{background:linear-gradient(90deg,#3f8cff,#6fc0ff);}
  .pcg-body{flex-direction:column;background:var(--bg);}
  .pcg-cwrap{flex:0 0 auto;width:auto;height:58%;min-height:160px;margin:14px 14px 0;overflow:hidden;
    background:var(--panel);border:1px solid var(--line);border-radius:14px;}
  .pcg-splitter{position:relative;z-index:4;flex:0 0 10px;height:10px;cursor:ns-resize;touch-action:none;
    background:var(--bg);outline:none;}
  .pcg-splitter::before{content:"";position:absolute;inset:4px 0 auto;height:2px;background:var(--line);transition:background .12s;}
  .pcg-splitter::after{content:"";position:absolute;left:50%;top:1px;width:34px;height:8px;transform:translateX(-50%);
    border-radius:999px;background:var(--panel-3);box-shadow:0 0 0 1px var(--line);}
  .pcg-splitter:hover::before,.pcg-splitter:focus-visible::before,.pcg-splitter.dragging::before{background:var(--blue);}
  .pcg-splitter:focus-visible::after{box-shadow:0 0 0 2px var(--blue);}
  .pcg-canvas{opacity:1;pointer-events:auto;}
  .pcg-toast{top:auto;bottom:42px;border-color:var(--line);background:rgba(9,17,31,.95);color:#ffd6ad;font-size:11px;}
  .pcg-list{flex:1 1 auto;min-width:0;min-height:0;margin:14px;border:1px solid var(--line);border-radius:14px;
    background:var(--panel);overflow:hidden;}
  .pcg-listhead{display:flex;align-items:center;gap:10px;flex:0 0 auto;padding:10px 14px;
    border-bottom:1px solid var(--line-soft);}
  .pcg-mode-label{color:var(--text-3);font-size:10px;white-space:nowrap;}
  .pcg-modes{display:flex;align-items:center;gap:4px;flex:0 0 auto;}
  .pcg-modes .pcg-tab{display:flex;align-items:center;gap:7px;height:28px;padding:0 10px;border:1px solid var(--line);
    border-radius:7px;color:var(--text-2);background:var(--panel-2);font:inherit;font-size:11px;text-align:left;
    white-space:nowrap;cursor:pointer;}
  .pcg-modes .pcg-tab:focus-visible{outline:2px solid var(--blue);outline-offset:2px;}
  .pcg-modes .pcg-tab:hover{color:var(--text);border-color:#3a5274;background:var(--panel-3);}
  .pcg-modes .pcg-tab[aria-selected="true"]{color:var(--blue);border-color:rgba(98,168,255,.45);background:var(--blue-bg);font-weight:600;}
  .pcg-modes .pcg-tab[aria-selected="true"]::after{display:none;}
  .pcg-modes .pcg-tab[data-tab="ship"][aria-selected="true"]{color:var(--gold);border-color:rgba(242,198,109,.4);background:var(--gold-bg);}
  .pcg-tabtitle{overflow:hidden;text-overflow:ellipsis;}
  .pcg-tabcount{min-width:22px;margin-left:auto;padding:1px 6px;border-radius:999px;color:var(--text-2);
    background:var(--panel-3);font-size:10px;text-align:center;font-variant-numeric:tabular-nums;}
  .pcg-tab[aria-selected="true"] .pcg-tabcount{color:var(--blue);background:var(--blue-bg);}
  .pcg-tab[data-tab="ship"][aria-selected="true"] .pcg-tabcount{color:var(--gold);background:var(--gold-bg);}
  .pcg-pane{padding:14px;}
  .pcg-tools{gap:10px;padding:0;}
  .pcg-searchbox{display:flex;height:38px;flex:1 1 auto;align-items:center;gap:9px;padding:0 11px;border:1px solid var(--line);
    border-radius:10px;color:var(--text-3);background:var(--panel-2);}
  .pcg-searchbox:focus-within{border-color:#3f6898;box-shadow:0 0 0 2px rgba(98,168,255,.09);}
  .pcg-searchbox svg{width:15px;height:15px;flex:0 0 auto;}
  .pcg-lsearch{flex:1 1 auto;min-width:0;margin:0;padding:0;border:0;outline:0;background:transparent;color:var(--text);font-size:12px;}
  .pcg-lsearch::placeholder{color:var(--text-3);}
  .pcg-filters{display:flex;gap:8px;flex-wrap:wrap;}
  .pcg-fgroup{display:flex;align-items:center;gap:5px;height:30px;padding:0 8px;border:1px solid var(--line);
    border-radius:9px;background:var(--panel-2);}
  .pcg-flabel{color:var(--text-3);font-size:10px;white-space:nowrap;}
  .pcg-fop{color:var(--text-3);font-size:10px;}
  .pcg-fnum{width:52px;height:22px;margin:0;padding:0 6px;border:1px solid var(--line-soft);border-radius:6px;
    background:var(--panel);color:var(--text);font-size:11px;font-variant-numeric:tabular-nums;
    -moz-appearance:textfield;appearance:textfield;}
  .pcg-fnum::-webkit-inner-spin-button,.pcg-fnum::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
  .pcg-fnum:focus{outline:none;border-color:#3f6898;}
  .pcg-filter{height:26px;padding:0 10px;border:1px solid transparent;border-radius:999px;color:var(--text-2);
    background:var(--panel-3);font-size:11px;}
  .pcg-filter:hover{color:var(--text);background:#20334e;}
  .pcg-filter.on{border-color:rgba(98,168,255,.35);color:var(--blue);background:var(--blue-bg);font-weight:600;}
  .pcg-lcount{display:none;}
  .pcg-tablewrap{flex:1 1 auto;min-height:96px;margin-top:11px;padding-right:2px;border:0;overflow-x:hidden;overflow-y:auto;
    scrollbar-width:thin;scrollbar-color:#2e4058 transparent;}
  #pcg-pane-ship .pcg-tablewrap{margin-top:0;}
  .pcg-tablewrap::-webkit-scrollbar{width:8px;height:8px;}
  .pcg-tablewrap::-webkit-scrollbar-track{background:transparent;}
  .pcg-tablewrap::-webkit-scrollbar-thumb{background:#2e4058;border-radius:999px;background-clip:padding-box;
    border:2px solid transparent;}
  .pcg-tablewrap::-webkit-scrollbar-thumb:hover{background:#3a5274;background-clip:padding-box;border:2px solid transparent;}
  .pcg-tablewrap::-webkit-scrollbar-button{display:none;}
  .pcg-tablewrap::-webkit-scrollbar-corner{background:transparent;}
  .pcg-table{display:flex;min-width:0;width:100%;flex-direction:column;gap:5px;}
  .pcg-table[data-table="ship"]{gap:6px;}
  .pcg-tr{width:100%;min-width:0;border:1px solid var(--line-soft);border-radius:9px;background:var(--panel-2);}
  .pcg-thead{position:sticky;top:0;z-index:6;background:var(--panel-3);box-shadow:none;}
  .pcg-th{padding:0 10px;}
  .pcg-sort{padding:8px 2px;color:var(--text-2);font-size:10.5px;}
  .pcg-sort:hover{color:var(--text);}
  .pcg-sort .arrow{color:var(--blue);}
  .pcg-table[data-table="ship"] .pcg-sort .arrow{color:var(--gold);}
  .pcg-resizer::after{background:var(--line);}
  .pcg-resizer:hover::after,.pcg-resizer:focus-visible::after{background:var(--blue);}
  .pcg-table[data-table="ship"] .pcg-resizer:hover::after,.pcg-table[data-table="ship"] .pcg-resizer:focus-visible::after{background:var(--gold);}
  .pcg-td{padding:8px 10px;color:var(--text-2);font-size:11px;}
  .pcg-td.right{color:var(--text);}
  .pcg-trow{transition:border-color .12s,background .12s;}
  .pcg-trow:hover{border-color:#355071;background:#17273c;}
  .pcg-trow.on{border-color:rgba(98,168,255,.55);background:rgba(98,168,255,.1);}
  .pcg-td.name{overflow:hidden;}
  .pcg-round{color:var(--gold);font-weight:600;font-variant-numeric:tabular-nums;}
  .pcg-round.est{color:var(--text-3);font-weight:400;}
  .pcg-namecell{display:flex;align-items:center;gap:8px;min-width:0;}
  .pcg-ship-icon{display:grid;width:30px;height:30px;flex:0 0 30px;place-items:center;border-radius:8px;font-size:12px;font-weight:700;}
  .pcg-ship-icon{color:var(--gold);background:var(--gold-bg);}
  .pcg-namewrap{min-width:0;}
  .pcg-player-namewrap{display:flex;align-items:center;gap:5px;min-width:0;}
  .pcg-name{color:var(--text);font-weight:600;}
  .pcg-player-namewrap .pcg-name{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .pcg-level{display:inline-block;flex:0 0 auto;margin-left:0;padding:0 4px;border-radius:4px;color:var(--blue);background:var(--blue-bg);font-size:9px;font-weight:500;vertical-align:1px;}
  .pcg-uid{color:var(--text-3);}
  .pcg-badge{display:inline-flex;min-height:20px;align-items:center;justify-content:center;padding:2px 7px;border-radius:999px;font-size:10px;font-variant-numeric:tabular-nums;}
  .pcg-badge.success{color:var(--green);background:var(--green-bg);}
  .pcg-badge.warning{color:var(--warning);background:var(--warning-bg);}
  .pcg-coord{display:inline-flex;align-items:center;gap:4px;padding:3px 6px;border:1px solid var(--line-soft);border-radius:6px;
    color:var(--text);background:var(--panel);font-size:10.5px;text-decoration:none;font-variant-numeric:tabular-nums;}
  .pcg-coord svg{width:11px;height:11px;flex:0 0 11px;color:var(--blue);}
  .pcg-coord:hover{border-color:#3d5c84;background:#182a43;}
  .pcg-coord:focus-visible{outline:2px solid var(--blue);outline-offset:2px;}

  /* 夺宝飞船行：摘要五列 + 全宽成员入口 + 纵向成员名单；窄屏由下方 @media 重排为卡片 */
  .pcg-shiprow{
    grid-template-areas:"name troops members round coord" "toggle toggle toggle toggle toggle" "mlist mlist mlist mlist mlist";
    align-items:center;border-radius:10px;overflow:hidden;
  }
  .pcg-shiprow[data-expanded="true"]{border-color:rgba(242,198,109,.32);}
  .pcg-shiprow .pcg-col-name{
    grid-area:name;display:flex;align-items:center;gap:8px;min-width:0;padding:8px 10px;overflow:hidden;
  }
  .pcg-shiprow .pcg-col-name .pcg-ship-icon{flex:0 0 30px;}
  .pcg-shiprow .pcg-col-name .pcg-namewrap{min-width:0;flex:1 1 auto;}
  .pcg-shiprow .pcg-col-name .pcg-name{
    display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    color:var(--text);font-size:12px;font-weight:600;
  }
  .pcg-col-metrics{display:contents;}
  .pcg-metric{
    min-width:0;padding:8px 10px;color:var(--text);font-size:11px;text-align:right;white-space:nowrap;
    overflow:hidden;text-overflow:ellipsis;font-variant-numeric:tabular-nums;
  }
  .pcg-m-troops{grid-area:troops;}
  .pcg-m-members{grid-area:members;}
  .pcg-m-round{grid-area:round;}
  .pcg-mlabel{display:none;}
  .pcg-shiprow .pcg-col-coord{
    grid-area:coord;min-width:0;padding:8px 10px;text-align:right;white-space:nowrap;overflow:hidden;
  }
  .pcg-shiptoggle{
    grid-area:toggle;display:flex;align-items:center;gap:8px;width:100%;min-width:0;min-height:38px;
    margin:0;padding:0 12px;border:0;border-top:1px solid rgba(242,198,109,.16);
    color:var(--gold);background:rgba(242,198,109,.06);font:inherit;font-size:12px;font-weight:600;
    text-align:left;cursor:pointer;-webkit-appearance:none;appearance:none;
    -webkit-tap-highlight-color:transparent;transition:background .12s,border-color .12s;
  }
  .pcg-shiptoggle:hover{background:rgba(242,198,109,.13);}
  .pcg-shiptoggle:focus-visible{outline:2px solid var(--gold);outline-offset:-2px;}
  .pcg-shiprow[data-expanded="true"] .pcg-shiptoggle{
    background:rgba(242,198,109,.1);border-top-color:rgba(242,198,109,.28);
  }
  .pcg-open-ico{display:inline-flex;width:16px;height:16px;flex:0 0 16px;color:var(--gold);}
  .pcg-open-ico svg{width:16px;height:16px;}
  .pcg-shiptoggle-label{white-space:nowrap;}
  .pcg-count{
    display:inline-flex;align-items:center;height:19px;padding:0 7px;border-radius:999px;color:var(--gold);
    background:rgba(242,198,109,.14);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;
  }
  .pcg-count .pcg-uid{color:var(--gold);}
  .pcg-shiptoggle-sp{flex:1 1 auto;}
  .pcg-cta{
    display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 7px 0 10px;
    border:1px solid rgba(242,198,109,.34);border-radius:999px;color:var(--gold);background:rgba(9,17,31,.42);
    font-size:11px;font-weight:600;white-space:nowrap;
  }
  .pcg-chev{display:inline-flex;width:13px;height:13px;transition:transform .16s ease;}
  .pcg-chev svg{width:13px;height:13px;}
  .pcg-shiprow[data-expanded="true"] .pcg-chev{transform:rotate(180deg);}
  .pcg-members{
    grid-area:mlist;list-style:none;margin:0;padding:4px 0 6px;
    border-top:1px solid var(--line-soft);background:rgba(8,14,24,.38);
  }
  .pcg-members[hidden]{display:none;}
  .pcg-member{display:flex;align-items:center;gap:8px;min-height:38px;padding:8px 12px;}
  .pcg-member+.pcg-member{border-top:1px solid rgba(255,255,255,.055);}
  .pcg-member-idx{
    display:grid;place-items:center;width:20px;height:20px;flex:0 0 20px;border:1px solid var(--line);
    border-radius:50%;color:var(--text-3);background:var(--panel);font-size:10px;font-weight:600;
    font-variant-numeric:tabular-nums;
  }
  .pcg-member-name{
    flex:1 1 auto;min-width:0;color:var(--text);font-size:13px;font-weight:500;line-height:1.4;
    overflow-wrap:anywhere;
  }
  .pcg-member-power{
    display:inline-flex;align-items:baseline;gap:4px;flex:0 0 auto;white-space:nowrap;font-variant-numeric:tabular-nums;
  }
  .pcg-member-power .lab{color:var(--text-3);font-size:11px;}
  .pcg-member-power b{color:var(--text);font-size:12.5px;font-weight:600;}
  .pcg-member-empty{justify-content:center;color:var(--text-3);font-size:12px;}
  .pcg-level-numcell{color:var(--text);font-weight:600;}
  .pcg-locate{display:inline-grid;width:30px;height:30px;place-items:center;padding:0;border:1px solid var(--line-soft);border-radius:8px;
    color:var(--blue);background:var(--panel);cursor:pointer;}
  .pcg-locate svg{width:16px;height:16px;}
  .pcg-locate:hover{border-color:#3f6898;background:var(--blue-bg);color:#a8d4ff;}
  .pcg-locate:focus-visible{outline:2px solid var(--blue);outline-offset:2px;}
  .pcg-lempty{padding:24px 12px;color:var(--text-3);text-align:center;}
  @media (max-width:1050px){.pcg-list{margin:10px;}.pcg-pane{padding:11px;}.pcg-legend{display:none;}}
  @media (max-width:900px){.pcg-mapactions{margin-left:auto;}}
  @media (max-width:760px){.pcg-legend{display:none;}.pcg-tools{flex-wrap:wrap;}.pcg-searchbox{flex-basis:100%;}}
  /* 竖屏手机（面板窄于 ~440px）：多列表格列宽按权重同缩，标签超出列宽时用省略号截断，不压邻居；
     夺宝飞船隐藏表头，改为「船名+定位 / 指标 / 成员入口 / 纵向名单」卡片，inline 列模板用 !important 覆盖。 */
  @media (max-width:560px){
    .pcg-list{margin:8px;}
    .pcg-listhead{gap:8px;padding:10px 12px;}
    .pcg-pane{padding:10px 10px 11px;}
    .pcg-th{padding:0 6px;}
    .pcg-td{padding:8px 6px;}
    .pcg-sort{gap:3px;}
    .pcg-sort>span:first-child{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .pcg-sort .arrow{flex:0 0 auto;}
    .pcg-table[data-table="ship"]{gap:10px;}
    .pcg-table[data-table="ship"] .pcg-thead{display:none;}
    .pcg-table[data-table="ship"] .pcg-shiprow{
      grid-template-columns:minmax(0,1fr) auto!important;
      grid-template-areas:"name coord" "metrics metrics" "toggle toggle" "mlist mlist";
      align-items:start;border-radius:11px;
    }
    .pcg-shiprow .pcg-col-name{padding:10px 0 0 10px;align-items:center;}
    .pcg-shiprow .pcg-col-name .pcg-name{
      overflow:visible;text-overflow:clip;white-space:normal;overflow-wrap:anywhere;
      text-wrap:balance;font-size:13px;line-height:1.35;
    }
    .pcg-shiprow .pcg-col-coord{padding:10px 8px 0 4px;align-self:start;justify-self:end;overflow:visible;}
    .pcg-shiprow .pcg-col-coord .pcg-coord{padding:3px 6px;font-size:10px;}
    .pcg-col-metrics{
      grid-area:metrics;display:flex;flex-wrap:wrap;align-items:center;gap:5px 10px;min-width:0;
      padding:8px 10px 0 48px;
    }
    .pcg-metric{
      padding:0;overflow:visible;text-overflow:clip;text-align:left;font-size:12px;line-height:1.35;
    }
    .pcg-mlabel{display:inline;margin-right:4px;color:var(--text-3);font-size:10.5px;font-weight:400;}
    .pcg-mval{color:var(--text);font-weight:600;}
    .pcg-mval.pcg-round{color:var(--gold);}
    .pcg-mval.pcg-round.est{color:var(--text-3);font-weight:400;}
    .pcg-shiptoggle{min-height:42px;margin-top:10px;padding:0 10px;font-size:12px;}
    .pcg-count{height:20px;padding:0 7px;font-size:11px;}
    .pcg-cta{height:26px;padding:0 8px 0 10px;font-size:11.5px;}
    .pcg-chev,.pcg-chev svg{width:14px;height:14px;}
    .pcg-member{min-height:40px;padding:9px 10px;gap:8px;}
    .pcg-member-idx{width:21px;height:21px;flex-basis:21px;font-size:10.5px;}
  }
  @media (max-width:340px){
    .pcg-col-metrics{padding-left:10px;}
  }
  /* ── 地图整套交互优化（已确认预览 v2）：工具栏状态条 / 地图内嵌控件 / 窄屏玩家卡片 / 空状态 ── */
  .pcg-win .pcg-toolbar{
    display:grid;
    grid-template-columns:minmax(0,1fr) auto;
    grid-template-areas:"state actions" "progress progress";
    gap:8px 10px;align-items:center;padding:8px 12px 9px;
  }
  .pcg-win .pcg-tl-state{grid-area:state;display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0;}
  .pcg-win .pcg-live{height:22px;padding:0 8px;font-size:10px;white-space:nowrap;}
  .pcg-win .pcg-live.is-ready{color:var(--green);background:var(--green-bg);}
  .pcg-win .pcg-live.is-scanning{color:var(--blue);background:var(--blue-bg);}
  .pcg-win .pcg-live.is-stopped,.pcg-win .pcg-live.is-stale{color:var(--warning);background:var(--warning-bg);}
  .pcg-win .pcg-live.is-idle{color:var(--text-3);background:rgba(255,255,255,.05);}
  .pcg-win .pcg-prog{flex:0 0 auto;min-width:0;display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;font-size:10.5px;}
  .pcg-win .pcg-prog .pcg-text{color:var(--text);font-size:11px;font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums;}
  .pcg-win .pcg-progmeta{color:var(--text-3);font-size:10.5px;white-space:nowrap;font-variant-numeric:tabular-nums;}
  .pcg-win .pcg-progmeta b{color:var(--text-2);font-weight:600;}
  .pcg-win .pcg-progmeta.stale{color:var(--warning);}
  .pcg-win .pcg-mapactions{grid-area:actions;margin:0;justify-self:end;display:flex;align-items:center;gap:6px;}
  .pcg-win .pcg-mapactions .pcg-mapbtn{height:28px;padding:0 10px;font-size:11px;border-radius:8px;transition:background .12s,border-color .12s,color .12s;}
  .pcg-win .pcg-mapactions .pcg-mapbtn.act-scan{min-width:72px;}
  .pcg-win .pcg-mapactions .pcg-mapbtn.act-clear{border-color:rgba(255,255,255,.12);color:var(--text-3);background:transparent;}
  .pcg-win .pcg-mapactions .pcg-mapbtn.act-clear:hover{color:var(--text);border-color:#3a5274;background:var(--panel-3);}
  .pcg-win .pcg-tl-progress{grid-area:progress;min-width:0;}
  .pcg-win .pcg-tl-progress .pcg-track{display:block;width:100%;height:5px;border-radius:999px;background:var(--panel-3);box-shadow:inset 0 0 0 1px var(--line);overflow:hidden;}
  .pcg-win .pcg-tl-progress .pcg-fill{display:block;height:100%;width:100%;border-radius:999px;background:linear-gradient(90deg,#3f8cff,#6fc0ff);transition:width .18s;}
  .pcg-win[data-scan="stopped"] .pcg-tl-progress .pcg-fill{background:linear-gradient(90deg,#b97a2e,#f2b35e);}
  .pcg-win[data-scan="idle"] .pcg-tl-progress .pcg-fill{width:0;}

  /* 地图内嵌控件 */
  .pcg-win .pcg-cwrap{isolation:isolate;}
  .pcg-win .pcg-canvas{cursor:crosshair;}
  .pcg-win .pcg-cwrap.is-picking .pcg-canvas{cursor:crosshair;}
  .pcg-win .pcg-cwrap.is-dragging .pcg-canvas{cursor:grabbing;}
  .pcg-win .pcg-mapcontrols{position:absolute;right:10px;bottom:10px;z-index:5;display:flex;flex-direction:column;gap:4px;}
  .pcg-win .pcg-mapctl{
    display:grid;place-items:center;width:34px;height:34px;padding:0;
    border:1px solid rgba(255,255,255,.14);border-radius:9px;
    color:var(--text);background:rgba(9,17,31,.82);
    -webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);
    font:inherit;font-size:18px;line-height:1;cursor:pointer;
    box-shadow:0 3px 10px rgba(0,0,0,.28);-webkit-tap-highlight-color:transparent;
    transition:background .12s,border-color .12s,opacity .12s;
  }
  .pcg-win .pcg-mapctl:not([disabled]):hover{background:rgba(24,42,67,.94);border-color:#3d5c84;}
  .pcg-win .pcg-mapctl:not([disabled]):active{background:rgba(30,54,86,.96);}
  .pcg-win .pcg-mapctl:focus-visible{outline:2px solid var(--blue);outline-offset:2px;}
  .pcg-win .pcg-mapctl[disabled]{color:rgba(169,184,206,.48);background:rgba(9,17,31,.76);border-color:rgba(255,255,255,.09);box-shadow:none;cursor:default;}
  .pcg-win .pcg-mapctl svg{width:16px;height:16px;}
  .pcg-win .pcg-mapstart{
    position:absolute;left:10px;bottom:10px;z-index:5;display:inline-flex;align-items:center;gap:6px;
    height:34px;padding:0 11px;border:1px solid rgba(255,122,217,.42);border-radius:999px;
    color:#ffa9e6;background:rgba(9,17,31,.84);
    -webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);
    font:inherit;font-size:11px;font-weight:600;white-space:nowrap;cursor:pointer;
    box-shadow:0 3px 10px rgba(0,0,0,.28);-webkit-tap-highlight-color:transparent;
    transition:background .12s,border-color .12s,color .12s,box-shadow .12s;
  }
  .pcg-win .pcg-mapstart svg{width:14px;height:14px;flex:0 0 14px;}
  .pcg-win .pcg-mapstart:hover{border-color:rgba(255,122,217,.68);background:rgba(36,20,40,.92);}
  .pcg-win .pcg-mapstart:focus-visible{outline:2px solid #ff7ad9;outline-offset:2px;}
  .pcg-win .pcg-mapstart[aria-pressed="true"]{
    color:#ffe2f7;border-color:#ff7ad9;background:rgba(255,122,217,.24);
    box-shadow:0 0 0 2px rgba(255,122,217,.14),0 3px 10px rgba(0,0,0,.28);
  }
  .pcg-win .pcg-mapchips{position:absolute;left:10px;top:10px;z-index:5;display:flex;flex-direction:column;align-items:flex-start;gap:6px;max-width:calc(100% - 64px);}
  .pcg-win .pcg-mapchip{
    display:inline-flex;align-items:center;gap:6px;height:26px;max-width:100%;padding:0 9px;
    border:1px solid var(--line);border-radius:999px;background:rgba(9,17,31,.86);
    -webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);
    color:var(--text-2);font:inherit;font-size:10.5px;font-weight:500;white-space:nowrap;
    box-shadow:0 3px 10px rgba(0,0,0,.25);-webkit-tap-highlight-color:transparent;
  }
  .pcg-win button.pcg-mapchip{cursor:pointer;}
  .pcg-win .pcg-mapchip b{font-weight:700;font-variant-numeric:tabular-nums;}
  .pcg-win .pcg-mapchip .x{display:inline-grid;place-items:center;width:16px;height:16px;margin-right:-4px;border-radius:50%;background:rgba(255,255,255,.08);font-size:9px;opacity:.8;}
  .pcg-win .pcg-mapchip.fund{color:#9dc8ff;border-color:rgba(98,168,255,.42);}
  .pcg-win .pcg-mapchip.fund .x{color:#bfdcff;}
  .pcg-win .pcg-mapchip.start{color:#ffb3e8;border-color:rgba(255,122,217,.46);}
  .pcg-win .pcg-mapchip.start .x{color:#ffd0f1;}
  .pcg-win .pcg-mapchip.hint{color:var(--text-2);border-color:var(--line);cursor:default;}
  .pcg-win .pcg-mapchip[hidden]{display:none;}
  .pcg-win .pcg-maphint{
    position:absolute;left:50%;bottom:11px;transform:translateX(-50%);z-index:4;
    padding:4px 10px;border-radius:999px;background:rgba(9,17,31,.72);
    color:rgba(237,244,255,.5);font-size:9.5px;letter-spacing:.2px;white-space:nowrap;pointer-events:none;
  }
  @media (max-width:900px){
    .pcg-win .pcg-maphint{display:none;}
  }
  .pcg-win .pcg-toast{bottom:54px;}

  /* 移动端计数 / 排序条 */
  .pcg-win .pcg-mobilebar{display:none;}
  .pcg-win .pcg-mobilebar[hidden]{display:none;}

  /* 窄屏（≤560px）：工具条触控尺寸 + 找玩家卡片 + 排序条 */
  @media (max-width:560px){
    .pcg-win .pcg-toolbar{grid-template-columns:minmax(0,1fr);grid-template-areas:"state" "progress" "actions";gap:7px;padding:8px 10px 10px;}
    .pcg-win .pcg-prog{gap:2px 7px;}
    .pcg-win .pcg-mapactions{justify-self:stretch;gap:6px;}
    .pcg-win .pcg-mapactions .pcg-mapbtn{flex:1 1 0;height:34px;padding:0 6px;font-size:11.5px;border-radius:9px;}
    .pcg-win .pcg-mapctl{width:38px;height:38px;border-radius:10px;}
    .pcg-win .pcg-mapctl svg{width:17px;height:17px;}
    .pcg-win .pcg-mapstart{height:38px;padding:0 12px;font-size:11.5px;}
    .pcg-win .pcg-mapstart svg{width:15px;height:15px;}
    .pcg-win .pcg-mapchips{left:8px;top:8px;max-width:calc(100% - 54px);}
    .pcg-win .pcg-mapcontrols{right:8px;bottom:8px;}
    .pcg-win .pcg-mapstart{left:8px;bottom:8px;}
    .pcg-win .pcg-toast{bottom:56px;max-width:calc(100% - 100px);white-space:normal;line-height:1.4;}

    .pcg-win .pcg-tools{gap:8px;}
    .pcg-win .pcg-searchbox{height:36px;}
    .pcg-win .pcg-modes .pcg-tab{height:34px;font-size:11.5px;}
    .pcg-win .pcg-filters{gap:6px;width:100%;}
    .pcg-win .pcg-fgroup{flex:1 1 auto;height:34px;padding:0 6px;gap:4px;border-radius:8px;}
    .pcg-win .pcg-fnum{width:42px;height:24px;padding:0 4px;}
    .pcg-win .pcg-filter{height:28px;padding:0 8px;font-size:10.5px;}

    .pcg-win .pcg-mobilebar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex:0 0 auto;margin:10px 0 10px;min-height:32px;}
    .pcg-win .pcg-mobilebar .count{color:var(--text-3);font-size:10.5px;white-space:nowrap;font-variant-numeric:tabular-nums;}
    .pcg-win .pcg-mobilebar .count b{color:var(--text-2);font-weight:600;}
    .pcg-win .pcg-sortwrap{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;}
    .pcg-win .pcg-sortsel{position:relative;display:inline-flex;align-items:center;}
    .pcg-win .pcg-sortsel .ico{position:absolute;left:8px;display:inline-flex;width:12px;height:12px;color:var(--blue);pointer-events:none;}
    .pcg-win .pcg-sortsel .ico svg{width:12px;height:12px;}
    .pcg-win .pcg-sortsel .chev{position:absolute;right:7px;display:inline-flex;width:10px;height:10px;color:var(--text-3);pointer-events:none;}
    .pcg-win .pcg-sortsel .chev svg{width:10px;height:10px;}
    .pcg-win .pcg-sortselect{
      height:32px;padding:0 20px 0 24px;border:1px solid var(--line);border-radius:999px;
      color:var(--text);background:var(--panel-2);font:inherit;font-size:11px;font-weight:600;
      -webkit-appearance:none;appearance:none;cursor:pointer;outline:none;
    }
    .pcg-win .pcg-sortselect:focus-visible{outline:2px solid var(--blue);outline-offset:2px;}
    .pcg-win .pcg-sortselect option{background:#101c2d;color:var(--text);}
    .pcg-win .pcg-sortdirbtn{
      display:grid;place-items:center;width:32px;height:32px;padding:0;border:1px solid var(--line);border-radius:50%;
      color:var(--blue);background:var(--panel-2);font:inherit;font-size:13px;font-weight:700;cursor:pointer;
      -webkit-tap-highlight-color:transparent;
    }
    .pcg-win .pcg-sortdirbtn:hover{border-color:#3d5c84;background:var(--panel-3);}
    .pcg-win .pcg-sortdirbtn:focus-visible{outline:2px solid var(--blue);outline-offset:2px;}

    .pcg-win .pcg-table[data-table="player"]{gap:10px;}
    .pcg-win .pcg-table[data-table="player"] .pcg-thead{display:none;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow{
      display:grid;width:100%;min-width:0;
      grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto!important;
      grid-template-areas:"name name shield" "level power troops" "locate locate locate";
      align-items:center;border:1px solid var(--line-soft);border-radius:11px;
      background:var(--panel-2);overflow:hidden;transition:border-color .12s,background .12s;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-trow:hover{border-color:#355071;background:#17273c;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow.on{border-color:rgba(98,168,255,.55);background:rgba(98,168,255,.1);}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td{min-width:0;padding:8px 0 0 10px;overflow:visible;white-space:nowrap;text-overflow:clip;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(1){grid-area:name;white-space:normal;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(1) .pcg-namecell{display:block;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow .pcg-name{
      display:block;overflow:visible;text-overflow:clip;white-space:normal;overflow-wrap:anywhere;text-wrap:balance;
      color:var(--text);font-size:13px;font-weight:600;line-height:1.35;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(2),
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(3),
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(4){
      display:flex;align-items:baseline;gap:4px;font-size:12px;text-align:left;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(2){grid-area:level;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(3){grid-area:power;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(4){grid-area:troops;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(2)::before,
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(3)::before,
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(4)::before{
      color:var(--text-3);font-size:10.5px;font-weight:400;white-space:nowrap;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(2)::before{content:"等级";}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(3)::before{content:"战力";}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(4)::before{content:"兵力";}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(5){
      grid-area:shield;align-self:start;justify-self:end;padding:10px 8px 0 6px;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-trow .pcg-badge{min-height:22px;padding:2px 8px;font-size:10.5px;}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(6){
      grid-area:locate;margin-top:10px;padding:0;text-align:left;white-space:normal;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(6) .pcg-locate{
      display:flex;align-items:center;justify-content:flex-start;gap:8px;width:100%;min-height:40px;margin:0;padding:0 12px;
      border:0;border-top:1px solid rgba(98,168,255,.18);border-radius:0;color:var(--blue);background:rgba(98,168,255,.07);
      font:inherit;font-size:12px;font-weight:600;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent;
      transition:background .12s;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(6) .pcg-locate:hover{background:rgba(98,168,255,.13);border-color:rgba(98,168,255,.18);color:var(--blue);}
    .pcg-win .pcg-table[data-table="player"] .pcg-trow > .pcg-td:nth-child(6) .pcg-locate:focus-visible{outline:2px solid var(--blue);outline-offset:-2px;}
    .pcg-win .pcg-table[data-table="player"] .pcg-loc-ico{display:inline-flex;width:16px;height:16px;flex:0 0 16px;}
    .pcg-win .pcg-table[data-table="player"] .pcg-loc-ico svg{width:16px;height:16px;}
    .pcg-win .pcg-table[data-table="player"] .pcg-loc-label{display:inline;}
    .pcg-win .pcg-table[data-table="player"] .pcg-loc-coord{
      display:inline;margin-left:auto;padding:2px 7px;border:1px solid rgba(98,168,255,.28);border-radius:6px;
      color:var(--text);background:rgba(9,17,31,.35);font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;
    }
    .pcg-win .pcg-table[data-table="player"] .pcg-loc-arr{display:inline-flex;width:12px;height:12px;flex:0 0 12px;opacity:.75;}
    .pcg-win .pcg-table[data-table="player"] .pcg-loc-arr svg{width:12px;height:12px;}
  }

  /* 定位动作按钮内部分段：宽屏只显示准星图标，窄屏玩家卡片展开为整条动作条 */
  .pcg-win .pcg-loc-ico{display:inline-flex;align-items:center;justify-content:center;}
  .pcg-win .pcg-loc-label,.pcg-win .pcg-loc-coord,.pcg-win .pcg-loc-arr{display:none;}

  /* 空状态（桌面 + 窄屏） */
  .pcg-win .pcg-empty{
    display:flex;flex-direction:column;align-items:center;gap:7px;width:100%;padding:26px 12px;
    color:var(--text-3);font-size:12px;line-height:1.5;text-align:center;
  }
  .pcg-win .pcg-empty .ico{display:grid;place-items:center;width:38px;height:38px;margin-bottom:2px;border:1px solid var(--line);border-radius:12px;background:var(--panel-2);color:var(--text-3);}
  .pcg-win .pcg-empty .ico svg{width:18px;height:18px;}
  .pcg-win .pcg-empty b{color:var(--text-2);font-size:12.5px;font-weight:600;}
  .pcg-win .pcg-empty .sub{max-width:250px;}
  .pcg-win .pcg-empty-act{
    display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;margin-top:3px;padding:0 14px;
    border:1px solid rgba(98,168,255,.4);border-radius:9px;color:var(--blue);background:var(--blue-bg);
    font:inherit;font-size:12px;font-weight:600;cursor:pointer;-webkit-tap-highlight-color:transparent;
  }
  .pcg-win .pcg-empty-act:hover{background:rgba(98,168,255,.22);}
  .pcg-win .pcg-empty-act:focus-visible{outline:2px solid var(--blue);outline-offset:2px;}
  @media (max-width:560px){
    .pcg-win .pcg-empty{
      display:grid;grid-template-columns:30px minmax(0,1fr);
      grid-template-areas:"ico title" "ico sub" "act act";
      align-items:center;justify-items:start;gap:3px 10px;
      padding:8px 8px 8px 6px;text-align:left;
    }
    .pcg-win .pcg-empty .ico{grid-area:ico;width:30px;height:30px;margin:0;border-radius:9px;}
    .pcg-win .pcg-empty .ico svg{width:15px;height:15px;}
    .pcg-win .pcg-empty b{grid-area:title;align-self:end;font-size:12px;line-height:1.35;}
    .pcg-win .pcg-empty .sub{grid-area:sub;align-self:start;max-width:none;font-size:10.5px;line-height:1.4;}
    .pcg-win .pcg-empty-act{grid-area:act;justify-self:center;height:32px;margin-top:3px;padding:0 12px;font-size:11.5px;}
  }

  /* ── 窄屏列表空间优化：筛选收纳（全宽度）+ 紧凑可收起地图（≤560px） ── */
  .pcg-win .pcg-maptoggle{display:none;}
  .pcg-win .pcg-tools{flex-wrap:wrap;gap:8px;align-items:center;}
  .pcg-win .pcg-searchbox{flex:1 1 0;min-width:0;max-width:none;}
  .pcg-win .pcg-searchbox .pcg-lsearch{width:100%;min-width:0;}
  .pcg-win .pcg-mfilterbtn{
    display:inline-flex;align-items:center;justify-content:center;gap:5px;flex:0 0 auto;height:38px;padding:0 12px;
    border:1px solid var(--line);border-radius:10px;background:var(--panel-2);color:var(--text-2);
    font:inherit;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer;-webkit-tap-highlight-color:transparent;
    transition:border-color .12s,background .12s,color .12s;
  }
  .pcg-win .pcg-mfilterbtn>svg{width:14px;height:14px;flex:0 0 14px;color:var(--text-3);}
  .pcg-win .pcg-mfilterbtn .pcg-chev{display:inline-flex;width:10px;height:10px;color:var(--text-3);transition:transform .16s;}
  .pcg-win .pcg-mfilterbtn .pcg-chev svg{width:10px;height:10px;}
  .pcg-win .pcg-mfilterbtn[aria-expanded="true"]{border-color:#3d5c84;background:var(--panel-3);color:var(--text);}
  .pcg-win .pcg-mfilterbtn[aria-expanded="true"] .pcg-chev{transform:rotate(180deg);}
  .pcg-win .pcg-mfilterbtn.has-active{border-color:rgba(98,168,255,.48);background:var(--blue-bg);color:var(--blue);}
  .pcg-win .pcg-mfilterbtn.has-active>svg{color:var(--blue);}
  .pcg-win .pcg-fcount{
    display:none;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;
    border-radius:999px;background:var(--blue);color:#07121f;font-size:9.5px;font-weight:700;
    font-variant-numeric:tabular-nums;
  }
  .pcg-win .pcg-mfilterbtn.has-active .pcg-fcount{display:inline-flex;}
  .pcg-win .pcg-filters{display:none;flex-basis:100%;width:100%;}
  .pcg-win .pcg-tools.mf-open .pcg-filters{display:flex;}
  @media (max-width:560px){
    .pcg-win .pcg-cwrap{min-height:0;margin:8px 8px 0;}
    .pcg-win .pcg-body.is-map-collapsed .pcg-cwrap{display:none;}
    .pcg-win .pcg-splitter{flex:0 0 30px;height:30px;margin:0 8px;background:var(--bg);cursor:pointer;pointer-events:none;}
    .pcg-win .pcg-splitter::before,.pcg-win .pcg-splitter::after{display:none;}
    .pcg-win .pcg-maptoggle{
      pointer-events:auto;display:flex;align-items:center;justify-content:center;width:100%;height:30px;padding:0;
      border:0;background:transparent;color:var(--text-2);font:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;
    }
    .pcg-win .pcg-maptoggle-inner{
      display:inline-flex;align-items:center;justify-content:center;gap:4px;height:26px;padding:0 13px;
      border:1px solid rgba(255,255,255,.12);border-radius:999px;background:var(--panel-2);
      color:var(--text-2);font-size:11px;font-weight:500;white-space:nowrap;
    }
    .pcg-win .pcg-maptoggle svg{width:12px;height:12px;transition:transform .16s;}
    .pcg-win .pcg-maptoggle:hover .pcg-maptoggle-inner{color:var(--text);border-color:#3a5274;background:var(--panel-3);}
    .pcg-win .pcg-maptoggle:focus-visible{outline:none;}
    .pcg-win .pcg-maptoggle:focus-visible .pcg-maptoggle-inner{outline:2px solid var(--blue);outline-offset:2px;}
    .pcg-win .pcg-body.is-map-collapsed .pcg-splitter{flex:0 0 34px;height:34px;margin:8px 8px 0;}
    .pcg-win .pcg-body.is-map-collapsed .pcg-maptoggle{
      display:flex;width:100%;height:34px;border:1px solid var(--line);border-radius:10px;
      background:var(--panel-2);color:var(--blue);font-size:11.5px;font-weight:600;
    }
    .pcg-win .pcg-body.is-map-collapsed .pcg-maptoggle-inner{
      height:auto;padding:0;border:0;border-radius:0;background:transparent;color:inherit;font-size:inherit;font-weight:inherit;
      gap:6px;
    }
    .pcg-win .pcg-body.is-map-collapsed .pcg-maptoggle svg{width:13px;height:13px;transform:rotate(180deg);}

    .pcg-win .pcg-mfilterbtn{height:36px;padding:0 11px;font-size:11.5px;}
  }
`;

/**
 * HTML 转义（玩家名等外来文本入 innerHTML 前必过）
 * @param {*} s
 * @returns {string}
 */
function esc(s) {
  return utilEsc(s);
}

/**
 * 列表行展示坐标：优先用业务层换算好的 game 号（gx/gy，与游戏内显示及跳转落点同源），
 * 缺省时回退折叠 cell 号（cx/cy），保证旧数据或外部推入不炸。
 * @param {{gx?:number,gy?:number,cx:number,cy:number}} it
 * @returns {string}
 */
function coordText(it) {
  const x = it.gx != null ? it.gx : it.cx;
  const y = it.gy != null ? it.gy : it.cy;
  return 'X' + x + ' Y' + y;
}

/** 护盾剩余时间徽标：护盾 01:35:30；到期/无盾统一显示「无盾」。 */
function shieldBadgeText(endMs, nowMs) {
  const rem = Math.max(0, Math.floor((Number(endMs || 0) - (nowMs || Date.now())) / 1000));
  if (!rem) return '无盾';
  const h = String(Math.floor(rem / 3600)).padStart(2, '0');
  const m = String(Math.floor((rem % 3600) / 60)).padStart(2, '0');
  const s = String(rem % 60).padStart(2, '0');
  return `护盾 ${h}:${m}:${s}`;
}

/** 数据新鲜度相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前；无时间戳返回空串。 */
export function relTime(ts, now) {
  const t = Number(ts) || 0;
  if (!t) return '';
  const n = Number(now) || Date.now();
  const diff = Math.max(0, n - t);
  if (diff < 45 * 1000) return '刚刚';
  const m = Math.floor(diff / 60000);
  if (m < 60) return Math.max(1, m) + ' 分钟前';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小时前';
  return Math.floor(h / 24) + ' 天前';
}

/** 兵力与战力共用游戏原始大数字换算，避免单位阶梯和小数点错位。 */
export function formatTroops(value) {
  return fmtLargeNum(value);
}

/** @type {string} 表格列宽估算字体，与表头/单元格 CSS 保持一致 */
const AUTO_TEXT_FONT = '11px system-ui,-apple-system,"Segoe UI",sans-serif';
/** @type {CanvasRenderingContext2D|null} 懒创建的文本测量上下文（Shadow DOM 外无需挂载） */
let autoTextCtx = null;

/**
 * 估算一段文案在表格字体下的像素宽度。
 * @param {string} text 待测文案
 * @returns {number}
 */
function measureTextPx(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  if (typeof document !== 'undefined' && document.createElement) {
    if (!autoTextCtx) {
      const canvas = document.createElement('canvas');
      autoTextCtx = canvas.getContext && canvas.getContext('2d');
    }
    if (autoTextCtx) {
      autoTextCtx.font = AUTO_TEXT_FONT;
      return autoTextCtx.measureText(value).width;
    }
  }
  const cjk = (value.match(/[⺀-〿぀-ヿ㐀-䶿一-鿿豈-﫿＀-￯]/g) || []).length;
  return cjk * 11 + (value.length - cjk) * 6.5 + 2;
}

/**
 * 取某列参与自适应宽度的代表文案；动作列没有文本时返回空串，由固定控件宽度兜底。
 * @param {string} tab player/ship
 * @param {object} c 列定义
 * @param {object} it 行对象
 * @param {number} now 当前时间戳
 * @returns {string}
 */
function autoColumnSample(tab, c, it, now) {
  if (!it) return '';
  if (tab === 'player') {
    if (c.key === 'level') return it.level == null || it.level === '' ? '-' : String(it.level);
    if (c.key === 'id') return String(it.id || '-');
    if (c.key === 'alliance') return String(it.alliance || '无联盟');
    if (c.key === 'basePower') return it.basePower == null ? '-' : fmtLargeNum(it.basePower);
    if (c.key === 'baseTroops') return it.baseTroops == null ? '-' : formatTroops(it.baseTroops);
    if (c.key === 'shieldEnd') return shieldBadgeText(it.shieldEnd, now);
    if (c.key === 'locate') return '';
    if (c.key === 'coord') return coordText(it);
  } else {
    if (c.key === 'troopsTotal') {
      const total = Number(it.troopsTotal) || 0;
      return total > 0 ? formatTroops(total) : '—';
    }
    if (c.key === 'members') {
      return (
        (it.membersKnown === false ? '—' : String(it.members)) + ' / ' + String(it.maxMembers || 5)
      );
    }
    if (c.key === 'round') {
      const ests = estimateShipRounds(
        { entryTsList: it.entryTsList, t0: it.departAt, arriveTs: it.arriveTs },
        now,
      );
      return roundCellText(ests);
    }
    if (c.key === 'coord') return coordText(it);
  }
  return String(it[c.key] ?? '');
}

/**
 * 轮次单元格文案：区间 3~4（快/慢节奏）；雪花粗估加 ≈ 前缀；无锚点 —。
 * 候选 >1 条（同 sid 多船歧义）并列展示：`3~5 / 7~9`（>2 取首尾并加 …）。
 * @param {Array<{r:number,lo:number,hi:number,src:string}>} ests
 */
function roundCellText(ests) {
  if (!ests || !ests.length) return '—';
  const seg = (e) => (e.lo === e.hi ? String(e.r) : e.lo + '~' + e.hi);
  const picked = ests.length > 2 ? [ests[0], ests[ests.length - 1]] : ests;
  const body = picked.map(seg).join(' / ') + (ests.length > 2 ? ' …' : '');
  return ests[0].src === 'snow' ? '≈' + body : body;
}

/** 轮次依据说明（hover）：锚点时刻 + 首轮推算；多候选时逐条列出并注明歧义。 */
function roundCellTip(ests) {
  if (!ests || !ests.length) return '无创建时间/进入推送，无法推算轮次';
  const at = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
  const lines = ests.map((e) => {
    if (e.src === 'arrive') {
      return '行军到达（139）· 首轮开始 ' + at(e.r1) + ' · 按每轮 38~61s 推算';
    }
    if (e.src === 'entry') {
      return (
        '进入本区推送 ' +
        at(e.r1 - ENTRY_TO_R1_MS) +
        ' · 首轮开始 ' +
        at(e.r1) +
        ' · 按每轮 38~61s 推算'
      );
    }
    return '无进入推送，按创建时间粗估首轮 ' + at(e.r1) + '（组建约 90s）';
  });
  if (ests.length > 1) {
    lines.unshift(
      '同来源服存在 ' + ests.length + ' 条进入推送，无法确定归属（可能多艘同服飞船），各候选预估：',
    );
  }
  return lines.join('\n');
}

// 视口内几何钳制算法已上收 core/overlay.js（单一真相）；下限用实例上的 _minW/_minH（随视口收敛，见 _syncMinSize）。

/** 大类代表色（chip 色点用）：取该类首个细分类的色 */
const CAT_COLOR = (() => {
  const m = {};
  for (const cat of FILTER_TREE) m[cat.key] = (cat.subs[0] && cat.subs[0].color) || '#8a93a6';
  return m;
})();

export class MapOverlay extends OverlayShell {
  /** @param {object} handlers 回调面（见文件头注释） */
  constructor(handlers) {
    const min = minSizeOfViewport();
    super(handlers, {
      geom: defaultGeom(),
      minW: min.w,
      minH: min.h,
      log,
      closeSel: '.pcg-close',
      barSel: '.pcg-titlebar',
    });
    /** @type {string[]} 选中的细分类 key（默认全选，业务层会用 setSubs 回填） */
    this._subs = Object.keys(SUB_MAP);
    /** @type {boolean} 是否展示未归类类型（灰色兜底） */
    this._showOther = true;
    /** @type {string} 归属筛选模式（all/self/ally/enemy/none，默认全部） */
    this._owner = 'all';
    /** @type {?string} 当前展开 POP 的大类 key（null=无） */
    this._openCat = null;
    this._body = null;
    this._canvas = null;
    this._wrap = null;
    this._splitter = null;
    /** @type {?HTMLElement} 窄屏地图收起/展开按钮 */
    this._mapToggle = null;
    /** @type {boolean} 窄屏地图是否收起（桌面忽略，仍按分隔条比例显示） */
    this._mapCollapsed = false;
    /** @type {?HTMLElement} 玩家筛选收纳按钮 */
    this._filterBtn = null;
    /** @type {number} 地图区域占可用高度的比例；拖动分隔条后持续保留 */
    this._mapRatio = DEFAULT_MAP_RATIO;
    /** @type {?{pointerId:number,startY:number,startRatio:number}} 分隔条拖动态 */
    this._splitDrag = null;
    this._srvBadge = null;
    /** @type {MapView|null} */
    this.view = null;
    this._ro = null;
    /** @type {boolean} 右侧坐标列表是否展开（常驻开，已无收起按钮） */
    this._listOpen = true;
    /** @type {Array<object>} 列表当前数据（业务层推入，已按图例过滤、新→旧） */
    this._listItems = [];
    /** @type {number} 桶内符合图例的总点数（计数行用） */
    this._listTotal = 0;
    /** @type {Array<object>} 当前渲染行对应的数据切片（行点击反查用） */
    this._paintIdx = [];
    /** @type {Object<string,Array<object>>} 两页排序切片后的可见行，详情补全只查询这些行 */
    this._visibleRows = { player: [], ship: [] };
    /** @type {Set<string>} 已展开成员名单的飞船 id（默认收起） */
    this._expandedShips = new Set();
    /** @type {Object<string,Map<string,{el:HTMLElement,html:string,row:object}>>} 稳定行键差量缓存 */
    this._rowCache = { player: new Map(), ship: new Map() };
    /** @type {Object<string,string>} 表头排序签名；列宽/行更新不重建表头 */
    this._headSig = { player: '', ship: '' };
    this._players = [];
    this._ships = [];
    this._tab = 'player';
    this._playerFilter = 'all';
    /** @type {?number} 玩家等级下限（null=不限；与护盾过滤为「与」关系） */
    this._playerLevelMin = null;
    /** @type {Object<string,{keys:Array<{key:string,dir:number}>}>} 每页组合排序键（首键为主排序） */
    this._sort = {
      player: { keys: [{ key: 'name', dir: 1 }] },
      ship: { keys: [{ key: 'round', dir: -1 }] },
    };
    this._widths = {
      player: Object.assign({}, DEFAULT_WIDTHS.player),
      ship: Object.assign({}, DEFAULT_WIDTHS.ship),
    };
    /** @type {Object<string,Object<string,number>>} 当前会话内手动拖列的即时宽度；松手后转成比例档 */
    this._manualWidths = { player: {}, ship: {} };
    /** @type {Object<string,Object<string,number>|null>} 当前列表快照算出的自然列宽缓存 */
    this._naturalWidths = { player: null, ship: null };
    /** @type {string} 当前视口方向：横屏/竖屏各自保留一套列宽比例 */
    this._orientation = viewportOrientation();
    /** @type {object} 横竖屏 × A/B 页的列宽比例档 */
    this._colRatios = createDefaultColRatios();
    /** @type {Object<string,Object<string,number>>} 最近一次实际生效的像素列宽，供拖列转比例用 */
    this._effectiveWidths = { player: {}, ship: {} };
    /** @type {Object<string,string>} 每页列网格模板缓存；权重变化才写 DOM。 */
    this._gridTemplates = { player: '', ship: '' };
    /** @type {Object<string,number>} 当前可见页筛选行数（护盾到期跨档时才重建表）。 */
    this._filterCounts = { player: 0, ship: 0 };
    /** @type {?number} 搜索防抖定时器 */
    this._listTimer = null;
    /** @type {?number} 护盾/出发时长秒级刷新 */
    this._clockTimer = null;
    /** @type {boolean} 右键起扫块提示是否已弹过（一次性） */
    this._ctxHinted = false;
    /** @type {{done:number,total:number,running:boolean,count:number,updatedAt:number,stopped:boolean}} */
    this._scanView = { done: 0, total: 0, running: false, count: 0, updatedAt: 0, stopped: false };
    /** @type {?string} 列表/地图选中实体键（p:id / s:id） */
    this._selectedKey = null;
    /** @type {?{cx:number,cy:number}} 地图定位选中点（cell 坐标） */
    this._selectedPoint = null;
    /** @type {?{i:number,j:number}} 当前起扫块（地图左上角徽标） */
    this._startBlock = null;
    /** @type {boolean} 地图「起扫点」拾取模式是否开启 */
    this._pickStart = false;
    /** @type {boolean} 「清空本区」是否处于二次确认态 */
    this._clearing = false;
    /** @type {?number} 「清空本区」二次确认自动解除定时器 */
    this._clearTimer = null;
  }

  /**
   * 挂载浮层（幂等）。建 Shadow DOM、实例化 MapView、接线交互。
   * @param {import('./store.js').MapStore} store 传给 MapView 的数据源
   * @param {{cols?:number, rows?:number}} [size] 全图尺寸
   * @returns {void}
   */
  mount(store, size) {
    if (this._host) return;
    const inS = (k) => this._subs.indexOf(k) >= 0;
    const catsHtml = FILTER_TREE.map((cat) => {
      const anyOn = cat.subs.some((s) => inS(s.key));
      return (
        `<div class="pcg-chip" data-cat="${cat.key}">` +
        `<label class="pcg-cbwrap"><input type="checkbox" data-catcb="${cat.key}"${anyOn ? ' checked' : ''} aria-label="${cat.label}：全选/取消"></label>` +
        `<button class="pcg-chipbtn" aria-expanded="false" title="展开${cat.label}细分类">` +
        `<span class="pcg-dot" style="background:${CAT_COLOR[cat.key]}"></span>${cat.label}` +
        `<span class="caret">▾</span></button></div>`
      );
    }).join('');
    const otherChip =
      `<label class="pcg-chip" data-other="1">` +
      `<input type="checkbox" data-g="other"${this._showOther ? ' checked' : ''} aria-label="其他：未归类点位">` +
      `<span class="pcg-dot" style="background:#8a93a6"></span>其他</label>`;
    const popsHtml = FILTER_TREE.map((cat) => {
      const rows = cat.subs
        .map(
          (s) =>
            `<label class="pcg-pop-row">` +
            `<input type="checkbox" data-sub="${s.key}"${inS(s.key) ? ' checked' : ''}>` +
            `<span class="pcg-swatch" style="background:${s.color}"></span>${s.label}</label>`,
        )
        .join('');
      return `<div class="pcg-pop" data-pop="${cat.key}"><div class="pcg-pop-hd">${cat.label}</div>${rows}</div>`;
    }).join('');
    const legend =
      `<div class="pcg-cats">${catsHtml}${otherChip}</div>` +
      `<div class="pcg-own"><span class="pcg-lbl">归属</span>` +
      OWN_MODES.map(
        (o) =>
          `<button class="seg${this._owner === o[0] ? ' on' : ''}" data-own="${o[0]}" aria-pressed="${this._owner === o[0]}">${o[1]}</button>`,
      ).join('') +
      `</div>` +
      popsHtml;
    // 行3：玩家筛选（仅玩家城池）——护盾组（独立 panel：不限/有盾/无盾 + 时间阈值仅「有盾」显）+ 等级组（≥ N）
    const shield =
      `<div class="pcg-shield"><span class="pcg-lbl">玩家</span>` +
      `<span class="pcg-pf-shield"><span class="pcg-lbl">护盾</span>` +
      `<span class="pcg-shield-modes">` +
      `<button class="seg smode on" data-smode="off" aria-pressed="true">不限</button>` +
      `<button class="seg smode" data-smode="none" aria-pressed="false">无盾</button>` +
      `<button class="seg smode" data-smode="has" aria-pressed="false">有盾</button></span>` +
      `<span class="pcg-shield-thr" hidden><span class="pcg-lbl">剩余≤</span>` +
      `<input class="pcg-shield-num" type="number" min="0" step="1" placeholder="不限" aria-label="护盾剩余时间阈值">` +
      `<select class="pcg-sel pcg-shield-unit" aria-label="护盾时间单位"><option value="h">小时</option><option value="m">分钟</option></select></span>` +
      `</span>` +
      `<span class="pcg-pf-level"><span class="pcg-lbl">等级≥</span>` +
      `<input class="pcg-level-num" type="number" min="0" max="100" step="1" placeholder="不限" aria-label="玩家等级下限"></span>` +
      `</div>`;

    const win = this._mountWindow({
      hostId: 'pocketcc-map-host',
      css: CSS,
      winClass: 'pcg-win',
      innerHTML:
        `<div class="pcg-head">` +
        `<div class="pcg-titlebar" title="拖动移动窗口"><span class="pcg-grip">⠿</span><span class="pcg-title">世界地图</span>` +
        `<span class="pcg-tspacer"></span><button class="pcg-close" title="关闭" aria-label="关闭">✕</button></div>` +
        `<div class="pcg-toolbar" role="toolbar" aria-label="世界地图工具">` +
        `<div class="pcg-tl-state">` +
        `<span class="pcg-live is-ready">已就绪</span>` +
        `<span class="pcg-srvbadge" hidden></span>` +
        `<span class="pcg-prog"><span class="pcg-text">已完成 91/91</span>` +
        `<span class="pcg-progmeta">暂无点位</span></span>` +
        `</div>` +
        `<div class="pcg-mapactions">` +
        `<button class="pcg-mapbtn primary act-scan" type="button">开始扫描</button>` +
        `<button class="pcg-mapbtn warn act-stop" type="button" disabled>停止扫描</button>` +
        `<button class="pcg-mapbtn act-clear" type="button" title="清空本区已扫点位">清空本区</button>` +
        `</div>` +
        `<div class="pcg-tl-progress"><span class="pcg-track"><span class="pcg-fill"></span></span></div>` +
        `</div></div>` +
        `<div hidden style="display:none">${legend}${shield}</div>` +
        `<div class="pcg-body"><div class="pcg-cwrap">` +
        `<canvas class="pcg-canvas" aria-label="世界地图网格"></canvas>` +
        `<div class="pcg-mapchips" id="mapChips">` +
        `<button class="pcg-mapchip start" id="chipStart" type="button" title="取消起扫块" hidden><span aria-hidden="true">◎</span>起扫块 <b id="chipStartText">0,0</b><span class="x" aria-hidden="true">✕</span></button>` +
        `<button class="pcg-mapchip fund" id="chipFilter" type="button" title="清除搜索与筛选" hidden>仅显示筛选结果 · <b id="chipFilterCount">0</b> 点<span class="x" aria-hidden="true">✕</span></button>` +
        `<span class="pcg-mapchip hint" id="chipPickHint" hidden>点击地图选择起扫块</span>` +
        `</div>` +
        `<div class="pcg-mapcontrols" role="group" aria-label="地图缩放">` +
        `<button class="pcg-mapctl" id="btnZoomIn" type="button" title="放大" aria-label="放大">${MAP_PLUS_ICON}</button>` +
        `<button class="pcg-mapctl" id="btnZoomOut" type="button" title="缩小" aria-label="缩小">${MAP_MINUS_ICON}</button>` +
        `<button class="pcg-mapctl" id="btnFit" type="button" title="适应全图" aria-label="适应全图">${MAP_FIT_ICON}</button>` +
        `</div>` +
        `<button class="pcg-mapstart" id="btnPickStart" type="button" aria-pressed="false" title="开启后点地图选择起扫块（桌面也可右键）">` +
        `${PICK_TARGET_ICON}<span id="pickStartLabel">起扫点</span></button>` +
        `<div class="pcg-maphint" aria-hidden="true">拖动平移 · 滚轮缩放 · 点格跳转 · 右键选起扫块</div>` +
        `<div class="pcg-toast" role="status" aria-live="polite"></div></div>` +
        `<div class="pcg-splitter" role="separator" aria-orientation="horizontal" aria-label="调整地图与表格显示比例" tabindex="0">` +
        `<button class="pcg-maptoggle" type="button" aria-expanded="true" aria-label="收起地图" title="收起地图">` +
        `<span class="pcg-maptoggle-inner"><span class="pcg-maptoggle-label">收起地图</span>${CHEV_ICON}</span></button></div>` +
        `<div class="pcg-list">` +
        `<div class="pcg-listhead"><span class="pcg-mode-label">搜索模式</span>` +
        `<div class="pcg-modes" role="tablist" aria-label="搜索模式">` +
        `<button class="pcg-tab" type="button" role="tab" id="pcg-tab-player" aria-controls="pcg-pane-player" aria-selected="true" data-tab="player">` +
        `<span class="pcg-tabtitle">找玩家</span><span class="pcg-tabcount" data-tabcount="player">0</span></button>` +
        `<button class="pcg-tab" type="button" role="tab" id="pcg-tab-ship" aria-controls="pcg-pane-ship" aria-selected="false" tabindex="-1" data-tab="ship">` +
        `<span class="pcg-tabtitle">找夺宝飞船</span><span class="pcg-tabcount" data-tabcount="ship">0</span></button></div></div>` +
        `<section class="pcg-pane" id="pcg-pane-player" role="tabpanel" aria-labelledby="pcg-tab-player">` +
        `<div class="pcg-tools"><label class="pcg-searchbox"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>` +
        `<span class="sr-only" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0">搜索玩家昵称</span>` +
        `<input class="pcg-lsearch" type="search" aria-label="搜索玩家昵称" placeholder="玩家昵称" autocomplete="off"/></label>` +
        `<button class="pcg-mfilterbtn" type="button" aria-expanded="false" aria-controls="pcg-player-filters" aria-label="筛选">` +
        `${FILTER_ICON}<span>筛选</span><span class="pcg-fcount" aria-hidden="true"></span>` +
        `<span class="pcg-chev" aria-hidden="true">${CHEV_ICON}</span></button>` +
        `<div class="pcg-filters" id="pcg-player-filters" aria-label="玩家筛选">` +
        `<div class="pcg-fgroup" role="group" aria-label="等级过滤">` +
        `<span class="pcg-flabel">等级</span><span class="pcg-fop" aria-hidden="true">≥</span>` +
        `<input class="pcg-fnum pcg-lvmin" type="number" min="0" max="100" step="1" placeholder="不限" aria-label="玩家等级下限" title="只显示等级不低于该值的玩家" /></div>` +
        `<div class="pcg-fgroup" role="group" aria-label="护盾过滤">` +
        `<span class="pcg-flabel">护盾</span>` +
        `<button class="pcg-filter on" type="button" data-pfilter="all" aria-pressed="true">全部</button>` +
        `<button class="pcg-filter" type="button" data-pfilter="has" aria-pressed="false">有盾</button>` +
        `<button class="pcg-filter" type="button" data-pfilter="none" aria-pressed="false">无盾</button></div></div></div>` +
        `<div class="pcg-mobilebar pcg-mbar-player" id="mobilebarPlayer" hidden><span class="count" id="countPlayer"></span><span class="pcg-sortwrap">` +
        `<span class="pcg-sortsel"><span class="ico">${SORT_ICON}</span>` +
        `<select class="pcg-sortselect" id="sortPlayer" aria-label="排序字段"></select><span class="chev">${CHEV_ICON}</span></span>` +
        `<button class="pcg-sortdirbtn" id="sortDirPlayer" type="button" aria-label="当前升序，点击切为降序" title="当前升序，点击切为降序">↑</button>` +
        `</span></div>` +
        `<div class="pcg-lcount"></div><div class="pcg-tablewrap"><div class="pcg-table" data-table="player"></div></div></section>` +
        `<section class="pcg-pane" id="pcg-pane-ship" role="tabpanel" aria-labelledby="pcg-tab-ship" hidden>` +
        `<div class="pcg-mobilebar pcg-mbar-ship" id="mobilebarShip" hidden><span class="count" id="countShip"></span><span class="pcg-sortwrap">` +
        `<span class="pcg-sortsel"><span class="ico">${SORT_ICON}</span>` +
        `<select class="pcg-sortselect" id="sortShip" aria-label="排序字段"></select><span class="chev">${CHEV_ICON}</span></span>` +
        `<button class="pcg-sortdirbtn" id="sortDirShip" type="button" aria-label="当前降序，点击切为升序" title="当前降序，点击切为升序">↓</button>` +
        `</span></div>` +
        `<div class="pcg-lcount"></div><div class="pcg-tablewrap"><div class="pcg-table" data-table="ship"></div></div></section>` +
        `</div></div>` +
        `<div class="pcg-rz" data-dir="l"></div><div class="pcg-rz" data-dir="r"></div>` +
        `<div class="pcg-rz" data-dir="b"></div><div class="pcg-rz" data-dir="bl"></div>` +
        `<div class="pcg-rz" data-dir="br"></div>`,
    }).win;
    this._body = win.querySelector('.pcg-body');
    this._canvas = win.querySelector('.pcg-canvas');
    this._wrap = win.querySelector('.pcg-cwrap');
    this._splitter = win.querySelector('.pcg-splitter');
    this._mapToggle = win.querySelector('.pcg-maptoggle');
    this._filterBtn = win.querySelector('.pcg-mfilterbtn');
    this._livePill = win.querySelector('.pcg-live');
    this._srvBadge = win.querySelector('.pcg-srvbadge');
    this._toast = win.querySelector('.pcg-toast');
    this._fill = win.querySelector('.pcg-fill');
    this._progText = win.querySelector('.pcg-text');
    this._progMeta = win.querySelector('.pcg-progmeta');
    this._btnScan = win.querySelector('.act-scan');
    this._btnStop = win.querySelector('.act-stop');
    this._btnClear = win.querySelector('.act-clear');
    this._btnZoomIn = win.querySelector('#btnZoomIn');
    this._btnZoomOut = win.querySelector('#btnZoomOut');
    this._btnFit = win.querySelector('#btnFit');
    this._btnPickStart = win.querySelector('#btnPickStart');
    this._pickStartLabel = win.querySelector('#pickStartLabel');
    this._chipStart = win.querySelector('#chipStart');
    this._chipStartText = win.querySelector('#chipStartText');
    this._chipPickHint = win.querySelector('#chipPickHint');
    this._chipFilter = win.querySelector('#chipFilter');
    this._chipFilterCount = win.querySelector('#chipFilterCount');
    this._mobilebar = {
      player: win.querySelector('#mobilebarPlayer'),
      ship: win.querySelector('#mobilebarShip'),
    };
    this._mbarCount = {
      player: win.querySelector('#countPlayer'),
      ship: win.querySelector('#countShip'),
    };
    this._mbarSort = {
      player: win.querySelector('#sortPlayer'),
      ship: win.querySelector('#sortShip'),
    };
    this._mbarDir = {
      player: win.querySelector('#sortDirPlayer'),
      ship: win.querySelector('#sortDirShip'),
    };

    // MapView 接管画布与点击回调（左键跳格 / 右键选起扫块）
    this.view = new MapView(this._canvas, store, {
      cols: (size && size.cols) || undefined,
      rows: (size && size.rows) || undefined,
      fitWidth: true,
      onViewChange: () => this._syncMapControls(),
      onPick: (cx, cy) => {
        if (this._pickStart) {
          const b = this.view && this.view.blockIndexAt ? this.view.blockIndexAt(cx, cy) : null;
          this._pickStart = false;
          this._syncPickStart();
          if (b) this._notify('onCellPick', b.i, b.j);
          this._updateMapChips();
          return;
        }
        this._selectedKey = null;
        this._selectedPoint = { cx, cy };
        if (this.view && this.view.setSelectedPoint) this.view.setSelectedPoint(cx, cy);
        this.refreshRowSelection();
        this._notify('onPick', cx, cy);
      },
      onCtxPick: (i, j) => {
        if (!this._ctxHinted) {
          this._ctxHinted = true;
          this.toast('左键跳格 · 右键选起扫块（再点同块取消）');
        }
        this._notify('onCellContext', i, j);
      },
    });
    this.view.setPointTypes(this._pointTypesOf(this._tab));

    this._wireBlockGameEvents();
    this._wireHead();
    this._wireToolbar();
    this._wireMapControls();
    this._wireLegend();
    this._wirePlayer();
    this._wireList();
    this._wireSplitter();
    this._wireResizeHandle();
    this._applyGeom();
    this._syncCanvas();
    this._fillSortControls('player');
    this._fillSortControls('ship');
    this._syncPickStart();
    this._updateMapChips();
    this._syncFilterToggle();
    this._syncMapControls();

    // 容器尺寸变化（resize/首次显示）：ResizeObserver 驱动画布重排
    if (window.ResizeObserver) {
      this._ro = new ResizeObserver(() => {
        this._applyMapRatio();
      });
      this._ro.observe(this._body);
      this._ro.observe(this._wrap);
    }
    // 视口变化（窗口缩放/F11 全屏等）：右上锚定重摆，逻辑上收 core/overlay.js
    this._wireResizeAnchor();
    this._clockTimer = window.setInterval(() => this._tickClocks(), 1000);
    this._syncGrid('player');
    this._syncGrid('ship');
    win.hidden = true;
  }

  /** 画布 CSS 尺寸同步到容器：必须量「容器」(.pcg-cwrap) 而非 canvas 自身——
   * resize 会把 canvas 的 inline width/height 固定为上次测量值（压过 CSS 100%），
   * 若量 canvas 则永远读回旧尺寸→画布锁死在旧大小，容器变化跟不上。 */
  _syncCanvas() {
    if (!this.view || !this._wrap) return;
    const w = this._wrap.clientWidth,
      h = this._wrap.clientHeight;
    if (w > 0 && h > 0) this.view.resize(w, h);
    if (this._win) {
      this._syncGrid('player');
      this._syncGrid('ship');
    }
  }

  /** 按当前比例应用地图高度；始终给表格保留最小可用区域。窄屏改为紧凑高度，可收起为 0。 */
  _applyMapRatio() {
    if (!this._body || !this._wrap || !this._splitter) return;
    syncMapToggleState(this);
    const bodyH = this._body.clientHeight;
    if (bodyH <= 0) return;
    if (isNarrowViewport()) {
      if (this._mapCollapsed) {
        this._wrap.style.height = '0px';
        this._wrap.style.flexBasis = '0px';
        this._splitter.setAttribute('aria-valuemin', '0');
        this._splitter.setAttribute('aria-valuemax', '0');
        this._splitter.setAttribute('aria-valuenow', '0');
        this._splitter.setAttribute('aria-valuetext', '地图已收起');
        return;
      }
      const h = Math.max(
        COMPACT_MAP_MIN_H,
        Math.min(COMPACT_MAP_MAX_H, Math.round(bodyH * COMPACT_MAP_RATIO)),
      );
      this._wrap.style.height = h + 'px';
      this._wrap.style.flexBasis = h + 'px';
      this._splitter.setAttribute('aria-valuemin', String(COMPACT_MAP_MIN_H));
      this._splitter.setAttribute('aria-valuemax', String(COMPACT_MAP_MAX_H));
      this._splitter.setAttribute('aria-valuenow', String(h));
      this._splitter.setAttribute('aria-valuetext', `地图 ${h}px，可收起或展开`);
      this._syncCanvas();
      return;
    }
    const available = Math.max(1, bodyH - BODY_CHROME_H);
    const maxH = Math.max(MIN_MAP_H, available - MIN_LIST_H);
    const h = Math.round(Math.max(MIN_MAP_H, Math.min(maxH, available * this._mapRatio)));
    this._wrap.style.height = h + 'px';
    this._wrap.style.flexBasis = h + 'px';
    this._splitter.setAttribute('aria-valuemin', String(MIN_MAP_H));
    this._splitter.setAttribute('aria-valuemax', String(maxH));
    this._splitter.setAttribute('aria-valuenow', String(h));
    this._splitter.setAttribute(
      'aria-valuetext',
      `地图 ${Math.round((h / available) * 100)}%，表格 ${Math.round(((available - h) / available) * 100)}%`,
    );
    this._syncCanvas();
  }

  /** 地图/表格分隔条：桌面指针拖动 + 方向键微调；窄屏改为收起/展开按钮。 */
  _wireSplitter() {
    const el = this._splitter;
    if (!el) return;
    const toggle =
      this._mapToggle ||
      (this._win && this._win.querySelector ? this._win.querySelector('.pcg-maptoggle') : null);
    if (toggle) {
      this._mapToggle = toggle;
      const stop = (e) => e.stopPropagation();
      toggle.addEventListener('pointerdown', stop);
      toggle.addEventListener('mousedown', stop);
      toggle.addEventListener('dblclick', stop);
      toggle.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isNarrowViewport()) return;
        this._mapCollapsed = !this._mapCollapsed;
        this._applyMapRatio();
        if (this._mapCollapsed && typeof this.toast === 'function') {
          this.toast('地图已收起 · 点上方展开');
        }
      });
    }
    const available = () => Math.max(1, this._body.clientHeight - BODY_CHROME_H);
    const finish = (e) => {
      if (!this._splitDrag || (e && e.pointerId !== this._splitDrag.pointerId)) return;
      this._splitDrag = null;
      el.classList.remove('dragging');
      if (e && el.hasPointerCapture && el.hasPointerCapture(e.pointerId))
        el.releasePointerCapture(e.pointerId);
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || isNarrowViewport()) return;
      e.preventDefault();
      e.stopPropagation();
      this._splitDrag = { pointerId: e.pointerId, startY: e.clientY, startRatio: this._mapRatio };
      el.classList.add('dragging');
      if (el.setPointerCapture) el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
      if (!this._splitDrag || e.pointerId !== this._splitDrag.pointerId) return;
      e.preventDefault();
      const delta = (e.clientY - this._splitDrag.startY) / available();
      this._mapRatio = this._splitDrag.startRatio + delta;
      this._applyMapRatio();
    });
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    el.addEventListener('dblclick', (e) => {
      if (isNarrowViewport()) return;
      e.preventDefault();
      this._mapRatio = DEFAULT_MAP_RATIO;
      this._applyMapRatio();
    });
    el.addEventListener('keydown', (e) => {
      if (isNarrowViewport()) return;
      let next = this._mapRatio;
      if (e.key === 'ArrowUp') next -= 0.02;
      else if (e.key === 'ArrowDown') next += 0.02;
      else if (e.key === 'PageUp') next -= 0.1;
      else if (e.key === 'PageDown') next += 0.1;
      else if (e.key === 'Home') next = MIN_MAP_H / available();
      else if (e.key === 'End') next = (available() - MIN_LIST_H) / available();
      else return;
      e.preventDefault();
      this._mapRatio = next;
      this._applyMapRatio();
    });
    syncMapToggleState(this);
  }

  /** 显示前同步画布尺寸（覆写基类钩子；基类 show 会在通知 onVisibleChange 之前调本钩子）。 */
  _afterShow() {
    this._applyMapRatio();
  }

  /**
   * 更新扫描状态条：状态胶囊 / 进度文字 / 新鲜度 / 进度条 / 动作按钮 / 空状态切换。
   * 所有节点访问都做空值保护，供只带最小 DOM 桩的单测直接调用。
   * @param {{done?:number,total?:number,running?:boolean,count?:number,updatedAt?:number,stopped?:boolean}} p
   * @param {string} [_note] 兼容旧调用，刻意不呈现
   */
  setProgress(p, _note) {
    const src = p || {};
    const prev = this._scanView || { done: 0, total: 0, running: false, count: 0, stopped: false };
    const total = Number(src.total) > 0 ? Number(src.total) : 0;
    const done = Math.max(0, Number(src.done) || 0);
    const running = !!src.running;
    const count = src.count != null ? Math.max(0, Number(src.count) || 0) : 0;
    const updatedAt = Math.max(0, Number(src.updatedAt) || 0);
    const stopped = !running && (!!src.stopped || (done > 0 && total > 0 && done < total));
    this._scanView = { done, total, running, count, updatedAt, stopped };
    if (running && this._clearing) this._disarmClear();
    if (this.view) this.view.setScanning(running);
    const hadData = prev.total > 0 && prev.done >= prev.total ? true : prev.count > 0;
    MapOverlay.prototype._applyToolbarView.call(this, Date.now());
    if (this._win && (hadData !== this._hasScanData() || !!prev.running !== running)) {
      this._paintTables();
    }
  }

  /** 按已缓存的扫描快照与当前时间刷新工具栏（时钟 tick / 状态更新 / 清空确认解除共用）。 */
  _applyToolbarView(now) {
    const s = this._scanView || {
      done: 0,
      total: 0,
      running: false,
      count: 0,
      updatedAt: 0,
      stopped: false,
    };
    const total = Number(s.total) || 0;
    const done = Number(s.done) || 0;
    const running = !!s.running;
    const count = Number(s.count) || 0;
    const updatedAt = Number(s.updatedAt) || 0;
    const t = Number(now) || Date.now();
    const stale =
      !running && total > 0 && done >= total && updatedAt > 0 && t - updatedAt > SCAN_STALE_MS;
    let mode;
    if (running) mode = 'scanning';
    else if (total > 0 && done >= total) mode = stale ? 'stale' : 'done';
    else if (done > 0 || s.stopped) mode = 'stopped';
    else mode = 'idle';
    if (this._win && this._win.dataset) {
      this._win.dataset.scan = mode === 'stale' ? 'done' : mode;
    }
    if (this._livePill) {
      const labels = {
        scanning: '扫描中',
        done: '已就绪',
        stale: '已过期',
        stopped: '已停止',
        idle: '未扫描',
      };
      const tone = {
        scanning: 'is-scanning',
        done: 'is-ready',
        stale: 'is-stale',
        stopped: 'is-stopped',
        idle: 'is-idle',
      };
      this._livePill.textContent = labels[mode];
      if (this._livePill.classList) this._livePill.className = 'pcg-live ' + tone[mode];
    }
    if (this._progText) {
      if (mode === 'scanning') this._progText.textContent = `进度 ${done}/${total}`;
      else if (mode === 'done' || mode === 'stale')
        this._progText.textContent = `已完成 ${total}/${total}`;
      else if (mode === 'stopped') this._progText.textContent = `进度 ${done}/${total}`;
      else this._progText.textContent = `0/${total}`;
    }
    if (this._progMeta) {
      if (this._progMeta.classList) {
        this._progMeta.className = 'pcg-progmeta' + (mode === 'stale' ? ' stale' : '');
      }
      if (mode === 'scanning') {
        this._progMeta.innerHTML = `已存 <b>${count}</b> 点`;
      } else if (mode === 'done') {
        this._progMeta.innerHTML = updatedAt
          ? `<b>${count}</b> 点 · ${esc(relTime(updatedAt, t))}`
          : `<b>${count}</b> 点`;
      } else if (mode === 'stale') {
        this._progMeta.innerHTML = `<b>${count}</b> 点 · ${esc(relTime(updatedAt, t))}（已过期）`;
      } else if (mode === 'stopped') {
        this._progMeta.innerHTML = updatedAt
          ? `<b>${count}</b> 点 · ${esc(relTime(updatedAt, t))}`
          : `<b>${count}</b> 点`;
      } else {
        this._progMeta.textContent = '暂无点位';
      }
    }
    if (this._fill) {
      const pct = total > 0 ? Math.max(0, Math.min(100, (done / total) * 100)) : 0;
      this._fill.style.width = pct.toFixed(1) + '%';
    }
    if (this._btnScan) {
      if (running) {
        this._btnScan.textContent = '扫描中…';
        this._btnScan.disabled = true;
      } else if (mode === 'idle') {
        this._btnScan.textContent = '开始扫描';
        this._btnScan.disabled = false;
      } else {
        this._btnScan.textContent = '重新扫描';
        this._btnScan.disabled = false;
      }
    }
    if (this._btnStop) this._btnStop.disabled = !running;
    if (this._btnClear) {
      this._btnClear.textContent = this._clearing ? '确认清空？' : '清空本区';
      if (this._btnClear.classList) this._btnClear.classList.toggle('warn', !!this._clearing);
      this._btnClear.disabled = !running && done === 0 && count === 0;
    }
  }

  /** 解除「清空本区」二次确认态（点击别处/开始扫描/超时/清空完成共用）。 */
  _disarmClear() {
    if (this._clearTimer) {
      clearTimeout(this._clearTimer);
      this._clearTimer = null;
    }
    if (!this._clearing) return;
    this._clearing = false;
    if (this._btnClear) {
      this._btnClear.textContent = '清空本区';
      if (this._btnClear.classList) this._btnClear.classList.remove('warn');
    }
  }

  /** 当前是否已有可用扫描数据（用于空状态与计数条显隐）。 */
  _hasScanData() {
    const s = this._scanView || {};
    const total = Number(s.total) || 0;
    const done = Number(s.done) || 0;
    const count = Number(s.count) || 0;
    if (total > 0 && done >= total) return true;
    return count > 0;
  }

  /** 玩家页搜索/等级/护盾是否任一处于筛选态（地图筛选徽标与空状态用）。 */
  _playerFilterActive() {
    const inp = this._win && this._win.querySelector('.pcg-lsearch');
    if (inp && String(inp.value || '').trim()) return true;
    return this._playerFilter !== 'all' || this._playerLevelMin != null;
  }

  /** 按扫描状态与页签生成空状态文案/动作（区分未扫描、扫描中、筛选无结果、无飞船）。 */
  _emptyHtml(tab) {
    const s = this._scanView || {};
    const data = this._hasScanData();
    if (!data) {
      if (s.running) {
        return (
          `<div class="pcg-empty"><span class="ico">${SEARCH_ICON}</span>` +
          `<b>正在扫描本区点位…</b><span class="sub">扫完后${tab === 'ship' ? '夺宝飞船' : '玩家城池'}会自动出现在这里</span></div>`
        );
      }
      return (
        `<div class="pcg-empty"><span class="ico">${EMPTY_MAP_ICON}</span>` +
        `<b>本区还没有扫描数据</b>` +
        `<span class="sub">点「开始扫描」采集当前区的${tab === 'ship' ? '夺宝飞船' : '玩家城池'}点位</span>` +
        `<button class="pcg-empty-act act-empty-scan" type="button">开始扫描</button></div>`
      );
    }
    if (tab === 'player' && this._playerFilterActive()) {
      return (
        `<div class="pcg-empty"><span class="ico">${EMPTY_SEARCH_ICON}</span>` +
        `<b>没有符合筛选的玩家</b>` +
        `<span class="sub">试试放宽等级或护盾条件，或清除搜索关键词</span>` +
        `<button class="pcg-empty-act act-empty-clear" type="button">清除筛选</button></div>`
      );
    }
    if (tab === 'ship') {
      return (
        `<div class="pcg-empty"><span class="ico">${EMPTY_MAP_ICON}</span>` +
        `<b>本区暂未发现外来夺宝飞船</b>` +
        `<span class="sub">有新飞船汇入时会提示，点「重新扫描」更新</span></div>`
      );
    }
    return `<div class="pcg-empty"><span class="ico">${EMPTY_MAP_ICON}</span><b>暂无数据</b></div>`;
  }

  /** 外部（业务层/读档）回填起扫块状态：同步地图虚线框与左上角徽标。 */
  setStartBlock(block) {
    this._startBlock = block ? { i: Number(block.i) || 0, j: Number(block.j) || 0 } : null;
    if (this.view && this.view.setStartBlock) this.view.setStartBlock(this._startBlock);
    this._updateMapChips();
  }

  /** 停止拾取模式并同步按钮/提示（清空/切区等场景业务层可调用）。 */
  cancelPickStart() {
    if (!this._pickStart) return;
    this._pickStart = false;
    this._syncPickStart();
    this._updateMapChips();
  }

  /** 清空点位后的界面复位：取消选中/定位环/展开名单与清空确认（保留筛选与起扫块）。 */
  clearPointState() {
    this._selectedKey = null;
    this._selectedPoint = null;
    this._expandedShips.clear();
    this._disarmClear();
    if (this.view && this.view.setSelectedPoint) this.view.setSelectedPoint(null);
    this.refreshRowSelection();
    if (this._win) this._paintTables();
    this._updateMapChips();
  }

  /** 底图就绪后交给 view */
  setTerrain(cv) {
    if (this.view) this.view.setTerrain(cv);
  }

  /**
   * 设置选中细分类并同步 chip/POP 勾选（不触发 onFilterChange，供业务层初始化/面板回填用）。
   * @param {string[]} subKeys 选中的细分类 key 数组
   */
  setSubs(subKeys) {
    if (!Array.isArray(subKeys)) return;
    this._subs = subKeys.slice();
    this._syncLegendChecks();
  }

  /**
   * 返回横屏/竖屏两套列宽比例，供业务层落盘。
   * @returns {{version:number,landscape:object,portrait:object}} 比例档
   */
  getColWidths() {
    return {
      version: COL_WIDTH_RATIO_VERSION,
      landscape: cloneColRatios(this._colRatios)[ORIENTATION_LANDSCAPE],
      portrait: cloneColRatios(this._colRatios)[ORIENTATION_PORTRAIT],
    };
  }

  /**
   * 恢复业务层读取的列宽比例；缺字段自动回落到内置横竖屏默认比例。
   * @param {{landscape?:object,portrait?:object}} ratios 存档比例
   * @returns {void}
   */
  setColWidths(ratios) {
    const next = createDefaultColRatios();
    for (const orientation of [ORIENTATION_LANDSCAPE, ORIENTATION_PORTRAIT]) {
      for (const tab of ['player', 'ship']) {
        const src = ratios && ratios[orientation] && ratios[orientation][tab];
        if (!src || !Object.keys(src).length) continue;
        next[orientation][tab] = normalizeColRatios(
          COLS[tab],
          src,
          DEFAULT_COL_RATIOS[tab][orientation],
        );
      }
    }
    this._colRatios = next;
    this._manualWidths = { player: {}, ship: {} };
    this._syncGrid('player');
    this._syncGrid('ship');
  }

  /** 依据 this._subs 同步 DOM：所有细分类勾选 + 大类 chip 的全选/半选态 */
  _syncLegendChecks() {
    if (!this._win) return;
    const inS = (k) => this._subs.indexOf(k) >= 0;
    this._win.querySelectorAll('input[data-sub]').forEach((cb) => {
      cb.checked = inS(cb.dataset.sub);
    });
    this._win.querySelectorAll('input[data-catcb]').forEach((cb) => {
      const cat = FILTER_TREE.find((c) => c.key === cb.dataset.catcb);
      if (!cat) return;
      const nOn = cat.subs.filter((s) => inS(s.key)).length;
      cb.checked = nOn === cat.subs.length;
      cb.indeterminate = nOn > 0 && nOn < cat.subs.length;
    });
    const other = this._win.querySelector('input[data-g="other"]');
    if (other) other.checked = !!this._showOther;
  }

  /** 区号徽标（当前视角桶）：k=0/空时隐藏 */
  setServerBadge(k) {
    if (!this._srvBadge) return;
    if (!k) {
      this._srvBadge.hidden = true;
      return;
    }
    this._srvBadge.hidden = false;
    this._srvBadge.textContent = k + '区';
  }

  /** toast 已上收基类 OverlayShell（this._toast 于 mount 里赋值，时长口径一致）。 */

  /** @returns {boolean} 列表是否展开（坐标列表已常驻，恒 true） */
  isListOpen() {
    return this._listOpen;
  }

  /**
   * 业务层统一入口：A 玩家行 + B 飞船行。搜索/筛选/排序均在本地完成。
   * @param {Array<object>} players
   * @param {Array<object>} ships
   * @param {{playerTotal?:number,shipTotal?:number,selfSid?:number}} [meta]
   */
  renderTables(players, ships, meta) {
    this._players = Array.isArray(players) ? players : [];
    this._ships = Array.isArray(ships) ? ships : [];
    this._listTotal = (meta && meta.playerTotal) || this._players.length;
    this._shipTotal = (meta && meta.shipTotal) || this._ships.length;
    this._paintTables();
    return { players: this._visibleRows.player, ships: this._visibleRows.ship };
  }

  /** 兼容旧调用点；新业务只走 renderTables。 */
  renderList(items, total) {
    this.renderTables(items || [], [], { playerTotal: total || 0, shipTotal: 0 });
  }

  /**
   * 拖拽/键盘调宽时读取当前生效宽度：即时手动宽度优先，其次实际模板，再次内容自然宽。
   * @param {string} tab
   * @param {string} key
   * @returns {number}
   */
  _resizableWidth(tab, key) {
    const manual = this._manualWidths[tab][key];
    if (manual != null) return manual;
    const effective = this._effectiveWidths[tab] && this._effectiveWidths[tab][key];
    if (effective != null) return effective;
    if (key === 'name') return this._widths[tab][key];
    const natural = this._naturalWidths[tab] && this._naturalWidths[tab][key];
    return natural != null ? natural : DEFAULT_WIDTHS[tab][key] || 64;
  }

  /**
   * 视口方向变化时切换对应比例档，并清掉上一方向的即时拖宽。
   * @returns {boolean} 是否发生切换
   */
  _syncOrientation() {
    const next = viewportOrientation();
    if (this._orientation === next) return false;
    this._orientation = next;
    this._manualWidths = { player: {}, ship: {} };
    return true;
  }

  /**
   * 当前表格可用宽度：与模板写入口径一致，预留 2px 边框。
   * 可见时按真实宽度收口（竖屏手机可用宽常低于 320px，若保留大下限，
   * 固定 px 列宽模板会超出容器被 .pcg-list 裁掉，右列溢出）；隐藏/未布局（宽度 0）时用设计宽兜底。
   * @param {string} tab
   * @param {HTMLElement} [table]
   * @returns {number}
   */
  _availableTableWidth(tab, table) {
    const node =
      table || (this._win && this._win.querySelector('.pcg-table[data-table="' + tab + '"]'));
    const width = (node && node.clientWidth) || 0;
    return width > 0 ? Math.max(80, width - 2) : 718;
  }

  /**
   * 把当前视口方向的比例档折算成共享像素模板。
   * @param {string} tab
   * @param {number} available
   * @returns {?Object<string,number>} 无比例档或比例非法时返回 null，交给自然宽度兜底
   */
  _ratioWidths(tab, available) {
    const ratios =
      this._colRatios &&
      this._colRatios[this._orientation || viewportOrientation()] &&
      this._colRatios[this._orientation || viewportOrientation()][tab];
    if (!ratios) return null;
    const cols = COLS[tab];
    for (const c of cols) {
      const value = Number(ratios[c.key]);
      if (!(value > 0)) return null;
    }
    const out = {};
    let used = 0;
    cols.forEach((c, idx) => {
      const width =
        idx === cols.length - 1
          ? Math.max(1, available - used)
          : Math.max(1, Math.floor(available * Number(ratios[c.key])));
      out[c.key] = width;
      used += width;
    });
    return out;
  }

  /**
   * 按表头和可见内容估算非首列自然宽度。列表只抽前 80 行，避免扫描刷新时测量成本失控。
   * @param {string} tab
   * @param {object[]} rows
   * @returns {Object<string,number>}
   */
  _naturalColumnWidths(tab, rows) {
    const now = Date.now();
    const sample = (rows || []).slice(0, 80);
    const widths = {};
    for (const c of COLS[tab]) {
      if (c.key === 'name') continue;
      let max = measureTextPx(c.label) + 40;
      if (c.sortable !== false) max += 14;
      if (c.key === 'locate') max = Math.max(max, 74);
      if (c.key === 'coord') max = Math.max(max, 104);
      for (const it of sample) {
        let extra = 40;
        if ((tab === 'player' && c.key === 'shieldEnd') || (tab === 'ship' && c.key === 'round')) {
          extra += 14;
        }
        if (c.key === 'coord') extra += 20;
        const text = autoColumnSample(tab, c, it, now);
        max = Math.max(max, measureTextPx(text) + extra);
      }
      const min = c.key === 'locate' ? 58 : tab === 'player' ? 52 : 66;
      const cap = c.key === 'coord' ? 180 : 190;
      widths[c.key] = Math.round(Math.min(cap, Math.max(min, max)));
    }
    return widths;
  }

  /**
   * 将当前实际像素模板转成当前横竖屏的比例档；手动拖列后用它落盘。
   * @param {string} tab
   * @returns {void}
   */
  _captureColRatios(tab) {
    if (!this._effectiveWidths || !this._effectiveWidths[tab]) return;
    const available = this._availableTableWidth(tab);
    const ratios = {};
    for (const c of COLS[tab])
      ratios[c.key] = Number(this._effectiveWidths[tab][c.key]) / available;
    if (!this._colRatios) this._colRatios = createDefaultColRatios();
    if (!this._orientation) this._orientation = viewportOrientation();
    this._colRatios[this._orientation][tab] = normalizeColRatios(
      COLS[tab],
      ratios,
      DEFAULT_COL_RATIOS[tab][this._orientation],
    );
    this._manualWidths[tab] = {};
  }

  /**
   * 应用一次手动列宽：先按即时像素重排，再转成当前横竖屏比例档。
   * @param {string} tab
   * @param {string} key
   * @param {number} value
   * @returns {void}
   */
  _applyColumnWidth(tab, key, value) {
    const min = tab === 'ship' && key === 'name' ? 150 : 56;
    const width = Math.max(min, Math.min(420, value));
    if (!this._manualWidths) this._manualWidths = { player: {}, ship: {} };
    if (!this._widths) this._widths = { player: {}, ship: {} };
    this._widths[tab][key] = width;
    this._manualWidths[tab][key] = width;
    this._syncGrid(tab);
    this._captureColRatios(tab);
    this._syncGrid(tab);
  }

  _syncGrid(tab, rows) {
    const table = this._win && this._win.querySelector('.pcg-table[data-table="' + tab + '"]');
    if (!table) return;
    this._syncOrientation();
    if (!this._naturalWidths) this._naturalWidths = { player: null, ship: null };
    if (!this._manualWidths) this._manualWidths = { player: {}, ship: {} };
    if (!this._effectiveWidths) this._effectiveWidths = { player: {}, ship: {} };
    if (rows) this._naturalWidths[tab] = this._naturalColumnWidths(tab, rows);
    else if (!this._naturalWidths[tab]) {
      this._naturalWidths[tab] = this._naturalColumnWidths(tab, this._visibleRows[tab] || []);
    }
    const cols = COLS[tab];
    const available = this._availableTableWidth(tab, table);
    const manual = this._manualWidths[tab];
    const hasManual = Object.keys(manual).length > 0;
    const ratioWidths = hasManual ? null : this._ratioWidths(tab, available);
    const natural = this._naturalWidths[tab] || {};
    const fixed = cols
      .filter((c) => c.key !== 'name')
      .map((c) => {
        let value;
        if (manual[c.key] != null) value = manual[c.key];
        else if (ratioWidths) value = ratioWidths[c.key];
        else value = natural[c.key];
        return {
          key: c.key,
          width: Math.round(value != null ? value : DEFAULT_WIDTHS[tab][c.key] || 64),
        };
      });
    let nameWidth;
    if (ratioWidths) {
      nameWidth = Math.round(ratioWidths.name);
    } else {
      const nameMin = Math.max(
        120,
        Math.round(manual.name || (ratioWidths && ratioWidths.name) || 160),
      );
      const compactMax = Math.max(0, available - nameMin);
      const sum = () => fixed.reduce((acc, c) => acc + c.width, 0);
      if (sum() > compactMax) {
        const ratio = compactMax / sum();
        let used = 0;
        fixed.forEach((c, idx) => {
          if (idx === fixed.length - 1) {
            c.width = Math.max(1, compactMax - used);
          } else {
            c.width = Math.max(1, Math.floor(c.width * ratio));
          }
          used += c.width;
        });
      }
      nameWidth = Math.max(nameMin, available - sum());
    }
    const effective = { name: nameWidth };
    for (const c of fixed) effective[c.key] = c.width;
    this._effectiveWidths[tab] = effective;
    const template = [nameWidth + 'px', ...fixed.map((c) => c.width + 'px')].join(' ');
    this._gridTemplates[tab] = template;
    if (table.style.gridTemplateColumns !== template) table.style.gridTemplateColumns = template;
    table.querySelectorAll('.pcg-tr').forEach((row) => {
      if (row.style.gridTemplateColumns !== template) row.style.gridTemplateColumns = template;
    });
  }

  _filteredPlayers() {
    const inp = this._win.querySelector('.pcg-lsearch');
    const q = String((inp && inp.value) || '')
      .trim()
      .toLowerCase();
    const now = Date.now();
    return this._players.filter((p) => {
      if (
        q &&
        String(p.name || '')
          .toLowerCase()
          .indexOf(q) < 0
      )
        return false;
      if (this._playerFilter === 'has' && !(p.shieldEnd > now)) return false;
      if (this._playerFilter === 'none' && p.shieldEnd > now) return false;
      // 等级组与护盾组独立生效（与关系）：等级未知视为不命中
      if (this._playerLevelMin != null && !(Number(p.level) >= this._playerLevelMin)) return false;
      return true;
    });
  }

  _filteredShips() {
    return this._ships.slice();
  }

  /** 单列比较：坐标按 gx/gy，文本按中文数字序，数值直减；null 降级为 0/空串 */
  _compareBy(a, b, key, dir) {
    if (key === 'coord') return (a.gx - b.gx || a.gy - b.gy) * dir;
    if (key === 'round') {
      const ea = estimateShipRounds({
        entryTsList: a.entryTsList,
        t0: a.departAt,
        arriveTs: a.arriveTs,
      });
      const eb = estimateShipRounds({
        entryTsList: b.entryTsList,
        t0: b.departAt,
        arriveTs: b.arriveTs,
      });
      return (((ea[0] && ea[0].r) || 0) - ((eb[0] && eb[0].r) || 0)) * dir;
    }
    const numeric = key === 'shieldEnd' || key === 'level';
    let av = a[key],
      bv = b[key];
    if (av == null) av = numeric ? 0 : '';
    if (bv == null) bv = numeric ? 0 : '';
    if (typeof av === 'string' || typeof bv === 'string')
      return String(av).localeCompare(String(bv), 'zh-CN', { numeric: true }) * dir;
    return (Number(av) - Number(bv)) * dir;
  }

  /** 默认方向：文本/坐标升序，数值（等级/战力/兵力/护盾）降序 */
  _defaultDir(key) {
    return key === 'name' || key === 'id' || key === 'alliance' || key === 'coord' ? 1 : -1;
  }

  /** 组合排序：按键序列依次比较，首键相同再比下一键 */
  _sortRows(rows, tab) {
    const keys = this._sort[tab].keys;
    return rows.slice().sort((a, b) => {
      for (const st of keys) {
        const r = this._compareBy(a, b, st.key, st.dir);
        if (r) return r;
      }
      return 0;
    });
  }

  _paintTables() {
    if (!this._win) return;
    const players = this._sortRows(this._filteredPlayers(), 'player');
    const ships = this._sortRows(this._filteredShips(), 'ship');
    this._paintTable('player', players, this._listTotal);
    this._paintTable('ship', ships, this._shipTotal || 0);
    this._renderMapPoints(players, ships);
    this._updateMapChips();
    this._fillSortControls('player');
    this._fillSortControls('ship');
    this._syncFilterToggle();
  }

  /** 仅同步可见行的选中态（选中/取消/定位点击时就地切换，不重建行）。 */
  refreshRowSelection() {
    if (!this._win) return;
    this._win.querySelectorAll('.pcg-trow[data-id]').forEach((el) => {
      const id = el.dataset.id;
      const kind = el.classList.contains('pcg-shiprow') ? 's' : 'p';
      el.classList.toggle('on', this._selectedKey === kind + ':' + id);
    });
  }

  /** 移动端排序下拉/方向按钮选项（每页只填充一次，排序/切页后就地同步）。 */
  _fillSortControls(tab) {
    const sel = this._mbarSort && this._mbarSort[tab];
    if (!sel) return;
    const defs = this._sortDefs(tab);
    if (!sel.options.length) {
      sel.innerHTML = defs
        .map((d) => `<option value="${esc(d.key)}">${esc(d.label)}</option>`)
        .join('');
    }
    const st = this._sort[tab];
    const first = (st && st.keys && st.keys[0]) || { key: '', dir: 1 };
    if (first.key) sel.value = first.key;
    const dirBtn = this._mbarDir && this._mbarDir[tab];
    if (dirBtn) {
      const asc = first.dir > 0;
      dirBtn.textContent = asc ? '↑' : '↓';
      const tip = asc ? '当前升序，点击切为降序' : '当前降序，点击切为升序';
      dirBtn.title = tip;
      dirBtn.setAttribute('aria-label', tip);
    }
  }

  /** 移动端排序字段定义（与宽屏表头列一致，玩家昵称用简称「昵称」）。 */
  _sortDefs(tab) {
    if (tab === 'player') {
      return [
        { key: 'name', label: '昵称' },
        { key: 'level', label: '等级' },
        { key: 'basePower', label: '战力' },
        { key: 'baseTroops', label: '兵力' },
        { key: 'shieldEnd', label: '护盾' },
      ];
    }
    return SHIP_COLS.map((c) => ({ key: c.key, label: c.label }));
  }

  /** 移动端排序：单键排序（替换组合排序键）并重绘。 */
  _applyMobileSort(tab, key, dir) {
    if (!this._sort[tab] || !key) return;
    this._sort[tab].keys = [{ key, dir: dir > 0 ? 1 : -1 }];
    this._paintTables();
  }

  /** 清除玩家页全部筛选/搜索（地图筛选徽标与筛选无结果空状态按钮共用）。 */
  _clearPlayerFilters() {
    if (!this._win) return;
    this._playerFilter = 'all';
    this._playerLevelMin = null;
    const inp = this._win.querySelector('.pcg-lsearch');
    if (inp) inp.value = '';
    const lv = this._win.querySelector('.pcg-lvmin');
    if (lv) lv.value = '';
    this._win.querySelectorAll('[data-pfilter]').forEach((b) => {
      const on = b.dataset.pfilter === 'all';
      b.classList.toggle('on', on);
      b.setAttribute(ARIA_PRESSED, String(on));
    });
    this._paintTables();
  }

  /** 同步筛选收纳按钮的启用数量徽标与无障碍文案。 */
  _syncFilterToggle() {
    const btn =
      this._filterBtn ||
      (this._win && this._win.querySelector ? this._win.querySelector('.pcg-mfilterbtn') : null);
    if (!btn) return;
    let n = 0;
    if (this._playerFilter !== 'all') n++;
    if (this._playerLevelMin != null) n++;
    if (btn.classList) btn.classList.toggle('has-active', n > 0);
    const badge = btn.querySelector ? btn.querySelector('.pcg-fcount') : null;
    if (badge) badge.textContent = n > 0 ? String(n) : '';
    if (btn.setAttribute) {
      btn.setAttribute('aria-label', n > 0 ? `筛选，已启用 ${n} 项` : '筛选');
    }
  }

  /** 地图左上角徽标：起扫块 / 筛选结果提示 / 拾取提示。 */
  _updateMapChips() {
    if (!this._win) return;
    if (this._chipStart) {
      this._chipStart.hidden = !this._startBlock;
      if (this._startBlock && this._chipStartText) {
        this._chipStartText.textContent = `${this._startBlock.i},${this._startBlock.j}`;
      }
    }
    if (this._chipPickHint) this._chipPickHint.hidden = !this._pickStart;
    if (this._chipFilter) {
      const show = this._tab === 'player' && this._playerFilterActive();
      this._chipFilter.hidden = !show;
      if (show && this._chipFilterCount) {
        this._chipFilterCount.textContent = String(this._filteredPlayers().length);
      }
    }
  }

  /**
   * 当前页服务的点类型：找玩家只看玩家城池、找夺宝飞船只看夺宝飞船。
   * @param {string} tab
   * @returns {number[]}
   */
  _pointTypesOf(tab) {
    return tab === 'ship' ? [TREASURE_SHIP_POINT_TYPE] : [CITY_POINT_TYPE];
  }

  /**
   * 地图实体作用域：点类型由 MapView.setPointTypes 按当前页收口（找玩家=城池、找飞船=飞船）；
   * 列表未搜索/筛选时放开为 null（画布展示该类型全部已扫点位），
   * 用户主动搜索或启用列表筛选时再收窄为当前页命中行，保持列表与地图联动。
   */
  _renderMapPoints(players, ships) {
    if (!this.view) return;
    if (!this._listScopeOn()) {
      this.view.setAllowedPoints(null);
      return;
    }
    const rows = this._tab === 'ship' ? ships : players;
    this.view.setAllowedPoints(rows.slice(0, this._tab === 'ship' ? 300 : 500));
  }

  /** 列表是否处于用户主动搜索/筛选态（只有此时画布才跟随列表收窄）。 */
  _listScopeOn() {
    const inp = this._win && this._win.querySelector('.pcg-lsearch');
    if (inp && String(inp.value || '').trim()) return true;
    if (this._tab === 'ship') return false;
    return this._playerFilter !== 'all' || this._playerLevelMin != null;
  }

  _paintTable(tab, rows, total) {
    const table = this._win.querySelector('.pcg-table[data-table="' + tab + '"]');
    const pane = this._win.querySelector('.pcg-pane[data-pane="' + tab + '"], #pcg-pane-' + tab);
    const cnt = pane && pane.querySelector('.pcg-lcount');
    if (!table || !cnt) return;
    const sortKeys = this._sort[tab].keys;
    const isPlayer = tab === 'player';
    cnt.textContent = isPlayer
      ? `玩家 ${rows.length} / 共 ${total}`
      : `外来飞船 ${rows.length} / 共 ${total} · 仅显示本区的外来 133 飞船`;
    const tabCount = this._win.querySelector('[data-tabcount="' + tab + '"]');
    if (tabCount) tabCount.textContent = String(rows.length);
    this._filterCounts[tab] = rows.length;
    const mbar = this._mobilebar && this._mobilebar[tab];
    if (mbar) mbar.hidden = !this._hasScanData() || !rows.length;
    const cntEl = this._mbarCount && this._mbarCount[tab];
    if (cntEl) {
      cntEl.textContent = isPlayer
        ? this._playerFilterActive()
          ? `显示 ${rows.length} / 共 ${total} 人`
          : `共 ${total} 人`
        : `共 ${total} 艘`;
    }
    const limit = isPlayer ? 500 : 300;
    const visible = rows.slice(0, limit);
    this._visibleRows[tab] = visible;
    // 隐藏页只更新计数与可见切片，不生成/替换 DOM；切到该页时再铺行。
    if (tab !== this._tab) return;
    if (!visible.length) {
      const oldCache = this._rowCache[tab];
      if (oldCache) {
        for (const [, entry] of oldCache) entry.el.remove();
        oldCache.clear();
      }
      table.innerHTML = this._emptyHtml(tab);
      this._headSig[tab] = '';
      this._naturalWidths[tab] = null;
      this._paintIdx = [];
      return;
    }
    const cols = COLS[tab];
    const head =
      `<div class="pcg-tr pcg-thead">` +
      cols
        .map((c) => {
          const idx = sortKeys.findIndex((k) => k.key === c.key);
          const active = idx >= 0;
          const dir = active ? sortKeys[idx].dir : 0;
          const aria = active && idx === 0 ? (dir > 0 ? 'ascending' : 'descending') : 'none';
          const control =
            c.sortable === false
              ? `<span class="pcg-th-static">${esc(c.label)}</span>`
              : `<button class="pcg-sort" type="button" data-sort="${c.key}" aria-sort="${aria}" title="点击按${c.label}排序 · Shift+点击追加组合排序">` +
                `<span>${c.label}</span>` +
                `<span class="arrow${active ? ' on' : ''}" aria-hidden="true">${active ? (sortKeys.length > 1 ? idx + 1 : '') + (dir > 0 ? '▲' : '▼') : '⇅'}</span></button>`;
          return (
            `<div class="pcg-th${c.align === 'right' ? ' right' : ''}">` +
            control +
            `<span class="pcg-resizer" role="separator" tabindex="0" aria-orientation="vertical" aria-label="调整${c.label}列宽" data-resize="${c.key}"></span></div>`
          );
        })
        .join('') +
      `</div>`;
    const headSig = sortKeys.map((k) => k.key + k.dir).join(',');
    let headEl = table.querySelector('.pcg-thead');
    if (!headEl || this._headSig[tab] !== headSig) {
      const fresh = document.createElement('template');
      fresh.innerHTML = head;
      const nextHead = fresh.content.firstElementChild;
      if (headEl) headEl.replaceWith(nextHead);
      else table.prepend(nextHead);
      headEl = nextHead;
      this._headSig[tab] = headSig;
      // 表头重建后旧行缓存仍可复用，但必须先摘掉旧表头对应的排序状态。
    }
    const cache = this._rowCache[tab];
    const keep = new Set();
    let cursor = headEl.nextElementSibling;
    for (let i = 0; i < visible.length; i++) {
      const it = visible[i];
      const key = isPlayer
        ? 'p:' + String(it.id || '') + ':' + it.cx + ':' + it.cy
        : 's:' + it.id + ':' + it.cx + ':' + it.cy;
      keep.add(key);
      const html = this._renderRow(it, i, isPlayer);
      let entry = cache.get(key);
      if (!entry) {
        const fresh = document.createElement('template');
        fresh.innerHTML = html;
        entry = { el: fresh.content.firstElementChild, html, row: it };
        cache.set(key, entry);
      } else {
        entry.row = it;
        if (entry.html !== html) {
          const fresh = document.createElement('template');
          fresh.innerHTML = html;
          const nextEl = fresh.content.firstElementChild;
          if (cursor === entry.el) cursor = nextEl;
          entry.el.replaceWith(nextEl);
          entry.el = nextEl;
          entry.html = html;
        }
      }
      entry.el.dataset.rowKey = key;
      entry.el.dataset.row = String(i);
      entry.el.querySelectorAll('[data-coord]').forEach((el) => {
        el.dataset.coord = String(i);
      });
      if (entry.el !== cursor) table.insertBefore(entry.el, cursor);
      cursor = entry.el.nextElementSibling;
    }
    for (const [key, entry] of cache) {
      if (!keep.has(key)) {
        entry.el.remove();
        cache.delete(key);
      }
    }
    // 清掉上一版截断提示及任何不在稳定键集合内的遗留节点。
    for (let el = headEl.nextElementSibling; el;) {
      const next = el.nextElementSibling;
      if (!el.dataset.rowKey || !keep.has(el.dataset.rowKey)) el.remove();
      el = next;
    }
    if (rows.length > limit) {
      const more = document.createElement('template');
      more.innerHTML = `<div class="pcg-tr"><div class="pcg-lempty" style="grid-column:1/-1">仅显示前 ${limit} 条，请缩小筛选范围</div></div>`;
      table.append(more.content.firstElementChild);
    }
    this._syncGrid(tab, visible);
    if (tab === this._tab) this._paintIdx = visible;
  }

  _renderRow(it, index, isPlayer) {
    if (!isPlayer) return this._renderShipRow(it, index);
    const cells = PLAYER_COLS.map((c) => {
      let text = '';
      let cls = c.align === 'right' ? ' right' : '';
      if (c.key === 'name') {
        text =
          `<span class="pcg-namecell">` +
          `<span class="pcg-namewrap pcg-player-namewrap"><span class="pcg-name" title="${esc(it.name || '')}">${esc(it.name || '未知玩家')}</span></span></span>`;
      } else if (c.key === 'level') {
        text = it.level == null || it.level === '' ? '-' : esc(it.level);
        cls += ' pcg-level-numcell';
      } else if (c.key === 'id') {
        text = esc(it.id || '-');
        cls += ' pcg-uid';
      } else if (c.key === 'alliance') text = esc(it.alliance || '无联盟');
      else if (c.key === 'basePower')
        text = it.basePower == null ? '-' : esc(fmtLargeNum(it.basePower));
      else if (c.key === 'baseTroops')
        text = it.baseTroops == null ? '-' : esc(formatTroops(it.baseTroops));
      else if (c.key === 'shieldEnd') {
        const active = Number(it.shieldEnd) > Date.now();
        text = `<span class="pcg-badge ${active ? 'warning' : 'success'}" data-shield="${Number(it.shieldEnd) || 0}">${esc(shieldBadgeText(it.shieldEnd, Date.now()))}</span>`;
      } else if (c.key === 'locate') {
        const coord = coordText(it);
        text =
          `<button class="pcg-locate" type="button" data-coord="${index}" data-id="${esc(it.id || '')}" title="直达 ${esc(coord)}"` +
          ` aria-label="定位 ${esc(coord)}">` +
          `<span class="pcg-loc-ico" aria-hidden="true">${COORD_LOCATE_ICON}</span>` +
          `<span class="pcg-loc-label">定位</span>` +
          `<span class="pcg-loc-coord">${esc(coord)}</span>` +
          `<span class="pcg-loc-arr" aria-hidden="true">${ARROW_RIGHT_ICON}</span></button>`;
      } else if (c.key === 'coord')
        text = `<button class="pcg-coord" type="button" data-coord="${index}" title="点击定位">${COORD_ICON}${esc(coordText(it))}</button>`;
      return `<div class="pcg-td${cls}">${text}</div>`;
    }).join('');
    const rowId = String(it.id || '');
    const on = this._selectedKey === 'p:' + rowId ? ' on' : '';
    return `<div class="pcg-tr pcg-trow${on}" data-row="${index}" data-id="${esc(rowId)}">${cells}</div>`;
  }

  /**
   * 夺宝飞船行：摘要信息 + 全宽成员入口 + 纵向成员名单（窄屏由 CSS 重排为卡片摘要）。
   * @param {object} it 飞船行数据
   * @param {number} index 可见行下标（定位按钮反查用）
   * @returns {string}
   */
  _renderShipRow(it, index) {
    const deployments = Array.isArray(it.deployments) ? it.deployments : [];
    const expanded = this._expandedShips.has(String(it.id));
    const listId = 'pcg-ship-members-' + esc(it.id);
    const maxMembers = esc(it.maxMembers || 5);
    const total = Number(it.troopsTotal) || 0;
    const troopsHtml = total > 0 ? esc(formatTroops(total)) : `<span class="pcg-uid">—</span>`;
    const membersHtml =
      it.membersKnown === false
        ? `<span class="pcg-uid" title="正在获取飞船人数">— / ${maxMembers}</span>`
        : esc(it.members) + ' / ' + maxMembers;
    const countText = (it.membersKnown === false ? '—' : esc(it.members)) + ' / ' + maxMembers;
    const ests = estimateShipRounds(
      { entryTsList: it.entryTsList, t0: it.departAt, arriveTs: it.arriveTs },
      Date.now(),
    );
    const roundEst = ests.length && ests[0].src === 'snow';
    const memberRows = deployments.length
      ? deployments
          .map((p, i) => {
            const label = esc(p.name || p.id || '未知');
            const power = p.troops
              ? `<span class="pcg-member-power"><span class="lab">兵力</span><b>${esc(formatTroops(p.troops))}</b></span>`
              : '';
            return (
              `<li class="pcg-member">` +
              `<span class="pcg-member-idx" aria-hidden="true">${i + 1}</span>` +
              `<span class="pcg-member-name">${label}</span>` +
              power +
              `</li>`
            );
          })
          .join('')
      : `<li class="pcg-member pcg-member-empty">暂无成员信息</li>`;
    const rowId = String(it.id);
    const on = this._selectedKey === 's:' + rowId ? ' on' : '';
    return (
      `<div class="pcg-tr pcg-trow pcg-shiprow${on}" data-row="${index}" data-id="${esc(rowId)}" data-expanded="${expanded}">` +
      `<div class="pcg-td pcg-col-name name">` +
      `<span class="pcg-ship-icon" aria-hidden="true">◇</span>` +
      `<span class="pcg-namewrap"><span class="pcg-name" title="${esc(it.name || '')}">${esc(it.name || '未知飞船')}</span></span>` +
      `</div>` +
      `<div class="pcg-col-metrics">` +
      `<span class="pcg-metric pcg-m-troops"><span class="pcg-mlabel">队伍总兵力</span><span class="pcg-mval">${troopsHtml}</span></span>` +
      `<span class="pcg-metric pcg-m-members"><span class="pcg-mlabel">人数</span><span class="pcg-mval">${membersHtml}</span></span>` +
      `<span class="pcg-metric pcg-m-round"><span class="pcg-mlabel">轮次</span>` +
      `<span class="pcg-mval pcg-round${roundEst ? ' est' : ''}"` +
      ` data-shipround data-entry="${(it.entryTsList || []).join(',')}" data-t0="${Number(it.departAt) || 0}" data-arrive="${Number(it.arriveTs) || 0}"` +
      ` title="${esc(roundCellTip(ests))}">${esc(roundCellText(ests))}</span></span>` +
      `</div>` +
      `<div class="pcg-td right pcg-col-coord">` +
      `<button class="pcg-coord" type="button" data-coord="${index}" title="点击定位">${COORD_ICON}${esc(coordText(it))}</button>` +
      `</div>` +
      `<button class="pcg-shiptoggle" type="button" data-shipexp="${esc(it.id)}" aria-expanded="${expanded}" aria-controls="${listId}" title="${expanded ? '收起成员名单' : '展开成员名单'}">` +
      `<span class="pcg-open-ico" aria-hidden="true">${PEOPLE_ICON}</span>` +
      `<span class="pcg-shiptoggle-label">成员名单</span>` +
      `<span class="pcg-count">${countText}</span>` +
      `<span class="pcg-shiptoggle-sp"></span>` +
      `<span class="pcg-cta"><span data-toggle-text>${expanded ? '收起' : '展开'}</span>` +
      `<span class="pcg-chev" aria-hidden="true">${CHEV_ICON}</span></span>` +
      `</button>` +
      `<ul class="pcg-members" id="${listId}"${expanded ? '' : ' hidden'} aria-label="成员名单">${memberRows}</ul>` +
      `</div>`
    );
  }

  _tickClocks() {
    const now = Date.now();
    if (this._win) this._applyToolbarView(now);
    const pane = this._win.querySelector('#pcg-pane-' + this._tab);
    if (!pane) return;
    pane.querySelectorAll('[data-shipround]').forEach((el) => {
      const ests = estimateShipRounds(
        {
          entryTsList: String(el.dataset.entry || '')
            .split(',')
            .filter(Boolean)
            .map(Number),
          t0: Number(el.dataset.t0) || 0,
          arriveTs: Number(el.dataset.arrive) || 0,
        },
        now,
      );
      el.textContent = roundCellText(ests);
    });
    pane.querySelectorAll('[data-shield]').forEach((el) => {
      const end = Number(el.dataset.shield);
      const active = end > now;
      el.textContent = shieldBadgeText(end, now);
      el.classList.toggle('warning', active);
      el.classList.toggle('success', !active);
    });
    // 文案已就地更新；只在护盾到期导致筛选成员变化时重建，不再每秒重绘整表。
    if (this._tab === 'player' && (this._playerFilter === 'has' || this._playerFilter === 'none')) {
      const count = this._filteredPlayers().length;
      if (count !== this._filterCounts.player) this._paintTables();
    }
  }

  /** setGeom（读档）应用后同步画布（基类钩子）；getGeom 已上收基类 OverlayShell。 */
  _afterGeom() {
    this._applyMapRatio();
  }

  /**
   * 恢复几何（读档）：基类钳制只保证 60×40 可见，桌面存档（1200×1000）拿到竖屏上会停在「只露一角」的位置；
   * 这里先把外接矩形收进视口（宽/高按视口收紧，x/y 保证整窗可见）再交基类——拖拽仍保留旧的部分出屏语义。
   * @param {{x?:number,y?:number,w?:number,h?:number}} g 读档几何
   * @returns {void}
   */
  setGeom(g) {
    if (!g) return;
    // 先按当前视口刷新基类下限，避免旋转后 resize 防抖未到时就读档，基类拿旧下限又撑出屏幕
    this._syncMinSize();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const min = minSizeOfViewport();
    const w = Math.max(min.w, Math.min(g.w != null ? g.w : this._geom.w, vw - VIEWPORT_GAP));
    const h = Math.max(min.h, Math.min(g.h != null ? g.h : this._geom.h, vh - VIEWPORT_GAP));
    const x = g.x != null ? g.x : this._geom.x;
    const y = g.y != null ? g.y : this._geom.y;
    super.setGeom({
      x: Math.max(0, Math.min(x, vw - w)),
      y: Math.max(0, Math.min(y, vh - h)),
      w,
      h,
    });
  }

  /**
   * 视口变化后重算尺寸下限（覆写基类钩子）：竖屏手机/分屏视口小于 820×680 设计下限时，
   * 下限收敛到「视口 − 16px」；否则旋转/分屏后基类仍按旧下限钳制，面板会再次顶出屏幕。
   * @returns {void}
   */
  _syncMinSize() {
    const min = minSizeOfViewport();
    this._minW = min.w;
    this._minH = min.h;
  }

  /** 释放本浮窗私货：搜索防抖定时器、MapView、ResizeObserver（公共定时器/监听/host 由基类 unmount 收尾）。 */
  _teardownExtras() {
    if (this._listTimer) {
      clearTimeout(this._listTimer);
      this._listTimer = null;
    }
    if (this._clockTimer) {
      clearInterval(this._clockTimer);
      this._clockTimer = null;
    }
    if (this._clearTimer) {
      clearTimeout(this._clearTimer);
      this._clearTimer = null;
    }
    this._clearing = false;
    if (this.view) {
      this.view.destroy();
      this.view = null;
    }
    if (this._ro) {
      this._ro.disconnect();
      this._ro = null;
    }
  }

  // ─────────────────────── 内部接线 ───────────────────────

  // _applyGeom / _wireBlockGameEvents / _wireHead 已上收基类 OverlayShell（closeSel/barSel 经构造注入）。

  /** 工具栏：开始/重新扫描、停止、清空本区（两步确认）。地图缩放与起扫点在 _wireMapControls。 */
  _wireToolbar() {
    const actions = this._win.querySelector('.pcg-mapactions');
    if (actions) actions.addEventListener('pointerdown', (e) => e.stopPropagation());
    if (this._btnScan) {
      this._btnScan.addEventListener('click', () => {
        if (this._btnScan.disabled) return;
        this._disarmClear();
        this._notify('onStartScan');
      });
    }
    if (this._btnStop) {
      this._btnStop.addEventListener('click', () => {
        if (this._btnStop.disabled) return;
        this._notify('onStopScan');
      });
    }
    const clr = this._btnClear;
    if (clr) {
      clr.addEventListener('click', () => {
        if (clr.disabled) return;
        if (!this._clearing) {
          this._clearing = true;
          clr.textContent = '确认清空？';
          if (clr.classList) clr.classList.add('warn');
          if (this._clearTimer) clearTimeout(this._clearTimer);
          this._clearTimer = setTimeout(() => {
            this._clearTimer = null;
            this._disarmClear();
          }, 3000);
          return;
        }
        this._disarmClear();
        this._notify('onClearPoints');
      });
    }
  }

  /** 地图内嵌控件：右下缩放/适应全图、左下起扫点拾取、左上角徽标取消/清除筛选。 */
  _wireMapControls() {
    const stop = (e) => e.stopPropagation();
    [
      this._btnZoomIn,
      this._btnZoomOut,
      this._btnFit,
      this._btnPickStart,
      this._chipStart,
      this._chipFilter,
    ].forEach((el) => {
      if (el) el.addEventListener('pointerdown', stop);
    });
    if (this._wrap) {
      this._wrap
        .querySelectorAll('.pcg-mapchips, .pcg-mapcontrols, .pcg-mapstart')
        .forEach((el) => el.addEventListener('pointerdown', stop));
    }
    if (this._btnZoomIn) {
      this._btnZoomIn.addEventListener('click', () => {
        if (this.view) this.view.zoomBy(1.4);
        this._syncMapControls();
      });
    }
    if (this._btnZoomOut) {
      this._btnZoomOut.addEventListener('click', () => {
        if (this.view) this.view.zoomBy(1 / 1.4);
        this._syncMapControls();
      });
    }
    if (this._btnFit) {
      this._btnFit.addEventListener('click', () => {
        if (this.view) this.view.fit();
        this._syncMapControls();
      });
    }
    if (this._btnPickStart) {
      this._btnPickStart.addEventListener('click', () => {
        this._pickStart = !this._pickStart;
        this._syncPickStart();
        this._updateMapChips();
      });
    }
    if (this._chipStart) {
      this._chipStart.addEventListener('click', () => {
        this._notify('onStartBlockClear');
      });
    }
    if (this._chipFilter) {
      this._chipFilter.addEventListener('click', () => {
        this._clearPlayerFilters();
      });
    }
  }

  /** 同步地图缩放/适应全图按钮的可用态（到极限值/已复位时禁用）。 */
  _syncMapControls() {
    if (!this.view) return;
    const zoom = Number(this.view.zoom) || 1;
    const panX = Number(this.view.panX) || 0;
    const panY = Number(this.view.panY) || 0;
    const atMin = zoom <= 1.001 && Math.abs(panX) < 0.5 && Math.abs(panY) < 0.5;
    if (this._btnZoomIn) this._btnZoomIn.disabled = zoom >= 11.999;
    if (this._btnZoomOut) this._btnZoomOut.disabled = zoom <= 1.001;
    if (this._btnFit) this._btnFit.disabled = atMin;
  }

  /** 同步「起扫点」按钮按压态/文案/提示与地图拾取光标。 */
  _syncPickStart() {
    const on = !!this._pickStart;
    if (this._btnPickStart) {
      this._btnPickStart.setAttribute(ARIA_PRESSED, String(on));
      this._btnPickStart.title = on
        ? '正在选择起扫块，点击退出'
        : '开启后点地图选择起扫块（桌面也可右键）';
    }
    if (this._pickStartLabel) this._pickStartLabel.textContent = on ? '点图选块' : '起扫点';
    if (this._wrap && this._wrap.classList) this._wrap.classList.toggle('is-picking', on);
  }

  /** 搜索模式标签、搜索筛选、表头排序、列宽拖动与坐标定位（事件委托）。 */
  _wireList() {
    const win = this._win;
    const list = win.querySelector('.pcg-list');
    const tools = win.querySelector('.pcg-tools');
    const fbtn = win.querySelector('.pcg-mfilterbtn');
    if (tools && fbtn) {
      this._filterBtn = fbtn;
      fbtn.addEventListener('click', () => {
        const open = !tools.classList.contains('mf-open');
        tools.classList.toggle('mf-open', open);
        fbtn.setAttribute(ARIA_EXPANDED, String(open));
      });
    }
    const modes = win.querySelector('.pcg-modes');
    const setTab = (tab) => {
      const next = tab === 'ship' ? 'ship' : 'player';
      if (this._tab !== next) {
        this._selectedKey = null;
        this._selectedPoint = null;
        if (this.view && this.view.setSelectedPoint) this.view.setSelectedPoint(null);
      }
      this._tab = next;
      if (this.view) this.view.setPointTypes(this._pointTypesOf(this._tab));
      win.querySelectorAll('.pcg-tab').forEach((b) => {
        const on = b.dataset.tab === this._tab;
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
      });
      win.querySelectorAll('.pcg-pane').forEach((p) => {
        p.hidden = p.id !== 'pcg-pane-' + this._tab;
      });
      this._paintTables();
      this._syncMapControls();
      if (this.view && this.view.invalidate) this.view.invalidate();
      this._notify('onTabChange', this._tab);
    };
    modes.addEventListener('click', (e) => {
      const tab = e.target.closest('.pcg-tab');
      if (tab) setTab(tab.dataset.tab);
    });
    modes.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const next = this._tab === 'player' ? 'ship' : 'player';
      setTab(next);
      win.querySelector('.pcg-tab[data-tab="' + next + '"]').focus();
    });
    list.addEventListener('click', (e) => {
      const emptyScan = e.target.closest('.act-empty-scan');
      if (emptyScan) {
        this._notify('onStartScan');
        return;
      }
      const emptyClear = e.target.closest('.act-empty-clear');
      if (emptyClear) {
        this._clearPlayerFilters();
        return;
      }
      const pf = e.target.closest('[data-pfilter]');
      if (pf) {
        this._playerFilter = pf.dataset.pfilter || 'all';
        list.querySelectorAll('[data-pfilter]').forEach((b) => {
          const on = b === pf;
          b.classList.toggle('on', on);
          b.setAttribute(ARIA_PRESSED, String(on));
        });
        return this._paintTables();
      }
      const shipExp = e.target.closest('[data-shipexp]');
      if (shipExp) {
        const id = shipExp.dataset.shipexp;
        const next = !this._expandedShips.has(id);
        if (next) this._expandedShips.add(id);
        else this._expandedShips.delete(id);
        const row = shipExp.closest('.pcg-shiprow');
        if (!row) return this._paintTables();
        row.setAttribute('data-expanded', String(next));
        shipExp.setAttribute(ARIA_EXPANDED, String(next));
        shipExp.title = next ? '收起成员名单' : '展开成员名单';
        const memberList = row.querySelector('.pcg-members');
        if (memberList) memberList.hidden = !next;
        const toggleText = shipExp.querySelector('[data-toggle-text]');
        if (toggleText) toggleText.textContent = next ? '收起' : '展开';
        const key = row.dataset.rowKey;
        const entry = key ? this._rowCache.ship.get(key) : null;
        if (entry && entry.el === row) {
          entry.html = this._renderShipRow(entry.row, Number(row.dataset.row) || 0);
        }
        return;
      }
      const sortBtn = e.target.closest('[data-sort]');
      if (sortBtn) {
        const key = sortBtn.dataset.sort;
        const st = this._sort[this._tab];
        const idx = st.keys.findIndex((k) => k.key === key);
        if (e.shiftKey) {
          // Shift+点击：追加为次级排序键；已存在则切换该键方向
          if (idx >= 0) st.keys[idx].dir *= -1;
          else st.keys.push({ key, dir: this._defaultDir(key) });
        } else if (idx >= 0 && st.keys.length === 1) st.keys[0].dir *= -1;
        else st.keys = [{ key, dir: this._defaultDir(key) }];
        return this._paintTables();
      }
      const coord = e.target.closest('[data-coord]');
      if (coord) {
        const isShip = this._tab === 'ship' || !!coord.closest('.pcg-shiprow');
        const rows = this._sortRows(
          isShip ? this._filteredShips() : this._filteredPlayers(),
          isShip ? 'ship' : 'player',
        );
        const it = rows[Number(coord.dataset.coord)];
        if (it) {
          const rowId = isShip ? String(it.id) : String(it.id || '');
          this._selectedKey = (isShip ? 's:' : 'p:') + rowId;
          this._selectedPoint = { cx: it.cx, cy: it.cy };
          if (this.view && this.view.setSelectedPoint) this.view.setSelectedPoint(it.cx, it.cy);
          this.refreshRowSelection();
          this._notify('onListPick', it.cx, it.cy, it.k);
        }
      }
    });
    ['player', 'ship'].forEach((tab) => {
      const sel = this._mbarSort && this._mbarSort[tab];
      if (sel) {
        sel.addEventListener('change', () => {
          this._applyMobileSort(tab, sel.value, this._defaultDir(sel.value));
        });
      }
      const dirBtn = this._mbarDir && this._mbarDir[tab];
      if (dirBtn) {
        dirBtn.addEventListener('click', () => {
          const first = this._sort[tab] && this._sort[tab].keys && this._sort[tab].keys[0];
          if (!first) return;
          this._applyMobileSort(tab, first.key, -first.dir);
        });
      }
    });
    const inp = win.querySelector('.pcg-lsearch');
    if (inp)
      inp.addEventListener('input', () => {
        if (this._listTimer) clearTimeout(this._listTimer);
        this._listTimer = setTimeout(() => this._paintTables(), 160);
      });
    // 等级组：≥N 整数；空/非法 = 不限。与护盾组独立生效（与关系）
    const lv = win.querySelector('.pcg-lvmin');
    if (lv)
      lv.addEventListener('input', () => {
        const raw = String(lv.value).trim();
        const v = raw === '' ? NaN : Number(raw);
        this._playerLevelMin = isFinite(v) && v >= 0 ? Math.floor(v) : null;
        this._paintTables();
      });
    list.addEventListener('keydown', (e) => {
      const rz = e.target.closest('[data-resize]');
      if (!rz || ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) < 0) return;
      e.preventDefault();
      const tabKey = this._tab;
      const key = rz.dataset.resize;
      const old = this._resizableWidth(tabKey, key);
      const min = tabKey === 'ship' && key === 'name' ? 150 : 56;
      const max = 420;
      const value =
        e.key === 'Home'
          ? min
          : e.key === 'End'
            ? max
            : Math.max(min, Math.min(max, old + (e.key === 'ArrowRight' ? 8 : -8)));
      this._applyColumnWidth(tabKey, key, value);
      this._notify('onColWidthsChange', this.getColWidths());
    });
    list.addEventListener('pointerdown', (e) => {
      const rz = e.target.closest('[data-resize]');
      if (!rz || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const tab = this._tab;
      const key = rz.dataset.resize;
      const startX = e.clientX;
      const startW = this._resizableWidth(tab, key);
      rz.setPointerCapture(e.pointerId);
      const move = (ev) => {
        this._applyColumnWidth(tab, key, startW + ev.clientX - startX);
      };
      const end = () => {
        rz.removeEventListener('pointermove', move);
        rz.removeEventListener('pointerup', end);
        rz.removeEventListener('pointercancel', end);
        try {
          rz.releasePointerCapture(e.pointerId);
        } catch (_) {}
        this._notify('onColWidthsChange', this.getColWidths());
      };
      rz.addEventListener('pointermove', move);
      rz.addEventListener('pointerup', end);
      rz.addEventListener('pointercancel', end);
    });
  }

  /** 图例交互：chip 开合 POP、大类全选/半选、细分类叶子、其他、等级/战力/归属 → 汇总回报业务层 */
  _wireLegend() {
    const win = this._win;
    // 大类 chip：点文字/色点区→开合该类 POP；点 checkbox → 全选/取消该类
    win.querySelectorAll('.pcg-chip[data-cat]').forEach((chip) => {
      chip.addEventListener('click', (e) => {
        if (e.target.closest('input') || e.target.closest('.pcg-cbwrap')) return; // checkbox 由 change 处理（含 label 命中区）
        this._togglePop(chip);
      });
    });
    win.querySelectorAll('input[data-catcb]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const cat = FILTER_TREE.find((c) => c.key === cb.dataset.catcb);
        if (!cat) return;
        const set = new Set(this._subs);
        for (const s of cat.subs) {
          if (cb.checked) set.add(s.key);
          else set.delete(s.key);
        }
        this._subs = Array.from(set);
        this._syncLegendChecks();
        this._emitFilter();
      });
    });
    win.querySelectorAll('input[data-sub]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const set = new Set(this._subs);
        if (cb.checked) set.add(cb.dataset.sub);
        else set.delete(cb.dataset.sub);
        this._subs = Array.from(set);
        this._syncLegendChecks();
        this._emitFilter();
      });
    });
    const other = win.querySelector('input[data-g="other"]');
    if (other)
      other.addEventListener('change', () => {
        this._showOther = other.checked;
        this._emitFilter();
      });
    // 归属分段（单选）
    win.querySelectorAll('.pcg-own .seg').forEach((btn) => {
      btn.addEventListener('click', () => {
        this._owner = btn.dataset.own || 'all';
        win.querySelectorAll('.pcg-own .seg').forEach((b) => {
          const on = b === btn;
          b.classList.toggle('on', on);
          b.setAttribute(ARIA_PRESSED, String(on));
        });
        this._emitFilter();
      });
    });
    // 点画布（拖拽/点击）时收起 POP（shadow 内直接监听，避免 document 重定向问题）
    if (this._canvas) this._canvas.addEventListener('pointerdown', () => this._closePop());
    // Escape 收起 POP（APG disclosure 键盘范式），焦点归还触发的 chip 按钮
    win.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this._openCat) return;
      const btn = win.querySelector('.pcg-chip[data-cat="' + this._openCat + '"] .pcg-chipbtn');
      this._closePop();
      if (btn) btn.focus();
      e.stopPropagation();
    });
  }

  /** 行3 玩家筛选接线：护盾组（不限/有盾/无盾 三态 + 时间阈值仅「有盾」）→ onShieldFilter；等级组（≥N）→ onLevelFilter */
  _wirePlayer() {
    const win = this._win;
    const num = win.querySelector('.pcg-shield-num');
    const unit = win.querySelector('.pcg-shield-unit');
    const thr = win.querySelector('.pcg-shield-thr');
    const lnum = win.querySelector('.pcg-level-num');
    const modes = Array.from(win.querySelectorAll('.pcg-shield .smode'));
    const st = { mode: 'off' };
    const emit = () => {
      const raw = num ? String(num.value).trim() : '';
      const v = raw === '' ? NaN : Number(raw);
      // 仅「有盾」参与时间阈值：非法/空→ null（=任何有盾城）；「无盾/不限」不传阈值
      const ms =
        st.mode === 'has' && isFinite(v) && v >= 0
          ? v * (unit && unit.value === 'm' ? 60000 : 3600000)
          : null;
      this._notify('onShieldFilter', st.mode, ms);
    };
    const sync = () => {
      modes.forEach((b) => {
        const on = b.dataset.smode === st.mode;
        b.classList.toggle('on', on);
        b.setAttribute(ARIA_PRESSED, String(on));
      });
      if (thr) thr.hidden = st.mode !== 'has'; // 无盾/不限隐时间输入；有盾才显
      if (num) num.disabled = st.mode !== 'has';
      if (unit) unit.disabled = st.mode !== 'has';
    };
    modes.forEach((b) =>
      b.addEventListener('click', () => {
        st.mode = b.dataset.smode || 'off';
        sync();
        emit();
      }),
    );
    if (num) {
      num.addEventListener('change', emit);
      num.addEventListener('input', emit);
    }
    if (unit) unit.addEventListener('change', emit);
    // 等级组：≥N 整数，空/非法→ null（不限）；与护盾独立回报，不随护盾时间联动
    const emitLevel = () => {
      const raw = lnum ? String(lnum.value).trim() : '';
      const v = raw === '' ? NaN : Number(raw);
      this._notify('onLevelFilter', isFinite(v) && v >= 0 ? Math.floor(v) : null);
    };
    if (lnum) {
      lnum.addEventListener('change', emitLevel);
      lnum.addEventListener('input', emitLevel);
    }
    sync();
  }

  /** 开合某大类 POP（同时只开一个；锚到该 chip 下方） */
  _togglePop(chip) {
    const key = chip.dataset.cat;
    const pop = this._win.querySelector('.pcg-pop[data-pop="' + key + '"]');
    if (!pop) return;
    const willOpen = this._openCat !== key;
    this._closePop();
    if (willOpen) {
      pop.style.left = Math.max(4, chip.offsetLeft) + 'px';
      pop.classList.add('show');
      this._openCat = key;
      const btn = chip.querySelector('.pcg-chipbtn');
      if (btn) btn.setAttribute(ARIA_EXPANDED, 'true');
    }
  }

  /** 收起全部 POP */
  _closePop() {
    if (!this._win) return;
    this._win.querySelectorAll('.pcg-pop.show').forEach((p) => p.classList.remove('show'));
    this._win
      .querySelectorAll('.pcg-chipbtn[aria-expanded="true"]')
      .forEach((b) => b.setAttribute(ARIA_EXPANDED, 'false'));
    this._openCat = null;
  }

  /** 汇总当前选择 → 回报业务层（选中的 subs + showOther + 归属） */
  _emitFilter() {
    if (!this._win) return;
    this._notify('onFilterChange', {
      subs: this._subs.slice(),
      showOther: this._showOther,
      owner: this._owner,
    });
  }

  /** 边/角 resize 把手 */
  _wireResizeHandle() {
    Array.from(this._win.querySelectorAll('.pcg-rz')).forEach((hd) => {
      const dir = hd.dataset.dir;
      let rs = null;
      hd.addEventListener('pointerdown', (e) => {
        rs = {
          sx: e.clientX,
          sy: e.clientY,
          ox: this._geom.x,
          oy: this._geom.y,
          ow: this._geom.w,
          oh: this._geom.h,
        };
        hd.setPointerCapture(e.pointerId);
        e.stopPropagation();
      });
      hd.addEventListener('pointermove', (e) => {
        if (!rs) return;
        const dx = e.clientX - rs.sx,
          dy = e.clientY - rs.sy;
        let x = rs.ox,
          y = rs.oy,
          w = rs.ow,
          h = rs.oh;
        if (dir === 'l' || dir === 'bl') {
          w = rs.ow - dx;
          x = rs.ox + dx;
        }
        if (dir === 'r' || dir === 'br') {
          w = rs.ow + dx;
        }
        if (dir === 'b' || dir === 'bl' || dir === 'br') {
          h = rs.oh + dy;
        }
        if ((dir === 'l' || dir === 'bl') && w < this._minW) {
          w = this._minW;
          x = rs.ox + rs.ow - this._minW;
        }
        if (h < this._minH) h = this._minH;
        this._geom = overlayClamp({ x, y, w, h }, this._minW, this._minH);
        this._applyGeom();
      });
      const end = (e) => {
        if (!rs) return;
        rs = null;
        try {
          hd.releasePointerCapture(e.pointerId);
        } catch (err) {}
        this._notify('onGeomChange', this.getGeom());
        this._syncCanvas();
      };
      hd.addEventListener('pointerup', end);
      hd.addEventListener('pointercancel', end);
    });
  }

  // _notify（回调派发）已上收基类 OverlayShell。
}
