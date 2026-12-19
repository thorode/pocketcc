/**
 * 战备坞（feats/battle/war-dock，reactor 说明书形态；feat id = warDock，配置/几何存储键保留历史 mechaDock 值）——
 * 世界地图底部中央（原生快捷入口行上方）的内联坞。
 *
 * 目录：dock/ 只做容器（拖拽/吸附/折行/遮挡/图标加载），mecha/ 是机甲内容（维修与行军账本），
 * troop/ 是兵种内容（计数、补员计划与修复执行），cityskill/ 城皮技能（1752/1753）、potion/ 阿米药剂
 * （涂纹三件套 815）、shield/ 护盾（道具 910 + 秘密武器能量罩 4169/4170）、gear/ 三者共用气泡视图；
 * 本文件只保留槽位清单、配置与生命周期编排。道具类槽一律手动确认，不自动释放。
 *
 * 玩法链路：
 *   - 数据面：core/acl/mecha 只读投影（MechaController 原生优先、UserData.MechaList 本地兜底）；
 *     列表按游戏口径过滤（母舰 1008 不展示；主题机甲 mechaId>=1e4 仅无双服展示——
 *     checkLegendTeamMechaExpired 同款，无双小队给的额外机甲在无双服自动出现）；
 *     兵种面走 core/acl/army 只读投影（ARMY 士兵规格 + _armysMap 逐 State 计数 + ArmyBoxs 兵箱库存）；
 *   - 槽位清单 slots：配置驱动（kind+ref 唯一，顺序即坞槽顺序）；旧 showIds 白名单 v1 一次性迁移到
 *     机甲槽（迁移只拦「添加」不截断存量；空列表显式落盘=用户配 0 槽）。兵种槽 P2 只读投影
 *     （环=可战/目标充盈度、角标缺 N、点击只 toast），补员确认与发包在 P4/P5；
 *   - 出征血量（用户口径：armyNum 即机甲数量=血量）：10019 全状态推送 + 856 全量对账喂 marchHp 账本，
 *     分母=同一 marchId 首见 armyNum（出发推送最先到）；机甲 state=4 时环显示 cur/full，无账本按满环；
 *   - 点击：损坏机甲→四手段确认气泡；出征中机甲→镜头定位（先 flyTo 到插值出的队列当前格，
 *     新图再 flyMarch 原生聚焦——旧图 todo switch 无 JUMP_TO_MARCH_CLICK 分支会静默丢弃，
 *     驻防/采集/到达态取目标点=驻防点）；其他状态只 toast；
 *   - 推送：20032（单机甲变更）/20033（部件变更）/20059（特殊技能次数）到达即全量刷新；
 *     5501（全量）应答同刷；30s 兜底对账（推送缺失时环不会停住）；
 *   - 维修（用户拍板四种手段全做 + 全自动择优；点击损坏机甲弹确认气泡——默认只显示「将使用：X」，
 *     「确认维修」即发，被服务器明确拒绝时自动降一级换下一种（仅一次）；
 *     「手动选择」展开四手段自行挑选，手动选定即契约，被拒不自动换）：
 *       ① 修理技能 5531（PBV2）：走原生 MechaController.useMechaRepairSkill(skillId,targetMechaId,cb)，
 *          保证游戏实例 specialSkillInfo 同步（成功回调回写 useCount）；应答由 ctx.on.resp(5531) 兜底刷新，
 *          4s 无应答按「已发送」收口（原生回调仅成功时触发）；
 *       ② 城防技能 1753（V1 JSON）：net.sendGuarded {skinId:DataConfig6000086, mechaId}；
 *       ③ 圣杯修复 7585（PBV1）：net.sendGuarded {header:{},crossTreasureGrailCureMecha:{mechaSpecId}}；
 *       ④ 维修道具 815（V1 JSON）：net.sendGuarded {itemid,amount:1,param:String(mechaId)}（ItemUtils.useItem 同款）。
 *   报文证据：dashcam 录制（账号 14179309129759，母舰机体维修链路）与游戏源码 MechaMainPanel.repairBtnClick；
 *   城防/圣杯/道具三手段录制无样本，按源码组装（用户已知）。
 *
 * 闸门：world 门控 kinds=['homeland','cross']（含天梯/盟决/征服者/无双各族）× places=['world'] ——
 *   秘境（kind=pab）由 world 门控的秘境隔离统一拦；战斗演出/大本营不显示。
 * 遮挡：地图上打开游戏原生浮层（邮件/活动/系统确认框…）时整坞隐藏让位——DOM 固定层压不住
 *   canvas 内面板；判据 = UIManager.DataPool/LoadingPanel + MsgBox 模态（ACL ui.covered()），
 *   OpenUIEvent/CloseUIEvent 即时隐藏/恢复 + 1s tick 全量重扫兑底。
 * 位置：坞可拖拽，几何 {anchor,leftGap,rightGap,bottomRatio,edgeW} 保存——水平三带吸附
 *   （贴左/居中/贴右：左带存坞左缘距屏幕左边距、右带存右缘距右边距、中间带贴中线；
 *   坞按实际尺寸贴边，resize 时贴边保持贴边、居中保持居中），竖直存中心距底部比例；
 *   贴边形态另存折行宽度 edgeW（=拖拽落点中心到最近屏幕边距离×2，越靠边越窄：
 *   4 图标 3+1 → 2+2 → 1×N 连续折行）；拖拽中 width 随指针实时渐变；
 *   落盘键 pocketcc.mechaDock.geom（历史键名，沿用旧值避免用户坞几何迁移；UID 命名空间内）。
 * 生命周期：run 建视图 + 订阅 + 首拉 + 1s tick；pause 销毁视图（rev/推送订阅由 reactor 自动摘除）。
 */
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { mecha, army, ui, presetMarch } from '../../../core/game-api.js';
import { storage } from '../../../core/storage.js';
import { configs, saveFeature } from '../../../core/registry.js';
import { bind, unbind, conflictsOf } from '../../../core/hotkeys.js';
import { formatHotkey, normHotkey } from '../../../core/keycodes.js';
import { installHomeSnap } from '../../../core/home-snap.js';
import { createView } from './dock/view.js';
import { normSlotGroups, normSlots, groupSlotRows } from './slots.js';
import {
  createMecha,
  AUTO_KIND_DEFAULT_ORDER,
  AUTO_KIND_LABELS,
  normAutoOrder,
  normAutoOff,
  stateText,
  isActiveMecha,
} from './mecha/index.js';
import {
  createTroop,
  UNIT_ROUTE_DEFAULT_ORDER,
  UNIT_ROUTE_DEFAULT_OFF,
  UNIT_ROUTE_LABELS,
  normUnitRoutes,
  normUnitRoutesOff,
} from './troop/index.js';
import { createCitySkill } from './cityskill/index.js';
import { createPotion } from './potion/index.js';
import { createShield } from './shield/index.js';
import { createPreset } from './preset/index.js';
import {
  PUSH_MECHA_ONE_CHANGE,
  PUSH_MECHA_PART_CHANGE,
  PUSH_MECHA_SKILL_INFOS,
  CMD_MECHA_GET_ALL,
  CMD_MECHA_USE_SPECIAL_SKILL,
  CMD_GET_ALL_MY_MARCH_INFO,
  PUSH_USER_MARCH_INFO,
  PUSH_PRESET_MARCH_DATA,
  CMD_USE_CITY_SKILL_SELF,
  CMD_OPEN_SHIELD_ITEM,
  PUSH_USER_SHIELD,
  PUSH_TOOL,
  PUSH_STATE,
  PUSH_HERO_SKILL_TIPS,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=MECHA_DOCK） */
const log = createLog('MECHA_DOCK');

/** @type {number} 兜底全量对账间隔（毫秒）：错过 20032/10019 推送时环会停住，30s 重读一次 */
const REFRESH_EVERY_MS = 30000;

/** @type {string} 坞几何持久化键（UID 命名空间内；{anchor,leftGap,rightGap,bottomRatio,edgeW} 三带吸附 + 贴边折行宽） */
const GEOM_KEY = 'pocketcc.mechaDock.geom'; // 历史键名：改名会让老用户坞位置/形态丢失

/** @type {object|null} 视图实例（pause 置空） */
var view = null;
/** @type {object|null} reactor 上下文（run 注入，pause 置空） */
var ctxRef = null;
/** @type {number} 上次全量刷新墙钟（毫秒） */
var lastRefreshMs = 0;
/** @type {number[]} 旧面板白名单 showIds（v0 兼容残留：一次性迁移到 slots 后不再作为显示真相） */
var showIds = [];
/** @type {Array<{id:string, kind:string, ref:number|string, enabled:boolean, target:number, src?:string, group?:string, hotkey?:string}>}
 * 槽位清单（显示唯一真相；顺序即坞槽顺序；kind+src+ref 全局唯一；mecha 槽 target 无意义恒 0） */
var slots = [];
/** @type {Array<{id:string, name:string}>} 分组清单（顺序即坞内行顺序；空组不渲染） */
var slotGroups = normSlotGroups(null);
/** @type {Object<string,string>} 已注册的槽位快捷键绑定 id → event.code（改键/删槽/暂停时差量摘挂） */
var boundSlotHotkeys = Object.create(null);
/** @type {boolean} 一次性槽位迁移是否已落盘（幂等闸；置位后不再从 showIds/列表重生） */
var slotsMigrated = false;
/** @type {string[]} 自动维修手段顺序（面板 autoOrder 归一，顺序即优先级；视图自动首选也用） */
var autoOrder = AUTO_KIND_DEFAULT_ORDER.slice();
/** @type {Object<string, boolean>} 不参与自动的手段 kind 集合（面板 autoOff） */
var autoOff = Object.create(null);
/** @type {boolean} 原生浮层遮挡态（邮件/活动/系统确认框打开时整坞隐藏让位，关完恢复） */
var covered = false;
/** @type {string} 兵种计数签名（1s 比对；合兵/训练落地后环与缺口角标要即时收口，不能等 30s 兜底） */
var troopSig = '';
/** @type {string} 战斗预设签名（可派数/编队/行军队列变化；仅配置预设槽时也能 1s 内收口缺口） */
var presetSig = '';

/**
 * 兵种槽计数签名（可战/伤兵/医院/在产）。UserData 是活数据，读标量很便宜；
 * 变化即触发一次全量重投影，保证补员完成后缺口角标 1s 内消失。
 * @returns {string}
 */
function troopSigOf() {
  var parts = [];
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if (!s.enabled || s.kind !== 'troop') continue;
    var st = army.states(s.ref);
    parts.push(s.ref + ':' + st.combat + ':' + st.hurt + ':' + st.hospital + ':' + st.producing);
  }
  return parts.join('|');
}

