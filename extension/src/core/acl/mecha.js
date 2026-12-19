/**
 * ACL 域切片 · 战备坞（机甲）只读面（core/acl/mecha.js）
 *
 * 收口「机甲列表/六态/维修资源/图标路径」的全部游戏符号读取，供 feats/battle/war-dock 消费：
 *   - 列表与状态：优先 MechaController 原生投影；subpack2 Real 未接管（没进过机库）时，用
 *     UserData.MechaList/MechaPartList + Mecha/Mecha_part 表复刻 getMyMechaList/getMechaStateByMecha
 *     的判定（源码逐行对拍，见 localList/stateOf 注释），保证坞在任何场景都能列出机甲。
 *   - 维修四手段资源（口径同 MechaMainPanel.repairBtnClick 组装 UseObjectPanel 的四组数据）：
 *     城防 = DataConfig 6000086 的 skinId + UserData.MyCastleFace[skinId].endTime；
 *     圣杯 = CSHuntController.getGrailSkillFixMechaNum()；
 *     修理技能 = getMechaRepairSkillList()（依赖 Real 实例，缺失降级为空）；
 *     道具 = getMechaRepairItemCfgList()（Real 缺失/抛错时按 ITEM.type ∈ 维修道具枚举宽列兜底）。
 *   - 图标路径：getFullPathByMechaIdAndType 同款拼接（image/mecha/<model>_icon_big）；
 *     实证：`_icon_small_*` 系列不在主 bundle（getDirWithPath('image/mecha') 227 项无此系列，
 *     游戏代码也无调用方），BigIcon 全部可载（2026-12-07 真机探针）。
 *   - 主题机甲（mechaId>=1e4，含无双小队额外机甲）：游戏口径 checkLegendTeamMechaExpired——
 *     `!(mechaId<1e4 || CrossUtils.isTeamLegendServer())`，即仅无双服展示；列表按同款过滤。
 *
 * 证据：
 *   - 游戏源码 subpack2/RealMechaController（getMyMechaList/getMechaStateByMecha/
 *     getMechaRepairSkillList/getMechaRepairItemCfgList/getFullPathByMechaIdAndType/getGrailSkillFixMechaNum
 *     逐行对拍）、Script/MechaController（MechaState/MechaResType 枚举与门面类）。
 *   - dashcam 录制（账号 14179309129759）：20032 单机甲载荷 {cureCd,level,marching,skinId,mechaId,exp,armyType}、
 *     5501 全量、5531 修理 req {skillId,targetMechaId} → resp {skill:{skillId,useCount}}。
 *
 * 合规：本切片全部为只读查询/标量投影（不返回游戏对象图，防池化复用）；修理由 feat 侧经 net 发包。
 */
import { game } from '../game.js';
import { SYM, probe, ns, userData } from '../acl-engine.js';
import { l10n } from './l10n.js';
import { gameConf, gameData } from './game-data.js';
import { crossUtils } from './march.js';

/**
 * 机甲六态（MechaState 枚举，Script/MechaController 顶层导出实证）：
 * NoOpen=0 未开放 / None=1 无 / CannotFight=2 部件不全等不可战 / CanFight=3 可战 /
 * Marching=4 已出征 / Damage=5 损坏（cureCd 未到点）。
 * @type {{NoOpen:number, None:number, CannotFight:number, CanFight:number, Marching:number, Damage:number}}
 */
const MECHA_STATE = {
  NoOpen: 0,
  None: 1,
  CannotFight: 2,
  CanFight: 3,
  Marching: 4,
  Damage: 5,
};

/** @type {number} 母舰机体 id：getMechaStateByMecha 对 1008 恒判不可战（源码 `1008==e.mechaId&&(o=!1)`），坞内不展示 */
const MECHA_MOTHERSHIP_ID = 1008;

/** @type {number} Mecha_level 行 id 基数：getMechaLevelId(level_type, level) = 10000*level_type+level */
const MECHA_LEVEL_BASE = 10000;

/**
 * @type {number} 主题机甲 id 下界：mechaId>=1e4 属主题段（含无双小队额外机甲）。
 * 游戏 `checkLegendTeamMechaExpired(mechaId)` = `!(mechaId<1e4 || isTeamLegendServer())`——
 * 非无双服一律按「过期」跳过，无双服展示（LegendTeamController 源码实证）。
 */
const MECHA_THEME_ID_MIN = 10000;

/**
 * 是否无双（传奇小队/小队赛）服务器：CrossUtils.isTeamLegendServer() = `tmServerType===8`（源码实证）。
 * 判定器缺失/抛错时保守回 false（主题机甲不展示 = 普通服常态）。
 * @returns {boolean}
 */
