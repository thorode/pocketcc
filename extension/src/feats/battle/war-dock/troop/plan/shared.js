/**
 * 补员试算共享原语（战备坞 P4）：成本容器、渠道骨架、医院队列裁剪、营地可负担/成本/试算。
 *
 * 渠道模块只在这里取纯函数，不直接读游戏全局；共享池（医院在修队列）与已覆盖计数
 * 由 plan/index.js 的 ctx 统一持有，避免各渠道重复计账。
 */
import {
  cooldownGoldCost,
  hospitalGoldCost,
  parseCooldownPrice,
  pickSpeedItem,
  speedItemNum,
} from '../../../../../core/repair-math.js';

/** @type {Object<string,string>} 计划渠道 key → 展示名（派生动作一律并回所属渠道） */
export const CHANNEL_LABEL = {
  freeRepair: '维修 · 免费额度',
  healWounded: '重伤治疗',
  repairItem: '维修 · 道具加速',
  repairGold: '维修 · 钻石加速',
  armyBox: '背包/兵卡',
  armyBoxMerge: '背包/兵卡',
  trainFree: '训练 · 道具加速',
  // 下级训练链由 merge 试算出派生量，但练兵/加速属于训练渠道：
  // 顺序执行时由训练渠道承接（合兵渠道只做既有同仓对，不再替玩家造完整缺口）
  trainLower: '训练 · 道具加速',
  trainLowerItem: '训练 · 道具加速',
  trainLowerPaid: '训练 · 道具加速',
  trainLowerGold: '训练 · 钻石加速',
  trainItem: '训练 · 道具加速',
  trainGold: '训练 · 钻石加速',
  merge: '同阶合兵',
  thor: '训练 · 雷神特训',
  thorFree: '训练 · 雷神特训',
  thorGold: '训练 · 雷神特训',
};

/** @type {Object<string,string>} 内部渠道 key → 展示渠道 key（派生动作并回所属渠道） */
export const CHANNEL_GROUP = {
  freeRepair: 'freeRepair',
  healWounded: 'healWounded',
  repairItem: 'repairItem',
  repairGold: 'repairGold',
  armyBox: 'armyCard',
  armyBoxMerge: 'armyCard',
  trainFree: 'trainItem',
  trainLower: 'trainItem',
  trainLowerItem: 'trainItem',
  trainLowerPaid: 'trainItem',
  trainLowerGold: 'trainCoin',
  trainItem: 'trainItem',
  trainGold: 'trainCoin',
  merge: 'merge',
  thor: 'thor',
  thorFree: 'thor',
  thorGold: 'thor',
};

/** @type {Object<string,string>} 设置路由 key → 执行/展示渠道 key（顺序执行的取行口径） */
export const ROUTE_GROUP = {
  freeRepair: 'freeRepair',
  healWounded: 'healWounded',
  hospitalItem: 'repairItem',
  hospitalCoin: 'repairGold',
  armyCard: 'armyCard',
  trainItem: 'trainItem',
  trainCoin: 'trainCoin',
  merge: 'merge',
  thor: 'thor',
  thorFree: 'thor',
  thorGold: 'thor',
};

/** @type {Object<string,string>} 设置路由 key → 展示名（计划气泡只列启用通道，不做路径预测） */
export const ROUTE_LABEL = {
  freeRepair: '维修 · 免费额度',
  healWounded: '重伤治疗',
  hospitalItem: '维修 · 道具加速',
  hospitalCoin: '维修 · 钻石加速',
  armyCard: '背包/兵卡',
  trainItem: '训练 · 道具加速',
  trainCoin: '训练 · 钻石加速',
  merge: '同阶合兵',
  thor: '训练 · 雷神特训',
};

/**
 * 取某条路由对应的渠道行（按 channel.group 归并派生行）。
 * 顺序执行时每个通道只消费自己的行：合兵通道不会把训练下级的造兵/加速一起发出去。
 * @param {object[]} channels 计划渠道行
 * @param {string} route 设置路由 key
 * @returns {object[]}
 */
