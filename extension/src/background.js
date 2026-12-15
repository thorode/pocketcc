/**
 * pocketcc background service worker（MV3）
 * 三条职责：
 *   1. 代 bridge(ISOLATED) 向本地 dashcam 接收器发 POST，把录制报文与扩展日志落盘（报文只过路，写盘由 dashcam 工程负责）；
 *   2. 配置更新状态机：拉 latest.json、下远程配置 JSON、验签、写全局缓存，并把状态广播给主程序/面板。
 *   3. 开机自启：onStartup 后延迟核对，给勾选的账号打开游戏标签（判定见 core/startup-plan.js）。
 * 这些事都放这里而非 content/MAIN：service worker 用扩展自有源 + manifest host_permissions，
 * 不受游戏页 connect-src 与 https→http 混合内容限制，是绕开页面 CSP 的最干净出网口。
 * 判据全在 core/update.js（纯函数、可离线单测），本文件只做 I/O、状态持有与定时。
 * 状态机六态：unconfigured → idle → checking → uptodate | ready | failed；autoCheck 为正交的用户开关位。
 */
import {
  BUNDLE_TIMEOUT_MS,
  CACHE_KEY,
  CACHE_SCHEMA,
  CHECK_INTERVAL_MIN,
  LATEST_TIMEOUT_MS,
  PREF_KEY,
  isRemoteConfigFile,
  assertUrl,
  SHELL_CHECK_INTERVAL_MS,
  STATE,
  STATE_KEY,
  WAKE_MIN_INTERVAL_MS,
  bumpFuse,
  configured,
  fuseState,
  isIntegrityReason,
  isRevoked,
  latestUrl,
  parseLatest,
  parseShell,
  pendingIdentity,
  pickBundle,
  shellUrl,
  shouldCheck,
  tagsFor,
  verifyCachedBundle,
  verifyIntegrity,
} from './core/update.js';
import { CRED_KEY, GAME_HOME, STARTUP_KEY } from './core/constants.js';
import { planStartupOpen, startupPrefsOf } from './core/startup-plan.js';
import { updateTokenInDoc } from './core/accounts-io.js';
import { normalizePort } from './core/dashcam-endpoint.js';
import { redactJsonText } from './core/redact.js';

/** @type {string} 定时复检的 alarm 名（MV3 SW 会被回收，只能用 alarms，不能用 setInterval） */
const ALARM = 'pcc-update';

/** @type {string} 页面看门狗巡检 alarm 名（每 1 分钟核对各标签心跳） */
const WD_ALARM = 'pcc-watchdog';
/** @type {number} 心跳停摆阈值（毫秒）：超过即判页面冻死/停摆，主动刷新标签自愈 */
const WD_STALL_MS = 150 * 1000;
/** @type {number} webglcontextlost 新鲜窗（毫秒）：此窗内仍报活会立即刷新（黑屏但逻辑仍在跑的形态） */
const WD_WEBGL_FRESH_MS = 90 * 1000;
/** @type {string} storage.session 心跳键前缀，键尾为 tabId；会话区随浏览器退出自清 */
const WD_KEY_PREFIX = 'pcc-wd:';

/** @type {string} 开机自动打开账号标签的一次性 alarm 名（onStartup 后按用户设置延迟触发） */
const STARTUP_ALARM = 'pcc-startup-open';
/** @type {number} 现有标签归属探测的重试轮数与间隔：慢加载的游戏需要时间才读得到实时 UID */
const PROBE_ATTEMPTS = 3;
const PROBE_RETRY_MS = 5000;
/** @type {number} 串行打开时单个标签等待加载完成的上限（毫秒） */
const TAB_LOAD_TIMEOUT_MS = 10000;

/** @type {{autoCheck:boolean, dismissedId:string, blockedId:string, shellDismissedId:string}} 升级偏好（全局，冷启动 SW 也要读得到）；两个「版本号」位现在按**发布身份**记账（快照通道下同号不同摘要互不误伤） */
let pref = { autoCheck: true, dismissedId: '', blockedId: '', shellDismissedId: '' };

/** @type {object} 对外快照（面板/角标/欢迎页共用；字段口径见 snapshot()） */
let snap = {
  state: STATE.IDLE,
  reason: '',
  runningVer: '',
  runningFrom: 'none',
  runningSha: '',
  readyVer: '',
  readySha: '',
  pendingId: '',
  checkedAt: 0,
  failCount: 0,
  lastErr: '',
  notes: '',
  // 壳更新提醒（shell.json）的已拉取事实：与远程体状态机无关，失败也不改上面任何字段
  shellLatest: '',
  // 壳清单里的发布身份（快照通道下与 shellId 比对，判断“同号是否换了包”）
  shellLatestId: '',
  shellFile: '',
  shellNotes: '',
  shellCheckedAt: 0,
};

