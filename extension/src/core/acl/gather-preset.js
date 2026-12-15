/**
 * ACL 域切片 · 采集编队本地托管（core/acl/gather-preset.js）
 *
 * 背景（真机探针 chain 2026-12-13，probe v1~v7）：
 *   - 战争大厅「编队」页签的战斗/采集两页签由 PresetMarchController 原型 getter
 *     `gatherPresetMarchOpen` 控制（面板 PresetMarchNode.UpdateView 逐字读它，无其它判据）；
 *     该 getter 数值口径 = `UserData.VipLevel >= _gatherConfig[0]`（实测配置 ["10","8","1"]，军10 开放）。
 *   - 采集槽位锁定由 PresetMarchItem.UpdateItem 判据 `e >= list.length` 触发（采集列表空 → 全锁；
 *     文案「指挥官等级XX级解锁」借自战斗口径，是假象），与等级无关。
 *   - 保存走 requestSavePresetMarchData(type=1) → RequestId.SaveGatherPreMarch；
 *     服务器硬校验军级，军10 以下返回「等级不足」——客户端无法绕过（实测）。
 *
 * 本切片只提供原语（不碰游戏写接口，compliance：只读 + 本地内存注入）：
 *   ① open()     —— 原型 getter gatherPresetMarchOpen 补丁，页签开放（幂等，返回对称还原函数）；
 *      只补页签判据一个 getter：gatherPresetMarchBattleOpen 保持游戏原生语义（open && useGatherMarch），
 *      否则资源点攻击弹窗会在开关关闭时仍选采集预设；
 *   ② inject()   —— 采集数据对象 _MarchList 补空槽位（数量读原生 getPresetMarchCount，UI 出「设置」的前提），幂等；
 *   ③ interceptSave() —— 包 requestSavePresetMarchData：type=GATHER 时把请求体交给调用方
 *      本地托管（不发服务器），其余 type 原样透传（对称还原）。
 * 保存成功的游戏侧表现（tips + 关面板 + EventId.PresetMarchSaveSuccess）由调用方自行复刻，
 *   本切片只做请求旁路；槽位/阵型/补位形状按游戏 PresetMarchData.UpdateData 同口径构造与回写。
 *
 * 符号知识收口说明：PresetMarchController 模块名与实例取法走 CAPS.presetMarch 同源；
 *   GATHER 枚举值 1 来自源码 `o.GATHER`（battle.js PRESET_TYPE 同口径），此处就近定义常量。
 */
import { game } from '../game.js';
import { createLog } from '../log.js';
import { l10n } from './l10n.js';

/** @type {ReturnType<createLog>} 模块日志器（沿用 ACL 口径 tag=GAMEAPI） */
const log = createLog('GAMEAPI');

/** @type {number} PresetMarchType.GATHER（源码枚举：0 DEFEAULT / 1 GATHER，与 battle.js PRESET_TYPE 一致） */
const PRESET_TYPE_GATHER = 1;
/** @type {number} 采集编队槽位兜底数（原生 getPresetMarchCount(GATHER) 不可用时使用） */
const GATHER_SLOT_COUNT = 8;
/**
 * @type {number} 补位兵位序（游戏 BattleConst.REPLENISH_POS_ID 实证值）。
 * 槽位内 _extraArmy 是单元素数组且 Pos 必须为该值（PresetMarchData.UpdateData 同口径），
 * 保存体里则是对象 {armyId, armyNum}，回放时需要转回数组。
 */
const REPLENISH_POS_ID = 30;
/** @type {string} 原型补丁登记键（保存原始 getter 描述符，供对称还原） */
const PATCH_KEY = '__pccGatherOrigGetters';

/**
 * 取 PresetMarchController 单例（模块信封多形态兜底，缺失返回 null）。
 * @returns {object|null}
 */
function presetCtl() {
  var m = game.get('PresetMarchController');
  return (
    m &&
    ((m.default && m.default.instance) ||
      m.instance ||
      (m.PresetMarchController && m.PresetMarchController.instance)) ||
    null
  );
}

