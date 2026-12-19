/**
 * 兵种坞内容：计数投影、补员计划气泡读取、修复/训练/合兵执行与计数对账。
 *
 * 修复渠道委托 quickRepair（core/repair-capability）；训练 101+163 与合兵 205 由
 * troop/exec 按计划 exec 句柄执行。所有发包前重新装配计划，数量与成本以即时快照为准。
 */
import { createLog } from '../../../../core/log.js';
import { storage } from '../../../../core/storage.js';
import { mecha, army, camp } from '../../../../core/game-api.js';
import { getRepairCapability } from '../../../../core/repair-capability.js';
import { buildPlan, planHasGap, repairLanded } from './plan/index.js';
import { rowsOfRoute } from './plan/shared.js';
import { gatherPlanSnapshot } from './snapshot.js';
import { executePlan } from './exec/index.js';
import {
  CAP_REPAIR_KEYS,
  addPassActions,
  emptyActions,
  firstChannelReason,
  prepRepair,
  repairBrief,
  runLane,
} from './exec/lane.js';
import { hydrateUnitTimes, unitTimesSnapshot } from './unit-time.js';
import { ingest as ingestHeroSkillTips } from './plan/thor-quota.js';
import { fmtCost } from './view.js';

const log = createLog('MECHA_DOCK');

/** @type {string} 单兵训练时长学习值的落盘键（data blob；跨页面刷新保留，计划才能预估算加速枚数） */
const UNIT_TIME_KEY = 'warDock.unitTime';

export const UNIT_ROUTE_DEFAULT_ORDER = [
  'healWounded',
  'merge',
  'freeRepair',
  'hospitalItem',
  'trainItem',
  'armyCard',
  'hospitalCoin',
  'trainCoin',
  'thor',
];

export const UNIT_ROUTE_DEFAULT_OFF = ['merge'];

export const UNIT_ROUTE_LABELS = {
  freeRepair: '维修 · 免费额度',
  healWounded: '重伤治疗',
  hospitalItem: '维修 · 道具加速',
  hospitalCoin: '维修 · 钻石加速',
  armyCard: '背包/兵卡',
  trainItem: '训练 · 道具加速',
  trainCoin: '训练 · 钻石加速',
  merge: '同阶合兵',
  thor: '训练 · 雷神特训',
};

export function normUnitRoutes(v) {
  var seen = Object.create(null);
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (UNIT_ROUTE_DEFAULT_ORDER.indexOf(k) < 0 || seen[k]) continue;
    seen[k] = 1;
    out.push(k);
  }
  for (var j = 0; j < UNIT_ROUTE_DEFAULT_ORDER.length; j++) {
    var d = UNIT_ROUTE_DEFAULT_ORDER[j];
    if (seen[d]) continue;
    // 缺失的新渠道插到默认顺序前一个已存在键之后（旧配置升级不乱序）
    var at = out.length;
    for (var p = j - 1; p >= 0; p--) {
      var pi = out.indexOf(UNIT_ROUTE_DEFAULT_ORDER[p]);
      if (pi >= 0) {
        at = pi + 1;
        break;
      }
    }
    out.splice(at, 0, d);
  }
  return out;
}

export function normUnitRoutesOff(v) {
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (UNIT_ROUTE_DEFAULT_ORDER.indexOf(k) >= 0 && out.indexOf(k) < 0) out.push(k);
  }
  return out;
}

const EXEC_RECONCILE_MS = 15000;
/** @type {number} 合成链材料步落地等待窗口（毫秒；205 推送 / 218 回写可能滞后） */
const CHAIN_WAIT_MS = 10000;
/** @type {number} 合成链落地轮询间隔（毫秒） */
const CHAIN_POLL_MS = 400;

/** 接力累计消耗容器（与 exec 回执 cost 同形；goldEst=修复渠道钻石价目估价） */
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

/** 报告行合并：同渠道跨接力轮次累加动作与消耗（成本只记成功回执） */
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