/** @type {boolean} 偏好与快照是否已从盘上读齐 */
let loaded = false;
/** @type {{ver:string, text:string, sha256:string, sig:string, ts:number}|null} 已验签的远程配置缓存（JSON 文本，非 JS） */
let cached = null;
/** @type {boolean} 缓存键是否已读过一次（避免每次判断都碰盘） */
let cacheLoaded = false;
/** @type {Promise<*>|null} 在途检查（并发去重：多个页面同时补检只跑一轮） */
let checking = null;
/** @type {Promise<*>|null} 在途的壳清单检查（与远程体检查互不影响，各自去重） */
let shellChecking = null;

/**
 * 造一个带 reason 分类的错误（日志分级与 UI 文案都按 reason 走，不靠猜 message）
 * @param {string} message 描述
 * @param {string} reason 分类：network|timeout|http|no-manifest|no-tag|sha-mismatch|sig-mismatch|no-sig|no-key|no-crypto
 * @returns {Error}
 */
function fail(message, reason) {
  const e = new Error(message);
  /** @type {string} */
  e.reason = reason;
  return e;
}

/**
 * @param {unknown} e 异常
 * @returns {string} 可读原因
 */
function why(e) {
  return String((e && e.message) || e);
}

/**
 * 给 fetch 加时限并取文本；非 2xx、超时、网络错误都归一为带 reason 的 Error。
 * @param {string} url 目标地址
 * @param {number} ms 超时（毫秒）
 * @param {string} label 日志用标签
 * @returns {Promise<string>} 响应文本
 */
async function timedText(url, ms, label) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw fail(`${label} http ${res.status}`, 'http');
    return await res.text();
  } catch (e) {
    if (e && e.reason) throw e;
    if (ctrl.signal.aborted) throw fail(`${label} timeout after ${ms}ms`, 'timeout');
    throw fail(`${label}: ${why(e)}`, 'network');
  } finally {
    clearTimeout(timer);
  }
}

/** @returns {string} 扩展自身版本（= 包内基线版本，构建时与 package.json 同步） */
function shellVer() {
  return chrome.runtime.getManifest().version;
}

/** @type {string} 本机壳安装包的内容身份（dist/shell-id.json，dev 构建与分发包都会写）；旧壳没有该文件 → 空串（判据退化为只比版本号） */
let shellId = '';

/**
 * 读本机壳安装包的内容身份：分发包由 package-release.mjs 按整包内容摘要生成，dev 构建由 esbuild 按 dist 摘要生成。
 * 本地资源读取，失败（2026-12 之前的旧壳）只回空串，绝不影响任何升级流程。
 * @returns {Promise<string>} 小写十六进制摘要
 */
async function readShellId() {
  try {
    const res = await fetch(chrome.runtime.getURL('dist/shell-id.json'), { cache: 'no-store' });
    if (!res.ok) return '';
    const j = await res.json();
    return String((j && j.id) || '')
      .trim()
      .toLowerCase();
  } catch (e) {
    return '';
  }
}

/**
 * 读齐偏好与快照（只真读一次）。dev 包未配置通道时状态直接归 unconfigured，不参与任何出网。
 */
async function loadOnce() {
  if (loaded) return;
  try {
    const o = await chrome.storage.local.get([PREF_KEY, STATE_KEY]);
    const p = o[PREF_KEY];
    if (p && typeof p === 'object') {
      pref = {
        autoCheck: p.autoCheck !== false,
        // 兼容读：storage 里两套键名都可能在。老键存的就是版本号，正式通道下身份串=版本号，拿来当 dismissedId/blockedId 零迁移（快照通道下顶多把那份记录当作「没点过稍后」）
        dismissedId: String(p.dismissedId || p.dismissedVer || ''),
        blockedId: String(p.blockedId || p.blockedVer || ''),
        // 壳提醒的「稍后」按发布身份记账（快照通道下同号换包仍会再提），与远程体的 dismissedId 互不静默
        shellDismissedId: String(p.shellDismissedId || ''),
      };
    }
    const s = o[STATE_KEY];
    if (s && typeof s === 'object') {
      snap = Object.assign(snap, s, {
        checkedAt: Number(s.checkedAt) || 0,
        failCount: Math.max(0, Number(s.failCount) || 0),
        shellLatest: String(s.shellLatest || ''),
        shellLatestId: String(s.shellLatestId || ''),
        shellFile: String(s.shellFile || ''),
        shellNotes: String(s.shellNotes || ''),
        shellCheckedAt: Number(s.shellCheckedAt) || 0,
      });
      // pendingVer / sha256 不是当前快照的字段（状态口径是 pendingId / runningSha / readySha），读进来即抹掉，不让废弃键长青
      delete snap.pendingVer;
      delete snap.sha256;
    }
  } catch (e) {
    console.warn('[pocketcc bg] update state load failed', e);
  }
  shellId = await readShellId();
  if (!configured()) snap.state = STATE.UNCONFIGURED;
  loaded = true;
}

/** @returns {Promise<void>} 落盘偏好 */
function savePref() {
  return chrome.storage.local.set({ [PREF_KEY]: pref }).catch(() => {});
}

