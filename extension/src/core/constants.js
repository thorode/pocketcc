// pocketcc 两个 world（MAIN / ISOLATED）之间 postMessage 协议的命名空间，兼「发布通道」的实例命名收口。
// NS 两边必须同值，否则 storage 代理静默失效；故集中一处，content.js 与 bridge.js 各自打包内联。
//
// 通道（channel）是**版本号之外的独立维度**：dev / snapshot / release 三套构建的 manifest.key 不同
// ⇒ 扩展 ID 不同 ⇒ 可以同时装在一个浏览器里。凡是「按扩展实例命名」的符号都必须带通道后缀，
// 否则同名协议（__ns）与同名存储键会在同一个游戏页上互相串台——那等于同一个账号跑了两套自动化。
// 正式通道刻意留空后缀：存量用户的键名与协议一字不变，零迁移。

/** @type {'dev'|'snapshot'|'release'} 构建期注入的通道名；未注入时按 release 处理（宁可不加后缀，也不把正式包当 dev） */
const CHANNEL =
  typeof __PCC_CHANNEL__ === 'string' && __PCC_CHANNEL__ ? __PCC_CHANNEL__ : 'release';

/** @type {string} 通道后缀：正式为空串，其余为 `.dev` / `.snapshot` */
export const CHAN_SUFFIX = CHANNEL === 'release' ? '' : `.${CHANNEL}`;

/** @type {string} 本次构建的发布通道名（面板/欢迎页展示用，取值 dev | snapshot | release） */
export const CHANNEL_NAME = CHANNEL;

/** @type {string} 协议命名空间标识（消息体 __ns 字段） */
export const NS = `pocketcc${CHAN_SUFFIX}`;

/** @type {string} 存储键前缀的根段（core/player.js 在其后接 `u{uid}.` 组成完整命名空间） */
export const STORAGE_ROOT = `pocketcc${CHAN_SUFFIX}`;

/**
 * 多账号凭证库的 chrome.storage.local 键（字面键，不参与远程体 storage 的 UID 前缀）。
 * 写者：popup（增删改/导入整库）与 auto-login 的登录成功回写（只刷新已存在记录的 token）；
 * page-boot 只读（按 URL uid 预置 token）。
 * @type {string}
 */
export const CRED_KEY = `${STORAGE_ROOT}.credentials`;

/** @type {number} 凭证库结构版本（v2 = {v:2, entries:{uid:rec}}） */
export const CRED_SCHEMA = 2;

/**
 * 游戏入口地址：popup 打开账号标签、background 开机自启共用（两处必须同值）。
 * 站点根不是游戏页，不能拿根路径拼 `?uid=`，否则打不开游戏。
 * @type {string}
 */
export const GAME_HOME = 'https://warh5.rivergame.net/webgame/index.html';

/** @type {string} 登录模式 URL 参数名（`<入口>?pcc_login=1`：跳过 token 回放，停在游戏扫码登录界面） */
export const LOGIN_PARAM = 'pcc_login';

/** @type {RegExp} 登录模式 URL 判据（值必须恰为 1）：popup 拼 URL 与两个 world 的判定共用，防改名漂移 */
export const LOGIN_PARAM_RE = new RegExp(`[?&]${LOGIN_PARAM}=1(?:&|$)`);

/**
 * 登录模式的会话标记键：page-boot 在 document_start 写入（游戏会改写 URL query），
 * auto-login 读取跳过回放；LOGIN_SUCCESS 后清除，本标签下一次加载恢复正常免密。
 * sessionStorage 按标签隔离、跨同标签跳转保留，故必须带通道后缀防多通道串台。
 * @type {string}
 */
export const LOGIN_MODE_KEY = `${STORAGE_ROOT}.loginMode`;

/**
 * 开机自动打开账号标签的偏好键（全局字面键，不参与 UID 前缀）。
 * 由 popup 写入、background 在 `chrome.runtime.onStartup` 后读取；
 * 形如 `{ uids:string[], delaySec?:number, pinned?:boolean }`：勾选账号、启动后等待秒数、是否固定标签。
 * 旧值只有 `uids`（无 delaySec/pinned）时按 60 秒、固定标签读；缺省/空集合视为没有账号需要自动打开。
 * 判据只在 background（浏览器启动时没有游戏页，远程体跑不到）。
 * @type {string}
 */
export const STARTUP_KEY = `${STORAGE_ROOT}.startup`;
