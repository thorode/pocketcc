/**
 * core/repair-math.js —— 修理成本 / 免费额度 / 加速折算的纯算术底座（无游戏态访问、无副作用）。
 *
 * 定位：收口 quickRepair 与战备坞（补员计划）共用的纯判据。此前只存在于
 * feats/player/quick-repair/model/{cost,quota}.js，战备坞做补员试算时若各抄一份，
 * 免费额度口径与钻石价目必然漂移，故下沉 core 单一真相。
 *
 * 口径（钻石价目全部对齐源码 GameTimeTools.getCDGold，见下方 hospitalGoldCost）：
 *   - 医院钻石加速（本地/跨服）= 源码 `GetCDGold(s,!0)`：DATACONFIG 5031 医院三系数 `A|B|C` 阶梯价、封顶 1000；
 *   - 无双钻石 = 源码 `getAvaCureGoldByTime`：同价目线性 `p·C`、不封顶，再 × 模式倍率（键见 core/repair/index.js AVA_GOLD_CFG）；
 *   - estimateGold 保留为 `getProfessionCDGold`（61017）原式，仅供非医院口径/单测引用，医院三场地不再使用；
 *   - 道具加速 = `min(ceil(Σ剩余秒/单枚秒数), 持有量, useMax)`：服务器把 amount 当时间池、按队首贪心消耗，
 *     故 ceil 即「刚好修完全部在修」的最小枚数（实证见 core/repair/index.js 头部 815 条目）；
 *   - 修理材料 = 部队 `repair_cost`（`"resId|amount,…"`）。首包不做持有量闸门（材料视为充足）；
 *     仅当服务器以「资源不足」整批拒绝后，才用 repair_cost 裁剪可负担子集重发（见 parseResourceShort/affordableUnits/affordablePrefix）。
 *
 * 免费额度（1785 GET_QUICK_REPARE_INFO 应答投影）：
 *   应答形态（实录）：`{common_max,common_use, landThor_max/use, navyThor_max/use, airThor_max/use,
 *     thor_max/use, ret:[{id:10001|10002|10003, num}]}`。
 *   池位：普通兵 1 池（common）；雷神按军种 3 池（landThor/navyThor/airThor）+ 合计池（thor）。
 *   `ret[].id` 是额度来源（rapid_repair 表）：10001 英雄107（普通全兵种）、10002 职业「超级修理」、
 *   10003 英雄321（雷神·空军）——只作日志归因，不参与发包决策。
 *   注意：普通兵超出免费额度只是排队耗时、不扣材料（repair_cost 全空）；雷神线无免费额度时直接吃材料。
 *
 * 依赖方向：core 叶子模块，只被 feats 引用，自身不 import 任何模块。
 */

/** @type {Object<number, string>} rapid_repair 来源 id → 语义（日志归因用） */
export const RAPID_REPAIR_SOURCE = {
  10001: 'hero107',
  10002: 'career_8005000',
  10003: 'hero321',
};

// ── 免费额度 ──────────────────────────────────────────────────────────

/**
 * 1785 应答 → 免费额度视图。
 * @param {object|null} info 1785 应答载荷
 * @returns {{ok:boolean, commonMax:number, commonUse:number, commonFreeLeft:number, thorMax:number, thorUse:number, thorFreeLeft:number, landThorFreeLeft:number, navyThorFreeLeft:number, airThorFreeLeft:number, groupNum:Object<number,number>}|null}
 */
export function parseQuota(info) {
  if (!info || typeof info !== 'object') return null;
  if (typeof info.common_max !== 'number' && typeof info.common_use !== 'number') return null;
  const commonMax = Number(info.common_max) || 0;
  const commonUse = Number(info.common_use) || 0;
  const thorMax = Number(info.thor_max) || 0;
  const thorUse = Number(info.thor_use) || 0;
  const groupNum = Object.create(null);
  if (Array.isArray(info.ret)) {
    for (const r of info.ret) {
      if (!r || typeof r !== 'object') continue;
      const id = Number(r.id) || 0;
      if (id) groupNum[id] = Number(r.num) || 0;
    }
  }
  const left = (maxKey, useKey) =>
    Math.max(0, (Number(info[maxKey]) || 0) - (Number(info[useKey]) || 0));
  return {
    ok: true,
    commonMax,
    commonUse,
    commonFreeLeft: Math.max(0, commonMax - commonUse),
    thorMax,
    thorUse,
    thorFreeLeft: Math.max(0, thorMax - thorUse),
    landThorFreeLeft: left('landThor_max', 'landThor_use'),
    navyThorFreeLeft: left('navyThor_max', 'navyThor_use'),
    airThorFreeLeft: left('airThor_max', 'airThor_use'),
    groupNum,
  };
}

/**
 * 指定类型的免费额度剩余：普通兵取 common 池，雷神两点取对应军种的雷神池；军种缺失回退合计池。
 * @param {object|null} quota parseQuota 产物
 * @param {string} tier normal/thor
 * @param {string} arm land/navy/air
 * @returns {number} 剩余额度；quota 缺失返回 0
 */
