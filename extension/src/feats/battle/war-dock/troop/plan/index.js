/**
 * 战备坞补员试算（纯函数，docs/feat-war-dock-p4.md §2–§6）。
 *
 * 输入是「槽位 + 只读快照 + 渠道顺序」，输出可展示的计划对象；不读游戏全局、不发包、
 * 不落盘、不维护在途状态。各渠道实现拆在 channels/ 下，本文件只保留编排与共享账本：
 * 剩余缺口、已覆盖数、医院在修队列池，避免渠道之间重复计账。
 *
 * 渠道状态：
 *   use     —— 纳入计划（数量计入 covered）
 *   skip    —— 不适用/被关闭/无资源
 *   limited —— 可展示但证据/数据不足，不执行、不参与汇总
 *   blocked —— 缺关键证据，不参与汇总
 *
 * 顺序执行：计划只负责回答「当前启用了哪些补员通道」（routes），以及各通道在共享资源下的
 * 可行性试算；不再做「本轮谁独占、其余让位」的路径预测。真正执行由 exec 侧逐通道重装快照、
 * 一个通道跑到业务边界再换下一个通道，某通道被业务拒绝不影响后续通道。
 * 未知不装懂：任何输入未就绪都给出原因码并把渠道放进「未采用」，绝不把未知当 0。
 */
import { addCost, channel, emptyCost, groupChannels, ROUTE_GROUP, ROUTE_LABEL } from './shared.js';
import * as freeRepair from './channels/free-repair.js';
import * as healWounded from './channels/heal-wounded.js';
import * as hospitalItem from './channels/hospital-item.js';
import * as hospitalGold from './channels/hospital-gold.js';
import * as armyCard from './channels/army-card.js';
import * as trainItem from './channels/train-item.js';
import * as trainGold from './channels/train-gold.js';
import * as merge from './channels/merge.js';
import * as lowerTrain from './channels/lower-train.js';
import * as thor from './channels/thor.js';

/** @type {Object<string,string>} 全局渠道顺序 key → 计划渠道 key */
const ROUTE_CHANNEL = {
  freeRepair: 'freeRepair',
  healWounded: 'healWounded',
  hospitalItem: 'repairItem',
  hospitalCoin: 'repairGold',
  armyCard: 'armyBox',
  trainItem: 'trainItem',
  trainCoin: 'trainGold',
  merge: 'merge',
  thor: 'thor',
};

/** @type {Object<string,{evaluate:function}>} 路由 → 渠道模块 */
const MODULES = {
  freeRepair: freeRepair,
  healWounded: healWounded,
  hospitalItem: hospitalItem,
  hospitalCoin: hospitalGold,
  armyCard: armyCard,
  trainItem: trainItem,
  trainCoin: trainGold,
  merge: merge,
  thor: thor,
};

/** @type {string} 主城选点源缺失时的计划提示（训练单没有落兵点，执行必拒） */
export const NO_HOME_NOTE = '主城占位数据未就绪：训练渠道暂不参与（登录数据到位后自动恢复）';

/** @type {string[]} 默认渠道顺序（面板 unitRoutes 缺失时兜底；顺序以玩家设置为准） */
const DEFAULT_ORDER = [
  'freeRepair',
  'healWounded',
  'hospitalItem',
  'hospitalCoin',
  'armyCard',
  'trainItem',
  'trainCoin',
  'merge',
  'thor',
];

/**
 * P5a 执行对账判据：本规格计数是否已发生「修复落地」——可战上升，或伤兵+医院合计下降。
 * 只认计数变化，不认发包回执；训练/合兵/雷神不走此判据。
 * @param {{combat:number,hurt:number,hospital:number}} before 执行前基线
 * @param {{combat:number,hurt:number,hospital:number}} after 当前计数
 * @returns {boolean}
 */
export function repairLanded(before, after) {
  if (!before || !after) return false;
  var bCombat = Math.max(0, Number(before.combat) || 0);
  var bHurt = Math.max(0, Number(before.hurt) || 0) + Math.max(0, Number(before.hospital) || 0);
  var aCombat = Math.max(0, Number(after.combat) || 0);
  var aHurt = Math.max(0, Number(after.hurt) || 0) + Math.max(0, Number(after.hospital) || 0);
  return aCombat > bCombat || aHurt < bHurt;
}

/**
 * 接力续跑判据：以实际缺口 counters.need 为准。
 * summary.stillGap 是计划投影——等于 0 只说明「新计划能覆盖剩余缺口」，不代表已经执行；
 * 用它判断会在最后一轮提前收工，把该轮可执行的动作（如剩余兵卡/下级训练）漏掉。
 * @param {object} plan buildPlan 产物
 * @returns {boolean} true=仍有未满足缺口
 */
export function planHasGap(plan) {
  return !!(plan && plan.counters && Number(plan.counters.need) > 0);
}

