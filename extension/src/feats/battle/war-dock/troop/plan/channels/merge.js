/**
 * 渠道：同阶合兵（两两合成高一级；资格看源规格 ARMY.max_level，单批上限 50）
 *      ＋通用合成链（任意更低等级自动逐级上浮）。
 *
 * 直接段：目标−1 级可成对实例按位置计——图上 floor(map/2)（205 可跨点）+ 逐仓 floor(n/2)
 * （218 两件须同仓，服务端校验）；跨仓落单件不纳入可合对数。
 *
 * 链段：直接成对不足时，用快照 chain（-2、-3…）按位置做级联推演：
 *   - 位置 = 图上（一个池，205 可跨点）与每个驻兵仓（218 各自配对）；
 *   - 自下而上把低级库存级联成目标−1 级，得到各位置最多能补的目标数；
 *   - 缺口内下发「本拍库存凑得齐」的材料合并；新材料之后逐拍上浮一级，
 *     由执行侧接力轮（exec/index.js）自动重装快照续跑，直到目标合兵完成。
 * 计划 take 按链预计最终产出计（confidence=estimated）；执行绝不预支未来材料。
 */
import { channel, emptyCost } from '../shared.js';

export const ROUTE = 'merge';
export const KEY = 'merge';

/** @type {number} 本拍目标合兵对数上限（与 205 单批 50 实例同口径） */
const MERGE_TICK_MAX = 50;

/**
 * 位置产能：级联上浮后该位置最多能合出几个目标。
 * @param {number[]} stock 下标 0=目标−1 级，1=-2…；值为该位置可战实例数
 * @returns {number}
 */
function maxOut(stock) {
  var total = stock[stock.length - 1];
  for (var i = stock.length - 2; i >= 0; i--) total = stock[i] + Math.floor(total / 2);
  return Math.floor(total / 2);
}

/**
 * 位置推演：产出 alloc 个目标时各源级需要合并的对数。
 * pairs[0]=目标合兵（目标−1 级）；pairs[i]=下标 i 的规格需合并对数（每对消耗 2 件、产 1 件上一级）。
 * @param {number[]} stock 各级现有可战实例数
 * @param {number} alloc 该位置承担的目标产出
 * @returns {number[]|null} 材料不足回 null
 */
function derivePairs(stock, alloc) {
  var m = stock.length;
  var pairs = new Array(m);
  for (var z = 0; z < m; z++) pairs[z] = 0;
  var needUnits = 2 * Math.max(0, alloc || 0);
  for (var i = 0; i < m - 1; i++) {
    var shortage = Math.max(0, needUnits - stock[i]);
    pairs[i + 1] = shortage;
    needUnits = 2 * shortage;
  }
  if (2 * pairs[m - 1] > stock[m - 1]) return null;
  return pairs;
}

/**
 * 拆位置库存：图上一个位置 + 每个驻兵仓一个位置。
 * @param {object} mg 快照 merge 段
 * @param {function(number):number} protect 跨槽保护（可用量）
 * @param {number} consumed0 前序渠道（兵卡）已消耗的目标−1 级对数
 * @returns {Array<{stock:number[]}>} 位置列表（图上在前）
 */
function splitPositions(mg, protect, consumed0) {
  var levels = [
    {
      armyId: Number(mg.srcArmyId) || 0,
      mapN: Math.max(0, Number(mg.srcMapN) || 0),
      store: Array.isArray(mg.srcStoreN) ? mg.srcStoreN : null,
    },
  ];
  var chain = Array.isArray(mg.chain) ? mg.chain : [];
  for (var c = 0; c < chain.length; c++) {
    levels.push({
      armyId: Number(chain[c].armyId) || 0,
      mapN: Math.max(0, Number(chain[c].mapN) || 0),
      store: Array.isArray(chain[c].store) ? chain[c].store : null,
    });
  }
  var m = levels.length;
  // 仓库并集（保持出现顺序）
  var order = [];
  var seen = Object.create(null);
  for (var li = 0; li < m; li++) {
    var st = levels[li].store;
    if (!st) continue;
    for (var si = 0; si < st.length; si++) {
      var bid = String(st[si].buildId);
      if (!seen[bid]) {
        seen[bid] = 1;
        order.push(bid);
      }
    }
  }
  // 每级库存按位置拆开：mapStock[级] + storeStock[仓][级]
  var mapStock = [];
  var storeStock = Object.create(null);
  for (var s2 = 0; s2 < order.length; s2++) storeStock[order[s2]] = [];
  for (var lv = 0; lv < m; lv++) {
    var lvl = levels[lv];
    mapStock.push(Math.max(0, Math.floor(Number(lvl.mapN) || 0)));
    var groups = lvl.store;
    var byBid = Object.create(null);
    if (groups) {
      for (var g = 0; g < groups.length; g++) {
        byBid[String(groups[g].buildId)] = Math.max(0, Math.floor(Number(groups[g].n) || 0));
      }
    }
    for (var o = 0; o < order.length; o++) storeStock[order[o]].push(byBid[order[o]] || 0);
  }
  // 兵卡行已消耗的目标−1 级对数：从仓内先扣（兵卡渠道只吃仓内同仓对）
  var consume = Math.max(0, Math.floor(Number(consumed0) || 0));
  for (var ci = 0; ci < order.length && consume > 0; ci++) {
    var sks = storeStock[order[ci]];
    var take = Math.min(consume, Math.floor(sks[0] / 2));
    if (take > 0) {
      sks[0] -= 2 * take;
      consume -= take;
    }
  }
  // 每级库存按跨槽保护裁剪：仓内从后往前、图上最后（其它槽位目标优先保留在图上可调）
  for (var tl = 0; tl < m; tl++) {
    var allowed = protect(levels[tl].armyId);
    if (allowed == null || !Number.isFinite(Number(allowed))) allowed = Infinity;
    var total = mapStock[tl];
    for (var to = 0; to < order.length; to++) total += storeStock[order[to]][tl];
    var drop = Math.max(0, total - Math.max(0, Number(allowed) || 0));
    for (var td = order.length - 1; td >= 0 && drop > 0; td--) {
      var arr = storeStock[order[td]];
      var cut = Math.min(drop, arr[tl]);
      arr[tl] -= cut;
      drop -= cut;
    }
    if (drop > 0) mapStock[tl] = Math.max(0, mapStock[tl] - drop);
  }
  var out = [{ stock: mapStock }];
  for (var po = 0; po < order.length; po++) out.push({ stock: storeStock[order[po]] });
  return out;
}