/**
 * 构造一个采集预设槽位（UI 走非锁定分支所需的最小形态）。
 * 形状对齐服务器下发条目：Armys/HeroIds/extraArmy 三个 getter 名 + 下划线私有名并存，
 * PresetMarchItem.InitHeroAndArmys 两套读法都能吃到（源码 Armys/HeroIds/extraArmy 为首选）。
 * @param {number} icon 图标 id
 * @param {object[]} armys 兵条目（ArmyId/Pos/Num/heroCap…）
 * @param {number[]} heroes 英雄 id
 * @param {object[]} extra 补位条目（数组；游戏侧同口径）
 * @returns {object}
 */
function makeSlot(icon, armys, heroes, extra) {
  var s = { icon: icon, _Armys: armys, _extraArmy: extra, _HeroIds: heroes };
  Object.defineProperty(s, 'Armys', {
    enumerable: false,
    get: function () {
      return s._Armys;
    },
  });
  Object.defineProperty(s, 'HeroIds', {
    enumerable: false,
    get: function () {
      return s._HeroIds;
    },
  });
  Object.defineProperty(s, 'extraArmy', {
    enumerable: false,
    get: function () {
      return s._extraArmy;
    },
  });
  return s;
}

/**
 * @returns {object} 空采集槽位
 */
function emptySlot() {
  return makeSlot(0, [], [], []);
}

/**
 * 补位形状归一：保存口径 {armyId, armyNum} → 游戏槽位口径单元素数组（Pos=REPLENISH_POS_ID）。
 * @param {object|object[]|null} extra 保存体或数组形式的补位
 * @returns {object[]}
 */
function normalizeExtra(extra) {
  if (!extra) return [];
  if (Array.isArray(extra)) return extra;
  var id = Number(extra.armyId || extra.ArmyId) || 0;
  if (!id) return [];
  return [
    {
      ArmyId: id,
      Pos: REPLENISH_POS_ID,
      Num: Number(extra.armyNum != null ? extra.armyNum : extra.Num) || 0,
      heroCap: 0,
    },
  ];
}

/**
 * 机甲识别：ARMY 表 `mecha_id` 非空即机甲专属行（游戏 `PresetMarchData.PreMarch.UpdateData`
 * 同口径）。保存请求体（`getPresetArmyAndHeroParams`）只有 `{pos,armyId,num,heroCap}`，
 * `isMecha/mechaId` 必须查表反推——`PresetMarchItem.InitHeroAndArmys` 靠它分流；
 * 缺失时机甲会走普通兵分支查 `UserData.getArmyNumByArmyId`（机甲不在普通部队持有表，恒 0）
 * 被静默丢弃，纯机甲编队整槽显示为空。
 * @param {number} armyId 部队 id
 * @returns {number} 机甲 id；非机甲部队回 0
 */
function mechaIdOf(armyId) {
  var row = l10n.tableRow('ARMY', Number(armyId) || 0);
  return row ? Number(row.mecha_id) || 0 : 0;
}

/**
 * 本地托管的保存体 → 游戏 _MarchList 槽位形态（Armys/HeroIds/extraArmy getter 名与下划线名并存）。
 * @param {object} stored 保存体 {icon, armyInfo, heroIds, extraArmy, …}
 * @returns {object} 槽位
 */
function slotFromStored(stored) {
  if (!stored || typeof stored !== 'object') return emptySlot();
  var armys = [];
  var info = Array.isArray(stored.armyInfo) ? stored.armyInfo : [];
  for (var i = 0; i < info.length; i++) {
    var a = info[i] || {};
    var armyId = Number(a.armyId || a.ArmyId) || 0;
    if (!armyId) continue;
    var mechaId = Number(a.mechaId) || mechaIdOf(armyId);
    armys.push({
      ArmyId: armyId,
      Pos: Number(a.pos != null ? a.pos : a.Pos) || 0,
      Num: Number(a.num != null ? a.num : a.Num) || 0,
      heroCap: Number(a.heroCap) || 0,
      isMecha: !!(a.isMecha || mechaId),
      mechaId: mechaId,
    });
  }
  var heroes = (Array.isArray(stored.heroIds) ? stored.heroIds : []).filter(function (h) {
    return Number(h) > 0;
  });
  return makeSlot(Number(stored.icon) || 0, armys, heroes, normalizeExtra(stored.extraArmy));
}

/**
 * 判定一个槽位条目是否为空（无兵无英雄无补位）。
 * @param {object|null} slot 槽位条目
 * @returns {boolean}
 */
