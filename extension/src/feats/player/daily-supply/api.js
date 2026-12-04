/**
 * 每日补给原生应答桥（feat 域 ACL）。
 *
 * 扩展直发 825 时 target=null，游戏不会打开奖励面板，也不会执行
 * UserData.updateTimeReward，礼包商城因此一直显示可领取。这里在同步调用窗口内
 * 临时拦住 NetMgr.NET.send，调用游戏自己的免费领取按钮方法，捕获它本次注册的
 * target/callback/载荷，再交回 pocketcc.net 发送；应答到达后重放游戏原生回调。
 *
 * 公开客户端源码锚点（subpack.2b335.js）：
 *   DailyGift.onBtnGetFreeReward → 825，{isAll:0}，回调打开 CommonRewardPanel、
 *     updateTimeReward(timeReward)、刷新商城红点；
 *   SupplyGiftCellComponent.getOnlineRewrdBtnClick → 旧版同协议 {}，回调链路相同。
 * 两个 UI 类都没有 Singleton，故用 Object.create(prototype) 造仅用于捕获请求的轻量
 * 调用上下文，并仅替换本次同步调用所需的 cpnScheduleOnce；不实例化节点、不写本地数据。
 */
import { game } from '../../../core/game.js';
import { createAcl } from '../../../core/acl-engine.js';
import { ui } from '../../../core/acl/ui.js';
import { CMD_GET_TIME_REWARD } from './constants.js';

const { log, probe, registerCaps } = createAcl('SUPPLYAPI');

/** @type {string} 新版每日补给单元格模块名 */
const SYM_DAILY_GIFT = 'DailyGift';
/** @type {string} 旧版每日补给单元格模块名 */
const SYM_SUPPLY_CELL = 'SupplyGiftCellComponent';
/** @type {string} 原生网络通道符号名 */
const SYM_NET = 'NetMgr.NET';

const NATIVE_METHODS = {
  dailyGift: 'onBtnGetFreeReward',
  supplyCell: 'getOnlineRewrdBtnClick',
};

/**
 * 解析可用的原生领取类；新版 DailyGift 优先，旧版 SupplyGiftCellComponent 兜底。
 * @returns {{Ctor:Function, method:string, name:string}|null}
 */
function nativeClass() {
  return probe('dailySupply.nativeClass', function () {
    var candidates = [
      { name: SYM_DAILY_GIFT, method: NATIVE_METHODS.dailyGift },
      { name: SYM_SUPPLY_CELL, method: NATIVE_METHODS.supplyCell },
    ];
    for (var i = 0; i < candidates.length; i++) {
      var item = candidates[i];
      var m = game.get(item.name);
      var C = m && (m.default || m[item.name]);
      if (C && typeof C.prototype === 'object' && typeof C.prototype[item.method] === 'function') {
        return { Ctor: C, method: item.method, name: item.name };
      }
    }
    return null;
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
  supplyNative: function () {
    return !!(nativeClass() && rawNet());
  },
});

/** @type {Set<string>} 已 warn 过的捕获失败原因；同因重复只留 debug，捕获成功后清空 */
var captureWarned = new Set();

/**
 * 捕获失败告警去重：每个原因只 warn 一次，后续同因失败降为 debug。
 * @param {string} key 去重键（原生类名 + 失败类型）
 * @param {string} fmt 日志模板
 * @param {...*} args 模板参数
 */
function warnCaptureOnce(key, fmt) {
  var logFn = captureWarned.has(key) ? log.debug : log.warn;
  if (!captureWarned.has(key)) captureWarned.add(key);
  logFn.apply(log, [fmt].concat(Array.prototype.slice.call(arguments, 2)));
}

/**
 * 捕获一次原生 825 请求而禁止其真正上线。
 * 捕获期间同步替换 NET.send/sendPBV2：读原函数、装桩、调用原生方法、还原全部包在同一
 * try/finally 内，任一步抛错都不会把桩留在全局入口上。只吞下真正被接管的那一条请求，
 * 其余（其他 cmd、重复的 825、回调缺失的漂移形态）原样透传给游戏原生实现，
 * 避免反向破坏游戏自身领取路径。两个通道都参与捕获，兼容改版后 825 走 PBV2 的情形。
 * @returns {{cmd:number,data:object,target:object,callback:Function,protocol:'send'|'sendPBV2'}|null}
 */
function captureNativeRequest() {
  var native = nativeClass();
  var net = rawNet();
  if (!native || !net) {
    warnCaptureOnce(
      'unavailable',
      'daily supply native capture unavailable; refuse direct fallback.',
    );
    return null;
  }
  var target = Object.create(native.Ctor.prototype);
  target._netMsgLock = false;
  target._giftAllBuyed = false;
  // 原生按钮方法用组件调度器做 5s 解锁；捕获上下文没有节点，只需保证发送注册同步发生。
  target.cpnScheduleOnce = function () {};
  var keys = ['send', 'sendPBV2'];
  var originals = {};
  var installed = [];
  var captured = null;
  try {
    keys.forEach(function (protocol) {
      originals[protocol] = net[protocol];
      net[protocol] = function (cmd, data, requestTarget, callback) {
        if (cmd === CMD_GET_TIME_REWARD && typeof callback === 'function' && !captured) {
          captured = {
            cmd: cmd,
            data: data,
            target: requestTarget,
            callback: callback,
            protocol: protocol,
          };
          return false; // 只吞我们接管的那一条；实际发送交回 pocketcc.net
        }
        if (cmd === CMD_GET_TIME_REWARD) {
          log.debug(
            'daily supply capture saw non-capturable cmd %d via %s; forward to native path.',
            CMD_GET_TIME_REWARD,
            protocol,
          );
        }
        return originals[protocol].apply(this, arguments);
      };
      installed.push(protocol);
    });
    target[native.method]();
  } catch (e) {
    log.warn('daily supply native capture %s failed: %s', native.name, e && e.message);
    captured = null;
  } finally {
    for (var i = 0; i < installed.length; i++) net[installed[i]] = originals[installed[i]];
  }
  if (!captured) {
    warnCaptureOnce(
      'miss:' + native.name,
      'daily supply native capture %s missed cmd %d; refuse direct fallback.',
      native.name,
      CMD_GET_TIME_REWARD,
    );
  } else {
    captureWarned.clear();
  }
  return captured;
}

export const supplyNative = {
  /**
   * 捕获原生免费补给请求（含游戏自己的 target/callback 与 isAll 载荷）。
   * @returns {{cmd:number,data:object,target:object,callback:Function,protocol:'send'|'sendPBV2'}|null}
   */
  prepare() {
    return captureNativeRequest();
  },

  /**
   * 关闭本次领取产生的奖励面板；仅当它仍是当前顶层面板时执行。
   * @returns {{ok:boolean,err?:string,name?:string}}
   */
  dismissReward() {
    return ui.close('commonRewardPanel', { onlyTop: true });
  },
};
