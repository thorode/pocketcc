/**
 * 假面舞会 / 万圣节派对基地宝箱自动领取（MASK_DANCE / cityReward，活动设置-基础设置；无面板选项，参数全内置）
 *
 * 玩法：盟友在假面迷城活动里用掉「假面舞会 / 假面-藏宝图 / 假面-机甲 / 假面-复合资源」类道具后，
 *   其基地头顶出现一座限时宝箱（约 30 分钟），本联盟每人对每个舞会实例可点一次领奖，
 *   每日上限由配置表 `mask_mystery_party.daily_limit` **按宝箱道具逐条**决定（用户口径：藏宝图/机甲/复合资源各 20 次/天）。
 *   「假面舞会」与「万圣节派对」是同一套机制、同一张表、同一个 2503，只差道具行的
 *   `item_id / share_msg_key / msg_type / daily_limit`（客户端源码 UserItemCityRewardBtn/Panel 实证），
 *   所以本 feat 一律以配置表为准、不按道具号写死。完整协议分析与运行时缺口见 extension/docs/feat-假面舞会.md。
 *
 * 协议（报文实证；源码实证 UserItemCityReward*）：
 *   2503 DANCE_GET_REWARD  sendPBV2 {targetUidStr:"<开启者 pid 字符串>"}
 *     → {header:{s:0}, data:{rewardResult:{items:[{itemId:260604017,itemCount:1}]}}}
 *     实录到账物随载体道具分条：260617002 藏宝图→260604017、260617003 机甲→260604018、260617004 复合资源→260604019；
 *     基地在别的服时 2503 同样受理（实录 7 笔跨服领取均返回 rewardResult.items，无一条被拒）。
 *   push 10053 {danceRec:{"260617002":5,"260617003":1,"260617004":1}, myReceiveDance:["4944437316498538499",…]}（每次领取后即时下发）
 *     · danceRec    = 按宝箱道具 id 计的今日已领次数（**逐道具**限额的权威分子）
 *     · myReceiveDance = 今日已领过的舞会实例 id 字符串数组（幂等判据，同实例只领一次）
 *     · UserData 落地字段名已由源码坐实：itemCityRewardReceivedNum / itemCityRewardReceivedInstIds
 *   push 10018 / resp 901 玩家城 `p.cityReward = {itemId, instanceId(字符串), num, players[], endTimeMilli}`
 *     （实录报文）；`players[]` 只是展示名单**不含 uid**，不可作「我领没领」的判据；
 *     `num` **不是本场已领次数**（实录：同一实例 63s 内 482→740，远超任何 reward_num 量级），
 *     故不可拿 `reward_num - num` 当领取闸门，名额是否用完只由服务器裁决。
 *   聊天卡两种形态，都只保证给坐标，**给不给 pid 看发卡路径**：
 *     A. 坐标分享卡  llm={t:0, st:4, p:{x,y,z}, pid:"863595288866"}
 *     B. 活动分享卡  llm={t:48, icon, s:<share_msg_key>, p:{x,y}, extra:{btnKey:102385, aid,
 *        expireTime, contentParams:[开启者名], jumpServerId}, actt:<msg_type>}
 *        —— sendChatLinkActCommon2 源码实证**不写 pid**；「万圣节派对」分享只走这条，
 *        开启者 pid 必须由 901 按坐标反查 `p.pid`（竞对B 同思路：卡片只当坐标用）。
 *        发这条卡的客户端入口有两个，两条都不带 pid（源码实证，故 t=48 卡必做坐标反查）：
 *          · UserItemCityRewardPanel.shareCtrl——未领玩家在面板上点「分享」，
 *            p = 分享者自己的 UserData.WorldCoord，expireTime = ServerTime + cruis_times，
 *            jumpServerId = UserData.OriginServerId，频道 args[0]="1"；
 *          · UserItemCityRewardBtn.awardClick 的「已领再分享」分支——p = 舞会所在瓦片
 *            tileX/tileY，expireTime = endTimeMilli/1000，jumpServerId = extData.w，频道 args[0]="2"。
 *     实录只含 A 型（本份报文里没有 t=48 卡，用户截图那条派对分享卡在报文之后才发生），
 *     B 型的字段形状以源码为准。
 *
 * 设计要点：
 *   1) **纯发包不派行军**——客户端领奖按钮就是直发 2503（UserItemCityRewardBtn.awardClick 源码实证），
 *      实录里 117 条 marchType:321 的行军是别人「前往舞会」的图面行军，与本端领奖无关；
 *   2) **事件驱动为主、周期只做排空**——舞会只在开启者基地 + 30 分钟窗口内存在，靠 push 10018 与聊天卡
 *      两个被动通道发现（不逐拍发包查询），cycle 只负责把队列排空与日切复位，静默期零发包；
 *   3) **不做本地射程闸门**——服务端是否校验距离未实证（缺口 §4-1），本 feat 无面板项，索性交服务器裁决：
 *      真超距会被拒，收到业务拒即当日拉黑该舞会实例（一个实例最多撞一次墙），不会逐拍重发刷日志；
 *   4) **镜像记账**——直发 2503 不回写游戏本地态，故 todayByItem/claimedInstIds 走内存 + 存储镜像，
 *      push 10053 到达时以服务器权威值覆盖（对齐 daily-supply 的 mirror 范式）；
 *   5) **频道不做硬白名单**——实录里这张分享卡是发在世界频道（c=0）的（报文实证），
 *      而非玩法口径所说的联盟频道，故接全部频道的坐标卡；噪声卡由闸门链里的两道对称闸拦住：
 *      「901 实查该点基地带 cityReward」+「itemId 在 `mask_mystery_party` 有行」（代价仅一次 901 查询，不发包领取）；
 *   6) **跨服卡照查、转发卡不依赖 pid**——玩家会把**别人的**基地坐标卡转发出来，卡面 pid 不肯定向于城主人，
 *      所以 pid 未命中时回落按坐标认城（实录：卡面 S:4301 X:456 Y:420 与目标城点位逐等，而城 pid=15346158112973）；
 *      卡面服号（`extra.jumpServerId` / `p.z`）当 901 的 k 前须过段闸：只有 4 位 ServerId 段可寻址
 *      （实录：本服 4402 / 跨服 4301、4158 成功；5 位世界号段 30412/30419/30424 一律 code=3 world_130512，
 *      直接发只会让游戏 UI 弹 param error），段外的卡不发 901 直接跳过；
 *   7) **重复卡探针短路**——拉黑键是 instanceId、只有查完 901 才拿得到（实录：一天 62 次探针只覆盖 27 个唯一目标），
 *      故另记一份「目标服:坐标 → 上轮查到的实例与窗口末点」：那场仍 live 且已定局（已领/已拉黑）就不再白送 901；
 *      卡面 `extra.expireTime` 与记档末点不等即当作新一场放行重查，判据取不到也一律放行（宁可多查一次也不漏领）。
 *
 * 内置参数（无面板选项，均自适应）：逐道具上限读 `mask_mystery_party.daily_limit`（读不到兜底 20）；
 *   宝箱道具 id 用假面迷城已知族兜底 + 运行期**经 `mask_mystery_party` 表核验后**学习（来年换皮号无需改码）。
 *
 * 合规：只读游戏数据（经 game-api ACL）+ 发 2503/901，不调任何 Update/Delete、不 OpenUI。
 *   生命周期由 reactor 托管；pause 只清待排空队列（不保留陈旧坐标快照）。
 */
