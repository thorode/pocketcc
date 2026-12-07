/**
 * 悬赏下田（bountyFarm）——「自动下田」的子功能：补满每日悬赏里的采集任务（石油 / 粮食）
 *
 * 归属：本模块不是独立 feat，而是 autoFarm（feats/player/auto-farm/index.js）驱动的**子引擎**——
 *   生命周期（install/configure/run/pause）由 index.js 转发，共用 autoFarm 的 reactor ctx、alive 门控与
 *   「下田时段」闸，自带一个 createCycle。面板字段 bountyFarmEnabled 位于「机械田自动建造」之后。
 *
 * 任务口径（游戏源码 / 报文实证）：
 *   · 两条悬赏任务 = 每日任务中 condition === 203（采集资源）的行：condition_id 为资源类型
 *     （GameDefine ResourceNameConst：3/5 = 石油、7 = 粮食；3 是旧口径兜底一并兼容），condition_num 为目标量
 *     （实测 10000）。配置行由任务实例 q.Data getter 直接挂出（DAILYTASK / dailyTask_v2 自动换表），扩展不读表；
 *     game-data.dailyQuests() 已把 {condition, conditionId, conditionNum} 投影成标量（含 id/progress/state）。
 *   · 进度数据源（游戏源码实证）：任务列表 = UserData.DailyQuests 客户端投影，登录全量下发，运行期只由
 *     服务器推送更新——10704 全量重置（pushResetDailyQuests）、10703 单条（pushUpdateDailyQuest）、
 *     10720 增量（dailyQuestsUpdate.updatedQuests[{id,progress,status}]）、V2 DAILY_QUESTS_UPDATE；
 *     RequestId / NRequestIdV2 均无「拉取每日任务列表」请求（只有领奖 315/304/316），游戏 UI 面板同样直读投影不联网。
 *     实测推送节奏：采集驻留期间整段不推（20261205 实录 13 分钟零推送），行军到家约 27s 后才来 10720 增量。
 *     **推送值是唯一权威进度**（目标值 condition_num 来自任务配置表、恒可读；已采集 = q.Num，只随推送变），绝不用队列时间倒推任务进度；
 *     但推送稀疏（实测多随结算/换日下发，采集途中可能整段不推），面板与「达标即撤」再叠加一层
 *     **在途采集量本地推算**：856/10019 的 marchInfo 带 gatherStartTime/gatherspeed/last_storage
 *     （last_storage 实测=本次采集上限：returnStartTime−gatherStartTime=cap/speed），已采量 =
 *     min(cap, (now−gst)×speed)——与游戏田详情面板「采集量 X/Y」同源算法，无需等推送。
 *     估算只叠加「推送后才新采的部分」，恒为真实进度的下界 → 估算达标即安全撤田（资源已入账不丢）；
 *     撤后用 tailEst（30min TTL）挡住推送延迟窗口内的重复派兵，推送追平即清。
 *
 * 出征策略（用户口径「同机械田自动建造，且共享 1 个队列名额」）：
 *   · 单兵最简：Battle().plan().minimal().build()（1 个最低级兵、0 英雄），与 mech-build 同源口径；
 *   · **共享名额**：建造机械田与悬赏采集合计最多 1 条行军在途，机械田优先——
 *     本引擎持行军时若 mechBuild.busy()/wantsSlot() 为真 → 立即 904 让位（受理即转返程、名额释放）；
 *     mech 侧对称：派 1033 前用宿主注入的 peer.busy()（=本引擎 busy()）做意图后与前双检（见 mech-build）。
 *     两侧都是「意图先行 + 双检」：先置自己的 busy 位，再查对端，再在写请求前二次复检，跨引擎互斥无竞态。
 *   · 采集点仅普通田：复用 normal.pick(family, taken, isBlocked)（906 逐级降序，不碰机械田 / 遗迹田）；
 *     taken = 856 全部占用点（含主规则田与悬赏田，防自家两队抢同一格），isBlocked = 会话级坐标黑名单（被拒点 TTL）。
 *
 * 缺口驱动（用户口径）：派兵前读投影算缺口（已完成/已领取行直接跳过不派）；到位（GATHERING 边沿/856）
 *   拿到服务器为该队下发的实测速率后，按「剩余缺口 / 实测速率」定时唤醒做达标检查——时间到仍在途就
 *   重算再等，估算达标立即 904（速率/上限全部用下发值，不写死任何玩家参数）；持行军唤醒上限 60s，
 *   兜住机械田让位响应与漏推（10720/10704/回城边沿仍会提前唤醒校准）。没采够就回家后继续派。
 *   今日采集悬赏**全部完成/全部已领取/当天无采集悬赏** → 睡到服务器次日 0 点（+60s 换日余量，6h
 *   分段兜底防推送丢失），换日后投影刷新自然续上；已完成的任务不再派兵。
 *   串行派兵（用户口径）：账本从派兵一路跟踪到**行军到家**（904 受理/856 见返程都不提前摘账本），
 *   上一队真正回家（10019 到家边沿 / 856 消失）后才派下一队——绝不出现两条悬赏队列同时在途；
 *   856 见 RETURNING 即视为「已在回家」，不再补发 904，只等消失；返程超时（10min）强摘兜底防卡死。
 *   账本恒最多 1 条，
 *   storage.data['autoFarm.bounty'] = {v:1, list:[{marchId,family,questId,x,y,dispatchedAt,progressAtDispatch}], tail}
 *   （progressAtDispatch=派兵时的任务投影快照：重载恢复后投影仍等于它 ⇒ 其间无新推送，在途增量必不在投影里，
 *   见 estimateBase；内存另有 self=本会话自派兵、waitHomeSince/missCount 等跟踪字段，均不落盘；
 *   tail=撤田后的估算挡板，随账本持久化，重载后继续挡推送延迟窗口内的重复派兵）；
 *   启动/刷新页后靠 856 权威行军列表自愈（连续 3 拍**成功读到**且不在列表 / 已到家 → 摘账本；
 *   856「读不到」不猜，防把网络失败当行军消失误摘）。
 *
 * 受「下田时段」控制（宿主注入 gate）：停用 / 时段外 → 撤回自有行军并睡向下个时段起点；时段内到点自动续采。
 *   与 mech-build 停用口径一致：只在引擎仍运行时撤，关掉整张 autoFarm 卡不保证撤回
 *   （行军到家后账本随 10019/856 自愈，下一轮按任务剩余量重评）。
 *
 * 主机侧配套（index.js）：fetchMyFarmMarches 前 await ready()（账本单飞加载完成再对账）；
 *   reconcileLedger 孤儿认领与 recallAllFarms 都跳过 owns(marchId)（无英雄单兵不得被主规则认领、不得被双重 904）；
 *   主规则的 taken/occupiedPointSet 仍包含悬赏行军（防同点自抢）。
 *
 * 已知取舍：单兵（1 兵 0 英雄）满载上限约 7.4 万、实测速率约 62/s（20261205 录制 74490/62≈20 分钟采满），
 *   10K 悬赏约 3 分钟采到，耗时不是瓶颈；常驻下田规则通常已覆盖大部分进度，本模块只补差额。
 *   若后续提速，仅需替换 dispatchNeed 内 minimal 一处。
 *   发射井活动（launch-silo recallFarm）可能 904 撤回悬赏行军（其候选含 marchType 3 非遗迹）：
 *   模块归家后按剩余量自动续采，不做对抗。
 */
