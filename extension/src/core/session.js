// 会话健康与恢复：自动重连（hook NetMgr 断线/连接入口 → 卡死则延迟刷新页面）、
// 活性监视（轮询 O(1) 字段覆盖静默断线）、登录成功信号，并把健康态翻转广播成 session.* 事件。
//
// 目前 session.* 仅供观察（日志 / 控制台），未接 reactor 门控——功能不因断线暂停，行为与重构前一致。
// 依据目标源码 NetMgr：showPanel(1/2/3) 是「通讯中断」弹窗唯一出口(1=onError 2=onTimeOut 3=onClose)；
// setWaitStatus 标记连接中；onConnect 为连接成功。纯事件驱动，无 UI 遍历。配置实时读 configs.reconnect。
// 刷新节奏统一：三条判定路径（断线弹窗 / 连接超时 / 活性监视）都先判卡死、再等 intervalSec 才刷新页面；
//   connectTimeoutSec 只作卡死判定阈值，不参与等待时长。等待期间会话恢复由 markConnected 撤销排队。
import { createLog } from './log.js';
import { game } from './game.js';
import { clearLoginModeFlag, syncCredentialToken } from './auto-login.js';
import { ns } from './acl-engine.js';
import { bus, EVT } from './bus.js';
import { configs } from './registry.js';
import { worldSignals } from './acl/world.js';
import { worldState } from './world/state.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=NET，与网络层共用一个面） */
const logNet = createLog('NET');

/** @type {number} 秘境场景内的重连等待（毫秒）：秘境是限时玩法，沿用主城 300s 等待会把整场打没 */
const REALM_RELOAD_DELAY_MS = 20 * 1000;
/** @type {number} 秘境独立 socket 缺失多久（从进入秘境起算）判为连接未建立（毫秒） */
const REALM_SOCKET_GRACE_MS = 15 * 1000;

/**
 * 当前是否在秘境地图（Kind=pab）。面板/门控与这里共用 worldState 单一真相。
 * @returns {boolean}
 */
function inRealm() {
  try {
    return worldState.current().kind === worldState.KIND.pab;
  } catch (e) {
    return false;
  }
}

/**
 * 秘境独立 socket 探针（只读）：`known=false` 表示符号不可得（游戏版本漂移），调用方应完全跳过判定，
 * 不能把「读不到」当成「已断开」——否则每次进秘境宽限期一过就误刷新。
 * @returns {{known:boolean, hasSocket:boolean, states:number|null}}
 */
function realmSocketProbe() {
  try {
    // TMWatchNetMgr 是 __esModule+default 形态，Instance 挂在 .default 上，必须先 ns() 解包
    const C = ns(game.get('TMWatchNetMgr'));
    if (!C) return { known: false, hasSocket: false, states: null };
    const inst = C.Instance;
    const sock = inst && inst._socket;
    let states = null;
    if (sock) {
      const s = sock.states != null ? sock.states : sock._states;
      states = s != null ? Number(s) : null;
    }
    return { known: true, hasSocket: !!sock, states: states };
  } catch (e) {
    return { known: false, hasSocket: false, states: null };
  }
}

// ─────────────────────────── 会话健康态（广播用，带翻转去重防刷） ───────────────────────────
/** @type {boolean} 当前会话是否健康 */
let healthy = false;

/**
 * 置健康并广播 session.healthy（已健康则去重）
 * @param {string} reason 变健康的缘由（日志与事件载荷）
 */
function setHealthy(reason) {
  if (healthy) return;
  healthy = true;
  logNet.info('session healthy: %s', reason);
  bus.emit(EVT.SESSION_HEALTHY, { reason: reason });
}

/**
 * 置不健康并广播 session.unhealthy（已不健康则去重）
 * @param {string} reason 卡死缘由
 */
function setUnhealthy(reason) {
  if (!healthy) return;
  healthy = false;
  logNet.warn('session unhealthy: %s', reason);
  bus.emit(EVT.SESSION_UNHEALTHY, { reason: reason });
}

// ─────────────────────────── 自动重连：刷新限流 ───────────────────────────
/** @type {string} sessionStorage 里的刷新时刻列表键 */
const RELOAD_LOG_KEY = 'pocketcc.reloadLog';
/** @type {number} 限流窗口（5 分钟内） */
const RELOAD_WINDOW_MS = 5 * 60 * 1000;
/** @type {number} 窗口内最多刷新次数 */
const RELOAD_MAX = 3;
/** @type {boolean} 本轮限流提示是否已打过（活性监视每 2 秒重试判定，去重防刷屏；成功排程或会话恢复后复位） */
let reloadLimitLogged = false;