import { CODE_NOT_SENT, todayStr, safeParse, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { gameData, l10n, bits, worldMap } from '../../../core/game-api.js';
import { getUid } from '../../../core/player.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { map } from '../../../core/map.js';
import { storage } from '../../../core/storage.js';
import { dailyText } from '../../../core/daily-stats.js';

import { CMD_DANCE_GET_REWARD, PUSH_USER_DATA_COMMON, PUSH_TILEINFO } from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=MASK-DANCE） */
const log = createLog('MASK-DANCE');

/** @type {number} 玩家城 pointType（901/10018 同口径） */
const POINT_TYPE_CITY = 1;

/** @type {number} ChatShareLinkType.POSITION：坐标分享卡（舞会开启者分享基地即此型） */
const LINK_T_POSITION = 0;

/** @type {number} ChatShareLinkType.ACTIVITY_COMMON2：活动通用卡（已领玩家再分享走这型，btnKey=102385） */
const LINK_T_ACTIVITY_COMMON2 = 48;

/** @type {number} ChatShareLinkSubType 基地（t=0 卡的位置子类） */
const LINK_ST_BASE = 4;

/**
 * 已知宝箱载体道具 id（假面迷城族，字典 item_name_26061700x 实证）。
 * 内置常量只作「配置表未就绪时」的兜底；新号（如万圣节派对的道具号）一律靠 `mask_mystery_party`
 * 表核验后运行期学习，故本表不必逐年维护。
 * @type {string}
 */
const DEFAULT_BOX_ITEMS = '260617001,260617002,260617003,260617004,260617005';

/** @type {number} 配置表 `mask_mystery_party.daily_limit` 读不到时的逐道具每日上限兜底（用户口径：藏宝图/机甲/复合资源各 20 次/天） */
const DAILY_LIMIT_FALLBACK = 20;

/**
 * 901 单窗探针的 viewLevel。取 0（全量点）而非 fetchWindow 默认的 1：
 * viewLevel≥1 服务器按层级聚合精简，可能把目标城聚掉（实证：游戏自己视口的 901 请求体即 viewLevel:0）。
 * @type {number}
 */
const PROBE_VIEW_LEVEL = 0;

/**
 * 901 单窗探针的窗尺寸：对齐游戏自己跳图时的 20×30（实录 901 请求体为 19×33，竞对B 用 20×30）。
 * 默认 20×20 纵向偏窄，卡片坐标与点位有一格偏差就会把目标城掉在窗外。
 * @type {{width:number,height:number}}
 */
const PROBE_WINDOW = { width: 20, height: 30 };

/**
 * 卡面服号可作 901 请求体 k 的上界（4 位 ServerId 段）。实录 20261205：jumpServerId=30412/30419/30424
 * 属 5 位世界号段，直接当 k 服务器一律回 code=3（world_130512 param is error）；同会话 4 位段
 * k=4402（本服）/4158（跨服）全部成功。段外的卡不发 901——发了只会让游戏 UI 弹 param error。
 * 若未来出现可寻址的 5 位服号需重估此界。
 * @type {number}
 */
const CARD_SID_MAX_ADDRESSABLE = 9999;

/** @type {number} 队列排空/数据未就绪时的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 5;

/** @type {number} 有候选时的排空间隔（毫秒）：候选由推送喂，这里只兜住「在飞期间的积压」 */
const DRAIN_TICK_MS = 1000 * 20;

/** @type {number} 日切唤醒缓冲（毫秒），对齐每日补给/矿洞的日界留白口径 */
const DAY_ROLL_BUFFER_MS = 1000 * 60 * 5;

/** @type {number} 候选队列上界（超出丢最旧，防长时间挂机无界增长） */
const QUEUE_MAX = 60;

/** @type {number} 当日拉黑实例 id 上界（FIFO 淘汰） */
const BLACKLIST_MAX = 300;

/**
 * 探针结果缓存上界（LRU 淘汰），键为「目标服:坐标」。
 * 实录口径（20261126）：一天 125 次真实 901 只覆盖 80 个唯一坐标，其中 68 个被查过两次以上；
 * 没宝箱的坐标从不重复出现（negative 重复=0），故只缓存「查到宝箱」的正向结果即可吃掉全部浪费。
 * @type {number}
 */
const PROBE_CACHE_MAX = 100;

/**
 * 探针结果缓存有效期（秒）。
 * 间隔分布实证（20261126）：相邻重复 901 的 p50≈146s、主峰落在 120-300s（占 35%），
 * TTL=5min 覆盖 52%（vs 2min 仅 4%），且宝箱窗口约 30min，5min 内同点位不会换场。
 * @type {number}
 */
const PROBE_CACHE_TTL = 300;

/** @type {number} 同一候选的重试上界（只重试只读 901，不重发写请求），防网络抖动导致一次性聊天卡候选永久漏领 */
const CLAIM_RETRY_MAX = 3;

/** @type {string} 今日领取镜像的持久数据键（storage.data blob 内逻辑名，跨日失效） */
const MIRROR_NAME = 'maskDance.mirror';

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {Array<{key:string,pid:string,x:number,y:number,sid:number,exp:number,src:string,attempts:number}>} 待领候选队列（按 key 去重：有 pid 用 pid，无 pid 用坐标） */
var queue = [];

/** @type {Set<string>} 队列内已存在的候选键（去重闸门） */
var queuedKeys = new Set();

/** @type {Set<string>} 当日拉黑的舞会实例 id（已领/过期/名额满） */
var blacklisted = new Set();

/** @type {Map<string,{inst:string,endSec:number,pid:string,itemId:string,at:number}>} 「坐标:目标服」→ 上一轮 901 查到的正向结论（实例 id、窗口末点、城 pid、载体道具）与记录时刻（服务器秒） */
var probeCache = new Map();

/** @type {Object<string,string>} 逐道具限额来源（table/fallback）的一次性记日志标记，防每次判定都刷一行 */
var limitSourceSeen = {};

/** @type {Object<string,boolean>} 已知宝箱道具 id 集（内置假面迷城族 + 运行期学习值） */
var boxItemIds = {};
DEFAULT_BOX_ITEMS.split(/[,，\s]+/).forEach(function (t) {
  if (/^\d+$/.test(String(t).trim())) boxItemIds[String(t).trim()] = true;
});

/** @type {Object<string,number>} 逐道具的今日已领次数镜像（限额是逐道具口径，全局求和会提前封顶） */
var todayByItem = {};

/** @type {string} 镜像所属本地日期（yyyy-mm-dd），跨日即复位 */
var mirrorDay = '';

/** @type {string[]} 镜像的已领实例 id（与 todayByItem 同日生效） */
var mirrorInstIds = [];

/** @type {boolean} 今日镜像是否已读回（未读回前禁止落盘，防半截态覆盖存档） */
var mirrorLoaded = false;

/**
 * 功能是否仍在运行（在飞流程 await 回来后的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

// safeParse 已收口至 core/util.js（见顶部 import）

/**
 * 当前生效的宝箱道具 id 集（内置假面迷城族 + 运行期经表核验后学习的值）
 * @returns {Set<string>}
 */
function boxItemSet() {
  return new Set(Object.keys(boxItemIds));
}

/**
 * 取「派对/舞会」道具配置行（`mask_mystery_party`）。
 * 必须按 `item_id` 列查而非按主键：客户端三处读表（UserItemCityRewardBtn/Panel、ItemData.GetDes）
 * 走的都是 `getTableByKeyFromBuffer(mask_mystery_party, "item_id", …)`，主键另有其列时
 * `tableRow`（=getTableDataById）恒返回 null，未知道具会被白名单闸误拦、限额误兜底。
 * @param {*} itemId 宝箱载体道具 id
 * @returns {object|null} 行不存在/表未就绪返回 null
 */
function partyRow(itemId) {
  if (itemId == null || itemId === '') return null;
  return l10n.tableRowByKey('maskMysteryParty', 'item_id', itemId) || null;
}

/**
 * 登记一个宝箱道具 id（只由可信来源调用：权威 danceRec 的键、或经 mask_mystery_party 表核验的 itemId）
 * @param {*} itemId 道具 id
 * @returns {boolean} 是否为本次新登记（假 = 早已在册或非数字 id）
 */
function learnBoxItem(itemId) {
  var k = itemId == null ? '' : String(itemId);
  if (!/^\d+$/.test(k) || boxItemIds[k]) return false;
  boxItemIds[k] = true;
  log.info('learned new box itemId=%s', k);
  return true;
}

/**
 * 是否舞会宝箱载体道具 id（瓦片路径与聊天路径共用的同一道白名单闸）。
 * 已知族命中即真；未知号只有在活动配置表 `mask_mystery_party` 里有行才认可——
 * 「从 cityReward.itemId 无脑学习」会让白名单形同虚设，别的玩法挂在玩家城上的 cityReward 载体
 * 会被学进来，并招致一次发给非舞会目标的 2503 写请求。
 * @param {*} itemId 道具 id
 * @returns {boolean}
 */
function isMaskDanceItem(itemId) {
  var k = itemId == null ? '' : String(itemId);
  if (boxItemIds[k]) return true;
  if (!/^\d+$/.test(k) || !partyRow(k)) return false;
  return learnBoxItem(k);
}

/**
 * 跨日复位：镜像、拉黑名单、探针记档、限额来源标记、队列一律清空（未读回前不动，防半截态）
 */
function rollDayIfNeeded() {
  if (!mirrorLoaded) return;
  var day = todayStr();
  if (day === mirrorDay) return;
  mirrorDay = day;
  todayByItem = {};
  mirrorInstIds = [];
  blacklisted.clear();
  probeCache.clear();
  limitSourceSeen = {};
  queue = [];
  queuedKeys.clear();
  persistMirror();
}

/**
 * 当日拉黑一个舞会实例 id（已领/过期/名额满）；超 BLACKLIST_MAX 按插入序淘汰最旧
 * @param {string} instId 舞会实例 id 字符串
 */
function markBlacklist(instId) {
  if (blacklisted.has(instId)) return;
  if (blacklisted.size >= BLACKLIST_MAX) {
    var oldest = blacklisted.values().next().value;
    if (oldest != null) blacklisted.delete(oldest);
  }
  blacklisted.add(instId);
}

/**
 * 探针缓存键：坐标 + 目标服号（同一坐标在不同服上是两场舞会，必须分开记）
 * @param {number} sid 901 请求体 k（目标服号）
 * @param {number} x 基地 game x
 * @param {number} y 基地 game y
 * @returns {string}
 */
function memoKey(sid, x, y) {
  return (x | 0) + ':' + (y | 0) + ':' + (sid | 0);
}

/**
 * 记下一次 901 的正向实查结论（只在查到 live cityReward 时调用；`no-reward` 等负向结论不入缓存）。
 * 实录依据（20261126）：负向坐标当日从不重复出现，缓存它们零收益；正向结论（实例/末点/pid/道具）
 * 既供已定局短路，也供未定局时直接复用跳过探针。
 * LRU 淘汰：同键重写先摘旧位落到队尾；满员淘汰最久未用的一条。
 * @param {number} sid 目标服号
 * @param {number} x 命中点位 game x
 * @param {number} y 命中点位 game y
 * @param {string} instId 舞会实例 id
 * @param {*} endTimeMilli 该实例窗口末点（毫秒）
 * @param {string} pid 城主人 pid（2503 寻址用）
 * @param {*} itemId 宝箱载体道具 id
 */
function memoRecord(sid, x, y, instId, endTimeMilli, pid, itemId) {
  var k = memoKey(sid, x, y);
  probeCache.delete(k);
  if (probeCache.size >= PROBE_CACHE_MAX) {
    var oldest = probeCache.keys().next().value;
    if (oldest != null) probeCache.delete(oldest);
  }
  probeCache.set(k, {
    inst: instId,
    endSec: Number(endTimeMilli) / 1000 || 0,
    pid: pid || '',
    itemId: itemId == null ? '' : String(itemId),
    at: gameData.serverTime(),
  });
}

/**
 * 探针缓存命中判定：同一 (坐标,目标服) 上一轮查到过某场舞会，且记录在 PROBE_CACHE_TTL 内、
 * 那场仍 live、卡面末点与记档末点不是另一场时，再问一次 901 不可能换回更新的结论——跳过探针。
 * 命中分两支：该场**已定局**（已领/当日拉黑）→ 候选直接丢弃；**未定局** → 调用方用 entry 合成
 * 探针结果续走领取链（省一次 901，2503 照发）。
 * 放行条件从严（判据取不到就照常探针，宁可多查一次也不漏领）：
 *   · 无记档，或记录已超 TTL / 已过 `endSec`（同一座城可以再开新一场）；
 *   · 卡面 `extra.expireTime`（客户端写死的窗口末点，秒）与记档末点差 >2s——那是另一场舞会。
 * @param {number} sid 目标服号
 * @param {{x:number,y:number,exp:number}} cand 候选（exp = 卡面声明的窗口末点，0=未声明）
 * @returns {{hit:boolean, settled:boolean, entry:object|null}} hit=跳过探针；settled=已定局丢弃；
 *   未定局时 entry 为记档值（含 inst/pid/itemId/endSec）
 */
function memoHit(sid, cand) {
  var k = memoKey(sid, cand.x, cand.y);
  var m = probeCache.get(k);
  if (!m) return { hit: false, settled: false, entry: null };
  // LRU：命中即刷新位置（delete+set 落到队尾）
  probeCache.delete(k);
  probeCache.set(k, m);
  var now = gameData.serverTime();
  if (!(m.at + PROBE_CACHE_TTL > now)) return { hit: false, settled: false, entry: null };
  if (!(m.endSec > now)) return { hit: false, settled: false, entry: null };
  if (cand.exp > 0 && Math.abs(m.endSec - cand.exp) > 2)
    return { hit: false, settled: false, entry: null };
  var claimed = claimedInstIds();
  return { hit: true, settled: blacklisted.has(m.inst) || claimed.has(m.inst), entry: m };
}

/**
 * 落盘今日镜像（storage.data 数据 blob，与面板配置分离；日期字段自证跨日失效）
 */
function persistMirror() {
  if (!mirrorLoaded) return;
  Promise.resolve(
    storage.data.set(MIRROR_NAME, {
      date: todayStr(),
      byItem: todayByItem,
      insts: mirrorInstIds.slice(-BLACKLIST_MAX),
    }),
  ).catch(function () {
    /* 存储不可用只降级为「重启后可能重复发一次被拒请求」，不影响循环 */
  });
}

/**
 * 读回今日镜像（run 启动时一次；存档日期不符直接丢弃）
 * @returns {Promise<void>}
 */
async function loadMirror() {
  mirrorLoaded = false;
  todayByItem = {};
  mirrorInstIds = [];
  var saved;
  try {
    saved = await storage.data.get(MIRROR_NAME);
  } catch (e) {
    saved = null;
  }
  mirrorDay = todayStr();
  if (saved && typeof saved === 'object' && saved.date === mirrorDay) {
    // 合并而非赋值：读盘窗口里 push 10053 可能已把权威值写进内存，整块赋值会把它冲回旧存档；
    // 而权威态「在场但全空」（可能是未同步）也不足以单独信，故两侧取较大者 / 求并集，幂等判据宁滥勿缺。
    // 旧版存档只有全局 `claims`（无法归到具体道具），逐道具口径下直接丢弃：
    // 多领的代价是一次被服务端拒的 2503，比把限额拍扁成全局导致整天不领可接受得多。
    var savedByItem = saved.byItem && typeof saved.byItem === 'object' ? saved.byItem : null;
    if (savedByItem) {
      for (var k in savedByItem) {
        var n = Number(savedByItem[k]) || 0;
        if (n > (todayByItem[k] || 0)) todayByItem[k] = n;
      }
    }
    for (var id of Array.isArray(saved.insts) ? saved.insts : []) {
      var s = String(id);
      if (mirrorInstIds.indexOf(s) < 0) mirrorInstIds.push(s);
    }
    log.info('mirror merged. claims=%d;insts=%d', claimedCount(), mirrorInstIds.length);
  }
  sanitizeMirror();
  mirrorLoaded = true;
}

/**
 * 镜像自洽闸：每次领取恰消耗一个实例 id，sum(byItem) 不可能超过 insts 数。
 * 越界即「推送先于应答」竞态翻倍的脏账（2026-11-15 实证 1 领记 2）：整表丢弃计数、
 * 保留实例名单（幂等判据宁滥勿缺），计数交权威 danceRec 与后续推送重建（claimedByItem 本就权威优先）。
 * 仅在 insts 非空时校验：danceRec 单独先到、名单未到的瞬态不满足不变量，不算脏账。
 */
function sanitizeMirror() {
  if (!mirrorInstIds.length) return;
  var sum = 0;
  for (var k in todayByItem) sum += Number(todayByItem[k]) || 0;
  if (sum <= mirrorInstIds.length) return;
  log.warn(
    'mirror counts exceed insts (%d>%d), drop counts, rebuild from authority.',
    sum,
    mirrorInstIds.length,
  );
  todayByItem = {};
}

// ── 今日领取态 ────────────────────────────────────────────────────────
/**
 * 今日已领实例 id：优先游戏权威值，缺失回退内存镜像，两者合并（幂等判据宁滥勿缺）
 * @returns {Set<string>}
 */
function claimedInstIds() {
  var s = new Set(mirrorInstIds);
  var st = gameData.maskDanceState();
  if (st) for (var id of st.instIds) s.add(String(id));
  return s;
}

/**
 * 某个宝箱道具今日已领次数：权威值与镜像取较大者（两者描述同一件事，相加会翻倍导致误封顶）
 * @param {*} itemId 宝箱道具 id
 * @returns {number}
 */
function claimedByItem(itemId) {
  var k = String(itemId);
  var st = gameData.maskDanceState();
  var auth = st ? Number(st.byItem[k]) || 0 : 0;
  return Math.max(auth, Number(todayByItem[k]) || 0);
}

/**
 * 今日已领总次数（供日志/诊断与面板展示）：逐道具取较大者后求和。
 * 限额判定一律走 itemCapped——游戏闸门是逐道具口径，全局和不能当封顶判据，也不能当面板分母。
 * @returns {number}
 */
function claimedCount() {
  var keys = new Set(Object.keys(todayByItem));
  var st = gameData.maskDanceState();
  if (st) for (var k in st.byItem) keys.add(String(k));
  var n = 0;
  for (var key of keys) n += claimedByItem(key);
  return n;
}

/**
 * 某个宝箱道具的今日上限（无面板选项，直读活动配置表 `mask_mystery_party[itemId].daily_limit`）；
 * 表未就绪/无行/字段为空则兜底 DAILY_LIMIT_FALLBACK。
 * 来源（table / no-row / empty-field）每个道具每天各记一行：分母写成 20 时，
 * 日志得能区分「表给的就是 20」与「兜底撑起的 20」（实录：全天分母恒 /20 且 `party seats` 零命中）。
 * @param {*} itemId 宝箱道具 id
 * @returns {number}
 */
function dailyLimitOf(itemId) {
  var row = partyRow(itemId);
  var n = row ? Number(row.daily_limit) || 0 : 0;
  var k = String(itemId);
  var src = n > 0 ? 'table' : row ? 'empty-field' : 'no-row';
  if (limitSourceSeen[k] !== src) {
    limitSourceSeen[k] = src;
    if (n > 0) {
      log.debug('daily limit from table. itemId=%s;limit=%d', k, n);
    } else {
      log.warn(
        'mask_mystery_party unusable, daily limit falls back. itemId=%s;src=%s;fallback=%d',
        k,
        src,
        DAILY_LIMIT_FALLBACK,
      );
    }
  }
  return n > 0 ? n : DAILY_LIMIT_FALLBACK;
}

/**
 * 该道具今日是否已封顶（限额是**逐道具**口径，源码实证：`daily_limit > itemCityRewardReceivedNum[itemId]`）
 * @param {*} itemId 宝箱道具 id
 * @returns {boolean}
 */
function itemCapped(itemId) {
  return claimedByItem(itemId) >= dailyLimitOf(itemId);
}

/**
 * 家族内**每一个**能读到限额的道具是否都已封顶（cycle 的长睡判据）。
 * 逐道具口径下「总量满了」推不出「这个箱子满了」，故只有全族皆满才允许睡到日切；
 * 一条限额都读不到（表未就绪）时返回 false——宁可继续巡检也不误睡掉整天。
 * @returns {boolean}
 */
function allItemsCapped() {
  var seen = 0;
  for (var itemId of boxItemSet()) {
    var row = partyRow(itemId);
    if (!row || !(Number(row.daily_limit) > 0)) continue;
    seen++;
    if (!itemCapped(itemId)) return false;
  }
  return seen > 0;
}

/**
 * 睡到下一个本地日界 + 缓冲（封顶档）；封顶 26h 防时钟异常导致超睡
 * @returns {number} 毫秒
 */
function dayRollDelay() {
  var now = new Date();
  var next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  var ms = next.getTime() - now.getTime() + DAY_ROLL_BUFFER_MS;
  return Math.min(Math.max(ms, DRAIN_TICK_MS), 1000 * 60 * 60 * 26);
}

// ── 候选入队 ──────────────────────────────────────────────────────────
/**
 * 一个候选基地入队（按候选键去重 + 镜像未就绪前置闸门）
 * @param {string} pid 舞会开启者 pid（= 2503 的 targetUidStr）；活动分享卡拿不到，传空串走坐标反查
 * @param {number} x 基地 game x
 * @param {number} y 基地 game y
 * @param {string} src 来源标记（chat/tile，日志定位用）
 * @param {number} [sid=0] 卡片声明的目标服号（0=未声明）
 * @param {number} [exp=0] 卡面声明的舞会窗口末点（秒，`extra.expireTime`；0=未声明），供探针短路判定「是不是同一场」
 */
function enqueue(pid, x, y, src, sid, exp) {
  pid = bits.int64Str(pid);
  if (pid && !/^\d{6,}$/.test(pid)) return;
  // 镜像读回前不入队：此刻 todayByItem 仍是空，「重启前已领 N 次」会被当作没领而超发。
  // 读盘只有一个 RTT，10018 是持续增量流、同一座城随后还会再推来，代价仅漏掉这一拍的候选。
  if (!mirrorLoaded) {
    log.debug('mirror not loaded, candidate deferred. pid=%s;x=%d;y=%d;src=%s', pid, x, y, src);
    return;
  }
  // 去重键：有 pid 按 pid（同一座城只一条队），无 pid 只能按坐标（活动分享卡不给 pid）。
  var key = pid || (x | 0) + ':' + (y | 0);
  if (queuedKeys.has(key)) return;
  if (queue.length >= QUEUE_MAX) {
    var drop = queue.shift();
    if (drop) queuedKeys.delete(drop.key);
  }
  queuedKeys.add(key);
  queue.push({
    key: key,
    pid: pid,
    x: x | 0,
    y: y | 0,
    sid: Number(sid) || 0,
    exp: Number(exp) || 0,
    src: src,
    attempts: 0,
  });
  log.info(
    'candidate queued. pid=%s;x=%d;y=%d;src=%s;qlen=%d',
    pid || '-',
    x,
    y,
    src,
    queue.length,
  );
  cycle.kick();
}

/**
 * 从一条瓦片点对象提取舞会候选（`p.cityReward` 在场即视为一场舞会）
 * @param {object} point 901/10018 的点位对象
 * @param {string} src 来源标记
 */
function offerFromPoint(point, src) {
  if (!point || point.pointType !== POINT_TYPE_CITY) return;
  var p = point.p;
  var cr = p && p.cityReward;
  if (!cr || cr.itemId == null || cr.instanceId == null) return;
  if (!isMaskDanceItem(cr.itemId)) return;
  var instId = String(cr.instanceId);
  // 已领与当日拉黑（过期/名额满/被拒）两道都要在这里拦：10018 是约 3 条/秒的视口增量流，
  // 漏掉 blacklisted 会让同一座城反复入队、每轮换走一次无谓的 901 查询（拦在 claimOne 里太晚）
  if (blacklisted.has(instId) || claimedInstIds().has(instId)) return;
  // 视口推送的城必在本服（sid 缺省 0），不传目标服号
  enqueue(bits.int64Str(p.pid), point.x, point.y, src);
}

/**
 * push 10018 瓦片增量：一条推送可能带几十个点，先做便宜的字符串预筛再解析
 * @param {object} ev bus 事件（ev.data 为推送载荷）
 */
function onTilePush(ev) {
  if (!aliveFn()) return;
  var d = ev && ev.data;
  var list = d && d.pointInfos;
  if (!Array.isArray(list)) return;
  for (var pt of list) offerFromPoint(pt, 'tile');
}

/**
 * push 10053 用户通用数据：danceRec / myReceiveDance 到达即以服务器权威值覆盖镜像
 * @param {object} ev bus 事件
 */
function onUserDataPush(ev) {
  if (!aliveFn()) return;
  var d = safeParse(ev && ev.data) || {};
  if (d.danceRec == null && d.myReceiveDance == null) return;
  var n = 0;
  var rec = d.danceRec || {};
  for (var k in rec) {
    learnBoxItem(k);
    var v = Number(rec[k]);
    if (Number.isFinite(v)) n += v;
  }
  if (n > 0 || Array.isArray(d.myReceiveDance)) {
    for (var rk in rec) {
      var rv = Number(rec[rk]);
      if (Number.isFinite(rv) && rv > (todayByItem[rk] || 0)) todayByItem[rk] = rv;
    }
    // 并集而非整体替换：文档 §2.1 记的下发口径是增量，而实录只有「首次领取后」那条单元素样本，
    // 无法证伪增量；覆盖式赋值在增量语义下会把先前记下的已领 id 全冲掉 → 同实例重复发 2503
    if (Array.isArray(d.myReceiveDance)) {
      for (var id of d.myReceiveDance) {
        var s = String(id);
        if (mirrorInstIds.indexOf(s) < 0) mirrorInstIds.push(s);
      }
    }
    sanitizeMirror();
    persistMirror();
    log.debug('authoritative state. claims=%d;insts=%d', claimedCount(), mirrorInstIds.length);
  }
  if (allItemsCapped()) log.info('all party items capped today, idle till day roll.');
}

/**
 * 聊天卡解析：命中「基地坐标」的分享卡就入队（不限频道，见文件头要点 5）。
 * 两条发卡路径只有一条带 pid：坐标分享卡 t=0 带 pid，活动分享卡 t=48（sendChatLinkActCommon2）
 * **只有坐标**——所以 pid 不是入队前置条件，缺它时由 locateCityReward 按坐标反查。
 * @param {object} chat pocketcc.chat 底座
 * @param {object} raw 原始消息项
 * @param {string} kind 'push' | 'pm'
 */
function onChatMsg(chat, raw, kind) {
  if (!aliveFn() || !raw || typeof raw !== 'object') return;
  var norm = chat.normalize(raw, kind);
  if (!norm || norm.isSelf) return; // 自己回声不接（防自触发）
  var llm = norm.llm || safeParse(raw.llm);
  if (!llm || typeof llm !== 'object') return;
  var t = +llm.t;
  if (t !== LINK_T_POSITION && t !== LINK_T_ACTIVITY_COMMON2) return;
  if (t === LINK_T_POSITION && llm.st != null && +llm.st !== LINK_ST_BASE) return;
  var p = llm.p;
  if (!p || p.x == null || p.y == null) return;
  var extra = safeParse(llm.extra) || {};
  // 过期卡直弃：extra.expireTime 是分享时就写死的窗口末点（秒，Btn 取 endTimeMilli/1e3），省一次 901
  var exp = Number(extra.expireTime) || 0;
  if (exp > 0 && exp <= gameData.serverTime()) return;
  enqueue(llm.pid != null ? String(llm.pid) : '', +p.x, +p.y, 'chat', cardServerId(p, extra), exp);
}

/**
 * 从聊天卡取目标服号（真机实证：t=48 活动卡的 p.z 恒为 0 假值，真实服号在 extra.jumpServerId；
 * 普通坐标分享卡才是 p:{x,y,z}）。<=0 一律视为无服号（返回 0，由调用方按本服处理）。
 * @param {object} p 卡片坐标对象
 * @param {object} extra 卡片 extra 对象（已解串）
 * @returns {number}
 */
function cardServerId(p, extra) {
  var cands = [extra && extra.jumpServerId, p.z, p.s];
  for (var c of cands) {
    var n = Number(c) || 0;
    if (n > 0) return n;
  }
  return 0;
}

/**
 * 聊天批次入口（载荷可能单项或数组，单条坏消息不拖垮批次）
 * @param {string} kind 'push' | 'pm'
 * @param {object|object[]} payload 原始消息
 */
function onMessages(kind, payload) {
  var chat = chatApiRef();
  if (!chat) return;
  var items = Array.isArray(payload) ? payload : [payload];
  for (var raw of items) {
    try {
      onChatMsg(chat, raw, kind);
    } catch (err) {
      log.warn('handle chat message threw. kind=%s', kind, err);
    }
  }
}

/**
 * 聊天底座懒取（install 可能早于底座就绪）
 * @returns {object|null}
 */
function chatApiRef() {
  return ctxRef && ctxRef.chat ? ctxRef.chat : null;
}

// ── 领取执行 ──────────────────────────────────────────────────────────
/**
 * 901 单窗定位目标基地，取回权威的 cityReward 快照与开启者 pid。
 * 失败分三档返回，因为调用方要靠它决定「值不值得重试」：一律回 null 会把确定的坏消息与抖动混为一谈。
 * @param {number} x 目标 game x
 * @param {number} y 目标 game y
 * @param {string} pid 目标开启者 pid；空串 = 卡片没给，改按坐标认城并反查 pid
 * @param {number} sid 901 请求体 k（目标服号：卡片声明的 jumpServerId/p.z，无声明时为本服服号）
 * @returns {Promise<{kind:string, loc?:{cr:object,x:number,y:number,pid:string}}>}
 *   `kind`：`ok`（带 loc）| `probe`（901 无应答/网络异常，抖动可翻转、该重试）|
 *   `rejected`（服务器明确业务拒绝，如不可寻址服号回 code=3 world_130512——确定结论，不重试）|
 *   `absent`（窗内没有目标城，可能坐标偏差/对方迁城，可重试）|
 *   `no-reward`（城在场但不带 cityReward——当日确定结论，重试无意义）
 */
async function locateCityReward(x, y, pid, sid) {
  // 901 请求体 k 口径：本服用 `UserData.ServerId`（非镜头服号，见 core/map.js fetchWindow 注释）；
  // 卡片声明了别的服就直接拿它当 k——实录实证跨服 901 可用（本服 4402 发 k=4301 完整换回目标城及其 cityReward）；
  // viewLevel 取 0 全量点，防聚合档把目标城精简掉（见 PROBE_VIEW_LEVEL 注释）
  var r = await map.fetchWindow(net, x, y, {
    k: sid | 0,
    viewLevel: PROBE_VIEW_LEVEL,
    width: PROBE_WINDOW.width,
    height: PROBE_WINDOW.height,
  });
  if (!r.ok) {
    // 有应答的明确业务拒绝是确定结论，不重试：重试只会让游戏 UI 每 20s 弹一次
    // param error（实录 20261205：一张 304xx 跨服卡被放大成 4 次弹窗）。
    if (!r.err && r.code != null) {
      log.info(
        '901 probe rejected. x=%d;y=%d;k=%d;code=%s;reason=%s',
        x,
        y,
        sid | 0,
        r.code,
        rejectText(r) || '-',
      );
      return { kind: 'rejected' };
    }
    log.debug(
      '901 probe not ok. x=%d;y=%d;k=%d;code=%s;data=%s',
      x,
      y,
      sid | 0,
      r.code,
      rejectText(r) || '-',
    );
    return { kind: 'probe' };
  }
  var coordHit = null;
  for (var pt of r.points) {
    if (!pt || pt.pointType !== POINT_TYPE_CITY || !pt.p) continue;
    var ptPid = bits.int64Str(pt.p.pid);
    // 有 pid 的卡优先按 pid 认（同一坐标窗里 pid 比坐标硬）；
    // 但「转发别人基地卡」的 pid 不肯定向于城主人（实录目标城 pid=15346158112973，卡面分享人是另一个玩家），
    // 所以 pid 未命中不能直接定「那城没宝箱」，须回落按坐标认——卡片 p.{x,y} 与点位 x/y 逐等（实录 456:420）。
    if (pid && ptPid === pid) {
      if (!pt.p.cityReward) return { kind: 'no-reward' };
      return { kind: 'ok', loc: { cr: pt.p.cityReward, x: pt.x | 0, y: pt.y | 0, pid: ptPid } };
    }
    if (!coordHit && (pt.x | 0) === (x | 0) && (pt.y | 0) === (y | 0)) coordHit = pt;
  }
  if (coordHit) {
    if (!coordHit.p.cityReward) return { kind: 'no-reward' };
    return {
      kind: 'ok',
      loc: {
        cr: coordHit.p.cityReward,
        x: coordHit.x | 0,
        y: coordHit.y | 0,
        pid: bits.int64Str(coordHit.p.pid) || pid || '',
      },
    };
  }
  return { kind: 'absent' };
}

/**
 * 处理一个候选：闸门链 → 901 定位（必要时反查 pid）→ 2503 领取 → 记账。永不 reject。
 * @param {{key:string,pid:string,x:number,y:number,sid:number,exp:number,src:string,attempts:number}} cand 候选
 */
async function claimOne(cand) {
  rollDayIfNeeded();
  var own = worldMap.serverId() | 0;
  // 本服服号拿不到（UserData 未就绪）：901 的 k=0 只会换回空应答（口径见 core/map.js fetchWindow 注释），
  // 它是可翻转的「数据未就绪」，回填等下一拍而不是当作「那城没宝箱」的确定结论。
  if (own <= 0) {
    if (requeue(cand)) return;
    log.debug('serverId unavailable, cannot address 901. x=%d;y=%d', cand.x, cand.y);
    return;
  }
  // 卡片声明的目标服与本服不同：**照查**，把卡面服号直接当 901 的 k。
  // 旧版在此直接跳过（假设「901 的 k 只能查本服图」），已被实录证伪：本服 4402 发
  // {x:456,y:420,k:4301} 完整换回了 4301 那座城及其 cityReward（游戏自己点跳卡就是这条请求）。
  // 但跨服可查仅限 4 位 ServerId 段——5 位世界号段（jumpServerId=304xx）作 k 一律被服务器
  // 回 code=3 world_130512（param is error），且每次拒绝游戏 UI 都弹 toast（实录 20261205），
  // 故段外卡在此直接放弃、不发 901。
  var dst = cand.sid > 0 ? cand.sid : own;
  if (dst !== own) {
    if (dst > CARD_SID_MAX_ADDRESSABLE) {
      log.debug(
        'card sid not addressable, skip. sid=%d;own=%d;x=%d;y=%d',
        cand.sid,
        own,
        cand.x,
        cand.y,
      );
      return;
    }
    log.debug('cross-server scout. sid=%d;own=%d;x=%d;y=%d', cand.sid, own, cand.x, cand.y);
  }
  // 重复卡探针缓存：同一座城短时间内被多人反复分享（实录：一天 125 次探针只覆盖 80 个唯一坐标），
  // 上一轮已查到那场舞会且仍在 5min 有效期内时，再查也不会换回更新的结论。
  // 已定局（已领/拉黑）直接丢弃；未定局则用记档的 pid/实例合成探针结果续走领取链。
  // 判据与放行口径见 memoHit。
  var memo = memoHit(dst, cand);
  if (memo.hit && memo.settled) {
    log.debug(
      'probe skipped by cache, inst already settled. inst=%s;x=%d;y=%d;k=%d;src=%s',
      memo.entry.inst,
      cand.x,
      cand.y,
      dst,
      cand.src,
    );
    return;
  }
  var res = memo.hit
    ? {
        kind: 'ok',
        loc: {
          cr: {
            instanceId: memo.entry.inst,
            endTimeMilli: memo.entry.endSec * 1000,
            itemId: memo.entry.itemId,
          },
          x: cand.x | 0,
          y: cand.y | 0,
          pid: memo.entry.pid,
        },
      }
    : await locateCityReward(cand.x, cand.y, cand.pid, dst);
  if (!memo.hit && !aliveFn()) return;
  if (res.kind !== 'ok') {
    // 只对「结论可翻转」的失败回填重试：`no-reward`（那城此刻就是没宝箱）与 `rejected`
    // （服务器明确业务拒绝）都是确定结论，重试只会把无效 901 放大 CLAIM_RETRY_MAX 倍、
    // 让游戏 UI 连弹 param error
    if (res.kind !== 'no-reward' && res.kind !== 'rejected' && requeue(cand)) return;
    log.debug(
      'no live cityReward at target. pid=%s;x=%d;y=%d;k=%d;kind=%s',
      cand.pid || '-',
      cand.x,
      cand.y,
      dst,
      res.kind,
    );
    return;
  }
  var cr = res.loc.cr;
  // pid 以 901 实查为准（活动分享卡不带 pid）；拿不到 pid 就无从寻址，不能盲发 2503
  var pid = res.loc.pid;
  if (!pid) {
    log.debug('city point has no pid, cannot address. x=%d;y=%d', res.loc.x, res.loc.y);
    return;
  }
  var instId = String(cr.instanceId);
  // 正向结论入缓存（坐标以实查命中的点位为准，不是卡面坐标），供后续重复卡短路探针/续领；
  // 命中缓存的续领路径不重写（记档键是实查点位坐标，卡面坐标可能偏一格，重写会键漂移）
  if (!memo.hit) memoRecord(dst, res.loc.x, res.loc.y, instId, cr.endTimeMilli, pid, cr.itemId);
  if (blacklisted.has(instId)) {
    log.debug(
      'inst blacklisted today, skip. inst=%s;pid=%s;x=%d;y=%d;k=%d',
      instId,
      pid,
      res.loc.x,
      res.loc.y,
      dst,
    );
    return;
  }
  // 道具白名单（与瓦片路径对称）：聊天路径绕过了 offerFromPoint，非舞会载体一律不发 2503
  if (!isMaskDanceItem(cr.itemId)) {
    markBlacklist(instId);
    log.debug(
      'cityReward carrier not in mask-dance family, skip. inst=%s;itemId=%s',
      instId,
      String(cr.itemId),
    );
    return;
  }
  if (claimedInstIds().has(instId)) {
    markBlacklist(instId);
    log.debug(
      'inst already claimed, skip. inst=%s;pid=%s;itemId=%s',
      instId,
      pid,
      String(cr.itemId),
    );
    return;
  }
  var nowSec = gameData.serverTime();
  if (Number(cr.endTimeMilli) / 1000 <= nowSec) {
    markBlacklist(instId);
    log.debug('party expired, skip. inst=%s', instId);
    return;
  }
  // 逐道具日限（与游戏闸门同判据）：撞顶也当日拉黑，否则 10018 会反复喂同一座城刷 901
  if (itemCapped(cr.itemId)) {
    markBlacklist(instId);
    log.info(
      'item daily limit reached, skip. itemId=%s;used=%d;limit=%d',
      String(cr.itemId),
      claimedByItem(cr.itemId),
      dailyLimitOf(cr.itemId),
    );
    return;
  }
  // 本场共享名额（`reward_num - cityReward.num`）**只记日志不拦**：实录证伪了「num 是本场已领次数」
  // 这一假设——同一实例 63s 内 num 从 482 跳到 740，而游戏按钮读的是 reward_num（典型量级几十），
  // 拿它当闸门会把每一场舞会都判成「名额已满」——这正是「把不存在的规则写进判据」的误锁。
  // 名额真用完由服务器拒（下面 claim rejected 分支会当日拉黑），一个实例只撞一次墙。
  var row = partyRow(cr.itemId);
  var cap = row ? Number(row.reward_num) || 0 : 0;
  if (cap > 0) {
    log.debug('party seats (advisory). inst=%s;num=%d;cap=%d', instId, Number(cr.num) || 0, cap);
  }
  // 2503 在途（上一条领取还没回来）：回填本候选等下一拍，不能就地丢弃
  if (net.isSending(CMD_DANCE_GET_REWARD)) {
    requeue(cand);
    return;
  }

  var threw = false;
  var ret = await net.sendGuarded(
    CMD_DANCE_GET_REWARD,
    { targetUidStr: pid },
    {
      protocol: 'sendPBV2',
      gate: false,
      onError: function (err) {
        log.warn('cmd 2503 send threw: %s', err && err.message);
        threw = true;
      },
    },
  );
  if (threw) return;
  if (!aliveFn()) return;
  if (!ret || !ret.ok) {
    // 可预期的业务拒（射程/名额/次数）走 info，不刷 warn；随即当日拉黑，一个实例只撞一次墙
    var raw = String((ret && ret.data) == null ? '' : ret.data).trim();
    log.info(
      'claim rejected. pid=%s;inst=%s;code=%s;reason=%s',
      pid,
      instId,
      ret && ret.code,
      raw ? l10n.net(raw) : '',
    );
    if (ret && ret.code !== CODE_NOT_SENT) markBlacklist(instId);
    return;
  }
  // 记账：按实例幂等。10053 权威推送可能先于 2503 应答到达（2026-11-15 实录：push claims=1
  // 在前、应答在后），推送已把本实例计进镜像时再 +1 会翻倍，且 max 合并只升不降、当日无法自愈。
  // 实例不在册才 +1（镜像先行，推送随后 max 覆盖）；已在册说明推送先记过账，不补计数。
  var boxKey = String(cr.itemId);
  if (mirrorInstIds.indexOf(instId) < 0) {
    mirrorInstIds.push(instId);
    todayByItem[boxKey] = (todayByItem[boxKey] || 0) + 1;
  } else if (!(todayByItem[boxKey] > 0)) {
    // 退化形态：推送只带实例名单没带 danceRec，至少把本道具记 1
    todayByItem[boxKey] = 1;
  }
  markBlacklist(instId);
  persistMirror();
  var d = safeParse(ret.data) || {};
  var items = (d.rewardResult && d.rewardResult.items) || [];
  log.info(
    'box claimed. pid=%s;inst=%s;itemId=%s;today=%d/%d;items=%s',
    pid,
    instId,
    boxKey,
    claimedByItem(boxKey),
    dailyLimitOf(boxKey),
    items
      .map(function (i) {
        return i.itemId + 'x' + i.itemCount;
      })
      .join(','),
  );
}

/**
 * 只读探测失败后的回填重试（同一候选最多 CLAIM_RETRY_MAX 次）。
 * 只回填「结论可翻转」的早退（901 无应答 / 窗内未命中该城 / 2503 在途）；已领、过期、名额满、被拒、
 * 以及 `no-reward`（城在场就是没宝箱）、`rejected`（服务器明确业务拒绝）这类确定结论不回填。
 * @param {{key:string,pid:string,x:number,y:number,sid:number,exp:number,src:string,attempts:number}} cand 刚出队的候选
 * @returns {boolean} 是否已重新入队
 */
function requeue(cand) {
  if (!cand || !aliveFn()) return false;
  if ((cand.attempts || 0) >= CLAIM_RETRY_MAX || queue.length >= QUEUE_MAX) return false;
  cand.attempts = (cand.attempts || 0) + 1;
  queuedKeys.add(cand.key);
  queue.push(cand);
  log.debug('candidate retry queued. key=%s;attempt=%d', cand.key, cand.attempts);
  return true;
}

/**
 * 从队列取下一个仍有效的候选（已领/拉黑的就地丢弃）
 * @returns {{key:string,pid:string,x:number,y:number,sid:number,exp:number,src:string,attempts:number}|null}
 */
function nextCandidate() {
  while (queue.length) {
    var cand = queue.shift();
    if (cand) queuedKeys.delete(cand.key);
    // pid 可以为空（活动分享卡只给坐标），定位时由 901 反查
    if (cand && cand.key) return cand;
  }
  return null;
}

// ── 主流程 ────────────────────────────────────────────────────────────
/** cycle 单轮：日切复位 → 全族封顶即睡到日切 → 否则排空一个候选；next-check 日志由 cycle 驱动器统一输出。 */
async function cycleRun() {
  rollDayIfNeeded();
  // 长睡判据必须是「全族皆满」：逐道具限额下，某一个道具撞顶不代表其他道具不能领
  if (allItemsCapped()) {
    log.info('all party items capped today (claims=%d), sleep till day roll.', claimedCount());
    return dayRollDelay();
  }
  var cand = nextCandidate();
  if (!cand) return IDLE_TICK_MS; // 静默期零发包：候选一律由 push 10018 / 聊天卡喂进来
  await claimOne(cand);
  if (!aliveFn()) return 0;
  return queue.length ? DRAIN_TICK_MS : IDLE_TICK_MS;
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: IDLE_TICK_MS });

