/**
 * 战备坞槽位清单字段类型 module（type:'dockslots'，战备坞配置页）。
 *
 * 交互：分组卡片（一组一行，组序即坞内行序）→ 组内圆形图标网格 → 点图标在下方展开该槽详情
 * → 拖动图标在组内排序或拖到其他分组 → 右上角圆形 × 移除 → 组内虚线 + 添加。
 * 分组可重命名/上移/下移/删除（删除后槽移入首个分组）；添加选择器分两级：
 * 类别磁贴 →（类别带 subs 时）军种磁贴 → 两列单位网格，添加落到触发 + 的分组、选中槽详情自动收起。
 * 槽详情可设裸键或 Ctrl/Alt/Shift 组合键快捷键（槽间互斥；与内置快捷键冲突时内置优先并提示）。
 *
 * 数据源由字段描述符注入（字段模块不 import ACL）：
 *   fd.mechaList() → [{ref, name, level, iconPath, meta}]
 *   fd.troopList(showUnowned?) → [{ref, name, iconPath, meta, type, owned, combat}]
 *   fd.metaOf(slot) → 详情状态摘要
 *   fd.ringOf(slot) → {cur, goal, tone:'ok'|'warn'|'bad'|'off'} 进度环
 *   fd.groupsKey → 配置里的分组清单键（缺省 slotGroups）
 *   fd.groupList(c) → [{id, name}] 分组清单（缺省单组「分组1」）
 *   fd.hotkeyConflicts(code) → [{id, label, display}] 与内置快捷键的撞键（缺省不体检）
 *
 * 依赖面 = dom（escAttr/findFieldDescriptor）+ registry（configs/findFeature）+ hero-icon + keycodes + ctx。
 */
import { escAttr, findFieldDescriptor } from '../dom.js';
import { configs, findFeature } from '../../registry.js';
import { heroIcon } from '../../acl/hero-icon.js';
import { isBareKeyCode, isModifierCode, normHotkey, formatHotkey } from '../../keycodes.js';
import { presetLabel } from '../../preset-label.js';

/** @type {Object<string,string>} kind → 类型中文 */
const KIND_LABEL = {
  mecha: '机甲',
  troop: '兵种',
  presetQueue: '战斗预设',
  citySkill: '城皮技能',
  potion: '阿米的药剂',
  shield: '护盾',
};

/** 默认分组 id/名（与 feats/battle/war-dock/slots.js 口径一致；字段模块不 import feat，仅回落兜底） */
const DEFAULT_GROUP_ID = 'g1';
const DEFAULT_GROUP_NAME = '分组1';

/**
 * 分组清单（描述符 groupList 注入，缺省单组）。每次装配取一次，顺序即坞内行序。
 * @param {object} fd 字段描述符
 * @param {object} callee 当前配置对象（读取 slotGroups）
 * @returns {Array<{id:string, name:string}>}
 */
function groupsOf(fd, cfg) {
  if (typeof fd.groupList === 'function') {
    try {
      const g = fd.groupList(cfg);
      if (Array.isArray(g) && g.length) return g;
    } catch (e) {}
  }
  return [{ id: DEFAULT_GROUP_ID, name: DEFAULT_GROUP_NAME }];
}

/**
 * 槽的归属分组（未知/缺失回落首组，与归一化口径一致）。
 * @param {object} slot 槽
 * @param {Array<{id:string, name:string}>} groups 分组清单
 * @returns {string}
 */
function gidOf(slot, groups) {
  const gid = slot && typeof slot.group === 'string' ? slot.group : '';
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].id === gid) return gid;
  }
  return groups[0].id;
}

/**
 * 槽/候选唯一键：kind:ref；护盾再加 src 段（道具盾与秘密武器特技可能撞号）。
 * @param {string} kind 类型
 * @param {number|string} ref 引用 id
 * @param {string} [src] 子类型（护盾 'item'|'skill'）
 * @returns {string}
 */
function keyOf(kind, ref, src) {
  return kind + ':' + (src === 'skill' || src === 'item' ? src + ':' : '') + ref;
}

/** 角标 ×（线条图形，避免字体字形与宿主按钮样式影响圆形比例） */
const X_SVG =
  '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5"/></svg>';

/** 起拖位移阈值（px）：小于它算点选 */
const DRAG_SLOP_PX = 5;

/** 图标包裹选择器（网格内所有槽位） */
const SLOT_SEL = '.pc-dslotwrap';

/** 分组卡片选择器（一组一行） */
const GROUP_SEL = '.pc-dgroup';

/** 槽位上限：fd.max 未配置/非正数 → 不限（Infinity） */
function slotsMaxOf(fd) {
  const n = Number(fd && fd.max);
  return n > 0 ? Math.floor(n) : Infinity;
}

/**
 * 取描述符注入的状态环（缺省灰环）。
 * @param {object} fd 字段描述符
 * @param {object} slot 槽
 * @returns {{cur:number, goal:number, tone:string}}
 */
function ringOf(fd, slot) {
  try {
    const r = typeof fd.ringOf === 'function' ? fd.ringOf(slot) : null;
    if (r && typeof r === 'object') {
      return { cur: Number(r.cur) || 0, goal: Number(r.goal) || 0, tone: r.tone || 'off' };
    }
  } catch (e) {}
  return { cur: 0, goal: 0, tone: 'off' };
}

/** 环进度百分比（目标 0 = 未设目标：空环，不冒充达标） */
function pctOf(r) {
  return r.goal > 0 ? Math.min(100, Math.round((r.cur / r.goal) * 100)) : 0;
}

/** 详情状态摘要（描述符缺省/抛错时留空） */
function metaOf(fd, slot) {
  try {
    return typeof fd.metaOf === 'function' ? String(fd.metaOf(slot) || '') : '';
  } catch (e) {
    return '';
  }
}

/**
 * 一次装配的候选视图：display 索引（kind:ref → 候选行）+ 添加器分组。
 * 描述符的 groups() 会枚举全部候选（兵种为一次聚合），必须每次装配只取一次，
 * 不能按槽重复调用（6 槽会放大成全表扫描，点选即卡顿）。
 * @param {object} fd 字段描述符
 * @returns {{index: Map<string, object>, groups: Array<object>}}
 */
