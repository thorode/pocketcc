/**
 * ACL 域切片 · 战备坞（兵种）只读面（core/acl/army.js）
 *
 * 收口「兵种规格枚举/按状态计数/兵箱库存/名称与图标路径」的全部游戏符号读取，
 * 供 feats/battle/war-dock 消费（P2 只读投影；发包在 P5 另立）。
 *
 * 口径（源码逐行对拍）：
 *   - 一个 armyId = 兵种 × 等级（ARMY 表一行），不是军种聚合；我方每个部队实例在
 *     UserData._armysMap 里一条 ArmyData，`ArmyId` 即规格 id，`State` 为部队状态：
 *     0 Normal 可战 / 1 Injured 伤兵 / 2 Producing 在产 / 3 Hostipal 医院 / 4 FlameRecasting 重铸。
 *     `getArmyNumByArmyId`（UserData__UserData.js）就是 `_armysMapByAID` 里 Normal 计数——
 *     出征/驻守不影响 State=0，故「可战」天然包含出征/驻守/仓库。
 *   - 兵箱库存：UserData.ArmyBoxs 为 ItemArmyData 数组，条目 `ItemId/armyid = armyId`、
 *     `Amount/armynum = 数量`（UpdataArmyBox 源码组装）。
 *   - 部队实例：合兵需要实例 id；`instances()` 返回标量清单（含 WarehouseId），`mergePool()` 按
 *     ArmyData.CanBattle（state=0 且 March==0）分图上/仓库两组——图上走 205 批量，仓库同仓逐对走 218。
 *   - 规格筛选：ARMY.type ∈ {101 陆, 201 海, 301 空}（ConfigCommon.ArmyTypes 实证）且
 *     mecha_id 为空（机甲专属行排除；机甲走 core/acl/mecha.js）。
 *   - 名称：getArmyName 同款——ARMY.orign_model → MODEL 行 name 覆盖 ARMY.name，再 LOCAL.getText。
 *   - 图标：IconTool.updateModelIcon 同款——MODEL 行 `image_path + '/' + icon`；路径若为
 *     `UI/ea_icon_army…` 由游戏 fixPicPath 自动改写（heroIcon.load 走同一 LoadManager 链路）。
 *
 * 合规：读面全部只读标量投影，不返回游戏对象图（_armysMap 条目可能池化复用）；
 *   唯一写口 applyMergeUpgrade 只把 218 应答里的升级结果按游戏回调口径回写 UserData。
 */
import { userData } from '../acl-engine.js';
import { l10n } from './l10n.js';

/** @type {{NULL:number, ground:number, sea:number, air:number}} 军种（ConfigCommon.ArmyTypes 实证） */
const ARMY_TYPE = { NULL: 0, ground: 101, sea: 201, air: 301 };

/** @type {number[]} 士兵行可选军种集合（怪物/机甲行的 type=0 或带 mecha_id） */
const SOLDIER_TYPES = [ARMY_TYPE.ground, ARMY_TYPE.sea, ARMY_TYPE.air];

/** @type {Object<number,string>} 军种 → 中文标签 */
const TYPE_LABELS = { 101: '陆军', 201: '海军', 301: '空军' };

/** @type {Object<number,number>} 军种 → 驻兵仓 BuildingGroup（GameDefine.BuildingGroup） */
const WAREHOUSE_GROUP = { 101: 2700, 201: 2800, 301: 2900 };

/**
 * 部队数据面是否就绪（UserData 与 userArmyForEach 同源；登录包落地后恒真）。
 * @returns {boolean}
 */
function ready() {
  var u = userData();
  return !!(u && typeof u.userArmyForEach === 'function');
}

/**
 * 单规格按状态计数：遍历一次 _armysMap，按 ArmyId 命中后按 State 归桶。
 * @param {number} armyId 兵种规格 id（ARMY 表主键）
 * @returns {{combat:number, hurt:number, producing:number, hospital:number, recast:number, total:number}}
 */
