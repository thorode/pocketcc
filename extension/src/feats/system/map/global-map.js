/**
 * 全局地图 feat（reactor 说明书形态）：把 map 子模块编排成一个功能——
 *   overlay（浮层壳 + MapView）｜scanner（雷达扫图）｜store（运行态 + 分桶持久化）｜terrain（色块底图）。
 *
 * 交互模型：面板启用 → install 建浮层、挂 Ctrl+M 热键（**不读实体数据**）；
 *   浮层第一次打开 → 懒加载当前视角桶（只读本区那一片，落盘数据再大也不占内存）；
 *   浮层「开始扫描」→ scanner 建蛇形块队列、drain 串行发 901 逐块入库、点亮雷达块并更新进度；
 *   中途/扫完落盘（按视角桶分键，UID 命名空间下的独立键，跨浏览器刷新复用）。
 *
 * 内存纪律：store 同一时刻只驻留**一个**视角桶。视角切区时先把旧桶落盘、再从内存丢弃，
 *   然后只读入新区的桶——切区/开图都不会让全图数据累积在内存里。
 *
 * 门控：places:['world'] + kinds:['homeland','adp_war','csb']——扫图（发 901）gate 在本服、盟决与跨服天梯大地图态
 *   （KVK 各族等其余地图态发 901 尚未实证，仍不放行）；盟决（adp_war，换服重连到敌对战区）放行依据：游戏自身在该图持续发 901
 *   （实录 2026-12-05 19:05 起 k=4398/4412、viewLevel 0~2）；跨服天梯（csb，服对服积分赛换服到战斗区）放行依据：
 *   2026-12-12 21:59 进 csb/world 后游戏自身持续发 901（k=4438 战斗区、viewLevel 0~2），应答 pointList 含
 *   pointType=1 玩家城池且坐标在标准图界内。扫描服号取 viewServerId（=被看区）、桶按区隔离，与他区数据互不污染；
 *   浮层本身是辅助 UI，install 不受门控、可在任意场景展示已存数据；扫描动作另用 ctx.alive() 兜一道。
 * 红线：只发 901 拉数据 + 只调游戏原生导航（nav.flyTo），不改写游戏本地数据。
 */
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { storage } from '../../../core/storage.js';
import { game } from '../../../core/game.js';
import { worldMap, gameData } from '../../../core/game-api.js';
import { bus, EVT } from '../../../core/bus.js';
import {
  SERVER,
  cellToGame,
  cellToIndex,
  CMD_GET_WORLD_INFO,
  CITY_POINT_TYPE,
} from '../../../core/map.js';
import { MapOverlay } from './map-overlay.js';
import { mapStore } from './store.js';
import { getTerrainBase } from './terrain.js';
import * as scanner from './scanner.js';
import { DEFAULTS, FILTER_TREE, SCAN_GRID, normalizeSubs, isSoloEnemy } from './map-meta.js';
import { MapIntel } from './map-intel.js';
import {
  TREASURE_SHIP_POINT_TYPE,
  decodeShipStartMs,
  pickShipEntries,
  int64String,
} from './ship-model.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=GLOBALMAP） */
const log = createLog('GLOBALMAP');

/** @type {string} 浮层几何存储键（UID 命名空间下） */
const GEOM_KEY = 'pocketcc.map.geom';
/** @type {string} 横竖屏列宽比例存储键（UID 命名空间下） */
const COL_WIDTH_KEY = 'pocketcc.map.colWidths';

/** 夺宝船在 901 快照里消失超该时长即移出列表（活动结束的残留点位不再展示/查询）。 */
const SHIP_STALE_MS = 5 * 60 * 1000;

/** 21380 进入账本保留时长：覆盖 t0→进入 max 442s + 往返余量。 */
const SHIP_ENTRY_TTL_MS = 10 * 60 * 1000;

/** 139 行军账本保留时长：覆盖单船全生命周期（实测 9~13 分钟）。 */
const MARCH139_TTL_MS = 15 * 60 * 1000;

/** @type {object|null} reactor 上下文 */
var ctxRef = null;
/** @type {MapOverlay|null} 浮层实例 */
var overlay = null;
/** @type {boolean} install 幂等守卫 */
var installed = false;
/** @type {object} 模块配置（configure 推入） */
var cfg = Object.assign({}, DEFAULTS, { subs: DEFAULTS.subs.slice() });
/** @type {number} 当前视角桶服号（0=未知） */
var lastVk = 0;
/** @type {Map<number, number[]>} 21380 进入账本：来源服 sid → 进入本区的接收时刻（ms，活动期内滚动）。 */
var shipEntryLedger = new Map();
/** @type {Map<string,{arriveMs:number,seenMs:number}>} 139 行军账本：marchId → 到达宝藏点时刻（与 133 飞船 marchId 同源）。 */
var march139Ledger = new Map();
/** @type {?number} 可见期视角轮询定时器（ctx 托管句柄；兜底：SERVER_VIEW_CHANGE 常量取不到/事件漏收） */
var pollTimer = null;
/** @type {?number} 护盾过滤激活期的实体重建定时器（ctx 托管句柄；每分钟重判跨档） */
var shieldTimer = null;
/** @type {?{i:number,j:number}} 起扫块（右键选中，扫描从该块环扩；null=全图蛇形） */
var startBlock = null;
/** @type {number} 列表刷新节流时戳 */
var listThrottleT = 0;
/** @type {?number} 扫描刷新尾批定时器：停止触发后仍补刷最终状态。 */
var listRefreshTimer = null;
/** @type {boolean} 是否已成功懒加载过至少一次（未成功前每次开浮层都重试，UID 未到等不算成功） */
var dataBooted = false;
/** @type {number} 换桶请求世代号（加载期间又切区时，只认最后一次的结果） */
var loadSeq = 0;
/** @type {number} 定位请求世代号（等待在飞 901 期间又点坐标时，只执行最后一次） */
var locateSeq = 0;
/** @type {MapIntel|null} 只读详情缓存（630/7571） */
var intel = null;
/** @type {?number} B 页是否为当前标签页 */
var activeTab = 'player';
/** @type {Array<{ts:number,scan:boolean}>} 本端 901 发包时刻；按应答 reqTime 取最近一条配对 */
var scanReqLog = [];

