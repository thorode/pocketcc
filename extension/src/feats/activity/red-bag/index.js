/**
 * 红包自动领取（26FEB 联盟红包，默认关闭，活动设置 → 基础设置）
 *
 * 玩法：联盟玩家发「联盟红包」后，聊天频道会出现一张红包卡片（分享链接 t=56
 *   ChatShareLinkType.USER_RED_2026，extra={uuidStr,playerName,icon,endTime}）。点卡片进世界地图上的红包点
 *   打开详情弹窗可抢一包；每包每日总额度 10 次（DataConfig 251222003），先到先得、10 包抢光即止。
 *   本功能监听聊天推送，见到卡片直接走协议查详情并领取——不移动、不点地图、不开 UI。
 *
 * 触发源（只认聊天 llm.t=56）：
 *   - 26FEB 的联盟红包在 841 活动快照里**没有可用的活动实例**：本仓库全部 dashcam 录制 grep
 *     'ActivityRedPacket2026' 零命中、'\"cmd\":9896' 零命中（活动面板从未被打开/从未下发该
 *     showUiType）；聊天卡与世界上玩家红包点（实体 289）才是真实入口。故本 feat 不订阅
 *     activity-hub/841 快照，也不做 9896 列表兜底（无 aid 可用）。
 *   - NNewShareRedUser2026.updateShareLinkMsg 实证：卡片数据 = chatShareLinkData.extra；
 *     RedBagUser2026Pop.onClickShare 实证分享载荷同结构。llm/extra 的 JSON 串/对象两种形态都吃。
 *
 * 协议（源码 + 竞品双证据；本账号录制只有 QUERY 样本，RECEIVE 形态按源码判据落地）：
 *   9895 NRequestIdV2.REQ_26FEB_RECEIVE_PERSONAL_RED_BAG，sendPBV2：
 *     type=1 QUERY   {uuidStr} → {state,itemId,records[{uid,playerInfo,itemNum,createMs,headFrameId}],
 *                     sendPlayerInfo,sendHeadFrameId,endMs(Int64 毫秒)}；不消耗额度。
 *     type=2 RECEIVE {uuidStr} → 同构 + **reward**（CommonRewardPanel 服务器奖励，成功唯一判据）。
 *   报文实证 dashcam 会话 14179309129759（20261129T174019）：QUERY 4 发全为
 *     {uuidStr:"4951328126830535688",type:1}（面板已抢光态，records.length=10=para4）。
 *   竞品B server-js.js L26905 RedPacket2026：QUERY 预检通过后 RECEIVE 直领、全程不移动；
 *   预检判据 state!=0 / endMs 过期 / records 含自己 / records.length>=ITEM.para4 即跳过。
 *
 * 判据（对齐 RedBagUser2026Pop.updateUI 的按钮禁用链，见 model.js）：
 *   已领（records 含本人 uid）→ 包满（records.length>=para4，抢光）→ 过期（endMs<=ServerTime）
 *   → 今日额度（UserData.getUserRedReciveNum()[289] >= 251222003）→ 发 RECEIVE。
 *   成功判据只认应答 reward 非空（空应答不得记成功）；无 reward 按 info 记未获得，不重试。
 *
 * 调度：边沿触发（聊天 push 驱动），无周期扫描，不套 createCycle。多卡串行 drain，
 *   每包处理前随机 1~3s（拟手速，避免机械秒抢）；9895 同 cmd 在途闸门会回 CODE_NOT_SENT，
 *   3s 后重试至多 3 次；业务拒绝不重试。pause/resume 由 runSeq 世代号收手。
 *
 * 合规：只读游戏镜像（经 ACL，见 api.js）+ 直发 9895，不 OpenUI、不移动、不回写游戏数据。
 *   不行军不参战，offInCombat:false。生命周期由 reactor 托管（pause 自动摘聊天订阅）。
 */
import { CODE_NOT_SENT, rejectText, sleep } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { dailyText } from '../../../core/daily-stats.js';
import { reactor } from '../../../core/reactor.js';

import { redBag } from './api.js';
import { judgeClaimable, parseUserRedLink, quotaReached } from './model.js';
import { CMD_PERSONAL_RED_BAG, TYPE_QUERY, TYPE_RECEIVE } from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=RED-BAG） */
const log = createLog('RED-BAG');

/** @type {number} CODE_NOT_SENT 重试间隔（毫秒） */
const RETRY_DELAY_MS = 3000;

/** @type {number} CODE_NOT_SENT 最大重试次数（超过放弃该包，打 warn） */
const MAX_RETRY = 3;

/** @type {number} 去重表容量上界（超出按插入序淘汰最旧） */
const SEEN_CAP = 512;

/** @type {number} 领取前随机延迟下界（毫秒，拟手速） */
const CLAIM_DELAY_MIN_MS = 1000;

