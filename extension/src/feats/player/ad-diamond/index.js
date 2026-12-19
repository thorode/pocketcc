/**
 * 广告奖励领取（AD_NEW 9706/9707 全档领取，reactor 说明书形态，玩家基础设置，单链）
 *
 * 玩法：主界面「广告特权」按 AD_NEW 每行一档（钻石/体力/英雄/强化等）每日配额发奖励，
 *   每领一次进入该槽 cd，配额跑完等日切重置。本 feat 复刻游戏 ADRewardItem.refreshItem 的同口径判据，
 *   把冷却到点的槽位逐条领回：9706 读服务器权威态（viewCount/lastViewTime），9707 {adNewId,cnt:1} 领取。
 *
 * 领取范围：**全档领取，不按奖励种类筛选**。服务器按 adNewId 发该档整包，协议层没有「槽内挑道具」
 *   的字段；按 reward 配置猜条目会把解析不出/道具未登记的档整档漏掉。reward 仅用于日志诊断标签。
 *   等级未达标的行按游戏 getAdRewardList 同口径排除；vip/月卡门槛交给服务器裁决。
 *
 * CD（与游戏同口径）：cdTime=floor(lastViewTime/1000)+cd；viewCount>=times 为当日封顶。
 *   单槽排干每发一条前重判 state，进冷却立即停；全部冷却睡到最早到点+缓冲，日切才清配额。
 *   AD_NEW 的 cd=0 时另设同槽最小间隔 SAME_SLOT_MIN_GAP_SEC：真机每领一次都隔一段广告播放，
 *   连发同槽会被服务器以 common_159995（param error）拒绝（2026-12-09 11981629951662 录制实证）。
 *
 * 与至尊月卡的关系：**开关开启且卡真正生效**时，其 9708 子链会一次领完当前全部 ready 档；
 *   本 feat 在每拍/每条领取前主动退位（面板同步置灰），避免两边抢同一批槽位。
 *   开关开启但卡未生效/已过期时不退位：月卡子链自身也会跳过，广告奖励必须由本 feat 领。
 *   卡到期后 cycle 下一拍自动恢复，不依赖开关事件。
 *
 * 面板同步：9706/9707 应答按官方 getAdReward 成功回调同一路径回灌 MonthCardController，
 *   已打开的「广告特权」面板立即重算，不必 F5 刷新页面。
 *
 * 鲁棒性（真机「只领到一部分」的修法）：单槽排干；瞬态未发出只跳过该槽；业务拒绝按槽静默 30 分钟；
 *   同轮最多 3 遍 9706 复核、最多 60 条 9707；日序变化清空拒绝静默。
 */
