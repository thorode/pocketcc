/**
 * ACL 域切片 · 原生 UI 面板开关（core/acl/ui.js）
 * 原 core/game-api.js 的 ui 区段，按域拆分片3逐字迁出（行为零变化）。
 * 只触游戏原生开窗/关窗，不改写游戏数据（只读+调用红线）。
 */
import { createLog } from '../log.js';
import { game } from '../game.js';
import { SYM, uiMgrClass, uiRegistry } from '../acl-engine.js';

/** @type {ReturnType<createLog>} 沿用拆分前 tag=GAMEAPI，日志口径零漂移 */
const log = createLog('GAMEAPI');

/** @type {object|null|undefined} MsgBox 模块缓存（undefined=未探测；null=缺失，此后不重探——
 * 模块注册表页生命周期稳定，且遮挡查询每秒调用，避免每拍 __require 失败刷 debug） */
var msgBoxMod;

/**
 * MsgBox 模块取用（遮挡查询与 Esc 关确认框共用同一缓存，缺失不重探）。
 * @returns {object|null} MsgBox 模块导出（isMsgBoxShowing/clear 等静态方法），缺失为 null
 */
function msgBoxApi() {
  if (msgBoxMod === undefined) msgBoxMod = game.get(SYM.modules.msgBox) || null;
  return msgBoxMod;
}

/**
 * 触发面板"回退"：在面板脚本组件上调用 close()（+ closeBtnClick()），
 * 等价于用户点击游戏内 `<` 回退按钮。
 * 实证：UIManager 层面的 CloseUI / LastCloseUI 只修改 DataPool 状态，
 *   不会触发某些复合面板（如邮件）的内部视图切换；只有组件自身的 close 才能走完整回退链。
 * @param {*} mgr UIManager 实例
 * @param {string} name 面板节点名（DataPool key）
 * @returns {boolean} 是否成功触发
 */
function backPanel(mgr, name) {
  if (!mgr || !name) return false;
  var node = mgr.DataPool && mgr.DataPool[name];
  if (!node) return false;
  var comps = node._components || node.components;
  if (!comps) return false;
  for (var i = 0; i < comps.length; i++) {
    var comp = comps[i];
    if (comp && typeof comp.close === 'function') {
      try {
        comp.close();
        if (typeof comp.closeBtnClick === 'function') comp.closeBtnClick();
        return true;
      } catch (e) {
        log.debug('backPanel comp.close(%s) failed: %s', name, e && e.message);
        return false;
      }
    }
  }
  return false;
}

/**
 * 可直接跳过确认框的面板白名单（DataPool 名）：这些面板的 Back() 在普通场景先弹游戏确认框，
 * 而确认按钮回调就是 CloseUI(descriptor)（出征编队 BattleEmPanel.Back 源码实证），
 * 直走确认后的动作即可一步关闭。
 */
var DIRECT_CLOSE_PANELS = { NBattleMain: true };

/**
 * 「返回键接管者」组件特征：onKeyDown + Back 成对出现。
 * 实证：出征编队 BattleEmPanel 与战斗中面板都以 `onKeyDown(e){ e.keyCode===cc.macro.KEY.back && … && this.Back() }`
 * 接管游戏返回键；普通业务组件即便恰好有 Back 同名方法也没有 onKeyDown，双特征可防误调。
 * @param {*} comp 组件实例
 * @returns {boolean}
 */
function isBackKeyHost(comp) {
  return !!comp && typeof comp.Back === 'function' && typeof comp.onKeyDown === 'function';
}

/**
 * 模拟游戏返回键：根组件没有 close() 时（如出征编队 NBattleMain——面板由非常规入口显示，
 * 节点根组件是 NBattleMainComponent 而非 BaseUI；此时 CurrentUIDataInfo 已为 null、DataPool 根节点无 close），
 * 游戏自身返回键由子树里的组件 onKeyDown(KEY.back) → Back() 接管（BattleEmPanel 实证）。
 * 这里在子树中广度优先找该特征组件并调 Back()，与玩家点游戏内 `<` 回退同源
 * （Back 可能弹游戏确认框，属游戏行为；下一次 Esc 由 MsgBox 层关闭）。
 * @param {*} mgr UIManager 实例
 * @param {string} name 面板节点名（DataPool key）
 * @returns {boolean} 是否成功触发
 */
