/**
 * 雷达扫图主控：把全图切成块、按蛇形逐块发 901、解析 pointList 入库、控节奏防限流。
 * 复用 core/drain（串行 + 条间休眠 + alive 闸门）——本器只提供 queue/process/interval/alive，
 * 节奏与单飞由 drain 兜底。红线：只发 901 拉数据（只读+发包），不改写游戏任何状态。
 *
 * 坐标口径：块矩形用 game 坐标（901 请求体 x/y/width/height 即 game 格数，见实录 §1「载荷坐标」）；
 * 蛇形推进 = 行内向东、隔行反向，逐行向南（与实录走位一致，天然减少相邻窗重叠）。
 * 服号 k：优先用调用方注入值，缺（0）则以首块应答回显的 k 兜底复用（serverId() 取不到时的自愈）。
 */
import { createLog } from '../../../core/log.js';
import { rejectText } from '../../../core/util.js';
import { createDrain } from '../../../core/drain.js';
import { worldMap } from '../../../core/game-api.js';
import { CMD_GET_WORLD_INFO, SERVER, CITY_POINT_TYPE } from '../../../core/map.js';
import { SCAN_GRID } from './map-meta.js';
import { mapStore } from './store.js';
import { TREASURE_SHIP_POINT_TYPE } from './ship-model.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=SCANNER） */
const log = createLog('SCANNER');

/** @type {number} 901 视口层级（高度）默认值：可被 cfg.viewLevel 覆盖（面板/工具栏 0~4 可调） */
const VIEW_LEVEL = 1;

/** @type {Set<number>} 地图面板服务的点类型（玩家城池 / 夺宝飞船）；野怪、资源等不显示也不落盘 */
const KEEP_POINT_TYPES = new Set([CITY_POINT_TYPE, TREASURE_SHIP_POINT_TYPE]);

/** @type {Array<object>} 待扫块队列（drain 逐条 shift） */
var queue = [];
/** @type {boolean} 扫描开关（drain alive 读它；stop 置否让当前循环在下一边界收手） */
var running = false;
/** @type {number} 已处理块数（进度分子） */
var doneCount = 0;
/** @type {number} 本轮总块数（进度分母） */
var totalCount = 0;
/** @type {number} 本轮生效的服务器号 k（start 时定，0 则首块应答兜底） */
var curK = 0;
/** @type {number} 本轮子服号 rid（v1 恒 0=本服主体） */
var curRid = 0;
/** @type {number} 本轮轮次号（store.beginRound 发放；块内清扫据此保留本轮已确认点） */
var curRound = 0;
/** @type {object|null} reactor ctx（取 net 底座） */
var ctxRef = null;
/** @type {object} 当前配置（start 注入，interval 热读 dwell/jitter） */
var cfg = { dwellMs: 2200, jitterMs: 500, viewLevel: VIEW_LEVEL };
/** @type {object} 生命周期钩子（onBlock/onProgress/onDone） */
var hooks = {};
/** @type {boolean} 当前块是否仍在处理（含 901 应答归并、块内清扫与进度钩子） */
var blockActive = false;
/** @type {object|null} 当前块发出的 901 请求体；供本端 req 事件按对象引用精确认领 */
var activeRequestBody = null;
/** @type {Array<function():void>} 等待当前块收手的定位请求 */
var idleWaiters = [];

/**
 * JSON.parse 兜底（901 应答 ret.data 可能是 JSON 字符串，也可能已是对象）
 * @param {*} s
 * @returns {*}
 */
function safeParse(s) {
  if (typeof s !== 'string' || !s) return s;
  try {
    return JSON.parse(s);
  } catch (e) {
    return s;
  }
}

/**
 * 构造块队列（定标固定格 SCAN_GRID）：每块同时携带 game 矩形（901 请求用）与 cell 矩形（渲染/高亮用）。
 * 缺省蛇形推进 = 行内向东、隔行反向，逐行向南；
 * 给定 startBlock{i,j} 则从该块**继续按蛇形顺序往下扫**：队列旋转到该块起始，
 * 扫到图尾后绕回地图开头补齐它之前的块（蛇形逐行邻接，推进天然连续）。
 * @param {{i:number,j:number}|null} [startBlock] 起扫块网格下标
 * @returns {object[]} 块数组（顺序即扫描顺序）
 */
