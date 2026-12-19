/**
 * 卡车争夺自动拦截 —— 日常护送（Escort Truck funcType=1）自动掠夺（reactor 说明书形态，日常任务，单文件）。
 *
 * 玩法：定时刷新「可拦截车队列表」（6473 首次开 / 6474 重随机），从每车 lootRewardResult 的货物 itemId
 *   里检测玩家配置要拦截的物品（勾选=参与、拖拽=优先级，命中其一即视为目标）；对目标车反复发起拦截（6476），
 *   打到该车「不可再打」为止（失败达 fail_times 上限，或该车被成功抢夺次数达 loot_num_max 抢空）。
 *   每日拦截次数（lootNum 已用 / loot_num_max_daily 上限）耗尽即全线停检；服务器 0 点刷新次数
 *   （nextRefreshLootNumTime 毫秒时间戳到点，或推 21551 主动下发新计数），届时自动恢复。
 *
 * 刷新节奏（扫描时段表）：时段就是策略的直接表达——没有「今日刷新上限」，也没有「时段模板」，
 *   一天扫多少次完全由各段间隔决定。三种策略（面板「扫描时段」）：
 *     默认     = 内置推荐时段（9 段：0 点后 30min 高频 4s，早晚高峰 5s，深夜 30s，平峰 10~15s，覆盖 00:00–24:00 无缝）；
 *     全天固定 = 一个间隔铺满全天；
 *     自定义   = 逐行 [起 ~ 止 ▶ 间隔]，未覆盖时间不扫，开始≥结束视为跨午夜。
 *   每个时段的拍点锚定在该段起点（起点 + k×间隔，k≥1）：跨入新时段即从新段起点重新计时；
 *   间隔下限 4 秒（6474 重随机节流 reloadGap 3s + 1s 往返余量，避免隔拍被自身节流吞掉），错过的拍点不补、进度严格单调——
 *   以「已消费拍点 lastPointMs」兜底，服务器时钟秒级截断导致的早醒不会把同一拍点算两次。
 *   长睡按 hopCap 分段：分段醒只重查表（6486/999）、不出列表也不计刷新次数，醒来按最新日帧重算下一拍。
 *
 * 协议族（NRequestIdV2 实证，均走 net.sendPBV2 新 PB 链路，ret.data 已是解码对象）：
 *   6473 ESCORT_TRUCK_LOOT_TRUCK_VIEW_OPEN {funcType, localServerDisable:1} → {funcType, lootNum, lootTruckViewList:[LootTruckView]}；
 *   6474 ..._RELOAD 同载荷（列表重随机，游戏侧 0.5s 防抖，我们按 reloadGap 节流）；
 *   6476 ESCORT_TRUCK_LOOT {funcType, truckId(Long), troop:{heroList:[{heroId}], armyPosList:[{pos,armyId,armyNum}], formationV2}}
 *        → {funcType, lootNum(当日已用新值), lootTruckView(该车最新计数), rewardResult, isWin, reportId, ...}；
 *   6486 ESCORT_TRUCK_GET_REFRESH_INFO {funcType} → {funcType, lootNum, nextRefreshLootNumTime(毫秒 Int64), ...}；
 *   21551 ESCORT_TRUCK_REFRESH_INFO_PUSH 结构同 6486：拦截后服务器把 lootNum 主动推下来（订阅唤醒，免轮询）。
 *   truckId 是雪花 id（{_low,_high}，超 2^53），身份键用 _low:_high 串；发包原样透传收到的 truckId 对象（游戏自己也是直接回发它）。
 *
 * 攻击前置校验（复刻源码 checkTruckInterceptEnable 五条 + getTargetAttackDisableTips 同联盟，发送前本地过滤，防撞限额刷屏）：
 *   ① func_type.open_level ≤ 玩家等级；② 当日 lootNum < loot_num_max_daily；③ 我对该车 myLootNum < loot_num_max_same_truck；
 *   ④ 我对该车 myLootFailNum < fail_times；⑤ 该车 lootNum < loot_num_max（未被抢空）；⑥ 非本服（localServerDisable=1）且非同联盟。
 *
 * 被拒当日拉黑（blockedToday，落 storage.data，跨日清空）+ 6474/6476 节流：对齐「自动化撞限额刷屏」既有教训。
 *
 * 只打能赢（threatOn，默认开）：每轮刷列表先用未过滤 raw 满编编成算我方出征战力（999 GET_SINGLE_QUEUE_BATTLEPOWER 的
 *   battlePowerVal）+ heroList 多数投票定我方军种；战力不每轮重查——队列战力变化极少，缓存 POWER_CACHE_EVERY 次卡车列表
 *   刷新（或超 POWER_MAX_AGE_MS、编成指纹变化）才主动更新一次，面板「刷新我方战力」按钮 force 强制重查；列表侧按 grade（escort_truck.grade，面板「拦截品级」勾选）+ 战力粗筛
 *   （敌 > 我×1.5 直接淘汰，省 927）预筛；对存活候选用 scoutReportId 走 927 拉战报，取 defender.players[0].heroList 的 hero
 *   army_type（101陆/201海/301空，仅 hero 表有此字段，army 表无）多数投票定对方军种；再按克制（陆克空/空克海/海克陆）与
 *   战力比（我克敌≤1.5 / 同军种≤1.2 / 我被克≤0.8）assess：打得起才入队，打不过进本轮 skipRound（内存态、重随机即清，与
 *   服务器拒绝的当日拉黑 blocked 严格分离）。军种只能走 hero.army_type（units armyId 含机甲推不出）；999/927 走旧 net.send
 *   且 ret.data 需 parse；我方战力未探到则 fail-open 退回旧行为、对方军种未知则 fail-closed 不打。
 *
 * 合规：只读游戏数据（经 game-api ACL）+ 直发协议；编队走 core/battle.js 从战斗预设实时重算造数据（不碰游戏本地态、不 OpenUI）。
 *   6476 派真实部队出征战斗、消耗兵力，属派行军类 → 受战斗模式门控 offInCombat:true（战斗态由 reactor 整体 pause，退出即 resume 补扫）。
 */
import { CODE_NOT_SENT, sleep, todayStr, safeStringify, rejectText } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { bus, EVT } from '../../../core/bus.js';
import { storage } from '../../../core/storage.js';
import { reactor } from '../../../core/reactor.js';
import { netApi } from '../../../core/net.js';
import { Battle } from '../../../core/battle.js';
import { bits, l10n, gameData } from '../../../core/game-api.js';
import { item } from '../../../core/item.js';
import { createCycle } from '../../../core/cycle.js';
import { battlePresetOptions } from '../../../core/preset-label.js';