/**
 * 战斗预设计数签名（预设配置/目标兵种可派数/行军队列数/英雄闸）。每拍读标量，变化即重投影。
 * @returns {string}
 */
function presetSigOf() {
  var parts = [];
  var avail = null;
  var marches = null;
  var heroEnv = null;
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if (!s.enabled || s.kind !== 'presetQueue') continue;
    var raw;
    try {
      raw = presetMarch.get(s.ref);
    } catch (e) {
      raw = null;
    }
    if (!raw) {
      parts.push(s.ref + ':-');
      continue;
    }
    if (!avail) {
      avail = army.availableMap();
      marches = mechaCtl.marchList();
    }
    if (!heroEnv) heroEnv = presetCtl.heroSigEnv();
    var ids = [];
    var sig = s.ref + ':' + marches.length + ':';
    for (var j = 0; j < raw.armys.length; j++) {
      var a = raw.armys[j];
      sig += a.armyId + 'x' + a.num + (a.mechaId ? 'm' + a.mechaId : '') + ',';
      ids.push(a.armyId);
    }
    if (raw.extraArmy && raw.extraArmy.armyId > 0) {
      sig += 'e' + raw.extraArmy.armyId + 'x' + raw.extraArmy.armyNum + ',';
      ids.push(raw.extraArmy.armyId);
    }
    for (var k = 0; k < ids.length; k++) sig += ids[k] + '=' + (avail[ids[k]] || 0) + ',';
    sig += 'h' + presetCtl.heroSigOf(raw, heroEnv) + ',';
    parts.push(sig);
  }
  return parts.join('|');
}

