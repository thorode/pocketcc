/**
 * 机甲坞 HUD（feats/player/mecha-dock/view.js）——世界地图底部中央（原生快捷入口行上方）的内联机甲图标排。
 *
 * 形态（用户定稿）：
 *   - 只显示已拥有且面板勾选的机甲（白名单由 index 投影层过滤；母舰 1008/主题机甲按游戏口径）；
 *     56px 圆形图标 + 4px 外环；
 *   - 环语义：损坏=维修剩余时间比例（橙红）、出征=当前血量比例（蓝，暂无数据源按满环）、可战=满环绿、不可战=灰；
 *   - 图标右上角标：出征=蓝箭头 / 损坏可修=金扳手 / 损坏无手段=灰扳手；
 *   - 点击损坏机甲弹确认气泡：默认按面板配置的手段顺序自动择优（默认可再生优先：城防 → 道具 →
 *     圣杯 → 修理技能；面板可勾选参与项并拖拽排序），「确认维修」即发，被拒由上层自动换下一种；
 *     「手动选择」展开原四手段列表；点击其他状态只 toast 状态；
 *   - 可拖拽：按住坞内任意位置拖动（>4px 才算拖拽，不与图标点击冲突），位置以三带吸附模型保存——
 *     水平分「贴左 / 居中 / 贴右」三带（左带存坞左缘距屏幕左边距、右带存右缘距右边距、中间带贴中线并向右微偏），
 *     跨带拖动时按落点所在 1/3 带归类，resize 时贴边保持贴边、居中保持居中；竖直存中心距底部比例；
 *     坞整体按实际尺寸贴边（左缘=视口左缘即 leftGap=0，不再留固定 80px 边距）；
 *     拖拽结束经 onGeomChange 交上层落盘。
 *
 * 隔离：ShadowDOM + all:initial 固定层（z-index 2147483000，低于 quick-attack 的 2147483644），
 *   不污染游戏样式、不被游戏 DOM 覆盖；每帧只改 SVG dashoffset 与徽标，不重建 DOM。
 * 依赖：core/acl/hero-icon 的 load(path, cb, {retry}) 取 bundle 图标（dataURL）；失败露名字首字并在 tick 退避补试（资源包晚就绪自愈）。
 */
import { heroIcon } from '../../../core/acl/hero-icon.js';
import { createLog } from '../../../core/log.js';

/** @type {ReturnType<createLog>} 视图日志器（图标加载失败诊断，tag 与 index 一致） */
const log = createLog('MECHA_DOCK');

/** @type {number} 圆环半径（viewBox 56，环宽 4 → r=26 外沿恰好在 56 内） */
const RING_R = 26;
/** @type {number} 圆环周长（dasharray 基准） */
const RING_C = 2 * Math.PI * RING_R;

/** @type {number} 图标失败补试间隔（毫秒）：bundle 晚就绪（未进过机库）时首载会失败，tick 退避补试 */
const ICON_RETRY_MS = 5000;

/** @type {number} 图标最大尝试次数：约 10 分钟窗口，之后保留名字首字占位（资源确实不可用） */
const ICON_MAX_TRIES = 120;

/** @type {number} 坞默认锚点：中心距底部比例（视口高）。0.42 → 中心在 58% 高处 ≈ 底边 60.5%，
 * 紧贴原生快捷入口行「机甲/签到/修理」上沿，不遮挡按钮；拖拽后改存用户位置。 */
const DOCK_BOTTOM_RATIO = 0.42;

/** @type {number} 拖拽判定阈值（px）：指针位移超过才算拖拽，否则保留图标点击 */
const DRAG_THRESHOLD = 4;

/** @type {number} 吸附带边界（归一化）：坞中心落在 [0,1/3) 归左带、[1/3,2/3] 归中带、(2/3,1] 归右带 */
const BAND_SPLIT = 1 / 3;

/** @type {number} 图标直径上限（px，桌面/平板；与 CSS --ms 缺省值同步） */
const MECHA_SIZE_MAX = 56;

/** @type {number} 图标直径下限（px，最小屏手机，防止缩到看不清） */
const MECHA_SIZE_MIN = 40;

/** @type {number} 图标直径随视口宽的系数：0.105×411≈43px，与小屏原生侧栏按钮同量级 */
const MECHA_SIZE_RATIO = 0.105;

/** @type {number} 居中带向右视觉偏移（px）：严格贴中线时坞左缘紧贴小地图右上角，
 * 右偏少许让小屏两侧留白均衡（用户定稿「向右稍微偏一点，视觉上好看点」） */
const CENTER_OFFSET_PX = 16;

/** @type {number} 折行宽度最大滑动速度（px/秒）：快速甩到边缘时宽度以恒速滑过
 * 4→3+1→2+2→1×N 各阈值（相邻折行间隔 ~117ms，整段 ~450ms 收敛），而非瞬间重排；
 * 按时间积分（不按帧），高刷屏同样手感 */
const WIDTH_ANIM_SPEED = 540;

/** @type {number} 折行宽度逼近系数（1/秒）：差值按指数衰减（60fps 约每帧消 28%），
 * 负责滑动末段的缓出收尾 */
const WIDTH_ANIM_K = 20;

/** @type {string} 样式（ShadowDOM 内生效；配色对齐预览定稿） */
const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; margin: 0; padding: 0; }
.dock {
  position: fixed; display: flex; align-items: center; gap: 10px;
  /* width:max-content 必须有：fixed 元素只设 left 时按 shrink-to-fit 布局，可用宽度=视口宽-left，
     贴右（left 大）会被挤窄多折行、贴左不折行；显式宽度让折行只由 max-width 决定 */
  width: max-content; max-width: 46vw; flex-wrap: wrap;
  font: 12px/1.4 "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  cursor: grab; touch-action: none; user-select: none;
}
/* 贴边柔性折行：折行宽度由 placeDock 的 inline max-width 驱动（拖得越靠边每行图标越少），
   不在此处固定居中时 inline 清空回落 46vw */