function states(armyId) {
  var id = Number(armyId) || 0;
  var out = { combat: 0, hurt: 0, producing: 0, hospital: 0, recast: 0, total: 0 };
  var u = userData();
  if (!(id > 0) || !u || typeof u.userArmyForEach !== 'function') return out;
  try {
    u.userArmyForEach(function (a) {
      if (!a) return;
      if ((Number(a.ArmyId) || 0) !== id) return;
      var st = Number(a.State) || 0;
      if (st === 0) out.combat++;
      else if (st === 1) out.hurt++;
      else if (st === 2) out.producing++;
      else if (st === 3) out.hospital++;
      else if (st === 4) out.recast++;
      out.total++;
    });
  } catch (e) {
    return { combat: 0, hurt: 0, producing: 0, hospital: 0, recast: 0, total: 0 };
  }
  return out;
}

/**
 * 全规格计数快照：一次遍历 _armysMap + 一次遍历 ArmyBoxs，按 armyId 归桶。
 * 供配置页/选择器一次性取全量投影，避免「每个规格扫一遍全量部队」的 O(规格×实例) 放大。
 * @returns {{states:Object<number,{combat:number,hurt:number,producing:number,hospital:number,recast:number,total:number}>, boxed:Object<number,number>}}
 */
function index() {
  var statesById = Object.create(null);
  var boxedById = Object.create(null);
  var u = userData();
  if (u && typeof u.userArmyForEach === 'function') {
    try {
      u.userArmyForEach(function (a) {
        if (!a) return;
        var id = Number(a.ArmyId) || 0;
        if (!(id > 0)) return;
        var e = statesById[id];
        if (!e) {
          e = statesById[id] = {
            combat: 0,
            hurt: 0,
            producing: 0,
            hospital: 0,
            recast: 0,
            total: 0,
          };
        }
        var st = Number(a.State) || 0;
        if (st === 0) e.combat++;
        else if (st === 1) e.hurt++;
        else if (st === 2) e.producing++;
        else if (st === 3) e.hospital++;
        else if (st === 4) e.recast++;
        e.total++;
      });
    } catch (e) {
      statesById = Object.create(null);
    }
  }
  var boxes = u && u.ArmyBoxs;
  if (Array.isArray(boxes)) {
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      if (!b) continue;
      var bid = Number(b.ItemId != null ? b.ItemId : b.armyid) || 0;
      if (!(bid > 0)) continue;
      boxedById[bid] =
        (boxedById[bid] || 0) + Math.max(0, Number(b.Amount != null ? b.Amount : b.armynum) || 0);
    }
  }
  return { states: statesById, boxed: boxedById };
}

/**
 * 单规格可派数：严格对齐游戏 getCanUseArmyLenByArmyId（Normal && CanBattle，即 State===0 && March===0）。
 * 与 states().combat 口径不同：combat 含行军中（State===0 总数，protectOf 依赖它，勿改）。
 * @param {number} armyId 兵种规格 id
 * @returns {number}
 */
function available(armyId) {
  var id = Number(armyId) || 0;
  var u = userData();
  if (!(id > 0) || !u || typeof u.userArmyForEach !== 'function') return 0;
  var n = 0;
  try {
    u.userArmyForEach(function (a) {
      if (!a) return;
      if ((Number(a.ArmyId) || 0) !== id) return;
      if (!a.Normal || !a.CanBattle) return; // 与 getCanUseArmyLenByArmyId 同判据
      n++;
    });
  } catch (e) {
    return 0;
  }
  return n;
}

/**
 * 全规格可派数快照（一次遍历，口径同 available）。
 * @returns {Object<number,number>}
 */
function availableMap() {
  var out = Object.create(null);
  var u = userData();
  if (!u || typeof u.userArmyForEach !== 'function') return out;
  try {
    u.userArmyForEach(function (a) {
      if (!a || !a.Normal || !a.CanBattle) return;
      var id = Number(a.ArmyId) || 0;
      if (id > 0) out[id] = (out[id] || 0) + 1;
    });
  } catch (e) {
    return Object.create(null);
  }
  return out;
}

