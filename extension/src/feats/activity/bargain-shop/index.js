/**
 * 惊喜折扣砍价（惊喜折扣商城「砍一刀」，默认关闭，活动设置 → 惊喜折扣砍价）
 *
 * 玩法：活动期内，玩家把「惊喜折扣商城」商品卡分享到聊天（全频道），他人点卡片「砍一刀」帮其降价、
 *   砍的人得一份奖励（源码 `bargain_reward`）。本功能监听聊天消息，见到砍价分享卡即按协议砍一刀，
 *   不点卡、不开 UI、不移动。
 *
 * 触发源：聊天消息（频道 push 与私聊 pm 两类信封都订阅——用户要求「所有频道都砍」）。
 *   判据：`llm.t===ChatShareLinkType.BARGAIN(3)` 或带 `bargain_aid`（core/chat/classify 同口径）。
 *   分享者 uid = 消息发件人（FUuid）；自己的分享跳过（砍自己无意义/必拒）。
 *
 * 协议（公开 H5 game-subpack2.js `ActivityDiscountShopBargainPanel.onBtnBargainClick` + 2026-12-10 录制实证）：
 *   4124 RequestId.BARGAINSHOP_BARGAIN（V1 JSON，`NET.send`）：
 *     {aid:Number(bargain_aid), item_id:Number(bargain_item_id), uid:Number(FUuid)}，
 *     应答 s===0 成功、d={reward,reducePrice,isCritical}（reward=砍的人所得奖励）。业务拒绝（已砍/次数满/未开）不重试。
 *
 * 调度：边沿触发（聊天 push 驱动），无周期扫描，不套 createCycle。多卡串行 drain，
 *   收到卡立即发 4124（不拟手速延时）；4124 在途闸门回 CODE_NOT_SENT，退避 3s 重试（总尝试至多 3 次）。
 *   pause 由 runSeq 收手，未发出的卡回队保留，resume 后续跑。
 *   只在活动窗口内动作（见 constants.WINDOW_*）。
 *
 * 自动分享（shareChannel，默认 ''=关）：活动期内把惊喜折扣商城的商品逐个分享到所选频道，
 *   间隔取本地 60s 与服务端分享冷却的较大值（缺省冷却 120s，即实际约 2 分钟 1 个），全部分享完自动停止。
 *   协议同游戏 `ActivityDiscountShopBargainPanel`：
 *     ① 670 PostChatMsg（c 取所选频道，m='link'，llm={t:3, bargain_aid, bargain_item_id, bargain_reward}）；
 *     ② 分享卡发出成功后 4125 BARGAINSHOP_HELP {aid:Number, item_id:Number}（shareCallBack 同序）。
 *   商品表取 activity-hub 的 841 快照（extra.shopInfo，键=商品 id，order 排序）；已分享/已满 3 刀
 *   （bargainPlayerInfo≥3，游戏分享按钮此时禁用）的跳过。间隔取「本地 60s」与「游戏全局冷却
 *   extra.bargainShopCd + 配置表 20211112」较大值。已分享 id 落 storage 账本，刷新/重开不重发。
 *
 * 自动兑换打折券（autoExchange，默认关）：惊喜折扣商城活动开启时，去「常规活动 → 限时兑换」
 *   把打折券（3953010）兑满每日上限。真实协议（2026-12-10 录制实证）：活动列表里的 `ActivityExchange`
 *   活动（id 如 83200004）的 `atarget[]` 行（行 id 如 83000001、rewardXml.item=3953010）就是兑换行：
 *     今日已兑数 = 该行 num（841 快照 / 10904 推送随兑随更新）；每日上限 = CONVERT 配置表行(主键=行 id).times；
 *     消耗 = CONVERT 行 needItem（`道具|数量`）；兑换 = 860 GET_CONVERT_REWARD {aid:活动id, tid:行id, convertNum}，
 *     应答 d.num=今日累计兑换次数。剩余 = times - 今日已兑；num = min(剩余, 余额可负担)；
 *   兑满或连续两次业务拒绝落日戳，睡到次日 0 点 30 秒再来（瞬态拒绝先隔 5 分钟重试，不白丢一天）；
 *   货币不足不落戳，每 15 分钟重查（活动快照推送也会即时唤醒）。
 *   日戳带原因且可撤销：日界竞态下可能拿昨日 num=limit 的滞后快照把「兑满」打到今天，次日服务器
 *   尚未重置时不在落戳时刻复核（同样可能读到昨日数据），而是之后每轮用最新快照验伪，未满即撤销补兑；
 *   仅「连续业务拒绝」日戳当日不撤销。
 *
 * 打折券门槛：4124 每刀消耗 1 张「打折券」。背包 0 张不发（入队前置闸门 + 发送前复查，按可用数预扣）；
 *   服端仍回 bf_discount20（本地镜像滞后）时置 blocked，直到背包读数变化（用户兑换到券）才恢复。
 *   页面加载初期游戏背包模型可能未就绪（getItemAmount 对「条目未加载」同样回 0，无法与真 0 区分）：
 *   此时面板券数显示「—」，无券跳过的分享卡暂存至多 DEFER_CAP 张，券读数可用（或 10401 推送）后补砍，
 *   避免镜像滞后期间把卡静默丢光。
 *
 * 合规：只读游戏镜像（经 ACL，见 api.js）+ 直发 4124，不 OpenUI、不移动、不回写游戏数据。
 *   不行军不参战，offInCombat:false。生命周期由 reactor 托管（pause 自动摘聊天订阅）。
 */
import { CODE_NOT_SENT, rejectText, sleep } from '../../../core/util.js';
import { payloadOf } from '../../../core/net-payload.js';
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { gameData } from '../../../core/game-api.js';
import { chatApi } from '../../../core/chat.js';
import { storage } from '../../../core/storage.js';
import { activityHub } from '../../../core/activity-hub.js';
import { createCycle } from '../../../core/cycle.js';

