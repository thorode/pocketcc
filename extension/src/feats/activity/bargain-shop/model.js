/**
 * activity/bargain-shop · 纯判据层（无浏览器全局、无游戏符号，单测直驱）。
 *
 * 两件事：
 *   ① 从聊天推送里认出「惊喜折扣商城」砍价分享卡，取出 {aid, itemId, sharerUid}。
 *      载荷形状对齐 `ActivityDiscountShopBargainPanel.onClickShare`：
 *      `llm = {t:ChatShareLinkType.BARGAIN(3), bargain_aid, bargain_item_id, bargain_reward}`；
 *      分享者 uid 取聊天消息发件人（频道 push 在 f/uid/fu 之一，私聊 pm 在 fu 对象内）。
 *      llm/linkMsg 两种落地形态（JSON 串 / 已解析对象）都要吃。
 *   ② 活动窗口判定（inWindow）。
 *   ③ 自动分享的纯判据：841 活动快照 → 9 个商品、分享卡 llm、下一个待分享项、分享间隔等待。
 *   ④ 自动兑换的纯判据：在活动快照里找出打折券兑换行（atarget）、消耗拆分、余额可兑换数、每轮兑换计划。
 */
import { LINK_BARGAIN, SHOW_UI_TYPE_DISCOUNT_SHOP } from './constants.js';
import { safeParse } from '../../../core/util.js';

/** @type {number} 单个商品卡最多可砍刀数（面板 `bargainInfo.length<3` 才可分享，eachBargainSubtract 固定 3 档） */
export const MAX_CUTS_PER_ITEM = 3;

/**
 * 安全取对象：null→{}；已是对象原样；JSON 串尝试解析（非对象结果按「无」处理）。
 * 与 core/chat/normalize.js 的 asObj 同口径。
 * @param {*} v
 * @returns {object}
 */
function asObj(v) {
  if (v == null) return {};
  if (typeof v === 'object') return v;
  try {
    var o = JSON.parse(v);
    return o && typeof o === 'object' ? o : {};
  } catch (e) {
    return {};
  }
}

/**
 * 取链接载荷对象：字符串先 JSON.parse；linkMsg 嵌套（字符串或对象）优先顶替 llm 本体。
 * @param {*} raw msg.llm 原值
 * @returns {object|null}
 */
function linkPayload(raw) {
  var llm = raw;
  if (typeof llm === 'string') llm = safeParse(llm);
  if (!llm || typeof llm !== 'object') return null;
  if (llm.linkMsg != null) {
    var inner = typeof llm.linkMsg === 'string' ? safeParse(llm.linkMsg) : llm.linkMsg;
    if (inner && typeof inner === 'object') llm = inner;
  }
  return llm;
}

/**
 * 从聊天消息里取分享者 uid（区分频道 push 与私聊 pm 两种信封）。
 * 优先级对齐 core/chat/normalize.js：f.uid → fu.uid → msg.uid → 裸 fu 串。
 * @param {object} msg 聊天 socket push/pm 项
 * @returns {string} 分享者 uid 串；取不到返回 ''
 */
function authorUid(msg) {
  var f = asObj(msg.f);
  if (f && typeof f === 'object' && f.uid != null) return String(f.uid);
  var fu = asObj(msg.fu);
  if (fu && typeof fu === 'object' && fu.uid != null) return String(fu.uid);
  if (msg.uid != null && String(msg.uid) !== '-1') return String(msg.uid);
  if (typeof msg.fu === 'string' || typeof msg.fu === 'number') return String(msg.fu);
  return '';
}

/**
 * 从一条聊天消息里解析「惊喜折扣商城」砍价分享卡（llm.t=3 或带 bargain_aid）。
 * @param {object} msg 聊天 socket 消息项（push/pm）
 * @returns {{aid:*, itemId:*, sharerUid:string, key:string}|null}
 *   aid/item_id 保留快照原始类型（发送时按游戏口径 Number）；缺 bargain_aid/bargain_item_id/uid 即 null
 */
export function parseBargainShare(msg) {
  if (!msg || typeof msg !== 'object') return null;
  var llm = linkPayload(msg.llm);
  if (!llm) return null;
  var aid = llm.bargain_aid;
  var itemId = llm.bargain_item_id;
  if (Number(llm.t) !== LINK_BARGAIN && aid == null) return null; // 砍价判据：t==3 或带 bargain_aid
  if (aid == null || itemId == null) return null; // 缺目标无法发 4124
  var uid = authorUid(msg);
  if (!uid) return null;
  return {
    aid: aid,
    itemId: itemId,
    sharerUid: uid,
    key: uid + '|' + String(aid) + '|' + String(itemId),
  };
}