function backKeyPanel(mgr, name) {
  if (!mgr || !name) return false;
  var root = mgr.DataPool && mgr.DataPool[name];
  if (!root) return false;
  var queue = [root];
  var head = 0;
  var budget = 1200; // 防大树遍历（每次按键至多一遍，毫秒级；编队面板实测 2-3 层即命中）
  while (head < queue.length && head < budget) {
    var node = queue[head++];
    var comps = node._components || node.components;
    if (comps) {
      for (var i = 0; i < comps.length; i++) {
        if (!isBackKeyHost(comps[i])) continue;
        try {
          comps[i].Back();
          log.debug('closeTop via back-key panel: %s', name);
          return true;
        } catch (e) {
          log.debug('backKeyPanel(%s).Back failed: %s', name, e && e.message);
          return false;
        }
      }
    }
    var children = node.children;
    if (children) for (var j = 0; j < children.length; j++) queue.push(children[j]);
  }
  return false;
}

/**
 * 直关通道（去确认框）：对白名单面板直接 CloseUI(descriptor)，等价于玩家在游戏确认框上点「确定」。
 * CloseUI 对非当前游标面板同样有效（实证：LastCloseUI 会 getComponent('BaseUI') 为空也照常
 * putPrefabToPool/destroy 并置 DataPool[name]=null），故 cur 为 null 的编队场景可直接关。
 * descriptor 优先取注册表成员 BattleMainPanel，成员名漂移时按 name 反查兜底；都缺才退化到 backKeyPanel（旧行为）。
 * @param {*} mgr UIManager 实例
 * @param {string} name 面板节点名（DataPool key）
 * @returns {boolean} 是否成功触发
 */
function closeDirect(mgr, name) {
  if (!name || !DIRECT_CLOSE_PANELS[name]) return false;
  if (!mgr || typeof mgr.CloseUI !== 'function') return false;
  var reg = uiRegistry();
  var info = reg && reg.BattleMainPanel;
  if (!info || info.name !== name) {
    info = null;
    if (reg) {
      var keys = Object.keys(reg);
      for (var i = 0; i < keys.length; i++) {
        var cand = reg[keys[i]];
        if (cand && cand.name === name) {
          info = cand;
          break;
        }
      }
    }
  }
  if (!info) return false;
  try {
    mgr.CloseUI(info);
    log.debug('closeTop direct close (skip confirm): %s', name);
    return true;
  } catch (e) {
    log.debug('closeDirect(%s) failed: %s', name, e && e.message);
    return false;
  }
}