export function rowsOfRoute(channels, route) {
  var g = ROUTE_GROUP[route] || route;
  var out = [];
  var arr = Array.isArray(channels) ? channels : [];
  for (var i = 0; i < arr.length; i++) {
    var ch = arr[i];
    if (!ch) continue;
    if ((ch.group || CHANNEL_GROUP[ch.key] || ch.key) === g) out.push(ch);
  }
  return out;
}

/**
 * 空成本容器（汇总用）。itemNames=道具 id→展示名；itemEst=预估枚数（执行时按回执重算）。
 * @returns {{res:Object<number,number>, items:Object<number,number>, itemNames:Object<number,string>, itemEst:Object<number,number>, gold:number, goldEst:number}}
 */
export function emptyCost() {
  return {
    res: Object.create(null),
    items: Object.create(null),
    itemNames: Object.create(null),
    itemEst: Object.create(null),
    gold: 0,
    goldEst: 0,
  };
}

/**
 * 合并一份渠道成本进汇总。
 * @param {object} total 汇总成本
 * @param {object|null} cost 渠道成本
 */
export function addCost(total, cost) {
  if (!cost) return;
  var keys = Object.keys(cost.res || {});
  for (var i = 0; i < keys.length; i++) {
    var rid = keys[i];
    total.res[rid] = (total.res[rid] || 0) + (Number(cost.res[rid]) || 0);
  }
  var ids = Object.keys(cost.items || {});
  for (var j = 0; j < ids.length; j++) {
    var iid = ids[j];
    total.items[iid] = (total.items[iid] || 0) + (Number(cost.items[iid]) || 0);
  }
  var estIds = Object.keys(cost.itemEst || {});
  for (var e = 0; e < estIds.length; e++) {
    var eid = estIds[e];
    total.itemEst[eid] = (total.itemEst[eid] || 0) + (Number(cost.itemEst[eid]) || 0);
  }
  var names = Object.keys(cost.itemNames || {});
  for (var n = 0; n < names.length; n++) {
    if (!total.itemNames[names[n]]) total.itemNames[names[n]] = cost.itemNames[names[n]];
  }
  total.gold += Number(cost.gold) || 0;
  total.goldEst += Number(cost.goldEst) || 0;
}

/**
 * 渠道结果骨架。
 * @param {string} key 渠道 key
 * @param {string} status use/skip/limited/blocked
 * @param {string} confidence exact/estimated/blocked
 * @param {string} reason 原因（展示用）
 * @returns {object}
 */
export function channel(key, status, confidence, reason) {
  return {
    key: key,
    group: CHANNEL_GROUP[key] || key,
    label: CHANNEL_LABEL[key] || key,
    status: status,
    confidence: confidence,
    reason: reason || '',
    take: 0,
    cost: null,
    timeSec: 0,
    accelSec: 0,
    estimated: confidence === 'estimated',
  };
}

/**
 * 展示聚合：把内部动作行按渠道合并成「一行一个渠道」。
 * 有任意可执行行的渠道只展示合计 take；让位渠道单列；全部不可用的渠道合并成一条未采用原因。
 * 顺序按 routes（有效设置顺序）排，派生渠道跟随其所属渠道的位置。
 * @param {object[]} channels 计划渠道行
 * @param {string[]|null} routes 有效路由顺序
 * @returns {{used:Array<{key:string,label:string,take:number,cost:object}>,missed:Array<{key:string,label:string,reason:string,status:string}>,deferred:Array<{key:string,label:string,reason:string,status:string}>}}
 */
