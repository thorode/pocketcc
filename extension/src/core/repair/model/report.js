/**
 * 维修拍消耗报告的队列级记账（开修 ∪ 加速完成 → 本轮修复台数）。
 *
 * 战备坞「修复台数」口径 = 本拍实际能修好的队列数：新开修（220/1427）只把兵送进维修，
 * 已在修队列靠 815/151/1428/6312 加速即时完成；两者按队列 id 去重取并集，
 * 既不会把「同拍开修+加速」算两次，也不会像旧口径只数开修、把纯加速完成算成 0。
 */

/** 加速类动作 kind 前缀（与 kinds.js 的 SPEED_* 命名一致） */
const SPEED_PREFIX = 'speed-';

/**
 * 加速动作覆盖的队列 id 集：逐队列动作取 dedup；全量动作取 coverIds（活跃 id 集），
 * 缺失时退回 pendingTokens（含剩余 0 的过期槽，仅作兜底）。
 * @param {object} act 已成功发送的动作
 * @returns {string[]}
 */
export function speedQueueIds(act) {
  if (!act || String(act.kind || '').indexOf(SPEED_PREFIX) !== 0) return [];
  var src = act.all ? act.coverIds || act.pendingTokens : act.dedup;
  return Array.isArray(src) ? src : [];
}

/**
 * 把队列 id 并入报告集合（去重；report.queues 惰性创建，JSON 友好）。
 * @param {object} report 当前拍的报告容器
 * @param {string[]} ids 队列 id 集
 */
export function addReportQueues(report, ids) {
  if (!report || !Array.isArray(ids) || !ids.length) return;
  var q = report.queues || (report.queues = Object.create(null));
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i];
    if (id != null && id !== '') q[String(id)] = 1;
  }
}

/**
 * 维修材料实扣记账：开修（220/1427）发包前后的资源余额差值并入 report.res。
 * 只认前后两次都读到的资源 id；并发进账（差值为负）或非数不计。
 * @param {object} report 当前拍的报告容器
 * @param {Object<string,number>|null} before 发包前持有量（resId → 数量）
 * @param {Object<string,number>|null} after 回执落定后持有量
 * @returns {number} 记录的资源类型数
 */
export function addReportMaterials(report, before, after) {
  if (!report || !before || !after) return 0;
  var res = report.res || (report.res = Object.create(null));
  var n = 0;
  for (var k in before) {
    if (!Object.prototype.hasOwnProperty.call(before, k)) continue;
    if (!Object.prototype.hasOwnProperty.call(after, k)) continue;
    var d = Math.round(Number(before[k]) - Number(after[k]));
    if (!(d > 0)) continue;
    res[k] = (Number(res[k]) || 0) + d;
    n++;
  }
  return n;
}

/**
 * 报告收尾：由队列集合得出本轮修复台数（写入 report.repaired）。
 * @param {object} report 当前拍的报告容器
 * @returns {number}
 */
export function settleReportRepaired(report) {
  if (!report) return 0;
  var q = report.queues || {};
  var n = 0;
  for (var k in q) if (Object.prototype.hasOwnProperty.call(q, k)) n++;
  report.repaired = n;
  return n;
}