/**
 * 兵箱（背包部队）里该规格的持有数量（ArmyBoxs 的 ItemId=armyId，Amount/armynum=数量）。
 * @param {number} armyId 兵种规格 id
 * @returns {number}
 */
function boxed(armyId) {
  var id = Number(armyId) || 0;
  var u = userData();
  var boxes = u && u.ArmyBoxs;
  if (!(id > 0) || !Array.isArray(boxes)) return 0;
  var n = 0;
  for (var i = 0; i < boxes.length; i++) {
    var b = boxes[i];
    if (!b) continue;
    var bid = Number(b.ItemId != null ? b.ItemId : b.armyid) || 0;
    if (bid !== id) continue;
    n += Math.max(0, Number(b.Amount != null ? b.Amount : b.armynum) || 0);
  }
  return n;
}

/**
 * 名称语言键（LocalUtils.getArmyName 同款覆盖顺序）：MODEL.name **有值**才覆盖 ARMY.name。
 * 注意空串语义：MODEL.name 列存在但未填时若照样覆盖，会把 ARMY.name 吞成空 →
 * 全量兵种回落「兵种 <id>」（真机坞槽即此现象；游戏侧用 if (c && c.name) 真值判断）。
 * @param {object|null} row ARMY 表行
 * @param {object|null} modelRow MODEL 表行
 * @returns {string} 语言键；两行都无名为空串
 */
export function nameKey(row, modelRow) {
  if (modelRow && modelRow.name) return String(modelRow.name);
  if (row && row.name) return String(row.name);
  return '';
}

/**
 * 规格显示名（getArmyName 同款）：ARMY 行 → orign_model → MODEL 行 name 覆盖 → LOCAL.getText。
 * @param {object|null} row ARMY 表行
 * @param {object|null} modelRow MODEL 表行
 * @param {number} armyId 规格 id（兜底文案用）
 * @returns {string}
 */
function specName(row, modelRow, armyId) {
  var key = nameKey(row, modelRow);
  if (!key) return '兵种 ' + armyId;
  var t = l10n.text(key);
  return t || '兵种 ' + armyId;
}

/**
 * 规格图标 bundle 路径（IconTool.updateModelIcon 同款）：MODEL.image_path + '/' + MODEL.icon。
 * image_path 缺失时按生产节点口径回退 `image/icon_army_small`；行/列缺失回 ''（视图露名字首字）。
 * @param {object|null} modelRow MODEL 表行
 * @returns {string}
 */
function modelIconPath(modelRow) {
  if (!modelRow) return '';
  var icon = modelRow.icon != null ? String(modelRow.icon).trim() : '';
  if (!icon) return '';
  var base = modelRow.image_path != null ? String(modelRow.image_path).trim() : '';
  if (!base) base = 'image/icon_army_small';
  return base.replace(/\/+$/, '') + '/' + icon;
}

/**
 * 规格投影（ARMY + MODEL 两行合并的标量字段）。
 * @param {object} row ARMY 表行
 * @param {number} armyId 规格 id
 * @returns {{armyId:number, name:string, level:number, maxLevel:number, type:number, typeLabel:string, group:number, iconPath:string}}
 */
function projectSpec(row, armyId) {
  var modelId = row && row.orign_model != null ? String(row.orign_model).trim() : '';
  var modelRow = modelId ? l10n.tableRow('MODEL', modelId) : null;
  var type = Number(row && row.type) || 0;
  var thorGroup = Number(row && row.thor_group) || 0;
  var gloriousGroup = Number(row && row.glorious_science_group) || 0;
  return {
    armyId: armyId,
    name: specName(row, modelRow, armyId),
    level: Number(row && row.level) || 0,
    // 合兵资格的唯一权威值（ArmyItem.isMaxLevel：level >= max_level 即不可再合）；0=未知
    maxLevel: Number(row && row.max_level) || 0,
    type: type,
    typeLabel: TYPE_LABELS[type] || '',
    group: Number(row && row.group) || 0,
    tier: thorGroup > 0 || gloriousGroup > 0 ? 'thor' : 'normal',
    iconPath: modelIconPath(modelRow),
  };
}