export function buildBlockQueue(startBlock) {
  const { nx, ny, gw, gh, offY } = SCAN_GRID;
  const out = [];
  let order = 0;
  for (let j = 0; j < ny; j++) {
    for (let c = 0; c < nx; c++) {
      const i = j & 1 ? nx - 1 - c : c;
      const gx = i * gw,
        gy = offY + j * gh; // 顶对齐：行网格从 y=0 起，仅末行探出图底（向外 padding，渲染层完整绘制）
      out.push({
        i,
        j,
        gx,
        gy,
        gw,
        gh,
        cx0: gx / 2,
        cy0: gy,
        cw: gw / 2,
        ch: gh, // cell 矩形（x 折半；末行 cy0+ch 可超图底，purge/touch 与图内点取交安全）
        order: order++,
      });
    }
  }
  if (startBlock && Number.isFinite(startBlock.i) && Number.isFinite(startBlock.j)) {
    const i0 = Math.max(0, Math.min(nx - 1, startBlock.i | 0));
    const j0 = Math.max(0, Math.min(ny - 1, startBlock.j | 0));
    // 蛇形队列旋转到起扫块：从它接着往下扫，图尾绕回开头补齐剩余块（总量不变，进度仍全程）
    const k = out.findIndex((blk) => blk.i === i0 && blk.j === j0);
    if (k > 0) {
      const rot = out.slice(k).concat(out.slice(0, k));
      for (let n = 0; n < rot.length; n++) rot[n].order = n;
      return rot;
    }
  }
  return out;
}

/**
 * 归一并入 901 应答里的点位数组。完整扫描处理 pointList/addPoints/updatePoints；
 * 游戏自行打开地图产生的 901 应答只处理增量两项，避免与扫描器重复刷新全量点。
 * 只收玩家城池与夺宝飞船：其余类型（野怪/资源等）不入库，列表与地图都不显示。
 * @param {object} data 901 ret.data
 * @param {number} vk 驻留桶
 * @param {number} [rnd] 扫描轮次
 * @param {boolean} [includePointList]
 * @returns {number} 实际写入条数
 */
export function ingestWorldInfo(data, vk, rnd, includePointList) {
  if (typeof data === 'string') data = safeParse(data);
  if (!data || typeof data !== 'object') return 0;
  const lists = [];
  if (includePointList !== false && Array.isArray(data.pointList)) lists.push(data.pointList);
  if (Array.isArray(data.addPoints)) lists.push(data.addPoints);
  if (Array.isArray(data.updatePoints)) lists.push(data.updatePoints);
  let added = 0;
  for (const list of lists)
    for (const p of list)
      if (KEEP_POINT_TYPES.has(Number(p && p.pointType)) && mapStore.upsertPoint(p, vk, rnd))
        added++;
  return added;
}

