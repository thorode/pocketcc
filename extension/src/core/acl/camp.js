/**
 * ACL 域切片 · 训练营地只读面（core/acl/camp.js）
 *
 * 战备坞 P4 训练渠道试算需要「某 armyId 在哪些营地可产、单兵金币/油成本、队列余量、
 * 免费立即完成额度与资源余额」。全部字段来自 UserData.Buildings 的 BuildingData 与其 Data
 * （BUILDING 表投影），只读标量，不返回游戏对象图：
 *   - 营地识别：`ProductId`/`Data.produce_type === ResourceType.Army`（101），不是 `Data.type`；
 *   - 可产规格：`Data.para` 即训练产物（`OnClickProductOrHarvest` 用它找落点/仓库并上报 BI）；
 *     已在产队列（CurProductIds）同样视为可产，作为运行期佐证；
 *   - 成本：`Data.produce_coin` / `Data.produce_oil`（单兵金币/油）；
 *   - 队列：实例 `CurProductNum` 与 DATACONFIG 2005 的全局队列上限；
 *   - 免费立即完成：`UserData.getFreeArmyBuildAmt()` 返回可立即完成的兵数（克鲁佐/皮肤/每日技能），
 *     无该符号返回 -1（未知，不当 0）。
 *   - 训练落点：`freePos()` 调游戏原生 `HomeMap.GetFreePosForArmy` + `HomeMapUtils.getMapPosByPosId`
 *     （101 单兵下单的 x/y 口径）；战备坞在大世界（place=world）时活 HomeMap 已销毁，
 *     先回退 core/home-snap.js 的 onSceneEnded 快照（与秘密武器空投同源）；
 *     纯大世界会话没有快照时再回退无场景虚拟实例（原生选点只依赖登录占位数组 + 静态地形）。
 *     无合法空位或符号缺失返回 null，调用方不得盲发。
 *
 * 未知项一律三态表达（null/-1），调用方必须显示「未就绪」而不是 0，避免「不用补」误判。
 */
import { userData, ns, SYM } from '../acl-engine.js';
import { game } from '../game.js';
import { homeSnap, virtualHomeMap } from '../home-snap.js';
import { l10n } from './l10n.js';
import { gameData } from './game-data.js';
import { createLog } from '../log.js';

const log = createLog('CAMP');

/** BUILDING.produce_type 中「兵种」的值（GameDefine.ResourceType.Army） */
var PRODUCE_ARMY = 101;

/** ITEM.type：训练加速道具（GameDefine.ItemType.Speed=5，SpeedCDPanel.setCDItem(ItemType.Speed) 同源） */
var TRAIN_SPEED_ITEM_TYPE = 5;

/** DATACONFIG 18002：道具加速单次枚数上限（quickRepair 同源；请求侧另有 5e5 硬上限） */
var CFG_ITEM_SPEED_USE_MAX = '18002';

/** DATACONFIG 5030：通用冷却钻石价目 `A|B|C`（GameTimeTools.getCDGold 非医院口径） */
var CFG_COOLDOWN_PRICE = '5030';

/**
 * 从实例/配置两处读第一个数值字段（字段名大小写兼容，均缺失返回 null）。
 * @param {object|null} obj 实例
 * @param {object|null} data 配置行
 * @param {string[]} names 候选字段名
 * @returns {number|null}
 */
function pickNum(obj, data, names) {
  var sources = [obj, data];
  for (var s = 0; s < sources.length; s++) {
    var o = sources[s];
    if (!o) continue;
    for (var i = 0; i < names.length; i++) {
      var v = o[names[i]];
      if (v == null || v === '') continue;
      var n = Number(v);
      if (isFinite(n)) return n;
    }
  }
  return null;
}

/**
 * 资源余额（UserData.Resource 直读；读不到返回 null，避免拿 0 冒充）。
 * @param {string} key Coin/Oil
 * @returns {number|null}
 */
function resourceOf(key) {
  var u = userData();
  try {
    var r = u && u.Resource;
    if (!r) return null;
    var n = Number(r[key]);
    return isFinite(n) && n >= 0 ? n : null;
  } catch (e) {
    return null;
  }
}