function isScanResponse(ev) {
  if (!scanner.isBusy() || !ev || typeof ev.reqTime !== 'number') return false;
  let index = -1;
  for (let i = scanReqLog.length - 1; i >= 0; i--) {
    if (scanReqLog[i].ts <= ev.reqTime) {
      index = i;
      break;
    }
  }
  if (index < 0) return false;
  const matched = scanReqLog.splice(index, 1)[0];
  return matched.scan;
}

/** 当前本服 sid：外来船判定必须用本服号，不能拿视角服号代替。 */
function selfSid() {
  return (
    (worldMap.serverId && worldMap.serverId()) ||
    (worldMap.selfServerId && worldMap.selfServerId()) ||
    0
  );
}

/** 惰性创建详情补全器；ctxRef 在 install/run 就绪后才可用。 */
function ensureIntel() {
  if (intel) return intel;
  intel = new MapIntel({
    sendGuarded: (cmd, body, opts) =>
      ctxRef && ctxRef.net ? ctxRef.net.sendGuarded(cmd, body, opts) : Promise.resolve(null),
    onChange: () => refreshListThrottled(),
    onShipGone: (id) => dropGoneShip(id),
    log,
  });
  return intel;
}

/**
 * 当前视角桶：优先游戏实时视角号（盟决/观战/切区时为被看区），回退在飞扫描服号。
 * 视角号只认正数：Home 下 getCurServerId 返回 -1（见 core/map.js 实证陷阱），0/-1 均视为未知。
 * @returns {number} 0=未知
 */
function activeVk() {
  const v = worldMap.viewServerId ? worldMap.viewServerId() : 0;
  return v > 0 ? v : scanner.currentK() || 0;
}

/**
 * 该驻留哪个桶：视角区 → 本服号 → 0（与 scanner.start 的取号顺序一致，扫/读同源）。
 * @returns {number}
 */
function targetVk() {
  const v = activeVk();
  if (v > 0) return v;
  const sid = worldMap.serverId ? worldMap.serverId() : 0;
  return sid > 0 ? sid : 0;
}

/**
 * 按桶刷新进度/状态文案（数据时间/新鲜度均为当前区口径）。
 * @param {number} vk 视角桶
 * @param {number} [stampOverride] 显式更新时间戳（落盘异步，onDone/停扫当刻用 Date.now() 取准）
 */
function refreshBucket(vk, stampOverride) {
  if (!overlay) return;
  const key = vk || 0;
  const p = scanner.progress();
  const curK = scanner.currentK();
  const running = scanner.isRunning();
  const sameBucket = !curK || curK === key;
  const fallbackTotal = SCAN_GRID.nx * SCAN_GRID.ny;
  const total = p.total > 0 ? p.total : fallbackTotal;
  const bm = mapStore.bucketMeta(key);
  const n = mapStore.size(key);
  const bmTs = Number(bm.ts) || 0;
  const stamp = Number(stampOverride) > 0 ? Number(stampOverride) : bmTs;
  let done = 0;
  let stopped = false;
  let runningView = false;
  if (running && sameBucket) {
    runningView = true;
    done = p.done || 0;
  } else if (sameBucket && p.total > 0 && p.done > 0 && p.done < p.total) {
    // 半途停止（含重扫停在完成前）：保留本轮已推进块数，标「已停止」
    done = p.done;
    stopped = true;
  } else if (bm.done) {
    // 完成过的桶（含重扫停在 0 块时回退到上次完成态）
    done = total;
  } else if (n > 0) {
    done = sameBucket ? p.done || 0 : 0;
    stopped = true;
  }
  overlay.setProgress({
    done,
    total,
    running: runningView,
    count: n,
    updatedAt: stamp,
    stopped,
  });
}

/**
 * 应用视角桶：渲染过滤/区号徽标/筛选重放/状态刷新一体（切区与初始化共用入口）。
 * @param {number} vk 视角桶服号（0=不过滤降级）
 */
function applyView(vk) {
  const next = vk | 0;
  const changed = next !== lastVk;
  lastVk = next;
  if (!overlay) return;
  if (changed && overlay.clearPointState) overlay.clearPointState();
  if (overlay.view) {
    overlay.view.setActiveVk(lastVk || null);
    overlay.view.setClassifyCtx(classifyCtx());
    overlay.view.setFilter(new Set(cfg.subs), !!cfg.showOther);
    overlay.view.markEntitiesDirty();
  }
  overlay.setServerBadge(lastVk);
  refreshBucket(lastVk);
  refreshList();
}

/**
 * 视角切区：与当前桶不同才动作；扫描目标是旧区时先停（串桶守卫会丢弃别桶写入）。
 * 0/-1 是「视角未知」（Home 下 getCurServerId=-1）：维持当前已载入区，不停扫也不换桶。
 * @param {number} k 新区服号
 */
function onViewChange(k) {
  const nk = Number(k) || 0;
  if (nk <= 0 || nk === lastVk) return;
  if (scanner.isRunning() && scanner.currentK() !== nk) {
    scanner.stop();
    if (overlay) overlay.toast('已切区，扫描停止');
  }
  applyView(nk);
  if (overlay) overlay.toast('视角切到 区 ' + nk);
  if (dataBooted) ensureBucket(nk);
}