async function processBlock(b) {
  blockActive = true;
  try {
    await processBlockInner(b);
  } finally {
    blockActive = false;
    activeRequestBody = null;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

/**
 * 单块处理主体：发 901 → 解析入库 → 点亮钩子 → 周期落盘。永不 reject（异常吞掉，drain 继续下一块）。
 * @param {object} b 块矩形
 * @returns {Promise<void>}
 */
async function processBlockInner(b) {
  const net = ctxRef && ctxRef.net;
  if (!net) return;
  // 901 的 (x,y) 是「回点区中心」（实证：窗口以 (x,y) 为心、y 向 ±39.2 / x 向 ±58.4，y 向不随请求 height 放大）。
  // 网格已按该窗口定标（SCAN_GRID）：请求给格中心 + 格尺寸，回点窗恰好盖住本格（余量 0.4~2.3），不再外扩。
  const rx = Math.max(0, Math.min(SERVER.gameXMax, Math.round(b.gx + b.gw / 2)));
  const ry = Math.max(0, Math.min(SERVER.gameYMax, Math.round(b.gy + b.gh / 2)));
  const rw = Math.ceil(b.gw);
  const rh = Math.ceil(b.gh);
  const body = {
    x: rx,
    y: ry,
    k: curK,
    rid: curRid,
    width: rw,
    height: rh,
    marchInfo: true,
    viewLevel: cfg.viewLevel | 0,
  };
  activeRequestBody = body;
  let threw = false;
  let ret = await net.sendGuarded(CMD_GET_WORLD_INFO, body, {
    gate: false,
    onError: function (err) {
      log.warn('block(%d,%d) send threw: %s', b.gx, b.gy, err && err.message);
      threw = true;
    },
  });
  if (threw) return;
  if (!ret || !ret.ok) {
    log.debug(
      'block(%d,%d) not ok. code=%s;data=%s',
      b.gx,
      b.gy,
      ret && ret.code,
      rejectText(ret) || '-',
    );
    return;
  }
  const data = safeParse(ret.data) || {};
  // 服号自愈：开局视角号取到 0 时，用应答回显的 k 补上，后续块沿用（桶标同用 curK，轮次改发）。
  // 换桶号需驻留桶内存为空才允许（retarget）——否则已入库的点会算到另一个桶键下；
  // 不允许就沿用 0 桶继续，宁可桶号不精确，也不能让本批数据被单桶驻留守卫丢弃。
  if (!curK && data.k) {
    const healK = data.k | 0;
    if (mapStore.retarget(healK)) {
      curK = healK;
      curRound = mapStore.beginRound(curK);
    }
  }
  let added = ingestWorldInfo(data, curK, curRound, true);
  // 行军仅存关键项（marchId 恒字符串，>2^53 禁 Number）
  const marches = Array.isArray(data.marchList) ? data.marchList : [];
  if (marches.length) {
    for (const m of marches) {
      if (m && m.marchId != null)
        mapStore.upsertMarch(
          String(m.marchId),
          (m.begin && m.begin.bx) | 0,
          (m.begin && m.begin.by) | 0,
        );
    }
  }
  mapStore.touchBlock(curK, b.cx0, b.cy0, b.cw, b.ch);
  // 块内精确更新：新数据写入后，清掉本块矩形内「本轮未被重新确认」的老数据（迁城/采空/打败的残留）。
  // 邻块重叠带里本轮已扫的新点轮次号相同不会误删；块请求失败时早退，不清不写老数据保持原样。
  mapStore.purgeRange(curK, b.cx0, b.cy0, b.cw, b.ch, curRound);
  doneCount++;
  if (hooks.onBlock) {
    try {
      hooks.onBlock(b, added, doneCount, totalCount);
    } catch (e) {}
  }
  if (hooks.onProgress) {
    try {
      hooks.onProgress(doneCount, totalCount);
    } catch (e) {}
  }
  // 扫描中不再每 10 块序列化整桶：桶增长后周期性快照会产生明显长任务。
  // 停止/完成统一落盘；stop 与在飞块收手各补一笔非强制 persist，由脏标记合并重复快照。
  if (!running) await mapStore.persist();
  else if (doneCount >= totalCount) finish();
}

/** 收尾：标本桶 done、落盘、触发 onDone、复位开关 */
function finish() {
  mapStore.markDone(curK);
  Promise.resolve(mapStore.persist()).catch(() => {});
  running = false;
  if (hooks.onDone) {
    try {
      hooks.onDone();
    } catch (e) {}
  }
  log.info('scan round done. k=%s blocks=%d entities=%d', curK, doneCount, mapStore.size(curK));
}

/** @type {{consume:Function}} drain 消费器（queue/alive/process/interval 全部热读本模块状态） */
const drain = createDrain({
  log,
  queue: { get: () => queue },
  alive: () => running,
  process: processBlock,
  interval: () => cfg.dwellMs + Math.floor(Math.random() * Math.max(0, cfg.jitterMs | 0)),
});

/**
 * 启动一轮扫描（幂等：已在跑则忽略）。重建队列、定服号、置 running、kick drain。
 * @param {object} ctx reactor 上下文（取 net）
 * @param {object} conf {dwellMs, jitterMs, k, rid, startBlock}
 * @param {object} [hk] {onBlock, onProgress, onDone}
 * @returns {boolean} 是否真正启动
 */
export function start(ctx, conf, hk) {
  if (running) return false;
  ctxRef = ctx;
  hooks = hk || {};
  cfg = Object.assign({}, cfg, conf || {});
  curK = (conf && conf.k) || worldMap.viewServerId() || worldMap.serverId() || 0;
  curRid = (conf && conf.rid) || 0;
  curRound = mapStore.beginRound(curK);
  queue = buildBlockQueue(conf && conf.startBlock);
  totalCount = queue.length;
  doneCount = 0;
  running = true;
  log.info('scan start. blocks=%d k=%s dwell=%dms', totalCount, curK, cfg.dwellMs);
  drain.consume(); // fire-and-forget，进度经 hooks/bus 上报
  return true;
}

/**
 * 停止扫描（当前在飞请求收不回，队列清空即自然收手）。停止时补一次落盘保留已扫数据。
 * @returns {void}
 */
export function stop() {
  if (!running) return;
  running = false;
  queue = [];
  Promise.resolve(mapStore.persist()).catch(() => {});
  log.info('scan stopped. done=%d/%d', doneCount, totalCount);
}

/** @returns {boolean} 是否正在扫描 */
export function isRunning() {
  return running;
}

/**
 * 当前是否有块处理在飞（stop 后 running=false，但已发出的 901 仍可能未收手）。
 * @returns {boolean}
 */
export function isBusy() {
  return blockActive;
}

/** 当前 req 事件是否就是扫描器正在等待应答的那一条（net 保留调用方 data 引用）。 */
export function isCurrentRequest(data) {
  return blockActive && activeRequestBody === data;
}

/**
 * 等待当前在飞块彻底收手。stop() 只停后续队列，已发出的 901 仍会完成；
 * 地图定位必须等它归并/清扫完再跳转，避免旧扫描应答与新城池弹窗并发刷新 TileInfo。
 * @returns {Promise<void>} 当前无在飞块时立即完成
 */
export function whenIdle() {
  if (!blockActive) return Promise.resolve();
  return new Promise((resolve) => idleWaiters.push(resolve));
}

/** @returns {{done:number, total:number, running:boolean}} 进度快照（overlay 轮询/事件用） */
export function progress() {
  return { done: doneCount, total: totalCount, running };
}

/** 清空进度快照（清空本区点位后调用；运行中不生效，需先 stop + whenIdle） @returns {boolean} */
export function resetProgress() {
  if (running) return false;
  queue = [];
  doneCount = 0;
  totalCount = 0;
  return true;
}

/** @returns {number} 本轮生效的服务器号 k（跳转时复用，0=未定） */
export function currentK() {
  return curK;
}