function isLegendTeam() {
  try {
    var C = crossUtils();
    return !!(C && typeof C.isTeamLegendServer === 'function' && C.isTeamLegendServer());
  } catch (e) {
    return false;
  }
}

/**
 * 主题机甲是否应按游戏口径跳过：mechaId>=1e4 且当前不是无双服（checkLegendTeamMechaExpired 同款）。
 * @param {number} mechaId 机甲 id
 * @returns {boolean}
 */
function themeExpired(mechaId) {
  return mechaId >= MECHA_THEME_ID_MIN && !isLegendTeam();
}

/** @type {number} DataConfig 6000086：城防维修技能对应的城市皮肤 id（repairBtnClick 与 checkIsHaveRepairMechaCondition 同源） */
const CFG_CASTLE_REPAIR_SKIN = 6000086;

/**
 * ITEM.type ∈ 本集合 = 机甲维修道具（GameDefine.ItemType 实证：MECHA_REPAIR=4014 / ENI_MECHA_REPAIR=199 /
 * LT_MECHA_REPAIR=188 / RM_MECHA_REPAIR=4020 / MM_MECHA_REPAIR=165）。
 * 仅作 getMechaRepairItemCfgList 不可用时的宽列兜底：这些道具都接受 param=mechaId 语义，
 * 当前场景用不上的会被服务器按场景拒（info 级提示，不会误消耗）。
 * @type {number[]}
 */
const REPAIR_ITEM_TYPES = [4014, 199, 188, 4020, 165];

/**
 * 机甲控制器类（Script 核心包门面，命名空间具名导出、无 .default；probe 只缓存类，
 * 实例每次现取——Real 接管发生在 subpack2 载入时刻，缓存实例会把「尚未接管」钉死整个页面）。
 * @returns {object|null}
 */
function mechaCtlClass() {
  return probe(SYM.modules.mechaCtrl + '.class', () => {
    var m = game.get(SYM.modules.mechaCtrl);
    var C = m && (m.MechaController || (m.default && m.default.MechaController));
    return C && typeof C.getInstance === 'function' ? C : null;
  });
}

/**
 * 机甲控制器实例（RealMechaController 接管后才有方法）；未接管返回 null（调用方走本地兜底）。
 * @returns {object|null}
 */
function mechaInst() {
  var C = mechaCtlClass();
  if (!C) return null;
  try {
    return C.getInstance() || null;
  } catch (e) {
    return null;
  }
}