/** @returns {object} 给 UI 与广播用的快照（含正交开关位） */
function snapshot() {
  return Object.assign({}, snap, {
    shellVer: shellVer(),
    shellId: shellId,
    autoCheck: pref.autoCheck,
    dismissedId: pref.dismissedId,
    blockedId: pref.blockedId,
    shellDismissedId: pref.shellDismissedId,
    fuseTripped: fuseState(snap.failCount).tripped,
    revoked: isRevoked(snap.reason),
  });
}

/**
 * 状态变更统一出口：落盘 + 广播给各 world（面板、角标、欢迎页脚据此同步）。
 * 无接收方（当前没有页面/弹窗）属正常场景，吞掉 lastError 即可。
 * @returns {object} 新快照
 */
function publish() {
  chrome.storage.local.set({ [STATE_KEY]: snap }).catch(() => {});
  try {
    chrome.runtime.sendMessage({ type: 'pcc-update-state', state: snapshot() }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {
    // 扩展上下文失效等场景：状态已落盘，下轮自愈
  }
  return snapshot();
}

/**
 * 读已下载远程体：内存镜像优先，首次读盘必须重新验签。
 * 缓存键不是可信边界（页面可经 bridge 写入），text 为空的半截记录、旧版无签名记录、
 * 摘要/签名不符的记录一律丢弃并清键，壳随后只能退到包内基线。
 * @returns {Promise<{v:number, ver:string, text:string, sha256:string, sig:string, ts:number}|null>}
 */
async function readCached() {
  if (cacheLoaded) return cached;
  cacheLoaded = true;
  try {
    const rec = (await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY];
    if (!rec || !rec.text) {
      cached = null;
      return cached;
    }
    const v = await verifyCachedBundle(rec);
    if (!v.ok) {
      console.warn('[pocketcc bg] cached bundle rejected (%s), drop it', v.reason);
      cached = null;
      await chrome.storage.local.remove(CACHE_KEY).catch(() => {});
      return cached;
    }
    cached = {
      v: CACHE_SCHEMA,
      ver: String(rec.ver || ''),
      text: String(rec.text),
      sha256: v.sha256 || String(rec.sha256 || ''),
      sig: String(rec.sig || ''),
      ts: Number(rec.ts) || 0,
    };
  } catch (e) {
    console.warn('[pocketcc bg] remote config cache read failed', e);
    cached = null;
  }
  return cached;
}

/**
 * 只读返回已验签的远程配置 JSON；无缓存/未配置时回空串，由主程序用本地默认配置继续。
 * 这里绝不返回 JS，也没有原来的“执行包”概念。
 * @returns {Promise<{ver:string,from:string,text:string,state:object}>}
 */
async function serveRemoteConfig() {
  await loadOnce();
  const c = await readCached();
  snap.runningVer = shellVer();
  snap.runningFrom = 'baseline';
  snap.runningSha = '';
  snap.readyVer = c ? c.ver : '';
  snap.readySha = c ? c.sha256 : '';
  snap.pendingId = pendingIdentity({
    runningVer: '',
    runningSha: '',
    readyVer: snap.readyVer,
    readySha: snap.readySha,
  });
  publish();
  return { ver: snap.runningVer, from: 'baseline', text: c ? c.text : '', state: snapshot() };
}

/**
 * 记一轮成功：失败计数清零、检查时刻刷新，并按是否真下载了新版落到 ready/uptodate。
 * @param {string} reason 决策原因
 */
function roundOk(reason) {
  snap.failCount = bumpFuse(snap.failCount, true);
  snap.checkedAt = Date.now();
  snap.reason = reason;
  snap.lastErr = '';
  snap.state =
    reason === 'newer' || snap.pendingId
      ? STATE.READY
      : isRevoked(reason)
        ? STATE.FAILED
        : STATE.UPTODATE;
}

/**
 * 记一轮失败：推进熔断计数，达到阈值即停用远程通道（下轮 alarms 自愈或由手动检查复活）。
 * 网络类只 info，验签类必须 warn——后者是被篡改的唯一信号。
 * @param {Error} e 带 reason 的错误
 */
function roundFail(e) {
  const reason = (e && e.reason) || 'network';
  snap.failCount = bumpFuse(snap.failCount, false);
  snap.checkedAt = Date.now();
  snap.state = STATE.FAILED;
  snap.reason = reason;
  snap.lastErr = why(e);
  const fuse = fuseState(snap.failCount);
  if (isIntegrityReason(reason)) {
    console.warn('[pocketcc bg] update integrity rejected (%s): %s', reason, snap.lastErr);
  } else {
    console.info('[pocketcc bg] update check failed (%s): %s', reason, snap.lastErr);
  }
  if (fuse.tripped) {
    console.warn('[pocketcc bg] update channel fused after %d consecutive failures', fuse.fails);
    snap.reason = 'fused';
  }
}

/**
 * 跑一轮检查：清单 → 决策 → 下载 → 验签 → 只写缓存（不碰正在运行的代码）。
 * @param {{force?:boolean}} [opts] force：手动检查/启动补检，绕过熔断与自动开关
 * @returns {Promise<object>} 新快照
 */
function runCheck(opts) {
  const force = !!(opts && opts.force);
  if (checking) return checking;
  checking = (async () => {
    await loadOnce();
    if (!configured()) {
      snap.state = STATE.UNCONFIGURED;
      snap.reason = 'unconfigured';
      return publish();
    }
    const fuse = fuseState(snap.failCount);
    if (fuse.tripped && !force) {
      snap.state = STATE.FAILED;
      snap.reason = 'fused';
      return publish();
    }
    snap.state = STATE.CHECKING;
    snap.reason = '';
    publish();
    try {
      const url = latestUrl(Date.now());
      if (!url) throw fail('update base not configured', 'unconfigured');
      const raw = await timedText(url, LATEST_TIMEOUT_MS, 'latest');
      const latest = parseLatest(raw);
      if (!latest) throw fail('latest.json unusable', 'no-manifest');
      const c = await readCached();
      const ready = { ver: c ? c.ver : shellVer(), sha256: c ? c.sha256 : '' };
      const d = pickBundle({
        readyVer: ready.ver,
        readySha: ready.sha256,
        latest: latest,
        shellVer: shellVer(),
        blockedId: pref.blockedId,
      });
      if (d.action === 'download') {
        const fileUrl = assertUrl(d.file);
        if (!fileUrl || !isRemoteConfigFile(d.file)) {
          throw fail(`unexpected remote file: ${d.file}`, 'bad-path');
        }
        // 快照通道下同一版本号可能挂着好几份配置，故带 file 精确定位标签（按 file 找不着自动回落按版本）
        const tags = tagsFor(latest, d.ver, d.file);
        if (!tags.sha256 || !tags.sig) throw fail(`no integrity tag for v${d.ver}`, 'no-tag');
        const text = await timedText(fileUrl, BUNDLE_TIMEOUT_MS, 'bundle');
        const v = await verifyIntegrity(text, d.ver, tags);
        if (!v.ok) throw fail(`verify ${v.reason}`, v.reason || 'no-crypto');
        cached = {
          v: CACHE_SCHEMA,
          ver: d.ver,
          text: text,
          sha256: v.sha256,
          sig: String(tags.sig),
          ts: Date.now(),
        };
        cacheLoaded = true;
        await chrome.storage.local.set({ [CACHE_KEY]: cached });
        snap.notes = String(latest.notes || '');
        snap.readyVer = cached.ver;
        snap.readySha = cached.sha256;
        snap.pendingId = pendingIdentity({
          runningVer: '',
          runningSha: '',
          readyVer: cached.ver,
          readySha: cached.sha256,
        });
        console.info('[pocketcc bg] remote config v%s ready (pending refresh)', d.ver);
        roundOk('newer');
      } else if (d.action === 'stay') {
        snap.notes = String(latest.notes || '');
        roundOk(d.reason);
      } else {
        // block-shell / block-unsupported：清单已停止支持本机，属人为吊销而非故障，不计入熔断
        snap.checkedAt = Date.now();
        snap.failCount = 0;
        snap.state = STATE.FAILED;
        snap.reason = d.reason;
        snap.lastErr = '';
      }
    } catch (e) {
      roundFail(e);
    }
    return publish();
  })().then(
    (r) => {
      checking = null;
      return r;
    },
    (e) => {
      checking = null;
      throw e;
    },
  );
  return checking;
}

/**
 * 拉壳更新清单（shell.json），把「最新壳版本 / zip 相对路径 / 说明」写进快照。
 * 这是季度级的软提醒，与远程体状态机完全解耦：失败只 console.debug，
 * 不写 lastErr、不计 failCount、不改 state——shell.json 缺失/损坏绝不能连累远程体升级。
 * @param {{force?:boolean}} [opts] force：面板手动检查跳过 12h 软闸；失败不记 shellCheckedAt，随下轮 alarm 重试
 * @returns {Promise<object>} 当前快照
 */
function runShellCheck(opts) {
  const force = !!(opts && opts.force);
  if (shellChecking) return shellChecking;
  shellChecking = (async () => {
    await loadOnce();
    if (!configured()) return snapshot();
    if (!force && Date.now() - (Number(snap.shellCheckedAt) || 0) < SHELL_CHECK_INTERVAL_MS) {
      return snapshot();
    }
    try {
      const url = shellUrl(Date.now());
      if (!url) return snapshot();
      const shell = parseShell(await timedText(url, LATEST_TIMEOUT_MS, 'shell'));
      if (!shell) throw new Error('shell.json unusable');
      snap.shellLatest = shell.latest;
      snap.shellLatestId = shell.id;
      snap.shellFile = shell.file;
      snap.shellNotes = shell.notes;
      snap.shellCheckedAt = Date.now();
      return publish();
    } catch (e) {
      console.debug('[pocketcc bg] shell check skipped:', why(e));
      return snapshot();
    }
  })().then(
    (r) => {
      shellChecking = null;
      return r;
    },
    (e) => {
      shellChecking = null;
      throw e;
    },
  );
  return shellChecking;
}

/**
 * 丢弃已下载的配置（用户「清除已下载配置」都走这里）
 * @returns {Promise<void>}
 */
async function dropCache() {
  cached = null;
  cacheLoaded = true;
  await chrome.storage.local.remove(CACHE_KEY).catch(() => {});
  snap.readyVer = '';
  snap.readySha = '';
  snap.pendingId = '';
}

/**
 * 命令入口：面板与壳的写操作都收敛到这里，统一返回新快照。
 * @param {string} cmd 命令名
 * @param {object} args 参数
 * @returns {Promise<object>} 新快照
 */
async function runCmd(cmd, args) {
  await loadOnce();
  const a = args || {};
  if (cmd === 'state') return snapshot();
  // refresh：面板上的手动检查，一定真去拉一次清单；check：启动后的例行补检，受最小间隔与熔断约束，不把每次刷新页面都变成一次 OSS 请求
  if (cmd === 'refresh') {
    // 壳清单与远程体并行强拉：两者互不阻塞，任一侧失败不影响另一侧
    runShellCheck({ force: true }).catch(() => {});
    return runCheck({ force: true });
  }
  if (cmd === 'check') return runCheck({});
  if (cmd === 'clear') {
    await dropCache();
    snap.state = configured() ? STATE.IDLE : STATE.UNCONFIGURED;
    snap.reason = 'cleared';
    snap.pendingId = '';
    return publish();
  }
  if (cmd === 'auto') {
    pref.autoCheck = !!a.value;
    await savePref();
    syncAlarm();
    return publish();
  }
  if (cmd === 'dismiss-shell') {
    // 壳提醒的「稍后」按发布身份记账：同一份安装包不再弹，换包（含快照同号换包）自然会再提
    pref.shellDismissedId = String(a.ver || '');
    await savePref();
    return publish();
  }
  if (cmd === 'dismiss') {
    // 「稍后」记的是发布身份（面板从快照 pendingId 拿到什么就回传什么，依旧走 ver 这个字段位）：
    // 快照通道下同号发了新正文，旧记录不该把新的也闷掉
    pref.dismissedId = String(a.ver || '');
    await savePref();
    return publish();
  }
  throw fail(`unknown update cmd: ${cmd}`, 'bad-cmd');
}

/** 按配置与开关位对齐 alarm：未配置或关了自动检查就不留定时器 */
function syncAlarm() {
  if (!configured() || !pref.autoCheck) {
    chrome.alarms.clear(ALARM, () => void chrome.runtime.lastError);
    return;
  }
  chrome.alarms.create(ALARM, { periodInMinutes: CHECK_INTERVAL_MIN });
}

/**
 * SW 唤醒即检：MV3 下 worker 每次复活都会跑到这里，故受最小间隔约束，防打爆清单地址。
 * @param {{force?:boolean}} [opts] force：安装/启动这类明确时机
 */
function wakeCheck(opts) {
  Promise.resolve()
    .then(() => loadOnce())
    .then(() => {
      syncAlarm();
      if (!configured()) {
        snap.state = STATE.UNCONFIGURED;
        publish();
        return undefined;
      }
      // 壳清单自带 12h 软闸，与远程体的 60s 唤醒闸互不影响
      runShellCheck({}).catch(() => {});
      if (
        !shouldCheck({
          now: Date.now(),
          lastCheckedAt: snap.checkedAt,
          minIntervalMs: WAKE_MIN_INTERVAL_MS,
          autoCheck: pref.autoCheck,
          force: !!(opts && opts.force),
        })
      ) {
        return undefined;
      }
      return runCheck({});
    })
    .catch((e) => console.info('[pocketcc bg] wake check skipped:', why(e)));
}

/** @type {Set<string>} page-boot 可代读/代注入的本地产物白名单：主程序固定随包发布，不含远程正文 */
const BOOT_READ_ALLOW = new Set(['dist/token-shim.js', 'dist/anti-throttle.js', 'dist/remote.js']);

/**
 * 从 tab URL 取 uid 参数（解析失败返回空串）
 * @param {string|undefined} url
 * @returns {string}
 */
function uidFromUrl(url) {
  try {
    return new URL(url || '').searchParams.get('uid') || '';
  } catch (e) {
    return '';
  }
}

/**
 * 尽力识别一个游戏标签属于哪个账号：URL 的 ?uid= 优先，其次注入 MAIN world 读实时 UID
 * （DataCenter）或标签归属记忆（sessionStorage）——会话恢复的标签可能已丢掉 query。
 * 注入失败（标签未加载/被丢弃）返回空串，调用方按「归属未知」处理。
 * @param {chrome.tabs.Tab} tab
 * @returns {Promise<string>}
 */
async function probeTabUid(tab) {
  const fromUrl = uidFromUrl(tab.url || tab.pendingUrl);
  if (/^\d+$/.test(fromUrl)) return fromUrl;
  if (tab.id == null) return '';
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      // 注入函数自包含，不引用本包符号
      func: () => {
        try {
          const dc = typeof __require === 'function' ? __require('DataCenter') : null;
          const u = dc && dc.DATA && dc.DATA.UserData && dc.DATA.UserData.UID;
          if (u) return String(u);
        } catch (e) {}
        try {
          return sessionStorage.getItem('pocketcc.tabUid') || '';
        } catch (e) {
          return '';
        }
      },
    });
    const uid = r && r.result;
    return /^\d+$/.test(uid) ? uid : '';
  } catch (e) {
    return '';
  }
}

