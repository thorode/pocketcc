/**
 * 特惠礼包（gift points：每日免费奖励 + 进度档位领取，reactor 说明书形态，玩家基础设置，单链）
 *
 * 玩法：商城「礼包商城 → 特惠礼包」页签（语言键 102096，组件 LimitedTimeOfferScoreCellComponent）。
 *   购买任意特惠礼包增加进度值，达到档位可领对应奖励（gift_points 表 point/rewardid，UI 按 point 升序）；
 *   每日免费奖励赠送 1 点进度值；档位内容与领取状态每 7 天重置，进度值跨周不清零（20261117 周一 00:13
 *   领后 limitedTimeOfferScore=2 实证）。页面倒计时 = 距下一个周一 0 点（每七天重置口径）。
 *
 * 协议（游戏源码 RequestId__RequestId.js + dashcam 双实证）：
 *   741 LIMITED_TIME_OFFER_SCORE_INFO，V1 send，{} → {exchangeList:[{giftId,buyTimes}]}；
 *     buyTimes>0 = 该档已领（20261115T171032：743 后 741 重查 buyTimes 0→1）。
 *   742 LIMITED_TIME_OFFER_SCORE_FREE_REWARD，V1 send，{} → {ret:1,reward:{…}}；
 *     成功后服务器 push 10053 {limitedTimeOfferScoreFreeReward:"1"} + {limitedTimeOfferScore:"N"}，
 *     每日 0 点服务器推 10053 {limitedTimeOfferScoreFreeReward:"0"} 重置可领（20261117 00:00:02 实证）。
 *   743 LIMITED_TIME_OFFER_SCORE_REWARD，V1 send，{giftId} → {ret:1,reward:{…}}。
 *
 * 可领判据（与游戏 UI 同口径）：
 *   免费奖励：UserData.limitedTimeOfferScoreFreeReward > 0（本地翻转语义，服务器 0=可领/1=已领）；
 *   档位：UserData.limitedTimeOfferScore >= gift_points.point 且 buyTimes===0。
 *
 * 调度（A 族 createCycle，单链）：
 *   - 免费线：日戳 storage.data['limitedTimeOffer.free'] 未过当前日界 → 跳过（刷新后同日零发包）；
 *     日戳已过则至多探测一次 742：字段可领直接领；字段=已领（重置推送迟到/丢失）也探一次兜底；
 *     成功/真拒绝都落日戳（每天至多一次，防「奖励已领取」toast 重发），瞬态 CODE_NOT_SENT 短重试不落；
 *     字段未同步（null）→ 不探测，等 LOGIN 全量重下发。
 *   - 档位线：l10n.tableRows('gift_points') 按 point 升序 + 741 exchangeList + score 算可领；
 *     逐档 743（档间 CLAIM_GAP_MS），领后本地标记，全批末重拉 741 权威确认；被拒档入会话级拉黑，
 *     不做周期性敲门，每周一 0 点后首轮自动清空（周重置口径）。
 *   - 全清 → 睡到下一日界 + 缓冲；表未就绪/741 失败 → 档位线退避 IDLE_TICK_MS，免费线照做。
 *   - push 10053/LOGIN → kick 重判（买礼包加进度 / 0 点重置 / 手动领过）。
 *
 * 合规：全程只读游戏数据（经 game-api ACL）+ 直发 741/742/743，不调游戏 Update/OpenUI，不碰付费购买线。
 *   不行军不参战，offInCombat:false。生命周期由 reactor 托管，pause 后 alive()=false 自然停摆。
 */
import { CODE_NOT_SENT, safeParse } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { gameData, l10n } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { dailyText } from '../../../core/daily-stats.js';
import { storage } from '../../../core/storage.js';
import { bus, EVT } from '../../../core/bus.js';