export const ui = {
  /** 原生 UI 开闭事件名表（feat 经 ctx.on.event 订阅；符号名收口 SYM.uiEvents） */
  events: SYM.uiEvents,
  /**
   * 主动弹游戏原生 toast（UIManagerImpl.ShowTips，弹 topLayer 的 CommonTips）。
   * 源码实证（subpack2 UIManagerImpl）：`ShowTips=function(e,t)` 首参为文本（调用方均传译文，
   *   如 QuickArmyEnterBtn 的 `ShowTips(LOCAL.getText("setting1005"))`）；查不到的串按游戏惯例回显原文。
   * 与 close 同一取实例口径（每次实时取，不缓存兜底桩）；失败静默返回 false，绝不影响主流程。
   * @param {string} text 提示文案
   * @returns {boolean} 是否已交给游戏弹窗
   */
  toast(text) {
    var C = uiMgrClass();
    var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
    if (!mgr || typeof mgr.ShowTips !== 'function') return false;
    try {
      mgr.ShowTips(String(text));
      return true;
    } catch (e) {
      log.debug('ui.toast failed: %s', e && e.message);
      return false;
    }
  },
  /**
   * 按语义面板名打开面板（semantic 经 SYM.uiPanels 映射到 UIDataInfo 注册表成员名）。
   * @param {string} semantic 语义名（如 'bag'）
   * @param {...*} args 传给游戏 OpenUI 的后续参数（如背包分页 index、目标道具）
   * @returns {{ok:boolean, err?:string}}
   */
  open(semantic) {
    var reg = uiRegistry();
    var member = reg && SYM.uiPanels[semantic];
    var info = member && reg[member];
    if (!info) return { ok: false, err: 'unavailable' };
    var C = uiMgrClass();
    var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
    if (!mgr || typeof mgr.OpenUI !== 'function') return { ok: false, err: 'unavailable' };
    var args = Array.prototype.slice.call(arguments, 1);
    try {
      mgr.OpenUI.apply(mgr, [info].concat(args));
      return { ok: true };
    } catch (e) {
      log.warn('ui.open(%s) failed: %s', semantic, e && e.message);
      return { ok: false, err: 'failed' };
    }
  },
  /** 打开道具背包（B 键用） */
  openBag() {
    return this.open('bag');
  },
  /**
   * 按语义面板名关闭指定面板（与面板自身关闭链路同源：BaseUI.close → UIManager.Instance().CloseUI(描述符)）。
   * **先验在场再调 CloseUI**：实证 UIManagerImpl.CloseUI 对不在场面板仍会 `EVENT.emit(CLOSEUI)` 并走 LastCloseUI
   *   （无条件 `delete LoadingPanel[name]`、改写 CurrentUIDataInfo）——空手调用有副作用，所以在场外直接返回。
   * 在场判据含「正在异步加载」：dealOpenUI 同步置 `LoadingPanel[name]=!0` 后才 load 预制体，加载回调只在
   *   `LoadingPanel[name]` 仍为真时才 ShowUI → 此时 CloseUI（LastCloseUI 删标记）等于把还没露脸的窗口收掉。
   * @param {string} semantic 语义名（SYM.uiPanels 键，如 'bag' / 'pabFeedPopup'）
   * @param {{onlyTop?:boolean}} [opts] onlyTop=true 时仅关闭当前顶层面板，避免自动化误收玩家新开的其他弹窗
   * @returns {{ok:boolean, err?:string, name?:string}} err: unavailable=符号漂移/缺方法，not_open=不在场，not_top=非顶层，failed=游戏侧抛错
   */
  close(semantic, opts) {
    var reg = uiRegistry();
    var member = reg && SYM.uiPanels[semantic];
    var info = member && reg[member];
    if (!info || !info.name) return { ok: false, err: 'unavailable' };
    var C = uiMgrClass();
    var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
    if (!mgr || (typeof mgr.CloseUI !== 'function' && typeof mgr.Close !== 'function'))
      return { ok: false, err: 'unavailable' };
    if (
      opts &&
      opts.onlyTop &&
      (!mgr.CurrentUIDataInfo || mgr.CurrentUIDataInfo.name !== info.name)
    )
      return { ok: false, err: 'not_top', name: info.name };
    var pool = mgr.DataPool;
    var loading = mgr.LoadingPanel;
    if ((!pool || pool[info.name] == null) && (!loading || !loading[info.name]))
      return { ok: false, err: 'not_open', name: info.name };
    try {
      if (typeof mgr.CloseUI === 'function') mgr.CloseUI(info);
      else mgr.Close(info.name);
      return { ok: true, name: info.name };
    } catch (e) {
      try {
        if (typeof mgr.Close === 'function') {
          mgr.Close(info.name);
          return { ok: true, name: info.name };
        }
      } catch (e2) {}
      log.warn('ui.close(%s) failed: %s', semantic, e && e.message);
      return { ok: false, err: 'failed' };
    }
  },
  /**
   * 关闭当前顶层弹窗或回退（Esc 键用）。
   *
   * 第零层：MsgBox 确认框在场（fws 模态栈，不入 DataPool）→ clear() 先关它。
   *   这是「Back() 弹确认框 → 再按 Esc 收确认框」链路的闭环。
   * 第一层：读 CurrentUIDataInfo → CloseUI（等价于点 X 关闭弹窗）。
   *   若 CloseUI 后面板仍在 DataPool，依次尝试组件 close()、返回键接管者 Back()。
   * 第二层：CurrentUIDataInfo 为 null（游标已清空但容器面板仍在场），
   *   从 DataPool 取视觉栈顶面板，依次尝试组件 close()、直关通道（白名单面板跳过确认框）、
   *   返回键接管者 Back()（等价于游戏内 `<` 回退）。
   *
   * @returns {{ok:boolean, err?:string, name?:string}}
   */
  closeTop() {
    // 第零层：系统确认框盖在最上层（典型：上一拍 Back() 弹出的「确认退出」）
    var MB = msgBoxApi();
    if (MB && typeof MB.isMsgBoxShowing === 'function' && MB.isMsgBoxShowing()) {
      if (typeof MB.clear === 'function') {
        try {
          MB.clear();
          return { ok: true, name: 'MsgBox' };
        } catch (e) {
          log.debug('closeTop MsgBox.clear failed: %s', e && e.message);
        }
      }
    }
    var C = uiMgrClass();
    var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
    if (!mgr) return { ok: false, err: 'unavailable' };
    var canCloseUI = typeof mgr.CloseUI === 'function';
    var canClose = typeof mgr.Close === 'function';
    if (!canCloseUI && !canClose) return { ok: false, err: 'unavailable' };

    // 主路径：CurrentUIDataInfo 指向栈顶
    var cur = mgr.CurrentUIDataInfo;
    if (cur && cur.name) {
      var nm = cur.name;
      try {
        if (canCloseUI) mgr.CloseUI(cur);
        else mgr.Close(nm);
        // CloseUI 后检查面板是否仍在场（回退型面板不响应 CloseUI，走组件 close / 返回键）
        if (mgr.DataPool && mgr.DataPool[nm] && mgr.DataPool[nm].active !== false) {
          if (backPanel(mgr, nm)) return { ok: true, name: nm };
          if (backKeyPanel(mgr, nm)) return { ok: true, name: nm };
          // 两种回退都未命中：诚实报 failed（此前面板仍在场却报 ok 属谎报成功）
          log.debug('closeTop(%s): closed by CloseUI but panel still on stage', nm);
          return { ok: false, err: 'failed', name: nm };
        }
        return { ok: true, name: nm };
      } catch (e) {
        try {
          if (canClose) {
            mgr.Close(nm);
            return { ok: true, name: nm };
          }
        } catch (e2) {}
        log.warn('ui.closeTop(%s) failed: %s', nm, e && e.message);
        return { ok: false, err: 'failed' };
      }
    }

    // 兜底路径：CurrentUIDataInfo 为 null 但 DataPool 仍有在场面板
    //   典型场景：关闭子弹窗后游标清空，但父容器面板仍在场，需要回退
    //   策略：按渲染层序（同父下 siblingIndex 越大 = 越上层）找视觉栈顶，
    //   然后依次尝试组件 close()（回退型面板）与返回键接管者 Back()（编队类面板）
    var pool = mgr.DataPool;
    if (!pool) return { ok: false, err: 'nothing' };
    var keys = Object.keys(pool);
    if (!keys.length) return { ok: false, err: 'nothing' };
    // 找 active 面板中 siblingIndex 最大的（视觉栈顶）
    var topName = null;
    var topIdx = -1;
    for (var ki = 0; ki < keys.length; ki++) {
      var name = keys[ki];
      var node = pool[name];
      if (!node || node.active === false) continue;
      var idx = typeof node.getSiblingIndex === 'function' ? node.getSiblingIndex() : ki;
      if (idx > topIdx) {
        topIdx = idx;
        topName = name;
      }
    }
    if (topName) {
      if (backPanel(mgr, topName)) return { ok: true, name: topName };
      if (closeDirect(mgr, topName)) return { ok: true, name: topName };
      if (backKeyPanel(mgr, topName)) return { ok: true, name: topName };
    }
    return { ok: false, err: 'nothing' };
  },
  /**
   * 原生浮层在场查询（DOM HUD 让位判据）：当前是否有游戏原生面板/模态框盖在画布上。
   * 判据三源（UIManagerImpl 同口径，缺一即误判）：
   *   1) DataPool[name] 非空——已 ShowUI 且未 Close（全屏弹窗把底下面板压成 opacity=0 时仍算在场）；
   *   2) LoadingPanel[name] 真值——dealOpenUI 已登记、预制体加载中（即将盖上来，提前让位防闪露）；
   *   3) MsgBox.isMsgBoxShowing()——fws 系统模态框（不入 DataPool；UIManagerImpl.currUIHasUpperUI 同款判据）。
   * 符号缺失一律按「未遮挡」保守返回（不误藏坞）；本查询纯只读，不改任何游戏状态。
   * @returns {{covered:boolean, names:string[]}} names=在场面板名（日志诊断用，截断 6 个）
   */
  covered() {
    var out = { covered: false, names: [] };
    var C = uiMgrClass();
    var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
    if (!mgr) return out;
    var pool = mgr.DataPool;
    if (pool && typeof pool === 'object') {
      var keys = Object.keys(pool);
      for (var i = 0; i < keys.length && out.names.length < 6; i++) {
        if (pool[keys[i]]) out.names.push(keys[i]);
      }
    }
    var loading = mgr.LoadingPanel;
    if (loading && typeof loading === 'object') {
      var lk = Object.keys(loading);
      for (var j = 0; j < lk.length && out.names.length < 6; j++) {
        if (loading[lk[j]] && out.names.indexOf(lk[j]) === -1) out.names.push(lk[j]);
      }
    }
    if (out.names.length) {
      out.covered = true;
      return out;
    }
    // 系统模态不入 DataPool：MsgBox 是 fws 确认框栈（isMsgBoxShowing=栈非空），单独判；
    // 模块晚于核心包加载（未进过相关界面时 game.get 返回 null）按未遮挡处理
    try {
      var M = msgBoxApi();
      if (M && typeof M.isMsgBoxShowing === 'function' && M.isMsgBoxShowing()) {
        out.covered = true;
        out.names.push('MsgBox');
      }
    } catch (e) {
      // 符号漂移/内部抛错按未遮挡降级（不误藏坞）
    }
    return out;
  },
};
