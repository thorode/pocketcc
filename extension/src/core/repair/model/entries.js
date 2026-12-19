/**
 * 队列 → 单位条目（纯函数）：把三个场地的原始队列数组统一成「带军种/类型的条目」。
 *
 * 条目形状：
 *   wait      {id, key, orderId, armyId, arm, tier, repairCost?, estSec?, estSrc?}  —— state0 待修；key 是同拍去重令牌
 *             repairCost = 部队 Data.repair_cost 原串（普通兵无材料时缺席；雷神有材料时带上，供成本预估）
 *   repairing {id, armyId, arm, tier, left}          —— state1 在修；left = 剩余秒（serverTime 不可判定时 0）
 *
 * 分类注入 unitOf(orderId) → {arm,tier,armyId,f?,level?}：index 侧用 UserData.getArmyByArmyUuid 包一层 classifyUnit。
 * 待修时长注入 est(unit, queue) → {sec, src}|null（三级预估，见 repair/duration-model.js）：
 *   estSec=单兵预估秒、estSrc='server'|'learned'|'default'。不传 est 时不带这两个字段（既有单测形态不变）。
 * armyId = ARMY 规格 id（战备坞按军种执行时用它裁剪队列；0=部队对象缺失、不归任何规格）。
 * 战场抢修车间只收雷神：跨服队列取不到部队对象时按「雷神」兜底（classifyUnit 的 fallback），
 * 否则会被归成普通兵、从该场地「只修雷神」的可选集里漏掉。本地/无双兜底仍是「陆·普通」（不漏修普通兵）。
 */

/** @type {number} 本地伤兵队列在 OrderQueues 里的 type 值（源码 getOrderQueuesByType(1)） */
export const ORDER_TYPE_HEAL = 1;

/**
 * 受伤事件标记：数值取整、否则取串（令牌区分同槽再次受伤 vs 陈旧幻影）。
 * @param {number|string|null|undefined} v endTime / et
 * @returns {string}
 */
function markOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v)) : '';
  return v == null ? '' : String(v);
}

/** @param {*} v @returns {string} 十进制串（null → ''） */
function str(v) {
  return v == null ? '' : String(v);
}

/** 战场抢修车间兜底归类：拿不到部队对象按雷神（该场地只收雷神） */
const CSB_FALLBACK = { arm: 'land', tier: 'thor' };

/**
 * 本地待修条目（state0）：`type===1 && orderId!=="0" && state===0`。
 * @param {Array<object>|null} queues 本地 OrderQueues
 * @param {function(string):{arm:string,tier:string}} unitOf orderId → 分类
 * @param {function(object, object):({sec:number,src:string}|null)} [est] 待修时长预估
 * @returns {Array<{id:string, key:string, orderId:string, arm:string, tier:string}>}
 */
export function baseWaitEntries(queues, unitOf, est) {
  const out = [];
  if (!Array.isArray(queues)) return out;
  for (const q of queues) {
    if (!q || typeof q !== 'object') continue;
    if (Number(q.type) !== ORDER_TYPE_HEAL) continue;
    const orderId = str(q.orderId);
    if (!orderId || orderId === '0') continue;
    if (Number(q.state) !== 0) continue;
    const id = str(q.id);
    if (!id) continue;
    const u = unitOf(orderId);
    const e = {
      id,
      key: id + '#' + orderId + '#' + markOf(q.endTime),
      orderId,
      armyId: Number(u.armyId) || 0,
      arm: u.arm,
      tier: u.tier,
    };
    attachRepairCost(e, u);
    attachEst(e, est, u, q);
    out.push(e);
  }
  return out;
}

/**
 * 把四级预估挂到待修条目（仅正秒；未知不挂，消费方按未知处理）。
 * @param {object} entry 待修条目
 * @param {function(object, object):({sec:number,src:string}|null)} [est] 预估器
 * @param {object} unit 分类结果
 * @param {object} q 原始队列
 */
function attachEst(entry, est, unit, q) {
  if (typeof est !== 'function') return;
  const x = est(unit, q);
  if (!x || !(Number(x.sec) > 0)) return;
  entry.estSec = Math.ceil(Number(x.sec));
  entry.estSrc = x.src || 'estimate';
}