import {
  CMD_OPEN,
  CMD_RELOAD,
  CMD_LOOT,
  CMD_REFRESH,
  CMD_REFRESH_PUSH,
  CMD_POWER,
  CMD_REPORT,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=TRUCK-INTERCEPT） */
const log = createLog('TRUCK-INTERCEPT');

/** @type {number} 我方战力缓存档：刷这么多次卡车列表才重查一次 999（队列战力变化极少，省重复往返） */
const POWER_CACHE_EVERY = 10;
/**
 * @type {number} 战力缓存的时间兜底：powerAge 只由真实列表往返推进，配额耗尽/时刻表长睡会冻结它
 *   → 退化为“永不自然过期”。加一条绝对时限与列表计数取或（陈旧方向安全：低估我方战力只会多跳过不会误打）。
 */
const POWER_MAX_AGE_MS = 6 * 3600000;

/** @type {number} 功能类型：1=dailyEscort 日常护送（本轮只做这一种） */
const FUNC_TYPE = 1;

/**
 * 军种与克制判定常量（真机探针实证）：hero 表 army_type 值为字符串 "101"陆/"201"海/"301"空；
 * 克制关系 陆克空 / 空克海 / 海克陆（BEATS[me] = 被 me 克制的军种）。战力比(敌/我)可打上限：
 * 我克敌 1.5（可趁克制吃掉更高战力）、同军种 1.2、我被克 0.8（需让 20% 才打）。
 * @type {object}
 */
const BRANCH = { LAND: 101, SEA: 201, AIR: 301 };
const BEATS = { 101: 301, 301: 201, 201: 101 };
/** 战力比可打上限默认值（面板可调，configure 写入 ratio） */
const RATIO_DEFAULT = { counter: 1.5, same: 1.2, countered: 0.8 };
/** @type {{counter:number, same:number, countered:number}} 运行时可调阈值（我克敌/同军种/我被克 的敌我战力比上限） */
var ratio = { counter: 1.5, same: 1.2, countered: 0.8 };

/**
 * 运输车品级（escort_truck.grade）→ 品质名（字典 moc_002/003/004 实证 3=稀有/4=史诗/5=传奇，1/2 推断普通/高级）。
 * 面板「拦截品级」用这组标签；grade 取不到（0）时按“不限制”放行（fail-open）。
 * @type {Object<number,string>}
 */
const GRADE_LABELS = { 1: '普通', 2: '高级', 3: '稀有', 4: '史诗', 5: '传奇' };
/** @type {number[]} 全部品级档 */
const ALL_GRADES = [1, 2, 3, 4, 5];

/** @type {string} 当日拉黑持久数据键（storage.data blob 内逻辑名） */
const DATA_NAME = 'truckIntercept.blocked';

/** @type {string} 当日刷新次数/攻击成败计数持久数据键（storage.data blob 内逻辑名，跨日归零） */
const DATA_NAME_STATS = 'truckIntercept.stats';

/**
 * 值得拦截的奖励物品池（itemId 直接来自 lootRewardResult，无需 rewardItems 反解）。
 * 默认优先级 = 序号顺序（面板可拖拽调整 + 逐行勾选是否参与）。itemId 经录制报文与字典表双向实证：
 *   820016=高级催化剂、69359=中级重装芯片宝箱、1600029=职业道具自选宝箱、2300003=橙色万能碎片。
 * @type {number[]}
 */
const TRUCK_ITEM_POOL = [820016, 69359, 1600029, 2300003];

/**
 * 内置调优常量（面板只出优先级/编队，不暴露这些间隔）。
 * @type {object}
 */
const cfg = {
  /** @type {number} 活跃刷新间隔：未同步到刷新点（daily.refreshMs=0）时的退化档 */
  activeRefresh: 1000 * 60 * 2,
  /** @type {number} 空转刷新间隔：拿不到刷新点/刷新点已过时的退避档 */
  idleRefresh: 1000 * 60 * 10,
  /** @type {number} 6474 列表重随机最小间隔（游戏侧 0.5s 防抖，我们留足余量） */
  reloadGap: 1000 * 3,
  /** @type {number} 同一车连打（6476）间距（重载荷战斗接口节流，防刷屏） */
  lootGap: 1000 * 2,
  /** @type {number} 0 点刷新点（nextRefreshLootNumTime）到点后的余量，避开服务器结算时序 */
  flipBuffer: 1000 * 20,
};

/**
 * 扫描时段调度常量。
 *   游戏日仍以 daily.refreshMs 回推 24h 为 0 点；时段表用的是「日内的秒偏移」，与日帧无关。
 * @type {{dayMs:number, minIv:number, hopCap:number}}
 */
export const SCHED = {
  dayMs: 86400000,
  // 扫描间隔下限（秒）：必须 > 6474 的重随机节流 reloadGap(3s)。doScan 每拍先等 6486+999 两个往返、
  // lastReloadAt 又记在 6474 应答返回之后，间隔与 reloadGap 同值时两拍判据差恒 < reloadGap → 每拍都被
  // 自身节流吞掉、名义 3s 实际退化为 6s（隔拍成功）。抬到 4s 留 1s 往返余量，保证每拍都放行。
  minIv: 4,
  hopCap: 1000 * 60 * 10, // 长睡分段上限：分段醒只重查表（cycleRun 据 plannedPointMs 判别），兼防刷新点被推正后睡过头
};

/**
 * 内置推荐时段（「默认」策略；没有模板档位概念，就这一套）。
 *   凌晨 0 点整段高频（4s = minIv，留出 6474 往返余量）捕首班车，随后按发车密度分档：深夜 30s、早晚高峰 5s、平峰 10~15s。
 *   覆盖全天 00:00–24:00 无缝：末段写成 end:'00:00'（跨午夜语义），展开后止于 86400s。
 * @type {Array<{start:string, end:string, iv:number}>}
 */
export const DEFAULT_SCAN_SEGS = [
  { start: '00:00', end: '00:30', iv: 4 },
  { start: '00:30', end: '03:00', iv: 5 },
  { start: '03:00', end: '07:00', iv: 30 },
  { start: '07:00', end: '09:00', iv: 5 },
  { start: '09:00', end: '11:00', iv: 15 },
  { start: '11:00', end: '14:00', iv: 5 },
  { start: '14:00', end: '17:00', iv: 15 },
  { start: '17:00', end: '20:00', iv: 10 },
  { start: '20:00', end: '00:00', iv: 15 },
];

/**
 * @type {{mode:string, fixedIv:number, segs:Array<{start:string,end:string,iv:number}>}}
 *   面板配置（configure 从 toModuleCfg 写入）；mode = default | fixed | custom。
 */
var scanCfg = sanitizeScan(null);
/** @type {Array<{s:number, e:number, iv:number}>} 当日秒偏移的展开区间（跨午夜已拆成两段，configure 重算） */
var scanSegs = expandScanSegs(effectiveScanSegs(scanCfg));
/**
 * @type {number} 最近一次真正出列表所消费的拍点（绝对时刻 ms；0 = 尚未消费）。
 *   服务器时钟是秒级截断，早醒时 nextScanTickAbs 可能再次命中同一拍点——以它为下限保证「同一拍点至多消费一次」。
 */
var lastPointMs = 0;
/**
 * @type {number} 本轮排程要打的拍点（绝对时刻 ms，由 planNextRefresh 写入；0 = 非拍点出口或人工/推送 kick）。
 *   cycleRun 靠它判别「tick-hop 分段醒」：分段醒只重查表（6486/999），不打列表——分段是防睡错日界的保险，不该是刷新次数消费者。
 */
var plannedPointMs = 0;

/** @type {object|null} 网络底座 */
var net;
/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {number[]} 当前优先级顺序（itemId，靠前优先），configure 写入 */
var order = TRUCK_ITEM_POOL.slice();
/** @type {Set<number>} 被取消勾选（不参与匹配）的 itemId */
var disabled = new Set();
/** @type {Map<number,number>} itemId → rank（order 下标），O(1) 匹配与排序 */
var rankMap = new Map();
/** @type {number} 出征战斗预设号（1 起） */
var presetIdx = 1;

/** @type {Set<number>} 勾选要拦截的品级集合（空=不限制） */
var gradeSet = new Set(ALL_GRADES);
/** @type {boolean} 是否启用「只打能赢」战力+克制判定 */
var threatOn = true;
/** @type {Set<string>} 本轮判定为“打不过”而跳过的 truckId（内存态，每轮新列表清空；与服务器拒绝拉黑 blocked 分离） */
var skipRound = new Set();
/**
 * 我方出征侧本轮快照（probeSelf 每轮 doScan 算一次）：{power:battlePowerVal（可能来自缓存）, branch:101/201/301, raw:满编编成（仅 999 分母与军种判定用，出兵另走 buildTroop 校准）, ready:探到战力, tried:本轮已尝试探测}
 * @type {{power:number, branch:number, raw:object|null, ready:boolean, tried:boolean}}
 */
var my = { power: 0, branch: 0, raw: null, ready: false, tried: false };
/** @type {{power:number, branch:number}} 上次打过的探测值：战力/军种未变时 self probe 不重复打点（5s 轮次会刷屏） */
var lastProbe = { power: 0, branch: 0 };
/** 上次 configure 生效的攻击预设号（面板换预设时据此唤醒一次探测，供展示） */
var prevPreset = -1;
/** 战力缓存：上次 999 探到的 battlePowerVal（0=未探到/已失效，下一轮仍会重试） */
var powerCache = 0;
/** 距上次 999 真实查询已刷新的卡车列表次数，达 POWER_CACHE_EVERY 归零并重查 */
var powerAge = 0;
/** 缓存所属的编成指纹（presetIdx+英雄+总兵量+阵型）：与本轮 raw 不等即作废，换预设/游戏内改队都能接住 */
var powerFp = '';
/** 上次真实 999 查询成功的时刻（本地 ms），供 POWER_MAX_AGE_MS 时间兜底 */
var powerAt = 0;
/** 999 探测在途旗：面板按钮与循环探测可能同 cmd 并发（sendLegacy 会吃 isSending 回落），后来者直接复用缓存不再发 */
var powerProbing = false;

/**
 * 每日配额权威态（由 6486 / 21551 push / 6476 应答共同维护）：
 * @type {{used:number, maxDaily:number, sameTruckMax:number, openLevel:number, refreshMs:number}}
 */
var daily = { used: 0, maxDaily: 0, sameTruckMax: 0, openLevel: 0, refreshMs: 0 };

/** @type {object[]} 本轮刷出的可打候选（{view,key,rank,itemId,itemName,lootMax,failMax}），consume 逐条 shift */
var queue = [];
/** @type {number} 上次 6474 发出时刻（本地 ms），reloadGap 节流 */
var lastReloadAt = 0;
/** @type {boolean} 列表是否已开过一次（决定首发 6473 还是后续 6474） */
var listOpened = false;
/** @type {{day:string, trucks:string[]}} 当日被拒车队拉黑（键 truckId 串，跨日清空，落 storage.data） */
var blocked = { day: '', trucks: [] };

/**
 * 当日计数快照（跨日归零，落 storage.data）：
 * refreshUsed=今日已刷列表次数（面板计数，不再有上限）；tried/win/fail=真发 6476 且拿到 isWin 的战斗尝试/胜/负；rejected=被服务器硬拒（未打）。
 * @type {{day:string, refreshUsed:number, tried:number, win:number, fail:number, rejected:number}}
 */
var stats = { day: '', refreshUsed: 0, tried: 0, win: 0, fail: 0, rejected: 0 };

/**
 * 功能是否仍在运行（定时器与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

// ── 小工具：int64Key / int64ToNum / int64Decimal(旧 i64Str) 已收口到 core/acl/bits.js（经 game-api 门面取 bits）──

// ── 优先级（configure / rankMap / 匹配） ────────────────────────────────
/**
 * 池驱动升档迁移：保留 raw 中仍在池内的 itemId（维持相对顺序），再追加池中未出现者到末尾，丢弃池中已消失者。
 * @param {*} raw
 * @returns {number[]}
 */
function migrateOrder(raw) {
  var incoming = Array.isArray(raw) ? raw.map(Number).filter(isFinite) : [];
  var out = [];
  for (var i = 0; i < incoming.length; i++)
    if (TRUCK_ITEM_POOL.indexOf(incoming[i]) !== -1 && out.indexOf(incoming[i]) === -1)
      out.push(incoming[i]);
  for (var j = 0; j < TRUCK_ITEM_POOL.length; j++)
    if (out.indexOf(TRUCK_ITEM_POOL[j]) === -1) out.push(TRUCK_ITEM_POOL[j]);
  return out;
}

/**
 * 注入模块配置：写优先级顺序 + 不参与集合 + 出征预设，重建 rankMap；刷新时刻表（cap × 模板）变更即重排24 格分配。
 * @param {object} partial { order:number[], off:number[], preset:number }（toModuleCfg 产出）
 */
function configure(partial) {
  order = migrateOrder(partial && partial.order);
  disabled = new Set(
    ((partial && partial.off) || []).map(Number).filter(function (n) {
      return isFinite(n) && TRUCK_ITEM_POOL.indexOf(n) !== -1;
    }),
  );
  presetIdx = Math.max(1, Number(partial && partial.preset) || 1);
  // 品级集合：只保留合法 1~5；空集合语义=不限制（不因其误清而静默屏蔽全部）
  var gs = ((partial && partial.grades) || []).map(Number).filter(function (n) {
    return ALL_GRADES.indexOf(n) !== -1;
  });
  gradeSet = new Set(gs);
  threatOn = !(partial && partial.threat === false);
  // 战力比阈值：面板可调（<=0 或非数回退默认），驱动 assess 与面板上限展示
  var rc = Number(partial && partial.ratioCounter),
    rms = Number(partial && partial.ratioSame),
    rr = Number(partial && partial.ratioCountered);
  ratio.counter = rc > 0 ? rc : RATIO_DEFAULT.counter;
  ratio.same = rms > 0 ? rms : RATIO_DEFAULT.same;
  ratio.countered = rr > 0 ? rr : RATIO_DEFAULT.countered;
  // 扫描时段表：面板可调（非法值在 sanitizeScan 里收敛）；表变了立即 kick 一轮落到新节奏。
  //   拍点仍幂等——nextScanTickAbs 只取未来拍点、不回填已错过的点，故这次即时刷至多多一次往返。
  var nextScan = sanitizeScan(partial && partial.scan);
  if (safeStringify(nextScan) !== safeStringify(scanCfg)) {
    scanCfg = nextScan;
    scanSegs = expandScanSegs(effectiveScanSegs(scanCfg));
    lastPointMs = 0; // 新表重开相位：旧拍点不再作为下限
    if (aliveFn()) kickNow();
  }
  rankMap = new Map();
  for (var i = 0; i < order.length; i++) rankMap.set(order[i], i);
  if (threatOn && (presetIdx !== prevPreset || !my.ready)) kickNow(); // 换攻击预设/尚未探到：唤醒一轮刷新展示快照（配额耗尽也能探；缓存作废靠 powerFp 比对，不在此处做）
  prevPreset = presetIdx;
  bus.emit(EVT.UI_REFRESH); // 阈值/开关变更后即时重算面板“可打上限”展示
}

/**
 * 一车货物里命中「已勾选参与且尚有存货」物品的最优（最小）rank；无命中返回 -1。
 * 槽位被抢后 itemId 仍留在 lootRewardResult、只有 itemCount 归 0（口径同游戏 empty.active），故空槽不算命中。
 * @param {object} view LootTruckView
 * @returns {{rank:number, itemId:number}}
 */
function matchWanted(view) {
  var list = (view && view.lootRewardResult) || [];
  var best = -1,
    bestId = 0;
  for (var i = 0; i < list.length; i++) {
    var entry = list[i] || {};
    var id = Number(entry.itemId);
    if (!isFinite(id)) continue;
    if (Number(entry.itemCount) <= 0) continue; // 已被抢空的槽（itemCount=0）不参与命中
    if (disabled.has(id)) continue;
    var rank = rankMap.get(id);
    if (rank === undefined) continue; // 池外物品不参与
    if (best === -1 || rank < best) {
      best = rank;
      bestId = id;
    }
  }
  return { rank: best, itemId: bestId };
}

// ── 当日拉黑 ─────────────────────────────────────────────────────────────
/**
 * 跨日收敛：日期一变即清空内存拉黑表与当日计数表
 */
function ensureDay() {
  var today = todayStr();
  if (blocked.day === today && stats.day === today) return;
  blocked = { day: today, trucks: [] };
  stats = { day: today, refreshUsed: 0, tried: 0, win: 0, fail: 0, rejected: 0 };
}

/**
 * 读回当日拉黑（run 启动时一次）：存档 date 与今日相符才采纳
 * @returns {Promise<void>}
 */
async function loadBlocked() {
  ensureDay();
  var saved;
  try {
    saved = await storage.data.get(DATA_NAME);
  } catch (e) {
    saved = null;
  }
  if (
    saved &&
    typeof saved === 'object' &&
    saved.date === todayStr() &&
    Array.isArray(saved.trucks)
  ) {
    blocked = { day: saved.date, trucks: saved.trucks.map(String) };
  }
}

/**
 * 读回当日计数（run 启动时一次）：存档 date 与今日相符才采纳，否则保持 ensureDay 的归零值
 * @returns {Promise<void>}
 */
async function loadStats() {
  ensureDay();
  var saved;
  try {
    saved = await storage.data.get(DATA_NAME_STATS);
  } catch (e) {
    saved = null;
  }
  if (saved && typeof saved === 'object' && saved.date === todayStr()) {
    stats = {
      day: saved.date,
      refreshUsed: Number(saved.refreshUsed) || 0,
      tried: Number(saved.tried) || 0,
      win: Number(saved.win) || 0,
      fail: Number(saved.fail) || 0,
      rejected: Number(saved.rejected) || 0,
    };
  }
}

/**
 * 落盘当日计数（fire-and-forget，失败仅记日志；storage.data 串行队列保证不串写）
 */
function saveStats() {
  storage.data
    .set(DATA_NAME_STATS, {
      date: stats.day,
      refreshUsed: stats.refreshUsed,
      tried: stats.tried,
      win: stats.win,
      fail: stats.fail,
      rejected: stats.rejected,
    })
    .catch(function (err) {
      log.warn('persist truck stats failed.', err);
    });
}

/**
 * 拉黑一车至当日不再重发（落 storage.data，失败仅记日志）
 * @param {string} key truckId 串
 * @returns {Promise<void>}
 */
async function rejectToday(key) {
  ensureDay();
  if (blocked.trucks.indexOf(key) === -1) blocked.trucks.push(key);
  try {
    await storage.data.set(DATA_NAME, { date: blocked.day, trucks: blocked.trucks });
  } catch (err) {
    log.warn('persist blocked failed.', err);
  }
}

// ── 每日配额同步 ─────────────────────────────────────────────────────────
/**
 * 直发一条 PBV2 请求，永不 reject；同 cmd 在途回落 CODE_NOT_SENT 哨兵。
 * 直接透出 net 的 Ret 实例（ok/code/data/reason）：`ok` 为原型 getter，调用方只按属性读，勿 spread/序列化该返回体（会静默丢 ok）。
 * @param {number} cmd
 * @param {object} body
 * @returns {Promise<object>} net Ret 实例（ok/code/data/reason）
 */
async function send(cmd, body) {
  return await net.sendGuarded(cmd, body, {
    protocol: 'sendPBV2',
    onError: function (err) {
      log.warn('cmd %d send threw: %s', cmd, err && err.message);
    },
  });
}

/**
 * 取网络底座：运行中用 install 注入的 ctx.net；功能未启用时（面板“刷新”预览）懒取全局 pocketcc.net 并 install。
 * @returns {object|null}
 */
function ensureNet() {
  if (net) return net;
  var g = netApi;
  if (g && g.install && g.install()) net = g;
  return net || null;
}

/**
 * 旧 send 链路（999/927）：与 send(PBV2) 分流；net.send 的 ret.data 常为原始 JSON 串，统一兑 parse。
 * 同 cmd 在途/异常回落 CODE_NOT_SENT 哨兵（不当真拒绝）。永不 reject。
 * @param {number} cmd
 * @param {object} body
 * @returns {Promise<{ok:boolean, code:number, data:*}>}
 */
async function sendLegacy(cmd, body) {
  var n = ensureNet();
  if (!n) return { ok: false, code: CODE_NOT_SENT, data: null };
  var r = await n.sendGuarded(cmd, body, {
    onError: function (err) {
      log.warn('cmd %d send threw: %s', cmd, err && err.message);
    },
  });
  var d = r.data;
  if (typeof d === 'string') {
    try {
      d = JSON.parse(d);
    } catch (e) {
      /* 非 JSON 保留原串 */
    }
  }
  return { ok: r.ok, code: r.code, data: d };
}

/**
 * 拉 6486 同步每日配额 + func_type 上限（lootNum/loot_num_max_daily/loot_num_max_same_truck/open_level/nextRefreshLootNumTime）。
 * 落 daily，永不 reject。
 * @returns {Promise<void>}
 */
async function fetchRefresh() {
  var r = await send(CMD_REFRESH, { funcType: FUNC_TYPE });
  if (r.code === CODE_NOT_SENT || !r.data || typeof r.data !== 'object') return;
  applyRefresh(r.data);
}

/**
 * 把 6486/21551/6476 应答里的配额信息并入 daily（应答带 lootNum 即当日已用，权威覆盖）
 * @param {object} d 应答 data（含 funcType/lootNum/nextRefreshLootNumTime）
 */
function applyRefresh(d) {
  if (d.funcType != null && Number(d.funcType) !== FUNC_TYPE) return;
  if (typeof d.lootNum === 'number') daily.used = d.lootNum;
  if (d.nextRefreshLootNumTime != null) daily.refreshMs = bits.int64ToNum(d.nextRefreshLootNumTime);
  // func_type 上限（随版本基本不变，每次刷列表前取一次即可）
  var row = l10n.tableRow('escort_truck_func_type', FUNC_TYPE);
  if (row) {
    daily.maxDaily = Number(row.loot_num_max_daily) || 0;
    daily.sameTruckMax = Number(row.loot_num_max_same_truck) || 0;
    daily.openLevel = Number(row.open_level) || 0;
  }
}

/**
 * 今日剩余拦截次数
 * @returns {number}
 */
function dailyLeft() {
  return daily.maxDaily > 0 ? Math.max(0, daily.maxDaily - daily.used) : 0;
}

// ── 编队 ────────────────────────────────────────────────────────────────
/**
 * 从战斗预设造 6476 troop（heroList:[{heroId}] / armyPosList:[{pos,armyId,armyNum}] / formationV2）。
 * battle 产出的 heroList 是纯 id 数组、armyListNew 即 armyPosList 口径，这里做字段名/形态适配。
 * 出兵口径＝活动派兵（adjust({ignoreMarched:true})）：兵池变小（战损等）时按实时额度校准每格数量，
 *   不再直接复用满编 raw——raw 的 num 是预设保存时的快照上限，超发会被服务端拒绝导致出兵失败。
 * @returns {object|null} 无兵可派返回 null
 */
function buildTroop() {
  var data = new Battle().plan().preset(presetIdx).adjust({ ignoreMarched: true }).build();
  if (!data || !data.armyListNew || !data.armyListNew.length) return null;
  var armyPosList = data.armyListNew.map(function (a) {
    var e = { pos: a.pos | 0, armyId: a.armyId, armyNum: a.armyNum | 0 };
    if (a.heroCap) e.heroCap = a.heroCap;
    if (a.skinId) e.skinId = a.skinId;
    return e;
  });
  var heroList = (data.heroList || []).map(function (id) {
    return { heroId: id };
  });
  return { heroList: heroList, armyPosList: armyPosList, formationV2: data.formationV2 | 0 };
}

// ── 战力/军种探测 + 克制判定 ──────────────────────────────
/**
 * 品级是否命中勾选集（空集=不限制；grade=0 表解析不到→ fail-open 不淘汰）。
 * @param {number} grade
 * @returns {boolean}
 */
function gradeOk(grade) {
  if (gradeSet.size === 0) return true;
  var g = Number(grade) || 0;
  if (!g) return true;
  return gradeSet.has(g);
}

/**
 * 英雄 id → 军种（hero 表 army_type）；非 101/201/301 一律当 0（不可用）。
 * @param {number|string} id
 * @returns {number} 101陆 / 201海 / 301空 / 0 未知
 */
function heroBranch(id) {
  if (id == null) return 0;
  var r = l10n.tableRow('hero', id);
  var t = r && (r.army_type != null ? r.army_type : r.armyType);
  var n = Number(t);
  return n === BRANCH.LAND || n === BRANCH.SEA || n === BRANCH.AIR ? n : 0;
}

/**
 * 英雄 id 数组 → 多数投票定军种（计数最高者；全不可用返回 0）。
 * @param {Array<number|string>} heroIds
 * @returns {number} 101/201/301/0
 */
function majorityBranch(heroIds) {
  var cnt = {},
    best = 0,
    bc = 0;
  (heroIds || []).forEach(function (id) {
    var b = heroBranch(id);
    if (!b) return;
    cnt[b] = (cnt[b] || 0) + 1;
    if (cnt[b] > bc) {
      bc = cnt[b];
      best = b;
    }
  });
  return best;
}

/**
 * 用 scoutReportId 走 927 拉战报 → defender.players[0].heroList → 多数投票得对方军种。失败/无报返回 0。
 * @param {string} scoutId 十进制串
 * @returns {Promise<number>} 101/201/301/0
 */
async function enemyBranch(scoutId) {
  if (!scoutId) return 0;
  var r = await sendLegacy(CMD_REPORT, { reportId: scoutId });
  if (!r || !r.ok || !r.data || typeof r.data !== 'object') return 0;
  var rs = r.data.reportStr;
  if (typeof rs === 'string') {
    try {
      rs = JSON.parse(rs);
    } catch (e) {
      return 0;
    }
  }
  var def = rs && rs.battle && rs.battle.defender;
  var pl = def && def.players && def.players[0];
  var heroes = (pl && pl.heroList) || [];
  var ids = heroes.map(function (h) {
    return h && h.id != null ? h.id : h;
  });
  return majorityBranch(ids);
}

/**
 * 编成指纹：标识“999 缓存属于哪一份兵力”。走 preset 号 + 英雄集 + 总兵量 + 阵型，
 * 游戏内直接改该预设的英雄/兵种也会变（比只用 presetIdx 作判据更准），成本仅本地字符串拼接。
 * @param {object} raw Battle 未过滤满编构建
 * @returns {string}
 */
function troopFingerprint(raw) {
  var n = 0;
  var list = raw.armyListNew || [];
  for (var i = 0; i < list.length; i++) n += list[i].armyNum | 0;
  return presetIdx + '|' + (raw.heroList || []).join(',') + '|' + n + '|' + (raw.formationV2 | 0);
}

/**
 * 每轮刷列表前算一次我方出征侧：raw 满编编成→ 999 战力（battlePowerVal）+ heroList 多数投票定我方军种。
 * 战力走缓存（powerCache，按编成指纹 powerFp 认同源）：powerAge 达 POWER_CACHE_EVERY、超 POWER_MAX_AGE_MS、指纹变了或 force
 * 才真实发 999，编成/军种仍每轮本地重算。查询失败不覆盖旧值（宁用略旧战力也别把“只打能赢”打成 fail-open）。
 * 失败（无兵/无有效缓存）时 ready=false，上层退回不做战力/克制过滤的降级模式。落 my，永不 reject。
 * @param {boolean} [force] true=无视缓存强制重查 999（面板「刷新我方战力」按钮）
 * @returns {Promise<void>}
 */
async function probeSelf(force) {
  my.ready = false;
  my.power = 0;
  my.branch = 0;
  my.raw = null;
  my.tried = false;
  var raw = new Battle().plan().preset(presetIdx).build();
  if (!raw || !raw.armyListNew.length) {
    my.tried = true;
    log.debug('preset %d raw empty, threat probe skipped.', presetIdx);
    bus.emit(EVT.UI_REFRESH);
    return;
  }
  my.raw = raw;
  my.branch = majorityBranch(raw.heroList);
  var fp = troopFingerprint(raw);
  var same = fp === powerFp && powerCache > 0; // 缓存是否属于本轮编成（换预设/游戏内改队会变）
  var stale = !same || powerAge >= POWER_CACHE_EVERY || Date.now() - powerAt > POWER_MAX_AGE_MS;
  if ((force || stale) && !powerProbing) {
    var atPreset = presetIdx;
    powerAge = 0;
    powerProbing = true;
    var pow, code;
    try {
      var r = await sendLegacy(CMD_POWER, {
        armyListNew: raw.armyListNew,
        heroList: raw.heroList,
        formation: 0,
        formationV2: raw.formationV2 | 0,
      });
      code = r && r.code;
      pow =
        r && r.ok && r.data && typeof r.data === 'object' ? Number(r.data.battlePowerVal) || 0 : -1;
    } finally {
      powerProbing = false;
    }
    if (atPreset !== presetIdx) {
      // 在飞期间面板换了预设：本次应答与刚算的 raw/branch 均属旧编成，整块作废（战力判定下轮按新预设重探），
      // 不把判定留在“旧队出兵 + 无战力过滤”的窗口里；configure 已 kick，cycle pending 会用新预设补探一轮
      my.raw = null;
      my.branch = 0;
      my.tried = true;
      log.debug('999 answer dropped: preset %d -> %d, re-probe next round.', atPreset, presetIdx);
      bus.emit(EVT.UI_REFRESH);
      return;
    }
    if (pow >= 0) {
      powerCache = pow;
      powerFp = fp;
      powerAt = Date.now();
      log.debug('999 power refreshed: %d (cache every %d lists).', powerCache, POWER_CACHE_EVERY);
    } else {
      // 没拿到新值（在途碰撞/异常/真拒）：同编成旧战力保留直接用（不把“只打能赢”打成 fail-open），旧编成缓存则下面当作未探到；
      // 年龄拉到只差一次列表往返：重试挂在“真实列表往返”上，避免持续被拒时999每轮刷屏（同本 feat 的撞限额教训）
      powerAge = POWER_CACHE_EVERY - 1;
      if (same) log.debug('999 refresh failed(code=%d), keep cached power=%d.', code, powerCache);
      else log.debug('999 power unavailable(code=%d), degrade: skip power/counter filter.', code);
    }
  } else if (force || stale) {
    log.debug('999 probe already in flight, reuse power=%d.', powerCache); // 面板按钮撞上循环在途：不另开一枪，直接用现有缓存刷新展示
  }
  my.power = powerFp === fp && powerCache > 0 ? powerCache : 0; // 只认同源战力：旧编成的缓存对新编成一律当作未探到
  my.ready = my.power > 0;
  my.tried = true;
  if (my.ready && (my.power !== lastProbe.power || my.branch !== lastProbe.branch)) {
    log.debug('self probe: power=%d branch=%d.', my.power, my.branch);
    lastProbe.power = my.power;
    lastProbe.branch = my.branch;
  }
  bus.emit(EVT.UI_REFRESH); // 刷新面板“我方战力/军种 + 三军种可打上限”展示
}

/**
 * 面板「刷新我方战力」按钮：即使功能未启用也能预览——按面板当前选中的预设号懒加载全局 net 后探一次。
 * @param {object} cfg 面板 configs（含 preset）
 * @returns {Promise<void>}
 */
function probeForPanel(cfg) {
  presetIdx = Math.max(1, Number(cfg && cfg.preset) || presetIdx);
  if (!ensureNet()) {
    my.tried = true;
    bus.emit(EVT.UI_REFRESH);
    return Promise.resolve();
  }
  return probeSelf(true); // 面板按钮是显式动作：无视缓存强制重查
}

/**
 * 根据我方快照 + 对方战力/军种判是否值得打（战力比 r=敌/我）：
 *   我克敌 ≤ratio.counter、同军种 ≤ratio.same、我被克 ≤ratio.countered（需敌低于我一段才打）。
 * 降级口径：我方战力未探到 → fail-open 放行（退回旧行为）；对方军种未知 → fail-closed 不打（宁可漏不可错）。
 * @param {number} enemyPower view.battlePower
 * @param {number} enemyBranch 101/201/301/0
 * @returns {{go:boolean, why:string}}
 */
function assess(enemyPower, enemyBranch) {
  if (!my.ready || !my.power) return { go: true, why: 'degraded:no-my-power' };
  if (!enemyPower) return { go: false, why: 'no-enemy-power' };
  if (!enemyBranch) return { go: false, why: 'unknown-enemy-branch' };
  var me = my.branch;
  var r = enemyPower / my.power;
  var lim;
  if (me && BEATS[me] === enemyBranch)
    lim = ratio.counter; // 我克敌
  else if (me && BEATS[enemyBranch] === me)
    lim = ratio.countered; // 我被克
  else lim = ratio.same; // 同军种 / 我方军种未知（保守）
  return {
    go: r <= lim + 1e-9,
    why: (me || '?') + 'vs' + enemyBranch + ':' + r.toFixed(2) + '<=' + lim,
  };
}

/** 军种码 → 中文简称 */
function branchName(b) {
  return b === 101 ? '陆' : b === 201 ? '海' : b === 301 ? '空' : '?';
}

/** 大数字紧凑串（近似游戏 K/M/B/T 阶梯，仅用于面板展示） */
function fmtPower(n) {
  n = Number(n) || 0;
  var u = ['', 'K', 'M', 'B', 'T'];
  var i = 0;
  while (n >= 1000 && i < u.length - 1) {
    n /= 1000;
    i++;
  }
  return i ? n.toFixed(1) + u[i] : String(Math.round(n));
}

/**
 * 按当前 ratio 阈值 + 我方军种，算出对陆/海/空三军种各自「可打的敌方战力上限」（供面板直观展示）。
 * 我方战力未探到时返回 {ready:false}。
 * @returns {{ready:boolean, list?:Array<{b:number, rel:string, lim:number, ceil:number}>}}
 */
function branchCeilings() {
  if (!my.ready || !my.power) return { ready: false };
  var me = my.branch;
  var list = [101, 201, 301].map(function (b) {
    var rel, lim;
    if (me && BEATS[me] === b) {
      rel = '我克';
      lim = ratio.counter;
    } else if (me && BEATS[b] === me) {
      rel = '被克';
      lim = ratio.countered;
    } else {
      rel = '同军';
      lim = ratio.same;
    }
    return { b: b, rel: rel, lim: lim, ceil: my.power * lim };
  });
  return { ready: true, list: list };
}

// ── 单车攻击判定 + 连打 ──────────────────────────────────────
/**
 * 单车 escort_truck 规格行（loot_num_max/fail_times）
 * @param {number} truckSpecId
 * @returns {{lootMax:number, failMax:number}|null}
 */
function truckSpec(truckSpecId) {
  var s = l10n.tableRow('escort_truck', truckSpecId);
  if (!s) return null;
  return {
    lootMax: Number(s.loot_num_max) || 0,
    failMax: Number(s.fail_times) || 0,
    grade: Number(s.grade) || 0,
  };
}

/**
 * 一车当前是否可发起拦截（逐条复刻 checkTruckInterceptEnable，读 view 最新计数；口径与源码一致用 >=，fail-closed：表值缺省即视为不可打）
 * @param {object} cand 候选 {view, key, spec}
 * @returns {boolean}
 */
function attackable(cand) {
  var v = cand.view,
    spec = cand.spec;
  if (daily.openLevel > 0 && gameData.level() < daily.openLevel) return false; // ①未达功能解锁等级
  if (daily.used >= daily.maxDaily) return false; // ②每日配额
  if ((v.myLootNum | 0) >= daily.sameTruckMax) return false; // ③我对该车成功数
  if ((v.myLootFailNum | 0) >= spec.failMax) return false; // ④我对该车失败数
  if ((v.lootNum | 0) >= spec.lootMax) return false; // ⑤该车被抢空
  return true;
}

/**
 * 对一辆车「打到不能打为止」：只要仍每日有次数、该车仍可打且仍命中已勾选物品，就反复 6476。
 * 每发后读应答权威覆盖 daily.used 与该车计数；被服务器拒即当日拉黑该车并收手。永不 reject。
 * 带每车每轮硬护栏（maxTries）：正常打满也到不了，仅防应答字段结构漂移致计数不推进而死循环白耗配额。
 * @param {object} cand 候选
 * @returns {Promise<string>} 'done'（正常收敛/无兵）| 'blacklisted'（服务器拒绝已拉黑）| 'notsent'（在途/异常收手）
 */
async function lootFlow(cand) {
  var v = cand.view;
  var maxTries = (cand.spec.failMax || 5) + (daily.sameTruckMax || 2) + 2;
  var tries = 0;
  while (aliveFn() && dailyLeft() > 0 && attackable(cand) && matchWanted(v).rank !== -1) {
    if (++tries > maxTries) {
      log.warn(
        'truck %s hit per-round try cap %d, stop (counters not converging?).',
        cand.key,
        maxTries,
      );
      return 'done';
    }
    var troop = buildTroop();
    if (!troop) {
      log.debug('preset %d has no dispatchable army, stop truck %s.', presetIdx, cand.key);
      return 'done';
    }
    var ret = await send(CMD_LOOT, { funcType: FUNC_TYPE, truckId: v.truckId, troop: troop });
    if (!aliveFn()) return 'done';
    if (ret.code === CODE_NOT_SENT) return 'notsent'; // 在途/异常：本轮此车收手，留待下轮
    if (!ret.ok || !ret.data || typeof ret.data !== 'object') {
      log.info(
        'loot rejected, blacklist today. truck=%s;code=%d;data=%s',
        cand.key,
        ret.code,
        safeStringify(ret.data),
      );
      stats.rejected++;
      saveStats();
      bus.emit(EVT.UI_REFRESH); // 服务器硬拒（已在上方排除 CODE_NOT_SENT）：计入拒绝旁路量，不计入 tried
      await rejectToday(cand.key);
      return 'blacklisted';
    }
    var d = ret.data;
    if (typeof d.lootNum === 'number') daily.used = d.lootNum;
    var nv = d.lootTruckView;
    if (nv) {
      v.lootNum = nv.lootNum | 0;
      v.myLootNum = nv.myLootNum | 0;
      v.myLootFailNum = nv.myLootFailNum | 0;
      if (Array.isArray(nv.lootRewardResult)) v.lootRewardResult = nv.lootRewardResult;
    }
    if (typeof d.isWin === 'boolean') {
      stats.tried++;
      if (d.isWin) stats.win++;
      else stats.fail++;
      saveStats();
      bus.emit(EVT.UI_REFRESH);
    } // 真打了一仗：胜/负入注（tried=win+fail 恒成立）
    if (d.isWin) {
      log.info(
        'loot WIN. truck=%s;item=%d(%s);truckLoot=%d/%d;daily=%d/%d',
        cand.key,
        cand.itemId,
        cand.itemName || '?',
        v.lootNum | 0,
        cand.spec.lootMax,
        daily.used,
        daily.maxDaily,
      );
      bus.emit(EVT.UI_REFRESH);
    } else {
      log.info(
        'loot fail. truck=%s;fail=%d/%d;daily=%d/%d',
        cand.key,
        v.myLootFailNum | 0,
        cand.spec.failMax,
        daily.used,
        daily.maxDaily,
      );
    }
    if (!aliveFn()) return 'done';
    await sleep(cfg.lootGap, ctxRef && ctxRef.signal);
  }
  return 'done';
}

// ── 刷列表（生产） ───────────────────────────────────────────────────────
/**
 * 刷一轮：同步配额 → 配额闸门 → 拉列表（首发 6473/后续 6474，reloadGap 节流）→ 过滤可打候选（命中勾选物品 + 通过校验 + 未被拒拉黑）
 *   → 按优先级升序排 → 整批替换 queue → 交消费。永不 reject。
 * @param {boolean} [resyncOnly] tick-hop 分段醒口径：只做重查表（6486 同步配额/刷新点 + 999 我方快照）就返回，
 *   不出列表请求、不推 refreshUsed（分段是防睡错日界的保险，不是刷新次数消费者）
 * @returns {Promise<void>}
 */
async function doScan(resyncOnly) {
  try {
    await fetchRefresh();
    if (!aliveFn()) return;
    if (threatOn) await probeSelf(); // 解耦：每轮一进来先探我方快照（不依赖配额/新列表），保证面板展示与后续判定都有数据
    if (resyncOnly) {
      log.debug(
        'tick-hop wake: table re-synced, list reload skipped (point in %ds).',
        Math.round((plannedPointMs - serverNowMs()) / 1000),
      );
      return; // 分段醒：刷新点可能已被推正，planNextRefresh 会按新日帧重算拍点
    }
    if (daily.maxDaily <= 0) {
      log.warn('escort_truck_func_type row unavailable, skip scan.');
      queue.length = 0;
    } else if (dailyLeft() <= 0) {
      log.debug('daily loot exhausted (%d/%d), stop scan.', daily.used, daily.maxDaily);
      queue.length = 0;
    } else if (listOpened && Date.now() - lastReloadAt < cfg.reloadGap) {
      log.debug('reload too soon (<%dms since last), skip this round.', cfg.reloadGap); // 距上次重随机太近：本轮不出新列表（格点不补，下一格点照常）
    } else {
      var cmd = listOpened ? CMD_RELOAD : CMD_OPEN;
      var ret = await send(cmd, { funcType: FUNC_TYPE, localServerDisable: 1 });
      lastReloadAt = Date.now();
      if (!aliveFn()) return;
      if (ret.code !== CODE_NOT_SENT) {
        stats.refreshUsed++;
        powerAge++;
        saveStats();
        bus.emit(EVT.UI_REFRESH);
      } // 真实列表往返（含空/拒）计一次刷新预算，同时推战力缓存年龄
      if (!ret.ok || !ret.data || !Array.isArray(ret.data.lootTruckViewList)) {
        log.debug(
          'loot list empty/rejected. cmd=%d;code=%d;data=%s',
          cmd,
          ret.code,
          rejectText(ret) || '-',
        );
        queue.length = 0;
      } else {
        listOpened = true;
        if (typeof ret.data.lootNum === 'number') daily.used = ret.data.lootNum; // 列表应答也带当日已用，随手校准
        skipRound = new Set(); // 新列表（重随机）→ 清上轮“打不过”跳过集
        if (!aliveFn()) return;
        queue = buildCandidates(ret.data.lootTruckViewList);
        if (threatOn && queue.length && my.ready) {
          queue = await refineThreat(queue);
          if (!aliveFn()) return;
        }
        if (queue.length)
          log.debug(
            'loot list ready. candidates=%d;daily=%d/%d',
            queue.length,
            daily.used,
            daily.maxDaily,
          );
      }
    }
  } catch (err) {
    log.warn('scan error.', err);
    queue.length = 0;
  }
}

/**
 * 从原始车队列表构造粗筛候选：命中已勾选物品 + 通过攻击校验 + 未被当日拉黑/本轮跳过 + 非同联盟 + 品级命中
 *   + （启用判定时）战力粗筛（敌 > 我×1.5 连克制都赢不了 → 直接淘汰，省一次 927）→ 按优先级升序。
 * @param {object[]} list LootTruckView 数组
 * @returns {object[]} 候选（{view,key,rank,itemId,itemName,spec}）
 */
function buildCandidates(list) {
  var myAid = gameData.myAid();
  ensureDay();
  var cands = [];
  for (var i = 0; i < list.length; i++) {
    var view = list[i];
    if (!view) continue;
    var key = bits.int64Key(view.truckId);
    if (!key || blocked.trucks.indexOf(key) !== -1) continue; // 当日被服务器拒绝拉黑
    if (skipRound.has(key)) continue; // 本轮已判“打不过”跳过（内存态，与拒绝拉黑分离）
    var m = matchWanted(view);
    if (m.rank === -1) continue; // 无命中已勾选物品
    var uv = view.userView || {};
    if (myAid > 0 && bits.int64ToNum(uv.allianceId) === myAid) continue; // ⑥同联盟（dailyEscort 不可打）
    var spec = truckSpec(view.truckSpecId);
    if (!spec) continue;
    if (!gradeOk(spec.grade)) continue; // 品级不在拦截范围
    if (threatOn && my.ready) {
      // 战力粗筛（只排“克制也打不过”的硬天花板）
      var bp = Number(view.battlePower) || 0;
      if (bp && bp > my.power * ratio.counter) continue;
    }
    var cand = {
      view: view,
      key: key,
      rank: m.rank,
      itemId: m.itemId,
      itemName: item.label(m.itemId),
      spec: spec,
      grade: spec.grade,
    };
    if (attackable(cand)) cands.push(cand);
  }
  cands.sort(function (a, b) {
    return a.rank - b.rank;
  });
  return cands;
}

/**
 * 对粗筛存活候选逐条细判：按优先级序取 scoutReportId 走 927 拉对方军种 → assess → 只留“打得起”的，
 *   打不过的进本轮 skipRound（不落库）。927 逐条串行，单轮上限 MAX_THREAT_LOOK 台（超出本轮丢弃、下轮重随机再评）。
 * 降级：我方战力未探到（my.ready=false）时不做细判，原样返回（由 assess 的 fail-open 接管）。
 * @param {object[]} cands buildCandidates 产物
 * @returns {Promise<object[]>} 细判后的可打候选
 */
async function refineThreat(cands) {
  if (!my.ready) return cands;
  var MAX_THREAT_LOOK = 15;
  var out = [],
    looked = 0;
  for (var i = 0; i < cands.length; i++) {
    if (!aliveFn()) return out; // 已 pause：未处理的下轮 rebuild
    var c = cands[i];
    var eb = 0;
    if (looked < MAX_THREAT_LOOK) {
      var scout = bits.int64Decimal(c.view.scoutReportId);
      if (scout) {
        eb = await enemyBranch(scout);
        looked++;
      }
    } else {
      break; // 达本轮 927 上限，余下不评不入队
    }
    var a = assess(Number(c.view.battlePower) || 0, eb);
    if (a.go) out.push(c);
    else {
      skipRound.add(c.key);
      log.debug('threat skip truck %s (%s).', c.key, a.why);
    }
  }
  return out;
}

// ── 消费 ────────────────────────────────────────────────────────────────
/**
 * 串行消费候选队列：逐条 lootFlow（内部打到不能打为止）。重入防护交给 cycle 内部单飞闸门（在飞时外部 kick 只合并为 pending，不会并发进入本函数）。永不 reject。
 * @returns {Promise<void>}
 */
async function consume() {
  var rejectStreak = 0;
  while (queue.length && aliveFn()) {
    if (dailyLeft() <= 0) {
      log.debug('daily loot exhausted, drain stopped.');
      queue.length = 0;
      break;
    }
    var cand = queue.shift();
    var res;
    try {
      res = await lootFlow(cand);
    } catch (err) {
      log.warn('loot flow threw.', err);
    }
    // 连续两台不同车被服务器硬拒（非在途哨兵）→ 判为全局闸门（配额耗尽/功能未开/系统繁忙），
    // 立即清空本轮队列停摆，避免逐车撞限额并把当天所有目标车误拉黑（对齐撞限额刷屏既有教训）。
    if (res === 'blacklisted') {
      if (++rejectStreak >= 2) {
        log.info(
          'consecutive server rejects (%d), likely a global gate; halt queue this round.',
          rejectStreak,
        );
        queue.length = 0;
        break;
      }
    } else {
      rejectStreak = 0;
    }
  }
}

/**
 * 当前服务器本地时刻（ms）。serverTime() 为秒，×1000 对齐 daily.refreshMs（ms）。
 * @returns {number}
 */
function serverNowMs() {
  return gameData.serverTime() * 1000;
}

/**
 * 本游戏日的 0 点绝对时刻（ms）：服务器本地墙钟 0 点（UTC 16:00 日界，口径见 gameData.serverDayStartMs），
 * 由服务器钟直接换算——不依赖 daily.refreshMs 是否已同步。旧实现以刷新点回推 24h，未同步（refreshMs=0）
 * 时会退化成 UTC 日界，面板时间条游标整体偏 8 小时（实测白线 18:52 vs 本地 02:52）。
 * @param {number} nowMs 服务器钟绝对 ms
 * @returns {number} 绝对 ms；时钟不可用（0）返回 0
 */
export function dayStartMs(nowMs) {
  return gameData.serverDayStartMs(nowMs);
}

// ── 扫描时段表：解析 / 展开 / 择拍（纯函数，单测直驱）────────────────────
/**
 * HH:MM → 当日秒偏移；非法返回 null（格式/越界都算非法，宁可丢行也不猜）。
 * @param {*} v 形如 '08:30'
 * @returns {number|null}
 */
function hmToSec(v) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(String(v == null ? '' : v).trim());
  if (!m) return null;
  var h = parseInt(m[1], 10);
  var mi = parseInt(m[2], 10);
  if (!isFinite(h) || !isFinite(mi) || h > 23 || mi > 59) return null;
  return h * 3600 + mi * 60;
}