/**
 * 单规格投影；表未就绪/行不存在回 null。
 * @param {number} armyId 规格 id
 * @returns {object|null}
 */
function spec(armyId) {
  var id = Number(armyId) || 0;
  if (!(id > 0)) return null;
  var row = l10n.tableRow('ARMY', id);
  return row ? projectSpec(row, id) : null;
}

/**
 * 全部士兵规格（ARMY.type ∈ 陆/海/空且无 mecha_id），按军种→等级升序。
 * 含未拥有规格（选择器自行按持有过滤）；表未就绪回 []。
 * @returns {Array<object>}
 */
function specs() {
  var rows = l10n.tableRows('ARMY');
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row) continue;
    if (SOLDIER_TYPES.indexOf(Number(row.type)) < 0) continue;
    if (Number(row.mecha_id) > 0) continue;
    var id = Number(row.id) || 0;
    if (!(id > 0)) continue;
    out.push(projectSpec(row, id));
  }
  out.sort(function (a, b) {
    if (a.type !== b.type) return a.type - b.type;
    if (a.level !== b.level) return a.level - b.level;
    return a.armyId - b.armyId;
  });
  return out;
}

/**
 * 已持有规格 id 集合（_armysMap 中出现过的 ArmyId，去重）。
 * @returns {number[]}
 */
function ownedIds() {
  var u = userData();
  var seen = Object.create(null);
  var out = [];
  if (!u || typeof u.userArmyForEach !== 'function') return out;
  try {
    u.userArmyForEach(function (a) {
      var id = a ? Number(a.ArmyId) || 0 : 0;
      if (id > 0 && !seen[id]) {
        seen[id] = 1;
        out.push(id);
      }
    });
  } catch (e) {
    return [];
  }
  return out;
}

/**
 * 64 位实例 id → 十进制字符串（protobuf Long / {_low,_high} / string / 安全整数）。
 * @param {*} raw 原始 id
 * @returns {string} 不可解析返回 ''
 */
function toIdStr(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') return /^\d+$/.test(raw) ? raw : '';
  if (typeof raw === 'object') {
    if (typeof raw.toString === 'function') {
      var s = String(raw.toString());
      if (/^\d+$/.test(s)) return s;
    }
    var lo = raw._low != null ? raw._low : raw.low;
    var hi = raw._high != null ? raw._high : raw.high;
    if (lo != null && hi != null && typeof BigInt !== 'undefined') {
      lo = Number(lo);
      hi = Number(hi);
      if (lo < 0) lo += 4294967296;
      return (BigInt(hi) * (BigInt(1) << BigInt(32)) + BigInt(lo)).toString();
    }
  }
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return String(raw);
  return '';
}

/**
 * 单规格的部队实例清单（205 合兵需要实例 id；只读标量投影）。
 * @param {number} armyId 兵种规格 id
 * @returns {Array<{id:string, armyId:number, state:number, march:number, warehouseId:string}>}
 */
function instances(armyId) {
  var id = Number(armyId) || 0;
  var u = userData();
  var out = [];
  if (!(id > 0) || !u || typeof u.userArmyForEach !== 'function') return out;
  try {
    u.userArmyForEach(function (a) {
      if (!a || (Number(a.ArmyId) || 0) !== id) return;
      var sid = toIdStr(a.Id != null ? a.Id : a.id);
      if (!sid) return;
      out.push({
        id: sid,
        armyId: id,
        state: Number(a.State) || 0,
        march: Number(a.March) || 0,
        warehouseId: a.WarehouseId == null ? '0' : String(a.WarehouseId),
      });
    });
  } catch (e) {
    return [];
  }
  return out;
}