import { CODE_NOT_SENT, sleep, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { game } from '../../../core/game.js';
import { bits, gameData, l10n, CARD_ID_MONTHLY } from '../../../core/game-api.js';
import { item } from '../../../core/item.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { dailyText } from '../../../core/daily-stats.js';

import { CMD_WATCH_INFO, CMD_WATCH_REWARD } from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=AD-DIAMOND） */
const log = createLog('AD-DIAMOND');

/** @type {string} TableName.AD_NEW（="ad_new"），槽位配置表（times 配额 / cd 冷却秒 / level 开放等级） */
const TABLE_AD_NEW = 'AD_NEW';

/** @type {number} cd 到点唤醒的抖动余量（毫秒），避开服务器结算时序 */
const READY_BUFFER_MS = 1000 * 3;

/** @type {number} 数据未就绪/被拒后的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 15;

/** @type {number} 单睡上界（毫秒）：长冷却切成多拍，纯本地读零发包，防超长定时器漂移 */
const WAIT_CAP_MS = IDLE_TICK_MS * 8;

/** @type {number} 择时下界（毫秒）：cd 配置缺省/为 0 时防空转连点 */
const MIN_WAKE_MS = 1000 * 5;

/** @type {number} 瞬态未发出（在途频控/发送超时）的重试间隔（毫秒） */
const TRANSIENT_RETRY_MS = 1000 * 20;

/** @type {number} 连发 9707 的最小间隔（毫秒）：游戏 NetMgr 对 9707 配了 200ms 反连点闸，取 300 留裕量 */
const CLAIM_SEND_GAP_MS = 300;

/**
 * @type {number} 同槽两次领取的最小间隔（秒）：AD_NEW 的 cd 为 0 的行也不能连发。
 * 真机每次领取前都有一段广告播放（录制实测间隔 ≥15s）；同槽 300ms 内二次 9707 会被服务器
 * 以 common_159995（param error）拒绝（2026-12-09 11981629951662 录制实证）。
 */
const SAME_SLOT_MIN_GAP_SEC = 15;

/** @type {number} 单条 9707 瞬态未发出时的原地重试次数（含首发） */
const SEND_RETRY_TIMES = 3;

/** @type {number} 瞬态重试间隔（毫秒），须大于 9707 的 200ms 反连点闸 */
const SEND_RETRY_GAP_MS = 600;

/** @type {number} 单轮内最多做几遍「领取 → 复核 9706」 */
const MAX_PASSES = 3;

/** @type {number} 单轮 9707 发包总预算（配置 times 异常大时不至于把一轮拖成几十分钟） */
const MAX_CLAIMS_PER_ROUND = 60;

/** @type {number} 被服务器业务拒绝的槽位静默期（秒）：到期自动重试，不牵连其它槽 */
const REJECT_MEMO_SEC = 60 * 30;

/** @type {number} 日切唤醒缓冲（毫秒），对齐每日补给/矿洞的日界留白口径 */
const DAY_ROLL_BUFFER_MS = 1000 * 60 * 5;

/** @type {number} 游戏日界偏移（秒）：国服 0 点 = UTC 16:00，用于跨日清拒绝静默表 */
const GAME_DAY_RESET_OFFSET = 57600;

/** @type {number} ResourceType.Gold=10（仅用于诊断标签，不参与筛选） */
const RES_TYPE_GOLD = 10;

/** @type {number} 本地哨兵：9706 应答畸形（区别于服务器业务拒绝） */
const MALFORMED_RESPONSE = -2;

/** @type {string} 上一轮槽位摘要签名，仅用于「可领档变化」时打一行 info */
var slotSig = '';

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {Map<number, {viewCount:number, lastSec:number}>} 槽位态：9706 权威读入，9707 应答乐观补写 */
var stateById = new Map();

/** @type {Map<number, number>} 槽位拒绝静默到点（服务器秒） */
var rejectUntil = new Map();

/** @type {boolean} 9706 是否已成功读回过（未读回前面板进度显示 '—'） */
var infoReady = false;

/** @type {number} 上次观测到的游戏日序，用于跨日清空拒绝静默表 */
var dayKey = 0;

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 至尊月卡是否真正生效（卡存在且服务器时间未过 endTime），与月卡两条子链同判据。
 * 只认卡本身，不认「至尊月卡」开关：开关开着但卡未买/已过期时，月卡子链会跳过，广告奖励必须由本 feat 领。
 * @returns {boolean}
 */
function monthlyCardActive() {
  var now = gameData.serverTime();
  var card = gameData.monthlyCard(CARD_ID_MONTHLY);
  return !!(now && card && now < card.endTime);
}

/**
 * 是否应由至尊月卡代领：月卡开关开启且卡真正生效。
 * @returns {boolean}
 */
function yieldsToMonthlyCard() {
  return reactor.isEnabled('monthlyCard') && monthlyCardActive();
}

/**
 * 把服务器应答的槽位态回灌游戏 MonthCardController（与官方 getAdReward 成功回调同一路径），
 * 让已打开的「广告特权」面板立即重算 viewCount，不必 F5。只回放服务器原样数据，不构造也不改写；
 * 官方控制器未初始化（_monthCardInfo 为空）时其方法内部自动忽略。
 * @param {Array<object>} infos adMonthCardWatchInfos，或单条 adMonthCardInfo 组成的数组
 */
function syncGameMonthlyCardPanel(infos) {
  if (!Array.isArray(infos) || !infos.length) return;
  try {
    var m = game.get('MonthCardController');
    var ctrl = m && m.default && m.default.Instance;
    if (ctrl && typeof ctrl.updateAdMonthCardInfo === 'function') ctrl.updateAdMonthCardInfo(infos);
  } catch (err) {
    log.debug('panel sync skipped: %s', err && err.message);
  }
}

/**
 * Int64 毫秒时刻归一：运行时 Long 实例有 toNumber，离线形态是 {_low,_high}，两侧都兜。
 * @param {*} v Long 实例 / 数字 / 数字串
 * @returns {number} 毫秒（无值/不可解析回 0）
 */
function toMs(v) {
  if (v == null) return 0;
  try {
    if (typeof v.toNumber === 'function') return Number(v.toNumber()) || 0;
  } catch (e) {}
  return Number(bits.int64Str(v)) || 0;
}

/**
 * 奖励清单的短标签：优先钻石，其次首条目名（仅诊断，解析不出回 ''）。
 * @param {Array<{type:number,id:number,name:string}>} items
 * @returns {string}
 */
function shortLabel(items) {
  if (!Array.isArray(items) || !items.length) return '';
  var it = items[0] || {};
  if (Number(it.type) === RES_TYPE_GOLD) return '钻石';
  var id = Number(it.id) | 0;
  return id > 0 ? item.label(id, it.name) : '资源';
}

/**
 * 奖励配置 id → 诊断标签（解析失败只回 ''，绝不参与筛选）。
 * @param {number} rid AD_NEW 行的 reward 配置 id（0=未配置）
 * @returns {string}
 */
function labelOfReward(rid) {
  if (!rid) return '';
  return shortLabel(gameData.rewardItems(rid));
}

/**
 * 可见槽位：只按 AD_NEW 行自身门槛筛——id 有效、配额>0、等级达标。刻意不读 reward。
 * @param {Array<object>} rows l10n.tableRows('AD_NEW')
 * @param {number} level 玩家等级
 * @returns {Array<{id:number, times:number, cd:number, rewardId:number}>}
 */
function visibleSlots(rows, level) {
  var lv = Number(level) || 0;
  var out = [];
  var arr = Array.isArray(rows) ? rows : [];
  for (var i = 0; i < arr.length; i++) {
    var r = arr[i] || {};
    var id = Number(r.id) || 0;
    var times = Number(r.times) || 0;
    if (!id || times <= 0) continue;
    var need = Number(r.level) || 0;
    if (need > 0 && lv < need) continue;
    out.push({ id: id, times: times, cd: Number(r.cd) || 0, rewardId: Number(r.reward) || 0 });
  }
  return out;
}

/**
 * 全部可参与槽位（AD_NEW 行），name 为诊断标签。
 * @returns {{id:number, times:number, cd:number, name:string}[]}
 */
function slots() {
  var vis = visibleSlots(l10n.tableRows(TABLE_AD_NEW), gameData.level());
  var out = [];
  for (var i = 0; i < vis.length; i++) {
    out.push({
      id: vis[i].id,
      times: vis[i].times,
      cd: vis[i].cd,
      name: labelOfReward(vis[i].rewardId),
    });
  }
  return out;
}

/**
 * 单槽位三态：ready 可领 / wait 冷却中 / capped 当日配额跑完。
 * @param {{id:number, times:number, cd:number}} slot
 * @param {number} now 服务器秒
 * @returns {{state:string, waitSec?:number}}
 */
function slotState(slot, now) {
  var st = stateById.get(slot.id);
  var used = st ? st.viewCount : 0;
  if (used >= slot.times) return { state: 'capped' };
  var cdTime = (st ? st.lastSec : 0) + Math.max(slot.cd, SAME_SLOT_MIN_GAP_SEC);
  if (now < cdTime) return { state: 'wait', waitSec: cdTime - now };
  return { state: 'ready' };
}

/**
 * 本遍可下手的槽位：跳过拒绝静默期内与本轮已判定发不出的槽，其余按 slotState 判 ready。
 * @param {object[]} list
 * @param {number} now
 * @param {Set<number>} [skip]
 * @returns {object[]}
 */
function readySlots(list, now, skip) {
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var id = list[i].id;
    if (skip && skip.has(id)) continue;
    if ((rejectUntil.get(id) || 0) > now) continue;
    if (slotState(list[i], now).state === 'ready') out.push(list[i]);
  }
  return out;
}