/**
 * 秒偏移 → HH:MM（取模 24h，跨午夜端显示成次日钟点）。
 * @param {number} sec
 * @returns {string}
 */
function secToHM(sec) {
  var s = ((Math.round(sec) % 86400) + 86400) % 86400;
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
}

/**
 * 间隔钳制：非法/<=0 取兜底，随后抬到 SCHED.minIv 下限。
 * @param {*} v
 * @param {number} dflt
 * @returns {number}
 */
function clampIv(v, dflt) {
  var n = Math.floor(Number(v));
  if (!isFinite(n) || n <= 0) n = dflt;
  return Math.max(SCHED.minIv, n);
}

/**
 * 面板扫描配置 → 运行时口径（纯函数）：模式收敛、间隔钳制、自定义行剔除非法时刻并限量。
 * @param {object|null} raw {mode, fixedIv, segs}
 * @returns {{mode:string, fixedIv:number, segs:Array<{start:string,end:string,iv:number}>}}
 */
export function sanitizeScan(raw) {
  var r = raw && typeof raw === 'object' ? raw : {};
  var mode = r.mode === 'fixed' || r.mode === 'custom' ? r.mode : 'default';
  var segs = [];
  (Array.isArray(r.segs) ? r.segs : []).slice(0, 24).forEach(function (row) {
    var start = hmToSec(row && row.start);
    var end = hmToSec(row && row.end);
    if (start == null || end == null) return;
    segs.push({ start: secToHM(start), end: secToHM(end), iv: clampIv(row.iv, 60) });
  });
  return {
    mode: mode,
    fixedIv: clampIv(r.fixedIv, 30),
    segs: segs,
  };
}

