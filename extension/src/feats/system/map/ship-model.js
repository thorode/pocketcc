/**
 * 夺宝飞船纯查询模型（全局地图 feat 私有）。
 *
 * 协议事实来自《夺宝飞船开始时间推算分析》：
 *   - 901 pointType=133 的 extData.marchId 是 64 位雪花 ID，全链路只按字符串/BigInt 处理；
 *   - 外来本区飞船 = pointType 133 && k==本服 sid && extData.fSid!=本服 sid；
 *   - hideEndTime 用于列表隐身结束后的裁剪。
 */
export const TREASURE_SHIP_POINT_TYPE = 133;
export const SHIP_EPOCH_MS = 1500825600000n;

/**
 * Int64/Long/数字串 → 十进制字符串。裸 {_low,_high} 用 BigInt 拼装，绝不经过 Number。
 * @param {*} value
 * @returns {string}
 */
export function int64String(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'object') {
    if (value._low != null && value._high != null) {
      try {
        const low = BigInt.asUintN(32, BigInt(value._low));
        const high = BigInt.asUintN(32, BigInt(value._high));
        return ((high << 32n) | low).toString();
      } catch (_) {
        return '';
      }
    }
    if (value.low != null && value.high != null) {
      try {
        const low = BigInt.asUintN(32, BigInt(value.low));
        const high = BigInt.asUintN(32, BigInt(value.high));
        return ((high << 32n) | low).toString();
      } catch (_) {
        return '';
      }
    }
    try {
      const s = String(value);
      return s === '[object Object]' ? '' : s;
    } catch (_) {
      return '';
    }
  }
  return String(value);
}

/**
 * 雪花 ID → 创建时间（ms）：t0 = (id >> 24) + 1500825600000。
 * @param {*} id
 * @returns {number} 0=无法解码
 */
export function decodeShipStartMs(id) {
  const s = int64String(id);
  if (!/^\d+$/.test(s)) return 0;
  try {
    const ms = Number((BigInt(s) >> 24n) + SHIP_EPOCH_MS);
    return Number.isFinite(ms) && ms > 946684800000 && ms < 4102444800000 ? ms : 0;
  } catch (_) {
    return 0;
  }
}

/**
 * 取 133 点飞船扩展字段。完整应答用 extData，增量点历史上用过 m。
 * @param {object} point
 * @returns {object}
 */
export function shipExtData(point) {
  if (!point || typeof point !== 'object') return {};
  const ext = point.extData;
  if (ext && typeof ext === 'object') return ext;
  const m = point.m;
  return m &&
    typeof m === 'object' &&
    (m.marchId != null || m.fSid != null || m.hideEndTime != null)
    ? m
    : {};
}

/**
 * 外来本区飞船判据（本服 sid 必须由调用方实时提供，不能拿视角服号代替）。
 * @param {object} point 901 点位
 * @param {number|string} selfSid 当前本服 sid
 * @returns {boolean}
 */
export function isIncomingLocalShip(point, selfSid) {
  if (!point || Number(point.pointType) !== TREASURE_SHIP_POINT_TYPE) return false;
  const self = Number(selfSid) || 0;
  if (!self || Number(point.k) !== self) return false;
  const ext = shipExtData(point);
  const from = Number(ext.fSid) || 0;
  return from > 0 && from !== self;
}

/** 进入本区 → 首轮开始（R1）实测 40~46s，取中位 40s。 */
export const ENTRY_TO_R1_MS = 40000;
/** 无 21380 绑定时「创建 → 首轮开始」粗估：组建等待中位 ~49s + 飞行 40s。 */
export const SHIP_PREP_MS = 90000;
/** 每轮时长中位 / 快 / 慢（实测 38~61s），用于输出轮次区间。 */
export const ROUND_D_MS = 50000;
export const ROUND_D_FAST_MS = 38000;
export const ROUND_D_SLOW_MS = 61000;
export const ROUND_MAX = 10;
/** 21380 账本条数上限内「最早进入可早于 t0 的最大间隔」：实测 t0→进入 p90=110s、max=442s，留余量取 10min。 */
export const ENTRY_MAX_AGE_MS = 600000;

/**
 * 从同 sid 的 21380 进入账本中挑出这艘船的全部候选进入时刻：
 * 只接受「晚于创建 t0、且距 t0 不超过 ENTRY_MAX_AGE_MS」的推送。
 * 同 sid 15 分钟内并非不可能出现第二艘外来船（实测 0/35 只是样本事实），
 * 因此不合并时间接近的候选（仅同毫秒重推去重）：候选多于一条时交由上层并行展示多个预估轮次。
 * @param {number[]} entryTimes 同 sid 的 21380 接收时刻（ms，乱序可）
 * @param {number} t0 飞船创建时刻（雪花解码，ms）
 * @returns {number[]} 候选进入时刻（ms，去重后升序）；[]=无法绑定
 */
export function pickShipEntries(entryTimes, t0) {
  if (!Array.isArray(entryTimes) || !entryTimes.length || !t0) return [];
  const seen = new Set();
  const out = [];
  for (const ts of entryTimes) {
    const t = Number(ts) || 0;
    if (t < t0 || t - t0 > ENTRY_MAX_AGE_MS || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out.sort((a, b) => a - b);
}

/**
 * 轮次推算：优先 139 到达（arrive+1s）；否则每个 21380 候选各推一条（entry+40s）；
 * 都无则退化为「创建 + 90s」粗估。按 D=38/50/61s 三个节奏输出区间。
 * 返回数组：候选多于一条时上层需并列展示多个预估（同 sid 多船歧义）。
 * @param {{arriveTs?:number,entryTsList?:number[],t0?:number}} anchor
 * @param {number} [nowMs]
 * @returns {Array<{r:number,lo:number,hi:number,src:'arrive'|'entry'|'snow',r1:number}>}
 */
export function estimateShipRounds(anchor, nowMs) {
  const a = anchor || {};
  const now = Number(nowMs) || Date.now();
  const at = (r1) => (d) => Math.min(ROUND_MAX, Math.max(1, 1 + Math.floor((now - r1) / d)));
  const make = (r1, src) => {
    const r = at(r1);
    return { r: r(ROUND_D_MS), lo: r(ROUND_D_SLOW_MS), hi: r(ROUND_D_FAST_MS), src, r1 };
  };
  if (Number(a.arriveTs) > 0) return [make(Number(a.arriveTs) + 1000, 'arrive')];
  const list = Array.isArray(a.entryTsList) ? a.entryTsList : [];
  const out = [];
  const seen = new Set();
  for (const ts of list) {
    const t = Number(ts) || 0;
    if (t <= 0 || seen.has(t)) continue;
    seen.add(t);
    out.push(make(t + ENTRY_TO_R1_MS, 'entry'));
  }
  if (out.length) return out;
  if (Number(a.t0) > 0) return [make(Number(a.t0) + SHIP_PREP_MS, 'snow')];
  return [];
}
