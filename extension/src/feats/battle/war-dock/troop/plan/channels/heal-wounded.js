/**
 * 渠道：重伤一键治疗 → 降级合兵（244 AUTO_DOWN_ALL_ARMY，按军种全量）。
 *
 * 244 没有 ids/数量：服务端把该军种全部 State=1 重伤各降 1 级（源码 HospitalComponentNew）。
 * 对补员的意义：目标规格重伤降级后成为低一级可合实例，两两合回目标规格。
 * 计划按 floor(可治数/2) 对计覆盖；落地的 205 由后续接力轮完成（治疗推送到达后重装计划）。
 * 治疗作用面覆盖本军种全部规格（含无收益规格），面板 note 明示，不把其它规格的伤兵算作覆盖。
 */
import { channel, emptyCost } from '../shared.js';

export const ROUTE = 'healWounded';
export const KEY = 'healWounded';

/**
 * @param {object} ctx 计划上下文
 * @returns {object[]} 渠道行
 */
export function evaluate(ctx) {
  var heal = ctx.snap.heal;
  if (!heal) return [channel(KEY, 'skip', 'blocked', '治疗能力未就绪')];
  if (!(Number(heal.armyType) > 0)) return [channel(KEY, 'skip', 'blocked', '军种未就绪')];
  if (!heal.ready) return [channel(KEY, 'skip', 'blocked', heal.reason || '一键治疗未开放')];
  if (ctx.tier === 'thor' || !heal.mergeable) {
    return [channel(KEY, 'skip', 'exact', '降级后无法合回目标规格')];
  }
  if (ctx.snap.routesOff && ctx.snap.routesOff.merge) {
    return [channel(KEY, 'skip', 'exact', '合兵渠道已关闭')];
  }
  var hurt = Math.max(0, Number(ctx.counters.hurt) || 0);
  var remain = Math.max(0, ctx.need - ctx.covered);
  // 一对降级兵合成 1 个目标；只按缺口取需要的重伤数，余下的重伤留给后续点击
  var healed = Math.min(remain * 2, hurt);
  var pairs = Math.floor(healed / 2);
  var hc = channel(KEY, pairs > 0 ? 'use' : 'skip', 'exact', '');
  hc.take = pairs;
  hc.cost = emptyCost();
  if (pairs > 0) {
    hc.exec = {
      heal: { armyType: Number(heal.armyType) || 0, ref: Number(ctx.slot && ctx.slot.ref) || 0 },
    };
    ctx.covered += pairs;
  } else {
    hc.reason = remain > 0 ? '目标规格重伤不足 2' : '缺口已被前序渠道覆盖';
  }
  return [hc];
}