/**
 * 三种策略 → 生效时段表（未展开的分钟级区间）。
 *   默认 = 内置推荐；全天固定 = 全天一段；自定义 = 面板行。
 *   自定义开始=结束视为全天，起>止视为跨午夜。
 * @param {object} scan sanitizeScan 产物
 * @returns {Array<{start:string, end:string, iv:number}>}
 */
export function effectiveScanSegs(scan) {
  var cfgScan = sanitizeScan(scan);
  if (cfgScan.mode === 'default')
    return DEFAULT_SCAN_SEGS.map(function (r) {
      return { start: r.start, end: r.end, iv: r.iv };
    });
  if (cfgScan.mode === 'fixed') return [{ start: '00:00', end: '00:00', iv: cfgScan.fixedIv }];
  return cfgScan.segs.length
    ? cfgScan.segs.map(function (r) {
        return { start: r.start, end: r.end, iv: r.iv };
      })
    : [];
}

/**
 * 重叠归一（纯函数）：同一时刻被多行覆盖时取其中最细（最小）的间隔，切成不重叠区段。
 *   expandScanSegs 末尾套一层，保证 segAt（面板展示/决策日志）与 nextScanTickAbs（拍点）同源：
 *   重叠行若只按「取排序后第一段」展示，实际拍点是各段并集、密度高于面板声明值；
 *   旧「刷新上限」护栏移除后唯一刹车就是 reloadGap 节流，不能依赖重叠行自行保守。
 * @param {Array<{s:number, e:number, iv:number}>} segs 已展开并排序的时段表
 * @returns {Array<{s:number, e:number, iv:number}>} 不重叠且按起点排序的时段表
 */