/**
 * 本 feat 硬依赖的 ACL/底座成员（install 期自检）。
 * 把成员挂错了对象（实证：误写 `gameData.serverId()`，而该函数在 `worldMap` 上）静态检查看不出来，
 * 运行期则是「每一拍 cycle 抛 TypeError + 只在 warn 里一闪而过」，面板上看得见启用但实际一条包都不发。
 * 故拿不到就直拒安装（fail fast），不拿一个必碎的链路去跑整天。
 * @type {Array<[string,*]>}
 */
const HARD_DEPS = [
  ['gameData.serverTime', gameData && gameData.serverTime],
  ['gameData.maskDanceState', gameData && gameData.maskDanceState],
  ['worldMap.serverId', worldMap && worldMap.serverId],
  ['l10n.tableRowByKey', l10n && l10n.tableRowByKey],
  ['bits.int64Str', bits && bits.int64Str],
  ['map.fetchWindow', map && map.fetchWindow],
];

/**
 * 安装：自检 ACL 成员 → 取网络底座。任一缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  var missing = [];
  for (var d of HARD_DEPS) {
    if (typeof d[1] !== 'function') missing.push(d[0]);
  }
  if (missing.length) {
    log.warn('install failed: ACL member unavailable (%s)', missing.join(', '));
    return false;
  }
  net = ctx.net;
  if (
    !net ||
    !net.install() ||
    typeof net.sendPBV2 !== 'function' ||
    typeof net.isSending !== 'function'
  ) {
    log.warn('install failed: pocketcc.net unavailable (sendPBV2/isSending)');
    net = null;
    return false;
  }
  log.info('installed.');
  return true;
}

/**
 * 激活：订阅瓦片/用户态推送与聊天卡 → 读回今日镜像 → 起一拍。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  queue = [];
  queuedKeys.clear();
  ctx.on.push(PUSH_TILEINFO, onTilePush);
  ctx.on.push(PUSH_USER_DATA_COMMON, onUserDataPush);
  ctx.on.chat('push', function (p) {
    onMessages('push', p);
  });
  log.info('started. uid=%s;items=%d', String(getUid() || ''), Object.keys(boxItemIds).length);
  // 镜像读回后才起循环：未读回时 todayByItem 仍是空表，会把「重启前已领 N 次」误当没领而超发
  loadMirror().then(function () {
    if (aliveFn()) cycle.kick();
  });
}

/**
 * 暂停：清空待排空队列（cycle 睡到点会自行判 alive() 终止，不重建定时器；reactor resume 走 run() 重 kick，
 * 队列一律由推送重新喂，不保留陈旧快照以免 resume 后拿旧坐标发写请求）。
 */