import { parseData, CODE_NOT_SENT, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { storage } from '../../../core/storage.js';
import { Battle } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { createCycle } from '../../../core/cycle.js';
import { gameData } from '../../../core/game-api.js';
import { bus, EVT } from '../../../core/bus.js';
import { normal } from './normal-scan.js';
import { mechBuild, isMarchGoneRet } from './mech-build.js';

import { CMD_PUSH_DAILY_UPDATE, CMD_PUSH_DAILY_ALL } from './constants.js';

/** @type {ReturnType<typeof createLog>} 模块日志器（tag=BOUNTY-FARM） */
const log = createLog('BOUNTY-FARM');

/** @type {number} 行军类型：普通资源田采集（NMarchType.GATHER_RESOURCE，与宿主 KIND_FARM 同值） */
const KIND_FARM = 3;
/** @type {number} 每日任务条件码：采集资源（QuestData.getDailyDiscription case 203） */
const COND_GATHER = 203;
/**
 * @type {Object<number,number>} 任务 condition_id（GameDefine 资源类型）→ 面板田家族码：
 * 3/5 = 石油（110118）、7 = 粮食（110121）。项目内既有映射见 lvl6-scanner RES_TYPE_TO_FAMILY 同口径。
 * ⚠ 此处产出的 family 是**面板码**（1 油/5 粮/7 金/16 雷神），不是田组码 floor(itemId/100)（1 金/5 油/7 粮）——
 * 两轴在金/油/粮三族完全错位；交给 906 搜索前必须经 core/resource.js 的 fieldGroupOf 换算（normal.pick 内部已换算）。
 */
const RES_TYPE_TO_FAMILY = { 3: 1, 5: 1, 7: 5 };
/** @type {Object<number,string>} 家族码 → 面板文案（调度日志用全称） */
const FAMILY_LABEL = { 1: '石油', 5: '粮食' };
/**
 * @type {Object<number,string>} 家族码 → 面板状态行短标签（用户在面板上的写法：粮在前、油在后，一行两族）。
 * 面板行宽有限，短标签 + K 口径才不被截断（"粮: 0K 油: 10K · 采集中"）。
 */
const FAMILY_SHORT = { 1: '油', 5: '粮' };
/** @type {number[]} 面板状态行的固定输出顺序：粮、油 */
const STATUS_ORDER = [5, 1];
/**
 * @type {string} 902 拒绝载荷里「操作过快」的服务器全局限流文案键（march_time_control_info001）。
 * 命中不拉黑坐标，按连续次数指数退避（与宿主 autoFarm 同分流口径）。
 */
const ERR_RATE_LIMIT = 'march_time_control_info001';
/**
 * @type {number} 账本结构版本：不符整份作废（字段口径变更时旧档一律丢弃，靠 856 自愈）
 */
const LEDGER_VER = 1;
/** @type {string} 账本逻辑键（storage.data 下，UID 前缀隔离；与 autoFarm / mechBuild 账本分开） */
const STORE_KEY = 'autoFarm.bounty';

/** @type {object} 内置调优常量（面板不暴露） */
const cfg = {
  /** 持行军轮询间隔（毫秒）：10720 推送漏收时的兜底重评 + 让位检查（推送正常时会先被 kick 唤醒） */
  holdPollMs: 1000 * 60,
  /** 无任务 / 等对方名额 / 全体已完成时的兜底扫描间隔（毫秒） */
  idleScanMs: 1000 * 60 * 10,
  /** 选地无果 / 坐标类拒绝 / 摘账本后的重试间隔（毫秒） */
  dispatchRetryMs: 1000 * 15,
  /** 让位撤回（904 受理）后到下一次唤醒的间隔（毫秒）：等名额真释放、让机械田先走一步 */
  marchGapMs: 1000 * 8,
  /** 全局限流退避基数（毫秒）：按连续被拒次数指数翻倍 */
  rateLimitBaseMs: 1000 * 10,
  /** 退避上限（毫秒） */
  maxBackoffMs: 1000 * 60 * 10,
  /** 被拒坐标的会话拉黑时长（毫秒）：到期自动可再选（普通田会被采光/换人，不做永久拉黑） */
  pointBlacklistMs: 1000 * 60 * 30,
  /** 时段外「睡向下个下田时段起点」的单拍上限（毫秒）：兜住时钟漂移 / 超长定时器（与宿主同口径） */
  windowSleepMaxMs: 1000 * 60 * 60 * 6,
  /** 时段外「睡向下个下田时段起点」的单拍下限（毫秒）：防紧贴空转 */
  windowSleepMinMs: 1000 * 10,
};

/** @type {number} 撤田后估算进度的保留时长（毫秒）：挡住「推送还没到、任务已达标」窗口内的重复派兵 */
const TAIL_EST_TTL_MS = 1000 * 60 * 30;
/** @type {number} 返程等待超时（毫秒）：904 受理 / 856 见 RETURNING 后超过该时长仍未到家 → 强摘账本，
 *  防「行军在途占名额」语义被异常行军永久占死（正常返程 1 分钟内到家） */
const RETURN_HOME_TIMEOUT_MS = 1000 * 60 * 10;

/** @type {function():boolean} 运行态探针（=宿主 autoFarm 的 aliveFn；install 注入，未注入前恒 false） */
var gateAlive = function () {
  return false;
};
/**
 * @type {{active: function():boolean, isIn: function():boolean, msToStart: function():number}}
 * 「下田时段」闸回调（宿主 autoFarm 注入）：active()=时段是否生效，isIn()=当前是否落在时段内，
 * msToStart()=距下个时段起点毫秒。
 */
var gate = {
  active: function () {
    return false;
  },
  isIn: function () {
    return true;
  },
  msToStart: function () {
    return 0;
  },
};
/** @type {boolean} install 幂等守卫 */
var installed = false;
/** @type {object} 模块配置（configure 灌入，源自宿主 toModuleCfg 的 bountyFarmEnabled） */
var BCFG = {
  enabled: false,
};
/**
 * @type {object|null} 自有悬赏行军账本（恒最多 1 条）：{marchId,family,questId,x,y,dispatchedAt,progressAtDispatch}
 * 内存态跟踪字段（persist 白名单不带）：self=本会话自派兵；waitHomeSince=开始等回家的时刻（904 受理/856 见返程）；
 * missCount=856 连续成功读到但不见该队的次数（≥3 才摘账本）。
 */
var ledger = null;
/** @type {boolean} 账本是否已从盘读回（读成功才置位，防拿空账本覆盖盘上在飞行军） */
var ledgerLoaded = false;
/** @type {Promise<void>|null} 账本读盘在飞 promise（单飞去重，并发 await 者共享同一等待） */
var ledgerLoading = null;
/** @type {boolean} 派兵意图（freeSlots 闸后置位，写请求前复位）：供 mech-build 的 peer.busy() 双检看见 */
var intent = false;
/** @type {Object<string, number>} 落点键 "x,y" → 拉黑到期墙上时刻（毫秒），会话级 */
var pointBlacklist = {};
/** @type {number} 902 连续被全局限流的次数（成功派兵 / 非限流拒因即清零） */
var rejectStreak = 0;
/** @type {object|null} 宿主 reactor ctx（run 注入；用其托管的 setTimeout 做出家沉降窗） */
var ctxRef = null;
/** @type {function():void} 行军到家订阅的退订函数（run 挂、pause 摘，防 resume 重复注册） */
var offHome = null;
/** @type {{gst:number,spd:number,cap:number}|null} 当前持行军的采集三参数（GATHERING 边沿/856 对账缓存，endHold 清）：
 *  供面板同步推算在途采集量（statusText 是同步求值，不能打异步 856） */
var heldGather = null;
/** @type {{questId:string,family:number,value:number,ts:number}|null} 撤田时留下的估算进度：
 *  推送未到但本地已算达标时置位，TTL 内该任务视为完成不重派（推送追平即清，换日任务 id 不匹配自然失效） */
var tailEst = null;
/** @type {number} 最近一次每日任务推送的本地毫秒时刻：估算「推送后本队在途增量」的基线（0=还没收到过） */
var lastDailyPushAt = 0;
/** @type {function():void} 采集开始（GATHERING）边沿订阅的退订函数（run 挂、pause 摘） */
var offGather = null;

/** @returns {boolean} 功能是否仍在运行 */
function aliveFn() {
  return gateAlive();
}

// ── 纯函数（离线单测口径）─────────────────────────────────────────────
/**
 * 任务 condition_id（游戏资源类型）→ 面板田家族码。
 * @param {number} conditionId 任务配置 condition_id
 * @returns {number} 家族码（1 石油 / 5 粮食）；不认识的类型返回 0
 */
export function familyOfCondition(conditionId) {
  return RES_TYPE_TO_FAMILY[conditionId | 0] || 0;
}

/**
 * 从每日任务投影筛出「待办采集悬赏」：condition===203、state===0（未完成）、目标量>0、资源类型可映射。
 * progress 封顶 target（服务器偶发超发/口径差），done = progress ≥ target。
 * @param {Array<{id:string,progress:number,state:number,condition:number,conditionId:number,conditionNum:number}>} quests
 *   game-data.dailyQuests() 产物
 * @returns {Array<{id:string,family:number,target:number,progress:number,remaining:number,done:boolean}>}
 */
export function questNeeds(quests) {
  var list = Array.isArray(quests) ? quests : [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var q = list[i] || {};
    if ((q.condition | 0) !== COND_GATHER) continue;
    if ((q.state | 0) !== 0) continue;
    var target = Number(q.conditionNum) || 0;
    if (target <= 0) continue;
    var family = familyOfCondition(q.conditionId);
    if (!family) continue;
    var progress = Math.max(0, Number(q.progress) || 0);
    if (progress > target) progress = target;
    out.push({
      id: q.id == null ? '' : String(q.id),
      family: family,
      target: target,
      progress: progress,
      remaining: target - progress,
      done: progress >= target,
    });
  }
  return out;
}

/**
 * 缺口最大的一条待办（同缺口取先出现者）。
 * @param {Array<object>} needs questNeeds() 产物
 * @returns {object|null} 需条目；全完成/空返回 null
 */
function pickNextNeed(needs) {
  var list = Array.isArray(needs) ? needs : [];
  var best = null;
  for (var i = 0; i < list.length; i++) {
    var n = list[i];
    if (!n || n.done) continue;
    if (!best || n.remaining > best.remaining) best = n;
  }
  return best;
}

/**
 * 下一轮该采哪个家族：缺口最大者（同缺口取先出现者）。
 * @param {Array<object>} needs questNeeds() 产物
 * @returns {number} 家族码；全完成/空返回 0
 */
export function nextFamily(needs) {
  var n = pickNextNeed(needs);
  return n ? n.family | 0 : 0;
}

/**
 * 单条任务是否已完成（供宿主 / 测试的语义糖）。
 * @param {{done?:boolean}|null} need questNeeds() 单条
 * @returns {boolean}
 */
export function isNeedDone(need) {
  return !!(need && need.done);
}

/**
 * 持行军「当前已采量」本地推算（与游戏田详情面板「采集量 X/Y」同源算法）：
 * min(gatherCap, max(0, (now − gatherStartTime) × gatherSpeed))。参数缺失/未开始采 → 0。
 * @param {{gst:number,spd:number,cap:number}|null} held 采集三参数（gst 为采集起点 epoch 秒）
 * @param {number} nowMs 当前本地毫秒时刻
 * @returns {number} 已采量（个）
 */
export function liveGathered(held, nowMs) {
  if (!held || !(held.gst > 0) || !(held.spd > 0) || !(held.cap > 0)) return 0;
  var elapsedSec = Math.max(0, (Number(nowMs) || 0) / 1000 - held.gst);
  return Math.min(held.cap, elapsedSec * held.spd);
}

/**
 * 某个本地时刻的已采量（estimateProgress 的内部基线）：该时刻在采集起点之前 / 参数缺失 → 0。
 * @param {{gst:number,spd:number,cap:number}|null} held 采集三参数
 * @param {number} tsMs 本地毫秒时刻
 * @returns {number} 该时刻已采量
 */
function gatheredAt(held, tsMs) {
  if (!held || !(held.gst > 0) || !(held.spd > 0) || !(held.cap > 0)) return 0;
  var sec = (Number(tsMs) || 0) / 1000;
  if (!(sec > held.gst)) return 0;
  return Math.min(held.cap, (sec - held.gst) * held.spd);
}

/**
 * 当前任务进度估算 = 推送 progress + 本队自基线时刻以来的在途增量。
 *
 * 口径与安全边界：增量只算「基线之后本队新采的部分」（基线时已采量与其它队伍产出都已含在 progress 里），
 * 故估算恒为游戏真实进度的下界——「估算 ≥ target ⇒ 实际已达标 ⇒ 立即撤田」不会误撤；撤田损失的只是
 * 尚未采的余量（资源不丢），推送到达后 progress 自然追平。
 * 基线为 0（本轮没收到过推送，登录全量投影可能已含在途量）时保守不叠加。
 * @param {number} progress 推送投影的任务进度
 * @param {{gst:number,spd:number,cap:number}|null} held 持行军采集三参数
 * @param {number} pushTsMs 增量基线本地毫秒时刻（最近推送/派兵时刻的较晚者；0=无基线，不叠加）
 * @param {number} nowMs 当前本地毫秒时刻
 * @returns {number} 估算进度（未封顶 target，调用方自行封顶）
 */
export function estimateProgress(progress, held, pushTsMs, nowMs) {
  var p = Math.max(0, Number(progress) || 0);
  var baseTs = Number(pushTsMs) || 0;
  if (!(baseTs > 0)) return p; // 无基线：无法界定「基线后增量」，保守不叠加
  var live = liveGathered(held, nowMs);
  if (!(live > 0)) return p;
  var base = gatheredAt(held, baseTs);
  return p + Math.max(0, live - base);
}

/**
 * 估算的增量基线（estimateProgress 的 pushTsMs 入参）选点：
 *  - 收到过本次运行的每日任务推送 → 取推送时刻与派兵时刻的较晚者（推送是全量快照，
 *    其 progress 已含推送时刻前的在途量，须用 gatheredAt 减掉）；
 *  - 未收到过推送但是本会话自派兵（ledger.self）→ 用派兵时刻：投影 progress 采样必在派兵前，
 *    而采集从到位（gatherStartTime）后才开始，gst 必晚于派兵——增量不可能已在投影里，可安全叠加；
 *  - 未收到过推送且账本是重载恢复的 → 仅当投影进度仍等于派兵快照（progressAtDispatch，说明重载后
 *    还没来新推送、投影没被刷新过）时用派兵时刻；否则 0（投影可能已含在途量，叠加会高估，宁可不叠）。
 * 历史事故：①页面重载后账本恢复、且数分钟内无每日推送时走旧的「无推送一律不叠加」，
 * 自派兵的行军永远不累加增量，达标不撤、60s 空转到自然返程（实录 log：remaining 恒 7506）；
 * ②同因，重载恢复的行军（实录：石油队投影 4845/10000、47.5/s、cap=20 万）采过 10K 后仍无人撤，
 * 采到自然上限才回（用户报「刷新页面后索赏标记丢失、采集超预期也不返回」）。
 * @param {number} lastPushAt 最近一次每日任务推送的本地毫秒时刻（0=本次运行未收到过）
 * @param {{dispatchedAt?:number, self?:boolean, progressAtDispatch?:number|null}|null} ledger 当前账本
 * @param {number} [curProgress] 当前投影进度（判断重载恢复账本的派兵快照是否仍为最新推送）
 * @returns {number} 基线本地毫秒时刻；0=无安全基线，不叠加
 */
export function estimateBase(lastPushAt, ledger, curProgress) {
  var push = Number(lastPushAt) || 0;
  var disp = ledger && ledger.dispatchedAt > 0 ? Number(ledger.dispatchedAt) : 0;
  if (push > 0) return Math.max(push, disp);
  if (!ledger || !(disp > 0)) return 0;
  if (ledger.self) return disp;
  // 重载恢复：投影未被新推送刷新过（仍等于派兵快照）⇒ 增量必不在投影里，可安全叠加；
  // 投影已变（重载前有推送但运行期没收到）⇒ 无法界定基线，保守不叠。
  if (
    ledger.progressAtDispatch != null &&
    (Number(curProgress) || 0) === (Number(ledger.progressAtDispatch) || 0)
  ) {
    return disp;
  }
  return 0;
}

/**
 * 持行军下次唤醒时长：按「剩余缺口 / 到位后实测速率」算到点时刻（+2s 结算余量），
 * clamp 到 [5s, capMs]——下限防空转，上限兜住机械田让位响应与漏推校准。
 * 速率（spd）始终取服务器下发值：不同玩家/队伍各异，绝不写死。
 * @param {{target:number,progress:number,est?:number}|null} need 持行军对应的任务条目
 * @param {{gst:number,spd:number,cap:number}|null} held 采集三参数（spd=下发速率）
 * @param {number} capMs 唤醒上限（通常 holdPollMs）
 * @returns {number} 下次唤醒毫秒
 */
export function holdWakeMs(need, held, capMs) {
  var cap = capMs > 0 ? capMs : 1000 * 60;
  if (!need || !(need.target > 0)) return cap;
  var covered = Math.max(Number(need.progress) || 0, Number(need.est) || 0);
  var remaining = need.target - covered;
  if (!(remaining > 0)) return cap; // 已达标由调用方撤田，这里只兜底
  if (!held || !(held.spd > 0)) return cap; // 未到位/未拿到实测速率：常规轮询等 GATHERING 边沿/856
  var ms = (remaining / held.spd) * 1000 + 2000;
  return Math.max(1000 * 5, Math.min(ms, cap));
}

/**
 * 距本地次日 0 点的毫秒数（仅作「服务器时钟不可用」时的睡眠回落；游戏日界以 gameData.nextDailyResetTs 为准）。
 * @param {number} nowMs 当前本地毫秒时刻
 * @returns {number} 毫秒（跨月末/年末自然处理）
 */
export function msToNextDay(nowMs) {
  var d = new Date(nowMs || Date.now());
  var next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0);
  return Math.max(0, next.getTime() - d.getTime());
}