/**
 * DATACONFIG 原值（缺失返回 null；空串按缺失处理）。
 * @param {string} id 配置 id
 * @returns {string|null}
 */
function configRaw(id) {
  var row = l10n.tableRow('DATACONFIG', id);
  var v = row && row.value;
  return v == null || v === '' ? null : String(v);
}

/**
 * 营地训练落点（101 BUILD_ORDER 的 x/y）：直接调游戏原生
 * HomeMap.GetFreePosForArmy(campPos, armyId, occupied)（单兵下单 OnClickProductOrHarvest 同源），
 * posId 经 HomeMapUtils.getMapPosByPosId 换算主城小格坐标。occupied 为已选 posId 数组，
 * 本函数按 ARMY.width/height 把该落点占地格补进去（游戏 batchTraining 同款对角展开），
 * 供同批下一兵避让。返回 null=无合法空位/符号缺失（fail-closed，调用方不发包）。
 * @param {number} pos 营地实例 Pos（posId）
 * @param {number} armyId 训练产物规格 id
 * @param {number[]} [occupied] 已占用 posId 数组（就地追加本次占地）
 * @returns {{x:number, y:number, posId:number}|null}
 */
function freePos(pos, armyId, occupied) {
  var p = Number(pos) || 0;
  var id = Number(armyId) || 0;
  if (!(p > 0) || !(id > 0)) return null;
  try {
    var UM = ns(game.get(SYM.modules.uiManager));
    var live = UM && typeof UM.Instance === 'function' ? UM.Instance().HomeMap : null;
    var hm = live || homeSnap() || virtualHomeMap();
    var HU = ns(game.get(SYM.modules.homeMapUtils));
    if (!hm || typeof hm.GetFreePosForArmy !== 'function') {
      log.warn(
        'freePos: HomeMap unavailable. camp=%s;army=%s;live=%s;snap=%s;virt=%s',
        p,
        id,
        !!live,
        !!homeSnap(),
        !!virtualHomeMap(),
      );
      return null;
    }
    if (!HU || typeof HU.getMapPosByPosId !== 'function') {
      log.warn('freePos: HomeMapUtils.getMapPosByPosId missing. camp=%s;army=%s', p, id);
      return null;
    }
    var occ = Array.isArray(occupied) ? occupied : [];
    var posId = hm.GetFreePosForArmy(p, id, occ);
    if (!(posId > 0) || posId === p) {
      log.warn('freePos: no free spot. camp=%s;army=%s;posId=%s;occ=%s', p, id, posId, occ.length);
      return null;
    }
    var mp = HU.getMapPosByPosId(posId);
    if (!mp || mp.x == null || mp.y == null) {
      log.warn('freePos: map pos unreadable. posId=%s;camp=%s;army=%s', posId, p, id);
      return null;
    }
    if (Array.isArray(occupied) && typeof HU.getPosIdByMapPos === 'function') {
      var row = l10n.tableRow('ARMY', id);
      var w = Math.max(1, Number(row && row.width) || 1);
      var h = Math.max(1, Number(row && row.height) || 1);
      for (var a = 0; a < h; a++) {
        for (var b = 0; b < w; b++) {
          var pid = HU.getPosIdByMapPos(mp.x - a + b, mp.y + a + b);
          if (pid > 0 && occupied.indexOf(pid) < 0) occupied.push(pid);
        }
      }
    }
    return { x: mp.x, y: mp.y, posId: posId };
  } catch (e) {
    log.warn('freePos threw. camp=%s;army=%s;err=%s', p, id, e && (e.message || e));
    return null;
  }
}

/**
 * 训练加速道具池：候选为 ITEM.type=5 中所有持有量>0 的行（5 分钟/1 小时/8 小时同质，仅粒度不同）。
 * 默认池（speedItem）取「单枚秒数 × 持有量」最大者供旧逻辑/上限估算；speedItems 保留全部候选，
 * 供执行/试算按批次秒数选「整批覆盖且溢出最少」的一种。
 * @returns {{itemId:number, amount:number, secPerUse:number, useMax:number, name:string, speedItems:Array<object>}|null}
 */