/**
 * 逐台修理材料（部队 `Data.repair_cost` 原串，普通兵为空、雷神非空）。
 * 只有能读到原串才挂字段，保持无材料条目的既有形状不变。
 * @param {object} entry 待修条目
 * @param {object} unit 分类结果（unitResolver 带 repairCost）
 */
function attachRepairCost(entry, unit) {
  const raw = unit && unit.repairCost;
  if (typeof raw === 'string' && raw) entry.repairCost = raw;
}

/**
 * 本地在修条目（state1；tolerate 缺失 type）。
 * @param {Array<object>|null} queues 本地 OrderQueues
 * @param {number} serverTime 服务器秒
 * @param {function(string):{arm:string,tier:string}} unitOf orderId → 分类
 * @returns {Array<{id:string, arm:string, tier:string, left:number}>}
 */
export function baseRepairEntries(queues, serverTime, unitOf) {
  const out = [];
  if (!Array.isArray(queues)) return out;
  const st = Number(serverTime) > 0 ? Number(serverTime) : 0;
  for (const q of queues) {
    if (!q || typeof q !== 'object') continue;
    if (q.type != null && Number(q.type) !== ORDER_TYPE_HEAL) continue;
    const orderId = str(q.orderId);
    if (!orderId || orderId === '0') continue;
    if (Number(q.state) !== 1) continue;
    const id = str(q.id);
    if (!id) continue;
    const u = unitOf(orderId);
    const left = st > 0 ? Math.max(0, (Number(q.endTime) || 0) - st) : 0;
    out.push({ id, armyId: Number(u.armyId) || 0, arm: u.arm, tier: u.tier, left });
  }
  return out;
}

/**
 * 跨服待修条目（1426 `queues[]` 里 st===0）。
 * @param {object|null} data 1426 应答载荷
 * @param {function(string):{arm:string,tier:string}} unitOf army uuid → 分类
 * @param {function(object, object):({sec:number,src:string}|null)} [est] 待修时长预估
 * @returns {Array<{id:string, key:string, armyId:number, arm:string, tier:string}>}
 */
export function csbWaitEntries(data, unitOf, est) {
  const out = [];
  const qs = data && data.queues;
  if (!Array.isArray(qs)) return out;
  for (const q of qs) {
    if (!q || typeof q !== 'object') continue;
    if (Number(q.st) !== 0) continue;
    const id = str(q.id);
    if (!id) continue;
    const army = str(q.army);
    const u = army ? unitOf(army) : CSB_FALLBACK;
    const e = {
      id,
      key: id + '#' + army + '#' + markOf(q.et),
      armyId: Number(u.armyId) || 0,
      arm: u.arm,
      tier: u.tier,
    };
    attachRepairCost(e, u);
    attachEst(e, est, u, q);
    out.push(e);
  }
  return out;
}

/**
 * 跨服在修条目（1426 `queues[]` 里 st>0；st 是开修 epoch）。
 * @param {object|null} data 1426 应答载荷
 * @param {number} serverTime 服务器秒
 * @param {function(string):{arm:string,tier:string}} unitOf army uuid → 分类
 * @returns {Array<{id:string, arm:string, tier:string, left:number}>}
 */
export function csbRepairEntries(data, serverTime, unitOf) {
  const out = [];
  const qs = data && data.queues;
  if (!Array.isArray(qs)) return out;
  const st = Number(serverTime) > 0 ? Number(serverTime) : 0;
  for (const q of qs) {
    if (!q || typeof q !== 'object') continue;
    if (!(Number(q.st) > 0)) continue;
    const id = str(q.id);
    if (!id) continue;
    const army = str(q.army);
    const u = army ? unitOf(army) : CSB_FALLBACK;
    const left = st > 0 ? Math.max(0, (Number(q.et) || 0) - st) : 0;
    out.push({ id, armyId: Number(u.armyId) || 0, arm: u.arm, tier: u.tier, left });
  }
  return out;
}

