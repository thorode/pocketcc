/**
 * pocketcc.core.homeSnap —— HomeMap 组件离场景快照（侵入式游戏钩子，秘密武器空投 world 支持专用）
 *
 * 背景：游戏原生选点 HomeMap.findValidAirDropBoxArea 是 HomeMap 组件实例方法，组件离开 Home 即 cpnDestroy 置 null，
 *   world 里拿不到活组件 → 无法原生选点。自研复刻选点已被真机证伪（46 发零建箱，见 secret-weapon-drop 头注「投放建箱根因演进」）。
 * 方案（竞品A/B 已验证同款）：钩 HomeMap.prototype.onSceneEnded，在离开 Home 销毁前一刻把整个组件实例克隆冻结成快照，
 *   world 里对快照调原生 findValidAirDropBoxArea。选点链自包含在 this（BuildingItems/_homeLagCache/mapNode）+ 全局表/静态工具，
 *   不读 UIManager 门面，故无需改门面（比竞品少一步侵入）。快照保留原型方法 + 占用数组深拷 + 伪造 camera（保 zoomRatio 与离开时位置，
 *   原生选点锚视口中心经 convertToContainerPosition 依赖 camera/mapNode 变换）。
 * 侵入性声明（用户 2026-11-16 明确接受）：本模块 monkey-patch 游戏 HomeMap.prototype.onSceneEnded（只读克隆后调原版，不改游戏数据态），
 *   是 pocketcc「只读+发包」纪律的显式例外，仅限本用途；钩子幂等安装一次，不随 feat pause 卸载。
 * 时效边界：快照冻结于离开 Home 一刻，不追踪其后 10101/10109 占用变化（主城占用在 world 期间基本稳定，空投选点足够）。
 * 消费方：秘密武器空投（base+world）、战备坞训练落点（places=['world']，进基地时 feat 已 pause，
 *   由本模块的场景变更重试 + 1s 轮询在基地停留期间直接预克隆活组件，见 armRetry）。
 *   纯大世界会话（刷新后从未进过 Home，无快照）另有无场景虚拟实例回退 virtualHomeMap()：
 *   原生选点链只依赖登录占位数组 + 静态地形，不读场景数据，故回基地不再是前提。
 * 就绪口径：只接受已加载出 BuildingItems 的快照；刚进基地的空组件会被丢弃并继续轮询，
 *   否则空快照会停掉轮询，world 里落点搜索拿不到任何主城建筑。
 */
import { game } from './game.js';
import { createAcl } from './acl-engine.js';
import { bus, EVT } from './bus.js';

const { ns, SYM, log } = createAcl('HOMESNAP');

/** @type {object|null} 离开 Home 时克隆冻结的 HomeMap 组件快照（world 选点用）；从未离开过 Home/钩子未装则 null */
var snap = null;
/** @type {object|null} 无场景虚拟 HomeMap 实例（原型选点方法 + 空场景态）；首次构造后复用 */
var virtual = null;
/** @type {boolean} onSceneEnded 钩子是否已安装（幂等，模块单例生命周期内只装一次） */
var hooked = false;
/** @type {boolean} 自愈补装机制是否已挂（幂等） */
var retryArmed = false;
/** @type {number} 1s 补装/预克隆轮询句柄（捕获或达上限后清零） */
var retryTimer = 0;
/** @type {number} 本轮轮询已执行次数（场景变更重置） */
var retryTicks = 0;

/** @type {number} 补装/预克隆轮询间隔（毫秒）：基地停留可能只 2s，必须 1s 内抓到活组件 */
const RETRY_EVERY_MS = 1000;
/** @type {number} 轮询上限（次）：持续未捕获就停表，场景变更会重新起表，避免常驻空转 */
const RETRY_MAX_TICKS = 300;

/**
 * 快照是否带了可用主城数据。刚进基地时 HomeMap 组件已存在但 BuildingItems 还是空的，
 * 这份空快照一旦被接受，轮询就停了，world 里的落点搜索永远拿不到建筑（真机 20261212）。
 * @param {object|null} c 克隆快照
 * @returns {boolean}
 */
function hasBuildings(c) {
  return !!(c && Array.isArray(c.BuildingItems) && c.BuildingItems.length > 0);
}

/**
 * 从活 HomeMap 立即预克隆并冻结快照（在基地内任意一拍调用都合法）。
 * 战备坞只在大世界运行，进基地即 pause，feat 自己的 tick 停了；靠下面的核心级轮询
 * 在基地停留期间抓到活组件，离开基地后 war-dock 才有落点快照可用。
 * 只接受已加载出建筑的数据；空组件不算捕获，轮询继续等主城加载完成。
 * @returns {boolean} 是否已有快照（含原本已捕获）
 */
function captureLive() {
  if (snap) return true;
  try {
    var UM = ns(game.get(SYM.modules.uiManager));
    var live = UM && typeof UM.Instance === 'function' ? UM.Instance().HomeMap : null;
    if (!live) return false;
    var c = cloneFrom(live);
    if (!hasBuildings(c)) return false;
    snap = c;
    log.info('HomeSnap pre-captured from live HomeMap. buildings=%d', c.BuildingItems.length);
    return true;
  } catch (e) {
    log.debug('HomeSnap pre-capture skipped: %s', e && (e.message || e));
    return false;
  }
}

/** 起轮询表（幂等；捕获成功或达上限即停，场景变更可再起） */
function armTimer() {
  if (retryTimer) return;
  retryTicks = 0;
  retryTimer = setInterval(function () {
    retryTicks++;
    if (!hooked) installHomeSnap();
    else if (snap || captureLive()) {
      stopRetry();
      return;
    }
    if (retryTicks >= RETRY_MAX_TICKS) stopRetry();
  }, RETRY_EVERY_MS);
}