/** @returns {number} 服务器当前秒（DataCenter.DATA.ServerTime，实时读；缺失 0） */
function serverNow() {
  try {
    var dc = game.get(SYM.modules.dataCenter);
    return Number(dc && dc.DATA && dc.DATA.ServerTime) || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 机甲显示名：Mecha 表 name 列是 loc 键，经 l10n.text 译文（MechaMainPanel `LOCAL.getText(o.mechaCfg.name)` 同源）。
 * @param {object|null} cfgRow Mecha 表行
 * @param {number} mechaId 机甲 id（兜底文案用）
 * @returns {string}
 */
function mechaName(cfgRow, mechaId) {
  var key = cfgRow && (cfgRow.name != null ? cfgRow.name : cfgRow.Name);
  if (!key) return '机甲 ' + mechaId;
  var t = l10n.text(String(key));
  return t || '机甲 ' + mechaId;
}

/**
 * 单条 MechaList 的安装部件归组（复刻 getMyMechaList 的 installPartList 构建语义）：
 * 遍历 UserData.MechaPartList，按 Mecha_part.set_id 归到本机甲，同一 position 去重——
 * 已安装的优先（`if (l.get(pos).isInstall || !part.isInstall) continue; l.set(pos, part)`）。
 * @param {object[]} parts UserData.MechaPartList
 * @param {number} mechaId 机甲 cfg id
 * @returns {Map<number, object>} position → 部件条目（{partId, isInstall, isBad, …}）
 */
function installPartMap(parts, mechaId) {
  var map = new Map();
  if (!Array.isArray(parts)) return map;
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (!part) continue;
    var row = l10n.tableRow('Mecha_part', part.partId);
    if (!row) continue;
    var setId = Number(row.set_id != null ? row.set_id : row.setId);
    if (setId !== mechaId) continue;
    var pos = Number(row.position);
    if (map.has(pos)) {
      var cur = map.get(pos);
      if (cur.isInstall || !part.isInstall) continue;
      map.set(pos, part);
    } else {
      map.set(pos, part);
    }
  }
  return map;
}

/**
 * 复刻 getMechaStateByMecha（源码逐行对拍）：
 *   ① mechaId<1e4：已安装且不坏的部件位置集合 vs mechaCfg.need_pos/min_num —— 数量不足或缺失任一位置 → CannotFight；
 *   ② 1008 母舰恒 CannotFight；
 *   ③ mechaServerData.marching → Marching；④ cureCd>ServerTime → Damage；否则 CanFight。
 * @param {number} mechaId 机甲 id
 * @param {object|null} cfgRow Mecha 表行
 * @param {Map<number, object>} partMap installPartMap 结果
 * @param {object|null} sd mechaServerData（MechaList 条目）
 * @param {number} now 服务器秒
 * @returns {number} MECHA_STATE 值
 */
function stateOf(mechaId, cfgRow, partMap, sd, now) {
  var can = true;
  if (mechaId < MECHA_THEME_ID_MIN && cfgRow) {
    var installed = [];
    partMap.forEach(function (p, pos) {
      if (Number(p.isBad) === 0 && p.isInstall) installed.push(String(pos));
    });
    var need = String(cfgRow.need_pos == null ? '' : cfgRow.need_pos).split('|');
    var minNum = Number(cfgRow.min_num) || 0;
    if (installed.length < minNum) can = false;
    else {
      for (var i = 0; i < need.length; i++) {
        if (installed.indexOf(need[i]) < 0) {
          can = false;
          break;
        }
      }
    }
  }
  if (mechaId === MECHA_MOTHERSHIP_ID) can = false;
  if (!can) return MECHA_STATE.CannotFight;
  if (sd && sd.marching) return MECHA_STATE.Marching;
  if (sd && Number(sd.cureCd) > now) return MECHA_STATE.Damage;
  return MECHA_STATE.CanFight;
}

/**
 * 投影一条机甲（标量字段，不返回游戏对象引用）。
 * @param {number} mechaId 机甲 id
 * @param {object|null} cfgRow Mecha 表行
 * @param {Map<number, object>} partMap 安装部件
 * @param {object|null} sd mechaServerData（MechaList 条目）
 * @param {number} now 服务器秒
 * @returns {{mechaId:number, name:string, level:number, skinId:number, armyType:number, state:number, marching:boolean, cureCd:number}}
 */
function project(mechaId, cfgRow, partMap, sd, now) {
  return {
    mechaId: mechaId,
    name: mechaName(cfgRow, mechaId),
    level: Number(sd && sd.level) || 0,
    skinId: Number(sd && sd.skinId) || 0,
    armyType: Number(sd && sd.armyType) || 0,
    state: stateOf(mechaId, cfgRow, partMap, sd, now),
    marching: !!(sd && sd.marching),
    cureCd: Number(sd && sd.cureCd) || 0,
  };
}

/**
 * 本地兜底列表（Real 未接管时）：UserData.MechaList + Mecha/Mecha_part 表，逻辑同 getMyMechaList(-1,true)。
 * @param {number} now 服务器秒
 * @returns {object[]}
 */
function localList(now) {
  var u = userData();
  var list = u && u.MechaList;
  if (!Array.isArray(list)) return [];
  var parts = u.MechaPartList || [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var sd = list[i];
    if (!sd) continue;
    var mechaId = Number(sd.mechaId) || 0;
    // 母舰 1008 不展示；主题机甲（>=1e4）仅无双服展示（checkLegendTeamMechaExpired 同款）
    if (!mechaId || mechaId === MECHA_MOTHERSHIP_ID || themeExpired(mechaId)) continue;
    var cfgRow = l10n.tableRow('Mecha', mechaId);
    out.push(project(mechaId, cfgRow, installPartMap(parts, mechaId), sd, now));
  }
  return out;
}

/**
 * 修理技能列表（仅 Real 可用；subpack2 未接管返回 []——技能归属部件的 buff/芯片，无法本地复刻）：
 * getMechaRepairSkillList 已按 Mecha_skill 表 `effect_buff_type='4' && effect='1'` 过滤，
 * 每项 {mechaId 技能所属机甲, skillId, name loc 键, maxTimes=para, times=max(0,para-useCount)}，
 * useCount 来自 Real 实例 specialSkillInfo（初始 []，仅 5531 成功回调更新）。
 * @returns {Array<{skillId:number, mechaId:number, name:string, times:number, maxTimes:number}>}
 */
function repairSkills() {
  var inst = mechaInst();
  if (!inst || typeof inst.getMechaRepairSkillList !== 'function') return [];
  try {
    var arr = inst.getMechaRepairSkillList() || [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var s = arr[i];
      if (!s) continue;
      var nameKey = s.name == null ? '' : String(s.name);
      out.push({
        skillId: Number(s.skillId) || 0,
        mechaId: Number(s.mechaId) || 0,
        name: nameKey ? l10n.text(nameKey) : '修理技能 ' + s.skillId,
        times: Math.max(0, Number(s.times) || 0),
        maxTimes: Math.max(0, Number(s.maxTimes) || 0),
      });
    }
    return out;
  } catch (e) {
    return [];
  }
}

/**
 * 城防维修手段：DataConfig 6000086 = 城皮肤 id；MyCastleFace[skinId] 存在且
 * `endTime > ServerTime || endTime === -1` 即可用（checkIsHaveRepairMechaCondition 同源）。
 * @param {number} now 服务器秒
 * @returns {{skinId:number, endTime:number, active:boolean}}
 */
function castleRepair(now) {
  var skinId = Number(gameConf.dataConfig(CFG_CASTLE_REPAIR_SKIN)) || 0;
  if (!(skinId > 0)) return { skinId: 0, endTime: 0, active: false };
  var u = userData();
  var face = u && u.MyCastleFace ? u.MyCastleFace[skinId] : null;
  if (face === undefined || face === null) return { skinId: skinId, endTime: 0, active: false };
  var endTime = Number(face.endTime) || 0;
  return {
    skinId: skinId,
    endTime: endTime,
    active: endTime === -1 || endTime > now,
  };
}

/**
 * 圣杯（夺宝奇兵神器技能）维修次数：CSHuntController.getInstance().getGrailSkillFixMechaNum()
 * （cross_treasure_grail 表 skill_type===3 时 max(0,skill_para-skillUseNum)）。
 * 门面形态同 feats/activity/cs-hunt/api.js（具名导出 + ns 兜底），子包未加载恒 0。
 * @returns {{times:number}}
 */
function grailRepair() {
  try {
    var m = game.get('CSHuntController');
    var K = m && (m.CSHuntController || ns(m));
    var inst = K && typeof K.getInstance === 'function' ? K.getInstance() : null;
    var n =
      inst && typeof inst.getGrailSkillFixMechaNum === 'function'
        ? Number(inst.getGrailSkillFixMechaNum()) || 0
        : 0;
    return { times: n > 0 ? Math.floor(n) : 0 };
  } catch (e) {
    return { times: 0 };
  }
}

/**
 * 维修道具（背包持有）：优先 getMechaRepairItemCfgList 的当前场景列表（源码按征服者/ENI/Preview/中立/
 * 传奇/大师/CQ25 七来源 concat）；调用抛错或无结果时退回 ITEM.type ∈ REPAIR_ITEM_TYPES 的宽列。
 * 只返回 amount>0 的项（getMechaRepairItemCfgList 的持有过滤同口径）。
 * @returns {Array<{itemId:number, name:string, amount:number}>}
 */
function repairItems() {
  var out = [];
  var seen = Object.create(null);
  var push = function (row) {
    if (!row) return;
    var id = Number(row.id != null ? row.id : row.Id);
    if (!(id > 0) || seen[id]) return;
    var amount = gameData.itemAmount(id);
    if (!(amount > 0)) return;
    seen[id] = 1;
    var nameKey = row.name != null ? row.name : row.Name;
    out.push({
      itemId: id,
      name: nameKey ? l10n.text(String(nameKey)) : '道具 ' + id,
      amount: amount,
    });
  };

  var inst = mechaInst();
  var native = null;
  if (inst && typeof inst.getMechaRepairItemCfgList === 'function') {
    try {
      native = inst.getMechaRepairItemCfgList();
    } catch (e) {
      native = null; // 活动控制器栈不齐时源码内部会抛（无 try/catch），降级宽列
    }
  }
  if (Array.isArray(native) && native.length) {
    native.forEach(push);
    return out;
  }
  var rows = l10n.tableRows('ITEM');
  for (var i = 0; i < rows.length; i++) {
    if (REPAIR_ITEM_TYPES.indexOf(Number(rows[i] && rows[i].type)) >= 0) push(rows[i]);
  }
  return out;
}

/**
 * 机甲图标 bundle 路径（getFullPathByMechaIdAndType 的 BigIcon 分支同款）：
 * model_name 取 Mecha 表，皮肤覆盖 Mecha_skin.skin_model_name，拼 `<model>_icon_big`。
 * 不用 `_icon_small_fix|unfix`——真机探针实证该系列不在主 resources bundle（游戏代码亦无调用方）；
 * 损坏态由视图层灰度滤镜区分，不切图。
 * @param {number} mechaId 机甲 id
 * @param {number} [skinId] 机甲皮肤 id（0/缺省不覆盖）
 * @returns {string}
 */
function iconPath(mechaId, skinId) {
  var row = l10n.tableRow('Mecha', mechaId);
  var model = row && row.model_name != null ? String(row.model_name).trim() : '';
  if (!model) model = 'mecha_1001';
  if (skinId) {
    var skin = l10n.tableRow('Mecha_skin', skinId);
    var sn = skin && skin.skin_model_name != null ? String(skin.skin_model_name).trim() : '';
    if (sn) model = sn;
  }
  return 'image/mecha/' + model + '_icon_big';
}

/**
 * 部队是否机甲编队：ARMY 表 mecha_id 非空即机甲专属行（RealMarchStorageController 同源判定
 * `s.mecha_id → getMyMechaList(s.mecha_id)`）。机甲随军出征时在 armyInfoList 里就是一个 armyId 条目，
 * armyNum 即机甲数量=血量（用户实证口径，见 docs/feat-war-dock-mecha.md §2）。
 * @param {number} armyId 部队 id（armyInfoList[].armyId）
 * @returns {number} 机甲 id；非机甲部队回 0
 */
function armyMechaId(armyId) {
  var id = Number(armyId) || 0;
  if (!(id > 0)) return 0;
  var row = l10n.tableRow('ARMY', id);
  return row ? Number(row.mecha_id) || 0 : 0;
}

/**
 * 芯片固定词条（MechaChipData.getChipBuff 同款）：chip_buff/para/para_upgrade 三列按位拼接，
 * 数值 = 基础值 + 每级增量 × 等级。
 * @param {object|null} cfg Mecha_chip 表行
 * @param {number} level 芯片等级
 * @returns {Array<{buffId:string,num:number}>}
 */
function chipBuffList(cfg, level) {
  if (!cfg) return [];
  var ids = String(cfg.chip_buff == null ? '' : cfg.chip_buff).split('|');
  var para = String(cfg.chip_buff_para == null ? '' : cfg.chip_buff_para).split('|');
  var up = String(cfg.chip_buff_para_upgrade == null ? '' : cfg.chip_buff_para_upgrade).split('|');
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    var id = String(ids[i] || '').trim();
    if (!id || id === '0') continue;
    out.push({
      buffId: id,
      num: (parseInt(para[i], 10) || 0) + (parseInt(up[i], 10) || 0) * level,
    });
  }
  return out;
}