function buildDisplay(fd) {
  let groups = [];
  try {
    if (typeof fd.groups === 'function') groups = fd.groups() || [];
  } catch (e) {}
  if (!Array.isArray(groups) || !groups.length) {
    // 兼容旧描述符/测试桩：只有两类候选，无分组标签
    const mecha = (typeof fd.mechaList === 'function' ? fd.mechaList() : []) || [];
    const troops = (typeof fd.troopList === 'function' ? fd.troopList() : []) || [];
    groups = [
      { key: 'mecha', label: KIND_LABEL.mecha, items: mecha },
      { key: 'troop', label: KIND_LABEL.troop, items: troops },
    ];
  }
  const index = new Map();
  groups.forEach((g) => {
    const defKind = (g && (g.kind || (g.key === 'mecha' ? 'mecha' : 'troop'))) || 'troop';
    ((g && g.items) || []).forEach((it) => {
      if (!it) return;
      const kind = it.kind || defKind;
      index.set(keyOf(kind, it.ref, it.src), it);
    });
  });
  return { index, groups };
}

/**
 * 槽的展示名与图标（配置里只存 id/kind/ref/enabled/target；名称图标从显示索引取）。
 * @param {object} slot 槽
 * @param {Map<string, object>} index 本次装配的显示索引
 * @returns {{name:string, level:number, iconPath:string}}
 */
function displayOf(slot, index) {
  const kind =
    slot.kind === 'mecha' || slot.kind === 'troop' ? slot.kind : String(slot.kind || 'mecha');
  const hit = index ? index.get(keyOf(kind, slot.ref, slot.src)) : null;
  return {
    kind: kind,
    ref: slot.ref,
    name:
      (hit && hit.name) ||
      (kind === 'presetQueue'
        ? presetLabel(slot.ref)
        : (KIND_LABEL[kind] || kind) + ' ' + slot.ref),
    level: Math.max(0, Number(hit && hit.level) || 0),
    iconPath: (hit && hit.iconPath) || '',
  };
}

/** 图标占位文字（游戏图标未加载时：战斗预设显示「战」，其余显示首字） */
function initialOf(name, kind) {
  if (kind === 'presetQueue') return '战';
  const s = String(name || '?');
  return s.charAt(0);
}

/** 战斗预设编号（槽位取 ref，候选缺 ref 时从候选键 presetQueue:N 回退） */
function presetNoOf(kind, ref, key) {
  if (kind !== 'presetQueue') return '';
  let v = ref;
  if (v == null || v === '') {
    const m = /^presetQueue:([^:]+)/.exec(String(key || ''));
    v = m ? m[1] : '';
  }
  return v == null ? '' : String(v);
}

/** 战斗预设图标编号标记 HTML（橙色高亮，与坞内角标同口径） */
function presetNoHTML(kind, ref, key) {
  const no = presetNoOf(kind, ref, key);
  if (!no) return '';
  return (
    `<i class="pc-dpnum${no.length > 1 ? ' long' : ''}" aria-hidden="true">` + `${escAttr(no)}</i>`
  );
}

/**
 * 选择器候选行 HTML：名称 + 等级（与名称同色同字号）+ 人数（弱化）+ 已占/加号。
 * 等级与人数各自转义后拼成标记，返回值已是安全 HTML——调用方不得再整体 escAttr
 * （曾因外层再转义把 `<span class="pc-dlv">` 原样显示在面板上）。
 * @param {string} key 候选键（keyOf 产物）
 * @param {object} it 候选单位 {name, level, combat, iconPath}
 * @param {boolean} dis 已占（置灰不可选）
 * @returns {string}
 */
export function pickItemHTML(key, it, dis) {
  const lv = it.level > 0 ? `<span class="pc-dlv">Lv${escAttr(String(it.level))}</span>` : '';
  const cmb =
    it.combat != null && it.combat !== ''
      ? `<span class="pc-dcmb">${escAttr(String(it.combat))}</span>`
      : '';
  const mb = it.meta ? `<span class="pc-dcmb">${escAttr(String(it.meta))}</span>` : '';
  const sub = [lv, cmb || mb].filter(Boolean).join('<span class="pc-dsep">·</span>');
  const kind = it.kind || String(key || '').split(':')[0];
  return (
    `<button type="button" class="pc-dpickitem${dis ? ' pc-dpickused' : ''}" data-key="${escAttr(
      key,
    )}"${dis ? ' disabled' : ''}>` +
    `<span class="pc-dpicon${
      kind === 'presetQueue' && !it.iconPath ? ' pc-dnohero' : ''
    }"><span class="pc-dthumb" data-ipath="${escAttr(
      it.iconPath || '',
    )}">${escAttr(initialOf(it.name, kind))}</span>${presetNoHTML(kind, it.ref, key)}</span>` +
    `<span class="pc-dpicktxt">` +
    `<span class="pc-dpicknm">${escAttr(it.name)}</span>` +
    `<span class="pc-dpickmeta">${sub}</span>` +
    `</span>` +
    (dis ? '<span class="pc-dtag">已占</span>' : '<span class="pc-dcheck">+</span>') +
    `</button>`
  );
}

/**
 * 单个坞槽图标 HTML。
 * @param {object} s 槽
 * @param {number} i 序号
 * @param {object} fd 字段描述符
 * @param {string} selId 当前选中 id
 * @param {Map<string, object>} index 本次装配的显示索引
 * @returns {string}
 */
function slotHTML(s, i, fd, selId, index) {
  const id = String(s.id || '');
  const sel = id === String(selId || '');
  const r = ringOf(fd, s);
  const disp = displayOf(s, index);
  const meta = metaOf(fd, s);
  const hk = formatHotkey(s.hotkey);
  const tip =
    disp.name +
    (disp.level > 0 ? ' Lv' + disp.level : '') +
    (meta ? ' · ' + meta : '') +
    (hk ? ' · 快捷键 ' + hk : '');
  return (
    `<div class="pc-dslotwrap${sel ? ' sel' : ''}" data-skey="${escAttr(id)}">` +
    `<button type="button" class="pc-dslot" aria-pressed="${sel}" aria-label="${escAttr(
      disp.name + '，' + (i + 1) + '号槽位' + (hk ? '，快捷键 ' + hk : ''),
    )}" title="${escAttr(tip)}">` +
    `<span class="pc-dring pc-dt-${escAttr(r.tone)}${disp.kind === 'presetQueue' && !disp.iconPath ? ' pc-dnohero' : ''}" style="--dp:${pctOf(r)}%">` +
    `<span class="pc-dthumb" data-ipath="${escAttr(disp.iconPath)}">${escAttr(
      initialOf(disp.name, disp.kind),
    )}</span>` +
    presetNoHTML(disp.kind, disp.ref, '') +
    `</span>` +
    `</button>` +
    (hk ? `<i class="pc-dslotkhk" aria-hidden="true">${escAttr(hk)}</i>` : '') +
    `<i class="pc-dnum">${i + 1}</i>` +
    `<button type="button" class="pc-dx" aria-label="移除「${escAttr(disp.name)}」">` +
    `<span class="pc-dxdot" aria-hidden="true">${X_SVG}</span>` +
    `</button>` +
    `</div>`
  );
}