/**
 * 生成补员试算计划（纯函数）。
 * @param {{id:string, ref:number, target:number, enabled?:boolean}} slot 兵种槽配置
 * @param {object} snap 只读快照（字段见 gatherPlanSnapshot）
 * @returns {object} 计划对象（docs §6）
 */
export function buildPlan(slot, snap) {
  var target = Math.max(0, Number(slot && slot.target) || 0);
  var counters = (snap && snap.counters) || {};
  var combat = Math.max(0, Number(counters.combat) || 0);
  var hurt = Math.max(0, Number(counters.hurt) || 0);
  var hospital = Math.max(0, Number(counters.hospital) || 0);
  var producing = Math.max(0, Number(counters.producing) || 0);
  var boxed = Math.max(0, Number(counters.boxed) || 0);
  var gap = Math.max(0, target - combat);
  var need = Math.max(0, gap - producing);
  var base = {
    slotId: (slot && slot.id) || '',
    kind: 'troop',
    ref: Number(slot && slot.ref) || 0,
    name: (snap && snap.name) || '兵种',
    iconPath: (snap && snap.iconPath) || '',
    target: target,
    counters: {
      combat: combat,
      hurt: hurt,
      hospital: hospital,
      producing: producing,
      boxed: boxed,
      gap: gap,
      need: need,
    },
    readiness: Object.assign(
      {
        acl: true,
        quota: false,
        repairQueues: false,
        items: false,
        gold: false,
        camps: false,
        thor: false,
        merge: false,
        serverTime: false,
      },
      (snap && snap.ready) || {},
    ),
    channels: [],
    summary: {
      covered: 0,
      stillGap: need,
      cost: emptyCost(),
      timeSec: 0,
      confidence: 'exact',
    },
    notes: [],
  };

  if (need <= 0) {
    base.summary.stillGap = 0;
    base.summary.confidence = 'exact';
    base.groups = { used: [], missed: [], deferred: [] };
    base.routes = [];
    return base;
  }

  var gate = snap.sceneGate;
  if (gate && gate.note) base.notes.push(gate.note);
  var sceneOff = gate && gate.sceneOff ? gate.sceneOff : null;
  // 落兵点来源缺失时训练渠道整条不试算；这是场景闸之外的第二道（场景归类漂移也拦得住）
  var noHomeSpot = !!(snap.ready && snap.ready.homeSpot === false);
  if (noHomeSpot) base.notes.push(NO_HOME_NOTE);
  var order = Array.isArray(snap.routes) && snap.routes.length ? snap.routes : DEFAULT_ORDER;
  var off = snap.routesOff || {};
  var heal = snap.heal;
  if (
    heal &&
    heal.ready &&
    heal.armWounded > 0 &&
    !off.healWounded &&
    !(sceneOff && sceneOff.healWounded)
  ) {
    var extra = Math.max(0, heal.armWounded - hurt);
    base.notes.push(
      '重伤治疗按军种全量生效：本军种 ' +
        heal.armWounded +
        ' 个重伤各降 1 级' +
        (extra > 0 ? '（含其它规格 ' + extra + ' 个）' : ''),
    );
  }
  // 启用通道清单：计划气泡只列这里（顺序即执行顺序），不做任何数量/路径预测。
  // 关闭与场景不适用的通道不列出；主城落点缺失时训练通道整条排除。
  base.routes = [];
  var mergeOn = false;
  for (var pr = 0; pr < order.length; pr++) {
    var pRoute = order[pr];
    var pKey = ROUTE_CHANNEL[pRoute];
    if (!pKey) continue;
    if (sceneOff && sceneOff[pRoute]) continue;
    if (noHomeSpot && (pRoute === 'trainItem' || pRoute === 'trainCoin')) continue;
    if (off[pRoute]) continue;
    if (pRoute === 'merge') mergeOn = true;
    base.routes.push({
      route: pRoute,
      key: pKey,
      group: ROUTE_GROUP[pRoute] || pRoute,
      label: ROUTE_LABEL[pRoute] || pKey,
    });
  }
  // 下级训练链只在训练渠道启用时试算：合兵渠道不再替玩家造兵（20261216 交互回归）
  var lowerTrainOn = false;
  for (var tr = 0; tr < base.routes.length; tr++) {
    var trRoute = base.routes[tr].route;
    if (trRoute === 'trainItem' || trRoute === 'trainCoin') {
      lowerTrainOn = true;
      break;
    }
  }
  var lowerTrainRan = false;

  var ctx = {
    slot: slot,
    snap: snap,
    target: target,
    counters: base.counters,
    need: need,
    // 渠道开关：派生渠道（训练下级）必须同样遵守训练加速开关，否则会出现
    // 「训练·钻石加速」未勾选却用钻石练下级兵的越权消耗（20261214 真机账单）。
    off: off,
    tier: snap.tier === 'thor' ? 'thor' : 'normal',
    arm: snap.arm || 'land',
    repairCap: Math.min(need, hurt + hospital),
    // 免费维修只作用于医院待修队列（State0 wait）；重伤（State1）走 244 降级治疗
    repairWaitCap: Math.min(need, Math.max(0, Number(snap.hospital && snap.hospital.wait) || 0)),
    // 维修链共享账本：takenRepair=已覆盖队列（在修+待修），takenHeal=已开修待修数。
    // 两者分开记——只扣 healTake 会让在修段白占预算，后续渠道再把超缺口队列补上。
    takenRepair: 0,
    takenHeal: 0,
    covered: 0,
    quota: snap.quota || null,
    pool: {
      leftList: Array.isArray(snap.hospital && snap.hospital.leftList)
        ? snap.hospital.leftList.slice().sort(function (a, b) {
            return a - b;
          })
        : [],
      // 待修整队时长预估（升序；未知的不进表，由 waitUnknown 计数，渠道不猜）
      waitList: Array.isArray(snap.hospital && snap.hospital.waitList)
        ? snap.hospital.waitList.slice().sort(function (a, b) {
            return a - b;
          })
        : [],
      waitUnknown: Math.max(0, Number(snap.hospital && snap.hospital.waitUnknown) || 0),
    },
    mergeState: null,
    // 全局免费立即训练额度：多个训练渠道共享，首轮从营地表初始化，用掉后递减
    freeLeft: null,
    // 训练落点可不可算（false=下级训练链路也不下单）
    homeSpot: !noHomeSpot,
    // 训练渠道共享资源账本：金币/油/钻石/道具被前序渠道占用后，后续渠道只看剩余
    spent: { coin: 0, oil: 0, gold: 0, items: Object.create(null) },
    // 渠道可追加展示备注（如雷神免费次数未知/钻石计价口径）
    notes: base.notes,
  };

  // 顺序试算全部启用通道：共享账本（covered/医院池/资源）让后序通道只看剩余，
  // 与顺序执行时的真实接力口径一致；不再截断本轮、也不产生让位行。
  for (var i = 0; i < order.length; i++) {
    var route = order[i];
    var key = ROUTE_CHANNEL[route];
    if (!key) continue;
    // 场景关闭的渠道整条不进入计划：不试算、不出“未采用”行，原因只在 notes 里说一次
    if (sceneOff && sceneOff[route]) continue;
    if (noHomeSpot && (route === 'trainItem' || route === 'trainCoin')) continue;
    if (off[route]) {
      base.channels.push(channel(key, 'skip', 'exact', '渠道已关闭'));
      continue;
    }
    var mod = MODULES[route];
    if (!mod) continue;
    var rows = mod.evaluate(ctx);
    for (var r = 0; r < rows.length; r++) base.channels.push(rows[r]);
    // 下级训练链由合兵试算派生（需要 mergeState），但练兵/加速属于训练渠道：
    // 跟随训练路由首次出现的位置试算；合兵尚未轮到时用 pendingState（不消费既有对）折算，
    // 已补的对数记入 mergeConsumed，后续合兵渠道只看剩余源，避免重复计覆盖
    if (
      (route === 'trainItem' || route === 'trainCoin') &&
      lowerTrainOn &&
      mergeOn &&
      !lowerTrainRan
    ) {
      lowerTrainRan = true;
      if (!ctx.mergeState) {
        var pendingState = merge.pendingState(ctx);
        if (pendingState) ctx.mergeState = pendingState;
      }
      if (ctx.mergeState) {
        var lower = lowerTrain.evaluate(ctx);
        for (var l = 0; l < lower.length; l++) base.channels.push(lower[l]);
      }
    }
  }

  // 待修队列随加速同拍开修（先开修、收到落地回执后立即加速）：材料按逐台 repair_cost 预估
  for (var mn = 0; mn < base.channels.length; mn++) {
    var mCh = base.channels[mn];
    if (mCh.status === 'use' && Number(mCh.healTake) > 0) {
      base.notes.push(
        '待修队列与加速同拍开修；材料按待修队列逐台 repair_cost 预估，实际扣减（含免费额度）以服务端回执为准',
      );
      break;
    }
  }

  var sum = base.summary;
  sum.covered = ctx.covered;
  sum.stillGap = Math.max(0, need - ctx.covered);
  var hasLimited = false;
  var hasBlocked = false;
  var hasEstimated = false;
  for (var c = 0; c < base.channels.length; c++) {
    var ch = base.channels[c];
    if (ch.status === 'use') {
      addCost(sum.cost, ch.cost);
      sum.timeSec += Number(ch.timeSec) || 0;
      if (ch.confidence === 'estimated') hasEstimated = true;
    }
    if (ch.status === 'limited') hasLimited = true;
    if (ch.status === 'blocked') hasBlocked = true;
  }
  sum.confidence = hasBlocked || hasLimited ? 'partial' : hasEstimated ? 'estimated' : 'exact';
  base.groups = groupChannels(base.channels, order);
  return base;
}
