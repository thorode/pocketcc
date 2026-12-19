/**
 * 补员执行编排（战备坞 P5c）：把计划里 `use` 渠道的 exec 句柄变成受控发包。
 *
 * 纪律：
 *   - 只执行计划中 `status=use` 且带 `exec.train`/`merge`/`merges`/`card`/`heal` 的行；
 *     `limited/blocked` 不动。
 *   - 合成链 `exec.merges`：按计划顺序（深级在前）逐级下发材料合并；只发本拍库存凑得齐的对，
 *     更深级材料由接力轮在新快照上继续推演，绝不预支未来材料。
 *   - 训练先按营地逐兵 `101`（落点由 ACL 调游戏原生 GetFreePosForArmy），再按同一批营地
 *     `163` 整批加速；加速枚数/钻石按发单回执里的队列状态即时重算，不照抄计划数字。
 *   - 单兵时长未知（空队列营地）时先每营地下 1 单探针，按回执 proLastTime 投影整批秒数；
 *     加速池覆盖不了就用 `207` 逐实例撤销本次下出的生产单，绝不留慢队列。
 *   - 合兵源取 ACL `mergePool`（CanBattle：state=0 且 March=0）：图上实例走 `205` 批量（≤50/批），
 *     仓库实例逐对走 `218`，每个 218 的两件必须在同一驻兵仓（服务端校验；跨仓返回
 *     army_123568=士兵不在存储建筑中）；跨仓落单件不纳入可合对数。每批/每对后重读，
 *     已发实例用本地 used 集去重。
 *     已合对数按应答核账（205 取 targetIds 命中数，218 每对 suc 记 1），不按发出实例数上报。
 *     仓库对中途被拒按已合数收短回执，不把整槽判失败。
 *   - 218 的服务端不推升级：成功后必须把应答里的 targetId/armyId 经 `applyMergeUpgrade` 回写
 *     UserData（游戏 mergeArmyCallback 单 target 分支同款），否则客户端数据停在旧等级，
 *     计划重复选料、二次合兵撞 army_123537。
 *   - 兵卡渠道：先 218 合掉驻兵仓里已有的下级对（腾格），再 137 现查空位 → 232 放置
 *     （posList 为空 = 仓库优先）→ 218 合新对；仓格紧张按“放一批合一批”循环。
 *     空位不足按空位收短，落库数以应答 armies 为准；兵卡行失败不阻断后续渠道。
 *   - 重伤治疗：244 按军种全量降级，无 ids/数量；发送后等目标规格伤兵离队（推送），
 *     让同一点击的接力轮能把降级实例拿去 205/218 合兵。15s 内同军种不二次发包（推送滞后防呆）。
 *   - 一次点击内自动接力：本轮执行完仍有缺口且本轮有实际进展时，重新装配快照与计划
 *     再跑一轮，让合兵释放的仓库格、训练清空的队列在同一点击内被用上；无进展、
 *     快照未更新、缺口已覆盖或业务拒绝即停，不设轮数/时长上限。
 *   - 任一业务拒绝即停本槽剩余渠道（docs/feat-war-dock-p5.md §7），不自动重试。
 */
import {
  cooldownGoldCost,
  parseCooldownPrice,
  pickSpeedItem,
} from '../../../../../core/repair-math.js';
import {
  CMD_ARMY_BATCH_MERGE,
  CMD_ARMY_CANCEL_PRODUCE,
  CMD_ARMY_WAREHOUSE_MERGE,
  CMD_AUTO_DOWN_ALL_ARMY,
  CMD_BAG_ARMY_BATCH_PUT,
  CMD_BUILD_ORDER,
  CMD_GET_GLORIOUS_WORLD_TRAINING,
  CMD_GET_WAREHOUSE_INFO,
  CMD_IMMEDIATELY_GLORIOUS_WORLD_TRAINING,
  CMD_START_GLORIOUS_WORLD_TRAINING,
  CMD_TRAIN_SPEED_BY_BUILDS,
} from '../../constants.js';
import {
  MERGE_BATCH_MAX,
  buildCardPlace,
  buildHealAll,
  buildMerge,
  buildOrder,
  buildSpeedByGold,
  buildSpeedByItem,
  buildThorImmediate,
  buildThorStart,
  buildWarehouseInfo,
  buildWarehouseMerge,
} from './payloads.js';
import { learnUnitTime } from '../unit-time.js';

/** @type {number} 合兵等待新实例上账的轮询间隔（毫秒） */
const MERGE_WAIT_MS = 400;
/** @type {number} 训练后等待 101/163 实例上账的总窗口（毫秒）；真机推送可能滞后数秒 */
const MERGE_WAIT_MAX_MS = 12000;
/** @type {number} 已有部分实例上账后，连续无新增源的退出窗口（毫秒） */
const MERGE_IDLE_MAX_MS = 4000;
/** @type {number} 开箱后 218 逐对之间的最小间隔（毫秒，避免连发） */
const CARD_MERGE_GAP_MS = 150;
/** @type {number} 兵卡行单次执行内「放置→合兵」最多批次（仓格腾挪需要多轮；缺口留给接力） */
const CARD_BATCH_MAX = 6;
/** @type {number} 244 治疗后等待伤兵离队（推送/本地态更新）的总窗口（毫秒） */
const HEAL_WAIT_MS = 8000;
/** @type {number} 244 治疗后伤兵计数轮询间隔（毫秒） */
const HEAL_POLL_MS = 400;
/** @type {number} 同军种 244 本地抑制窗口（毫秒）：推送滞后时避免接力轮/重复点击二次发包 */
const HEAL_SUPPRESS_MS = 15000;
/** @type {number} 雷神即时完成落地等待窗口（毫秒；4184/4186 成功即推 State0 实例） */
const THOR_WAIT_MS = 8000;
/** @type {number} 雷神落地轮询间隔（毫秒） */
const THOR_POLL_MS = 400;

/** @type {Object<number,number>} 军种 → 最近一次 244 发包时间（毫秒） */
const healSentAt = Object.create(null);

/**
 * armyId → ARMY 等级。单兵建造时长只和等级相关，配置缺失时不学习（回 0）。
 * @param {number} armyId 兵种规格 id
 * @param {object} deps 只读依赖（armyApi.spec）
 * @returns {number}
 */
function levelOfArmy(armyId, deps) {
  var api = deps && deps.armyApi;
  var sp = api && typeof api.spec === 'function' ? api.spec(Number(armyId) || 0) : null;
  return sp ? Number(sp.level) || 0 : 0;
}

function fail(reason, code) {
  return { ok: false, reason: reason || '业务拒绝', code: code == null ? -1 : code };
}

function okRes(extra) {
  return Object.assign({ ok: true }, extra || {});
}

/** 中断令牌：deps.abort.aborted 为真即停发新包、按已完成部分收尾（已发出的包不回滚）。 */
function aborted(deps) {
  return !!(deps && deps.abort && deps.abort.aborted);
}

/** 本次执行实际消耗容器（训练资源 / 加速道具 / 钻石；itemNames 仅用于展示） */
function emptySpend() {
  return {
    res: Object.create(null),
    items: Object.create(null),
    itemNames: Object.create(null),
    gold: 0,
  };
}

/**
 * 训练资源消耗（下达兵数 × 单兵金币/油）。
 * @param {Array<object>} groups 营地分组（含 units/coinPer/oilPer）
 * @returns {{res:Object<string,number>, items:Object<string,number>, gold:number}}
 */
function trainSpend(groups) {
  var sp = emptySpend();
  var coin = 0;
  var oil = 0;
  for (var i = 0; i < groups.length; i++) {
    var g = groups[i];
    coin += g.units * g.coinPer;
    oil += g.units * g.oilPer;
  }
  if (coin > 0) sp.res.coin = coin;
  if (oil > 0) sp.res.oil = oil;
  return sp;
}

/**
 * 合并两份消耗（就地累加到 total）。
 * @param {object} total 汇总
 * @param {object|null} part 本次
 */
function addSpend(total, part) {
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
}