export function groupChannels(channels, routes) {
  var groups = Object.create(null);
  var seen = [];
  var arr = Array.isArray(channels) ? channels : [];
  for (var i = 0; i < arr.length; i++) {
    var ch = arr[i];
    if (!ch) continue;
    var gk = ch.group || CHANNEL_GROUP[ch.key] || ch.key;
    var g = groups[gk];
    if (!g) {
      g = {
        key: gk,
        label: ch.label || gk,
        used: false,
        defer: false,
        deferReason: '',
        take: 0,
        cost: emptyCost(),
        reasons: [],
        status: '',
      };
      groups[gk] = g;
      seen.push(gk);
    }
    if (ch.status === 'use') {
      g.used = true;
      g.take += Math.max(0, Number(ch.take) || 0);
      addCost(g.cost, ch.cost);
    } else if (ch.status === 'defer') {
      g.defer = true;
      if (!g.deferReason) g.deferReason = String(ch.reason || '');
    } else {
      var why = String(ch.reason || '');
      if (why && g.reasons.indexOf(why) < 0) g.reasons.push(why);
      g.status = worstStatus(g.status, ch.status);
    }
  }
  var rank = Object.create(null);
  var rs = Array.isArray(routes) ? routes : [];
  for (var r = 0; r < rs.length; r++) {
    var rg = ROUTE_GROUP[rs[r]];
    if (rg && !(rg in rank)) rank[rg] = r;
  }
  var used = [];
  var missed = [];
  var deferred = [];
  for (var s = 0; s < seen.length; s++) {
    var g2 = groups[seen[s]];
    var row = { key: g2.key, label: g2.label, order: g2.key in rank ? rank[g2.key] : 1e9 };
    if (g2.used) {
      row.take = g2.take;
      row.cost = g2.cost;
      used.push(row);
    } else if (g2.defer) {
      row.reason = g2.deferReason || g2.reasons.join('；');
      row.status = 'defer';
      deferred.push(row);
    } else {
      row.reason = g2.reasons.join('；');
      row.status = g2.status;
      missed.push(row);
    }
  }
  var byOrder = function (a, b) {
    return a.order - b.order;
  };
  used.sort(byOrder);
  missed.sort(byOrder);
  deferred.sort(byOrder);
  return { used: used, missed: missed, deferred: deferred };
}

/**
 * 未采用状态取最严重的一档（blocked > limited > skip）。
 * @param {string} cur 当前状态
 * @param {string} next 新状态
 * @returns {string}
 */
function worstStatus(cur, next) {
  var w = { blocked: 3, limited: 2, skip: 1 };
  return (w[next] || 0) > (w[cur] || 0) ? next : cur;
}

/**
 * 候选队列序列：先已在修（剩余秒短→长，客户端精确值），再待修（整队时长预估短→长，四级预估，
 * 未知不进表）。待修候选本渠道最多取 waitCap 条——全部要同拍开修，开修条数由调用方按场地共享额度计账。
 * @param {{leftList:number[], waitList:number[]}} pool 队列池
 * @param {number} max 本次最多取几条（含在修+待修）
 * @param {number} waitCap 本渠道最多开修几条待修
 * @returns {Array<{sec:number, wait:boolean}>}
 */
function queueCandidates(pool, max, waitCap) {
  var seq = [];
  var list = Array.isArray(pool.leftList) ? pool.leftList : [];
  for (var i = 0; i < list.length && seq.length < max; i++) {
    seq.push({ sec: Math.max(0, Number(list[i]) || 0), wait: false });
  }
  var waits = Array.isArray(pool.waitList) ? pool.waitList : [];
  var wcap = Math.min(Math.max(0, Math.floor(Number(waitCap) || 0)), waits.length);
  for (var j = 0; j < wcap && seq.length < max; j++) {
    var sec = Math.max(0, Number(waits[j]) || 0);
    if (!(sec > 0)) break;
    seq.push({ sec: sec, wait: true });
  }
  return seq;
}

/**
 * 从队列池按「在修剩余短→待修整队预估短」取最多可被道具整批即时完成的批次。
 * 道具池带 `items`（全部持有类型）时按累计秒数选「整批覆盖且溢出最少」的类型；
 * 待修段只用四级预估秒数（未知不猜），选中即表示同拍开修+加速，不会留下慢队列。
 * @param {{leftList:number[], waitList:number[]}} pool 队列池（会被就地扣减）
 * @param {number} max 本次最多取几条（含在修+待修）
 * @param {object|null} itemPool 道具池 {itemId, amount, usable, secPerUse, useMax, items?}
 * @param {number} waitCap 本渠道最多开修几条待修
 * @returns {{take:number, healTake:number, q:number, itemId:number, num:number, secPerUse:number, name:string}|null} 无可行解返回 null
 */