/** 可见期视角轮询（2s）：面板开着时才能看见地图，此刻才需跟随。ctx 托管：pause 自动清兜底 */
function startVkPoll() {
  if (pollTimer || !ctxRef) return;
  pollTimer = ctxRef.setInterval(() => {
    try {
      const vk = activeVk();
      if (vk > 0 && vk !== lastVk) onViewChange(vk);
    } catch (e) {}
  }, 2000);
}
/** 停轮询（pause 时框架已代清，ctx.clearInterval 对未知句柄 no-op，这里只复位模块引用） */
function stopVkPoll() {
  if (pollTimer) {
    ctxRef.clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** 护盾过滤激活期：每分钟重建实体缓存（护盾随时间流逝跨档，否则筛出的「剩余 ≤ 阈值」会僵住不更新）。ctx 托管同上。 */
function startShieldTimer() {
  if (shieldTimer || !ctxRef) return;
  shieldTimer = ctxRef.setInterval(() => {
    if (!overlay || !overlay.view) return;
    overlay.view.markEntitiesDirty();
    refreshList();
  }, 60000);
}
/** 停护盾重建定时器（口径同 stopVkPoll） */
function stopShieldTimer() {
  if (shieldTimer) {
    ctxRef.clearInterval(shieldTimer);
    shieldTimer = null;
  }
}

/** @type {number} 列表缓存所属桶；切区时必须整桶重建 */
var listCacheVk = -1;
/** @type {Map<string,object>} 以 cellIndex 为键的玩家行缓存 */
var listPlayers = new Map();
/** @type {Map<string,object>} 以 cellIndex 为键的飞船行缓存 */
var listShips = new Map();

function listEnv() {
  return {
    vk: lastVk || 0,
    sid: selfSid(),
    now: Date.now(),
    selfPid: gameData.myPid(),
    selfAid: gameData.myAid(),
    groupPos: gameData.myWorldPos(),
  };
}

function playerRow(e, env) {
  const g = cellToGame(e.cellX, e.cellY);
  const relation =
    e.oid && e.oid === env.selfPid
      ? 'self'
      : e.aid && env.selfAid && e.aid === env.selfAid
        ? 'ally'
        : e.oid
          ? 'enemy'
          : 'none';
  const detail = e.oid ? ensureIntel().player(e.oid) : null;
  return {
    id: e.oid != null ? String(e.oid) : '',
    name: e.oname || '未知玩家',
    alliance:
      detail && detail.allianceName
        ? detail.allianceName
        : e.atag || (e.aid ? '联盟 ' + e.aid : '无联盟'),
    aid: e.aid == null ? null : e.aid,
    level: e.level == null ? null : e.level,
    basePower: e.power == null ? null : e.power,
    baseTroops: e.army == null ? null : e.army,
    shieldEnd: e.shield ? e.shield * 1000 : 0,
    relation,
    isWild: !!(e.oid && !e.aid),
    solo: isSoloEnemy(e, { selfPid: env.selfPid, selfAid: env.selfAid }, env.groupPos),
    groupDistance:
      env.groupPos && Number.isFinite(g.x) && Number.isFinite(g.y)
        ? Math.hypot(g.x - env.groupPos.x, g.y - env.groupPos.y)
        : 0,
    cx: e.cellX,
    cy: e.cellY,
    gx: g.x,
    gy: g.y,
    k: e.k != null ? e.k : env.vk,
    ts: e.ts || 0,
  };
}

/**
 * 把 7571 名单与 7578 行军详情合并到缓存行：详情应答晚于行创建，扫描期间 publishList 只复用旧行，
 * 每次发布前重新合并，否则人数/主玩家名/总兵力停在首次生成时的占位值。
 */
function applyShipDetail(row) {
  const detail = ensureIntel().ship(row.id);
  const ship = detail && detail.detail;
  const marches = detail && Array.isArray(detail.marches) ? detail.marches : [];
  if (!ship && !marches.length) return;
  const byId = new Map();
  for (const m of marches) if (m && m.id) byId.set(String(m.id), m);
  const players = ship && Array.isArray(ship.players) ? ship.players : [];
  const deployments = [];
  const seen = new Set();
  for (const p of players) {
    if (!p || !p.id || seen.has(String(p.id))) continue;
    seen.add(String(p.id));
    deployments.push(shipDeployment(p.id, p.name, byId.get(String(p.id))));
  }
  for (const m of byId.values()) {
    if (seen.has(String(m.id))) continue;
    deployments.push(shipDeployment(m.id, m.name, m));
  }
  if (ship && ship.mainName) row.name = ship.mainName + '的飞船';
  row.deployments = deployments;
  // 队伍总兵力口径同游戏 PabTeamMarchItem：所有成员 maxArmyPower 之和。
  row.troopsTotal = deployments.reduce((sum, p) => sum + (Number(p.troops) || 0), 0);
  const members = Math.max(
    Number(ship && ship.memberCount) || 0,
    Number(ship && ship.marchSize) || 0,
    players.length,
    row.membersKnown ? row.members || 0 : 0,
  );
  if (members > 0) {
    row.members = members;
    row.membersKnown = true;
  }
}

/** 成员行：7571 只省昵称，7578（type=1）补战力/兵力/等级。 */
function shipDeployment(id, name, march) {
  return {
    id,
    name: String(name || (march && march.name) || ''),
    power: Number(march && march.power) || 0,
    troops: Number(march && march.troops) || 0,
    level: Number(march && march.level) || 0,
  };
}

/**
 * 把两个时间账本绑定到行：139 行军 marchId 与 133 飞船同源，但外来船仅约 1/3 有条目、其中约 1/9 带有效
 * marchArrive（零值条目视为未下发，回退 21380）；21380 账本用雪花 t0 过滤出全部候选进入时刻
 * （同 sid 15 分钟内可能有多艘，候选 >1 条由界面并列展示多个预估）。
 * 每次发布前重算（推送晚于建行）。
 * @param {object} row shipRow 产物（需已带 id/departAt/fSid）
 */
function applyShipEntry(row) {
  const hit = row.id ? march139Ledger.get(String(row.id)) : null;
  row.arriveTs = hit && Date.now() - hit.seenMs <= MARCH139_TTL_MS ? Number(hit.arriveMs) || 0 : 0;
  const sid = Number(row.fSid) || 0;
  const entries = sid ? shipEntryLedger.get(sid) : null;
  row.entryTsList = pickShipEntries(entries, Number(row.departAt) || 0);
}

/**
 * 从 901 应答收集 marchType=139 的到达时刻。marchId 与 133 飞船 extData.marchId 同源（本服船 42/43 带全量时间；
 * 外来船实测 12/35 有条目、仅 4/35 带有效 marchArrive）——零值条目跳过，船只自动回退 21380 账本。
 * 扫描小块的 marchList 可能为空，故只增不清，按 seenMs 老化。
 * @param {*} data 901 应答业务体
 */
function ingestMarchList(data) {
  const list = data && Array.isArray(data.marchList) ? data.marchList : null;
  if (!list || !list.length) return;
  const now = Date.now();
  for (const m of list) {
    if (!m || Number(m.marchType) !== 139) continue;
    const id = int64String(m.marchId);
    const arrive = Number(m.marchArrive) || 0;
    if (!id || !arrive) continue;
    march139Ledger.set(id, { arriveMs: arrive * 1000, seenMs: now });
  }
  for (const [id, v] of march139Ledger) {
    if (now - v.seenMs > MARCH139_TTL_MS) march139Ledger.delete(id);
  }
}

/**
 * 记一条 21380 进入事件（同 sid 允许多条，滚动过期）；返回是否首次记录。
 * @param {number} sid 来源服
 * @param {number} ts 接收时刻（ms）
 */
function recordShipEntry(sid, ts) {
  const key = Number(sid) || 0;
  const at = Number(ts) || Date.now();
  if (!key) return false;
  let list = shipEntryLedger.get(key);
  if (!list) {
    list = [];
    shipEntryLedger.set(key, list);
  }
  if (list.length && list[list.length - 1] === at) return false;
  list.push(at);
  const floor = at - SHIP_ENTRY_TTL_MS;
  while (list.length && list[0] < floor) list.shift();
  return true;
}

function shipRow(e, env) {
  const ext = e.ext || {};
  const fromSid = Number(ext.fSid) || 0;
  const id = String(ext.marchId || '');
  const startMs = decodeShipStartMs(id);
  if (!env.sid || Number(e.k) !== env.sid || !fromSid || fromSid === env.sid || !id || !startMs)
    return null;
  // 服务器已权威宣告不存在的船：即便 901 快照里还有，也不再建行/查询。
  if (ensureIntel().isGone(id)) return null;
  // 901 已不再推送的船（活动结束/已消失）不进列表：详情查询只会拿到业务拒绝。
  if (e.ts && env.now - e.ts > SHIP_STALE_MS) return null;
  const g = cellToGame(e.cellX, e.cellY);
  const extMarchSize = Number(ext.marchSize) || 0;
  const row = {
    id,
    name: '飞船 ' + id.slice(-6),
    members: extMarchSize,
    membersKnown: extMarchSize > 0,
    maxMembers: 5,
    departAt: startMs,
    entryTsList: [],
    arriveTs: 0,
    deployments: [],
    troopsTotal: 0,
    cx: e.cellX,
    cy: e.cellY,
    gx: g.x,
    gy: g.y,
    k: e.k != null ? e.k : env.vk,
    fSid: fromSid,
    hideEndMs: ext.hideEndTime ? ext.hideEndTime * 1000 : 0,
    ts: e.ts || 0,
  };
  applyShipEntry(row);
  applyShipDetail(row);
  return row;
}

function cacheEntity(e, env) {
  const key = String(e.cellIndex);
  listPlayers.delete(key);
  listShips.delete(key);
  if (e.pointType === CITY_POINT_TYPE) {
    listPlayers.set(key, playerRow(e, env));
    return;
  }
  if (e.pointType !== TREASURE_SHIP_POINT_TYPE) return;
  const row = shipRow(e, env);
  if (row) listShips.set(key, row);
}

function ensureListCache(vk) {
  if (listCacheVk === vk) return;
  listCacheVk = vk;
  listPlayers.clear();
  listShips.clear();
}

/** 只发布缓存；扫描中不再逐块转换整桶实体。飞船隐身结束仍按当前时间轻量裁剪。 */
function publishList(env) {
  env = env || listEnv();
  ensureListCache(env.vk);
  const ships = [];
  for (const [key, row] of listShips) {
    // 缓存行不随扫描刷新：实时用实体最后更新时间判活，避免对已消失的船反复查详情。
    const ev = mapStore.pointAt(Number(row.k) || env.vk, row.cx, row.cy);
    if (!ev || (ev.ts && env.now - ev.ts > SHIP_STALE_MS)) {
      listShips.delete(key);
      continue;
    }
    // 7571 已判死但尚未从缓存删干净的残行（扫描/切区竞态）：不再展示也不再查询。
    if (ensureIntel().isGone(row.id)) {
      listShips.delete(key);
      continue;
    }
    row.ts = ev.ts;
    if (row.hideEndMs && row.hideEndMs < env.now - 30000) {
      listShips.delete(key);
      continue;
    }
    applyShipEntry(row);
    applyShipDetail(row);
    ships.push(row);
  }
  const players = Array.from(listPlayers.values());
  const visible = overlay.renderTables(players, ships, {
    playerTotal: players.length,
    shipTotal: ships.length,
    selfSid: env.sid,
  });
  ensureIntel().ensurePlayers(visible.players);
  if (activeTab === 'ship') ensureIntel().ensureShips(visible.ships, env.sid);
}

/**
 * 7571 权威判定飞船已不存在：即时从列表与本地桶收口，画布/表格不再展示幽灵点位。
 * 本会话的停查由 MapIntel._gone 负责；这里只清本地视图与实体，不改游戏态。
 * @param {string} id 飞船 marchId（雪花字符串）
 */
function dropGoneShip(id) {
  const sid = String(id || '');
  if (!sid) return;
  let removed = 0;
  for (const e of mapStore.entities.values()) {
    if (e.pointType !== TREASURE_SHIP_POINT_TYPE) continue;
    if (String((e.ext && e.ext.marchId) || '') !== sid) continue;
    if (mapStore.removePoint(e.vk != null ? e.vk : lastVk || 0, e.cellX, e.cellY)) removed++;
  }
  for (const [key, row] of listShips) {
    if (String(row.id) === sid) listShips.delete(key);
  }
  if (overlay && overlay.view) overlay.view.markEntitiesDirty();
  Promise.resolve(mapStore.persist()).catch(() => {});
  refreshListThrottled();
  log.info('ship gone. id=%s removed=%d', sid, removed);
}

/**
 * 刷新 A/B 两张表。地图图例筛选只影响画布，不侵入表格自己的搜索/筛选状态。
 * A：玩家城池；B：外来本区 133 飞船（157 海上夺船不混入）。
 * 夺宝数据只随主动扫描/游戏自身 901 应答更新，不做定时轮询。
 */
function refreshList() {
  if (!overlay || !overlay.isListOpen() || !overlay.view) return;
  const env = listEnv();
  ensureListCache(env.vk);
  listPlayers.clear();
  listShips.clear();
  for (const e of mapStore.entities.values()) {
    const evk = e.vk != null ? e.vk : e.k != null ? e.k : 0;
    if (env.vk && evk !== env.vk) continue;
    // 类型过滤先于坐标换算：无关点不再逐点创建坐标对象。
    if (e.pointType !== CITY_POINT_TYPE && e.pointType !== TREASURE_SHIP_POINT_TYPE) continue;
    cacheEntity(e, env);
  }
  publishList(env);
}

/** 扫描块收手后只替换该矩形内的行缓存，覆盖格约 4.5k，与整桶长度无关。 */
function refreshListBlock(b) {
  if (!overlay || !overlay.isListOpen() || !overlay.view) return;
  const env = listEnv();
  ensureListCache(env.vk);
  const x0 = Math.max(0, Math.floor(b.cx0));
  const x1 = Math.min(mapStore.meta.cols, Math.ceil(b.cx0 + b.cw));
  const y0 = Math.max(0, Math.floor(b.cy0));
  const y1 = Math.min(mapStore.meta.rows, Math.ceil(b.cy0 + b.ch));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const key = String(cellToIndex(x, y, mapStore.meta.cols));
      listPlayers.delete(key);
      listShips.delete(key);
    }
  }
  for (const e of mapStore.entitiesInRange(env.vk, b.cx0, b.cy0, b.cw, b.ch)) cacheEntity(e, env);
  refreshListThrottled();
}