/** 应答业务载荷（sendGuarded 的 Ret.data 对 V1 可能是 JSON 串，也可能是已解析对象）。 */
function retData(ret) {
  var d = ret && ret.data;
  if (typeof d === 'string') {
    try {
      return JSON.parse(d);
    } catch (e) {
      return null;
    }
  }
  return d || null;
}

async function sendOne(net, cmd, body, deps, opts) {
  return net.sendGuarded(
    cmd,
    body,
    Object.assign(
      {
        onError: function (err, c) {
          if (deps && deps.log)
            deps.log.warn('war-dock exec send failed. cmd=%d;err=%s', c, err && err.message);
        },
      },
      opts || {},
    ),
  );
}

function findCamp(snap, id) {
  var list = snap && snap.list;
  if (!Array.isArray(list)) return null;
  for (var i = 0; i < list.length; i++) {
    if (list[i] && String(list[i].id) === String(id)) return list[i];
  }
  return null;
}

/**
 * 发单回执 building → 该营地当前队列剩余秒（SpeedCDPanel.getArmyCurCD 口径：
 * 首兵 ProductTime-ServerTime，其余每兵 proLastTime）。
 * @param {object|null} b 101 应答 building
 * @param {object|null} fresh 发单后重读的营地快照
 * @param {number} now 服务器秒
 * @returns {{count:number, first:number, per:number, sec:number}}
 */
function queueLeftOf(b, fresh, now) {
  var cur = b && b.curProductNum != null ? Math.max(0, Number(b.curProductNum) || 0) : -1;
  if (!(cur >= 0)) cur = fresh ? Math.max(0, Number(fresh.cur) || 0) : 0;
  if (!(cur > 0)) return { count: 0, first: 0, per: 0, sec: 0 };
  var per =
    b && Number(b.proLastTime) > 0
      ? Number(b.proLastTime)
      : Math.max(0, Number(fresh && fresh.totalTime) || 0);
  var pt = b && Number(b.proTime) > 0 ? Number(b.proTime) : Number(fresh && fresh.productTime) || 0;
  var first = pt > 0 && now > 0 ? Math.max(0, pt - now) : 0;
  return { count: cur, first: first, per: per, sec: first + Math.max(0, cur - 1) * per };
}

/**
 * 加速池预检：整批队列秒数能否被道具/钻石整批覆盖。
 * @param {string} mode 'item' | 'gold'
 * @param {object|null} snap 首个营地 ACL 快照（取 speedItem/speedItems/cooldownPriceRaw/gold）
 * @param {number} totalSec 整批队列剩余秒数
 * @param {Array<{first:number, per:number, count:number}>} parts 逐营地队列拆解（金币计价按兵数累计）
 * @returns {{ok:boolean, reason?:string, n?:number, itemId?:number, itemName?:string, cost?:number}}
 */
function checkPool(mode, snap, totalSec, parts) {
  if (mode === 'item') {
    var items =
      snap && Array.isArray(snap.speedItems) && snap.speedItems.length
        ? snap.speedItems
        : snap && snap.speedItem
          ? [snap.speedItem]
          : [];
    var pick = totalSec > 0 ? pickSpeedItem(items, totalSec) : null;
    if (totalSec <= 0 && items.length) {
      pick = { itemId: Number(items[0].itemId) || 0, count: 0, name: items[0].name };
    }
    if (!pick) return { ok: false, reason: '训练加速道具不足' };
    return { ok: true, n: pick.count, itemId: pick.itemId, itemName: pick.name };
  }
  var price = parseCooldownPrice(snap && snap.cooldownPriceRaw);
  if (!price) return { ok: false, reason: '钻石价目未就绪' };
  var cost = 0;
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (!p || !(p.count > 0)) continue;
    cost += cooldownGoldCost(p.first, price);
    for (var m = 1; m < p.count; m++) cost += cooldownGoldCost(p.per, price);
  }
  var gold = snap ? snap.gold : null;
  if (gold == null || cost > Number(gold)) return { ok: false, reason: '钻石不足' };
  return { ok: true, cost: cost };
}

/**
 * 训练渠道执行：逐兵 101 → （如有排队）163 道具/金币整批加速。
 * 单兵时长未知时先探针 1 单/营地估整批，池不够则 207 撤销本次全部生产单。
 * @param {object} net ctx.net
 * @param {{mode:string, byCamp:Array<object>, timeUnknown?:boolean, itemId?:number, itemCount?:number}} spec exec.train
 * @param {{campApi:object, armyApi:object, now:number, log:object, wait?:function}} deps 只读依赖
 * @returns {Promise<{ok:boolean, reason?:string, code?:number}>}
 */