/**
 * 合成链推演：把链上各级库存级联到目标产出，返回本拍可执行的材料合并步。
 * @param {object} mg 快照 merge 段
 * @param {object} ctx 计划上下文
 * @param {number} remain 剩余缺口
 * @returns {{outTarget:number, steps:Array<{srcArmyId:number,pairs:number}>}|null}
 */
function planChain(mg, ctx, remain) {
  if (!mg || !Array.isArray(mg.chain) || !mg.chain.length || !(remain > 0)) return null;
  var protect = typeof ctx.snap.protect === 'function' ? ctx.snap.protect : null;
  var positions = splitPositions(
    mg,
    protect ||
      function () {
        return Infinity;
      },
    ctx.mergeConsumed,
  );
  var caps = [];
  var capTotal = 0;
  for (var p = 0; p < positions.length; p++) {
    var cap = maxOut(positions[p].stock);
    caps.push(cap);
    capTotal += cap;
  }
  var outTarget = Math.min(remain, capTotal, MERGE_TICK_MAX);
  if (!(outTarget > 0)) return null;
  // 缺口按位置统一分配（图上在前），逐位置推演各级合并对数
  var left = outTarget;
  var levelsN = positions[0].stock.length;
  var need = new Array(levelsN);
  for (var n = 0; n < levelsN; n++) need[n] = 0;
  for (var p2 = 0; p2 < positions.length; p2++) {
    var alloc = Math.min(caps[p2], left);
    left -= alloc;
    if (!(alloc > 0)) continue;
    var pr = derivePairs(positions[p2].stock, alloc);
    if (!pr) continue;
    for (var lv = 1; lv < pr.length; lv++) need[lv] += pr[lv] || 0;
  }
  // 本拍只发库存凑得齐的对：每级可执行上限 = Σ 各位置 floor(现有件/2)；深级先发（材料就位）
  var armyIds = [Number(mg.srcArmyId) || 0];
  for (var c = 0; c < mg.chain.length; c++) armyIds.push(Number(mg.chain[c].armyId) || 0);
  var steps = [];
  for (var s = levelsN - 1; s >= 1; s--) {
    if (!(need[s] > 0)) continue;
    var executable = 0;
    for (var p3 = 0; p3 < positions.length; p3++) {
      executable += Math.floor((positions[p3].stock[s] || 0) / 2);
    }
    var pairs = Math.min(need[s], executable);
    if (pairs > 0) steps.push({ srcArmyId: armyIds[s], pairs: pairs });
  }
  return { outTarget: outTarget, steps: steps };
}

/**
 * 现有下级源口径（直接段可合对数 + 可用实例/图上落单），扣掉前序渠道已消耗的仓内对。
 * @param {object} ctx 计划上下文
 * @param {object} mg 快照 merge 段
 * @returns {{availSrc:number,pairs:number,consumed:number,availPairs:number,pairable:number,flexible:number}}
 */