function stopRetry() {
  if (retryTimer) {
    clearInterval(retryTimer);
    retryTimer = 0;
  }
}

/**
 * 钩子/快照未就位时自愈：场景变更即时重试 + 1s 轮询兜底（钩子已装但没快照也继续抓活组件）。
 * 调用方可能只在大世界运行（如战备坞 places=['world']）：进基地期间 feat 已 pause，
 * 无法靠 feat 自己的 tick 补装；本模块自行挂载，保证「先回基地」那段停留能装钩并预克隆。
 */
function armRetry() {
  if (!retryArmed) {
    retryArmed = true;
    bus.on(EVT.SCENE_CHANGE, function () {
      if (snap) return;
      if (!hooked) installHomeSnap();
      else captureLive();
      if (!snap) armTimer();
    });
  }
  armTimer();
}

/**
 * 取当前 HomeMap 快照（world 里活组件缺失时的原生选点回退）。
 * @returns {object|null} 克隆的 HomeMap 实例（保留 findValidAirDropBoxArea 等原型方法）；无快照返回 null
 */
export function homeSnap() {
  return hasBuildings(snap) ? snap : null;
}

/**
 * 无场景虚拟 HomeMap 实例：活组件与离场景快照都没有（纯大世界会话，刷新后从未进过 Home）时的选点来源。
 * 原生 `GetFreePosForArmy → getPosNearBy → checkNearByPos` 只用原型方法 + 静态 HomeMapUtils + 登录下发的
 * `UserData.HomeFreePoints/HomeItemPoints/HomeObstaclePoints/GroundPoints` + 启动加载的静态地形表，
 * 不读 BuildingItems/节点/camera；唯一的实例态 `_homeLagCache` 置空即等价「无本地待落地块」。
 * 数据未就绪（占位数组为空/地形表缺失）时原生搜索自然返回 -1，调用方 fail-closed。
 * @returns {object|null} HomeMap 原型实例（空场景态）；HomeMap 类未加载返回 null
 */
export function virtualHomeMap() {
  if (virtual) return virtual;
  try {
    var HM = ns(game.get(SYM.modules.homeMap));
    if (!HM || !HM.prototype || typeof HM.prototype.GetFreePosForArmy !== 'function') return null;
    virtual = Object.create(HM.prototype);
    virtual._homeLagCache = Object.create(null);
    virtual._hlcUpdateTime = 0;
    log.info('HomeSnap virtual HomeMap created (world-only session, spot search from login data).');
    return virtual;
  } catch (e) {
    log.debug('HomeSnap virtual HomeMap skipped: %s', e && (e.message || e));
    return null;
  }
}

/**
 * 从活 HomeMap 实例克隆一份快照（竞品配方：Object.assign 新实例拷全量状态 + 占用数组深拷 + 伪造 camera）。
 * @param {object} live 活 HomeMap 组件实例
 * @returns {object|null} 快照实例；HomeMap 类缺失/live 为空返回 null
 */
function cloneFrom(live) {
  var HM = ns(game.get(SYM.modules.homeMap));
  if (!HM || !live) return null;
  var cam = live.camera;
  var camPos =
    cam && cam.node && typeof cam.node.getPosition === 'function' ? cam.node.getPosition() : null;
  var s = Object.assign(new HM(), live);
  if (Array.isArray(live.BuildingItems)) s.BuildingItems = live.BuildingItems.concat();
  if (Array.isArray(live.ObstacleItems)) s.ObstacleItems = live.ObstacleItems.concat();
  if (live.buildingItemsMap instanceof Map)
    s.buildingItemsMap = new Map(live.buildingItemsMap.entries());
  if (camPos) {
    s.camera = {
      zoomRatio: cam.zoomRatio,
      node: {
        getPosition: function () {
          return camPos;
        },
      },
    };
  }
  return s;
}

/**
 * 幂等安装 onSceneEnded 克隆钩子。HomeMap 类未加载（尚未进过 Home）返回 false，调用方下次激活重试。
 * 安装时若活组件在场（正在 Home），立即预克隆一份，免等首次离开 Home 才有快照；
 * 钩子已装但还没快照时，每次调用都再试一次活组件预克隆（覆盖「装钩发生在 world、随后快进快出基地」）。
 * @returns {boolean} 钩子是否已就位
 */
export function installHomeSnap() {
  if (hooked) {
    if (snap) return true;
    // 已装钩但没快照：正在基地就当场克隆；不在基地则挂轮询等下一次基地停留
    if (captureLive()) stopRetry();
    else armRetry();
    return true;
  }
  var HM = ns(game.get(SYM.modules.homeMap));
  if (!HM || !HM.prototype || typeof HM.prototype.onSceneEnded !== 'function') {
    log.debug(
      'installHomeSnap: HomeMap class/onSceneEnded unavailable (not entered Home yet), retry later.',
    );
    armRetry();
    return false;
  }
  var orig = HM.prototype.onSceneEnded;
  HM.prototype.onSceneEnded = function () {
    try {
      var c = cloneFrom(this);
      if (hasBuildings(c)) {
        snap = c;
        log.debug('HomeSnap captured at onSceneEnded. buildings=%d', c.BuildingItems.length);
      }
    } catch (e) {
      log.warn('HomeSnap clone threw: %s', e && (e.message || e));
    }
    return orig.apply(this, arguments);
  };
  hooked = true;
  log.info('HomeSnap hook installed (onSceneEnded clone enables world airdrop).');
  // 正在 Home：立即预克隆，免等首次离开（覆盖「在 Home 启用 feat 后立刻切 world」与「world 启用但 HomeMap 已缓存」两态）
  if (captureLive()) stopRetry();
  else armRetry();
  return true;
}
