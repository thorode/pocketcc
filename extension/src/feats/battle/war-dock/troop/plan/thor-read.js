/**
 * 雷神特训只读装配：目标规格 → 可开训行/消耗兵/单兵时长/资源成本/批量上限。
 *
 * 口径（subpack2/ThorArmyProductionController + ThorArmyProductionPanel 逐行对拍）：
 *   - glorious_world_training 每行 = 一条开训配置（group=兵种线，level=开训等级，armyId=产物）；
 *     客户端只把「已研究对应科技」的行放进 productionNeedData，这里无法读科技态，
 *     因此优先取 level 最小的行（一级只要求整组科技，持有雷神单位即通常已研究）。
 *   - 产物等级 = ARMY[row.armyId].level + BuffType.ThorArmyLevel；与槽位目标等级不符的行不排。
 *   - 消耗兵 = need_army（一级）/ need_army_change[level-1]（等级增益），是一个 ARMY 规格 id，
 *     每产 1 兵消耗 1 个该规格可战实例；跨槽目标保护沿用 protect()。
 *   - 单兵秒 = ceil(time / (1 + PromoteProductionThorArmySpeed))。
 *   - 单兵资源 = ceil(amount × (1 - 减免))：Oila/Soil 用 ReduceProductionThorArmyRes，
 *     ThorElements 用 ReduceProductionThorArmyElem，其余资源不减免。
 *   - 批量上限 = DataConfig 1101（缺省 10）+ AddProductionThorArmyCount。
 *   - 钻石即时单价 = ceil(ceil(单兵秒 × num / 60) × DataConfig 1102)。
 */
import { army, gameConf, gameData, l10n } from '../../../../../core/game-api.js';
import { freeLeft as cachedFreeLeft } from './thor-quota.js';

const RES_OILA = 5;
const RES_SOIL = 7;
const RES_THOR_ELEM = 20;
const BATCH_CFG = 1101;
const DIAMOND_CFG = 1102;
const DEFAULT_BATCH = 10;
const DEFAULT_DIAMOND_RATIO = 1;

/** ARMY 行 → 雷神兵种线 group（thor_group 优先，旧行回退 glorious_science_group）。 */
function groupOf(row) {
  if (!row) return 0;
  return Number(row.thor_group) || Number(row.glorious_science_group) || 0;
}

/**
 * resources 列 'type|amount,type|amount' → 单兵有效成本（已叠减免，同类型合并）。
 * @param {string} str 配置串
 * @param {number} resPct Oila/Soil 减免比例
 * @param {number} elemPct ThorElements 减免比例
 * @returns {Array<{type:number, amount:number}>}
 */
function resPerUnit(str, resPct, elemPct) {
  var out = [];
  var byType = Object.create(null);
  var parts = String(str == null ? '' : str).split(',');
  for (var i = 0; i < parts.length; i++) {
    var pair = parts[i].split('|');
    if (pair.length < 2) continue;
    var type = Number(pair[0]) || 0;
    var amount = Number(pair[1]) || 0;
    if (!(type > 0) || !(amount > 0)) continue;
    var pct =
      type === RES_OILA || type === RES_SOIL ? resPct : type === RES_THOR_ELEM ? elemPct : 0;
    var eff = Math.max(0, Math.ceil(amount * (1 - Math.max(0, Math.min(1, pct)))));
    if (!(eff > 0)) continue;
    if (byType[type]) byType[type].amount += eff;
    else {
      byType[type] = { type: type, amount: eff };
      out.push(byType[type]);
    }
  }
  return out;
}

/** 有效消耗兵 id：一级用 need_army，等级增益按 need_army_change 取（越界取最后一项）。 */
function needArmyIdOf(row, levelAdd) {
  var base = Number(row.need_army) || 0;
  if (!(levelAdd > 0)) return base;
  var list = String(row.need_army_change == null ? '' : row.need_army_change)
    .split('|')
    .map(function (v) {
      return Number(v) || 0;
    })
    .filter(function (v) {
      return v > 0;
    });
  return (levelAdd <= list.length ? list[levelAdd - 1] : list[list.length - 1]) || base;
}