const mechaCtl = createMecha({
  refresh: function () {
    refresh();
  },
});
const presetCtl = createPreset({
  refresh: function () {
    refresh();
  },
  marchList: function () {
    return mechaCtl.marchList();
  },
  pullMarches: function () {
    mechaCtl.pullMarches();
  },
});
const troopCtl = createTroop();
const cityCtl = createCitySkill({
  refresh: function () {
    refresh();
  },
});
const potionCtl = createPotion({
  refresh: function () {
    refresh();
  },
});
const shieldCtl = createShield({
  refresh: function () {
    refresh();
  },
});

/** 全量刷新：重读两类 ACL 投影，按槽位顺序交给视图。 */
function refresh() {
  if (!ctxRef || !ctxRef.alive()) return;
  // 兜底迁移重试：configure 时列表可能未就绪（早于 run 的 pullAll），此处每秒重试，
  // 一旦列表非空即一次性生成机甲槽并落盘（已迁移则立即返回，无额外开销）。
  migrateSlotsFromList();
  var mechaEnv = mechaCtl.beginRefresh();
  var presetEnv = presetCtl.beginRefresh();
  var armyReady = army.ready();
  var next = [];
  var rowKeys = [];
  var rows = groupSlotRows(slots, slotGroups);
  for (var r = 0; r < rows.length; r++) {
    var rowSlots = rows[r].slots;
    var keys = [];
    for (var k = 0; k < rowSlots.length; k++) {
      var slot = rowSlots[k];
      if (!slot.enabled) continue;
      var mi = null;
      if (slot.kind === 'mecha') {
        mi = mechaCtl.projectSlot(slot, mechaEnv);
      } else if (slot.kind === 'troop') {
        mi = troopCtl.projectSlot(slot, armyReady);
      } else if (slot.kind === 'presetQueue') {
        mi = presetCtl.projectSlot(slot, presetEnv, armyReady);
      } else if (slot.kind === 'citySkill') {
        mi = cityCtl.projectSlot(slot);
      } else if (slot.kind === 'potion') {
        mi = potionCtl.projectSlot(slot);
      } else if (slot.kind === 'shield') {
        mi = shieldCtl.projectSlot(slot);
      }
      if (!mi) continue;
      // 角标文案随投影下发（配置页与坞内图标同一套缩写：C_F/A_1/S_F5）
      mi.hk = slot.hotkey ? formatHotkey(slot.hotkey) : '';
      next.push(mi);
      keys.push(mi.key);
    }
    if (keys.length) rowKeys.push(keys);
  }
  lastRefreshMs = Date.now();
  troopSig = troopSigOf();
  presetSig = presetSigOf();
  if (view) {
    view.update({
      items: next,
      rows: rowKeys,
      repairers: mechaCtl.repairers(),
      now: mechaEnv.now,
      autoOrder: autoOrder,
      autoOff: normAutoOff(Object.keys(autoOff)),
    });
  }
}

/** 原生浮层让位同步：事件驱动 + tick 兜底，只在遮挡态翻转发日志。 */
function syncCover(forceHide) {
  if (!view) return;
  var now = !!forceHide;
  var names = [];
  if (!now) {
    var ret = ui.covered();
    now = !!(ret && ret.covered);
    names = (ret && ret.names) || [];
  }
  if (now === covered) return;
  covered = now;
  view.setCovered(now);
  if (now) log.debug('dock hidden by native ui. panels=%s', names.join(',') || '-');
  else log.debug('dock restored: no native ui panel open.');
}