/** 扫描推进中的节流版：最快 750ms 一次，停止触发后补刷最后一批。 */
function refreshListThrottled() {
  const flush = () => (scanner.isRunning() ? publishList() : refreshList());
  const now = Date.now();
  const wait = 750 - (now - listThrottleT);
  if (wait > 0) {
    if (!listRefreshTimer)
      listRefreshTimer = setTimeout(() => {
        listRefreshTimer = null;
        flush();
      }, wait);
    return;
  }
  if (listRefreshTimer) clearTimeout(listRefreshTimer);
  listRefreshTimer = null;
  listThrottleT = now;
  flush();
}

/** 取消尚未发出的列表尾批（完成/暂停已有同步刷新，避免重复重建）。 */
function cancelListRefresh() {
  if (listRefreshTimer) clearTimeout(listRefreshTimer);
  listRefreshTimer = null;
}

/**
 * 细分类归属判定基准（供 view.setClassifyCtx）：本服服号用 worldMap.serverId，回退在飞扫描 currentK。
 * 均为 Number（pid/aid 不可 |0 截断）。
 * @returns {{selfPid:number, selfAid:number, selfServer:number}}
 */
function classifyCtx() {
  return {
    selfPid: gameData.myPid(),
    selfAid: gameData.myAid(),
    selfServer: (worldMap.serverId && worldMap.serverId()) || scanner.currentK() || 0,
  };
}