/**
 * 数量格式化（面板 K 口径，恒带 K）：四舍五入到 0.1K（≥100K 取整 K）；0 → "0K"。
 * @param {number} n 数量
 * @returns {string}
 */
function fmtK(n) {
  n = Math.max(0, Math.floor(Number(n) || 0));
  var k = Math.round(n / 100) / 10;
  if (k >= 100) k = Math.round(k);
  return String(k) + 'K';
}

/**
 * 面板状态文案：固定「粮 → 油」两族一行输出，两族都显示（含已完成/已领取行，state 不过滤——
 * 悬赏做完后面板不能"整行消失"），形如 `粮: 2.5K/10K 油: 0K/10K · 采集中`；当天无采集悬赏「未发现采集悬赏」。
 * 数值优先取 estById（推送进度 + 在途采集推算，needsWithEstimate 提供），缺省回落推送 progress；
 * 同族多行（换表重复）取首行；progress 封顶 target。
 * @param {Array<{id:string,condition:number,conditionId:number,conditionNum:number,progress:number}>} quests
 *   game-data.dailyQuests() 全量投影（本函数不筛 state，展示要覆盖已完成/已领取）
 * @param {string} phase 阶段词（采集中/待采集/时段外/未启用/已完成），空串不加后缀
 * @param {Object<string,number>} [estById] 任务 id → 估算进度（推送 + 在途增量）；缺省不叠加
 * @returns {string} 形如「粮: 2.5K/10K 油: 0K/10K · 采集中」；无任务「未发现采集悬赏」
 */
