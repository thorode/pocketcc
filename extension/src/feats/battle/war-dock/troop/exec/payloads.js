/**
 * 补员执行载荷（纯函数）：只拼协议体，不触碰 net/游戏态。
 *
 * 报文口径见 docs/feat-war-dock-p5.md §12（2026-12-12 录制）：
 *   - 137 GET_WAREHOUSE_INFO {buildId}（latticeNum=驻兵仓总格）；
 *   - 232 BAG_ARMY_BATCH_PUT {armyId, num, posList}（posList 仅地图锚点，仓库优先时为空）；
 *   - 101 BUILD_ORDER {id, x, y}；
 *   - 163 道具 {buildingIds, items:[{itemId, itemCount}]}，金币 {buildingIds, isUseGold:1}；
 *   - 205 {armyIds} 单批 ≤50（图上实例）；
 *   - 218 {buildId, delId, targetId} 仓库内同仓逐对合兵（两件须在 buildId 所列驻兵仓）。
 */

/** @type {number} 163 单次道具枚数硬上限（与快速修理请求侧同口径） */
const ITEM_COUNT_MAX = 500000;

/** @type {number} 205 单批实例数上限（源码 _mergeMaxNum=50；unlimited_merge 也不越界） */
export const MERGE_BATCH_MAX = 50;

/**
 * 一键治疗重伤（244 AUTO_DOWN_ALL_ARMY）：按军种全量治疗，无 ids/数量。
 * @param {number} armyType 101/201/301
 * @returns {{armyType:number}}
 */
export function buildHealAll(armyType) {
  return { armyType: Math.floor(Number(armyType) || 0) };
}

/**
 * 单兵训练下单。
 * @param {string|number} campId 营地实例 id
 * @param {number} x 落点主城格 x
 * @param {number} y 落点主城格 y
 * @returns {{id:string, x:number, y:number}}
 */
export function buildOrder(campId, x, y) {
  return { id: String(campId), x: Math.floor(Number(x) || 0), y: Math.floor(Number(y) || 0) };
}

/**
 * 按营地整批道具加速。
 * @param {Array<string|number>} buildingIds 营地实例 id
 * @param {number} itemId 训练加速道具 id
 * @param {number} itemCount 枚数
 * @returns {{buildingIds:string[], items:Array<{itemId:number, itemCount:number}>}}
 */
export function buildSpeedByItem(buildingIds, itemId, itemCount) {
  var n = Math.min(ITEM_COUNT_MAX, Math.max(1, Math.floor(Number(itemCount) || 0)));
  return {
    buildingIds: (buildingIds || []).map(String),
    items: [{ itemId: Math.floor(Number(itemId) || 0), itemCount: n }],
  };
}

/**
 * 按营地整批钻石加速（协议字段 isUseGold，实际消耗钻石）。
 * @param {Array<string|number>} buildingIds 营地实例 id
 * @returns {{buildingIds:string[], isUseGold:number}}
 */
export function buildSpeedByGold(buildingIds) {
  return { buildingIds: (buildingIds || []).map(String), isUseGold: 1 };
}

/**
 * 单座驻兵仓容量查询（137）。
 * @param {string|number} buildId 仓库建筑实例 id
 * @returns {{buildId:string}}
 */
export function buildWarehouseInfo(buildId) {
  return { buildId: String(buildId) };
}

/**
 * 兵卡批量放置（232）：posList 只含地图锚点；本链路只走仓库优先分支，posList 恒为空。
 * @param {number} armyId 兵卡规格 id
 * @param {number} num 放置总数（不得超过驻兵仓空位）
 * @returns {{armyId:number, num:number, posList:Array<object>}}
 */
export function buildCardPlace(armyId, num) {
  return {
    armyId: Math.floor(Number(armyId) || 0),
    num: Math.max(0, Math.floor(Number(num) || 0)),
    posList: [],
  };
}

/**
 * 批量合兵（服务器两两配对，无目标字段）。
 * @param {Array<string|number>} armyIds 源部队实例 id
 * @returns {{armyIds:string[]}} 最多 MERGE_BATCH_MAX 条
 */
export function buildMerge(armyIds) {
  var out = [];
  var arr = Array.isArray(armyIds) ? armyIds : [];
  for (var i = 0; i < arr.length && out.length < MERGE_BATCH_MAX; i++) {
    var id = arr[i] == null ? '' : String(arr[i]);
    if (id) out.push(id);
  }
  return { armyIds: out };
}

/**
 * 仓库逐对合兵（218）：delId 被消耗，targetId 升一级保留。
 * buildId 取两件共同的驻兵仓实例 id；两件不同仓时服务端拒绝（army_123568=士兵不在存储建筑中）。
 * @param {string|number} buildId 两件所在驻兵仓建筑实例 id
 * @param {string|number} delId 被消耗实例 id
 * @param {string|number} targetId 升阶保留实例 id
 * @returns {{buildId:string, delId:string, targetId:string}}
 */
export function buildWarehouseMerge(buildId, delId, targetId) {
  return { buildId: String(buildId), delId: String(delId), targetId: String(targetId) };
}

/**
 * 雷神特训开训（4184）：free 即时次数由服务端自动扣减，num 超出时余量转入慢队列。
 * @param {number} rowId glorious_world_training 行 id
 * @param {number} num 数量
 * @returns {{header:object, startGloriousWorldTraining:{id:number, num:number}}}
 */
export function buildThorStart(rowId, num) {
  return {
    header: {},
    startGloriousWorldTraining: {
      id: Math.floor(Number(rowId) || 0),
      num: Math.max(0, Math.floor(Number(num) || 0)),
    },
  };
}

/**
 * 雷神特训钻石即时（4186）：有队列时服务端会拒，发前须 4187 确认无队列。
 * @param {number} rowId glorious_world_training 行 id
 * @param {number} num 数量
 * @returns {{header:object, immediatelyGloriousWorldTraining:{id:number, num:number}}}
 */
export function buildThorImmediate(rowId, num) {
  return {
    header: {},
    immediatelyGloriousWorldTraining: {
      id: Math.floor(Number(rowId) || 0),
      num: Math.max(0, Math.floor(Number(num) || 0)),
    },
  };
}
