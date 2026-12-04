/**
 * 战争之源（Source of War / WorldBossV2）领取状态 ACL。
 *
 * 9952 的游戏面板成功回调（公开源码 PrefabActivitySourceOfWar.onClickBox）依次做三件事：
 *   ① UserData.updateWorldBossV2ClaimedAttackCountRewardIds([attackCount]) 追加已领档位；
 *   ② 当前组件 setupBoxDisplay() 重画宝箱；
 *   ③ EventTool.emit(EventId.ACTIVITY_ICON_UPDATE) 刷新活动入口红点。
 * 扩展直发 9952 绕过该回调，所以服务器已领、游戏宝箱却仍显示待领。
 *
 * 这里沿用 bounty-quest 的原生请求捕获方案，但不改 core/net：临时拦住游戏 NET.sendPBV2，
 * 调用游戏自己的 onClickBox 捕获其 target/callback（准备阶段绝不真正发包），再由 pocketcc.net
 * 完成唯一网络发送；服务器成功后把真实应答交回游戏原生 callback。于是本地状态全部由游戏自身
 * 回调写回，feat 不直接调用 UserData.Update/Delete，也不改私有字段。自动领取不弹奖励窗：
 * 重放期间只吞掉游戏回调对 CommonRewardPanel 的 OpenUI，其它面板调用原样放行。
 *
 * 活动子包尚未加载时原生 callback 不可捕获：真实应答进入 pending，由领奖轮询在组件可用后补放。
 * pending 按日失效，跨日旧应答绝不会写进今日 UserData。符号名与组件识别只住本文件。
 */
import { game } from '../../../core/game.js';
import { createAcl, uiMgrClass, uiRegistry } from '../../../core/acl-engine.js';
import { todayStr } from '../../../core/util.js';
import { CMD_CLAIM_ATTACK_REWARD } from './constants.js';

const { log, userData, probe, registerCaps } = createAcl('SOWAPI');

/** @type {string} 活动子包原生组件模块名（公开 bundle 实证） */
const NATIVE_COMPONENT = 'PrefabActivitySourceOfWar';
/** @type {string} 主通道模块名；仅用于同步捕获原生请求，实际发送仍走 pocketcc.net */
const NATIVE_NET = 'NetMgr';
/** @type {string} UIDataInfo 中承载活动内容的总面板成员名 */
const ACTIVITY_PANEL = 'ActivityPanel';
/** @type {string} UIDataInfo 中奖励弹窗成员名 */
const REWARD_PANEL = 'CommonRewardPanel';
/** @type {string} EventId 中活动图标/红点刷新事件成员名 */
const ACTIVITY_ICON_UPDATE = 'ACTIVITY_ICON_UPDATE';
/** @type {Map<number,{day:string,data:object}>} 服务器已确认、待原生回调补放的档位 */
const pendingClaims = new Map();

/** 战争之源原生组件类；子包未加载时返回 null。 */
function nativeComponent() {
  return probe(NATIVE_COMPONENT + '.prototype.onClickBox', function () {
    var m = game.get(NATIVE_COMPONENT);
    var C = m && (m.default || m.PrefabActivitySourceOfWar);
    return C && typeof C.prototype.onClickBox === 'function' ? C : null;
  });
}

/** NetMgr.NET 主通道对象；只作为原生请求捕获点。 */
function rawNet() {
  return probe(NATIVE_NET + '.NET', function () {
    var m = game.get(NATIVE_NET);
    var n = m && m.NET;
    return n && typeof n.sendPBV2 === 'function' ? n : null;
  });
}

/** 原生领奖回放能力是否可用；缺失不阻断直发领取，只进入 pending 等待子包。 */
function claimStateAvailable() {
  var u = userData();
  return !!(
    nativeComponent() &&
    rawNet() &&
    u &&
    typeof u.updateWorldBossV2ClaimedAttackCountRewardIds === 'function'
  );
}

registerCaps({
  sourceOfWarClaimState: claimStateAvailable,
});

