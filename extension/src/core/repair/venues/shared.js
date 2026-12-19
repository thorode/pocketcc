/**
 * 场地规划共用件：钻石/道具预算池、道具枚数折算、param 编码、reason 措辞。
 * 纯判据无副作用（预算池对象由调用方持有并就地扣减）。
 */
import { pickSpeedItem, speedItemNum } from '../../repair-math.js';

/**
 * 一轮决策的共享预算：
 *   gold  —— 钻石余额（自动循环按面板「钻石日上限」钳过；战备坞按军种执行不设预算，取未钳余额）
 *   h     —— 普通医院加速道具池 {si, left, items}（基地 + 战场抢修车间共用背包同一批行；
 *            items 是全部持有类型的剩余量，按批次选型后逐类型扣减，防同拍多笔超支）
 *   a     —— 无双医院加速道具池 {si, left}（专行 15100046）
 * 三池在 base/csb/ava 三个场地规划间共享投影，同拍多笔累计扣减防超支。
 * @param {object} snap 快照
 * @param {object} [intent] 战备坞按军种执行意图（有它则钻石用 snap.goldRaw，不吃日上限）
 * @returns {{gold:number, h:{si:object,left:number,items:Array<object>|null}|null, a:{si:object,left:number}|null}}
 */
export function makeBudget(snap, intent) {
  const h = snap.speedItem;
  const a = snap.avaSpeedItem;
  const gold = intent ? (Number.isFinite(snap.goldRaw) ? snap.goldRaw : 0) : Number(snap.gold) || 0;
  return {
    gold: gold,
    h: h
      ? {
          si: h,
          left: Math.max(Number(h.usable == null ? h.amount : h.usable) || 0, 0),
          items: Array.isArray(h.items)
            ? h.items.map(function (it) {
                return {
                  itemId: Number(it && it.itemId) || 0,
                  amount: Math.max(0, Number(it && it.amount) || 0),
                  secPerUse: Number(it && it.secPerUse) || 0,
                  useMax: Number(it && it.useMax) || 0,
                };
              })
            : null,
        }
      : null,
    a: a ? { si: a, left: Math.max(Number(a.amount) || 0, 0) } : null,
  };
}

/**
 * 钻石不足 reason（全场地共用同一措辞）。
 * @param {number} gold 可用钻石
 * @param {number} est 估算花费
 * @param {string} where 域标签
 * @returns {string}
 */
export function goldShortReason(gold, est, where) {
  return 'gold ' + gold + ' < estimate ' + est + ' (' + where + ')';
}

/**
 * 从候选池挑本批道具：优先「整批覆盖且溢出最少」的单类型（pickSpeedItem）；
 * 没有任何类型能整批覆盖时，退回覆盖量最大者做部分加速（保持旧单一池语义）。
 * 选中的类型在池内就地扣减，供同拍后续场地继续使用同一批剩余量。
 * @param {{si:object,left:number,items:Array<object>|null}} pool 道具池
 * @param {number} leftSec 本批剩余秒和
 * @returns {{num:number, si:object}|null}
 */
function pickPoolItem(pool, leftSec) {
  var items = Array.isArray(pool.items) && pool.items.length ? pool.items : null;
  if (items) {
    var hit = pickSpeedItem(items, leftSec);
    if (hit) {
      var found = null;
      for (var i = 0; i < items.length; i++) {
        if (items[i].itemId === hit.itemId) {
          found = items[i];
          break;
        }
      }
      if (found) {
        var held = found.amount;
        found.amount = Math.max(0, found.amount - hit.count);
        if (pool.si && Number(pool.si.itemId) === hit.itemId) {
          pool.left = Math.max(0, pool.left - hit.count);
        }
        return {
          num: hit.count,
          si: {
            itemId: hit.itemId,
            secPerUse: hit.secPerUse,
            useMax: hit.useMax,
            amount: held,
          },
        };
      }
    }
    // 无单类型可整批覆盖：取覆盖量最大者的部分加速（服务器按队列顺序贪心消耗时间池）
    var cover = null;
    var coverSec = -1;
    for (var j = 0; j < items.length; j++) {
      var it = items[j];
      if (!it || !(it.itemId > 0) || !(it.secPerUse > 0) || !(it.amount > 0)) continue;
      var usable = it.useMax > 0 ? Math.min(it.amount, it.useMax) : it.amount;
      var sec = usable * it.secPerUse;
      if (sec > coverSec) {
        cover = it;
        coverSec = sec;
      }
    }
    if (!cover) return null;
    var heldCover = cover.amount;
    var num = speedItemNum(leftSec, cover.secPerUse, cover.amount, cover.useMax);
    if (!(num > 0)) return null;
    cover.amount = Math.max(0, cover.amount - num);
    if (pool.si && Number(pool.si.itemId) === cover.itemId) {
      pool.left = Math.max(0, pool.left - num);
    }
    return {
      num: num,
      si: {
        itemId: cover.itemId,
        secPerUse: cover.secPerUse,
        useMax: cover.useMax,
        amount: heldCover,
      },
    };
  }
  var si = pool.si;
  var spu = Number(si && si.secPerUse) || 0;
  var n =
    spu > 0
      ? speedItemNum(leftSec, spu, pool.left, Number(si && si.useMax))
      : pool.left > 0
        ? 1
        : 0;
  if (!(n > 0)) return null;
  pool.left -= n;
  return { num: n, si: si };
}

/**
 * 从道具池取一次枚数：时间池折算（ceil(Σ剩余/para1)），受持有量与单次上限夹取；
 * para1 不可解时回退单枚，池空则 num=0。失败返回 {err} 供调用方记 reason（不发必拒的空包）。
 * @param {{si:object,left:number,items?:Array<object>|null}|null} pool 道具池
 * @param {number} leftSec 目标域在修剩余秒和
 * @returns {{num:number, si:object}|{err:string}}
 */
export function takeItem(pool, leftSec) {
  if (!pool) return { err: 'no hospital speed item in bag' };
  var picked = pickPoolItem(pool, leftSec);
  if (picked) return picked;
  return {
    err: 'item speed num=0 (leftSec ' + leftSec + '; left ' + pool.left + ')',
  };
}

/**
 * 815 ITEM_USE 的 param 编码（源码 SpeedCDPanel.hospitalUseItemSpeed + 真人成功样本实证）。
 * 本地全量：param 恒 `null`（实证 "0|0" 被服务器拒 s=3/item_124017）；本地单条 = 队列 id；
 * 跨服全量：指定兵种 `"1,"+armyType`、否则 `"1|0"`；跨服单条 `"1|"+queueId`。
 * @param {boolean} cross 是否跨服战场医院
 * @param {string|number|null} [queueId] 单条队列 id（不传=全量）
 * @param {number} [armyType] 跨服全量时限定兵种（-1/缺省=不限）
 * @returns {string|null} 本地全量返回 null（与成功样本逐键一致）
 */
export function itemSpeedParam(cross, queueId, armyType) {
  const qid = queueId == null ? '' : String(queueId);
  if (qid) return cross ? '1|' + qid : qid;
  if (!cross) return null;
  const type = Number(armyType);
  return type > 0 ? '1,' + type : '1|0';
}