/**
 * 收集现有游戏标签的归属：URL / 注入探测认出的记入集合，多轮重试后仍认不出的记数。
 * 会话恢复的标签可能既没有 ?uid= 又还没 boot 出 DataCenter，所以要重试而不是一次判死。
 * @returns {Promise<{openUids:Set<string>, unknown:number}>}
 */
async function collectOpenUids() {
  const openUids = new Set();
  const tabs = await chrome.tabs.query({ url: 'https://warh5.rivergame.net/*' });
  const pending = tabs.slice();
  for (let attempt = 0; attempt < PROBE_ATTEMPTS && pending.length; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, PROBE_RETRY_MS));
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      const uid = await probeTabUid(pending[i]);
      if (!uid) continue;
      openUids.add(uid);
      pending.splice(i, 1);
    }
  }
  return { openUids, unknown: pending.length };
}

/**
 * 等标签加载完成或超时：串行打开时让上一个标签先跑完 document_start 的 token 预置，
 * 避免多个标签并发写共享 localStorage（token-shim 的每标签隔离有透传窗口）。
 * @param {number} tabId
 * @param {number} timeoutMs
 * @returns {Promise<void>}
 */
function waitTabLoaded(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let timer = 0;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') finish();
    };
    timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

/**
 * 开机自动打开账号标签：给勾选∩库内∩未被现有标签占用的账号各开一个带 ?uid= 的标签
 * （page-boot 在 document_start 按 uid 预置 token → auto-login 免扫码）。标签是否固定（pinned）
 * 按用户设置，均不抢焦点，串行打开。只要存在归属未知的游戏标签就整体不开——重复登录会互踢。
 * 偏好键 STARTUP_KEY = { uids:string[], delaySec:number, pinned:boolean }；缺省/空集合时什么也不做。
 * @returns {Promise<void>}
 */