/**
 * 活动窗口判定。
 * @param {number} nowSec 服务器秒（0/非法=不可判，放行——聊天卡仅期内出现，宁跑不漏）
 * @param {number} startSec 窗口起（epoch 秒，0=不设下界）
 * @param {number} endSec 窗口止（epoch 秒，0=不设上界）
 * @returns {boolean} 是否在窗口内（或时间不可判）
 */
export function inWindow(nowSec, startSec, endSec) {
  var n = Number(nowSec) || 0;
  if (!(n > 0)) return true;
  var s = Number(startSec) || 0;
  var e = Number(endSec) || 0;
  if (s > 0 && n < s) return false;
  if (e > 0 && n > e) return false;
  return true;
}

/**
 * 841 活动对象是否处在自己的时间窗内（`begintime`/`endtime`，epoch 秒；录制实证）。
 * 兑换候选必须过这道闸：快照里可能同时存在多个 ActivityExchange 期（含未开始/已过期），
 * 只凭 atarget[].state 挑行会把 860 打到无效期上（服端拒绝后还要等次日）。
 * @param {object} a 841 活动对象
 * @param {number} nowSec 当前服务器秒（0=不可判，放行）
 * @returns {boolean}
 */
export function activityWindowOpen(a, nowSec) {
  if (!a || typeof a !== 'object') return false;
  return inWindow(nowSec, Number(a.begintime) || 0, Number(a.endtime) || 0);
}

// ── 自动分享（activity-hub 快照 → 逐个商品分享到联盟） ──────────────────

/**
 * 从 841 活动快照解析惊喜折扣商城商品表。
 * 数据源 `extra.shopInfo`（键=商品 id，值含 order / bargainPlayerInfo）+ `type_para1`（分享卡 bargain_reward）。
 * @param {object|undefined} a activity-hub 活动对象
 * @returns {{aid:string, reward:*, items:Array<{id:string, order:number, cutCount:number}>, lastShareRaw:*}|null}
 *   非惊喜折扣商城/缺 shopInfo 回 null
 */
export function parseShopActivity(a) {
  if (!a || typeof a !== 'object' || a.showUiType !== SHOW_UI_TYPE_DISCOUNT_SHOP) return null;
  var extra = a.extra;
  var info = extra && extra.shopInfo;
  if (!info || typeof info !== 'object') return null;
  var items = [];
  for (var k in info) {
    if (!Object.prototype.hasOwnProperty.call(info, k)) continue;
    var row = info[k] || {};
    var list = Array.isArray(row.bargainPlayerInfo) ? row.bargainPlayerInfo : [];
    items.push({
      id: String(k),
      order: Number(row.order) || 0,
      cutCount: list.length,
    });
  }
  items.sort(function (x, y) {
    if (x.order !== y.order) return x.order - y.order;
    return Number(x.id) - Number(y.id);
  });
  return {
    aid: String(a.id),
    reward: a.type_para1,
    items: items,
    lastShareRaw: extra.bargainShopCd,
  };
}

/**
 * 分享卡 llm 载荷（游戏 `ActivityDiscountShopBargainPanel.onClickShare` 同构）：
 * `{t:3, bargain_aid, bargain_item_id, bargain_reward}`；aid/itemId 按游戏口径用字符串，reward 原样透传 type_para1。
 * @param {{aid:string, reward:*}} shop parseShopActivity 结果
 * @param {string|number} itemId 商品 id
 * @returns {object}
 */
export function shareLinkPayload(shop, itemId) {
  return {
    t: LINK_BARGAIN,
    bargain_aid: String(shop.aid),
    bargain_item_id: String(itemId),
    bargain_reward: shop.reward,
  };
}

/**
 * 分享频道 key → chat.send 的频道参数。
 * 固定项 'world'/'alliance' 直透 core CHANNELS；动态项 'c<N>:<roomId>' → {c:N}（群聊 5 另带 group）。
 * @param {string} key 下拉选中项（'world'|'alliance'|'c<N>:<roomId>'；''/非法回 null）
 * @returns {{channel?:string, c?:number, group?:string}|null}
 */
export function channelSendOpts(key) {
  if (key === 'world' || key === 'alliance') return { channel: key };
  var m = /^c(\d+):(.+)$/.exec(String(key == null ? '' : key));
  if (!m) return null;
  var c = +m[1];
  var opts = { c: c };
  if (c === 5) opts.group = m[2];
  return opts;
}

