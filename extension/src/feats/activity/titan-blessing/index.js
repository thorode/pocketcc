/**
 * 泰坦祝福（泰坦藏宝图）-空投拾取功能（reactor 说明书形态）
 *
 * 网络一律走 reactor 注入的 ctx.net（promise 封装）：send/sendPBV2(cmd, data) → Promise<Ret{code,data,ok}>，isSending(cmd) 查在途。
 * 三条协议铁律（target=null、ensureServerResponse=false、无 clickInfo）由 net 封装内部固定，这里不再关心。
 *
 * 报文事实（实录报文实证 + 客户端 WorldTiTanBlessingTreasurePop / NWorldMapTileClickUtils）：
 *   13226 PUSH_TITAN_BLESSING_GIFT = 新箱广播，载荷 {uid(字符串), playerInfo, x, y, endTime(ms)}，一次送礼成簇推 3 条（3 只箱）。
 *     ⚠️ 自己发出的箱也照样推给自己（实录 uid 即本人），故必须自己判归属，否则 902 必被服务器拒 → 死循环刷屏。
 *   13227 PUSH_WORLD_TITAN_BLESSING_REWARD_GET = 本人领取到账，载荷 {reward, uuid}（有 uuid 无坐标）。
 *   13228 PUSH_WORLD_TITAN_BLESSING_GIFT_CLEAR = 箱子消失，载荷 {uuid}（有 uuid 无坐标，被本盟任何人领走/到期都推）。
 *   10904 PUSH_ONE_ACTIVITY = 整条活动推送，extra 是对象（非字符串），含 hasRed/left/totalNum/rec_other_record{uuid:领取ms}。
 *     rec_other_record 是「本人」领取台账（含手动领取，uuid 与 13227 逐条对应、条数恒等于 totalNum），非他人记录。
 *   9595 HERO_EQUIP_WISH_FIND_BOX = 查一只可领箱，应答仅 {serverId,x,y}，不带归属信息 → 单靠它无法滤掉自己的箱。
 *   841/10904/10912 等活动感知统一走 core/activity-hub：841 全量快照 + 推送合并，feat 只订阅 type=271 的变化。
 *     extra.left 与 10904 推送同口径；快照首回调作面板「本期剩余」状态行种子，activityId 也从快照锁存。
 *   三条推送的字段互斥（uuid 与坐标从不同时出现），因此「哪只箱领过了」只能由本模块按 "x,y" 自建台账。
 *   时间线实证：每簇「13226×3 → 902×3」中 902 的坐标与 13226 逐条相等（主链无需 9595）；
 *   且同一簇会伴随 3 条 10904 hasRed=true（活动推送按箱计数），故兜底链必须自带去重与冷却，否则每簇白打 3 次 9595。
 *   另有独立的 10904 hasRed=false（left 逐次 -1）＝本人领取到账通知，不驱动流程。
 *
 * 游戏侧本地闸（我们裸发包不走，能纯客户端复刻的就自己复刻，否则白派 + 刷屏）：
 *   ① uid ≠ 本人 → 主链入口直接拦（已证实自己发的也推给自己）；
 *   ② 箱子属本盟（allianceId == 本人 Aid）→ 13226/9595 载荷里都没有盟信息，不预探；
 *     真越了界服务器会拒，由「连拒 3 次即拉黑该坐标」兜住，不会刷屏；
 *   ③ 同一只箱 10 秒内只能点一次 → 消费间隔 1s + 台账一次一派已天然满足。
 *
 * 两链驱动：
 *   主链：13226 → 判本人/判同箱（坐标+endTime）/判拉黑 → 坐标现成，直接 902（不再发 9595）；入队即记台账。
 *   兜底链：hub 推送且 extra.hasRed → 单槽去重 + 冷却 → 入队 → 9595 查坐标 → 过台账闸 → 902。
 *     保留只为覆盖「脚本启动前联盟已有的箱」；activityId 从 hub 快照锁存（实录 81200400，9595 必需）。
 *     主链近期（10s）收过 13226 时不查 9595：13226 与 10904 同簇同秒，箱已被主链派兵锁定，
 *     9595 必回空（code=3）并触发游戏「当前无可领取的奖励」提示（20261130 实录每簇弹一次）。
 *   台账口径：以「坐标 + endTime」判同一只箱（13226 无 uuid、13228 有 uuid 无坐标，两侧无法配对）。
 *     同坐标 endTime 变化即新箱：覆盖台账重新派兵。实测联盟常在刚被领走的旧坐标立刻发新箱，
 *     只按坐标去重会让新箱被 already-handled 拦死（20261130 录制 48 分钟漏派 22 只，聊天窗有图未派兵）。
 *   台账清理：13228（箱子消失）推来时按 uuid 精确出队（当前协议下 uuid 分支基本不命中，保留兼容），
 *     否则按派兵顺序 FIFO 出一条；endTime 到期自动剔除。FIFO 与服务器消失顺序错位只会让某只箱
 *     少一次重试机会——同坐标新箱由 endTime 代际判据兜底，不会被残留台账拦住。
 *
 * 额度上限：extra.totalNum=本期已领、extra.left=本期剩余可领；left<=0 即本期触顶，置 claimLimitReached 闸门，
 *   主链/兜底链/消费三处一并停派并清空残留队列（否则领满后盟友每发一只箱都会被派出去又被服务器拒 → 死循环刷屏）；
 *   触顶日志只在 false→true 转变时打一行（一簇 3 条 10904 不再刷 3 行），下一轮 left 回升自动复位续领。
 *   面板状态行「本期剩余」只读展示 extra.left（启动 841 补查种子 + 10904 推送刷新；未读到显示 '—'，0=已领满），与触顶闸门同源独立。
 *   面板「今日」到账数按同 extra 的 rec_other_record 日界过滤聚合（含手动），与 left 同批锁存 + 原子刷面板，两行天然对账。
 * 队列 + 消费间隔：902 过快会被服务器限流（code=3, data="march_time_control_info001"），逐条之间休眠规避。
 * 生命周期由 reactor 托管：install/configure/run/pause 四个钩子，places 门控限定 base/world（Home/NWorldMap）。
 *   run attach hub 并挂 13226/13227/13228 监听；reactor pause 时摘监听并释放 hub，置 alive=false，队列保留，恢复后续跑。
 *
 * 当日次数口径（定稿，1116 对账修正）：到账读服务器权威 rec_other_record 按日界过滤（含手动/脚本窗外到账），
 *   与 left 同源可对账（首日 到账+left=200）；13227 日账计数仅作台账读回前兜底；
 *   加速消耗计 920 受理（code=0 即扣道具，报文实证 resp 空 {}）逐道具分计 520001/520002，
 *   core/daily-stats 日账跨页持久；面板只读行「到账 N · 加速 普x/高y」，未读回前显示 '—'。
 */