export function normalizeScanSegs(segs) {
  if (!Array.isArray(segs) || segs.length < 2) return Array.isArray(segs) ? segs : [];
  var bounds = [];
  segs.forEach(function (x) {
    bounds.push(x.s, x.e);
  });
  bounds = bounds
    .filter(function (v, i, arr) {
      return arr.indexOf(v) === i;
    })
    .sort(function (a, b) {
      return a - b;
    });
  var out = [];
  for (var i = 0; i < bounds.length - 1; i++) {
    var mid = (bounds[i] + bounds[i + 1]) / 2;
    var iv = 0;
    for (var j = 0; j < segs.length; j++) {
      if (mid >= segs[j].s && mid < segs[j].e && (!iv || segs[j].iv < iv)) iv = segs[j].iv;
    }
    if (!iv) continue; // 空档（无任何段覆盖的边界区间）不产出
    var prev = out[out.length - 1];
    if (prev && prev.e === bounds[i] && prev.iv === iv) prev.e = bounds[i + 1];
    else out.push({ s: bounds[i], e: bounds[i + 1], iv: iv });
  }
  return out;
}

/**
 * 时段表 → 当日 [0,86400) 秒偏移区间：跨午夜拆两段，起=止视为全天，非法行丢弃；按起点排序，重叠已归一。
 * @param {Array<{start:string, end:string, iv:number}>} segs
 * @returns {Array<{s:number, e:number, iv:number}>}
 */