/**
 * 每秒 tick：兵种执行对账 + 遮挡兜底 + 环刷新 + 30s 全量对账。
 * 每拍幂等补装 home-snap 钩子：坞只在大世界运行，HomeMap 类可能尚未加载（未进过基地），
 * 进基地后下一拍照装并立即预克隆，离开基地时 onSceneEnded 再克隆（训练落点来源）。
 */
function tick() {
  if (!ctxRef || !ctxRef.alive() || !view) return;
  installHomeSnap();
  troopCtl.checkExec();
  presetCtl.checkExec();
  syncCover();
  var tsig = troopSigOf();
  var psig = presetSigOf();
  if (tsig !== troopSig || psig !== presetSig) {
    troopSig = tsig;
    presetSig = psig;
    refresh();
  }
  var now = mecha.serverNow();
  view.tick(now);
  // 技能类槽的服务器态兜底拉取（TTL 30s，内部自闸）：城皮 1752 / 能量罩 4169
  var needCity = false;
  var needSkillShield = false;
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if (!s.enabled) continue;
    if (s.kind === 'citySkill') needCity = true;
    else if (s.kind === 'shield' && s.src === 'skill') needSkillShield = true;
  }
  cityCtl.pullIfDue(needCity);
  shieldCtl.pullIfDue(needSkillShield);
  if (Date.now() - lastRefreshMs >= REFRESH_EVERY_MS) {
    mechaCtl.pullMarches();
    refresh();
  }
}

/** 槽位归一化（分组/快捷键）见 ./slots.js；本文件只做装配与生命周期编排。 */

/**
 * 由机甲 id 列表生成机甲槽（一次性迁移用；mecha 槽 target 恒 0、enabled 恒 true）。
 * @param {number[]} ids 有序去重的 mechaId
 * @returns {Array<object>} 机甲槽清单
 */
function mechaSlotsFromIds(ids) {
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    if (ids[i] > 0) {
      out.push({
        id: 's' + (out.length + 1),
        kind: 'mecha',
        ref: ids[i],
        enabled: true,
        target: 0,
      });
    }
  }
  return out;
}

/**
 * 槽位一次性迁移（读盘期）：slots 已存在则归一；showIds 非空则从 showIds 生成；showIds 为空时
 * **不**在此处生成——兜底需要 mecha.list()（读盘期不可用），留给 configure() 在运行期补。
 * 幂等：slots 一旦存在（含空数组）即视为已迁移；空数组代表「用户配了 0 槽 → 隐藏坞」。
 * @param {object} c 面板配置（可含 showIds/slots）
 * @returns {object} 含归一 slots 的配置（slots 可能仍缺失，由 configure 兜底）
 */
function migrateSlots(c) {
  c = c || {};
  if (Array.isArray(c.slots)) {
    c.slots = normSlots(c.slots, normSlotGroups(c.slotGroups));
    return c;
  }
  var ids = [];
  var raw = Array.isArray(c.showIds) ? c.showIds : [];
  for (var i = 0; i < raw.length; i++) {
    var id = Number(raw[i]) || 0;
    if (id > 0 && ids.indexOf(id) < 0) ids.push(id);
  }
  if (ids.length) c.slots = normSlots(mechaSlotsFromIds(ids), normSlotGroups(c.slotGroups));
  // showIds 为空 → c.slots 仍缺失，configure() 运行期用 mecha.list() 兜底
  return c;
}

/**
 * 运行期兜底迁移（showIds 为空且尚未迁移时）：用当前机甲列表生成机甲槽并落盘。
 * **仅当列表非空才迁移落盘**——configure 早于 run 的 pullAll，数据可能未就绪；此时保持未迁移，
 * 由 refresh 每秒重试，直到列表就绪再一次性生成，避免把空/不全的列表写成空槽把坞永久砖死。
 * @returns {boolean} 是否完成迁移（false = 数据未就绪，待下次重试）
 */
function migrateSlotsFromList() {
  if (slotsMigrated) return true;
  var list;
  try {
    list = mecha.list();
  } catch (e) {
    return false;
  }
  var ids = [];
  for (var i = 0; i < list.length; i++) {
    if (isActiveMecha(list[i]) && list[i].mechaId > 0) ids.push(list[i].mechaId);
  }
  if (!ids.length) return false;
  slots = normSlots(mechaSlotsFromIds(ids), slotGroups);
  slotsMigrated = true;
  persistSlots();
  syncSlotHotkeys();
  return true;
}

/**
 * 面板配置变更（reactor setConfig 调用）：白名单/自动手段顺序即时生效（运行中重投影一次）。
 * @param {object} cfg 面板配置（已由 toModuleCfg 归一）
 */