export function freeLeftFor(quota, tier, arm) {
  if (!quota) return 0;
  if (tier === 'normal') return quota.commonFreeLeft || 0;
  if (arm === 'land') return quota.landThorFreeLeft || 0;
  if (arm === 'navy') return quota.navyThorFreeLeft || 0;
  if (arm === 'air') return quota.airThorFreeLeft || 0;
  return quota.thorFreeLeft || 0;
}

/**
 * 免费额度是否覆盖全部待修（源码 getQuickRepairTipsType 的 AllCanRepair 判据，日志用）。
 * @param {object|null} quota parseQuota 产物
 * @param {number} waitN 待修单位数
 * @returns {boolean}
 */
export function allFreeCovered(quota, waitN) {
  return !!quota && !!quota.ok && Number(waitN) > 0 && quota.commonFreeLeft >= Number(waitN);
}

// ── 钻石 / 道具加速 ───────────────────────────────────────────────────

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
  return parseCooldownPrice(raw);
}

/**
 * 解析 DATACONFIG 5030 通用钻石价目串 `A|B|C`（源码 getCDGold 的 `_price_A/_price_B/_price_C`，
 * 逐段 parseFloat、缺段保持 0）。空串/不可解返回 null（=无从判定，钻石分支跳过）。
 * @param {string|number|null|undefined} raw gameTools.getDataConfigData(5030) 原值
 * @returns {{a:number,b:number,c:number}|null}
 */
export function parseCooldownPrice(raw) {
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
 * 通用冷却钻石加速估价（源码 GameTimeTools.getCDGold(t) 逐字；价目取 DATACONFIG 5030 三系数 A|B|C）：
 *   分钟 p=leftSec/60；p<60→p·A；p<1440→60A+(p−60)B；否则 60A+1380B+(p−1440)C；
 *   ceil、至少 1、封顶 1000（源码第 3 参 a 默认 true）。训练 `163` 金币加速按队列逐兵求和此价。
 * 价目缺失/三系数皆 0 返回 0=无从判定（调用方跳过金币分支，fail-closed）。
 * @param {number} leftSec 单条队列剩余秒
 * @param {{a:number,b:number,c:number}|null} price 5030 拆分价目（见 parseCooldownPrice）
 * @returns {number} 估算钻石（≥1）；价目不可解返回 0
 */
export function cooldownGoldCost(leftSec, price) {
  if (!price) return 0;
  const p = Number(leftSec) / 60;
  if (!(p >= 0)) return 0;
  const a = Number(price.a) || 0;
  const b = Number(price.b) || 0;
  const c = Number(price.c) || 0;
  let u;
  if (p < 60) u = p * a;
  else if (p < 1440) u = 60 * a + (p - 60) * b;
  else u = 60 * a + 1380 * b + (p - 1440) * c;
  if (!(a > 0 || b > 0 || c > 0)) return 0;
  u = Math.min(1000, Math.ceil(u));
  return Math.max(1, u);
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
 * 训练加速道具单类型选型（5 分钟/1 小时/8 小时同质，仅粒度不同）：
 * 对给定批次秒数，从候选里选「能整批覆盖且溢出秒数最少」的一种；同浪费取单枚秒数大的（少用枚数）。
 * @param {Array<{itemId:number, secPerUse:number, amount:number, useMax?:number, name?:string}>} items 候选道具池
 * @param {number} leftSec 本批需要加速的秒数
 * @returns {{itemId:number, count:number, secPerUse:number, useMax:number, name:string, waste:number}|null}
 *   null=没有一个候选能整批覆盖（枚数超持有/单次上限）
 */
export function pickSpeedItem(items, leftSec) {
  const sec = Math.max(0, Number(leftSec) || 0);
  const list = Array.isArray(items) ? items : [];
  let best = null;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it) continue;
    const spu = Number(it.secPerUse);
    const itemId = Number(it.itemId) || 0;
    const held = Math.floor(Number(it.amount)) || 0;
    if (!(spu > 0) || !(itemId > 0) || !(held > 0)) continue;
    const cap = Number(it.useMax);
    const n = Math.ceil(sec / spu);
    if (!(n > 0) || n > held) continue;
    if (cap > 0 && n > cap) continue;
    const waste = n * spu - sec;
    if (!best || waste < best.waste || (waste === best.waste && spu > best.secPerUse)) {
      best = {
        itemId: itemId,
        count: n,
        secPerUse: spu,
        useMax: cap > 0 ? cap : 0,
        name: it.name ? String(it.name) : '',
        waste: waste,
      };
    }
  }
  return best;
}

/**
 * 道具池单类型最大可覆盖秒数（取各候选 min(持有量, 单次上限) × 单枚秒数的最大值）。
 * @param {Array<{secPerUse:number, amount:number, useMax?:number}>} items 候选道具池
 * @returns {number} 0=池不可用
 */
export function speedItemCoverSec(items) {
  const list = Array.isArray(items) ? items : [];
  let best = 0;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it) continue;
    const spu = Number(it.secPerUse);
    const held = Math.floor(Number(it.amount)) || 0;
    if (!(spu > 0) || !(held > 0)) continue;
    const cap = Number(it.useMax);
    const n = cap > 0 ? Math.min(held, Math.floor(cap)) : held;
    if (n * spu > best) best = n * spu;
  }
  return best;
}

// ── 材料成本与资源不足裁剪 ────────────────────────────────────────────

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