export function expandScanSegs(segs) {
  var out = [];
  (Array.isArray(segs) ? segs : []).forEach(function (r) {
    var s = hmToSec(r && r.start);
    var e = hmToSec(r && r.end);
    if (s == null || e == null) return;
    var eAbs = e;
    if (eAbs === s)
      eAbs = s + 86400; // 起=止 = 全天
    else if (eAbs < s) eAbs += 86400; // 跨午夜
    var iv = clampIv(r.iv, 60);
    if (s < 86400 && eAbs > s) out.push({ s: s, e: Math.min(eAbs, 86400), iv: iv });
    if (eAbs > 86400) out.push({ s: 0, e: eAbs - 86400, iv: iv });
  });
  return normalizeScanSegs(
    out
      .filter(function (x) {
        return x.e > x.s;
      })
      .sort(function (a, b) {
        return a.s - b.s;
      }),
  );
}

/**
 * 当前时刻落在哪一段（当日秒偏移；展开表已归一，不重叠）。
 * @param {Array<{s:number, e:number, iv:number}>} segs 展开后的时段表
 * @param {number} sec 当日秒偏移
 * @returns {{s:number, e:number, iv:number}|null}
 */
export function segAt(segs, sec) {
  if (!Array.isArray(segs)) return null;
  for (var i = 0; i < segs.length; i++) {
    if (sec >= segs[i].s && sec < segs[i].e) return segs[i];
  }
  return null;
}