export async function runTrain(net, spec, deps) {
  if (!net || typeof net.sendGuarded !== 'function') return fail('网络未就绪');
  var mode = spec && spec.mode;
  var byCamp = spec && Array.isArray(spec.byCamp) ? spec.byCamp : [];
  if (!byCamp.length) return fail('训练营地未就绪');
  if (mode !== 'free' && mode !== 'item' && mode !== 'gold') return fail('未知训练方式');
  // 训练渠道按渠道原子：一旦开始下单就必须把 163 加速发完（不留慢队列）；
  // 中断只在开跑前与免费即时段（每单即完成）生效，排队/加速段的打断发生在渠道之间。
  if (aborted(deps)) return okRes({ trained: 0, short: true, aborted: true });
  if (
    deps &&
    deps.campApi &&
    typeof deps.campApi.homeReady === 'function' &&
    !deps.campApi.homeReady()
  ) {
    return fail('主城占位数据未就绪：请稍候片刻再试');
  }

  var occupied = (deps && deps.trainOccupied) || [];
  var groups = [];
  var snaps = Object.create(null);
  var campIds = [];
  for (var i = 0; i < byCamp.length; i++) {
    var e = byCamp[i];
    var units = Math.max(0, Math.floor(Number(e && e.units) || 0));
    if (!units) continue;
    var armyId = Number(e.armyId) || 0;
    var snap = deps.campApi.forArmy(armyId);
    var camp = findCamp(snap, e.id);
    if (!camp) return fail('营地已变化');
    if (!(Number(camp.pos) > 0)) return fail('营地位置未就绪');
    var cid = String(camp.id);
    if (campIds.indexOf(cid) < 0) campIds.push(cid);
    snaps[cid] = { snap: snap, armyId: armyId };
    var g = {
      id: cid,
      armyId: armyId,
      units: units,
      coinPer: Math.max(0, Number(camp.produceCoin) || 0),
      oilPer: Math.max(0, Number(camp.produceOil) || 0),
      targets: [],
      ack: null,
      before: Object.create(null),
    };
    var qids = Array.isArray(camp.queueIds) ? camp.queueIds : [];
    for (var qi = 0; qi < qids.length; qi++) g.before[String(qids[qi])] = 1;
    for (var u = 0; u < units; u++) {
      var spot = deps.campApi.freePos(Number(camp.pos), armyId, occupied);
      if (!spot) return fail('无可用落兵点');
      g.targets.push({ campId: cid, x: spot.x, y: spot.y });
    }
    groups.push(g);
  }
  // 只加速、不下单的在产营地（计划已把旧队列兵计入供给）：并进 campIds 一起 163 扫掉
  var sweep = spec && Array.isArray(spec.sweep) ? spec.sweep : [];
  for (var sw = 0; sw < sweep.length; sw++) {
    var se = sweep[sw];
    var sid = se && se.id != null ? String(se.id) : '';
    var said = Number(se && se.armyId) || 0;
    if (!sid || !(said > 0) || campIds.indexOf(sid) >= 0) continue;
    var ssnap = deps.campApi.forArmy(said);
    var scamp = findCamp(ssnap, sid);
    if (!scamp) continue;
    var sqids = Array.isArray(scamp.queueIds) ? scamp.queueIds : [];
    var sg = {
      id: sid,
      armyId: said,
      units: 0,
      coinPer: 0,
      oilPer: 0,
      targets: [],
      ack: null,
      before: Object.create(null),
    };
    for (var sqi = 0; sqi < sqids.length; sqi++) sg.before[String(sqids[sqi])] = 1;
    campIds.push(sid);
    snaps[sid] = { snap: ssnap, armyId: said };
    groups.push(sg);
  }
  if (!groups.length) return fail('训练数量为 0');
  var trainedTotal = 0;
  for (var tn = 0; tn < groups.length; tn++) trainedTotal += groups[tn].units;
  if (!trainedTotal) return fail('训练数量为 0');
  // 时长未知分支可能按加速池裁剪批次，回执数量以裁剪后的 groups 为准
  function trainedNow() {
    var n = 0;
    for (var t = 0; t < groups.length; t++) n += groups[t].units;
    return n;
  }
  // 已服务端受理的下单数：逐单播给进度条，否则 55 连发要等全部下完才跳一次
  // （20261214 真机：气泡在 12s 执行里一直停在 0% 或直接顶到 100%）
  var ordered = 0;
  function emitOrdered() {
    ordered++;
    if (typeof deps.onTrainLive === 'function') deps.onTrainLive(ordered);
  }

  // 本次下出的生产实例（按营地），用于池不足时 207 撤销。
  // 实例 id 是 int64（服务器 JSON 已字符串化），全程保持字符串：Number() 超 2^53 丢精度后 207 必被拒。
  var created = Object.create(null);
  function noteAck(g, b) {
    if (!b) return;
    g.ack = b;
    // 空队列营地没有 totalTime，只有下单回执才带 proLastTime；记住它供后续计划预估算
    learnUnitTime(levelOfArmy(g.armyId, deps), b.proLastTime);
    var ids = Array.isArray(b.productIds) ? b.productIds : [];
    var set = created[g.id] || (created[g.id] = Object.create(null));
    for (var k = 0; k < ids.length; k++) {
      var id = ids[k] == null ? '' : String(ids[k]);
      if (id && id !== '0' && !g.before[id]) set[id] = 1;
    }
  }
  async function sendOrder(t) {
    var ret = await sendOne(net, CMD_BUILD_ORDER, buildOrder(t.campId, t.x, t.y), deps);
    if (!ret || !ret.ok) return { ok: false, code: ret && ret.code };
    var d = retData(ret);
    return { ok: true, b: (d && d.building) || null };
  }
  async function cancelCreated(why) {
    for (var c in created) {
      var set = created[c];
      for (var id in set) {
        var r = await sendOne(net, CMD_ARMY_CANCEL_PRODUCE, { buildingid: c, armyid: id }, deps);
        if (!r || !r.ok) {
          if (deps && deps.log) {
            deps.log.warn(
              'war-dock cancel produce failed. camp=%s;army=%s;why=%s;code=%s',
              c,
              id,
              why,
              r && r.code,
            );
          }
        }
      }
    }
  }
  function groupOf(cid) {
    for (var k = 0; k < groups.length; k++) if (groups[k].id === cid) return groups[k];
    return null;
  }
  // 注意取「兵种快照根」而不是单条营地：checkPool 需要 speedItem/cooldownPriceRaw/gold
  function freshSnapOf() {
    var meta = snaps[campIds[0]];
    return deps.campApi.forArmy(meta.armyId);
  }

  var now = Number(deps.now) || 0;

  if (mode === 'free') {
    var freeDone = 0;
    for (var f = 0; f < groups.length; f++) {
      var gf = groups[f];
      for (var ft = 0; ft < gf.targets.length; ft++) {
        if (aborted(deps)) return okRes({ trained: freeDone, short: true, aborted: true });
        var rf = await sendOrder(gf.targets[ft]);
        if (!rf.ok) {
          await cancelCreated('free order rejected');
          return fail('训练下单被拒绝', rf.code);
        }
        noteAck(gf, rf.b);
        freeDone++;
        if (typeof deps.onTrainLive === 'function') deps.onTrainLive(freeDone);
        if (!rf.b || Number(rf.b.curProductNum) > 0) {
          await cancelCreated('free not instant');
          return fail('免费立即完成未生效');
        }
      }
    }
    return okRes({ trained: trainedNow(), cost: trainSpend(groups) });
  }

  if (mode === 'item' || mode === 'gold') {
    // 付费段一律先探针：单兵时长只认服务端回执 proLastTime（不同账号差异大，
    // 计划侧不再以历史学习值/8h 默认承诺时长与消耗），池覆盖不了就裁剪/撤单。
    // 每营地先下 1 单，用回执 proLastTime 投影整批秒数；
    // 池覆盖不了全部计划兵数时按「能整批覆盖的最大批次」裁剪，而不是整单撤销。
    var proj = Object.create(null);
    var probeGroups = [];
    for (var p = 0; p < groups.length; p++) {
      var gp = groups[p];
      if (!(gp.units > 0)) continue; // 只加速的在产营地没有下单目标
      var rp = await sendOrder(gp.targets[0]);
      if (!rp.ok) {
        await cancelCreated('probe rejected');
        return fail('训练下单被拒绝', rp.code);
      }
      noteAck(gp, rp.b);
      emitOrdered();
      var cur =
        rp.b && rp.b.curProductNum != null ? Math.max(0, Number(rp.b.curProductNum) || 0) : 0;
      var per = rp.b && Number(rp.b.proLastTime) > 0 ? Number(rp.b.proLastTime) : 0;
      var pt = rp.b && Number(rp.b.proTime) > 0 ? Number(rp.b.proTime) : 0;
      if (cur > 0 && !(per > 0)) {
        await cancelCreated('no timing ack');
        return fail('单兵时长回执缺失');
      }
      var first = cur > 0 && pt > 0 && now > 0 ? Math.max(0, pt - now) : 0;
      proj[gp.id] = { first: first, per: per, count: 1, camp: gp };
      probeGroups.push(gp);
    }
    // 只加速的在产营地固定计入池闸：它们的旧队列同样由本次 163 一并完成
    var fixedParts = [];
    for (var ps = 0; ps < groups.length; ps++) {
      var gs = groups[ps];
      if (gs.units > 0) continue;
      var fs = findCamp(deps.campApi.forArmy(gs.armyId), gs.id);
      var qs = queueLeftOf(null, fs, now);
      if (qs.sec > 0) fixedParts.push({ first: qs.first, per: qs.per, count: qs.count });
    }
    function batchCover() {
      var sec = 0;
      var parts = fixedParts.slice();
      for (var i = 0; i < probeGroups.length; i++) {
        var e = proj[probeGroups[i].id];
        var s = e.count > 0 ? e.first + Math.max(0, e.count - 1) * e.per : 0;
        sec += s;
        parts.push({ first: e.first, per: e.per, count: e.count });
      }
      return { sec: sec, parts: parts };
    }
    var accSnap0 = freshSnapOf();
    var full = false;
    while (!full) {
      full = true;
      for (var gi = 0; gi < probeGroups.length; gi++) {
        var pg = probeGroups[gi];
        var pe = proj[pg.id];
        if (pe.count >= pg.units) continue;
        pe.count++;
        var trial = batchCover();
        if (checkPool(mode, accSnap0, trial.sec, trial.parts).ok) {
          full = false;
        } else {
          pe.count--;
        }
      }
    }
    var trimmed = 0;
    for (var pk = 0; pk < probeGroups.length; pk++) {
      var tg = probeGroups[pk];
      var keep = proj[tg.id].count;
      if (keep < tg.units) {
        trimmed += tg.units - keep;
        tg.units = keep;
        tg.targets = tg.targets.slice(0, keep);
      }
    }
    if (trimmed > 0 && deps.log) {
      deps.log.info('war-dock train trim. mode=%s;trimmed=%s', mode, trimmed);
    }
    var gate = checkPool(mode, accSnap0, batchCover().sec, batchCover().parts);
    if (!gate.ok) {
      await cancelCreated('pool insufficient');
      return fail(gate.reason);
    }
    for (var p2 = 0; p2 < groups.length; p2++) {
      var gp2 = groups[p2];
      for (var t2 = 1; t2 < gp2.targets.length; t2++) {
        var r2 = await sendOrder(gp2.targets[t2]);
        if (!r2.ok) {
          await cancelCreated('order rejected');
          return fail('训练下单被拒绝', r2.code);
        }
        noteAck(gp2, r2.b);
        emitOrdered();
      }
    }
  } else {
    for (var c0 = 0; c0 < groups.length; c0++) {
      var gc = groups[c0];
      for (var tc = 0; tc < gc.targets.length; tc++) {
        var rc = await sendOrder(gc.targets[tc]);
        if (!rc.ok) {
          await cancelCreated('order rejected');
          return fail('训练下单被拒绝', rc.code);
        }
        noteAck(gc, rc.b);
        emitOrdered();
      }
    }
  }

  // 下单完毕（加速等待前）先把本渠道已下达兵数播给进度条：加速/等待推送阶段不再静止
  if (typeof deps.onTrainLive === 'function') deps.onTrainLive(trainedNow());

  var queued = [];
  var totalSec = 0;
  for (var c = 0; c < campIds.length; c++) {
    var cidQ = campIds[c];
    var meta = snaps[cidQ];
    var gq = groupOf(cidQ);
    var fresh = findCamp(deps.campApi.forArmy(meta.armyId), cidQ);
    if (fresh && Number(fresh.totalTime) > 0)
      learnUnitTime(levelOfArmy(meta.armyId, deps), fresh.totalTime);
    var q = queueLeftOf(gq && gq.ack, fresh, now);
    if (q.sec > 0) {
      queued.push({ id: cidQ, q: q });
      totalSec += q.sec;
    }
  }
  if (totalSec <= 0) return okRes({ trained: trainedNow(), cost: trainSpend(groups) });

  var parts = [];
  var accelIds = [];
  for (var pq = 0; pq < queued.length; pq++) {
    parts.push({ first: queued[pq].q.first, per: queued[pq].q.per, count: queued[pq].q.count });
    accelIds.push(queued[pq].id);
  }
  var accSnap = freshSnapOf();
  var gate2 = checkPool(mode, accSnap, totalSec, parts);
  if (!gate2.ok) {
    await cancelCreated('pool insufficient (post)');
    return fail(gate2.reason);
  }
  var spend = trainSpend(groups);
  if (mode === 'item') {
    var r1 = await sendOne(
      net,
      CMD_TRAIN_SPEED_BY_BUILDS,
      buildSpeedByItem(accelIds, gate2.itemId, gate2.n),
      deps,
    );
    if (!r1 || !r1.ok) return fail('训练道具加速被拒绝', r1 && r1.code);
    spend.items[gate2.itemId] = gate2.n;
    if (gate2.itemName) spend.itemNames[gate2.itemId] = gate2.itemName;
    return okRes({ trained: trainedNow(), cost: spend });
  }
  var r2g = await sendOne(net, CMD_TRAIN_SPEED_BY_BUILDS, buildSpeedByGold(accelIds), deps);
  if (!r2g || !r2g.ok) return fail('训练钻石加速被拒绝', r2g && r2g.code);
  spend.gold = Number(gate2.cost) || 0;
  return okRes({ trained: trainedNow(), cost: spend });
}