import { bargain } from './api.js';
import {
  parseBargainShare,
  inWindow,
  activityWindowOpen,
  parseShopActivity,
  shareLinkPayload,
  pickShareItem,
  shareCounts,
  shareWaitMs,
  pickExchangeTarget,
  readExchangeTarget,
  parseNeedList,
  exchangePlan,
  exchangeLatchAction,
  EXCHANGE_DONE_FULL,
  EXCHANGE_DONE_REJECT,
  channelSendOpts,
} from './model.js';
import {
  CMD_BARGAIN_CUT,
  CMD_BARGAIN_HELP,
  CMD_PUSH_TOOL,
  CMD_GET_CONVERT_REWARD,
  COUPON_ITEM_ID,
  SHOW_UI_TYPE_DISCOUNT_SHOP,
  SHOW_UI_TYPE_EXCHANGE,
  WINDOW_START_SEC,
  WINDOW_END_SEC,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=BARGAIN） */
const log = createLog('BARGAIN');

/** @type {number} CODE_NOT_SENT 重试间隔（毫秒） */
const RETRY_DELAY_MS = 3000;

/** @type {number} CODE_NOT_SENT 最大重试次数（超过放弃该卡，打 warn） */
const MAX_RETRY = 3;

/** @type {number} 去重表容量上界（超出按插入序淘汰最旧） */
const SEEN_CAP = 512;

/** @type {number} 无券提示 info 日志的最小间隔（毫秒；期间逐卡落 debug 防刷屏） */
const NO_COUPON_LOG_GAP_MS = 60000;

/** @type {number} 无券时暂存分享卡容量上限（券到账后补砍；超限丢最旧） */
const DEFER_CAP = 20;

/** @type {number} 暂存卡最长等待（毫秒；过期丢弃，避免很久以后买券时成批补砍陈旧卡） */
const DEFER_TTL_MS = 10 * 60 * 1000;

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {number} run 世代号：pause→resume 后旧 drain 循环凭此收手 */
var runSeq = 0;

/** @type {boolean} drain 串行标志（同一时刻只处理一张卡，避开 4124 在途闸门） */
var busy = false;

/** @type {Array<{key:string, aid:*, itemId:*, uid:string, attempt:number, readyAt?:number}>} 待处理分享卡队列（FIFO；跨 pause 保留——聊天 push 不重发，丢卡不可找回） */
var queue = [];

/** @type {Map<string,number>} 已见分享卡去重表（key=uid|aid|itemId；跨 pause 保留） */
var seen = new Map();

/** @type {number} 本次运行成功砍价次数（面板只读展示） */
var cutCount = 0;

/** @type {boolean} 券读数是否可信（页面加载初期游戏背包模型可能未就绪，读 0 不可当真 0） */
var couponKnown = false;

/** @type {Array<{key:string, aid:*, itemId:*, uid:string, at:number}>} 无券跳过的分享卡暂存（券到账后补砍） */
var deferred = [];

/** @type {number} 已发出、背包推送尚未反映的券预扣数（防同一张券连发多刀） */
var couponPending = 0;

/** @type {number} 上次读到的券数（读数变化=背包推送已刷新，清零预扣与 blocked） */
var couponSeen = -1;

/** @type {boolean} 服端已判券不足时的封锁态（该读数下不再发 4124，等券数变化解锁） */
var couponBlocked = false;

/** @type {number} 最近一次「无券跳过」info 日志时刻（毫秒） */
var noCouponLogTs = 0;

/**
 * 功能是否仍在运行（drain 与在飞流程的存活判定）。
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 可用券数 = 背包读数 - 本地预扣；读数变化（背包推送到达）即清零预扣与服端封锁态。
 * 读数不可用/为 0 即返回 0——无券不砍。
 * @returns {number} 可再砍的刀数
 */
function couponsLeft() {
  var amt = bargain.couponCount();
  if (amt > 0) couponKnown = true; // 正数读数一定可信；镜像未就绪只会回 0
  if (amt !== couponSeen) {
    couponSeen = amt;
    couponPending = 0;
    couponBlocked = false;
  }
  return couponBlocked ? 0 : amt - couponPending;
}

/**
 * 面板用券数文本：读数未可信时显示「—」（加载初期读 0 不代表真没券）。
 * @returns {string}
 */
function couponText() {
  var left = couponsLeft(); // 读数本身置 couponKnown（正数才可信）
  return couponKnown ? String(Math.max(0, left)) : '—';
}

// ── 自动分享（砍价分享：按所选频道逐个发商品卡） ──────────────────────
/** @type {number} 本地最小分享间隔（毫秒）：1 分钟 1 个（用户口径） */
const SHARE_INTERVAL_MS = 60 * 1000;

/** @type {number} 无待办时的兜底重查间隔（毫秒） */
const SHARE_IDLE_MS = 60 * 1000;

/** @type {number} 分享失败（670 被拒/未发出）后的重试间隔（毫秒） */
const SHARE_RETRY_MS = 30 * 1000;

/** @type {number} hub 兜底 841 周期（毫秒；extra 变化另有 10912 推送唤醒） */
const SHARE_HUB_SCAN_MS = 60 * 1000;

/** @type {string} 自动分享账本存储键（已分享商品 id / 上次分享时刻，UID 隔离） */
const SHARE_LEDGER_NAME = 'bargainShop.shareLedger';

/** @type {{enabled:boolean, shareChannel:string, autoExchange:boolean}} 运行时配置（configure 每次面板变更重推） */
var cfg = { enabled: false, shareChannel: '', autoExchange: false };

/** @type {{actId:string, done:string[], lastAt:number}} 分享账本：按活动 id 归档已分享商品 */
var shareLedger = { actId: '', done: [], lastAt: 0 };

/** @type {boolean} 账本是否已从 storage 读回（未读回不分享，防刷新后重复发） */
var shareLedgerLoaded = false;

/** @type {Promise<void>|null} 在飞账本读取（单飞） */
var shareLoadP = null;

/** @type {boolean} 「全部分享完」只打一次 info */
var shareAllLogged = false;

/** @type {function():void|null} hub attach 的 detach（pause 手动释放） */
var detachHub = null;

/** @type {function():void|null} hub watch 的退订（pause 手动释放） */
var unwatchHub = null;

/**
 * 读回分享账本（单飞）；读失败不置 loaded、下一轮重试。
 * @returns {Promise<void>}
 */
function ensureShareLedger() {
  if (shareLedgerLoaded) return Promise.resolve();
  if (shareLoadP) return shareLoadP;
  shareLoadP = Promise.resolve(storage.data.get(SHARE_LEDGER_NAME))
    .then(function (saved) {
      shareLoadP = null;
      shareLedgerLoaded = true;
      if (saved && typeof saved === 'object') {
        if (saved.actId != null) shareLedger.actId = String(saved.actId);
        if (Array.isArray(saved.done)) shareLedger.done = saved.done.map(String);
        if (Number.isFinite(saved.lastAt)) shareLedger.lastAt = saved.lastAt;
      }
    })
    .catch(function (err) {
      shareLoadP = null;
      log.warn('share ledger load failed, retry later. %s', err && err.message);
    });
  return shareLoadP;
}

/** 分享账本落盘（fire-and-forget；内存账本仍是本轮真相） */
function persistShareLedger() {
  if (!shareLedgerLoaded) return;
  Promise.resolve(
    storage.data.set(SHARE_LEDGER_NAME, {
      actId: shareLedger.actId,
      done: shareLedger.done,
      lastAt: shareLedger.lastAt,
    }),
  ).catch(function (err) {
    log.warn('share ledger persist failed. %s', err && err.message);
  });
}

/**
 * 活动切换（新一期活动 id 不同）时重置已分享清单。
 * @param {string} aid 当前活动 id
 */
function syncShareActivity(aid) {
  if (shareLedger.actId === aid) return;
  shareLedger.actId = aid;
  shareLedger.done = [];
  shareLedger.lastAt = 0;
  shareAllLogged = false;
  persistShareLedger();
}

/**
 * 分享一个商品到所选频道：670 链接卡 → 成功后 4125 求砍通知（游戏 shareCallBack 同序）。
 * 670 成功即记入账本（分享卡已上线）；4125 失败只记 info，不影响「已分享」。
 * @param {object} shop parseShopActivity 结果
 * @param {{id:string}} item 待分享商品
 * @param {string} channelKey 频道下拉选中项（'world'|'alliance'|'c<N>:<roomId>'，见 channelSendOpts）
 * @returns {Promise<boolean>} 是否发出
 */
async function shareOne(shop, item, channelKey) {
  var chat = chatApi;
  if (!chat) {
    log.warn('share skipped: pocketcc.chat unavailable.');
    return false;
  }
  var sendOpts = channelSendOpts(channelKey);
  if (!sendOpts) {
    log.warn('share skipped: unknown channel. key=%s', channelKey);
    return false;
  }
  var llm = JSON.stringify(shareLinkPayload(shop, item.id));
  var ret;
  try {
    ret = await chat.send('link', Object.assign({ llm: llm }, sendOpts));
  } catch (err) {
    log.warn(
      'cmd 670 share threw. item=%s;channel=%s;err=%s',
      item.id,
      channelKey,
      err && err.message,
    );
    return false;
  }
  // 670 应答：成功 data 是 '{"success":1,…}' JSON 串，业务拒（频控/禁言）为裸串
  var ack = null;
  try {
    ack = JSON.parse(String((ret && ret.data) || ''));
  } catch (e) {}
  if (!ret || !ret.ok || !ack || ack.success !== 1) {
    log.info(
      'cmd 670 share rejected. item=%s;code=%s;data=%s',
      item.id,
      ret && ret.code,
      ret && ret.data != null ? String(ret.data) : '-',
    );
    return false;
  }
  var h = await send(CMD_BARGAIN_HELP, { aid: Number(shop.aid), item_id: Number(item.id) });
  if (!h.ok)
    log.info(
      'cmd 4125 help rejected. item=%s;code=%s;data=%s',
      item.id,
      h.code,
      rejectText(h) || '-',
    );
  shareLedger.done.push(String(item.id));
  shareLedger.lastAt = Date.now();
  persistShareLedger();
  var c = shareCounts(shop.items, shareLedger.done);
  log.info(
    'share ok. item=%s;channel=%s;help=%s;progress=%d/%d;full=%d',
    item.id,
    channelKey,
    h.ok ? 'ok' : 'rejected',
    c.shared,
    c.total,
    c.full,
  );
  return true;
}

/** @type {object} 自动分享循环驱动器（模块级创建；run 里 kick，pause 由 alive 收口） */
var shareCycle;

/**
 * 分享循环一轮：读 hub 快照 → 取下一个待分享商品 → 节流闸 → 分享。
 * @returns {Promise<number>} 下一次兜底重查间隔（毫秒；<=0 立即再跑）
 */
async function shareCycleRun() {
  if (!cfg.shareChannel || !aliveFn()) return SHARE_IDLE_MS;
  if (!inWindow(bargain.serverTime(), WINDOW_START_SEC, WINDOW_END_SEC)) return SHARE_IDLE_MS;

  await ensureShareLedger();
  if (!shareLedgerLoaded) return SHARE_RETRY_MS;

  // 商品表同样过活动时间窗：快照里可能残留未开始/已过期的商城期，按 begintime/endtime 挡掉
  var shopAct = activityHub.getByUiType(SHOW_UI_TYPE_DISCOUNT_SHOP);
  var shop = activityWindowOpen(shopAct, bargain.serverTime()) ? parseShopActivity(shopAct) : null;
  if (!shop || !shop.items.length) {
    log.debug('share skip: discount shop snapshot not ready.');
    return SHARE_RETRY_MS;
  }
  syncShareActivity(shop.aid);

  var next = pickShareItem(shop.items, shareLedger.done);
  if (!next) {
    if (!shareAllLogged) {
      shareAllLogged = true;
      var done = shareCounts(shop.items, shareLedger.done);
      log.info(
        'all shareable items done. total=%d;shared=%d;full=%d',
        done.total,
        done.shared,
        done.full,
      );
    }
    return SHARE_IDLE_MS;
  }

  var wait = shareWaitMs(
    Date.now(),
    shareLedger.lastAt,
    shop.lastShareRaw,
    bargain.shareCdSec(),
    SHARE_INTERVAL_MS,
  );
  if (wait > 0) {
    log.debug('next share in %dms. item=%s;aid=%s', wait, next.id, shop.aid);
    return Math.max(1000, Math.min(wait, SHARE_IDLE_MS));
  }

  shareAllLogged = false;
  var ok = await shareOne(shop, next, cfg.shareChannel);
  if (!aliveFn()) return SHARE_IDLE_MS;
  return ok ? SHARE_INTERVAL_MS : SHARE_RETRY_MS;
}

shareCycle = createCycle({
  log: log,
  alive: aliveFn,
  run: shareCycleRun,
  fallback: SHARE_RETRY_MS,
});

// ── 自动兑换打折券（常规活动 → 限时兑换，860） ─────────────────────────
/** @type {number} 无事可做（活动未开/货币不足）时的重查间隔（毫秒） */
const EXCHANGE_IDLE_MS = 15 * 60 * 1000;

/** @type {number} 瞬态未发出/表未就绪的重试间隔（毫秒） */
const EXCHANGE_RETRY_MS = 30 * 1000;

/** @type {number} 860 业务拒绝后的观察期重试间隔（毫秒）：先重试一次，防瞬态拒绝白丢一天 */
const EXCHANGE_REJECT_RETRY_MS = 5 * 60 * 1000;

/** @type {number} 同一服务器日/同一行的连续业务拒绝次数达到此值才视为「今日完成」 */
const EXCHANGE_REJECT_DONE_COUNT = 2;

/** @type {number} 分批兑换间隔（毫秒；每批成功后重读快照继续） */
const EXCHANGE_BATCH_GAP_MS = 2000;

/** @type {number} 睡过服务器日界的缓冲（毫秒）：次日 0 点 + 30 秒 */
const EXCHANGE_DAY_BUFFER_MS = 30 * 1000;

/** @type {string} 兑换日戳存储键（已兑满/被拒的服务器日；跨刷新防重兑） */
const EXCHANGE_STAMP_NAME = 'bargainShop.exchangeDay';

/** @type {number} 货币不足日志限频（毫秒） */
const EXCHANGE_CURRENCY_LOG_GAP_MS = 10 * 60 * 1000;

/** @type {{day:string, reason:string}} 兑换日戳：day=服务器日界绝对毫秒串（''=未完成/未知）；reason='full'|'reject' */
var exchangeStamp = { day: '', reason: '' };

/** @type {boolean} 日戳是否已读回（未读回不兑换，防刷新后重复打满） */
var exchangeStampLoaded = false;

/** @type {Promise<void>|null} 在飞日戳读取（单飞） */
var exchangeLoadP = null;

/** @type {boolean} 表行 times 非法只告警一次 */
var exchangeRowWarned = false;

/** @type {number} 最近一次「货币不足」info 时刻（毫秒） */
var exchangeCurrencyLogTs = 0;

/** @type {{day:string, num:number}} 860 应答回报的今日累计兑换数（快照滞后时兜底，跨日作废） */
var exchangeDone = { day: '', num: 0 };

/** @type {{day:string, tid:number, count:number}} 860 连续业务拒绝计数（按服务器日+行归档，成功即清零） */
var exchangeRejects = { day: '', tid: 0, count: 0 };

/** @type {object} 兑换循环驱动器 */
var exchangeCycle;

/**
 * 当前服务器日界键（绝对毫秒串；时钟不可用回 ''）。
 * @returns {string}
 */
function currentServerDayKey() {
  try {
    var ms = gameData.serverDayStartMs();
    return ms > 0 ? String(ms) : '';
  } catch (e) {
    return '';
  }
}

/** @returns {boolean} 今日是否已兑换完成（兑满或业务拒绝） */
function exchangeDoneToday() {
  var key = currentServerDayKey();
  return !!key && exchangeStamp.day === key;
}

/**
 * 读回兑换日戳（单飞）；读失败不置 loaded、下一轮重试。
 * @returns {Promise<void>}
 */
function ensureExchangeStamp() {
  if (exchangeStampLoaded) return Promise.resolve();
  if (exchangeLoadP) return exchangeLoadP;
  exchangeLoadP = Promise.resolve(storage.data.get(EXCHANGE_STAMP_NAME))
    .then(function (saved) {
      exchangeLoadP = null;
      exchangeStampLoaded = true;
      if (saved && typeof saved === 'object' && saved.day != null) {
        exchangeStamp.day = String(saved.day);
        // 旧版只存 day：按「兑满」处理，若新快照显示未满会被撤销（日界竞态误锁的自愈路径）
        exchangeStamp.reason =
          saved.reason === EXCHANGE_DONE_REJECT ? EXCHANGE_DONE_REJECT : EXCHANGE_DONE_FULL;
      }
    })
    .catch(function (err) {
      exchangeLoadP = null;
      log.warn('exchange stamp load failed, retry later. %s', err && err.message);
    });
  return exchangeLoadP;
}

/** 兑换日戳落盘（fire-and-forget） */
function persistExchangeStamp() {
  if (!exchangeStampLoaded) return;
  Promise.resolve(
    storage.data.set(EXCHANGE_STAMP_NAME, { day: exchangeStamp.day, reason: exchangeStamp.reason }),
  ).catch(function (err) {
    log.warn('exchange stamp persist failed. %s', err && err.message);
  });
}

/**
 * 标记今日已兑换完成（次日服务器日界后自动解禁）。
 * @param {string} [reason] full（兑满，默认）/ reject（连续业务拒绝）
 * @param {string} [dayKey] 归属服务器日（默认当前；860 跨日界应答须传发起时刻的日键）
 */
function markExchangeDayDone(reason, dayKey) {
  var key = dayKey || currentServerDayKey();
  if (!key) return;
  exchangeStamp.day = key;
  exchangeStamp.reason =
    reason === EXCHANGE_DONE_REJECT ? EXCHANGE_DONE_REJECT : EXCHANGE_DONE_FULL;
  persistExchangeStamp();
}

/** 撤销今日日戳（快照证明未兑满）：清空后本轮继续兑换。 */
function revokeExchangeDayDone() {
  exchangeStamp.day = '';
  exchangeStamp.reason = '';
  persistExchangeStamp();
}

/**
 * 睡到下一个服务器日界 + 30 秒；时钟不可用退空闲档。
 * 不设 15 分钟下限：临近日界落戳时也必须精确落在次日 0:00:30。
 * @returns {number} 毫秒
 */
function sleepToNextExchangeDay() {
  try {
    var next = gameData.nextDailyResetTs();
    if (!next) return EXCHANGE_IDLE_MS;
    var left = (next - bargain.serverTime()) * 1000 + EXCHANGE_DAY_BUFFER_MS;
    return Math.max(left, EXCHANGE_RETRY_MS);
  } catch (e) {
    return EXCHANGE_IDLE_MS;
  }
}

/**
 * 快照今日已兑换数与本端 860 累计取大（快照推送滞后时防同批重发）：跨日作废本端累计。
 * @param {number} snapshotNum 活动 atarget 行 num（服务器日重置）
 * @returns {number}
 */
function exchangedToday(snapshotNum) {
  var key = currentServerDayKey();
  if (!key || exchangeDone.day !== key) exchangeDone = { day: key || '', num: 0 };
  return Math.max(Math.max(0, snapshotNum), exchangeDone.num);
}

/**
 * 兑换循环一轮：活动快照 atarget 行 → CONVERT 表 times/needItem → 860 分批兑换。
 * @returns {Promise<number>} 下一次重查间隔（毫秒）
 */
async function exchangeCycleRun() {
  if (!cfg.autoExchange || !aliveFn()) return EXCHANGE_IDLE_MS;

  // 用户口径：惊喜折扣商城开启期间才兑券（券的唯一用途是砍价，期外兑换无意义）
  var open = gameData.activityIsOpen('showUiType', SHOW_UI_TYPE_DISCOUNT_SHOP);
  if (open === false) return EXCHANGE_IDLE_MS;
  if (open !== true) return EXCHANGE_RETRY_MS; // 控制器未就绪：短重试

  await ensureExchangeStamp();
  if (!exchangeStampLoaded) return EXCHANGE_RETRY_MS;

  // 快照里可能有多个 ActivityExchange 期（如常驻兑换 2031 到期的活动），逐个找打折券行。
  // 必须过活动自身时间窗（begintime/endtime）：未开始/已过期的期也可能带 state=0 的券行，
  // 挑错了会打 860 到无效活动上，被拒后还要等次日。
  var candidates = activityHub.list();
  var nowSec = bargain.serverTime();
  var act = null;
  var target = null;
  for (var c = 0; c < candidates.length; c++) {
    var cand = candidates[c];
    if (!cand || cand.showUiType !== SHOW_UI_TYPE_EXCHANGE) continue;
    if (!activityWindowOpen(cand, nowSec)) continue;
    var hit = pickExchangeTarget(cand, COUPON_ITEM_ID);
    if (hit && Number(hit.state) === 0) {
      act = cand;
      target = hit;
      break;
    }
  }
  if (!act) {
    log.debug('exchange skip: coupon row not found in any ActivityExchange snapshot.');
    return EXCHANGE_IDLE_MS;
  }
  var tgt = readExchangeTarget(target);
  if (!tgt) return EXCHANGE_IDLE_MS;

  var cfgRow = bargain.convertRow(tgt.tid);
  if (!cfgRow) {
    log.debug('exchange skip: CONVERT row not ready. tid=%s', tgt.tid);
    return EXCHANGE_RETRY_MS;
  }
  var limit = Number(cfgRow.times) || 0;
  if (!(limit > 0)) {
    if (!exchangeRowWarned) {
      exchangeRowWarned = true;
      log.warn('exchange row times invalid. tid=%s;times=%s', tgt.tid, cfgRow.times);
    }
    return EXCHANGE_IDLE_MS;
  }

  // 日戳可撤销：日界竞态可能拿昨日 num=limit 的滞后快照把戳打到今天，而次日 0 点服务器尚未重置。
  // 不在落戳时复核（同样可能读到昨日数据），而是之后每轮用最新快照验伪：未兑满即撤销继续。
  var exchanged = exchangedToday(tgt.num);
  var latch = exchangeLatchAction(exchangeDoneToday(), exchangeStamp.reason, exchanged, limit);
  if (latch === 'sleep') return sleepToNextExchangeDay();
  if (latch === 'revoke') {
    log.info('exchange day stamp revoked. tid=%s;exchanged=%d;limit=%d', tgt.tid, exchanged, limit);
    revokeExchangeDayDone();
  }

  var needList = parseNeedList(cfgRow.needItem);
  var amounts = {};
  for (var i = 0; i < needList.length; i++)
    amounts[needList[i].id] = bargain.itemAmount(needList[i].id);
  var plan = exchangePlan(limit, exchanged, needList, amounts);

  if (plan.remaining <= 0) {
    log.info(
      'exchange done for today. tid=%s;exchanged=%d;limit=%d',
      tgt.tid,
      plan.exchanged,
      plan.limit,
    );
    markExchangeDayDone(EXCHANGE_DONE_FULL);
    return sleepToNextExchangeDay();
  }
  if (plan.num <= 0) {
    var now = Date.now();
    if (now - exchangeCurrencyLogTs >= EXCHANGE_CURRENCY_LOG_GAP_MS) {
      exchangeCurrencyLogTs = now;
      log.info(
        'exchange paused: currency insufficient. tid=%s;need=%s;exchanged=%d/%d',
        tgt.tid,
        cfgRow.needItem,
        plan.exchanged,
        plan.limit,
      );
    }
    return EXCHANGE_IDLE_MS;
  }

  // 应答可能跨服务器日界：累计数/日戳都锚定发起时刻的日键，避免把昨日累计记到今日
  var reqDay = currentServerDayKey();
  var res = await send(CMD_GET_CONVERT_REWARD, {
    aid: Number(act.id),
    tid: tgt.tid,
    convertNum: plan.num,
  });
  if (!res.ok) {
    if (res.code === CODE_NOT_SENT) return EXCHANGE_RETRY_MS;
    // 业务拒绝不立即判「今日完成」：瞬态拒绝（并发/系统繁忙）会白丢一天。同一日同一行连续拒绝
    // EXCHANGE_REJECT_DONE_COUNT 次才落戳；真到上限时快照 num 通常会先到，重试一次即可收敛。
    var rday = reqDay;
    if (exchangeRejects.day !== rday || exchangeRejects.tid !== tgt.tid) {
      exchangeRejects = { day: rday, tid: tgt.tid, count: 0 };
    }
    exchangeRejects.count++;
    log.warn(
      'cmd 860 rejected. tid=%s;num=%d;code=%s;data=%s;try=%d',
      tgt.tid,
      plan.num,
      res.code,
      rejectText(res) || '-',
      exchangeRejects.count,
    );
    if (exchangeRejects.count >= EXCHANGE_REJECT_DONE_COUNT) {
      log.info('cmd 860 rejected repeatedly, mark day done. tid=%s', tgt.tid);
      markExchangeDayDone(EXCHANGE_DONE_REJECT, reqDay);
      return sleepToNextExchangeDay();
    }
    return EXCHANGE_REJECT_RETRY_MS;
  }
  exchangeRejects = { day: '', tid: 0, count: 0 };
  // 应答 d.num 是服务端权威累计（录制实证：860 resp {num, reward, aid, tid}）；缺失退回本地推算
  var d = payloadOf(res);
  var authoritative = d && typeof d === 'object' ? Number(d.num) : NaN;
  var now2 =
    Number.isFinite(authoritative) && authoritative >= 0
      ? authoritative
      : plan.exchanged + plan.num;
  exchangeDone = { day: reqDay, num: now2 };
  log.info('exchange ok. tid=%s;num=%d;now=%d/%d', tgt.tid, plan.num, now2, plan.limit);
  if (now2 >= plan.limit) markExchangeDayDone(EXCHANGE_DONE_FULL, reqDay);
  return EXCHANGE_BATCH_GAP_MS;
}

exchangeCycle = createCycle({
  log: log,
  alive: aliveFn,
  run: exchangeCycleRun,
  fallback: EXCHANGE_RETRY_MS,
});

/**
 * 无券跳过日志：info 限频 60s，其余逐卡 debug（避免整段无券时刷屏）。
 * @param {string} key 分享卡去重键
 */
function logNoCoupon(key) {
  var now = Date.now();
  if (now - noCouponLogTs >= NO_COUPON_LOG_GAP_MS) {
    noCouponLogTs = now;
    log.info('no bargain coupon, skip until exchanged. key=%s', key);
  } else {
    log.debug('no bargain coupon, skip. key=%s', key);
  }
}

/**
 * 暂存一张无券跳过的分享卡（去重键已进 seen；券读数可用后由 pumpDeferred 补砍）。
 * @param {{key:string, aid:*, itemId:*, uid:string}} card
 */
function deferShare(card) {
  deferred.push({
    key: card.key,
    aid: card.aid,
    itemId: card.itemId,
    uid: card.uid,
    at: Date.now(),
  });
  while (deferred.length > DEFER_CAP) deferred.shift();
}

/**
 * 券可用时把暂存的分享卡补进队列（过期丢弃）。只在聊天推送 / 券数推送时调用，不设周期扫描。
 */
function pumpDeferred() {
  if (!deferred.length) return;
  var now = Date.now();
  deferred = deferred.filter(function (d) {
    return now - d.at <= DEFER_TTL_MS;
  });
  if (!deferred.length || couponsLeft() <= 0) return;
  for (var i = 0; i < deferred.length; i++) {
    var d = deferred[i];
    queue.push({ key: d.key, aid: d.aid, itemId: d.itemId, uid: d.uid, attempt: 0 });
  }
  log.info('coupon available, replay %d deferred bargain share(s).', deferred.length);
  deferred = [];
  drain();
}

/**
 * 直发一条 V1 JSON 并归一化，永不 reject：同 cmd 在途回落 CODE_NOT_SENT 哨兵。
 * 4124 走游戏 `NET.send`（旧 JSON 通道），故 protocol 用默认 'send'。
 * @param {number} cmd 命令号
 * @param {object} body 载荷
 * @returns {Promise<object>} Ret {code,data,ok}
 */
async function send(cmd, body) {
  return net.sendGuarded(cmd, body, {
    protocol: 'send',
    onError: function (err) {
      log.warn('cmd %d send threw: %s', cmd, err && err.message);
    },
  });
}

// ── 聊天入口 ──────────────────────────────────────────────────────────
/**
 * 聊天入口（push/pm 共用）：过滤砍价分享卡 + 前置闸门 + 入队。永不 throw。
 * @param {object} msg 聊天 socket 消息项
 */
function onChatPush(msg) {
  if (!aliveFn() || !msg || typeof msg !== 'object') return;
  var share = parseBargainShare(msg);
  if (!share) return;

  if (share.sharerUid === bargain.myUid()) {
    log.debug('own bargain share, skip. key=%s', share.key);
    return;
  }
  if (!inWindow(bargain.serverTime(), WINDOW_START_SEC, WINDOW_END_SEC)) return; // 期外静默
  if (seen.has(share.key)) {
    log.debug('bargain share already handled, skip. key=%s', share.key);
    return;
  }

  seen.set(share.key, 1);
  if (seen.size > SEEN_CAP) seen.delete(seen.keys().next().value);

  pumpDeferred(); // 券可能已到账：先把暂存的卡补进队列
  if (couponsLeft() <= 0) {
    logNoCoupon(share.key); // 无券不入队，暂存等券到账后补砍（含加载初期镜像未就绪的假 0）
    deferShare({ key: share.key, aid: share.aid, itemId: share.itemId, uid: share.sharerUid });
    return;
  }

  queue.push({
    key: share.key,
    aid: share.aid,
    itemId: share.itemId,
    uid: share.sharerUid,
    attempt: 0,
  });
  log.debug('bargain share queued. key=%s;q=%d', share.key, queue.length);
  drain();
}

// ── 串行处理 ──────────────────────────────────────────────────────────
/**
 * 串行 drain：逐卡砍一刀。run 世代变更、pause 或活动窗外即收手；未发出的卡放回队首，resume 后继续。
 */
async function drain() {
  if (busy) return;
  busy = true;
  var seq = runSeq;
  while (
    queue.length &&
    aliveFn() &&
    seq === runSeq &&
    inWindow(bargain.serverTime(), WINDOW_START_SEC, WINDOW_END_SEC)
  ) {
    var item = queue.shift();
    try {
      var wait = item.readyAt ? item.readyAt - Date.now() : 0; // 仅重试项有退避时刻；正常卡收到即发
      if (wait > 0) {
        await sleep(wait, ctxRef.signal);
        if (!aliveFn() || seq !== runSeq) {
          queue.unshift(item); // pause/世代收手：未发出的卡放回队首，resume 后继续
          break;
        }
      }
      await processItem(item, seq);
    } catch (err) {
      log.warn('process bargain cut threw. key=%s;err=%s', item.key, err && err.message);
    }
  }
  if (seq === runSeq) busy = false;
}

/**
 * CODE_NOT_SENT 重试：退避 3s（readyAt）后重新入队（attempt+1），超过 MAX_RETRY 放弃并告警。
 * 退避项走队列而非托管定时器：pause 清定时器时不丢卡。
 * @param {{key:string, aid:*, itemId:*, uid:string, attempt:number}} item 队列项
 */
function retryLater(item) {
  if (item.attempt + 1 >= MAX_RETRY) {
    log.warn('cmd 4124 not sent after %d attempts, drop. key=%s', MAX_RETRY, item.key);
    return;
  }
  queue.push({
    key: item.key,
    aid: item.aid,
    itemId: item.itemId,
    uid: item.uid,
    attempt: item.attempt + 1,
    readyAt: Date.now() + RETRY_DELAY_MS,
  });
  log.debug('cmd 4124 in flight, retry later. key=%s;attempt=%d', item.key, item.attempt + 1);
  drain();
}

/**
 * 处理一张分享卡：发 4124 砍一刀，按应答 s===0 判成功。
 * 载荷口径镜像游戏 `{aid,item_id,uid}`：aid/item_id 按游戏 Number；
 * uid 游戏亦 `Number(FUuid)`，此处对安全整数范围照搬 Number、超出（>2^53 的 64 位）改传字符串串防精度丢失。
 * @param {{key:string, aid:*, itemId:*, uid:string, attempt:number}} item 队列项
 * @param {number} seq 当前 run 世代号（await 后校验，跨世代即收手）
 */
async function processItem(item, seq) {
  if (couponsLeft() <= 0) {
    logNoCoupon(item.key); // 队首等待期间券被用光/服端已判无券：暂存待券到账后补砍
    deferShare({ key: item.key, aid: item.aid, itemId: item.itemId, uid: item.uid });
    return;
  }
  var uidNum = Number(item.uid);
  var uidBody =
    Number.isFinite(uidNum) && uidNum > 0 && uidNum <= Number.MAX_SAFE_INTEGER
      ? uidNum
      : String(item.uid);
  var body = { aid: Number(item.aid), item_id: Number(item.itemId), uid: uidBody };

  couponPending++; // 预扣 1 张：背包推送刷新前不再用同一张券发下一刀
  var r = await send(CMD_BARGAIN_CUT, body);
  // 预扣结算与运行态无关：仅「成功」可能已消耗；没发出/被拒都退回，避免 pause 竞态永久卡券
  if (!r.ok) couponPending = Math.max(0, couponPending - 1);
  if (!aliveFn() || seq !== runSeq) return; // 已收手：不重试、不记成功
  if (r.code === CODE_NOT_SENT) {
    retryLater(item);
    return;
  }
  if (!r.ok) {
    var why = rejectText(r) || '-';
    if (String(why).indexOf('bf_discount20') === 0) {
      // 本地镜像滞后：服端判券不足。该读数下封锁，等背包读数变化（用户兑换到券）再恢复。
      couponBlocked = true;
      couponPending = 0;
      log.warn('cmd 4124 rejected: bargain coupon insufficient. key=%s;data=%s', item.key, why);
    } else {
      log.info('cmd 4124 rejected. key=%s;code=%s;data=%s', item.key, r.code, why);
    }
    return;
  }

  cutCount++;
  var d = payloadOf(r) || {};
  var reward = d && typeof d === 'object' ? d.reward : null;
  var items = reward && Array.isArray(reward.items) ? reward.items : [];
  var itemText = items
    .map(function (it) {
      return it && it.itemId != null ? it.itemId + 'x' + (Number(it.itemCount) || 1) : '';
    })
    .filter(Boolean)
    .join(',');
  log.info(
    'bargain cut ok. key=%s;reduce=%d;critical=%d;rewardItems=%s;total=%d',
    item.key,
    d && typeof d === 'object' ? Number(d.reducePrice) || 0 : 0,
    d && typeof d === 'object' ? Number(d.isCritical) || 0 : 0,
    itemText || '-',
    cutCount,
  );
}

// ── 生命周期 ──────────────────────────────────────────────────────────
/**
 * 挂活动 hub 订阅（幂等）：841 快照 + 10904/10912 推送。
 * 惊喜折扣商城变化唤醒分享循环；常规兑换活动（ActivityExchange）变化唤醒兑换循环。
 * 分享频道或自动兑换任一开启时需要挂；两者都关即释放（避免纯砍价用户白白多一份 841 周期）。
 */
function attachShareHub() {
  if (detachHub) return;
  detachHub = activityHub.attach({ label: 'bargainShop', scanIntervalMs: SHARE_HUB_SCAN_MS });
  unwatchHub = activityHub.watch(
    function (a) {
      return (
        !!a &&
        (a.showUiType === SHOW_UI_TYPE_DISCOUNT_SHOP || a.showUiType === SHOW_UI_TYPE_EXCHANGE)
      );
    },
    function (a) {
      if (!aliveFn()) return;
      if (a && a.showUiType === SHOW_UI_TYPE_EXCHANGE) exchangeCycle.kick();
      else shareCycle.kick();
    },
    { label: 'bargainShop' },
  );
  shareCycle.kick();
  exchangeCycle.kick();
}

/** 释放 hub 订阅（pause / 分享与兑换都关时手动调用；hub 引用不归 reactor 托管）。 */
function detachShareHub() {
  if (unwatchHub) {
    unwatchHub();
    unwatchHub = null;
  }
  if (detachHub) {
    detachHub();
    detachHub = null;
  }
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
 * 运行：升世代号 → 挂聊天订阅（频道 push + 私聊 pm，覆盖全部频道）。
 * 去重表与待砍队列跨 pause/resume 保留（聊天 push 不重发，丢卡不可找回），resume 后若有残留先续跑。
 * 选了分享频道时同时挂 hub 并启动分享循环。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  runSeq++;
  busy = false;
  ctx.on.push(CMD_PUSH_TOOL, function (ev) {
    var d = ev && ev.data;
    if (!d || Number(d.itemId) !== COUPON_ITEM_ID) return;
    couponKnown = true;
    // 游戏背包模型更新与本事件的先后不保证：下一拍再读券数补砍
    ctx.setTimeout(pumpDeferred, 100);
  });
  ctx.on.chat('push', onChatPush);
  ctx.on.chat('pm', onChatPush);
  if (deferred.length) pumpDeferred(); // pause 期间券已到账：恢复后先补砍暂存卡
  if (queue.length) drain(); // 跨 pause 保留的待砍卡：恢复后继续处理
  if (cfg.shareChannel || cfg.autoExchange) attachShareHub();
  log.info(
    'started. watching bargain shares (all channels);coupons=%d;share=%s;autoExchange=%s',
    bargain.couponCount(),
    cfg.shareChannel || 'off',
    cfg.autoExchange,
  );
}

/**
 * 暂停：释放 hub 订阅（分享循环由 alive() 自然收口，在飞 670 完成后仍会记账）。
 */
function pause() {
  detachShareHub();
}

/**
 * 配置热更：分享频道或自动兑换任一开启即挂 hub，两者都关即摘；开启项即时踢一轮；都即刻生效。
 * @param {object} c 运行时配置
 */
function configure(c) {
  cfg = {
    enabled: !!(c && c.enabled),
    shareChannel: channelSendOpts(c && c.shareChannel) ? String(c.shareChannel) : '',
    autoExchange: !!(c && c.autoExchange),
  };
  if (aliveFn()) {
    if (cfg.shareChannel || cfg.autoExchange) attachShareHub();
    else detachShareHub();
  }
}

/** @type {Array<number>} 不进动态频道项的频道号：世界0（已列为固定项）/私聊1/联盟2（已列为固定项） */
const DYN_SKIP_CHANNELS = [0, 1, 2];

/**
 * 「砍价分享」下拉选项：关闭 → 联盟 → 世界 → 游戏频道头发现的动态频道（跨服/KVK/群聊等活动房）。
 * 动态项口径同 feats/system/map/quick-jump.js：同频道多房只列一项（群聊 5 例外带房号）。
 * @returns {Array<{value:string,label:string}>}
 */
function shareChannelOptions() {
  var opts = [
    { value: '', label: '关闭（不自动分享）' },
    { value: 'alliance', label: '联盟' },
    { value: 'world', label: '世界' },
  ];
  var chat = chatApi;
  if (!chat || typeof chat.chatHeads !== 'function') return opts;
  var seen = Object.create(null);
  try {
    for (var h of chat.chatHeads()) {
      if (!h || h.id == null) continue;
      var c = +h.channel;
      if (!isFinite(c) || DYN_SKIP_CHANNELS.indexOf(c) >= 0) continue;
      var key = c === 5 ? 'c5:' + String(h.id) : 'c' + c + ':room';
      if (seen[key]) continue;
      seen[key] = 1;
      opts.push({ value: key, label: (h.name || '频道' + c) + (c === 5 ? '·群' : '') });
    }
  } catch (e) {}
  return opts;
}

/**
 * 向 reactor 注册本功能说明书：面板出启用开关 + 一行本次已砍次数。
 * 限定本服（kinds:['homeland']）+ base/world：砍价/分享/兑换都依赖本服活动快照与联盟聊天，
 *   跳到盟决/跨服/无双等敌对地图时由 reactor 门控自动 pause（秘境原本就由 pab 隔离拦住）。
 * 战斗门控不适用（不行军不参战），offInCombat:false。
 * available 走 841 活动快照：列表里没有在期的「惊喜折扣商城」就整卡置灰（摇摇机/领域寻宝同口径）。
 */
reactor.register({
  id: 'bargainShop',
  label: '惊喜折扣砍价',
  storageKey: 'pocketcc.feat.bargainShop',
  kinds: ['homeland'],
  places: ['base', 'world'],
  offInCombat: false,
  // 面板可用性：活动未下发/未到时间 → 整卡置灰（null=控制器未就绪无从判定，按可用放行，不误灰）
  available: function () {
    return gameData.activityIsOpen('showUiType', SHOW_UI_TYPE_DISCOUNT_SHOP) === false
      ? { ok: false, reason: '惊喜折扣商城活动未开启' }
      : true;
  },
  defaults: { enabled: false, shareChannel: '', autoExchange: false },
  version: 2,
  // v1 的 autoShare 复选框（true=分享到联盟）→ v2 的分享频道下拉（''=关；'alliance'=联盟）。
  migrate: function (c) {
    if (!c.shareChannel && c.autoShare) c.shareChannel = 'alliance';
    delete c.autoShare;
    return c;
  },
  fields: [
    {
      key: 'shareChannel',
      type: 'select',
      label: '砍价分享',
      options: shareChannelOptions,
      hint: '活动期内逐个把商城商品分享到所选频道，间隔取 60s 与游戏分享冷却的较大值（缺省约 2 分钟 1 个）；已分享/已满3刀（游戏分享按钮禁用）的跳过，全部分享完自动停止',
    },
    {
      key: 'autoExchange',
      type: 'checkbox',
      label: '自动兑换打折券',
      hint: '仅惊喜折扣商城开启时生效；每日到「常规活动 → 限时兑换」把打折券兑满上限，兑满后次日 0 点 30 秒自动再来，货币不足每 15 分钟重查',
    },
    {
      key: '_bargainInfo',
      type: 'text',
      label: '惊喜折扣砍价',
      hint: '活动期内自动砍聊天里（全频道）的惊喜折扣分享卡，只砍别人的；背包无打折券时不砍（先到限时兑换获取）',
      get: function () {
        // 活动未开：与置灰同口径显示「—」，不展示误导性的本次运行计数
        if (gameData.activityIsOpen('showUiType', SHOW_UI_TYPE_DISCOUNT_SHOP) === false) return '—';
        return '已砍' + cutCount + '次·打折券剩' + couponText();
      },
    },
  ],
  toModuleCfg: function (c) {
    return {
      enabled: !!(c && c.enabled),
      shareChannel: channelSendOpts(c && c.shareChannel) ? String(c.shareChannel) : '',
      autoExchange: !!(c && c.autoExchange),
    };
  },
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
