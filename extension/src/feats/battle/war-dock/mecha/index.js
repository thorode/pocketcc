/**
 * 机甲坞内容：投影（状态/损坏环/出征血量）、行军账本、四手段维修与自动降级。
 *
 * 只通过 host.refresh() 请求上层重投影；不碰槽位与兵种。维修发包前先权威复核状态，
 * 原生不可用/被拒/超时的收口语义见根 index 文档。
 */
import { createLog } from '../../../../core/log.js';
import { mecha, army, nav } from '../../../../core/game-api.js';
import {
  CMD_MECHA_GET_ALL,
  CMD_USE_CITY_SKILL,
  CMD_CROSS_TREASURE_GRAIL_CURE_MECHA,
  CMD_ITEM_USE,
  CMD_GET_ALL_MY_MARCH_INFO,
} from '../constants.js';

const log = createLog('MECHA_DOCK');

export const AUTO_KIND_DEFAULT_ORDER = ['castle', 'item', 'grail', 'skill'];

export const AUTO_KIND_LABELS = {
  castle: '城防技能',
  item: '维修道具',
  grail: '圣杯修复',
  skill: '修理技能',
};

const AUTO_FAILOVER_MAX = 1;
const RING_TOTAL_FALLBACK_SEC = 600;
const SKILL_ACK_TIMEOUT_MS = 4000;
const ACK_REFRESH_DELAYS = [2000, 6000];

/**
 * 归一自动维修手段顺序：只收已知 kind、去重；缺失项按默认序补尾（老存档/脏数据自愈）。
 * @param {any} v 面板配置里的 autoOrder
 * @returns {string[]}
 */
export function normAutoOrder(v) {
  var seen = Object.create(null);
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (AUTO_KIND_DEFAULT_ORDER.indexOf(k) < 0 || seen[k]) continue;
    seen[k] = 1;
    out.push(k);
  }
  for (var j = 0; j < AUTO_KIND_DEFAULT_ORDER.length; j++) {
    var d = AUTO_KIND_DEFAULT_ORDER[j];
    if (!seen[d]) out.push(d);
  }
  return out;
}

/**
 * 归一「不参与自动」集合：只收已知 kind、去重。
 * @param {any} v 面板配置里的 autoOff
 * @returns {string[]}
 */
export function normAutoOff(v) {
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (AUTO_KIND_DEFAULT_ORDER.indexOf(k) >= 0 && out.indexOf(k) < 0) out.push(k);
  }
  return out;
}

/**
 * 状态 → 中文（toast/aria 用）。
 * @param {number} state MechaState 值
 * @returns {string}
 */
export function stateText(state) {
  if (state === 3) return '可战';
  if (state === 4) return '出征中';
  if (state === 5) return '损坏';
  if (state === 2) return '不可战';
  return '未开放';
}

/**
 * 是否已激活机甲：NoOpen(0)/None(1) 属于未激活占位，不进候选，也不参与默认槽生成。
 * @param {{state:number}|null} m 机甲投影
 * @returns {boolean}
 */
export function isActiveMecha(m) {
  return !!m && Number(m.state) >= 2;
}

/**
 * @param {{refresh:function}} host 上层刷新入口
 */