/** 本次执行的报告（气泡原地展示，不使用 toast） */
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

/** 本轮是否改了计数（重伤治疗/开箱/训练/合兵任一 >0），接力只认有进展的一轮 */ function roundProgressed(
  ex,
) {
  return (
    (Number(ex && ex.healed) || 0) +
      (Number(ex && ex.trained) || 0) +
      (Number(ex && ex.placed) || 0) +
      (Number(ex && ex.merged) || 0) >
    0
  );
}

export function createTroop() {
  var view = null;
  var ctxRef = null;
  var unitRoutes = UNIT_ROUTE_DEFAULT_ORDER.slice();
  var unitRoutesOff = UNIT_ROUTE_DEFAULT_OFF.slice();
  var planReading = false;
  var planExec = null;
  var unitTimeLoaded = false;

  /** 懒回灌已学到的单兵时长（失败只影响预估展示，不阻塞补员） */
  function loadUnitTimes() {
    if (unitTimeLoaded) return;
    unitTimeLoaded = true;
    Promise.resolve(storage.data.get(UNIT_TIME_KEY))
      .then(hydrateUnitTimes)
      .catch(function (e) {
        log.debug('unit time load skipped: %s', e && e.message);
      });
  }

  function setCtx(ctx) {
    ctxRef = ctx || null;
  }

  function setView(v) {
    view = v || null;
  }

  function setRoutes(order, off) {
    unitRoutes = normUnitRoutes(order);
    unitRoutesOff = normUnitRoutesOff(off);
  }

  /**
   * 兵种槽投影；只读 ACL，数据未就绪时 ready=false。
   * @param {object} slot 槽位
   * @param {boolean} armyReady 兵种投影是否就绪
   * @returns {object}
   */
  function projectSlot(slot, armyReady) {
    var st = army.states(slot.ref);
    var sp = army.spec(slot.ref);
    return {
      kind: 'troop',
      key: 't' + slot.ref,
      armyId: slot.ref,
      name: sp ? sp.name : '兵种 ' + slot.ref,
      level: sp ? sp.level : 0,
      type: sp ? sp.type : 0,
      typeLabel: sp ? sp.typeLabel : '',
      iconPath: sp ? sp.iconPath : '',
      combat: st.combat,
      hurt: st.hurt,
      producing: st.producing,
      hospital: st.hospital,
      recast: st.recast,
      boxed: army.boxed(slot.ref),
      target: slot.target,
      ready: armyReady,
    };
  }

  function hasExecutablePlan(plan) {
    var chs = (plan && plan.channels) || [];
    for (var i = 0; i < chs.length; i++) {
      var ch = chs[i];
      if (!ch || ch.status !== 'use') continue;
      if (CAP_REPAIR_KEYS[ch.key] || ch.exec) return true;
    }
    return false;
  }

  function findSlot(slots, plan) {
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      if (s.enabled && String(s.id) === String(plan.slotId)) return s;
    }
    return null;
  }

  /**
   * 重新装配即时计划（执行前一拍）：修复能力快照 + 计划快照 + buildPlan。
   * @param {object} slot 槽位
   * @param {Array<object>} slots 全部槽位
   * @returns {Promise<{cap:object|null, plan:object}|null>}
   */
  async function readFreshPlan(slot, slots) {
    var cap = getRepairCapability();
    var capSnap = null;
    if (cap && cap.ready()) {
      try {
        capSnap = await cap.read();
      } catch (e) {
        log.warn('troop plan repair capability read failed: %s', e && e.message);
        capSnap = null;
      }
    }
    if (!ctxRef || !ctxRef.alive()) return null;
    var snap = gatherPlanSnapshot(
      slot,
      slots,
      capSnap,
      { order: unitRoutes, off: unitRoutesOff },
      mecha.serverNow(),
    );
    return { cap: cap, capSnap: capSnap, snap: snap, plan: buildPlan(slot, snap) };
  }

  /**
   * 中断令牌：中断时置 aborted 并立即唤醒所有 waitMs 等待，
   * 让执行链（含合兵落地等待/轮询间隔）不必干等到超时。
   * @returns {{aborted:boolean, waiters:function[], trigger:function}}
   */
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

  /**
   * 合成链材料步落地等待：材料合出的高一级实例要等 205 推送 / 218 回写把源实例改档，
   * 下一轮快照才能把它们当作新一级存量继续上浮。超时放行（按当拍快照推演，不空等死锁）。
   * @param {object} ex executePlan 回执（chainSrcs；未取到源级基线时跳过）
   */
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
    log.info('troop plan chain landing wait timeout. srcs=%d', srcs.length);
  }

  async function runPlanExec(plan, slots) {
    if (planExec) {
      if (view) view.toast('已有补员任务在执行，可先中断');
      return;
    }
    if (!plan) return;
    var slot = findSlot(slots, plan);
    if (!slot || !ctxRef || !ctxRef.alive()) return;
    var fresh = await readFreshPlan(slot, slots);
    if (!fresh) return;
    slot = findSlot(slots, plan);
    if (!slot) return;
    var planNow = fresh.plan;
    var routes = Array.isArray(planNow.routes) ? planNow.routes : [];
    if (!routes.length || !hasExecutablePlan(planNow)) {
      if (view) {
        view.setPlanExec(false);
        view.toast(routes.length ? '当前计划没有可执行渠道' : '补员渠道未启用');
      }
      return;
    }
    var st = army.states(plan.ref);
    var abort = makeAbort();
    var need0 = Math.max(0, Number(planNow.counters && planNow.counters.need) || 0);
    // 通道进度：与启用通道一一对应；state=wait/run/done/skip/unreached/aborted
    var laneRows = [];
    for (var lr0 = 0; lr0 < routes.length; lr0++) {
      laneRows.push({
        key: routes[lr0].key,
        label: routes[lr0].label,
        state: 'wait',
        take: 0,
        reason: '',
        actions: null,
        cost: null,
      });
    }
    planExec = {
      slotId: slot.id,
      ref: Number(plan.ref) || 0,
      target: Number(plan.target) || 0,
      state: 'pending',
      baseline: { combat: st.combat, hurt: st.hurt, hospital: st.hospital },
      since: Date.now(),
      until: Date.now() + EXEC_RECONCILE_MS,
      abort: abort,
      need0: need0,
      progress: { need: need0, done: 0, round: 0, stage: '准备执行', channels: laneRows },
    };
    if (view) view.setPlanExec(true, planExec.progress);
    var relayRound = 0;
    var stageText = '准备执行';
    var anyAction = false;
    var firstSkip = '';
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
      channels: laneRows,
    };
    var PHASE_TEXT = {
      heal: '重伤治疗中',
      card: '开箱中',
      train: '训练中',
      thor: '雷神特训中',
      merge: '合兵中',
      merges: '向下拆合中',
    };

    /**
     * 进度：done=已落地/受理的目标兵数（封顶排产缺口），channels 原位更新状态。
     * @param {string|null} stage 阶段文案
     * @param {number} [live] 在飞计数（executePlan 播报）
     */
    function pushProgress(stage, live) {
      if (!planExec) return;
      if (stage) stageText = stage;
      var done = Math.min(
        need0,
        Math.max(0, agg.repaired + agg.trained + agg.placed + agg.merged + (Number(live) || 0)),
      );
      planExec.progress.stage = stageText;
      planExec.progress.done = Math.max(Number(planExec.progress.done) || 0, done);
      planExec.progress.round = relayRound;
      planExec.progress.channels = laneRows;
      if (view) view.setPlanExec(true, planExec.progress);
    }

    /**
     * 当前维修路由的单通道执行：只携带本路由计划额度，按配置顺序独立调用维修能力；
     * 某条维修渠道被拒/未确认不连坐后续维修渠道。
     * @param {{plan:object,cap:object|null}} fp 即时计划
     * @param {string} route 当前维修路由 key
     * @returns {Promise<{state:string,take:number,reason:string,actions:object|null,cost:object|null}>}
     */
    async function runRepairStep(fp, route) {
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
          'troop plan repair skipped. army=%s;route=%s;reason=%s;rows=%s',
          plan.ref,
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
          'troop plan repair not ready. army=%s;route=%s;rows=%s',
          plan.ref,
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
          armyId: Number(plan.ref) || 0,
          speed: rp.speed,
          speedMax: rp.speedMax,
          healMax: rp.healMax,
        });
      } catch (e) {
        log.warn('troop plan repair exec failed: %s', e && e.message);
      }
      if (!res || !res.ok) {
        var why = (res && res.reason) || '未知原因';
        log.info(
          'troop plan repair not confirmed. army=%s;route=%s;reason=%s',
          plan.ref,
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
        key: 'repair',
        label: '维修修复',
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

    // 逐通道推进：每个通道前重装快照，通道内跑到业务边界再换下一个；
    // 某通道被业务拒绝只收短该通道，系统级中断（用户中断/上下文失效）才结束整次执行。
    for (var li = 0; li < routes.length; li++) {
      if (abort.aborted) break;
      var rt = routes[li];
      var lane = laneRows[li];
      var fp = await readFreshPlan(slot, slots);
      if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
      if (!fp) {
        stopReason = '数据未就绪';
        break;
      }
      if (!planHasGap(fp.plan)) {
        stopReason = '缺口已覆盖';
        break;
      }
      lane.state = 'run';
      stageText = rt.label + ' · 执行中';
      pushProgress(null);
      if (CAP_REPAIR_KEYS[rt.group]) {
        relayRound++;
        var rr = await runRepairStep(fp, rt.route);
        if (!planExec || String(planExec.slotId) !== String(slot.id)) return;
        lane.state = rr.state;
        lane.take = rr.take;
        lane.reason = rr.reason || '';
        lane.actions = rr.actions || null;
        lane.cost = rr.cost || null;
        if (rr.take > 0) anyAction = true;
        else if (!firstSkip) firstSkip = rr.reason || '';
        pushProgress(rt.label + (rr.take > 0 ? ' · 完成' : ' · 跳过'));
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
          var f = await readFreshPlan(slot, slots);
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
                pushProgress(rt.label + ' · ' + (PHASE_TEXT[key] || '执行中'));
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
          var lines = ex.report || [];
          for (var i = 0; i < lines.length; i++) addReportLine(agg.report, lines[i]);
        },
        afterPass: async function (ex) {
          if (Number(ex.chainSteps) > 0) {
            stageText = rt.label + ' · 等待合兵落地';
            pushProgress(null);
            await waitChainLanding(ex);
          }
          pushProgress(rt.label + ' · 刷新计划');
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
      } else if (!firstSkip) {
        firstSkip = lr.reason || '';
      }
      pushProgress(rt.label + (lr.state === 'done' ? ' · 完成' : ' · 跳过'));
    }
    // 未轮到的通道如实标注（缺口已覆盖/被中断），不伪造贡献
    for (var wi = 0; wi < laneRows.length; wi++) {
      if (laneRows[wi].state !== 'wait') continue;
      laneRows[wi].state = abort.aborted ? 'aborted' : 'unreached';
      laneRows[wi].reason = abort.aborted ? '执行已中断' : '缺口已覆盖';
    }
    if (abort.aborted) {
      var abortedReport = reportOf(agg, '用户中断', true);
      planExec = null;
      if (view) {
        view.showPlanReport(abortedReport, plan.ref);
        view.setPlanExec(false);
      }
      log.info(
        'troop plan exec aborted. army=%s;pass=%d;healed=%s;repaired=%s;placed=%s;trained=%s;merged=%s/%s;chain=%s;cost=%s',
        plan.ref,
        relayRound,
        agg.healed,
        agg.repaired,
        agg.placed,
        agg.trained,
        agg.merged,
        agg.mergePlanned,
        agg.chainSteps,
        fmtCost(agg.cost),
      );
      return;
    }
    if (!anyAction) {
      planExec = null;
      if (view) {
        view.setPlanExec(false);
        view.toast('补员未执行：' + (firstSkip || '当前无可执行动作'), true);
      }
      log.info('troop plan exec no-op. army=%s;reason=%s', plan.ref, firstSkip || 'none');
      return;
    }
    planExec.state = 'reconciling';
    planExec.until = Date.now() + EXEC_RECONCILE_MS;
    planExec.report = reportOf(agg, stopReason || 'done', false);
    if (view) {
      view.showPlanReport(planExec.report, plan.ref);
      view.setPlanExec(false);
    }
    log.info(
      'troop plan exec submitted. army=%s;need=%s;pass=%d;healed=%s;repaired=%s;placed=%s;trained=%s;merged=%s/%s;chain=%s;short=%s;cost=%s;stop=%s',
      plan.ref,
      need0,
      relayRound,
      agg.healed,
      agg.repaired,
      agg.placed,
      agg.trained,
      agg.merged,
      agg.mergePlanned,
      agg.chainSteps,
      !!agg.short,
      fmtCost(agg.cost),
      stopReason || 'done',
    );
    Promise.resolve(storage.data.set(UNIT_TIME_KEY, unitTimesSnapshot())).catch(function (err) {
      log.debug('unit time persist skipped: %s', err && err.message);
    });
  }

  function checkPlanExec() {
    if (!planExec || planExec.state !== 'reconciling') return;
    var st = army.states(planExec.ref);
    var b = planExec.baseline;
    var changed = repairLanded(b, st);
    if (!changed && Date.now() < planExec.until) return;
    var ref = planExec.ref;
    // 实际落地增量（可战上升）：结算后用它对账回填报告，避免「已核对到变化」但数字仍是回执估算
    var landed = Math.max(0, (Number(st.combat) || 0) - (Number(b && b.combat) || 0));
    planExec = null;
    // 报告气泡保持打开，只更新对账结论（用户已手动关闭时静默）
    if (view) view.settlePlanReport(changed, ref, landed);
    log.info(
      'troop plan exec settled. army=%s;changed=%s;landed=%s;combat=%s;hurt=%s;hosp=%s',
      ref,
      changed,
      landed,
      st.combat,
      st.hurt,
      st.hospital,
    );
  }

  async function openPlan(t, slots) {
    if (planReading) return;
    var findSlot = function () {
      for (var i = 0; i < slots.length; i++) {
        var s = slots[i];
        if (s.enabled && s.kind === 'troop' && String(s.ref) === String(t.armyId)) return s;
      }
      return null;
    };
    var slot = findSlot();
    if (!slot) return;
    planReading = true;
    var fresh;
    try {
      fresh = await readFreshPlan(slot, slots);
    } finally {
      planReading = false;
    }
    if (!ctxRef || !ctxRef.alive() || !fresh) return;
    slot = findSlot();
    if (!slot) return;
    var snap = fresh.snap;
    var capSnap = fresh.capSnap;
    var plan = fresh.plan;
    var active = !!(planExec && String(planExec.slotId) === String(slot.id));
    // 已提交、正在等落地对账（planExec.state=reconciling）：重开气泡直接展示回执报告，
    // 不再显示「执行中 · 99% · 中断」——此时没有可中断的动作，执行包已经发完。
    var reconciling = !!(active && planExec.report);
    if (view)
      view.showPlan(plan, {
        canExec: !active && !!(plan.routes && plan.routes.length) && hasExecutablePlan(plan),
        pending: active && !reconciling,
        progress: active && !reconciling ? planExec.progress : null,
        report: reconciling ? planExec.report : null,
      });
    var mg = snap.merge;
    var camps = snap.camps;
    var campIds =
      camps && camps.list
        ? camps.list
            .slice(0, 4)
            .map(function (c) {
              return (
                c.id + ':' + c.armyIds.join('|') + '@' + c.cur + '/' + c.max + '/' + c.totalTime
              );
            })
            .join(',')
        : '';
    var probe =
      camps && camps.probe
        ? camps.probe
            .slice(0, 6)
            .map(function (p) {
              return p.dataId + ':' + p.productId + '/' + p.produceType + '/' + p.para;
            })
            .join(',')
        : '';
    var chans = plan.channels
      .map(function (ch) {
        return ch.key + ':' + ch.status + '/' + ch.take + (ch.reason ? '(' + ch.reason + ')' : '');
      })
      .join(',');
    var lowerCamps = snap.lowerCamps;
    var lowerIds =
      lowerCamps && lowerCamps.list
        ? lowerCamps.list
            .slice(0, 4)
            .map(function (c) {
              return (
                c.id +
                ':' +
                c.prodArmyId +
                '@' +
                c.cur +
                '/' +
                c.max +
                '/' +
                c.totalTime +
                '+c' +
                (c.produceCoin == null ? '?' : c.produceCoin) +
                '+o' +
                (c.produceOil == null ? '?' : c.produceOil)
              );
            })
            .join(',')
        : '';
    log.info(
      'troop plan. army=%s;scene=%s;kind=%s(%s);gen=%s;home=%s;combat=%s;hurt=%s;hosp=%s;recast=%s;wait=%s;repairing=%s;need=%s;covered=%s;cap=%s;camps=%s[%s];freeBuild=%s;lowerCamps=%s[%s];coin=%s;probe=%s;mergeSrc=%s/%s→%s;mergeMax=%s;mergeAvail=%s/%s;mergePairs=%s;chans=%s',
      t.armyId,
      snap.sceneGate && snap.sceneGate.wushuang ? 'wushuang' : 'normal',
      snap.sceneGate ? snap.sceneGate.kind : '?',
      snap.sceneGate ? snap.sceneGate.reason : '?',
      snap.sceneGate ? snap.sceneGate.gen : '?',
      snap.ready && snap.ready.homeSpot === false ? 'no' : 'yes',
      plan.counters.combat,
      snap.counters.hurt,
      snap.counters.hospital,
      snap.counters.recast,
      snap.hospital ? snap.hospital.wait : 0,
      snap.hospital ? snap.hospital.repairing : 0,
      plan.counters.need,
      plan.summary.covered,
      !!capSnap,
      camps && camps.list ? camps.list.length : -1,
      campIds,
      camps ? camps.freeBuild : -1,
      lowerCamps && lowerCamps.list ? lowerCamps.list.length : -1,
      lowerIds,
      lowerCamps && lowerCamps.coin != null ? lowerCamps.coin : '?',
      probe,
      mg ? mg.srcArmyId : 0,
      mg ? mg.srcLevel : 0,
      mg ? mg.targetLevel : 0,
      mg ? mg.srcMaxLevel : 0,
      mg ? mg.srcCombat : 0,
      mg ? mg.srcEligible : -1,
      mg ? mg.srcPairs : -1,
      chans,
    );
  }

  /** 立即中断执行：停发新包并唤醒所有等待；已发出的包不回滚，按已完成部分收尾。 */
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

  loadUnitTimes();

  return {
    setCtx: setCtx,
    setView: setView,
    setRoutes: setRoutes,
    projectSlot: projectSlot,
    openPlan: openPlan,
    runExec: runPlanExec,
    stopExec: stopExec,
    checkExec: checkPlanExec,
    ingestHeroSkillTips: ingestHeroSkillTips,
    reset: reset,
  };
}
