// 每标签 token 读取隔离（MAIN world，document_start）。
// 背景：游戏 token 存 localStorage，而 localStorage 同源共享——两个账号标签并行加载时，后写入者会
// 覆盖先写入者，远程体在 document_idle 读到的可能是别人的 token（串号）。page-boot 在 ISOLATED 世界
// 按 URL uid 把目标 token 写到 <html data-pcc-token>；本脚本钩住 Storage 的读写，让本 tab 内所有
// topwar_app_serverToken 的读取都返回本 tab 的目标值，与共享存储的最终值无关。
// 页面内写入（remote 预热 / 游戏登录成功 / 登出）会同步回属性，保证「同 tab 换号」后读取立即跟随。
// 无 uid 的裸 URL 不写属性，全部透传共享存储（旧行为）。
(() => {
  // 幂等守卫：manifest 注入与 page-boot 兜底注入可能并存，只允许装一次
  if (window.__pccTokenShimInited) return;
  window.__pccTokenShimInited = true;
  document.documentElement.setAttribute('data-pcc-shim', '1');

  /** @type {string} 回放源真键（游戏 LocalStorageUtils 的真键带 topwar_ 前缀） */
  const KEY = 'topwar_app_serverToken';

  /** @type {string} 登录参数兜底键：auto-login 在回放键为空时取它的 serverInfoToken 重放 */
  const FLOW_KEY = 'topwar_app_loginFlowArgs';

  /** @type {string} page-boot 写入的目标 token 属性（存在即表示本 tab 有明确目标，空串=严格未命中） */
  const ATTR = 'data-pcc-token';

  const proto = Storage.prototype;
  const origGet = proto.getItem;
  const origSet = proto.setItem;
  const origRemove = proto.removeItem;
  const origClear = proto.clear;

  /**
   * 只拦 localStorage：Storage.prototype 同时被 sessionStorage 继承，而后者本就按标签隔离。
   * @param {Storage} store 调用方
   * @returns {boolean}
   */
  const isLocal = (store) => {
    try {
      return store === window.localStorage;
    } catch (e) {
      return false;
    }
  };

  /**
   * 本 tab 是否有明确目标：属性存在（含空串）→ 拦截；不存在（无 uid）→ 旧行为透传。
   * @returns {boolean}
   */
  const hasTarget = () => document.documentElement.hasAttribute(ATTR);

  /**
   * 从写入值解析裸 token：游戏 LocalStorageUtils 落盘时包一层 JSON 字符串壳；
   * 游戏登出走 set(key, null)，落盘为字符串 "null"，这里必须归成空。
   * @param {unknown} value setItem 的原始值
   * @returns {string} 裸 token；非字符串/空值/JSON null 返回空串
   */
  const bareToken = (value) => {
    if (typeof value !== 'string' || !value) return '';
    try {
      const inner = JSON.parse(value);
      if (inner == null) return '';
      return typeof inner === 'string' ? inner : '';
    } catch (e) {
      return value;
    }
  };

  proto.getItem = function (key) {
    if (isLocal(this) && hasTarget()) {
      const token = document.documentElement.getAttribute(ATTR) || '';
      // 空串表示「本 tab 明确没有该 uid 的凭证」：返回 null 让远程体走正常登录，绝不透传别人的 token
      if (key === KEY) return token ? JSON.stringify(token) : null;
      // 未命中时兜底键同样必须为空：否则 auto-login 会从 loginFlowArgs.serverInfoToken 捞出旧账号
      if (key === FLOW_KEY && !token) return null;
    }
    return origGet.call(this, key);
  };

  proto.setItem = function (key, value) {
    if (isLocal(this) && key === KEY) {
      // 本 tab 内的写入同步回属性：同 tab 换号/登出后，后续读取立即跟随，不被共享值带偏
      const token = bareToken(value);
      if (token) document.documentElement.setAttribute(ATTR, token);
      else document.documentElement.removeAttribute(ATTR);
    }
    return origSet.call(this, key, value);
  };

  proto.removeItem = function (key) {
    // 登出可能走 removeItem 而非 set(null)：属性不清会让本 tab 继续读回旧 token
    if (isLocal(this) && key === KEY) document.documentElement.removeAttribute(ATTR);
    return origRemove.call(this, key);
  };

  proto.clear = function () {
    if (isLocal(this) && hasTarget()) document.documentElement.removeAttribute(ATTR);
    return origClear.call(this);
  };
})();
