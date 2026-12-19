/**
 * 战斗预设坞槽内容（kind=presetQueue）：投影、行军定位、补员计划与执行对账。
 *
 * 只读 ACL：core/acl/preset-march 读战斗预设（_Armys/_HeroIds/_extraArmy），
 * mecha 行军账本提供全量行军（含无英雄/无机甲队伍），core/acl/army.availableMap 提供可派数。
 * 匹配：model.assignMarches 按「英雄门槛 + 兵种构成/军阵指纹」一对一分配；
 * 匹配到行军后环/缺口走战损口径（行军有效单位 / 预设出征数），机甲基数回加，
 * 已随队出征的机甲视作已覆盖、不再触发补位；损坏/不可战/被其他行军拉走的机甲格按快捷战斗候选补位。
 * 英雄闸：投影携带 heroMissing（可派名单差集，已随本编队匹配行军出征的英雄不计），供坞内置灰/补员计划提示。
 * 补员计划复用 troop 的试算/执行引擎（按缺口兵种逐项试算，顺序执行并汇总报告）。
 */
import { createLog } from '../../../../core/log.js';
import { mecha, army, camp, nav, presetMarch, l10n } from '../../../../core/game-api.js';
import {
  Battle,
  queueBranch,
  presetFillRef,
  collectFillCandidates,
} from '../../../../core/battle.js';
import { getRepairCapability } from '../../../../core/repair-capability.js';
import { computePresetStatus, assignMarches, heroWarnIds, marchPos, presetName } from './model.js';
import { buildPlan, planHasGap, repairLanded } from '../troop/plan/index.js';
import { rowsOfRoute } from '../troop/plan/shared.js';
import { gatherPlanSnapshot } from '../troop/snapshot.js';
import { executePlan } from '../troop/exec/index.js';
import {
  CAP_REPAIR_KEYS,
  addPassActions,
  emptyActions,
  firstChannelReason,
  prepRepair,
  repairBrief,
  runLane,
} from '../troop/exec/lane.js';
import { fmtCost } from '../troop/view.js';

const log = createLog('MECHA_DOCK');

const EXEC_RECONCILE_MS = 15000;
const CHAIN_WAIT_MS = 10000;
const CHAIN_POLL_MS = 400;

const PHASE_TEXT = {
  heal: '重伤治疗中',
  card: '开箱中',
  train: '训练中',
  thor: '雷神特训中',
  merge: '合兵中',
  merges: '向下拆合中',
};

function emptySpendTotal() {
  return {
    res: Object.create(null),
    items: Object.create(null),
    itemNames: Object.create(null),
    gold: 0,
    goldEst: 0,
  };
}

function addSpendTotal(total, part) {
  if (!part) return;
  var keys = Object.keys(part.res || {});
  for (var i = 0; i < keys.length; i++) {
    total.res[keys[i]] = (Number(total.res[keys[i]]) || 0) + (Number(part.res[keys[i]]) || 0);
  }
  var ids = Object.keys(part.items || {});
  for (var j = 0; j < ids.length; j++) {
    total.items[ids[j]] = (Number(total.items[ids[j]]) || 0) + (Number(part.items[ids[j]]) || 0);
  }
  var names = Object.keys(part.itemNames || {});
  for (var n = 0; n < names.length; n++) {
    if (!total.itemNames[names[n]]) total.itemNames[names[n]] = part.itemNames[names[n]];
  }
  total.gold += Number(part.gold) || 0;
  total.goldEst += Number(part.goldEst) || 0;
}

function addReportLine(lines, part) {
  if (!part) return;
  var key = String(part.key || part.label || 'other');
  var line = null;
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].key === key) {
      line = lines[i];
      break;
    }
  }
  if (!line) {
    line = {
      key: key,
      label: part.label || key,
      healed: 0,
      repaired: 0,
      placed: 0,
      trained: 0,
      merged: 0,
      chainSteps: 0,
      cost: emptySpendTotal(),
    };
    lines.push(line);
  }
  line.healed += Number(part.healed) || 0;
  line.repaired += Number(part.repaired) || 0;
  line.placed += Number(part.placed) || 0;
  line.trained += Number(part.trained) || 0;
  line.merged += Number(part.merged) || 0;
  if (Number(part.chainStep) > 0) line.chainSteps += 1;
  addSpendTotal(line.cost, part.cost);
}

function reportOf(agg, stop, aborted) {
  return {
    lines: agg.report,
    totals: {
      healed: agg.healed,
      repaired: agg.repaired,
      trained: agg.trained,
      placed: agg.placed,
      merged: agg.merged,
      mergePlanned: agg.mergePlanned,
      chainSteps: agg.chainSteps,
      short: agg.short,
    },
    cost: agg.cost,
    channels: agg.channels || null,
    stop: stop || '',
    aborted: !!aborted,
  };
}

function roundProgressed(ex) {
  return (
    (Number(ex && ex.healed) || 0) +
      (Number(ex && ex.trained) || 0) +
      (Number(ex && ex.placed) || 0) +
      (Number(ex && ex.merged) || 0) >
    0
  );
}

function planHasExec(plan) {
  var items = (plan && plan.items) || [];
  for (var i = 0; i < items.length; i++) {
    if (!(items[i].plan && items[i].plan.routes && items[i].plan.routes.length)) continue;
    var chs = (items[i].plan && items[i].plan.channels) || [];
    for (var j = 0; j < chs.length; j++) {
      var ch = chs[j];
      if (!ch || ch.status !== 'use') continue;
      if (CAP_REPAIR_KEYS[ch.key] || ch.exec) return true;
    }
  }
  return false;
}