.dock.dragging { cursor: grabbing; }
.dock.dragging .mecha:hover { transform: none; }
.mecha {
  position: relative; width: var(--ms, 56px); height: var(--ms, 56px); border: 0; padding: 0;
  background: transparent; cursor: pointer; transition: transform .12s ease;
}
.mecha:focus-visible { outline: 2px solid #ffd166; outline-offset: 2px; border-radius: 50%; }
.mecha:hover { transform: translateY(-2px); }
.mecha:active { transform: translateY(0); }
.ring { position: absolute; inset: 0; transform: rotate(-90deg); pointer-events: none; }
.ring circle { fill: none; }
.ring .bg { stroke: rgba(6, 16, 26, .62); stroke-width: 4; }
.ring .fill { stroke-width: 4; stroke-linecap: round; transition: stroke-dashoffset .45s linear, stroke .2s linear; }
.disc {
  position: absolute; inset: calc(var(--ms, 56px) * .107); border-radius: 50%; overflow: hidden;
  background: radial-gradient(circle at 35% 30%, #2c4c6e, #0e2238 72%);
  border: 1px solid rgba(255, 255, 255, .14);
  display: grid; place-items: center; color: rgba(232, 244, 255, .85);
  font-size: calc(var(--ms, 56px) * .32); font-weight: 600;
}
.disc img { width: 100%; height: 100%; object-fit: cover; display: block; }
.mecha.damaged .disc { filter: grayscale(.85) brightness(.72); }
.badge {
  position: absolute; right: calc(var(--ms, 56px) * -.054); top: calc(var(--ms, 56px) * -.054);
  width: calc(var(--ms, 56px) * .357); height: calc(var(--ms, 56px) * .357);
  border-radius: 50%; display: grid; place-items: center;
  border: 1.5px solid rgba(8, 18, 30, .85); box-shadow: 0 1px 4px rgba(0, 0, 0, .5);
}
.badge svg { width: calc(var(--ms, 56px) * .214); height: calc(var(--ms, 56px) * .214); }
.badge:empty { display: none; }
.badge.march { background: #2f7fd6; color: #eaf5ff; }
.badge.fix { background: linear-gradient(180deg, #ffe08a, #e8a93c); color: #3a2403; }
.badge.fix.off { background: linear-gradient(180deg, #8c949c, #5d666e); color: #d9dee3; }
.pop {
  position: fixed; z-index: 1; width: 224px;
  background: rgba(10, 24, 40, .95); color: #eaf2fb;
  border: 1px solid rgba(255, 255, 255, .16); border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, .5); padding: 10px 12px 12px;
}
.pop[hidden] { display: none; }
.pop .tt { font-size: 13px; font-weight: 600; margin-bottom: 2px; }
.pop .sub { color: #8fa8c0; font-size: 11px; margin-bottom: 8px; }
.pop .auto { font-size: 12px; color: #d8e7f7; background: rgba(255, 255, 255, .06);
  border: 1px solid rgba(255, 255, 255, .12); border-radius: 7px; padding: 7px 9px; margin-bottom: 2px; }
.pop .auto b { color: #ffd166; font-weight: 600; }
.pop .opts { display: grid; gap: 6px; max-height: 46vh; overflow: auto; }
.opt {
  display: flex; justify-content: space-between; gap: 8px; align-items: center;
  background: rgba(255, 255, 255, .06); color: #dce9f7;
  border: 1px solid rgba(255, 255, 255, .12); border-radius: 7px;
  padding: 7px 9px; font: inherit; text-align: left; cursor: pointer;
}
.opt:hover { background: rgba(255, 255, 255, .12); }
.opt[aria-checked="true"] { border-color: #ffd166; background: rgba(255, 209, 102, .14); }
.opt:disabled { opacity: .45; cursor: default; }
.opt .nm { font-size: 12px; }
.opt .cnt { font-size: 11px; color: #9fc0e0; white-space: nowrap; }
.acts { display: flex; gap: 8px; justify-content: flex-end; margin-top: 10px; }
.acts .link {
  font: inherit; font-size: 12px; border: 0; background: transparent; color: #7fb8e6;
  cursor: pointer; padding: 6px 2px; margin-right: auto;
}
.acts .link:hover { color: #a9d1f2; }
.acts button {
  font: inherit; font-size: 12px; border-radius: 7px; padding: 6px 12px; cursor: pointer;
  border: 1px solid rgba(255, 255, 255, .18); background: rgba(255, 255, 255, .08); color: #e8f2ff;
}
.acts .ok { background: linear-gradient(180deg, #ffe08a, #e8a93c); color: #3a2403; border-color: rgba(58, 36, 3, .4); font-weight: 600; }
.acts .ok:disabled { opacity: .45; cursor: default; }
.toast {
  position: fixed; z-index: 2; left: 50%; transform: translateX(-50%);
  background: rgba(10, 24, 40, .92); color: #eaf2fb;
  border: 1px solid rgba(255, 255, 255, .16); border-radius: 8px;
  padding: 7px 14px; font-size: 12px; pointer-events: none;
  opacity: 0; transition: opacity .18s ease;
}
.toast.on { opacity: 1; }
.toast.err { border-color: rgba(255, 143, 77, .7); }
`;

/** @type {string} 扳手 SVG（损坏角标） */
const WRENCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.7 6.3a6.5 6.5 0 0 1-8.6 8.2l-6.3 6.3a2.1 2.1 0 0 1-3-3l6.3-6.3a6.5 6.5 0 0 1 8.2-8.6l-3.2 3.2 1.4 2.5 2.5 1.4 2.7-3.7z"/></svg>';

/** @type {string} 出征箭头 SVG（行军中角标） */
const MARCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 11.2 21 3l-8.2 18-2.2-7.6L3 11.2z"/></svg>';

/** @type {Object<string,string>} 状态 → 环色（对齐 MechaState：3 可战 / 4 出征 / 5 损坏 / 其余灰） */
const RING_COLOR = {
  3: '#8fd14f',
  4: '#58b0ff',
  5: '#ff8f4d',
};

/**
 * 秒 → mm:ss（超过 1 小时用 h:mm）。
 * @param {number} sec 剩余秒
 * @returns {string}
 */
function fmtRemain(sec) {
  var s = Math.max(0, Math.floor(sec));
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  var mm = (m < 10 ? '0' : '') + m;
  var ss = (r < 10 ? '0' : '') + r;
  return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

/**
 * 创建机甲坞视图。
 * @param {object} opts 回调
 * @param {(mecha:object)=>void} opts.onRepairClick 点击损坏机甲的图标（上层决定是否弹确认）
 * @param {(mecha:object, option:object, mode:'auto'|'manual')=>void} opts.onSubmit 确认气泡中提交一项维修手段
 *   （mode=auto 时上层被拒可自动降一级；manual 为手动选定，即契约不换手段）
 * @param {(mecha:object)=>void} [opts.onIdleClick] 点击非损坏机甲的图标（上层 toast 状态用）
 * @param {(geom:{anchor:string,leftGap:number,rightGap:number,bottomRatio:number,edgeW:number})=>void} [opts.onGeomChange] 拖拽落点变化（上层持久化）
 * @returns {{show:function, destroy:function, update:function, tick:function, toast:function, setGeom:function, setCovered:function}}
 */
export function createView(opts) {
  var onRepairClick = opts.onRepairClick;
  var onSubmit = opts.onSubmit;
  var onIdleClick = opts.onIdleClick || function () {};
  var onGeomChange = opts.onGeomChange || function () {};

  /** @type {HTMLDivElement|null} 固定层宿主 */
  var host = null;
  /** @type {ShadowRoot|null} */
  var root = null;
  /** @type {HTMLElement|null} */
  var dockEl = null;
  /** @type {HTMLElement|null} */
  var popEl = null;
  /** @type {HTMLElement|null} 气泡剩余时间行（tick 复用，免每拍 querySelector） */
  var popSubEl = null;
  /** @type {HTMLElement|null} */
  var toastEl = null;

  /** @type {object[]} 最近一次 update 的机甲投影（含 ringTotal） */
  var mechas = [];
  /** @type {object|null} 最近一次 update 的维修资源 */
  var repairers = null;
  /** @type {Object<number, {el:HTMLElement, fill:SVGCircleElement, disc:HTMLElement, badge:HTMLElement, iconPath:string, img:HTMLImageElement|null, imgPath:string, off:string, color:string, badgeKind:string, badgeTitle:string|null, damaged:boolean}>} 机甲元素缓存（按 mechaId；imgPath=已成功解码挂载的图标路径；off/color/badgeKind/badgeTitle/damaged=脏检查缓存，值未变不写 DOM） */
  var nodes = Object.create(null);
  /** @type {Object<number, number>} mechaId → 图标下一拍可重试时刻（毫秒） */
  var iconRetryAt = Object.create(null);
  /** @type {Object<number, number>} mechaId → 图标已尝试次数（有上限，防无限刷 LoadManager） */
  var iconTries = Object.create(null);
  /** @type {Object<number, boolean>} mechaId → 是否已记录首败日志（补试失败不刷屏） */
  var iconWarned = Object.create(null);
  /** @type {{mecha:object, options:object[], selected:object|null}|null} 确认气泡状态 */
  var confirm = null;
  /** @type {number} toast 定时器 */
  var toastTimer = 0;
  /** @type {{left:number, top:number, mw:string}|null} 上次 dock 锚点（防每拍重排） */
  var lastAnchor = null;
  /** @type {{w:number, h:number}} 上次重摆时的视口尺寸（tick 视口变化闸） */
  var lastVp = { w: 0, h: 0 };
  /** @type {number} resize 合帧句柄（0=无；缩放事件合并到单 rAF） */
  var resizeRaf = 0;
  /** @type {number} 折行宽度动画当前值（px；-1=未初始化，首帧直接取目标） */
  var animW = -1;
  /** @type {number} 折行宽度动画目标值（px） */
  var animTarget = -1;
  /** @type {number} 内容自然宽缓存（update 时刷新；目标低于它时 animW 直接贴到它，
   * 只让肉眼可见的收窄段走限速滑动） */
  var naturalW = 0;
  /** @type {number} 上一动画帧时间戳（performance.now()，算 dt 用） */
  var animLast = 0;
  /** @type {number} 在飞动画帧句柄（0=无） */
  var animRaf = 0;
  /** @type {{anchor:string, leftGap:number, rightGap:number, bottomRatio:number, edgeW:number}} 坞几何：
   * 水平三带吸附（anchor=left 存 leftGap=坞左缘距屏幕左边距；right 存 rightGap；center 贴中线）
   * + 中心距底部比例（竖直相对底部固定）+ 贴边折行宽度上限 edgeW（越靠边越窄，0=不限） */
  var geom = {
    anchor: 'center',
    leftGap: 0,
    rightGap: 0,
    bottomRatio: DOCK_BOTTOM_RATIO,
    edgeW: 0,
  };
  /** @type {{sx:number, sy:number, cxStart:number, cx:number, gb:number, moved:boolean, pid:number}|null} 在飞拖拽状态（cx=当前坞中心 x） */
  var drag = null;
  /** @type {boolean} 拖拽刚结束：吃掉紧随其后的合成 click（防拖完误触图标） */
  var suppressClick = false;
  /** @type {number} suppressClick 自动清除定时器 */
  var suppressTimer = 0;
  /** @type {boolean} 原生浮层在场：整坞隐藏让位（DOM 层压不住 canvas 内面板，只能主动让位；
   * 隐藏期间不测量自然宽、不重摆——display:none 下 getBoundingClientRect 恒 0 会污染缓存） */
  var coveredState = false;

  /**
   * 坞实际尺寸（贴边 clamp 与三带归类都按它算，保证整坞在视口内且能贴死边）。
   * @returns {{w:number, h:number}}
   */
  function dockSize() {
    var r = dockEl && dockEl.getBoundingClientRect();
    return { w: (r && r.width) || 0, h: (r && r.height) || 0 };
  }

  /** @type {number} 上一次写入的图标直径（px；-1=未写），避免每秒重摆时重复写样式 */
  var mechaPx = -1;

  /**
   * 当前视口下的图标直径（px）：小屏手机按视口宽收缩（40~56），桌面/平板封顶 56。
   * 贴边折行下限与 CSS --ms 共用同一口径，避免尺寸与折行换算脱节。
   * @param {number} [vw] 视口宽（缺省现取）
   * @returns {number}
   */
  function mechaSize(vw) {
    var w = vw || viewport().w;
    var n = Math.round(w * MECHA_SIZE_RATIO);
    return Math.max(MECHA_SIZE_MIN, Math.min(MECHA_SIZE_MAX, n));
  }

  /** 应用图标直径到 CSS 变量 --ms（窄屏收缩；只写变化值） */
  function applyMechaSize() {
    var px = mechaSize();
    if (px === mechaPx) return;
    mechaPx = px;
    if (dockEl) dockEl.style.setProperty('--ms', px + 'px');
  }

  /**
   * 贴边折行宽度 clamp：下限一个图标宽（单列），上限 46vw；缺省按当前图标尺寸（旧存档无 edgeW 时单列）。
   * @param {number} v 折行宽度候选
   * @param {number} vw 视口宽
   * @returns {number}
   */
  function clampEdgeW(v, vw) {
    var size = mechaSize(vw);
    var n = Number(v);
    if (!isFinite(n) || n <= 0) n = size;
    return Math.round(Math.max(size, Math.min(n, (vw || 1) * 0.46)));
  }

  /**
   * 视口可用宽高：left/top 的布局基准是 layout viewport（不含滚动条），
   * 用 documentElement.clientWidth/Height；极端环境回落 innerWidth/Height。
   * （innerWidth 含滚动条宽度，会让右侧距离被多算 → 右侧比左侧提前折行）
   * @returns {{w:number, h:number}}
   */
  function viewport() {
    var d = document.documentElement;
    return {
      w: (d && d.clientWidth) || window.innerWidth || 1,
      h: (d && d.clientHeight) || window.innerHeight || 1,
    };
  }

  /**
   * 实时折行宽度 = 坞中心到最近屏幕边的距离×2 − 提前量。
   * 提前量让坞离边还有半图标宽时就开始收窄（两侧同公式，触发边距左右一致）；
   * 拖拽中实时应用，与停靠后 classifyGeom 存下的 edgeW 同源，按下瞬间无跳变。
   * @param {number} cx 坞中心 x
   * @param {number} vw 视口宽
   * @returns {number}
   */
  function dragEdgeW(cx, vw) {
    return clampEdgeW(Math.round(Math.min(cx, vw - cx) * 2) - mechaSize(vw) / 2, vw);
  }

  /**
   * 坞内容不受 max-width 限制时的自然宽度（折行换算与间距修正的基准）。
   * 临时清空 maxWidth 实测再恢复——拖拽松手归类时调用（顺手刷新 naturalW 缓存）。
   * @returns {number}
   */
  function naturalWidth() {
    if (!dockEl) return 0;
    var prev = dockEl.style.maxWidth;
    dockEl.style.maxWidth = 'none';
    var w = dockEl.getBoundingClientRect().width || 0;
    dockEl.style.maxWidth = prev;
    naturalW = w;
    return w;
  }

  /**
   * 归一几何：合法 anchor 直接用；非法/缺省（含旧存档 {dx}/{xRatio}）按坞中心当前所在位置
   * 归类到三带。bottomRatio 缺省/非法时回默认，按 80px 边距 clamp。
   * @param {object} g {anchor,leftGap,rightGap,bottomRatio,edgeW}（兼容旧 {dx}/{xRatio}/{缺 edgeW}）
   * @returns {{anchor:string, leftGap:number, rightGap:number, bottomRatio:number, edgeW:number}}
   */
  function clampGeom(g) {
    var vp = viewport();
    var vw = vp.w;
    var vh = vp.h;
    var b = Number(g && g.bottomRatio);
    if (!(b > 0 && b < 1)) b = DOCK_BOTTOM_RATIO;
    b = Math.max(80 / vh, Math.min(1 - 80 / vh, b));
    var w = dockSize().w;
    var maxGap = Math.max(0, vw - w);
    var anchor = g && g.anchor;
    if (anchor === 'left') {
      return {
        anchor: 'left',
        leftGap: Math.max(0, Math.min(maxGap, Number(g.leftGap) || 0)),
        rightGap: 0,
        bottomRatio: b,
        edgeW: clampEdgeW(g.edgeW, vw),
      };
    }
    if (anchor === 'right') {
      return {
        anchor: 'right',
        leftGap: 0,
        rightGap: Math.max(0, Math.min(maxGap, Number(g.rightGap) || 0)),
        bottomRatio: b,
        edgeW: clampEdgeW(g.edgeW, vw),
      };
    }
    if (anchor === 'center')
      return { anchor: 'center', leftGap: 0, rightGap: 0, bottomRatio: b, edgeW: 0 };
    // 旧存档迁移：{dx}=中轴像素差、{xRatio}=左边比例 → 换出中心 x 再按三带归类
    var cx = NaN;
    if (g && typeof g.dx === 'number' && isFinite(g.dx)) cx = vw / 2 + g.dx;
    else {
      var r = Number(g && g.xRatio);
      if (r > 0 && r < 1) cx = r * vw;
    }
    if (cx >= 0) return classifyGeom(cx, b);
    return { anchor: 'center', leftGap: 0, rightGap: 0, bottomRatio: b, edgeW: 0 };
  }

  /**
   * 按坞中心 x 归类到三带（拖拽结束 / 旧存档迁移共用）：
   * 落点中心在左 1/3 → 左带（存坞左缘距屏幕左边距）；右 1/3 → 右带；中间带 → 贴中线。
   * 贴边形态同时定折行宽度 edgeW = 坞中心到最近屏幕边的距离×2（越靠边越窄，
   * 4 图标 3+1 → 2+2 → 1×4 连续折行）。
   * @param {number} cx 坞中心 x（视口坐标）
   * @param {number} [b] bottomRatio（缺省沿用当前 geom）
   * @returns {{anchor:string, leftGap:number, rightGap:number, bottomRatio:number, edgeW:number}}
   */
  function classifyGeom(cx, b) {
    var vw = viewport().w;
    var bottomRatio = b != null ? b : geom.bottomRatio;
    var n = cx / vw;
    if (!(n < BAND_SPLIT) && !(n > 1 - BAND_SPLIT))
      return { anchor: 'center', leftGap: 0, rightGap: 0, bottomRatio: bottomRatio, edgeW: 0 };
    var edgeW = dragEdgeW(cx, vw);
    // 坞宽 = min(折行宽度, 内容自然宽)：间距按实际落脚中心换算（左缘/右缘距屏幕边）
    var w = Math.min(edgeW, naturalWidth() || edgeW);
    var gap = Math.max(0, Math.min(vw - w, Math.min(cx, vw - cx) - w / 2));
    if (n < BAND_SPLIT) {
      return {
        anchor: 'left',
        leftGap: gap,
        rightGap: 0,
        bottomRatio: bottomRatio,
        edgeW: edgeW,
      };
    }
    return {
      anchor: 'right',
      leftGap: 0,
      rightGap: gap,
      bottomRatio: bottomRatio,
      edgeW: edgeW,
    };
  }

  /**
   * 按当前几何计算坞中心 x：贴左/贴右按存档的边距与坞实际宽度换算（贴边时坞边=视口边，
   * 整坞可见），中带贴中线+右微偏（避开小地图右上角）；resize 时按新视口重算——
   * 贴边的保持贴边、居中的保持居中。视口宽与坞宽由调用方实测后传入，避免重复布局读。
   * @param {number} vw 视口宽
   * @param {number} w 坞实际宽
   * @returns {number}
   */
  function anchorLeft(vw, w) {
    var half = w / 2;
    var maxGap = Math.max(0, vw - w);
    var left;
    if (geom.anchor === 'left') {
      left = Math.max(0, Math.min(maxGap, geom.leftGap)) + half;
    } else if (geom.anchor === 'right') {
      left = vw - Math.max(0, Math.min(maxGap, geom.rightGap)) - half;
    } else {
      left = vw / 2 + CENTER_OFFSET_PX;
    }
    return Math.max(half, Math.min(left, vw - half));
  }

  /**
   * 计算并应用 dock 锚点：水平按三带锚点（拖拽中直接跟指针），竖直按中心距底部 bottomRatio。
   * 形态由折行宽度驱动：拖拽中随指针实时渐变（越靠边越窄，3+1→2+2→1×N 柔性折行）；
   * 停靠后贴边用存档 edgeW、居中回 46vw。
   * 宽度走 rAF 缓动（kickWidthAnim）——折行收窄像滑动过渡而非瞬跳；位置仍即时跟指针。
   * snap=true 时不播动画直接贴合（resize 用：缩放手势期间宽度滑动是纯开销）。
   * 默认位置依据用户截图核对：坞底边紧贴原生快捷入口行「机甲/签到/修理」上沿，不遮挡按钮。
   */
  function placeDock(snap) {
    if (!dockEl || coveredState) return;
    applyMechaSize(); // 先定尺寸再算折行/居中（小屏收缩后自然宽同步变化）
    var vp = viewport();
    lastVp = { w: vp.w, h: vp.h };
    var vw = vp.w;
    // 折行宽度目标：拖拽中随指针、停靠后贴边用存档 edgeW、居中回 46vw（像素值与 CSS 一致）
    var target = Math.round(vw * 0.46);
    if (drag) target = dragEdgeW(drag.cx, vw);
    else if (geom.anchor !== 'center') target = clampEdgeW(geom.edgeW, vw);
    if (snap) {
      if (animRaf) {
        cancelAnimationFrame(animRaf);
        animRaf = 0;
      }
      animW = target;
      animTarget = target;
      applyDockW();
    } else {
      kickWidthAnim(target);
    }
    applyDockPos(vp);
  }

  /**
   * 宽度目标驱动：目标变化时确保追随动画在飞（不重起——速度连续，拖拽中目标每帧变化
   * 也只是改终点，坞宽像被拖着滑动）。首帧（animW 未初始化）直接取目标不播动画。
   * @param {number} target 目标折行宽度（px）
   */
  function kickWidthAnim(target) {
    if (animW < 0) {
      animW = target;
      animTarget = target;
      applyDockW();
      return;
    }
    if (target === animTarget) return;
    animTarget = target;
    if (!animRaf) {
      animLast = performance.now();
      animRaf = requestAnimationFrame(stepWidthAnim);
    }
  }

  /**
   * 一帧宽度追随：指数逼近（缓出收尾）+ 恒速上限（滑动主体），按 dt 积分不按帧。
   * 每次目标变化不重置进度，拖拽中宽度持续限速跟随指针——级联折行被拉成滑动而非瞬跳。
   * @param {number} ts rAF 时间戳（performance.now() 同基准）
   */
  function stepWidthAnim(ts) {
    animRaf = 0;
    var now = typeof ts === 'number' ? ts : performance.now();
    var dt = Math.min(0.05, Math.max(0.001, (now - animLast) / 1000));
    animLast = now;
    if (naturalW > 0 && animTarget < naturalW && animW > naturalW) {
      // 目标低于内容自然宽：animW 从大于自然宽的一侧直接贴到自然宽——该段 maxWidth
      // 不改变渲染色（被内容宽盖住），否则限速滑动会先在不可见段白跑、延迟可感知的收窄
      animW = naturalW;
    } else if (naturalW > 0 && animTarget > naturalW && animW >= naturalW) {
      // 对称：目标与当前值都在自然宽之上（渲染都是自然宽），直接贴齐目标，不空转不可见帧
      animW = animTarget;
    }
    var diff = animTarget - animW;
    var step = diff * (1 - Math.exp(-WIDTH_ANIM_K * dt));
    var maxStep = WIDTH_ANIM_SPEED * dt;
    if (step > maxStep) step = maxStep;
    else if (step < -maxStep) step = -maxStep;
    animW += step;
    if (Math.abs(animTarget - animW) < 0.5) animW = animTarget;
    else animRaf = requestAnimationFrame(stepWidthAnim);
    applyDockW();
    applyDockPos();
  }

  /** 应用折行宽度到 maxWidth（只写变化值） */
  function applyDockW() {
    if (!dockEl) return;
    var mw = Math.round(animW) + 'px';
    if (dockEl.style.maxWidth !== mw) dockEl.style.maxWidth = mw;
  }

  /** 按当前实测尺寸定位坞（拖拽跟指针、停靠跟锚点；竖直 clamp 用实际半高防出屏）。
   * vp 由调用方传入（同一拍只读一次视口），坞尺寸在此单次实测后复用给 anchorLeft。 */
  function applyDockPos(vp) {
    if (!dockEl) return;
    vp = vp || viewport();
    var vw = vp.w;
    var vh = vp.h;
    var size = dockSize();
    var half = size.w / 2;
    var halfH = size.h / 2;
    var left = drag ? drag.cx : anchorLeft(vw, size.w);
    var top = vh - vh * geom.bottomRatio;
    left = Math.max(half, Math.min(left, vw - half));
    top = Math.max(halfH + 8, Math.min(top, vh - halfH - 8));
    var mw = Math.round(animW) + 'px';
    if (
      lastAnchor &&
      lastAnchor.mw === mw &&
      Math.abs(lastAnchor.left - left) < 1 &&
      Math.abs(lastAnchor.top - top) < 1
    ) {
      return;
    }
    lastAnchor = { left: left, top: top, mw: mw };
    dockEl.style.left = Math.round(left) + 'px';
    dockEl.style.top = Math.round(top) + 'px';
    dockEl.style.transform = 'translate(-50%, -50%)';
    if (confirm) positionPop();
  }

  /**
   * 拖拽开始：记录起点与起始几何。
   * 刻意不 setPointerCapture：捕获会把 pointerup 目标重定向到坞自身，随后合成 click 的目标
   * 变成坞（而非图标 button），图标 click 监听不触发（点击全部失效，无任何日志）。
   * 拖拽期间由 window 级 move/up 监听兜住（见 show()）；未拖拽时行为等同普通点击。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragDown(ev) {
    if (!dockEl) return;
    if (drag) return; // 已有一根手指在拖：忽略后续指针
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    var r = dockEl.getBoundingClientRect();
    var cx = r.left + r.width / 2;
    drag = {
      sx: ev.clientX,
      sy: ev.clientY,
      cxStart: cx,
      cx: cx,
      gb: geom.bottomRatio,
      moved: false,
      pid: ev.pointerId,
    };
  }

  /**
   * 拖拽移动：位移超阈值才算拖拽；水平跟指针像素（placeDock 读 drag.cx），
   * 竖直换算成「距底部比例」。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragMove(ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    var dx = ev.clientX - drag.sx;
    var dy = ev.clientY - drag.sy;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      dockEl.classList.add('dragging');
    }
    var vh = viewport().h;
    drag.cx = drag.cxStart + dx;
    geom.bottomRatio = drag.gb - dy / vh;
    placeDock();
  }

  /**
   * 拖拽结束：按落点中心归入三带（左/中/右吸附）、clamp、吃掉随后合成的 click、
   * 交上层持久化（拖拽本身不算点击）。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragUp(ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    var moved = drag.moved;
    var cx = drag.cx;
    drag = null;
    if (dockEl) dockEl.classList.remove('dragging');
    if (!moved) return;
    suppressClick = true;
    if (suppressTimer) clearTimeout(suppressTimer);
    suppressTimer = setTimeout(function () {
      suppressTimer = 0;
      suppressClick = false;
    }, 150);
    geom = clampGeom(classifyGeom(cx));
    lastAnchor = null;
    placeDock();
    onGeomChange({
      anchor: geom.anchor,
      leftGap: geom.leftGap,
      rightGap: geom.rightGap,
      bottomRatio: geom.bottomRatio,
      edgeW: geom.edgeW,
    });
  }

  /**
   * 拖拽被系统取消（触控被接管/指针丢失）：竖直回退到拖拽前（水平丢弃 drag.cx 即回锚点位），不落盘。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragCancel(ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    geom.bottomRatio = drag.gb;
    drag = null;
    if (dockEl) dockEl.classList.remove('dragging');
    lastAnchor = null;
    placeDock();
  }

  /** 确认气泡定位：锚在 dock 右侧（视口内 clamp），跟随 dock 重摆 */
  function positionPop() {
    if (!popEl || !confirm || !dockEl) return;
    var dr = dockEl.getBoundingClientRect();
    var pr = popEl.getBoundingClientRect();
    var vp = viewport();
    var left = Math.min(dr.right + 12, vp.w - pr.width - 8);
    var top = Math.max(8, Math.min(dr.top, vp.h - pr.height - 8));
    popEl.style.left = Math.round(Math.max(8, left)) + 'px';
    popEl.style.top = Math.round(top) + 'px';
  }

  /** 单台机甲的渲染数据（环比例/颜色/角标形态） */
  function ringView(m, nowSec) {
    var state = m.state;
    var ratio = 1;
    if (state === 5) {
      var remain = Math.max(0, (m.cureCd || 0) - nowSec);
      var total = m.ringTotal > 0 ? m.ringTotal : 600;
      ratio = total > 0 ? Math.min(1, remain / total) : 1;
    } else if (state === 4 && m.hpRatio >= 0) {
      // 出征血量：armyNum 比值（分母=同一 march 首见数量）；无账本（-1）保持满环
      ratio = Math.max(0, Math.min(1, m.hpRatio));
    }
    return {
      ratio: ratio,
      color: RING_COLOR[state] || '#9aa4ad',
      damaged: state === 5,
      marching: state === 4,
    };
  }

  /** 应用环与角标（tick 每拍调用；脏检查后只写在变的值） */
  function applyRing(m, nowSec) {
    var n = nodes[m.mechaId];
    if (!n) return;
    var rv = ringView(m, nowSec);
    var off = (RING_C * (1 - Math.max(0, Math.min(1, rv.ratio)))).toFixed(1);
    if (off !== n.off) {
      n.off = off;
      n.fill.setAttribute('stroke-dashoffset', off);
    }
    if (rv.color !== n.color) {
      n.color = rv.color;
      n.fill.setAttribute('stroke', rv.color);
    }
    if (rv.damaged !== n.damaged) {
      n.damaged = rv.damaged;
      n.el.classList.toggle('damaged', rv.damaged);
    }
    var kind = '';
    if (rv.marching) kind = 'march';
    else if (rv.damaged) kind = m.repairOptions && m.repairOptions.length ? 'fix' : 'fixoff';
    var title = '';
    if (kind === 'march')
      title = m.hpRatio >= 0 ? '出征中 · 血量 ' + Math.round(m.hpRatio * 100) + '%' : '出征中';
    else if (kind === 'fix') title = '可维修';
    else if (kind === 'fixoff') title = '暂无维修手段';
    if (kind !== n.badgeKind) {
      n.badgeKind = kind;
      if (kind === 'march') {
        n.badge.className = 'badge march';
        n.badge.innerHTML = MARCH_SVG;
      } else if (kind === 'fix') {
        n.badge.className = 'badge fix';
        n.badge.innerHTML = WRENCH_SVG;
      } else if (kind === 'fixoff') {
        n.badge.className = 'badge fix off';
        n.badge.innerHTML = WRENCH_SVG;
      } else {
        n.badge.className = 'badge';
        n.badge.innerHTML = '';
      }
      n.badgeTitle = null;
    }
    if (title !== n.badgeTitle) {
      n.badgeTitle = title;
      n.badge.title = title;
    }
  }

  /**
   * 载入图标（dataURL；失败露名字首字，tick 退避补试；retry 路径不落 heroIcon 失败缓存）。
   * dataURL 先由游离 Image 解码验证，成功后才把 disc 的文字占位换成 <img>——引擎产物偶发
   * 解码失败/空帧时，坏图绝不顶掉首字占位（真机曾出现空图覆盖文字的「黑圆」实证 20261208）。
   */
  function loadIcon(m, disc) {
    var path = m.iconPath || '';
    if (!path) return;
    iconTries[m.mechaId] = (iconTries[m.mechaId] || 0) + 1;
    heroIcon.load(
      path,
      function (url) {
        if (!url) {
          iconRetryAt[m.mechaId] = Date.now() + ICON_RETRY_MS; // 失败退避，tick 补试
          if (!iconWarned[m.mechaId]) {
            iconWarned[m.mechaId] = true;
            log.warn('mecha icon load failed. mechaId=%s;path=%s', m.mechaId, path);
          }
          return;
        }
        iconRetryAt[m.mechaId] = 0;
        var probe = new Image(); // dataURL 解码验证（同一 URL 浏览器缓存命中，代价可忽略）
        probe.onload = function () {
          var cur = nodes[m.mechaId];
          if (!cur || cur.disc !== disc || !disc.isConnected) return;
          if (cur.iconPath !== path) return; // 路径已更新，旧结果作废
          var img = cur.img;
          if (!img) {
            img = document.createElement('img');
            img.alt = '';
            img.draggable = false;
            cur.img = img;
          }
          if (!img.parentNode) {
            disc.innerHTML = ''; // 解码通过才替换文字占位
            disc.appendChild(img);
          }
          img.src = url;
          cur.imgPath = path; // 记成功路径：retryIcon 据此停试（路径变更后仍会补试）
        };
        probe.onerror = function () {
          iconRetryAt[m.mechaId] = Date.now() + ICON_RETRY_MS;
          if (!iconWarned[m.mechaId]) {
            iconWarned[m.mechaId] = true;
            log.warn('mecha icon decode failed. mechaId=%s;path=%s', m.mechaId, path);
          }
        };
        probe.src = url;
      },
      { retry: true },
    );
  }

  /**
   * 图标失败补试：资源包晚就绪（未进过机库）时首载失败，tick 每 5s 补试至上限；
   * 成功后替换名字首字占位（已成功/已到上限则 no-op）。
   * @param {object} m 机甲投影
   */
  function retryIcon(m) {
    var n = nodes[m.mechaId];
    if (!n) return;
    if (n.img && n.imgPath === (m.iconPath || '')) return; // 当前路径已成功挂载
    if ((iconTries[m.mechaId] || 0) >= ICON_MAX_TRIES) return;
    if (Date.now() < (iconRetryAt[m.mechaId] || 0)) return;
    loadIcon(m, n.disc);
  }

  /** 新建一台机甲的节点（只建一次，后续只改属性） */
  function buildMechaEl(m) {
    var el = document.createElement('button');
    el.type = 'button';
    el.className = 'mecha';
    el.dataset.id = String(m.mechaId);
    el.setAttribute('aria-label', m.name + '（' + stateText(m.state) + '）');
    el.innerHTML =
      '<svg class="ring" viewBox="0 0 56 56" aria-hidden="true">' +
      '<circle class="bg" cx="28" cy="28" r="' +
      RING_R +
      '"></circle>' +
      '<circle class="fill" cx="28" cy="28" r="' +
      RING_R +
      '" ' +
      'stroke-dasharray="' +
      RING_C.toFixed(2) +
      '" stroke-dashoffset="0"></circle></svg>' +
      '<span class="disc">' +
      esc(m.name.charAt(0) || '?') +
      '</span>' +
      '<span class="badge" aria-hidden="true"></span>';
    var disc = el.querySelector('.disc');
    el.addEventListener('click', function () {
      if (suppressClick) return; // 刚拖拽完的合成 click 不触发图标
      var cur = findMecha(m.mechaId);
      if (!cur) return;
      if (cur.state === 5) onRepairClick(cur);
      else onIdleClick(cur);
    });
    nodes[m.mechaId] = {
      el: el,
      fill: el.querySelector('.fill'),
      disc: disc,
      badge: el.querySelector('.badge'),
      iconPath: m.iconPath || '',
      img: null,
      imgPath: '',
      off: '',
      color: '',
      badgeKind: '',
      badgeTitle: null,
      damaged: false,
    };
    loadIcon(m, disc);
    return el;
  }

  /** @param {number} id @returns {object|undefined} */
  function findMecha(id) {
    for (var i = 0; i < mechas.length; i++) {
      if (mechas[i].mechaId === id) return mechas[i];
    }
    return undefined;
  }

  /** 转义文本节点（名字/文案进 innerHTML 前兜底） */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** 状态 → 中文（toast/aria 用） */
  function stateText(state) {
    if (state === 3) return '可战';
    if (state === 4) return '出征中';
    if (state === 5) return '损坏';
    if (state === 2) return '不可战';
    return '未开放';
  }

  /**
   * 维修手段选项（确认气泡列全部四类，不可用置灰——用户拍板四种都做，
   * 置灰保留可见性，让用户知道路径存在但当前缺资源/未开）。
   * @param {object} rep repairers 快照
   * @returns {object[]} {key, kind, label, sub, disabled, skillId?, itemId?, skinId?}
   */
  function buildOptions(rep) {
    var out = [];
    if (!rep) return out;
    (rep.skills || []).forEach(function (s) {
      out.push({
        key: 'skill:' + s.skillId,
        kind: 'skill',
        skillId: s.skillId,
        label: s.name || '修理技能 ' + s.skillId,
        sub: '剩余 ' + s.times + ' 次',
        disabled: !(s.times > 0),
      });
    });
    var c = rep.castle || {};
    out.push({
      key: 'castle',
      kind: 'castle',
      skinId: c.skinId || 0,
      label: '城防技能',
      sub: c.active ? '可用' : '未生效',
      disabled: !c.active,
    });
    var g = rep.grail || { times: 0 };
    out.push({
      key: 'grail',
      kind: 'grail',
      label: '圣杯修复',
      sub: '剩余 ' + (g.times || 0) + ' 次',
      disabled: !(g.times > 0),
    });
    (rep.items || []).forEach(function (it) {
      out.push({
        key: 'item:' + it.itemId,
        kind: 'item',
        itemId: it.itemId,
        label: it.name || '道具 ' + it.itemId,
        sub: '持有 ' + it.amount,
        disabled: !(it.amount > 0),
      });
    });
    return out;
  }

  /** @type {string[]} 自动修复手段默认顺序（面板 autoOrder 未同步时的兜底：可再生优先，
   * 圣杯期额度次之，齐套一次性修理技能兜底） */
  var AUTO_KIND_ORDER = ['castle', 'item', 'grail', 'skill'];

  /** @type {string[]} 运行时自动手段顺序（index 经 update 同步面板配置，顺序即优先级） */
  var autoKindOrder = AUTO_KIND_ORDER.slice();
  /** @type {Object<string, boolean>} 不参与自动的手段 kind 集合（面板 autoOff） */
  var autoKindOff = Object.create(null);

  /**
   * 自动首选手段：按面板配置顺序取第一个可用项（跳过未勾选参与的 kind）。
   * @param {object[]} options buildOptions 产物
   * @returns {object|null} 无可用手段时 null（气泡退手动列表展示置灰项）
   */
  function pickAutoOption(options) {
    for (var k = 0; k < autoKindOrder.length; k++) {
      var kind = autoKindOrder[k];
      if (autoKindOff[kind]) continue;
      for (var i = 0; i < options.length; i++) {
        if (options[i].kind === kind && !options[i].disabled) return options[i];
      }
    }
    return null;
  }

  /**
   * 渲染确认气泡：auto 模式只显示「将使用」摘要（手动列表折叠，点「手动选择」展开）；
   * manual 模式显示原四手段列表自行挑选。打开时与选中变化时重绘。
   * @param {number} nowSec 服务器秒
   */
  function renderPop(nowSec) {
    if (!popEl || !confirm) return;
    var m = confirm.mecha;
    var remain = Math.max(0, (m.cureCd || 0) - nowSec);
    var sel = confirm.selected;
    var body;
    if (confirm.manual) {
      body =
        '<div class="opts" role="radiogroup" aria-label="维修手段">' +
        confirm.options
          .map(function (o) {
            var checked = sel && sel.key === o.key;
            return (
              '<button type="button" class="opt" role="radio" aria-checked="' +
              (checked ? 'true' : 'false') +
              '" data-key="' +
              esc(o.key) +
              '"' +
              (o.disabled ? ' disabled' : '') +
              '><span class="nm">' +
              esc(o.label) +
              '</span><span class="cnt">' +
              esc(o.sub) +
              '</span></button>'
            );
          })
          .join('') +
        '</div>';
    } else {
      body =
        '<div class="auto">将使用：<b>' +
        esc(sel ? sel.label : '暂无可用手段') +
        '</b>' +
        (sel ? ' · ' + esc(sel.sub) : '') +
        '</div>';
    }
    popEl.innerHTML =
      '<div class="tt">维修「' +
      esc(m.name) +
      '」</div>' +
      '<div class="sub">剩余 ' +
      fmtRemain(remain) +
      ' · ' +
      (confirm.manual ? '手动选择，不自动换手段' : '自动择优，被拒自动换下一种') +
      '</div>' +
      body +
      '<div class="acts">' +
      '<button type="button" class="link">' +
      (confirm.manual ? '收起列表' : '手动选择') +
      '</button>' +
      '<button type="button" class="cancel">取消</button>' +
      '<button type="button" class="ok"' +
      (sel ? '' : ' disabled') +
      '>确认维修</button></div>';
    popSubEl = popEl.querySelector('.sub');
    popEl.querySelectorAll('.opt').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.dataset.key;
        for (var i = 0; i < confirm.options.length; i++) {
          if (confirm.options[i].key === key && !confirm.options[i].disabled) {
            confirm.selected = confirm.options[i];
            break;
          }
        }
        renderPop(nowSec);
      });
    });
    var link = popEl.querySelector('.link');
    if (link) {
      link.addEventListener('click', function () {
        confirm.manual = !confirm.manual;
        renderPop(nowSec);
      });
    }
    var cancel = popEl.querySelector('.cancel');
    if (cancel) cancel.addEventListener('click', closePop);
    var ok = popEl.querySelector('.ok');
    if (ok) {
      ok.addEventListener('click', function () {
        if (!confirm || !confirm.selected) return;
        var mechaArg = confirm.mecha;
        var option = confirm.selected;
        var mode = confirm.manual ? 'manual' : 'auto';
        closePop();
        onSubmit(mechaArg, option, mode);
      });
    }
  }

  /**
   * 打开确认气泡。
   * @param {object} mechaArg 目标机甲（update 投影）
   * @param {number} nowSec 服务器秒
   */
  function openPop(mechaArg, nowSec) {
    var options = buildOptions(repairers);
    if (!options.length) {
      toast('暂无可用维修手段');
      return;
    }
    var auto = pickAutoOption(options);
    // 默认自动模式直接选中首选；四种手段全不可用时退手动列表（置灰项可见，确认按钮禁用）
    confirm = { mecha: mechaArg, options: options, selected: auto, manual: !auto };
    popEl.hidden = false;
    renderPop(nowSec);
    positionPop();
  }

  /** 关闭确认气泡 */
  function closePop() {
    confirm = null;
    popSubEl = null;
    if (popEl) {
      popEl.hidden = true;
      popEl.innerHTML = '';
    }
  }

  /** 惰性建 DOM：host + shadow + dock/pop/toast，一次绑好 resize */
  function build() {
    host = document.createElement('div');
    host.id = 'pocketcc-mecha-dock-host';
    host.style.cssText =
      'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<style>' +
      STYLE +
      '</style>' +
      '<div class="dock" role="toolbar" aria-label="机甲坞"></div>' +
      '<div class="pop" role="dialog" aria-label="维修确认" hidden></div>' +
      '<div class="toast" role="status" aria-live="polite"></div>';
    dockEl = root.querySelector('.dock');
    popEl = root.querySelector('.pop');
    toastEl = root.querySelector('.toast');
    // 拖拽（整个坞可拖，>4px 才算）：down 在坞内感知，move/up/cancel 走 window 级——
    // 不 setPointerCapture（捕获会把 pointerup 目标重定向到坞，图标 click 全部失效，见 onDragDown）
    dockEl.addEventListener('pointerdown', onDragDown);
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragUp);
    window.addEventListener('pointercancel', onDragCancel);
    // 拖拽结束后的第一次 click 在捕获阶段吃掉（防拖完误触图标）
    dockEl.addEventListener(
      'click',
      function (ev) {
        if (!suppressClick) return;
        ev.stopPropagation();
        ev.preventDefault();
      },
      true,
    );
    // Escape 关闭确认气泡（焦点在气泡内时生效，不打扰游戏全局快捷键）
    popEl.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        closePop();
      }
    });
    document.body.appendChild(host);
    window.addEventListener('resize', onViewportChange);
    if (coveredState) host.style.display = 'none';
    placeDock();
  }

  /** 视口变化：合并到单 rAF（缩放/拖窗口会连发事件），视口没变直接跳过；重摆时不播折行滑动 */
  function onViewportChange() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(function () {
      resizeRaf = 0;
      if (!dockEl || coveredState) return;
      var vp = viewport();
      if (vp.w === lastVp.w && vp.h === lastVp.h) return;
      lastAnchor = null;
      placeDock(true);
    });
  }

  /**
   * 全量刷新数据（重建差异节点）。
   * @param {object} state {mechas, repairers, now}
   */
  function update(state) {
    if (!host) return;
    // 自动手段顺序/参与集（面板配置，index 每次 refresh 同步）：顺序即自动首选优先级
    if (Array.isArray(state.autoOrder) && state.autoOrder.length) {
      autoKindOrder = state.autoOrder.slice();
    }
    autoKindOff = Object.create(null);
    if (Array.isArray(state.autoOff)) {
      state.autoOff.forEach(function (k) {
        autoKindOff[k] = 1;
      });
    }
    var prevById = Object.create(null);
    var i;
    for (i = 0; i < mechas.length; i++) prevById[mechas[i].mechaId] = mechas[i];
    mechas = (state.mechas || []).map(function (m) {
      var merged = Object.assign({}, m);
      var prev = prevById[m.mechaId];
      merged.repairOptions = m.repairOptions || (prev ? prev.repairOptions : null) || [];
      return merged;
    });
    repairers = state.repairers || null;
    var nowSec = Number(state.now) || 0;

    // 同步节点：新增/删除（顺序按投影顺序）
    var seen = Object.create(null);
    var frag = document.createDocumentFragment();
    mechas.forEach(function (m) {
      seen[m.mechaId] = 1;
      var n = nodes[m.mechaId];
      var el;
      if (!n) {
        el = buildMechaEl(m);
      } else {
        el = n.el;
        el.setAttribute('aria-label', m.name + '（' + stateText(m.state) + '）');
        // 图标只在路径实质变化（如皮肤更换）时重载；损坏态不切图（靠 grayscale 滤镜）
        if (m.iconPath && m.iconPath !== n.iconPath) {
          n.iconPath = m.iconPath;
          loadIcon(m, n.disc);
        }
        if (m.name && !n.img) {
          n.disc.textContent = m.name.charAt(0) || '?';
        }
      }
      frag.appendChild(el);
    });
    Object.keys(nodes).forEach(function (id) {
      if (!seen[id]) {
        var n = nodes[id];
        if (n.el.parentNode) n.el.parentNode.removeChild(n.el);
        delete nodes[id];
        delete iconRetryAt[id];
        delete iconTries[id];
        delete iconWarned[id];
      }
    });
    dockEl.appendChild(frag);
    // 隐藏期间不实测自然宽（display:none 下测到 0 会污染缓存；恢复时 setCovered 补测）
    if (!coveredState) naturalWidth(); // 刷新内容自然宽缓存（图标数变化后 stepWidthAnim 穿透用）

    // 环/角标
    mechas.forEach(function (m) {
      applyRing(m, nowSec);
    });
    // 气泡目标状态更新（机甲列表可能已变）
    if (confirm) {
      var cur = findMecha(confirm.mecha.mechaId);
      if (!cur || cur.state !== 5) closePop();
      else {
        confirm.mecha = cur;
        // 资源快照可能已变（推送/上一发维修）：重建选项，保留仍可用的原选择，否则回落自动首选
        var prevKey = confirm.selected && confirm.selected.key;
        confirm.options = buildOptions(repairers);
        confirm.selected = null;
        for (var oi = 0; oi < confirm.options.length; oi++) {
          var o = confirm.options[oi];
          if (o.key === prevKey && !o.disabled) {
            confirm.selected = o;
            break;
          }
        }
        if (!confirm.selected && !confirm.manual) confirm.selected = pickAutoOption(confirm.options);
        renderPop(nowSec);
      }
    }
    if (!coveredState) placeDock();
  }

  /**
   * 每秒 tick：只刷新环比例与气泡剩余时间（不重建 DOM）。
   * @param {number} nowSec 服务器秒
   */
  function tick(nowSec) {
    if (!host) return;
    mechas.forEach(function (m) {
      applyRing(m, nowSec);
      retryIcon(m);
    });
    if (confirm) {
      var target = confirm.mecha;
      var remain = Math.max(0, (target.cureCd || 0) - nowSec);
      if (popSubEl && popSubEl.isConnected)
        popSubEl.textContent =
          '剩余 ' +
          fmtRemain(remain) +
          ' · ' +
          (confirm.manual ? '手动选择，不自动换手段' : '自动择优，被拒自动换下一种');
    }
    // 视口未变不重摆：地图滚轮缩放等高频渲染期每秒省一次布局读
    if (!coveredState) {
      var vp = viewport();
      if (vp.w !== lastVp.w || vp.h !== lastVp.h) placeDock();
    }
  }

  /**
   * 轻提示（2.4s 自动消失）。
   * @param {string} msg 文案
   * @param {boolean} [isErr] 异常态（橙边）
   */
  function toast(msg, isErr) {
    if (!toastEl) return;
    toastEl.textContent = String(msg == null ? '' : msg);
    toastEl.classList.toggle('err', !!isErr);
    toastEl.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = 0;
      if (toastEl) toastEl.classList.remove('on');
    }, 2400);
  }

  /** 显示（幂等） */
  function show() {
    if (!host) build();
    placeDock();
  }

  /**
   * 原生浮层在场时整坞隐藏/恢复（邮件/活动/系统确认框等面板打开时让位）。
   * 隐藏：关掉维修确认气泡 + host display:none（整坞含气泡/toast 一起消失）；
   * 恢复：清除隐藏、重测自然宽（隐藏期间 DOM 不可测，缓存会停在 0）、清锚点缓存后重摆。
   * @param {boolean} hide true=隐藏（有原生浮层盖在画布上）
   */
  function setCovered(hide) {
    var v = !!hide;
    if (v === coveredState) return;
    coveredState = v;
    if (!host) return;
    if (v) {
      closePop();
      host.style.display = 'none';
      return;
    }
    host.style.display = '';
    naturalWidth();
    lastAnchor = null;
    placeDock();
  }

  /**
   * 应用外部几何（run 时从存储恢复）：非法/缺省值由 clampGeom 归一（旧 {dx}/{xRatio} 存档自动归类迁移）。
   * @param {object} g {anchor,leftGap,rightGap,bottomRatio}
   */
  function setGeom(g) {
    geom = clampGeom(g);
    lastAnchor = null;
    placeDock();
  }

  /** 销毁：摘 host、清监听与缓存（pause 调用） */
  function destroy() {
    closePop();
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = 0;
    }
    if (suppressTimer) {
      clearTimeout(suppressTimer);
      suppressTimer = 0;
    }
    if (resizeRaf) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    drag = null;
    suppressClick = false;
    if (animRaf) {
      cancelAnimationFrame(animRaf);
      animRaf = 0;
    }
    animW = -1;
    animTarget = -1;
    animLast = 0;
    naturalW = 0;
    mechaPx = -1;
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragUp);
    window.removeEventListener('pointercancel', onDragCancel);
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    root = null;
    dockEl = null;
    popEl = null;
    toastEl = null;
    nodes = Object.create(null);
    iconRetryAt = Object.create(null);
    iconTries = Object.create(null);
    iconWarned = Object.create(null);
    mechas = [];
    repairers = null;
    lastAnchor = null;
    coveredState = false;
  }

  /**
   * 打开维修确认（供上层在点击损坏机甲时调用）。
   * @param {object} m 目标机甲
   * @param {number} nowSec 服务器秒
   */
  function requestConfirm(m, nowSec) {
    openPop(m, nowSec);
  }

  return {
    show: show,
    destroy: destroy,
    update: update,
    tick: tick,
    toast: toast,
    setGeom: setGeom,
    setCovered: setCovered,
    requestConfirm: requestConfirm,
    closeConfirm: closePop,
  };
}