function trainSpeedItem() {
  var rows = l10n.tableRows('ITEM');
  var best = null;
  var bestCover = -1;
  var all = [];
  var cfgMax = Number(configRaw(CFG_ITEM_SPEED_USE_MAX)) || 0;
  var useMax = cfgMax > 0 ? Math.min(500000, cfgMax) : 500000;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row || Number(row.type) !== TRAIN_SPEED_ITEM_TYPE) continue;
    var id = Number(row.id) || 0;
    var sec = Number(row.para1) || 0;
    if (!(id > 0) || !(sec > 0)) continue;
    var amount;
    try {
      amount = Number(gameData.itemAmount(id)) || 0;
    } catch (e) {
      amount = 0;
    }
    if (!(amount > 0)) continue;
    var name = row.name ? l10n.text(String(row.name)) : '';
    all.push({ itemId: id, amount: amount, secPerUse: sec, useMax: useMax, name: name });
    var cover = sec * amount;
    if (cover > bestCover || (cover === bestCover && best && sec > best.secPerUse)) {
      best = {
        itemId: id,
        amount: amount,
        secPerUse: sec,
        name: name,
      };
      bestCover = cover;
    }
  }
  if (!best) return null;
  best.useMax = useMax;
  best.speedItems = all;
  return best;
}

/**
 * 免费立即完成兵数；符号缺失/抛错返回 -1（未知）。
 * @returns {number}
 */
function freeBuildAmt() {
  var u = userData();
  try {
    if (u && typeof u.getFreeArmyBuildAmt === 'function') {
      var n = Number(u.getFreeArmyBuildAmt());
      if (isFinite(n) && n >= 0) return n;
    }
  } catch (e) {}
  return -1;
}

/**
 * 兵营全局队列上限（BuildingItem 同源读 DATACONFIG 2005）；缺失返回 null。
 * @returns {number|null}
 */
function queueMax() {
  var row = l10n.tableRow('DATACONFIG', '2005');
  var n = row ? Number(row.value) : NaN;
  return isFinite(n) && n > 0 ? n : null;
}

/**
 * 某兵种规格的可产营地快照。
 * @param {number} armyId 兵种规格 id（ARMY 表主键）
 * @returns {{ready:boolean, list:Array<object>, probe:Array<object>, coin:number|null, oil:number|null, gold:number|null, freeBuild:number, speedItem:object|null, cooldownPriceRaw:string|null}|null}
 *   每条营地含 id/pos/queueIds（int64 原样字符串）/cur/max/totalTime/productTime/produceCoin/produceOil；
 *   speedItem 为 ITEM.type=5 训练加速道具池（itemId/amount/secPerUse/useMax/name），无持有为 null；
 *   cooldownPriceRaw 为 DATACONFIG 5030 原值，由补员试算层解析。null=Buildings 未就绪；list 为空=没有可产该规格的营地
 */
function forArmy(armyId) {
  var id = Number(armyId) || 0;
  var u = userData();
  var list = u && u.Buildings;
  if (!Array.isArray(list)) return null;
  var max = queueMax();
  var out = [];
  var probe = [];
  for (var i = 0; i < list.length; i++) {
    var b = list[i];
    if (!b || !b.Data) continue;
    var productId = Number(b.ProductId);
    var produceType = Number(b.Data.produce_type) || 0;
    if ((productId > 0 || produceType > 0) && probe.length < 12) {
      probe.push({
        dataId: b.Data.id == null ? '' : String(b.Data.id),
        productId: isFinite(productId) ? productId : -1,
        produceType: produceType,
        para: Number(b.Data.para) || 0,
      });
    }
    if (!(productId === PRODUCE_ARMY || produceType === PRODUCE_ARMY)) continue;
    var para = Number(b.Data.para) || 0;
    var ids = Object.create(null);
    if (para > 0) ids[para] = true;
    var queue = b.CurProductIds;
    var queueIds = [];
    if (Array.isArray(queue)) {
      for (var q = 0; q < queue.length; q++) {
        // 生产实例 id 为 int64，原样保留字符串（Number() 超 2^53 丢精度会让 207 撤销被服务端拒绝）
        var qid = queue[q] == null ? '' : String(queue[q]);
        if (qid && qid !== '0') {
          ids[qid] = true;
          queueIds.push(qid);
        }
      }
    }
    if (!(id > 0) || !ids[id]) continue;
    var cur = pickNum(b, null, ['CurProductNum', 'curProductNum']);
    out.push({
      id: b.Id == null ? '' : String(b.Id),
      pos: pickNum(b, null, ['Pos', 'pos']),
      prodArmyId: para,
      armyIds: Object.keys(ids).map(Number),
      queueIds: queueIds,
      produceCoin: pickNum(null, b.Data, ['produce_coin']),
      produceOil: pickNum(null, b.Data, ['produce_oil']),
      cur: cur == null ? queueIds.length : cur,
      max: max,
      // 单兵训练秒数：登录/生产应答的 proLastTime（BuildingData.TotalTime），0=未知
      totalTime: pickNum(b, null, ['TotalTime', 'totalTime']),
      // 队首完成时刻（epoch 秒）：getArmyCurCD 用 ProductTime - ServerTime 算首兵剩余
      productTime: pickNum(b, null, ['ProductTime', 'productTime']),
    });
  }
  return {
    ready: true,
    list: out,
    probe: probe,
    coin: resourceOf('Coin'),
    oil: resourceOf('Oil'),
    gold: resourceOf('Gold'),
    freeBuild: freeBuildAmt(),
    speedItem: trainSpeedItem(),
    cooldownPriceRaw: configRaw(CFG_COOLDOWN_PRICE),
  };
}