/**
 * 下一个待分享商品：按 order 取第一个「未分享且未满 3 刀」的商品；全部处理完返回 null。
 * @param {Array<{id:string, order:number, cutCount:number}>} items 商品表
 * @param {Iterable<string>|Array<string>} doneIds 已分享商品 id
 * @returns {object|null}
 */
export function pickShareItem(items, doneIds) {
  var done = doneIds instanceof Set ? doneIds : new Set((doneIds || []).map(String));
  for (var i = 0; i < (items || []).length; i++) {
    var it = items[i];
    if (!it) continue;
    if ((Number(it.cutCount) || 0) >= MAX_CUTS_PER_ITEM) continue;
    if (done.has(String(it.id))) continue;
    return it;
  }
  return null;
}

/**
 * 分享进度计数：shared=已分享，full=未分享但已满 3 刀（游戏按钮禁用，跳过），remaining=还能分享的。
 * @param {Array<{id:string, cutCount:number}>} items 商品表
 * @param {Iterable<string>|Array<string>} doneIds 已分享商品 id
 * @returns {{total:number, shared:number, full:number, remaining:number}}
 */
export function shareCounts(items, doneIds) {
  var done = doneIds instanceof Set ? doneIds : new Set((doneIds || []).map(String));
  var total = 0;
  var shared = 0;
  var full = 0;
  for (var i = 0; i < (items || []).length; i++) {
    var it = items[i];
    if (!it) continue;
    total++;
    if (done.has(String(it.id))) shared++;
    else if ((Number(it.cutCount) || 0) >= MAX_CUTS_PER_ITEM) full++;
  }
  return { total: total, shared: shared, full: full, remaining: total - shared - full };
}

/**
 * 距离下一次允许分享的等待毫秒（0=现在可发）。
 * 两道闸取较大：本地间隔（lastLocalMs 起算 intervalMs）与服务端全局冷却（lastServerRaw + cdSec）。
 * @param {number} now 当前毫秒
 * @param {number} lastLocalMs 上次本端分享毫秒（0=没发过）
 * @param {*} lastServerRaw 活动 extra.bargainShopCd（服务端上次分享时刻，秒；毫秒口径自动识别）
 * @param {number} cdSec 游戏分享冷却秒（配置表 20211112，缺省 120）
 * @param {number} intervalMs 本地最小分享间隔毫秒
 * @returns {number}
 */
export function shareWaitMs(now, lastLocalMs, lastServerRaw, cdSec, intervalMs) {
  var waitLocal = lastLocalMs > 0 ? intervalMs - (now - lastLocalMs) : 0;
  var serverMs = toServerMs(lastServerRaw);
  var waitCd = serverMs > 0 ? serverMs + (Number(cdSec) || 0) * 1000 - now : 0;
  return Math.max(0, Math.ceil(Math.max(waitLocal, waitCd)));
}

/**
 * 服务端时刻归一为毫秒：正常是秒；>1e11 视为已是毫秒（防 bargainShopCd 口径漂移）。0/非法回 0。
 * @param {*} v 服务端时刻
 * @returns {number}
 */
export function toServerMs(v) {
  var n = Number(v) || 0;
  if (n <= 0) return 0;
  return n > 1e11 ? n : n * 1000;
}

// ── 自动兑换（活动 atarget 行 → 打折券） ───────────────────────────────

/**
 * 拆分配置表「道具|数量」串（如 `3953010|1`）。
 * @param {*} s 原串
 * @returns {{id:string, count:number}|null} 非法/数量非正回 null
 */
export function parseItemPair(s) {
  if (s == null) return null;
  var parts = String(s).split('|');
  if (parts.length < 2) return null;
  var id = Number(parts[0]);
  var count = Number(parts[1]);
  if (!(id > 0) || !(count > 0)) return null;
  return { id: String(id), count: count };
}

/**
 * 找活动的打折券兑换行。真实形态是活动快照的 `atarget[]` 行（841/10904）：
 * `{id:行id, num:今日已兑换, state, index, rewardXml:{item:'3953010', num:'1', ...}}`。
 * 匹配协议同游戏 ActivityExchange 面板：奖励道具（rewardXml.item）等于打折券即命中；
 * 同奖励多行时取 atarget 顺序第一个（游戏列表按服务器给的顺序展示）。
 * @param {object} activity 841/10904 活动对象（ActivityExchange）
 * @param {number|string} rewardItemId 奖励道具 id（打折券 3953010）
 * @returns {object|null} 命中的 atarget 行（原对象）
 */
export function pickExchangeTarget(activity, rewardItemId) {
  var want = String(rewardItemId);
  var rows = activity && Array.isArray(activity.atarget) ? activity.atarget : [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var xml = row && row.rewardXml;
    if (!xml || typeof xml !== 'object') continue;
    if (String(xml.item) !== want) continue;
    return row;
  }
  return null;
}

