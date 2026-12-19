/**
 * 医院维修时长模型（纯内存原语，不 import 游戏/存储模块；落盘与回灌由 repair/index.js 负责）。
 *
 * 口径（运行时实证 + 源码对拍）：
 *   - 一个医院队列 = 一个兵，服务端 durationTime 即「这个兵从开修到修完」的整段秒数；
 *   - 单兵维修时长只取决于兵种等级，与军种（陆/海/空）、是否雷神无关；
 *     同等级的所有规格共用一份学习值（源码 `Data.repair_time` 亦按等级给值）。
 *
 * 三级预估（消费方 repair/index.js 按序取）：
 *   1. 服务端 durationTime（权威值）
 *   2. 同等级已学单兵时长（6310/220/1426 读数持续覆盖，最新样本生效）
 *   3. 未学到的等级按 8 小时兜底（用户决策；拿到真实值后自动被第 2 级替代）
 */

/** @type {number} 未学等级的单兵维修时长默认值（秒）：8 小时 */
export const DEFAULT_REPAIR_SEC = 28800;

/** @type {Object<string, number>} level → 已学单兵维修秒数（最新观测覆盖） */
var byLevel = Object.create(null);

/**
 * 记录一次单兵维修时长观测（同等级跨军种/雷神共用）。
 * @param {number} level 兵种等级
 * @param {number} sec 服务端整段时长（秒）
 * @returns {boolean} 样本是否变化（需要落盘）
 */
export function noteRepairSample(level, sec) {
  var lv = Math.round(Number(level) || 0);
  var s = Math.round(Number(sec) || 0);
  if (!(lv > 0) || !(s > 0)) return false;
  if (Number(byLevel[lv]) === s) return false;
  byLevel[lv] = s;
  return true;
}

/**
 * 取某等级已学的单兵时长。
 * @param {number} level 兵种等级
 * @returns {number} 0=尚无样本
 */
export function sampleOf(level) {
  return Number(byLevel[Math.round(Number(level) || 0)]) || 0;
}

/**
 * 待修队列的单兵时长：已学值优先，未学到的等级按 8h 兜底。
 * @param {number} level 兵种等级
 * @returns {number} 0=等级未知（不猜）
 */
export function repairSecOf(level) {
  var lv = Math.round(Number(level) || 0);
  if (!(lv > 0)) return 0;
  return Number(byLevel[lv]) || DEFAULT_REPAIR_SEC;
}

/**
 * 从落盘对象回灌（只收正的有限数；不触发再次落盘）。
 * 旧版按 armyId 记的样本无法映射到等级，直接忽略（8h 兜底，读数会很快重新学）。
 * @param {object|null} data {levels:{level:sec}}
 */
export function hydrateDurationModel(data) {
  if (!data || typeof data !== 'object') return;
  var ls = data.levels;
  if (!ls || typeof ls !== 'object') return;
  for (var k in ls) {
    if (!Object.prototype.hasOwnProperty.call(ls, k)) continue;
    var v = Math.round(Number(ls[k]) || 0);
    var lv = Math.round(Number(k) || 0);
    if (lv > 0 && v > 0) byLevel[lv] = v;
  }
}

/**
 * 当前模型浅拷贝（落盘用）。
 * @returns {{levels:Object<string,number>}}
 */
export function durationModelSnapshot() {
  var out = Object.create(null);
  for (var lv in byLevel) out[lv] = byLevel[lv];
  return { levels: out };
}
