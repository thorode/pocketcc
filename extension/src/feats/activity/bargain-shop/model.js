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
 */
import { LINK_BARGAIN } from './constants.js';
import { safeParse } from '../../../core/util.js';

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