/**
 * 合兵源池：游戏合兵资格是 CanBattle（state=0 且 March==0，与在不在仓库无关）。
 * 图上实例走 205 批量；仓库实例走 218 逐对，两件须同仓（服务端校验），按 WarehouseId 分组返回。
 * @param {number} armyId 源兵种规格 id
 * @returns {{total:number, map:string[], store:Array<{buildId:string, ids:string[]}>}}
 */
function mergePool(armyId) {
  var mapIds = [];
  var groups = Object.create(null);
  var store = [];
  var list = instances(armyId);
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    if (it.state !== 0 || it.march !== 0) continue;
    if (it.warehouseId === '0') {
      mapIds.push(it.id);
      continue;
    }
    var g = groups[it.warehouseId];
    if (!g) {
      g = groups[it.warehouseId] = { buildId: it.warehouseId, ids: [] };
      store.push(g);
    }
    g.ids.push(it.id);
  }
  var total = mapIds.length;
  for (var k = 0; k < store.length; k++) total += store[k].ids.length;
  return { total: total, map: mapIds, store: store };
}

/**
 * 多规格合兵源池（一次遍历）：合成链需要同时读多个相邻规格的可战实例。
 * 口径与 mergePool 相同（CanBattle：state=0 且 March==0；warehouseId='0' 归图上）。
 * @param {number[]} armyIds 源规格 id 列表
 * @returns {Object<number,{total:number, map:string[], store:Array<{buildId:string, ids:string[]}>}>}
 */
function mergePools(armyIds) {
  var ids = Array.isArray(armyIds) ? armyIds : [];
  var want = Object.create(null);
  var out = Object.create(null);
  for (var i = 0; i < ids.length; i++) {
    var id = Number(ids[i]) || 0;
    if (!(id > 0) || want[id]) continue;
    want[id] = 1;
    out[id] = { total: 0, map: [], store: [] };
  }
  var u = userData();
  if (!u || typeof u.userArmyForEach !== 'function') return out;
  var groups = Object.create(null);
  try {
    u.userArmyForEach(function (a) {
      if (!a) return;
      var aid = Number(a.ArmyId) || 0;
      if (!want[aid]) return;
      if ((Number(a.State) || 0) !== 0) return;
      if ((Number(a.March) || 0) !== 0) return;
      var sid = toIdStr(a.Id != null ? a.Id : a.id);
      if (!sid) return;
      var rec = out[aid];
      var wh = a.WarehouseId == null ? '0' : String(a.WarehouseId);
      if (wh === '0') {
        rec.map.push(sid);
        rec.total++;
        return;
      }
      var key = aid + '#' + wh;
      var g = groups[key];
      if (!g) {
        g = groups[key] = { buildId: wh, ids: [] };
        rec.store.push(g);
      }
      g.ids.push(sid);
      rec.total++;
    });
  } catch (e) {
    return out;
  }
  return out;
}

/**
 * 协议应答回写：218 仓库逐对合兵成功后升级目标实例（本模块唯一写口）。
 *
 * 口径对齐游戏 ItemMergeController.mergeArmyCallback 的单 target 分支：仓库合兵服务端不推升级，
 * 由客户端回调 UserData.updateArmyById(targetId, armyId) 落地。缺这一笔，目标实例在客户端永远停在
 * 旧 ArmyId：计划/面板把已升级实例当旧料重复选（补员后缺口不降），再次合兵则被服务端按已升级拒绝
 * （army_123537「超过了单位当前最大等级，无法合成」，s=3 还会触发游戏原生错误弹窗）。
 *
 * @param {*} targetId 目标实例 id（Long/十进制串，按 64 位串化）
 * @param {number} newArmyId 应答 armyId（升级后的规格 id）
 * @returns {boolean} 是否已回写；实例不在场/符号缺失/抛错均 false，由调用方降级记日志
 */
