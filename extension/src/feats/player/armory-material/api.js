/**
 * 军火库材料收割应答桥（feat 域 ACL）。
 *
 * 公开客户端源码锚点（subpack.2b335.js）：
 *   ArmyEquipNewController.harvestItem → 1645 {}，成功回调解析 e.d；带 reward 时先打开
 *   CommonRewardPanel，再调用 UserData.updateArmyEquipSystemMeterial({st,wait})，由游戏自身
 *   更新队列镜像并发出 ArmyEquipNewMaterialUpdata / ArmyEquipRedPointUpdate。
 * 扩展直发 1645 不会执行这段回调，因此服务器已收割、建筑与快捷入口却仍显示待领取。
 *
 * 这里在同步调用窗口内临时拦住 NetMgr.NET.send/sendPBV2，用控制器原型构造轻量上下文并调用
 * harvestItem(false)，捕获它本次注册的 target/callback/载荷；实际发送仍只由 pocketcc.net 完成。
 * 应答到达后重放原生回调，并仅在重放窗口内吞掉奖励弹窗 OpenUI，保持自动收割不弹窗；
 * 其它 UI 调用原样放行。任何一步失败都会恢复发送入口，调用方退回直发路径，不阻断收割。
 */
import { game } from '../../../core/game.js';
import { createAcl, uiMgrClass, uiRegistry } from '../../../core/acl-engine.js';
import { CMD_PRODUCE_GET } from './constants.js';

const { log, probe, registerCaps } = createAcl('ARMORYAPI');

/** @type {string} 军火库材料控制器模块名 */
const SYM_CONTROLLER = 'ArmyEquipNewController';
/** @type {string} 原生网络通道符号名 */
const SYM_NET = 'NetMgr.NET';
/** @type {string} UIDataInfo 中奖励弹窗成员名 */
const REWARD_PANEL = 'CommonRewardPanel';

/** @type {Set<string>} 已告警过的捕获失败原因，避免周期扫描刷屏 */
const warned = new Set();

/**
 * 捕获失败告警去重。
 * @param {string} key 失败原因键
 * @param {string} message 英文日志文案
 */
function warnOnce(key, message) {
  if (warned.has(key)) {
    log.debug('%s', message);
    return;
  }
  warned.add(key);
  log.warn('%s', message);
}

/** @returns {Function|null} 军火库材料控制器类 */
function nativeController() {
  return probe(SYM_CONTROLLER + '.prototype.harvestItem', function () {
    var m = game.get(SYM_CONTROLLER);
    var C = m && (m.default || m[SYM_CONTROLLER]);
    return C && typeof C.prototype === 'object' && typeof C.prototype.harvestItem === 'function'
      ? C
      : null;
  });
}

/** @returns {object|null} NetMgr.NET 主通道对象 */
function rawNet() {
  return probe(SYM_NET, function () {
    var m = game.get('NetMgr');
    var n = m && m.NET;
    return n && typeof n.send === 'function' && typeof n.sendPBV2 === 'function' ? n : null;
  });
}

registerCaps({
  armoryNative: function () {
    return !!(nativeController() && rawNet());
  },
});

/**
 * 用原生回调的同步调用窗口屏蔽奖励弹窗，避免自动收割打断用户操作。
 * 还原放在 finally；UIManager 缺失时不改界面行为，仍允许队列镜像回调执行。
 * @param {{target:object, callback:Function}} native 原生回调上下文
 * @returns {Function} 可交给 pocketcc.net 的回调
 */
function withoutRewardPanel(native) {
  return function (ret) {
    var C = uiMgrClass();
    var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
    var reg = uiRegistry();
    var rewardInfo = reg && reg[REWARD_PANEL];
    var original = mgr && mgr.OpenUI;
    if (!mgr || typeof original !== 'function' || !rewardInfo) {
      return native.callback.call(native.target, ret);
    }
    mgr.OpenUI = function (info) {
      if (info === rewardInfo || (info && info.name === REWARD_PANEL)) return;
      return original.apply(this, arguments);
    };
    try {
      return native.callback.call(native.target, ret);
    } finally {
      mgr.OpenUI = original;
    }
  };
}

/**
 * 捕获一次原生 1645 收割请求，准备阶段不真正上线。
 * 非目标命令与无法接管的目标命令原样透传，避免破坏游戏自己的收割路径。
 * @returns {{cmd:number,data:object,target:object,callback:Function,protocol:'send'|'sendPBV2'}|null}
 */
function captureNativeHarvest() {
  var C = nativeController();
  var net = rawNet();
  if (!C || !net) {
    warnOnce('unavailable', 'armory native harvest capture unavailable; use direct fallback.');
    return null;
  }

  var target = Object.create(C.prototype);
  target.isHarvest = false;
  var keys = ['send', 'sendPBV2'];
  var originals = {};
  var installed = [];
  var captured = null;
  try {
    keys.forEach(function (protocol) {
      originals[protocol] = net[protocol];
      net[protocol] = function (cmd, data, requestTarget, callback) {
        if (cmd === CMD_PRODUCE_GET && typeof callback === 'function' && !captured) {
          captured = {
            cmd: cmd,
            data: data,
            target: requestTarget,
            callback: callback,
            protocol: protocol,
          };
          return false;
        }
        return originals[protocol].apply(this, arguments);
      };
      installed.push(protocol);
    });
    target.harvestItem(false);
  } catch (e) {
    warnOnce(
      'threw:' + (e && e.message),
      'armory native harvest capture threw: ' + (e && e.message),
    );
    captured = null;
  } finally {
    for (var i = 0; i < installed.length; i++) net[installed[i]] = originals[installed[i]];
  }

  if (!captured) {
    warnOnce('miss', 'armory native harvest capture missed callback; use direct fallback.');
    return null;
  }
  warned.clear();
  captured.callback = withoutRewardPanel({
    target: captured.target,
    callback: captured.callback,
  });
  return captured;
}

export const armoryNative = {
  /** @returns {{cmd:number,data:object,target:object,callback:Function,protocol:'send'|'sendPBV2'}|null} */
  prepareHarvest() {
    return captureNativeHarvest();
  },
};