export function formatStatus(quests, phase, estById) {
  var list = Array.isArray(quests) ? quests : [];
  var byFamily = {};
  for (var i = 0; i < list.length; i++) {
    var q = list[i] || {};
    if ((q.condition | 0) !== COND_GATHER) continue;
    var family = familyOfCondition(q.conditionId);
    if (!family) continue;
    if (Object.prototype.hasOwnProperty.call(byFamily, family)) continue; // 同族重复行取首行
    var target = Number(q.conditionNum) || 0;
    var progress = Math.max(0, Number(q.progress) || 0);
    var id = q.id == null ? '' : String(q.id);
    if (estById && estById[id] != null) progress = Math.max(progress, Number(estById[id]) || 0);
    if (target > 0 && progress > target) progress = target; // 超发/估算封顶
    byFamily[family] = { progress: progress, target: target };
  }
  var parts = [];
  for (var f = 0; f < STATUS_ORDER.length; f++) {
    var fam = STATUS_ORDER[f];
    if (!Object.prototype.hasOwnProperty.call(byFamily, fam)) continue;
    var seg = FAMILY_SHORT[fam] + ': ' + fmtK(byFamily[fam].progress);
    if (byFamily[fam].target > 0) seg += '/' + fmtK(byFamily[fam].target);
    parts.push(seg);
  }
  if (!parts.length) return '未发现采集悬赏';
  return parts.join(' ') + (phase ? ' · ' + phase : '');
}

// ── 账本 ─────────────────────────────────────────────────────────────
/**
 * 账本落盘（fire-and-forget）：显式白名单——self/waitHomeSince/missCount 等内存跟踪字段不落盘
 * （恢复的账本必须重新入账，不能带着「已在等回家」的旧状态）；tail 挡板随账本一起持久化，
 * 重载后继续挡住「估算达标已撤、推送未到」窗口内的重复派兵。失败记 warn，内存账本仍是本轮真相。
 */
function persist() {
  var out = null;
  if (ledger) {
    out = {
      marchId: ledger.marchId,
      family: ledger.family,
      questId: ledger.questId,
      x: ledger.x,
      y: ledger.y,
      dispatchedAt: ledger.dispatchedAt,
      progressAtDispatch: ledger.progressAtDispatch,
    };
  }
  var tail = tailEst && Date.now() - tailEst.ts < TAIL_EST_TTL_MS ? tailEst : null;
  Promise.resolve(
    storage.data.set(STORE_KEY, { v: LEDGER_VER, list: out ? [out] : [], tail: tail }),
  ).catch(function (err) {
    log.warn('persist ledger failed. %s', err && err.message);
  });
}

/**
 * 从盘回填账本（run 时一次 / ready() 按需）：版本不符整份作废；读成功（含「盘上确实为空」）才置 loaded，
 * 失败保留下拍重试机会（防拿空账本覆盖盘上在飞行军）；在飞 promise 单飞去重。
 * @returns {Promise<void>}
 */