/**
 * 选中槽详情 HTML：名称/状态 + 快捷键 + 所在分组 + 保有量目标 + 进度。
 * @param {object|null} s 槽
 * @param {number} i 组内序号
 * @param {object} fd 字段描述符
 * @param {Map<string, object>} index 本次装配的显示索引
 * @param {Array<{id:string, name:string}>} groups 分组清单
 * @returns {string}
 */
function detailHTML(s, i, fd, index, groups) {
  if (!s) {
    return '<div class="pc-dempty">还没有坞槽，点分组里的 + 添加第一个</div>';
  }
  const kind = s.kind === 'mecha' || s.kind === 'troop' ? s.kind : String(s.kind || 'mecha');
  const disp = displayOf(s, index);
  const r = ringOf(fd, s);
  const pct = pctOf(r);
  const full = r.goal > 0 && r.cur >= r.goal;
  const gap = r.goal > r.cur ? r.goal - r.cur : 0;
  const meta = metaOf(fd, s);
  const gid = gidOf(s, groups);
  const gname = (groups.find((g) => g.id === gid) || groups[0]).name;
  const hk = formatHotkey(s.hotkey);
  const stat =
    kind === 'troop'
      ? `<span>可战 <b>${r.cur}</b></span>` +
        `<span>目标 <b>${r.goal > 0 ? r.goal : '—'}</b></span>` +
        (gap > 0 ? `<span class="pc-dgap">缺 ${gap}</span>` : '')
      : `<span>${escAttr(meta || '状态未知')}</span>`;
  const targetRow =
    kind === 'troop'
      ? `<div class="pc-dtargetrow">` +
        `<span class="pc-deditlbl">保有量目标</span>` +
        `<span class="pc-dstepgrp">` +
        `<button type="button" class="pc-dstep" data-d="-10" title="目标 −10">−</button>` +
        `<input type="number" class="pc-dtarget" min="0" step="10" value="${Math.max(
          0,
          Number(s.target) || 0,
        )}" title="战场保有量目标（0=不自动补员）" aria-label="「${escAttr(
          disp.name,
        )}」保有量目标">` +
        `<button type="button" class="pc-dstep" data-d="10" title="目标 +10">＋</button>` +
        `</span>` +
        `</div>` +
        `<div class="pc-dchips">` +
        `<button type="button" class="pc-dchip" data-dq="cur">用当前</button>` +
        `<button type="button" class="pc-dchip" data-dq="pct">+10%</button>` +
        `<button type="button" class="pc-dchip" data-dq="zero">清除</button>` +
        `</div>`
      : '';
  const groupRow =
    `<div class="pc-dgrouprow">` +
    `<span class="pc-deditlbl">所在分组</span>` +
    `<select class="pc-dgroupsel" aria-label="「${escAttr(disp.name)}」所在分组">` +
    groups
      .map(
        (g) =>
          `<option value="${escAttr(g.id)}"${g.id === gid ? ' selected' : ''}>${escAttr(
            g.name,
          )}</option>`,
      )
      .join('') +
    `</select>` +
    `</div>`;
  const hkBlock =
    `<span class="pc-dhk">` +
    `<button type="button" class="pc-dhkcap${hk ? ' on' : ''}" title="${escAttr(
      hk
        ? '快捷键 ' + hk + '，点击修改'
        : '设置槽位快捷键（字母/数字/F1-F12，可加 Ctrl/Alt/Shift）',
    )}">${escAttr(hk || '设置')}</button>` +
    (hk
      ? '<button type="button" class="pc-dhkclr" title="清除快捷键" aria-label="清除快捷键">×</button>'
      : '') +
    '<input type="text" class="pc-dhkinput" readonly hidden aria-label="按一个字母、数字或 F1-F12 键，可加 Ctrl/Alt/Shift">' +
    '<span class="pc-dhkerr" hidden></span>' +
    `</span>`;
  const note =
    kind === 'troop'
      ? '0 = 不自动补员；点击坞槽确认后按「兵种补员渠道」顺序试算。'
      : kind === 'mecha'
        ? '机甲维修按「机甲维修渠道」自动进行；拖动图标可在组内排序或拖到其他分组。'
        : kind === 'presetQueue'
          ? '按战斗预设缺口补员（损坏机甲不在此修复，按快捷战斗规则补位）；行军中点击坞槽可定位队列；拖动图标可在组内排序或拖到其他分组。'
          : '点击坞槽手动确认使用，本坞不会自动释放；拖动图标可在组内排序或拖到其他分组。';
  return (
    `<div class="pc-dpanel">` +
    `<div class="pc-dhead">` +
    `<span class="pc-dmini pc-dt-${escAttr(r.tone)}${disp.kind === 'presetQueue' && !disp.iconPath ? ' pc-dnohero' : ''}" style="--dp:${pct}%">` +
    `<span class="pc-dthumb" data-ipath="${escAttr(disp.iconPath)}">${escAttr(
      initialOf(disp.name, disp.kind),
    )}</span>` +
    presetNoHTML(disp.kind, disp.ref, '') +
    `</span>` +
    `<div class="pc-dmeta">` +
    `<div class="pc-dname">${escAttr(disp.name)}</div>` +
    `<div class="pc-dsub">${KIND_LABEL[kind] || escAttr(kind)}${
      disp.level > 0 ? ' · Lv' + disp.level : ''
    } · ${escAttr(gname)} · ${i + 1}号槽</div>` +
    `</div>` +
    hkBlock +
    `</div>` +
    `<div class="pc-dstatrow">${stat}</div>` +
    (kind === 'troop' && r.goal > 0
      ? `<div class="pc-dbar${full ? ' ok' : ''}"><i style="width:${pct}%"></i></div>`
      : '') +
    (kind === 'presetQueue' && r.goal > 0
      ? `<div class="pc-dbar${full ? ' ok' : ''}"><i style="width:${pct}%"></i></div>`
      : '') +
    targetRow +
    groupRow +
    `<div class="pc-rnghint">${escAttr(note)}</div>` +
    `</div>`
  );
}

/**
 * 槽位清单内层 HTML：标题行 → 分组卡片（一组一行）→ 选中槽详情 → 选择器壳 → hint。
 * @param {Array<object>} list 槽位数组
 * @param {object} fd 字段描述符
 * @param {object} [cfg] 当前配置（读取 slotGroups）
 * @param {string} [selId] 选中槽 id（缺省第一个）
 * @param {{index: Map<string, object>, groups: Array<object>}} [view] 装配期候选视图（缺省现取一次）
 * @returns {string}
 */