/**
 * 一键治疗重伤（244）：按军种全量，服务端无 ids/数量参数；成功后等目标规格伤兵离队。
 * 244 成功回执不带部队列表，治疗落地只靠推送更新 State——等到伤兵计数下降，
 * 同一次点击的接力轮才能把降级出来的低一级实例拿去合兵。
 * @param {object} net ctx.net
 * @param {{armyType:number, ref:number}} spec exec.heal
 * @param {object} deps 只读依赖（armyApi/log/wait）
 * @returns {Promise<{ok:boolean, reason?:string, code?:number, healed?:number, pending?:boolean}>}
 */
export async function runHeal(net, spec, deps) {
  if (!net || typeof net.sendGuarded !== 'function') return fail('网络未就绪');
  var armyType = Number(spec && spec.armyType) || 0;
  var ref = Number(spec && spec.ref) || 0;
  var api = deps && deps.armyApi;
  if (!(armyType > 0) || !(ref > 0)) return fail('治疗参数缺失');
  if (!api || typeof api.states !== 'function') return fail('兵种数据未就绪');
  var before = Math.max(0, Number(api.states(ref).hurt) || 0);
  if (!(before > 0)) return okRes({ healed: 0 });
  var now = Date.now();
  if (healSentAt[armyType] && now - healSentAt[armyType] < HEAL_SUPPRESS_MS) {
    return okRes({ healed: 0, pending: true });
  }
  // 244 是 NRequestIdV2 命令，必须走 sendPBV2：V1 send 会被服务器当坏包断链
  // （dashcam 20261213 实证：send 发出后无应答，客户端 6 连重登）
  var ret = await sendOne(net, CMD_AUTO_DOWN_ALL_ARMY, buildHealAll(armyType), deps, {
    protocol: 'sendPBV2',
  });
  if (!ret || !ret.ok) return fail('重伤治疗被拒绝', ret && ret.code);
  healSentAt[armyType] = now;
  var waitFn = typeof deps.wait === 'function' ? deps.wait : null;
  var deadline = Date.now() + HEAL_WAIT_MS;
  var after = before;
  while (Date.now() < deadline) {
    after = Math.max(0, Number(api.states(ref).hurt) || 0);
    if (after < before) break;
    if (aborted(deps)) break;
    if (!waitFn) break;
    await waitFn(HEAL_POLL_MS);
  }
  var healed = Math.max(0, before - after);
  if (deps && deps.log) {
    deps.log.info(
      'war-dock heal down. type=%s;ref=%s;before=%s;after=%s',
      armyType,
      ref,
      before,
      after,
    );
  }
  return okRes({ healed: healed, pending: healed <= 0 });
}

/**
 * 4187 雷神特训队列全量 → 目标军种是否有排队实例。
 * list[]={t,id,st,et,cSt,cEt,ids[]}：t=军种（101/201/301），ids=队列部队实例；
 * 归属不明的非空队列保守按「有队列」处理（宁可不发，也不把余量送进慢队列）。
 * @param {object} net ctx.net
 * @param {number} armyType 目标雷神军种
 * @param {object} deps 只读依赖
 * @returns {Promise<{ok:boolean, queued?:boolean, reason?:string, code?:number}>}
 */
async function readThorQueued(net, armyType, deps) {
  var ret = await sendOne(
    net,
    CMD_GET_GLORIOUS_WORLD_TRAINING,
    { header: {}, getGloriousWorldTraining: {} },
    deps,
    { protocol: 'sendPB' },
  );
  if (!ret || !ret.ok)
    return { ok: false, reason: '雷神特训队列读取被拒绝', code: ret && ret.code };
  var d = retData(ret);
  var sub = d && d.getGloriousWorldTraining;
  var list = sub && Array.isArray(sub.list) ? sub.list : d && Array.isArray(d.list) ? d.list : [];
  var unknown = false;
  for (var i = 0; i < list.length; i++) {
    var e = list[i];
    if (!e || !Array.isArray(e.ids) || !e.ids.length) continue;
    var t = Number(e.t);
    if (t === armyType) return { ok: true, queued: true };
    if (!(t > 0)) unknown = true;
  }
  return { ok: true, queued: unknown };
}

/**
 * 雷神特训执行：4187 预检队列 → 4184 免费即时 / 4186 钻石即时（按批量上限分批）。
 *
 * - 有队列（目标军种）时 4184 会转入 ~82 分钟慢队列、4186 会被拒：直接按收短跳过。
 * - 成功后等目标规格可战计数上升（即时完成会推 State0 实例）；不足则再查 4187 判慢队列，
 *   已发出的包不回滚，资源按已受理兵数记账。
 * - 免费次数由服务端自动扣减；次数不足的余量会进慢队列，因此计划侧只在今日次数已观测时排 4184。
 * @param {object} net ctx.net
 * @param {{mode:string, rowId:number, outArmyId:number, num:number, timeSec:number,
 *   batchMax:number, res:Array<{type:number,amount:number}>, ratio:number}} spec exec.thor
 * @param {{armyApi:object, log:object, wait?:function, abort?:object}} deps 只读依赖
 * @returns {Promise<{ok:boolean, reason?:string, code?:number, trained?:number, short?:boolean,
 *   aborted?:boolean, queued?:boolean, cost?:object}>}
 */