function applyMergeUpgrade(targetId, newArmyId) {
  var sid = toIdStr(targetId);
  var aid = Number(newArmyId) || 0;
  var u = userData();
  if (!sid || !(aid > 0) || !u || typeof u.updateArmyById !== 'function') return false;
  try {
    u.updateArmyById(sid, aid);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * 该规格对应军种的驻兵仓建筑（BagBatchPutArmy.getWareHouseGroupByArmyType 同款）。
 * 仓库空位本身在 137 GET_WAREHOUSE_INFO 应答里，本方法只给建筑实例 id。
 * @param {number} armyId 兵种规格 id
 * @returns {Array<{id:string, group:number}>} 建筑实例 id 升序；表未就绪/无仓库回 []
 */
function warehouseBuildings(armyId) {
  var sp = spec(armyId);
  var group = WAREHOUSE_GROUP[sp ? sp.type : 0];
  var u = userData();
  var out = [];
  if (!(group > 0) || !u || typeof u.getBuildingArrayByBuildingGroup !== 'function') return out;
  var arr;
  try {
    arr = u.getBuildingArrayByBuildingGroup(group);
  } catch (e) {
    return out;
  }
  if (!Array.isArray(arr)) return out;
  for (var i = 0; i < arr.length; i++) {
    var id = arr[i] ? toIdStr(arr[i].Id != null ? arr[i].Id : arr[i].id) : '';
    if (id) out.push({ id: id, group: group });
  }
  out.sort(function (a, b) {
    return Number(a.id) - Number(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  return out;
}

/**
 * 驻兵仓已占用格数（BagBatchPutArmy.getWarehouseOccupation 同款：按 WarehouseId 计实例数）。
 * @param {string|number} buildId 仓库建筑实例 id
 * @returns {number}
 */
function warehouseOccupancy(buildId) {
  var bid = buildId == null ? '' : String(buildId);
  var u = userData();
  var n = 0;
  if (!bid || bid === '0' || !u || typeof u.userArmyForEach !== 'function') return 0;
  try {
    u.userArmyForEach(function (a) {
      if (a && String(a.WarehouseId) === bid) n++;
    });
  } catch (e) {
    return 0;
  }
  return n;
}

/**
 * 指定军种的全部重伤计数（244 一键治疗按 Data.type 全量收，不只目标规格）。
 * 单次遍历实例 + ARMY 行军种映射，避免逐规格重复扫 _armysMap。
 * @param {number} type 101/201/301
 * @returns {number}
 */
function injuredByType(type) {
  var t = Number(type) || 0;
  if (!(t > 0)) return 0;
  var rows = l10n.tableRows('ARMY');
  var types = Object.create(null);
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!row) continue;
    var id = Number(row.id) || 0;
    if (id > 0) types[id] = Number(row.type) || 0;
  }
  var u = userData();
  if (!u || typeof u.userArmyForEach !== 'function') return 0;
  var n = 0;
  try {
    u.userArmyForEach(function (a) {
      if (!a || (Number(a.State) || 0) !== 1) return;
      if (types[Number(a.ArmyId) || 0] === t) n++;
    });
  } catch (e) {
    return 0;
  }
  return n;
}

/**
 * 军种中文标签（视图分组用）。
 * @param {number} type 101/201/301
 * @returns {string}
 */
function typeLabel(type) {
  return TYPE_LABELS[Number(type) || 0] || '';
}

/**
 * 战备坞（兵种部分）ACL 面：读方法只读、异常降级为空计数（日志由 feat 侧按业务打）；
 * 写面仅 applyMergeUpgrade（协议应答回写，见其注释）。
 * @type {object}
 */
export const army = {
  ready: ready,
  states: states,
  available: available,
  availableMap: availableMap,
  boxed: boxed,
  index: index,
  injuredByType: injuredByType,
  spec: spec,
  specs: specs,
  ownedIds: ownedIds,
  instances: instances,
  mergePool: mergePool,
  mergePools: mergePools,
  applyMergeUpgrade: applyMergeUpgrade,
  warehouseBuildings: warehouseBuildings,
  warehouseOccupancy: warehouseOccupancy,
  typeLabel: typeLabel,
};