/**
 * 游戏日序（秒→日）：国服 0 点对齐，用于跨日清空拒绝静默表。
 * @param {number} now 服务器秒
 * @returns {number}
 */
function gameDayKey(now) {
  return Math.floor((Number(now) - GAME_DAY_RESET_OFFSET) / 86400) || 0;
}

/**
 * 全部槽位当日封顶：睡到下一个服务器日界 + 缓冲（日界不可得退巡检，封顶 26h 防时钟异常超睡）。
 * @returns {number} 毫秒
 */
function dayRollDelay() {
  var next = gameData.nextDailyResetTs();
  var now = gameData.serverTime();
  if (!next || !now) return IDLE_TICK_MS;
  var ms = (next - now) * 1000 + DAY_ROLL_BUFFER_MS;
  return Math.min(Math.max(ms, IDLE_TICK_MS), 1000 * 60 * 60 * 26);
}

/**
 * 按各槽位态出择时：取最早到点（冷却 or 拒绝静默，夹 [MIN_WAKE, WAIT_CAP]）；
 * 若到点在日界之后，先睡到日界+缓冲再复核，避免跨日冷却把 quota 重置后的领取拖晚。
 * @param {object[]} list
 * @param {number} now 服务器秒
 * @returns {number} 毫秒
 */