function collectCandidates(raw) {
  var branch = queueBranch(raw.heroIds);
  var armyInfo = [];
  for (var i = 0; i < raw.armys.length; i++) {
    var a = raw.armys[i];
    armyInfo.push({ armyId: a.armyId, num: a.num, isMecha: !!a.isMecha });
  }
  var ref = presetFillRef({ armyInfo: armyInfo }, branch);
  var opts = {
    allowThor: !!(ref && ref.allowThor),
    maxLevel: ref ? ref.level : 0,
  };
  return collectFillCandidates(branch, opts, true);
}

function mechaFightMap() {
  var out = Object.create(null);
  try {
    var list = mecha.list();
    for (var i = 0; i < list.length; i++) out[list[i].mechaId] = list[i];
  } catch (e) {}
  return out;
}

/** 战斗预设列表（一对一匹配需全表；异常返回空表）。 */
function listPresets() {
  try {
    var list = presetMarch.list();
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return [];
  }
}

/**
 * 编队英雄闸：与出征计划同一口径（Battle.plan().preset().heroStatus()，即 getHaveHeroCanMarchList 差集，
 * 同步只读零发包）取不在可派名单的预设英雄；随「本编队匹配行军」出征的英雄属在途正常态，不计入提示。
 * @param {number} ref 编队序号（1 起）
 * @param {object|null} march 本编队一对一匹配到的行军
 * @returns {number[]} 需要提示的缺失英雄 id（空=英雄齐全 / 无英雄 / 控制器不可用）
 */
function heroMissingOf(ref, march) {
  var chk;
  try {
    chk = new Battle().plan().preset(ref).heroStatus();
  } catch (e) {
    return [];
  }
  if (!chk || !Array.isArray(chk.missing) || !chk.missing.length) return [];
  return heroWarnIds(chk.missing, march);
}

/** 槽显示口径：匹配到行军时环/缺口走战损口径（行军有效单位 / 预设出征数）。 */
function displayOf(st) {
  var marching = !!(st && st.marching);
  return {
    marching: marching,
    target: Math.max(0, Number(st && st.target) || 0),
    covered: Math.max(0, Number(marching ? st.marchCovered : st && st.covered) || 0),
    gap: Math.max(0, Number(marching ? st.marchGap : st && st.gap) || 0),
  };
}

/** 槽元信息文案（坞内图标、配置页行、候选行共用）。 */
function metaText(st) {
  var d = displayOf(st);
  if (!(d.target > 0)) return '空预设';
  var s =
    (d.marching ? '行军 ' : '可派 ') +
    d.covered +
    (d.marching ? ' / 出征 ' : ' / 目标 ') +
    d.target;
  if (d.gap > 0) s += ' · 缺 ' + d.gap;
  return s;
}

/**
 * 编队英雄头像（按 HeroIds 顺序，缺失英雄置灰打点）：缺头像的英雄跳过。
 * @param {number[]} heroIds 编队英雄
 * @param {number[]} missIds 不在可派名单的英雄
 * @returns {Array<{path:string, miss:boolean}>}
 */
function heroAvatars(heroIds, missIds) {
  var out = [];
  var ids = Array.isArray(heroIds) ? heroIds : [];
  for (var i = 0; i < ids.length; i++) {
    var path;
    try {
      path = presetMarch.heroAvatar(ids[i]);
    } catch (e) {
      path = '';
    }
    if (!path) continue;
    out.push({ path: path, miss: missIds.indexOf(ids[i]) >= 0 });
  }
  return out;
}

/**
 * 军阵（战鹰/毒蝎/狂鲨）标识：名称取 formationV2 配置行，图标同游戏军阵选择格
 * （FightFormationAdvSelectNode 实证 `image/fightFormationAdv/item/icon_<id>`）。
 * @param {number} fv2 军阵 id（0=未配置）
 * @returns {{id:number, name:string, iconPath:string}}
 */
function formationInfo(fv2) {
  var id = Math.max(0, Number(fv2) || 0);
  if (!id) return { id: 0, name: '', iconPath: '' };
  var row = l10n.tableRow('FORMATION_V2', id);
  var key = row && row.name;
  return {
    id: id,
    name: key ? l10n.text(key) : '',
    iconPath: 'image/fightFormationAdv/item/icon_' + id,
  };
}

/**
 * 军阵出征单位格（按 pos 顺序；名称/等级/图标取兵种表）。
 * @param {object[]} armys ACL 归一部队
 * @returns {Array<{armyId:number, name:string, level:number, type:number, iconPath:string, num:number}>}
 */
function formationCells(armys) {
  var out = [];
  var arr = Array.isArray(armys) ? armys : [];
  for (var i = 0; i < arr.length; i++) {
    var a = arr[i];
    var sp = army.spec(a.armyId);
    out.push({
      armyId: a.armyId,
      name: sp ? sp.name : '兵种 ' + a.armyId,
      level: sp ? sp.level : 0,
      type: sp ? sp.type : 0,
      iconPath: sp ? sp.iconPath : '',
      num: Math.max(0, Number(a.num) || 0),
    });
  }
  return out;
}

/**
 * @param {object} host {refresh, marchList, pullMarches}
 */