/**
 * 芯片随机词条（MechaChipData.getRanBuff 同款）：rndAttrs 形如 `下标;数值|…`，
 * 下标映射 chip_buff_rd 列得到 EFFECTBUFF id。
 * @param {object|null} cfg Mecha_chip 表行
 * @param {string} rndAttrs 随机词条串
 * @returns {Array<{buffId:string,num:number}>}
 */
function chipRndBuffList(cfg, rndAttrs) {
  var raw = rndAttrs == null ? '' : String(rndAttrs);
  if (!cfg || !raw) return [];
  var rd = String(cfg.chip_buff_rd == null ? '' : cfg.chip_buff_rd).split('|');
  var parts = raw.split('|');
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    var kv = parts[i].split(';');
    if (kv.length < 2) continue;
    var buffId = rd[Number(kv[0])] ? String(rd[Number(kv[0])]) : '';
    if (!buffId || buffId === '0') continue;
    out.push({ buffId: buffId, num: parseInt(kv[1], 10) || 0 });
  }
  return out;
}

/**
 * 单条芯片词条 → 可展示面（EFFECTBUFF.value_type>1 归一为百分比，口径同 chipSummaryOf）。
 * @param {Array<{buffId:string,num:number}>} list 原始词条
 * @returns {Array<{buffId:string,name:string,percent:boolean,num:number}>}
 */