function metrics(ctx, mg) {
  var rawElig = Math.max(0, Number(mg.srcEligible == null ? mg.srcCombat : mg.srcEligible) || 0);
  // 可配对实例与成对容量分开算：跨仓/图上落单实例仍算「可用兵」，但凑不成对
  var availSrc = rawElig;
  // 旧快照没有 srcPairs 时退回合计口径；新快照按同仓成对计
  var rawPairs =
    mg.srcPairs == null
      ? Math.floor(rawElig / 2)
      : Math.max(0, Math.floor(Number(mg.srcPairs) || 0));
  var pairs = rawPairs;
  if (typeof ctx.snap.protect === 'function') {
    var avail = Math.max(0, ctx.snap.protect(mg.srcArmyId));
    availSrc = Math.min(availSrc, avail);
    pairs = Math.min(pairs, Math.floor(avail / 2));
  }
  // 前序渠道（兵卡/下级训练）已计划消耗的仓内下级对要扣掉，避免同一批实例被重复计覆盖
  var consumed = Math.max(0, Number(ctx.mergeConsumed) || 0);
  var availPairs = Math.max(0, pairs - consumed);
  var srcWarehouse = Math.max(0, Number(mg.srcWarehouse) || 0);
  var mapPairs =
    mg.srcPairs == null
      ? pairs
      : Math.max(
          0,
          Math.floor(Number(mg.srcPairs) || 0) - Math.floor(Number(mg.srcStorePairs) || 0),
        );
  var flexible = Math.max(0, availSrc - srcWarehouse - 2 * mapPairs);
  return {
    availSrc: availSrc,
    pairs: pairs,
    consumed: consumed,
    availPairs: availPairs,
    pairable: availPairs * 2,
    flexible: flexible,
  };
}

/**
 * 合兵尚未轮到时给下级训练渠道的占位状态：只暴露现有可用源（kMerge=0，不推进 covered）。
 * @param {object} ctx 计划上下文
 * @returns {object|null} 合兵不可用/未就绪返回 null
 */
export function pendingState(ctx) {
  var mg = ctx.snap.merge;
  if (!mg) return null;
  if (mg.srcTier === 'thor' || mg.targetTier === 'thor') return null;
  if (!(mg.srcMaxLevel > 0)) return null;
  if (!(mg.srcLevel < mg.srcMaxLevel)) return null;
  if (!(mg.srcArmyId > 0)) return null;
  var m = metrics(ctx, mg);
  return {
    mg: mg,
    pairable: m.pairable,
    flexible: m.flexible,
    kMerge: 0,
    pending: true,
  };
}

/**
 * @param {object} ctx 计划上下文（plan/index.js 持有）
 * @returns {object[]} 渠道行
 */
export function evaluate(ctx) {
  ctx.mergeState = null;
  var mg = ctx.snap.merge;
  if (!mg) return [channel(KEY, 'skip', 'blocked', '合兵能力未就绪')];
  if (mg.srcTier === 'thor' || mg.targetTier === 'thor') {
    return [channel(KEY, 'skip', 'exact', '雷神规格不可合兵')];
  }
  if (!(mg.srcMaxLevel > 0)) {
    return [channel(KEY, 'skip', 'blocked', '合兵上限未知')];
  }
  if (!(mg.srcLevel < mg.srcMaxLevel)) {
    return [channel(KEY, 'skip', 'exact', '已达合兵上限')];
  }
  if (!(mg.srcArmyId > 0)) {
    return [channel(KEY, 'skip', 'exact', '无低一级规格')];
  }
  var m = metrics(ctx, mg);
  var availPairs = m.availPairs;
  var consumed = m.consumed;
  var remain = Math.max(0, ctx.need - ctx.covered);
  var kMerge = Math.min(remain, availPairs, MERGE_TICK_MAX);
  // 合成链：直接段不足且有更低级链时，按位置级联推演预计产出与本拍材料步
  var chain = kMerge < remain ? planChain(mg, ctx, remain) : null;
  if (chain && chain.outTarget <= kMerge) chain = null;
  var outTarget = Math.max(kMerge, chain ? chain.outTarget : 0);
  var steps = chain ? chain.steps : [];
  var use = kMerge > 0 || steps.length > 0;
  var why = '';
  if (!use) {
    if (!(remain > 0)) why = '缺口已被前序渠道覆盖';
    else if (consumed > 0) why = '合兵源已被前序渠道使用';
    else if (chain && chain.outTarget > 0) why = '合成链材料暂不足一对，等待上浮';
    else if (m.availSrc >= 2) why = '实例未同仓成对或已被跨槽目标保护';
    else why = '低一级可合实例不足 2';
  }
  var mc = channel(KEY, use ? 'use' : 'skip', outTarget > kMerge ? 'estimated' : 'exact', why);
  mc.take = use ? outTarget : 0;
  mc.cost = emptyCost();
  if (use) {
    mc.exec = {};
    if (kMerge > 0) mc.exec.merge = { srcArmyId: mg.srcArmyId, pairs: kMerge };
    if (steps.length) mc.exec.merges = steps;
    ctx.covered += outTarget;
    // 本渠道已消耗的既有对记入共享账本：后序兵卡/下级训练只看剩余源
    if (kMerge > 0) ctx.mergeConsumed = (Number(ctx.mergeConsumed) || 0) + kMerge;
  }
  // 供下级训练渠道折算的「可用源」口径：
  //   pairable = 已同仓成对的实例（跨仓零散件不算）；
  //   flexible = 图上落单实例，训练出的新兵落到图上后可与它 205 跨点成对。
  // 仓内落单件既凑不成 218 对、也无法与新兵同仓，直接排除。
  // 供下级训练渠道折算：pairable=已同仓成对实例，flexible=图上落单件（可与新兵 205 跨点成对）
  ctx.mergeState = {
    mg: mg,
    pairable: m.pairable,
    flexible: m.flexible,
    kMerge: kMerge,
  };
  return [mc];
}