export function takeByItem(pool, max, itemPool, waitCap) {
  if (!itemPool) return null;
  var items = Array.isArray(itemPool.items) && itemPool.items.length ? itemPool.items : null;
  var spuSingle = Number(itemPool.secPerUse) || 0;
  if (!items && !(spuSingle > 0)) return null;
  var held = Number(itemPool.usable == null ? itemPool.amount : itemPool.usable) || 0;
  var useMax = Number(itemPool.useMax) || 0;
  var seq = queueCandidates(pool, Math.max(0, Number(max) || 0), waitCap);
  var best = null;
  var q = 0;
  var healTake = 0;
  var fallbackName = itemPool.name ? String(itemPool.name) : '';
  for (var k = 0; k < seq.length; k++) {
    var c = seq[k];
    q += c.sec;
    if (c.wait) healTake++;
    var pick = null;
    if (q === 0) {
      // 0 秒队列（已到点未回执）不耗道具，按可完成计
      pick = {
        itemId: items ? Number(items[0] && items[0].itemId) || 0 : Number(itemPool.itemId) || 0,
        num: 0,
        secPerUse: items ? Number(items[0] && items[0].secPerUse) || 0 : spuSingle,
        name: items && items[0] && items[0].name ? String(items[0].name) : fallbackName,
      };
    } else if (items) {
      pick = pickSpeedItem(items, q);
    } else {
      var num = speedItemNum(q, spuSingle, held, useMax);
      if (num > 0 && num * spuSingle >= q) {
        pick = {
          itemId: Number(itemPool.itemId) || 0,
          num: num,
          secPerUse: spuSingle,
          name: fallbackName,
        };
      }
    }
    // 累计越大越难覆盖：一旦无类型可覆盖即停止（后续只会更长）
    if (!pick) break;
    best = {
      take: k + 1,
      healTake: healTake,
      q: q,
      itemId: pick.itemId,
      num: Number(pick.num != null ? pick.num : pick.count) || 0,
      secPerUse: pick.secPerUse,
      name: pick.name ? String(pick.name) : '',
    };
  }
  if (!best || best.take <= 0) return null;
  pool.leftList.splice(0, best.take - best.healTake);
  pool.waitList.splice(0, best.healTake);
  return best;
}

/**
 * 待修材料预估（开修+加速链）：同一规格逐台 repair_cost 一致，按 healTake/materialWait 折算。
 * 只对时长已知（可被选中开修）的队列计材料；未知时长队列不猜。
 * @param {object|null} hospital snap.hospital（含 material/materialWait）
 * @param {number} healTake 本渠道同拍开修的待修台数
 * @returns {Object<string,number>} resId → 预估消耗量（空对象=无材料）
 */
export function healMaterialCost(hospital, healTake) {
  var out = Object.create(null);
  var mat = hospital && hospital.material;
  var n = Math.max(0, Math.floor(Number(hospital && hospital.materialWait) || 0));
  var k = Math.min(n, Math.max(0, Math.floor(Number(healTake) || 0)));
  if (!mat || !(n > 0) || !(k > 0)) return out;
  var ids = Object.keys(mat);
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    var amt = Number(mat[id]) || 0;
    if (!(amt > 0)) continue;
    out[id] = Math.ceil((amt * k) / n);
  }
  return out;
}

/**
 * 从队列池按「在修剩余短→待修整队预估短」取金币可全额覆盖的最多批次。
 * @param {{leftList:number[], waitList:number[]}} pool 队列池（就地扣减）
 * @param {number} max 本次最多取几条（含在修+待修）
 * @param {number|null} gold 钻石余额（null=未就绪）
 * @param {object|null} price 5031 价目
 * @param {boolean} ava 是否无双计价
 * @param {number} waitCap 本渠道最多开修几条待修
 * @returns {{take:number, healTake:number, q:number, cost:number}|null|'price'|'gold'} null=无队列；字符串=不可估价/余额不足
 */