import { createLog } from '../../../core/log.js';
import { sleep, serverTimeSec as utilServerTimeSec, todayStr } from '../../../core/util.js';
import { createDrain } from '../../../core/drain.js';
import { reactor } from '../../../core/reactor.js';
import { getUid } from '../../../core/player.js';
import { game } from '../../../core/game.js';
import { payloadOf } from '../../../core/net-payload.js';
import { march } from '../../../core/march.js';
import { item } from '../../../core/item.js';
import { createDailyLedger } from '../../../core/daily-stats.js';
import { activityHub } from '../../../core/activity-hub.js';
import { bus, EVT } from '../../../core/bus.js';

import {
  CMD_PUSH_GIFT,
  CMD_PUSH_REWARD_GET,
  CMD_PUSH_GIFT_CLEAR,
  CMD_HERO_EQUIP_WISH_FIND_BOX,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=TITAN_BLESSING） */
const log = createLog('TITAN_BLESSING');

/** @type {number} 泰坦祝福活动 type；同一 push 载荷 showUiType="ActivityTitanBlessing"，无独立枚举，值已真机验证 */
const ACTIVITY_TYPE_TITAN_BLESSING = 271;

/** @type {number} NMarchType.Titan_Blessing_Gift（NWorldMapMarchCommon），泰坦祝福拾取行军类型，902 派遣用（值已真机验证） */
const MARCH_TYPE_TITAN_BLESSING_GIFT = 143;

/** @type {number} 队列逐条消费之间的休眠毫秒（固定调优常量，不在面板暴露）：规避 902 限流（march_time_control_info001） */
const CONSUME_INTERVAL_MS = 1000;

/** @type {number} 同一坐标连续被拒达此数即本会话拉黑（防字段口径意外导致重复派） */
const REJECT_STREAK_BLACKLIST = 3;

/** @type {number} 台账 TTL 兜底毫秒：13226 未到 endTime 前的最长保留（箱到期消失却漏收 13228 时用） */
const LEDGER_FALLBACK_TTL_MS = 6 * 60 * 60 * 1000;

/** @type {number} 兜底链（9595）两次查箱之间的最小间隔毫秒：活动推送按箱计数，一簇能推 3 条 */
const FALLBACK_SCAN_COOLDOWN_MS = 5000;

/** @type {number} 主链近期活跃窗口毫秒：距最近一次 13226 入队在此窗内就不查 9595（同簇箱已被主链锁定，必回空并弹提示） */
const GIFT_FRESH_WINDOW_MS = 10000;

/**
 * 模块内部配置：{ consumeInterval:number(ms) }。消费间隔为内置常量，不在面板暴露。
 * @type {object}
 */
var cfg = { consumeInterval: CONSUME_INTERVAL_MS };

/** @type {boolean} 是否启用行军加速（面板 accelEnabled）：对泰坦祝福拾取行军套用加速道具，缺省关 */
var accelEnabled = false;

/** @type {number} 加速目标剩余秒数（面板 accelTargetSec，0=不加速） */
var accelTargetSec = 0;

/** @type {object|null} DataCenter.DATA（读 ServerTime 算行军剩余秒，服务器秒域；仅加速用） */
var dataCenter = null;

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net;

/** @type {object|null} reactor 注入的上下文；alive() 反映运行态，pause 后置否让在飞流程自然退出 */
var ctxRef = null;
/** @type {function():void|null} hub 引用计数 detach（pause 释放） */
var detachHub = null;
/** @type {function():void|null} hub 活动变化退订（pause 释放） */
var unwatchHub = null;

/** @type {object[]} 待消费的拾取事件队列（pause 保留、恢复续跑）：{src:'gift'|'activity', x?, y?, endTime?, activityId?} */
var queue = [];

/**
 * 坐标台账："x,y" → {endTime:number(ms,0=未知), at:number(入账ms), sent:boolean, sentAt:number(派兵ms)}。
 * 去重口径 = 「坐标 + endTime 同一只箱」：endTime 变化即新箱，覆盖重派（13226 无 uuid，无法按箱号对齐）。
 * 清理靠 13228（uuid 精确，无 uuid 时 FIFO 出队）与 endTime 到期。
 * @type {Map<string, object>}
 */
var ledger = new Map();

/** @type {string[]} 已派兵但尚未确认消失的坐标键，按入队顺序（13228 不带坐标，只能靠它做 FIFO 出队） */
var pendingKeys = [];

/** @type {Object<string, number>} 坐标键 → 连续被拒次数（达 REJECT_STREAK_BLACKLIST 即转写进 rejected） */
var rejectStreak = {};

/** @type {Object<string, number>} 坐标键 → 拉黑时刻（连续被拒达阈后本会话不再重派，直到台账项被 13228/TTL/同坐标新箱覆盖时一并解除） */
var rejected = {};

/** @type {number} 最近一次从 10904 锁存到的活动 id（9595 必需参数；实录 81200400），0=还没见过泰坦祝福推送 */
var activityId = 0;

/** @type {boolean} 兜底链单槽去重：已有一颗「待查箱」种子在队里就不再重复入队 */
var fallbackPending = false;

/** @type {number} 兜底链上次实际查箱的时刻（ms），配合 FALLBACK_SCAN_COOLDOWN_MS 限频 */
var fallbackScanAt = 0;

/** @type {number} 主链最近一次 13226 入队时刻（ms）：兜底链的“主链活跃”闸门，防每簇白查 9595 弹「无可领取」 */
var lastGiftAt = 0;

/**
 * @type {boolean} 兜底链启动种子是否已消费：周期 841 快照的通知只在启动后首次入队一次
 * （覆盖脚本启动前已有的箱）；之后新箱必有实时推送，重复入队只会白打 9595。
 */
var fallbackSeedDone = false;

/**
 * 本期领取额度是否已触顶（由 10904 的 extra.left 驱动：<=0 置真、>0 复位）。
 * 为真时主链/兜底链/消费三处一律不再派兵——领满后服务器对每只箱都拒，不拦就是死循环刷屏。
 * @type {boolean}
 */
var claimLimitReached = false;

/**
 * 本期剩余可领箱数（面板状态行「本期剩余」的展示值）：null=还没读到（显示 '—'），0=本期已领满。
 * 两个来源：启动时 841 GET_ACTIVITY_DATA 查询补查种子；活动期内 10904 推送 extra.left 持续刷新。
 * 与 claimLimitReached 闸门同源（extra.left）但独立存储：闸门只管停派，本值只管展示。
 * @type {number|null}
 */
var periodLeft = null;

/**
 * 服务器权威本人领取台账（面板「今日」到账的聚合源）：{uuid:领取ms}，含手动领取，
 * 841/10904 extra.rec_other_record 锁存；null=还没读到（兜底日账 13227 观察计数）。
 * 与 periodLeft 同源（同一份 extra）同批锁存 + 原子刷面板，两行天然对账。
 * @type {Object<string, number>|null}
 */
var periodRec = null;

/** @type {boolean} install 幂等守卫 */
var installed = false;

/** @type {import('../../../core/daily-stats.js').DailyLedger} 当日日账（arrive=13227 到账按 uuid 去重，仅作 rec 读回前兜底 / accel520001、accel520002=920 受理逐道具） */
const dailyLedger = createDailyLedger('pocketcc.daily.titanBlessing');

/**
 * 功能是否仍在运行（在飞流程的 await 回来后的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/** @type {string} 本人 UID（字符串口径，与 13226 载荷的 uid 同源；未就绪为 ''） */
function myUid() {
  return String(getUid() || '');
}

/**
 * 坐标键
 * @param {number} x
 * @param {number} y
 * @returns {string}
 */
function posKey(x, y) {
  return (x | 0) + ',' + (y | 0);
}

/**
 * 台账是否已含该坐标（兜底链 9595 专用：查回坐标无 endTime，只能按坐标保守拦截）
 * @param {string} key
 * @returns {boolean}
 */
function seenPos(key) {
  return ledger.has(key);
}

/**
 * 主链判重：该坐标台账里是否就是这只箱（坐标 + endTime 双匹配）。
 * 13226 无 uuid、13228 有 uuid 无坐标，只能拿 endTime 当代际号：同箱重推 endTime 不变，新箱必递增。
 * 任一侧缺 endTime 时无法判代际，按同箱保守拦截（退化为旧坐标去重口径）。
 * @param {string} key
 * @param {number} endTime 本次 13226 的 endTime（0=未知）
 * @returns {boolean}
 */
function isSameBox(key, endTime) {
  var rec = ledger.get(key);
  if (!rec) return false;
  if (!endTime || !rec.endTime) return true;
  return rec.endTime === endTime;
}

/**
 * 剔除到期与无主条目：箱endTime（13226 带来）已过即删；未知 endTime 的按兜底 TTL 老化。
 * 顺带清掉已不在台账里的 pendingKeys，防数组无界增长。
 * @returns {void}
 */
function purgeLedger() {
  var now = Date.now();
  var alive = {};
  ledger.forEach(function (rec, key) {
    var expiry = rec.endTime > 0 ? rec.endTime : rec.at + LEDGER_FALLBACK_TTL_MS;
    if (now < expiry) alive[key] = 1;
    else ledger.delete(key);
  });
  pendingKeys = pendingKeys.filter(function (k) {
    return !!alive[k];
  });
  Object.keys(rejectStreak).forEach(function (k) {
    if (!alive[k]) delete rejectStreak[k];
  });
  Object.keys(rejected).forEach(function (k) {
    if (!alive[k]) delete rejected[k];
  });
}

/**
 * 记入台账并登记待消失队列（主链入队时就调，让后续重复推送/兜底链查回同一坐标能被立即拦住）。
 * endTime 与台账不同 = 同坐标新箱：重置 sent 标记（新箱还没派过），旧箱的连拒计数由调用方清理。
 * @param {string} key "x,y"
 * @param {number} endTime 箱到期毫秒时间戳（13226 的 endTime；未知传 0）
 * @param {boolean} sent 本次是否刚派过兵（派兵后置真，供日志与 FIFO 优先级参考）
 * @returns {void}
 */
function markLedger(key, endTime, sent) {
  var rec = ledger.get(key);
  if (!rec) {
    rec = { endTime: 0, at: Date.now(), sent: false, sentAt: 0 };
    ledger.set(key, rec);
  }
  if (endTime > 0 && rec.endTime > 0 && endTime !== rec.endTime) {
    rec.sent = false;
    rec.sentAt = 0;
  }
  if (endTime > 0) rec.endTime = endTime;
  if (sent) {
    rec.sent = true;
    rec.sentAt = Date.now();
  }
  if (pendingKeys.indexOf(key) < 0) pendingKeys.push(key);
}

/**
 * 13228 到账的清理：uuid 已知就精确删；未知按最早入队的坐标 FIFO 出一条。
 * ⚠️ 13226 无 uuid，台账项的 uuid 恒未知，uuid 精确分支实际不会命中（保留兼容）；
 * FIFO 顺序与服务器消失顺序会错位（盟友领走/到期都推 13228），错位只会让某只箱少一次重试机会，
 * 同坐标新箱由 isSameBox 的 endTime 代际判据兜底，不会被残留台账拦住。
 * @param {string} uuid 箱子唯一标识（字符串，勿转数字）
 * @returns {void}
 */
function clearByUuid(uuid) {
  if (uuid) {
    var hitKey = null;
    ledger.forEach(function (rec, key) {
      if (rec.uuid === uuid) hitKey = key;
    });
    if (hitKey) {
      ledger.delete(hitKey);
      pendingKeys = pendingKeys.filter(function (k) {
        return k !== hitKey;
      });
      delete rejectStreak[hitKey];
      delete rejected[hitKey];
      log.debug('box cleared by uuid. key=%s;uuid=%s', hitKey, uuid);
      return;
    }
  }
  var key = pendingKeys.shift();
  if (key) {
    ledger.delete(key);
    delete rejectStreak[key];
    delete rejected[key];
    log.debug('box cleared by fifo. key=%s;uuid=%s', key, uuid || 'n/a');
  }
}

/**
 * hub 订阅回调（兜底链 + 额度信号源）：watch 已按 type=271 认出泰坦祝福，这里只判字段。
 * 分支：锁存 activityId；用 extra.left 刷新额度闸门（触顶清队列、只在 false→true 转变打一行日志）；
 * hasRed=false＝本人领取到账通知，忽略；hasRed=true 且额度未满 → 单槽 + 冷却后入队
 * （实录一簇推 3 条，不去重就白打 3 次 9595）。
 * 兜底链只由实时推送触发；周期 841 快照的通知只在启动后首次作种子（覆盖脚本启动前已有的箱），
 * 之后不再重复入队——新箱必有推送，重复入队只会白打 9595。
 * @param {object} activity hub 合并后的活动对象
 * @param {string} reason 变化来源（scan/push-activity/push-extra/refresh/watch）
 */
function onActivityChange(activity, reason) {
  if (!aliveFn() || !activity) return;

  if (activity.id) activityId = activity.id;

  var extra = activity.extra || {};

  // 本期剩余展示值：left 为有限数即锁存（含 0=已领满）；推送是活动期内的新鲜度来源
  var leftChanged =
    typeof extra.left === 'number' && isFinite(extra.left) && extra.left !== periodLeft;
  if (leftChanged) periodLeft = extra.left;
  // 领取台账与 left 同源同批锁存、原子刷面板：杜绝「left 已减、到账未计」的瞬态口径差
  var recChanged = latchRec(extra);
  if (leftChanged || recChanged) bus.emit(EVT.UI_REFRESH);

  // 本期领取额度闸门：left<=0 即触顶。仅在状态翻转时打日志（否则一簇 3 条推=刷 3 行）。
  // 触顶即清空残留队列（已入队但未派的箱不再派），并置闸让主链/消费一并停手；
  // 不停监听——下一轮活动 left 回升，闸门自动复位
  var reached = extra.left <= 0;
  if (reached !== claimLimitReached) {
    claimLimitReached = reached;
    if (reached) {
      log.info(
        'period claim limit reached, stop picking. left=%s;totalNum=%s',
        extra.left,
        extra.totalNum,
      );
      queue.length = 0;
      fallbackPending = false;
    } else {
      log.info('claim quota refreshed, resume picking. left=%s', extra.left);
    }
  }
  if (reached) return;

  var isPush = reason === 'push-activity' || reason === 'push-extra';
  if (!isPush) {
    if (fallbackSeedDone) return;
    fallbackSeedDone = true;
  }

  // hasRed == false，表示这是一条领取完成的通知，可以忽略。
  if (!extra.hasRed) {
    return;
  }

  if (fallbackPending || Date.now() - fallbackScanAt < FALLBACK_SCAN_COOLDOWN_MS) return;
  fallbackPending = true;

  log.debug('activity fallback, enqueue. id=%d;left=%s;reason=%s', activityId, extra.left, reason);
  queue.push({ src: 'activity' });
  kick();
}

/**
 * 13226 新箱广播入口（主链）：坐标与发送人都在载荷里，判完直接入队，省掉一次 9595。
 * 两道闸：本人发的箱 → 丢（实录证实自己发的也推给自己，不拦就是 902 被拒死循环）；
 * 台账里同坐标同 endTime 的箱 → 丢（重推）。同坐标但 endTime 变化 = 新箱：覆盖台账重新入队，
 * 并清掉旧箱的连拒计数（新箱重新给满重试预算）；否则已领走的旧坐标再发箱会被台账永久拦死。
 * @param {object} ev net 事件，ev.data={uid:string, playerInfo:string, x, y, endTime:ms}
 */
function onGiftPush(ev) {
  if (!aliveFn()) return;

  var d = ev && ev.data;
  if (!d || !isFinite(d.x) || !isFinite(d.y)) return;

  // 额度闸门：本期已领满，任何新箱派过去都会被服务器拒（left 由 10904 刷新，一簇必到，够及时）
  if (claimLimitReached) return;

  var key = posKey(d.x, d.y);
  var endTime = d.endTime > 0 ? d.endTime : 0;
  // 两侧都 String()：推送里 uid 是字符串，getUid() 也是字符串口径；切勿用 gameData.myPid()（Number 会丢精度）
  if (String(d.uid) === myUid()) {
    log.debug('gift skip. reason=self; key=%s;uid=%s', key, d.uid);
    return;
  }
  if (isSameBox(key, endTime)) {
    log.debug('gift skip. reason=already-handled; key=%s;endTime=%s', key, endTime);
    return;
  }
  if (ledger.has(key)) {
    var prev = ledger.get(key);
    delete rejectStreak[key];
    delete rejected[key];
    log.debug(
      'gift new box supersedes old. key=%s;endTime=%s;prevEndTime=%s',
      key,
      endTime,
      prev.endTime,
    );
  }

  markLedger(key, endTime, false);
  lastGiftAt = Date.now();
  log.debug('gift push received (main), enqueue. key=%s;from=%s', key, d.uid);
  queue.push({ src: 'gift', x: d.x | 0, y: d.y | 0, endTime: endTime });
  kick();
}

/**
 * 13227 本人领取到账：日志对账 + 当日到账兜底计数（按 uuid 去重，跨页重推不重计），不驱动流程
 * （领取确认已由 13228 负责台账出队；面板到账数优先服务器权威 rec_other_record，本计数仅作读回前兜底）。
 * @param {object} ev net 事件，ev.data={reward, uuid}
 */
function onRewardPush(ev) {
  var d = ev && ev.data;
  if (!d || !d.uuid) return;
  var items = (d.reward && d.reward.items) || [];
  if (dailyLedger.countOnce(String(d.uuid), 'arrive')) {
    log.info('reward received. uuid=%s;items=%d', d.uuid, items.length);
  }
}

/**
 * 13228 箱子消失：台账出队，该坐标重新允许被派（本盟盟友领走也算，消失即腾位）。
 * @param {object} ev net 事件，ev.data={uuid}
 */
function onGiftClearPush(ev) {
  if (!aliveFn()) return;
  var d = ev && ev.data;
  clearByUuid(d && d.uuid ? String(d.uuid) : '');
}

/**
 * 触发消费；若已有循环在跑则立即返回，由该循环兜底取走新入队事件
 * @returns {void}
 */
function kick() {
  drain.consume().catch(function (err) {
    log.warn('consume loop threw!', err);
  });
}

/** @type {object} 串行消费器（队列逐条拾取 + 间隔休眠避限流） */
var drain = createDrain({
  log: log,
  queue: {
    get: function () {
      return queue;
    },
  },
  alive: aliveFn,
  process: pickUpFlow,
  interval: function () {
    return cfg.consumeInterval;
  },
});

/**
 * 注入模块配置（来自 toModuleCfg 的内置常量，非面板可调项）。只接受合法数值，运行中调用下一轮消费即生效
 * @param {object} partial {consumeInterval:number(ms)}
 * @returns {object} 当前 cfg
 */
function configure(partial) {
  if (partial && typeof partial.consumeInterval === 'number' && partial.consumeInterval >= 0) {
    cfg.consumeInterval = partial.consumeInterval;
  }
  accelEnabled = !!(partial && partial.accelEnabled);
  var v = partial && +partial.accelTargetSec;
  accelTargetSec = v > 0 ? v | 0 : 0;
  return cfg;
}

/**
 * 单条拾取流程（drain 的 process）：主链直接用坐标派兵；兜底链先 9595 查坐标再派。永不 reject
 * @param {object} ev 入队事件 {src:'gift'|'activity', x?, y?, endTime?}
 * @returns {Promise<void>}
 */
async function pickUpFlow(ev) {
  purgeLedger();
  if (!aliveFn()) return;
  // 额度闸门（与入队闸双保险）：入队后、派兵前才收到 left<=0 的竞态靠这道拦住
  if (claimLimitReached) return;

  var key,
    endTime = 0;
  if (ev.src === 'gift') {
    key = posKey(ev.x, ev.y);
    var rec = ledger.get(key);
    endTime = (rec && rec.endTime) || 0;
    // 该坐标已被后来的新箱覆盖（旧事件还在队里）：作废旧事件，由新箱事件负责，避免拿旧代际白派
    if (ev.endTime > 0 && endTime > 0 && ev.endTime !== endTime) {
      log.debug(
        'pick up skip. reason=superseded; key=%s;evEnd=%s;boxEnd=%s',
        key,
        ev.endTime,
        endTime,
      );
      return;
    }
    if (rejected[key]) {
      log.debug('pick up skip. reason=blacklisted; key=%s', key);
      return;
    }
  } else {
    // 兜底链：本簇新箱已由主链处理时，9595 查回的坐标会被下面的台账闸拦住（不派、不刷屏）
    fallbackPending = false;
    fallbackScanAt = Date.now();
    // 主链近期（GIFT_FRESH_WINDOW_MS）刚收到 13226：本簇箱已被主链派兵锁定（13226 与 10904 同簇同秒），
    // 9595 只会查到被锁定的箱或空；空应答 code=3 会触发游戏「当前无可领取的奖励」提示 → 直接跳过。
    // 13226 丢失时 lastGiftAt 自然过期，兜底能力保留（启动前已有的箱仍由快照种子覆盖）。
    if (Date.now() - lastGiftAt < GIFT_FRESH_WINDOW_MS) {
      log.debug('find box skip. reason=gift-fresh; since=%dms', Date.now() - lastGiftAt);
      return;
    }
    if (!activityId) {
      log.debug('find box skip. reason=no-activity-id');
      return;
    }
    var pos = await queryBoxPosition();
    if (!aliveFn() || !pos) return;
    key = posKey(pos.x, pos.y);
    ev.x = pos.x;
    ev.y = pos.y;
  }

  // 台账闸只拦兜底链（它无坐标、靠 9595 反查，可能查回主链已处理的箱）；
  // 主链在入队时已记台账并过了闸，这里再查会把自己拦住
  if (ev.src !== 'gift' && seenPos(key)) {
    log.debug('pick up skip. reason=already-handled; key=%s;src=%s', key, ev.src);
    return;
  }

  markLedger(key, endTime, true);
  var ret = await marchPickUp(ev.x, ev.y);
  if (!aliveFn()) return;

  if (ret.ok) {
    delete rejectStreak[key];
    // 902 走旧 JSON 链路（net.send），受理时应答是整包 JSON 文本；payloadOf 归一化后再取 marchInfo（marchId + 到达时刻）
    var raw = payloadOf(ret);
    var mi = (raw && (raw.marchInfo || (raw.data && raw.data.marchInfo) || raw)) || {};
    if (mi.marchId == null) {
      log.info('pick up march started. key=%s;src=%s;code=%d;marchId64=-', key, ev.src, ret.code);
      return;
    }
    log.info(
      'pick up march started. key=%s;src=%s;code=%d;marchId64=%s;marchArrive=%s',
      key,
      ev.src,
      ret.code,
      String(mi.marchId),
      mi.marchArrive != null ? mi.marchArrive : '-',
    );
    // 行军加速（勾选「启用行军加速」且配了目标剩余秒数才做）：对刚受理的拾取行军循环加速，fire-and-forget 不阻领取主流程
    if (accelEnabled && accelTargetSec > 0) {
      var arriveSec = +mi.marchArrive;
      if (arriveSec > 0) {
        maybeAccelerate(String(mi.marchId), arriveSec).catch(function (err) {
          log.warn('speed up threw. marchId=%s', mi.marchId, err);
        });
      }
    }
    return;
  }
  log.info(
    'pick up march rejected. key=%s;src=%s;reason=code-%d;streak=%d',
    key,
    ev.src,
    ret.code,
    bumpReject(key),
  );
}

/**
 * 被拒计数：达阈值即拉黑本会话不再重派（箱消失或 TTL 到期时随台账一起解除）
 * @param {string} key "x,y"
 * @returns {number} 当前连续被拒次数
 */
function bumpReject(key) {
  var n = (rejectStreak[key] || 0) + 1;
  rejectStreak[key] = n;
  if (n >= REJECT_STREAK_BLACKLIST) {
    rejected[key] = Date.now();
    log.info('coordinate blacklisted for this session. key=%s;streak=%d', key, n);
  }
  return n;
}

/**
 * 查可领取的空投箱坐标（兜底链专用；游戏 onClickTitanBlessing 同款请求）。
 * 永不 reject：发送异常 / 无箱子都返回 null。
 * 无箱子口径：s!=0，或 s=0 但 data={x:0,y:0}
 * @returns {Promise<object|null>} {x,y,serverId} 或 null
 */
async function queryBoxPosition() {
  var threw = false;
  var ret = await net.sendGuarded(
    CMD_HERO_EQUIP_WISH_FIND_BOX,
    { activityId: activityId },
    {
      gate: false,
      protocol: 'sendPBV2',
      onError: function (err) {
        log.warn('query box error!', err);
        threw = true;
      },
    },
  );
  if (threw) return null;
  var pos = ret.data;
  if (!ret.ok || !pos || (pos.x === 0 && pos.y === 0)) {
    log.debug('find box empty. reason=no-box; activityId=%d;code=%d', activityId, ret.code);
    return null;
  }
  log.debug('box found. x=%d;y=%d;serverId=%s', pos.x, pos.y, pos.serverId);
  return pos;
}

/**
 * 锁存服务器权威本人领取台账 rec_other_record（{uuid:领取ms}，含手动领取，条数恒等于 totalNum）：
 * 与 left/totalNum 同源，totalNum+left=本期上限。是对象才整体替换，字段缺失不动旧值。
 * @param {object} extra 活动 extra（841 alist 条目 / 10904 推送同口径）
 * @returns {boolean} 台账条数是否变化（供面板刷新节流：hasRed 簇推不刷）
 */
function latchRec(extra) {
  var rec = extra && extra.rec_other_record;
  if (!rec || typeof rec !== 'object') return false;
  var n = Object.keys(rec).length;
  var old = periodRec ? Object.keys(periodRec).length : -1;
  periodRec = rec;
  return n !== old;
}

/**
 * 今日到账（服务器权威口径）：rec_other_record 按日界过滤计数，含手动领取与脚本窗外（pause/重载）到账，
 * 与「本期剩余」left 相加即本期上限（首日 26+174=200）。
 * 日界与 core/daily-stats 同口径：服务器秒按本地时区格式化，缺失回退本地时钟。
 * 台账未读回前（启动瞬间 841/10904 都还没到）兜底日账 13227 观察计数。
 * @returns {number}
 */
function todayArrive() {
  if (!periodRec) return dailyLedger.get('arrive');
  var today = todayStr(utilServerTimeSec(dataCenter && dataCenter.ServerTime));
  var n = 0;
  for (var uuid in periodRec) {
    var ms = +periodRec[uuid];
    if (ms > 0 && isFinite(ms) && todayStr(ms / 1000) === today) n++;
  }
  return n;
}

/**
 * 拍拾取行军（零部队九键 body，含 ext:{}）→ 走 core/march.pickUp；永不 reject（异常回 Ret(NOT_SENT)）
 * @param {number} x 箱子坐标
 * @param {number} y 箱子坐标
 * @returns {Promise<Ret>} code=902 状态码
 */
async function marchPickUp(x, y) {
  return march.pickUp({
    marchType: MARCH_TYPE_TITAN_BLESSING_GIFT,
    target: { x: x, y: y },
    ext: {},
  });
}

/**
 * 当前服务器秒时刻（与拾取行军到达时刻同域，同源 DataCenter.DATA.ServerTime）；探不到回落本地秒。
 * @returns {number}
 */
function serverTimeSec() {
  return utilServerTimeSec(dataCenter && dataCenter.ServerTime);
}

/**
 * 读某拾取行军当前到达时刻（epoch 秒）：走 march.list({cache:true}) 快照（920 加速后的新到达由常驻 10019 边沿并进快照）。
 * 快照里已无该行军（到家/移除）回 0。
 * @param {string} marchIdStr 拾取行军 id（string）
 * @returns {Promise<number>} 到达 epoch 秒，或 0
 */
async function pickupArriveSec(marchIdStr) {
  var ms = await march.list({ cache: true });
  for (var i = 0; i < ms.length; i++) {
    if (ms[i].id === marchIdStr) return ms[i].marchArrive > 0 ? +ms[i].marchArrive : 0;
  }
  return 0;
}

/**
 * 920 受理后轮询重读该行军到达时刻，直到比 prevArrive 更早（服务器结算加速、经 10019 并进快照）；
 * 每 ~0.6s 读一次快照，最多等 ~6s。行军消失回 0；窗口内无确认进展回 prevArrive（交调用方停止，防空耗道具）。
 * @param {string} marchIdStr 拾取行军 id
 * @param {number} prevArrive 加速前的到达时刻（epoch 秒）
 * @returns {Promise<number>}
 */
async function waitArriveDrop(marchIdStr, prevArrive) {
  var POLL_MS = 600,
    DEADLINE_MS = 6000;
  var end = Date.now() + DEADLINE_MS;
  while (Date.now() < end) {
    await sleep(POLL_MS, ctxRef && ctxRef.signal); // pause 早醒，下方 aliveFn 闸门回 prevArrive
    if (!aliveFn()) return prevArrive;
    var a = await pickupArriveSec(marchIdStr);
    if (!(a > 0)) return a; // 行军已从快照消失
    if (a < prevArrive) return a; // 加速已反映（到达更早）
  }
  return prevArrive; // 超时未确认
}

/**
 * 对刚派出的泰坦祝福拾取行军**循环**使用加速道具，直到剩余行军时间 ≤ 面板目标秒数（早拿箱/省队列位），或道具耗尽/被拒/到达结算超时即停。
 * 语义（同花车空投，真机报文实证）：普通 520001 剩余缩短 25%、高级 520002 缩短 50%；削减对当时剩余逐次生效。
 * 每拍先核背包：普通一发可达标(remain×0.75≤目标)就用普通（更省），否则用高级逼近；首选缺货回退另一支，两支皆缺即停。
 * 发一支后等 10019 把新到达并进快照再据剩余判下一支，绝不盲连发。收敛护栏：单次拾取最多连发 MAX_SHOTS 支。
 * fire-and-forget：内部异常由调用侧 catch，绝不影响领取主流程。
 * @param {string} marchIdStr 拾取行军 id（902 应答 marchInfo.marchId，string 防 Int64）
 * @param {number} arriveSec 该行军当前段到达时刻（服务器 epoch 秒）
 */
async function maybeAccelerate(marchIdStr, arriveSec) {
  if (!accelEnabled) return; // 面板未勾选「启用行军加速」：不消耗任何道具
  var target = accelTargetSec | 0;
  if (target <= 0) return;
  var normal = march.ITEM_SPEED_UP_NORMAL,
    advanced = march.ITEM_SPEED_UP_ADVANCED;
  var arrive = arriveSec;
  var applied = 0;
  var MAX_SHOTS = 15;
  for (var shot = 0; shot < MAX_SHOTS; shot++) {
    if (!aliveFn()) break;
    if (!(arrive > 0)) break;
    var remain = arrive - serverTimeSec();
    if (!(remain > target)) break; // 已达标 / 时刻无效（NaN/非正）：停
    var prefer = remain * 0.75 <= target ? normal : advanced; // 普通一发可达标就用普通（更省），否则高级逼近
    var other = prefer === normal ? advanced : normal;
    var itemId = item.amount(prefer) > 0 ? prefer : item.amount(other) > 0 ? other : 0;
    if (!itemId) {
      log.debug(
        'no speed-up item left, stop accel. marchId=%s;remain=%ds;target=%ds',
        marchIdStr,
        Math.round(remain),
        target,
      );
      break;
    }
    var ret = await march.speedUp(marchIdStr, { itemId: itemId });
    if (!ret || !ret.ok) {
      log.info(
        'speed up rejected, stop. marchId=%s;itemId=%d;code=%d',
        marchIdStr,
        itemId,
        ret && ret.code,
      );
      break;
    }
    applied++;
    // 920 受理即扣道具（resp 空 {}，code=0）：逐道具计当日加速消耗
    dailyLedger.bump('accel' + itemId);
    log.info(
      'speed up pickup march. marchId=%s;itemId=%d;remain=%ds;after~=%ds;target=%ds;shot=%d',
      marchIdStr,
      itemId,
      Math.round(remain),
      Math.round(remain * (itemId === advanced ? 0.5 : 0.75)),
      target,
      applied,
    );
    var newArrive = await waitArriveDrop(marchIdStr, arrive);
    if (!(newArrive > 0)) break; // 行军消失
    if (newArrive >= arrive) break; // 未确认到新到达提前：停，防空耗
    arrive = newArrive;
  }
}

/**
 * 安装：只依赖 promise 封装 pocketcc.net（send/sendPBV2/Ret 缺一即不合格）
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (installed) {
    return true;
  }

  var missing = [];

  net = ctx.net;
  if (!net.install()) {
    missing.push('pocketcc.net');
    net = null;
  }

  // 行军加速读服务器秒时刻需要 DataCenter.DATA（symbols 已声明；取不到仅让 serverTimeSec 回落本地秒，不阻断激活）
  var mods = game.requireAll(['DataCenter']);
  dataCenter = (mods.DataCenter && mods.DataCenter.DATA) || null;

  if (missing.length) {
    net = null;
    log.warn('install failed. missing=%d;deps=%s', missing.length, missing.join(';'));
    return false;
  }

  installed = true;
  log.info('installed.');

  return true;
}

/**
 * 运行：attach hub（活动快照与推送合并归 core/activity-hub），挂 13226（主链）+ 13227/13228（到账日志与台账清理）监听。
 * 不做启动补查 9595：9595 需要 activityId，hub 快照首回调会锁存；联盟已有箱由快照种子/实时推送自动跑一次兜底链
 * ——所覆盖的正是「脚本启动前联盟已有的箱」。
 * reactor pause 会自动摘除此处登记的触发器，并在 spec.pause 里释放 hub 引用与 watch。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  dailyLedger.ensureLoaded();

  ledger = new Map();
  pendingKeys = [];
  rejectStreak = {};
  rejected = {};
  fallbackPending = false;
  fallbackScanAt = 0;
  lastGiftAt = 0;
  fallbackSeedDone = false;
  claimLimitReached = false;
  periodLeft = null;
  periodRec = null;

  if (unwatchHub) unwatchHub();
  if (detachHub) detachHub();
  // 本 feat 不需要周期 841（额度/红点由实时推送驱动）；scanIntervalMs=0 只共用他人档位与首扫
  detachHub = activityHub.attach({ label: 'titan-blessing', scanIntervalMs: 0 });
  unwatchHub = activityHub.watch(
    function (activity) {
      return activity.type === ACTIVITY_TYPE_TITAN_BLESSING;
    },
    onActivityChange,
    { label: 'titan-blessing' },
  );

  ctx.on.push(CMD_PUSH_GIFT, onGiftPush);
  ctx.on.push(CMD_PUSH_REWARD_GET, onRewardPush);
  ctx.on.push(CMD_PUSH_GIFT_CLEAR, onGiftClearPush);

  log.info(
    'started, listening push cmd=%d(main);%d;%d(ledger);activity via hub.',
    CMD_PUSH_GIFT,
    CMD_PUSH_REWARD_GET,
    CMD_PUSH_GIFT_CLEAR,
  );
}

/**
 * 暂停：释放 hub 引用与活动订阅（reactor 的 triggers 管不到 hub 的内部订阅）。
 */
function pause() {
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
 * 向 reactor 注册本功能说明书：places 限定 base/world（Home/NWorldMap），战斗模式暂停（offInCombat）。
 */
reactor.register({
  id: 'titanBlessing',
  label: '泰坦祝福',
  storageKey: 'pocketcc.feat.titanBlessing',
  symbols: ['dataCenter'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: true,
  defaults: { enabled: false, accelEnabled: false, accelTargetSec: 0 },
  fields: [
    {
      key: '_periodLeft',
      type: 'text',
      label: '本期剩余',
      get: function () {
        return periodLeft == null ? '—' : String(periodLeft);
      },
    },
    {
      key: '_dailyInfo',
      type: 'text',
      label: '今日',
      get: function () {
        if (!dailyLedger.loaded()) return '—';
        return (
          '到账 ' +
          todayArrive() +
          ' · 加速 普' +
          dailyLedger.get('accel' + march.ITEM_SPEED_UP_NORMAL) +
          '/高' +
          dailyLedger.get('accel' + march.ITEM_SPEED_UP_ADVANCED)
        );
      },
    },
    {
      // 泰坦祝福已提为独立 feature 卡片：卡片主体默认收起（点标题行展开），“行军加速”段不再自带折叠，避免双层折叠
      key: 'accelEnabled',
      type: 'checkbox',
      label: '启用行军加速',
      section: '行军加速',
    },
    {
      key: 'accelTargetSec',
      type: 'number',
      label: '加速至剩余(秒)',
      min: 0,
      step: 1,
      section: '行军加速',
      // 行内轻提示：循环对拾取行军用加速道具直到剩余 ≤ N 秒（每支前先核背包、普通可达就优先普通）；0=不加速。
      placeholder: '0=不加速；>0 循环加速至剩余≤此秒',
    },
  ],
  // 消费间隔固定回内置常量；行军加速开关与目标秒数透传给模块
  toModuleCfg: function (c) {
    return {
      consumeInterval: CONSUME_INTERVAL_MS,
      accelEnabled: !!(c && c.accelEnabled),
      accelTargetSec: (c && +c.accelTargetSec) > 0 ? +c.accelTargetSec | 0 : 0,
    };
  },
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
