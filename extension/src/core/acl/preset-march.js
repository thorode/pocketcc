/**
 * ACL 域切片 · 战斗预设只读面（core/acl/preset-march.js）
 *
 * 收口城防设置「战斗预设」（PresetMarchType.DEFEAULT=0）的读取：
 *   - PresetMarchController.instance.getPreMarchByIndex(index, 0)：Armys/_Armys、HeroIds/_HeroIds、
 *     extraArmy/_extraArmy、formationV2；只投影标量，不返回游戏对象引用。
 *   - 英雄头像路径按 HeroIds 顺序取有效英雄（UserData.Heros[id] 存在且 heroIcon.heroPath 非空）。
 * 只读查询，零发包。
 */
import { game } from '../game.js';
import { userData } from '../acl-engine.js';
import { l10n } from './l10n.js';
import { heroIcon } from './hero-icon.js';
import { presetLabel } from '../preset-label.js';

/** @type {number} PresetMarchType.DEFEAULT（战斗预设；仅此类型纳入战备坞战斗预设槽） */
const BATTLE_TYPE = 0;

/** @type {number} 战斗预设默认数量（服务端 130023 未下发时游戏 split 兜底同值） */
const DEFAULT_COUNT = 8;

function ctl() {
  var m = game.get('PresetMarchController');
  var inst = m && m.default && m.default.instance;
  return inst || null;
}

function normNum(v) {
  var n = Number(v);
  return isFinite(n) ? n : 0;
}

function mechaIdOf(item, armyId) {
  var mid = Number(item && (item.mechaId != null ? item.mechaId : item.MechaId)) || 0;
  if (mid > 0) return mid;
  if (!item || (!item.isMecha && !item.IsMecha)) return 0;
  var row = l10n.tableRow('ARMY', armyId);
  return (Number(row && row.mecha_id) || 0) > 0 ? Number(row.mecha_id) : 0;
}

function normArmys(raw) {
  var out = [];
  var arr = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  for (var i = 0; i < arr.length; i++) {
    var it = arr[i];
    if (!it) continue;
    var armyId = normNum(it.ArmyId != null ? it.ArmyId : it.armyId);
    if (!(armyId > 0)) continue;
    var num = Math.max(0, normNum(it.Num != null ? it.Num : it.num) | 0);
    if (!num) continue;
    var mid = mechaIdOf(it, armyId);
    out.push({
      armyId: armyId,
      num: num,
      pos: normNum(it.Pos != null ? it.Pos : it.pos) | 0,
      heroCap: normNum(it.heroCap) | 0,
      skinId: normNum(it.skinId) | 0,
      isMecha: !!(it.isMecha || it.IsMecha || mid > 0),
      mechaId: mid,
    });
  }
  out.sort(function (a, b) {
    return a.pos - b.pos || a.armyId - b.armyId;
  });
  return out;
}

function normExtra(raw) {
  var it = Array.isArray(raw) ? raw[0] : raw;
  if (!it || typeof it !== 'object') return null;
  var armyId = normNum(it.armyId != null ? it.armyId : it.ArmyId);
  var armyNum = Math.max(0, normNum(it.armyNum != null ? it.armyNum : it.Num) | 0);
  if (!(armyId > 0) || !armyNum) return null;
  return { armyId: armyId, armyNum: armyNum };
}

function normPreset(index1, preset, inst) {
  var rawArmys = preset.Armys || preset._Armys;
  var rawHeroIds = preset.HeroIds || preset._HeroIds;
  var rawExtra = preset.extraArmy || preset._extraArmy;
  var heroIds = [];
  if (Array.isArray(rawHeroIds)) {
    for (var i = 0; i < rawHeroIds.length; i++) {
      var hid = normNum(rawHeroIds[i]) | 0;
      if (hid > 0) heroIds.push(hid);
    }
  }
  var fv2 = 0;
  try {
    if (inst && typeof inst.getFormationV2ByIndex === 'function') {
      fv2 = normNum(inst.getFormationV2ByIndex(index1 - 1, BATTLE_TYPE)) | 0;
    }
  } catch (e) {
    fv2 = 0;
  }
  return {
    index: index1,
    name: presetLabel(index1),
    armys: normArmys(rawArmys),
    heroIds: heroIds,
    extraArmy: normExtra(rawExtra),
    formationV2: fv2,
  };
}

function heroIconsOf(heroIds) {
  var out = [];
  var ids = Array.isArray(heroIds) ? heroIds : [];
  var u = userData();
  var hs = u && u.Heros;
  if (!hs) return out;
  for (var i = 0; i < ids.length; i++) {
    var id = Number(ids[i]) || 0;
    if (!(id > 0)) continue;
    var h = hs[id];
    if (!h) continue;
    var path = heroIcon.heroPath(h);
    if (path) out.push(path);
  }
  return out;
}

export const presetMarch = {
  ready() {
    return !!ctl();
  },
  count() {
    var inst = ctl();
    if (!inst) return 0;
    try {
      if (typeof inst.getPresetMarchCount === 'function') {
        var n = Number(inst.getPresetMarchCount(BATTLE_TYPE)) || 0;
        if (n > 0) return n;
      }
    } catch (e) {}
    return DEFAULT_COUNT;
  },
  /** @param {number} index1 1 起的预设编号 @returns {object|null} */
  get(index1) {
    var idx = Number(index1) || 0;
    if (!(idx > 0)) return null;
    var inst = ctl();
    if (!inst || typeof inst.getPreMarchByIndex !== 'function') return null;
    var preset;
    try {
      preset = inst.getPreMarchByIndex(idx - 1, BATTLE_TYPE);
    } catch (e) {
      return null;
    }
    if (!preset) return null;
    return normPreset(idx, preset, inst);
  },
  list() {
    var inst = ctl();
    if (!inst) return [];
    var n = this.count();
    var out = [];
    for (var i = 1; i <= n; i++) {
      var p = this.get(i);
      if (p) out.push(p);
    }
    return out;
  },
  heroIcons(heroIds) {
    return heroIconsOf(heroIds);
  },
  /**
   * 单个英雄头像路径（战斗预设信息卡按 HeroIds 原位展示，缺失英雄也要占位）。
   * @param {number} heroId 英雄 id
   * @returns {string} bundle 路径；英雄不存在/无头像回空串
   */
  heroAvatar(heroId) {
    var u = userData();
    var hs = u && u.Heros;
    var h = hs && hs[Number(heroId) || 0];
    if (!h) return '';
    try {
      return heroIcon.heroPath(h) || '';
    } catch (e) {
      return '';
    }
  },
};