function configure(cfg) {
  showIds = [];
  var ids = cfg && Array.isArray(cfg.showIds) ? cfg.showIds : [];
  for (var i = 0; i < ids.length; i++) {
    var id = Number(ids[i]) || 0;
    if (id > 0) showIds.push(id);
  }
  var rawSlots = cfg && cfg.slots;
  slotGroups = normSlotGroups(cfg && cfg.slotGroups);
  if (Array.isArray(rawSlots)) {
    slots = normSlots(rawSlots, slotGroups);
    slotsMigrated = true;
  } else if (!slotsMigrated) {
    if (showIds.length) {
      slots = normSlots(mechaSlotsFromIds(showIds), slotGroups);
      slotsMigrated = true;
      persistSlots();
    } else if (!migrateSlotsFromList()) {
      slots = [];
    }
  }
  autoOrder = normAutoOrder(cfg && cfg.autoOrder);
  autoOff = Object.create(null);
  var off = normAutoOff(cfg && cfg.autoOff);
  for (var j = 0; j < off.length; j++) autoOff[off[j]] = 1;
  mechaCtl.setAuto(autoOrder, off);
  troopCtl.setRoutes(cfg && cfg.unitRoutes, cfg && cfg.unitRoutesOff);
  presetCtl.setRoutes(cfg && cfg.unitRoutes, cfg && cfg.unitRoutesOff);
  syncSlotHotkeys();
  if (ctxRef && ctxRef.alive()) refresh();
}

/**
 * 持久化当前槽位清单到功能存储（兜底/迁移补写用；常规槽位编辑由面板层负责保存）。
 * 失败静默：下次 configure 再试。
 */
function persistSlots() {
  var f = null;
  for (var i = 0; i < reactor.list().length; i++) {
    if (reactor.list()[i].id === 'warDock') f = reactor.list()[i];
  }
  if (!f) return;
  try {
    var mem = configs[f.id] || {};
    mem.slots = slots;
    configs[f.id] = mem;
    Promise.resolve(saveFeature(f)).catch(function () {});
  } catch (e) {}
}

/** 槽位投影 key（与各控制器 projectSlot 的 key 规则一致；快捷键触发按它找坞内图标） */
function itemKeyOf(slot) {
  if (!slot) return '';
  if (slot.kind === 'mecha') return 'm' + slot.ref;
  if (slot.kind === 'troop') return 't' + slot.ref;
  if (slot.kind === 'presetQueue') return 'q' + slot.ref;
  if (slot.kind === 'citySkill') return 'c' + slot.ref;
  if (slot.kind === 'potion') return 'p' + slot.ref;
  if (slot.kind === 'shield') return (slot.src === 'skill' ? 'sk' : 'sh') + slot.ref;
  return '';
}

var SLOT_KIND_LABEL = {
  mecha: '机甲',
  troop: '兵种',
  presetQueue: '战斗预设',
  citySkill: '城皮技能',
  potion: '阿米的药剂',
  shield: '护盾',
};

/** 槽位快捷键绑定前缀（与内置 id 隔离；配置页按此前缀排除自身） */
var SLOT_HOTKEY_PREFIX = 'warDock.slot.';

// Esc 关闭坞气泡：坞气泡在 Shadow DOM 内且点图标不转移焦点，气泡内的局部 Esc 监听基本收不到，
// 走全局注册表才能生效。用 match（不走 keys）避开与内置 closePopup 的同键冲突告警——
// 两者是协作关系：气泡在场时本绑定先关气泡；不在场返回 false，Esc 继续透传给 closePopup 关游戏弹窗。
bind({
  id: 'warDock.popClose',
  display: 'Esc',
  label: '关闭战备坞气泡',
  where: '大世界·坞内',
  match: function (e) {
    return e.code === 'Escape';
  },
  scenes: ['NWorldMap'],
  kinds: ['homeland', 'cross'],
  places: ['world'],
  handler: function () {
    if (!view || !ctxRef || !ctxRef.alive()) return false;
    return view.closePopByKey() === true;
  },
});

// 空格触发坞气泡主按钮（确认维修/执行补员/中断/使用，与点击按钮同一条监听路径）；
// Enter/NumpadEnter 仍作为默认按钮的通用确认键一并接受，只是键帽提示统一显示「空格」。
// 用 match 避开与游戏侧按键的冲突登记；气泡在场即消费（含主操作置灰时无动作），不在场透传。
bind({
  id: 'warDock.popPrimary',
  display: '空格',
  label: '战备坞气泡主操作',
  where: '大世界·坞内',
  match: function (e) {
    return e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter';
  },
  scenes: ['NWorldMap'],
  kinds: ['homeland', 'cross'],
  places: ['world'],
  handler: function () {
    if (!view || !ctxRef || !ctxRef.alive()) return false;
    return view.popPrimaryByKey() === true;
  },
});

/** 挂一条槽位快捷键：场景/档位与战备坞闸门一致，动作等价点击图标 */
function bindSlotHotkey(id, d) {
  var itemKey = d.itemKey;
  bind({
    id: id,
    keys: [d.code],
    display: formatHotkey(d.code),
    label: d.label,
    where: '大世界',
    dynamic: true,
    scenes: ['NWorldMap'],
    kinds: ['homeland', 'cross'],
    places: ['world'],
    handler: function () {
      if (!view || !ctxRef || !ctxRef.alive()) return false;
      return view.fireSlot(itemKey) === true;
    },
  });
}

/** 摘除全部槽位快捷键（功能暂停/视图销毁时） */
function unbindSlotHotkeys() {
  var ids = Object.keys(boundSlotHotkeys);
  for (var i = 0; i < ids.length; i++) {
    unbind(ids[i]);
    delete boundSlotHotkeys[ids[i]];
  }
}