export function takeByGold(pool, max, gold, price, ava, waitCap) {
  if (!price) return 'price';
  if (gold == null) return 'gold';
  var seq = queueCandidates(pool, Math.max(0, Number(max) || 0), waitCap);
  var best = null;
  var q = 0;
  var healTake = 0;
  for (var k = 0; k < seq.length; k++) {
    var c = seq[k];
    q += c.sec;
    if (c.wait) healTake++;
    var cost = q > 0 ? hospitalGoldCost(q, price, ava) : 0;
    if (cost != null && cost <= gold) {
      best = { take: k + 1, healTake: healTake, q: q, cost: cost };
    } else break;
  }
  if (!best || best.take <= 0) return null;
  pool.leftList.splice(0, best.take - best.healTake);
  pool.waitList.splice(0, best.healTake);
  return best;
}

/**
 * 单个营地按资源余额还能下单多少兵；成本字段全缺返回 null，余额未知返回 'res'。
 * @param {object} c 营地快照
 * @param {number|null} coin 金币余额
 * @param {number|null} oil 石油余额
 * @returns {{cap:number, pc:number, po:number}|string|null}
 */
export function campAffordable(c, coin, oil) {
  var pc = c.produceCoin == null ? null : Number(c.produceCoin);
  var po = c.produceOil == null ? null : Number(c.produceOil);
  if (pc == null && po == null) return null;
  var cap = Infinity;
  if (pc > 0) {
    if (coin == null) return 'res';
    cap = Math.min(cap, Math.floor(coin / pc));
  }
  if (po > 0) {
    if (oil == null) return 'res';
    cap = Math.min(cap, Math.floor(oil / po));
  }
  return { cap: cap, pc: pc > 0 ? pc : 0, po: po > 0 ? po : 0 };
}

/**
 * 指定兵数的基础资源成本（按营地顺序取价；免费立即段不占队列，故不计队列容量）。
 * @param {object} camps camp.forArmy 快照
 * @param {number} n 兵数
 * @returns {{coin:number, oil:number}}
 */
export function campCostFor(camps, n) {
  var remain = Math.max(0, Math.floor(Number(n) || 0));
  var coin = 0;
  var oil = 0;
  var list = camps && camps.list;
  if (!Array.isArray(list)) return { coin: 0, oil: 0 };
  for (var i = 0; i < list.length && remain > 0; i++) {
    var c = list[i];
    var pc = c.produceCoin == null ? 0 : Number(c.produceCoin) || 0;
    var po = c.produceOil == null ? 0 : Number(c.produceOil) || 0;
    if (!(pc > 0) && !(po > 0)) continue;
    coin += remain * (pc > 0 ? pc : 0);
    oil += remain * (po > 0 ? po : 0);
    remain = 0;
  }
  return { coin: coin, oil: oil };
}

/**
 * 营地已有队列的剩余秒（getArmyCurCD 同源：首兵 ProductTime-ServerTime，其余每兵 TotalTime）。
 * @param {object} c 营地快照
 * @param {number} now 服务器秒
 * @param {number} [perFallback] 营地总时长缺失时的单兵秒数（已学值/8h 默认）
 * @returns {{count:number, first:number, sec:number}} count=队列兵数；sec=整队剩余秒
 */
function campQueueLeft(c, now, perFallback) {
  var count = Math.max(0, Number(c && c.cur) || 0);
  var per = Math.max(0, Number(c && c.totalTime) || 0);
  if (!(per > 0)) per = Math.max(0, Number(perFallback) || 0);
  if (!(count > 0)) return { count: 0, first: 0, sec: 0 };
  var pt = Number(c && c.productTime) || 0;
  var first = pt > 0 && now > 0 ? Math.max(0, pt - now) : 0;
  return { count: count, first: first, sec: first + Math.max(0, count - 1) * per };
}