function isSlotEmpty(slot) {
  if (!slot) return true;
  var armys = slot.Armys || slot._Armys || [];
  var heroes = slot.HeroIds || slot._HeroIds || [];
  var extra = slot.extraArmy || slot._extraArmy;
  var extraN = Array.isArray(extra) ? extra.length : extra ? 1 : 0;
  var armyN = 0;
  for (var i = 0; i < armys.length; i++) {
    if (armys[i] && Number(armys[i].ArmyId || armys[i].armyId) > 0) {
      armyN++;
      break;
    }
  }
  return !armyN && !heroes.length && !extraN;
}

export const gatherPreset = {
  /** @returns {object|null} PresetMarchController 单例（缺失为 null，调用方据此降级） */
  controller: presetCtl,
  /** @returns {boolean} 采集编队当前是否被客户端门控（页签可见性真相） */
  isOpen() {
    var pm = presetCtl();
    try {
      return !!(pm && pm.gatherPresetMarchOpen);
    } catch (e) {
      return false;
    }
  },
  /**
   * 页签解锁：把原型 getter gatherPresetMarchOpen 补丁为恒 true。
   * 只补这一个：gatherPresetMarchBattleOpen 由游戏自身按 `gatherPresetMarchOpen && useGatherMarch` 计算，
   *   保留其原生判据可避免「开关关着、打资源点却默认走采集预设」的副作用。
   * 幂等；返回对称还原函数（还原后重算 UI 由调用方负责）。
   * @returns {{ok:boolean, patched:string[], restore:function():void}|{ok:false, reason:string}}
   */
  open() {
    var pm = presetCtl();
    if (!pm) return { ok: false, reason: 'controller-unavailable' };
    var proto = Object.getPrototypeOf(pm);
    var patched = [];
    if (!proto[PATCH_KEY]) Object.defineProperty(proto, PATCH_KEY, { value: {}, enumerable: false });
    var names = ['gatherPresetMarchOpen'];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var d = Object.getOwnPropertyDescriptor(proto, name);
      if (!d || typeof d.get !== 'function') continue;
      if (d.get.__pccPatched) continue;
      // 顺手清掉旧版实验脚本可能留下的实例 shadow（destroyed 实例上残留会遮蔽原型）
      if (Object.prototype.hasOwnProperty.call(pm, name)) {
        try {
          delete pm[name];
        } catch (e) {
          /* strict mode 下 delete 失败可忽略：shadow 本身就是 true 方向 */
        }
      }
      proto[PATCH_KEY][name] = d;
      var patchedGetter = function () {
        return true;
      };
      patchedGetter.__pccPatched = true;
      Object.defineProperty(proto, name, {
        configurable: true,
        enumerable: d.enumerable,
        get: patchedGetter,
      });
      patched.push(name);
    }
    if (!patched.length) {
      // 全部已是补丁态（或符号漂移）：前者属成功幂等，后者由下方 isOpen 复核
      var okNow = this.isOpen();
      return okNow
        ? {
            ok: true,
            patched: [],
            restore: this.makeRestore(proto),
          }
        : { ok: false, reason: 'getter-missing' };
    }
    log.info('gather preset gate patched: %s.', patched.join(','));
    return { ok: true, patched: patched, restore: this.makeRestore(proto) };
  },
  /**
   * 构造还原函数（只还原登记过的原始描述符；外部又包了一层时跳过，退化为直通）。
   * @param {object} proto PresetMarchController.prototype
   * @returns {function():void}
   */
  makeRestore(proto) {
    return function restore() {
      var orig = proto[PATCH_KEY];
      if (!orig) return;
      Object.keys(orig).forEach(function (name) {
        var cur = Object.getOwnPropertyDescriptor(proto, name);
        if (cur && cur.get && cur.get.__pccPatched) {
          Object.defineProperty(proto, name, orig[name]);
        }
        delete orig[name];
      });
    };
  },
  /**
   * 采集数据对象（readPresetData 宿主）。
   * @returns {object|null}
   */
  data() {
    var pm = presetCtl();
    return (pm && pm._gatherPresetMarchData) || null;
  },
  /**
   * 采集槽位数：优先读游戏原生 getPresetMarchCount(GATHER)（配置驱动），不可用回退 8。
   * @returns {number}
   */
  slotCount() {
    var pm = presetCtl();
    try {
      var n = pm && typeof pm.getPresetMarchCount === 'function' ? pm.getPresetMarchCount(PRESET_TYPE_GATHER) : 0;
      return Number(n) > 0 ? Math.floor(Number(n)) : GATHER_SLOT_COUNT;
    } catch (e) {
      return GATHER_SLOT_COUNT;
    }
  },
  /**
   * 槽位注入：把采集 _MarchList 补齐到原生槽位数个空槽位（已有数据不动）。
   * formation 两张表同步补齐，防保存路径按索引越界。幂等。
   * @returns {{ok:boolean, injected?:number, len?:number, reason?:string}}
   */
  inject() {
    var d = this.data();
    if (!d) return { ok: false, reason: 'data-unavailable' };
    var ml = d._MarchList;
    if (!Array.isArray(ml)) return { ok: false, reason: 'march-list-not-array' };
    var target = this.slotCount();
    var before = ml.length;
    while (ml.length < target) ml.push(emptySlot());
    ['_formationList', '_formationV2List'].forEach(function (k) {
      var arr = d[k];
      if (Array.isArray(arr)) {
        while (arr.length < target) arr.push(0);
      }
    });
    var injected = ml.length - before;
    if (injected > 0) log.debug('gather preset slots padded: %d -> %d.', before, ml.length);
    return { ok: true, injected: injected, len: ml.length };
  },
  /**
   * 采集槽位快照（供面板/调试展示）。只读。
   * @returns {Array<{idx:number, armys:number, heroes:number, empty:boolean}>}
   */
  snapshot() {
    var d = this.data();
    var list = (d && d._MarchList) || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i] || {};
      var armys = it.Armys || it._Armys || [];
      var heroes = it.HeroIds || it._HeroIds || [];
      var armyN = 0;
      for (var j = 0; j < armys.length; j++) {
        if (armys[j] && Number(armys[j].ArmyId || armys[j].armyId) > 0) armyN++;
      }
      out.push({ idx: i, armys: armyN, heroes: heroes.length, empty: isSlotEmpty(it) });
    }
    return out;
  },
  /**
   * 保存拦截：包实例方法 requestSavePresetMarchData。
   *   type===GATHER 时**不发服务器**（服务器必拒），把 (presetType, body, a, c) 交给 onGatherSave
   *   （a=面板组件，c=游戏成功回调——调用方可复刻「关面板」表现）；
   *   其余 type 原样透传原函数。幂等；返回还原函数。
   * @param {function(number, object, object, function):void} onGatherSave 采集保存旁路回调
   * @returns {{ok:boolean, restore?:function():void, reason?:string}}
   */
  interceptSave(onGatherSave) {
    var pm = presetCtl();
    if (!pm || typeof pm.requestSavePresetMarchData !== 'function') {
      return { ok: false, reason: 'save-method-missing' };
    }
    var cur = pm.requestSavePresetMarchData;
    if (cur.__pccGatherIntercept) {
      cur.__pccOnSave = onGatherSave;
      return {
        ok: true,
        already: true,
        restore: function () {
          if (pm.requestSavePresetMarchData === cur && cur.__pccOrig) {
            pm.requestSavePresetMarchData = cur.__pccOrig;
          }
        },
      };
    }
    var orig = cur;
    var wrapper = function (type, body, a, c) {
      if (Number(type) === PRESET_TYPE_GATHER) {
        var cb = wrapper.__pccOnSave;
        if (typeof cb === 'function') {
          try {
            cb(Number(type), body, a, c);
            return;
          } catch (e) {
            log.warn('gather save intercept callback threw: %s', e && e.message);
          }
        }
        // 无回调时的保守出口：调用方未装好就静默丢弃比误发被拒好——但明确打 debug 留痕
        log.debug('gather preset save dropped (no local handler attached).');
        return;
      }
      return orig.apply(this, arguments);
    };
    wrapper.__pccGatherIntercept = true;
    wrapper.__pccOnSave = onGatherSave;
    wrapper.__pccOrig = orig;
    pm.requestSavePresetMarchData = wrapper;
    log.info('gather preset save intercepted (type=%d goes local).', PRESET_TYPE_GATHER);
    return {
      ok: true,
      restore: function () {
        if (pm.requestSavePresetMarchData === wrapper) {
          if (orig === undefined) delete pm.requestSavePresetMarchData;
          else pm.requestSavePresetMarchData = orig;
        }
      },
    };
  },
  /**
   * 把本地托管的一份采集编队写回 _gatherPresetMarchData（登录/启动时恢复用）。
   * 只重写列表内容，不扩容、不新增槽位（槽位由 inject() 补齐）。
   * 空项（null）以空槽位对象填充——游戏 PresetMarchItem 渲染直接读 `slot.Armys`，列表里不得有 null。
   * @param {Array<object|null>} list 服务器/本地保存口径的槽位数组
   * @returns {boolean}
   */
  applyLocal(list) {
    var d = this.data();
    if (!d || !Array.isArray(d._MarchList) || !Array.isArray(list)) return false;
    d._MarchList.length = 0;
    for (var i = 0; i < list.length; i++) {
      d._MarchList.push(list[i] || emptySlot());
    }
    return true;
  },
  /**
   * 写回某一槽位的阵型（保存体 formation/formationV2 → 游戏 _formationList/_formationV2List）。
   * 游戏 getFormationByIndex/getFormationV2ByIndex 与 battle.js readPreset 都从这两张表读。
   * @param {number} index 槽位索引
   * @param {number} formation 阵型 id
   * @param {number} formationV2 军阵 id
   * @returns {boolean}
   */
  setFormation(index, formation, formationV2) {
    var d = this.data();
    if (!d || !(index >= 0)) return false;
    if (!Array.isArray(d._formationList)) d._formationList = [];
    if (!Array.isArray(d._formationV2List)) d._formationV2List = [];
    while (d._formationList.length <= index) d._formationList.push(0);
    while (d._formationV2List.length <= index) d._formationV2List.push(0);
    d._formationList[index] = Number(formation) || 0;
    d._formationV2List[index] = Number(formationV2) || 0;
    return true;
  },
  /**
   * 阵型快照（只读）：与 _formationList/_formationV2List 同序，供漂移检测/调试。
   * @returns {Array<[number, number]>}
   */
  formations() {
    var d = this.data();
    var fl = (d && d._formationList) || [];
    var f2 = (d && d._formationV2List) || [];
    var n = Math.max(fl.length, f2.length);
    var out = [];
    for (var i = 0; i < n; i++) out.push([Number(fl[i]) || 0, Number(f2[i]) || 0]);
    return out;
  },
  /** @param {object} stored 保存体 → 槽位（形状归一，含补位数组转换） */
  slotFromStored: slotFromStored,
  /**
   * 「采集队列出征时开启」开关拦截：包实例方法 requesetUseGatherMarch（游戏原实现发
   *   USE_EXTEND_PRE_MARCH pbv2，低军级服务器回「数据错误」，实测）。
   *   拦截后**不发服务器**，只本地写 useGatherMarch 并调成功回调；feat 侧负责持久化。
   * @param {function(number):void} onLocal 本地生效回调（收到 0/1，落盘用）
   * @returns {{ok:boolean, restore?:function():void, reason?:string}}
   */
  interceptUseGather(onLocal) {
    var pm = presetCtl();
    if (!pm || typeof pm.requesetUseGatherMarch !== 'function') {
      return { ok: false, reason: 'use-gather-method-missing' };
    }
    var cur = pm.requesetUseGatherMarch;
    if (cur.__pccGatherUseIntercept) {
      cur.__pccOnLocal = onLocal;
      return {
        ok: true,
        already: true,
        restore: function () {
          if (pm.requesetUseGatherMarch === cur && cur.__pccOrig) {
            pm.requesetUseGatherMarch = cur.__pccOrig;
          }
        },
      };
    }
    var orig = cur;
    var wrapper = function (use, cb) {
      var v = Number(use) ? 1 : 0;
      try {
        this.useGatherMarch = v;
      } catch (e) {
        /* ignore */
      }
      if (typeof cb === 'function') {
        try {
          cb(v);
        } catch (e) {
          /* 游戏回调异常不外抛 */
        }
      }
      var h = wrapper.__pccOnLocal;
      if (typeof h === 'function') {
        try {
          h(v);
        } catch (e) {
          log.warn('gather use-toggle local callback threw: %s', e && e.message);
        }
      }
      log.debug('gather use-toggle applied locally: %d (USE_EXTEND_PRE_MARCH suppressed).', v);
    };
    wrapper.__pccGatherUseIntercept = true;
    wrapper.__pccOnLocal = onLocal;
    wrapper.__pccOrig = orig;
    pm.requesetUseGatherMarch = wrapper;
    log.info('gather use-toggle intercepted (server protocol suppressed).');
    return {
      ok: true,
      restore: function () {
        if (pm.requesetUseGatherMarch === wrapper) {
          if (orig === undefined) delete pm.requesetUseGatherMarch;
          else pm.requesetUseGatherMarch = orig;
        }
      },
    };
  },
  /** @returns {boolean} 「采集队列出征时开启」当前本地值 */
  isUseGather() {
    var pm = presetCtl();
    try {
      return !!(pm && Number(pm.useGatherMarch));
    } catch (e) {
      return false;
    }
  },
  /**
   * 直接写本地开关值（登录/启动回放本地持久化设置用；不发任何协议）。
   * @param {number} v 0/1
   * @returns {boolean}
   */
  setUseGather(v) {
    var pm = presetCtl();
    if (!pm) return false;
    try {
      pm.useGatherMarch = Number(v) ? 1 : 0;
      return true;
    } catch (e) {
      return false;
    }
  },
  /**
   * 图标保存拦截：包实例方法 requestSavePreMarchIcon。
   *   签名实证（v8 探针）：requestSavePreMarchIcon(type, index, icon)——三个**字符串**实参，
   *   type "1"=采集 / 其他=战斗。采集时服务器回 param error（低军级），故旁路为本地生效；
   *   战斗（type 非 "1"）原样透传，不影响正常图标保存。
   * @param {function(number, number):void} onIconLocal 采集图标本地生效回调 (index, icon)
   * @returns {{ok:boolean, restore?:function():void, reason?:string}}
   */
  interceptIcon(onIconLocal) {
    var pm = presetCtl();
    if (!pm || typeof pm.requestSavePreMarchIcon !== 'function') {
      return { ok: false, reason: 'icon-method-missing' };
    }
    var cur = pm.requestSavePreMarchIcon;
    if (cur.__pccGatherIconIntercept) {
      cur.__pccOnIconLocal = onIconLocal;
      return {
        ok: true,
        already: true,
        restore: function () {
          if (pm.requestSavePreMarchIcon === cur && cur.__pccOrig) {
            pm.requestSavePreMarchIcon = cur.__pccOrig;
          }
        },
      };
    }
    var orig = cur;
    var wrapper = function () {
      var args = Array.prototype.slice.call(arguments);
      // 实参为字符串（v8 实证）；只在明确采集（"1"）时旁路，其余透传
      if (String(args[0]) === '1') {
        var index = Number(args[1]) || 0;
        var icon = Number(args[2]) || 0;
        var h = wrapper.__pccOnIconLocal;
        if (typeof h === 'function') {
          try {
            h(index, icon);
          } catch (e) {
            log.warn('gather icon local callback threw: %s', e && e.message);
          }
        }
        return;
      }
      return orig.apply(this, arguments);
    };
    wrapper.__pccGatherIconIntercept = true;
    wrapper.__pccOnIconLocal = onIconLocal;
    wrapper.__pccOrig = orig;
    pm.requestSavePreMarchIcon = wrapper;
    log.info('gather preset icon intercept installed (type="1" goes local).');
    return {
      ok: true,
      restore: function () {
        if (pm.requestSavePreMarchIcon === wrapper) {
          if (orig === undefined) delete pm.requestSavePreMarchIcon;
          else pm.requestSavePreMarchIcon = orig;
        }
      },
    };
  },
  /**
   * 直接写采集槽位图标（游戏数据对象 + 供本地存储回放）。
   * @param {number} index 槽位索引
   * @param {number} icon 图标 id
   * @returns {boolean}
   */
  setSlotIcon(index, icon) {
    var d = this.data();
    if (!d || !Array.isArray(d._MarchList) || !(index >= 0)) return false;
    var it = d._MarchList[index];
    if (!it) return false;
    try {
      it.icon = Number(icon) || 0;
      return true;
    } catch (e) {
      return false;
    }
  },
  /** 常量导出（面板侧展示/单测用） */
  PRESET_TYPE_GATHER: PRESET_TYPE_GATHER,
  GATHER_SLOT_COUNT: GATHER_SLOT_COUNT,
};