async function openAccountTabs() {
  const prefGot = await chrome.storage.local.get(STARTUP_KEY);
  const prefs = startupPrefsOf(prefGot && prefGot[STARTUP_KEY]);
  const wanted = prefs.uids;
  if (!wanted.size) {
    console.info('[pocketcc bg] startup open: no accounts selected');
    return;
  }
  const got = await chrome.storage.local.get(CRED_KEY);
  const doc = got && got[CRED_KEY];
  const entries = doc && doc.entries && typeof doc.entries === 'object' ? doc.entries : {};
  const { openUids, unknown } = await collectOpenUids();
  const plan = planStartupOpen({ wanted, entries, openUids, unknownTabs: unknown });
  if (plan.blocked) {
    console.warn(
      '[pocketcc bg] startup open: %d 个游戏标签归属未知，本次不自动打开（避免重复登录互踢）',
      unknown,
    );
    return;
  }
  if (!plan.open.length) {
    console.info('[pocketcc bg] startup open: nothing to open');
    return;
  }
  let opened = 0;
  for (const uid of plan.open) {
    try {
      const tab = await chrome.tabs.create({
        url: `${GAME_HOME}?uid=${encodeURIComponent(uid)}`,
        pinned: prefs.pinned,
        active: false,
      });
      if (tab && tab.id != null) await waitTabLoaded(tab.id, TAB_LOAD_TIMEOUT_MS);
      opened += 1;
    } catch (e) {
      console.warn('[pocketcc bg] startup open failed: uid=%s %s', uid, why(e));
    }
  }
  console.info('[pocketcc bg] startup open: planned=%d opened=%d', plan.open.length, opened);
}