export async function runThor(net, spec, deps) {
  if (!net || typeof net.sendGuarded !== 'function') return fail('网络未就绪');
  var mode = spec && spec.mode;
  var rowId = Number(spec && spec.rowId) || 0;
  var outArmyId = Number(spec && spec.outArmyId) || 0;
  var num = Math.max(0, Math.floor(Number(spec && spec.num) || 0));
  var batchMax = Math.max(1, Math.floor(Number(spec && spec.batchMax) || num || 1));
  var timeSec = Math.max(0, Number(spec && spec.timeSec) || 0);
  var ratio = Math.max(0.0001, Number(spec && spec.ratio) || 1);
  var resList = Array.isArray(spec && spec.res) ? spec.res : [];
  if (!(rowId > 0) || !(outArmyId > 0) || !(num > 0)) return fail('雷神特训参数缺失');
  if (mode !== 'free' && mode !== 'gold') return fail('未知雷神特训方式');
  var api = deps && deps.armyApi;
  if (!api || typeof api.states !== 'function') return fail('兵种数据未就绪');
  if (aborted(deps)) return okRes({ trained: 0, short: true, aborted: true });

  var sp = typeof api.spec === 'function' ? api.spec(outArmyId) : null;
  var armyType = Number(sp && sp.type) || 0;
  var q0 = await readThorQueued(net, armyType, deps);
  if (!q0.ok) return fail(q0.reason, q0.code);
  if (q0.queued) {
    if (deps && deps.log) {
      deps.log.info('war-dock thor queue busy. army=%s;mode=%s', outArmyId, mode);
    }
    return okRes({ trained: 0, short: true, queued: true });
  }

  var before = Math.max(0, Number(api.states(outArmyId).combat) || 0);
  var sent = 0;
  var abortedMid = false;
  for (var left = num; left > 0; left -= batchMax) {
    if (aborted(deps)) {
      abortedMid = true;
      break;
    }
    var b = Math.min(batchMax, left);
    var ret = await sendOne(
      net,
      mode === 'free' ? CMD_START_GLORIOUS_WORLD_TRAINING : CMD_IMMEDIATELY_GLORIOUS_WORLD_TRAINING,
      mode === 'free' ? buildThorStart(rowId, b) : buildThorImmediate(rowId, b),
      deps,
      { protocol: 'sendPB' },
    );
    if (!ret || !ret.ok) {
      if (sent > 0) {
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock thor send refused. army=%s;mode=%s;sent=%s;code=%s',
            outArmyId,
            mode,
            sent,
            ret && ret.code,
          );
        }
        break;
      }
      return fail(mode === 'free' ? '雷神特训开训被拒绝' : '雷神钻石即时被拒绝', ret && ret.code);
    }
    sent += b;
  }
  if (!(sent > 0)) return okRes({ trained: 0, short: true, aborted: abortedMid });

  // 落地等待：即时完成立即推 State0 实例（warehouse/地图都计入 combat）
  var waitFn = typeof deps.wait === 'function' ? deps.wait : null;
  var deadline = Date.now() + THOR_WAIT_MS;
  var after;
  var more = true;
  while (more) {
    after = Math.max(0, Number(api.states(outArmyId).combat) || 0);
    if (after - before >= sent) break;
    if (aborted(deps) || !waitFn || Date.now() >= deadline) break;
    await waitFn(THOR_POLL_MS);
  }
  var landed = Math.min(sent, Math.max(0, after - before));
  var queued = false;
  if (landed < sent) {
    var q1 = await readThorQueued(net, armyType, deps);
    queued = !!(q1.ok && q1.queued);
  }

  // 资源按已受理兵数记账（下单即扣，余量进队列也不退）；钻石按已发批次逐批计价
  var spend = emptySpend();
  for (var r = 0; r < resList.length; r++) {
    var type = Number(resList[r] && resList[r].type) || 0;
    var amount = Math.max(0, Number(resList[r] && resList[r].amount) || 0);
    if (type > 0 && amount > 0) spend.res[type] = (spend.res[type] || 0) + amount * sent;
  }
  if (mode === 'gold') {
    var leftGold = sent;
    var gCost = 0;
    while (leftGold > 0) {
      var gb = Math.min(batchMax, leftGold);
      gCost += Math.ceil(Math.ceil((timeSec * gb) / 60) * ratio);
      leftGold -= gb;
    }
    spend.gold = gCost;
  }
  if (deps && deps.log) {
    deps.log.info(
      'war-dock thor done. army=%s;mode=%s;sent=%s;landed=%s;queued=%s;gold=%s',
      outArmyId,
      mode,
      sent,
      landed,
      queued,
      spend.gold,
    );
  }
  return okRes({
    trained: landed,
    cost: spend,
    short: landed < sent || abortedMid || queued,
    aborted: abortedMid,
    queued: queued,
  });
}

/**
 * 驻兵仓空位（BagBatchPutArmy 同款）：逐仓 137 取 latticeNum，减去 WarehouseId 占用。
 * @param {object} net ctx.net
 * @param {Array<{id:string}>} buildings 同军种驻兵仓建筑实例
 * @param {object} deps 只读依赖（armyApi/log）
 * @returns {Promise<{ok:boolean, free?:number, reason?:string}>}
 */
async function readWarehouseFree(net, buildings, deps) {
  var free = 0;
  for (var i = 0; i < buildings.length; i++) {
    var b = buildings[i];
    var ret = await sendOne(net, CMD_GET_WAREHOUSE_INFO, buildWarehouseInfo(b.id), deps);
    if (!ret || !ret.ok) return { ok: false, reason: '驻兵仓容量读取被拒绝' };
    var d = retData(ret);
    if (!d || d.latticeNum == null) return { ok: false, reason: '驻兵仓容量未就绪' };
    var occ;
    try {
      occ = Number(deps.armyApi.warehouseOccupancy(b.id)) || 0;
    } catch (e) {
      occ = 0;
    }
    free += Math.max(0, Number(d.latticeNum) - occ);
  }
  return { ok: true, free: free };
}

/**
 * 兵卡渠道执行：先合驻兵仓里已有的下级对（218）腾格并计入覆盖，
 * 再 137 查空位 → 232 放置（posList 为空，仓库优先）→ 218 逐对合新对（须同仓），
 * 仓格紧张时按「放置→合兵」小批循环，直到对数补齐/卡用完/仓满。
 *
 * 空位不足时按空位收短（不多发、不落地图）；应答 armies 为实际落库实例，缺/空即未落成。
 * 合兵复用 runMerge（含 218 应答回写 applyMergeUpgrade），新放置的对进入 afterPlace 等待窗口。
 * @param {object} net ctx.net
 * @param {{armyId:number, num:number, merge?:{srcArmyId:number, pairs:number, existing?:number}}} spec exec.card
 * @param {object} deps 只读依赖（armyApi/log/wait）
 * @returns {Promise<{ok:boolean, reason?:string, code?:number, placed?:number, merged?:number, mergePlanned?:number, short?:boolean}>}
 */