function delayFor(list, now) {
  var minWaitSec = 0;
  var anyRemaining = false;
  for (var i = 0; i < list.length; i++) {
    var slot = list[i];
    var s = slotState(slot, now);
    if (s.state === 'capped') continue;
    anyRemaining = true;
    var ru = rejectUntil.get(slot.id) || 0;
    var wait;
    if (ru > now) wait = ru - now;
    else if (s.state === 'wait') wait = s.waitSec;
    else return MIN_WAKE_MS;
    if (!minWaitSec || wait < minWaitSec) minWaitSec = wait;
  }
  if (!anyRemaining) return dayRollDelay();
  var ms = Math.min(Math.max(minWaitSec * 1000 + READY_BUFFER_MS, MIN_WAKE_MS), WAIT_CAP_MS);
  var next = gameData.nextDailyResetTs();
  if (next) {
    var toReset = (next - now) * 1000 + DAY_ROLL_BUFFER_MS;
    ms = Math.min(ms, Math.max(toReset, MIN_WAKE_MS));
  }
  return ms;
}

/**
 * 直发 9706 拉各槽位当日已领态并整表覆盖 stateById（服务器权威）。永不 reject。
 * @returns {Promise<{ok:boolean, code:number, data?:*, reason?:string}>}
 */
async function fetchInfo() {
  if (!net) return { ok: false, code: CODE_NOT_SENT };
  var ret = await net.sendGuarded(
    CMD_WATCH_INFO,
    {},
    {
      protocol: 'sendPBV2',
      onError: function (err) {
        log.warn('cmd 9706 send threw: %s', err && err.message);
      },
    },
  );
  if (!ret || !ret.ok)
    return {
      ok: false,
      code: ret ? ret.code : CODE_NOT_SENT,
      data: ret && ret.data,
      reason: ret && ret.reason,
    };
  var list = ret.data && ret.data.adMonthCardWatchInfos;
  if (!Array.isArray(list)) {
    log.warn('cmd 9706 ack has no adMonthCardWatchInfos.', ret.data);
    return { ok: false, code: MALFORMED_RESPONSE };
  }
  stateById = new Map();
  var infos = [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i] || {};
    var id = Number(it.adNewId) || 0;
    if (!id) continue;
    stateById.set(id, {
      viewCount: Number(it.viewCount) || 0,
      lastSec: Math.floor(toMs(it.lastViewTime) / 1000),
    });
    infos.push(it);
  }
  syncGameMonthlyCardPanel(infos);
  infoReady = true;
  return { ok: true, code: 0 };
}