/** 当前打开的活动面板中的战争之源组件；面板关闭/子包未加载时返回 null。 */
function openBoxComponent() {
  var reg = uiRegistry();
  var info = reg && reg[ACTIVITY_PANEL];
  var C = uiMgrClass();
  var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
  var pool = mgr && mgr.DataPool;
  var root = info && info.name && pool && pool[info.name];
  if (!root) return null;

  var stack = [root];
  var seen = new Set();
  while (stack.length) {
    var node = stack.pop();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    if (node.activeInHierarchy === false || node.active === false) continue;

    var comps = node._components || node.components;
    if (Array.isArray(comps)) {
      for (var i = 0; i < comps.length; i++) {
        var comp = comps[i];
        if (
          comp &&
          typeof comp.onClickBox === 'function' &&
          typeof comp.setupBoxDisplay === 'function' &&
          comp.boxContainer &&
          comp.progressLabelContainer
        ) {
          return comp;
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (var j = 0; j < node.children.length; j++) stack.push(node.children[j]);
    }
  }
  return null;
}

/** 刷新当前已打开的活动面板内的战争之源宝箱。 */
function refreshOpenBoxes() {
  var comp = openBoxComponent();
  if (!comp) return 0;
  try {
    comp.setupBoxDisplay();
    return 1;
  } catch (e) {
    log.warn('source-of-war setupBoxDisplay failed: %s', e && e.message);
    return 0;
  }
}

/** 通知游戏活动图标/入口红点刷新（与 onClickBox 成功回调同源）。 */
function notifyActivityIcons() {
  var ids = game.get('EventId');
  var eventName = ids && ids.EventId && ids.EventId[ACTIVITY_ICON_UPDATE];
  var tool = game.get('EventTool');
  if (!eventName || !tool || typeof tool.emit !== 'function') {
    log.warn('source-of-war activity icon refresh unavailable.');
    return false;
  }
  try {
    tool.emit(eventName);
    return true;
  } catch (e) {
    log.warn('source-of-war activity icon refresh failed: %s', e && e.message);
    return false;
  }
}

/**
 * 重放游戏成功回调，并仅吞掉自动领取的奖励弹窗；同步窗口内还原 OpenUI，不影响其它面板。
 * @param {{callback:Function, target:object}} native 捕获到的原生回调与 target
 * @param {object} data 服务器已确认的应答数据
 */
function replayNativeCallback(native, data) {
  var C = uiMgrClass();
  var mgr = C && typeof C.Instance === 'function' ? C.Instance() : null;
  var reg = uiRegistry();
  var rewardInfo = reg && reg[REWARD_PANEL];
  var original = mgr && mgr.OpenUI;
  if (mgr && typeof original === 'function' && rewardInfo) {
    mgr.OpenUI = function (info) {
      if (info === rewardInfo || (info && info.name === REWARD_PANEL)) return;
      return original.apply(this, arguments);
    };
  }
  try {
    native.callback.call(native.target, { pbAckV2: { header: { s: 0 }, data: data } });
  } finally {
    if (mgr && typeof original === 'function') mgr.OpenUI = original;
  }
}

/**
 * 捕获游戏 onClickBox 本次注册的 target/callback，准备阶段不发送任何报文。
 * 优先使用当前真实组件；面板未打开时用原型与空 target 捕获，原生回调仍会更新 UserData/红点，
 * 但 verifyComponent 会跳过面板重画，随后由 refreshOpenBoxes 在面板确实打开时补画。
 * @param {number} tier 攻击次数奖励档位
 * @returns {{callback:Function, target:object, component:boolean}|null}
 */
function captureNativeCallback(tier) {
  var C = nativeComponent();
  var net = rawNet();
  var u = userData();
  if (!C || !net || !u) return null;
  var claimed = u.worldBossV2ClaimedAttackCountRewardIds;
  if (Array.isArray(claimed) && claimed.indexOf(tier) !== -1) return null;

  var target = openBoxComponent() || {};
  var hasComponent = typeof target.onClickBox === 'function';
  var handler = hasComponent ? target.onClickBox : C.prototype.onClickBox;
  var original = net.sendPBV2;
  var captured = null;
  net.sendPBV2 = function (cmd, data, nativeTarget, callback) {
    if (cmd === CMD_CLAIM_ATTACK_REWARD && typeof callback === 'function') {
      captured = { callback: callback, target: target, component: hasComponent };
    }
    return false;
  };
  try {
    handler.call(target, { target: target }, String(tier));
  } catch (e) {
    log.warn('source-of-war native request capture failed: %s', e && e.message);
    captured = null;
  } finally {
    net.sendPBV2 = original;
  }
  if (!captured) log.debug('source-of-war native callback unavailable. tier=%d', tier);
  return captured;
}

/** 清理跨日 pending，避免旧日应答污染今日状态。 */
function prunePending() {
  var day = todayStr();
  for (var key of pendingClaims.keys()) {
    if (pendingClaims.get(key).day !== day) pendingClaims.delete(key);
  }
}

/**
 * 用服务器真实应答重放游戏自己的成功回调；不直接调用任何 UserData 写方法。
 * @param {number} tier 已领档位
 * @param {object} data 9952 真实应答 data；code=3 时仅含已确认档位
 * @returns {{ok:boolean, refreshed?:number, notified?:boolean, queued?:boolean, err?:string}}
 */
function applyClaim(tier, data) {
  var u = userData();
  if (!u || typeof u.updateWorldBossV2ClaimedAttackCountRewardIds !== 'function') {
    return { ok: false, err: 'unavailable' };
  }
  var claimed = u.worldBossV2ClaimedAttackCountRewardIds;
  if (Array.isArray(claimed) && claimed.indexOf(tier) !== -1) {
    return { ok: true, refreshed: refreshOpenBoxes(), notified: notifyActivityIcons() };
  }

  var native = captureNativeCallback(tier);
  if (!native) return { ok: false, err: 'unavailable' };
  try {
    replayNativeCallback(native, data);
  } catch (e) {
    log.warn('source-of-war native claim callback failed: %s', e && e.message);
    return { ok: false, err: 'failed' };
  }
  // 面板关闭时原型捕获的 target 不是真组件，官方回调会跳过重画；这里按实际在场状态补一次。
  var refreshed = native.component ? 1 : refreshOpenBoxes();
  return { ok: true, refreshed: refreshed, notified: true };
}

export const sowReward = {
  /**
   * 投影一个服务器已确认的档位；原生组件未就绪时入 pending，由后续领奖轮询补放。
   * @param {number} tier 攻击次数奖励档位
   * @param {object} data 9952 应答 data；code=3 可传 {attackCount:tier}
   * @returns {{ok:boolean, refreshed?:number, notified?:boolean, queued?:boolean, err?:string}}
   */
  syncClaimedTier(tier, data) {
    if (!Number.isInteger(tier) || tier <= 0) return { ok: false, err: 'invalid-tier' };
    var ack = data && typeof data === 'object' ? Object.assign({}, data) : {};
    // 成功回执的档位必须与本次请求绑定；畸形错配不能把另一个宝箱标成已领。
    ack.attackCount = tier;
    var ret = applyClaim(tier, ack);
    if (ret.ok) {
      pendingClaims.delete(tier);
      return ret;
    }
    if (ret.err === 'unavailable') {
      pendingClaims.set(tier, { day: todayStr(), data: ack });
      return { ok: false, queued: true, err: 'unavailable' };
    }
    return ret;
  },

  /**
   * 补放此前服务器已确认的原生投影；幂等，面板/子包未就绪时保留 pending。
   * @param {number[]} tiers 当前本地已领镜像（仅用于触发调试日志，实际只处理 pending）
   * @returns {number} 本次补放成功数
   */
  flushClaimedTiers(tiers) {
    prunePending();
    var done = 0;
    for (var key of pendingClaims.keys()) {
      var item = pendingClaims.get(key);
      var ret = applyClaim(key, item.data);
      if (ret.ok) {
        pendingClaims.delete(key);
        done++;
      } else if (ret.err !== 'unavailable') {
        pendingClaims.delete(key);
        log.warn('source-of-war pending claim dropped. tier=%d;err=%s', key, ret.err);
      }
    }
    if (!done && tiers && tiers.length)
      log.debug('source-of-war claim projections pending. tiers=%s', tiers.join(','));
    return done;
  },

  /** @returns {boolean} 是否还有当日已确认档位等待原生回调补放 */
  hasPendingClaims() {
    prunePending();
    return pendingClaims.size > 0;
  },
};