export async function runCard(net, spec, deps) {
  if (!net || typeof net.sendGuarded !== 'function') return fail('网络未就绪');
  var armyId = Number(spec && spec.armyId) || 0;
  var want = Math.max(0, Math.floor(Number(spec && spec.num) || 0));
  var merge = spec && spec.merge;
  var src = Number(merge && merge.srcArmyId) || armyId;
  var planned = Math.max(0, Math.floor(Number(merge && merge.pairs) || 0));
  var existing = Math.min(planned, Math.max(0, Math.floor(Number(merge && merge.existing) || 0)));
  if (!(src > 0) || (!(want > 0) && !(planned > 0))) return fail('兵卡参数缺失');
  var api = deps && deps.armyApi;
  if (!api || typeof api.warehouseBuildings !== 'function') return fail('兵卡数据未就绪');

  var placed = 0;
  var merged = 0;
  // 本行两次 218 必须共用已用实例集，否则先合掉的对会被再选一次
  var mDeps =
    deps && deps.mergeUsed ? deps : Object.assign({}, deps, { mergeUsed: Object.create(null) });
  /** 本渠道已落地数（开箱张数 + 合兵对数）播给进度条 */
  function live() {
    if (typeof deps.onCardLive === 'function') deps.onCardLive({ placed: placed, merged: merged });
  }
  /**
   * 内层 218 的逐对回调要折算到本行累计：runMerge 报的是它本次调用内的 done，
   * 开箱行前面已合掉的 existing 对不在其中。
   * @param {number} baseMerged 调用前本行已合对数
   * @returns {object}
   */
  function mergeDepsFor(baseMerged) {
    if (typeof deps.onCardLive !== 'function') return mDeps;
    return Object.assign({}, mDeps, {
      onMergeLive: function (n) {
        deps.onCardLive({ placed: placed, merged: baseMerged + Math.max(0, Number(n) || 0) });
      },
    });
  }

  // 1) 仓内已有的下级对先合：立即腾格并计入覆盖；图上的实例留给 merge 渠道（205）
  if (existing > 0) {
    var rex = await runMerge(
      net,
      { srcArmyId: src, pairs: existing, warehouseOnly: true },
      mergeDepsFor(merged),
    );
    if (!rex || !rex.ok) return fail((rex && rex.reason) || '合兵被拒绝', rex && rex.code);
    merged += Number(rex.merged) || 0;
    live();
  }

  // 2) 按剩余对数开箱：空位不足就放一批合一批，合掉的格子腾出来继续放
  var cardCap = want;
  var blocked = '';
  for (var iter = 0; iter < CARD_BATCH_MAX; iter++) {
    if (aborted(deps)) {
      return okRes({
        placed: placed,
        merged: merged,
        mergePlanned: planned,
        short: true,
        aborted: true,
      });
    }
    if (!(cardCap > 0)) break;
    var pairsLeft = planned - merged;
    if (planned > 0 && !(pairsLeft > 0)) break;
    var buildings = api.warehouseBuildings(armyId);
    if (!Array.isArray(buildings) || !buildings.length) {
      blocked = '该军种驻兵仓未就绪';
      break;
    }
    var cap = await readWarehouseFree(net, buildings, deps);
    if (!cap.ok) {
      blocked = cap.reason || '驻兵仓容量未就绪';
      break;
    }
    var needCards = planned > 0 ? Math.min(cardCap, pairsLeft * 2) : cardCap;
    var placeNum = Math.min(needCards, Math.max(0, cap.free));
    // 合兵需要成对：只放偶数张，奇数张留到下一轮（合兵腾格后再放）
    if (planned > 0) placeNum -= placeNum % 2;
    if (!(placeNum > 0)) {
      blocked = blocked || '驻兵仓库已满，无法开箱';
      break;
    }
    var ret = await sendOne(net, CMD_BAG_ARMY_BATCH_PUT, buildCardPlace(armyId, placeNum), deps);
    if (!ret || !ret.ok) {
      if (!placed && !merged) return fail('兵卡放置被拒绝', ret && ret.code);
      if (deps && deps.log) {
        deps.log.warn(
          'war-dock card place stopped. army=%s;placed=%s;code=%s',
          armyId,
          placed,
          ret && ret.code,
        );
      }
      break;
    }
    var rd = retData(ret);
    var armies = rd && Array.isArray(rd.armies) ? rd.armies : [];
    var placedNow = Math.min(placeNum, armies.length);
    if (!(placedNow > 0)) {
      if (!placed && !merged) return fail('兵卡放置未落地');
      break;
    }
    if (placedNow < placeNum && deps && deps.log) {
      deps.log.info(
        'war-dock card place short. army=%s;want=%s;placed=%s',
        armyId,
        placeNum,
        placedNow,
      );
    }
    placed += placedNow;
    cardCap -= placedNow;
    live();
    var newPairs = planned > 0 ? Math.min(Math.floor(placedNow / 2), planned - merged) : 0;
    if (newPairs > 0) {
      var rmg = await runMerge(
        net,
        { srcArmyId: src, pairs: newPairs, warehouseOnly: true, afterPlace: true },
        mergeDepsFor(merged),
      );
      if (!rmg || !rmg.ok) {
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock card merge stopped. army=%s;pairs=%s;reason=%s',
            src,
            newPairs,
            (rmg && rmg.reason) || 'unknown',
          );
        }
        break;
      }
      merged += Number(rmg.merged) || 0;
      live();
      if (rmg.short) break;
    }
    // 纯摆放行没有合兵腾格，一次放完即可；多批只用于“放一批→合一批”循环
    if (!(planned > 0)) break;
    if (placedNow < placeNum) break;
  }
  if (!(placed > 0) && !(merged > 0)) return fail(blocked || '兵卡放置未落地');
  return okRes({
    placed: placed,
    merged: merged,
    mergePlanned: planned,
    short: merged < planned || placed < want,
  });
}

/**
 * 从仓库分组里取一对未用过的实例：只在同一个仓内配对。
 *
 * 218 由服务端校验「两件都在 buildId 所列驻兵仓」（跨仓会被拒：
 * army_123568 = 士兵不在存储建筑中，2026-12-12 真机）。跨仓落单件不纳入可合对数。
 *
 * @param {Array<{buildId:string, ids:string[]}>} store mergePool.store
 * @param {Object<string,number>} used 已发实例账本（键=armyId#实例id）
 * @param {string} usedPrefix 当前源规格的账本前缀（armyId#）
 * @returns {{buildId:string, delId:string, targetId:string}|null}
 */
function warehousePair(store, used, usedPrefix) {
  var groups = Array.isArray(store) ? store : [];
  var g;
  var i;
  for (g = 0; g < groups.length; g++) {
    var grp = groups[g];
    if (!grp || !Array.isArray(grp.ids)) continue;
    var live = [];
    for (i = 0; i < grp.ids.length && live.length < 2; i++) {
      var id = String(grp.ids[i]);
      if (id && !used[usedPrefix + id]) live.push(id);
    }
    if (live.length >= 2) {
      return { buildId: String(grp.buildId), delId: live[0], targetId: live[1] };
    }
  }
  return null;
}

/**
 * 合兵渠道执行：图上实例分批 205（≤50/批）、仓库实例逐对 218（同仓）；每轮重读并排除已发实例。
 * @param {object} net ctx.net
 * @param {{srcArmyId:number, pairs:number, afterTrain?:boolean, afterPlace?:boolean}} spec exec.merge
 * @param {{armyApi:object, log:object, wait?:function}} deps 只读依赖
 * @returns {Promise<{ok:boolean, reason?:string, code?:number, merged?:number, short?:boolean}>}
 */