import {
  CMD_OFFER_INFO,
  CMD_FREE_REWARD,
  CMD_CLAIM_REWARD,
  PUSH_USER_DATA_COMMON,
  PUSH_LOGIN,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=LIMITED-OFFER） */
const log = createLog('LIMITED-OFFER');

/** @type {number} 数据未就绪/等待重置推送时的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 15;

/** @type {number} 睡过服务器 0 点日界后的抖动余量（毫秒），让当日重置结算先落定 */
const DAILY_ANCHOR_BUFFER_MS = 1000 * 60;

/** @type {number} 瞬态未发出（CODE_NOT_SENT：在途频控/发送超时）的短重试（毫秒） */
const TRANSIENT_RETRY_MS = 1000 * 20;

/** @type {number} 连续两条 743 之间的间隔（毫秒），避免同刻连发被限流 */
const CLAIM_GAP_MS = 1500;

/** @type {string} 「免费奖励今日已解决」日戳落盘键（storage.data blob，UID 命名空间隔离） */
const STAMP_KEY = 'limitedTimeOffer.free';

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {number} 免费奖励已解决（领到/被拒）对应的下一次日界绝对秒；ServerTime 未到即抑制重复领取 */
var resolvedResetTs = 0;

/** @type {boolean} 今日免费奖励是否领成（面板凭证） */
var freeClaimedToday = false;

/** @type {number} 免费奖励连续被拒次数（跨日累计，仅供观测；成功即清零） */
var rejectStreak = 0;

/** @type {Promise<void>|null} run() 发起的日戳回读（cycle 每拍先 await，防首拍抢跑探测包） */
var stampLoad = null;

/** @type {number|null} 免费领成后的本地进度镜像（服务器 push limitedTimeOfferScore 到达即清） */
var scoreMirror = null;

/** @type {Set<number>} 会话级档位拉黑（743 被拒后不再周期性敲门；跨周自动清空） */
var blocked = new Set();

/** @type {number} 拉黑所属周界绝对秒（下一周一 0 点）；与当前周界不一致即清空 */
var blockedWeekTs = -1;

/** @type {object[]|null} 741 最近一次 exchangeList（giftId→buyTimes 投影） */
var infoList = null;

/** @type {number} 本会话累计领成的档位数（仅观测/日志） */
var tierClaimedTotal = 0;

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 异步睡眠（档间隔用）；醒来后由调用方自行检查 aliveFn。
 * @param {number} ms 毫秒
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

/**
 * 当前进度值：服务器 UserData 与本地镜像取较大者（镜像只在免费领成后短暂存在，
 * push 10053 limitedTimeOfferScore 到达即清；领 742 必然 +1，故取大不会高估真实值）。
 * @param {{score:number|null}|null} snap gameData.limitedTimeOffer() 快照
 * @returns {number}
 */
function currentScore(snap) {
  var server = snap && snap.score != null ? snap.score : 0;
  var mirror = scoreMirror != null ? scoreMirror : 0;
  return Math.max(server, mirror);
}

/**
 * 可领档位纯函数：gift_points 表行 × 741 exchangeList × 进度值 → 按 point 升序的可领列表。
 * 口径与游戏 LimitedTimeOfferScoreCellComponent.onClickProgressCell 相同：
 *   741 未列出的档（未开放）不领；buyTimes>0（已领）不领；score < point（未达标）不领。
 * @param {object[]} rows gift_points 表行（{id, point, rewardid}）
 * @param {object[]} exchangeList 741 应答 exchangeList（[{giftId, buyTimes}]）
 * @param {number} score 当前进度值
 * @returns {{giftId:number, point:number}[]} 可领档位（point 升序）
 */
function computeClaimable(rows, exchangeList, score) {
  var out = [];
  if (!Array.isArray(rows) || !Array.isArray(exchangeList)) return out;
  /** @type {Object<string, number>} 741 列出的档位 → buyTimes */
  var owned = {};
  for (var i = 0; i < exchangeList.length; i++) {
    var e = exchangeList[i];
    if (!e) continue;
    owned[String(e.giftId)] = Number(e.buyTimes) || 0;
  }
  var s = Number(score) || 0;
  for (var j = 0; j < rows.length; j++) {
    var r = rows[j];
    if (!r) continue;
    var id = Number(r.id);
    var point = Number(r.point);
    if (!(id > 0) || !(point >= 0)) continue;
    var bought = owned[String(id)];
    if (bought == null) continue; // 741 未列该档（未开放）
    if (bought > 0) continue; // 已领
    if (s < point) continue; // 进度未达标
    out.push({ giftId: id, point: point });
  }
  out.sort(function (a, b) {
    return a.point - b.point;
  });
  return out;
}

// ── 择时 ──────────────────────────────────────────────────────────────
/**
 * 睡到下一个「服务器 0 点日界」+ 缓冲（绝对秒）；日界不可得时退 IDLE_TICK_MS。
 * @param {number} untilTs 目标日界绝对秒
 * @returns {number} 毫秒
 */
function sleepToTs(untilTs) {
  if (!untilTs) return IDLE_TICK_MS;
  var leftMs = (untilTs - gameData.serverTime()) * 1000 + DAILY_ANCHOR_BUFFER_MS;
  return Math.max(leftMs, IDLE_TICK_MS);
}

// ── 发包 ──────────────────────────────────────────────────────────────
/**
 * 741 拉档位领取态。V1 应答 Ret.data 是 JSON 串，自行 parse；失败返回 null（下轮重试）。
 * @returns {Promise<object[]|null>} exchangeList
 */
async function fetchOfferInfo() {
  if (!net) return null;
  var ret = await net.sendGuarded(
    CMD_OFFER_INFO,
    {},
    {
      onError: function (err) {
        log.warn('cmd 741 send threw: %s', err && err.message);
      },
    },
  );
  if (!ret || !ret.ok) {
    log.debug('741 info failed (code=%s).', ret ? ret.code : CODE_NOT_SENT);
    return null;
  }
  var d = safeParse(ret.data);
  if (!d || !Array.isArray(d.exchangeList)) {
    log.debug('741 info malformed, skip tiers this round.');
    return null;
  }
  infoList = d.exchangeList;
  return infoList;
}

/**
 * 直发一条 742 领每日免费奖励。应答 {ret:1,reward:{…}} 为领成；永不 reject。
 * @returns {Promise<{ok:boolean, code:number, reason?:string}>}
 */
async function claimFreeOnce() {
  if (!net) return { ok: false, code: CODE_NOT_SENT };
  var ret = await net.sendGuarded(
    CMD_FREE_REWARD,
    {},
    {
      onError: function (err) {
        log.warn('cmd 742 send threw: %s', err && err.message);
      },
    },
  );
  if (!ret || !ret.ok)
    return { ok: false, code: ret ? ret.code : CODE_NOT_SENT, reason: ret && ret.reason };
  var d = safeParse(ret.data);
  if (!d || d.ret !== 1) return { ok: false, code: 0 };
  return { ok: true, code: 0 };
}

/**
 * 直发一条 743 领进度档位奖励。应答 {ret:1,reward:{…}} 为领成；永不 reject。
 * @param {number} giftId 档位 id（gift_points 表主键）
 * @returns {Promise<{ok:boolean, code:number, reason?:string}>}
 */
async function claimTierOnce(giftId) {
  if (!net) return { ok: false, code: CODE_NOT_SENT };
  var ret = await net.sendGuarded(
    CMD_CLAIM_REWARD,
    { giftId: giftId },
    {
      onError: function (err) {
        log.warn('cmd 743 send threw: %s', err && err.message);
      },
    },
  );
  if (!ret || !ret.ok)
    return { ok: false, code: ret ? ret.code : CODE_NOT_SENT, reason: ret && ret.reason };
  var d = safeParse(ret.data);
  if (!d || d.ret !== 1) return { ok: false, code: 0 };
  return { ok: true, code: 0 };
}

// ── 日戳落盘 ──────────────────────────────────────────────────────────
/**
 * 回读落盘日戳（run() 发起，cycle 每拍先 await 防首拍抢跑探测）。
 * 仅当日戳未过当前服务器日界才恢复（跨日自动作废）；读失败/未就绪按无日戳尽力而为。
 * @returns {Promise<void>}
 */
function loadStamp() {
  return storage.data
    .get(STAMP_KEY)
    .then(function (v) {
      var ts = Number(v && v.resetTs) || 0;
      var now = gameData.serverTime();
      if (ts > 0 && now > 0 && now < ts) {
        resolvedResetTs = ts;
        freeClaimedToday = !!(v && v.claimed);
        log.debug('restored free day-stamp (resetTs=%d, claimed=%s).', ts, freeClaimedToday);
        bus.emit(EVT.UI_REFRESH); // 日戳凭证生效，面板只读行立即重算
      }
    })
    .catch(function () {
      /* 读失败（命名空间未就绪等）：按无日戳，首拍照旧由服务器裁决 */
    });
}

/**
 * 落盘「免费奖励今日已解决」日戳（领成 claimed=true，真拒绝 false），刷新后同日零发包。
 * 写失败静默降级（storage 自身 warn），不影响内存日戳当拍抑制。
 * @param {boolean} claimed 今日是否领成
 */
function saveStamp(claimed) {
  storage.data
    .set(STAMP_KEY, { resetTs: resolvedResetTs, claimed: !!claimed })
    .catch(function () {});
  bus.emit(EVT.UI_REFRESH);
}

// ── 主流程 ────────────────────────────────────────────────────────────
/**
 * 免费线单拍：日戳闸 → 可领则 742 → 按结果落日戳/短重试。
 * @param {object} snap gameData.limitedTimeOffer() 快照
 * @param {number} now 当前服务器秒
 * @returns {Promise<{delay:number, progressed:boolean}>} delay>0 表示整轮应提前结束并按该间隔重排
 */
async function runFreeLine(snap, now) {
  if (resolvedResetTs > 0 && now < resolvedResetTs) {
    log.debug('free reward resolved today (day-stamp), skip.');
    return { delay: 0, progressed: false };
  }
  if (snap.freeRewardReady === null) {
    // 字段未同步（UserData 缺该键）：fail-closed 不探测，等 LOGIN 全量重下发
    log.debug('free reward field unsynced (null), wait for login sync.');
    return { delay: 0, progressed: false };
  }
  // 日戳已过/无日戳：无论字段是「可领」还是「已领」都至多探测一次——
  // 服务器每日 0 点推 10053 {limitedTimeOfferScoreFreeReward:"0"} 重置，但推送可能迟到/丢失，
  // 字段 stale「已领」时仍需探一次兜底；日戳 + claimed 双闸压制重复发包与「奖励已领取」提示。
  var nextResetTs = gameData.nextDailyResetTs();
  var res = await claimFreeOnce();
  if (!aliveFn()) return { delay: 0, progressed: false };
  if (res.ok) {
    resolvedResetTs = nextResetTs;
    freeClaimedToday = true;
    rejectStreak = 0;
    scoreMirror = currentScore(snap) + 1; // 742 必赠 1 点进度（push 实证 1→2）
    saveStamp(true);
    log.info('free reward claimed (+1 point), re-claim after next midnight.');
    return { delay: 0, progressed: true };
  }
  if (res.code === CODE_NOT_SENT) {
    log.debug('free reward transient (not sent/in-flight), retry soon.');
    return { delay: TRANSIENT_RETRY_MS, progressed: false };
  }
  rejectStreak++;
  resolvedResetTs = nextResetTs;
  saveStamp(false);
  log.info(
    'free reward rejected (streak #%d), retry after next midnight. code=%s%s',
    rejectStreak,
    res.code,
    res.reason ? ' reason=' + res.reason : '',
  );
  return { delay: 0, progressed: false };
}

/**
 * 档位线单拍：表就绪 → 741 拉领取态 → 算可领 → 逐档 743 → 全批末 741 权威重查。
 * @param {object} snap gameData.limitedTimeOffer() 快照
 * @returns {Promise<{delay:number, progressed:boolean, needsRetry:boolean}>}
 */
async function runTierLine(snap) {
  if (!l10n.tableReady()) {
    log.debug('gift_points table not ready, retry later.');
    return { delay: 0, progressed: false, needsRetry: true };
  }
  var rows = l10n.tableRows('gift_points');
  if (!rows || !rows.length) {
    log.debug('gift_points table empty, retry later.');
    return { delay: 0, progressed: false, needsRetry: true };
  }
  var list = await fetchOfferInfo();
  if (!aliveFn()) return { delay: 0, progressed: false, needsRetry: false };
  if (!list) return { delay: 0, progressed: false, needsRetry: true };

  // 周界变更即清空拉黑（每七天重置档位内容与领取状态）
  var weekTs = gameData.nextWeeklyResetTs();
  if (weekTs && blockedWeekTs !== weekTs) {
    blocked.clear();
    blockedWeekTs = weekTs;
  }

  var claimable = computeClaimable(rows, list, currentScore(snap));
  var progressed = false;
  var claimedNow = 0;
  for (var i = 0; i < claimable.length; i++) {
    var tier = claimable[i];
    if (blocked.has(tier.giftId)) continue;
    if (claimedNow > 0) await sleep(CLAIM_GAP_MS);
    if (!aliveFn()) return { delay: 0, progressed: progressed, needsRetry: false };
    var res = await claimTierOnce(tier.giftId);
    if (!aliveFn()) return { delay: 0, progressed: progressed, needsRetry: false };
    if (res.ok) {
      claimedNow++;
      tierClaimedTotal++;
      progressed = true;
      log.info(
        'tier %d (point %d) claimed (%d this session).',
        tier.giftId,
        tier.point,
        tierClaimedTotal,
      );
      continue;
    }
    if (res.code === CODE_NOT_SENT) {
      log.debug('tier %d transient (not sent/in-flight), retry soon.', tier.giftId);
      return { delay: TRANSIENT_RETRY_MS, progressed: progressed, needsRetry: false };
    }
    blocked.add(tier.giftId);
    log.info(
      'tier %d (point %d) rejected, blocked this week. code=%s%s',
      tier.giftId,
      tier.point,
      res.code,
      res.reason ? ' reason=' + res.reason : '',
    );
  }
  if (claimedNow > 0) {
    // 不以回执认定领完：重拉 741 权威确认（buyTimes 翻 1），下一轮按新态判
    await fetchOfferInfo();
    if (!aliveFn()) return { delay: 0, progressed: progressed, needsRetry: false };
  }
  return { delay: 0, progressed: progressed, needsRetry: false };
}

/** cycle 单轮：免费线 → 档位线 → 择时（日界长眠 / 巡检）。next-check 日志由 cycle 驱动器统一输出。 */
async function cycleRun() {
  // 首拍先等日戳回读（刷新后同日抑制的关键）；单测直驱不经 run() 时 stampLoad=null 跳过
  if (stampLoad) await stampLoad;
  var snap = gameData.limitedTimeOffer();
  var now = gameData.serverTime();
  if (!snap || snap.score === null || !now) return IDLE_TICK_MS;

  var free = await runFreeLine(snap, now);
  if (free.delay > 0) return free.delay;

  var tier = await runTierLine(snap);
  if (tier.delay > 0) return tier.delay;

  bus.emit(EVT.UI_REFRESH);

  // 择时：免费今日已解决且档位无待办 → 睡到下个日界；否则巡检等 push/LOGIN/表就绪
  if (tier.needsRetry) return IDLE_TICK_MS;
  var resolved = resolvedResetTs > 0 && gameData.serverTime() < resolvedResetTs;
  if (resolved) return sleepToTs(resolvedResetTs);
  if (free.progressed || tier.progressed) return IDLE_TICK_MS;
  return sleepToTs(gameData.nextDailyResetTs());
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: IDLE_TICK_MS });

