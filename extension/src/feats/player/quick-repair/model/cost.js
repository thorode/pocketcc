/**
 * 修理/加速成本与折算（纯算术，无游戏态访问）。
 * 口径（钻石价目全部对齐源码 GameTimeTools.getCDGold，见下方 hospitalGoldCost）：
 *   - 医院钻石加速（本地/跨服）= 源码 `GetCDGold(s,!0)`：DATACONFIG 5031 医院三系数 `A|B|C` 阶梯价、封顶 1000；
 *   - 无双钻石 = 源码 `getAvaCureGoldByTime`：同价目线性 `p·C`、不封顶，再 × 模式倍率（键见 index.js AVA_GOLD_CFG）；
 *   - estimateGold 保留为 `getProfessionCDGold`（61017）原式，仅供非医院口径/单测引用，医院三场地不再使用；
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
 * 解析 DATACONFIG 5031 医院钻石价目串 `A|B|C`（源码 getCDGold 内 `_price_A_Hospital/_B_Hospital/_C_Hospital`，
 * 逐段 parseFloat、缺段保持 0）。空串/不可解返回 null（=无从判定，钻石分支跳过）。
 * 注：源码 getCDGold 对 5030（通用）与 5031（医院）两套价目按第 2 参 `o` 选择；医院加速恒走 5031。
 * @param {string|number|null|undefined} raw gameTools.getDataConfigData(5031) 原值
 * @returns {{a:number,b:number,c:number}|null}
 */
export function parseHospitalPrice(raw) {
  if (raw == null || raw === '') return null;
  const parts = String(raw).split('|');
  if (!parts.length) return null;
  return {
    a: Number(parts[0]) || 0,
    b: Number(parts[1]) || 0,
    c: Number(parts[2]) || 0,
  };
}

/**
 * 医院钻石加速估价（源码 GameTimeTools.getCDGold(t,o=true,a,i) 逐字；价目取 DATACONFIG 5031 三系数 A|B|C）：
 *   分钟 p=leftSec/60；
 *   本地/跨服（i=false，源码 `GetCDGold(s,!0)`）阶梯价：p<60→p·A；p<1440→60A+(p−60)B；否则 60A+1380B+(p−1440)C，
 *     并封顶 min(·,1000)（源码第 3 参 a 默认 true）；
 *   无双（i=true，getAvaCureGoldByTime 内 `GetCDGold(s,!0,!1,!0)`）线性价 p·C、**不封顶**（a=false）。
 * 价目缺失（null）或三系数皆 0 返回 0=无从判定（调用方跳过钻石分支，fail-closed；源码此时退化 max(1,·)=1，
 * 插件不做无依据扣减、宁停不漏）。真实扣费仍以服务器为准，本函数只作余额保守闸门。
 * @param {number} leftSec 在修剩余秒和
 * @param {{a:number,b:number,c:number}|null} price 5031 拆分价目（见 parseHospitalPrice）
 * @param {boolean} ava 是否无双线性口径
 * @returns {number} 估算钻石（≥1）；价目不可解返回 0
 */
export function hospitalGoldCost(leftSec, price, ava) {
  if (!price) return 0;
  const p = Number(leftSec) / 60;
  if (!(p > 0)) return 0;
  const a = Number(price.a) || 0;
  const b = Number(price.b) || 0;
  const c = Number(price.c) || 0;
  let u;
  if (ava) {
    u = p * c;
  } else if (p < 60) {
    u = p * a;
  } else if (p < 1440) {
    u = 60 * a + (p - 60) * b;
  } else {
    u = 60 * a + 1380 * b + (p - 1440) * c;
  }
  if (!(u > 0)) return 0;
  u = Math.ceil(u);
  if (!ava) u = Math.min(1000, u);
  return Math.max(1, u);
}

/**
 * 无双钻石估价（源码 SpeedCDPanel.getAvaCureGoldByTime 逐字）：医院线性基价（5031 第 3 段 C，无封顶）
 *   × 模式倍率 → floor、至少 1；倍率取不到按 1（源码 `||1`）。未建模 Legend buff 折扣项
 *   （源码 `t=max(t-floor(t·a),1)`，依赖 UserData.Buff 运行态）——估价仅偏高方向、保守，非逐字口径。
 * @param {number} leftSec 在修剩余秒和
 * @param {{a:number,b:number,c:number}|null} price 5031 医院价目（见 parseHospitalPrice）
 * @param {number} mult 模式倍率（DATACONFIG 1663543 等；≤0 按 1）
 * @returns {number} 估算钻石；价目不可解返回 0
 */
export function estimateAvaGold(leftSec, price, mult) {
  const base = hospitalGoldCost(leftSec, price, true);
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