/**
 * 9707 应答里的道具条目 → 日志短串（itemId 经登记表译名；最多 6 项）。
 * @param {Array<{itemId:number, itemCount:number}>} items
 * @returns {string}
 */
function rewardText(items) {
  if (!Array.isArray(items) || !items.length) return '-';
  var parts = [];
  for (var i = 0; i < items.length && i < 6; i++) {
    var x = items[i] || {};
    var id = Number(x.itemId) | 0;
    parts.push((id ? item.label(id) : '道具') + '×' + (Number(x.itemCount) || 1));
  }
  if (items.length > 6) parts.push('…');
  return parts.join(',');
}

/**
 * 直发一条 9707 领某槽位一次（cnt=1，与真机逐次看点同形）。永不 reject。
 * @param {number} id 槽位 id
 * @param {number} times 领取前已领次数（应答缺 adMonthCardInfo 时兜底递增用）
 * @param {boolean} respectGate 是否走 isSending 在途闸门（首发 true；同槽重试 false）
 * @returns {Promise<{claimed:boolean, code:number, gold:number, items:number, data?:*, reason?:string}>}
 */
async function claimOnce(id, times, respectGate) {
  if (!net) return { claimed: false, code: CODE_NOT_SENT, gold: 0, items: 0 };
  var ret = await net.sendGuarded(
    CMD_WATCH_REWARD,
    { adNewId: id, cnt: 1 },
    {
      protocol: 'sendPBV2',
      gate: respectGate !== false,
      onError: function (err) {
        log.warn('cmd 9707 send threw: %s', err && err.message);
      },
    },
  );
  if (!ret || !ret.ok)
    return {
      claimed: false,
      code: ret ? ret.code : CODE_NOT_SENT,
      gold: 0,
      items: 0,
      data: ret && ret.data,
      reason: ret && ret.reason,
    };
  var info = ret.data && ret.data.adMonthCardInfo;
  if (info && Number(info.adNewId) === id) {
    stateById.set(id, {
      viewCount: Number(info.viewCount) || times + 1,
      lastSec: Math.floor(toMs(info.lastViewTime) / 1000) || gameData.serverTime(),
    });
    syncGameMonthlyCardPanel([info]);
  } else {
    // 应答没带回槽位态：按「now + times+1」兜底，下一轮 9706 会校正
    stateById.set(id, { viewCount: times + 1, lastSec: gameData.serverTime() });
  }
  var reward = ret.data && ret.data.reward;
  var res = reward && reward.resource;
  var gold = Number(res && res.gold) || 0;
  var got = Array.isArray(reward && reward.items) ? reward.items : [];
  log.info(
    'ad reward claimed (slot #%d, #%d today), gold=%d, items=%s.',
    id,
    times + 1,
    gold,
    rewardText(got),
  );
  return { claimed: true, code: 0, gold: gold, items: got.length };
}

/**
 * 领某槽位一次（带瞬态原地重试）。首发走闸门，重试绕过闸门（上一条已 await 到应答）。
 * 仅对 CODE_NOT_SENT 重试；业务拒绝/成功立即返回，绝不重复领已成功的槽。
 * @param {number} id
 * @param {number} times
 * @returns {Promise<object>}
 */
async function claimWithRetry(id, times) {
  var res = null;
  for (var i = 0; i < SEND_RETRY_TIMES; i++) {
    res = await claimOnce(id, times, i === 0);
    if (res.claimed || res.code !== CODE_NOT_SENT) return res;
    if (i + 1 >= SEND_RETRY_TIMES) break;
    log.debug('claim slot #%d not sent, retry %d/%d.', id, i + 1, SEND_RETRY_TIMES - 1);
    await sleep(SEND_RETRY_GAP_MS, ctxRef && ctxRef.signal);
    if (!aliveFn()) return res;
  }
  return res;
}