export async function runMerge(net, spec, deps) {
  if (!net || typeof net.sendGuarded !== 'function') return fail('网络未就绪');
  var src = Number(spec && spec.srcArmyId) || 0;
  var pairs = Math.max(0, Math.floor(Number(spec && spec.pairs) || 0));
  if (!(src > 0) || !(pairs > 0)) return fail('合兵参数缺失');
  var warehouseOnly = !!(spec && spec.warehouseOnly);

  var used = (deps && deps.mergeUsed) || Object.create(null);
  // 账本键=armyId#实例id：218 升级出的目标实例在更高一级规格下仍是合法材料，
  // 全局实例 id 记账会在链式合兵时把它封杀，导致整链要分两次点击才完成。
  var usedPrefix = src + '#';
  var done = 0;
  // 逐对/逐批播报本次合兵已落地对数（气泡进度条用；卡在等待上账窗口时也能看到推进）
  function live() {
    if (typeof deps.onMergeLive === 'function') deps.onMergeLive(done);
  }
  // 训练后的 163 完成回执/推送可能滞后数秒：旧实现只等 2s，真机 20261212 出现
  // trained=32 只看到 12 个实例、合 6 对就收工，剩下 20 兵留到下次计划。
  // 这里在 12s 窗口内持续轮询；看到 ≥2 个源就先合，再等剩余实例上账。
  var waitFn = typeof deps.wait === 'function' ? deps.wait : null;
  var deadline = spec.afterTrain || spec.afterPlace ? Date.now() + MERGE_WAIT_MAX_MS : 0;
  var idle = 0;
  while (done < pairs) {
    if (aborted(deps)) {
      if (deps && deps.log) {
        deps.log.info('war-dock merge aborted. army=%s;merged=%s', src, done);
      }
      return okRes({ merged: done, short: true, aborted: true });
    }
    var remain = pairs - done;
    var pool = deps.armyApi.mergePool(src);
    // 图上实例优先（205 一条消息带 ≤50 个）；仓库实例逐对（218，两件须同仓）
    var want = Math.min(remain, Math.floor(MERGE_BATCH_MAX / 2));
    var mapIds = [];
    if (!warehouseOnly) {
      for (var i = 0; i < pool.map.length && mapIds.length < want * 2; i++) {
        var id = String(pool.map[i]);
        if (id && !used[usedPrefix + id]) mapIds.push(id);
      }
    }
    if (mapIds.length >= 2) {
      var even = mapIds.length - (mapIds.length % 2);
      var batch = mapIds.slice(0, even);
      var ret = await sendOne(net, CMD_ARMY_BATCH_MERGE, buildMerge(batch), deps);
      if (!ret || !ret.ok) {
        // 业务拒绝按渠道静默收短：保留已合数，让后续渠道继续补
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock batch merge refused. army=%s;merged=%s;code=%s',
            src,
            done,
            ret && ret.code,
          );
        }
        return okRes({ merged: done, short: true });
      }
      var rd = retData(ret);
      // 与游戏 mergeArmyCallback 同口径：缺 res / res≠suc 视为未落地（s=0 但不合成）
      if (!rd || rd.res !== 'suc') {
        if (deps && deps.log) {
          deps.log.info(
            'war-dock batch merge not landed. army=%s;sent=%s;res=%s',
            src,
            batch.length,
            rd && rd.res,
          );
        }
        return okRes({ merged: done, short: true });
      }
      var pairsSent = batch.length / 2;
      var tids = Array.isArray(rd.targetIds) ? rd.targetIds : [];
      // targetIds 是合出的存活实例：命中数即真实对数；应答未带该字段时按发出对数记（服务端为 suc）
      var got = tids.length > 0 ? Math.min(pairsSent, tids.length) : pairsSent;
      if (tids.length > 0 && tids.length < pairsSent && deps && deps.log) {
        deps.log.info(
          'war-dock batch merge partial. army=%s;sent=%s;landed=%s',
          src,
          pairsSent,
          tids.length,
        );
      }
      for (var k = 0; k < batch.length; k++) used[usedPrefix + batch[k]] = 1;
      done += got;
      idle = 0;
      live();
      continue;
    }
    var pair = warehousePair(pool.store, used, usedPrefix);
    if (pair) {
      var wr = await sendOne(
        net,
        CMD_ARMY_WAREHOUSE_MERGE,
        buildWarehouseMerge(pair.buildId, pair.delId, pair.targetId),
        deps,
      );
      if (!wr || !wr.ok) {
        // 仓库对中途被拒：已合的图上对保留，按短回执收工，别把整槽判失败
        if (deps && deps.log) {
          deps.log.info(
            'war-dock warehouse merge refused. army=%s;pairs=%s;merged=%s;code=%s',
            src,
            pairs,
            done,
            wr && wr.code,
          );
        }
        return okRes({ merged: done, short: true });
      }
      var wd = retData(wr);
      if (!wd || wd.res !== 'suc') {
        if (deps && deps.log) {
          deps.log.info('war-dock warehouse merge not landed. army=%s;res=%s', src, wd && wd.res);
        }
        return okRes({ merged: done, short: true });
      }
      used[usedPrefix + pair.delId] = 1;
      used[usedPrefix + pair.targetId] = 1;
      done += 1;
      idle = 0;
      live();
      // 218 服务端不推升级：按游戏回调口径就地回写目标实例，否则下一次计划仍把它当旧料
      var wTarget = wd.targetId != null ? wd.targetId : pair.targetId;
      var wArmy = Number(wd.armyId) || 0;
      if (!(wArmy > 0)) {
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock warehouse merge response missing armyId. army=%s;target=%s',
            src,
            String(wTarget),
          );
        }
        return okRes({ merged: done, short: true });
      }
      var wrote =
        deps && deps.armyApi && typeof deps.armyApi.applyMergeUpgrade === 'function'
          ? deps.armyApi.applyMergeUpgrade(wTarget, wArmy)
          : false;
      if (!wrote && deps && deps.log) {
        deps.log.warn(
          'war-dock warehouse merge write-back failed. army=%s;target=%s;newArmy=%s',
          src,
          String(wTarget),
          wArmy,
        );
      }
      // 开箱后的仓库逐对连发：每对之间留最小间隔，避免服务端限流
      if (spec.afterPlace && waitFn) await waitFn(CARD_MERGE_GAP_MS);
      continue;
    }
    if (done > 0) {
      // 已合到一部分：连续一段时间没有新源上账就收工，避免空转满 12s
      idle++;
      if (!deadline || Date.now() >= deadline || idle * MERGE_WAIT_MS >= MERGE_IDLE_MAX_MS) {
        if (deps && deps.log) {
          deps.log.info('war-dock merge short. army=%s;pairs=%s;merged=%s', src, pairs, done);
        }
        return okRes({ merged: done, short: true });
      }
      if (waitFn) await waitFn(MERGE_WAIT_MS);
      continue;
    }
    if (deadline && Date.now() < deadline && waitFn) {
      await waitFn(MERGE_WAIT_MS);
      continue;
    }
    // 计划按可合实例算，执行再读仍不足：把被过滤的原因留痕，便于对照面板
    var drop = { all: 0, state: 0, march: 0, used: 0, store: 0 };
    var all = typeof deps.armyApi.instances === 'function' ? deps.armyApi.instances(src) : [];
    for (var s = 0; s < all.length; s++) {
      var it = all[s];
      drop.all++;
      if (it.state !== 0) drop.state++;
      else if (it.march !== 0) drop.march++;
      else if (it.warehouseId !== '0') drop.store++;
      else if (used[usedPrefix + it.id]) drop.used++;
    }
    if (deps && deps.log) {
      var combat = typeof deps.armyApi.states === 'function' ? deps.armyApi.states(src).combat : -1;
      deps.log.info(
        'war-dock merge sources short. army=%s;pairs=%s;combat=%s;all=%s;state=%s;march=%s;store=%s;used=%s',
        src,
        pairs,
        combat,
        drop.all,
        drop.state,
        drop.march,
        drop.store,
        drop.used,
      );
    }
    // 可合源按当前快照已不存在（剩单不成对/被别处用掉/上账延迟）：按 0 对收短，
    // 让训练/兵卡等后续渠道继续补，不把整槽判失败
    return okRes({ merged: done, short: true });
  }
  return okRes({ merged: done });
}

/**
 * 执行计划里的训练/合兵渠道（按计划顺序；训练行若同时带 merge 则先训练再合兵）。
 * 接力时调用方传入同一份 deps.mergeUsed，避免快照滞后导致旧实例被重复选料；
 * 账本键=armyId#实例id，升级产物在新规格下可再次参合，链式合兵一次点击跑完。
 * @param {object} net ctx.net
 * @param {object} plan buildPlan 产物
 * @param {object} deps 只读依赖（campApi/armyApi/now/log/wait/mergeUsed/trainOccupied）
 * @returns {Promise<{ok:boolean, reason?:string, code?:number, trained?:number, placed?:number, merged?:number, cost?:object}>}
 */
