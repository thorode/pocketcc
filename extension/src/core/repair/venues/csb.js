/**
 * 战场抢修车间（跨服天梯赛医院）场地适配器：1427 批量修理 + 1428/815 加速。
 *
 * 该场地只收雷神，修理范围 = 面板 repairCsb（类型码 2/4/6）；
 * 赛事窗口由 index.js 的 csbGate 判定（FunctionOn + HospitalEndTime），关闭时不发 1426、本场地整轮静默。
 * 队列粒度 = 单条伤兵（1426 id），加速协议为全量（无法逐队列区分兵种）。
 * 关闸前（deadline 进入阈值）由 index.js 把本场地排到决策顺序最前，先加速再修其它场地。
 */
import { CMD_ARMY_CROSS_HEAL, CMD_ITEM_USE, CMD_SPEEDUP_CROSS_GOLD } from '../constants.js';
import { hospitalGoldCost } from '../../repair-math.js';
import { waitEstKey } from '../model/entries.js';
import { KIND } from '../model/kinds.js';
import { repairIncludes, cellMode, CSB_CODES } from '../model/schema.js';
import { goldShortReason, itemSpeedParam, takeItem } from './shared.js';

/**
 * 战场抢修车间一轮决策（修理 + 加速，累加进调用方容器）。
 * @param {object} snap 快照（csbWait / csbRepair / csbSkipped）
 * @param {object} cfg 归一后的模块配置
 * @param {object} budget 共享预算
 * @param {Array} actions 累加容器
 * @param {Array} reasons 累加容器
 * @param {{armyId:number, speed:string|null}} [intent] 战备坞按军种执行意图（绕过维修矩阵，只碰该 armyId 的队列）
 */
export function planCsb(snap, cfg, budget, actions, reasons, intent) {
  if (snap.csbSkipped) {
    // 门控关闭/不可判定跳过 1426：与「读了但无待修」区分开，供静默期归因
    reasons.push('csb: gate closed (1426 skipped)');
    return;
  }
  planCsbHeal(snap, cfg, actions, reasons, intent);
  planCsbSpeed(snap, cfg, budget, actions, reasons, intent);
}

/** 修理：选中类型的 state0 队列合并一笔 1427（去重令牌 id#army#et）。 */
function planCsbHeal(snap, cfg, actions, reasons, intent) {
  const wait = snap.csbWait || [];
  if (!wait.length) {
    reasons.push('csb: no wait');
    return;
  }
  let picked = intent
    ? wait.filter((e) => Number(e.armyId) === intent.armyId)
    : wait.filter((e) => repairIncludes(cfg, 'csb', e.arm, e.tier));
  if (intent && picked.length) {
    // 与计划同一取法：短预估优先开修，落单的慢队列不开（开修后跟不上加速=慢队列）
    picked = picked.slice().sort((a, b) => waitEstKey(a) - waitEstKey(b));
    picked = picked.slice(0, intent.healLeft);
    intent.healLeft = Math.max(0, intent.healLeft - picked.length);
    if (!picked.length) {
      reasons.push('csb: heal budget exhausted for army ' + intent.armyId);
      return;
    }
  }
  if (!picked.length) {
    reasons.push(
      intent ? 'csb: no wait for army ' + intent.armyId : 'csb: wait exists but no selected class',
    );
    return;
  }
  const ids = picked.map((e) => e.id);
  actions.push({
    kind: KIND.HEAL_CSB,
    cmd: CMD_ARMY_CROSS_HEAL,
    body: { ids },
    fp: KIND.HEAL_CSB,
    ids,
    dedup: picked.map((e) => e.key),
    // 1427 应答不带队列回灌：真正发出后由引擎重读 1426 才能看见新开修队列；
    // 读失败时用这里的预估秒合成在修条目兜底（否则同拍加速段对该队列视而不见）。
    opened: picked.map((e) => ({
      id: e.id,
      armyId: Number(e.armyId) || 0,
      arm: e.arm,
      tier: e.tier,
      estSec: Number(e.estSec) || 0,
    })),
    label: 'csb heal ' + ids.length + '/' + wait.length,
  });
}

/**
 * 战备坞按军种加速：只处理该 armyId 的在修队列，剩余秒短→长取前 speedMax 条。
 * 场地里其它军种没有活队列、且本次要加速的就是整场 → 815 跨服全量一条（param="1|0"）；
 * 否则道具逐队列（param="1|"+queueId）点名。钻石 1428 全量不可拆子集，
 * 场地里还有其它军种在修队列、或需要裁剪时整条跳过，绝不连带/超支。
 */
