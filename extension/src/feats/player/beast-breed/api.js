/**
 * 异能兽培育领取应答桥。
 *
 * 1584 的控制器回调只负责奖励面板，培育列表刷新由外层 UI 的完成回调另行发
 * UPDATE_ENIGMA_BEAST_BREED_LIST_UI；1599 的原生回调会把 helpBornRewardCnt 归零并发
 * UPDATE_ENIGMA_BEAST_BREED_INFO。扩展直发会绕过这两段游戏自身逻辑，导致服务器已领、
 * 列表/帮助箱仍显示待领。这里在同步窗口捕获游戏原生请求，由 pocketcc.net 唯一发送，
 * 成功后重放原生 callback，并补发列表刷新事件；自动领取不弹两个奖励面板。
 */
import { game } from '../../../core/game.js';
import { createAcl, uiMgrClass, uiRegistry } from '../../../core/acl-engine.js';
import { CMD_BREEDING_BORN, CMD_HELP_BORN_REWARD } from './constants.js';

const { log, probe, registerCaps } = createAcl('BEASTBREEDAPI');

const SYM_CONTROLLER = 'EnigmaBeastController';
const SYM_HELP_COMPONENT = 'EnigmaBeastBreedMainPop';
const SYM_NET = 'NetMgr.NET';
const REWARD_PANELS = ['EnigmaBeastRewardPanel', 'EnigmaBeastBreedRewardPanel'];
const LIST_REFRESH_EVENT = 'UPDATE_ENIGMA_BEAST_BREED_LIST_UI';
const warned = new Set();

/** @returns {Function|null} 异能兽控制器类 */
function controllerClass() {
  return probe(SYM_CONTROLLER + '.getInstance', function () {
    var m = game.get(SYM_CONTROLLER);
    var C = m && (m.default || m[SYM_CONTROLLER]);
    return C && typeof C.getInstance === 'function' ? C : null;
  });
}

/** @returns {object|null} 帮助奖励箱原生组件类 */
function helpComponent() {
  return probe(SYM_HELP_COMPONENT + '.prototype.onHelpRewardClick', function () {
    var m = game.get(SYM_HELP_COMPONENT);
    var C = m && (m.default || m[SYM_HELP_COMPONENT]);
    return C &&
      typeof C.prototype === 'object' &&
      typeof C.prototype.onHelpRewardClick === 'function'
      ? C
      : null;
  });
}

/** @returns {object|null} NetMgr.NET 主通道对象 */
function rawNet() {
  return probe(SYM_NET, function () {
    var m = game.get('NetMgr');
    var n = m && m.NET;
    return n && typeof n.sendPBV2 === 'function' ? n : null;
  });
}

registerCaps({
  beastBreedNative: function () {
    return !!(controllerClass() && helpComponent() && rawNet());
  },
});

/** 通知游戏重画培育列表；与原生 UI 领取完成回调同源。 */
function notifyListRefresh() {
  var ids = game.get('EventId');
  var eventName = ids && ids.EventId && ids.EventId[LIST_REFRESH_EVENT];
  var tool = game.get('EventTool');
  if (!eventName || !tool || typeof tool.emit !== 'function') return false;
  try {
    tool.emit(eventName, true);
    return true;
  } catch (e) {
    log.warn('breed list refresh event failed: %s', e && e.message);
    return false;
  }
}

/**
 * 重放原生回调期间只吞奖励面板，其它 UI 调用原样放行；finally 保证入口还原。
 * @param {{target:*,callback:Function}} native 原生回调上下文
 * @returns {Function}
 */