/** @type {number} 领取前随机延迟上界（毫秒） */
const CLAIM_DELAY_MAX_MS = 3000;

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {number} run 世代号：pause→resume 后旧 drain 循环凭此收手 */
var runSeq = 0;

/** @type {boolean} drain 串行标志（同一时刻只处理一个包，避开 9895 在途闸门） */
var busy = false;

/** @type {Array<{uuid:string, attempt:number}>} 待处理红包队列（FIFO） */
var queue = [];

/** @type {Map<string,number>} 已见红包 uuid 去重表（插入序，容量上界 SEEN_CAP；跨 pause 保留） */
var seen = new Map();

/**
 * 功能是否仍在运行（drain 与在飞流程的存活判定）。
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 直发一条 PBV2 并归一化，永不 reject：同 cmd 在途回落 CODE_NOT_SENT 哨兵。
 * @param {number} cmd 命令号
 * @param {object} body 载荷
 * @returns {Promise<object>} Ret {code,data,ok}
 */
async function send(cmd, body) {
  return net.sendGuarded(cmd, body, {
    protocol: 'sendPBV2',
    onError: function (err) {
      log.warn('cmd %d send threw: %s', cmd, err && err.message);
    },
  });
}

/**
 * 额度闸（当前镜像口径）：已领次数达上限即停。镜像不可用时返回 false（不阻断，
 * 交给 9895 应答的 state/records 兜底）。
 * @returns {boolean} true=额度已满
 */
function overQuota() {
  var limit = redBag.dailyLimit();
  var done = redBag.claimedCount();
  if (done == null) return false; // 镜像不可用：交给服务端 state/records 兜底
  return quotaReached(done, limit);
}

// ── 聊天入口 ──────────────────────────────────────────────────────────
/**
 * chatpush 入口：同步过滤 t=56 联盟红包卡 + 前置闸门 + 入队。永不 throw。
 * @param {object} msg chatpush 载荷（单项对象，socket 实参原样）
 */
function onChatPush(msg) {
  if (!aliveFn() || !msg || typeof msg !== 'object') return;
  var link = parseUserRedLink(msg);
  if (!link) return;

  if (seen.has(link.uuid)) {
    log.debug('user red packet already handled, skip. uuid=%s', link.uuid);
    return;
  }
  if (redBag.claimedUuids().indexOf(link.uuid) >= 0) {
    log.debug('user red packet already received, skip. uuid=%s', link.uuid);
    return;
  }
  var nowSec = redBag.serverTime();
  if (link.endTime > 0 && nowSec > 0 && link.endTime <= nowSec) {
    log.debug(
      'stale user red packet skipped. uuid=%s;end=%s;now=%s',
      link.uuid,
      link.endTime,
      nowSec,
    );
    return;
  }
  if (overQuota()) {
    log.debug(
      'daily user red packet cap reached, skip. uuid=%s;daily=%s/%s',
      link.uuid,
      redBag.claimedCount(),
      redBag.dailyLimit(),
    );
    return;
  }

  seen.set(link.uuid, 1);
  if (seen.size > SEEN_CAP) seen.delete(seen.keys().next().value);

  queue.push({ uuid: link.uuid, attempt: 0 });
  log.debug('user red packet queued. uuid=%s;end=%s;q=%d', link.uuid, link.endTime, queue.length);
  drain();
}

// ── 串行处理 ──────────────────────────────────────────────────────────
/**
 * 串行 drain：逐包 QUERY→RECEIVE。run 世代变更或 pause 即收手；收尾只清自己世代的 busy，
 * 避免旧循环误清新 drain。
 */
async function drain() {
  if (busy) return;
  busy = true;
  var seq = runSeq;
  while (queue.length && aliveFn() && seq === runSeq) {
    var item = queue.shift();
    try {
      var wait =
        CLAIM_DELAY_MIN_MS +
        Math.floor(Math.random() * (CLAIM_DELAY_MAX_MS - CLAIM_DELAY_MIN_MS + 1));
      await sleep(wait, ctxRef.signal);
      if (!aliveFn() || seq !== runSeq) break;
      await processItem(item, seq);
    } catch (err) {
      log.warn('process user red packet threw. uuid=%s;err=%s', item.uuid, err && err.message);
    }
  }
  if (seq === runSeq) busy = false;
}

/**
 * CODE_NOT_SENT 重试：3s 后重新入队（attempt+1），超过 MAX_RETRY 放弃并告警。
 * @param {{uuid:string, attempt:number}} item 队列项
 */