/**
 * 下一拍（纯函数，单测直驱）：拍点锚定在段起点（起点 + k×间隔，k≥1），因此跨入新时段会从新段起点重新计时。
 *   依次扫描当日与次日的展开区间，取所有「严格晚于 max(nowMs, lastPointMs)」的候选拍点里最早的一个；
 *   段内剩余不足一拍就由下一段的首拍接上，未覆盖时间与错过的拍点都不补。找不到（表为空）返回 null。
 * @param {number} nowMs 当前服务器时刻（绝对 ms）
 * @param {Array<{s:number, e:number, iv:number}>} segs expandScanSegs 产物
 * @param {number} dayStart 本游戏日 0 点绝对时刻（ms）
 * @param {number} [lastPointMs] 最近一次已消费的拍点（防止秒级时钟早醒重命中同一点）
 * @returns {number|null}
 */
export function nextScanTickAbs(nowMs, segs, dayStart, lastPointMs) {
  if (!Array.isArray(segs) || !segs.length) return null;
  var floorMs = Math.max(nowMs, Number(lastPointMs) || 0);
  var best = null;
  for (var i = 0; i < segs.length; i++) {
    var sg = segs[i];
    var ivMs = sg.iv * 1000;
    for (var day = 0; day < 2; day++) {
      var start = dayStart + day * SCHED.dayMs + sg.s * 1000;
      var end = start + (sg.e - sg.s) * 1000;
      if (end <= floorMs) continue; // 整段已过（含次日兜底）
      var k = Math.floor((floorMs - start) / ivMs) + 1;
      if (k < 1) k = 1;
      var t = start + k * ivMs;
      if (t < end && (best == null || t < best)) best = t;
    }
  }
  return best;
}

/**
 * 择时下拍（纯函数，单测直驱）：闸门 + 拍点夹取收在一处，便于离线断言。
 *   ① 成功配额耗尽 → 睡到服务器刷新点(+缓冲)；② 未同步到刷新点 → 退化 activeRefresh；
 *   ③ 时段表为空 → 睡到日界；④ 正常拍点：delay = 拍点 - now；超过 hopCap 则夹成 hopCap 分段
 *   （reason=tick-hop，point 仍返回原拍点，醒来按最新日帧重算）。
 * 出口 delay 恒 >0（cycle 对 delay<=0 会立即再跑，变成持续发包的空转）；不在出口处再抬 reloadGap 地板——
 *   地板与 doScan 节流闸门同值，会把同一拍点的二次往返放进来；同一拍点只消费一次的保证在 nextScanTickAbs
 *   的 lastPointMs 下限里。
 * @param {number} nowMs 当前时刻（运行时传 serverNowMs()）
 * @param {Array<{s:number, e:number, iv:number}>} segs 展开后的时段表
 * @param {number} dayStart 本游戏日 0 点（ms）
 * @param {{maxDaily:number, dailyLeft:number, refreshMs:number, activeRefresh:number, idleRefresh:number, flipBuffer:number}} st 运行时状态快照
 * @param {number} [lastPointMs] 最近一次已消费的拍点
 * @returns {{delay:number, reason:string, point:number}} point = 本轮排程要打的拍点（绝对 ms）；非拍点出口为 0
 */
export function planRefresh(nowMs, segs, dayStart, st, lastPointMs) {
  /** @type {function(number, string, number=): object} 统一兜底：delay 保证 >0，point 缺省 0（绝不用 |0 截：绝对 epoch 毫秒走 Int32 会回绕成分段醒错判） */
  function fin(delay, reason, point) {
    return { delay: delay > 0 ? delay : 1, reason: reason, point: point == null ? 0 : point };
  }
  if (st.maxDaily > 0 && st.dailyLeft <= 0) {
    // ① 成功配额耗尽
    var ms = st.refreshMs - nowMs + st.flipBuffer;
    return fin(ms > 0 ? ms : st.idleRefresh, ms > 0 ? 'quota' : 'idle-fallback');
  }
  if (!st.refreshMs) return fin(st.activeRefresh, 'no-refresh-point'); // ② 未同步到刷新点：日帧无从对齐
  var next = nextScanTickAbs(nowMs, segs, dayStart, lastPointMs);
  if (next == null) {
    // ③ 时段表为空（自定义未配置）：睡到日界，等面板改表后 kick
    var m3 = st.refreshMs - nowMs;
    return fin(m3 > 0 ? m3 : st.idleRefresh, m3 > 0 ? 'no-scan' : 'idle-fallback');
  }
  // ④ 拍点就位；长睡按 hopCap 分段（醒来只重查表，不消耗刷新次数，见 cycleRun 的分段醒判据）
  var delay = next - nowMs;
  if (delay > SCHED.hopCap) return fin(SCHED.hopCap, 'tick-hop', next);
  return fin(delay, 'tick', next);
}

/**
 * 下一轮刷新间隔：按时段表取下一拍（拍点锚定段起点，跨段即从新段起点重新计时）。
 *   闸门与夹取均在纯函数 planRefresh 里（单测直驱）；本函数只取数、记 plannedPointMs、输出一条决策日志。
 *   同一拍点只消费一次的保证在 nextScanTickAbs 的 lastPointMs 下限里，此处不再抬 reloadGap 地板。
 *   长睡按 hopCap 分段：分段醒只重查表（拍点幂等、不补拍、不出列表），兼防 refreshMs 被推正后还睡在旧日帧上。
 * 长期运行排查：各出口收敛为一条 debug 决策日志，reason 定位闸门、seg/iv 展示当前段节奏。
 * @returns {number} 毫秒
 */
function planNextRefresh() {
  var nowMs = serverNowMs();
  var dayStart = dayStartMs(nowMs);
  var p = planRefresh(
    nowMs,
    scanSegs,
    dayStart,
    {
      maxDaily: daily.maxDaily,
      dailyLeft: dailyLeft(),
      refreshMs: daily.refreshMs,
      activeRefresh: cfg.activeRefresh,
      idleRefresh: cfg.idleRefresh,
      flipBuffer: cfg.flipBuffer,
    },
    lastPointMs,
  );
  plannedPointMs = p.point; // 0 = 非拍点出口；tick/tick-hop 记下本轮要打的拍点，供 cycleRun 判别分段醒
  var seg = segAt(scanSegs, (nowMs - dayStart) / 1000);
  log.debug(
    'next scan in %ds. reason=%s; seg=%s; iv=%ds; refreshUsed=%d; dailyLeft=%d',
    Math.round(p.delay / 1000),
    p.reason,
    seg ? secToHM(seg.s) + '-' + secToHM(seg.e) : 'none',
    seg ? seg.iv : 0,
    stats.refreshUsed,
    dailyLeft(),
  );
  return p.delay;
}

/**
 * cycle 单轮：doScan → consume → 若期间攒下推触就立即补扫，否则按时段表 planNextRefresh 择下拍。
 * doScan/consume 内部已自吞异常；cycle 另兜一层 fallback(activeRefresh) 作为停摆护栏。
 * @returns {Promise<number>} 下拍 delay（毫秒）；0 = 立即再跑（alive=false 或 pending 补扫）。
 */
async function cycleRun() {
  // tick-hop 分段醒：还没到本轮排程的拍点，就只重查表不出列表（否则拍点间隔 > hopCap 的白天/深夜段每拍吃 2 次刷新次数）。
  //   consume 照旧跑，保住 lootFlow 返回 'notsent'（在途收手、留待下轮）那批候选的重试路径。
  var hopWake = plannedPointMs !== 0 && serverNowMs() + cfg.reloadGap < plannedPointMs;
  var point = hopWake ? 0 : plannedPointMs;
  await doScan(hopWake);
  // 真正出过列表的这一拍记账：即使本轮被 reloadGap 节流跳过，也把该拍点算“已消费”——宁可欠一拍，绝不粘在同一点重试。
  if (point) lastPointMs = Math.max(lastPointMs, point);
  if (!aliveFn()) return 0;
  await consume();
  if (!aliveFn()) return 0;
  if (cycle.pending) return 0;
  return planNextRefresh();
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: cfg.activeRefresh });

/**
 * 21551 推送入口：同步配额；若从「耗尽」恢复到有次数则提前唤醒刷列表。listener 永不 throw。
 * @param {object} ev net 事件 {cmd, data}
 */
function onRefreshPush(ev) {
  if (!aliveFn()) return;
  var d = ev && ev.data; // net 已剥 pbAckV2 信封，ev.data 即业务体（与 ret.data 同口径）
  if (!d || typeof d !== 'object') return;
  if (ev.status != null && (ev.status | 0) !== 0) return; // 非 0 状态推送不参与配额覆盖
  var before = dailyLeft();
  applyRefresh(d);
  if (before <= 0 && dailyLeft() > 0) {
    log.info('loot quota restored by push, wake scan.');
    kickNow();
  }
}

