// 手机壳的 bridge 实现（页面世界）：替代扩展 ISOLATED world 的 bridge.js。
// 协议与桌面版逐字段一致（__ns / dir / id / op），因此 remote.js、anti-throttle.js 原样复用。
// 差异只在「对端」：chrome.storage.local → IndexedDB，chrome.runtime 消息 → 原生桥或本地兜底；
// 桌面上升级通道的 I/O 与状态机由 service worker 承担（唯一出网口），这里由本文件直接承担：
// 出网走原生 httpGet（游戏页 fetch 受 OSS CORS 限制），判定仍全部复用 core/update.js 的纯函数。
// 主程序固定随 APK 注入，OSS 只下发 JSON 配置；配置必须先过 SHA-256 + ECDSA P-256 验签。
// 注意：本文件刻意不定义 window.chrome，避免主程序误判为扩展隔离世界。
import { NS } from '../../extension/src/core/constants.js';
import {
  BUNDLE_TIMEOUT_MS,
  CACHE_KEY,
  CHECK_INTERVAL_MIN,
  LATEST_TIMEOUT_MS,
  PREF_KEY,
  STATE,
  STATE_KEY,
  WAKE_MIN_INTERVAL_MS,
  assertUrl,
  bumpFuse,
  configured,
  fuseState,
  identityOf,
  isIntegrityReason,
  isRevoked,
  latestUrl,
  parseLatest,
  pendingIdentity,
  pickBundle,
  shouldCheck,
  tagsFor,
  verifyIntegrity,
  isRemoteConfigFile,
} from '../../extension/src/core/update.js';