/**
 * 付费队列试算：按「已有队列剩余短→长」选营地，逐兵累加，分别求道具/钻石能整批即时覆盖的最大兵数。
 * 空队列营地没有 TotalTime 时用 camps.unitTime（已学/8h 默认）兜底；免费立即完成段不占队列，先由调用方扣除。
 * 道具口径：从候选池里选「能覆盖当前累计秒数且溢出最少」的单一类型（pickSpeedItem）；
 * 钻石口径：按 DATACONFIG 5030 逐兵累加价目，不越过余额。两口径独立，供渠道顺序各自取用。
 * @param {object} camps camp.forArmy 快照
 * @param {number} maxTake 付费段最多兵数
 * @param {number|null} coin 扣完免费段后的金币余额
 * @param {number|null} oil 扣完免费段后的石油余额
 * @param {number} now 服务器秒
 * @returns {{item:object|null, gold:object|null, plain:object|null}}
 *   item/gold 为各自可整批覆盖的最大方案；plain 为只读展示用（都覆盖不了时的土限数量/成本）
 */
export function paidTrial(camps, maxTake, coin, oil, now) {
  var list = camps.list || [];
  var price = parseCooldownPrice(camps.cooldownPriceRaw);
  var items =
    Array.isArray(camps.speedItems) && camps.speedItems.length
      ? camps.speedItems
      : camps.speedItem
        ? [camps.speedItem]
        : [];
  var goldBudget = camps.gold == null ? null : Number(camps.gold);
  // 空队列营地没有 TotalTime（proLastTime 只在下单后才有）：按已学/8h 的单兵等级时长兜底
  var fallback = Math.max(0, Number(camps.unitTime) || 0);
  var perOf = function (c) {
    var v = Math.max(0, Number(c && c.totalTime) || 0);
    return v > 0 ? v : fallback;
  };
  var slots = [];
  for (var i = 0; i < list.length; i++) {
    var c = list[i];
    if (!c) continue;
    if (!(perOf(c) > 0)) continue;
    if (c.cur == null || c.max == null) continue;
    // 混队营地会被 163 连带加速其它规格，执行面不选
    var qids = Array.isArray(c.queueIds) ? c.queueIds : [];
    var same = true;
    for (var q = 0; q < qids.length; q++) {
      if (Number(qids[q]) !== Number(c.prodArmyId)) {
        same = false;
        break;
      }
    }
    if (!same) continue;
    var cap = Math.max(0, Math.floor(Number(c.max) - Number(c.cur)));
    for (var s = 0; s < cap; s++) slots.push(c);
  }
  slots.sort(function (a, b) {
    var qa = campQueueLeft(a, now, perOf(a));
    var qb = campQueueLeft(b, now, perOf(b));
    // 已有队列的营地优先：163 加速按营地整队生效，先填这些营地才能把在产兵一起完成
    var ha = qa.count > 0 ? 1 : 0;
    var hb = qb.count > 0 ? 1 : 0;
    if (ha !== hb) return hb - ha;
    if (qa.sec !== qb.sec) return qa.sec - qb.sec;
    return (Number(a.produceCoin) || 0) - (Number(b.produceCoin) || 0);
  });
  var limit = Math.min(Math.max(0, Math.floor(maxTake)), slots.length);
  if (limit <= 0) return null;

  var byCamp = Object.create(null);
  var seq = [];
  var totalCoin = 0;
  var totalOil = 0;
  var timeSec = 0;
  var goldCost = 0;
  var bestItem = null;
  var bestGold = null;
  for (var k = 0; k < limit; k++) {
    var camp = slots[k];
    var pc = camp.produceCoin == null ? 0 : Number(camp.produceCoin) || 0;
    var po = camp.produceOil == null ? 0 : Number(camp.produceOil) || 0;
    if (pc > 0) {
      if (coin == null || coin - totalCoin < pc) break;
    }
    if (po > 0) {
      if (oil == null || oil - totalOil < po) break;
    }
    totalCoin += pc;
    totalOil += po;
    var entry = byCamp[camp.id];
    if (!entry) {
      var ql = campQueueLeft(camp, now, perOf(camp));
      entry = {
        id: camp.id,
        pos: camp.pos,
        armyId: Number(camp.prodArmyId) || 0,
        units: 0,
        queueSec: ql.sec,
      };
      byCamp[camp.id] = entry;
      seq.push(entry);
      timeSec += ql.sec;
      if (price) {
        if (ql.count > 0) {
          goldCost += cooldownGoldCost(ql.first, price);
          for (var m = 1; m < ql.count; m++) {
            goldCost += cooldownGoldCost(perOf(camp), price);
          }
        }
      }
    }
    entry.units++;
    var per = perOf(camp);
    timeSec += per;
    if (price) goldCost += cooldownGoldCost(per, price);
    var pick = timeSec > 0 ? pickSpeedItem(items, timeSec) : null;
    if (timeSec === 0 || pick) {
      bestItem = {
        take: k + 1,
        coin: totalCoin,
        oil: totalOil,
        timeSec: timeSec,
        itemId: pick ? pick.itemId : Number(items[0] && items[0].itemId) || 0,
        itemCount: pick ? pick.count : 0,
        itemName: pick ? pick.name : items[0] && items[0].name ? String(items[0].name) : '',
        byCamp: seq,
      };
    }
    if (price && goldBudget != null && goldCost <= goldBudget) {
      bestGold = {
        take: k + 1,
        coin: totalCoin,
        oil: totalOil,
        timeSec: timeSec,
        goldCost: goldCost,
        byCamp: seq,
      };
    }
  }

  function cut(best) {
    if (!best) return null;
    var seen = 0;
    var out = [];
    for (var r = 0; r < best.byCamp.length; r++) {
      var e = best.byCamp[r];
      if (!e || !(e.units > 0)) continue;
      var left = best.take - seen;
      if (left <= 0) break;
      var use = Math.min(e.units, left);
      out.push({
        id: e.id,
        pos: e.pos,
        armyId: e.armyId,
        units: use,
        queueSec: e.queueSec,
      });
      seen += use;
    }
    return Object.assign({}, best, { byCamp: out });
  }

  var plainTake = seq.reduce(function (n, e) {
    return n + e.units;
  }, 0);
  return {
    item: cut(bestItem),
    gold: cut(bestGold),
    // 无法整批即时加速：仍返回数量/成本供只读展示，但不进入汇总
    plain:
      bestItem || bestGold || !(plainTake > 0)
        ? null
        : {
            take: plainTake,
            coin: totalCoin,
            oil: totalOil,
            timeSec: timeSec,
            goldCost: goldCost,
            byCamp: seq,
          },
  };
}