export function createMecha(host) {
  var view = null;
  var ctxRef = null;
  var repairers = null;
  var prevStates = Object.create(null);
  var cureTotals = Object.create(null);
  var sending = Object.create(null);
  var grailSpent = 0;
  var grailBase = -1;
  var marchFull = Object.create(null);
  var marchHp = Object.create(null);
  /** 全量行军账本（含无机甲队列），供战斗预设匹配/定位：id → 标量记录 */
  var marchLedger = Object.create(null);
  var autoOrder = AUTO_KIND_DEFAULT_ORDER.slice();
  var autoOff = Object.create(null);

  function setCtx(ctx) {
    ctxRef = ctx || null;
  }

  function setView(v) {
    view = v || null;
  }

  function hasAnyRepair(rep) {
    if (!rep) return false;
    if (rep.castle && rep.castle.active) return true;
    if (rep.grail && rep.grail.times > 0) return true;
    if (
      Array.isArray(rep.skills) &&
      rep.skills.some(function (s) {
        return s.times > 0;
      })
    ) {
      return true;
    }
    if (
      Array.isArray(rep.items) &&
      rep.items.some(function (it) {
        return it.amount > 0;
      })
    ) {
      return true;
    }
    return false;
  }

  function pullAll() {
    var ctx = ctxRef;
    var net = ctx && ctx.net;
    if (!net || !net.sendGuarded) return;
    net
      .sendGuarded(
        CMD_MECHA_GET_ALL,
        {},
        {
          gate: false,
          onError: function (err, cmd) {
            log.warn('mecha pull send failed. cmd=%d;err=%s', cmd, err && err.message);
          },
        },
      )
      .then(function (ret) {
        if (ret && ret.code !== 0) log.info('mecha pull rejected. code=%s', ret.code);
      });
  }

  function pullMarches() {
    var ctx = ctxRef;
    var net = ctx && ctx.net;
    if (!net || !net.sendGuarded) return;
    net
      .sendGuarded(
        CMD_GET_ALL_MY_MARCH_INFO,
        {},
        {
          gate: false,
          onError: function (err, cmd) {
            log.warn('march pull send failed. cmd=%d;err=%s', cmd, err && err.message);
          },
        },
      )
      .then(function (ret) {
        if (ret && ret.code !== 0) log.debug('march pull rejected. code=%s', ret.code);
      });
  }

  function endMarch(marchId) {
    delete marchLedger[marchId];
    var rec = marchFull[marchId];
    if (!rec) return;
    for (var mechaId in rec) {
      var hp = marchHp[mechaId];
      if (hp && hp.marchId === marchId) delete marchHp[mechaId];
    }
    delete marchFull[marchId];
  }

  function ingestMarch(entry) {
    var mi = entry && entry.marchInfo;
    if (!mi) return;
    var rawId = mi.marchId != null ? mi.marchId : mi.marcchId;
    var id = rawId != null ? String(rawId) : '';
    if (!id) return;
    var uid = mi.uid != null ? String(mi.uid) : '';
    var self = mecha.selfUid();
    if (uid && self && uid !== self) return;
    if ((mi.state != null ? Number(mi.state) | 0 : 0) === 4) {
      endMarch(id);
      return;
    }
    var list = Array.isArray(entry.armyInfoList) ? entry.armyInfoList : [];
    var tgt = mi.target || null;
    var beg = mi.begin || null;
    var marchType = Number(mi.marchType) | 0;
    var tx = tgt && tgt.tx != null ? Number(tgt.tx) | 0 : 0;
    var ty = tgt && tgt.ty != null ? Number(tgt.ty) | 0 : 0;
    var bx = beg && beg.bx != null ? Number(beg.bx) | 0 : 0;
    var by = beg && beg.by != null ? Number(beg.by) | 0 : 0;
    var st = Number(mi.state) | 0;
    var startAt = Number(mi.marchStartTime) | 0;
    var arriveAt = Number(mi.marchArrive) | 0;
    var retStart = Number(mi.returnStartTime) | 0;
    var retArrive =
      Number(mi.returnArriveTime != null ? mi.returnArriveTime : mi.returnArrriveTime) | 0;
    var heroInfoList = Array.isArray(entry.heroInfoList) ? entry.heroInfoList : [];
    var heroIds = [];
    for (var hi = 0; hi < heroInfoList.length; hi++) {
      var hero = heroInfoList[hi];
      var hid = hero ? Number(hero.id != null ? hero.id : hero.heroId) | 0 : 0;
      if (hid > 0) heroIds.push(hid);
    }
    // 军阵：新地图 marchInfo 携带 formationV2（NWorldMapMarchModel.formateMarchClientData 透传）
    var formationV2 = Number(mi.formationV2) | 0;
    var armies = [];
    for (var ai = 0; ai < list.length; ai++) {
      var aa = list[ai];
      if (!aa) continue;
      var aid = Number(aa.armyId) | 0;
      var anum = Number(aa.armyNum) | 0;
      var lack = aa.powerLack || aa.PowerLack ? 1 : 0;
      if (aid > 0 && anum > 0) {
        armies.push({
          armyId: aid,
          armyNum: anum,
          powerLack: lack,
          healthy: Math.max(0, anum - lack),
        });
      }
    }
    marchLedger[id] = {
      id: id,
      marchId: id,
      uid: uid,
      marchType: marchType,
      st: st,
      tx: tx,
      ty: ty,
      bx: bx,
      by: by,
      startAt: startAt,
      arriveAt: arriveAt,
      retStart: retStart,
      retArrive: retArrive,
      formationV2: formationV2,
      heroIds: heroIds,
      armies: armies,
    };
    var sums = Object.create(null);
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a) continue;
      var mechaId = mecha.armyMechaId(a.armyId);
      if (!(mechaId > 0)) continue;
      sums[mechaId] = (sums[mechaId] || 0) + (Number(a.armyNum) | 0);
    }
    var rec = marchFull[id];
    if (!rec) rec = marchFull[id] = Object.create(null);
    for (var key in sums) {
      if (!(rec[key] > 0)) rec[key] = sums[key];
      if (!(rec[key] > 0)) continue;
      marchHp[key] = {
        marchId: id,
        marchType: marchType,
        tx: tx,
        ty: ty,
        bx: bx,
        by: by,
        st: st,
        startAt: startAt,
        arriveAt: arriveAt,
        retStart: retStart,
        retArrive: retArrive,
        cur: Math.min(sums[key], rec[key]),
        full: rec[key],
      };
    }
    for (var prevId in rec) {
      if (prevId in sums) continue;
      marchHp[prevId] = {
        marchId: id,
        marchType: marchType,
        tx: tx,
        ty: ty,
        bx: bx,
        by: by,
        st: st,
        startAt: startAt,
        arriveAt: arriveAt,
        retStart: retStart,
        retArrive: retArrive,
        cur: 0,
        full: rec[prevId],
      };
    }
  }

  function ingestMarchSnapshot(data) {
    var arr = data && Array.isArray(data.marches) ? data.marches : null;
    if (!arr) return;
    var seen = Object.create(null);
    for (var i = 0; i < arr.length; i++) {
      var e = arr[i];
      var mi = e && e.marchInfo;
      if (!mi || mi.marchId == null) continue;
      seen[String(mi.marchId)] = true;
      ingestMarch(e);
    }
    for (var id in marchFull) {
      if (!seen[id]) endMarch(id);
    }
    for (var lid in marchLedger) {
      if (!seen[lid]) endMarch(lid);
    }
  }

  /** 当前行军账本快照（标量副本数组） */
  function marchList() {
    var out = [];
    for (var id in marchLedger) {
      var r = marchLedger[id];
      out.push({
        id: r.id,
        marchId: r.marchId,
        marchType: r.marchType,
        st: r.st,
        tx: r.tx,
        ty: r.ty,
        bx: r.bx,
        by: r.by,
        startAt: r.startAt,
        arriveAt: r.arriveAt,
        retStart: r.retStart,
        retArrive: r.retArrive,
        formationV2: r.formationV2,
        heroIds: r.heroIds.slice(),
        armies: r.armies.map(function (a) {
          return {
            armyId: a.armyId,
            armyNum: a.armyNum,
            powerLack: a.powerLack,
            healthy: a.healthy,
          };
        }),
      });
    }
    return out;
  }

  /**
   * 每拍刷新前重读维修资源（圣杯本地扣减在此合并），供槽位投影与视图共用。
   * @returns {{now:number, byId:object, canRepair:boolean}}
   */
  function beginRefresh() {
    var now = mecha.serverNow();
    var mechaList = mecha.list();
    var byId = Object.create(null);
    for (var bi = 0; bi < mechaList.length; bi++) byId[mechaList[bi].mechaId] = mechaList[bi];
    var rep = mecha.repairers();

    if (rep.grail) {
      if (rep.grail.times !== grailBase) {
        grailBase = rep.grail.times;
        grailSpent = 0;
      } else if (grailSpent > 0) {
        rep.grail.times = Math.max(0, rep.grail.times - grailSpent);
      }
    }

    repairers = rep;
    return { now: now, byId: byId, canRepair: hasAnyRepair(rep) };
  }

  /**
   * 单个机甲槽投影；数据缺失返回 null。
   * @param {object} slot 槽位
   * @param {{now:number, byId:object, canRepair:boolean}} env beginRefresh 产物
   * @returns {object|null}
   */
  function projectSlot(slot, env) {
    var m = env.byId[slot.ref];
    if (!m) return null;
    var now = env.now;
    var prev = prevStates[m.mechaId];
    if (m.state === 5) {
      if (prev !== 5) {
        var total = m.cureCd - now;
        cureTotals[m.mechaId] = total > 5 ? total : RING_TOTAL_FALLBACK_SEC;
      } else if (!(cureTotals[m.mechaId] > 0)) {
        cureTotals[m.mechaId] = Math.max(60, m.cureCd - now);
      }
    } else {
      delete cureTotals[m.mechaId];
    }
    prevStates[m.mechaId] = m.state;
    var hp = marchHp[m.mechaId];
    var chipSum = mecha.chipSummary(m.mechaId);
    return {
      kind: 'mecha',
      key: 'm' + m.mechaId,
      mechaId: m.mechaId,
      name: m.name,
      level: m.level,
      skinId: m.skinId,
      armyType: m.armyType,
      armyTypeLabel: army.typeLabel(m.armyType),
      state: m.state,
      marching: m.marching,
      march: hp ? { st: hp.st, tx: hp.tx, ty: hp.ty } : null,
      cureCd: m.cureCd,
      ringTotal: cureTotals[m.mechaId] || 0,
      hpRatio: hp && hp.full > 0 ? Math.max(0, Math.min(1, hp.cur / hp.full)) : -1,
      iconPath: mecha.iconPath(m.mechaId, m.skinId),
      chips: mecha.chips(m.mechaId),
      chipSet: mecha.chipSet(m.mechaId),
      suitCount: chipSum.suitCount,
      power: mecha.power(m.mechaId, m.level),
      parts: mecha.parts(m.mechaId),
      repairOptions: m.state === 5 && env.canRepair ? [1] : [],
    };
  }

  function scheduleAckRefresh() {
    if (!ctxRef || !ctxRef.alive()) return;
    for (var i = 0; i < ACK_REFRESH_DELAYS.length; i++) {
      ctxRef.setTimeout(function () {
        host.refresh();
      }, ACK_REFRESH_DELAYS[i]);
    }
  }

  function reread(mechaId) {
    var list = mecha.list();
    for (var i = 0; i < list.length; i++) {
      if (list[i].mechaId === mechaId) return list[i];
    }
    return null;
  }

  function marchPos(hp, now) {
    var x = hp.tx;
    var y = hp.ty;
    var p;
    if (hp.st === 3 && hp.retStart > 0 && hp.retArrive > hp.retStart) {
      p = Math.max(0, Math.min(1, (now - hp.retStart) / (hp.retArrive - hp.retStart)));
      x = hp.tx + (hp.bx - hp.tx) * p;
      y = hp.ty + (hp.by - hp.ty) * p;
    } else if (hp.st === 1 && hp.startAt > 0 && hp.arriveAt > hp.startAt) {
      p = Math.max(0, Math.min(1, (now - hp.startAt) / (hp.arriveAt - hp.startAt)));
      x = hp.bx + (hp.tx - hp.bx) * p;
      y = hp.by + (hp.ty - hp.by) * p;
    }
    return { x: Math.round(x), y: Math.round(y) };
  }

  function focusMarch(m) {
    if (!ctxRef || !ctxRef.alive()) return;
    var hp = marchHp[m.mechaId];
    var cur = reread(m.mechaId);
    var marching = !!cur && cur.state === 4;
    if (!marching && !hp) {
      log.info('march focus skipped: mecha not marching. mecha=%s', m.mechaId);
      if (view) view.toast('该机甲当前未出征');
      host.refresh();
      return;
    }
    if (!hp) {
      log.info('march focus skipped: march ledger missing. mecha=%s', m.mechaId);
      if (view) view.toast('行军信息未同步，稍后重试');
      pullMarches();
      return;
    }
    var pos = marchPos(hp, mecha.serverNow());
    var r1 = nav.flyTo({ x: pos.x, y: pos.y, z: null, subMap: null, click: false });
    var r2 = nav.flyMarch({ marchId: hp.marchId, marchType: hp.marchType });
    if (r1.ok || r2.ok) {
      log.info(
        'march focus ok. mecha=%s;march=%s;xy=(%s,%s);st=%s;flyMarch=%s',
        m.mechaId,
        hp.marchId,
        pos.x,
        pos.y,
        hp.st,
        r2.ok,
      );
      return;
    }
    log.warn(
      'march focus failed. mecha=%s;march=%s;type=%s;err=%s/%s',
      m.mechaId,
      hp.marchId,
      hp.marchType,
      r1.err,
      r2.err,
    );
    if (view) view.toast('定位失败，请在世界地图内重试', true);
  }

  function sendSkill(m, opt) {
    var inst = mecha.native();
    if (!inst || typeof inst.useMechaRepairSkill !== 'function') {
      log.warn(
        'skill repair unavailable: MechaController instance missing (open hangar once). mecha=%s;skill=%s',
        m.mechaId,
        opt.skillId,
      );
      return Promise.resolve({ ok: false, code: -1, reason: 'native-missing' });
    }
    sending.skill = true;
    var settled = false;
    return new Promise(function (resolve) {
      var settle = function (res) {
        if (settled) return;
        settled = true;
        sending.skill = false;
        if (ctxRef && ctxRef.alive()) host.refresh();
        resolve(res);
      };
      try {
        inst.useMechaRepairSkill(opt.skillId, m.mechaId, function () {
          log.info('skill repair ack. mecha=%s;skill=%s', m.mechaId, opt.skillId);
          settle({ ok: true, code: 0 });
        });
      } catch (e) {
        log.warn(
          'skill repair send threw. mecha=%s;skill=%s;err=%s',
          m.mechaId,
          opt.skillId,
          e && e.message,
        );
        settle({ ok: false, code: -1 });
        return;
      }
      if (ctxRef) {
        ctxRef.setTimeout(function () {
          settle({ ok: true, code: 0, uncertain: true });
        }, SKILL_ACK_TIMEOUT_MS);
      }
    });
  }

  function sendCastle(m, opt) {
    var net = ctxRef && ctxRef.net;
    if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, code: -1 });
    sending.castle = true;
    return net
      .sendGuarded(
        CMD_USE_CITY_SKILL,
        { skinId: opt.skinId, mechaId: m.mechaId },
        {
          onError: function (err, cmd) {
            log.warn('castle repair send failed. cmd=%d;err=%s', cmd, err && err.message);
          },
        },
      )
      .then(function (ret) {
        sending.castle = false;
        var code = ret ? ret.code : -1;
        if (!ctxRef || !ctxRef.alive()) return { ok: code === 0, code: code };
        if (code === 0) {
          log.info('castle repair ok. mecha=%s;skin=%s', m.mechaId, opt.skinId);
        } else {
          log.info('castle repair rejected. code=%s;reason=%s', code, (ret && ret.reason) || '-');
        }
        host.refresh();
        return { ok: code === 0, code: code };
      });
  }

  function sendGrail(m) {
    var net = ctxRef && ctxRef.net;
    if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, code: -1 });
    sending.grail = true;
    return net
      .sendGuarded(
        CMD_CROSS_TREASURE_GRAIL_CURE_MECHA,
        { header: {}, crossTreasureGrailCureMecha: { mechaSpecId: m.mechaId } },
        {
          protocol: 'sendPB',
          onError: function (err, cmd) {
            log.warn('grail repair send failed. cmd=%d;err=%s', cmd, err && err.message);
          },
        },
      )
      .then(function (ret) {
        sending.grail = false;
        var code = ret ? ret.code : -1;
        if (!ctxRef || !ctxRef.alive()) return { ok: code === 0, code: code };
        if (code === 0) {
          grailSpent += 1;
          log.info('grail repair ok. mecha=%s', m.mechaId);
        } else {
          log.info('grail repair rejected. code=%s;reason=%s', code, (ret && ret.reason) || '-');
        }
        host.refresh();
        return { ok: code === 0, code: code };
      });
  }

  function sendItem(m, opt) {
    var net = ctxRef && ctxRef.net;
    if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, code: -1 });
    sending.item = true;
    return net
      .sendGuarded(
        CMD_ITEM_USE,
        { itemid: opt.itemId, amount: 1, param: String(m.mechaId) },
        {
          onError: function (err, cmd) {
            log.warn('item repair send failed. cmd=%d;err=%s', cmd, err && err.message);
          },
        },
      )
      .then(function (ret) {
        sending.item = false;
        var code = ret ? ret.code : -1;
        if (!ctxRef || !ctxRef.alive()) return { ok: code === 0, code: code };
        if (code === 0) {
          log.info('item repair ok. mecha=%s;item=%s', m.mechaId, opt.itemId);
        } else {
          log.info(
            'item repair rejected. code=%s;reason=%s;item=%s',
            code,
            (ret && ret.reason) || '-',
            opt.itemId,
          );
        }
        host.refresh();
        return { ok: code === 0, code: code };
      });
  }

  function autoCandidates(rep) {
    var byKind = { castle: [], item: [], grail: [], skill: [] };
    var out = [];
    if (!rep) return out;
    if (rep.castle && rep.castle.active) {
      byKind.castle.push({
        key: 'castle',
        kind: 'castle',
        skinId: rep.castle.skinId || 0,
        label: '城防技能',
      });
    }
    (rep.items || []).forEach(function (it) {
      if (it.amount > 0) {
        byKind.item.push({
          key: 'item:' + it.itemId,
          kind: 'item',
          itemId: it.itemId,
          label: it.name || '道具 ' + it.itemId,
        });
      }
    });
    if (rep.grail && rep.grail.times > 0) {
      byKind.grail.push({ key: 'grail', kind: 'grail', label: '圣杯修复' });
    }
    (rep.skills || []).forEach(function (s) {
      if (s.times > 0) {
        byKind.skill.push({
          key: 'skill:' + s.skillId,
          kind: 'skill',
          skillId: s.skillId,
          label: s.name || '修理技能 ' + s.skillId,
        });
      }
    });
    autoOrder.forEach(function (k) {
      if (autoOff[k]) return;
      out = out.concat(byKind[k]);
    });
    return out;
  }

  function nextCandidate(tried) {
    var list = autoCandidates(repairers);
    for (var i = 0; i < list.length; i++) {
      if (!tried[list[i].key] && !sending[list[i].kind]) return list[i];
    }
    return null;
  }

  function dispatch(m, opt) {
    if (opt.kind === 'skill') return sendSkill(m, opt);
    if (opt.kind === 'castle') return sendCastle(m, opt);
    if (opt.kind === 'grail') return sendGrail(m);
    if (opt.kind === 'item') return sendItem(m, opt);
    return Promise.resolve({ ok: false, code: -1 });
  }

  function failText(res, opt) {
    if (res.reason === 'native-missing') return '修理技能不可用（需先打开机库加载）';
    if (res.code > 0) return opt.label + '被拒（' + res.code + '）';
    return '请求未确认，请稍后查看';
  }

  function runAuto(m, first) {
    var tried = Object.create(null);
    tried[first.key] = true;
    var failovers = 0;

    function attempt(cur, opt) {
      dispatch(cur, opt).then(function (res) {
        if (!ctxRef || !ctxRef.alive()) return;
        if (res.ok) {
          if (view) view.toast(opt.label + '已使用');
          scheduleAckRefresh();
          return;
        }
        if (res.code <= 0) {
          log.info(
            'auto repair uncertain. mecha=%s;opt=%s;code=%s;reason=%s',
            m.mechaId,
            opt.key,
            res.code,
            res.reason || '-',
          );
          if (view) view.toast(failText(res, opt));
          return;
        }
        var now = reread(m.mechaId);
        if (!now || now.state !== 5) {
          if (view) view.toast('该机甲已不再损坏');
          return;
        }
        if (failovers >= AUTO_FAILOVER_MAX) {
          log.info(
            'auto repair aborted: failover exhausted. mecha=%s;opt=%s;code=%s',
            m.mechaId,
            opt.key,
            res.code,
          );
          if (view) view.toast(failText(res, opt), true);
          return;
        }
        var next = nextCandidate(tried);
        if (!next) {
          log.info('auto repair aborted: no candidate left. mecha=%s;code=%s', m.mechaId, res.code);
          if (view) view.toast(failText(res, opt), true);
          return;
        }
        failovers++;
        tried[next.key] = true;
        log.info(
          'auto repair failover. mecha=%s;from=%s;to=%s;code=%s',
          m.mechaId,
          opt.key,
          next.key,
          res.code,
        );
        if (view) view.toast(opt.label + '被拒（' + res.code + '），改用' + next.label);
        attempt(now, next);
      });
    }

    attempt(m, first);
  }

  function onRepairSubmit(m, opt, mode) {
    if (!ctxRef || !ctxRef.alive()) return;
    if (!opt) return;
    if (sending[opt.kind]) {
      if (view) view.toast('请求发送中，请稍候');
      return;
    }
    var cur = reread(m.mechaId);
    if (!cur || cur.state !== 5) {
      log.debug('repair skipped: mecha not damaged anymore. mecha=%s', m.mechaId);
      if (view) view.toast('该机甲已不再损坏');
      host.refresh();
      return;
    }
    if (mode === 'auto') {
      runAuto(cur, opt);
      return;
    }
    dispatch(cur, opt).then(function (res) {
      if (!ctxRef || !ctxRef.alive()) return;
      if (res.ok) {
        if (view) view.toast(opt.label + '已使用');
        scheduleAckRefresh();
        return;
      }
      if (view) view.toast(failText(res, opt), res.code > 0);
    });
  }

  function requestConfirm(m) {
    if (view) view.requestConfirm(m, mecha.serverNow());
  }

  function setAuto(order, off) {
    autoOrder = normAutoOrder(order);
    autoOff = Object.create(null);
    var list = normAutoOff(off);
    for (var i = 0; i < list.length; i++) autoOff[list[i]] = 1;
  }

  function repairersOf() {
    return repairers;
  }

  function onSkillResp() {
    sending.skill = false;
  }

  function reset() {
    view = null;
    ctxRef = null;
    repairers = null;
    sending = Object.create(null);
  }

  return {
    setCtx: setCtx,
    setView: setView,
    beginRefresh: beginRefresh,
    projectSlot: projectSlot,
    repairers: repairersOf,
    setAuto: setAuto,
    pullAll: pullAll,
    pullMarches: pullMarches,
    marchList: marchList,
    ingestMarch: ingestMarch,
    ingestMarchSnapshot: ingestMarchSnapshot,
    onSkillResp: onSkillResp,
    onRepairSubmit: onRepairSubmit,
    locateMarch: focusMarch,
    requestConfirm: requestConfirm,
    reset: reset,
  };
}