function loadStore() {
  if (ledgerLoaded) return Promise.resolve();
  if (ledgerLoading) return ledgerLoading;
  ledgerLoading = Promise.resolve(storage.data.get(STORE_KEY))
    .then(function (saved) {
      ledgerLoading = null;
      ledgerLoaded = true;
      if (!saved || typeof saved !== 'object' || saved.v !== LEDGER_VER) return;
      // tail 挡板恢复（已过 TTL 自然作废）：推送追平前的重复派兵防护跨重载继续生效
      var tail = saved.tail;
      if (
        tail &&
        tail.questId != null &&
        Number(tail.ts) > 0 &&
        Date.now() - Number(tail.ts) < TAIL_EST_TTL_MS
      ) {
        tailEst = {
          questId: String(tail.questId),
          family: Number(tail.family) || 0,
          value: Number(tail.value) || 0,
          ts: Number(tail.ts),
        };
        log.debug(
          'tail estimate restored. questId=%s value=%d',
          tailEst.questId,
          tailEst.value | 0,
        );
      }
      var arr = Array.isArray(saved.list) ? saved.list : [];
      if (!arr.length) return;
      var e = arr[0] || {};
      if (e.marchId == null || e.marchId === '') return;
      ledger = {
        marchId: String(e.marchId),
        family: e.family | 0,
        questId: e.questId == null ? '' : String(e.questId),
        x: Number(e.x) || 0,
        y: Number(e.y) || 0,
        dispatchedAt: Number(e.dispatchedAt) || 0,
        progressAtDispatch: e.progressAtDispatch == null ? null : Number(e.progressAtDispatch) || 0,
      };
      log.debug('ledger restored. marchId=%s family=%d', ledger.marchId, ledger.family);
    })
    .catch(function (err) {
      ledgerLoading = null; // 不置 ledgerLoaded：下拍重试，不把「读不到」伪装成「盘上为空」
      log.warn('load ledger failed, retry next pass. %s', err && err.message);
    });
  return ledgerLoading;
}

/**
 * 收尾自有行军：摘账本 → 落盘 → 通知机械田「名额已释放」（对方据此立即起一轮补建）。
 * @param {string} why 收尾缘由（进日志）
 */
function endHold(why) {
  if (!ledger) return;
  log.info(
    'ledger cleared (%s). marchId=%s family=%d',
    why,
    ledger.marchId || '?',
    ledger.family | 0,
  );
  ledger = null;
  heldGather = null;
  persist();
  mechBuild.kick('peer slot freed (' + why + ')');
}

// ── 撤回 / 派兵 ──────────────────────────────────────────────────────
/**
 * 撤回自有行军（904）：受理或「行军已不存在」→ 账本进入「等回家」态（受理**不直接摘账本**——
 * 行军还在回城路上占名额，必须等到家边沿/856 消失才释放，防下一队提前出发变成双队列在途）；
 * 已处于等回家态（waitHomeSince）→ 幂等返回 true，不重复 904；未发出 / 其它拒因 → 保留账本下拍重试。
 * @param {string} why 撤回缘由（进日志）
 * @returns {Promise<boolean>} 撤回是否已受理（true=无需再发 904，等回家）
 */
function recallSelf(why) {
  if (!ledger) return Promise.resolve(true);
  var e = ledger;
  // 已受理过撤回（含 856 见返程置的 waitHomeSince）：不再重复 904——此时行军已在回城路上，
  // 补发只会被服务器以 world_130517（行军不存在）拒绝，刷游戏端错误提示；等回家边沿/856 消失摘账本即可
  if (e.waitHomeSince) return Promise.resolve(true);
  log.info(
    'recall own bounty march (%s). marchId=%s family=%d x=%d y=%d',
    why,
    e.marchId || '?',
    e.family | 0,
    e.x,
    e.y,
  );
  return march.recall(e.marchId).then(function (ret) {
    if (!ret || ret.code === CODE_NOT_SENT) {
      log.debug('904 not sent (%s), retry next pass. marchId=%s', why, e.marchId);
      return false;
    }
    if (ret.ok) {
      if (!e.waitHomeSince) e.waitHomeSince = Date.now();
      log.info(
        '904 accepted (%s), waiting march home before next dispatch. marchId=%s',
        why,
        e.marchId,
      );
      return true;
    }
    if (isMarchGoneRet(ret)) {
      // 服务器查无此行军（world_130517）= 早已到家/被遣返：撤回目的天然达成，摘账本不盲重试
      endHold('march gone: ' + why);
      return true;
    }
    log.info(
      '904 rejected (%s). marchId=%s code=%s data=%s',
      why,
      e.marchId,
      ret.code,
      rejectText(ret) || '-',
    );
    return false;
  });
}

/**
 * 机械田是否要占用共享名额：busy（自有账本 / 派建意图）或 wantsSlot（本轮有未覆盖家族且过全部门槛）。
 * 软依赖容错：mech-build 缺该导出时按「不占用」处理（不阻断本引擎）。
 * @returns {boolean}
 */
function mechBusy() {
  try {
    return !!(mechBuild.busy() || mechBuild.wantsSlot());
  } catch (e) {
    return false;
  }
}

/**
 * 902 被拒裸串 → 语言键（被拒时 data 是 "语言键,参数" 裸串，受理才是整包 JSON），取首个逗号前。
 * @param {*} data net.Ret.data
 * @returns {string|null}
 */
function rejectKey(data) {
  if (typeof data !== 'string' || !data) return null;
  var comma = data.indexOf(',');
  return comma < 0 ? data : data.slice(0, comma);
}

/** @param {string} key 落点键 "x,y" @returns {boolean} 是否仍在拉黑期 */
function isBlocked(key) {
  var until = pointBlacklist[key];
  return !!(until && until > Date.now());
}

/**
 * 856 全部占用点集合（"x,y"）：普通田一队一格、机械田多队同格也一律预占，防自家两队抢同一格。
 * @param {object[]} list march.list() 结果
 * @returns {Set<string>}
 */
function occupiedSet(list) {
  var s = new Set();
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    if (!m || !m.isOccupying || !m.target) continue;
    if (m.target.x == null || m.target.y == null) continue;
    s.add((m.target.x | 0) + ',' + (m.target.y | 0));
  }
  return s;
}

/**
 * 派兵补采一条任务（单拍最多 1 发 902）：freeSlots 闸 → 意图置位 → 复检机械田 → 906 选地 → 再复检 → 902。
 * 意图先行 + 双检：mech-build 在发 1033 前同样双检 peer.busy()，两引擎互斥无竞态（机械田优先）。
 * @param {{family:number,progress:number,target:number,id:string}} need 待办任务条目
 * @param {object[]} list 本轮 856 结果（taken 来源）
 * @returns {Promise<number>} 下一次睡眠毫秒
 */
