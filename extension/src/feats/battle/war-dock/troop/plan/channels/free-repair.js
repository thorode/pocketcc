/**
 * 渠道：修复 · 免费额度。
 *
 * 只吃免费额度（State0 待修、普通兵按英雄每日额度；雷神族额度=0 不可免费修）。
 * 免费段是「即时完成」，不依赖待修时长；超出免费额度的待修队列不在本链开修——
 * 开修+加速由后续「道具/钻石加速链」同拍完成，避免留下开修后没人加速的慢队列。
 * 免费额度未知（1785 未读回）不按 0 装懂，整条渠道 blocked，等下一拍。
 */
import { freeLeftFor } from '../../../../../../core/repair-math.js';
import { channel, emptyCost } from '../shared.js';

export const ROUTE = 'freeRepair';
export const KEY = 'freeRepair';

/**
 * @param {object} ctx 计划上下文（plan/index.js 持有）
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
  var remain = Math.max(0, ctx.need - ctx.covered);
  if (remain <= 0) {
    return [channel(KEY, 'skip', 'exact', '缺口已被前序渠道覆盖')];
  }
  if (!ctx.quota) {
    return [channel(KEY, 'skip', 'blocked', '免费额度未就绪')];
  }
  var free = Math.max(0, Math.floor(freeLeftFor(ctx.quota, ctx.tier, ctx.arm)));
  // 开修上限 = 缺口内、尚未被前序渠道计账的待修队列
  var leftNeed = Math.max(0, ctx.need - ctx.covered);
  var waitCap = Math.max(0, Math.min(ctx.repairWaitCap, leftNeed) - ctx.takenHeal);
  if (waitCap <= 0) {
    return [channel(KEY, 'skip', 'exact', '无待修队列')];
  }
  var take = Math.min(remain, waitCap, free);
  var fc = channel(KEY, take > 0 ? 'use' : 'skip', 'exact', '');
  fc.take = take;
  fc.cost = emptyCost();
  if (take > 0) {
    fc.exec = { repair: { free: take, material: 0 } };
    ctx.takenRepair += take;
    ctx.takenHeal += take;
    ctx.covered += take;
    // 免费链开修的是引擎按预估升序取的队首（见 venues/*.js 的 waitEstKey），从池里同步扣掉
    if (Array.isArray(ctx.pool.waitList)) ctx.pool.waitList.splice(0, take);
  } else {
    fc.reason = free <= 0 ? '本规格无免费维修额度' : '免费额度已用尽';
  }
  return [fc];
}
