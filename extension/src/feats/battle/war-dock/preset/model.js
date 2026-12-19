/**
 * 预设槽纯逻辑（无游戏/浏览器依赖，供控制器与单测共用）：
 * 行军匹配（英雄门槛 + 兵种构成/军阵指纹 + 一对一分配；无英雄预设不参与匹配）、
 * 目标与可派缺口（可派数 + 本预设匹配行军有效单位回加）、
 * 匹配行军时战损口径（有效战斗单位 / 出征数）、缺失机甲格补位、行军位置插值。
 * 指纹：兵种构成（多重集数量，含 extraArmy）+ formationV2 军阵（两侧都有时强信号），
 * 阵位序 LCS 仅作同分辅助。
 */
import { presetLabel } from '../../../../core/preset-label.js';

/** 单条行军兵员的有效战斗单位（游戏口径 HealthyArmyNum：PowerLack 时 armNum-1）。 */
function healthyNum(a) {
  if (a && a.healthy != null) return Math.max(0, Number(a.healthy) || 0);
  var n = Math.max(0, Number(a && a.armyNum) || 0);
  var lack = a && (a.powerLack || a.PowerLack);
  return lack ? Math.max(0, n - 1) : n;
}

/** 预设阵位序（按 Pos 升序；extraArmy 补兵位排末尾），仅含有兵格。 */
function presetSeq(preset) {
  var armys = Array.isArray(preset && preset.armys) ? preset.armys : [];
  var out = [];
  for (var i = 0; i < armys.length; i++) {
    var c = armys[i];
    if (!c || !(Number(c.armyId) > 0) || !(Number(c.num) > 0)) continue;
    out.push({
      armyId: Number(c.armyId) | 0,
      num: Math.max(0, Number(c.num) | 0),
      pos: Number(c.pos) || 0,
    });
  }
  out.sort(function (a, b) {
    return a.pos - b.pos || a.armyId - b.armyId;
  });
  var extra = preset && preset.extraArmy;
  if (extra && extra.armyId > 0 && extra.armyNum > 0) {
    out.push({
      armyId: Number(extra.armyId) | 0,
      num: Math.max(0, Number(extra.armyNum) | 0),
      pos: 999,
    });
  }
  return out;
}

/** 行军阵位序（armyInfoList 顺序即出征阵位列；数量取有效战斗单位）。 */
function marchSeq(march) {
  var arr = (march && march.armies) || [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var a = arr[i];
    var armyId = Number(a && a.armyId) | 0;
    if (!(armyId > 0)) continue;
    out.push({ armyId: armyId, num: healthyNum(a) });
  }
  return out;
}

function countsOf(seq) {
  var out = Object.create(null);
  for (var i = 0; i < seq.length; i++) {
    var id = seq[i].armyId;
    var n = seq[i].num != null ? seq[i].num : 1;
    out[id] = (out[id] || 0) + n;
  }
  return out;
}

