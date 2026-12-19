/**
 * 顺序补员的「通道」执行器：一个通道跑到业务边界（缺口补齐 / 渠道业务耗尽 / 业务拒绝 / 中断），
 * 由调用方逐通道推进；某通道被业务拒绝只收短该通道，不影响后续通道。
 *
 * 纯编排：读计划、取行、执行、进展判定都由调用方注入，不读游戏全局。
 */

/** @type {Object<string,boolean>} 维修类渠道（cap.execute 同一次维修流程：免费额度/道具/钻石） */
export const CAP_REPAIR_KEYS = { freeRepair: true, repairItem: true, repairGold: true };

/**
 * 单个维修路由的执行参数：免费额度与当前路由的加速段同拍提交
 * （开修额度=免费额度+加速链同拍开修数）。rows 需先按当前路由过滤，避免多种加速方式被吞并。
 * @param {object[]} rows 当前维修路由的计划渠道行
 * @returns {{speed:string|null, speedMax:number, healMax:number}}
 */
export function prepRepair(rows) {
  var speed = null;
  var speedMax = 0;
  var healMax = 0;
  var arr = Array.isArray(rows) ? rows : [];
  for (var i = 0; i < arr.length; i++) {
    var ch = arr[i];
    if (!ch || ch.status !== 'use') continue;
    if (ch.key === 'freeRepair') {
      healMax = Number(ch.take) || 0;
      continue;
    }
    if (speed === null && (ch.key === 'repairItem' || ch.key === 'repairGold')) {
      speed = ch.key === 'repairItem' ? 'item' : 'gold';
      speedMax = Number(ch.take) || 0;
      healMax += Number(ch.healTake) || 0;
    }
  }
  return { speed: speed, speedMax: speedMax, healMax: healMax };
}

/**
 * 渠道行里第一条不可执行原因（用于报告「跳过」文案）。
 * @param {object[]} rows 渠道行
 * @param {Object<string,boolean>} [keys] 只看指定 key（如维修类）
 * @returns {string}
 */
export function firstChannelReason(rows, keys) {
  var arr = Array.isArray(rows) ? rows : [];
  for (var i = 0; i < arr.length; i++) {
    var ch = arr[i];
    if (!ch || ch.status === 'use' || !ch.reason) continue;
    if (keys && !keys[ch.key]) continue;
    return String(ch.reason);
  }
  return '';
}

/**
 * 维修类渠道行摘要（跳过日志/排查用，不参与展示）。
 * @param {object[]} rows 计划渠道行
 * @returns {string}
 */
export function repairBrief(rows) {
  var arr = Array.isArray(rows) ? rows : [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var ch = arr[i];
    if (!ch || !CAP_REPAIR_KEYS[ch.key]) continue;
    out.push(ch.key + ':' + ch.status + (ch.reason ? '(' + ch.reason + ')' : ''));
  }
  return out.join(',') || 'none';
}

/**
 * 合并一轮执行回执的动作行到通道汇总（报告明细用）。
 * @param {object} target 汇总动作
 * @param {object} ex executePlan 回执
 */
export function addPassActions(target, ex) {
  var lines = (ex && ex.report) || [];
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    if (!ln) continue;
    target.healed += Number(ln.healed) || 0;
    target.repaired += Number(ln.repaired) || 0;
    target.placed += Number(ln.placed) || 0;
    target.trained += Number(ln.trained) || 0;
    target.merged += Number(ln.merged) || 0;
    if (Number(ln.chainStep) > 0) target.chainSteps += 1;
    target.mergePlanned += Number(ln.mergePlanned) || 0;
  }
}

/** 空动作汇总。 */
export function emptyActions() {
  return {
    healed: 0,
    repaired: 0,
    placed: 0,
    trained: 0,
    merged: 0,
    chainSteps: 0,
    mergePlanned: 0,
  };
}