(() => {
  // 幂等守卫：同一页面内只允许绑定一次消息监听（与桌面 bridge.js 同名标志，语义一致）。
  if (window.__pocketccBridgeInited) return;
  window.__pocketccBridgeInited = true;

  /** @type {{getAsset?:Function, appendRecord?:Function, getVersion?:Function, saveTextFile?:Function, toast?:Function, httpGet?:Function, perfMark?:Function}|undefined} 原生桥（Android @JavascriptInterface 注入） */
  const native = window.__pccNative;

  /**
   * 启动时序埋点：低频事件直写原生 logcat（TAG PccPerf），缺失 perfMark 时静默跳过。
   * @param {string} event 事件名（如 shell:ask / bundle:served:cache:1234567）
   */
  function perf(event) {
    try {
      if (native && typeof native.perfMark === 'function') native.perfMark(String(event));
    } catch (e) {
      /* 埋点失败不影响业务流程 */
    }
  }
  perf('bridge:init');

  /** @type {{autoCheck:boolean, dismissedId:string, blockedId:string}} 升级偏好（全局，冷启动也要读得到） */
  let pref = { autoCheck: true, dismissedId: '', blockedId: '' };

  /** @type {object} 对外快照（面板/角标/欢迎页共用；字段口径与桌面 background.snapshot() 一致） */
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
  };

  /** @type {boolean} 偏好与快照是否已从盘上读齐 */
  let loaded = false;
  /** @type {boolean} 一次性迁移是否已尝试（同一页面只跑一次） */
  let migrated = false;
  /** @type {{ver:string, text:string, sha256:string, sig:string, ts:number}|null} 已验签远程配置的内存镜像 */
  let cached = null;
  /** @type {boolean} 缓存键是否已读过一次 */
  let cacheLoaded = false;
  /** @type {Promise<*>|null} 在途检查（并发去重） */
  let checking = null;

  /** @type {string} 迁移完成标志键（存在新命名空间里，跨启动只迁一次） */
  const MIGRATE_KEY = `${NS}.migrated-from-dev`;

  /* ------------------------------------------------------------------ *
   * IndexedDB KV（等价 chrome.storage.local 的落盘语义）
   * ------------------------------------------------------------------ */

  /** @type {IDBDatabase|null} 已打开的 KV 库 */
  let db = null;
  /** @type {Promise<IDBDatabase>|null} 打开中的连接（并发请求去重） */
  let opening = null;

  /**
   * 打开/复用 KV 库。IndexedDB 在 WebView 里随 App 数据持久化。
   * @returns {Promise<IDBDatabase>}
   */
  function openDb() {
    if (db) return Promise.resolve(db);
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(`${NS}.mobile`, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => {
        db = req.result;
        opening = null;
        resolve(db);
      };
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    });
    return opening;
  }

  /**
   * 打开一个具名库（迁移旧命名空间时用；只在已存在时调用）。
   * @param {string} name 库名
   * @returns {Promise<IDBDatabase>}
   */
  function openRawDb(name) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(name);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * 取一次 object store（每次操作一个事务）。
   * @param {IDBTransactionMode} mode readonly | readwrite
   * @returns {Promise<IDBObjectStore>}
   */
  function store(mode) {
    return openDb().then((d) => d.transaction('kv', mode).objectStore('kv'));
  }

  /**
   * 读单个键。
   * @param {IDBValidKey} key 存储键
   * @returns {Promise<*>}
   */
  function kvGetOne(key) {
    return store('readonly').then(
      (s) =>
        new Promise((resolve, reject) => {
          const req = s.get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }),
    );
  }

  /**
   * 读键：兼容 chrome.storage.local.get 的取值形态（字符串 / 数组 / null=全量）。
   * @param {string|string[]|null|undefined} key 键或键数组
   * @returns {Promise<*>}
   */
  async function kvGet(key) {
    if (Array.isArray(key)) {
      const out = {};
      for (const k of key) {
        const v = await kvGetOne(k);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    if (key === null || key === undefined) {
      const s = await store('readonly');
      return new Promise((resolve, reject) => {
        const out = {};
        const req = s.openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur) {
            resolve(out);
            return;
          }
          out[cur.key] = cur.value;
          cur.continue();
        };
        req.onerror = () => reject(req.error);
      });
    }
    return kvGetOne(key);
  }

  /**
   * 写单键。
   * @param {IDBValidKey} key 存储键
   * @param {*} value 任意可结构化克隆的值
   * @returns {Promise<void>}
   */
  function kvSet(key, value) {
    return store('readwrite').then(
      (s) =>
        new Promise((resolve, reject) => {
          const req = s.put(value, key);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        }),
    );
  }

  /**
   * 删单键。
   * @param {IDBValidKey} key 存储键
   * @returns {Promise<void>}
   */
  function kvDel(key) {
    return store('readwrite').then(
      (s) =>
        new Promise((resolve, reject) => {
          const req = s.delete(key);
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        }),
    );
  }

  /**
   * 把旧库整表倒进内存（迁移用）。
   * @param {IDBDatabase} d 已打开的库
   * @returns {Promise<Object>} 键 -> 值
   */
  function dumpStore(d) {
    return new Promise((resolve, reject) => {
      const req = d.transaction('kv', 'readonly').objectStore('kv').openCursor();
      const out = {};
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) {
          resolve(out);
          return;
        }
        out[cur.key] = cur.value;
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * 旧命名空间是否存在（indexedDB.databases 不可用时冒险试开，最坏只是建一个空库）。
   * @param {string} name 库名
   * @returns {Promise<boolean>}
   */
  async function dbExists(name) {
    try {
      const list = await indexedDB.databases();
      return list.some((d) => !!d && d.name === name);
    } catch (e) {
      return true;
    }
  }

  /**
   * 一次性迁移：dev 包时代存在 `pocketcc.dev.*` 键下的面板配置（UID 前缀不变，只换通道段），
   * 让用户切到 snapshot 通道后不必重配；更早的 release 命名空间（`pocketcc.*`）也一并兼容。
   * 升级缓存不搬——旧正文没有验签记录，宁可重下一份；已存在的目标键不覆盖。
   * @returns {Promise<void>}
   */
  async function migrateDevOnce() {
    if (migrated) return;
    migrated = true;
    if (NS === 'pocketcc.dev') return; // 当前就是 dev 包，无源可迁
    try {
      if (await kvGetOne(MIGRATE_KEY)) return;
      // 旧库按新旧排序：dev 包（上一版 APK）优先，更早的 release 命名空间兜底
      const sources = [
        { db: 'pocketcc.dev.mobile', prefix: 'pocketcc.dev.' },
        { db: 'pocketcc.mobile', prefix: 'pocketcc.' },
      ];
      let n = 0;
      for (const src of sources) {
        if (!(await dbExists(src.db))) continue;
        const oldDb = await openRawDb(src.db);
        const dump = await dumpStore(oldDb);
        oldDb.close();
        for (const k of Object.keys(dump)) {
          if (typeof k !== 'string' || k.indexOf(src.prefix) !== 0) continue;
          if (k.indexOf('pccupd') !== -1 || k.indexOf('bundle-cache') !== -1) continue;
          const nk = `${NS}.${k.slice(src.prefix.length)}`;
          if ((await kvGetOne(nk)) !== undefined) continue; // 新数据优先，不覆盖
          await kvSet(nk, dump[k]);
          n++;
        }
      }
      if (n > 0) console.info(`[pocketcc mobile bridge] migrated ${n} storage keys into ${NS}`);
      await kvSet(MIGRATE_KEY, Date.now());
    } catch (e) {
      console.warn('[pocketcc mobile bridge] storage migration failed:', why(e));
    }
  }

  /* ------------------------------------------------------------------ *
   * 原生 HTTPS（OSS 无 CORS 头，游戏页 fetch 拿不到清单与正文）
   * ------------------------------------------------------------------ */

  /** @type {Map<string, {resolve: Function, reject: Function, timer: number}>} 在途原生请求 */
  const httpPending = new Map();
  /** @type {number} 原生请求自增序号 */
  let httpSeq = 0;

  /**
   * 原生下载完成回调（PccBridge.httpGet 经 evaluateJavascript 调进来）。
   * @param {string} id 请求 id
   * @param {boolean} ok 是否成功
   * @param {string} text 响应文本或错误消息
   */
  window.__pccHttpDone = (id, ok, text) => {
    const entry = httpPending.get(id);
    if (!entry) return;
    httpPending.delete(id);
    clearTimeout(entry.timer);
    if (ok) entry.resolve(String(text));
    else entry.reject(new Error(String(text) || 'http failed'));
  };

  /**
   * 经原生桥下载文本。无原生桥（桌面浏览器调试）时直接失败，由调用方按网络错误处理。
   * @param {string} url 目标地址（https，由 assertUrl 限定在基址内）
   * @param {number} ms 超时（毫秒，原生读超时；JS 侧再留 3s 兜底）
   * @returns {Promise<string>}
   */
  function httpText(url, ms) {
    if (!native || typeof native.httpGet !== 'function') {
      return Promise.reject(new Error('native http unavailable'));
    }
    const id = `h${++httpSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        httpPending.delete(id);
        reject(new Error(`http timeout after ${ms}ms`));
      }, ms + 3000);
      httpPending.set(id, { resolve: resolve, reject: reject, timer: timer });
      try {
        native.httpGet(url, id, ms);
      } catch (e) {
        httpPending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * 资产读取（壳产物、构建元信息）
   * ------------------------------------------------------------------ */

  /**
   * 读 App 内置资产文本；无原生桥（如桌面浏览器调试）时返回空串由调用方降级。
   * @param {string} path 相对 assets/pcc/ 的路径
   * @returns {string}
   */
  function assetText(path) {
    try {
      return native && typeof native.getAsset === 'function'
        ? String(native.getAsset(path) || '')
        : '';
    } catch (e) {
      console.warn('[pocketcc mobile bridge] getAsset failed:', path, e);
      return '';
    }
  }

  /** @type {{version?:string, channel?:string}|null} 构建元信息缓存（版本/通道，与壳产物同批产出） */
  let buildInfo = null;

  /**
   * 读构建元信息（assets/pcc/build-info.json，由 mobile/scripts/build.mjs 生成）。
   * @returns {{version?:string, channel?:string}}
   */
  function info() {
    if (buildInfo) return buildInfo;
    const raw = assetText('build-info.json');
    try {
      buildInfo = raw ? JSON.parse(raw) : {};
    } catch (e) {
      console.warn('[pocketcc mobile bridge] build-info 解析失败', e);
      buildInfo = {};
    }
    return buildInfo;
  }

  /* ------------------------------------------------------------------ *
   * 升级通道：I/O 与状态机（桌面 background.js 的移动版，判据全部走 core/update.js）
   * ------------------------------------------------------------------ */

  /**
   * 造一个带 reason 分类的错误（日志分级与 UI 文案都按 reason 走）。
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

  /** @returns {string} 壳版本（构建时与 package.json 同步；不是远程体版本） */
  function shellVer() {
    return String(info().version || '');
  }

  /**
   * 读已下载远程体（内存镜像优先；text 为空的半截记录按不存在处理，不得被执行）。
   * @returns {Promise<{ver:string, text:string, sha256:string, ts:number}|null>}
   */
  async function readCached() {
    if (cacheLoaded) return cached;
    cacheLoaded = true;
    const t0 = Date.now();
    try {
      const rec = await kvGet(CACHE_KEY);
      const loaded =
        rec && rec.text
          ? {
              ver: String(rec.ver || ''),
              text: rec.text,
              sha256: String(rec.sha256 || ''),
              sig: String(rec.sig || ''),
              ts: Number(rec.ts) || 0,
            }
          : null;
      cached =
        loaded &&
        configured() &&
        (
          await verifyIntegrity(loaded.text, loaded.ver, {
            sha256: loaded.sha256,
            sig: loaded.sig,
          })
        ).ok
          ? loaded
          : null;
      if (rec && !cached) await kvDel(CACHE_KEY).catch(() => {});
      perf(`cache:load:${Date.now() - t0}ms:chars=${cached ? cached.text.length : 0}`);
    } catch (e) {
      console.warn('[pocketcc mobile bridge] bundle cache read failed', e);
      cached = null;
    }
    return cached;
  }

  /**
   * 丢弃已下载的包（面板「清除已下载包」、远程体执行抛错后的隔离都走这里）。
   * @returns {Promise<void>}
   */
  async function dropCache() {
    cached = null;
    cacheLoaded = true;
    await kvDel(CACHE_KEY).catch(() => {});
    await loadLocal();
  }

  /**
   * 读齐偏好与快照（只真读一次），并先做一次性命名空间迁移。
   * @returns {Promise<void>}
   */
  async function loadOnce() {
    if (loaded) return;
    loaded = true;
    await migrateDevOnce();
    try {
      const o = await kvGet([PREF_KEY, STATE_KEY]);
      const p = o[PREF_KEY];
      if (p && typeof p === 'object') {
        pref = {
          autoCheck: p.autoCheck !== false,
          dismissedId: String(p.dismissedId || p.dismissedVer || ''),
          blockedId: String(p.blockedId || p.blockedVer || ''),
        };
      }
      const s = o[STATE_KEY];
      if (s && typeof s === 'object') {
        snap = Object.assign(snap, s, {
          checkedAt: Number(s.checkedAt) || 0,
          failCount: Math.max(0, Number(s.failCount) || 0),
        });
        delete snap.pendingVer;
        delete snap.sha256;
      }
    } catch (e) {
      console.warn('[pocketcc mobile bridge] update state load failed', e);
    }
    if (!configured()) snap.state = STATE.UNCONFIGURED;
  }

  /** @returns {Promise<void>} 落盘偏好 */
  function savePref() {
    return kvSet(PREF_KEY, pref).catch(() => {});
  }

  /**
   * 给 UI 与广播用的快照（含正交开关位，口径同桌面 background.snapshot()）。
   * @returns {object}
   */
  function snapshotOut() {
    return Object.assign({}, snap, {
      shellVer: shellVer(),
      autoCheck: pref.autoCheck,
      dismissedId: pref.dismissedId,
      blockedId: pref.blockedId,
      fuseTripped: fuseState(snap.failCount).tripped,
      revoked: isRevoked(snap.reason),
    });
  }

  /**
   * 状态变更统一出口：落盘 + 广播给页面世界（面板据此同步）。
   * @returns {object} 新快照
   */
  function publish() {
    kvSet(STATE_KEY, snap).catch(() => {});
    window.postMessage(
      { __ns: NS, dir: 'bridge->main', ev: 'update-state', state: snapshotOut() },
      '*',
    );
    return snapshotOut();
  }

  /** @returns {Promise<{ready:{ver:string, text:string, from:string}|null}>} 已验签配置缓存 */
  async function loadLocal() {
    const c = await readCached();
    const hasCache = !!(c && c.text);
    const ready = hasCache ? { ver: String(c.ver || ''), text: c.text, from: 'cache' } : null;
    snap.readyVer = ready ? ready.ver : '';
    snap.readySha = hasCache ? String(c.sha256 || '') : '';
    snap.pendingId = pendingIdentity({
      runningVer: '',
      runningSha: '',
      readyVer: snap.readyVer,
      readySha: snap.readySha,
    });
    return { ready: ready };
  }

  /**
   * 回答壳的取包请求。正式包没有包内本体，所以**启动路径必须先把远程体拿到**：
   * 有缓存直接给（校验在写入前已完成）；无缓存就等启动预取的结果（在途复用，刚失败不重复下载）。
   * 下载失败/验签失败一律抛错，结果是本页无玩法，下次启动重试
   * （宁可无功能，也不执行过期或未经验签的正文）。dev 调试包例外：有包内基线，可直接交付。
   * @param {'ready'|'baseline'} prefer 取就绪包还是强制包内基线（执行抛错后的降级路径）
   * @returns {Promise<{ver:string, from:string, text:string}>}
   */
  async function serveRemoteConfig() {
    await loadOnce();
    const rec = await readCached();
    snap.runningVer = shellVer();
    snap.runningSha = '';
    snap.runningFrom = 'baseline';
    snap.readyVer = rec ? rec.ver : '';
    snap.readySha = rec ? String(rec.sha256 || '') : '';
    snap.pendingId = pendingIdentity({
      runningVer: '',
      runningSha: '',
      readyVer: snap.readyVer,
      readySha: snap.readySha,
    });
    publish();
    perf(`config:served:cache:${rec ? rec.text.length : 0}`);
    return { ver: snap.runningVer, from: 'baseline', text: rec ? rec.text : '' };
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
   * 记一轮失败：推进熔断计数，达到阈值即停用远程通道（手动检查可复活）。
   * @param {Error} e 带 reason 的错误
   */
  function roundFail(e) {
    const reason = (e && e.reason) || 'network';
    snap.failCount = bumpFuse(snap.failCount, false);
    snap.checkedAt = Date.now();
    snap.state = STATE.FAILED;
    snap.reason = reason;
    snap.lastErr = why(e);
    if (isIntegrityReason(reason)) {
      console.warn(
        `[pocketcc mobile bridge] update integrity rejected (${reason}): ${snap.lastErr}`,
      );
    } else {
      console.info(`[pocketcc mobile bridge] update check failed (${reason}): ${snap.lastErr}`);
    }
    if (fuseState(snap.failCount).tripped) {
      console.warn(
        `[pocketcc mobile bridge] update channel fused after ${snap.failCount} consecutive failures`,
      );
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
      if (fuseState(snap.failCount).tripped && !force) {
        snap.state = STATE.FAILED;
        snap.reason = 'fused';
        return publish();
      }
      if (
        !shouldCheck({
          now: Date.now(),
          lastCheckedAt: snap.checkedAt,
          minIntervalMs: WAKE_MIN_INTERVAL_MS,
          force: force,
          autoCheck: pref.autoCheck,
        })
      ) {
        return snapshotOut();
      }
      snap.state = STATE.CHECKING;
      snap.reason = '';
      publish();
      try {
        const url = latestUrl(Date.now());
        if (!url) throw fail('update base not configured', 'unconfigured');
        const raw = await httpText(url, LATEST_TIMEOUT_MS).catch((e) => {
          throw e && e.reason ? e : fail(`latest: ${why(e)}`, 'network');
        });
        const latest = parseLatest(raw);
        if (!latest) throw fail('latest.json unusable', 'no-manifest');
        await loadLocal();
        const d = pickBundle({
          readyVer: snap.readyVer,
          readySha: snap.readySha,
          latest: latest,
          shellVer: shellVer(),
          blockedId: pref.blockedId,
        });
        if (d.action === 'download') {
          const fileUrl = assertUrl(d.file);
          if (!fileUrl || !isRemoteConfigFile(d.file)) {
            throw fail(`unexpected remote file: ${d.file}`, 'bad-path');
          }
          // 快照通道下同一版本号可能挂着好几份正文，故带 file 精确定位标签（按 file 找不着自动回落按版本）
          const tags = tagsFor(latest, d.ver, d.file);
          if (!tags.sha256 || !tags.sig) throw fail(`no integrity tag for v${d.ver}`, 'no-tag');
          const text = await httpText(fileUrl, BUNDLE_TIMEOUT_MS).catch((e) => {
            throw e && e.reason ? e : fail(`bundle: ${why(e)}`, 'network');
          });
          const v = await verifyIntegrity(text, d.ver, tags);
          if (!v.ok) throw fail(`verify ${v.reason}`, v.reason || 'no-crypto');
          cached = { ver: d.ver, text: text, sha256: v.sha256, sig: tags.sig, ts: Date.now() };
          cacheLoaded = true;
          await kvSet(CACHE_KEY, cached);
          snap.notes = String(latest.notes || '');
          await loadLocal();
          console.info(
            `[pocketcc mobile bridge] remote config v${d.ver} ready (restart app to take effect)`,
          );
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
   * 命令入口：面板与壳的写操作都收敛到这里，统一返回新快照（命令集与桌面版一致）。
   * @param {string} cmd 命令名
   * @param {object} [args] 参数（dismiss 的 ver、auto 的 value、quarantine 的 ver/why）
   * @returns {Promise<object>} 新快照
   */
  async function runCmd(cmd, args) {
    await loadOnce();
    const a = args || {};
    if (cmd === 'state') return snapshotOut();
    if (cmd === 'refresh') return runCheck({ force: true });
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
      return publish();
    }
    if (cmd === 'dismiss') {
      pref.dismissedId = String(a.ver || '');
      await savePref();
      return publish();
    }
    if (cmd === 'quarantine') {
      // 远程体执行抛错：把那一份隔离，避免每次启动都撞同一个坑；同时丢缓存退包内基线
      pref.blockedId = identityOf(String(a.ver || ''), snap.runningSha);
      await savePref();
      await dropCache();
      snap.state = configured() ? STATE.FAILED : STATE.UNCONFIGURED;
      snap.reason = 'exec-failed';
      snap.lastErr = String(a.why || '');
      console.warn(
        '[pocketcc mobile bridge] %s quarantined after exec failure: %s',
        pref.blockedId,
        snap.lastErr,
      );
      return publish();
    }
    throw fail(`unknown update cmd: ${cmd}`, 'bad-cmd');
  }

  /* ------------------------------------------------------------------ *
   * dashcam 批次落盘（与桌面协议逐字段一致）
   * ------------------------------------------------------------------ */

  /**
   * dashcam 批次落盘：协议字段与桌面版 dashcam-flush / dashcam-log-flush 相同，
   * 对端由「POST 127.0.0.1:7391」换成原生文件追加。
   * @param {object} payload {kind:'rec'|'log', session?, run?, uid?, startTs?, note?, done?, ndjson}
   * @returns {boolean}
   */
  function appendRecord(payload) {
    try {
      if (native && typeof native.appendRecord === 'function') {
        return !!native.appendRecord(JSON.stringify(payload));
      }
      console.warn('[pocketcc mobile bridge] 无原生桥，dashcam 批次丢弃:', payload.kind);
    } catch (e) {
      console.warn('[pocketcc mobile bridge] appendRecord failed:', e);
    }
    return false;
  }

  /**
   * 统一回包（dir='bridge->main'，带同 id 供请求方匹配）。
   * @param {string} id 请求 id
   * @param {*} result 成功结果
   * @param {string} [error] 失败原因
   */
  function reply(id, result, error) {
    window.postMessage(
      { __ns: NS, dir: 'bridge->main', id: id, result: result, error: error },
      '*',
    );
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.__ns !== NS || msg.dir !== 'main->bridge') return;

    // 报文/日志上送：fire-and-forget，与桌面版一致——不回发（发送方不消费回执），失败只记一行。
    if (msg.op === 'dashcam-flush') {
      appendRecord({
        kind: 'rec',
        session: msg.session,
        uid: msg.uid,
        startTs: msg.startTs,
        note: msg.note,
        done: !!msg.done,
        ndjson: String(msg.ndjson || ''),
      });
      return;
    }
    if (msg.op === 'dashcam-log-flush') {
      appendRecord({
        kind: 'log',
        run: msg.run,
        uid: msg.uid,
        ndjson: String(msg.ndjson || ''),
      });
      return;
    }

    // 升级通道：主程序取 JSON 配置 / 面板发命令，绝不交付可执行正文。
    if (msg.op === 'remote-config' || msg.op === 'update-cmd') {
      perf(msg.op === 'remote-config' ? 'config:ask' : `shell:cmd:${msg.cmd || ''}`);
      try {
        const data =
          msg.op === 'remote-config' ? await serveRemoteConfig() : await runCmd(msg.cmd, msg);
        reply(msg.id, data);
      } catch (e) {
        reply(msg.id, undefined, String((e && e.message) || e));
      }
      return;
    }

    // 存储代理：只认本命名空间，op 分发到 IndexedDB（get 回值，set/remove 回 true）
    const { id, op, key, value } = msg;
    let result;
    let error;
    try {
      if (op === 'get') {
        result = await kvGet(key);
      } else if (op === 'set') {
        if (String(key || '').startsWith('pccupd:')) throw new Error('storage set blocked');
        await kvSet(key, value);
        result = true;
      } else if (op === 'remove') {
        if (String(key || '').startsWith('pccupd:')) throw new Error('storage remove blocked');
        await kvDel(key);
        result = true;
      } else {
        throw new Error(`unknown op: ${op}`);
      }
    } catch (err) {
      error = String((err && err.message) || err);
    }
    reply(id, result, error);
  });

  // 启动预取：页面一加载（document_start）拉一轮远程配置，主程序启动时只读已验签缓存。
  // 失败不影响本地默认配置启动，4h 轮询与手动刷新负责后续重试。
  loadOnce()
    .then(() => {
      perf('prefetch:start');
      return configured() ? runCheck({ force: true }) : null;
    })
    .then(() => perf('prefetch:done'))
    .catch((e) => console.info(`[pocketcc mobile bridge] prefetch skipped: ${why(e)}`));

  // 页面常驻轮转：桌面靠 chrome.alarms（SW 会被回收），WebView 页面在就一直走 setInterval。
  // 首轮检查由壳 exec 成功后的 update-cmd check 触发（受 WAKE_MIN_INTERVAL_MS 与熔断约束），这里只兜长尾。
  setInterval(
    () => {
      runCheck({}).catch(() => {});
    },
    CHECK_INTERVAL_MIN * 60 * 1000,
  );
})();
