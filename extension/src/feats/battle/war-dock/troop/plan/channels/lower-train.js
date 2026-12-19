/**
 * 派生渠道：训练下级 · 合兵（免费立即完成 + 道具/钻石整批加速）。
 *
 * 仅当目标规格没有可直接训练的营地、且存在低一级规格营地时出现。先折算已有富余与免费练兵
 * 能带来的合兵数；缺口未尽时再用低一级营地付费练兵。付费段按渠道顺序分段：
 * 道具渠道先取「单一类型最少浪费」能整批覆盖的最大兵数，钻石渠道在剩余缺口/剩余资源上
 * 再取最大可覆盖兵数，剩余仍覆盖不了的只做 limited 展示。
 *
 * 时长已知时要求「整批即时完成」才升级为 use 行；账号的营地单兵时长
 * （BuildingData.TotalTime=proLastTime）只在有队列时由服务端下发，空队列营地不可知。
 * 时长未知但营地有队列容量且存在可用加速手段（道具池或钻石价目）时，同样升级为 use 行
 * （confidence=estimated）：执行侧先每营地下 1 单探针，按回执 proLastTime 投影整批秒数，
 * 池不够覆盖就按可覆盖批次裁剪撤单，保证不会留下慢队列。
 */
import { campsLeft, channel, emptyCost, paidTrial, trialCamps } from '../shared.js';
import { parseCooldownPrice, speedItemNum } from '../../../../../../core/repair-math.js';

export const KEY = 'trainLower';

function cloneSpent(s) {
  return {
    coin: Number(s && s.coin) || 0,
    oil: Number(s && s.oil) || 0,
    gold: Number(s && s.gold) || 0,
    items: Object.assign(Object.create(null), (s && s.items) || {}),
  };
}

/**
 * 队列容量试算：不依赖单兵时长，只按 max-cur、金币/油余额数能再排多少兵。
 * @param {object} camps camp.forArmy 快照
 * @param {number} maxTake 最多兵数
 * @returns {{take:number, coin:number, oil:number, timeUnknown:boolean, byCamp:Array<object>}|null}
 */
function capacityOf(camps, maxTake) {
  var list = ((camps && camps.list) || []).slice();
  // 已有队列的营地优先：执行侧 163 会连同整营地旧队列一起加速，先填这些营地才能把在产兵也盘活
  list.sort(function (a, b) {
    return (b && b.cur > 0 ? 1 : 0) - (a && a.cur > 0 ? 1 : 0);
  });
  var coin = camps && camps.coin != null ? Number(camps.coin) : null;
  var oil = camps && camps.oil != null ? Number(camps.oil) : null;
  var limit = Math.max(0, Math.floor(Number(maxTake) || 0));
  var take = 0;
  var totalCoin = 0;
  var totalOil = 0;
  var timeUnknown = false;
  var byCamp = [];
  for (var i = 0; i < list.length && take < limit; i++) {
    var c = list[i];
    if (!c || c.cur == null || c.max == null) continue;
    var cap = Math.max(0, Math.floor(Number(c.max) - Number(c.cur)));
    if (!(cap > 0)) continue;
    var pc = c.produceCoin == null ? 0 : Number(c.produceCoin) || 0;
    var po = c.produceOil == null ? 0 : Number(c.produceOil) || 0;
    if (pc > 0 && coin == null) continue;
    if (po > 0 && oil == null) continue;
    var units = 0;
    while (units < cap && take + units < limit) {
      if (pc > 0 && totalCoin + pc > coin) break;
      if (po > 0 && totalOil + po > oil) break;
      totalCoin += pc;
      totalOil += po;
      units++;
    }
    if (!(units > 0)) continue;
    if (!(Number(c.totalTime) > 0)) timeUnknown = true;
    take += units;
    byCamp.push({
      id: c.id,
      pos: c.pos,
      armyId: Number(c.prodArmyId) || 0,
      units: units,
    });
  }
  if (!(take > 0)) return null;
  return { take: take, coin: totalCoin, oil: totalOil, timeUnknown: timeUnknown, byCamp: byCamp };
}

