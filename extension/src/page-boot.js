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
// 共享的幂等守卫（__pocketccAntiThrottleInited / __pocketccInited）再兜一道，保证任何时序下都不双跑。
(() => {
  // 幂等守卫：同一隔离世界里引导脚本只允许跑一份（扩展重载后新旧实例并存的竞态与 bridge 同口径）。
  if (window.__pccPageBootInited) return;
  window.__pccPageBootInited = true;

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
  setTimeout(() => {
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