/**
 * 无双条目（6310 list）：state0 → wait、state1 → repairing（id 即部队 uuid）。
 * @param {Array<object>|null} list 6310 应答 list
 * @param {number} serverTime 服务器秒
 * @param {function(string):{arm:string,tier:string}} unitOf orderId → 分类
 * @param {function(object, object):({sec:number,src:string}|null)} [est] 待修时长预估（6310 自带 durationTime，优先取它）
 * @returns {{wait:Array<{id:string, orderId:string, arm:string, tier:string}>, repairing:Array<{id:string, arm:string, tier:string, left:number}>}}
 */
export function avaEntries(list, serverTime, unitOf, est) {
  const out = { wait: [], repairing: [] };
  if (!Array.isArray(list)) return out;
  const st = Number(serverTime) > 0 ? Number(serverTime) : 0;
  for (const q of list) {
    if (!q || typeof q !== 'object') continue;
    const orderId = str(q.orderId);
    if (!orderId || orderId === '0') continue;
    const id = str(q.id);
    if (!id) continue;
    const u = unitOf(orderId);
    const state = Number(q.state);
    const armyId = Number(u.armyId) || 0;
    if (state === 0) {
      const e = { id, orderId, armyId, arm: u.arm, tier: u.tier };
      attachRepairCost(e, u);
      attachEst(e, est, u, q);
      out.wait.push(e);
    } else if (state === 1) {
      const left = st > 0 ? Math.max(0, (Number(q.endTime) || 0) - st) : 0;
      out.repairing.push({ id, armyId, arm: u.arm, tier: u.tier, left });
    }
  }
  return out;
}

/** @param {Array<{left:number}>} entries 在修条目 @returns {number} 正剩余秒和 */
export function sumLeft(entries) {
  let total = 0;
  for (const e of entries) if (e.left > 0) total += e.left;
  return total;
}

/**
 * 合并「治疗落地后重读的跨服在修态」与本拍真正开修的队列。
 * 1427 应答不带队列回灌（对比本地 UpdateOrderQueues），新开修队列只能靠重读 1426 看见；
 * 重读失败或竞态尚未反映时，用计划里该队列的预估秒按「刚开修 = 整段剩余」兜底合成。
 * 同 id 以权威读为准；estSec 非正无从计枚数/估钻石，不合成（宁不加速也不乱烧）。
 * @param {Array<{id:string,armyId:number,arm:string,tier:string,left:number}>|null} crossRead 重读条目（null=读失败）
 * @param {Array<{id:string,armyId:number,arm:string,tier:string,estSec:number}>} opened 本拍实际开修条目
 * @param {Array<{id:string,armyId:number,arm:string,tier:string,left:number}>} [base] 读失败时保留的旧在修条目
 * @returns {Array<{id:string,armyId:number,arm:string,tier:string,left:number}>}
 */
export function mergeOpenedRepair(crossRead, opened, base) {
  const out = Array.isArray(crossRead) ? crossRead.slice() : (base || []).slice();
  const seen = new Set();
  for (const e of out) seen.add(String(e.id));
  for (const e of opened || []) {
    if (!e || !e.id || seen.has(String(e.id))) continue;
    if (!(Number(e.estSec) > 0)) continue;
    seen.add(String(e.id));
    out.push({
      id: String(e.id),
      armyId: Number(e.armyId) || 0,
      arm: e.arm,
      tier: e.tier,
      left: Math.ceil(Number(e.estSec)),
    });
  }
  return out;
}

/**
 * 待修条目的时长排序键（未知排最后）：战备坞按军种开修时与计划同一取法——
 * 只开「预计最早修完」的 healMax 条，保证同拍加速能覆盖刚开的队列。
 * @param {object} e 待修条目
 * @returns {number}
 */
export function waitEstKey(e) {
  const s = Number(e && e.estSec) || 0;
  return s > 0 ? s : Infinity;
}

/**
 * 是否雷神档：无双 6311/6312 的动作 kind 后缀按此分档。
 * @param {string} tier normal/thor
 * @returns {boolean}
 */
export function isThorBand(tier) {
  return tier === 'thor';
}