async function dispatchNeed(need, list) {
  var family = need.family | 0;
  if (march.freeSlots() <= 0) {
    log.debug('no free march slot, family=%d deferred.', family);
    return cfg.holdPollMs;
  }
  intent = true;
  try {
    // 复检 #1：意图置位后立刻看机械田——对方本轮要名额就让路，不做「先选地再让」的白发包
    if (mechBusy()) {
      log.debug('mech-build busy, defer bounty dispatch. family=%d', family);
      return cfg.holdPollMs;
    }
    var data = new Battle().plan().minimal().build();
    if (!data || !Array.isArray(data.armyListNew) || !data.armyListNew.length) {
      log.info('no available single army, bounty dispatch skipped.');
      return cfg.idleScanMs;
    }
    var pt = await normal.pick(family, occupiedSet(list), isBlocked);
    if (!aliveFn()) return 0;
    if (!pt) {
      log.debug('no normal field for family=%d, retry later.', family);
      return cfg.dispatchRetryMs;
    }
    // 复检 #2：选地是异步的（906 可能多拍），发 902 前再确认机械田没在同时抢名额
    if (mechBusy()) {
      log.debug('mech-build grabbed the slot during search, abort dispatch. family=%d', family);
      return cfg.holdPollMs;
    }
    var ret = await march.attack({
      marchType: KIND_FARM,
      target: { x: pt.x, y: pt.y },
      data: data,
    });
    if (!aliveFn()) return 0;
    if (ret && ret.ok) {
      var d = parseData(ret.data) || {};
      var mi = d.marchInfo || {};
      var mid =
        mi.marchId != null ? String(mi.marchId) : d.marchId != null ? String(d.marchId) : '';
      ledger = {
        marchId: mid,
        family: family,
        questId: need.id == null ? '' : String(need.id),
        x: pt.x,
        y: pt.y,
        dispatchedAt: Date.now(),
        // 派兵时的任务投影快照：重载恢复后投影仍等于它 ⇒ 其间没来新推送，在途增量必不在投影里
        // （estimateBase 安全基线判据）；0 是合法快照（派兵时任务进度为 0）
        progressAtDispatch: Math.max(0, Number(need.progress) || 0),
        // 本会话自派兵标记（不持久化：persist 白名单不带、loadStore 重建也不带）：允许估算用 dispatchedAt
        // 当安全基线——采集从到位后才开始，gst 必晚于派兵，增量必不在任务投影里。
        self: true,
      };
      persist();
      rejectStreak = 0;
      log.info(
        'bounty march ok. family=%d(%s) %d/%d lvl=%d x=%d y=%d marchId=%s',
        family,
        FAMILY_LABEL[family] || '?',
        need.progress | 0,
        need.target | 0,
        pt.level | 0,
        pt.x,
        pt.y,
        mid || '?',
      );
      bus.emit(EVT.UI_REFRESH, { rebuild: 'autoFarm' });
      return cfg.holdPollMs;
    }
    if (ret && ret.code === CODE_NOT_SENT) {
      log.debug('902 not sent (in flight/failed to emit), family=%d retry next pass.', family);
      return cfg.dispatchRetryMs;
    }
    var key = rejectKey(ret && ret.data);
    if (key === ERR_RATE_LIMIT) {
      rejectStreak++;
      var backoff = Math.min(
        cfg.maxBackoffMs,
        cfg.rateLimitBaseMs * Math.pow(2, Math.min(rejectStreak, 6)),
      );
      log.info(
        'bounty march rate-limited, back off %ds. family=%d streak=%d',
        Math.round(backoff / 1000),
        family,
        rejectStreak,
      );
      return backoff;
    }
    // 坐标类拒绝（点被抢/已失效）：会话级拉黑该坐标（TTL），下拍重搜换点
    pointBlacklist[pt.x + ',' + pt.y] = Date.now() + cfg.pointBlacklistMs;
    rejectStreak = 0;
    log.info(
      'bounty march rejected. family=%d x=%d y=%d code=%s why=%s, point blocked %ds',
      family,
      pt.x,
      pt.y,
      ret && ret.code,
      key || '-',
      Math.round(cfg.pointBlacklistMs / 1000),
    );
    return cfg.dispatchRetryMs;
  } finally {
    intent = false;
  }
}

// ── 周期主体 ─────────────────────────────────────────────────────────
/**
 * 单轮周期主体：启用/时段闸 → 读任务投影 → 856 对账 → 达标/让位撤回 → 缺口派兵。
 * 早退路径一律返回明确睡眠；推送（10720/10704/回城）与机械田 kick 会提前唤醒。
 * @returns {Promise<number>} 下一次睡眠毫秒（<=0 立即再跑）
 */
async function cyclePass() {
  // 1) 启用/时段闸：停用或时段外 → 撤回自有行军（名额让出），睡向下个时段起点
  var allowed = BCFG.enabled;
  var inWin = !gate.active() || gate.isIn();
  if (!allowed || !inWin) {
    await recallSelf(!allowed ? 'disabled' : 'out of window');
    if (!aliveFn()) return 0;
    if (ledger) return cfg.holdPollMs; // 撤回未收（被拒/在途）或已受理等返程：短轮询对账
    if (!allowed) return cfg.idleScanMs;
    var msTo = gate.msToStart();
    if (msTo > 0) return Math.max(cfg.windowSleepMinMs, Math.min(msTo, cfg.windowSleepMaxMs));
    return cfg.idleScanMs;
  }

  // 2) 任务投影（推送 + 在途估算合并）：投影未就绪短兜底；今日无采集悬赏/全部已领取 → 睡到次日 0 点
  var quests = gameData.dailyQuests();
  if (!quests.length) {
    // 未登录/未下发：绝不能当「今日无任务」睡到换日，短轮询等投影落盘；
    // 有账本时同样短拍对账（刷新页后账本恢复跟踪不被 10 分钟黑洞卡住）
    await recallSelf('daily quests not ready');
    if (!aliveFn()) return 0;
    return cfg.holdPollMs;
  }
  var needs = needsWithEstimate(quests).needs;
  if (!needs.length) {
    await recallSelf('no gather bounty');
    if (!aliveFn()) return 0;
    return ledger ? cfg.holdPollMs : sleepToNextDayMs();
  }

  // 3) 856 权威对账（probe 区分「读不到」与「确认空」）：连续 3 拍成功读到且不见 → 摘账本；
  //    返程（RETURNING）= 已在回家：不补发 904，只等到家（10019 边沿 / 856 消失）——串行派兵的关键阀
  await loadStore();
  if (!aliveFn()) return 0;
  var probe = await march.list({ probe: true });
  if (!aliveFn()) return 0;
  var list = probe.list || [];
  if (ledger) {
    var live = null;
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === ledger.marchId) {
        live = list[i];
        break;
      }
    }
    if (!live) {
      // 856 读不到（失败/超时）不能当「行军已消失」：只有连续 3 拍成功读到且不含才摘账本
      if (probe.ok) {
        ledger.missCount = (ledger.missCount | 0) + 1;
        if (ledger.missCount >= 3) {
          endHold('march gone (856 x3)');
          return cfg.dispatchRetryMs;
        }
      }
      return cfg.dispatchRetryMs;
    }
    ledger.missCount = 0;
    if (live.state === march.State.RETURNING) {
      // 已在回家：904 无需再发；等落到家（或超时兜底）才释放账本→下一队才能出发
      if (!ledger.waitHomeSince) {
        ledger.waitHomeSince = Date.now();
        log.info(
          'march returning home, wait before next dispatch. marchId=%s family=%d',
          ledger.marchId,
          ledger.family | 0,
        );
      }
      if (Date.now() - ledger.waitHomeSince > RETURN_HOME_TIMEOUT_MS) {
        endHold('return home timeout');
        return cfg.dispatchRetryMs;
      }
      return cfg.dispatchRetryMs;
    }
    if (live.state === march.State.ARRIVED_HOME) {
      endHold('march home (856)');
      return cfg.dispatchRetryMs;
    }
    // 采集三参数缓存（GATHERING 边沿没收到时的权威兜底）：面板/估算按 (now−gst)×speed 推算在途量
    heldGather = {
      gst: live.gatherStartTime | 0,
      spd: live.gatherSpeed || 0,
      cap: live.gatherCap || 0,
    };
    // 已受理撤回但 856 仍显示在途（撤回延迟/异常）→ 超时强摘兜底，防账本被异常行军永久占死
    if (ledger.waitHomeSince && Date.now() - ledger.waitHomeSince > RETURN_HOME_TIMEOUT_MS) {
      endHold('return home timeout (still marching)');
      return cfg.dispatchRetryMs;
    }
  }

  if (ledger) {
    // 4) 达标立即撤回：对应任务已 done（或该任务已消失/换表）→ 904，不等自然采完。
    //    done 已含在途估算：推送延迟时也按真实进度撤；估算达标但推送未达 → tailEst 挡住窗口内重派
    var heldNeed = null;
    for (var h = 0; h < needs.length; h++) {
      if (needs[h].family === ledger.family) {
        heldNeed = needs[h];
        break;
      }
    }
    if (!heldNeed || heldNeed.done) {
      if (
        heldNeed &&
        heldNeed.target > 0 &&
        heldNeed.est >= heldNeed.target &&
        heldNeed.progress < heldNeed.target
      ) {
        tailEst = {
          questId: heldNeed.id,
          family: heldNeed.family,
          value: heldNeed.est,
          ts: Date.now(),
        };
        log.info(
          'target reached by on-the-fly estimate (push pending). family=%d est=%d/%d',
          heldNeed.family,
          Math.round(heldNeed.est),
          heldNeed.target,
        );
        persist(); // 挡板随账本落盘：重载后继续挡「已撤、推送未到」窗口内的重复派兵
      }
      // 已受理过撤回（含 856 见返程）→ 不重复 904，只等回家；返程在家前账本不清 → 下一队不会提前出发
      if (!ledger.waitHomeSince) {
        await recallSelf('target reached');
        if (!aliveFn()) return 0;
      }
      return ledger ? cfg.dispatchRetryMs : cfg.marchGapMs;
    }
    // 5) 共享名额让路：机械田优先——对方有需求（自有建造在飞或本轮要派建）→ 904 让位
    if (mechBusy()) {
      if (!ledger.waitHomeSince) {
        await recallSelf('yield to mech-build');
        if (!aliveFn()) return 0;
      }
      return ledger ? cfg.dispatchRetryMs : cfg.marchGapMs;
    }
    // 持行军续采：按「剩余缺口 / 到位后实测速率」定时唤醒做达标检查——时间到仍在途就重算再等，
    // 估算达标立即 904（速率一律用下发值，不写死）；上限 holdPollMs 兜住机械田让位响应与漏推。
    var wake = holdWakeMs(heldNeed, heldGather, cfg.holdPollMs);
    log.debug(
      'hold wake in %ds. family=%d remaining=%d spd=%s',
      Math.round(wake / 1000),
      heldNeed.family,
      Math.round(Math.max(0, heldNeed.target - heldNeed.est)),
      heldGather && heldGather.spd ? heldGather.spd : '?',
    );
    return wake;
  }

  // 6) 派兵：取缺口最大的家族；全部完成 → 不再派兵，睡到服务器次日 0 点换日重查
  var fam = nextFamily(needs);
  if (!fam) {
    log.info('all gather bounties done, sleep to next day.');
    return sleepToNextDayMs();
  }
  if (mechBusy()) {
    log.debug('mech-build wants the shared slot, defer bounty dispatch.');
    return cfg.holdPollMs;
  }
  var need = pickNextNeed(needs);
  return await dispatchNeed(need, list);
}