/**
 * 按已占用资源克隆营地快照：同一批营地被多个渠道先后试算时，后面的渠道只能看到剩余余额。
 * @param {object|null} camps camp.forArmy 快照
 * @param {{coin?:number, oil?:number, gold?:number, items?:Object<number,number>}|null} spent 已占用
 * @returns {object|null}
 */
export function campsLeft(camps, spent) {
  if (!camps) return camps;
  var o = Object.assign({}, camps);
  if (o.coin != null) o.coin = Math.max(0, Number(o.coin) - (Number(spent && spent.coin) || 0));
  if (o.oil != null) o.oil = Math.max(0, Number(o.oil) - (Number(spent && spent.oil) || 0));
  if (o.gold != null) o.gold = Math.max(0, Number(o.gold) - (Number(spent && spent.gold) || 0));
  var used = spent && spent.items;
  if (used && Object.keys(used).length) {
    var deduct = function (it) {
      if (!it) return it;
      var c = Object.assign({}, it);
      c.amount = Math.max(0, Number(it.amount) - (Number(used[it.itemId]) || 0));
      return c;
    };
    if (o.speedItem) o.speedItem = deduct(o.speedItem);
    if (Array.isArray(o.speedItems)) o.speedItems = o.speedItems.map(deduct);
  }
  return o;
}