/**
 * push 10053/LOGIN 的 limitedTimeOffer 字段回写：清本地进度镜像并 kick 重判。
 * 买礼包加进度（limitedTimeOfferScore）、0 点重置（limitedTimeOfferScoreFreeReward:"0"）、
 * 手动领过（"1"）都会命中；无相关字段的 10053 忽略。
 * @param {object} ev bus 事件（data 为 JSON 串或已解析对象）
 */
function onOfferPush(ev) {
  if (!aliveFn()) return;
  var d = safeParse(ev && ev.data) || {};
  var scoreHit = d.limitedTimeOfferScore != null;
  var freeHit = d.limitedTimeOfferScoreFreeReward != null;
  if (!scoreHit && !freeHit) return;
  if (scoreHit) scoreMirror = null; // 服务器权威进度到达，本地镜像作废
  log.debug(
    'push write-back (score=%s, free=%s), kick re-eval.',
    scoreHit ? d.limitedTimeOfferScore : '-',
    freeHit ? d.limitedTimeOfferScoreFreeReward : '-',
  );
  cycle.kick();
}

/**
 * 安装：取网络底座。缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  net = ctx.net;
  if (!net || !net.install()) {
    log.warn('install failed: pocketcc.net unavailable');
    net = null;
    return false;
  }
  log.info('installed.');
  return true;
}

/**
 * 运行：复位在飞态 → 订阅回写推送 → 回读日戳并立即判一拍。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  rejectStreak = 0;
  resolvedResetTs = 0;
  freeClaimedToday = false;
  scoreMirror = null;
  infoList = null;
  stampLoad = loadStamp();
  ctx.on.push(PUSH_USER_DATA_COMMON, onOfferPush);
  ctx.on.push(PUSH_LOGIN, onOfferPush);
  log.info('started.');
  cycle.kick();
}

/**
 * 向 reactor 注册本功能说明书：地图限定基地/大世界（base/world），常态本服（homeland）；
 * 不行军不参战故不设战斗门控；日常任务形态——面板出启用开关 + 一行只读当日进度。
 */
