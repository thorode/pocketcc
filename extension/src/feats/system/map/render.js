/**
 * 自建全图渲染层（单 canvas 多「逻辑层」顺序绘制，省 DOM、控开销）。
 *   底图层：terrain 离屏色块图（1px/cell），drawImage 等比缩放贴入；
 *   实体层：store 里的点，离屏缓存成一张 1px/cell 的点图，仅在数据/筛选变化时重建（主渲染只 drawImage）；
 *   雷达层：扫描动效组合——覆盖范围发光描边 + 已扫块余晖拖尾 + 整行滑过的雷达扫波（尾带+亮线）+
 *           起扫块虚线框十字标记；扫波前跨块边线才释放该块数据显示。逐帧轻绘。
 * 交互：滚轮以光标为锚缩放、指针拖拽平移；宽度优先模式下最小缩放（zoom=1）整图刚好铺满显示区域
 *       （格子随视口长宽拉宽），放大后保持同一格子形状可平移查看细节；扫描中换行自动纵向跟随
 *       当前扫描行（用户拖拽后让位，复位/重新开扫恢复）。
 *       点击（非拖拽）某格 → cell 反算 → cellToGame → nav.flyTo 复用原生导航（只读+发包红线，不改游戏数据）。
 *
 * 布局口径：正交 cell 网格（每 cell 一方格），非等距菱形——色块抽象图够用且点击命中零歧义；
 * 跳转所需 game 坐标由 coord.cellToGame 精确给出，与本布局是否等距无关。
 */
import { createLog } from '../../../core/log.js';
import { nav } from '../../../core/game-api.js';
import { SERVER, CELL_ASPECT, cellToGame } from '../../../core/map.js';
import { SCAN_GRID, classifyPoint, playerPass, GRID_STYLE } from './map-meta.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=MAPRENDER） */
const log = createLog('MAPRENDER');

/** @type {number} 实体点屏幕半径（CSS px，不随缩放变化，保证始终可读且为正圆） */
const ENTITY_DOT_R = 2.6;

/** @type {number} 最大放大倍率（相对全图铺满基准） */
const MAX_ZOOM = 12;
/** @type {number} 最小缩放下限：宽度优先模式下 zoom=1 即整图铺满显示区域（含图外 padding 区） */
const MIN_ZOOM = 1;

