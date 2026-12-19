/**
 * 渠道：雷神特训（仅雷神规格）。
 *
 * 两条派生行共属「雷神特训」展示组，同拍各自发包：
 *   thorFree —— 4184 开训，服务端自动扣灵巧手臂免费即时次数；只在今日次数已观测时排，
 *               次数未知/已用完不猜（次数不够的余量会转成 ~82 分钟慢队列）。
 *   thorGold —— 4186 钻石即时，价 = Σ ceil(ceil(单兵秒×批兵数/60)×DataConfig 1102)；
 *               队列进行中服务端会拒，执行前以 4187 现查。
 *
 * 两条都按消耗兵（need_army 规格 id）扣 1 个可战实例/兵、按 resources 扣资源；
 * 跨槽目标保护沿用快照 protect()，资源/钻石余额未知一律不排。
 */
import { channel, emptyCost } from '../shared.js';

export const ROUTE = 'thor';
export const KEY = 'thor';

/**
 * 某条候选开训行的钻石即时总价（按客户端批量上限逐批计价，与服务端同式）。
 * @param {number} timeSec 单兵秒
 * @param {number} n 兵数
 * @param {number} batchMax 单批上限
 * @param {number} ratio DataConfig 1102
 * @returns {number}
 */
function goldCostOf(timeSec, n, batchMax, ratio) {
  var left = Math.max(0, Math.floor(Number(n) || 0));
  var per = Math.max(0, Number(timeSec) || 0);
  var cost = 0;
  while (left > 0) {
    var b = Math.min(batchMax, left);
    cost += Math.ceil(Math.ceil((per * b) / 60) * ratio);
    left -= b;
  }
  return cost;
}

/**
 * 资源对某兵数的可负担上限；余额未知按 0（不确定就不排）。
 * @param {object} opt 候选行（res/resBal）
 * @param {number} n 兵数
 * @returns {{cap:number, unknown:boolean, short:boolean}} cap=可负担兵数
 */
function resCapacity(opt, n) {
  var cap = Math.max(0, Math.floor(Number(n) || 0));
  var unknown = false;
  var short = false;
  var list = Array.isArray(opt.res) ? opt.res : [];
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    var amount = Math.max(0, Number(r && r.amount) || 0);
    if (!(amount > 0)) continue;
    var bal = opt.resBal ? opt.resBal[r.type] : null;
    if (bal == null) {
      unknown = true;
      cap = 0;
      continue;
    }
    var can = Math.floor(Math.max(0, Number(bal)) / amount);
    if (can < cap) {
      cap = can;
      short = true;
    }
  }
  return { cap: cap, unknown: unknown, short: short };
}

/** 统一不可排原因（资源类优先，其次消耗兵）。 */
function pickReason(capInfo, opt) {
  if (capInfo.unknown) return '资源余额未就绪';
  if (!(Number(opt && opt.avail) > 0)) return '消耗兵不足';
  if (capInfo.short) return '资源不足';
  return '消耗兵不足';
}

/**
 * @param {object} ctx 计划上下文
 * @returns {object[]} 渠道行
 */