/**
 * 登录下发的占位数组是否就绪（UpdateData → clearHomeItemData + UpdateBuildings/AddHomeFreePoint）。
 * 空对象 = 登录数据未到，不是「没有占位」；虚拟选点在这种状态下找不到任何合法格。
 * @returns {boolean}
 */
function homePointsReady() {
  var u = userData();
  if (!u) return false;
  try {
    var items = u.HomeItemPoints;
    var free = u.HomeFreePoints;
    return !!(items && Object.keys(items).length > 0 && free && Object.keys(free).length > 0);
  } catch (e) {
    return false;
  }
}

/**
 * 静态地形表是否已加载（LoadingComponent 启动时加载 NHome/NHomeMap）。
 * 三态：true=已加载 / false=确认缺失 / null=符号缺失（未知）。
 * @returns {boolean|null}
 */
function terrainMapReady() {
  var T = ns(game.get(SYM.modules.nHomeMapTmx));
  if (!T || typeof T.getTileValue !== 'function') return null;
  try {
    return T.getTileValue(0, 0, 0) !== -1;
  } catch (e) {
    return null;
  }
}

/** @type {boolean} 虚拟选点要素是否已打过诊断日志（每页面会话一次，排障时看 party 是否走虚拟实例） */
var homeReadyLogged = false;

/**
 * 主城选点源是否就绪：活 HomeMap / 离场景快照 / 无场景虚拟实例三选一。
 * 战备坞只在大世界运行；纯大世界会话（刷新后从未进过 Home）没有快照，
 * 用登录占位数组 + 静态地形走虚拟实例选点，同样不需要回基地。
 * @returns {boolean}
 */
function homeReady() {
  try {
    var UM = ns(game.get(SYM.modules.uiManager));
    var live = UM && typeof UM.Instance === 'function' ? UM.Instance().HomeMap : null;
    var hm = live || homeSnap();
    if (hm) {
      // 刚进基地的空组件（BuildingItems 尚未加载）不能当就绪：落点搜索会找不到任何主城建筑
      return !!(
        typeof hm.GetFreePosForArmy === 'function' &&
        Array.isArray(hm.BuildingItems) &&
        hm.BuildingItems.length > 0
      );
    }
    var points = homePointsReady();
    var terrain = terrainMapReady();
    var ok = !!(points && terrain === true && virtualHomeMap());
    if (!homeReadyLogged) {
      homeReadyLogged = true;
      log.info('homeReady(virtual). points=%s;terrain=%s;ok=%s', points, terrain, ok);
    }
    return ok;
  } catch (e) {
    return false;
  }
}

/** 训练营地 ACL 面（只读；异常降级为 null/未知） */
export const camp = {
  forArmy: forArmy,
  freePos: freePos,
  homeReady: homeReady,
};
