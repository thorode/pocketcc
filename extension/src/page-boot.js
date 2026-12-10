// 页面内注入兜底（ISOLATED world，document_start）。
// 背景：manifest 的 world:"MAIN" 是 Chrome 111+ 才有的能力，部分 Chromium 分支（实测 Lemur/狐猴）
// 会忽略该键，把 anti-throttle / remote 退化成隔离世界执行——那里拿不到游戏 JS 作用域。
// 本脚本负责把这两份 MAIN 脚本送回真正的页面上下文。各分支对扩展资源与脚本注入的限制不同，
// 按可靠性四级兜底（每级之后用 data-pcc-at / data-pcc-main 标记确认确实在页面世界启动了）：
//   ① <script src=chrome-extension://...>（WAR 已放行；扩展 CSP 的 'self' 允许加载）；
//   ② 请 SW 用 chrome.scripting.executeScript({world:'MAIN'}) 注入（走 API，不经页面脚本元素）；
//   ③ fetch 取文本后内联注入（Chrome 常态；部分分支会按扩展 CSP 的 script-src 拦掉 inline）；
//   ④ 请 SW 代读文本后内联注入（绕过隔离世界 fetch 限制）。
// 两份脚本启动时会在 <html> 上写 data-pcc-at / data-pcc-main 标记（DOM 属性跨世界共享），
// 本脚本读到标记就让位——支持 world:"MAIN" 的浏览器（桌面 Chrome/Edge）上行为与加兜底前完全一致；
// 共享的幂等守卫（__pocketccAntiThrottleInited / __pccShellInited）再兜一道，保证任何时序下都不双跑。
import { CRED_KEY, LOGIN_MODE_KEY, LOGIN_PARAM_RE } from './core/constants.js';