// ── 生命周期 ─────────────────────────────────────────────────────────────
/**
 * 安装：只做一次，取网络底座（21551 push 订阅移到 run，因 pause 会统一摘触发器而 install 不重跑）。缺失即失败（reactor 不激活）。
 * @param {object} ctx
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
 * 运行：复位列表开态、重随机时间戳与战力缓存 → 挂 21551 push 订阅 → 读回当日拉黑 → 点火即刷一轮 → 后续由 cycle 根据 planNextRefresh 择下拍。
 * @param {object} ctx
 */
function run(ctx) {
  ctxRef = ctx;
  listOpened = false;
  lastReloadAt = 0;
  lastPointMs = 0;
  powerCache = 0;
  powerAge = 0;
  powerFp = '';
  powerAt = 0;
  powerProbing = false; // 冷启动作废战力缓存，首轮必真实探一次
  ctx.on.push(CMD_REFRESH_PUSH, onRefreshPush); // 订阅须挂 run：pause 会统一摘 triggers，install 只跑一次不重挂
  log.info('started.');
  Promise.all([loadBlocked(), loadStats()]).then(function () {
    if (aliveFn()) kickNow();
  });
}

/**
 * 立即唤醒一轮并保证这一轮一定出列表：清掉 plannedPointMs，使 cycleRun 不把这次当作 tick-hop 分段醒。
 *   kick 的语义都是「人工改了表 / 推送说有新机会 / 冷启动」，落到分段醒判据上会被误判成"还没到点"而跳过列表，故必须先清标记。
 */
function kickNow() {
  plannedPointMs = 0;
  cycle.kick();
}

/**
 * 当前刷新频率（面板 text 字段）：当前所处时段的扫描间隔 + 频档（分界与面板热力条图例同源）。
 *   时段分布/当前时刻由热力条表达，这里只给一个可直接读的秒数；空档/时钟不可用给直白说明。
 * @returns {string}
 */
function scanRateText() {
  var nowMs = serverNowMs();
  if (!nowMs) return '未同步';
  var dayStart = dayStartMs(nowMs);
  var seg = segAt(scanSegs, (nowMs - dayStart) / 1000);
  if (!seg) return '空档不扫描';
  var label = seg.iv <= 5 ? '极高频' : seg.iv <= 12 ? '高频' : seg.iv <= 20 ? '中频' : '低频';
  return '每 ' + seg.iv + 's（' + label + '）';
}

/**
 * 今日计数（面板 text 字段）：`刷新次数 - 已拦截次数/每日上限`（一行紧凑）。
 *   X=今日已刷新列表次数（本端计数）；Y=今日已拦截成功次数（服务器配额记账 lootNum，与「今日拦截」同源）；
 *   Z=每日拦截上限（服务器配额，未同步给 —）。
 * @returns {string}
 */
function scanCountText() {
  return stats.refreshUsed + ' - ' + daily.used + '/' + (daily.maxDaily > 0 ? daily.maxDaily : '—');
}

/**
 * 向 reactor 注册本功能说明书：场景 Home/NWorldMap；6476 派兵出征 → offInCombat:true。
 *   面板两字段——目标物品 sortlist（勾选=参与、拖拽=优先级，checkable）+ 攻击战斗预设 select(1-8)；
 *   扫描节奏用复合字段 scansched（默认/全天固定/自定义时段），其余间隔/池为内置常量，funcType 恒 1 不进配置。
 */
var presetOptions = battlePresetOptions();

reactor.register({
  id: 'truckIntercept',
  label: '卡车争夺',
  storageKey: 'pocketcc.feat.truckIntercept',
  symbols: ['dataCenter', 'tableManager'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: true,
  defaults: {
    enabled: false,
    order: TRUCK_ITEM_POOL.slice(),
    off: [],
    preset: 1,
    grades: ALL_GRADES.slice(),
    threat: true,
    ratioCounter: RATIO_DEFAULT.counter,
    ratioSame: RATIO_DEFAULT.same,
    ratioCountered: RATIO_DEFAULT.countered,
    scanMode: 'default',
    scanFixedIv: 30,
    scanSegs: DEFAULT_SCAN_SEGS.map(function (r) {
      return { start: r.start, end: r.end, iv: r.iv };
    }),
  },
  version: 4,
  // v1（24 格 × 占比 × cap）→ v2（扫描时段表）：旧键直接丢弃，新表按默认推荐时段起。
  // v2 → v3：全天固定取消静默时段概念，删 quiet* 残留键（读数已在 sanitizeScan 里忽略）。
  // v3 → v4：克制三档战力比上限的默认值丢失（存档空串/0/负数）→ 回填 1.5 / 1.2 / 0.8。
  migrate: function (c) {
    delete c.refreshCap;
    delete c.refreshPreset;
    delete c.scanQuietOn;
    delete c.scanQuietStart;
    delete c.scanQuietEnd;
    if (!(Number(c.ratioCounter) > 0)) c.ratioCounter = RATIO_DEFAULT.counter;
    if (!(Number(c.ratioSame) > 0)) c.ratioSame = RATIO_DEFAULT.same;
    if (!(Number(c.ratioCountered) > 0)) c.ratioCountered = RATIO_DEFAULT.countered;
    return c;
  },
  fields: [
    {
      key: 'grades',
      type: 'multiopts',
      label: '目标品级',
      hint: '勾选要拦截的运输车品级；全不勾=不限制品级',
      gridMin: 48, // 5 个短标签（普通/高级/…）收进一行（默认 72px 列宽会排成 4+1 两行）
      nowrap: true, // 两字标签不折字（列宽不够时撑开列）
      options: ALL_GRADES.map(function (g) {
        return { value: g, label: GRADE_LABELS[g] || '' + g };
      }),
    },
    {
      key: 'order',
      type: 'sortlist',
      checkable: true,
      offKey: 'off',
      label: '目标物品',
      hint: '勾选要拦截的物品，越靠上优先级越高；命中其一即视为可打目标',
      resolve: item.sortResolve,
    },
    {
      key: 'preset',
      label: '攻击战斗预设',
      section: '拦截战斗预设',
      type: 'select',
      options: presetOptions,
    },
    {
      key: 'dailyState',
      label: '今日拦截',
      section: '拦截战斗预设',
      type: 'text',
      get: function () {
        return daily.maxDaily > 0 ? daily.used + '/' + daily.maxDaily : '—';
      },
    },
    {
      key: 'scanMode',
      type: 'scansched',
      section: '扫描节奏',
      label: '扫描时段',
      // 时间条数据源：与调度同源的展开段表 + 服务器本地墙钟的当日秒偏移（游标基准）。
      // nowSec 经 dayStartMs 由服务器钟直算，不依赖 daily.refreshMs 是否已同步（否则未同步时会退化成
      // UTC 日界、游标偏 8 小时）；时钟不可用给 null，面板不画游标。
      // atMs 是本次渲染时刻的本地钟 Date.now()：mountTrackTicker 按 Date.now() 差值推进游标。
      track: function () {
        var nowMs = serverNowMs();
        return {
          segs: scanSegs,
          nowSec: nowMs ? (nowMs - dayStartMs(nowMs)) / 1000 : null,
          atMs: Date.now(),
        };
      },
    },
    {
      key: 'refreshRate',
      label: '当前刷新频率',
      section: '扫描节奏',
      type: 'text',
      get: scanRateText,
    },
    {
      key: 'dailyCount',
      label: '今日计数',
      section: '扫描节奏',
      type: 'text',
      get: scanCountText,
    },
    {
      key: 'threat',
      type: 'checkbox',
      section: '拦截判定',
      secCollapsible: true,
      secCollapsed: true,
      label: '只打能赢（战力+克制判定）',
    },
    {
      key: 'ratioCounter',
      label: '我克敌·战力比上限',
      section: '拦截判定',
      min: 0.1,
      step: 0.05,
      float: true,
    },
    {
      key: 'ratioSame',
      label: '同军种·战力比上限',
      section: '拦截判定',
      min: 0.1,
      step: 0.05,
      float: true,
    },
    {
      key: 'ratioCountered',
      label: '我被克·战力比上限',
      section: '拦截判定',
      min: 0.1,
      step: 0.05,
      float: true,
    },
    {
      key: 'probeBtn',
      type: 'button',
      section: '拦截判定',
      label: '↻ 刷新我方战力',
      busyText: '刷新中…',
      onClick: function (cfg) {
        return probeForPanel(cfg);
      },
    },
    {
      key: 'threatView',
      label: '我方战力 / 可打上限（陆·海·空）',
      section: '拦截判定',
      type: 'text',
      multiline: true,
      get: function () {
        if (!my.ready)
          return my.tried
            ? '未探到（该战斗预设无兵 / 未解锁卡车功能）\n点上方「刷新我方战力」重试'
            : '探测中…（也可点上方「刷新我方战力」）';
        var c = branchCeilings();
        var lines = [
          '我方：' +
            fmtPower(my.power) +
            ' · ' +
            (my.branch ? branchName(my.branch) + '军' : '军种未知'),
        ];
        c.list.forEach(function (x) {
          lines.push(
            branchName(x.b) + '军（' + x.rel + '≤' + x.lim + '）：敌 ≤ ' + fmtPower(x.ceil),
          );
        });
        return lines.join('\n');
      },
    },
  ],
  toModuleCfg: function (c) {
    return {
      order: Array.isArray(c.order) ? c.order.slice() : TRUCK_ITEM_POOL.slice(),
      off: Array.isArray(c.off) ? c.off.slice() : [],
      preset: Number(c.preset) || 1,
      grades: Array.isArray(c.grades) ? c.grades.slice() : ALL_GRADES.slice(),
      threat: c.threat !== false,
      ratioCounter: Number(c.ratioCounter) || RATIO_DEFAULT.counter,
      ratioSame: Number(c.ratioSame) || RATIO_DEFAULT.same,
      ratioCountered: Number(c.ratioCountered) || RATIO_DEFAULT.countered,
      scan: {
        mode: c.scanMode,
        fixedIv: c.scanFixedIv,
        segs: Array.isArray(c.scanSegs) ? c.scanSegs : [],
      },
    };
  },
  install: install,
  configure: configure,
  run: run,
});
