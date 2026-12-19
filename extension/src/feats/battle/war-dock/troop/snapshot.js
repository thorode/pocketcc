/**
 * 战备坞 P4 只读快照装配（feats/battle/war-dock/troop/snapshot.js）
 *
 * 职责：点击兵种槽时把分散的只读来源拼成 buildPlan 的输入——ACL 兵种计数、quickRepair
 * 维修能力句柄的医院队列/额度/道具/金币、营地 ACL、合兵上限与跨槽保护量。全程不发包、
 * 不写游戏态；任一来源缺失只收紧对应 readiness，不阻断整张计划。
 *
 * 跨 feat 边界：维修能力经 core/repair-capability 的中性注册位取得（core/repair 模块加载时注册，
 * 与 quickRepair 是否启用无关），本文件不 import quickRepair 或维修引擎。
 */
import { army, camp, gameData } from '../../../../core/game-api.js';
import { worldState } from '../../../../core/world/state.js';
import { unitTimeOf } from './unit-time.js';
import { sceneGate } from './scene-gate.js';
import { readThor } from './plan/thor-read.js';

/**
 * 同规格低一级规格（同军种、level = target.level-1，多个取 id 最小）。
 * @param {Array<object>} specs 全部士兵规格
 * @param {{type:number, level:number}} target 目标规格
 * @returns {object|null}
 */
function lowerSpec(specs, target) {
  var best = null;
  for (var i = 0; i < specs.length; i++) {
    var s = specs[i];
    if (!s || s.type !== target.type) continue;
    if (s.level !== target.level - 1) continue;
    if (!best || s.armyId < best.armyId) best = s;
  }
  return best;
}

/**
 * ARMY.type（101/201/301）→ 修理领域军种键（land/navy/air）。
 * @param {number} type 军种
 * @returns {'land'|'navy'|'air'}
 */
function armOfType(type) {
  if (type === 201) return 'navy';
  if (type === 301) return 'air';
  return 'land';
}

/**
 * 合兵链：目标以下连续可合的规格（-2、-3…），直到断档/不可合/雷神。
 * 每级带可战实例池（图上计数 + 逐仓计数），供 merge 渠道做通用逐级合成推演。
 * @param {Array<object>} specs 全部士兵规格
 * @param {object} lower 目标低一级规格（链首）
 * @returns {Array<object>} [{armyId, level, maxLevel, tier, mapN, store:[{buildId,n}], total}]
 */
function mergeChainOf(specs, lower) {
  if (!lower || lower.tier === 'thor') return [];
  var byLevel = Object.create(null);
  for (var i = 0; i < specs.length; i++) {
    var s = specs[i];
    if (!s || s.type !== lower.type) continue;
    var cur = byLevel[s.level];
    if (!cur || s.armyId < cur.armyId) byLevel[s.level] = s;
  }
  var levels = [];
  var probe = lower;
  while (true) {
    var prev = byLevel[probe.level - 1];
    if (!prev || prev.tier === 'thor') break;
    // 源规格可合闸门：level < max_level；上限未知不猜（与 merge 渠道同口径）
    if (!(prev.maxLevel > 0) || !(prev.level < prev.maxLevel)) break;
    levels.push(prev);
    probe = prev;
  }
  if (!levels.length) return [];
  var ids = [];
  for (var a = 0; a < levels.length; a++) ids.push(levels[a].armyId);
  var pools = army.mergePools(ids);
  var out = [];
  for (var b = 0; b < levels.length; b++) {
    var sp = levels[b];
    var pool = pools[sp.armyId] || { total: 0, map: [], store: [] };
    var store = [];
    for (var g = 0; g < pool.store.length; g++) {
      store.push({ buildId: String(pool.store[g].buildId), n: pool.store[g].ids.length });
    }
    out.push({
      armyId: sp.armyId,
      level: sp.level,
      maxLevel: sp.maxLevel,
      tier: sp.tier,
      mapN: pool.map.length,
      store: store,
      total: pool.total,
    });
  }
  return out;
}

/**
 * 跨槽目标保护：其他已启用槽位目标之上的富余才可用；无槽位/未设目标=全部可用。
 * @param {Array<object>} slots 全部槽位
 * @returns {function(number):number}
 */
