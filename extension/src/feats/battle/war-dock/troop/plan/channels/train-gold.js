/**
 * 渠道：训练 · 钻石加速。
 *
 * 钻石价按源码 GameTimeTools.getCDGold 对队列逐兵求和（DATACONFIG 5030，单兵封顶 1000）。
 * 道具渠道先取走它能整批覆盖的最大兵数，这里在剩余缺口/剩余资源上再取钻石能覆盖的最大兵数，
 * 剩余仍覆盖不了的部分只做 limited 展示。
 */
import { campsLeft, channel, emptyCost, trialCamps } from '../shared.js';

export const ROUTE = 'trainCoin';
export const KEY = 'trainGold';

/**
 * @param {object} ctx 计划上下文
 * @returns {object[]} 渠道行
 */
export function evaluate(ctx) {
  // 免费立即完成由 trainItem 渠道统一处理；这里传 0 只算付费队列，避免同一额度被重复计入
  var camps = campsLeft(ctx.snap.camps, ctx.spent);
  var trial = trialCamps(camps, Math.max(0, ctx.need - ctx.covered), ctx.snap.serverTime, 0);
  if (!trial) return [channel(KEY, 'skip', 'blocked', '营地数据未就绪')];

  var q = trial.gold;
  var qTake = q ? q.take : 0;
  var canGold = !!(q && qTake > 0);
  var plain = !q ? trial.item || trial.plain : null;
  var plainTake = plain ? plain.take : 0;
  var qReason = canGold
    ? ''
    : plainTake > 0
      ? '道具加速已可覆盖剩余缺口，无需钻石'
      : Math.max(0, ctx.need - ctx.covered) <= 0
        ? '缺口已覆盖'
        : trial.emptyReason || '营地队列/资源不足';
  var tc = channel(
    KEY,
    canGold ? 'use' : plainTake > 0 ? 'limited' : 'skip',
    canGold ? 'exact' : plainTake > 0 ? 'blocked' : 'exact',
    qReason,
  );
  tc.take = canGold ? qTake : plainTake;
  tc.timeSec = 0;
  tc.accelSec = canGold ? q.timeSec : 0;
  tc.cost = emptyCost();
  var shown = q || plain;
  if (shown) {
    if (shown.coin > 0) tc.cost.res['coin'] = shown.coin;
    if (shown.oil > 0) tc.cost.res['oil'] = shown.oil;
  }
  if (canGold) {
    tc.cost.gold = q.goldCost;
    tc.exec = { train: { mode: 'gold', byCamp: q.byCamp, goldCost: q.goldCost } };
    ctx.covered += qTake;
    ctx.spent.coin += Number(q.coin) || 0;
    ctx.spent.oil += Number(q.oil) || 0;
    ctx.spent.gold += Number(q.goldCost) || 0;
  }
  return [tc];
}