/**
 * 浏览器启动后给「自动打开账号标签」排一次一次性 alarm：不用 setTimeout——MV3 SW 随时可能
 * 被回收，等待期跨不过去；alarms 能唤醒 worker。等待秒数取用户设置（下限 1 分钟；Chrome 本身允许 30s，
 * 但留给会话恢复标签 boot 太紧），且 alarm 只会更晚不会更早。
 * 没有勾选账号时不排 alarm，省一次无意义唤醒。
 * @returns {Promise<void>}
 */
async function scheduleStartupOpen() {
  const got = await chrome.storage.local.get(STARTUP_KEY);
  const prefs = startupPrefsOf(got && got[STARTUP_KEY]);
  if (!prefs.uids.size) {
    console.info('[pocketcc bg] startup open: no accounts selected');
    return;
  }
  chrome.alarms.create(STARTUP_ALARM, { delayInMinutes: prefs.delaySec / 60 });
  console.info(
    '[pocketcc bg] startup open: scheduled in %ds for %d accounts (pinned=%s)',
    prefs.delaySec,
    prefs.uids.size,
    prefs.pinned,
  );
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'pcc-wd-beat') {
    // 页面看门狗心跳（bridge 每 30s 一次）：记录报活时刻、秘境标记与 webglcontextlost 时间戳，
    // 巡检交给 WD_ALARM；这里只写不判，fire-and-forget 不回执。
    const tabId = _sender && _sender.tab && _sender.tab.id;
    if (typeof tabId === 'number') {
      chrome.storage.session.set(
        {
          [WD_KEY_PREFIX + tabId]: {
            at: Date.now(),
            realm: !!msg.realm,
            webglLostAt: Number(msg.webglLostAt) || 0,
          },
        },
        () => void chrome.runtime.lastError,
      );
    }
    return false;
  }
  if (msg && msg.type === 'pcc-boot-read') {
    // 部分 Chromium 分支（实测 Lemur/狐猴）在隔离世界 fetch 自身扩展资源会直接 Failed to fetch；
    // SW 读自己的产物属扩展源内部请求，不受该限制。
    const path = String(msg.path || '');
    if (!BOOT_READ_ALLOW.has(path)) {
      sendResponse({ ok: false, err: 'path not allowed' });
      return false;
    }
    fetch(chrome.runtime.getURL(path))
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`http ${r.status}`))))
      .then((text) => sendResponse({ ok: true, text: text }))
      .catch((e) => sendResponse({ ok: false, err: why(e) }));
    return true;
  }
  if (msg && msg.type === 'pcc-boot-exec') {
    // page-boot 的二级兜底：走 scripting API 把壳侧文件注入页面世界，不经页面脚本元素，
    // 绕开部分分支对 inline / src 的 CSP 限制。
    const path = String(msg.path || '');
    const tabId = _sender && _sender.tab && _sender.tab.id;
    if (!BOOT_READ_ALLOW.has(path) || typeof tabId !== 'number') {
      sendResponse({ ok: false, err: 'not allowed' });
      return false;
    }
    chrome.scripting
      .executeScript({ target: { tabId: tabId }, world: 'MAIN', files: [path] })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, err: why(e) }));
    return true;
  }
  if (msg && msg.type === 'pcc-cred-refresh') {
    // MAIN 只能提交「本次登录 token」，不能读库；记录存在与否、属于哪个 uid 都在后台判定。
    const token = String(msg.token || '');
    if (!token || token.length > 16384) {
      sendResponse({ ok: false, err: 'bad token' });
      return false;
    }
    chrome.storage.local
      .get(CRED_KEY)
      .then((raw) => {
        const r = updateTokenInDoc(raw[CRED_KEY], token);
        if (!r.changed) return r;
        return chrome.storage.local
          .set({ [CRED_KEY]: r.doc })
          .then(() => ({ changed: true, uid: r.uid, serverId: r.serverId }));
      })
      .then((r) =>
        sendResponse({
          ok: true,
          data: { changed: !!r.changed, uid: r.uid || '', serverId: r.serverId || 0 },
        }),
      )
      .catch((e) => sendResponse({ ok: false, err: why(e) }));
    return true;
  }
  if (msg && (msg.type === 'dashcam-flush' || msg.type === 'dashcam-log-flush')) {
    // 异步回执：return true 保持端口；失败/无接收器回 err 仅供诊断，bridge 侧已忽略、不阻断录制。
    const task = ingest(msg);
    task
      .then((status) => sendResponse({ ok: status }))
      .catch((e) => sendResponse({ err: String(e) }));
    return true;
  }
  if (msg && msg.type === 'pcc-update') {
    const task =
      msg.op === 'remote-config'
        ? serveRemoteConfig()
        : runCmd(msg.cmd, { ver: msg.ver, why: msg.why, value: msg.value });
    task
      .then((data) => sendResponse({ ok: true, data: data }))
      .catch((e) => sendResponse({ ok: false, err: why(e) }));
    return true;
  }
  // 其余消息非本 worker 职责，不响应。
  return false;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === ALARM) {
    runCheck({});
    runShellCheck({});
  }
  if (alarm && alarm.name === WD_ALARM) wdCheck();
  if (alarm && alarm.name === STARTUP_ALARM) {
    chrome.alarms.clear(STARTUP_ALARM, () => void chrome.runtime.lastError);
    openAccountTabs().catch((e) => console.warn('[pocketcc bg] startup open failed:', why(e)));
  }
});