function pause() {
  queue = [];
  queuedKeys.clear();
  mirrorLoaded = false; // resume 重走 run() 重新读回，不拿陈旧镜像去判限额
  log.debug('paused.');
}

/**
 * 向 reactor 注册本功能说明书：地图限定 base/world（901/2503 都在世界图语境）、
 * kinds 只放行 homeland（901 的 k 是请求体字段，从本服语境也能查别区图，跨服卡不需切图）；
 * 不派兵但占网络，战斗模式让位。
 * 日常活动形态——面板出启用开关 + 一行只读当日进度（inlineStatus）：
 * 当日次数口径（定稿）：额度类读权威——分子=逐道具 max(danceRec 权威, 镜像) 求和（claimedCount，含手动）。
 * 无分母：游戏限额是逐道具口径（daily_limit 逐条独立），全局求和会编造总上限（用户否决 80 口径），
 * 故一律显示「今日 N 次」。
 */
reactor.register({
  id: 'maskDance',
  label: '假面舞会',
  storageKey: 'pocketcc.feat.maskDance',
  symbols: ['dataCenter', 'tableManager', 'localManager'],
  kinds: ['homeland'],
  places: ['base', 'world'],
  offInCombat: true,
  defaults: { enabled: false },
  fields: [
    {
      key: '_danceInfo',
      type: 'text',
      label: '今日',
      get: function () {
        // 权威与镜像都拿不到时不谎报 0（登录期是否全量下发未实证，见 maskDanceState 注释）
        if (!mirrorLoaded && !gameData.maskDanceState()) return '—';
        // 无分母：限额逐道具口径，daily_limit 全局求和是编造的总上限（见 register 注释）
        return dailyText(claimedCount());
      },
    },
  ],
  toModuleCfg: function () {
    return {};
  },
  install: install,
  run: run,
  pause: pause,
});