/**
 * 读窗口内的刷新时刻列表（已过期项过滤掉）
 * @returns {number[]} 时间戳数组
 */
function readReloadLog() {
  const now = Date.now();
  let records;
  try {
    records = JSON.parse(sessionStorage.getItem(RELOAD_LOG_KEY) || '[]');
  } catch (e) {
    records = [];
  }
  return records.filter((t) => now - t < RELOAD_WINDOW_MS);
}

/**
 * 当前是否还允许再刷新一次（限流闸门）
 * @returns {boolean}
 */
function allowReload() {
  return readReloadLog().length < RELOAD_MAX;
}

/** 记一笔本次刷新时刻 */
function pushReloadLog() {
  const records = readReloadLog();
  records.push(Date.now());
  sessionStorage.setItem(RELOAD_LOG_KEY, JSON.stringify(records));
}

/** 清空刷新计数（会话确认健康后调用，避免旧记录卡住下次自愈） */
function resetReloadLog() {
  sessionStorage.removeItem(RELOAD_LOG_KEY);
  reloadLimitLogged = false;
}

/** @type {number|null} 延迟刷新定时器 */
let reloadTimer = null;
/** @type {number|null} 连接超时定时器 */
let connectTimer = null;
/** @type {number} 开始重连的时刻；0=非连接中 */
let connectingSince = 0;

/** 取消已排队的延迟刷新 */
function cancelReload() {
  if (reloadTimer) {
    clearTimeout(reloadTimer);
    reloadTimer = null;
  }
}

/**
 * 发现卡死：先广播 unhealthy，再按重连配置与限流决定是否排一次页面刷新。
 * 所有判定路径统一等待 intervalSec 再刷新（不再有立即刷新分支），等待期间恢复由 markConnected 撤销。
 * @param {string} reason 卡死缘由（日志）
 */
function scheduleReload(reason) {
  // 健康态独立于「是否启用自动刷新」：即便重连关着，检测到卡死也广播 unhealthy
  setUnhealthy(reason);
  const rc = configs.reconnect;
  if (!rc.enabled) return;
  if (reloadTimer) return;
  if (!allowReload()) {
    if (!reloadLimitLogged) {
      reloadLimitLogged = true;
      logNet.info(
        'reload limit reached within window, auto-reconnect halted, manual action required',
      );
    }
    return;
  }
  reloadLimitLogged = false;
  // 秘境限时玩法不走用户给主城配的长等待：卡死 20s 内就刷新，避免整场被 300s 等待拖没。
  const delay = inRealm() ? REALM_RELOAD_DELAY_MS : rc.intervalSec * 1000;
  logNet.info(`stuck detected: ${reason}, reloading in ${(delay / 1000).toFixed(0)}s`);
  reloadTimer = setTimeout(() => {
    pushReloadLog();
    logNet.info(`auto-reconnect: reloading page (${reason})`);
    window.location.reload();
  }, delay);
}

/** 解除连接超时定时器 */
function disarmConnectTimeout() {
  if (connectTimer) {
    clearTimeout(connectTimer);
    connectTimer = null;
  }
}

/** 挂连接超时定时器：到点仍在连接中即判卡死（判定后按 intervalSec 排队刷新） */
function armConnectTimeout() {
  if (connectTimer) return;
  connectTimer = setTimeout(() => {
    connectTimer = null;
    if (connectingSince) scheduleReload('connect-timeout');
  }, configs.reconnect.connectTimeoutSec * 1000);
}
/** 标记进入重连中（并挂连接超时） */
function markConnecting() {
  if (!connectingSince) connectingSince = Date.now();
  armConnectTimeout();
}

/** 标记连接成功：清计时、撤刷新、置健康 */
function markConnected() {
  connectingSince = 0;
  disarmConnectTimeout();
  cancelReload();
  setHealthy('connected');
}

/**
 * hook NetMgr 的断线/连接入口（showPanel / setWaitStatus / onConnect），驱动上面的状态机。
 * 由 boot.js 在配置就绪后调用一次。
 */
