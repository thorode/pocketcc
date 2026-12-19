/**
 * 渠道：训练 · 道具加速。
 *
 * 免费立即完成段（getFreeArmyBuildAmt）时间 0，计入汇总；付费段取「当前单兵时长下
 * 单一加速道具类型能整批即时覆盖」的最大兵数（溢出最少优先），剩余缺口留给后面的
 * 钻石渠道。覆盖不了全部可下单兵时，多出的部分只做 limited 展示，不参与汇总。
 */
import { campsLeft, channel, emptyCost, trialCamps } from '../shared.js';

export const ROUTE = 'trainItem';
export const KEY = 'trainItem';

/**
 * @param {object} ctx 计划上下文
 * @returns {object[]} 渠道行（可能含 trainFree + trainItem 两行）
 */
export function evaluate(ctx) {
  var out = [];
  var camps = campsLeft(ctx.snap.camps, ctx.spent);
  var budget = ctx.freeLeft == null ? (camps ? camps.freeBuild : null) : ctx.freeLeft;
  var trial = trialCamps(camps, Math.max(0, ctx.need - ctx.covered), ctx.snap.serverTime, budget);
  if (!trial) return [channel(KEY, 'skip', 'blocked', '营地数据未就绪')];

  if (trial.instant && trial.instant.take > 0) {
    var fch = channel('trainFree', 'use', 'exact', '');
    fch.take = trial.instant.take;
    fch.timeSec = 0;
    fch.cost = emptyCost();
    if (trial.instant.coin > 0) fch.cost.res['coin'] = trial.instant.coin;
    if (trial.instant.oil > 0) fch.cost.res['oil'] = trial.instant.oil;
    fch.exec = { train: { mode: 'free', byCamp: trial.instant.byCamp || [] } };
    ctx.covered += fch.take;
    if (budget != null && Number(budget) >= 0)
      ctx.freeLeft = Math.max(0, Number(budget) - fch.take);
    ctx.spent.coin += Number(trial.instant.coin) || 0;
    ctx.spent.oil += Number(trial.instant.oil) || 0;
    out.push(fch);
  }

  var q = trial.item;
  var qTake = q ? q.take : 0;
  var canItem = !!(q && qTake > 0);
  var plain = !q && (trial.plain || trial.gold);
  var plainTake = plain ? plain.take : 0;
  var qReason = canItem
    ? ''
    : plainTake > 0
      ? trial.gold && !trial.plain
        ? '道具不足；剩余 ' + plainTake + ' 兵可由钻石加速渠道承担'
        : '单兵时长或训练加速道具未就绪，无法保证整批即时完成'
      : Math.max(0, ctx.need - ctx.covered) <= 0
        ? '缺口已覆盖'
        : trial.emptyReason || '营地队列/资源不足';
  var tc = channel(
    KEY,
    canItem ? 'use' : plainTake > 0 ? 'limited' : 'skip',
    canItem ? 'exact' : plainTake > 0 ? 'estimated' : 'exact',
    qReason,
  );
  tc.take = canItem ? qTake : plainTake;
  tc.timeSec = 0;
  tc.accelSec = canItem ? q.timeSec : 0;
  tc.cost = emptyCost();
  var shown = q || plain;
  if (shown) {
    if (shown.coin > 0) tc.cost.res['coin'] = shown.coin;
    if (shown.oil > 0) tc.cost.res['oil'] = shown.oil;
  }
  if (canItem) {
    tc.cost.items[q.itemId] = q.itemCount;
    if (q.itemName) tc.cost.itemNames[q.itemId] = String(q.itemName);
    tc.exec = {
      train: { mode: 'item', byCamp: q.byCamp, itemId: q.itemId, itemCount: q.itemCount },
    };
    ctx.covered += qTake;
    ctx.spent.coin += Number(q.coin) || 0;
    ctx.spent.oil += Number(q.oil) || 0;
    ctx.spent.items[q.itemId] = (ctx.spent.items[q.itemId] || 0) + q.itemCount;
  }
  out.push(tc);
  return out;
}