/** 铺色块底图（地形符号就绪后调用；缺失降级纯色，仍显实体） */
function buildTerrainBase() {
  if (!overlay) return;
  const tb = getTerrainBase();
  tb.build((cv) => {
    if (overlay) overlay.setTerrain(cv);
  });
}

/**
 * 懒加载：把指定视角桶换入内存（store 内单桶驻留——旧桶先落盘再丢弃，只读目标桶那一片），
 * 完成后应用视图。加载是异步的，用世代号丢弃「加载期间又切了区」的迟到结果。
 * @param {number} vk 视角桶服号
 * @returns {Promise<void>}
 */
function ensureBucket(vk) {
  const bvk = vk | 0;
  const seq = ++loadSeq;
  return mapStore
    .useBucket(bvk)
    .then(() => {
      if (seq !== loadSeq || !overlay) return; // 期间又切区，本次作废（最后一次会自己收尾）
      const view = overlay.view;
      if (view) {
        view.cols = mapStore.meta.cols || view.cols; // 尺寸以索引记录为准（与扫描/网格同源）
        view.rows = mapStore.meta.rows || view.rows;
      }
      if (mapStore.indexLoaded) dataBooted = true; // 索引就绪才算booted成功；否则下次开浮层再试
      applyView(bvk);
    })
    .catch((err) => {
      log.warn('bucket load failed: %s', err && err.message);
      if (seq === loadSeq && overlay) overlay.toast('数据载入失败，请重试');
    });
}

/**
 * 面板「清空全部区数据」：停扫描 → 等旧落盘写完 → 清内存与盘（索引 + 所有已知桶的实体键）
 * → 重新懒加载当前视角桶（盘上已无，得到空桶承接下次扫描）。
 * 必须先在 persist 链上排一笔空操作等它：scanner.stop() 内部也发了一笔落盘，跟删除竞态就刚刚删完又被写回。
 * @returns {Promise<void>}
 */
async function clearAllBuckets() {
  if (scanner.isRunning()) scanner.stop();
  // 停扫只阻止下一块；等最后一块 901 完成归并/清扫，否则迟到应答会在清盘后重新写回。
  await scanner.whenIdle();
  scanner.resetProgress();
  if (listRefreshTimer) {
    clearTimeout(listRefreshTimer);
    listRefreshTimer = null;
  }
  scanReqLog.length = 0;
  const bk = mapStore.meta.buckets;
  const zones = Object.keys(bk).length;
  const total = Object.keys(bk).reduce((a, k) => a + (bk[k].count | 0), 0);
  await mapStore.persist(); // 排到链尾：等 stop 那笔落盘真正写完
  await mapStore.clearPersisted();
  log.info('cleared all. zones=%d points=%d', zones, total);
  if (!overlay) return; // 浮层未建（功能未启用）：盘已清，无需重铺视图
  if (overlay.view) overlay.view.markEntitiesDirty();
  if (overlay.clearPointState) overlay.clearPointState();
  overlay.toast(`已清空全部区数据（${zones} 区 · ${total} 点）`);
  ensureBucket(targetVk());
}

