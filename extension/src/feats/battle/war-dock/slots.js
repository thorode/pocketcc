/**
 * 战备坞槽位词表（纯函数，无游戏/浏览器依赖，供 index 装配与单测共用）。
 *
 * 分组口径（用户定稿）：坞内一组一行；任意类型的槽可同组；每个槽必须落在某个分组，
 * 旧配置/缺失/未知组 id 一律回落首个分组（默认「分组1」）。
 * 快捷键口径：裸键或 Ctrl/Alt/Shift 组合键（core/keycodes），同键全坞唯一，先到先得；
 * 内置冲突由配置页拦截。
 */
import { normHotkey } from '../../../core/keycodes.js';

/** @type {string} 默认分组 id（也是旧配置的回落组） */
export const DEFAULT_GROUP_ID = 'g1';
/** @type {string} 默认分组名 */
export const DEFAULT_GROUP_NAME = '分组1';

/**
 * 归一分组清单：去空 id/重复 id，名称去空白；空清单回落默认组。
 * @param {any} v 配置里的 slotGroups
 * @returns {Array<{id:string, name:string}>}
 */
export function normSlotGroups(v) {
  var arr = Array.isArray(v) ? v : [];
  var seen = Object.create(null);
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var g = arr[i] || {};
    var id = typeof g.id === 'string' ? g.id : '';
    if (!id || seen[id]) continue;
    seen[id] = 1;
    var name = typeof g.name === 'string' ? g.name.trim() : '';
    if (!name) name = '分组' + (out.length + 1);
    out.push({ id: id, name: name });
  }
  if (!out.length) out.push({ id: DEFAULT_GROUP_ID, name: DEFAULT_GROUP_NAME });
  return out;
}

/**
 * 归一槽位清单：只收 known kind、ref>0，kind+src+ref 去重；补稳定 id、
 * 分组（未知/缺失 → 首组）与快捷键（非法丢弃、同键先到先得）。
 * mecha 槽 target 无意义恒 0；troop 槽 target 取非负整数；护盾 src 归一 'item'|'skill'。
 * **不做数量截断**：迁移/读盘必须原样保留旧用户已有机甲。
 * @param {any} v 面板配置里的 slots
 * @param {Array<{id:string,name:string}>} [groups] 已归一的分组清单（缺省用默认组）
 * @returns {Array<object>}
 */
export function normSlots(v, groups) {
  var gs = normSlotGroups(groups);
  var firstGid = gs[0].id;
  var ids = Object.create(null);
  gs.forEach(function (g) {
    ids[g.id] = 1;
  });
  var arr = Array.isArray(v) ? v : [];
  var seen = Object.create(null);
  var hotkeys = Object.create(null);
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var s = arr[i] || {};
    var raw = s.kind;
    var kind =
      raw === 'troop' ||
      raw === 'mecha' ||
      raw === 'citySkill' ||
      raw === 'potion' ||
      raw === 'shield' ||
      raw === 'presetQueue'
        ? raw
        : '';
    if (!kind) continue;
    var ref = Number(s.ref) || 0;
    if (!(ref > 0)) continue;
    var src = kind === 'shield' ? (s.src === 'skill' ? 'skill' : 'item') : '';
    var key = kind + ':' + (src ? src + ':' : '') + ref;
    if (seen[key]) continue;
    seen[key] = 1;
    var hotkey = normHotkey(s.hotkey);
    if (hotkey && hotkeys[hotkey]) hotkey = '';
    if (hotkey) hotkeys[hotkey] = 1;
    var group = typeof s.group === 'string' && ids[s.group] ? s.group : firstGid;
    var slot = {
      id: typeof s.id === 'string' && s.id ? s.id : 's' + (out.length + 1),
      kind: kind,
      ref: ref,
      enabled: true, // 配置页不再提供停用；历史 enabled:false 一律按启用收口，避免槽位隐形占位
      target: kind === 'troop' ? Math.max(0, Number(s.target) || 0) : 0,
      group: group,
    };
    if (src) slot.src = src;
    if (hotkey) slot.hotkey = hotkey;
    out.push(slot);
  }
  return out;
}

/**
 * 按分组顺序切行：每组返回自己的槽子集（未知组回落首组；空组保留）。
 * @param {Array<object>} slots 已归一的槽
 * @param {Array<{id:string,name:string}>} groups 已归一/原始分组清单
 * @returns {Array<{id:string, name:string, slots:Array<object>}>}
 */
export function groupSlotRows(slots, groups) {
  var gs = normSlotGroups(groups);
  var rows = [];
  var byId = Object.create(null);
  for (var i = 0; i < gs.length; i++) {
    var row = { id: gs[i].id, name: gs[i].name, slots: [] };
    rows.push(row);
    byId[row.id] = row;
  }
  var arr = Array.isArray(slots) ? slots : [];
  for (var j = 0; j < arr.length; j++) {
    var s = arr[j];
    if (!s) continue;
    var row2 = byId[s.group] || rows[0];
    row2.slots.push(s);
  }
  return rows;
}