export function installReconnectHooks() {
  const net = game.get('NetMgr').NET;

  const origShowPanel = net.showPanel;
  net.showPanel = function (code) {
    scheduleReload(`disconnect-dialog(${code})`);
    return origShowPanel.apply(this, arguments);
  };

  const origSetWaitStatus = net.setWaitStatus;
  net.setWaitStatus = function (wait) {
    if (wait) markConnecting();
    else markConnected();
    return origSetWaitStatus.apply(this, arguments);
  };

  const origOnConnect = net.onConnect;
  net.onConnect = function () {
    markConnected();
    resetReloadLog();
    return origOnConnect.apply(this, arguments);
  };
}

// ─────────────────────────── 活性监视：覆盖静默断线 ───────────────────────────
//   如「账号重复登录」场景客户端走 NetMgr.close()→Socket.close()，只把 _states 置 CLOSED(2)，
// 不触发 onClose/onError/showPanel/setWaitStatus 任何回调（见 Socket），故只能轮询 O(1) 字段：
//   信号1 states !== SocketStates.CONNECTED(1)；信号2 lastReceiveTime 停滞超过阈值（服务器不再回包，含心跳）。
/** @type {number} 断线持续起始时刻；0=正常 */
let stuckSince = 0;
/** @type {boolean} 活性监视是否已启动（setInterval 只挂一次） */
let livenessStarted = false;

/**
 * 启动活性监视轮询（2 秒一次，O(1) 读字段）：
 * 覆盖「静默断线」——客户端走 NetMgr.close() 不触发任何回调，只能靠 states 与 lastReceiveTime 两信号判定。
 * 判定成立后与其它路径一致：按 intervalSec 排队刷新，期间每拍重试被 reloadTimer 去重。
 */
function startLivenessWatch() {
  const net = game.get('NetMgr').NET;
  const CONNECTED = game.get('SocketCore').SocketStates.CONNECTED;
  /** @type {number} 进入秘境的时刻；0=不在秘境（独立 socket 宽限期基准） */
  let realmSince = 0;
  setInterval(() => {
    const rc = configs.reconnect;
    if (!rc.enabled) return;
    const now = Date.now();
    // 秘境独立通道探针：秘境 req 全走 TMWatchNetMgr._socket，主通道呼吸包正常不代表它活着；
    //   连接时 new、断开时置 null，_states 已 CLOSED 同样判定。符号不可得（known=false）时不判，防误刷新。
    const realm = inRealm();
    if (realm) {
      if (!realmSince) realmSince = now;
    } else {
      realmSince = 0;
    }
    let realmDisconnected = false;
    let realmMissing = false;
    if (realm) {
      const probe = realmSocketProbe();
      if (probe.known) {
        if (probe.hasSocket) {
          realmDisconnected = probe.states != null && probe.states !== CONNECTED;
        } else if (now - realmSince > REALM_SOCKET_GRACE_MS) {
          realmMissing = true; // 进图宽限期后仍无独立 socket：连接没建立
        }
      }
    }
    const disconnected = net.states !== CONNECTED || realmDisconnected || realmMissing;
    const trafficStale = now - net.lastReceiveTime > rc.connectTimeoutSec * 1000;
    if (disconnected || trafficStale) {
      if (!stuckSince) stuckSince = now;
      else if (now - stuckSince > rc.connectTimeoutSec * 1000) {
        scheduleReload(
          realmDisconnected
            ? 'realm-socket-not-connected'
            : realmMissing
              ? 'realm-socket-missing'
              : disconnected
                ? `socket-not-connected(states=${net.states})`
                : 'no-server-traffic',
        );
      }
    } else {
      stuckSince = 0;
      cancelReload();
      // 流量恢复（含 trafficStale 这种 states 仍 CONNECTED、不会再触发 onConnect 的情形）→ 回健康
      setHealthy('traffic-resumed');
    }
  }, 2000);
}

// ─────────────────────────── 启动/登录看门狗：覆盖「登录前维护卡死」 ───────────────────────────
//   服务器更新维护时客户端停在 Launch/Login 场景弹「版本公告 / 服务器维护」面板，登录流程走不到头：
//   既不调 NetMgr.showPanel（那是连接建立后的断线弹窗），又因收不到 LOGIN_SUCCESS 而永不启动活性监视，
//   上面两套自愈全部失效。这里补一条独立通道：订阅 scene.change，若长时间停在 boot 语义场景
//   （Launch/Login）且始终没等到 LOGIN_SUCCESS，就直接刷新页面重试，直到真正确认登录成功。
//   与断线重连不同：本通道刻意绕开 5 分钟 3 次的限流窗口（维护常达 10-15 分钟，走限流会中途彻底闸死），
//   每次刷新后页面重启、宽限期重新计时，天然形成「每 LAUNCH_GRACE_MS 重试一次」的节奏。
/** @type {number} boot 场景宽限期：进入 Launch/Login 后超过此时长仍未登录，判为维护卡死并刷新（毫秒） */
const LAUNCH_GRACE_MS = 90 * 1000;
/** @type {number} 看门狗轮询节奏（毫秒）：仅用于到点判定，实际刷新节奏由宽限期决定 */
const WATCHDOG_POLL_MS = 5 * 1000;