/** 开始/重扫一轮（仅世界地图态放行） */
function startScan() {
  if (!ctxRef || !ctxRef.alive()) {
    overlay && overlay.toast('当前场景不可扫描（仅本服/盟决/跨服天梯大地图）');
    return;
  }
  if (scanner.isRunning()) return;
  // 定标网格绑定 viewLevel=1（回点窗按该档实测标定）：开扫前强制锁回，防旧配置残留其他档位
  cfg.viewLevel = 1;
  // 桶号与驻留桶一致（targetVk 与 scanner 取号同源）：扫的就写进内存里驻留的那个桶。
  // 未驻留（懒加载未完或期间切了区）则先补加载，本次不发起——否则写会因串桶守卫被丢弃。
  const vk = targetVk();
  if (!mapStore.isResident(vk)) {
    if (overlay) {
      overlay.toast('本区数据载入中，请稍候再试');
    }
    ensureBucket(vk);
    return;
  }
  scanReqLog.length = 0;
  const started = scanner.start(
    ctxRef,
    Object.assign({}, cfg, { k: vk, startBlock: startBlock || undefined }),
    {
      onBlock: (b, _added) => {
        if (!overlay) return;
        const view = overlay.view;
        // 注意：不在此处 markEntitiesDirty——数据已入库但由扫波前跨块边线时才释放显示（render 内部驱动），避免波还没扫到数据就现身
        if (view) view.setCurrentBlock(b.cx0, b.cy0, b.cw, b.ch, b.i, b.j);
        refreshBucket(scanner.currentK() || vk);
        refreshListBlock(b);
      },
      onProgress: () => {
        refreshBucket(scanner.currentK() || lastVk);
      },
      onDone: () => {
        if (!overlay) return;
        cancelListRefresh();
        refreshBucket(scanner.currentK() || lastVk, Date.now());
        overlay.toast('全图扫描完成');
        refreshList();
      },
    },
  );
  if (started) {
    // 激光扫掠周期与块停留同源（dwell + 半个抖动），使动效节奏贴合实际推进
    if (overlay && overlay.view)
      overlay.view.setDwell(cfg.dwellMs + Math.floor((cfg.jitterMs | 0) / 2));
    // 主网格同步为定标固定格（与队列同一几何源 SCAN_GRID）
    if (overlay && overlay.view) overlay.view.setGrid(SCAN_GRID);
    refreshBucket(scanner.currentK() || vk);
  }
}

/** 起扫块生效：同步地图虚线框与左上角徽标，并提示生效时机。 */
function applyStartBlock(i, j) {
  startBlock = { i: i | 0, j: j | 0 };
  if (overlay && overlay.setStartBlock) overlay.setStartBlock(startBlock);
  else if (overlay && overlay.view) overlay.view.setStartBlock(startBlock);
  if (overlay)
    overlay.toast(
      scanner.isRunning()
        ? `起扫块 (${startBlock.i},${startBlock.j}) · 下次扫描生效`
        : `起扫块 (${startBlock.i},${startBlock.j}) · 将从此块向外环扩扫描`,
    );
}

/** 取消起扫块。 */
function clearStartBlock() {
  startBlock = null;
  if (overlay && overlay.setStartBlock) overlay.setStartBlock(null);
  else if (overlay && overlay.view) overlay.view.setStartBlock(null);
  if (overlay) overlay.toast('已取消起扫块');
}

/** 清空当前区点位：停扫并等在飞块收手后清内存/落盘，复位扫描进度与界面选中态。 */
function clearCurrentBucket() {
  const vk = lastVk || 0;
  const finish = () => {
    const n = mapStore.clearBucket(vk);
    scanner.resetProgress();
    scanReqLog.length = 0;
    if (listRefreshTimer) {
      clearTimeout(listRefreshTimer);
      listRefreshTimer = null;
    }
    Promise.resolve(mapStore.persist(true)).catch(() => {});
    if (overlay && overlay.view) overlay.view.markEntitiesDirty();
    if (overlay) {
      if (overlay.clearPointState) overlay.clearPointState();
      overlay.toast('已清空本区点位（' + n + '）');
      applyView(vk);
    }
  };
  if (scanner.isRunning()) scanner.stop();
  if (scanner.isBusy()) scanner.whenIdle().then(finish);
  else finish();
}

/**
 * 定位：扫描中不停扫（只有用户点「停止扫描」才停），只等当前在飞块收手再跳，
 * 避免跳转与 901 应答并发刷新 TileInfo；跳转后下一块到来前有 dwell 间隔，不耽误用户点开城堡。
 * 保留原生 MOVE_TO（click:false）：仍只定位，由用户再点城堡，不改变既有交互。
 * @param {number} cx
 * @param {number} cy
 * @param {number|null} k
 * @param {boolean} recenter 列表定位是否同步重置浮层地图中心
 * @returns {Promise<void>}
 */
async function locateCell(cx, cy, k, recenter) {
  const seq = ++locateSeq;
  const view = overlay && overlay.view;
  if (!view) return;
  const wasScanning = scanner.isRunning();
  const waited = wasScanning || scanner.isBusy();
  if (waited) await scanner.whenIdle();
  // 等待期间再次点坐标、离开世界态或浮层被销毁：放弃旧定位，避免迟到跳转。
  if (seq !== locateSeq || !overlay || overlay.view !== view) return;
  if (waited && (!ctxRef || !ctxRef.alive())) return;
  const r = view.jumpToCell(cx, cy, k || null, null);
  if (r.ok && recenter) view.recenter(cx, cy);
  // 文案按落地时刻的真实扫描态：等待期间用户可能已手动停扫
  const stillScanning = scanner.isRunning();
  overlay.toast(
    r.ok
      ? `${stillScanning ? '已定位 · 扫描继续' : '已跳转'} (${cx},${cy})`
      : r.err === 'unavailable'
        ? '导航不可用（请先进入世界地图）'
        : '跳转失败',
  );
}