/**
 * 训练渠道试算：克鲁佐/皮肤/每日技能的免费立即完成兵数可即时出货（time=0）；
 * 付费队列以当前账号的单兵时长（TotalTime=proLastTime）、DATACONFIG 5030 钻石价目和
 * ITEM.type=5 训练加速道具分别求「整批即时完成」方案（item/gold 独立，渠道顺序各自取用），
 * plain 为两者都覆盖不了时的可下单土限（只读展示，不进入汇总）。
 * @param {object|null} camps camp.forArmy 快照
 * @param {number} need 剩余缺口
 * @param {number} [now] 服务器秒
 * @param {number|null} [freeBudget] 全局免费立即完成额度剩余（多轮渠道共享；null 取 camps.freeBuild）
 * @returns {{instant:object|null, item:object|null, gold:object|null, plain:object|null, emptyReason:string}|null}
 */
export function trialCamps(camps, need, now, freeBudget) {
  if (!camps || !camps.ready) return null;
  if (!camps.list || !camps.list.length) {
    return {
      instant: null,
      item: null,
      gold: null,
      plain: null,
      emptyReason: '无可产该规格的营地',
    };
  }
  var nowSec = Number(now) || 0;
  var coin = camps.coin == null ? null : Number(camps.coin);
  var oil = camps.oil == null ? null : Number(camps.oil);
  var remain = Math.max(0, need);
  var missingRes = false;

  // 免费立即完成：不占付费队列（队列满也能点），只受剩余全局额度/剩余缺口/资源限制
  var instant = null;
  var freeLeft = freeBudget == null ? Number(camps.freeBuild) : Number(freeBudget);
  if (freeLeft >= 0) {
    var it = 0;
    var itCoin = 0;
    var itOil = 0;
    var itByCamp = [];
    for (var i = 0; i < camps.list.length && remain > 0 && freeLeft > 0; i++) {
      var aff = campAffordable(camps.list[i], coin, oil);
      if (aff === 'res') {
        missingRes = true;
        continue;
      }
      if (!aff) continue;
      var k = Math.min(remain, freeLeft, aff.cap);
      if (!(k > 0)) continue;
      it += k;
      remain -= k;
      freeLeft -= k;
      itByCamp.push({
        id: camps.list[i].id,
        pos: camps.list[i].pos,
        armyId: Number(camps.list[i].prodArmyId) || 0,
        units: k,
      });
      if (aff.pc > 0) {
        itCoin += k * aff.pc;
        coin -= k * aff.pc;
      }
      if (aff.po > 0) {
        itOil += k * aff.po;
        oil -= k * aff.po;
      }
    }
    if (it > 0) instant = { take: it, coin: itCoin, oil: itOil, byCamp: itByCamp };
  }

  var paid = remain > 0 ? paidTrial(camps, remain, coin, oil, nowSec) : null;
  var item = paid && paid.item ? paid.item : null;
  var gold = paid && paid.gold ? paid.gold : null;
  var plain = paid && paid.plain ? paid.plain : null;
  var emptyReason = '';
  if (!instant && !item && !gold) {
    var noTime = false;
    for (var t = 0; t < camps.list.length; t++) {
      var cc = camps.list[t];
      if (!cc) continue;
      var cap = Number(cc.max) - Number(cc.cur);
      var perCc = Number(cc.totalTime) > 0 ? Number(cc.totalTime) : Number(camps.unitTime) || 0;
      if (cap > 0 && !(perCc > 0)) {
        noTime = true;
        break;
      }
    }
    emptyReason =
      missingRes && camps.freeBuild < 0
        ? '资源余额与免费训练额度未就绪'
        : missingRes
          ? '资源余额未就绪'
          : camps.freeBuild < 0
            ? '免费立即训练额度未就绪'
            : noTime
              ? '单兵训练时长未就绪'
              : '营地队列/资源不足';
  }
  return { instant: instant, item: item, gold: gold, plain: plain, emptyReason: emptyReason };
}