/** @type {boolean} 是否已收到 LOGIN_SUCCESS（收到即永久解除看门狗） */
let loginConfirmed = false;
/** @type {number} 进入 boot 场景（未登录）的起始时刻；0=当前不在 boot 卡死态 */
let bootSince = 0;
/** @type {number|null} 看门狗轮询定时器 */
let watchdogTimer = null;

/** 解除并停用启动看门狗（登录确认后调用） */
function disarmLaunchWatchdog() {
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  bootSince = 0;
}

/**
 * 安装启动/登录看门狗：boot.js 在配置就绪后随 installReconnectHooks 一起调用一次。
 * 幂等：已装或登录已确认则直接返回。
 */
export function installLaunchWatchdog() {
  if (watchdogTimer || loginConfirmed) return;
  // 订阅场景切换：进入 boot（Launch/Login）起表，离开 boot 归零（scene-watcher 只在真改名时才广播，不会自我重置宽限期）
  bus.on(EVT.SCENE_CHANGE, ({ name }) => {
    if (loginConfirmed) return;
    const inBoot = worldSignals.sceneSemantic() === 'boot';
    bootSince = inBoot ? Date.now() : 0;
    if (inBoot) logNet.debug('launch watchdog: entered boot scene %s', name);
  });
  // 兜底自检：安装时可能已身处 boot 且错过初次 scene.change（scene-watcher 早于本 hook 广播过）
  if (worldSignals.sceneSemantic() === 'boot') bootSince = bootSince || Date.now();
  watchdogTimer = setInterval(() => {
    const rc = configs.reconnect;
    if (!rc || !rc.enabled) return; // 自动重连总开关关着 → 看门狗也不动作
    if (loginConfirmed) {
      disarmLaunchWatchdog();
      return;
    }
    if (!bootSince) return;
    // 仍停在 boot 场景才算数（scene.change 漏推时以现场语义复核，离开则归零）
    if (worldSignals.sceneSemantic() !== 'boot') {
      bootSince = 0;
      return;
    }
    if (Date.now() - bootSince < LAUNCH_GRACE_MS) return;
    logNet.info('launch watchdog: pre-login maintenance stall in boot scene, reloading to retry');
    bootSince = Date.now(); // 复位计时（刷新后本上下文即销毁，此行仅防御同页重复刷新）
    window.location.reload();
  }, WATCHDOG_POLL_MS);
}

// ─────────────────────────── 登录成功信号 ───────────────────────────
//   仅用于「会话健康」——清零重连计数 + 广播 healthy + 启动活性监视。
//   功能启动不挂这里（见 boot.js watchHomeMapReady）：LOGIN_SUCCESS 只代表 net 登录态就绪，主城场景可能仍在加载。
/**
 * 监听登录成功（FWSMvc LOGIN_SUCCESS）：清零重连计数、广播健康、首次启动活性监视。
 * 功能启动不挂这里（见 boot.js watchHomeMapReady）。
 */
export function watchLoginSuccess() {
  const FWSMvc = game.get('FWSMvc');
  const conn = new FWSMvc.FMessageConnectionAbstract();
  conn.onFMessage_LOGIN_SUCCESS = () => {
    logNet.info('LOGIN_SUCCESS captured');
    clearLoginModeFlag(); // 扫码标签首次登录成功：下次刷新恢复免密回放
    syncCredentialToken(); // 本次 serverlist 新签发的 token 回写账号库，避免库里长期停在旧 token
    resetReloadLog(); // 会话恢复健康，清零重连计数
    setHealthy('login-success');
    // 登录真正确认：永久解除启动/登录看门狗（维护卡死自愈到此为止，之后交断线重连/活性监视接管）
    loginConfirmed = true;
    disarmLaunchWatchdog();
    if (!livenessStarted) {
      livenessStarted = true;
      startLivenessWatch();
    }
  };
  conn.connect();
}