/** 配置/迁移后差量同步槽位快捷键：改键先摘后绑，删槽/清键自动摘除 */
function syncSlotHotkeys() {
  if (!ctxRef || !ctxRef.alive() || !view) {
    unbindSlotHotkeys();
    return;
  }
  var desired = Object.create(null);
  var used = Object.create(null);
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    var code = normHotkey(s && s.hotkey);
    if (!code || used[code]) continue;
    used[code] = 1;
    desired[SLOT_HOTKEY_PREFIX + s.id] = {
      code: code,
      itemKey: itemKeyOf(s),
      label: '战备坞 · ' + (SLOT_KIND_LABEL[s.kind] || s.kind) + ' ' + s.ref,
    };
  }
  var boundIds = Object.keys(boundSlotHotkeys);
  for (var j = 0; j < boundIds.length; j++) {
    var id = boundIds[j];
    var want = desired[id];
    if (!want || want.code !== boundSlotHotkeys[id]) {
      unbind(id);
      delete boundSlotHotkeys[id];
    }
  }
  var wantIds = Object.keys(desired);
  for (var k = 0; k < wantIds.length; k++) {
    var wid = wantIds[k];
    var d = desired[wid];
    if (boundSlotHotkeys[wid] === d.code) continue;
    unbind(wid);
    delete boundSlotHotkeys[wid];
    bindSlotHotkey(wid, d);
    boundSlotHotkeys[wid] = d.code;
  }
}

/** 运行：建视图 + 订阅推送/应答 + 首拉 + 1s tick。 */
function run(ctx) {
  ctxRef = ctx;
  installHomeSnap();
  mechaCtl.setCtx(ctx);
  troopCtl.setCtx(ctx);
  presetCtl.setCtx(ctx);
  cityCtl.setCtx(ctx);
  potionCtl.setCtx(ctx);
  shieldCtl.setCtx(ctx);
  view = createView({
    onRepairClick: mechaCtl.requestConfirm,
    onSubmit: mechaCtl.onRepairSubmit,
    onMechaMarch: mechaCtl.locateMarch,
    onTroopClick: function (t) {
      if (!t.ready) {
        if (view) view.toast('兵种数据同步中，稍后再试');
        return;
      }
      if (!(t.target > 0)) {
        if (view) view.toast(t.name + '：未设保有量目标，可到配置调整');
        return;
      }
      troopCtl.openPlan(t, slots);
    },
    onPresetClick: function (t) {
      if (!t.ready) {
        if (view) view.toast('战斗预设数据同步中，稍后再试');
        return;
      }
      presetCtl.openPlan(t, slots);
    },
    onPresetMarch: function (t, marchId) {
      presetCtl.focusMarch(marchId);
    },
    onPlanExec: function (plan) {
      if (plan && plan.kind === 'presetQueue') {
        presetCtl.runExec(plan, slots);
        return;
      }
      troopCtl.runExec(plan, slots);
    },
    onPlanStop: function (plan) {
      if (plan && plan.kind === 'presetQueue') presetCtl.stopExec();
      else troopCtl.stopExec();
    },
    onGearUse: function (m) {
      if (m.kind === 'citySkill') return cityCtl.use(m);
      if (m.kind === 'potion') return potionCtl.use(m);
      if (m.kind === 'shield') return shieldCtl.use(m);
      return Promise.resolve({ ok: false, msg: '未知槽类型' });
    },
    onGeomChange: function (g) {
      try {
        Promise.resolve(storage.set(GEOM_KEY, g)).catch(function () {});
      } catch (e) {}
    },
  });
  mechaCtl.setView(view);
  troopCtl.setView(view);
  presetCtl.setView(view);
  view.show();
  ctx.on.event(ui.events.open, function () {
    syncCover(true);
  });
  ctx.on.event(ui.events.close, function () {
    syncCover();
  });
  syncCover();
  storage
    .get(GEOM_KEY)
    .then(function (g) {
      if (g && view) view.setGeom(g);
    })
    .catch(function () {});
  ctx.on.push(PUSH_MECHA_ONE_CHANGE, refresh);
  ctx.on.push(PUSH_MECHA_PART_CHANGE, refresh);
  ctx.on.push(PUSH_MECHA_SKILL_INFOS, refresh);
  ctx.on.push(PUSH_PRESET_MARCH_DATA, refresh);
  ctx.on.push(PUSH_USER_MARCH_INFO, function (ev) {
    mechaCtl.ingestMarch(ev && ev.data);
    refresh();
  });
  ctx.on.resp(CMD_MECHA_GET_ALL, refresh);
  ctx.on.resp(CMD_GET_ALL_MY_MARCH_INFO, function (ev) {
    mechaCtl.ingestMarchSnapshot(ev && ev.data);
    refresh();
  });
  ctx.on.resp(CMD_MECHA_USE_SPECIAL_SKILL, function () {
    mechaCtl.onSkillResp();
    refresh();
  });
  // 道具类槽的游戏侧变化（原生使用/推送）：涂纹库存与 buff、城盾时间、城皮技能均即时重投影
  ctx.on.push(PUSH_TOOL, refresh);
  ctx.on.push(PUSH_STATE, refresh);
  ctx.on.push(PUSH_USER_SHIELD, refresh);
  // 灵巧手臂免费即时次数（雷神特训 4184 由服务端自动扣减，只有这条推送可观测量）
  ctx.on.push(PUSH_HERO_SKILL_TIPS, function (ev) {
    troopCtl.ingestHeroSkillTips(ev && ev.data);
  });
  ctx.on.resp(CMD_USE_CITY_SKILL_SELF, refresh);
  ctx.on.resp(CMD_OPEN_SHIELD_ITEM, refresh);
  mechaCtl.pullAll();
  mechaCtl.pullMarches();
  refresh();
  syncSlotHotkeys();
  ctx.setInterval(tick, 1000);
  log.info('started.');
}