(() => {
  // 幂等守卫：同一隔离世界里引导脚本只允许跑一份（扩展重载后新旧实例并存的竞态与 bridge 同口径）。
  if (window.__pccPageBootInited) return;
  window.__pccPageBootInited = true;

  /** @type {string} 回放源真键（游戏 LocalStorageUtils 的真键带 topwar_ 前缀） */
  const REPLAY_KEY = 'topwar_app_serverToken';

  /** @type {string} page-boot 写给 token-shim 的目标 token 属性（存在即本 tab 有明确目标，空串=严格未命中） */
  const TOKEN_ATTR = 'data-pcc-token';

  /** @type {string} 本标签目标 uid 的会话记忆键（sessionStorage 按标签隔离且刷新保留） */
  const SESSION_UID_KEY = 'pocketcc.tabUid';

  // 登录模式标记：URL 带 pcc_login=1 时写入 sessionStorage。本脚本 document_start 执行、早于游戏
  // 加载器（后者会把 query 整个替换成 ?t=时间戳），而 sessionStorage 按标签隔离且跨同标签跳转保留，
  // 供 MAIN world 的 auto-login 读取以跳过免密 token 重放、让游戏停在自身扫码登录界面。
  // 登录成功后由 auto-login 的 LOGIN_SUCCESS 清除，本标签恢复免密。
  let loginMode = false;
  try {
    if (LOGIN_PARAM_RE.test(location.search)) sessionStorage.setItem(LOGIN_MODE_KEY, '1');
    loginMode = sessionStorage.getItem(LOGIN_MODE_KEY) === '1';
  } catch (e) {
    // 存储被禁用：登录模式退化为普通模式
  }
  if (loginMode) {
    // 显式未命中：token-shim 在本标签内对所有 token/loginFlowArgs 读返回 null。否则扫码前
    // 共享存储里别的标签的旧凭证会被 popup 捕获成「当前账号」（登录后 setItem 会自动同步回真实 token）。
    document.documentElement.setAttribute(TOKEN_ATTR, '');
  }

  /**
   * 清掉回放键、登录参数兜底键与形似别名键：库中无本次 URL uid 的凭证时必须做，否则远程体会重放
   * 上一次登录账号的 token（串号）。
   * loginFlowArgs 必须一起清：auto-login 在回放键为空时会取它的 serverInfoToken 兜底重放，
   * 只清回放键等于没清。
   * @returns {void}
   */
  function clearTokens() {
    localStorage.removeItem(REPLAY_KEY);
    localStorage.removeItem('topwar_app_loginFlowArgs');
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k !== REPLAY_KEY && /^topwar_.+_serverToken$/i.test(k)) localStorage.removeItem(k);
    }
  }

  /**
   * URL 驱动的 token 预置（哑执行器，不理解多账号）：
   * 有 ?uid= → 按库预置该 uid 的角色级 token（token 自带区服/UID，远程体无需感知）；
   * 库中无该 uid → 清 token，让游戏走正常登录（严格不串号）；无 ?uid= → 不动（旧行为）。
   * @param {string} uid URL 上的账号 UID
   * @returns {void}
   */
  function presetToken(uid) {
    try {
      chrome.storage.local.get(CRED_KEY, (res) => {
        const err = chrome.runtime.lastError;
        if (err) {
          // 读库失败按旧行为放行：宁可回退到上次 token，也不能把有效登录清掉
          console.warn('[pocketcc page-boot] 凭证库读取失败：' + err.message);
          return;
        }
        const doc = res && res[CRED_KEY];
        const rec = doc && doc.entries && doc.entries[uid];
        if (!rec || !rec.serverInfoToken) {
          // 空串不是「无目标」而是「本 tab 明确未命中」：token-shim 会拦截读取并返回 null
          document.documentElement.setAttribute(TOKEN_ATTR, '');
          clearTokens();
          return;
        }
        // 供 MAIN world 的 token-shim 做每标签读取隔离（共享 localStorage 会被其它标签覆盖）
        document.documentElement.setAttribute(TOKEN_ATTR, rec.serverInfoToken);
        // 游戏 LocalStorageUtils 落盘时包一层 JSON 壳，预置必须同口径
        localStorage.setItem(REPLAY_KEY, JSON.stringify(rec.serverInfoToken));
        // 旧登录参数含上一次账号的 serverInfoToken，留着会被兜底重放（auto-login 命中时本就会删）
        localStorage.removeItem('topwar_app_loginFlowArgs');
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k !== REPLAY_KEY && /^topwar_.+_serverToken$/i.test(k)) {
            localStorage.removeItem(k);
          }
        }
      });
    } catch (e) {
      console.warn('[pocketcc page-boot] 凭证预置跳过：' + String((e && e.message) || e));
    }
  }

  /**
   * 确保 URL 保留 ?uid=：游戏路由可能清 query，清掉后刷新就会回退「最后登录账号」。
   * @param {string} uid 目标账号 UID
   * @returns {void}
   */
  function keepUid(uid) {
    try {
      const url = new URL(location.href);
      if (url.searchParams.get('uid') === uid) return;
      url.searchParams.set('uid', uid);
      history.replaceState(history.state, '', url.toString());
    } catch (e) {
      // URL 异常/不可写：留给下一次机会，不在加载期打扰用户
    }
  }

  // 登录模式标签不预置 token、不记忆归属：目标就是停在扫码界面（标记在 LOGIN_SUCCESS 后清除，之后恢复正常）。
  if (!loginMode) {
    // 预置必须在游戏读 token 之前发起：document_start 的 storage 回调远早于游戏登录流程。
    // 目标 uid 以 URL 为准；URL 没有时回退 sessionStorage 记忆——游戏登录成功后常整页跳转到不带
    // query 的地址（真机实证：刷新时 URL 已无 ?uid=），若只认 URL，刷新就会重放共享存储里
    // 最后登录账号的 token（串号/互踢）。sessionStorage 按标签隔离且刷新保留，正好承载
    // 「这个标签属于哪个账号」。
    let hasUrlUid = false;
    let urlUid = '';
    try {
      const url = new URL(location.href);
      hasUrlUid = url.searchParams.has('uid');
      urlUid = url.searchParams.get('uid') || '';
    } catch (e) {
      // 解析失败按无 uid 处理（旧行为）
    }

    let wantedUid = '';
    if (hasUrlUid && !/^\d+$/.test(urlUid)) {
      // 非法 uid 不可能命中库：按未命中清 token，并清标签记忆，避免回退旧账号
      try {
        sessionStorage.removeItem(SESSION_UID_KEY);
      } catch (e) {
        // 存储被禁用时忽略
      }
      document.documentElement.setAttribute(TOKEN_ATTR, '');
      clearTokens();
    } else {
      if (hasUrlUid) {
        wantedUid = urlUid;
        try {
          sessionStorage.setItem(SESSION_UID_KEY, urlUid);
        } catch (e) {
          // 存储被禁用时不影响本次预置
        }
      } else {
        try {
          const saved = sessionStorage.getItem(SESSION_UID_KEY) || '';
          if (/^\d+$/.test(saved)) wantedUid = saved;
        } catch (e) {
          // 存储被禁用时按无 uid 处理
        }
      }
      if (wantedUid) presetToken(wantedUid);
    }

    if (wantedUid) {
      document.addEventListener('DOMContentLoaded', () => keepUid(wantedUid), { once: true });
      window.addEventListener('load', () => keepUid(wantedUid), { once: true });
      // 游戏路由可能在 load 之后才改写 query，再校验一次（越晚越可能撞上游戏自己的跳转）
      window.addEventListener('load', () => setTimeout(() => keepUid(wantedUid), 3000), {
        once: true,
      });
    }
  }

  /**
   * 取扩展内产物文本（隔离世界直取）。
   * @param {string} path 扩展内相对路径
   * @returns {Promise<string>}
   */
  function fetchText(path) {
    return fetch(chrome.runtime.getURL(path)).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });
  }

  /**
   * 把脚本文本作为页面脚本注入，内联脚本在 append 时同步执行完，节点即可移除，不给页面留痕。
   * @param {string} text 脚本文本
   * @returns {void}
   */
  function inline(text) {
    const s = document.createElement('script');
    s.textContent = text;
    (document.head || document.documentElement).appendChild(s);
    s.remove();
  }

  /**
   * 请 background SW 代读扩展内产物文本：SW 读自己的产物属扩展源内部请求，
   * 不受隔离世界 fetch 的限制（Lemur 上实测隔离世界 fetch 会直接 Failed to fetch）。
   * @param {string} path 扩展内相对路径（SW 侧有白名单）
   * @returns {Promise<string>}
   */
  function viaSw(path) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'pcc-boot-read', path: path }, (res) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        if (!res || !res.ok) {
          reject(new Error((res && res.err) || 'no response'));
          return;
        }
        resolve(String(res.text || ''));
      });
    });
  }

  /**
   * 用 <script src> 注入页面：加载完自动在页面世界执行（manifest 的 WAR 已放行这两个产物）。
   * 动态插入的脚本默认 async，显式关掉以保持与后续注入的先后次序；3s 不见 load/error 视为失败。
   * @param {string} path 扩展内相对路径
   * @returns {Promise<void>}
   */
  function viaSrc(path) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      const timer = setTimeout(() => {
        s.remove();
        reject(new Error('script load timeout'));
      }, 3000);
      s.src = chrome.runtime.getURL(path);
      s.async = false;
      s.onload = () => {
        clearTimeout(timer);
        s.remove();
        resolve();
      };
      s.onerror = () => {
        clearTimeout(timer);
        s.remove();
        reject(new Error('script load error'));
      };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  /**
   * 请 SW 用 chrome.scripting.executeScript 注入：走扩展 API 直接把文件送进页面世界，
   * 不经页面脚本元素，绕开部分分支对 inline/src 的 CSP 限制。
   * @param {string} path 扩展内相对路径（SW 侧有白名单）
   * @returns {Promise<void>}
   */
  function viaScripting(path) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ type: 'pcc-boot-exec', path: path }, (res) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        if (!res || !res.ok) {
          reject(new Error((res && res.err) || 'no response'));
          return;
        }
        resolve();
      });
    });
  }

  /**
   * 按四级兜底把脚本送进页面世界；每级后用标记确认真的在主世界启动，全部失败才留一条告警。
   * @param {string} path 扩展内相对路径
   * @param {string} attr 该脚本在主世界启动时写的标记属性
   * @returns {Promise<void>}
   */
  async function boot(path, attr) {
    const errors = [];
    try {
      await viaSrc(path);
      if (started(attr)) return;
      errors.push('src: 脚本未在页面世界执行');
    } catch (e) {
      errors.push(`src: ${why(e)}`);
    }
    try {
      await viaScripting(path);
      if (started(attr)) return;
      errors.push('scripting: 脚本未在页面世界执行');
    } catch (e) {
      errors.push(`scripting: ${why(e)}`);
    }
    try {
      inline(await fetchText(path));
      if (started(attr)) return;
      errors.push('inline: 被 CSP 拦截');
    } catch (e) {
      errors.push(`inline: ${why(e)}`);
    }
    try {
      inline(await viaSw(path));
      if (started(attr)) return;
      errors.push('sw+inline: 被 CSP 拦截');
    } catch (e) {
      errors.push(`sw: ${why(e)}`);
    }
    console.warn(`[pocketcc page-boot] ${path} 注入失败：${errors.join(' / ')}`);
  }

  /**
   * 把可读异常压成一行日志。
   * @param {unknown} e 异常
   * @returns {string}
   */
  function why(e) {
    return String((e && e.message) || e);
  }

  /**
   * MAIN 脚本是否已由 manifest 注入并在页面世界跑过（DOM 属性跨世界可读，读到即让位）。
   * @param {string} attr 启动标记属性名
   * @returns {boolean}
   */
  function started(attr) {
    return document.documentElement.getAttribute(attr) != null;
  }

  // 反节流必须尽早就位：给 manifest 的 document_start MAIN 注入留一个宏任务的先手——它同步执行并
  // 先置标记，支持 world 的浏览器上这里读到标记就跳过；不支持时（无标记）再补注入，早于游戏主包执行。
  // token-shim 同理（先装读取隔离，再让反节流就位）。
  setTimeout(() => {
    if (!started('data-pcc-shim')) boot('dist/token-shim.js', 'data-pcc-shim');
    if (started('data-pcc-at')) return;
    boot('dist/anti-throttle.js', 'data-pcc-at');
  }, 0);

  // 主程序：manifest 的注入点在 document_idle（DOMContentLoaded 与 load 之间），这里等 DCL 后 300ms 再判，
  // 给主路径留足先手；读到标记即让位，无标记（不认 world 的分支）才注入本地固定产物。
  const bootMain = () => {
    if (started('data-pcc-main')) return;
    boot('dist/remote.js', 'data-pcc-main');
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(bootMain, 300), { once: true });
  } else {
    setTimeout(bootMain, 300);
  }
})();