function protectOf(slots) {
  var targets = Object.create(null);
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if (!s || !s.enabled || s.kind !== 'troop') continue;
    var id = Number(s.ref) || 0;
    if (id > 0 && Number(s.target) > 0) targets[id] = Number(s.target);
  }
  return function (armyId) {
    var id = Number(armyId) || 0;
    var combat = id > 0 ? army.states(id).combat : 0;
    var t = targets[id];
    return t == null ? combat : Math.max(0, combat - t);
  };
}

/**
 * 装配补员试算快照。
 * @param {{id:string, ref:number, target:number}} slot 目标兵种槽
 * @param {Array<object>} slots 全部坞槽（跨槽保护）
 * @param {object|null} cap quickRepair 只读能力快照（read() 产物；null=功能未启用/读失败）
 * @param {{order:string[], off:string[]}} routes 全局渠道顺序与关闭集
 * @param {number} now 服务器秒
 * @returns {object} buildPlan 输入
 */
export function gatherPlanSnapshot(slot, slots, cap, routes, now) {
  var armyId = Number(slot && slot.ref) || 0;
  var spec = army.spec(armyId);
  var st = army.states(armyId);
  var itemPool = cap ? (cap.avaMode ? cap.avaSpeedItem : cap.speedItem) : null;
  // 战备坞执行由用户逐次确认、不设预算：用未受「钻石日上限」钳制的原值余额，读不到则 null（渠道按未就绪降级）
  var gold = cap && Number.isFinite(cap.goldRaw) ? cap.goldRaw : null;
  var hosp = (cap && cap.hospByArmy && cap.hospByArmy[armyId]) || null;
  var camps = camp.forArmy(armyId);
  // 单兵训练时长只和等级相关（陆/海/空、雷神共用）：按规格等级取已学值，未学到按 8h 兜底。
  if (camps) camps = Object.assign({}, camps, { unitTime: unitTimeOf(spec && spec.level) });

  var merge = null;
  var lowerCamps = null;
  if (spec) {
    var allSpecs = army.specs();
    var lower = lowerSpec(allSpecs, spec);
    if (lower) {
      // 目标规格不可直接训练时，训练下级 + 合兵是唯一可即时补齐的链路
      lowerCamps = camp.forArmy(lower.armyId);
      if (lowerCamps) {
        lowerCamps = Object.assign({}, lowerCamps, { unitTime: unitTimeOf(lower.level) });
      }
      var lwSt = army.states(lower.armyId);
      var lwPool = army.mergePool(lower.armyId);
      // 218 两件必须同仓（服务端校验；跨仓返回 army_123568=士兵不在存储建筑中）。
      // 因此仓库成对数按每个仓各自 floor(n/2) 计，跨仓零散件不虚估成对数。
      var storePairs = 0;
      var whCount = 0;
      for (var wi = 0; wi < lwPool.store.length; wi++) {
        var wids = lwPool.store[wi].ids;
        whCount += wids.length;
        storePairs += Math.floor(wids.length / 2);
      }
      var mapPairs = Math.floor(lwPool.map.length / 2);
      // 合兵资格以源规格 ARMY.max_level 为准（ArmyItem.isMaxLevel）；getMergeArmyMaxLevel
      // 是兵营产出的科技等级上限，不是合兵闸门，不能拿来判断本渠道。
      merge = {
        srcMaxLevel: lower.maxLevel,
        srcArmyId: lower.armyId,
        srcLevel: lower.level,
        srcTier: lower.tier,
        targetLevel: spec.level,
        targetTier: spec.tier,
        srcCombat: lwSt.combat,
        // 在产队列里的下级兵（State=2）：加速执行会连同整营地旧队列一起完成，可计入供给
        srcProducing: lwSt.producing,
        // 合兵资格 = CanBattle（state=0 且未出征），仓库内外都算：图上 205 批量、仓库逐对 218
        srcEligible: lwPool.total,
        // 实际可成对数：图上 floor(map/2)（205 可跨点）+ 逐仓 floor(n/2)（218 须同仓）
        srcPairs: mapPairs + storePairs,
        srcStorePairs: storePairs,
        // 仓内已有下级实例：兵卡行在开箱前先合掉它们（腾格且算覆盖），图上的留给 merge 渠道
        srcWarehouse: whCount,
        // 下级兵箱库存：开箱放置（232，仓库优先）后即可作为合兵源
        srcBoxed: army.boxed(lower.armyId),
        // -1 级逐仓可战实例数（合成链推演与兵卡扣减共用；与 srcPairs 同源）
        srcMapN: lwPool.map.length,
        srcStoreN: lwPool.store.map(function (g) {
          return { buildId: String(g.buildId), n: g.ids.length };
        }),
        // 更低级规格链（-2、-3…）：通用逐级合成用；断档/不可合/雷神即止
        chain: mergeChainOf(allSpecs, lower),
      };
    }
  }

  var off = Object.create(null);
  var offList = routes && Array.isArray(routes.off) ? routes.off : [];
  for (var i = 0; i < offList.length; i++) off[offList[i]] = 1;

  var protect = protectOf(slots || []);
  var tier = spec && spec.tier === 'thor' ? 'thor' : 'normal';
  var thor = tier === 'thor' ? readThor(armyId, protect) : null;

  // 244 一键治疗只按军种全量生效；mergeable=降级后能否沿既有合兵链合回目标规格
  var heal = null;
  if (spec && Number(spec.type) > 0) {
    var healGate = gameData.quickDowngradeGate();
    heal = {
      ready: !!healGate.ok,
      reason: healGate.reason || '',
      armyType: Number(spec.type) || 0,
      armWounded: army.injuredByType(spec.type),
      mergeable: !!(
        merge &&
        merge.srcArmyId > 0 &&
        merge.srcLevel < merge.srcMaxLevel &&
        merge.srcTier !== 'thor' &&
        merge.targetTier !== 'thor'
      ),
    };
  }

  return {
    // 场景闸与用户开关分开：无双只裁运行时路由，不写配置，离开后自动恢复
    sceneGate: sceneGate(worldState.current()),
    name: spec ? spec.name : '兵种 ' + armyId,
    iconPath: spec ? spec.iconPath : '',
    arm: armOfType(spec ? spec.type : 0),
    tier: tier,
    counters: {
      combat: st.combat,
      hurt: st.hurt,
      hospital: st.hospital,
      producing: st.producing,
      recast: st.recast,
      boxed: army.boxed(armyId),
    },
    hospital: {
      wait: hosp ? hosp.wait : 0,
      repairing: hosp ? hosp.repairing : 0,
      leftList: hosp && Array.isArray(hosp.leftList) ? hosp.leftList : [],
      leftSec: hosp ? hosp.leftSec : 0,
      // 待修整队时长预估（四级：server durationTime / repair_time×k / 已学样本；升序，未知不进表）
      waitList: hosp && Array.isArray(hosp.waitList) ? hosp.waitList : [],
      waitUnknown: hosp ? Math.max(0, Number(hosp.waitUnknown) || 0) : 0,
      // 待修材料预估：仅时长已知（可被开修+加速链选中）的队列逐台 repair_cost 之和 + 对应台数
      material: hosp && hosp.material ? hosp.material : null,
      materialWait: hosp ? Math.max(0, Number(hosp.materialWait) || 0) : 0,
    },
    quota: cap ? cap.quotas : null,
    itemPool: itemPool,
    gold: gold,
    hospitalPrice: cap ? cap.hospitalPrice : null,
    avaVenue: !!(cap && cap.avaMode),
    capability: !!cap,
    camps: camps,
    lowerCamps: lowerCamps,
    thor: thor,
    merge: merge,
    heal: heal,
    protect: protect,
    routes: routes && Array.isArray(routes.order) ? routes.order : [],
    routesOff: off,
    serverTime: Number(now) || 0,
    ready: {
      acl: army.ready(),
      quota: !!(cap && cap.quotas),
      repairQueues: !!(
        cap &&
        cap.ok &&
        cap.venues &&
        (cap.venues.base || cap.venues.csb || cap.venues.ava)
      ),
      items: !!itemPool,
      gold: gold != null && !!cap && !!cap.hospitalPrice,
      camps: !!(camps && camps.ready),
      // 训练落点来源（活 HomeMap 或离基地快照）：缺失时 101 必失败（无双无法回城、刷新后从未进过基地）
      homeSpot: !!camp.homeReady(),
      thor: !!thor,
      merge: !!(merge && merge.srcMaxLevel > 0),
      serverTime: (Number(now) || 0) > 0,
    },
  };
}