/**
 * 槽位态快照签名（仅可领档变化时打一行 info，避免每拍 9706 后刷屏）。
 * @param {object[]} list
 * @param {number} now 服务器秒
 * @returns {string}
 */
function slotSigOf(list, now) {
  var parts = [];
  for (var i = 0; i < list.length; i++) {
    var s = slotState(list[i], now);
    parts.push(list[i].id + ':' + s.state + (s.waitSec ? '@' + s.waitSec : ''));
  }
  return parts.join(',');
}

/**
 * 单轮：读权威态 → 逐槽排干 → 服务端复核最多 MAX_PASSES 遍；返回下次兜底唤醒间隔（毫秒）。
 * 瞬态未发出只跳过该槽（不牵连其它槽），业务拒绝按槽静默 REJECT_MEMO_SEC。
 * @returns {Promise<number>}
 */
async function cycleRun() {
  // 至尊月卡真正生效且其开关开启时主动退位；每拍重判，卡过期后自动恢复（跨功能门控读不到过期事件，故不靠它）
  if (yieldsToMonthlyCard()) {
    log.info('yielded to monthly card, stand by.');
    return IDLE_TICK_MS;
  }
  var list = slots();
  if (!list.length) {
    log.debug('no visible AD_NEW slot (table/level), poll later.');
    return IDLE_TICK_MS;
  }

  var info = await fetchInfo();
  if (!aliveFn()) return 0;
  if (!info.ok) {
    if (info.code === CODE_NOT_SENT) {
      log.debug('info transient (not sent/in-flight), retry soon.');
      return TRANSIENT_RETRY_MS;
    }
    if (info.code === MALFORMED_RESPONSE) {
      log.warn('info ack malformed, poll later.');
      return IDLE_TICK_MS;
    }
    log.info(
      'info rejected by server, poll later. code=%s;data=%s',
      info.code,
      rejectText(info) || '-',
    );
    return IDLE_TICK_MS;
  }

  var now = gameData.serverTime();
  var dk = gameDayKey(now);
  if (!dayKey) {
    dayKey = dk;
  } else if (dk !== dayKey) {
    dayKey = dk;
    rejectUntil.clear();
    log.info('game day rolled, reject memo cleared.');
  }

  var sig = slotSigOf(list, now);
  if (sig !== slotSig) {
    slotSig = sig;
    log.info('slots: %s', sig);
  }

  var claimed = 0;
  var gold = 0;
  var transient = false;
  var sentAny = false;
  var budget = MAX_CLAIMS_PER_ROUND;
  /** @type {Set<number>} 本轮瞬态发不出的槽：本轮不再碰，下拍重读 */
  var skip = new Set();

  for (var pass = 0; pass < MAX_PASSES && budget > 0; pass++) {
    var ready = readySlots(list, gameData.serverTime(), skip);
    if (!ready.length) break;
    var claimedInPass = 0;
    for (var i = 0; i < ready.length && budget > 0; i++) {
      var slot = ready[i];
      // 单槽排干：每发一条前重判 state，进冷却/封顶立即停
      while (budget > 0) {
        var s = slotState(slot, gameData.serverTime());
        if (s.state !== 'ready') break;
        // 在飞中月卡被开启且卡生效：立即收手，剩余槽位交给 9708，避免两边抢领
        if (yieldsToMonthlyCard()) {
          log.info('monthly card took over in flight, stop this round.');
          return IDLE_TICK_MS;
        }
        if (!aliveFn()) return 0;
        if (sentAny) {
          await sleep(CLAIM_SEND_GAP_MS, ctxRef && ctxRef.signal);
          if (!aliveFn()) return 0;
        }
        sentAny = true;
        var cur = stateById.get(slot.id);
        var res = await claimWithRetry(slot.id, cur ? cur.viewCount : 0);
        if (!aliveFn()) return 0;
        budget -= 1;
        if (res.claimed) {
          claimed += 1;
          claimedInPass += 1;
          gold += res.gold;
          continue;
        }
        if (res.code === CODE_NOT_SENT) {
          transient = true;
          skip.add(slot.id);
          log.warn('claim slot #%d not sent after retries, skip this round.', slot.id);
          break;
        }
        rejectUntil.set(slot.id, Math.floor(gameData.serverTime()) + REJECT_MEMO_SEC);
        log.info(
          'claim rejected (slot #%d, quiet %d min). code=%s;data=%s',
          slot.id,
          Math.round(REJECT_MEMO_SEC / 60),
          res.code,
          rejectText(res) || '-',
        );
        break;
      }
    }
    if (!claimedInPass) break;
    // 同一轮再读一次服务器态，校正 9707 应答缺失的槽位并看看还有没有下一遍
    if (budget > 0) {
      var again = await fetchInfo();
      if (!aliveFn()) return 0;
      if (!again.ok) {
        transient = transient || again.code === CODE_NOT_SENT;
        break;
      }
    }
  }

  if (claimed > 0) log.info('ad reward round: %d claim(s), gold=%d.', claimed, gold);
  if (transient && !claimed) return TRANSIENT_RETRY_MS;
  return delayFor(list, gameData.serverTime());
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: IDLE_TICK_MS });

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
 * 运行：复位内存态 → 立即判一拍。无 push 订阅（可否领取靠 9706 服务器权威态 + 本地 cd 钟算）。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  stateById = new Map();
  rejectUntil = new Map();
  infoReady = false;
  dayKey = 0;
  slotSig = '';
  log.info('started.');
  cycle.kick();
}