export class MapView {
  /**
   * @param {HTMLCanvasElement} canvas 目标画布
   * @param {import('./store.js').MapStore} store 实体数据源
   * @param {{cols?:number, rows?:number, fitWidth?:boolean, onPick?:(cellX:number,cellY:number)=>void, onCtxPick?:(i:number,j:number,cellX:number,cellY:number)=>void, onViewChange?:(v:{zoom:number,panX:number,panY:number})=>void}} [opts]
   */
  constructor(canvas, store, opts) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.store = store;
    this.cols = (opts && opts.cols) || SERVER.cols;
    this.rows = (opts && opts.rows) || SERVER.rows;
    /** @type {boolean} 宽度优先铺满：地图高度按比例保留，容器较矮时上下裁剪 */
    this._fitWidth = !!(opts && opts.fitWidth);
    this.onPick = (opts && opts.onPick) || null;
    /** @type {?Function} 右键命中块回调 (i,j,cellX,cellY)（选起扫块用） */
    this.onCtxPick = (opts && opts.onCtxPick) || null;
    /** @type {?Function} 视图缩放/平移变化回调（驱动工具栏按钮可用态） */
    this.onViewChange = (opts && opts.onViewChange) || null;
    /** @type {{cx:number,cy:number}|null} 选中的地图格（定位环 + 十字标记） */
    this.selectedPoint = null;
    /** @type {?Set<string>} 当前 A/B 列表筛选后的点位（null=旧调用不限制） */
    this.allowedPoints = null;
    /** @type {?Set<string>} 允许展示的细分类 key（null=不限制已分类点） */
    this.enabledSubs = null;
    /** @type {boolean} 是否展示未归入 FILTER_TREE 的 pointType（「其他」灰色兜底，修隐形 bug） */
    this.showOther = false;
    /** @type {{selfPid:number,selfAid:number,selfServer:number}} 细分类归属判定基准（Number，勿 |0 截断） */
    this._ctx = { selfPid: 0, selfAid: 0, selfServer: 0 };
    /** @type {?number} 当前视角桶（只看该区采到的点；null=不过滤，视角号取不到时的降级） */
    this.activeVk = null;
    /** @type {?Set<number>} 显示点类型白名单（找玩家/找飞船分页各只看自己的类型；null=不限制） */
    this.pointTypes = null;
    /** @type {string} 归属筛选模式：all/self/ally/enemy/none */
    this.ownerMode = 'all';
    /** @type {number} 本人 pid（归属分类基准，Number 不 |0 截断） */
    this.selfPid = 0;
    /** @type {number} 本人联盟 aid */
    this.selfAid = 0;
    /** @type {string} 护盾过滤模式：'off'不限 / 'has'有盾 / 'none'无盾（仅玩家城池，见 map-meta.playerPass） */
    this.shieldMode = 'off';
    /** @type {?number} 护盾过滤剩余上限（ms）；仅 shieldMode='has' 下生效，null=不限 */
    this.shieldMs = null;
    /** @type {?number} 玩家等级下限（含）：非 null 时只留 e.level ≥ 此值的城池；null=不限（见 map-meta.playerPass） */
    this.levelMin = null;
    /** @type {boolean} 是否绘制坐标网格/刻度/边界（可读性关键层，默开） */
    this.showGrid = !(opts && opts.showGrid === false);
    /** @type {HTMLCanvasElement|null} 地形底图 */
    this.terrainCanvas = null;
    /** @type {HTMLCanvasElement|null} 实体点离屏缓存 */
    this.entityCanvas = null;
    /** @type {boolean} 实体层是否需重建 */
    this._entityDirty = true;
    // 视图变换
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    /** @type {{cx:number,cy:number,cw:number,ch:number,i:number,j:number}|null} 当前扫描块（cell 矩形 + 块网格下标），雷达高亮用 */
    this.curBlock = null;
    /** @type {?{i:number,j:number}} 起扫块（右键选中的块网格下标，准星标记） */
    this.startBlock = null;
    /** @type {number} 块停留时长 ms（扫波速度初始基准，由 setDwell 注入；运行中被实测 EMA 接管） */
    this._dwellMs = 2700;
    /** @type {number} 实测块间隔 EMA（ms，含网络 RTT+dwell）——扫波速度自适应真实节奏 */
    this._blockEma = 0;
    /** @type {number} 上一块到达时刻（间隔测量） */
    this._lastBlockAt = 0;
    /** @type {number} 扫波行号（块网格行 j；-1=未扫） */
    this._waveRow = -1;
    /** @type {number} 扫波推进量（行内块数连续值，恒向目标匀速追赶，不因单块网络慢而驻停） */
    this._waveFrac = 0;
    /** @type {number} 扫波目标推进量（行内已完成块数，块到达即 +1） */
    this._targetFrac = 0;
    /** @type {number} 扫波上一动画帧时刻（dt 积分用） */
    this._waveLastT = 0;
    /** @type {number} 已释放显示的整块数（波前跨块边线才标脏重建实体层：数据在波扫过后才现身） */
    this._waveShown = 0;
    /** @type {Array<{i:number,j:number,t:number}>} 近几个完成块（余晖拖尾，按时长自动过期） */
    this._trail = [];
    /** @type {{nx:number,ny:number,gw:number,gh:number,offY:number}} 扫描网格几何（定标固定格，game 单位），由 setGrid 注入 */
    this._gg = (opts && opts.grid) || SCAN_GRID;
    /** @type {number} 扫描块网格列/行数（主网格=此网格，与块对齐） */
    this.gridNx = this._gg.nx;
    this.gridNy = this._gg.ny;
    /** @type {boolean} 扫描进行中（决定是否逐帧脉动动画） */
    this.scanning = false;
    // reduced-motion 门控（2.3.3，与 panel-css 的 @media 范式同源）：系统要求减少动效时
    // 扫波不再逐帧追赶/余晖不再播，改为块到达即静态 snap（数据更新仍由事件驱动重绘）
    /** @type {boolean} 是否处于减少动效偏好 */
    this._reduceMotion = false;
    /** @type {MediaQueryList|null} reduced-motion 媒体查询（destroy 时解绑 change 监听） */
    this._motionMql = null;
    /** @type {?Function} reduced-motion 偏好变化回调 */
    this._onMotionPref = null;
    try {
      this._motionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
      this._reduceMotion = this._motionMql.matches;
      this._onMotionPref = () => {
        this._reduceMotion = this._motionMql.matches;
        if (this._reduceMotion) this._waveFrac = this._targetFrac; // 切到 reduce：波前立即对齐进度
        this.invalidate();
      };
      this._motionMql.addEventListener('change', this._onMotionPref);
    } catch (e) {}
    /** @type {number|null} rAF 句柄 */
    this._raf = null;
    /** @type {number} 上次动画帧时刻；扫描态限帧 30fps，给列表与游戏主线程留出余量。 */
    this._lastDrawAt = 0;
    /** @type {{x:number,y:number,moved:boolean}|null} 拖拽态 */
    this._drag = null;
    /** @type {Map<number,{x:number,y:number}>} 活跃指针（双指捏合缩放用） */
    this._pointers = new Map();
    /** @type {{dist:number,zoom:number,panX:number,panY:number,mid:{x:number,y:number}}|null} 捏合起始快照 */
    this._pinch = null;
    /** @type {boolean} 扫描中是否让视口纵向跟随当前扫描行（用户手动拖拽后让位，fit/重新开扫复位） */
    this._followScan = true;
    /** @type {number} CSS 像素宽/高 */
    this._w = 0;
    this._h = 0;
    /** @type {number} 设备像素比（resize 时记录，实体屏幕缓存用） */
    this._dpr = 1;
    /** @type {string} 上次实体缓存对应的视图签名（缩放/平移/尺寸），变化即重建 */
    this._viewSig = '';
    /** @type {HTMLCanvasElement|null} 地形+网格静态缓存，扫描动画不再逐帧重画矢量网格。 */
    this._baseCanvas = null;
    /** @type {string} 静态层签名；空表示尚未缓存。 */
    this._baseSig = '';
    this._bind();
    /** 调试句柄：控制台可经 canvas.__pcmap 拿到实时 MapView（与 window.pocketcc 调试面同风格） */
    try {
      canvas.__pcmap = this;
    } catch (e) {}
  }

  // ── 视图变换（world=cell 单位 ↔ screen=CSS 像素） ──

  /** @returns {number} 每 cell 纵向像素：宽度优先模式下 zoom=1 即全图高度适配，放大按此基准 */
  _scale() {
    const sp = this._gridSpan();
    const widthFit = this._w / (this.cols * CELL_ASPECT);
    const heightFit = this._h / (sp.bot - sp.top);
    const base = this._fitWidth ? heightFit : Math.min(widthFit, heightFit);
    return base * this.zoom;
  }

  /**
   * 每 cell 横向像素：宽度优先模式下 zoom=1 即全图宽度适配，格子随视口长宽比例拉宽；
   * 放大后保持同一格子形状。
   * @returns {number}
   */
  _scaleX() {
    return this._fitWidth ? (this._w / this.cols) * this.zoom : this._scale() * CELL_ASPECT;
  }

  /** 扫描网格纵向范围（cell）：定标格超出地图边界的部分析出为图外 padding，视口/裁剪/绘制均按此完整展示 */
  _gridSpan() {
    const g = this._gg;
    return { top: Math.min(0, g.offY), bot: Math.max(this.rows, g.offY + g.ny * g.gh) };
  }

  /** world(cell) → screen(CSS px)：x/y 分别按横向/纵向缩放映射 */
  _w2s(wx, wy) {
    return {
      x: this._w / 2 + (wx - this.cols / 2) * this._scaleX() + this.panX,
      y: this._h / 2 + (wy - this.rows / 2) * this._scale() + this.panY,
    };
  }

  /** screen(CSS px) → world(cell)：x/y 分别按横向/纵向缩放反算 */
  _s2w(sx, sy) {
    return {
      x: (sx - this._w / 2 - this.panX) / this._scaleX() + this.cols / 2,
      y: (sy - this._h / 2 - this.panY) / this._scale() + this.rows / 2,
    };
  }

  /** 平移夹持：全图铺满态锁居中；放大后按地图矩形与视口差集限制平移 */
  _clampPan() {
    if (this.zoom <= MIN_ZOOM && !this._fitWidth) {
      this.panX = 0;
      this.panY = 0;
      return;
    }
    const sp = this._gridSpan();
    const halfW = (this.cols * this._scaleX()) / 2,
      halfH = ((sp.bot - sp.top) * this._scale()) / 2;
    const limX = Math.max(0, halfW - this._w / 2),
      limY = Math.max(0, halfH - this._h / 2);
    this.panX = Math.max(-limX, Math.min(limX, this.panX));
    this.panY = Math.max(-limY, Math.min(limY, this.panY));
  }

  // ── 生命周期 ──

  /**
   * 适配画布尺寸（DPR 感知）。容器尺寸变化时由 overlay 调用。
   * @param {number} cssW
   * @param {number} cssH
   */
  resize(cssW, cssH) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this._dpr = dpr;
    this._w = cssW;
    this._h = cssH;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.canvas.style.width = cssW + 'px';
    this.canvas.style.height = cssH + 'px';
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._clampPan(); // 尺寸变化后平移边界随之改变，先钳制避免越界留白
    this._notifyViewChange();
    this.invalidate();
  }

  /** 通知外部当前视图（缩放/平移）状态变化 */
  _notifyViewChange() {
    if (this.onViewChange) this.onViewChange({ zoom: this.zoom, panX: this.panX, panY: this.panY });
  }

  /** 设地形底图（null=降级纯色）；标脏重绘 */
  setTerrain(cv) {
    this.terrainCanvas = cv || null;
    this.invalidate();
  }

  /** 设筛选：enabledSubs=允许的细分类 key 集合（null=不限制已分类点）；showOther=是否显示未归类类型（灰色兜底） */
  setFilter(enabledSubs, showOther) {
    this.enabledSubs = enabledSubs || null;
    this.showOther = !!showOther;
    this._entityDirty = true;
    this.invalidate();
  }

  /**
   * 将地图实体限制为当前 A/B 列表的筛选结果；搜索/玩家筛选变化都走这里。
   * @param {Array<{cx:number,cy:number,k?:number}>|null} rows null=恢复旧调用方的不限制行为
   */
  setAllowedPoints(rows) {
    const next = rows == null ? null : new Set(rows.map((r) => this._pointKey(r)));
    const old = this.allowedPoints;
    // 详情/计时刷新常带来完全相同的位置集合；相同就不必重建实体层和请求动画帧。
    if (next && old && next.size === old.size) {
      let same = true;
      for (const key of next) {
        if (!old.has(key)) {
          same = false;
          break;
        }
      }
      if (same) return;
    } else if (next === old) return;
    this.allowedPoints = next;
    this._entityDirty = true;
    this.invalidate();
  }

  /** 列表行用 cx/cy，store 的 TileEntity 用 cellX/cellY；统一成同服同格键。 */
  _pointKey(e) {
    const k = e && e.k != null ? e.k : e && e.vk != null ? e.vk : 0;
    const x = e && e.cx != null ? e.cx : e && e.cellX;
    const y = e && e.cy != null ? e.cy : e && e.cellY;
    return String(k) + ':' + String(x) + ':' + String(y);
  }

  /** 设细分类归属判定基准（selfAid/selfServer 变化时重传，影响本区联盟/敌对/跨区归类） */
  setClassifyCtx(ctx) {
    if (!ctx) return;
    this._ctx = {
      selfPid: ctx.selfPid || 0,
      selfAid: ctx.selfAid || 0,
      selfServer: ctx.selfServer || 0,
    };
    this._entityDirty = true;
    this.invalidate();
  }

  /**
   * 设地图显示的点类型白名单（找玩家页=城池、找夺宝飞船页=飞船；null=不限制）。
   * 扫描入库只保留这两类点，白名单再按当前页二次收口。
   * @param {?Array<number>} types
   */
  setPointTypes(types) {
    const next = Array.isArray(types) && types.length ? new Set(types) : null;
    const old = this.pointTypes;
    if (!next && !old) return;
    if (next && old && next.size === old.size && [...next].every((t) => old.has(t))) return;
    this.pointTypes = next;
    this._entityDirty = true;
    this.invalidate();
  }

  /**
   * 设当前视角桶（按区切换显示内容）：vk>0 只看该桶点；null/0=不过滤（展示全部桶）。
   * @param {?number} vk 视角所在区服号
   */
  setActiveVk(vk) {
    const n = vk == null || !isFinite(vk) ? null : Number(vk) | 0;
    const next = n && n > 0 ? n : null;
    if (next === this.activeVk) return;
    this.activeVk = next;
    this._entityDirty = true;
    this.invalidate();
  }

  /** 设归属筛选：mode=all/self/ally/enemy/none；self={pid,aid} 本人身份（身份变化时重传） */
  setOwner(mode, self) {
    this.ownerMode = mode || 'all';
    if (self) {
      this.selfPid = self.pid || 0;
      this.selfAid = self.aid || 0;
    }
    this._entityDirty = true;
    this.invalidate();
  }

  /**
   * 设护盾过滤（仅玩家城池）：mode='has'有盾/'none'无盾/'off'不限；ms=剩余上限（仅 'has' 保留「剩余 ≤ ms」的城）。
   * 护盾随时间流逝会跨档，mode!='off' 时需业务层定时（每分钟）markEntitiesDirty 重建，否则结果僵住。
   * @param {string} mode
   * @param {?number} ms
   */
  setShieldFilter(mode, ms) {
    const m = mode === 'has' || mode === 'none' ? mode : 'off';
    const n = ms == null || !isFinite(ms) || ms < 0 ? null : Number(ms);
    this.shieldMode = m;
    this.shieldMs = m === 'has' ? n : null;
    this._entityDirty = true;
    this.invalidate();
  }

  /**
   * 设玩家等级下限（仅玩家城池）：min=null 不限；否则只保留 e.level ≥ min 的城池。
   * 与护盾同属「玩家筛选」（map-meta.playerPass）；等级不随时间变，无需定时重建。
   * @param {?number} min 等级下限（含）；null/非法=不限
   */
  setLevelFilter(min) {
    const n = min == null || !isFinite(min) || min < 0 ? null : Math.floor(Number(min));
    this.levelMin = n;
    this._entityDirty = true;
    this.invalidate();
  }

  /** 标实体层脏（scanner 每块入库后调用） */
  markEntitiesDirty() {
    this._entityDirty = true;
    this.invalidate();
  }

  /**
   * 设当前扫描块（cell 矩形 + 块网格下标 i/j）：扫描中同时测块间隔 EMA、推进扫波目标、推入余晖。
   * i/j 使高亮可吸附到主网格线；onBlock 每块调一次即可。
   */
  setCurrentBlock(cx, cy, cw, ch, i, j) {
    const now = Date.now();
    this.curBlock = { cx, cy, cw, ch, i, j };
    if (this.scanning && Number.isFinite(i) && Number.isFinite(j)) {
      // 实测块间隔（网络 RTT + dwell 全含）EMA → 扫波速度自适应真实节奏，块边不再驻停等待
      const dur = now - this._lastBlockAt;
      if (this._lastBlockAt && dur > 100 && dur < 10000)
        this._blockEma = this._blockEma ? this._blockEma * 0.75 + dur * 0.25 : dur;
      this._lastBlockAt = now;
      const nx = Math.max(1, this.gridNx | 0);
      if (j !== this._waveRow) {
        this._waveRow = j;
        this._waveFrac = 0;
        this._waveShown = 0;
        this._entityDirty = true;
        this._followScanRow(j);
      } // 换行：冲刷上行未释放数据；蛇形行尾与下行起点同侧，x 几乎不动
      this._targetFrac = j & 1 ? nx - i : i + 1; // 目标=行内已完成块数（向西行自右端起计）
      this._trail.push({ i, j, t: now });
      if (this._trail.length > 5) this._trail.shift();
    }
    this.invalidate();
  }

  /** 设块停留时长（扫波速度初始基准；global-map 用 dwellMs+jitter/2 注入，运行中由实测 EMA 接管） */
  setDwell(ms) {
    if (ms > 0) {
      this._dwellMs = ms;
      if (!this._blockEma) this._blockEma = ms;
    }
  }

  /** 设起扫块标记（{i,j} 块网格下标；null=清） */
  setStartBlock(b) {
    this.startBlock =
      b && Number.isFinite(b.i) && Number.isFinite(b.j) ? { i: b.i | 0, j: b.j | 0 } : null;
    this.invalidate();
  }

  /** 设选中定位标记（cell 坐标；null=清） */
  setSelectedPoint(cx, cy) {
    const ok = Number.isFinite(cx) && Number.isFinite(cy);
    this.selectedPoint = ok ? { cx: cx | 0, cy: cy | 0 } : null;
    this.invalidate();
  }

  /** cell 坐标 → 所属扫描块网格下标（夹到合法范围） */
  blockIndexAt(cellX, cellY) {
    const g = this._gg;
    const i = Math.max(0, Math.min(g.nx - 1, Math.floor(cellX / (g.gw / 2))));
    const j = Math.max(0, Math.min(g.ny - 1, Math.floor((cellY - g.offY) / g.gh)));
    return { i, j };
  }

  /**
   * 扫描换行时把视口纵向对到当前行：宽度优先模式下全图高于视口，不跟随则扫波常落在视口外。
   * 只在仍存在纵向裁剪（zoom 高于全图适配）且用户未手动拖拽（_followScan）时生效；
   * 换行才动作一次，不逐帧改视图。
   * @param {number} j 块网格行号
   */
  _followScanRow(j) {
    if (!this._followScan || !this._fitWidth || this.zoom <= MIN_ZOOM + 1e-6) return;
    const g = this._gg;
    const rowMid = g.offY + (j + 0.5) * g.gh;
    const prev = this.panY;
    this.panY = -(rowMid - this.rows / 2) * this._scale();
    this._clampPan();
    if (Math.abs(this.panY - prev) >= 0.5) this.invalidate();
  }

  /** 把指定格平移到画布中心（最小缩放整图铺满时已在视中，仅重绘） */
  recenter(cellX, cellY) {
    if (this.zoom > MIN_ZOOM + 1e-6) {
      this.panX = -((cellX + 0.5 - this.cols / 2) * this._scaleX());
      this.panY = -((cellY + 0.5 - this.rows / 2) * this._scale());
      this._clampPan();
    }
    this._notifyViewChange();
    this.invalidate();
  }

  /** 设扫描网格几何（定标固定格 {nx,ny,gw,gh,offY}，game 单位；主网格按此与扫描块对齐） */
  setGrid(g) {
    if (g && Number.isFinite(g.nx) && Number.isFinite(g.gw) && Number.isFinite(g.gh)) this._gg = g;
    this.gridNx = this._gg.nx;
    this.gridNy = this._gg.ny;
    this.invalidate();
  }

  /** 扫描态（true 时逐帧脉动动画） */
  setScanning(on) {
    const was = this.scanning;
    this.scanning = !!on;
    if (!this.scanning) {
      // 停扫：扫波/测速复位，实体层冲刷一次（末块数据不压箱），其余晖自然播完
      this._waveRow = -1;
      this._waveFrac = 0;
      this._targetFrac = 0;
      this._lastBlockAt = 0;
      this._blockEma = 0;
      this._waveLastT = 0;
      this._waveShown = 0;
      this._entityDirty = true;
    } else if (!was) {
      this._followScan = true; // 新一轮扫描恢复纵向跟随（覆盖上一轮用户拖拽造成的让位）
    }
    this.invalidate();
  }

  /** 请求一帧渲染（合并多次调用） */
  invalidate() {
    if (this._raf != null) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      const now = performance.now();
      if (
        !this._reduceMotion &&
        (this.scanning || this._trail.length) &&
        now - this._lastDrawAt < 30
      ) {
        this.invalidate();
        return;
      }
      this._lastDrawAt = now;
      this._draw();
    });
  }

  /**
   * 按倍率缩放（工具栏 +/− 用，屏幕中心为锚）。
   * @param {number} factor 每档倍率（如 1.3）
   */
  zoomBy(factor) {
    this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor));
    this._clampPan();
    this._notifyViewChange();
    this.invalidate();
  }

  /** 复位到「全图刚好铺满显示区域」（最小缩放、平移清零） */
  fit() {
    this.zoom = MIN_ZOOM;
    this.panX = 0;
    this.panY = 0;
    this._followScan = true; // 复位视图 = 重新接受扫描行跟随
    this._notifyViewChange();
    this.invalidate();
  }

  /** 切换坐标网格显隐（工具栏「网格」按钮用） @returns {boolean} 切换后状态 */
  toggleGrid() {
    this.showGrid = !this.showGrid;
    this.invalidate();
    return this.showGrid;
  }

  /** 停止渲染循环 */
  destroy() {
    if (this._raf != null) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    if (this._motionMql && this._onMotionPref) {
      try {
        this._motionMql.removeEventListener('change', this._onMotionPref);
      } catch (e) {}
      this._motionMql = null;
      this._onMotionPref = null;
    }
    this._unbind();
  }

  // ── 绘制 ──

  _draw() {
    const ctx = this.ctx;
    if (!ctx || !this._w) return;
    ctx.imageSmoothingEnabled = true; // 草地底/实体圆点缩放保持平滑（网格为矢量线不受影响）

    const tl = this._w2s(0, 0);
    const s = this._scale();
    const wpx = this.cols * this._scaleX(),
      hpx = this.rows * s;

    // 1+2) 静态地形与网格按视图签名缓存；扫描逐帧动画只合成位图，不重复描数百条格线。
    const baseSig = this._baseSigNow();
    let baseChanged = baseSig !== this._baseSig;
    if (this._baseCanvas && this._baseCanvas._terrain !== this.terrainCanvas) baseChanged = true;
    if (!this._baseCanvas || baseChanged) {
      const dpr = this._dpr || 1;
      let base = this._baseCanvas;
      if (
        !base ||
        base.width !== Math.round(this._w * dpr) ||
        base.height !== Math.round(this._h * dpr)
      ) {
        base = document.createElement('canvas');
        base.width = Math.round(this._w * dpr);
        base.height = Math.round(this._h * dpr);
      }
      base._terrain = this.terrainCanvas;
      const bc = base.getContext('2d');
      bc.setTransform(dpr, 0, 0, dpr, 0, 0);
      bc.clearRect(0, 0, this._w, this._h);
      bc.fillStyle = '#0c0f14';
      bc.fillRect(0, 0, this._w, this._h);
      bc.imageSmoothingEnabled = true;
      if (this.terrainCanvas) bc.drawImage(this.terrainCanvas, tl.x, tl.y, wpx, hpx);
      else {
        bc.fillStyle = '#41603a';
        bc.fillRect(tl.x, tl.y, wpx, hpx);
      }
      this._drawGrid(bc, s, tl);
      this._baseCanvas = base;
      this._baseSig = baseSig;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this._baseCanvas, 0, 0);
    ctx.restore();

    // 3) 实体层（屏幕空间正圆点，按视图签名缓存；缩放/平移/数据变化才重建）
    const sig = this._viewSigNow();
    if (this._entityDirty || sig !== this._viewSig) this._rebuildEntities();
    if (this.entityCanvas) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.entityCanvas, 0, 0);
      ctx.restore();
    }

    // 4) 雷达层
    this._drawRadar(ctx, s, tl);

    // 续帧：扫描中，或尚有余晖拖尾在播（停扫后动画自然收束，由过期修剪后停止）
    // reduced-motion 时不续帧：扫波静态 snap，重绘只由块到达/交互事件驱动
    if (!this._reduceMotion && (this.scanning || this._trail.length)) this.invalidate();
  }

  /** 当前视图签名（缩放/平移/尺寸）——变化即需重建实体屏幕缓存 */
  _viewSigNow() {
    return (
      this.zoom.toFixed(4) +
      '|' +
      this.panX.toFixed(1) +
      '|' +
      this.panY.toFixed(1) +
      '|' +
      this._w +
      'x' +
      this._h
    );
  }

  /** 静态层签名：视图/DPR/尺寸/网格几何/显隐任一变化都必须重绘底图。 */
  _baseSigNow() {
    const g = this._gg;
    return (
      this._viewSigNow() +
      '|dpr=' +
      this._dpr +
      '|' +
      this.cols +
      'x' +
      this.rows +
      '|grid=' +
      [g.nx, g.ny, g.gw, g.gh, g.offY].join(',') +
      ':' +
      String(this.showGrid)
    );
  }

  /** 重建实体点：屏幕空间正圆点（固定像素半径，随视图缩放/平移重排，视口外剔除） */
  _rebuildEntities() {
    const dpr = this._dpr || 1;
    const W = Math.max(1, Math.round(this._w * dpr));
    const H = Math.max(1, Math.round(this._h * dpr));
    let cv = this.entityCanvas;
    if (!cv || cv.width !== W || cv.height !== H) {
      cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      this.entityCanvas = cv;
    }
    const c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, this._w, this._h);
    const R = ENTITY_DOT_R;
    const TAU = Math.PI * 2;
    const now = Date.now(); // 护盾跨档判据的基准时刻（本轮重建共用，避免逐点取时）
    // A/B 列表已自行完成搜索与筛选；列表作用域开启后，图例/护盾/归属筛选不再二次隐藏结果。
    const listScoped = this.allowedPoints != null;
    // 单桶驻留：entitiesInRange/pointAt 均以 loadedVk 归属守卫，查询必须用驻留桶；
    // 视角桶只在两者一致时作冗余校验（切桶窗口期以驻留桶为准，避免整图突然打空）。
    const vk =
      this.store.loadedVk != null ? this.store.loadedVk : this.activeVk != null ? this.activeVk : 0;
    const checkVk = this.activeVk != null && this.activeVk === vk ? this.activeVk : null;
    let candidates = this.store.entities.values();
    if (listScoped && typeof this.store.pointAt === 'function') {
      // 列表已限制为最多 500 个目标：按坐标逐点反查，绘制成本与扫描桶总量无关。
      candidates = [];
      for (const key of this.allowedPoints) {
        const parts = key.split(':');
        if (parts.length !== 3) continue;
        const e = this.store.pointAt(vk, Number(parts[1]), Number(parts[2]));
        if (e && this._pointKey(e) === key) candidates.push(e);
      }
    } else if (typeof this.store.entitiesInRange === 'function') {
      // 非列表作用域保留视口矩形查询；测试替身缺少 pointAt 时也走此兼容路径。
      const margin = R + 1;
      const tl = this._s2w(-margin, -margin);
      const br = this._s2w(this._w + margin, this._h + margin);
      candidates = this.store.entitiesInRange(
        vk,
        Math.floor(tl.x),
        Math.floor(tl.y),
        Math.ceil(br.x - tl.x),
        Math.ceil(br.y - tl.y),
      );
    }
    for (const e of candidates) {
      // 类型白名单先于一切筛选：当前页只画自己的目标类型（野怪/资源等不显示）
      if (this.pointTypes && !this.pointTypes.has(Number(e.pointType))) continue;
      if (listScoped && !this.allowedPoints.has(this._pointKey(e))) continue;
      if (!listScoped && checkVk != null) {
        // 视角桶冗余校验：旧档无 vk 时退按点自身服号，都无则 0
        const evk = e.vk != null ? e.vk : e.k != null ? e.k : 0;
        if (evk !== checkVk) continue;
      }
      if (
        !listScoped &&
        !playerPass(
          e,
          { shieldMode: this.shieldMode, shieldMs: this.shieldMs, levelMin: this.levelMin },
          now,
        )
      )
        continue; // 玩家筛选：护盾有/无+剩余上限 & 等级≥（未开启时全放）
      const sub = classifyPoint(e, this._ctx);
      let color;
      if (sub) {
        if (!listScoped && this.enabledSubs && !this.enabledSubs.has(sub.key)) continue;
        color = sub.color;
      } else {
        if (!listScoped && !this.showOther) continue; // 未归类类型：仅在开启「其他」时显示（灰色），否则隐形
        color = '#8a93a6';
      }
      if (!listScoped && this.ownerMode !== 'all') {
        // 归属分类：self/ally/enemy/none
        const oid = e.oid,
          aid = e.aid;
        const owned = oid != null && oid !== 0;
        let cls;
        if (owned && oid === this.selfPid) cls = 'self';
        else if (aid != null && this.selfAid && aid === this.selfAid) cls = 'ally';
        else if (owned) cls = 'enemy';
        else cls = 'none';
        if (cls !== this.ownerMode) continue;
      }
      const p = this._w2s(e.cellX + 0.5, e.cellY + 0.5);
      if (p.x < -R || p.y < -R || p.x > this._w + R || p.y > this._h + R) continue;
      c.fillStyle = color;
      c.beginPath();
      c.arc(p.x, p.y, R, 0, TAU);
      c.fill();
    }
    this._entityDirty = false;
    this._viewSig = this._viewSigNow();
  }

  /**
   * 屏幕空间绘网格：主网格=扫描块网格（nx×ny 均分全图，与扫描块/高亮对齐）、次网格=块内逐轴等分，末尾画全图边框。
   * 均分保证无右边/下边不均裁切格；x 按横向缩放（视口长宽比例）绘制；不标坐标数字。
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} s 每 cell 垂直像素
   * @param {{x:number,y:number}} tl 世界 (0,0) 的屏幕坐标
   */
  _drawGrid(ctx, s, tl) {
    if (!this.showGrid) return;
    const cols = this.cols,
      rows = this.rows;
    const sx = this._scaleX(),
      sy = s;
    const wpx = cols * sx,
      hpx = rows * sy;
    const g = this._gg,
      nx = g.nx,
      ny = g.ny;
    const bwpx = (g.gw / 2) * sx,
      bhpx = g.gh * sy; // 定标块像素（列宽 game/2 cell）
    const topY = tl.y + g.offY * sy; // 行 0 顶边（offY<0：在地图上方，属图外 padding，照常绘制）
    const sp = this._gridSpan();
    const gy0 = tl.y + sp.top * sy,
      ghPx = (sp.bot - sp.top) * sy; // 网格矩形（含向外 padding）
    ctx.save();
    ctx.beginPath();
    ctx.rect(tl.x, gy0, wpx, ghPx);
    ctx.clip(); // 裁剪到网格范围：格线完整，不再被图边切短
    // 次网格：块内逐轴等分（份数使间距≥minPx），固定格距 → 全图均匀
    const subW = Math.max(1, Math.floor(bwpx / GRID_STYLE.minPx));
    const subH = Math.max(1, Math.floor(bhpx / GRID_STYLE.minPx));
    if (subW > 1 || subH > 1) {
      ctx.strokeStyle = GRID_STYLE.minor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (subW > 1)
        for (let i = 0; i < nx; i++) {
          for (let k = 1; k < subW; k++) {
            const x = Math.round(tl.x + (i + k / subW) * bwpx) + 0.5;
            ctx.moveTo(x, gy0);
            ctx.lineTo(x, gy0 + ghPx);
          }
        }
      if (subH > 1)
        for (let j = 0; j < ny; j++) {
          for (let k = 1; k < subH; k++) {
            const y = Math.round(topY + (j + k / subH) * bhpx) + 0.5;
            ctx.moveTo(tl.x, y);
            ctx.lineTo(tl.x + wpx, y);
          }
        }
      ctx.stroke();
    }
    // 主网格=扫描块网格（nx×ny 定标固定格，x 向 7 列恰好铺满，y 向首末行完整画到图外 padding 区）
    ctx.strokeStyle = GRID_STYLE.major;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < nx; i++) {
      const x = Math.round(tl.x + i * bwpx) + 0.5;
      ctx.moveTo(x, gy0);
      ctx.lineTo(x, gy0 + ghPx);
    }
    for (let j = 1; j < ny; j++) {
      const y = Math.round(topY + j * bhpx) + 0.5;
      ctx.moveTo(tl.x, y);
      ctx.lineTo(tl.x + wpx, y);
    }
    ctx.stroke();
    ctx.restore();
    // 全图边框
    ctx.save();
    ctx.strokeStyle = GRID_STYLE.border;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(tl.x, tl.y, wpx, hpx);
    ctx.restore();
  }

  /** 块网格下标 i/j → 屏幕矩形（与 _drawGrid 同一套定标固定格几何；首末行可探出地图，由调用方裁剪） */
  _blockRectPx(i, j, s, tl) {
    const g = this._gg;
    const bwpx = (g.gw / 2) * this._scaleX(),
      bhpx = g.gh * s;
    return {
      x: tl.x + Math.max(0, Math.min(g.nx - 1, i)) * bwpx,
      y: tl.y + g.offY * s + Math.max(0, Math.min(g.ny - 1, j)) * bhpx,
      w: bwpx,
      h: bhpx,
    };
  }

  /** 雷达动效层：发光覆盖框 + 余晖拖尾 + 整行滑过的雷达扫波 + 起扫块十字标记 */
  _drawRadar(ctx, s, tl) {
    const sx = this._scaleX();
    const cols = this.cols,
      rows = this.rows;
    const now = Date.now();
    // 全层裁到网格矩形（含向外 padding）：定标格首末行完整可见，块高亮/拖尾/扫波与格线同一裁剪界
    const sp = this._gridSpan();
    ctx.save();
    ctx.beginPath();
    ctx.rect(tl.x, tl.y + sp.top * s, cols * sx, (sp.bot - sp.top) * s);
    ctx.clip();
    // 1) 覆盖范围（驻留桶 bound，与实体查询同源）发光描边；尚无数据时默认按全图范围出边框（边框常驻可见）
    const metaVk =
      this.store.loadedVk != null ? this.store.loadedVk : this.activeVk != null ? this.activeVk : 0;
    const b = this.store.bucketMeta(metaVk).bound;
    const hasBound = isFinite(b.minX) && isFinite(b.maxX) && b.maxX > b.minX && b.maxY > b.minY;
    {
      const minX = hasBound ? Math.max(0, b.minX) : 0,
        minY = hasBound ? Math.max(0, b.minY) : 0;
      const maxX = hasBound ? Math.min(cols, b.maxX) : cols,
        maxY = hasBound ? Math.min(rows, b.maxY) : rows;
      if (maxX > minX && maxY > minY) {
        ctx.save();
        ctx.shadowColor = 'rgba(120,180,255,.7)';
        ctx.shadowBlur = 4;
        ctx.strokeStyle = hasBound ? 'rgba(120,180,255,.4)' : 'rgba(120,180,255,.28)';
        ctx.lineWidth = 1;
        ctx.strokeRect(tl.x + minX * sx, tl.y + minY * s, (maxX - minX) * sx, (maxY - minY) * s);
        ctx.restore();
      }
    }
    // 2) 已扫块余晖拖尾（1.2s 内 alpha .12→0，过期即剪；reduced-motion 时不播淡出动画）
    while (this._trail.length && now - this._trail[0].t > 1200) this._trail.shift();
    if (!this._reduceMotion)
      for (const tr of this._trail) {
        const k = 1 - (now - tr.t) / 1200;
        if (k <= 0) continue;
        const r = this._blockRectPx(tr.i, tr.j, s, tl);
        ctx.fillStyle = `rgba(90,200,255,${(0.12 * k).toFixed(3)})`;
        ctx.fillRect(r.x, r.y, r.w, r.h);
      }
    // 3) 雷达扫波：波前以「实测块间隔 EMA」为速度匀速追赶完成进度（偶数行→，奇数行←）。
    //    单块网络慢时波只是减速接近块边而非驻停卡死；网络快时持续前行不跳位，视觉全程丝滑。
    if (this.scanning && this._waveRow >= 0) {
      const g = this._gg;
      const nx = g.nx,
        ny = g.ny;
      const wpx = cols * sx;
      const bhpx = g.gh * s;
      const j = Math.max(0, Math.min(ny - 1, this._waveRow));
      const ry = Math.max(tl.y + sp.top * s, tl.y + g.offY * s + j * bhpx); // 裁剪界=网格顶（含 padding）
      const rh = Math.min(bhpx, tl.y + sp.bot * s - ry);
      if (rh > 0) {
        if (this._reduceMotion) {
          // 减少动效：波前直接对齐完成进度（静态 snap，不做 dt 积分追赶）
          this._waveFrac = this._targetFrac;
        } else {
          const dt = this._waveLastT ? Math.max(0, Math.min(250, now - this._waveLastT)) : 16;
          this._waveLastT = now;
          const period = Math.max(300, this._blockEma || this._dwellMs); // 波速 = 1 块 / 实测间隔
          const lag = this._targetFrac - this._waveFrac;
          if (lag > 0)
            this._waveFrac = Math.min(
              this._targetFrac,
              this._waveFrac + (dt / period) * (1 + Math.max(0, lag - 1) * 1.5),
            );
        }
        // 波前跨块边线才释放显示：已入库但未被波扫过的块暂藏在实体缓存外（不提前穿帮）
        const shown = Math.floor(this._waveFrac);
        if (shown > this._waveShown) {
          this._waveShown = shown;
          this._entityDirty = true;
          // reduce 时无续帧循环：实体层已标脏但本帧早于雷达层绘制，补一次重绘让数据即刻现身
          if (this._reduceMotion) this.invalidate();
        }
        const east = !(j & 1); // 蛇形推进方向：偶数行→（自左而右），奇数行←
        const p = Math.max(0, Math.min(nx, east ? this._waveFrac : nx - this._waveFrac)); // 推进量折为自西向东坐标
        const wx = tl.x + (p / nx) * wpx;
        // 当前行淡底（扫波所在行轻罩一层，提示正在扫哪行）
        ctx.fillStyle = 'rgba(90,180,255,.06)';
        ctx.fillRect(tl.x, ry, wpx, rh);
        // 尾带：波后方渐变辉光（宽度约为行宽的 8%，限幅 24~90px）
        const dir = east ? 1 : -1;
        const GW = Math.min(90, Math.max(24, wpx * 0.08));
        const grad = ctx.createLinearGradient(wx - dir * GW, 0, wx, 0);
        grad.addColorStop(0, 'rgba(110,225,255,0)');
        grad.addColorStop(0.7, 'rgba(110,225,255,.14)');
        grad.addColorStop(1, 'rgba(150,240,255,.40)');
        ctx.fillStyle = grad;
        ctx.fillRect(Math.min(wx, wx - dir * GW), ry, GW, rh);
        // 波前亮线（发光）
        ctx.save();
        ctx.shadowColor = 'rgba(140,235,255,.9)';
        ctx.shadowBlur = 8;
        ctx.strokeStyle = 'rgba(190,250,255,.95)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(wx, ry);
        ctx.lineTo(wx, ry + rh);
        ctx.stroke();
        ctx.restore();
      }
    } else if (this.curBlock) {
      // 非扫描态（暂停/静态展示）：保留普通整块框
      const cb = this.curBlock;
      let x, y, w, h;
      if (Number.isFinite(cb.i) && Number.isFinite(cb.j)) {
        const r = this._blockRectPx(cb.i, cb.j, s, tl);
        x = r.x;
        y = r.y;
        w = r.w;
        h = r.h;
      } else {
        const x0 = Math.max(0, Math.min(cols, cb.cx)),
          y0 = Math.max(0, Math.min(rows, cb.cy));
        const w0 = Math.min(cb.cw, cols - x0),
          h0 = Math.min(cb.ch, rows - y0);
        x = tl.x + x0 * sx;
        y = tl.y + y0 * s;
        w = w0 * sx;
        h = h0 * s;
      }
      if (w > 0 && h > 0) {
        ctx.fillStyle = 'rgba(90,180,255,.10)';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = 'rgba(120,200,255,.55)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, w, h);
      }
    }
    // 4) 起扫块标记：虚线块框 + 中心十字（品红，与扫描青色区分；无圆圈）
    if (this.startBlock) {
      const r = this._blockRectPx(this.startBlock.i, this.startBlock.j, s, tl);
      const col = 'rgba(255,122,217,.85)';
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
      ctx.restore();
      const cx0 = r.x + r.w / 2,
        cy0 = r.y + r.h / 2,
        CR = Math.min(14, Math.max(7, Math.min(r.w, r.h) * 0.18));
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx0 - CR * 1.7, cy0);
      ctx.lineTo(cx0 + CR * 1.7, cy0);
      ctx.moveTo(cx0, cy0 - CR * 1.7);
      ctx.lineTo(cx0, cy0 + CR * 1.7);
      ctx.stroke();
    }
    // 5) 选中定位环 + 十字（蓝白，与扫描青/起扫品红区分）
    if (this.selectedPoint) {
      const sp = this._w2s(this.selectedPoint.cx + 0.5, this.selectedPoint.cy + 0.5);
      ctx.save();
      ctx.shadowColor = 'rgba(98,168,255,.95)';
      ctx.shadowBlur = 10;
      ctx.fillStyle = 'rgba(98,168,255,.22)';
      ctx.strokeStyle = '#cfe6ff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = 'rgba(207,230,255,.9)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(sp.x - 14, sp.y);
      ctx.lineTo(sp.x - 9, sp.y);
      ctx.moveTo(sp.x + 9, sp.y);
      ctx.lineTo(sp.x + 14, sp.y);
      ctx.moveTo(sp.x, sp.y - 14);
      ctx.lineTo(sp.x, sp.y - 9);
      ctx.moveTo(sp.x, sp.y + 9);
      ctx.lineTo(sp.x, sp.y + 14);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#f2f8ff';
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore(); // 配对方法开头的地图矩形 clip
  }

  // ── 交互接线 ──

  _bind() {
    const localPt = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const dragUi = (on) => {
      const wrap = this.canvas.parentElement;
      if (wrap && wrap.classList) wrap.classList.toggle('is-dragging', !!on);
    };
    this._onWheel = (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left,
        sy = e.clientY - rect.top;
      const before = this._s2w(sx, sy);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.zoom * factor));
      // 以光标为锚：缩放后让 before 仍落在同一屏幕点（x 用横向缩放，与 _w2s 一致）
      this.panX = sx - this._w / 2 - (before.x - this.cols / 2) * this._scaleX();
      this.panY = sy - this._h / 2 - (before.y - this.rows / 2) * this._scale();
      this._clampPan();
      this._notifyViewChange();
      this.invalidate();
    };
    this._onDown = (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this._pointers.set(e.pointerId, localPt(e));
      try {
        this.canvas.setPointerCapture(e.pointerId);
      } catch (err) {}
      if (this._pointers.size === 1) {
        this._drag = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          moved: false,
          ox: this.panX,
          oy: this.panY,
        };
        this._pinch = null;
      } else if (this._pointers.size === 2) {
        const pts = Array.from(this._pointers.values());
        this._pinch = {
          dist: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
          zoom: this.zoom,
          panX: this.panX,
          panY: this.panY,
          mid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
        };
        this._drag = null;
        dragUi(false);
      }
    };
    this._onMove = (e) => {
      if (this._pointers.has(e.pointerId)) this._pointers.set(e.pointerId, localPt(e));
      if (this._pinch && this._pointers.size >= 2) {
        const pts = Array.from(this._pointers.values());
        const dist = Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
        const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        const cx = this._w / 2,
          cy = this._h / 2;
        const baseX = this._scaleX() / this.zoom,
          baseY = this._scale() / this.zoom;
        // 捏合起始中点下的世界坐标（以起始缩放/平移反算）
        const wx =
          (this._pinch.mid.x - cx - this._pinch.panX) / (baseX * this._pinch.zoom) + this.cols / 2;
        const wy =
          (this._pinch.mid.y - cy - this._pinch.panY) / (baseY * this._pinch.zoom) + this.rows / 2;
        const nz = Math.max(
          MIN_ZOOM,
          Math.min(MAX_ZOOM, this._pinch.zoom * (dist / this._pinch.dist)),
        );
        this.zoom = nz;
        this.panX = mid.x - cx - (wx - this.cols / 2) * baseX * nz;
        this.panY = mid.y - cy - (wy - this.rows / 2) * baseY * nz;
        this._followScan = false;
        this._clampPan();
        this._notifyViewChange();
        this.invalidate();
        return;
      }
      const d = this._drag;
      if (!d || e.pointerId !== d.id) return;
      const dx = e.clientX - d.x,
        dy = e.clientY - d.y;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        d.moved = true;
        dragUi(true);
        this._followScan = false; // 用户手动平移：本轮扫描不再抢视口
      }
      if (!d.moved) return;
      this.panX = d.ox + dx;
      this.panY = d.oy + dy;
      this._clampPan();
      this._notifyViewChange();
      this.invalidate();
    };
    this._onUp = (e) => {
      if (!this._pointers.has(e.pointerId)) return;
      this._pointers.delete(e.pointerId);
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch (err) {}
      if (this._pinch) {
        if (this._pointers.size < 2) {
          this._pinch = null;
          this._drag = null;
          dragUi(false);
          this._notifyViewChange();
        }
        return;
      }
      const d = this._drag;
      this._drag = null;
      dragUi(false);
      if (!d || d.id !== e.pointerId || d.moved) return; // 拖拽/捏合不算点击
      this._notifyViewChange();
      if (!this.onPick) return;
      const rect = this.canvas.getBoundingClientRect();
      const w = this._s2w(e.clientX - rect.left, e.clientY - rect.top);
      const cellX = Math.floor(w.x),
        cellY = Math.floor(w.y);
      if (cellX < 0 || cellY < 0 || cellX >= this.cols || cellY >= this.rows) return;
      this.onPick(cellX, cellY);
    };
    this._onCancel = (e) => {
      this._pointers.delete(e.pointerId);
      this._drag = null;
      this._pinch = null;
      dragUi(false);
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch (err) {}
      this._notifyViewChange();
    };
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
    this.canvas.addEventListener('pointerdown', this._onDown);
    this.canvas.addEventListener('pointermove', this._onMove);
    this.canvas.addEventListener('pointerup', this._onUp);
    this.canvas.addEventListener('pointercancel', this._onCancel);
    // 右键选起扫块：preventDefault 弹浏览器菜单；overlay 已拦冒泡不扰游戏
    this._onCtx = (e) => {
      e.preventDefault();
      if (!this.onCtxPick) return;
      const rect = this.canvas.getBoundingClientRect();
      const w = this._s2w(e.clientX - rect.left, e.clientY - rect.top);
      const cellX = Math.floor(w.x),
        cellY = Math.floor(w.y);
      if (cellX < 0 || cellY < 0 || cellX >= this.cols || cellY >= this.rows) return;
      const blk = this.blockIndexAt(cellX, cellY);
      this.onCtxPick(blk.i, blk.j, cellX, cellY);
    };
    this.canvas.addEventListener('contextmenu', this._onCtx);
  }

  _unbind() {
    this.canvas.removeEventListener('wheel', this._onWheel);
    this.canvas.removeEventListener('pointerdown', this._onDown);
    this.canvas.removeEventListener('pointermove', this._onMove);
    this.canvas.removeEventListener('pointerup', this._onUp);
    this.canvas.removeEventListener('pointercancel', this._onCancel);
    this.canvas.removeEventListener('contextmenu', this._onCtx);
  }

  /**
   * 点击某 cell → 反算 game 坐标 → nav.flyTo 跳转（复用原生导航）。
   * @param {number} cellX
   * @param {number} cellY
   * @param {number} [k] 服务器号
   * @param {number} [subMap]
   * @returns {{ok:boolean, err?:string}}
   */
  jumpToCell(cellX, cellY, k, subMap) {
    const g = cellToGame(cellX, cellY);
    const r = nav.flyTo({ x: g.x, y: g.y, z: k != null ? k : null, subMap, click: false });
    if (!r.ok)
      log.warn('flyTo failed. cell=(%d,%d) game=(%d,%d) err=%s', cellX, cellY, g.x, g.y, r.err);
    return r;
  }
}