function dockSlotsInnerHTML(list, fd, cfg, selId, view) {
  const arr = Array.isArray(list) ? list : [];
  const dv = view && view.index ? view : buildDisplay(fd);
  const idx = dv.index;
  const groups = groupsOf(fd, cfg);
  const max = slotsMaxOf(fd);
  const capped = Number.isFinite(max);
  const full = capped && arr.length >= max;
  const sel = arr.find((s) => s && String(s.id || '') === String(selId || '')) || arr[0] || null;
  const rows = new Map();
  groups.forEach((g) => rows.set(g.id, []));
  arr.forEach((s) => {
    if (s) rows.get(gidOf(s, groups)).push(s);
  });
  const cards = groups
    .map((g, gi) => {
      const sub = rows.get(g.id);
      const cells = sub.map((s, i) => slotHTML(s, i, fd, sel && sel.id, idx)).join('');
      const add = full
        ? ''
        : `<button type="button" class="pc-daddslot" data-gid="${escAttr(
            g.id,
          )}" aria-label="在「${escAttr(g.name)}」添加槽位">` +
          `<span class="pc-dplus" aria-hidden="true">+</span></button>`;
      return (
        `<section class="pc-dgroup" data-gid="${escAttr(g.id)}">` +
        `<div class="pc-dghead">` +
        `<input type="text" class="pc-dgtitle" value="${escAttr(g.name)}" aria-label="分组名称">` +
        `<span class="pc-dgcount">${sub.length} 槽</span>` +
        `<span class="pc-dgactions">` +
        `<button type="button" class="pc-dgbtn" data-gact="up" title="上移分组"${
          gi === 0 ? ' disabled' : ''
        }>↑</button>` +
        `<button type="button" class="pc-dgbtn" data-gact="down" title="下移分组"${
          gi === groups.length - 1 ? ' disabled' : ''
        }>↓</button>` +
        `<button type="button" class="pc-dgbtn del" data-gact="del" title="删除分组（槽移到首个分组）"${
          groups.length <= 1 ? ' disabled' : ''
        }>×</button>` +
        `</span>` +
        `</div>` +
        `<div class="pc-dgrid" data-gid="${escAttr(g.id)}" aria-label="${escAttr(
          g.name,
        )}">${cells}${add}</div>` +
        `</section>`
      );
    })
    .join('');
  const selGid = sel ? gidOf(sel, groups) : '';
  const selI = sel ? rows.get(selGid).indexOf(sel) : 0;
  return (
    `<div class="pc-ilist pc-dslots">` +
    `<div class="pc-ilisttop"><span class="pc-rngtitle">${escAttr(fd.label || '坞槽')}（${
      arr.length
    }${capped ? '/' + max : ''}）</span>` +
    `<span class="pc-dghint">一组一行 · 拖动图标可跨组移动</span></div>` +
    `<div class="pc-dgroupstack">${cards}` +
    `<button type="button" class="pc-daddgroup"><span aria-hidden="true">+</span> 添加分组</button>` +
    `</div>` +
    `<div class="pc-ddetail">${detailHTML(sel, selI, fd, idx, groups)}</div>` +
    `<div class="pc-dpick" hidden></div>` +
    `<div class="pc-rnghint">${escAttr(
      fd.hint || '分组即坞内一行；同一机甲/兵种/战斗预设/技能/药剂/护盾只能占一个槽。',
    )}</div>` +
    `</div>`
  );
}

/**
 * 图标缩略图补水：把 .pc-dthumb[data-ipath] 的文字首字占位换成 dataURL <img>（失败保留首字）。
 * @param {Element} scope 扫描范围
 */
function hydrateIcons(scope) {
  scope.querySelectorAll('.pc-dthumb[data-ipath]').forEach((el) => {
    const path = el.getAttribute('data-ipath') || '';
    if (!path || el.querySelector('img')) return;
    heroIcon.load(
      path,
      (url) => {
        if (!el.isConnected) return;
        if (!url) return; // 失败保留首字占位
        // draggable=false：img 默认原生可拖，起拖会触发 dragstart 并 cancel 指针流，令坞槽拖拽失效
        el.innerHTML = '<img alt="" draggable="false" src="' + url + '">';
      },
      { retry: true },
    );
  });
}

/**
 * 装配坞槽字段（.pc-dslots）：分组卡片 + 点选/跨组拖拽/增删就地重绘，标量改动 commit。
 * @param {HTMLElement} box 容器
 * @param {object} ctx 字段上下文（commit 收口 save+apply+log）
 */