/**
 * 本轮动作行 → 归属展示行的补员数（目标规格兵数近似）。
 * 训练下级行（key=trainLower*）的 trained 是低一级练兵量，最终覆盖看合兵对数（merged），
 * 直接训练行/雷神行看 trained，兵卡行看 placed+merged，治疗看 healed。
 * @param {object} ex executePlan 回执
 * @returns {number}
 */
export function planRunGain(ex) {
  var sum = 0;
  var lines = (ex && ex.report) || [];
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i];
    if (!ln) continue;
    var key = String(ln.key || '');
    var healed = Number(ln.healed) || 0;
    var placed = Number(ln.placed) || 0;
    var merged = Number(ln.merged) || 0;
    if (key.indexOf('trainLower') === 0) sum += merged;
    else sum += healed + placed + merged + (Number(ln.trained) || 0);
  }
  if (!lines.length) {
    sum =
      (Number(ex && ex.healed) || 0) +
      (Number(ex && ex.placed) || 0) +
      (Number(ex && ex.trained) || 0) +
      (Number(ex && ex.merged) || 0);
  }
  return Math.max(0, sum);
}

/** 渠道行里第一条不可执行原因（用于报告「跳过」文案）。 */
function firstReason(rows) {
  return firstChannelReason(rows, null);
}

/**
 * 顺序执行一个通道。
 * @param {object} d
 * @param {function():Promise<object|null>} d.readPlan 读即时计划（返回 plan，失败 null）
 * @param {function(object):object[]} d.rowsOf 从计划取本通道渠道行
 * @param {function(object[]):Promise<object|null>} d.exec 执行本通道可执行行（executePlan 包装）
 * @param {function(object):boolean} [d.progressed] 本轮是否有计数进展
 * @param {function():boolean} d.aborted 是否被用户中断
 * @param {function(object):number} [d.gainOf] 本轮补员数（缺省 planRunGain）
 * @param {function(object):void} [d.onPass] 每轮成功回执（调用方累计报告/消耗）
 * @param {function(object):Promise<void>} [d.afterPass] 每轮成功后的落地等待（合成链）
 * @param {function(object):boolean} [d.gapDone] 计划缺口是否已满足（提前收工）
 * @returns {Promise<{state:'done'|'skip', take:number, reason:string, passes:number, last:object|null}>}
 */
export async function runLane(d) {
  var take = 0;
  var passes = 0;
  var reason = '';
  var anyOk = false;
  var last = null;
  var gainOf = d.gainOf || planRunGain;
  var progressed = d.progressed || defaultProgressed;
  while (true) {
    if (d.aborted()) break;
    var plan = await d.readPlan();
    if (!plan) {
      reason = reason || '数据未就绪';
      break;
    }
    if (d.gapDone && d.gapDone(plan)) break;
    var rows = d.rowsOf(plan) || [];
    var execRows = rows.filter(function (ch) {
      return ch && ch.status === 'use' && ch.exec;
    });
    if (!execRows.length) {
      if (take === 0) reason = firstReason(rows) || '当前不可执行';
      break;
    }
    passes++;
    var ex = await d.exec(execRows);
    if (d.aborted()) break;
    if (!ex || !ex.ok) {
      if (take === 0) reason = (ex && ex.reason) || '业务拒绝';
      break;
    }
    anyOk = true;
    last = ex;
    take += Math.max(0, Number(gainOf(ex)) || 0);
    if (d.onPass) d.onPass(ex);
    if (!progressed(ex)) {
      if (take === 0) reason = '本轮无进展';
      break;
    }
    if (d.afterPass) await d.afterPass(ex);
  }
  return {
    state: anyOk && take > 0 ? 'done' : 'skip',
    take: take,
    reason: take > 0 ? '' : reason,
    passes: passes,
    last: last,
  };
}

function defaultProgressed(ex) {
  return (
    (Number(ex && ex.healed) || 0) +
      (Number(ex && ex.trained) || 0) +
      (Number(ex && ex.placed) || 0) +
      (Number(ex && ex.merged) || 0) >
    0
  );
}