/** @type {{kick: function(), pending: boolean, wakeAt: number, inFlight: boolean}} 悬赏下田调和循环 */
const cycle = createCycle({
  log: log,
  alive: aliveFn,
  run: cycleRun,
  fallback: cfg.idleScanMs,
});

/**
 * 今日无采集悬赏/全部完成 → 睡到服务器次日 0 点换日重查。
 * 日界用 gameData.nextDailyResetTs()（服务器 UTC+8 0 点，非本机时区）；+60s 余量等换日全量推送落盘；
 * 单拍封顶 windowSleepMaxMs 分段：即使换日推送（10704）丢失，最多 6h 后也会自己醒来重查。
 * @returns {number} 睡眠毫秒
 */
function sleepToNextDayMs() {
  var nowSec = 0;
  var resetSec = 0;
  try {
    nowSec = gameData.serverTime() || 0;
    resetSec = nowSec ? gameData.nextDailyResetTs(nowSec) || 0 : 0;
  } catch (e) {
    // 游戏时钟不可用：保持 resetSec=0，走本地日界回落
  }
  var ms;
  if (resetSec > nowSec) {
    ms = (resetSec - nowSec) * 1000 + 1000 * 60;
  } else {
    // 服务器时钟不可用：回落本地日界（仅作异常场景兜底）
    ms = msToNextDay(Date.now()) + 1000 * 60;
  }
  return Math.max(cfg.windowSleepMinMs, Math.min(ms, cfg.windowSleepMaxMs));
}

/**
 * 统一 kick 出口（带「剪掉了多久排程」的诊断日志，与 mech-build / 宿主同口径）。
 * @param {string} why 触发缘由（进日志）
 */
function kick(why) {
  var wakeIn = cycle.wakeAt ? Math.round((cycle.wakeAt - Date.now()) / 1000) : 0;
  log.debug(
    'kick: %s (%s).',
    why,
    cycle.inFlight
      ? 'in flight → pending'
      : wakeIn
        ? 'cutting sleep ' + wakeIn + 's'
        : 'no sleep armed',
  );
  cycle.kick();
}

/** @returns {Promise<number>} 循环入口（在飞期间的触发靠返回 0 补扫，契约见 core/cycle.js） */
function cycleRun() {
  return cyclePass().then(function (delay) {
    return cycle.pending ? 0 : delay;
  });
}

/**
 * 10720 / 10704 每日任务推送：游戏侧已把 UserData.DailyQuests 更新完毕（net 分发保证原游戏处理器先跑），
 * 不解析载荷；记录推送基线时刻（估算「推送后本队在途增量」用），推送追平 tailEst 时清挡板，再唤醒重评。
 * @param {object} _ev net 推送事件
 */
function onDailyPush(_ev) {
  if (!aliveFn()) return;
  lastDailyPushAt = Date.now();
  if (tailEst) {
    var quests = gameData.dailyQuests();
    for (var i = 0; i < quests.length; i++) {
      if (String(quests[i].id) === tailEst.questId) {
        // 推送进度已追平估算值：权威值接管，挡板功成身退（同步落盘，重载后不再被旧 tail 挡住）
        if ((Number(quests[i].progress) || 0) >= tailEst.value) {
          tailEst = null;
          persist();
        }
        break;
      }
    }
  }
  kick('daily quest push');
}

/**
 * 10019 采集开始边沿（state→GATHERING）：把采集三参数缓存进 heldGather（到达帧实证带 gst/gatherspeed/last_storage），
 * 面板/估算随即能按 (now−gst)×speed 推算在途进度，不用等下一拍 856。增量帧不带起点时不用 0 覆盖旧缓存。
 * @param {object} m 归一化 March
 */
function onOwnGather(m) {
  if (!aliveFn() || !ledger || !m || String(m.id) !== ledger.marchId) return;
  if (!(m.gatherStartTime > 0)) return;
  heldGather = { gst: m.gatherStartTime | 0, spd: m.gatherSpeed || 0, cap: m.gatherCap || 0 };
  bus.emit(EVT.UI_REFRESH, { rebuild: 'autoFarm' });
}

