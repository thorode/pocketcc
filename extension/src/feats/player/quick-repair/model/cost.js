/**
 * 修理/加速成本与折算（纯算术，无游戏态访问）。
 * 口径：
 *   - 钻石加速 = `ceil(剩余秒/60 × DATACONFIG 61017)`，至少 1（源码 getProfessionCDGold 同式）；
 *   - 无双钻石 = 上式基价 × 模式倍率、至少 1（源码 getAvaCureGoldByTime，倍率键见 index.js AVA_GOLD_CFG）；
 *   - 道具加速 = `min(ceil(Σ剩余秒/单枚秒数), 持有量, useMax)`：服务器把 amount 当时间池、按队首贪心消耗，
 *     故 ceil 即「刚好修完全部在修」的最小枚数（实证见 quick-repair/index.js 头部 815 条目）；
 *   - 修理材料 = 部队 `repair_cost`（`"resId|amount,…"`）。首包不做持有量闸门（材料视为充足）；
 *     仅当服务器以「资源不足」整批拒绝后，才用 repair_cost 裁剪可负担子集重发（见 parseResourceShort/affordableUnits/affordablePrefix）。
 */

/**
 * 钻石估价（`ceil(秒/60 × 每分钟价)`，至少 1）。
 * @param {number} leftSec 在修剩余秒和
 * @param {number} ratePerMin DATACONFIG 61017（每分钟钻石价）
 * @returns {number} 估算钻石；rate 不可用（≤0）或 leftSec≤0 时返回 0（=无从判定/无需加速）
 */
export function estimateGold(leftSec, ratePerMin) {
  const rate = Number(ratePerMin) || 0;
  if (!(rate > 0) || !(leftSec > 0)) return 0;
  return Math.max(1, Math.ceil((leftSec / 60) * rate));
}

/**
 * 无双钻石估价：普通口径基价 × 模式倍率、至少 1（源码 `||1` 同口径）。
 * @param {number} leftSec 在修剩余秒和
 * @param {number} ratePerMin DATACONFIG 61017
 * @param {number} mult 模式倍率（DATACONFIG 1663543 等；≤0 按 1）
 * @returns {number} 估算钻石；rate 不可用返回 0
 */
export function estimateAvaGold(leftSec, ratePerMin, mult) {
  const base = estimateGold(leftSec, ratePerMin);
  if (!base) return 0;
  const m = Number(mult) > 0 ? Number(mult) : 1;
  return Math.max(1, Math.floor(base * m));
}

/**
 * 道具加速枚数：num = min(ceil(leftSec/secPerUse), 持有量, useMax)，useMax≤0 视为不设限。
 * @param {number} leftSec 在修剩余秒和
 * @param {number} secPerUse 单枚缩短秒数（ITEM 行 para1）
 * @param {number} held 持有枚数
 * @param {number} useMax 单次枚数上限（≤0=不限）
 * @returns {number} 0 = 不发（单枚秒数不可解/无剩余/无持有）
 */
export function speedItemNum(leftSec, secPerUse, held, useMax) {
  const spu = Number(secPerUse);
  if (!(spu > 0) || !(leftSec > 0)) return 0;
  let n = Math.ceil(leftSec / spu);
  const h = Math.floor(Number(held)) || 0;
  if (n > h) n = h;
  const cap = Number(useMax);
  if (cap > 0 && n > cap) n = Math.floor(cap);
  return n > 0 ? n : 0;
}

/**
 * 解析一条部队 `repair_cost`（游戏/竞品同格式：`"resId|amount,resId|amount"`）。
 * @param {string|number|null|undefined} cost army.Data.repair_cost
 * @returns {Array<{resId:number, amount:number}>} 非正/非法片段忽略；空串返回 []
 */
export function parseRepairCost(cost) {
  const out = [];
  if (typeof cost !== 'string' || !cost) return out;
  const parts = cost.split(',');
  for (const part of parts) {
    const kv = part.split('|');
    if (kv.length < 2) continue;
    const resId = Math.floor(Number(kv[0]));
    const amount = Math.floor(Number(kv[1]));
    if (!(resId > 0) || !(amount > 0)) continue;
    out.push({ resId, amount });
  }
  return out;
}

/**
 * 汇总一批单位的总材料成本（按 resId 累加）——材料充足模式下只用于日志/统计。
 * @param {Array<Array<{resId:number,amount:number}>|null>} costs 各单位 parseRepairCost 结果
 * @returns {Object<string, number>} resId → 总消耗
 */
export function sumCosts(costs) {
  const acc = Object.create(null);
  if (!Array.isArray(costs)) return acc;
  for (const items of costs) {
    if (!Array.isArray(items)) continue;
    for (const it of items) {
      acc[it.resId] = (acc[it.resId] || 0) + it.amount;
    }
  }
  return acc;
}

/**
 * 解析「资源不足」业务拒绝串：`<文案键>,<have>,<need>`（如 `resource_123001,49201.0,9297946.0`，
 * 译文 `ResourceNotEnough Have {0} ,Need {1}`；`resource_123001` 是 l10n 文案键而非资源 id）。
 * 仅认「字母开头的键 + 两个数值」三段原文形态；JSON/其他拒绝键返回 null。
 * @param {string} raw rejectText(ret) 原文（被拒态 data 本就是裸文本键，不是 JSON）
 * @returns {{have:number, need:number}|null}
 */
export function parseResourceShort(raw) {
  if (typeof raw !== 'string') return null;
  const parts = raw.split(',');
  if (parts.length !== 3) return null;
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(parts[0].trim())) return null;
  const have = Number(parts[1]);
  const need = Number(parts[2]);
  if (!Number.isFinite(have) || !Number.isFinite(need)) return null;
  if (!(have >= 0) || !(need > have)) return null;
  return { have, need };
}

/**
 * 整批成本均一时，按服务器自报 Have/Need 线性折算可负担台数：`floor(count × have / need)`，
 * 钳在 [0, count]（服务端价权威、含其结算折扣，实证比客户端 repair_cost 低约 24%）。
 * @param {number} count 批内单位数
 * @param {number} have 服务器自报持有量
 * @param {number} need 服务器自报批总需求
 * @returns {number} 可修台数；参数不可用返回 0
 */
export function affordableUnits(count, have, need) {
  const c = Math.floor(Number(count)) || 0;
  const h = Number(have);
  const n = Number(need);
  if (!(c > 0) || !(h > 0) || !(n > 0)) return 0;
  return Math.max(0, Math.min(c, Math.floor((c * h) / n)));
}

/**
 * 非均一成本批的保守裁剪：按原顺序逐台累计，全部资源持有量都装得下才继续（客户端价是上界）。
 * @param {Array<Array<{resId:number, amount:number}>>} costs 逐台 parseRepairCost 结果
 * @param {Object<string, number>} held resId → 持有量（仅 ResourceType 枚举可判定）
 * @returns {number|null} 可负担前缀台数；任一资源不可判定返回 null（调用方放弃裁剪）
 */
export function affordablePrefix(costs, held) {
  if (!Array.isArray(costs) || !held) return null;
  const used = Object.create(null);
  let k = 0;
  for (const one of costs) {
    const add = Object.create(null);
    for (const c of Array.isArray(one) ? one : []) {
      add[String(c.resId)] = (add[String(c.resId)] || 0) + c.amount;
    }
    for (const id in add) {
      const h = held[id];
      if (typeof h !== 'number' || !Number.isFinite(h)) return null;
      if ((used[id] || 0) + add[id] > h) return k;
    }
    for (const id in add) used[id] = (used[id] || 0) + add[id];
    k++;
  }
  return k;
}