/**
 * 向 reactor 注册本功能说明书：地图限定基地/大世界（base/world），常态本服（homeland）；
 * 不行军不参战故不设战斗门控。至尊月卡生效中 available() 置灰，运行期由 cycleRun 每拍退位。
 */
reactor.register({
  id: 'adDiamond',
  label: '广告奖励领取',
  storageKey: 'pocketcc.feat.adDiamond',
  symbols: ['dataCenter', 'tableManager', 'tableName'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: false,
  defaults: { enabled: false },
  available: function () {
    if (yieldsToMonthlyCard()) return { ok: false, reason: '至尊月卡生效中，广告奖励由其一键领取' };
    return true;
  },
  fields: [
    {
      key: '_adInfo',
      type: 'text',
      label: '今日',
      get: function (c) {
        // 关闭态没有任何 9706 读数，用「未开启」区别于「开启但尚未读回」的 '—'。
        if (c && !c.enabled) return '未开启';
        if (yieldsToMonthlyCard()) return '已交至尊月卡';
        if (!infoReady) return '—';
        var list = slots();
        if (!list.length) return '—';
        var done = 0;
        var total = 0;
        for (var i = 0; i < list.length; i++) {
          var st = stateById.get(list[i].id);
          done += st ? Math.min(st.viewCount, list[i].times) : 0;
          total += list[i].times;
        }
        return dailyText(done, total);
      },
    },
  ],
  toModuleCfg: function () {
    return {};
  },
  install: install,
  run: run,
});

// 退位不用跨功能门控：门控只在开关/场景事件时重算，读不到「卡片到期」这一时刻，
// 会把本 feat 永久锁停。改为 cycle 每拍按 yieldsToMonthlyCard() 重判（含在飞中收手）。

/** @type {function():Promise<number>} 单测专用：跑一轮。 */
export { cycleRun as roundForTest };
/** @type {function(object):boolean} 单测专用：安装网络底座。 */
export { install as installForTest };
/** 单测专用：复位内存态，不启动 cycle。 */
export function resetForTest() {
  net = null;
  ctxRef = null;
  stateById = new Map();
  rejectUntil = new Map();
  infoReady = false;
  dayKey = 0;
  slotSig = '';
}