function effectBuffView(list) {
  var arr = Array.isArray(list) ? list : [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var buffId = String(arr[i].buffId || '');
    if (!buffId || buffId === '0') continue;
    var row = l10n.tableRow('EFFECTBUFF', buffId);
    var vt = Number(row && row.value_type) || 0;
    var num = Number(arr[i].num) || 0;
    if (vt > 1) num = (num / vt) * 100;
    var name = row && row.string != null ? l10n.text(String(row.string)) || '' : '';
    out.push({
      buffId: buffId,
      name: name || '效果 ' + buffId,
      percent: vt > 1,
      num: Math.round(num * 100) / 100,
    });
  }
  return out;
}

/**
 * 芯片词条汇总（MechaChipPanel.recombinationBuffArr + MechaChipBuffPandectPanel 同口径）：
 * 固定词条与随机词条按 buffId 去重求和；EFFECTBUFF.value_type>1 时归一为百分比（num/value_type*100）。
 * @param {number} mechaId 机甲 id
 * @returns {{count:number, suitCount:number, attrs:Array<{buffId:string,name:string,percent:boolean,num:number}>}}
 */
function chipSummaryOf(mechaId) {
  var chips = chipsOf(mechaId);
  var acc = Object.create(null);
  var order = [];
  var core = null;
  for (var c = 0; c < chips.length; c++) {
    if (chips[c].position === 0) core = chips[c];
    var lists = [chips[c].buffs, chips[c].rndBuffs];
    for (var l = 0; l < lists.length; l++) {
      var arr = Array.isArray(lists[l]) ? lists[l] : [];
      for (var i = 0; i < arr.length; i++) {
        var buffId = String(arr[i].buffId || '');
        if (!buffId || buffId === '0') continue;
        var row = l10n.tableRow('EFFECTBUFF', buffId);
        var vt = Number(row && row.value_type) || 0;
        var num = Number(arr[i].num) || 0;
        if (vt > 1) num = (num / vt) * 100;
        var hit = acc[buffId];
        if (!hit) {
          hit = acc[buffId] = {
            buffId: buffId,
            name: row && row.string != null ? l10n.text(String(row.string)) || '' : '',
            percent: vt > 1,
            num: 0,
          };
          if (!hit.name) hit.name = '效果 ' + buffId;
          order.push(buffId);
        }
        hit.num += num;
      }
    }
  }
  var suitCount = 0;
  if (core && (core.setGroup > 0 || core.setId > 0)) {
    for (var s = 0; s < chips.length; s++) {
      if (chips[s].position === 0) continue;
      if (
        (core.setGroup > 0 && chips[s].setGroup === core.setGroup) ||
        (core.setGroup <= 0 && core.setId > 0 && chips[s].setId === core.setId)
      ) {
        suitCount++;
      }
    }
  }
  var attrs = [];
  for (var k = 0; k < order.length; k++) {
    var a = acc[order[k]];
    a.num = Math.round(a.num * 100) / 100;
    attrs.push(a);
  }
  return { count: chips.length, suitCount: suitCount, attrs: attrs };
}