/** 阵位序最长公共子序列长度（按 armyId 相等）。 */
function lcsByArmyId(a, b) {
  var n = a.length;
  var m = b.length;
  if (!n || !m) return 0;
  var prev = new Array(m + 1).fill(0);
  for (var i = 1; i <= n; i++) {
    var cur = new Array(m + 1).fill(0);
    for (var j = 1; j <= m; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[m];
}

/**
 * 行军与预设的指纹分（英雄门槛不过 / 无共同兵种时返回 null）。
 * 构成 = 多重集数量重叠（含 extraArmy；exact 为连数量都一致的精确同构）；
 * 军阵 = formationV2，两侧都有时作为强信号（相等 true / 不等 false / 一侧缺失 null 不罚分）；
 * 阵位序 LCS 仅作同分辅助。
 * @returns {object|null}
 */
export function scoreMarch(preset, march) {
  if (!matchMarch(preset, march)) return null;
  var ps = presetSeq(preset);
  var ms = marchSeq(march);
  if (!ps.length || !ms.length) return null;
  var pc = countsOf(ps);
  var mc = countsOf(ms);
  var pTotal = 0;
  var mTotal = 0;
  var inter = 0;
  var exact = true;
  var keys = Object.create(null);
  Object.keys(pc).forEach(function (k) {
    keys[k] = 1;
  });
  Object.keys(mc).forEach(function (k) {
    keys[k] = 1;
  });
  Object.keys(keys).forEach(function (k) {
    var p = pc[k] || 0;
    var m = mc[k] || 0;
    pTotal += p;
    mTotal += m;
    inter += Math.min(p, m);
    if (p !== m) exact = false;
  });
  if (!(inter > 0) || !(pTotal > 0) || !(mTotal > 0)) return null;
  var coverage = inter / pTotal;
  var precision = inter / mTotal;
  var f1 = (2 * coverage * precision) / (coverage + precision);
  var seqA = ps.map(function (x) {
    return x.armyId;
  });
  var seqB = ms.map(function (x) {
    return x.armyId;
  });
  var pv = Number(preset && preset.formationV2) || 0;
  var fv = Number(march && march.formationV2) || 0;
  return {
    ref: Number(preset && preset.index) || 0,
    marchId: march && march.id != null ? String(march.id) : '',
    exact: exact,
    f1: f1,
    inter: inter,
    pTotal: pTotal,
    mTotal: mTotal,
    layout: lcsByArmyId(seqA, seqB) / Math.max(seqA.length, seqB.length),
    filled: seqA.length,
    slotCount: seqB.length,
    formationMatch: pv > 0 && fv > 0 ? pv === fv : null,
  };
}

/** 指纹排序：精确同构 → 军阵（formationV2）→ 构成 F1 → 阵位序 → 格数差 → 序号（确定性兜底）。 */
function cmpScore(a, b) {
  if (a.exact !== b.exact) return a.exact ? -1 : 1;
  var fa = a.formationMatch === null ? 1 : a.formationMatch ? 0 : 2;
  var fb = b.formationMatch === null ? 1 : b.formationMatch ? 0 : 2;
  if (fa !== fb) return fa - fb;
  if (a.f1 !== b.f1) return b.f1 - a.f1;
  if (a.layout !== b.layout) return b.layout - a.layout;
  var da = Math.abs(a.filled - a.slotCount);
  var db = Math.abs(b.filled - b.slotCount);
  if (da !== db) return da - db;
  if (a.ref !== b.ref) return a.ref - b.ref;
  return a.marchId < b.marchId ? -1 : a.marchId > b.marchId ? 1 : 0;
}

/**
 * 预设 ↔ 行军一对一分配：所有候选按指纹排序后贪心认领，一条行军至多归属一个预设。
 * @param {object[]} presets ACL 归一预设（含 index/heroIds/armys/extraArmy/formationV2）
 * @param {object[]} marches 行军账本
 * @returns {Object<number, object>} 预设序号 → 行军
 */
export function assignMarches(presets, marches) {
  var ps = Array.isArray(presets) ? presets : [];
  var ms = Array.isArray(marches) ? marches : [];
  var pairs = [];
  for (var i = 0; i < ps.length; i++) {
    var p = ps[i];
    if (!p || !(p.index > 0) || !Array.isArray(p.heroIds) || !p.heroIds.length) continue;
    for (var j = 0; j < ms.length; j++) {
      var sc = scoreMarch(p, ms[j]);
      if (sc) pairs.push({ score: sc, march: ms[j] });
    }
  }
  pairs.sort(function (a, b) {
    return cmpScore(a.score, b.score);
  });
  var out = Object.create(null);
  var usedPreset = Object.create(null);
  var usedMarch = Object.create(null);
  for (var k = 0; k < pairs.length; k++) {
    var ref = pairs[k].score.ref;
    var mid = pairs[k].score.marchId;
    if (usedPreset[ref] || usedMarch[mid]) continue;
    usedPreset[ref] = 1;
    usedMarch[mid] = 1;
    out[ref] = pairs[k].march;
  }
  return out;
}

/**
 * 预设目标需求按 armyId 汇总（Armys + extraArmy；机甲格单独处理）。
 * env.march 为本预设分配到的匹配行军：其随队机甲视作已出征（不再补位），
 * 有效战斗单位（PowerLack 扣 1）计入覆盖并单独汇总 marchCovered/marchGap（战损口径）。
 * @param {object} preset ACL 归一预设
 * @param {object} env {specOf, mechaCanFight, candidates, available, ownMarch, march}
 * @returns {object}
 */
export function computePresetStatus(preset, env) {
  var specOf = (env && env.specOf) || (() => null);
  var mechaCanFight = (env && env.mechaCanFight) || (() => false);
  var available = (env && env.available) || Object.create(null);
  var march = (env && env.march) || null;
  var marchHealthy = Object.create(null);
  if (march) {
    var ma = Array.isArray(march.armies) ? march.armies : [];
    for (var mi = 0; mi < ma.length; mi++) {
      var mArmyId = Number(ma[mi] && ma[mi].armyId) || 0;
      var mHealthy = healthyNum(ma[mi]);
      if (mArmyId > 0 && mHealthy > 0) {
        marchHealthy[mArmyId] = (marchHealthy[mArmyId] || 0) + mHealthy;
      }
    }
  }
  var ownMarch = (env && env.ownMarch) || (march ? marchHealthy : null);
  var marchCovered = 0;
  var mechaMarch = 0;
  var candidates = Array.isArray(env && env.candidates) ? env.candidates : [];
  var tempAvail = Object.create(null);
  Object.keys(available).forEach(function (id) {
    tempAvail[id] = Number(available[id]) || 0;
  });
  var needByArmy = Object.create(null);
  var target = 0;
  var healthyMecha = 0;
  var unfillable = 0;
  var replacements = [];
  function addNeed(armyId, num) {
    if (!(armyId > 0) || !(num > 0)) return;
    needByArmy[armyId] = (needByArmy[armyId] || 0) + num;
  }
  var armys = Array.isArray(preset && preset.armys) ? preset.armys : [];
  for (var i = 0; i < armys.length; i++) {
    var cell = armys[i];
    if (!cell || !(cell.num > 0)) continue;
    if (cell.isMecha || cell.mechaId > 0) {
      target += cell.num;
      // 随匹配行军出征的机甲：按有效单位计入覆盖，不触发常规兵补位
      var mechaArmyId = Number(cell.armyId) || 0;
      var inMarch = marchHealthy[mechaArmyId] || 0;
      if (inMarch > 0) {
        var marchTake = Math.min(cell.num, inMarch);
        marchHealthy[mechaArmyId] = inMarch - marchTake;
        marchCovered += marchTake;
        mechaMarch += marchTake;
        continue;
      }
      if (mechaCanFight(cell.mechaId)) {
        healthyMecha += cell.num;
        continue;
      }
      // 损坏/不可战/被其他行军拉走：该格缺失，按快捷战斗 autoFill 逻辑补对应兵源（替换量=原格 Num）
      var picked = null;
      for (var ci = 0; ci < candidates.length; ci++) {
        var cand = candidates[ci];
        if (!cand || !(cand.armyId > 0)) continue;
        if ((tempAvail[cand.armyId] || 0) > 0) {
          picked = cand;
          break;
        }
      }
      if (!picked) {
        var fallbackCand = candidates.length ? candidates[0] : null;
        if (fallbackCand && fallbackCand.armyId > 0) {
          picked = fallbackCand;
        }
      }
      if (picked) {
        tempAvail[picked.armyId] = Math.max(0, (tempAvail[picked.armyId] || 0) - cell.num);
        addNeed(picked.armyId, cell.num);
        replacements.push({
          pos: cell.pos,
          mechaId: cell.mechaId,
          armyId: picked.armyId,
          num: cell.num,
        });
      } else {
        unfillable += cell.num;
      }
      continue;
    }
    target += cell.num;
    addNeed(cell.armyId, cell.num);
  }
  var extra = preset && preset.extraArmy;
  if (extra && extra.armyId > 0 && extra.armyNum > 0) {
    target += extra.armyNum;
    addNeed(extra.armyId, extra.armyNum);
  }
  var covered = healthyMecha + mechaMarch;
  var deficient = [];
  Object.keys(needByArmy).forEach(function (key) {
    var armyId = Number(key) || 0;
    var need = needByArmy[key];
    var have = (Number(available[armyId]) || 0) + (ownMarch ? Number(ownMarch[armyId]) || 0 : 0);
    var got = Math.min(need, Math.max(0, have));
    covered += got;
    if (march) marchCovered += Math.min(need, marchHealthy[armyId] || 0);
    if (need > got) {
      var sp = specOf(armyId);
      deficient.push({
        armyId: armyId,
        name: sp ? sp.name : '兵种 ' + armyId,
        level: sp ? sp.level : 0,
        type: sp ? sp.type : 0,
        iconPath: sp ? sp.iconPath : '',
        need: need,
        have: have,
        gap: need - got,
      });
    }
  });
  deficient.sort(function (a, b) {
    return b.gap - a.gap || a.armyId - b.armyId;
  });
  var gap = Math.max(0, target - covered);
  return {
    target: target,
    covered: covered,
    gap: gap,
    healthyMecha: healthyMecha,
    unfillable: unfillable,
    deficient: deficient,
    replacements: replacements,
    marching: !!march,
    marchCovered: marchCovered,
    marchGap: march ? Math.max(0, target - marchCovered) : 0,
  };
}

/**
 * 英雄闸提示集：可派名单差集里剔除随「本编队匹配行军」出征的英雄（编队在途的正常缺员），
 * 返回仍需在坞内外提示的缺失英雄 id。
 * @param {number[]} missing heroStatus().missing
 * @param {object|null} march 本编队一对一匹配到的行军
 * @returns {number[]}
 */
export function heroWarnIds(missing, march) {
  var arr = Array.isArray(missing) ? missing : [];
  var onMarch = Object.create(null);
  var mh = (march && march.heroIds) || [];
  for (var i = 0; i < mh.length; i++) {
    var mid = Number(mh[i]) || 0;
    if (mid > 0) onMarch[mid] = 1;
  }
  var out = [];
  for (var j = 0; j < arr.length; j++) {
    var id = Number(arr[j]) || 0;
    if (id > 0 && !onMarch[id]) out.push(id);
  }
  return out;
}

/**
 * 行军是否满足预设的英雄门槛：行军中必须包含预设的全部英雄。
 * 仅作 scoreMarch/分配的入门条件（英雄重叠的预设都会进入打分，最终由 assignMarches 一对一归属）。
 * 无英雄预设不参与行军匹配（仅按可派数统计缺口）。
 * @param {object} preset ACL 归一预设
 * @param {object} march 行军账本记录
 * @returns {boolean}
 */
export function matchMarch(preset, march) {
  if (!preset || !march) return false;
  var heroIds = Array.isArray(preset.heroIds) ? preset.heroIds : [];
  if (!heroIds.length) return false;
  var set = Object.create(null);
  var mh = Array.isArray(march.heroIds) ? march.heroIds : [];
  for (var i = 0; i < mh.length; i++) {
    var hid = Number(mh[i]) || 0;
    if (hid > 0) set[hid] = 1;
  }
  for (var j = 0; j < heroIds.length; j++) {
    if (!set[Number(heroIds[j]) || 0]) return false;
  }
  return true;
}

/** 匹配到的行军列表 @returns {object[]} */
export function matchMarches(preset, marches) {
  var out = [];
  var arr = Array.isArray(marches) ? marches : [];
  for (var i = 0; i < arr.length; i++) {
    if (matchMarch(preset, arr[i])) out.push(arr[i]);
  }
  return out;
}

/** 本预设匹配行军的 armyInfoList 有效单位回加（其他队伍行军不回加；PowerLack 扣 1）。 */
export function ownMarchCounts(matched) {
  var out = Object.create(null);
  var arr = Array.isArray(matched) ? matched : [];
  for (var i = 0; i < arr.length; i++) {
    var armies = (arr[i] && arr[i].armies) || [];
    for (var j = 0; j < armies.length; j++) {
      var a = armies[j];
      if (!a) continue;
      var id = Number(a.armyId) || 0;
      var n = healthyNum(a);
      if (id > 0 && n > 0) out[id] = (out[id] || 0) + n;
    }
  }
  return out;
}

/** 行军当前位置（去程/返程按起止时间插值；其余取目标点），与机甲行军定位同口径。 */
export function marchPos(march, now) {
  var x = Number(march && march.tx) || 0;
  var y = Number(march && march.ty) || 0;
  if (!march) return { x: x, y: y };
  var p;
  if (march.st === 3 && march.retStart > 0 && march.retArrive > march.retStart) {
    p = Math.max(0, Math.min(1, (now - march.retStart) / (march.retArrive - march.retStart)));
    x = march.tx + (march.bx - march.tx) * p;
    y = march.ty + (march.by - march.ty) * p;
  } else if (march.st === 1 && march.startAt > 0 && march.arriveAt > march.startAt) {
    p = Math.max(0, Math.min(1, (now - march.startAt) / (march.arriveAt - march.startAt)));
    x = march.bx + (march.tx - march.bx) * p;
    y = march.by + (march.ty - march.by) * p;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

/** 槽位文案名（无英雄/头像无效回退「战斗N」）。 */
export function presetName(index) {
  return presetLabel(Number(index) || 0);
}