/** @type {number} 205 单批实例上限 */
const MERGE_BATCH = 50;

/**
 * @param {object} ctx 计划上下文（merge 渠道已写入 mergeState，或由 plan/index.js 注入 pendingState）
 * @returns {object[]} 渠道行
 */
export function evaluate(ctx) {
  // 落兵点来源缺失（无双不可回城/刷新后未进过基地）：训练下级链路不参与，纯 205 合兵不受影响
  if (ctx.homeSpot === false) return [];
  var ms = ctx.mergeState;
  if (!ms) return [];
  // 合兵尚未轮到时（pendingState）本渠道先补的对会吃掉既有同仓对：记入 mergeConsumed 让后序合兵只看剩余
  var bookMerge = function (pairs) {
    if (!(ms.pending && pairs > 0)) return;
    var used = Math.min(Math.floor(pairs), Math.floor((Number(ms.pairable) || 0) / 2));
    if (used > 0) ctx.mergeConsumed = (Number(ctx.mergeConsumed) || 0) + used;
  };
  var directCamps = ctx.snap.camps;
  var directEmpty =
    !directCamps || !directCamps.ready || !directCamps.list || !directCamps.list.length;
  var lowerCamps = ctx.snap.lowerCamps;
  if (
    !directEmpty ||
    Math.max(0, ctx.need - ctx.covered) <= 0 ||
    !lowerCamps ||
    !lowerCamps.ready ||
    !lowerCamps.list ||
    !lowerCamps.list.length
  ) {
    return [];
  }
  var slotsLeft = Math.max(0, MERGE_BATCH - ms.kMerge);
  var gapLeft = Math.max(0, ctx.need - ctx.covered);
  var want = Math.max(0, Math.min(gapLeft, slotsLeft));
  if (!(want > 0)) {
    var why0 = slotsLeft <= 0 ? '本轮合兵批次已满' : '缺口已被前序渠道覆盖';
    return [channel(KEY, 'skip', 'exact', why0)];
  }
  var budget = ctx.freeLeft == null ? lowerCamps.freeBuild : ctx.freeLeft;
  // 训练下级是「合兵」的派生渠道，但练兵/加速消耗同样受「训练·道具/钻石加速」开关约束：
  // 开关关了就不许再走对应段，否则会出现未勾钻石却花钻石练下级兵（20261214 真机账单）。
  var off = ctx.off || {};
  var offItem = !!off.trainItem;
  var offGold = !!off.trainCoin;
  // 在产下级兵（State=2）只有被加速即时完成才谈得上「现在能合」：道具池或钻石价目至少一种可用时计入供给，
  // 直接把已有队列也算进补员数，避免重复生产（真机 20261212：8 个在产兵被重复训练，合完剩 8 个富余）。
  var canAccel = false;
  var pool = lowerCamps.speedItem;
  var itemName = pool && pool.name ? String(pool.name) : '';
  if (!offItem && pool && Number(pool.secPerUse) > 0) {
    var held = Number(pool.usable == null ? pool.amount : pool.usable) || 0;
    canAccel = held > 0;
  }
  if (
    !canAccel &&
    !offGold &&
    parseCooldownPrice(lowerCamps.cooldownPriceRaw) &&
    lowerCamps.gold != null
  ) {
    canAccel = true;
  }
  var inflight = canAccel ? Math.max(0, Number(ms.mg && ms.mg.srcProducing) || 0) : 0;
  // 可用源只认同仓成对实例 + 图上落单件；跨仓零散件凑不成对，不能拿来抵训练量
  var usable = Math.max(0, Number(ms.pairable) || 0) + Math.max(0, Number(ms.flexible) || 0);
  var needTrain = Math.max(0, 2 * (ms.kMerge + want) - usable - inflight);
  var now = ctx.snap.serverTime;
  var spent = cloneSpent(ctx.spent);

  // 第一段：免费立即完成 + 道具加速（trialCamps 内部先扣免费段资源再算付费段）；开关关闭整段不跑
  var lt = offItem ? null : trialCamps(campsLeft(lowerCamps, spent), needTrain, now, budget);
  var tFree = lt && lt.instant ? lt.instant.take : 0;
  if (tFree > 0) {
    spent.coin += Number(lt.instant.coin) || 0;
    spent.oil += Number(lt.instant.oil) || 0;
  }
  var qItem = lt && lt.item ? lt.item : null;
  var tItem = qItem ? qItem.take : 0;
  if (tItem > 0) {
    spent.coin += Number(qItem.coin) || 0;
    spent.oil += Number(qItem.oil) || 0;
    spent.items[qItem.itemId] = (spent.items[qItem.itemId] || 0) + qItem.itemCount;
    if (qItem.itemName) itemName = String(qItem.itemName);
  }

  // 第二段：钻石加速在剩余缺口/剩余资源上取最大可覆盖兵数（开关关闭不参与）
  var remainGold = Math.max(0, needTrain - tFree - tItem);
  var goldCamps = campsLeft(lowerCamps, spent);
  var goldPaid =
    !offGold && remainGold > 0
      ? paidTrial(goldCamps, remainGold, goldCamps.coin, goldCamps.oil, now || 0)
      : null;
  var qGold = goldPaid && goldPaid.gold ? goldPaid.gold : null;
  var tGold = qGold ? qGold.take : 0;
  if (tGold > 0) {
    spent.coin += Number(qGold.coin) || 0;
    spent.oil += Number(qGold.oil) || 0;
    spent.gold += Number(qGold.goldCost) || 0;
  }

  // 时长未知时 trialCamps 不估算付费量；容量口径仍能回答「当前还能排多少兵」
  var cap = capacityOf(
    campsLeft(lowerCamps, spent),
    Math.max(0, needTrain - tFree - tItem - tGold),
  );

  var mergesOf = function (trainUnits) {
    return Math.min(want, Math.floor((usable + inflight + trainUnits) / 2) - ms.kMerge);
  };
  // 免费段的合兵只归因于免费兵本身：在产队列的合兵留给后面的付费段，避免免费行虚增
  var mFree =
    tFree > 0
      ? Math.min(mergesOf(tFree), Math.max(0, Math.floor((usable + tFree) / 2) - ms.kMerge))
      : 0;
  var mItem = tItem > 0 ? Math.max(0, mergesOf(tFree + tItem) - mFree) : 0;
  var mGold = tGold > 0 ? Math.max(0, mergesOf(tFree + tItem + tGold) - mFree - mItem) : 0;
  var mExact = mFree + mItem + mGold;
  var tEstimate = tFree + tItem + tGold + (cap ? cap.take : 0);
  var mEst = Math.max(0, mergesOf(tEstimate));
  if (!(mEst > 0)) {
    var whyNo =
      (lt && lt.emptyReason) ||
      (lowerCamps.freeBuild < 0 ? '免费训练额度未就绪' : '营地队列/资源不足');
    var sc = channel(KEY, 'skip', 'exact', whyNo);
    sc.take = 0;
    return [sc];
  }
  if (needTrain <= 0) {
    // 在产队列/图上落单已够补：不重复下单，等加速执行把旧队列完成即可
    var nc = channel(
      KEY,
      'skip',
      'exact',
      inflight > 0
        ? '下级在产 ' + inflight + ' 兵，加速执行后即可合兵'
        : '已有可合源，等待合兵落地',
    );
    nc.take = mEst;
    if (ms.pending) {
      // 合兵尚未轮到时，既有同仓对留给后续合兵渠道执行并记账；
      // 本跳过行只保留在产/落单部分的覆盖，避免提前占用 mergeConsumed 让合兵渠道反被跳过
      var existingCap = Math.floor(Math.max(0, Number(ms.pairable) || 0) / 2);
      nc.take = Math.max(0, mEst - Math.min(mEst, existingCap));
    }
    ctx.covered += nc.take;
    return [nc];
  }

  // 两种训练加速都关了：剩余练兵量不参与（已有可合源的覆盖已在上面的分支记账）
  if (offItem && offGold) {
    return [channel(KEY, 'skip', 'exact', '训练加速渠道已关闭')];
  }

  // 时长未知（空队列营地）：按「探针回执核算」执行；
  // 加速手段至少要有一种（道具池或钻石价目 + 钻石余额）才可行，且对应开关必须打开。
  var unknownMode = '';
  if (!tFree && !tItem && !tGold && mEst > 0 && cap && cap.take > 0) {
    if (!offItem && pool && Number(pool.secPerUse) > 0 && Number(pool.amount) > 0) {
      unknownMode = 'item';
    } else if (
      !offGold &&
      parseCooldownPrice(lowerCamps.cooldownPriceRaw) &&
      lowerCamps.gold != null
    ) {
      unknownMode = 'gold';
    }
  }

  var out = [];
  // 执行侧要一并加速的在产营地（163 按营地整队生效）：旧队列不跟着扫掉，在产兵就进不了 205
  var sweep = [];
  if (inflight > 0) {
    for (var sw = 0; sw < lowerCamps.list.length; sw++) {
      var swc = lowerCamps.list[sw];
      if (swc && Number(swc.cur) > 0)
        sweep.push({ id: swc.id, armyId: Number(swc.prodArmyId) || 0 });
    }
  }
  var pushRow = function (key, pairs, train, coin, oil) {
    var ch = channel(key, 'use', 'exact', '');
    ch.take = pairs;
    ch.timeSec = 0;
    ch.cost = emptyCost();
    if (coin > 0) ch.cost.res['coin'] = coin;
    if (oil > 0) ch.cost.res['oil'] = oil;
    ch.exec = { train: train };
    if (pairs > 0) {
      ch.exec.merge = { srcArmyId: ms.mg ? ms.mg.srcArmyId : 0, pairs: pairs, afterTrain: true };
    }
    return ch;
  };
  if (tFree > 0) {
    ctx.freeLeft = budget != null && Number(budget) >= 0 ? Math.max(0, Number(budget) - tFree) : 0;
    var freeTrain = { mode: 'free', byCamp: (lt.instant && lt.instant.byCamp) || [] };
    var fc = pushRow(
      KEY,
      mFree,
      freeTrain,
      Number(lt.instant.coin) || 0,
      Number(lt.instant.oil) || 0,
    );
    out.push(fc);
  }
  if (tItem > 0) {
    var ic = pushRow(
      'trainLowerItem',
      mItem,
      {
        mode: 'item',
        byCamp: qItem.byCamp,
        itemId: qItem.itemId,
        itemCount: qItem.itemCount,
        sweep: sweep,
      },
      Number(qItem.coin) || 0,
      Number(qItem.oil) || 0,
    );
    ic.accelSec = qItem.timeSec;
    ic.cost.items[qItem.itemId] = qItem.itemCount;
    if (itemName) ic.cost.itemNames[qItem.itemId] = itemName;
    out.push(ic);
  }
  if (tGold > 0) {
    var gc = pushRow(
      'trainLowerGold',
      mGold,
      { mode: 'gold', byCamp: qGold.byCamp, goldCost: qGold.goldCost, sweep: sweep },
      Number(qGold.coin) || 0,
      Number(qGold.oil) || 0,
    );
    gc.accelSec = qGold.timeSec;
    gc.cost.gold = qGold.goldCost;
    out.push(gc);
  }
  if (unknownMode) {
    // 时长未知的可执行行：数量按容量试算，加速量与成本执行时按回执重算（confidence=estimated）
    var uk = unknownMode === 'item' ? 'trainLowerItem' : 'trainLowerGold';
    var uc = channel(uk, 'use', 'estimated', '单兵时长未知，执行时按首单回执核算');
    uc.take = Math.max(0, mEst - mExact);
    uc.timeSec = 0;
    uc.cost = emptyCost();
    // 容量口径的成本包含免费段已扣后的余额，避免与前面的行重复计账
    if (cap.coin > 0) uc.cost.res['coin'] = cap.coin;
    if (cap.oil > 0) uc.cost.res['oil'] = cap.oil;
    // 道具名先给出（用户至少要能看懂消耗的是哪个加速）；单兵时长已知时再预估算枚数，
    // 让「执行后才知道用了 39 个」提前到计划里显示。时长来源：上次回执学习值 / 在产队列。
    var estItemId = unknownMode === 'item' ? Number(pool.itemId) || 0 : 0;
    if (estItemId > 0) {
      if (itemName) uc.cost.itemNames[estItemId] = itemName;
      var perSec = Math.max(0, Number(lowerCamps.unitTime) || 0);
      var lcList = lowerCamps.list || [];
      if (!(perSec > 0)) {
        for (var lp = 0; lp < lcList.length; lp++) {
          var lcp = lcList[lp];
          if (lcp && Number(lcp.cur) > 0 && Number(lcp.totalTime) > 0) {
            perSec = Number(lcp.totalTime);
            break;
          }
        }
      }
      if (perSec > 0 && Number(pool.secPerUse) > 0) {
        var estSec = Math.max(0, cap.take) * perSec;
        for (var le = 0; le < lcList.length; le++) {
          var lce = lcList[le];
          var qty = lce ? Math.max(0, Number(lce.cur) || 0) : 0;
          if (!(qty > 0)) continue;
          estSec += qty * (Number(lce.totalTime) > 0 ? Number(lce.totalTime) : perSec);
        }
        var estN = speedItemNum(estSec, Number(pool.secPerUse), pool.amount, pool.useMax);
        if (estN > 0) uc.cost.itemEst[estItemId] = estN;
      }
    }
    uc.exec = {
      train: {
        mode: unknownMode,
        byCamp: cap.byCamp,
        timeUnknown: true,
        itemId: unknownMode === 'item' ? Number(pool.itemId) || 0 : 0,
        itemCount: 0,
        goldCost: 0,
        sweep: sweep,
      },
    };
    if (uc.take > 0) {
      uc.exec.merge = {
        srcArmyId: ms.mg ? ms.mg.srcArmyId : 0,
        pairs: uc.take,
        afterTrain: true,
      };
    }
    out.push(uc);
  }
  var mLeft = mEst - mExact;
  if (!unknownMode && mLeft > 0) {
    // 能排兵/能合兵但超出可整批加速的部分：只读展示覆盖数，不进入汇总、不可执行
    var why =
      tItem || tGold
        ? '本轮队列与加速池只够整批覆盖部分，剩余兵力按接力轮继续'
        : cap && cap.take > 0
          ? '单兵时长未就绪，可排 ' +
            (cap.take + tFree + tItem + tGold) +
            ' 兵；加速量按首单回执核算'
          : (lt && lt.emptyReason) || '营地队列/资源不足';
    var lc = channel('trainLowerPaid', 'limited', 'estimated', why);
    lc.take = mLeft;
    lc.timeSec = lt && lt.plain ? lt.plain.timeSec : 0;
    lc.cost = emptyCost();
    if (cap) {
      if (cap.coin > 0) lc.cost.res['coin'] = cap.coin;
      if (cap.oil > 0) lc.cost.res['oil'] = cap.oil;
    }
    out.push(lc);
  }
  var coveredNow = mFree + mItem + mGold + (unknownMode ? Math.max(0, mEst - mExact) : 0);
  if (coveredNow > 0) {
    ctx.covered += coveredNow;
    bookMerge(coveredNow);
  }
  // 已进入计划的训练消耗写回全局账本，后面的渠道（雷神等）只看剩余
  ctx.spent.coin = spent.coin;
  ctx.spent.oil = spent.oil;
  ctx.spent.gold = spent.gold;
  ctx.spent.items = spent.items;
  return out;
}