chrome.runtime.onInstalled.addListener(() => wakeCheck({ force: true }));
chrome.runtime.onStartup.addListener(() => {
  wakeCheck({ force: true });
  scheduleStartupOpen().catch((e) =>
    console.warn('[pocketcc bg] startup open schedule failed:', why(e)),
  );
});

// 标签关闭即清心跳键（storage.session 本身随浏览器退出自清，这里是同会话内的及时清理）
chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(WD_KEY_PREFIX + tabId, () => void chrome.runtime.lastError);
});

// 顶层即执行：MV3 SW 每次被消息/事件唤醒都会重跑这里，构成「唤醒即检」的第四个触发源。
wakeCheck({});
ensureWatchdogAlarm();

/**
 * 幂等创建看门狗巡检 alarm：同名 create 会重置调度时刻，而 bridge 心跳每 30s 就会唤醒 SW、顶层随之重跑，
 * 直接 create 会让 alarm 永远等不到触发点——必须先 get 判存在，只在缺失时创建。
 */
function ensureWatchdogAlarm() {
  chrome.alarms.get(WD_ALARM, (a) => {
    void chrome.runtime.lastError;
    if (!a) chrome.alarms.create(WD_ALARM, { periodInMinutes: 1 });
  });
}

/**
 * 看门狗巡检：逐标签读心跳，判「停摆」（超时未报活）或「WebGL 已丢」（新鲜窗口内报活）→ 刷新标签。
 * 这是「保活 Worker 熔断后页面静静冻死」的兜底：页面冻结时心跳随一切 timer 停止，无人值守也能自愈。
 * 先推进 at 再 reload，避免同一故障在随后的每分钟里反复触发；reload 失败（标签已关）顺手清键。
 */
