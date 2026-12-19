/**
 * 渠道：修复 · 开修+道具加速（与金币渠道共用同一队列池，按全局配置顺序依次试算）。
 *
 * 队列取法：先在修队列（剩余秒精确值，短→长），再待修队列按四级预估整队时长（短→长）。
 * 待修段选中即表示「同拍开修 + 加速」，只用能整批覆盖的队列——道具不够就停，绝不开出慢队列。
 * 待修时长未知（四级都估不出）的队列不参与，等下一拍有证据再说。
 */
import { channel, emptyCost, healMaterialCost, takeByItem } from '../shared.js';

export const ROUTE = 'hospitalItem';
export const KEY = 'repairItem';

/**
 * @param {object} ctx 计划上下文
 * @returns {object[]} 渠道行
 */
export function evaluate(ctx) {
  var snap = ctx.snap;
  if (snap.capability === false) {
    return [channel(KEY, 'skip', 'blocked', '维修能力未就绪')];
  }
  if (!snap.ready.repairQueues) {
    return [channel(KEY, 'skip', 'blocked', '修复队列未就绪')];
  }
  var leftNeed = Math.max(0, ctx.need - ctx.covered);
  var maxK = Math.max(0, Math.min(ctx.repairCap, leftNeed) - ctx.takenRepair);
  if (maxK <= 0) {
    return [channel(KEY, 'skip', 'exact', '伤兵不足')];
  }
  var waitCap = Math.max(0, Math.min(ctx.repairWaitCap, leftNeed) - ctx.takenHeal);
  var hasRepair = ctx.pool.leftList.length > 0;
  var hasWait = waitCap > 0 && ctx.pool.waitList.length > 0;
  if (!hasRepair && !hasWait) {
    var waiting = ctx.pool.waitUnknown > 0 || waitCap > 0;
    return [
      channel(
        KEY,
        waiting ? 'limited' : 'skip',
        waiting ? 'estimated' : 'exact',
        waiting ? '待修队列时长未就绪' : '无可加速的在修队列',
      ),
    ];
  }
  if (!snap.itemPool) {
    return [channel(KEY, 'skip', 'blocked', '道具未就绪')];
  }
  var ti = takeByItem(ctx.pool, maxK, snap.itemPool, waitCap);
  if (!ti) {
    return [channel(KEY, 'skip', 'exact', '道具不足或无可即时完成队列')];
  }
  // 待修段是预估时长（上界口径）：计入成本但标预估；纯在修段是精确剩余秒
  var est = ti.healTake > 0;
  var ic = channel(KEY, 'use', est ? 'estimated' : 'exact', '');
  ic.take = ti.take;
  ic.healTake = ti.healTake;
  ic.timeSec = ti.q;
  ic.accelSec = ti.num * Number(ti.secPerUse || snap.itemPool.secPerUse);
  ic.cost = emptyCost();
  if (ti.itemId > 0) {
    ic.cost.items[ti.itemId] = ti.num;
    if (ti.name) ic.cost.itemNames[ti.itemId] = ti.name;
  }
  // 同拍开修的待修队列材料（雷神等吃材料的规格；普通兵无材料）：按逐台 repair_cost 折算
  var hm = healMaterialCost(snap.hospital, ti.healTake);
  var hkeys = Object.keys(hm);
  for (var h = 0; h < hkeys.length; h++) {
    ic.cost.res[hkeys[h]] = (Number(ic.cost.res[hkeys[h]]) || 0) + hm[hkeys[h]];
  }
  ctx.takenRepair += ti.take;
  ctx.takenHeal += ti.healTake;
  ctx.covered += ti.take;
  return [ic];
}