/** handlers 回调面（overlay → 业务动作） */
function makeHandlers() {
  return {
    onStartScan: startScan,
    onStopScan: () => {
      scanner.stop();
      const k = scanner.currentK() || lastVk;
      const p = scanner.progress();
      const partial = p.total > 0 && p.done > 0 && p.done < p.total;
      refreshBucket(k, partial && mapStore.size(k) > 0 ? Date.now() : 0);
    },
    onFilterChange: (f) => {
      if (!overlay || !overlay.view || !f) return;
      // 图例筛选：细分类集合 + showOther 兜底 + 归属（注入本人身份/本服号）
      cfg.subs = Array.isArray(f.subs) ? f.subs.slice() : cfg.subs;
      cfg.showOther = !!f.showOther;
      overlay.view.setClassifyCtx(classifyCtx());
      overlay.view.setFilter(new Set(cfg.subs), cfg.showOther);
      overlay.view.setOwner(f.owner, { pid: gameData.myPid(), aid: gameData.myAid() });
      refreshList();
    },
    onShieldFilter: (mode, ms) => {
      if (!overlay || !overlay.view) return;
      // 护盾过滤（仅玩家城池）：mode='has'有盾/'none'无盾/'off'不限；ms=剩余上限（仅 has 生效）
      overlay.view.setShieldFilter(mode, ms);
      if (mode && mode !== 'off') startShieldTimer();
      else stopShieldTimer();
      refreshList();
    },
    onLevelFilter: (min) => {
      if (!overlay || !overlay.view) return;
      // 玩家等级下限（仅作用于玩家城池）：min=null 不限；等级不随时间变，无需定时器
      overlay.view.setLevelFilter(min);
      refreshList();
    },
    onViewLevelChange: (_lv) => {
      // 网格按 level 1 回点窗定标（SCAN_GRID），切档会破坏对齐：锁定不再生效
      if (overlay) overlay.toast('高度已固定为 1（网格按该档定标），切档已禁用');
    },
    onClearPoints: clearCurrentBucket,
    onPick: (cx, cy) => {
      if (!overlay || !overlay.view) return;
      // 跳转 z 参：优先点自身服号（跨区城坐标以它家原点计），无则用当前视角桶
      const vk = lastVk || activeVk();
      const e = vk ? mapStore.pointAt(vk, cx, cy) : null;
      const k = (e && e.k) || vk || 0;
      locateCell(cx, cy, k || null, false);
    },
    onCellContext: (i, j) => {
      // 再右键同一块 = 取消选择；选中只影响下一次 startScan（在飞队列不变）
      if (startBlock && startBlock.i === i && startBlock.j === j) clearStartBlock();
      else applyStartBlock(i, j);
    },
    onCellPick: (i, j) => {
      // 触屏/地图「起扫点」拾取模式：点图直接选中该起扫块
      applyStartBlock(i, j);
    },
    onStartBlockClear: clearStartBlock,
    onListPick: (cx, cy, k) => {
      locateCell(cx, cy, k || null, true);
    },
    onTabChange: (tab) => {
      activeTab = tab === 'ship' ? 'ship' : 'player';
      if (scanner.isRunning()) publishList();
      else refreshList();
    },
    onVisibleChange: (visible) => {
      if (visible) {
        startVkPoll();
        if (overlay && overlay.view && overlay.view.shieldMode && overlay.view.shieldMode !== 'off')
          startShieldTimer();
        const vk = targetVk();
        // 首次可见才读盘（懒加载）；之后按区差异跟随，未变则只刷进度/新鲜度文案
        if (!dataBooted) ensureBucket(vk);
        else if (vk !== lastVk) onViewChange(vk);
        else refreshBucket(vk);
      } else {
        stopVkPoll();
        stopShieldTimer();
        // 收起时补一笔落盘：现在只序列化当前驻留桶，是百 KB 级而不是全图，代价可忽略
        Promise.resolve(mapStore.persist()).catch(() => {});
      }
    },
    onGeomChange: (geom) => {
      try {
        Promise.resolve(storage.set(GEOM_KEY, geom)).catch(() => {});
      } catch (e) {}
    },
    onColWidthsChange: (ratios) => {
      try {
        Promise.resolve(storage.set(COL_WIDTH_KEY, ratios)).catch(() => {});
      } catch (e) {}
    },
  };
}

/** Ctrl+M 开关浮层（window 捕获阶段，同聊天窗教训：游戏在冒泡阶段 stopPropagation） */
function onKeydown(e) {
  if (!(e.ctrlKey || e.metaKey)) return;
  if (e.key !== 'm' && e.code !== 'KeyM') return;
  // 输入控件内不劫持（打字时 Ctrl+M 不应弹层）
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
  e.preventDefault();
  if (overlay) overlay.toggle();
}

/**
 * 安装：建浮层、挂热键、读盘铺底图、恢复几何。幂等。
 * @param {object} ctx reactor 上下文
 * @returns {boolean} 成功
 */
function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;
  overlay = new MapOverlay(makeHandlers());
  // 尺寸以 SERVER（本服可扫范围 408×952）为准，与扫描/网格/底图一致；不用 worldMap.size()（202 含边境带 568）
  overlay.mount(mapStore, { cols: SERVER.cols, rows: SERVER.rows });
  overlay.setSubs(cfg.subs);
  if (overlay.view) {
    overlay.view.setClassifyCtx(classifyCtx());
    overlay.view.setFilter(new Set(cfg.subs), !!cfg.showOther);
    overlay.view.setGrid(SCAN_GRID);
  }
  window.addEventListener('keydown', onKeydown, true);
  // 视角切区事件（游戏发 (k, subMap)）；常量取不到时仅靠可见期轮询兜底
  try {
    const E = game.get('EventId');
    const evName = E && E.EventId && E.EventId.SERVER_VIEW_CHANGE;
    if (evName) ctx.on.event(evName, (k) => onViewChange(k));
    else log.warn('EventId.SERVER_VIEW_CHANGE missing, rely on visible-time poll.');
  } catch (e) {
    log.warn('subscribe SERVER_VIEW_CHANGE failed: %s', e && e.message);
  }
  // 实体数据不在此读盘（懒加载：浮层首次可见才走 ensureBucket）；底图是纯程序化噪声，无数据也能铺
  buildTerrainBase();
  // 先把徽标/尺寸/过滤就位（内存空，渲染自然为空；读盘完成后 ensureBucket 会再应用一次）
  applyView(targetVk());
  // 几何存档：读盘失败（命名空间未设等）静默用默认
  storage
    .get(GEOM_KEY)
    .then((g) => {
      if (g && overlay) overlay.setGeom(g);
    })
    .catch(() => {});
  // 列宽比例存档：横屏/竖屏各一套；读不到就用内置默认比例，不影响首开
  storage
    .get(COL_WIDTH_KEY)
    .then((r) => {
      if (r && overlay) overlay.setColWidths(r);
    })
    .catch(() => {});
  installed = true;
  log.info('global map installed (Ctrl+M).');
  return true;
}

/**
 * 注入面板配置（configure 更新模块 cfg 并即时应用到已建浮层）。
 * @param {object} partial {enabled, dwellMs, jitterMs, ttlHours, showMarch, groups}
 * @returns {object} 当前 cfg
 */