function mountDockSlots(box, ctx) {
  const fid = box.dataset.id;
  const f = findFeature(fid);
  if (!f) return;
  const fd = findFieldDescriptor(f, box.dataset.fkey);
  if (!fd) return;
  if (box.__pcRowDrag) return; // 拖拽进行中：跳过重刷，避免 ui.refresh 摧毁被拖图标
  const c = (ctx && ctx.c) || configs[fid];
  if (!c) return;
  // 装配期绝不把 null/缺失写成 []：旧用户 slots 尚未迁移时，空数组会被 configure 当成
  // 「用户显式配 0 槽」而永久隐藏坞、令一次性迁移永不发生（历史 bug B 同类路径）。
  const arr = Array.isArray(c[fd.key]) ? c[fd.key] : [];
  const max = slotsMaxOf(fd);
  const groupsKey = fd.groupsKey || 'slotGroups';
  let groups = groupsOf(fd, c);
  const commit = () => ctx.commit();
  /** 首次真实改动时才把工作数组挂回配置（避免装配本身造成「显式空列表」） */
  const ensureArr = () => {
    if (!Array.isArray(c[fd.key])) c[fd.key] = arr;
  };

  /** 落盘分组清单（materialize 成普通数组；顺序即坞内行序） */
  const writeGroups = (list) => {
    c[groupsKey] = list.map((g) => ({ id: g.id, name: g.name }));
    groups = groupsOf(fd, c);
    paint();
    commit();
  };

  const findSlot = (id) => arr.find((s) => s && String(s.id) === String(id));

  let selId = String(box.__pcDSel || '');
  if (!findSlot(selId)) selId = arr.length ? String(arr[0].id) : '';
  box.__pcDSel = selId;

  /** 下一个稳定槽位 id（不与现有重复） */
  const nextId = () => {
    const used = Object.create(null);
    arr.forEach((s) => {
      if (s && s.id) used[String(s.id)] = 1;
    });
    let n = arr.length + 1;
    while (used['s' + n]) n++;
    return 's' + n;
  };

  /** 按选择器选中的对象构造槽（兵种目标默认当前可战；机甲恒 0；护盾记录 src 供去重与重读） */
  const makeSlot = (kind, ref, src, gid) => {
    let target = 0;
    if (kind === 'troop') {
      const hit = dispIndex.get(keyOf('troop', ref));
      target = Math.max(0, Number(hit && hit.combat) || 0);
    }
    const slot = {
      id: nextId(),
      kind: kind,
      ref: ref,
      enabled: true,
      target: target,
      group: gid || groups[0].id,
    };
    if (kind === 'shield') slot.src = src === 'skill' ? 'skill' : 'item';
    return slot;
  };

  const addSlot = (kind, ref, src, gid) => {
    if (arr.length >= max) return;
    const key = keyOf(kind, ref, src);
    if (arr.some((s) => s && keyOf(String(s.kind || 'mecha'), s.ref, s.src) === key)) return;
    ensureArr();
    const slot = makeSlot(kind, ref, src, gid);
    arr.push(slot);
    box.__pcDSel = String(slot.id);
    paint();
    commit();
  };

  const removeSlot = (slot) => {
    const i = arr.indexOf(slot);
    if (i < 0) return;
    arr.splice(i, 1);
    if (String(box.__pcDSel) === String(slot.id)) {
      const next = arr[Math.min(i, arr.length - 1)];
      box.__pcDSel = next ? String(next.id) : '';
    }
    paint();
    commit();
  };

  const selectSlot = (id) => applySelection(id);

  /** 重绘整个字段（结构/选中态/详情一起更新；图标来自 heroIcon 缓存） */
  const paint = () => mountDockSlots(box, ctx);

  // 首次装配也统一走同一份 HTML，保证选中态与详情一致；候选只投影一次（显示索引 + 添加器分组）
  const dispView = buildDisplay(fd);
  const dispIndex = dispView.index;
  box.innerHTML = dockSlotsInnerHTML(arr, fd, c, selId, dispView);
  const pickEl = box.querySelector('.pc-dpick');
  if (!pickEl || !box.querySelector('.pc-dgrid')) return;

  /** 序号：每组内从 1 起（一行一组，组内独立编号） */
  const refreshNums = () => {
    box.querySelectorAll(GROUP_SEL).forEach((card) => {
      let n = 1;
      card.querySelectorAll(SLOT_SEL).forEach((el) => {
        const num = el.querySelector('.pc-dnum');
        if (num) num.textContent = String(n);
        n++;
      });
      const cnt = card.querySelector('.pc-dgcount');
      if (cnt) cnt.textContent = n - 1 + ' 槽';
    });
  };

  /** 从 DOM 顺序回写 arr 与 slot.group（按分组卡片顺序 × 组内图标顺序） */
  const syncOrderFromDom = () => {
    const byId = Object.create(null);
    arr.forEach((s) => {
      if (s && s.id) byId[String(s.id)] = s;
    });
    const next = [];
    box.querySelectorAll(GROUP_SEL).forEach((card) => {
      const gid = String(card.getAttribute('data-gid') || '');
      card.querySelectorAll(SLOT_SEL).forEach((el) => {
        const s = byId[String(el.getAttribute('data-skey') || '')];
        if (!s) return;
        if (gid) s.group = gid;
        next.push(s);
      });
    });
    if (next.length === arr.length) {
      arr.length = 0;
      next.forEach((s) => arr.push(s));
    }
  };

  /** 最近图标（默认全部分组按中心距命中；传 scope 时只在该格内找；排除被拖图标） */
  const nearestWrap = (x, y, exclude, scope) => {
    let best = null;
    let bestD = Infinity;
    (scope || box).querySelectorAll(SLOT_SEL).forEach((el) => {
      if (el === exclude) return;
      const r = el.getBoundingClientRect();
      const dx = x - (r.left + r.width / 2);
      const dy = y - (r.top + r.height / 2);
      const d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = el;
      }
    });
    return best;
  };

  /** 指针命中的分组卡片内网格（空分组也接得住拖入） */
  const groupGridAt = (x, y) => {
    const cards = box.querySelectorAll(GROUP_SEL);
    for (let i = 0; i < cards.length; i++) {
      const r = cards[i].getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        return cards[i].querySelector('.pc-dgrid');
      }
    }
    return null;
  };

  const moveById = (id, dir) => {
    const i = arr.findIndex((s) => s && String(s.id) === String(id));
    if (i < 0) return;
    const gid = gidOf(arr[i], groups);
    const members = [];
    arr.forEach((s, j) => {
      if (s && gidOf(s, groups) === gid) members.push(j);
    });
    const li = members.indexOf(i);
    const to = li + dir;
    if (li < 0 || to < 0 || to >= members.length) return;
    const j = members[to];
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
    box.__pcDSel = String(id);
    paint();
    commit();
    const btn = box.querySelector(SLOT_SEL + '[data-skey="' + String(id) + '"] .pc-dslot');
    if (btn) btn.focus();
  };

  // ───────────── 点选 / 拖拽排序（可跨组） / 角标移除 ─────────────
  let drag = null;
  let dropGrid = null;
  const markDrop = (g) => {
    if (dropGrid === g) return;
    if (dropGrid) dropGrid.classList.remove('pc-ddrop');
    dropGrid = g;
    if (dropGrid) dropGrid.classList.add('pc-ddrop');
  };
  /** 顺序签名（含分组归属；拖拽后无变化则不提交） */
  const orderSig = () =>
    arr.map((s) => String(s && s.id) + '@' + String((s && s.group) || '')).join('\u0001');

  const endDrag = (commitMove) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragEnd);
    window.removeEventListener('pointercancel', onDragCancel);
    try {
      d.btn.releasePointerCapture(d.pid);
    } catch (e) {}
    d.wrap.classList.remove('pc-sdragging');
    box.querySelectorAll('.pc-dgrid').forEach((g) => g.classList.remove('pc-sgrabbing'));
    if (dropGrid) {
      dropGrid.classList.remove('pc-ddrop');
      dropGrid = null;
    }
    box.__pcRowDrag = false;
    if (!d.moved) return;
    if (!commitMove) {
      paint(); // 取消：丢弃拖拽期 DOM 顺序，回到已存顺序
      return;
    }
    syncOrderFromDom();
    box.__pcDSel = String(d.id);
    if (orderSig() === d.order) {
      paint();
      return;
    }
    paint();
    commit();
  };
  const onDragMove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0;
    const dy = e.clientY - drag.y0;
    if (!drag.moved) {
      if (dx * dx + dy * dy < DRAG_SLOP_PX * DRAG_SLOP_PX) return;
      drag.moved = true;
      box.__pcRowDrag = true;
      drag.wrap.classList.add('pc-sdragging');
      box.querySelectorAll('.pc-dgrid').forEach((g) => g.classList.add('pc-sgrabbing'));
    }
    if (e.cancelable) e.preventDefault();
    // 落点组由指针所在卡片决定，组内只在本格找插入位：
    // 若按全局最近槽判定，拖入空组后（拖的图标自己成了该组唯一槽）会被吸附回原组，来回抖动
    const hoverGrid = groupGridAt(e.clientX, e.clientY);
    let target;
    let tGrid;
    if (hoverGrid) {
      target = nearestWrap(e.clientX, e.clientY, drag.wrap, hoverGrid);
      tGrid = hoverGrid;
    } else {
      target = nearestWrap(e.clientX, e.clientY, drag.wrap);
      tGrid = target ? target.closest('.pc-dgrid') : null;
    }
    if (!tGrid) return;
    markDrop(tGrid);
    if (target) {
      const r = target.getBoundingClientRect();
      // 目标竖直带内按 X 定前后（同排左右拖只用 X，Y 判前后会让“拖到第一个之前”失效）；
      // 指针落在目标行上方/下方（跨行/跨组）时才按 Y 决定插到目标前或后
      const after =
        e.clientY < r.top ? false : e.clientY > r.bottom ? true : e.clientX > r.left + r.width / 2;
      if (after) tGrid.insertBefore(drag.wrap, target.nextSibling);
      else tGrid.insertBefore(drag.wrap, target);
    } else if (drag.wrap.parentNode !== tGrid) {
      tGrid.appendChild(drag.wrap); // 空分组：落在卡片范围内即入组
    }
    refreshNums();
  };
  const onDragEnd = () => endDrag(true);
  const onDragCancel = () => endDrag(false);

  box.querySelectorAll(SLOT_SEL).forEach((wrap) => {
    const id = String(wrap.getAttribute('data-skey') || '');
    const slot = findSlot(id);
    if (!slot) return;
    const btn = wrap.querySelector('.pc-dslot');
    if (btn) {
      btn.addEventListener('click', () => {
        selectSlot(id); // 已选中也走一次：点槽意图是看该槽详情，顺带收起添加器
      });
      btn.addEventListener('keydown', (e) => {
        const dir =
          e.key === 'ArrowLeft' || e.key === 'ArrowUp'
            ? -1
            : e.key === 'ArrowRight' || e.key === 'ArrowDown'
              ? 1
              : 0;
        if (!dir) return;
        e.preventDefault();
        moveById(id, dir);
      });
      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const t = e.target;
        if (t && t.closest && (t.closest('.pc-dx') || t.closest('.pc-daddslot'))) return;
        if (drag) return;
        drag = {
          id: id,
          wrap: wrap,
          btn: btn,
          pid: e.pointerId,
          x0: e.clientX,
          y0: e.clientY,
          moved: false,
          order: orderSig(),
        };
        try {
          btn.setPointerCapture(e.pointerId);
        } catch (err) {}
        window.addEventListener('pointermove', onDragMove);
        window.addEventListener('pointerup', onDragEnd);
        window.addEventListener('pointercancel', onDragCancel);
      });
    }
    const x = wrap.querySelector('.pc-dx');
    if (x)
      x.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        removeSlot(slot);
      });
  });

  box.querySelectorAll('.pc-daddslot[data-gid]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (arr.length >= max) return;
      openPick(String(btn.getAttribute('data-gid') || ''));
    });
  });

  // ───────────── 分组：重命名 / 上下移 / 删除 / 新增 ─────────────
  box.querySelectorAll('.pc-dgtitle').forEach((inp) => {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        inp.blur();
      }
    });
    inp.addEventListener('change', () => {
      const card = inp.closest(GROUP_SEL);
      const gid = card ? String(card.getAttribute('data-gid') || '') : '';
      const i = groups.findIndex((g) => g.id === gid);
      if (i < 0) return;
      const name = String(inp.value || '').trim() || '分组' + (i + 1);
      if (name === groups[i].name) {
        inp.value = name;
        return;
      }
      writeGroups(groups.map((g, gi) => ({ id: g.id, name: gi === i ? name : g.name })));
    });
  });
  box.querySelectorAll('.pc-dgbtn[data-gact]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const card = btn.closest(GROUP_SEL);
      const gid = card ? String(card.getAttribute('data-gid') || '') : '';
      const i = groups.findIndex((g) => g.id === gid);
      if (i < 0) return;
      const act = btn.getAttribute('data-gact');
      if (act === 'up' && i > 0) {
        const list = groups.slice();
        const tmp = list[i - 1];
        list[i - 1] = list[i];
        list[i] = tmp;
        writeGroups(list);
      } else if (act === 'down' && i < groups.length - 1) {
        const list = groups.slice();
        const tmp = list[i + 1];
        list[i + 1] = list[i];
        list[i] = tmp;
        writeGroups(list);
      } else if (act === 'del' && groups.length > 1) {
        const rest = groups.filter((g) => g.id !== gid);
        ensureArr();
        arr.forEach((s) => {
          if (s && gidOf(s, groups) === gid) s.group = rest[0].id;
        });
        writeGroups(rest);
      }
    });
  });
  const addGroupBtn = box.querySelector('.pc-daddgroup');
  if (addGroupBtn)
    addGroupBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const used = Object.create(null);
      groups.forEach((g) => {
        used[g.id] = 1;
      });
      let n = 1;
      while (used['g' + n]) n++;
      writeGroups(groups.concat({ id: 'g' + n, name: '分组' + (groups.length + 1) }));
    });

  // ───────────── 选中槽详情（目标/启用） ─────────────
  const selSlot = () => findSlot(box.__pcDSel);
  const applyTarget = (v) => {
    const slot = selSlot();
    if (!slot) return;
    const val = Math.max(0, Math.floor(Number(v) || 0));
    if ((Number(slot.target) || 0) === val) {
      paint();
      return;
    }
    slot.target = val;
    paint();
    commit();
  };

  /** 重绑详情区控件（详情 innerHTML 会因选中/标量改动被替换） */
  function bindDetail() {
    const detail = box.querySelector('.pc-ddetail');
    if (!detail) return;
    const num = detail.querySelector('.pc-dtarget');
    if (num)
      num.addEventListener('change', () => {
        if (num.value === '') return applyTarget(0);
        applyTarget(num.value);
      });
    detail.querySelectorAll('.pc-dstep').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const slot = selSlot();
        if (!slot) return;
        applyTarget((Number(slot.target) || 0) + (Number(btn.getAttribute('data-d')) || 0));
      });
    });
    detail.querySelectorAll('.pc-dchip').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const slot = selSlot();
        if (!slot) return;
        const cur = Math.max(0, Number(ringOf(fd, slot).cur) || 0);
        const q = btn.getAttribute('data-dq');
        if (q === 'cur') applyTarget(cur);
        else if (q === 'pct') applyTarget(Math.ceil(cur * 1.1));
        else applyTarget(0);
      });
    });

    const gsel = detail.querySelector('.pc-dgroupsel');
    if (gsel)
      gsel.addEventListener('change', () => {
        const slot = selSlot();
        const gid = String(gsel.value || '');
        if (!slot || !gid || gidOf(slot, groups) === gid) return;
        slot.group = gid;
        paint();
        commit();
      });

    // 槽位快捷键：捕获裸键/组合键 + 冲突体检（槽间互斥；内置快捷键优先 → 拒绝并提示换一个）
    const hkCap = detail.querySelector('.pc-dhkcap');
    const hkClr = detail.querySelector('.pc-dhkclr');
    const hkInput = detail.querySelector('.pc-dhkinput');
    const hkErr = detail.querySelector('.pc-dhkerr');
    const showErr = (msg) => {
      if (!hkErr) return;
      hkErr.textContent = msg || '';
      hkErr.hidden = !msg;
    };
    const stopCap = () => {
      if (hkInput) {
        hkInput.hidden = true;
        hkInput.value = '';
      }
      if (hkCap) {
        hkCap.hidden = false;
        try {
          hkCap.focus();
        } catch (e) {}
      }
      showErr('');
    };
    const applyHotkey = (code) => {
      const slot = selSlot();
      if (!slot) return;
      if (code) slot.hotkey = code;
      else delete slot.hotkey;
      paint();
      commit();
    };
    if (hkCap && hkInput)
      hkCap.addEventListener('click', (e) => {
        e.stopPropagation();
        hkCap.hidden = true;
        hkInput.hidden = false;
        hkInput.value = '';
        hkInput.focus();
      });
    if (hkClr)
      hkClr.addEventListener('click', (e) => {
        e.stopPropagation();
        applyHotkey('');
      });
    if (hkInput) {
      // 失焦即退出捕获态（不抢回焦点；Esc 走 stopCap 会主动回焦键帽）
      hkInput.addEventListener('blur', () => {
        if (hkInput.hidden) return;
        hkInput.hidden = true;
        if (hkCap) hkCap.hidden = false;
        showErr('');
      });
      hkInput.addEventListener('keydown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
          stopCap();
          return;
        }
        if (e.key === 'Backspace' || e.key === 'Delete') {
          applyHotkey('');
          return;
        }
        if (e.metaKey) {
          showErr('不支持 Win/Cmd 组合键，可用 Ctrl/Alt/Shift');
          return;
        }
        if (isModifierCode(e.code)) return; // 只按修饰键：继续等基础键，不报错
        if (!isBareKeyCode(e.code)) {
          showErr('基础键只支持字母、数字或 F1-F12，可加 Ctrl/Alt/Shift');
          return;
        }
        const code =
          (e.ctrlKey ? 'Ctrl+' : '') +
          (e.altKey ? 'Alt+' : '') +
          (e.shiftKey ? 'Shift+' : '') +
          e.code;
        const self = selSlot();
        const other = arr.find((s) => s && s !== self && normHotkey(s.hotkey) === code);
        if (other) {
          showErr('该键已被「' + displayOf(other, dispIndex).name + '」占用，请换一个');
          return;
        }
        let hits = [];
        try {
          if (typeof fd.hotkeyConflicts === 'function') hits = fd.hotkeyConflicts(code) || [];
        } catch (err) {}
        if (hits.length) {
          const h = hits[0] || {};
          showErr(
            '与内置快捷键「' +
              (h.label || h.id || h.display || '') +
              '」' +
              (h.display ? '（' + h.display + '）' : '') +
              '冲突，内置优先，请换一个',
          );
          return;
        }
        applyHotkey(code);
      });
    }
  }

  /** 只重绘详情区（槽位投影已缓存在 dispIndex，不重复扫部队） */
  function renderDetail() {
    const detail = box.querySelector('.pc-ddetail');
    if (!detail) return;
    const slot = selSlot();
    let gi = 0;
    if (slot) {
      const gid = gidOf(slot, groups);
      gi = arr.filter((s) => s && gidOf(s, groups) === gid).indexOf(slot);
    }
    detail.innerHTML = detailHTML(slot, gi, fd, dispIndex, groups);
    hydrateIcons(detail);
    bindDetail();
  }

  /** 点选：只切换选中样式与详情，绝不整块重绘（整块重绘会重复全表投影+重载全部图标） */
  function applySelection(id) {
    // 切槽即退出添加器：详情与选择器抢同一块下方区域，留着会挡新槽信息
    if (pick.open) closePick();
    box.__pcDSel = String(id || '');
    const selIdNow = String(box.__pcDSel);
    box.querySelectorAll(SLOT_SEL).forEach((wrap) => {
      const on = String(wrap.getAttribute('data-skey') || '') === selIdNow;
      wrap.classList.toggle('sel', on);
      const btn = wrap.querySelector('.pc-dslot');
      if (btn) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    renderDetail();
  }

  bindDetail();

  // ───────────── 添加选择器：分类磁贴 →（可选军种二级磁贴）→ 单位网格；瞬态 UI，不入配置 ─────────────
  const pick = { open: false, step: 'groups', group: '', sub: '', gid: '' };
  const pickItems = new Map();

  /** 打开选择器时隐藏选中槽预览（添加流程会整块重绘，预览已无意义且占高度） */
  function syncDetailHidden() {
    const detail = box.querySelector('.pc-ddetail');
    if (detail) detail.hidden = !!pick.open;
  }

  /**
   * 候选图标后台预热：首见图标要走游戏 LoadManager 逐帧转 dataURL，等选择器打开才拉会
   * 看到图标逐个弹出。装配时统一触发一次，选择器打开时基本已命中 heroIcon 缓存（同步出图）。
   */
  const warmPickIcons = () => {
    dispView.groups.forEach((g) => {
      ((g && g.items) || []).forEach((it) => {
        if (it && it.iconPath) heroIcon.load(it.iconPath, () => {}, { retry: true });
      });
    });
  };

  /** 槽位已占用的唯一键集合（kind:src:ref） */
  const usedKeys = () => {
    const used = Object.create(null);
    arr.forEach((s) => {
      if (s) used[keyOf(String(s.kind || 'mecha'), s.ref, s.src)] = 1;
    });
    return used;
  };

  const groupOf = (key) => dispView.groups.find((g) => g && String(g.key) === String(key)) || null;
  const itemKind = (group, it) =>
    it.kind || (group && (group.kind || (group.key === 'mecha' ? 'mecha' : 'troop'))) || 'troop';

  /** 磁贴网格：entries 每项 {key,label,items}；kindRef 用于算占用键（军种子集沿用所属类别） */
  const tilesHTML = (entries, used, kindRef) => {
    const tiles = entries
      .map((e) => {
        let avail = 0;
        ((e && e.items) || []).forEach((it) => {
          if (it && !used[keyOf(itemKind(kindRef || e, it), it.ref, it.src)]) avail++;
        });
        const off = avail <= 0;
        return (
          `<button type="button" class="pc-dgrouptile${off ? ' off' : ''}" data-gkey="${escAttr(
            e.key,
          )}"${off ? ' disabled' : ''}>` +
          `<span class="pc-dgname">${escAttr(e.label || e.key)}</span>` +
          `<span class="pc-dgsub">${off ? '无可添加' : '可添加 ' + avail}</span>` +
          `</button>`
        );
      })
      .join('');
    return `<div class="pc-dpickgroups">${
      tiles || '<div class="pc-rnghint">没有可添加的类别</div>'
    }</div>`;
  };

  /** 军种二级磁贴数据：group.items 按 group.subs[].test 切分 */
  const subEntries = (group) =>
    (group.subs || []).map((sub) => ({
      key: sub.key,
      label: sub.label,
      items: (group.items || []).filter((it) => it && sub.test(it)),
    }));

  const renderPickGrid = (group, used) => {
    if (!pickEl) return;
    const gridEl = pickEl.querySelector('.pc-dpickgrid');
    if (!gridEl) return;
    pickItems.clear();
    const sub = (group.subs || []).find((s) => s && String(s.key) === String(pick.sub));
    const list = ((group && group.items) || [])
      .filter((it) => it && (!sub || sub.test(it)))
      .sort((a, b) => (Number(b.level) || 0) - (Number(a.level) || 0));
    const cards = list
      .map((it) => {
        const kind = itemKind(group, it);
        const key = keyOf(kind, it.ref, it.src);
        pickItems.set(key, { it: it, kind: kind });
        return pickItemHTML(key, it, !!used[key]);
      })
      .join('');
    gridEl.innerHTML = cards || '<div class="pc-rnghint">没有可添加的单位</div>';
    hydrateIcons(gridEl);
  };

  const renderPick = () => {
    if (!pickEl) return;
    if (!pick.open) {
      pickEl.hidden = true;
      pickEl.innerHTML = '';
      syncDetailHidden();
      return;
    }
    pickEl.hidden = false;
    syncDetailHidden();
    const used = usedKeys();
    const group = groupOf(pick.group);
    const inItems = pick.step === 'items' && group;
    const inSubs = pick.step === 'subs' && group;
    const sub = inItems
      ? (group.subs || []).find((s) => s && String(s.key) === String(pick.sub))
      : null;
    const gname = (groups.find((g) => g.id === pick.gid) || groups[0]).name;
    const title = inItems
      ? '添加 · ' + escAttr((sub && sub.label) || group.label)
      : inSubs
        ? '添加 · ' + escAttr(group.label)
        : '添加槽位 · ' + escAttr(gname);
    pickEl.innerHTML =
      `<div class="pc-dpickhead">` +
      (inItems || inSubs
        ? `<button type="button" class="pc-dback" title="返回上一步" aria-label="返回上一步">‹</button>`
        : '') +
      `<span class="pc-dpickttl">${title}</span>` +
      `<button type="button" class="pc-dpickx" title="取消" aria-label="取消添加">×</button>` +
      `</div>` +
      (inItems
        ? `<div class="pc-dpickgrid"></div>`
        : inSubs
          ? tilesHTML(subEntries(group), used, group)
          : tilesHTML(dispView.groups, used));
    if (inItems) renderPickGrid(group, used);
  };

  const closePick = () => {
    pick.open = false;
    pick.step = 'groups';
    pick.group = '';
    pick.sub = '';
    pick.gid = '';
    renderPick();
  };

  /** 返回上一步：单位网格 → 军种磁贴 → 类别磁贴 */
  const backPick = () => {
    const group = groupOf(pick.group);
    if (pick.step === 'items' && group && (group.subs || []).length) {
      pick.step = 'subs';
      pick.sub = '';
      renderPick();
      return;
    }
    pick.step = 'groups';
    pick.group = '';
    pick.sub = '';
    renderPick();
  };

  function openPick(gid) {
    pick.open = true;
    pick.gid = String(gid || '');
    pick.step = 'groups';
    pick.group = '';
    pick.sub = '';
    renderPick();
    warmPickIcons();
    try {
      pickEl.scrollIntoView({ block: 'nearest' });
    } catch (e) {}
  }

  function openGroup(key) {
    const group = groupOf(key);
    pick.group = String(key || '');
    pick.sub = '';
    // 带 subs 的类别（部队）先进军种二级筛选，再列单位
    pick.step = group && (group.subs || []).length ? 'subs' : 'items';
    renderPick();
  }

  function openSub(key) {
    pick.step = 'items';
    pick.sub = String(key || '');
    renderPick();
  }

  if (pickEl) {
    pickEl.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('.pc-dpickx')) {
        e.stopPropagation();
        closePick();
        return;
      }
      if (t.closest('.pc-dback')) {
        e.stopPropagation();
        backPick();
        return;
      }
      const tile = t.closest('.pc-dgrouptile');
      if (tile && !tile.disabled) {
        e.stopPropagation();
        const key = tile.getAttribute('data-gkey');
        if (pick.step === 'subs') openSub(key);
        else openGroup(key);
        return;
      }
      const item = t.closest('.pc-dpickitem');
      if (item && !item.disabled) {
        e.stopPropagation();
        const rec = pickItems.get(String(item.getAttribute('data-key') || ''));
        const gid = pick.gid;
        closePick();
        if (rec) addSlot(rec.kind, rec.it.ref, rec.it.src, gid);
      }
    });
    pickEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePick();
      }
    });
  }

  hydrateIcons(box);
  // 让出当前帧再预热：装配（尤其分组卡片+槽图标）优先，候选图标随后在后台补齐
  setTimeout(warmPickIcons, 50);
}

/** 坞槽图标网格类型（box 容器，有状态装配 assemble/sync 同源 mountDockSlots） */
export const dockslotsType = {
  type: 'dockslots',
  kind: 'box',
  cls: 'pc-dslots',
  render: (val, fd, c) => dockSlotsInnerHTML(val, fd, c),
  assembleSel: '.pc-dslots',
  assemble: mountDockSlots,
  sync: mountDockSlots,
};