/** 暂停：销毁视图并清运行态（损坏总时长与血量账本保留，幽灵 march 由下次 856 快照对账清）。 */
function pause() {
  unbindSlotHotkeys();
  if (view) {
    view.destroy();
    view = null;
  }
  mechaCtl.reset();
  troopCtl.reset();
  presetCtl.reset();
  cityCtl.reset();
  potionCtl.reset();
  shieldCtl.reset();
  ctxRef = null;
  lastRefreshMs = 0;
  covered = false;
  log.info('paused.');
}

/** 机甲候选行（配置页/选择器显示；kind 供通用分组与显示索引使用） */
function dockMechaItems() {
  var out = [];
  try {
    var list = mecha.list();
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!isActiveMecha(m)) continue;
      out.push({
        kind: 'mecha',
        ref: m.mechaId,
        name: m.name,
        level: m.level,
        iconPath: mecha.iconPath(m.mechaId, m.skinId),
        meta: stateText(m.state),
      });
    }
  } catch (e) {}
  return out;
}

/**
 * 兵种候选行：只收已拥有（_armysMap 有实例或兵箱有库存），一次聚合取代逐规格全表扫描。
 * @returns {Array<object>}
 */
function dockTroopItems() {
  var out = [];
  try {
    var agg = army.index();
    var rows = army.specs();
    for (var j = 0; j < rows.length; j++) {
      var sp = rows[j];
      var st = agg.states[sp.armyId];
      var boxedN = agg.boxed[sp.armyId] || 0;
      if (!(st && st.total > 0) && !boxedN) continue;
      var combat = st ? st.combat : 0;
      out.push({
        kind: 'troop',
        ref: sp.armyId,
        name: sp.name,
        level: sp.level,
        iconPath: sp.iconPath,
        type: sp.type,
        combat: combat,
        owned: true,
        meta: (sp.typeLabel ? sp.typeLabel + ' ' : '') + 'Lv' + sp.level + ' · 可战 ' + combat,
      });
    }
  } catch (e) {}
  return out;
}

/** 配置页添加器分组（按两列磁贴阅读序：机甲/战斗预设、部队/阿米药剂、护盾/城皮技能） */
function dockGroups() {
  var troops = dockTroopItems();
  // 三军合并为一个「部队」类别，进类别后再按军种二次筛选（选择器支持 subs 二级磁贴）
  return [
    { key: 'mecha', label: '机甲', items: dockMechaItems() },
    { key: 'presetQueue', label: '战斗预设', items: presetCtl.candidates() },
    {
      key: 'troop',
      label: '部队',
      items: troops,
      subs: [
        {
          key: 'land',
          label: '陆军',
          test: function (it) {
            return it.type === 101;
          },
        },
        {
          key: 'sea',
          label: '海军',
          test: function (it) {
            return it.type === 201;
          },
        },
        {
          key: 'air',
          label: '空军',
          test: function (it) {
            return it.type === 301;
          },
        },
      ],
    },
    { key: 'potion', label: '阿米的药剂', items: potionCtl.candidates() },
    { key: 'shield', label: '护盾', items: shieldCtl.candidates() },
    { key: 'citySkill', label: '城皮技能', items: cityCtl.candidates() },
  ];
}

