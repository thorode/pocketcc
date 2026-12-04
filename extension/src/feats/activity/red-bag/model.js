/**
 * activity/red-bag · 纯判据层（无浏览器全局、无游戏符号，单测直驱）。
 *
 * 两件事：
 *   ① 从聊天推送里认出 t=56 联盟红包卡，取出 {uuidStr, endTime}。载荷形状对齐
 *      NNewShareRedUser2026.updateShareLinkMsg：`this._extraData = chatShareLinkData.extra`，
 *      字段 uuidStr/endTime/playerName/icon 由分享方构造（RedBagUser2026Pop.onClickShare 同结构）。
 *      llm/extra 两种落地形态（JSON 串 / 已解析对象）都要吃，linkMsg 嵌套优先顶替 llm。
 *   ② 9895 type=1（QUERY）应答 → 是否值得发 type=2（RECEIVE）。判定链对齐
 *      RedBagUser2026Pop.updateUI 的按钮禁用顺序：已领 → 包满（抢光）→ 过期 → 今日额度。
 */
import { LINK_USER_RED_2026 } from './constants.js';
import { safeParse } from '../../../core/util.js';

/**
 * 64 位整数读侧归一为 number（epoch 毫秒 < 2^53，转 Number 安全）。
 * 兼容 Long 实例（toNumber）、字符串、number 三种形态。
 * @param {*} v 原始值
 * @returns {number} 归一值；缺失/非法返回 0
 */
export function int64Num(v) {
  if (v == null) return 0;
  if (typeof v === 'number') return v;
  if (typeof v.toNumber === 'function') {
    try {
      return v.toNumber() || 0;
    } catch (e) {
      return 0;
    }
  }
  return Number(v) || 0;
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
 * 从一条聊天推送里解析联盟红包卡（llm.t=56）。
 * @param {object} msg 聊天 socket push 项
 * @returns {{uuid:string, endTime:number}|null} 红包 uuid 与截止秒（endTime 缺失/非法记 0，交给调用方放行给服务端判）
 */
export function parseUserRedLink(msg) {
  if (!msg || typeof msg !== 'object') return null;
  var llm = linkPayload(msg.llm);
  if (!llm) return null;
  if (Number(llm.t) !== LINK_USER_RED_2026) return null;
  var extra = llm.extra;
  if (typeof extra === 'string') extra = safeParse(extra);
  if (!extra || typeof extra !== 'object') return null;
  var uuid = extra.uuidStr != null ? String(extra.uuidStr) : '';
  if (!uuid) return null;
  return { uuid: uuid, endTime: Number(extra.endTime) || 0 };
}

/**
 * 9895 type=1 应答 → 是否可领。
 * @param {object} info 应答 data（{state,itemId,records[],endMs}）
 * @param {{myUid:string, serverSec:number, maxBags:number}} env 环境量
 *   myUid=本人 UID 串；serverSec=服务器秒（0=未知，过期判据放行）；maxBags=ITEM.para4 总包数（0=未知，抢光判据放行）
 * @returns {{claim:boolean, reason:string}} 决策与原因（日志口径）
 */
export function judgeClaimable(info, env) {
  if (!info || typeof info !== 'object') return { claim: false, reason: 'no-info' };
  if (Number(info.state) !== 0) return { claim: false, reason: 'state-' + info.state };
  var endMs = int64Num(info.endMs);
  var serverSec = Number(env && env.serverSec) || 0;
  if (endMs > 0 && serverSec > 0 && endMs / 1000 <= serverSec) {
    return { claim: false, reason: 'expired' };
  }
  var records = Array.isArray(info.records) ? info.records : [];
  var myUid = (env && env.myUid) || '';
  if (myUid) {
    var selfGrabbed = records.some(function (r) {
      return r && String(r.uid) === myUid;
    });
    if (selfGrabbed) return { claim: false, reason: 'self-received' };
  }
  var maxBags = Number(env && env.maxBags) || 0;
  if (maxBags > 0 && records.length >= maxBags) return { claim: false, reason: 'empty' };
  return { claim: true, reason: 'ok' };
}

/**
 * 每日额度闸：done >= limit 即不可再领。limit<=0（配置缺失）视为未知，放行给服务端判。
 * @param {number} done 已领次数（游戏镜像）
 * @param {number} limit 每日上限（DataConfig 251222003）
 * @returns {boolean}
 */
export function quotaReached(done, limit) {
  var l = Number(limit) || 0;
  return l > 0 && Number(done) >= l;
}