reactor.register({
  id: 'limitedTimeOffer',
  label: '特惠礼包',
  storageKey: 'pocketcc.feat.limitedTimeOffer',
  symbols: ['dataCenter'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: false,
  defaults: { enabled: false },
  fields: [
    {
      key: '_offerInfo',
      type: 'text',
      label: '今日',
      get: function () {
        var snap = gameData.limitedTimeOffer();
        if (!snap || snap.freeRewardReady === null) return '—'; // 数据未同步/玩法未开
        var now = gameData.serverTime();
        var claimedToday =
          freeClaimedToday && resolvedResetTs > 0 && now > 0 && now < resolvedResetTs;
        // 单行短文案（对齐每日特惠）：先报当日免费奖励，再报周档位待领数，最后才是完成态
        if (snap.freeRewardReady === true && !claimedToday) return '可领取';
        var rows = l10n.tableReady() ? l10n.tableRows('gift_points') : [];
        var pending =
          rows && rows.length && infoList
            ? computeClaimable(rows, infoList, currentScore(snap)).length
            : 0;
        if (pending > 0) return '可领 ' + pending + ' 档';
        if (snap.freeRewardReady === false || claimedToday) return dailyText(1, 1);
        return '—';
      },
    },
  ],
  toModuleCfg: function () {
    return {};
  },
  install: install,
  run: run,
});

// 单测导出（仅供 tests/feats/limited-time-offer.test.js 断言判据，运行期无消费方）
export { computeClaimable, cycleRun, install as installForTest };
/** 单测专用：复位在飞态（等价 run() 的复位段，不 kick 循环） */
export function resetForTest() {
  rejectStreak = 0;
  resolvedResetTs = 0;
  freeClaimedToday = false;
  scoreMirror = null;
  infoList = null;
  blocked = new Set();
  blockedWeekTs = -1;
  tierClaimedTotal = 0;
  stampLoad = null;
}
/** 单测专用：模拟刷新后的日戳回读（等价 run() 的 stampLoad 发起段） */
export function loadStampForTest() {
  stampLoad = loadStamp();
  return stampLoad;
}