/**
 * 从兑换行取放行判据：id/tid、今日已兑 num、单次奖励数、目标态。
 * `num` 是服务器按日重置的该行累计兑换次数（10704/10904 推送随兑随更新，录制实证）；
 * `rewardXml.num` 单次兑换的发券数（实测 1）；state 非 0 表示已完成/过期（游戏按钮隐藏）。
 * @param {object|null} row pickExchangeTarget 结果
 * @returns {{tid:number, num:number, rewardNum:number, state:number}|null}
 */
export function readExchangeTarget(row) {
  if (!row || row.id == null) return null;
  var xml = row.rewardXml && typeof row.rewardXml === 'object' ? row.rewardXml : {};
  return {
    tid: Number(row.id),
    num: Math.max(0, Number(row.num) || 0),
    rewardNum: Math.max(1, Number(xml.num) || 1),
    state: Number(row.state) || 0,
  };
}

/**
 * 拆分兑换消耗串（`needItem` 可以是逗号分隔的多组「道具|数量」）。
 * @param {*} needItem 表行 needItem
 * @returns {Array<{id:string, count:number}>}
 */
export function parseNeedList(needItem) {
  var out = [];
  var segs = String(needItem == null ? '' : needItem).split(',');
  for (var i = 0; i < segs.length; i++) {
    var p = parseItemPair(segs[i]);
    if (p) out.push(p);
  }
  return out;
}

/**
 * 按背包余额算最多可兑换几次（每组消耗取 floor(余额/消耗) 后取最小）。
 * @param {Array<{id:string, count:number}>} needList 消耗清单
 * @param {Object<string,number>} amountsById 道具 id → 余额
 * @returns {number}
 */
export function maxAffordable(needList, amountsById) {
  if (!needList || !needList.length) return 0;
  var min = Infinity;
  for (var i = 0; i < needList.length; i++) {
    var n = needList[i];
    var amt = Number(amountsById && amountsById[n.id]) || 0;
    var times = Math.floor(amt / (n.count > 0 ? n.count : 1));
    if (times < min) min = times;
  }
  return min === Infinity ? 0 : Math.max(0, min);
}

/**
 * 本轮兑换计划：剩余次数 = limit - 今日已兑换；num = min(剩余, 可负担)。
 * @param {*} limit 表行 limit（>0 才有上限；0/缺省视为不可兑换）
 * @param {*} exchanged 今日已兑换数（活动 atarget 行 num 与本端 860 累计取大）
 * @param {Array<{id:string, count:number}>} needList 消耗清单
 * @param {Object<string,number>} amountsById 道具 id → 余额
 * @returns {{limit:number, exchanged:number, remaining:number, affordable:number, num:number}}
 */
export function exchangePlan(limit, exchanged, needList, amountsById) {
  var lim = Number(limit) || 0;
  var ex = Math.max(0, Number(exchanged) || 0);
  var remaining = lim > 0 ? Math.max(0, lim - ex) : 0;
  var affordable = maxAffordable(needList, amountsById);
  return {
    limit: lim,
    exchanged: ex,
    remaining: remaining,
    affordable: affordable,
    num: Math.min(remaining, affordable),
  };
}

/** @type {string} 日戳原因：已兑满（可被新证据撤销） */
export const EXCHANGE_DONE_FULL = 'full';

/** @type {string} 日戳原因：连续业务拒绝（当日不再撤销） */
export const EXCHANGE_DONE_REJECT = 'reject';

/**
 * 今日日戳怎么处理：sleep=睡到次日日界；revoke=证据显示未兑满，撤销后继续；none=无锁。
 * 「兑满」日戳基于落戳时刻的快照，日界前后可能拿到昨日 num=limit 的滞后推送而误锁：
 * 新快照 num 未满即撤销。「被拒」日戳不撤销（拒绝与 num 无关，撤销会反复打无效 860）。
 * @param {boolean} latched 日戳是否为当前服务器日
 * @param {*} reason 日戳原因（缺省/未知按 'full'，兼容旧版仅存 day 的日戳）
 * @param {*} exchanged 当前今日已兑换数（快照 num 与本端累计取大）
 * @param {*} limit 每日上限
 * @returns {'sleep'|'revoke'|'none'}
 */
export function exchangeLatchAction(latched, reason, exchanged, limit) {
  if (!latched) return 'none';
  if (reason === EXCHANGE_DONE_REJECT) return 'sleep';
  return (Number(exchanged) || 0) >= (Number(limit) || 0) ? 'sleep' : 'revoke';
}