function wdCheck() {
  chrome.storage.session.get(null, (all) => {
    void chrome.runtime.lastError;
    const now = Date.now();
    for (const key of Object.keys(all || {})) {
      if (key.indexOf(WD_KEY_PREFIX) !== 0) continue;
      const tabId = Number(key.slice(WD_KEY_PREFIX.length));
      const entry = all[key];
      if (!Number.isFinite(tabId) || !entry || typeof entry.at !== 'number') continue;
      const stalled = now - entry.at > WD_STALL_MS;
      const webglLost = entry.webglLostAt > 0 && now - entry.webglLostAt < WD_WEBGL_FRESH_MS;
      if (!stalled && !webglLost) continue;
      chrome.storage.session.set(
        { [key]: { at: now, realm: !!entry.realm, webglLostAt: 0 } },
        () => void chrome.runtime.lastError,
      );
      console.warn(
        '[pocketcc bg] watchdog reload tab %s(%s): %s',
        tabId,
        entry.realm ? 'realm' : 'world',
        stalled ? 'heartbeat stalled' : 'webgl context lost',
      );
      chrome.tabs.reload(tabId, {}, () => {
        if (chrome.runtime.lastError) {
          chrome.storage.session.remove(key, () => void chrome.runtime.lastError);
        }
      });
    }
  });
}

/** @type {number} 单批上送体上限（正常批次 256KB/128KB，超限说明调用方异常） */
const DASHCAM_MAX_BYTES = 16 * 1024 * 1024;
/** @type {number} dashcam POST 超时；本地接收器无响应时不能把 SW 拖死 */
const DASHCAM_TIMEOUT_MS = 10000;

/**
 * 从消息里取 dashcam 端口：优先 port；老版本正文只带 url 时，只接受 loopback 主机并取其端口。
 * 非 loopback / 非法 URL 一律回落默认端口——绝不把消息里的主机名当请求目标。
 * @param {{port?:*, url?:*}} msg 上送消息
 * @returns {number}
 */
function dashcamPortOf(msg) {
  if (msg.port !== undefined && msg.port !== null && msg.port !== '') {
    return normalizePort(msg.port);
  }
  if (typeof msg.url === 'string') {
    try {
      const u = new URL(msg.url);
      if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) {
        return normalizePort(u.port || 7391);
      }
    } catch (e) {
      // 非法 URL：回落默认端口
    }
  }
  return 7391;
}

/**
 * 把一批 NDJSON 报文 POST 到本机 dashcam（固定 127.0.0.1:<port>/ingest|log）。
 * URL 由端口拼死，消息体里的 url 只在老壳兼容时用来取端口，不能决定主机/路径。
 * @param {{type?:string, port?:*, url?:*, session?:string, ndjson?:string, uid?:string, startTs?:number, note?:string, done?:boolean, run?:string}} msg
 * @returns {Promise<number>} HTTP 状态码
 */
async function ingest(msg) {
  const path = msg.type === 'dashcam-log-flush' ? 'log' : 'ingest';
  const url = `http://127.0.0.1:${dashcamPortOf(msg)}/${path}`;
  // 最后一道脱敏：即使跑的是旧远程体（自身不含脱敏），落盘前也把 token 字段换成 ***。
  const body = redactJsonText(String(msg.ndjson || ''));
  if (body.length > DASHCAM_MAX_BYTES) throw new Error('dashcam payload too large');
  const uid = /^[A-Za-z0-9_-]{1,32}$/.test(String(msg.uid || '')) ? String(msg.uid) : 'anon';
  const session = /^[A-Za-z0-9._-]{1,120}$/.test(String(msg.session || ''))
    ? String(msg.session)
    : '';
  const run = /^[A-Za-z0-9._-]{1,120}$/.test(String(msg.run || '')) ? String(msg.run) : '';
  const start = Number.isFinite(Number(msg.startTs)) ? String(Math.trunc(Number(msg.startTs))) : '';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), DASHCAM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-ndjson',
        'x-session': session,
        'x-run': run,
        'x-uid': uid,
        'x-start': start,
        // HTTP 头只能携 Latin-1；note 可能含中文，必须 percent 编码，dashcam 侧 decodeURIComponent。
        'x-note': encodeURIComponent(String(msg.note || '').slice(0, 200)),
        'x-done': msg.done ? '1' : '',
      },
      body: body,
      signal: ctl.signal,
    });
    return res.status;
  } finally {
    clearTimeout(timer);
  }
}