export function evaluate(ctx) {
  if (ctx.tier !== 'thor') {
    return [channel(KEY, 'skip', 'exact', '非雷神规格')];
  }
  var th = ctx.snap && ctx.snap.thor;
  if (!th) {
    return [channel(KEY, 'skip', 'blocked', '雷神特训数据未就绪')];
  }
  var notes = Array.isArray(ctx.notes) ? ctx.notes : null;
  function note(s) {
    if (notes && notes.indexOf(s) < 0) notes.push(s);
  }
  if (Math.max(0, Number(ctx.counters && ctx.counters.producing) || 0) > 0) {
    return [channel(KEY, 'skip', 'blocked', '雷神特训队列进行中（需先加速完成）')];
  }
  var options = Array.isArray(th.options) ? th.options : [];
  if (!options.length) {
    return [channel(KEY, 'skip', 'blocked', '无可开训雷神特训行（科技/等级不匹配）')];
  }

  var need = Math.max(0, Number(ctx.need) || 0) - Math.max(0, Number(ctx.covered) || 0);
  var freeKnown = th.freeLeft != null;
  var freeBudget = freeKnown ? Math.max(0, Math.floor(Number(th.freeLeft) || 0)) : 0;
  var gold = th.gold == null ? null : Math.max(0, Math.floor(Number(th.gold) || 0));
  var batchMax = Math.max(1, Math.floor(Number(th.batchMax) || 1));
  var ratio = Math.max(0.0001, Number(th.diamondRatio) || 1);

  // 选「可排兵数最多」的一行；同量取开训等级低者（科技要求最低），再取行 id 小者
  var best = null;
  for (var i = 0; i < options.length; i++) {
    var opt = options[i];
    if (!opt) continue;
    var resInfo = resCapacity(opt, need);
    var cap = Math.min(need, Math.max(0, Math.floor(Number(opt.avail) || 0)), resInfo.cap);
    var takeFree = Math.min(cap, freeBudget);
    var paidCap = cap - takeFree;
    var takeGold = 0;
    if (paidCap > 0 && gold != null) {
      var lo = 0;
      var hi = paidCap;
      while (lo < hi) {
        var mid = Math.ceil((lo + hi) / 2);
        if (goldCostOf(opt.timeSec, mid, batchMax, ratio) <= gold) lo = mid;
        else hi = mid - 1;
      }
      takeGold = lo;
    }
    var total = takeFree + takeGold;
    var better =
      !best ||
      total > best.total ||
      (total === best.total &&
        (Number(opt.rowLevel) < Number(best.opt.rowLevel) ||
          (Number(opt.rowLevel) === Number(best.opt.rowLevel) &&
            Number(opt.rowId) < Number(best.opt.rowId))));
    if (better) {
      best = {
        opt: opt,
        cap: cap,
        total: total,
        takeFree: takeFree,
        takeGold: takeGold,
        resInfo: resInfo,
      };
    }
  }

  var pick = best;
  var o = pick.opt;
  var capWhy = pick.cap > 0 ? '' : pickReason(pick.resInfo, o);
  var rows = [];

  // 免费即时（4184）
  var fch = channel(
    'thorFree',
    pick.takeFree > 0 ? 'use' : 'skip',
    'exact',
    pick.takeFree > 0
      ? ''
      : !freeKnown
        ? '今日英雄即时次数未观测（仅走钻石即时）'
        : freeBudget <= 0
          ? '今日英雄即时次数已用完'
          : capWhy || '缺额不足',
  );
  fch.take = pick.takeFree;
  fch.cost = emptyCost();
  if (pick.takeFree > 0) {
    for (var rf = 0; rf < (o.res || []).length; rf++) {
      fch.cost.res[o.res[rf].type] = o.res[rf].amount * pick.takeFree;
    }
    fch.exec = {
      thor: {
        mode: 'free',
        rowId: o.rowId,
        outArmyId: o.outArmyId,
        materialId: o.materialId,
        num: pick.takeFree,
        timeSec: o.timeSec,
        batchMax: batchMax,
        res: o.res,
        ratio: ratio,
      },
    };
    ctx.covered += pick.takeFree;
  }
  rows.push(fch);

  // 钻石即时（4186）
  var paidRemain = pick.cap - pick.takeFree;
  var goldCost = pick.takeGold > 0 ? goldCostOf(o.timeSec, pick.takeGold, batchMax, ratio) : 0;
  var gWhy = '';
  if (!(pick.takeGold > 0)) {
    if (gold == null) gWhy = '钻石余额未就绪';
    else if (!(pick.cap > 0)) gWhy = capWhy;
    else if (!(paidRemain > 0)) gWhy = pick.takeFree > 0 ? '缺口已由英雄即时覆盖' : capWhy;
    else if (goldCostOf(o.timeSec, 1, batchMax, ratio) > gold) gWhy = '钻石不足';
    else gWhy = '缺额不足';
  }
  var gch = channel('thorGold', pick.takeGold > 0 ? 'use' : 'skip', 'exact', gWhy);
  gch.take = pick.takeGold;
  gch.cost = emptyCost();
  if (pick.takeGold > 0) {
    for (var rg = 0; rg < (o.res || []).length; rg++) {
      gch.cost.res[o.res[rg].type] = o.res[rg].amount * pick.takeGold;
    }
    gch.cost.gold = goldCost;
    gch.cost.goldEst = 0;
    gch.exec = {
      thor: {
        mode: 'gold',
        rowId: o.rowId,
        outArmyId: o.outArmyId,
        materialId: o.materialId,
        num: pick.takeGold,
        timeSec: o.timeSec,
        batchMax: batchMax,
        goldCost: goldCost,
        res: o.res,
        ratio: ratio,
      },
    };
    ctx.covered += pick.takeGold;
    if (ctx.spent) ctx.spent.gold += goldCost;
  }
  rows.push(gch);

  if (!freeKnown) {
    note(
      '今日英雄即时次数未观测（跨日/未开训按未知处理）：本轮只排钻石即时，避免次数不足转入慢队列',
    );
  }
  if (pick.resInfo.unknown) {
    note('雷神特训消耗资源余额未就绪：本轮不排');
  }
  if (pick.takeGold > 0) {
    note('钻石即时按 ceil(ceil(单兵秒×兵数/60)×倍率) 逐批计价，实扣以服务端回执为准');
  }
  if (pick.takeFree > 0) {
    note('英雄即时由服务端自动扣免费次数，开训后计数推送会刷新剩余次数');
  }
  return rows;
}
