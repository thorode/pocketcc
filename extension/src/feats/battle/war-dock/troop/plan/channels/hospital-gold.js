/**
 * 渠道：修复 · 开修+钻石加速（与道具渠道共用同一队列池，按全局配置顺序依次试算）。
 *
 * 队列取法：先在修队列（剩余秒精确值，短→长），再待修队列按四级预估整队时长（短→长）。
 * 待修段选中即表示「同拍开修 + 钻石加速」，只用余额能整批覆盖的队列——余额不够就停，
 * 绝不开出慢队列；待修时长未知的队列不参与。
 */
import { channel, emptyCost, healMaterialCost, takeByGold } from '../shared.js';

export const ROUTE = 'hospitalCoin';
export const KEY = 'repairGold';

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
  var tg = takeByGold(ctx.pool, maxK, snap.gold, snap.hospitalPrice, !!snap.avaVenue, waitCap);
  if (tg === 'price') {
    return [channel(KEY, 'skip', 'blocked', '医院金币价目未就绪')];
  }
  if (tg === 'gold') {
    return [channel(KEY, 'skip', 'blocked', '金币余额未就绪')];
  }
  if (!tg) {
    return [channel(KEY, 'skip', 'exact', '金币不足或无可即时完成队列')];
  }
  // 含待修段时整批秒数含四级预估（上界口径），总价标预估
  var gc = channel(KEY, 'use', tg.healTake > 0 ? 'estimated' : 'exact', '');
  gc.take = tg.take;
  gc.healTake = tg.healTake;
  gc.timeSec = tg.q;
  gc.accelSec = tg.q;
  gc.cost = emptyCost();
  gc.cost.gold = tg.cost;
  // 同拍开修的待修队列材料（雷神等吃材料的规格；普通兵无材料）：按逐台 repair_cost 折算
  var hm = healMaterialCost(snap.hospital, tg.healTake);
  var hkeys = Object.keys(hm);
  for (var h = 0; h < hkeys.length; h++) {
    gc.cost.res[hkeys[h]] = (Number(gc.cost.res[hkeys[h]]) || 0) + hm[hkeys[h]];
  }
  ctx.takenRepair += tg.take;
  ctx.takenHeal += tg.healTake;
  ctx.covered += tg.take;
  return [gc];
}