/**
 * 机甲技能描述（getMechaSkillDesc 同款）：Mecha_skill.desc 为语言键，desc_para 为 `|` 分隔参数。
 * @param {number|string} skillId Mecha_skill 主键
 * @returns {string}
 */
function mechaSkillDesc(skillId) {
  var row = l10n.tableRow('Mecha_skill', skillId);
  var key = row && row.desc != null ? String(row.desc) : '';
  if (!key) return '';
  var paras = String(row.desc_para == null ? '' : row.desc_para).split('|');
  return l10n.text.apply(null, [key].concat(paras));
}

/**
 * 芯片套装属性（MechaChipDetailPanel.initSuitNode 同款）：核心芯片 set_id 取 Mecha_chip_set，
 * suit_buff 形如 `count,Mecha_skill id|…`；套装件数 = 与核心 set_group_id 相同的非核心芯片数。
 * @param {number} mechaId 机甲 id
 * @returns {{name:string, count:number, tiers:Array<{need:number,label:string,desc:string,active:boolean}>}|null}
 */
function chipSetOf(mechaId) {
  var chips = chipsOf(mechaId);
  var core = null;
  for (var i = 0; i < chips.length; i++) {
    if (chips[i].position === 0) {
      core = chips[i];
      break;
    }
  }
  if (!core || !(core.setId > 0)) return null;
  var count = 0;
  for (var c = 0; c < chips.length; c++) {
    if (chips[c].position === 0) continue;
    if (
      (core.setGroup > 0 && chips[c].setGroup === core.setGroup) ||
      (core.setGroup <= 0 && chips[c].setId === core.setId)
    ) {
      count++;
    }
  }
  var row = l10n.tableRow('Mecha_chip_set', core.setId);
  var name = row && row.name != null ? l10n.text(String(row.name)) || '' : '';
  var tiers = [];
  var pairs = String((row && row.suit_buff) || '').split('|');
  for (var p = 0; p < pairs.length; p++) {
    var kv = pairs[p].split(',');
    if (kv.length < 2) continue;
    var need = parseInt(kv[0], 10) || 0;
    var skillId = String(kv[1] || '').trim();
    if (!(need > 0) || !skillId) continue;
    var desc = mechaSkillDesc(skillId);
    if (!desc) continue;
    var label = l10n.text('Mecha2001_05', need);
    if (!label || label.indexOf('Mecha2001_05') === 0) label = need + ' 件';
    tiers.push({ need: need, label: label, desc: desc, active: count >= need });
  }
  return { name: name || '套装', count: count, tiers: tiers };
}

/**
 * 机甲战力（RealMechaController.getMyMechaList 同款）：
 * 已安装且不坏的部件 power + Mecha_level 逐级累计（equal_science 跳过）
 * + 每枚芯片 Mecha_chip_update[level+1].give_power<color>。
 * @param {number} mechaId 机甲 id
 * @param {number} level 机甲等级
 * @returns {number}
 */