function configure(partial) {
  if (!partial) return cfg;
  ['dwellMs', 'jitterMs', 'ttlHours'].forEach((k) => {
    if (partial[k] == null) return;
    const n = Number(partial[k]);
    if (isFinite(n) && n >= 0) cfg[k] = n | 0;
  });
  // 块尺寸不再可配：网格为定标固定格（SCAN_GRID，按 901 回点窗标定）；viewLevel 锁 1，忽略面板传入
  if (typeof partial.showMarch === 'boolean') cfg.showMarch = partial.showMarch;
  if (typeof partial.showOther === 'boolean') cfg.showOther = partial.showOther;
  if (Array.isArray(partial.subs)) cfg.subs = normalizeSubs(partial.subs);
  if (Array.isArray(partial.subs) || typeof partial.showOther === 'boolean') {
    if (overlay) overlay.setSubs(cfg.subs);
    if (overlay && overlay.view) {
      overlay.view.setClassifyCtx(classifyCtx());
      overlay.view.setFilter(new Set(cfg.subs), !!cfg.showOther);
    }
  }
  return cfg;
}

/**
 * 激活（进入 NWorldMap 态）：地形符号此刻可用，补铺一次底图。无周期触发器（扫图手动）。
 * @param {object} ctx
 */
function run(ctx) {
  ctxRef = ctx;
  buildTerrainBase();
  ctx.on.req(CMD_GET_WORLD_INFO, (ev) => {
    if (!scanner.isBusy() || !ev || typeof ev.ts !== 'number') return;
    scanReqLog.push({ ts: ev.ts, scan: scanner.isCurrentRequest(ev.data) });
    if (scanReqLog.length > 64) scanReqLog.shift();
  });
  ctx.on.resp(CMD_GET_WORLD_INFO, (ev) => {
    // 139 行军先入账：扫描块应答也要收（与 isScanResponse 归并路径互补），命中即秒级到达时刻。
    ingestMarchList(ev && ev.data);
    // 扫描请求由 scanner 的 sendGuarded 回调统一归并；此处再吃一次会重复解析/提取扩展并刷新整表。
    if (isScanResponse(ev)) return;
    const vk = lastVk || targetVk();
    if (!vk) return;
    // 游戏自发 901 只吃增量；扫描器已在应答路径入全量，避免双写。
    if (scanner.ingestWorldInfo(ev && ev.data, vk, 0, false) && overlay && overlay.view)
      overlay.view.markEntitiesDirty();
    refreshListThrottled();
  });
  ctx.on.push(21380, (ev) => {
    // 进入事件记入账本（轮次锚点）；推送只提示不自动发 901，用户点「开始扫描」再主动采集。
    const sid =
      Number(ev && ev.data && ev.data.crossTreasureCrossIn && ev.data.crossTreasureCrossIn.sid) ||
      0;
    const ts = Number(ev && ev.ts) || Date.now();
    if (recordShipEntry(sid, ts)) {
      for (const row of listShips.values()) applyShipEntry(row);
      refreshListThrottled();
    }
    if (overlay && activeTab === 'ship') {
      overlay.toast('检测到新的夺宝飞船汇入，请点击「开始扫描」更新');
    }
  });
}

/**
 * 暂停：复位两个托管定时器的模块句柄。定时器本体已由 reactor 代清（ctx.clearInterval 对已清句柄 no-op），
 * 这里必须置 null——否则 startVkPoll/startShieldTimer 的幂等守卫会拿陈旧句柄挡住 resume 后重启。
 * 可见性驱动的 start/stop 语义不变，托管只是 pause 兜底（离开世界态时 onVisibleChange 未必触发）。
 */
function pause() {
  stopVkPoll();
  stopShieldTimer();
  cancelListRefresh();
  scanReqLog.length = 0;
  shipEntryLedger = new Map();
  march139Ledger = new Map();
  if (intel) intel.reset();
}

reactor.register({
  id: 'globalMap',
  kinds: ['homeland', 'adp_war', 'csb'],
  label: '全局地图',
  storageKey: 'pocketcc.globalMap.config',
  symbols: ['dataCenter', 'terrainModel?', 'eventIds?'],
  defaults: {
    enabled: DEFAULTS.enabled,
    dwellMs: DEFAULTS.dwellMs,
    jitterMs: DEFAULTS.jitterMs,
    viewLevel: DEFAULTS.viewLevel,
    ttlHours: DEFAULTS.ttlHours,
    showMarch: DEFAULTS.showMarch,
    subs: DEFAULTS.subs.slice(),
    showOther: DEFAULTS.showOther,
  },
  fields: [
    { key: 'dwellMs', label: '每块停留(毫秒)', min: 800, step: 100, section: '扫描节奏' },
    { key: 'jitterMs', label: '停留抖动(毫秒)', min: 0, step: 100, section: '扫描节奏' },
    { key: 'ttlHours', label: '数据有效期(小时)', min: 1, step: 1, section: '持久化' },
    { key: 'showMarch', label: '记录行军', type: 'checkbox', section: '持久化' },
    {
      key: 'clearAllBtn',
      type: 'button',
      section: '持久化',
      label: '清空全部区数据（内存 + 磁盘）',
      busyText: '清理中…',
      onClick: clearAllBuckets,
    },
    {
      key: 'subs',
      type: 'multiopts',
      label: '显示单位类型',
      section: '类型筛选',
      options: FILTER_TREE.reduce((a, c) => {
        for (const s of c.subs) a.push({ value: s.key, label: c.label + '·' + s.label });
        return a;
      }, []),
    },
  ],
  toModuleCfg: function (c) {
    return {
      dwellMs: c.dwellMs,
      jitterMs: c.jitterMs,
      viewLevel: c.viewLevel,
      ttlHours: c.ttlHours,
      showMarch: c.showMarch,
      subs: c.subs,
      showOther: c.showOther,
    };
  },
  places: ['world'],
  install: install,
  // 手机无快捷键：面板行内「唤出」按钮（core/ui 面板级委托调用）——开浮层并像点空白处一样收起面板
  panelOpen: function () {
    if (!overlay) {
      log.debug('panelOpen skipped: overlay not installed (feature disabled?)');
      return;
    }
    overlay.toggle();
    bus.emit(EVT.PANEL_CLOSE);
  },
  configure: configure,
  run: run,
  pause: pause,
});