export function createPreset(host) {
  var view = null;
  var ctxRef = null;
  var unitRoutes = [];
  var unitRoutesOff = [];
  var planReading = false;
  var planExec = null;

  function setCtx(ctx) {
    ctxRef = ctx || null;
  }

  function setView(v) {
    view = v || null;
  }

  function setRoutes(order, off) {
    unitRoutes = Array.isArray(order) ? order.slice() : [];
    unitRoutesOff = Array.isArray(off) ? off.slice() : [];
  }

  /**
   * 预设状态（含一对一匹配到的行军；匹配后按该队列战损口径统计覆盖/缺口）。
   * @param {object} raw ACL 归一预设
   * @param {object|null} march 分配到的行军
   * @param {object} available 可派数快照
   * @returns {object} computePresetStatus 产物
   */
  function buildStatus(raw, march, available) {
    var byId = mechaFightMap();
    return computePresetStatus(raw, {
      specOf: function (id) {
        return army.spec(id);
      },
      mechaCanFight: function (mid) {
        var m = byId[mid];
        return !!(m && m.state === 3);
      },
      candidates: collectCandidates(raw),
      available: available || army.availableMap(),
      march: march || null,
    });
  }

  /** 即时状态 + 本次一对一匹配到的行军（重读行军账本并按全表重新匹配）。 */
  function statusWith(raw) {
    var assign = assignMarches(listPresets(), host.marchList());
    var march = assign[Number(raw && raw.index)] || null;
    return { st: buildStatus(raw, march, army.availableMap()), march: march };
  }

  /** 即时状态（计划执行轮内使用）。 */
  function statusNow(raw) {
    return statusWith(raw).st;
  }

  /** 英雄闸签名批次的共享环境（每拍只做一次一对一匹配）。 */
  function heroSigEnv() {
    return { assigned: assignMarches(listPresets(), host.marchList()) };
  }

  /** 编队英雄闸签名：缺失英雄 id 串（齐全/无英雄/控制器不可用为空），驱动坞内角标随可派名单刷新。 */
  function heroSigOf(raw, env) {
    try {
      if (!raw || !Array.isArray(raw.heroIds) || !raw.heroIds.length) return '';
      var ref = Number(raw.index) || 0;
      var march = (env && env.assigned && env.assigned[ref]) || null;
      return heroMissingOf(ref, march).join(',');
    } catch (e) {
      return '';
    }
  }

  /** 一次刷新共用的只读环境（预设表 / 行军账本 / 一对一匹配 / 可派数快照）。 */
  function beginRefresh() {
    var presets = Object.create(null);
    var list = listPresets();
    for (var i = 0; i < list.length; i++) presets[list[i].index] = list[i];
    var marches = host.marchList();
    return {
      presets: presets,
      marches: marches,
      assigned: assignMarches(list, marches),
      available: army.availableMap(),
    };
  }

  /**
   * 战斗预设槽投影（坞内图标/气泡/配置元信息共用）。
   * @param {object} slot 槽位
   * @param {{presets:object, marches:object[], available:object}} env beginRefresh 产物
   * @param {boolean} armyReady 兵种数据是否就绪
   * @returns {object}
   */
  function projectSlot(slot, env, armyReady) {
    var ref = Number(slot && slot.ref) || 0;
    var name = presetName(ref);
    var raw = env && env.presets ? env.presets[ref] : null;
    if (!raw) {
      return {
        kind: 'presetQueue',
        key: 'q' + ref,
        presetIndex: ref,
        ref: ref,
        name: name,
        fallbackText: '战',
        iconPath: '',
        iconPaths: [],
        level: 0,
        target: 0,
        covered: 0,
        gap: 0,
        deficient: [],
        replacements: [],
        unfillable: 0,
        heroMissing: 0,
        heroes: [],
        cells: [],
        formation: formationInfo(0),
        marches: [],
        marching: false,
        meta: '未配置',
        ready: !!armyReady,
      };
    }
    var march = (env && env.assigned && env.assigned[ref]) || null;
    var st = buildStatus(raw, march, env && env.available);
    var d = displayOf(st);
    var icons;
    try {
      icons = presetMarch.heroIcons(raw.heroIds);
    } catch (e) {
      icons = [];
    }
    var missIds = heroMissingOf(ref, march);
    var marches = [];
    if (march) {
      marches.push({
        id: march.id,
        marchId: march.marchId,
        marchType: march.marchType,
        st: march.st,
        tx: march.tx,
        ty: march.ty,
        bx: march.bx,
        by: march.by,
        startAt: march.startAt,
        arriveAt: march.arriveAt,
        retStart: march.retStart,
        retArrive: march.retArrive,
      });
    }
    return {
      kind: 'presetQueue',
      key: 'q' + ref,
      presetIndex: ref,
      ref: ref,
      name: name,
      fallbackText: '战',
      iconPath: icons[0] || '',
      iconPaths: icons,
      level: 0,
      target: d.target,
      covered: d.covered,
      gap: d.gap,
      deficient: st.deficient,
      replacements: st.replacements,
      unfillable: st.unfillable,
      heroMissing: missIds.length,
      heroes: heroAvatars(raw.heroIds, missIds),
      cells: formationCells(raw.armys),
      formation: formationInfo(raw.formationV2),
      marches: marches,
      marching: d.marching,
      meta: metaText(st),
      ready: !!armyReady,
    };
  }

  function slotStatus(slot) {
    var raw = presetMarch.get(slot && slot.ref);
    if (!raw) return null;
    return { raw: raw, status: statusNow(raw) };
  }

  /** 配置页元信息（与坞内同一口径）。 */
  function metaOf(slot) {
    try {
      var info = slotStatus(slot);
      if (!info) return '未配置';
      return metaText(info.status);
    } catch (e) {
      return '';
    }
  }

  /** 配置页槽环（cur=可派/行军有效单位，goal=目标/出征数；tone 口径同兵种槽）。 */
  function ringOf(slot) {
    try {
      var info = slotStatus(slot);
      if (!info) return { cur: 0, goal: 0, tone: 'off' };
      var d = displayOf(info.status);
      var goal = d.target;
      var cur = d.covered;
      var tone = goal <= 0 ? 'off' : cur >= goal ? 'ok' : cur * 2 >= goal ? 'warn' : 'bad';
      return { cur: cur, goal: goal, tone: tone };
    } catch (e) {
      return { cur: 0, goal: 0, tone: 'off' };
    }
  }

  /** 配置页添加器候选：全部战斗预设（未配置的编队也可添加，后续在游戏内配置）。 */
  function candidates() {
    var out = [];
    try {
      var list = listPresets();
      var assign = assignMarches(list, host.marchList());
      var available = army.availableMap();
      for (var i = 0; i < list.length; i++) {
        var raw = list[i];
        var st = buildStatus(raw, assign[Number(raw.index)] || null, available);
        var icons = presetMarch.heroIcons(raw.heroIds);
        out.push({
          kind: 'presetQueue',
          ref: raw.index,
          name: raw.name,
          level: 0,
          iconPath: icons[0] || '',
          meta: metaText(st),
        });
      }
    } catch (e) {}
    return out;
  }

  /** 定位到某条匹配行军在地图上的当前位置（先 flyTo 插值点，再 flyMarch 原生聚焦）。 */
  function focusMarch(marchId) {
    if (!ctxRef || !ctxRef.alive()) return;
    var list = host.marchList();
    var hit = null;
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(marchId) || String(list[i].marchId) === String(marchId)) {
        hit = list[i];
        break;
      }
    }
    if (!hit) {
      log.info('preset march focus skipped: march ledger missing. march=%s', marchId);
      if (view) view.toast('行军信息未同步，稍后重试');
      if (host.pullMarches) host.pullMarches();
      return;
    }
    var pos = marchPos(hit, mecha.serverNow());
    var r1 = nav.flyTo({ x: pos.x, y: pos.y, z: null, subMap: null, click: false });
    var r2 = nav.flyMarch({ marchId: hit.marchId, marchType: hit.marchType });
    if (r1.ok || r2.ok) {
      log.info(
        'preset march focus ok. march=%s;type=%s;xy=(%s,%s);st=%s;flyMarch=%s',
        hit.marchId,
        hit.marchType,
        pos.x,
        pos.y,
        hit.st,
        r2.ok,
      );
      return;
    }
    log.warn(
      'preset march focus failed. march=%s;type=%s;err=%s/%s',
      hit.marchId,
      hit.marchType,
      r1.err,
      r2.err,
    );
    if (view) view.toast('定位失败，请在世界地图内重试', true);
  }

  async function readCapSnap() {
    var cap = getRepairCapability();
    var capSnap = null;
    if (cap && cap.ready()) {
      try {
        capSnap = await cap.read();
      } catch (e) {
        log.warn('preset plan repair capability read failed: %s', e && e.message);
        capSnap = null;
      }
    }
    return { cap: cap, capSnap: capSnap };
  }

  function planForArmy(slot, slots, def, capSnap) {
    var st = army.states(def.armyId);
    var tempSlot = {
      id: String(slot.id) + ':' + def.armyId,
      kind: 'troop',
      ref: def.armyId,
      target: Math.max(0, Number(st.combat) || 0) + Math.max(0, Number(def.gap) || 0),
      enabled: true,
    };
    var snap = gatherPlanSnapshot(
      tempSlot,
      slots,
      capSnap,
      { order: unitRoutes, off: unitRoutesOff },
      mecha.serverNow(),
    );
    var plan = buildPlan(tempSlot, snap);
    plan.kind = 'presetItem';
    plan.name = def.name;
    return plan;
  }

  function composePlan(slot, slots, raw, status, capSnap) {
    var items = [];
    var gapTotal = 0;
    var needTotal = 0;
    var coveredHelp = 0;
    var stillGapTotal = 0;
    for (var i = 0; i < status.deficient.length; i++) {
      var def = status.deficient[i];
      var itemPlan = planForArmy(slot, slots, def, capSnap);
      var c = itemPlan.counters || {};
      var s = itemPlan.summary || {};
      var gap = Math.max(0, Number(c.gap) || 0);
      gapTotal += gap;
      needTotal += Math.max(0, Number(c.need) || 0);
      coveredHelp += Math.max(0, Number(s.covered) || 0);
      stillGapTotal += Math.max(0, Number(s.stillGap) || 0);
      items.push({
        armyId: def.armyId,
        name: def.name,
        level: Math.max(0, Number(def.level) || 0),
        iconPath: def.iconPath,
        gap: gap,
        need: def.need,
        have: def.have,
        plan: itemPlan,
      });
    }
    var notes = [
      '机甲损坏/不可战按快捷战斗规则补位，不在此修复',
      '缺口按可派数统计（在营未出征）；匹配到行军中则回加该队列有效兵员',
    ];
    if (status.unfillable > 0) notes.push('有机甲格缺少可补位兵源：' + status.unfillable + ' 兵');
    return {
      kind: 'presetQueue',
      slotId: slot.id,
      ref: status.presetIndex,
      presetIndex: status.presetIndex,
      name: status.name,
      marching: !!status.marching,
      march: status.march || null,
      heroMissing: Math.max(0, Number(status.heroMissing) || 0),
      heroes: status.heroes || [],
      target: status.target,
      counters: {
        combat: status.covered,
        gap: gapTotal,
        need: needTotal,
        producing: 0,
      },
      summary: { covered: coveredHelp, stillGap: stillGapTotal },
      routes: items.length && items[0].plan.routes ? items[0].plan.routes : [],
      items: items,
      notes: notes,
    };
  }

  /** 读取即时预设补员计划（重装配可派数/行军/修复能力快照；英雄闸一并即时复算）。 */
  async function readFreshPlan(slot, slots) {
    var raw = presetMarch.get(slot.ref);
    if (!raw) return null;
    var capInfo = await readCapSnap();
    if (!ctxRef || !ctxRef.alive()) return null;
    var now = statusWith(raw);
    var st = now.st;
    var d = displayOf(st);
    var missIds = heroMissingOf(raw.index, now.march);
    var statusView = {
      presetIndex: raw.index,
      name: raw.name,
      marching: d.marching,
      march: now.march ? { st: now.march.st, tx: now.march.tx, ty: now.march.ty } : null,
      target: d.target,
      covered: d.covered,
      gap: d.gap,
      deficient: st.deficient,
      unfillable: st.unfillable,
      heroMissing: missIds.length,
      heroes: heroAvatars(raw.heroIds, missIds),
    };
    var plan = composePlan(slot, slots, raw, statusView, capInfo.capSnap);
    return {
      cap: capInfo.cap,
      capSnap: capInfo.capSnap,
      raw: raw,
      plan: plan,
      heroMissing: missIds.length,
    };
  }

  async function openPlan(t, slots) {
    if (planReading) return;
    planReading = true;
    var fresh;
    try {
      if (!presetMarch.ready()) {
        if (view) view.toast('战斗预设数据未就绪，稍后再试');
        return;
      }
      var slot = null;
      for (var i = 0; i < slots.length; i++) {
        var s = slots[i];
        if (s.enabled && s.kind === 'presetQueue' && Number(s.ref) === Number(t.presetIndex)) {
          slot = s;
          break;
        }
      }
      if (!slot) return;
      if (!ctxRef || !ctxRef.alive()) return;
      fresh = await readFreshPlan(slot, slots);
      if (!fresh) {
        if (view) view.toast('战斗预设未配置或未就绪');
        return;
      }
      if (!(fresh.plan.counters.gap > 0) && !(fresh.heroMissing > 0)) {
        if (view) view.toast(fresh.plan.name + '：兵员已齐');
        return;
      }
      slot = null;
      for (var k = 0; k < slots.length; k++) {
        var s2 = slots[k];
        if (s2.enabled && s2.kind === 'presetQueue' && Number(s2.ref) === Number(t.presetIndex)) {
          slot = s2;
          break;
        }
      }
      if (!slot) return;
      var plan = fresh.plan;
      var active = !!(planExec && String(planExec.slotId) === String(slot.id));
      var reconciling = !!(active && planExec.report);
      if (view) {
        view.showPlan(plan, {
          canExec: !active && planHasExec(plan),
          pending: active && !reconciling,
          progress: active && !reconciling ? planExec.progress : null,
          report: reconciling ? planExec.report : null,
        });
      }
      log.info(
        'preset plan. preset=%s;gap=%s;need=%s;items=%s;exec=%s;cap=%s',
        plan.ref,
        plan.counters.gap,
        plan.counters.need,
        plan.items.length,
        planHasExec(plan),
        !!fresh.capSnap,
      );
    } finally {
      planReading = false;
    }
  }

  function makeAbort() {
    var a = {
      aborted: false,
      waiters: [],
      trigger: function () {
        if (a.aborted) return;
        a.aborted = true;
        var ws = a.waiters.splice(0, a.waiters.length);
        for (var i = 0; i < ws.length; i++) ws[i]();
      },
    };
    return a;
  }

  function waitMs(ms) {
    return new Promise(function (resolve) {
      var ctx = ctxRef;
      if (!ctx || !ctx.alive() || typeof ctx.setTimeout !== 'function') return resolve();
      var a = planExec && planExec.abort;
      if (a && a.aborted) return resolve();
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        if (a) {
          var k = a.waiters.indexOf(finish);
          if (k >= 0) a.waiters.splice(k, 1);
        }
        resolve();
      }
      var id = ctx.setTimeout(finish, ms);
      if (a) a.waiters.push(finish);
      if (!(id > 0)) finish();
    });
  }

  async function waitChainLanding(ex) {
    var srcs = (ex && ex.chainSrcs) || [];
    if (!srcs.length) return;
    var deadline = Date.now() + CHAIN_WAIT_MS;
    while (Date.now() < deadline) {
      if (planExec && planExec.abort && planExec.abort.aborted) return;
      var pending = false;
      for (var i = 0; i < srcs.length; i++) {
        var s = srcs[i];
        var mergedN = Number(s && s.merged) || 0;
        var before = Number(s && s.beforeCombat);
        if (!(mergedN > 0) || !(before >= 0)) continue;
        var now = Math.max(0, Number(army.states(s.armyId).combat) || 0);
        if (now > before - 2 * mergedN) {
          pending = true;
          break;
        }
      }
      if (!pending) return;
      if (!ctxRef || !ctxRef.alive()) return;
      await waitMs(CHAIN_POLL_MS);
    }
    log.info('preset plan chain landing wait timeout. srcs=%d', srcs.length);
  }

  async function runPlanExec(plan, slots) {
    if (planExec) {
      if (view) view.toast('已有补员任务在执行，可先中断');
      return;
    }
    if (!plan) return;
    var slot = null;
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (s.enabled && s.kind === 'presetQueue' && String(s.id) === String(plan.slotId)) {
        slot = s;
        break;
      }
    }
    if (!slot || !ctxRef || !ctxRef.alive()) return;
    var fresh = await readFreshPlan(slot, slots);
    if (!fresh) return;
    var planNow = fresh.plan;
    if (!planHasExec(planNow)) {
      if (view) {
        view.setPlanExec(false);
        view.toast('当前计划没有可执行渠道');
      }
      return;
    }
    var baselineByArmy = [];
    for (var bi = 0; bi < planNow.items.length; bi++) {
      var st0 = army.states(planNow.items[bi].armyId);
      baselineByArmy.push({
        armyId: planNow.items[bi].armyId,
        combat: st0.combat,
        hurt: st0.hurt,
        hospital: st0.hospital,
      });
    }
    var abort = makeAbort();
    var need0 = Math.max(0, Number(planNow.counters && planNow.counters.need) || 0);
    planExec = {
      kind: 'presetQueue',
      slotId: slot.id,
      ref: Number(planNow.ref) || 0,
      target: Number(planNow.target) || 0,
      state: 'pending',
      baselineByArmy: baselineByArmy,
      since: Date.now(),
      until: Date.now() + EXEC_RECONCILE_MS,
      abort: abort,
      need0: need0,
      progress: { need: need0, done: 0, round: 0, stage: '准备执行', item: null, channels: [] },
    };
    if (view) view.setPlanExec(true, planExec.progress);
    var relayRound = 0;
    var curStage = '准备执行';
    var anyAction = false;
    var firstFail = '';
    var stopReason = '';
    var mergeUsed = Object.create(null);
    var agg = {
      healed: 0,
      repaired: 0,
      trained: 0,
      placed: 0,
      merged: 0,
      mergePlanned: 0,
      chainSteps: 0,
      short: false,
      cost: emptySpendTotal(),
      report: [],
      channels: [],
    };
    var allLanes = agg.channels;

    function pushProgress(stage, live) {
      if (!planExec) return;
      if (stage) curStage = stage;
      var done = Math.min(
        need0,
        Math.max(0, agg.repaired + agg.trained + agg.placed + agg.merged + (Number(live) || 0)),
      );
      planExec.progress.stage = curStage;
      planExec.progress.done = Math.max(Number(planExec.progress.done) || 0, done);
      planExec.progress.round = relayRound;
      planExec.progress.channels = allLanes;
      if (view) view.setPlanExec(true, planExec.progress);
    }

    function addExLines(prefix, armyId, lines) {
      var arr = lines || [];
      for (var li = 0; li < arr.length; li++) {
        var part = arr[li];
        if (!part) continue;
        var copy = Object.assign({}, part);
        copy.key = String(part.key || 'other') + '#' + armyId;
        copy.label = prefix + ' · ' + (part.label || part.key || '');
        addReportLine(agg.report, copy);
      }
    }

    /** 当前预设星账本里该兵种的缺口定义（缺口清零即视为本兵种完成） */
    function defOfArmy(armyId) {
      try {
        var raw = presetMarch.get(slot.ref);
        if (!raw) return null;
        var st = statusNow(raw);
        for (var di = 0; di < st.deficient.length; di++) {
          if (st.deficient[di].armyId === armyId) return st.deficient[di];
        }
      } catch (e) {
        log.debug('preset plan status read failed: %s', e && e.message);
      }
      return null;
    }

    async function readArmyFresh(def) {
      var capInfo = await readCapSnap();
      if (!ctxRef || !ctxRef.alive()) return null;
      return { plan: planForArmy(slot, slots, def, capInfo.capSnap), cap: capInfo.cap };
    }

    /**
     * 当前维修路由的单通道执行：只携带本路由计划额度，按配置顺序独立调用维修能力；
     * 某条维修渠道被拒/未确认不连坐后续维修渠道。
     * @param {{plan:object,cap:object|null}} fp 本兵种即时计划
     * @param {string} prefix 报告前缀（兵种名）
     * @param {number} armyId 兵种
     * @param {string} route 当前维修路由 key
     * @returns {Promise<{state:string,take:number,reason:string,actions:object|null,cost:object|null}>}
     */
    async function runRepairStep(fp, prefix, armyId, route) {
      var rows =
        fp && fp.plan && Array.isArray(fp.plan.channels)
          ? rowsOfRoute(fp.plan.channels, route)
          : [];
      var hasUse = false;
      for (var i = 0; i < rows.length; i++) {
        if (rows[i] && rows[i].status === 'use' && CAP_REPAIR_KEYS[rows[i].key]) {
          hasUse = true;
          break;
        }
      }
      if (!hasUse) {
        var noUseWhy = firstChannelReason(rows, CAP_REPAIR_KEYS) || '无待修队列';
        log.info(
          'preset plan repair skipped. preset=%s;army=%s;route=%s;reason=%s;rows=%s',
          slot.ref,
          armyId,
          route,
          noUseWhy,
          repairBrief(rows),
        );
        return {
          state: 'skip',
          take: 0,
          reason: noUseWhy,
          actions: null,
          cost: null,
        };
      }
      var cap = fp.cap;
      if (!cap || !cap.ready() || typeof cap.execute !== 'function') {
        log.info(
          'preset plan repair not ready. preset=%s;army=%s;route=%s;rows=%s',
          slot.ref,
          armyId,
          route,
          repairBrief(rows),
        );
        return {
          state: 'skip',
          take: 0,
          reason: '维修能力未就绪',
          actions: null,
          cost: null,
        };
      }
      var rp = prepRepair(rows);
      var res = null;
      try {
        res = await cap.execute({
          armyId: armyId,
          speed: rp.speed,
          speedMax: rp.speedMax,
          healMax: rp.healMax,
        });
      } catch (e) {
        log.warn('preset plan repair exec failed: %s', e && e.message);
      }
      if (!res || !res.ok) {
        var why = (res && res.reason) || '未知原因';
        log.info(
          'preset plan repair not confirmed. preset=%s;army=%s;route=%s;reason=%s',
          slot.ref,
          armyId,
          route,
          why,
        );
        return {
          state: 'skip',
          take: 0,
          reason: '维修执行未确认：' + why,
          actions: null,
          cost: null,
        };
      }
      var rep = res.report || null;
      var repaired = rep
        ? Math.max(0, Number(rep.repaired != null ? rep.repaired : rep.heal) || 0)
        : 0;
      var cost = null;
      if (rep) {
        agg.cost.goldEst += Number(rep.gold) || 0;
        var ids = Object.keys(rep.items || {});
        for (var ii = 0; ii < ids.length; ii++) {
          agg.cost.items[ids[ii]] =
            (Number(agg.cost.items[ids[ii]]) || 0) + (Number(rep.items[ids[ii]]) || 0);
          var nm = (rep.itemNames || {})[ids[ii]];
          if (nm && !agg.cost.itemNames[ids[ii]]) agg.cost.itemNames[ids[ii]] = nm;
        }
        var rids = Object.keys(rep.res || {});
        for (var ri = 0; ri < rids.length; ri++) {
          agg.cost.res[rids[ri]] =
            (Number(agg.cost.res[rids[ri]]) || 0) + (Number(rep.res[rids[ri]]) || 0);
        }
        if (repaired > 0 || ids.length || rids.length || Number(rep.gold) > 0) {
          cost = {
            res: rep.res || {},
            items: rep.items || {},
            itemNames: rep.itemNames || {},
            gold: 0,
            goldEst: Number(rep.gold) || 0,
          };
        }
      }
      agg.repaired += repaired;
      addReportLine(agg.report, {
        key: 'repair#' + armyId,
        label: prefix + ' · 维修修复',
        repaired: repaired,
        cost: cost,
      });
      if (!repaired && !cost) agg.report.pop();
      return {
        state: repaired > 0 ? 'done' : 'skip',
        take: repaired,
        reason: repaired > 0 ? '' : '未观测到修复回执',
        actions: {
          healed: 0,
          repaired: repaired,
          placed: 0,
          trained: 0,
          merged: 0,
          chainSteps: 0,
          mergePlanned: 0,
        },
        cost: cost,
      };
    }

    // 逐兵种、逐通道推进：每个通道前重装本兵种即时计划，跑到业务边界再换下一个；
    // 某通道被业务拒绝只收短该通道；用户中断/上下文失效才结束整次执行。
    for (var ii = 0; ii < planNow.items.length; ii++) {
      if (abort.aborted) break;
      if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
      var itemSeed = planNow.items[ii];
      var defSeed = defOfArmy(itemSeed.armyId);
      if (!defSeed || !(defSeed.gap > 0)) continue;
      var firstFresh = await readArmyFresh(defSeed);
      if (!ctxRef || !ctxRef.alive()) return;
      if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
      if (!firstFresh) continue;
      var routes = Array.isArray(firstFresh.plan.routes) ? firstFresh.plan.routes : [];
      if (!routes.length) continue;
      var prefix = defSeed.name || String(itemSeed.armyId);
      var itemLanes = [];
      for (var lr0 = 0; lr0 < routes.length; lr0++) {
        itemLanes.push({
          armyId: itemSeed.armyId,
          name: prefix,
          key: routes[lr0].key,
          label: routes[lr0].label,
          state: 'wait',
          take: 0,
          reason: '',
          actions: null,
          cost: null,
        });
      }
      for (var le = 0; le < itemLanes.length; le++) allLanes.push(itemLanes[le]);
      planExec.progress.item = { armyId: itemSeed.armyId, name: prefix };
      curStage = prefix + ' · 准备执行';
      pushProgress(null);
      for (var li = 0; li < routes.length; li++) {
        if (abort.aborted) break;
        if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
        var rt = routes[li];
        var lane = itemLanes[li];
        var defNow = defOfArmy(itemSeed.armyId);
        if (!defNow || !(defNow.gap > 0)) break;
        var fp = li === 0 ? firstFresh : await readArmyFresh(defNow);
        if (!ctxRef || !ctxRef.alive()) return;
        if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
        if (!fp) break;
        lane.state = 'run';
        curStage = prefix + ' · ' + rt.label + ' · 执行中';
        pushProgress(null);
        if (CAP_REPAIR_KEYS[rt.group]) {
          relayRound++;
          var rr = await runRepairStep(fp, prefix, itemSeed.armyId, rt.route);
          if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
          lane.state = rr.state;
          lane.take = rr.take;
          lane.reason = rr.reason || '';
          lane.actions = rr.actions || null;
          lane.cost = rr.cost || null;
          if (rr.take > 0) anyAction = true;
          else if (!firstFail) firstFail = rr.reason || '';
          pushProgress(prefix + ' · ' + rt.label + (rr.take > 0 ? ' · 完成' : ' · 跳过'));
          if (abort.aborted) break;
          continue;
        }
        var laneActions = emptyActions();
        var laneCost = emptySpendTotal();
        var lr = await runLane({
          aborted: function () {
            return abort.aborted;
          },
          gapDone: function (p) {
            return !planHasGap(p);
          },
          readPlan: async function () {
            var dn = defOfArmy(itemSeed.armyId);
            if (!dn || !(dn.gap > 0)) return null;
            var f = await readArmyFresh(dn);
            if (!planExec || String(planExec.slotId) !== String(slot.id)) return null;
            return f ? f.plan : null;
          },
          rowsOf: function (p) {
            return rowsOfRoute(p.channels, rt.route);
          },
          exec: async function (execRows) {
            relayRound++;
            return executePlan(
              ctxRef.net,
              { channels: execRows },
              {
                campApi: camp,
                armyApi: army,
                now: mecha.serverNow(),
                log: log,
                wait: waitMs,
                mergeUsed: mergeUsed,
                abort: abort,
                onPhase: function (key) {
                  pushProgress(prefix + ' · ' + rt.label + ' · ' + (PHASE_TEXT[key] || '执行中'));
                },
                onProgress: function (live) {
                  pushProgress(
                    null,
                    (Number(live && live.healed) || 0) +
                      (Number(live && live.trained) || 0) +
                      (Number(live && live.placed) || 0) +
                      (Number(live && live.merged) || 0),
                  );
                },
              },
            );
          },
          progressed: roundProgressed,
          onPass: function (ex) {
            agg.healed += Number(ex.healed) || 0;
            agg.trained += Number(ex.trained) || 0;
            agg.placed += Number(ex.placed) || 0;
            agg.merged += Number(ex.merged) || 0;
            agg.mergePlanned += Number(ex.mergePlanned) || 0;
            agg.chainSteps += Number(ex.chainSteps) || 0;
            if (ex.short) agg.short = true;
            addSpendTotal(agg.cost, ex.cost);
            addSpendTotal(laneCost, ex.cost);
            addPassActions(laneActions, ex);
            addExLines(prefix, itemSeed.armyId, ex.report);
          },
          afterPass: async function (ex) {
            if (Number(ex.chainSteps) > 0) {
              pushProgress(prefix + ' · 等待合兵落地');
              await waitChainLanding(ex);
            }
            pushProgress(prefix + ' · 刷新计划');
          },
        });
        if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
        lane.state = lr.state;
        lane.take = lr.take;
        lane.reason = lr.reason || '';
        if (lr.take > 0) {
          lane.actions = laneActions;
          lane.cost = laneCost;
          anyAction = true;
        } else if (!firstFail) {
          firstFail = lr.reason || '';
        }
        pushProgress(prefix + ' · ' + rt.label + (lr.state === 'done' ? ' · 完成' : ' · 跳过'));
      }
      // 本兵种未轮到的通道如实标注（缺口已覆盖/被中断），不伪造贡献
      for (var wi = 0; wi < itemLanes.length; wi++) {
        if (itemLanes[wi].state !== 'wait') continue;
        itemLanes[wi].state = abort.aborted ? 'aborted' : 'unreached';
        itemLanes[wi].reason = abort.aborted ? '执行已中断' : '缺口已覆盖';
      }
    }

    if (abort.aborted) {
      var abortedReport = reportOf(agg, '用户中断', true);
      planExec = null;
      if (view) {
        view.showPlanReport(abortedReport, plan.ref, 'presetQueue');
        view.setPlanExec(false);
      }
      log.info(
        'preset plan exec aborted. preset=%s;pass=%d;repaired=%s;trained=%s;placed=%s;merged=%s/%s;cost=%s',
        slot.ref,
        relayRound,
        agg.repaired,
        agg.trained,
        agg.placed,
        agg.merged,
        agg.mergePlanned,
        fmtCost(agg.cost),
      );
      return;
    }
    if (!anyAction) {
      planExec = null;
      if (view) {
        view.setPlanExec(false);
        view.toast(firstFail || '当前无可执行的补员动作');
      }
      log.info('preset plan exec no-op. preset=%s;reason=%s', slot.ref, firstFail || 'none');
      return;
    }
    planExec.state = 'reconciling';
    planExec.until = Date.now() + EXEC_RECONCILE_MS;
    planExec.report = reportOf(agg, stopReason || 'done', false);
    if (view) {
      view.showPlanReport(planExec.report, plan.ref, 'presetQueue');
      view.setPlanExec(false);
    }
    log.info(
      'preset plan exec submitted. preset=%s;gap=%s;pass=%d;healed=%s;repaired=%s;placed=%s;trained=%s;merged=%s/%s;short=%s;cost=%s;stop=%s',
      slot.ref,
      planNow.counters.gap,
      relayRound,
      agg.healed,
      agg.repaired,
      agg.placed,
      agg.trained,
      agg.merged,
      agg.mergePlanned,
      !!agg.short,
      fmtCost(agg.cost),
      stopReason || 'done',
    );
  }

  function checkPlanExec() {
    if (!planExec || planExec.kind !== 'presetQueue' || planExec.state !== 'reconciling') return;
    var rows = planExec.baselineByArmy || [];
    var changed = false;
    var landed = 0;
    for (var i = 0; i < rows.length; i++) {
      var b = rows[i];
      var st = army.states(b.armyId);
      if (repairLanded(b, st)) changed = true;
      landed += Math.max(0, (Number(st.combat) || 0) - (Number(b && b.combat) || 0));
    }
    if (!changed && Date.now() < planExec.until) return;
    var ref = planExec.ref;
    planExec = null;
    if (view) view.settlePlanReport(changed, ref, landed, 'presetQueue');
    log.info('preset plan exec settled. preset=%s;changed=%s;landed=%s', ref, changed, landed);
  }

  function stopExec() {
    if (!planExec || planExec.state !== 'pending') return;
    if (planExec.abort) planExec.abort.trigger();
  }

  function reset() {
    view = null;
    ctxRef = null;
    planReading = false;
    planExec = null;
  }

  return {
    setCtx: setCtx,
    setView: setView,
    setRoutes: setRoutes,
    beginRefresh: beginRefresh,
    heroSigEnv: heroSigEnv,
    heroSigOf: heroSigOf,
    projectSlot: projectSlot,
    metaOf: metaOf,
    ringOf: ringOf,
    candidates: candidates,
    focusMarch: focusMarch,
    openPlan: openPlan,
    runExec: runPlanExec,
    stopExec: stopExec,
    checkExec: checkPlanExec,
    reset: reset,
  };
}