reactor.register({
  id: 'warDock',
  label: '战备坞',
  // 历史键名：保留 pocketcc.feat.mechaDock，改名会让老用户槽位/开关配置全部丢失
  storageKey: 'pocketcc.feat.mechaDock',
  symbols: ['dataCenter', 'tableManager', 'localManager', 'mechaController'],
  kinds: ['homeland', 'cross'],
  places: ['world'],
  defaults: {
    enabled: false,
    showIds: [],
    slots: null,
    slotGroups: null,
    autoOrder: AUTO_KIND_DEFAULT_ORDER.slice(),
    autoOff: [],
    unitRoutes: UNIT_ROUTE_DEFAULT_ORDER.slice(),
    unitRoutesOff: UNIT_ROUTE_DEFAULT_OFF.slice(),
  },
  version: 1,
  migrate: function (c, fromVersion) {
    if (fromVersion < 1) return migrateSlots(c);
    return c;
  },
  fields: [
    {
      key: 'slots',
      type: 'dockslots',
      label: '坞槽',
      hint: '分组即坞内一行：一组一行，组内超宽自动折行；拖动图标可在组内排序或拖到其他分组；同一机甲/兵种/战斗预设/技能/药剂/护盾只能占一个槽。',
      groupsKey: 'slotGroups',
      groupList: function (c) {
        return normSlotGroups(c && c.slotGroups);
      },
      hotkeyConflicts: function (code) {
        return conflictsOf(code, ['NWorldMap']);
      },
      mechaList: dockMechaItems,
      troopList: dockTroopItems,
      groups: dockGroups,
      metaOf: function (slot) {
        try {
          if (slot.kind === 'citySkill') return cityCtl.metaOf(slot);
          if (slot.kind === 'potion') return potionCtl.metaOf(slot);
          if (slot.kind === 'shield') return shieldCtl.metaOf(slot);
          if (slot.kind === 'presetQueue') return presetCtl.metaOf(slot);
          if (slot.kind === 'troop') {
            var st = army.states(slot.ref);
            var s = '可战 ' + st.combat;
            if (st.producing > 0) s += ' · 在产 ' + st.producing;
            if (slot.target > 0) s += ' / 目标 ' + slot.target;
            return s;
          }
          var list = mecha.list();
          for (var i = 0; i < list.length; i++) {
            if (list[i].mechaId === slot.ref) return stateText(list[i].state);
          }
          return '未拥有';
        } catch (e) {
          return '';
        }
      },
      ringOf: function (slot) {
        try {
          if (slot.kind === 'citySkill') return cityCtl.ringOf(slot);
          if (slot.kind === 'potion') return potionCtl.ringOf(slot);
          if (slot.kind === 'shield') return shieldCtl.ringOf(slot);
          if (slot.kind === 'presetQueue') return presetCtl.ringOf(slot);
          if (slot.kind === 'troop') {
            var st = army.states(slot.ref);
            var goal = Math.max(0, Number(slot.target) || 0);
            var cur = Math.max(0, st.combat);
            var tone = goal <= 0 ? 'off' : cur >= goal ? 'ok' : cur * 2 >= goal ? 'warn' : 'bad';
            return { cur: cur, goal: goal, tone: tone };
          }
          var list = mecha.list();
          for (var i = 0; i < list.length; i++) {
            if (list[i].mechaId !== slot.ref) continue;
            var s = list[i].state;
            var t = s === 3 ? 'ok' : s === 5 ? 'bad' : s === 4 ? 'warn' : 'off';
            return { cur: 1, goal: 1, tone: t };
          }
          return { cur: 0, goal: 1, tone: 'off' };
        } catch (e) {
          return { cur: 0, goal: 1, tone: 'off' };
        }
      },
    },
    {
      key: 'autoOrder',
      type: 'sortlist',
      checkable: true,
      offKey: 'autoOff',
      label: '维修手段优先级（越靠上越优先）',
      section: '机甲维修渠道',
      secCollapsible: true,
      secCollapsed: true,
      secSummary: function (c) {
        var order = c && Array.isArray(c.autoOrder) ? c.autoOrder : [];
        var off = c && Array.isArray(c.autoOff) ? c.autoOff : [];
        var n = 0;
        for (var i = 0; i < order.length; i++) {
          if (off.indexOf(order[i]) < 0) n++;
        }
        return n + '/' + order.length;
      },
      all: function () {
        return AUTO_KIND_DEFAULT_ORDER.slice();
      },
      resolve: function (kind) {
        return [{ id: kind, name: AUTO_KIND_LABELS[kind] || String(kind) }];
      },
      hint: '勾选 = 允许自动使用；拖手柄或按 ↑↓ 调整优先级。未勾选的手段仍可在手动列表里选。',
    },
    {
      key: 'unitRoutes',
      type: 'sortlist',
      checkable: true,
      offKey: 'unitRoutesOff',
      label: '补员渠道优先级（越靠上越优先）',
      section: '兵种补员渠道',
      secCollapsible: true,
      secCollapsed: true,
      secSummary: function (c) {
        var order = c && Array.isArray(c.unitRoutes) ? c.unitRoutes : [];
        var off = c && Array.isArray(c.unitRoutesOff) ? c.unitRoutesOff : [];
        var n = 0;
        for (var i = 0; i < order.length; i++) {
          if (off.indexOf(order[i]) < 0) n++;
        }
        return n + '/' + order.length;
      },
      all: function () {
        return UNIT_ROUTE_DEFAULT_ORDER.slice();
      },
      resolve: function (kind) {
        return [{ id: kind, name: UNIT_ROUTE_LABELS[kind] || String(kind) }];
      },
      hint: '勾选 = 参与兵种补员（按此顺序试算与执行；执行时只修本规格队列）。',
    },
  ],
  toModuleCfg: function (c) {
    var ids = c && Array.isArray(c.showIds) ? c.showIds : [];
    var picked = [];
    for (var i = 0; i < ids.length; i++) {
      var id = Number(ids[i]) || 0;
      if (id > 0) picked.push(id);
    }
    var groups = normSlotGroups(c && c.slotGroups);
    return {
      enabled: !!(c && c.enabled),
      showIds: picked,
      slots: c && Array.isArray(c.slots) ? normSlots(c.slots, groups) : undefined,
      slotGroups: groups,
      autoOrder: normAutoOrder(c && c.autoOrder),
      autoOff: normAutoOff(c && c.autoOff),
      unitRoutes: normUnitRoutes(c && c.unitRoutes),
      unitRoutesOff: normUnitRoutesOff(c && c.unitRoutesOff),
    };
  },
  configure: configure,
  run: run,
  pause: pause,
});