/**
 * 10019 到家边沿：自有 marchId 命中 → 摘账本（名额已释放）并唤醒机械田；
 * 进度推送常与到家同拍到达，给 2s 沉降窗再重评本引擎（避免拿陈旧进度立刻续派）。
 * @param {object} m 归一化 March
 */
function onOwnHome(m) {
  if (!aliveFn()) return;
  if (!ledger || !m || String(m.id) !== ledger.marchId) return;
  endHold('march home');
  var c = ctxRef;
  if (c && typeof c.setTimeout === 'function') {
    c.setTimeout(function () {
      if (aliveFn()) kick('bounty home settle');
    }, 2000);
  } else {
    kick('bounty home settle');
  }
}

/**
 * 安装（宿主 autoFarm 在 install 中调用）：注入网络底座、运行态探针 alive、下田时段闸 gate。
 * 缺 net 即失败（不激活）；alive/gate 缺失时回退默认（恒不在场 / 全天在窗）。
 * @param {{net:object, alive:function():boolean, signal?:function():(AbortSignal|null), gate?:{active:Function,isIn:Function,msToStart:Function}}} o
 * @returns {boolean}
 */
function install(o) {
  if (installed) return true;
  if (!o || !o.net) {
    log.warn('install failed. missing=net');
    return false;
  }
  if (typeof o.alive === 'function') gateAlive = o.alive;
  if (o.gate) {
    if (typeof o.gate.active === 'function') gate.active = o.gate.active;
    if (typeof o.gate.isIn === 'function') gate.isIn = o.gate.isIn;
    if (typeof o.gate.msToStart === 'function') gate.msToStart = o.gate.msToStart;
  }
  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 配置灌入（宿主 autoFarm 在 configure 中转发）：取 toModuleCfg 产物里的 bountyFarmEnabled；
 * 运行中即时唤醒让新配置生效（停用路径由 cyclePass 首闸撤回自有行军）。
 * @param {object} partial 宿主转发的已归一配置
 * @returns {object} BCFG
 */
function configure(partial) {
  if (!partial) return BCFG;
  BCFG = { enabled: !!partial.bountyFarmEnabled };
  if (installed && aliveFn()) kick('configure (host panel push)');
  return BCFG;
}

/**
 * 运行（宿主 autoFarm 在 run 中调用）：复位全部内存态 → 挂 10720/10704 推送与 10019 到家边沿 →
 * 读回账本后点火。ctx.on.push 的退订由 reactor 在宿主 pause 时统一摘除；行军订阅本引擎自持（pause 摘）。
 * @param {object} ctx 宿主 autoFarm 的 reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  ledger = null;
  ledgerLoaded = false;
  ledgerLoading = null;
  intent = false;
  pointBlacklist = {};
  rejectStreak = 0;
  heldGather = null;
  tailEst = null;
  lastDailyPushAt = 0;
  ctx.on.push(CMD_PUSH_DAILY_UPDATE, onDailyPush);
  ctx.on.push(CMD_PUSH_DAILY_ALL, onDailyPush);
  if (offHome) {
    offHome();
    offHome = null;
  }
  if (offGather) {
    offGather();
    offGather = null;
  }
  offHome = march.onStateChange(onOwnHome, { to: march.State.ARRIVED_HOME });
  offGather = march.onStateChange(onOwnGather, { to: march.State.GATHERING });
  log.info('started (enabled=%s).', BCFG.enabled ? 'on' : 'off');
  loadStore().then(function () {
    if (!aliveFn()) return;
    kick('run (ledger restored)');
  });
}

/**
 * 暂停钩子：cycle 靠 alive 自然停摆；退订本引擎自挂的全局行军订阅（reactor 摘不到它）。
 * 与 mech-build 同口径不主动撤回：行军照常采集，到家后账本自愈。
 * @param {object} _ctx reactor 上下文
 */
function pause(_ctx) {
  if (offHome) {
    offHome();
    offHome = null;
  }
  if (offGather) {
    offGather();
    offGather = null;
  }
}

/**
 * 是否占着共享出征名额（意图或账本非空，账本含返程等回家期——行军在路上仍占队列）：
 * 供 mech-build 的 peer.busy() 双检与宿主诊断使用。
 * @returns {boolean}
 */
function busy() {
  return !!(intent || ledger);
}

/**
 * 是否持有这条行军（宿主 reconcileLedger / recallAllFarms 过滤用：无英雄单兵不得被主规则认领或双重撤回）。
 * @param {string|number} marchId 行军 id
 * @returns {boolean}
 */
function owns(marchId) {
  return !!ledger && marchId != null && String(marchId) === ledger.marchId;
}

/**
 * 任务投影 + 在途估算合并：每条 need 补 est（推送 + 本队自基线后的增量，含撤田后的 tailEst）并据此修正 done；
 * estById 供面板 formatStatus 使用。ledger 为空/无 tailEst 时与 questNeeds 原值一致。
 * @param {Array<object>} [quests] game-data.dailyQuests() 投影（缺省现场读）
 * @returns {{needs: Array<object>, estById: Object<string,number>}}
 */
function needsWithEstimate(quests) {
  var needs = questNeeds(quests == null ? gameData.dailyQuests() : quests);
  var now = Date.now();
  var estById = {};
  for (var i = 0; i < needs.length; i++) {
    var n = needs[i];
    var est = n.progress;
    if (ledger && ledger.family === n.family) {
      // 基线选点见 estimateBase：本会话自派兵用 dispatchedAt（安全下界）；重载恢复用派兵快照
      // progressAtDispatch 判投影是否被新推送刷新过（未刷新才叠加，防高估）。
      var base = estimateBase(lastDailyPushAt, ledger, n.progress);
      est = estimateProgress(n.progress, heldGather, base, now);
    }
    if (tailEst && tailEst.questId === n.id && now - tailEst.ts < TAIL_EST_TTL_MS) {
      est = Math.max(est, tailEst.value);
    }
    if (n.target > 0 && est > n.target) est = n.target; // 展示/判据统一封顶
    n.est = est;
    if (n.target > 0 && est >= n.target) n.done = true; // 估算达标视为完成：不派兵、持行军即撤
    estById[n.id] = est;
  }
  return { needs: needs, estById: estById };
}

/**
 * 面板状态文案（同步读任务投影 + 内存缓存，零发包）：固定两族一行「粮: XK/10K 油: YK/10K」，含已完成/已领取行；
 * 数值 = 推送进度叠加在途采集推算（与游戏田详情「采集量 X/Y」同源），阶段词按运行态取：
 * 未启用 > 时段外 > 采集中 > 派出中 > 待采集/已完成。
 * @returns {string}
 */
function statusText() {
  var quests = gameData.dailyQuests();
  var ested = needsWithEstimate(quests);
  var phase = '';
  if (!BCFG.enabled) phase = '未启用';
  else if (gate.active() && !gate.isIn()) phase = '时段外';
  else if (ledger) phase = ledger.waitHomeSince ? '返程中' : '采集中';
  else if (intent) phase = '派出中';
  if (!phase) {
    // 没持行军/意图时区分「还有缺口在等」与「两族都已完成/已领取」
    var pending = false;
    for (var i = 0; i < ested.needs.length; i++) {
      if (!ested.needs[i].done) {
        pending = true;
        break;
      }
    }
    phase = pending ? '待采集' : '已完成';
  }
  return formatStatus(quests, phase, ested.estById);
}

/** 供宿主 autoFarm 转发的子引擎生命周期接口（共用 autoFarm 的 reactor ctx 与 alive 门控，自带一个 cycle） */
export const bountyFarm = {
  install,
  configure,
  run,
  pause,
  kick,
  busy,
  owns,
  ready: loadStore,
  statusText,
};
