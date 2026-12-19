/**
 * 单兵训练时长缓存（等级口径）：101 应答 proLastTime / 营地 TotalTime 只在下单后才有，
 * 空队列营地的快照是 0。执行时把回执值按等级记住（并落盘），之后计划就能预估算加速道具枚数，
 * 而不是只在执行完才告诉用户「消耗了 39 个加速」。
 *
 * 口径：单兵建造时长只取决于兵种等级，与军种/雷神无关；未学到的等级按 8h 默认。
 * 纯内存原语，不 import 游戏/存储模块；落盘与回灌由 troop/index.js 负责。
 */

/** @type {number} 未学等级的单兵训练时长默认值（秒）：8 小时 */
export const DEFAULT_UNIT_SEC = 28800;

/** @type {Object<number,number>} level → 单兵秒数（与 163 折算同一口径） */
var byLevel = Object.create(null);

/**
 * 记录一次回执里的单兵时长（≤0 忽略）。
 * @param {number} level 兵种等级
 * @param {number} sec proLastTime / TotalTime
 */
export function learnUnitTime(level, sec) {
  var lv = Math.round(Number(level) || 0);
  var s = Number(sec) || 0;
  if (lv > 0 && s > 0) byLevel[lv] = s;
}

/**
 * 取该等级的单兵时长：已学值优先，未学到的等级按 8h 兜底。
 * @param {number} level 兵种等级
 * @returns {number} 0=等级未知（不猜）
 */
export function unitTimeOf(level) {
  var lv = Math.round(Number(level) || 0);
  if (!(lv > 0)) return 0;
  return Number(byLevel[lv]) || DEFAULT_UNIT_SEC;
}

/**
 * 从落盘对象回灌（只收正的有限数）。
 * 旧版按 armyId 记的样本无法映射到等级，直接忽略（8h 兜底，下单后会很快重新学）。
 * @param {object|null} data {levels:{level:sec}}
 */
export function hydrateUnitTimes(data) {
  if (!data || typeof data !== 'object') return;
  var ls = data.levels;
  if (!ls || typeof ls !== 'object') return;
  for (var k in ls) {
    if (!Object.prototype.hasOwnProperty.call(ls, k)) continue;
    learnUnitTime(Number(k), ls[k]);
  }
}

/** @returns {{levels:Object<number,number>}} 当前缓存浅拷贝（落盘用） */
export function unitTimesSnapshot() {
  var out = Object.create(null);
  for (var lv in byLevel) out[lv] = byLevel[lv];
  return { levels: out };
}