function planCsbSpeedScoped(all, snap, budget, actions, reasons, intent) {
  if (intent.speed !== 'gold' && intent.speed !== 'item') {
    reasons.push('csb: speed not requested for army ' + intent.armyId);
    return;
  }
  const target = all.filter((e) => Number(e.armyId) === intent.armyId && e.left > 0);
  if (!target.length) {
    reasons.push('csb: no repairing queue for army ' + intent.armyId);
    return;
  }
  const max = Number(intent.speedMax) || 0;
  let scoped = target.slice().sort((a, b) => a.left - b.left);
  if (max > 0 && scoped.length > max) scoped = scoped.slice(0, max);
  const other = all.some((e) => e.left > 0 && Number(e.armyId) !== intent.armyId);
  const whole = !other && scoped.length === target.length;
  if (intent.speed === 'item') {
    if (whole) {
      planCsbWholeItem(
        all.filter((e) => Number(e.armyId) === intent.armyId),
        budget,
        actions,
        reasons,
      );
      return;
    }
    for (const e of scoped) {
      const t = takeItem(budget.h, e.left);
      if (t.err) {
        reasons.push(t.err);
        return;
      }
      actions.push({
        kind: KIND.SPEED_ITEM_CSB,
        cmd: CMD_ITEM_USE,
        body: { itemid: t.si.itemId, amount: t.num, param: itemSpeedParam(true, e.id) },
        fp: KIND.SPEED_ITEM_CSB,
        dedup: [e.id],
        label:
          'item speed csb queue ' +
          e.id +
          ' #' +
          t.si.itemId +
          ' x' +
          t.num +
          ' (leftSec ' +
          e.left +
          ')',
      });
    }
    return;
  }
  if (other) {
    reasons.push('csb: venue speed is whole-batch and would touch other armies; skipped');
    return;
  }
  if (scoped.length < target.length) {
    reasons.push('csb: gold speed is whole-batch and cannot be partial; skipped');
    return;
  }
  const rest = all.filter((e) => Number(e.armyId) === intent.armyId);
  const leftTotal = sumLeftOf(rest);
  if (!(leftTotal > 0)) {
    reasons.push('csb: nothing under repair');
    return;
  }
  const cc = hospitalGoldCost(leftTotal, snap.hospitalPrice, false);
  if (!cc) {
    reasons.push('csb: gold estimate unavailable (hospital price unset)');
  } else if (budget.gold < cc) {
    reasons.push(goldShortReason(budget.gold, cc, 'csb'));
  } else {
    budget.gold -= cc;
    const ids = rest.map((e) => e.id);
    actions.push({
      kind: KIND.SPEED_GOLD_CSB,
      cmd: CMD_SPEEDUP_CROSS_GOLD,
      body: {},
      fp: KIND.SPEED_GOLD_CSB,
      all: true,
      pendingTokens: ids,
      coverIds: rest.filter((e) => e.left > 0).map((e) => e.id),
      goldCost: cc,
      label: 'gold speed csb (leftSec ' + leftTotal + ')',
    });
  }
}

/** @param {Array<{left:number}>} entries @returns {number} 正剩余秒和 */
function sumLeftOf(entries) {
  let total = 0;
  for (const e of entries) if (e.left > 0) total += e.left;
  return total;
}

/** 815 跨服全量一条（param="1|0"）：entries 为整场队列（含剩余 0 的过期槽，与权威读同集）；
 *  coverIds 只取活跃（left>0）id，供战备坞计「本轮修复台数」。 */
function planCsbWholeItem(entries, budget, actions, reasons) {
  const leftTotal = sumLeftOf(entries);
  const t = takeItem(budget.h, leftTotal);
  if (t.err) {
    reasons.push(t.err);
    return;
  }
  actions.push({
    kind: KIND.SPEED_ITEM_CSB,
    cmd: CMD_ITEM_USE,
    body: { itemid: t.si.itemId, amount: t.num, param: itemSpeedParam(true, null, -1) },
    fp: KIND.SPEED_ITEM_CSB,
    all: true,
    pendingTokens: entries.map((e) => e.id),
    coverIds: entries.filter((e) => e.left > 0).map((e) => e.id),
    label:
      'item speed csb #' +
      t.si.itemId +
      ' x' +
      t.num +
      ' (held ' +
      t.si.amount +
      '; leftSec ' +
      leftTotal +
      ')',
  });
}

/** 加速：全部 state1 队列一笔（1428 全量 / 815 跨服 param="1|0"）。 */
function planCsbSpeed(snap, cfg, budget, actions, reasons, intent) {
  const all = snap.csbRepair || [];
  if (!all.length) {
    reasons.push('csb: nothing under repair');
    return;
  }
  let leftTotal = 0;
  for (const e of all) if (e.left > 0) leftTotal += e.left;
  if (!(leftTotal > 0)) {
    reasons.push('csb: nothing under repair');
    return;
  }
  if (intent) {
    planCsbSpeedScoped(all, snap, budget, actions, reasons, intent);
    return;
  }
  // CSB 加速协议为全量（1428/815），取各格最高速度模式
  let maxMode = 0;
  for (const code of CSB_CODES) {
    const m = cellMode(cfg, 'csb', code);
    if (m > maxMode) maxMode = m;
  }
  const mode = maxMode === 3 ? 'gold' : maxMode === 2 ? 'item' : 'none';
  if (mode === 'none') {
    reasons.push('csb: speed none');
    return;
  }
  const ids = all.map((e) => e.id);
  if (mode === 'gold') {
    const cc = hospitalGoldCost(leftTotal, snap.hospitalPrice, false);
    if (!cc) {
      reasons.push('csb: gold estimate unavailable (hospital price unset)');
    } else if (budget.gold < cc) {
      reasons.push(goldShortReason(budget.gold, cc, 'csb'));
    } else {
      budget.gold -= cc;
      actions.push({
        kind: KIND.SPEED_GOLD_CSB,
        cmd: CMD_SPEEDUP_CROSS_GOLD,
        body: {},
        fp: KIND.SPEED_GOLD_CSB,
        all: true,
        pendingTokens: ids,
        coverIds: all.filter((e) => e.left > 0).map((e) => e.id),
        goldCost: cc,
        label: 'gold speed csb (leftSec ' + leftTotal + ')',
      });
    }
    return;
  }
  planCsbWholeItem(all, budget, actions, reasons);
}