function retryLater(item) {
  if (item.attempt + 1 >= MAX_RETRY) {
    log.warn('cmd 9895 not sent after %d attempts, drop. uuid=%s', MAX_RETRY, item.uuid);
    return;
  }
  var seq = runSeq;
  ctxRef.setTimeout(function () {
    if (!aliveFn() || seq !== runSeq) return;
    queue.push({ uuid: item.uuid, attempt: item.attempt + 1 });
    drain();
  }, RETRY_DELAY_MS);
  log.debug('cmd 9895 in flight, retry later. uuid=%s;attempt=%d', item.uuid, item.attempt + 1);
}

/**
 * 处理一个红包：QUERY 预检 → 判据通过后 RECEIVE 直领 → 按应答 reward 判成功。
 * @param {{uuid:string, attempt:number}} item 队列项
 * @param {number} seq 当前 run 世代号（await 后校验，跨世代即收手）
 */
async function processItem(item, seq) {
  // 排队期间可能被游戏 UI 领掉 / 额度用尽：发写请求前再对一次权威镜像
  if (redBag.claimedUuids().indexOf(item.uuid) >= 0) {
    log.debug('user red packet already received before claim, skip. uuid=%s', item.uuid);
    return;
  }
  if (overQuota()) {
    log.debug(
      'daily cap reached before claim, drop. uuid=%s;daily=%s/%s',
      item.uuid,
      redBag.claimedCount(),
      redBag.dailyLimit(),
    );
    return;
  }

  var q = await send(CMD_PERSONAL_RED_BAG, { uuidStr: item.uuid, type: TYPE_QUERY });
  if (!aliveFn() || seq !== runSeq) return;
  if (q.code === CODE_NOT_SENT) {
    retryLater(item);
    return;
  }
  if (!q.ok) {
    log.info(
      'cmd 9895 query rejected. uuid=%s;code=%s;data=%s',
      item.uuid,
      q.code,
      rejectText(q) || '-',
    );
    return;
  }

  var info = q.data || {};
  var verdict = judgeClaimable(info, {
    myUid: redBag.myUid(),
    serverSec: redBag.serverTime(),
    maxBags: redBag.itemMaxBags(info.itemId),
  });
  if (!verdict.claim) {
    log.debug(
      'user red packet not claimable. uuid=%s;reason=%s;state=%s;item=%s;records=%d',
      item.uuid,
      verdict.reason,
      info.state,
      info.itemId,
      Array.isArray(info.records) ? info.records.length : 0,
    );
    return;
  }

  var r = await send(CMD_PERSONAL_RED_BAG, { uuidStr: item.uuid, type: TYPE_RECEIVE });
  if (!aliveFn() || seq !== runSeq) return;
  if (r.code === CODE_NOT_SENT) {
    retryLater(item);
    return;
  }
  if (!r.ok) {
    log.info(
      'cmd 9895 receive rejected. uuid=%s;code=%s;data=%s',
      item.uuid,
      r.code,
      rejectText(r) || '-',
    );
    return;
  }

  var d = r.data || {};
  if (d.reward) {
    var gold = d.reward.resource ? Number(d.reward.resource.gold) || 0 : 0;
    log.info(
      'user red packet grabbed. uuid=%s;item=%s;gold=%d;daily=%s/%s',
      item.uuid,
      info.itemId,
      gold,
      redBag.claimedCount() == null ? '?' : redBag.claimedCount(),
      redBag.dailyLimit() || '?',
    );
  } else {
    log.info('cmd 9895 receive no reward. uuid=%s;state=%s', item.uuid, d.state);
  }
}

// ── 生命周期 ──────────────────────────────────────────────────────────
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
 * 运行：升世代号 + 清陈旧队列 → 挂聊天 push 订阅（任意频道）。
 * 去重表跨 pause/resume 保留（重复推同一条不重领）。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  runSeq++;
  queue = [];
  busy = false;
  ctx.on.chat('push', onChatPush);
  log.info('started. watching chat user red packets (t=56).');
}

/**
 * 向 reactor 注册本功能说明书：面板出启用开关 + 一行只读当日进度（额度/过期/抢光均为内置判据）。
 * 不声明 places/kinds：领取是纯网络动作，不依赖当前地图；战斗门控也不适用（不行军不参战）。
 */
reactor.register({
  id: 'redBag',
  label: '红包自动领取',
  storageKey: 'pocketcc.feat.redBag',
  symbols: ['dataCenter'],
  offInCombat: false,
  defaults: { enabled: false },
  fields: [
    {
      key: '_redBagInfo',
      type: 'text',
      label: '今日',
      hint: '只领聊天频道里的联盟红包（世界地图红包点不在此列）',
      get: function () {
        var done = redBag.claimedCount();
        var limit = redBag.dailyLimit();
        if (done == null) return '—';
        if (limit <= 0) return '今日 ' + done + ' 次';
        return dailyText(done, limit);
      },
    },
  ],
  toModuleCfg: function (c) {
    return { enabled: !!(c && c.enabled) };
  },
  install: install,
  run: run,
});