function withoutRewardPanels(native) {
  return function (ret) {
    var C = uiMgrClass();
    var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
    var reg = uiRegistry();
    var infos = REWARD_PANELS.map(function (name) {
      return reg && reg[name];
    });
    var original = mgr && mgr.OpenUI;
    if (!mgr || typeof original !== 'function') {
      var plain = native.callback.call(native.target, ret);
      notifyListRefresh();
      return plain;
    }
    mgr.OpenUI = function (info) {
      for (var i = 0; i < REWARD_PANELS.length; i++) {
        if (info === infos[i] || (info && info.name === REWARD_PANELS[i])) return;
      }
      return original.apply(this, arguments);
    };
    var result;
    try {
      result = native.callback.call(native.target, ret);
    } finally {
      mgr.OpenUI = original;
    }
    notifyListRefresh();
    return result;
  };
}

/**
 * 捕获一条原生 PBV2 领取请求，准备阶段零发包；非目标请求原样透传。
 * @param {number} cmd 目标领取命令
 * @param {Function} invoke 调用原生按钮/控制器方法的函数
 * @returns {{cmd:number,data:object,target:*,callback:Function,protocol:'sendPBV2'}|null}
 */
function captureNative(cmd, invoke) {
  var net = rawNet();
  if (!net) {
    if (!warned.has('net')) {
      warned.add('net');
      log.warn('breed native claim capture unavailable; direct fallback.');
    }
    return null;
  }
  var original = net.sendPBV2;
  var captured = null;
  net.sendPBV2 = function (requestCmd, data, target, callback) {
    if (requestCmd === cmd && typeof callback === 'function' && !captured) {
      captured = { cmd: cmd, data: data, target: target, callback: callback, protocol: 'sendPBV2' };
      return false;
    }
    return original.apply(this, arguments);
  };
  try {
    invoke();
  } catch (e) {
    if (!warned.has('threw:' + cmd)) {
      warned.add('threw:' + cmd);
      log.warn('breed native claim capture threw. cmd=%d;err=%s', cmd, e && e.message);
    }
    captured = null;
  } finally {
    net.sendPBV2 = original;
  }
  if (!captured) {
    if (!warned.has('miss:' + cmd)) {
      warned.add('miss:' + cmd);
      log.warn('breed native claim callback missing. cmd=%d; direct fallback.', cmd);
    }
    return null;
  }
  warned.clear();
  captured.callback = withoutRewardPanels({
    target: captured.target,
    callback: captured.callback,
  });
  return captured;
}

/** @returns {object|null} 当前异能兽控制器单例 */
function controllerInstance() {
  var C = controllerClass();
  if (!C) return null;
  try {
    return C.getInstance() || null;
  } catch (e) {
    return null;
  }
}

export const beastBreedNative = {
  /**
   * 捕获 1584 宠物领取请求；原生 requestBreedBorn 的第二个参数是 UI 完成回调，
   * 这里传空实现，列表刷新统一由应答桥在成功后补发。
   * @param {string} uid 目标家 UID（字符串原样透传）
   * @returns {{cmd:number,data:object,target:*,callback:Function,protocol:'sendPBV2'}|null}
   */
  preparePetClaim(uid) {
    var ctl = controllerInstance();
    if (!ctl || typeof ctl.requestBreedBorn !== 'function') return null;
    return captureNative(CMD_BREEDING_BORN, function () {
      ctl.requestBreedBorn(uid, function () {});
    });
  },

  /**
   * 捕获 1599 帮助奖励箱领取请求。原型方法只读 _data.helpBornRewardCnt，空上下文足够；
   * 真正发送仍由 pocketcc.net 完成。
   * @returns {{cmd:number,data:object,target:*,callback:Function,protocol:'sendPBV2'}|null}
   */
  prepareHelpClaim() {
    var C = helpComponent();
    if (!C) return null;
    var target = Object.create(C.prototype);
    target._data = { helpBornRewardCnt: 1 };
    return captureNative(CMD_HELP_BORN_REWARD, function () {
      target.onHelpRewardClick();
    });
  },

  /** 直发兜底或原生桥成功后通知列表刷新。 @returns {boolean} */
  refreshList() {
    return notifyListRefresh();
  },
};