export async function executePlan(net, plan, deps) {
  var rows = (plan && plan.channels) || [];
  var execDeps = Object.assign({}, deps, {
    mergeUsed: (deps && deps.mergeUsed) || Object.create(null),
    trainOccupied: (deps && deps.trainOccupied) || [],
  });
  var trained = 0;
  var placed = 0;
  var merged = 0;
  var healed = 0;
  var mergePlanned = 0;
  var chainSteps = 0;
  var chainSrcs = [];
  var short = false;
  var failed = 0;
  var firstFail = null;
  var cost = emptySpend();
  // 逐渠道实际动作/消耗记录（执行完成/中断后的报告来源；成本只记已发成功的回执）
  var report = [];
  /**
   * 播报本轮实时计数（绝对量）：已完成渠道计入 healed/trained/placed/merged，
   * 在飞渠道由 part 补上其内部累计；气泡据此逐渠道推进，而不是等整轮结束才跳数。
   * @param {{healed?:number,trained?:number,placed?:number,merged?:number}|null} [part] 在飞渠道内部累计
   */
  function emitLive(part) {
    if (typeof execDeps.onProgress !== 'function') return;
    var p = part || {};
    try {
      execDeps.onProgress({
        healed: healed + Math.max(0, Number(p.healed) || 0),
        trained: trained + Math.max(0, Number(p.trained) || 0),
        placed: placed + Math.max(0, Number(p.placed) || 0),
        merged: merged + Math.max(0, Number(p.merged) || 0),
      });
    } catch (e) {}
  }
  execDeps.onCardLive = function (p) {
    emitLive({ placed: p && p.placed, merged: p && p.merged });
  };
  execDeps.onTrainLive = function (n) {
    emitLive({ trained: n });
  };
  execDeps.onMergeLive = function (n) {
    emitLive({ merged: n });
  };
  function note(ch, part) {
    if (!ch) return;
    report.push(
      Object.assign(
        { key: ch.key, group: ch.group || ch.key, label: ch.label || ch.key },
        part && Object.keys(part).length ? part : {},
      ),
    );
  }
  for (var i = 0; i < rows.length; i++) {
    if (aborted(execDeps)) break;
    var ch = rows[i];
    if (!ch || ch.status !== 'use' || !ch.exec) continue;
    if (typeof execDeps.onPhase === 'function') {
      try {
        execDeps.onPhase(ch.key);
      } catch (e) {}
    }
    if (ch.exec.heal) {
      var rh = await runHeal(net, ch.exec.heal, execDeps);
      if (rh.ok) {
        healed += Number(rh.healed) || 0;
        if (Number(rh.healed) > 0) note(ch, { healed: Number(rh.healed) });
        if (rh.pending) short = true;
      } else {
        short = true;
        failed++;
        if (!firstFail) firstFail = rh;
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock heal channel skipped. reason=%s;code=%s',
            rh.reason || 'unknown',
            rh.code,
          );
        }
      }
      emitLive(null);
    }
    if (aborted(execDeps)) break;
    if (ch.exec.card) {
      var rc = await runCard(net, ch.exec.card, execDeps);
      if (rc.ok) {
        placed += Number(rc.placed) || 0;
        merged += Number(rc.merged) || 0;
        mergePlanned += Number(rc.mergePlanned) || 0;
        if (Number(rc.placed) > 0 || Number(rc.merged) > 0) {
          note(ch, { placed: Number(rc.placed) || 0, merged: Number(rc.merged) || 0 });
        }
        if (rc.short) short = true;
      } else {
        // 兵卡行失败不阻断后续渠道：训练/合兵仍可补齐缺口，按收短记账
        short = true;
        failed++;
        if (!firstFail) firstFail = rc;
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock card channel skipped. reason=%s;code=%s',
            rc.reason || 'unknown',
            rc.code,
          );
        }
      }
      emitLive(null);
    }
    if (aborted(execDeps)) break;
    if (ch.exec.train) {
      var rt = await runTrain(net, ch.exec.train, execDeps);
      if (rt.ok) {
        trained += Number(rt.trained) || 0;
        addSpend(cost, rt.cost);
        if (Number(rt.trained) > 0 || rt.cost) {
          note(ch, { trained: Number(rt.trained) || 0, cost: rt.cost || null });
        }
      } else {
        // 业务拒绝按渠道静默：后续渠道继续用现有资源补，不整轮中断
        short = true;
        failed++;
        if (!firstFail) firstFail = rt;
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock train channel skipped. reason=%s;code=%s',
            rt.reason || 'unknown',
            rt.code,
          );
        }
      }
      emitLive(null);
    }
    if (aborted(execDeps)) break;
    if (ch.exec.thor) {
      // 雷神特训（4184 免费即时 / 4186 钻石即时）：有队列按收短跳过，落地以可战计数核账
      var rth = await runThor(net, ch.exec.thor, execDeps);
      if (rth.ok) {
        trained += Number(rth.trained) || 0;
        addSpend(cost, rth.cost);
        if (Number(rth.trained) > 0 || rth.cost) {
          note(ch, { trained: Number(rth.trained) || 0, cost: rth.cost || null });
        }
        if (rth.short) short = true;
      } else {
        short = true;
        failed++;
        if (!firstFail) firstFail = rth;
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock thor channel skipped. reason=%s;code=%s',
            rth.reason || 'unknown',
            rth.code,
          );
        }
      }
      emitLive(null);
    }
    if (aborted(execDeps)) break;
    if (ch.exec.merge) {
      // 合兵对数按计划执行：runMerge 会在训练后窗口内轮询新实例并分配合并，
      // 只合到一部分时以 short 回执收工，不会把槽位判失败
      mergePlanned += Number(ch.exec.merge.pairs) || 0;
      var rm = await runMerge(net, ch.exec.merge, execDeps);
      if (rm.ok) {
        merged += Number(rm.merged) || 0;
        if (Number(rm.merged) > 0) note(ch, { merged: Number(rm.merged) });
        if (rm.short) short = true;
      } else {
        short = true;
        failed++;
        if (!firstFail) firstFail = rm;
        if (deps && deps.log) {
          deps.log.warn(
            'war-dock merge channel skipped. reason=%s;code=%s',
            rm.reason || 'unknown',
            rm.code,
          );
        }
      }
      emitLive(null);
    }
    if (Array.isArray(ch.exec.merges)) {
      for (var q = 0; q < ch.exec.merges.length; q++) {
        if (aborted(execDeps)) break;
        var st = ch.exec.merges[q];
        var stSrc = Number(st && st.srcArmyId) || 0;
        var stPairs = Math.max(0, Math.floor(Number(st && st.pairs) || 0));
        if (!(stSrc > 0) || !(stPairs > 0)) continue;
        // 记源级可战数：接力轮用它确认本步材料确实上浮（205/218 推送/回写滞后时等待）
        var stBefore = -1;
        try {
          if (execDeps.armyApi && typeof execDeps.armyApi.states === 'function') {
            stBefore = Math.max(0, Number(execDeps.armyApi.states(stSrc).combat) || 0);
          }
        } catch (e) {
          stBefore = -1;
        }
        mergePlanned += stPairs;
        var rs = await runMerge(net, { srcArmyId: stSrc, pairs: stPairs }, execDeps);
        if (rs.ok) {
          var stGot = Number(rs.merged) || 0;
          merged += stGot;
          chainSteps += stGot;
          if (stGot > 0) {
            chainSrcs.push({ armyId: stSrc, merged: stGot, beforeCombat: stBefore });
            note(ch, { merged: stGot, chainStep: stSrc });
          }
          if (rs.short) short = true;
        } else {
          short = true;
          failed++;
          if (!firstFail) firstFail = rs;
          if (deps && deps.log) {
            deps.log.warn(
              'war-dock merge chain step skipped. army=%s;pairs=%s;reason=%s;code=%s',
              stSrc,
              stPairs,
              rs.reason || 'unknown',
              rs.code,
            );
          }
        }
        emitLive(null);
      }
    }
  }
  // 全部渠道都没能补上任何东西时，把首个失败原因透出，避免面板显示成“已提交”
  var wasAborted = aborted(execDeps);
  if (
    !wasAborted &&
    !(trained > 0) &&
    !(placed > 0) &&
    !(merged > 0) &&
    !(healed > 0) &&
    failed > 0
  ) {
    return fail((firstFail && firstFail.reason) || '业务拒绝', firstFail && firstFail.code);
  }
  return okRes({
    trained: trained,
    placed: placed,
    merged: merged,
    healed: healed,
    mergePlanned: mergePlanned,
    chainSteps: chainSteps,
    chainSrcs: chainSrcs,
    short: short,
    aborted: wasAborted,
    cost: cost,
    report: report,
  });
}