function powerOf(mechaId, level) {
  var id = Number(mechaId) || 0;
  if (!(id > 0)) return 0;
  var cfg = l10n.tableRow('Mecha', id);
  var u = userData();
  var map = installPartMap(u && u.MechaPartList ? u.MechaPartList : [], id);
  var total = 0;
  map.forEach(function (p) {
    if (!p || !p.isInstall || Number(p.isBad)) return;
    var row = l10n.tableRow('Mecha_part', p.partId);
    total += Number(row && row.power) || 0;
  });
  var levelType = Number(cfg && cfg.level_type) || 0;
  var lv = Math.max(0, Number(level) || 0);
  if (levelType && lv && !(cfg && cfg.equal_science)) {
    for (var f = 0; f < lv; f++) {
      var row = l10n.tableRow('Mecha_level', MECHA_LEVEL_BASE * levelType + f);
      total += Number(row && row.power) || 0;
    }
  }
  var chips = chipsOf(id);
  for (var i = 0; i < chips.length; i++) {
    var up = l10n.tableRow('Mecha_chip_update', chips[i].level + 1);
    total += Number(up && up['give_power' + chips[i].color]) || 0;
  }
  return total;
}

/**
 * 部件完好统计：已安装且不坏 / 该机甲全部部件槽位数（Mecha_part.set_id 归类）。
 * need_pos 只是必须覆盖的位置（数量可少于总槽位），不能当分母——否则会出现「9 / 4」。
 * @param {number} mechaId 机甲 id
 * @returns {{installed:number, total:number}}
 */
function partStatsOf(mechaId) {
  var id = Number(mechaId) || 0;
  var cfg = l10n.tableRow('Mecha', id);
  var u = userData();
  var map = installPartMap(u && u.MechaPartList ? u.MechaPartList : [], id);
  var installed = 0;
  map.forEach(function (p) {
    if (p && p.isInstall && !Number(p.isBad)) installed++;
  });
  var rows = l10n.tableRows('Mecha_part');
  var slots = 0;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var setId = Number(r && (r.set_id != null ? r.set_id : r.setId));
    if (setId === id) slots++;
  }
  var need = cfg && cfg.need_pos != null ? String(cfg.need_pos).split('|').length : 0;
  return { installed: installed, total: Math.max(installed, slots, need, map.size) };
}

/**
 * 已装备芯片投影：UserData.getMechaEquipMapById(mechaId) 是 Map<position, MechaChipData>，
 * 芯片图标直接用 cfg.icon（MechaChipIcon 走 UpdateSpriteFrame(e.icon) 全路径），按位号升序。
 * buffs/rndBuffs 为原始词条（MechaChipData.getChipBuff/getRanBuff 同款），供上层汇总。
 * @param {number} mechaId 机甲 id
 * @returns {Array<{position:number, chipId:number, level:number, icon:string, color:number, setId:number, setGroup:number, maxLevel:number, buffs:Array<{buffId:string,num:number}>, rndBuffs:Array<{buffId:string,num:number}>}>}
 */
function chipsOf(mechaId) {
  var id = Number(mechaId) || 0;
  if (!(id > 0)) return [];
  var u = userData();
  var map;
  try {
    map = u && typeof u.getMechaEquipMapById === 'function' ? u.getMechaEquipMapById(id) : null;
  } catch (e) {
    map = null;
  }
  if (!map || typeof map.forEach !== 'function') return [];
  var out = [];
  map.forEach(function (chip) {
    if (!chip) return;
    var cfg = chip.cfg || null;
    var pos = Number(cfg && cfg.position);
    if (!(pos >= 0)) return;
    // 名称列是 chip_name（MechaChipDetailPanel.onShow: LOCAL.getText(cfg.chip_name)），不是 name
    var name = cfg && cfg.chip_name != null ? l10n.text(String(cfg.chip_name)) || '' : '';
    out.push({
      position: pos,
      chipId: Number(chip.chipId) || 0,
      level: Number(chip.level) || 0,
      icon: cfg && cfg.icon != null ? String(cfg.icon) : '',
      name: name,
      color: Number(cfg && cfg.color) || 0,
      setId: Number(cfg && cfg.set_id) || 0,
      setGroup: Number(cfg && cfg.set_group_id) || 0,
      maxLevel: Number(cfg && cfg.max_lv) || 0,
      buffs: chipBuffList(cfg, Number(chip.level) || 0),
      rndBuffs: chipRndBuffList(cfg, chip.rndAttrs),
      fixed: effectBuffView(chipBuffList(cfg, Number(chip.level) || 0)),
      rand: effectBuffView(chipRndBuffList(cfg, chip.rndAttrs)),
    });
  });
  out.sort(function (a, b) {
    return a.position - b.position;
  });
  return out;
}