/**
 * 装配雷神特训快照。
 * @param {number} targetArmyId 槽位目标雷神规格 id
 * @param {function(number):number} protect 跨槽目标保护（可用消耗兵数）
 * @returns {object|null} null=表/目标规格未就绪；options 空=无可开训行
 */
export function readThor(targetArmyId, protect) {
  if (!l10n.tableReady()) return null;
  var targetId = Number(targetArmyId) || 0;
  var tRow = targetId > 0 ? l10n.tableRow('ARMY', targetId) : null;
  if (!tRow) return null;
  var tGroup = groupOf(tRow);
  var tLevel = Number(tRow.level) || 0;
  var buffs = gameData.thorTrainingBuffs();
  var levelAdd = Math.max(0, Math.floor(Number(buffs.levelAdd) || 0));
  var batchMax = Math.max(
    1,
    Math.floor(Number(gameConf.dataConfig(BATCH_CFG)) || DEFAULT_BATCH) +
      Math.floor(Number(buffs.batchAdd) || 0),
  );
  var diamondRatio = Math.max(
    0.0001,
    Number(gameConf.dataConfig(DIAMOND_CFG)) || DEFAULT_DIAMOND_RATIO,
  );
  var speedPct = Math.max(0, Number(buffs.speedPct) || 0);
  var resPct = Math.max(0, Number(buffs.resPct) || 0);
  var elemPct = Math.max(0, Number(buffs.elemPct) || 0);

  var rows = l10n.tableRows('glorious_world_training');
  /** @type {Object<number,object>} 消耗兵 id → 候选（同材料取开训等级最低的一行） */
  var byMaterial = Object.create(null);
  var order = [];
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (!r) continue;
    var outArmyId = Number(r.armyId) || 0;
    if (!(outArmyId > 0)) continue;
    var aRow = l10n.tableRow('ARMY', outArmyId);
    if (!aRow) continue;
    var outLevel = Number(aRow.level) || 0;
    var match =
      tGroup > 0
        ? groupOf(aRow) === tGroup && outLevel + levelAdd === tLevel
        : outArmyId === targetId;
    if (!match) continue;
    var materialId = needArmyIdOf(r, levelAdd);
    if (!(materialId > 0)) continue;
    var prev = byMaterial[materialId];
    var rowLevel = Number(r.level) || 0;
    if (
      prev &&
      (prev.rowLevel < rowLevel || (prev.rowLevel === rowLevel && prev.rowId <= Number(r.id)))
    ) {
      continue;
    }
    var time = Number(r.time) || 0;
    if (!(time > 0)) continue;
    var opt = {
      rowId: Number(r.id) || 0,
      rowLevel: rowLevel,
      outArmyId: outArmyId,
      materialId: materialId,
      materialName: (army.spec(materialId) || {}).name || '兵种 ' + materialId,
      avail: Math.max(0, Number(protect ? protect(materialId) : 0) || 0),
      timeSec: Math.ceil(time / (1 + speedPct)),
      res: resPerUnit(r.resources, resPct, elemPct),
      resBal: null,
    };
    if (!prev) order.push(materialId);
    byMaterial[materialId] = opt;
  }

  var options = order.map(function (id) {
    return byMaterial[id];
  });
  // 余额读数：同一资源类型只查一次；null=余额未知（渠道按不可执行处理）
  var balCache = Object.create(null);
  for (var o = 0; o < options.length; o++) {
    var entry = options[o];
    var bal = Object.create(null);
    for (var k = 0; k < entry.res.length; k++) {
      var type = entry.res[k].type;
      if (!(type in balCache)) balCache[type] = gameData.resourceAmount(type);
      bal[type] = balCache[type];
    }
    entry.resBal = bal;
  }
  options.sort(function (a, b) {
    return a.rowLevel - b.rowLevel || a.rowId - b.rowId;
  });

  // 钻石即时只扣货币本身（ResourceType.Gold），背包「钻石N」道具未开启不算可用
  var gold = gameData.diamondTotal();
  return {
    targetArmyId: targetId,
    targetType: Number(tRow.type) || 0,
    targetLevel: tLevel,
    levelAdd: levelAdd,
    batchMax: batchMax,
    diamondRatio: diamondRatio,
    freeLeft: cachedFreeLeft(),
    gold: gold && Number.isFinite(gold.base) ? Math.max(0, gold.base) : null,
    options: options,
  };
}
