/**
 * player/armory-material · 纯判据层（选料 + 均匀补产；无浏览器全局、无游戏符号，单测直驱）。
 *
 * 四块：
 *   ① buildMaterialOptions：把 ITEM 表可生产行（type=85 & quality=1）转成 multiopts 的 {value,label} 选项，
 *      label 由调用方注入的 labelOf(rawName,id) 解析（l10n 翻译 / 兜底），按 id 升序去重。
 *   ② resolveSelection：勾选归一（与当前可生产集求交）——null=未勾选（调用方回退全自动）、
 *      []=勾了但全部不可生产（不静默放大，调用方跳过排产并告警）、否则=有效勾选（保勾选顺序、去重）。
 *   ③ pickFromSelected：在有效勾选集合里，选出下一槽该产的基础料 id——
 *      按「家族归一持有 + 在途队列投影（该料排队条数 × 每单产量）」取最小者（自动均衡勾选的几种），
 *      并列按 id 升序定序（确定性）。集合为空返回 null（无候选可产）。
 *   ④ planCompose：同家族逐级 4→1 合成计划，累计到目标品质即停（紫不熔橙）。
 */

/**
 * 可生产基础料行 → multiopts 选项。
 * @param {Array<{id:*, name?:string}>} rows ITEM 表行（getTableByKey type=85 quality=1 结果）
 * @param {(rawName:string, id:number)=>string} [labelOf] 名称解析（缺省「材料 <id>」）
 * @returns {Array<{value:number, label:string}>} 按 value 升序去重的选项
 */
export function buildMaterialOptions(rows, labelOf) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = Number(r && r.id);
    if (!(id > 0) || seen.has(id)) continue;
    seen.add(id);
    const rawName = r && r.name != null ? String(r.name) : '';
    const label = (typeof labelOf === 'function' && labelOf(rawName, id)) || '材料 ' + id;
    out.push({ value: id, label: String(label) });
  }
  out.sort((a, b) => a.value - b.value);
  return out;
}

/**
 * 勾选归一：把用户勾选的 id 列表与当前可生产集求交，区分三种语义。
 * @param {number[]} want 用户勾选的基础料 id（configure 已滤掉非正数）
 * @param {number[]} allowed 当前可生产的基础料 id（producibleBases 全集）
 * @returns {number[]|null} null=未勾选（调用方回退全自动）；[]=勾了但全部不可生产（跳过排产）；
 *   否则=有效勾选（保勾选顺序、去重）
 */
export function resolveSelection(want, allowed) {
  const allow = new Set();
  for (const v of Array.isArray(allowed) ? allowed : []) {
    const id = Number(v);
    if (id > 0) allow.add(id);
  }
  const picked = [];
  let asked = false;
  for (const v of Array.isArray(want) ? want : []) {
    const id = Number(v);
    if (!(id > 0)) continue;
    asked = true;
    if (allow.has(id) && picked.indexOf(id) < 0) picked.push(id);
  }
  if (picked.length) return picked;
  return asked ? [] : null;
}

/**
 * 在「选中材料集合」里选出下一槽该产的基础料 id（取投影最稀缺者，并列按 id 升序）。
 * @param {number[]} selected 用户勾选的基础料 id（调用方应已过滤为当前可生产集）
 * @param {number[]} wait 当前生产队列（存的是基础料 id，含本轮已排入的投影）
 * @param {(baseId:number)=>number} scoreOf 家族归一持有量（基础料等价单位；越高越不缺）
 * @param {number} perYield 每单产量（在途投影折算用）
 * @returns {number|null} 该排的基础料 id；选中为空返回 null
 */
export function pickFromSelected(selected, wait, scoreOf, perYield) {
  const list = [];
  for (const v of Array.isArray(selected) ? selected : []) {
    const id = Number(v);
    if (id > 0 && list.indexOf(id) < 0) list.push(id);
  }
  if (!list.length) return null;
  const queued = {};
  for (const v of Array.isArray(wait) ? wait : []) {
    const id = Number(v);
    if (id > 0) queued[id] = (queued[id] || 0) + 1;
  }
  const py = Number(perYield) > 0 ? Number(perYield) : 1;
  let best = null;
  let bestScore = Infinity;
  for (const b of list) {
    const hold = typeof scoreOf === 'function' ? Number(scoreOf(b)) || 0 : 0;
    const score = hold + (queued[b] || 0) * py;
    if (score < bestScore || (score === bestScore && (best == null || b < best))) {
      bestScore = score;
      best = b;
    }
  }
  return best;
}

/**
 * 某家族从低到高的合成计划：逐级 4→1（ratio 缺省 4），把合成产出的数量回填到下一级再算，
 * 直到品质达到 targetQuality（含）为止**不再合成该级**（即紫色=4 时只合成 1/2/3 级、熔到紫就停，不熔成金）。
 * @param {Array<{id:number, quality:number, amount:number, ratio:number}>} tiers 同家族各级 {id,品质,持有量,合成比}
 * @param {number} targetQuality 目标品质（compose 时跳过 quality>=该值的级；紫色=4）
 * @returns {Array<{itemId:number, num:number}>} 按品质升序的合成步骤（num=合成次数）；空=无可合
 */
export function planCompose(tiers, targetQuality) {
  const list = (Array.isArray(tiers) ? tiers : [])
    .map((t) => ({
      id: Number(t && t.id),
      quality: Number(t && t.quality),
      amount: Number(t && t.amount) || 0,
      ratio: Number(t && t.ratio) > 0 ? Number(t.ratio) : 4,
    }))
    .filter((t) => t.id > 0 && Number.isFinite(t.quality))
    .sort((a, b) => a.quality - b.quality);
  const tgt = Number(targetQuality);
  const steps = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (Number.isFinite(tgt) && t.quality >= tgt) break; // 目标级（紫）及以上不再合成
    const times = Math.floor(t.amount / t.ratio);
    if (times <= 0) continue;
    steps.push({ itemId: t.id, num: times });
    if (list[i + 1]) list[i + 1].amount += times; // 产出的高级料回填，参与下一级合成
  }
  return steps;
}