/**
 * 本人 UID（过滤行军推送里的他人回显；缺登录数据回空串，调用方按「不过滤」保守处理）。
 * @returns {string}
 */
function selfUid() {
  var u = userData();
  return u && u.UID != null ? String(u.UID) : '';
}

/**
 * 战备坞（机甲部分）ACL 面：全部方法只读、异常吞掉降级（日志由 feat 侧按业务上下文打）。
 * @type {object}
 */
export const mecha = {
  /** @param {number} mechaId @returns {boolean} 是否母舰机体 1008（坞内不展示） */
  isMothership(mechaId) {
    return (Number(mechaId) || 0) === MECHA_MOTHERSHIP_ID;
  },

  /** @returns {object|null} 原生 RealMechaController 实例（5531 修理走其 useMechaRepairSkill） */
  native: mechaInst,

  /** @returns {number} 服务器当前秒（缺数据源回 0，调用方按 0 保守处理） */
  serverNow: serverNow,

  /**
   * 已拥有机甲列表（过滤母舰 1008；主题机甲>=1e4 仅无双服展示，checkLegendTeamMechaExpired 同款）：
   * 优先原生 getMyMechaList(-1,false)，Real 未接管走本地兜底。无双小队给的额外机甲
   * （主题段）在无双服自动出现，普通服不列。
   * @returns {Array<{mechaId:number, name:string, level:number, skinId:number, armyType:number, state:number, marching:boolean, cureCd:number}>}
   */
  list() {
    var now = serverNow();
    var inst = mechaInst();
    if (inst && typeof inst.getMyMechaList === 'function') {
      try {
        // 第二参 false = 不做主题段过滤，由本层按 checkLegendTeamMechaExpired 口径处理
        // （无双服展示 >=1e4 的额外机甲，普通服过滤；母舰 1008 恒过滤）
        var arr = inst.getMyMechaList(-1, false) || [];
        var u = userData();
        var parts = u && u.MechaPartList ? u.MechaPartList : [];
        var out = [];
        for (var i = 0; i < arr.length; i++) {
          var e = arr[i];
          if (!e) continue;
          var mechaId = Number(e.mechaId) || 0;
          if (!mechaId || mechaId === MECHA_MOTHERSHIP_ID || themeExpired(mechaId)) continue;
          var state = MECHA_STATE.NoOpen;
          try {
            state = Number(inst.getMechaStateByMecha(e));
          } catch (err) {
            state = MECHA_STATE.NoOpen;
          }
          var cfg = e.mechaCfg || null;
          var sd = e.mechaServerData || null;
          var item = project(mechaId, cfg, installPartMap(parts, mechaId), sd, now);
          item.state = state; // 原生状态优先（Real 接管时以其判定为准）
          out.push(item);
        }
        return out;
      } catch (e) {
        // Real 实例抖动/签名漂移：落回本地兜底，下次刷新自愈
      }
    }
    return localList(now);
  },

  /**
   * 维修四手段资源可用面（口径同 MechaMainPanel.repairBtnClick 组装的 UseObjectPanel 数据）。
   * @returns {{skills:Array<{skillId:number, mechaId:number, name:string, times:number, maxTimes:number}>, castle:{skinId:number, endTime:number, active:boolean}, grail:{times:number}, items:Array<{itemId:number, name:string, amount:number}>}}
   */
  repairers() {
    return {
      skills: repairSkills(),
      castle: castleRepair(serverNow()),
      grail: grailRepair(),
      items: repairItems(),
    };
  },

  /** @param {number} armyId @returns {number} armyId 对应的机甲 id（0=非机甲部队） */
  armyMechaId: armyMechaId,

  /** @param {number} mechaId @returns {Array<object>} 已装备芯片（位号升序，标量投影） */
  chips: chipsOf,

  /** @param {number} mechaId @returns {{count:number, suitCount:number, attrs:Array<object>}} 芯片词条汇总 */
  chipSummary: chipSummaryOf,

  /** @param {number} mechaId @returns {{name:string,count:number,tiers:Array<object>}|null} 芯片套装属性 */
  chipSet: chipSetOf,

  /** @param {number} mechaId @param {number} level @returns {number} 机甲战力（部件+等级+芯片升级） */
  power: powerOf,

  /** @param {number} mechaId @returns {{installed:number,total:number}} 部件完好统计 */
  parts: partStatsOf,

  /** @returns {string} 本人 UID（缺登录数据回空串） */
  selfUid: selfUid,

  iconPath: iconPath,
};
