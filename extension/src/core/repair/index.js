/**
 * 维修服务（三场地医院修理 + 加速的读/决策/发包引擎；core 层，无 feat 依赖）
 *
 * 消费方：quickRepair（自动循环 + 面板，把配置灌进来按节拍跑 pass）、战备坞补员计划
 * （经 core/repair-capability 的中性句柄按需 read/execute）。维修发包权仍只有这一份实现：
 * 本模块独占 220/1427/151/124/1428/815/6311/6312 的组装、在途令牌去重与幻影回灌。
 *
 * 三场地：
 *   - 基地修理厂：本地伤兵队列（220 修 / 151·124 钻石 / 815 道具）；普通兵先扣英雄每日免费额度、
 *     超出扣材料，雷神兵直接扣材料；
 *   - 战场抢修车间：跨服天梯赛战场医院（1427 修 / 1428·815 加速），只收雷神；受赛事窗口门控，
 *     关闸前 10 分钟优先加速本场地；
 *   - 无双修理厂：AVA/TM/大师赛/传奇小队（6310 族），修理免费（只按勾选集合排队），四模式择表。
 *   每场地「修理范围 = 军种×类型多选」+「加速方式 = 不加速/钻石/道具」（基地与无双分普通档/雷神档）。
 *   钻石加速共享用户设定的当日上限（服务器日界归零），默认一律不加速。
 *
 * 协议字典（实录报文实证；源码锚点
 *   `WareHouseControllerNew` / `HospitalComponentNew` / `SpeedCDPanel` / `UserData` / `RequestId`）：
 *   读（V1 send 旧 JSON 链路，ret.data 为原始 JSON 串需自 parse）
 *     1785 GET_QUICK_REPARE_INFO {} →
 *       {common_max,common_use,landThor_max/use,navyThor_max/use,airThor_max/use,thor_max/use,
 *        ret:[{id:10001|10002|10003,num}]}
 *       实测本号 {common_max:77, common_use:59, thor_*:0, ret:[{num:47,id:10001},{num:30,id:10002},{num:0,id:10003}]}
 *       —— 普通兵每日免费额度 = common_max-common_use；雷神族 *_max=0 ⇒ 雷神不可免费修（与用户口径吻合）。
 *     1426 GET_CROSS_HOSPITAL_QUEUES {} → {queues:[{army,id,st,et,func}]}；`st` 非枚举而是「开修时刻」：
 *       `st===0 && et===0` = 跨服待修；`st>0`（修理开始 epoch 秒）且 `et`（结束 epoch 秒）> ServerTime = 跨服在修
 *       （id 为十进制串，直用作 1427/1428 的 ids 元素）。
 *     1426 门控（源码锚点 WareHouseControllerNew.isBattleFieldHospitalValid，「战场抢修车间」并非常驻）：
 *       FunctionOn(cross_server_battle_hospital) 且战场 HospitalEndTime 未到期（CQ25/CQ26 stormData 同闸）才轮询；
 *       判据取不到（符号漂移）时回退「无从判定=照旧轮询」，宁多读一笔不漏修。无双四模式在场时该族队列整体让位 6310 族。
 *   无双（NewCAB/AVA 族，普通无双趟实录报文实证；源码锚点 AVAHospitalComponent.StartAllQueue·
 *   _realUseCure·SpeedCDPanel.getAvaCureGoldByTime + NewCABController.askHospitalArmyData·hospitalSpeed，
 *   与普通医院协议完全独立、无免费额度概念，修伤兵吃资源与 ~7.6h 时长）：
 *     6310 AVA_ASK_HOSPITAL_DATA null → {list:[{orderId,id,state,durationTime,startTime,endTime,type,itemId}]}
 *       （state 0=待修/1=在修；id 即部队 uuid 与 orderId 同值；在修 endTime=完成 epoch 秒、待修 durationTime≈27325）；
 *     6311 AVA_CURE_ALL_ARMYS_DATA {ids:[待修 id…]} → {ret:0}（批量；源码 StartAllQueue 取 `orderId!=="0" && state===0` 全量）；
 *     6312 AVA_SPEED_CURE 钻石 {ids:[在修 id…],useGold:1} / 道具 {ids,itemId,num,useGold:0} → {ret:0}
 *       （源码 _realUseCure/hospitalUseItemSpeed 取 `orderId!=="0" && state===1`；无双道具=ITEM 表专行 15100046，
 *       单次缩短秒数=ITEM 行 para1、枚数 use_max 或 DATACONFIG 18002 封顶；钻石估价=源码 getAvaCureGoldByTime：
 *       医院价目 5031 第 3 段 C 线性 `p·C`（不封顶）× 模式倍率、floor、至少 1；倍率键 NewCAB 1663543 / TM 1663622 /
 *       Master 168036 / Legend 1670027（Legend buff 折扣项源码 `t=max(t-floor(t·a),1)` 未建模，估价偏保守）；
 *     push 21203 New_CAB_HOSPITAL_CHANGE（无双医院队列变化，只当唤醒提示；无双写动作不回灌本地队列、靠下拍 6310 权威读）；
 *     模式→三件套映射（StartAllQueue 同款顺序，判定源 CrossUtils）：isNewCAB→6310/6311/6312；isTMServer→6356/6357/6358；
 *       isMasterMatch→8403/8404/8405；isTeamLegendServer→9055/9056/9057；皆非=不在无双战场，不发该族。
 *   写（一律 net.sendGuarded，永不 reject）
 *     220  ARMY_HEAL_LIST {ids:[本地待修队列 id…]}：服务器自动优先扣免费额度（超出免费额度才吃材料）。
 *          应答 {free_common_repair_num,free_thor_repair_num,queues:[…]}。单条 = 206 ARMY_HEAL {id}。
 *          本地雷神兵亦走 220（与竞对 B/源码一致：getOrderQueuesByType(1) 的本地队列全量 → 220；本号 thor 免费额度=0 ⇒ 超出的自然扣材料）。
 *     1427 ARMY_CROSS_HEAL {ids:[跨服战场队列 id…]}：仅承载 getBattleFieldOrderQueue（跨服），实测伴随 thor_elements/oila 扣减 ⇒ 消耗材料。本地 id 混入必被服务器拒。
 *     151  ORDER_QUEUE_ING_DONE {armyType?}   钻石加速本地全部在修队列（源码 EndAllQueue：armyType=-1 时不带该键）
 *     124  ORDER_QUEUE_SPEED_UP {id,useGold:1} 钻石加速本地单条在修队列（普通/雷神加速方式不同时逐队列点名用）
 *     1428 SPEEDUP_CROSS_HOSPITAL_QUEUE_BY_GOLD {} 全量 / {id} 单条（跨服）
 *     815  ITEM_USE {itemid,amount,param}：param 编码加速目标（源码 SpeedCDPanel.hospitalUseItemSpeed + 真人 510002 成功样本实证）
 *          本地全量 param=null（"0|0" 被服务器拒 s=3/item_124017，实录实证）；本地单条 = 队列 id；跨服全量 "1,"+armyType 或 "1|0"；跨服单条 "1|"+queueId
 *          `amount` = 道具枚数，服务器把它当「时间池」按槽位顺序**贪心消耗**（单枚 = ITEM 行 para1 秒：510002=28800/8h、
 *          510001=3600、510000=300）：池子先修完队首、余额顺延下一条 ⇒ 全部在修一次发包即需枚数 = ceil(Σ剩余秒/para1)。
 *          实证：实录逐笔 1 枚（首条清空、次条 endTime 恰减 28800-其剩余）、另一趟真人一笔
 *          amount=9 清空 15 条在修（15×≈17000s ≈ 9×28800）、还有一趟真人跨服 amount=43 ⇒ 多枚同发被服务器接受。
 *   判据镜像（源码 WareHouseControllerNew.getQuickRepairTipsType / HospitalComponentNew.StartAllQueue·EndAllQueue·btnToggle）
 *     tipsType(wait,max,use)：取不到 max/use ⇒ NoCanRepair；wait<=0 || max<=0 || max-use<=0 ⇒ NoCanRepair；
 *       max-use>=wait ⇒ AllCanRepair；否则 PartCanRepair。
 *     待修 = UserData.getOrderQueuesByType(1) 里 `orderId!=="0" && state===0`；雷神兵 = 部队 Data.thor_group>0
 *       （源码锚点 FlameController.isFlameArmyById 即此判据，故不另依赖 FlameController 单例）。
 *     钻石估价 = 源码 getCDGold(s,!0)：DATACONFIG 5031 医院三系数 `A|B|C` 阶梯价（<60min→p·A、<24h→累 B、超出累 C）、
 *       封顶 1000、取 max(1,·)。61017 是职业（getProfessionCDGold）口径，医院三场地不再用它（原为占位代估，对真人实测约偏高百倍）。
 *     医院加速道具 = ITEM 表 type=12（ItemType.HospitalSpeedItem）。
 *   触发 push
 *     10120 ORDER_QUEUES_BATCH_INFO {orderQueues:[{id,orderId,state,itemId,type:1,endTime}]}（本地伤兵入队/改态）
 *     13006 CSB_HOSPITAL_QUEUE_ADD {queues:[{army,id,st,et}]}（跨服入队，辅以 13007 MODIFY / 13005 DELETE）
 *
 * 三场景统一去重（无抑制时钟）：本服务发 220/1427/151/124/1428/815/6311/6312 都不经游戏回调，
 *   无去重即会逐拍撞同一批队列。策略：不用任何抑制墙钟，改为「在途令牌 pending，仅由权威读确认清除、无 TTL」。
 *   不变式：新令牌（从没在途过的队列）即时放行；已发未确认的令牌绝不第二枪；钻石/治疗令牌只在其「目标 state 退出权威读」时遗忘；
 *   道具线令牌以应答为权威消耗确认（登记时记确认时刻），经应答之后的一次权威队列读由 `prunePendingConfirmed` 放行——
 *   截断批（useMax/持有修不完全部队列）下拍可续发、不锁整域；确认时刻只用于读序先后，不作 TTL 抑制窗。
 *   原语：execAction 成功后 `markPending`（逐令牌动作记实发令牌；全量 body={{}} 动作记该域活跃令牌集 pendingTokens，
 *   任一受影响令牌仍在途即整域跳过、不拆子集）；snapshot 每拍权威读后 `prunePendingByExit(族, 活跃集)` 按族确认清除——
 *   治疗族（lw/cw/aw）确认集=state0 待处理令牌、加速族（lr/cr/ar）确认集=state1 在修令牌（令牌口径逐族严格同形）。
 * 节拍（去勤扫）：取消 5s 忙时勤扫，只在 push 事件（10120/13006/AVA change×4 → kick）跑一拍 + 一个很慢心跳兜底丢推；
 *   pass 返回「本拍有写动作落地」时 feat 的循环立即补一拍（尽早拿「确认读」缩小在途窗）。连续被拒达阈时心跳×2 退避。
 *
 * 幻影回灌（quickRepair 专属例外，是本地流的「确认」源而非时钟）：本地治疗/钻石加速（heal-local / speed-gold-local）
 *   成功后，借用游戏官方应答回调同款 `UserData.UpdateOrderQueues(resp.queues/orderQueues)`
 *   （见源码 HospitalComponentNew/HospitalArmySelectPopup 与竞品 B hospitalStart/hospitalEnd；220/151 本地应答带 orderQueues，
 *   实录 “… (queues synced)” 佐证；本地道具 815 应答仅 {itemId,amount}、不含队列，本例外不适用于它）把服务器权威队列
 *   按 id 回灌本地态，从根消除「已治好/已加速槽滞留成陈旧幻影 → 重发 common_159995」；回灌后该队列退出 state0/state1，
 *   正是 prunePendingByExit 遗忘其本地在途令牌的确认来源。本地道具/跨服/无双无此回灌，靠每拍 push 10120 / 1426 / 6310 权威读确认。
 *
 * 合规：全程只读游戏数据（经 game-api ACL）+ 直发上述协议。除上述「幻影回灌」借用游戏自带 UpdateOrderQueues
 *   （把服务器已下发的权威队列就地覆盖，非自造增删、不弹 UI）外，不调 StartAllQueue/OpenUI/Delete 等改写本地态
 *   或弹 UI 的原生方法（「feat 只读+发包」红线；UpdateOrderQueues 为 quickRepair 经用户批准的唯一例外）。
 * 普通兵单笔 220 全发：服务器内部优先扣「英雄免费额度」（common_max-common_use）、超出扣材料。
 *   修理范围只按勾选集合过滤（repairBase/repairCsb/repairAva 的军种×类型码集合），不按材料持有量预算
 *   （服务器超限会拒绝且日志可见，少一层「买不起静默跳过」的隐式闸）。
 * 面板形态与生命周期归 quickRepair feat（reactor 说明书）：面板按场地分段全配，
 *   pause 后 feat 的 pass 以 alive 谓词自然停摆；配置经 configure() 灌入本服务。
 */
import { CODE_NOT_SENT, parseData, rejectText, sleep } from '../util.js';
import { createLog } from '../log.js';
import { game } from '../game.js';
import { l10n, gameData } from '../game-api.js';
import { netApi } from '../net.js';
import { createDailyLedger } from '../daily-stats.js';
import { storage } from '../storage.js';
import { registerRepairCapability } from '../repair-capability.js';
import {
  durationModelSnapshot,
  hydrateDurationModel,
  noteRepairSample,
  repairSecOf,
  sampleOf,
} from './duration-model.js';

import {
  CMD_GET_QUICK_REPARE,
  CMD_ARMY_HEAL_LIST,
  CMD_GET_CROSS_HOSPITAL_QUEUES,
  CMD_ARMY_CROSS_HEAL,
  CMD_ORDER_QUEUE_ING_DONE,
  CMD_ORDER_QUEUE_SPEED_UP,
  CMD_SPEEDUP_CROSS_GOLD,
  CMD_ITEM_USE,
  CMD_AVA_ASK,
  CMD_AVA_CURE,
  CMD_AVA_SPEED,
  CMD_TM_ASK,
  CMD_TM_CURE,
  CMD_TM_SPEED,
  CMD_MASTER_ASK,
  CMD_MASTER_CURE,
  CMD_MASTER_SPEED,
  CMD_LEGEND_ASK,
  CMD_LEGEND_CURE,
  CMD_LEGEND_SPEED,
  PUSH_ORDER_QUEUES,
  PUSH_CROSS_QUEUE_ADD,
  PUSH_AVA_HOSPITAL_CHANGE,
  PUSH_TM_HOSPITAL_CHANGE,
  PUSH_MASTER_HOSPITAL_CHANGE,
  PUSH_LEGEND_HOSPITAL_CHANGE,
} from './constants.js';
// 领域模型（P1 拆出，纯判据无副作用；本文件保留同名导出以满足既有单测口径）
import { classifyUnit } from './model/classify.js';
import {
  estimateGold,
  estimateAvaGold,
  hospitalGoldCost,
  parseHospitalPrice,
  speedItemNum,
  parseRepairCost,
  parseResourceShort,
  affordableUnits,
  affordablePrefix,
  parseQuota,
} from '../repair-math.js';
import {
  pickAvaMode,
  csbDeadlineSec as deadlineOf,
  csbOpen,
  csbClosingSoon,
} from './model/gates.js';
import { normalize } from './model/schema.js';
import {
  avaEntries,
  baseRepairEntries,
  baseWaitEntries,
  csbRepairEntries,
  csbWaitEntries,
  mergeOpenedRepair,
  sumLeft,
} from './model/entries.js';
import { FP_FAMILY, HEAL_LANES, ITEM_SPEED_KINDS, KIND, LOCAL_SYNC_KINDS } from './model/kinds.js';
import {
  addReportMaterials,
  addReportQueues,
  settleReportRepaired,
  speedQueueIds,
} from './model/report.js';
import { makeBudget } from './venues/shared.js';
import { planBase } from './venues/base.js';
import { planCsb } from './venues/csb.js';
import { planAva } from './venues/ava.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=QUICK-REPAIR） */
const log = createLog('QUICK-REPAIR');

/** 发包异常日志模板（多处以 act.cmd 复用的同一条） */
const SEND_THREW = 'cmd %d send threw: %s';

/**
 * 无双模式 → {ask,cure,speed} 命令三件套（顺序映射表，判定在 avaModeNow）。
 * @type {Object<string, {ask:number, cure:number, speed:number}>}
 */
const AVA_MODE_CMDS = {
  ava: { ask: CMD_AVA_ASK, cure: CMD_AVA_CURE, speed: CMD_AVA_SPEED },
  tm: { ask: CMD_TM_ASK, cure: CMD_TM_CURE, speed: CMD_TM_SPEED },
  master: { ask: CMD_MASTER_ASK, cure: CMD_MASTER_CURE, speed: CMD_MASTER_SPEED },
  legend: { ask: CMD_LEGEND_ASK, cure: CMD_LEGEND_CURE, speed: CMD_LEGEND_SPEED },
};

/**
 * 无双钻石倍率 DATACONFIG 键（源码 getAvaCureGoldByTime 逐字：NewCAB 1663543 / TM 1663622 /
 * Master 168036 / Legend 1670027；取不到按 1，与源码 `||1` 同口径）。
 * @type {Object<string, number>}
 */
const AVA_GOLD_CFG = { ava: 1663543, tm: 1663622, master: 168036, legend: 1670027 };

/** @type {number} 无双医院加速道具 ITEM 专行 id（竞品 B/源码 setCDItem(ItemType.HospitalSpeedItem) 在 AVA 域仅此一行） */
const AVA_HOSPITAL_SPEED_ITEM = 15100046;

/**
 * @type {number} DATACONFIG 键 useItem_num（实测值 10000）：单次使用道具枚数上限。
 * 医院 815 的枚数上限**只取该键**——ITEM 行 `use_max=1` 是背包「使用」按钮的单次上限，不约束医院面板的 N 枚同发
 * （真人 amount=9/43 均 s=0 落地，见头部 815 实证）。无双 6312 无同量样本，仍按源码口径 `use_max || cfg(18002)`。
 */
const CFG_ITEM_SPEED_USE_MAX = 18002;

/** @type {string} FunctionKey.cross_server_battle_hospital 值串（成员名与值串同字，GameDefine 实证） */
const FUNC_KEY_CROSS_BATTLE_HOSPITAL = 'cross_server_battle_hospital';

// AVA_MODE_PUSH 聚合表未使用（run 期直接 ctx.on.push 四个 PUSH_* 周flag，不需要模式→push 映射）。
//   ava→21203 / tm→21211 / master→21465 / legend→21562（与上行同名同值，备查）。

/** @type {number} ItemType.HospitalSpeedItem（ITEM 表 type 列）：医院加速道具 */
const ITEM_TYPE_HOSPITAL_SPEED = 12;

// GameDefine.ArmyType 三值（Land:101 / Sea:201 / Air:301）——本 feat 不拆军种发包（全量加速不带 armyType），仅备查。

/** @type {number} 本地伤兵队列在 OrderQueues 里的 type 值（源码 getOrderQueuesByType(1)） */
const ORDER_TYPE_HEAL = 1;

/** @type {number} DATACONFIG 键：职业钻石加速每分钟单价（源码 getProfessionCDGold，仅备查/非医院口径） */
const CFG_GOLD_PER_MIN = 61017;

/**
 * @type {number} DATACONFIG 键：医院钻石价目 `A|B|C`（源码 getCDGold 内 `_price_*_Hospital`，o=true 时取此表）。
 * 本地/跨服走阶梯（封顶 1000），无双走线性 p·C（不封顶）再×模式倍率。取不到（空/全 0）=无从判定、钻石分支跳过。
 */
const CFG_HOSPITAL_PRICE = 5031;

/** @type {number} 心跳兜底巡检间隔下限（毫秒）；面板 pollIntervalSec 小于此值也按本值走。
 *  无抑制时钟：节拍只由 push 边沿（kick）+ 本慢心跳驱动，新伤兵即时由 push 放行、丢推最坏等一个心跳。 */
const IDLE_TICK_MS = 1000 * 60;

/**
 * 治疗批量（220/1427）被服务器整批拒绝时的固定错误码：`param error`。
 * 原子批量里只要混入一个无效/空槽（客户端 OrderQueues 滞后产生的陈旧幻影），整批都会被此码拒绝，
 * 连累同批本可修的伤兵（偶发漏修）。据此码触发「逐 id 单发隔离」与确认幻影的延长抑制。
 */
const ERR_PARAM_HEAL = 'common_159995';

/** @type {number} 一轮内连发多包时的间隔（毫秒），避免同一宏任务撞车 */
const INTER_SEND_MS = 1000;

/** @type {number} 连续被服务器拒绝多少次后退巡检档 */
const REJECT_STREAK_LIMIT = 3;

/**
 * 内置调优常量（面板不出这些项）
 * @type {{csbClosingSoonSec:number}}
 */
const cfg = {
  /** 战场抢修车间关闸前优先窗口（秒）：剩余时间进入该阈值即把抢修车间排到决策最前 */
  csbClosingSoonSec: 600,
};

/** 钻石日上限日账（服务器日界归日）：键 'goldSpent' = 当日已花钻石估算值 */
const goldLedger = createDailyLedger('pocketcc.daily.quickRepair', { seenCap: 0 });

/** @type {object} 规划配置（quickRepair 经 configure 灌入；未启用时也可能由 registry 开机全量灌默认值） */
var serviceCfg = normalize({});

/** @type {object|null} 网络底座（pocketcc.net 具名导出；ensureDeps 惰性 install） */
var net = null;
/** @type {boolean} 游戏依赖是否已解析（net/DataCenter/GameTools）；失败不缓存，下次调用重试 */
var depsReady = false;

/** @type {object|null} DataCenter.DATA（UserData / ServerTime 只读入口） */
var dataCenter = null;
/** @type {object|null} GameTools（getDataConfigData 读钻石加速每分钟费率 61017） */
var gameTools = null;
/** @type {object|null} CrossUtils 静态判据（isNewCAB/isTMServer/isMasterMatch/isTeamLegendServer）；软依赖，缺失=无双分支整体禁用 */
var crossUtils = null;

/** @type {number} 战备坞 execute() 等待一拍完成的上限（毫秒）；超时按未确认返回，不阻塞 UI */
const EXEC_WAIT_MS = 20000;

/** @type {Promise<*>} pass 串行队列：自动循环与战备坞按需执行共用一条执行链，任一时刻只有一拍在跑 */
var passChain = Promise.resolve();
/** @type {function():boolean|null} 当前拍存活谓词（自动循环传 reactor alive；按需执行恒真） */
var currentAlive = null;
/** @type {function():AbortSignal|null} 当前拍取消信号提供者（按需执行无信号） */
var currentSignal = function () {
  return null;
};
/** @type {object|null} 当前拍的战备坞按军种执行意图（null=自动循环，钻石花销照常记日账） */
var currentIntent = null;
/**
 * @type {object|null} 当前拍的实际消耗报告容器（仅战备坞 execute 传入；自动循环为 null）。
 * 统计口径：开修台数=成功发出去的治疗队列数；材料=开修发包前后资源余额差值（实扣）；
 * 道具枚数=实发 body 枚数；钻石=客户端价目估价（唯一可得口径，报告里以 ≈ 标注）。
 */
var currentReport = null;
/**
 * @type {Array<{id:string, armyId:number, arm:string, tier:string, estSec:number}>|null}
 * 当前拍真正发出成功的跨服开修队列（1427 实际发送 id ∩ 计划 opened 条目）。
 * 跨服 1427 应答不带队列回灌（对比本地 UpdateOrderQueues），新开修队列只能靠 1426 重读看到；
 * 同拍补读失败时按这里的预估时长兜底合成在修条目，否则新队列在加速段不可见 = 白等一个长条。
 */
var currentOpenedCsb = null;

/**
 * 当前是否存活：拍内用调用方谓词（feat 暂停即中止在飞流程），拍外（只读挂靠）恒真。
 * @returns {boolean}
 */
function aliveFn() {
  return currentAlive ? currentAlive() : true;
}

/**
 * 解析游戏依赖（幂等；只在成功时缓存）。feat 的 install 与句柄的 read/execute 共用。
 * @returns {boolean} net/DataCenter.DATA/GameTools 是否齐备
 */
function ensureDeps() {
  if (depsReady) return true;
  var n = netApi;
  if (n && n.install()) net = n;
  else net = null;
  try {
    var dcMod = game.get('DataCenter');
    dataCenter = (dcMod && dcMod.DATA) || null;
  } catch (e) {
    dataCenter = null;
  }
  try {
    var gtMod = game.get('GameTools');
    gameTools = (gtMod && gtMod.default) || gtMod || null;
  } catch (e) {
    gameTools = null;
  }
  depsReady =
    !!net && !!dataCenter && !!gameTools && typeof gameTools.getDataConfigData === 'function';
  if (!depsReady) {
    dataCenter = null;
    gameTools = null;
  }
  return depsReady;
}

/** @type {Object<string,number>} 在途令牌表：`动作名|去重令牌` → Infinity（无 TTL，仅由 prunePendingByExit 在目标 state 退出权威读时删除） */
var sentFp = Object.create(null);

/** @type {number} 连续被服务器拒绝次数；任一成功即清零 */
var rejectStreak = 0;

// ─────────────────────────── 纯判据函数（单测/对拍直接消费） ───────────────────────────

/**
 * 1785 应答 → 免费额度（普通兵 + 雷神族按海陆空分档）。
 * @param {object|null} info 1785 应答载荷
 * @returns {{ok:boolean, commonMax:number, commonUse:number, commonFreeLeft:number, thorMax:number, thorUse:number, thorFreeLeft:number, landThorFreeLeft:number, navyThorFreeLeft:number, airThorFreeLeft:number, groupNum:Object<number,number>}|null}
 */
function quickFields(info) {
  return parseQuota(info);
}

/**
 * 待修条目 → 去重令牌集（治疗族 lw/cw/aw 的确认清除集）：令牌由 entries.js 统一产出，
 * 这里只做投影，不再各场地各写一遍队列形态。
 * @param {Array<{key:string}>} entries 待修条目
 * @returns {Set<string>}
 */
function tokenSet(entries) {
  var s = new Set();
  for (var i = 0; i < entries.length; i++) s.add(entries[i].key);
  return s;
}

/**
 * 在修条目 → id 集（加速族 lr/cr/ar 的确认清除集）。
 * @param {Array<{id:string}>} entries 在修条目
 * @returns {Set<string>}
 */
function idSet(entries) {
  var s = new Set();
  for (var i = 0; i < entries.length; i++) s.add(entries[i].id);
  return s;
}

/**
 * 一拍决策：三个场地（基地 / 战场抢修车间 / 无双）各自产修理+加速动作，累加进同一容器。
 * 纯判据、无副作用；去重与发包在 execAction。共享一份钻石/道具预算投影（同拍累计扣减防超支）。
 * 决策顺序：默认 基地 → 抢修车间 → 无双；抢修车间关闸前（deadline ≤ 阈值）置顶，先加速避免随关闸损毁。
 * @param {object} snap 快照（baseWait/baseRepair/csbWait/csbRepair/avaWait/avaRepair/…）
 * @param {{armyId:number, speed:string|null, speedMax?:number, healMax?:number}} [intent] 战备坞按军种执行意图：
 *   只碰该 armyId 的队列、绕过维修矩阵；healMax/speedMax 与计划展示的 take 对齐
 * @returns {{actions:Array, reasons:Array<string>}}
 */
function planActions(snap, intent) {
  var m = snap.mcfg || normalize({});
  var actions = [];
  var reasons = [];
  var budget = makeBudget(snap, intent);
  // 战备坞意图的共享开修额度：多个场地共用一个 healLeft，避免每个场地各修满一遍
  var scope = intent
    ? Object.assign(
        {
          healLeft: intent.healMax == null ? Infinity : Math.max(0, Number(intent.healMax) || 0),
        },
        intent,
      )
    : null;
  var order = snap.csbClosingSoon ? ['csb', 'base', 'ava'] : ['base', 'csb', 'ava'];
  if (snap.csbClosingSoon) reasons.push('csb closing soon → prioritized');
  for (var i = 0; i < order.length; i++) {
    var venue = order[i];
    if (venue === 'base') planBase(snap, m, budget, actions, reasons, scope);
    else if (venue === 'csb') planCsb(snap, m, budget, actions, reasons, scope);
    else if (snap.avaMode)
      planAva(snap, m, AVA_MODE_CMDS[snap.avaMode], budget, actions, reasons, scope);
  }
  return { actions: actions, reasons: reasons };
}

/**
 * 同域钻石加速是否已在本拍排入全量完成动作（纯查询，供单测/对拍断言）。
 * @param {Array<object>} actions 已规划动作
 * @param {boolean} cross 目标域是否跨服
 * @returns {boolean}
 */
function goldPlannedFor(actions, cross) {
  var want = cross ? KIND.SPEED_GOLD_CSB : KIND.SPEED_GOLD_BASE;
  for (var i = 0; i < actions.length; i++) {
    if (actions[i].kind === want) return true;
  }
  return false;
}

/**
 * 下拍择时（无抑制时钟、去勤扫）：无论忙闲一律返回慢心跳（只靠 push 边沿即时、心跳兜底丢推）；
 * 连续被拒达阈时×2（保留退避）。snap 保留形参但不再参与判定（免为「有没有活」再花一发读）。
 * @param {object} [snap] 快照（当前忽略，兼容调用方形态）
 * @param {object} m 归一后的模块配置
 * @param {number} streak 当前连续被拒次数
 * @returns {number} 毫秒
 */
function nextDelayMs(snap, m, streak) {
  var idle = Math.max(IDLE_TICK_MS, (m.pollIntervalSec || 60) * 1000);
  return streak >= REJECT_STREAK_LIMIT ? idle * 2 : idle;
}

// ─────────────────────────── 游戏态只读访问（try/catch 降级） ───────────────────────────

/**
 * UserData 只读入口（现读不缓存：切图/进战场时 UserData 被整体替换，缓存会读到过期队列）。
 * @returns {object|null} dataCenter 未就绪/取不到返回 null
 */
function userData() {
  try {
    return (dataCenter && dataCenter.UserData) || null;
  } catch (e) {
    return null;
  }
}

/**
 * 本地伤兵队列（只读）。优先走游戏 `UserData.getOrderQueuesByType(1)`（源码同款口径），
 * 方法缺失时回退直读 `UserData.OrderQueues` 数组（条目层仍按 type===1 过滤）。
 * @returns {Array<object>|null} 拿不到返回 null（本轮不发任何写动作）
 */
function healQueues() {
  var u = userData();
  if (!u) return null;
  try {
    if (typeof u.getOrderQueuesByType === 'function') {
      var qs = u.getOrderQueuesByType(ORDER_TYPE_HEAL);
      if (Array.isArray(qs)) return qs;
    }
  } catch (e) {}
  try {
    var arr = u.OrderQueues;
    return Array.isArray(arr) ? arr : null;
  } catch (e) {
    return null;
  }
}

/**
 * 每一拍的分类解析器（带缓存）：orderId/部队 uuid → {arm,tier,exact,level,armyId}。
 * 同一部队在一拍里会被等待/在修/多场地反复查询，缓存避免重复走 getArmyByArmyUuid；
 * 部队对象取不到时 classifyUnit 按「陆·普通」兜底（战场抢修车间在 entries 层另按雷神兜底）。
 * level = 实例 Data.level（单兵维修时长只和等级相关，四级预估按等级取学习值/8h 默认）。
 * @returns {function(string):{arm:string,tier:string,exact:boolean,level:number,armyId:number}}
 */
function unitResolver() {
  var u = userData();
  var cache = Object.create(null);
  return function (orderId) {
    var k = orderId == null ? '' : String(orderId);
    if (k in cache) return cache[k];
    var army = null;
    if (u && typeof u.getArmyByArmyUuid === 'function') {
      try {
        army = u.getArmyByArmyUuid(k);
      } catch (e) {
        army = null;
      }
    }
    var c = classifyUnit(army);
    // 战备坞补员试算需要把队列归到 ARMY 规格；entries 不消费该字段，分类口径不变。
    c.armyId = army ? Number(army.ArmyId || (army.Data && army.Data.armyId)) || 0 : 0;
    c.level = army && army.Data ? Math.max(0, Number(army.Data.level) || 0) : 0;
    // 逐台修理材料原串（普通兵为空串、雷神吃材料）：entries 透传，医院聚合按规格预估材料。
    c.repairCost = army && army.Data ? String(army.Data.repair_cost || '') : '';
    cache[k] = c;
    return c;
  };
}

/** @type {string} 待修时长模型落盘键（data blob；跨页面刷新保留 k 与整队时长样本） */
const DURATION_MODEL_KEY = 'pocketcc.repair.durationModel';

/** @type {boolean} 时长模型是否已发起懒加载（读失败不重试，与日账同口径：读不到≠没有） */
let durationModelLoaded = false;

/** 懒回灌时长模型（失败只影响预估精度，不阻塞维修） */
function loadDurationModel() {
  if (durationModelLoaded) return;
  durationModelLoaded = true;
  Promise.resolve(storage.data.get(DURATION_MODEL_KEY))
    .then(hydrateDurationModel)
    .catch(function (e) {
      log.debug('repair duration model load skipped: %s', e && e.message);
    });
}

/** 落盘时长模型（样本/系数变化时才调用；失败只 warn） */
function persistDurationModel() {
  Promise.resolve(storage.data.set(DURATION_MODEL_KEY, durationModelSnapshot())).catch(
    function (e) {
      log.warn('repair duration model save failed: %s', e && e.message);
    },
  );
}

/**
 * 待修时长三级预估器（entries 的 est 回调）：
 *   1. 服务端 durationTime（权威值）
 *   2. 同等级已学单兵时长（等级口径，跨军种/雷神共用）
 *   3. 未学到的等级按 8h 兜底；等级未知 → null（不猜，不进加速链）
 * @returns {function(object, object):({sec:number,src:string}|null)}
 */
function waitEstimator() {
  return function (unit, q) {
    var dt = Number(q && q.durationTime) || 0;
    if (dt > 0) return { sec: dt, src: 'server' };
    var lv = Number(unit && unit.level) || 0;
    if (!(lv > 0)) return null;
    var learned = sampleOf(lv);
    return { sec: repairSecOf(lv), src: learned > 0 ? 'learned' : 'default' };
  };
}

/**
 * 从队列数组学单兵维修时长（本地 220 / 无双 6310 的 `durationTime`，仅取正值）。
 * @param {Array<object>|null} list 队列数组（orderId 为部队 uuid）
 * @param {function(string):object} unitOf 分类解析器
 * @returns {boolean} 是否产生了需要落盘的变化
 */
function learnQueueDurations(list, unitOf) {
  if (!Array.isArray(list)) return false;
  var changed = false;
  for (var i = 0; i < list.length; i++) {
    var q = list[i];
    if (!q || typeof q !== 'object') continue;
    var dt = Number(q.durationTime) || 0;
    if (!(dt > 0)) continue;
    var orderId = q.orderId == null ? '' : String(q.orderId);
    if (!orderId || orderId === '0') continue;
    var u = unitOf(orderId);
    if (noteRepairSample(u.level, dt)) changed = true;
  }
  return changed;
}

/**
 * 从跨服 1426 队列学单兵维修时长：st>0 的开修队列 `et-st` 即整段时长
 * （源码 warpBattleFieldQueueData：durationTime = st===0 ? -1 : et-st）。
 * @param {object|null} data 1426 应答载荷
 * @param {function(string):object} unitOf 分类解析器
 * @returns {boolean} 是否产生了需要落盘的变化
 */
function learnCrossDurations(data, unitOf) {
  var qs = data && data.queues;
  if (!Array.isArray(qs)) return false;
  var changed = false;
  for (var i = 0; i < qs.length; i++) {
    var q = qs[i];
    if (!q || typeof q !== 'object') continue;
    var st = Number(q.st) || 0;
    if (!(st > 0)) continue;
    var dur = Number(q.durationTime) || 0;
    if (!(dur > 0)) dur = (Number(q.et) || 0) - st;
    if (!(dur > 0)) continue;
    var army = q.army == null ? '' : String(q.army);
    if (!army) continue;
    var u = unitOf(army);
    if (noteRepairSample(u.level, dur)) changed = true;
  }
  return changed;
}

/**
 * 医院队列按 ARMY 规格聚合（只读投影，供战备坞 P4 试算）：
 * wait=待修数（含时长未知的）、waitList=待修整队时长预估升序（秒，四级预估；未知不进表、只计 waitUnknown）、
 * repairing=在修数、leftList=在修剩余秒升序。三场地（本地/跨服/无双）统一从 entries 聚合，
 * 拿不到部队对象（armyId=0）的队列不归任何规格（不猜）。
 * 材料预估：仅对「时长已知（会进入 waitList、可被开修+加速链选中）」的待修条目累加逐台 repair_cost，
 * 并记 materialWait=这些条目数（同一规格逐台材料一致，渠道按 healTake/materialWait 折算）。
 * 全部条目都无材料时不出 material/materialWait 字段（保持既有桶形状不变）。
 * @param {Array<object>} waitEntries 待修条目（可带 estSec/repairCost）
 * @param {Array<object>} repairEntries 在修条目（带 left）
 * @returns {Object<number,{wait:number,waitList:number[],waitUnknown:number,repairing:number,leftList:number[],leftSec:number,materialWait?:number,material?:Object<string,number>}>}
 */
function hospitalByArmy(waitEntries, repairEntries) {
  var out = Object.create(null);
  var bucket = function (id) {
    var b = out[id];
    if (!b)
      b = out[id] = {
        wait: 0,
        waitList: [],
        waitUnknown: 0,
        repairing: 0,
        leftList: [],
        leftSec: 0,
      };
    return b;
  };
  var waits = Array.isArray(waitEntries) ? waitEntries : [];
  for (var i = 0; i < waits.length; i++) {
    var w = waits[i];
    if (!w || typeof w !== 'object') continue;
    var wid = Number(w.armyId) || 0;
    if (!(wid > 0)) continue;
    var wb = bucket(wid);
    wb.wait++;
    var est = Number(w.estSec) || 0;
    if (est > 0) {
      wb.waitList.push(est);
      wb._estN = (wb._estN || 0) + 1;
      var costs = parseRepairCost(w.repairCost);
      for (var ci = 0; ci < costs.length; ci++) {
        var rid = String(costs[ci].resId);
        if (!wb._mat) wb._mat = Object.create(null);
        wb._mat[rid] = (wb._mat[rid] || 0) + costs[ci].amount;
      }
    } else wb.waitUnknown++;
  }
  var rs = Array.isArray(repairEntries) ? repairEntries : [];
  for (var j = 0; j < rs.length; j++) {
    var r = rs[j];
    if (!r || typeof r !== 'object') continue;
    var rid2 = Number(r.armyId) || 0;
    if (!(rid2 > 0)) continue;
    var rb = bucket(rid2);
    rb.repairing++;
    var left = Math.max(0, Number(r.left) || 0);
    rb.leftList.push(left);
    if (left > 0) rb.leftSec += left;
  }
  Object.keys(out).forEach(function (id) {
    var b = out[id];
    b.leftList.sort(function (a, c) {
      return a - c;
    });
    b.waitList.sort(function (a, c) {
      return a - c;
    });
    if (b._mat) {
      b.material = Object.assign({}, b._mat);
      b.materialWait = b._estN || 0;
    }
    delete b._estN;
    delete b._mat;
  });
  return out;
}

/** @returns {number} 钻石余额（UserData.Resource.Gold）；取不到 0（=钻石分支因余额不足自然跳过） */
function goldBalance() {
  try {
    var r = userData().Resource;
    return Number(r && r.Gold) || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * @returns {number|null} 钻石原值余额（不经「钻石日上限」钳制；战备坞按军种执行无预算用）；读不到 null
 */
function rawGoldBalance() {
  try {
    var r = userData().Resource;
    if (!r) return null;
    var n = Number(r.Gold);
    return Number.isFinite(n) ? n : null;
  } catch (e) {
    return null;
  }
}

/**
 * ITEM 表 type=12 的候选道具 id 集（源码 SpeedCDPanel.setCDItem → getTableIdByKeyValue(ITEM,'type',12)）。
 * @returns {number[]}
 */
function hospitalSpeedItemIds() {
  try {
    var rows = l10n.tableRows(ITEM_TABLE_SEMANTIC);
    if (Array.isArray(rows) && rows.length) {
      var out = [];
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (r && Number(r.type) === ITEM_TYPE_HOSPITAL_SPEED && Number(r.id) > 0) {
          out.push(Number(r.id));
        }
      }
      if (out.length) return out;
    }
  } catch (e) {}
  return [];
}

/** @type {string} ITEM 表语义名（l10n.tableRow/tableRows 的键） */
const ITEM_TABLE_SEMANTIC = 'item';

/**
 * 道具加速元数据（ITEM 行）：`para1`=单枚缩短秒数（510002=28800）、`use_max`=背包「使用」按钮的单次上限、
 * `name`=l10n 解析后的展示名（表行不可用/无名字串时为空）。
 * 表行不可用（符号漂移/缺行）时数值两项皆 0，调用方自行降级。
 * @param {number} itemId 道具 id
 * @returns {{secPerUse:number, useMaxRow:number, name:string}}
 */
function itemSpeedRow(itemId) {
  var out = { secPerUse: 0, useMaxRow: 0, name: '' };
  try {
    var row = l10n.tableRow(ITEM_TABLE_SEMANTIC, itemId);
    if (row) {
      out.secPerUse = Number(row.para1) || 0;
      out.useMaxRow = Number(row.use_max) || 0;
      if (row.name) out.name = String(l10n.text(String(row.name)) || '');
    }
  } catch (e) {}
  return out;
}

/**
 * 普通医院加速道具候选：ITEM type=12 中持有量>0 且 `para1` 可解的全部行。
 * 与训练道具池（core/acl/camp.js trainSpeedItem）同口径——单一类型无法覆盖全部场景：
 * 5min/1h/8h 三种粒度并存时，短批次用 5min 不浪费，长批次必须切到 8h。
 * @returns {Array<{itemId:number, amount:number, secPerUse:number, useMax:number}>}
 */
function hospitalSpeedItemCandidates() {
  var out = [];
  var ids = hospitalSpeedItemIds();
  var useMax = cfgItemSpeedUseMax();
  for (var i = 0; i < ids.length; i++) {
    var amount = 0;
    try {
      amount = Number(gameData.itemAmount(ids[i])) || 0;
    } catch (e) {}
    if (!(amount > 0)) continue;
    var row = itemSpeedRow(ids[i]);
    if (!(row.secPerUse > 0)) continue;
    out.push({
      itemId: ids[i],
      amount: amount,
      secPerUse: row.secPerUse,
      useMax: useMax,
      name: row.name,
    });
  }
  return out;
}

/**
 * 单次道具枚数上限（DATACONFIG 18002 useItem_num，实测 10000）；取不到返回 0=不设限。
 * @returns {number}
 */
function cfgItemSpeedUseMax() {
  try {
    return Number(gameTools && gameTools.getDataConfigData(CFG_ITEM_SPEED_USE_MAX)) || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 普通医院加速道具持有视图：`items` 下发全部候选供按批次选型；
 * 顶层字段为默认池——取「单枚秒数 × 持有量」最大者（覆盖量最大），
 * 不再按枚数最多挑（2767 枚 5min 覆盖 230h，远小于 1763 枚 8h 的 14,104h）。
 * 上限只取 cfg(18002)——ITEM 行 `use_max=1` 是背包单次上限，不约束医院 815 的多枚同发（实证见头部）。
 * @returns {{itemId:number, amount:number, usable:number, secPerUse:number, useMax:number, items:Array<object>}|null} 无候选返回 null
 */
function hospitalSpeedItemInfo() {
  var items = hospitalSpeedItemCandidates();
  if (!items.length) return null;
  var best = null;
  var bestCover = -1;
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    var cover = it.secPerUse * it.amount;
    if (
      !best ||
      cover > bestCover ||
      (cover === bestCover &&
        (it.secPerUse > best.secPerUse ||
          (it.secPerUse === best.secPerUse && it.itemId < best.itemId)))
    ) {
      best = it;
      bestCover = cover;
    }
  }
  return {
    itemId: best.itemId,
    amount: best.amount,
    usable: best.amount,
    secPerUse: best.secPerUse,
    useMax: best.useMax,
    name: best.name,
    items: items,
  };
}

/**
 * 钻石加速每分钟单价（DATACONFIG 61017，职业口径，仅备查/估价展示；医院三场地不再用它）。
 * @returns {number} 取不到返回 0
 */
function goldRatePerMin() {
  try {
    return Number(gameTools && gameTools.getDataConfigData(CFG_GOLD_PER_MIN)) || 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 医院钻石价目表（DATACONFIG 5031 `A|B|C`，源码 getCDGold 医院口径的真正费率）。
 * 走 GameTools.getDataConfigData 取原串再 parseHospitalPrice 拆分；取不到/不可解返回 null（=钻石分支跳过，fail-closed）。
 * @returns {{a:number,b:number,c:number}|null}
 */
function hospitalPrice() {
  try {
    return parseHospitalPrice(gameTools && gameTools.getDataConfigData(CFG_HOSPITAL_PRICE));
  } catch (e) {
    return null;
  }
}

/**
 * CrossUtils 惰性解析（软依赖：首次启用可能尚未被 __require 填充，失败不落永久缓存，
 * 每拍重试可自愈；解析成功后模块对象稳定，后续不再走 game.get）。同 battleFieldHospitalOpen 的每拍实时口径。
 * @returns {object|null} 含 isNewCAB 静态判据的模块对象
 */
function resolveCrossUtils() {
  if (crossUtils) return crossUtils;
  var cuMod = game.get('CrossUtils');
  if (cuMod && typeof cuMod.isNewCAB === 'function') crossUtils = cuMod;
  else if (cuMod && cuMod.default && typeof cuMod.default.isNewCAB === 'function')
    crossUtils = cuMod.default;
  return crossUtils;
}

/**
 * 当前无双模式（只读探测 CrossUtils 四判据，逐判据 try/catch，单点抛错不影响其余）。
 * @returns {string|null} 'ava'|'tm'|'master'|'legend'|null（null=不在无双战场/符号缺失）
 */
function avaModeNow() {
  var cu = resolveCrossUtils();
  if (!cu) return null;
  var flags = { isNewCAB: false, isTM: false, isMaster: false, isLegend: false };
  try {
    flags.isNewCAB = !!cu.isNewCAB();
  } catch (e) {}
  try {
    flags.isTM = !!cu.isTMServer();
  } catch (e) {}
  try {
    flags.isMaster = !!cu.isMasterMatch();
  } catch (e) {}
  try {
    flags.isLegend = !!cu.isTeamLegendServer();
  } catch (e) {}
  return pickAvaMode(flags);
}

/**
 * 无双钻石倍率（模式对应 DATACONFIG 键；取不到按 1，同源码 `||1`）。
 * @param {string} mode avaModeNow 产出的模式名
 * @returns {number}
 */
function avaGoldMultOf(mode) {
  var key = AVA_GOLD_CFG[mode];
  if (!key) return 1;
  try {
    return Number(gameTools && gameTools.getDataConfigData(key)) || 1;
  } catch (e) {
    return 1;
  }
}

/**
 * 无双医院加速道具持有视图（专行 15100046：持有量走 gameData.itemAmount，secPerUse/useMax 查 ITEM 表行，
 * use_max 缺行时回退 DATACONFIG 18002，同竞品 B）。不要求行 type=12：即便表列漂移，服务器才是持有与可用的真相。
 * @returns {{itemId:number, amount:number, secPerUse:number, useMax:number}|null} 背包无持有返回 null
 */
function avaSpeedItemInfo() {
  var amount = 0;
  try {
    amount = Number(gameData.itemAmount(AVA_HOSPITAL_SPEED_ITEM)) || 0;
  } catch (e) {}
  if (!(amount > 0)) return null;
  var row = itemSpeedRow(AVA_HOSPITAL_SPEED_ITEM);
  var secPerUse = row.secPerUse;
  var useMax = row.useMaxRow || cfgItemSpeedUseMax();
  return {
    itemId: AVA_HOSPITAL_SPEED_ITEM,
    amount: amount,
    secPerUse: secPerUse,
    useMax: useMax,
    name: row.name,
  };
}

/**
 * 「战场抢修车间」是否开启（1426 族门控，源码锚点 WareHouseControllerNew.isBattleFieldHospitalValid：
 * FunctionOn(cross_server_battle_hospital) 且战场 HospitalEndTime 窗口未到期）。优先借游戏自带权威判据，
 * 符号不可用时降级只查功能开关（gameData.functionOnValue 三态）；两者都取不到回 true（无从判定=照旧轮询，
 * 宁多读一笔不漏修）。
 * @returns {boolean}
 */
/**
 * 战场抢修车间开窗的关闸时刻（epoch 秒）：战场模型 HospitalEndTime / CQ25 stormData 二者取有值者。
 * @returns {number} 0=判据缺失
 */
function csbEndTime() {
  var et = 0;
  try {
    var w = game.get('WorldMapCrossServerModel');
    var M =
      w && (w.WorldMapCrossServerModel || w.default) ? w.WorldMapCrossServerModel || w.default : w;
    var inst = M && (M.instance || M);
    et = Number(inst && inst.HospitalEndTime) || 0;
  } catch (e) {}
  if (!(et > 0)) {
    try {
      var q = game.get('CQ25Controller');
      var Q = q && (q.CQ25Controller || q.default) ? q.CQ25Controller || q.default : q;
      var one = Q && typeof Q.getInstance === 'function' ? Q.getInstance() : Q && (Q.instance || Q);
      var storm = one && one.stormData;
      et = Number(storm && storm.HospitalEndTime) || 0;
    } catch (e) {}
  }
  return et;
}

/**
 * 「战场抢修车间」开窗判定（1426 族门控，源码锚点 WareHouseControllerNew.isBattleFieldHospitalValid）：
 * 优先借游戏自带权威判据；符号不可用时按 FunctionOn(cross_server_battle_hospital) + HospitalEndTime 窗口
 * （csbOpen：功能开关关 → 关；窗口到期 → 关；判据缺失 → 开，宁多读一笔不漏修）。
 * deadline 同时供「关闸前优先加速」排序（csbClosingSoon）。
 * @returns {{open:boolean, deadline:number, closingSoon:boolean}}
 */
function csbGate() {
  var serverTime = gameData.serverTime ? gameData.serverTime() : 0;
  var et = csbEndTime();
  var deadline = deadlineOf(et, serverTime);
  var open = null;
  try {
    var m = game.get('WareHouseControllerNew');
    var C =
      m && (m.WareHouseControllerNew || m.default) ? m.WareHouseControllerNew || m.default : m;
    var inst = C && typeof C.isBattleFieldHospitalValid === 'function' ? C : C && C.instance;
    if (inst && typeof inst.isBattleFieldHospitalValid === 'function') {
      open = !!inst.isBattleFieldHospitalValid();
    }
  } catch (e) {}
  if (open === null) {
    var fo = null;
    try {
      fo = gameData.functionOnValue(FUNC_KEY_CROSS_BATTLE_HOSPITAL);
    } catch (e) {}
    open = csbOpen(fo, et, serverTime);
  }
  return {
    open: open,
    deadline: deadline,
    closingSoon: csbClosingSoon(deadline, cfg.csbClosingSoonSec),
  };
}

// ─────────────────────────── 在途令牌（无抑制时钟） ───────────────────────────

/**
 * 在途令牌是否仍在途（无 TTL：钻石/治疗线仅当 prunePendingByExit 观测到其目标 state 退出权威读后才删除；
 * 道具线经应答后一次权威队列读由 prunePendingConfirmed 放行）。
 * @param {string} k 指纹键（`动作名|去重令牌`）
 * @returns {boolean}
 */
function isPending(k) {
  return k in sentFp;
}

/**
 * 登记在途令牌：逐令牌动作登记实际发送的去重令牌，全量动作登记该域活跃令牌集（act.pendingTokens）。
 * 钻石/治疗线值恒 Infinity（永不到期，待 state 退出遗忘）；道具线值=应答确认时刻（读序戳，供 prunePendingConfirmed 放行）。
 * 同槽再次受伤产生新令牌→新键→即时放行，旧令牌待其 state 退出时由 prune 遗忘。
 * @param {string} key 动作名
 * @param {string[]} [tokens] 去重令牌列表
 * @param {number} [confirmedTs] 道具线应答确认时刻（Date.now()）；缺省 Infinity
 */
function markPending(key, tokens, confirmedTs) {
  if (!tokens || !tokens.length) return;
  var v = confirmedTs == null ? Infinity : confirmedTs;
  for (var i = 0; i < tokens.length; i++) sentFp[key + '|' + tokens[i]] = v;
}

/**
 * 确认清除：删除族代号 `tag` 下所有「令牌已不在当前该 state 活跃集」的在途项（目标 state 退出权威读 ⇒ 遗忘）。
 * activeSet 为 null/无 has（读失败/形态漂移）时整体不动，宁不清不误删在途令牌。
 * @param {string} tag FP_FAMILY 族代号（lw/cw/aw/lr/cr/ar）
 * @param {Set<string>} activeSet 当前该 state 的活跃令牌集
 */
function prunePendingByExit(tag, activeSet) {
  if (!tag || !activeSet || typeof activeSet.has !== 'function') return;
  for (var k in sentFp) {
    var i = k.indexOf('|');
    if (i < 0) continue;
    if (FP_FAMILY[k.slice(0, i)] !== tag) continue;
    if (!activeSet.has(k.slice(i + 1))) delete sentFp[k];
  }
}

/**
 * 确认放行（道具线）：删除族代号 `tag` 下「值为有限确认时刻且早于本次读时刻」的在途项。
 * 道具应答是权威消耗确认，但队列态刷新滞后应答一个 push（实录 40-65ms），故仅在「应答之后的一次权威队列读」
 * （snapshot 按域守卫调用）才放行，防陈旧态重排重烧时间池；确认时刻只用于读序先后，不作 TTL 抑制窗。
 * 钻石/治疗线值为 Infinity，不受本函数影响；同拍内（post-heal 二次决策）不调用，未读不放行。
 * @param {string} tag FP_FAMILY 族代号（lr/cr/ar）
 * @param {number} now 本次权威读时刻（Date.now()）
 */
function prunePendingConfirmed(tag, now) {
  for (var k in sentFp) {
    var i = k.indexOf('|');
    if (i < 0) continue;
    if (FP_FAMILY[k.slice(0, i)] !== tag) continue;
    var v = sentFp[k];
    if (v !== Infinity && v < now) delete sentFp[k];
  }
}

// ─────────────────────────── 发包 ───────────────────────────

/**
 * 判定一个失败应答是否为治疗批量的 `param error`（common_159995）。
 * 220/1427 原子批量含无效/空槽（陈旧幻影）时整批被此码拒绝。用于触发逐 id 隔离重发与幻影延长抑制。
 * @param {object|null} ret net.sendGuarded 结果（失败态）
 * @returns {boolean}
 */
function isParamErrorRet(ret) {
  return (rejectText(ret) || '').indexOf(ERR_PARAM_HEAL) >= 0;
}

/**
 * 是否为批量治疗写命令（220 ARMY_HEAL_LIST / 1427 ARMY_CROSS_HEAL）——两者都以 ids 数组批量、且原子。
 * @param {number} cmd 命令号
 * @returns {boolean}
 */
function isHealBatchCmd(cmd) {
  return cmd === CMD_ARMY_HEAL_LIST || cmd === CMD_ARMY_CROSS_HEAL;
}

/**
 * 拒绝串译文（l10n.getNetMsgText 同源，与游戏内 toast 同文案）；不可译/与原文相同返回空串。
 * 例：`resource_123001,49201.0,9297946.0` → `译: ResourceNotEnough Have 49201.0 ,Need 9297946.0`。
 * @param {object|null} ret 失败应答
 * @returns {string} '' 或 `译: <译文>`
 */
function rejectTranslation(ret) {
  var raw = rejectText(ret);
  if (!raw) return '';
  var t;
  try {
    t = l10n.net(raw);
  } catch (e) {
    t = '';
  }
  t = String(t || '').trim();
  return t && t !== String(raw).trim() ? '译: ' + t : '';
}

/**
 * 治疗/加速成功后，借用游戏官方 sanctioned 的 `UserData.UpdateOrderQueues(respQueues)` 把服务器
 * 权威队列按 id 回灌本地态（源码 `HospitalComponentNew`/`HospitalArmySelectPopup` 与竞品 B
 * `hospitalStart`/`hospitalEnd` 同款）。direct-send 原本不回写客户端 OrderQueues，已治好/已加速的
 * 槽会以陈旧“幻影”滞留显示待修，诱发下一拍重发 → common_159995；quickRepair 破例用此入口从根消除幻影
 * （不改其它 feat 的只读红线；UpdateOrderQueues 只按 id 覆盖为服务器版本，非自造增删）。符号缺失/异常静默降级。
 * @param {object} act 已成功的本地队列类动作
 * @param {object} ret net.sendGuarded 成功结果
 * @returns {boolean} 是否成功回灌（供日志；失败不改变发送结果判定）
 */
function syncLocalQueues(act, ret) {
  if (!act || !LOCAL_SYNC_KINDS[act.kind]) return false;
  var u = userData();
  if (!u || typeof u.UpdateOrderQueues !== 'function') return false;
  var d = parseData(ret && ret.data);
  var qs =
    d && Array.isArray(d.queues)
      ? d.queues
      : d && Array.isArray(d.orderQueues)
        ? d.orderQueues
        : null;
  if (!qs || !qs.length) return false;
  try {
    u.UpdateOrderQueues(qs);
    return true;
  } catch (e) {
    log.debug('UpdateOrderQueues sync failed (%s): %s', act.kind, (e && e.message) || e);
    return false;
  }
}

// ─────────────────────── 资源不足拒绝后的裁剪补发（修正二十一） ───────────────────────

/**
 * 按去重令牌读本批逐台 `repair_cost`（令牌第二段是 orderId/部队 uuid，现读 UserData 不缓存）。
 * @param {string[]} tokens 去重令牌（id#orderId#endTime / id#army#et）
 * @returns {Array<{raw:string, costs:Array<{resId:number,amount:number}>}>|null} 任一不可读返回 null
 */
function repairCostsOf(tokens) {
  var u = userData();
  if (!u || typeof u.getArmyByArmyUuid !== 'function') return null;
  var out = [];
  for (var i = 0; i < tokens.length; i++) {
    var parts = String(tokens[i]).split('#');
    var orderId = parts.length >= 2 ? parts[1] : '';
    var army = null;
    if (orderId) {
      try {
        army = u.getArmyByArmyUuid(orderId);
      } catch (e) {
        army = null;
      }
    }
    var d = army && army.Data;
    if (!d) return null;
    out.push({ raw: String(d.repair_cost || ''), costs: parseRepairCost(d.repair_cost) });
  }
  return out;
}

/**
 * 本批各资源持有量（源码 UserData.Resource.getResource 枚举口径）；任一不可判定返回 null。
 * @param {number[]} resIds 资源 id 集
 * @returns {Object<string, number>|null}
 */
function heldResources(resIds) {
  var u = userData();
  if (!u || !u.Resource || typeof u.Resource.getResource !== 'function') return null;
  var out = Object.create(null);
  for (var i = 0; i < resIds.length; i++) {
    var v;
    try {
      v = u.Resource.getResource(Number(resIds[i]));
    } catch (e) {
      v = null;
    }
    if (v == null) return null;
    v = Number(v);
    if (!Number.isFinite(v)) return null;
    out[String(resIds[i])] = v;
  }
  return out;
}

/**
 * 计算资源不足批的可负担前缀台数：
 *   - 整批 `repair_cost` 完全相同 → 用服务器自报 Have/Need 线性折算（服务端价权威、含结算折扣）；
 *   - 成本不一致但都读得到 → 用 repair_cost 逐台保守贪心（客户端价是上界）；
 *   - 任一台部队对象/资源持有量不可判定 → null（放弃裁剪，保持原整批重试语义）。
 * @param {number} count 批内台数
 * @param {string[]} tokens 与实发 id 同序的去重令牌
 * @param {{have:number, need:number}} short 服务器自报 Have/Need
 * @returns {number|null} 可负担前缀台数（可能为 0）
 */
function trimHealSubset(count, tokens, short) {
  var per = repairCostsOf(tokens);
  if (!per || per.length !== count) return null;
  var same = true;
  for (var i = 1; i < per.length; i++) {
    if (per[i].raw !== per[0].raw) {
      same = false;
      break;
    }
  }
  if (same && per[0].raw) return affordableUnits(count, short.have, short.need);
  var resIds = [];
  for (var a = 0; a < per.length; a++) {
    for (var b = 0; b < per[a].costs.length; b++) {
      var rid = per[a].costs[b].resId;
      if (resIds.indexOf(rid) < 0) resIds.push(rid);
    }
  }
  var held = heldResources(resIds);
  if (!held) return null;
  var k = affordablePrefix(
    per.map(function (e) {
      return e.costs;
    }),
    held,
  );
  return k == null ? null : k;
}

/**
 * 「资源不足」整批拒绝后的降级：裁剪出可负担前缀、补发一笔（修正二十一）。
 *   只在 220/1427 批量治疗被拒后触发一次——首包仍整批全发、不预检持有量、不拆免费/资源两批
 *   （幻影重烧窗口的根因是两批拆分，本路径只在被拒后走，不改变首包语义）。
 * 均一成本用服务器自报 Have/Need 折算（服务端价权威，比客户端 repair_cost 更贴真实扣费）；
 * 非均一退回 repair_cost 保守贪心；0 台或读不到成本时不补发，交回通用拒绝处理（心跳退避）。
 * @param {object} act 已发动作
 * @param {string[]} sentIds 实发 id
 * @param {string[]} tokens 与 sentIds 同序去重令牌
 * @param {object} ret 失败应答
 * @returns {Promise<string|null>} 'sent' 补发成功 | 'skipped' 已停摆 | null 未裁剪
 */
async function retryHealAffordable(act, sentIds, tokens, ret) {
  var short = parseResourceShort(rejectText(ret));
  if (!short) return null;
  var count = sentIds.length;
  var k = trimHealSubset(count, tokens, short);
  if (k == null || k <= 0 || k >= count) return null;
  var subIds = sentIds.slice(0, k);
  var subTokens = tokens.slice(0, k);
  var body = Object.assign({}, act.body, { ids: subIds });
  var one = await net.sendGuarded(act.cmd, body, {
    onError: function (err) {
      log.warn('cmd %d trim-retry send threw: %s', act.cmd, err && err.message);
    },
  });
  if (!aliveFn()) return 'skipped';
  var why = rejectTranslation(ret);
  if (one && one.ok) {
    rejectStreak = 0;
    markPending(act.fp, subTokens);
    syncLocalQueues(act, one);
    noteRepairSent(act, subIds);
    log.info(
      '%s sent (trimmed %d/%d after resource-short; have %s, need %s). cmd=%d;body=%s%s',
      act.label,
      k,
      count,
      short.have,
      short.need,
      act.cmd,
      JSON.stringify(body),
      why ? ' (' + why + ')' : '',
    );
    return 'sent';
  }
  log.warn(
    'cmd %d resource-short trim-retry %d/%d still failed (code=%s;data=%s).',
    act.cmd,
    k,
    count,
    one ? one.code : CODE_NOT_SENT,
    (one && rejectText(one)) || '-',
  );
  return null;
}

/**
 * 把一次成功发送计入当前拍的实际消耗报告（currentReport 为 null 时静默）。
 * 只记「已发成功」的动作：治疗按实际发送的队列 id（同时并入修复队列集）、道具按实发枚数、
 * 钻石按价目估价、加速按覆盖队列 id（与开修并集即本轮修复台数）。
 * @param {object} act 已成功发送的动作
 * @param {string[]} ids 实发队列 id（治疗线用；其它线忽略）
 */
function noteRepairSent(act, ids) {
  var sent = Array.isArray(ids) ? ids : [];
  var kind = String((act && act.kind) || '');
  if (kind === KIND.HEAL_CSB && sent.length && currentOpenedCsb && act.opened) {
    for (var oi = 0; oi < act.opened.length; oi++) {
      if (sent.indexOf(act.opened[oi].id) >= 0) currentOpenedCsb.push(act.opened[oi]);
    }
  }
  var rep = currentReport;
  if (!rep || !act) return;
  if (kind.indexOf('heal-') === 0 && sent.length) {
    rep.heal += sent.length;
    addReportQueues(rep, sent);
  }
  var gc = Number(act.goldCost) || 0;
  if (gc > 0) rep.gold += Math.ceil(gc);
  if (ITEM_SPEED_KINDS.has(kind)) {
    var body = act.body || {};
    var iid = Number(body.itemid || body.itemId) || 0;
    var amt = Math.max(0, Number(body.amount != null ? body.amount : body.num) || 0);
    if (iid > 0 && amt > 0) {
      var k = String(iid);
      rep.items[k] = (rep.items[k] || 0) + amt;
      var nm = itemSpeedRow(iid).name;
      if (nm && !rep.itemNames[k]) rep.itemNames[k] = nm;
    }
  }
  addReportQueues(rep, speedQueueIds(act));
}

/** 回执后等资源推送(10001)落进 UserData 再读余额的窗口（实测该推送通常先于业务回执到达） */
const MATERIAL_SETTLE_MS = 150;

/**
 * 治疗动作的材料探测：按本批 repair_cost 涉及的资源 id 记下发包前持有量。
 * 只在有报告容器（战备坞按军种执行）时启用；任一台部队对象或资源接口读不到就返回 null，
 * 不按缺省 0 猜（宁可不展示材料，也不展示假数）。普通兵 repair_cost 为空 → 无资源 id，不探测。
 * @param {object} act 治疗动作（heal-local / heal-cross）
 * @param {string[]} tokens 本批实发去重令牌（id#orderId/army#…）
 * @returns {{ids:number[], before:Object<string,number>}|null}
 */
function beginMaterialProbe(act, tokens) {
  if (!currentReport || !act || String(act.kind || '').indexOf('heal-') !== 0) return null;
  var per = repairCostsOf(tokens || []);
  if (!per) return null;
  var ids = [];
  for (var i = 0; i < per.length; i++) {
    var costs = per[i].costs || [];
    for (var j = 0; j < costs.length; j++) {
      var rid = Number(costs[j].resId);
      if (rid > 0 && ids.indexOf(rid) < 0) ids.push(rid);
    }
  }
  if (!ids.length) return null;
  var before = heldResources(ids);
  if (!before) return null;
  return { ids: ids, before: before };
}

/**
 * 探测收尾：等推送落定后再读一次余额，差值即本批开修实扣材料（含服务端英雄/雷神折扣），
 * 并入当前拍报告；读不到则静默（报告不出材料，由页面注释说明口径）。
 * @param {{ids:number[], before:Object<string,number>}|null} probe 发包前探测
 */
async function settleMaterialProbe(probe) {
  if (!probe) return;
  try {
    await sleep(MATERIAL_SETTLE_MS, currentSignal());
    var after = heldResources(probe.ids);
    if (!after) return;
    addReportMaterials(currentReport, probe.before, after);
  } catch (e) {
    log.debug('repair material probe failed: %s', e && e.message);
  }
}

/**
 * 直发一个已规划动作（带在途令牌闸门与确认清除去重）；永不 reject。
 * @param {object} act planActions 产出的一项
 * @returns {Promise<string>} 'sent' | 'skipped' | 'rejected' | 'not-sent'
 */
async function execAction(act) {
  if (!act || typeof act.cmd !== 'number') return 'skipped';
  var body = act.body;
  var ids = act.ids;
  var dedup = act.dedup || ids;
  var tokens = dedup;
  var sentIds = ids;
  if (act.all) {
    // 全量不点名动作（body={} 的 151/1428/815 本地/跨服）：不可拆子集，任一受影响令牌仍在途即整域跳过（绝不第二枪）
    var pt = act.pendingTokens || [];
    for (var p = 0; p < pt.length; p++) {
      if (isPending(act.fp + '|' + pt[p])) {
        log.debug('action %s pending token %s in flight, skip whole batch.', act.kind, pt[p]);
        return 'skipped';
      }
    }
  } else if (dedup && dedup.length) {
    // 逐去重令牌只补发未在途项（令牌含 orderId/endTime，同一槽新进的伤兵即时放行）
    var keep = [];
    for (var i = 0; i < dedup.length; i++) {
      if (!isPending(act.fp + '|' + dedup[i])) keep.push(i);
    }
    if (!keep.length) {
      log.debug('action %s all pending (in flight), skip.', act.kind);
      return 'skipped';
    }
    // 池级折算动作（道具 num 按全集算）不可拆子集：任一在途即整域跳过，避免超烧非幂等道具（钻石 useGold 逐队列计费不受此限）
    if (act.atomic && keep.length !== dedup.length) {
      log.debug('action %s partially in flight (atomic pool), skip whole batch.', act.kind);
      return 'skipped';
    }
    if (keep.length !== dedup.length) {
      tokens = [];
      if (ids) {
        var subIds = [];
        for (var j = 0; j < keep.length; j++) {
          subIds.push(ids[keep[j]]);
          tokens.push(dedup[keep[j]]);
        }
        // 部分过滤时只替换 ids，保留 body 其余键（如 206 单条形态/无双道具的 itemId/num/useGold）
        body = Object.assign({}, body, { ids: subIds });
        sentIds = subIds;
      } else {
        for (var k = 0; k < keep.length; k++) tokens.push(dedup[keep[k]]);
      }
    }
  }
  var matProbe = beginMaterialProbe(act, tokens);
  var ret = await net.sendGuarded(act.cmd, body, {
    onError: function (err) {
      log.warn(SEND_THREW, act.cmd, err && err.message);
    },
  });
  if (!aliveFn()) return 'skipped';
  var code = ret ? ret.code : CODE_NOT_SENT;
  if (!ret || !ret.ok) {
    if (code === CODE_NOT_SENT) {
      // 真异常：没能发出去（闸门在途/超时/socket）——不登记指纹，下一拍重试
      log.warn('cmd %d not sent (%s).', act.cmd, act.kind);
      return 'not-sent';
    }
    // 治疗批量 param error：原子 220/1427 被批内某个无效/空槽（陈旧幻影）连累整批被拒，
    // 同批真伤会漏修 → 逐 id 单发隔离：真伤即时补修，确认幻影单独 param error 后延长抑制。
    if (isHealBatchCmd(act.cmd) && sentIds && sentIds.length > 1 && isParamErrorRet(ret)) {
      log.info(
        'cmd %d param error (%s, batch %d) → bisect per-id.',
        act.cmd,
        act.kind,
        sentIds.length,
      );
      var bs = await bisectHeal(act, sentIds, tokens);
      if (bs === 'sent') await settleMaterialProbe(matProbe);
      return bs;
    }
    // 单条治疗仍 param error ⇒ 该 id 当前为陈旧幻影（客户端 OrderQueues 滞后）：依「全废时钟」不登记任何抑制，
    // 不计 rejectStreak（非真业务故障）；回灌能确认其退出 state0 则自然遗忘，否则下次事件重试（风险已接受）。
    if (isHealBatchCmd(act.cmd) && isParamErrorRet(ret)) {
      log.debug('cmd %d stale-phantom param error (%s); retry on next event.', act.cmd, act.kind);
      return 'rejected';
    }
    // 资源不足整批拒绝（服务器自报 Have/Need）：裁剪可负担前缀补发一笔（修正二十一）——
    // 只在被拒后触发一次；0 台可修/成本不可判定则不补发，落回心跳重试。
    if (isHealBatchCmd(act.cmd) && sentIds && sentIds.length > 1) {
      var trimmed = await retryHealAffordable(act, sentIds, tokens, ret);
      if (trimmed) {
        if (trimmed === 'sent') await settleMaterialProbe(matProbe);
        return trimmed;
      }
    }
    rejectStreak++;
    var why = rejectTranslation(ret);
    // 其余可预期业务拒绝（无伤兵/额度耗尽/材料不足）：依「全废时钟」不登记抑制，由 kick/心跳自然重试。
    log.info(
      'cmd %d rejected (%s, streak #%d). code=%s;data=%s%s',
      act.cmd,
      act.kind,
      rejectStreak,
      code,
      rejectText(ret) || '-',
      why ? ' (' + why + ')' : '',
    );
    return 'rejected';
  }
  rejectStreak = 0;
  // 钻石花销记入当天日账（服务器日界归日）：面板「今日已用」实时读它；「钻石日上限」>0 时下一拍预算按此扣减。
  //   不限（cap=0）也照记——否则「今日已用」恒为 0，面板看不出当天花了多少。
  //   记的是估价（实际扣费由服务器决定），作为软上限足够；日账未读回前 bump 会被补算，不丢计。
  //   战备坞按军种执行由用户逐次确认、不设预算，也不占 quickRepair 的自动日上限额度。
  if (act.goldCost > 0 && !currentIntent) {
    goldLedger.bump('goldSpent', Math.ceil(act.goldCost));
  }
  // 成功：登记在途令牌（逐令牌=已发送 tokens；全量=该域活跃令牌集 pendingTokens）。
  //   钻石/治疗线待其目标 state 退出权威读时由 prunePendingByExit 遗忘；道具线记应答确认时刻，
  //   经应答后一次权威队列读由 prunePendingConfirmed 放行（截断批下拍续发、不锁整域）。
  var confTs = ITEM_SPEED_KINDS.has(act.kind) ? Date.now() : null;
  if (act.all) markPending(act.fp, act.pendingTokens, confTs);
  else markPending(act.fp, tokens, confTs);
  // 破例借用游戏官方 UpdateOrderQueues 把权威队列回灌本地态（从根消除幻影）：本地钻石 151/治疗 220 应答带 orderQueues，
  //   回灌成功后刚处理队列在下一读即消失，作为本地流在途令牌的「确认」源（配合 prunePendingByExit 遗忘）。
  var synced = syncLocalQueues(act, ret);
  noteRepairSent(act, sentIds && sentIds.length ? sentIds : ids && ids.length ? ids : []);
  log.info(
    '%s sent. cmd=%d;body=%s%s',
    act.label,
    act.cmd,
    JSON.stringify(body),
    synced ? ' (queues synced)' : '',
  );
  await settleMaterialProbe(matProbe);
  return 'sent';
}

/**
 * 治疗批量被 param error 整批拒绝后的「逐 id 隔离重发」。原子 220/1427 只要混入一个无效/空槽
 * （客户端 OrderQueues 滞后产生的陈旧幻影），同批真伤会被连累一起被拒→偶发漏修。逐条单发后：
 *   - 单发成功 ⇒ 真伤已治好，markPending 登记该令牌（待其退出 state0 时由 prune 遗忘）；
 *   - 单发仍 param error ⇒ 该 id 确为陈旧幻影，依「全废时钟」不登记任何抑制（下次事件重试，风险已接受）；
 *   - 其他业务拒绝（额度/材料）⇒ 同样不登记，仅计入退避依据；没发出去（CODE_NOT_SENT）⇒ 不登记，下次再判。
 * 仅由 execAction 在批量 param error 时调用（已确认至少一个 id 无效）。
 * @param {object} act planActions 的一项（治疗批量命令）
 * @param {string[]} sentIds 实际发送过的 id 列表
 * @param {string[]} tokens 与 sentIds 同序的去重令牌
 * @returns {Promise<string>} 'sent'（至少治好一个）| 'rejected'
 */
async function bisectHeal(act, sentIds, tokens) {
  var anySent = false;
  var sawRealReject = false;
  for (var i = 0; i < sentIds.length; i++) {
    if (!aliveFn()) break;
    if (i > 0) {
      await sleep(INTER_SEND_MS, currentSignal()); // 循环拍 pause 早醒，下方 aliveFn 闸门兜住不再出网
    }
    if (!aliveFn()) break;
    var id = sentIds[i];
    var tok = (tokens && tokens[i]) || id;
    var one = await net.sendGuarded(
      act.cmd,
      { ids: [id] },
      {
        onError: function (err) {
          log.warn('cmd %d bisect send threw: %s', act.cmd, err && err.message);
        },
      },
    );
    if (!aliveFn()) break;
    if (!one || !one.ok) {
      if (one && one.code === CODE_NOT_SENT) continue;
      // 单发仍 param error ⇒ 确认幻影，不登记抑制（下次事件重试）；其他业务拒绝 ⇒ 计入退避依据，同样不登记。
      if (!isParamErrorRet(one)) sawRealReject = true;
      continue;
    }
    anySent = true;
    rejectStreak = 0;
    markPending(act.fp, [tok]);
    syncLocalQueues(act, one);
    noteRepairSent(act, [id]);
    log.info('%s sent (bisect). cmd=%d;body=%s', act.label, act.cmd, JSON.stringify({ ids: [id] }));
  }
  if (!anySent && sawRealReject) rejectStreak++;
  return anySent ? 'sent' : 'rejected';
}

// ─────────────────────────── 主流程 ───────────────────────────

/**
 * 现场快照：1785 额度权威读 + 无双/跨服二选一队列读（无双模式在场走 6310 族、不发 1426；
 * 非无双时 1426 受 battleFieldHospitalOpen 门控）+ 本地伤兵队列只读投影。
 * 任一读失败都如实带 null/false 下来，由 planOnce 的 reason 分支静默。
 * @returns {Promise<object|null>} 快照；本地队列与无双模式都拿不到（游戏态未就绪）返回 null
 */
async function snapshot() {
  var queues = healQueues();
  var mode = avaModeNow();
  if (!queues && !mode) return null;
  var quotaRet = await net.sendGuarded(
    CMD_GET_QUICK_REPARE,
    {},
    {
      onError: function (err) {
        log.warn(SEND_THREW, CMD_GET_QUICK_REPARE, err && err.message);
      },
    },
  );
  var crossRet = null;
  var crossSkipped = false;
  var gate = { open: false, deadline: -1, closingSoon: false };
  if (!mode) {
    gate = csbGate();
    if (gate.open) {
      crossRet = await net.sendGuarded(
        CMD_GET_CROSS_HOSPITAL_QUEUES,
        {},
        {
          onError: function (err) {
            log.warn(SEND_THREW, CMD_GET_CROSS_HOSPITAL_QUEUES, err && err.message);
          },
        },
      );
    } else {
      crossSkipped = true;
    }
  }
  var avaRet = null;
  if (mode) {
    // 无双权威读请求体恒 null（游戏 NET.send(6310,null) 同款，录制实证 req.data=null）；不兜底 {}
    avaRet = await net.sendGuarded(AVA_MODE_CMDS[mode].ask, null, {
      onError: function (err) {
        log.warn('ava cmd %d ask send threw: %s', AVA_MODE_CMDS[mode].ask, err && err.message);
      },
    });
  }
  if (!aliveFn()) return null;
  var serverTime = gameData.serverTime ? gameData.serverTime() : 0;
  loadDurationModel();
  var quotas = quickFields(parseData(quotaRet && quotaRet.data));
  var crossData = parseData(crossRet && crossRet.data);
  var unitOf = unitResolver();
  var est = waitEstimator();
  var avaData = avaRet && avaRet.ok ? parseData(avaRet.data) : null;
  var avaList = avaData && Array.isArray(avaData.list) ? avaData.list : null;
  // 三场地原始队列都带权威单兵时长：本地 220 / 跨服 1426 / 无双 6310，谁读到就学谁（等级口径）。
  var learned = false;
  learned = learnQueueDurations(queues, unitOf) || learned;
  learned = learnCrossDurations(crossData, unitOf) || learned;
  learned = learnQueueDurations(avaList, unitOf) || learned;
  if (learned) persistDurationModel();
  var baseWait = baseWaitEntries(queues, unitOf, est);
  var baseRepair = baseRepairEntries(queues, serverTime, unitOf);
  var csbWait = csbWaitEntries(crossData, unitOf, est);
  var csbRepair = csbRepairEntries(crossData, serverTime, unitOf);
  var localRepairing = sumLeft(baseRepair);
  var crossRepairing = sumLeft(csbRepair);
  // 6310 应答 OK 但 list 缺席/非数组（形态漂移或空医院省略键）：不 prune（宁不整清、避免误删在途令牌），无双层由 avaReadOk=false 自然静默；待下一次有效读回归时再观测离队。
  if (mode && avaRet && avaRet.ok && avaData && !Array.isArray(avaData.list)) {
    log.debug('ava 6310 ok but list absent/not-array (mode %s); skip prune this tick.', mode);
  }
  var ava = avaEntries(avaList, serverTime, unitOf, est);
  var hospByArmy = hospitalByArmy(
    baseWait.concat(csbWait, ava.wait),
    baseRepair.concat(csbRepair, ava.repairing),
  );
  // 确认清除（无抑制时钟）：各场景按「目标 state 退出权威读」遗忘在途令牌——治疗族确认集=state0、加速族确认集=state1。
  //   本地：queues 为有效数组才 prune；跨服：1426 读 OK 且未门控跳过才 prune；无双：6310 list 为有效数组才 prune。
  if (Array.isArray(queues)) {
    prunePendingByExit('lw', tokenSet(baseWait));
    prunePendingByExit('lr', idSet(baseRepair));
    prunePendingConfirmed('lr', Date.now());
  }
  if (crossRet && crossRet.ok && !crossSkipped) {
    prunePendingByExit('cw', tokenSet(csbWait));
    prunePendingByExit('cr', idSet(csbRepair));
    prunePendingConfirmed('cr', Date.now());
  }
  if (avaList) {
    prunePendingByExit('aw', idSet(ava.wait));
    prunePendingByExit('ar', idSet(ava.repairing));
    prunePendingConfirmed('ar', Date.now());
  }
  // 钻石预算：面板「钻石日上限」为 0 时只受余额约束；>0 时按服务器日界的日账扣减（未读回前不发钻石动作）。
  var goldRaw = rawGoldBalance();
  var gold = goldBalance();
  var goldCap = Number(serviceCfg.goldDailyCap) || 0;
  var goldBudgetKnown = true;
  if (goldCap > 0) {
    goldLedger.ensureLoaded();
    if (goldLedger.loaded()) {
      gold = Math.min(gold, Math.max(0, goldCap - goldLedger.get('goldSpent')));
    } else {
      gold = 0;
      goldBudgetKnown = false;
    }
  }
  return {
    ok: true,
    serverTime: serverTime,
    quotas: quotas,
    baseWait: baseWait,
    baseRepair: baseRepair,
    csbWait: csbWait,
    csbRepair: csbRepair,
    csbSkipped: crossSkipped,
    csbDeadline: gate.deadline,
    csbClosingSoon: gate.closingSoon,
    localRepairing: localRepairing,
    crossRepairing: crossRepairing,
    repairing: localRepairing + crossRepairing + sumLeft(ava.repairing),
    gold: gold,
    goldRaw: goldRaw,
    goldCap: goldCap,
    goldBudgetKnown: goldBudgetKnown,
    ratePerMin: goldRatePerMin(),
    hospitalPrice: hospitalPrice(),
    speedItem: hospitalSpeedItemInfo(),
    mcfg: serviceCfg,
    avaMode: mode,
    avaReadOk: !!avaList,
    avaWait: ava.wait,
    avaRepair: ava.repairing,
    avaGoldMult: mode ? avaGoldMultOf(mode) : 0,
    avaSpeedItem: mode ? avaSpeedItemInfo() : null,
    // 战备坞 P4 只读消费：按 ARMY 规格聚合的医院队列 + 当前实际开放的场地
    hospByArmy: hospByArmy,
    venues: {
      base: Array.isArray(queues),
      csb: !!(crossRet && crossRet.ok && !crossSkipped),
      ava: !!avaList,
    },
  };
}

// ─────────────────────────── 服务 API（quickRepair 循环与战备坞句柄共用） ───────────────────────────

/**
 * 灌入规划配置（quickRepair 的 toModuleCfg 产物）。未启用时 registry 也会全量重推，
 * 战备坞的按需执行因此拿到的是用户已保存的维修矩阵/加速档，而不是硬默认。
 * @param {object|null} cfg 已归一配置
 */
function configure(cfgIn) {
  serviceCfg = normalize(cfgIn || {});
  // 与旧 feat 的 configure/run 同语义：开关变化后在途指纹与退避作废，新配置下一拍生效
  sentFp = Object.create(null);
  rejectStreak = 0;
}

/**
 * 游戏依赖是否可用（net/DataCenter.DATA/GameTools）。与 feat 是否启用无关。
 * @returns {boolean}
 */
function ready() {
  return ensureDeps();
}

/**
 * 只读快照（1785 额度 + 本地/跨服/无双队列投影）。不发写包、不依赖 feat 运行态。
 * @returns {Promise<object|null>}
 */
function read() {
  if (!ensureDeps()) return Promise.resolve(null);
  return snapshot();
}

/**
 * 串行跑一拍（快照 → 决策 → 发包）。自动循环与战备坞按需执行排队共用，任一时刻只有一拍在跑，
 * 在途令牌表跨拍共享，重复触发不会第二枪。
 * @param {{alive?:function():boolean, signal?:function():(AbortSignal|null), report?:object}} [opts] 存活谓词/取消信号（循环传 reactor ctx）；
 *   report 为战备坞可选的消耗报告容器（本拍成功发送的动作累加进去）
 * @param {{armyId:number, speed:string|null, speedMax?:number}} [intent] 战备坞按军种执行意图（null=按维修矩阵全量自动执行）
 * @returns {Promise<boolean>} 本拍是否有写动作落地
 */
function pass(opts, intent) {
  var alive = (opts && opts.alive) || null;
  var signalOf = (opts && opts.signal) || null;
  var report = (opts && opts.report) || null;
  var scope = intent || null;
  var run = passChain.then(function () {
    if (!ensureDeps()) return false;
    currentAlive = alive;
    currentIntent = scope;
    currentReport = report;
    currentOpenedCsb = [];
    currentSignal =
      signalOf ||
      function () {
        return null;
      };
    return planOnce(scope).finally(function () {
      currentAlive = null;
      currentIntent = null;
      currentReport = null;
      currentOpenedCsb = null;
      currentSignal = function () {
        return null;
      };
    });
  });
  passChain = run.then(
    function () {},
    function () {},
  );
  return run;
}

/**
 * 战备坞按需执行：在当前在飞拍之后补跑一拍（恒存活，不受 feat 启用/门控影响）。
 * 传入 intent 时只修/加速该军种规格（ARMY id）的医院队列，钻石不设日上限、也不记入 quickRepair 日账；
 * 不传 intent 时与自动循环同口径（维修矩阵 + 日上限）。
 * 等待「一拍跑完」即返回，不代表一定发包；超时按未确认返回，调用方自行对账。
 * @param {{armyId:number, speed?:string|null, speedMax?:number, healMax?:number}} [intent] 战备坞执行意图；
 *   speed=item/gold/null；speedMax/healMax=最多加速/开修几条（与计划展示的 take 对齐，缺省=不限）
 * @returns {Promise<{ok:boolean, reason?:string, report?:{heal:number, repaired:number, gold:number, res:Object<string,number>, items:Object<string,number>, itemNames:Object<string,string>}}>}
 *   report 为本拍实际发送的消耗（开修队列数 / 修复台数=开修∪加速完成队列 / 开修实扣材料 resId→数量 /
 *   道具枚数 / 钻石估价）；材料按开修发包前后资源余额差值实测，读不到时 res 为空（不猜）
 */
function execute(intent) {
  if (!ensureDeps()) return Promise.resolve({ ok: false, reason: 'not-ready' });
  var scope = null;
  if (intent) {
    var armyId = Number(intent.armyId) || 0;
    if (!(armyId > 0)) return Promise.resolve({ ok: false, reason: 'bad-intent' });
    var speed = intent.speed === 'gold' || intent.speed === 'item' ? intent.speed : null;
    scope = {
      armyId: armyId,
      speed: speed,
      speedMax: Math.max(0, Number(intent.speedMax) || 0),
      healMax: intent.healMax == null ? null : Math.max(0, Number(intent.healMax) || 0),
    };
  }
  var report = {
    heal: 0,
    repaired: 0,
    gold: 0,
    items: Object.create(null),
    itemNames: Object.create(null),
    queues: Object.create(null),
  };
  var run = pass({ report: report }, scope);
  return new Promise(function (resolve) {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      settleReportRepaired(report);
      resolve({ ok: false, reason: 'timeout', report: report });
    }, EXEC_WAIT_MS);
    run.then(
      function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        settleReportRepaired(report);
        resolve({ ok: true, report: report });
      },
      function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        log.warn('repair pass failed: %s', e && e.message);
        resolve({ ok: false, reason: 'error' });
      },
    );
  });
}

/**
 * 当前连续被拒次数（quickRepair 心跳退避用）。
 * @returns {number}
 */
function rejectStreakNow() {
  return rejectStreak;
}

/** 战备坞能力句柄：注册在模块加载期，与 quickRepair feat 的启用开关无关。 */
const repairCapability = {
  ready: ready,
  read: read,
  execute: execute,
};
registerRepairCapability(repairCapability);

/**
 * 逐条发一组已规划动作（拍内 1s 节流、pause 即时中止）。
 * @param {Array<object>} actions planActions 的 actions 或加速二次 pass 的动作容器
 * @returns {Promise<{sent:boolean, healLanded:boolean, aborted:boolean}>} 是否真发过、是否有治疗层落地、是否中辍
 */
async function execActions(actions) {
  var out = { sent: false, healLanded: false, aborted: false };
  for (var j = 0; j < actions.length; j++) {
    var st = await execAction(actions[j]);
    if (st === 'sent') {
      out.sent = true;
      if (HEAL_LANES[actions[j].kind]) out.healLanded = true;
    }
    if (!aliveFn()) {
      out.aborted = true;
      return out;
    }
    if (j < actions.length - 1) await sleep(INTER_SEND_MS, currentSignal()); // 循环拍 pause 早醒，下轮 execAction 前 aliveFn 闸门兜住
  }
  return out;
}

/**
 * 治疗落地后的「只重读在修态」轻量快照（纯本地、零网络）：本地流 220 成功已回灌权威队列，
 * 故此处 healQueues() 即时能看到刚开修的队列；跨服 1427 应答不带队列（无 UpdateOrderQueues 回灌），
 * 新开修队列由调用方先补读一次 1426 传进来（crossRead）；补读失败/竞态未反映时用 opened 的预估秒兜底合成条目。
 * @param {object} snap 本轮权威读快照
 * @param {Array<{id:string,armyId:number,arm:string,tier:string,left:number}>|null} crossRead 治疗落地后重读的跨服在修条目（null=读失败/未读）
 * @param {Array<{id:string,armyId:number,arm:string,tier:string,estSec:number}>} [opened] 本拍真正发出成功的跨服开修条目
 * @returns {object|null} 供二次决策的快照；本地队列读不到返回 null
 */
function speedSnapshotAfterHeal(snap, crossRead, opened) {
  var queues = healQueues();
  if (!queues) return null;
  var serverTime = gameData.serverTime ? gameData.serverTime() : 0;
  var unitOf = unitResolver();
  var baseRepair = baseRepairEntries(queues, serverTime, unitOf);
  var local = sumLeft(baseRepair);
  var csbRepair = mergeOpenedRepair(crossRead, opened, snap.csbRepair);
  var cross = sumLeft(csbRepair);
  return Object.assign({}, snap, {
    serverTime: serverTime,
    // 与 localRepairing 同源同拍重算 state1 条目：刚治好转入 state1 的队列必须进入全量加速动作的
    //   pendingTokens，否则成功后 markPending 漏登记它们 → 下拍仍见其 state1 即第二枪（双花钻石/重烧道具）。
    baseRepair: baseRepair,
    localRepairing: local,
    csbRepair: csbRepair,
    crossRepairing: cross,
    repairing: local + cross + sumLeft(snap.avaRepair || []),
  });
}

/**
 * 治疗落地后补读一次跨服在修态（1426）：1427 应答不带队列列表，同拍加速决策若只看治疗前的读，
 * 刚开修的长队列完全不可见（20261214 真机：雷神 1427 开出 8h 队列后同拍 815 未发，气泡白等）。
 * 读失败/门控关闭返回 null，由 speedSnapshotAfterHeal 按 opened 预估秒兜底。
 * @returns {Promise<Array<{id:string,armyId:number,arm:string,tier:string,left:number}>|null>}
 */
async function crossRepairAfterHeal() {
  if (!csbGate().open) return null;
  var ret = await net.sendGuarded(
    CMD_GET_CROSS_HOSPITAL_QUEUES,
    {},
    {
      onError: function (err) {
        log.warn(SEND_THREW, CMD_GET_CROSS_HOSPITAL_QUEUES, err && err.message);
      },
    },
  );
  if (!aliveFn()) return null;
  if (!ret || !ret.ok) {
    log.debug(
      'post-heal csb re-read failed (code=%s); fallback to planned est.',
      ret ? ret.code : '-',
    );
    return null;
  }
  var serverTime = gameData.serverTime ? gameData.serverTime() : 0;
  return csbRepairEntries(parseData(ret.data), serverTime, unitResolver());
}

/**
 * 一拍：快照 → 决策 → 逐条发包；治疗层有落地时同拍补跑一次加速（本地重读队列 + 跨服补读 1426）。
 * 二次决策复用 planActions（治疗动作按在途令牌自然 skipped），发包前只保留加速类动作。
 * @param {{armyId:number, speed:string|null, speedMax?:number}} [intent] 战备坞按军种执行意图
 * @returns {Promise<boolean>} 有写动作落地返回 true
 */
async function planOnce(intent) {
  var snap = await snapshot();
  if (!snap) {
    log.debug('game state not ready (OrderQueues unavailable), idle.');
    return false;
  }
  var plan = planActions(snap, intent);
  for (var i = 0; i < plan.reasons.length; i++) log.debug('silent: %s', plan.reasons[i]);
  var first = await execActions(plan.actions);
  // 同拍串联修理→加速：加速层原本只能看「heal 之前」的在修态（实测因此白等 5.1s）
  if (!first.healLanded || first.aborted) return first.sent;
  // 跨服 1427 新开修的队列不在治疗前快照里、应答也不带队列：有真正发出的跨服开修才补读一次 1426。
  var opened = currentOpenedCsb || [];
  var crossRead = null;
  if (opened.length) {
    crossRead = await crossRepairAfterHeal();
    if (!aliveFn()) return first.sent;
  }
  var snap2 = speedSnapshotAfterHeal(snap, crossRead, opened);
  if (!snap2) return first.sent;
  var speedActions = planActions(snap2, intent).actions.filter(function (a) {
    return a.kind.indexOf('heal-') !== 0;
  });
  if (!speedActions.length) return first.sent;
  log.debug(
    'post-heal speed pass: %d action(s), repairing %ds.',
    speedActions.length,
    snap2.repairing,
  );
  var second = await execActions(speedActions);
  return first.sent || second.sent;
}

// ─────────────────────────── 导出（服务 API + 引擎纯判据，供 feat/战备坞/单测消费） ───────────────────────────

export {
  configure,
  ready,
  read,
  pass,
  execute,
  rejectStreakNow,
  nextDelayMs,
  planActions,
  goldPlannedFor,
  quickFields,
  isParamErrorRet,
  isHealBatchCmd,
  isPending,
  markPending,
  prunePendingByExit,
  prunePendingConfirmed,
  pickAvaMode,
  estimateAvaGold,
  hospitalGoldCost,
  parseHospitalPrice,
  speedItemNum,
  estimateGold,
  parseRepairCost,
  parseResourceShort,
  affordableUnits,
  affordablePrefix,
  cfg,
  goldLedger,
  IDLE_TICK_MS,
  AVA_MODE_CMDS,
  AVA_GOLD_CFG,
  AVA_HOSPITAL_SPEED_ITEM,
  CFG_ITEM_SPEED_USE_MAX,
  FUNC_KEY_CROSS_BATTLE_HOSPITAL,
  CMD_GET_QUICK_REPARE,
  CMD_ARMY_HEAL_LIST,
  CMD_GET_CROSS_HOSPITAL_QUEUES,
  CMD_ARMY_CROSS_HEAL,
  CMD_ORDER_QUEUE_ING_DONE,
  CMD_ORDER_QUEUE_SPEED_UP,
  CMD_SPEEDUP_CROSS_GOLD,
  CMD_ITEM_USE,
  CMD_AVA_ASK,
  CMD_AVA_CURE,
  CMD_AVA_SPEED,
  CMD_TM_ASK,
  CMD_TM_CURE,
  CMD_TM_SPEED,
  CMD_MASTER_ASK,
  CMD_MASTER_CURE,
  CMD_MASTER_SPEED,
  CMD_LEGEND_ASK,
  CMD_LEGEND_CURE,
  CMD_LEGEND_SPEED,
  FP_FAMILY,
  HEAL_LANES,
  LOCAL_SYNC_KINDS,
  ITEM_TYPE_HOSPITAL_SPEED,
  ORDER_TYPE_HEAL,
  CFG_GOLD_PER_MIN,
  CFG_HOSPITAL_PRICE,
  PUSH_ORDER_QUEUES,
  PUSH_CROSS_QUEUE_ADD,
  PUSH_AVA_HOSPITAL_CHANGE,
  PUSH_TM_HOSPITAL_CHANGE,
  PUSH_MASTER_HOSPITAL_CHANGE,
  PUSH_LEGEND_HOSPITAL_CHANGE,
};

// 领域模型直出（配置 schema / 场地适配器与纯判据，供面板与单测引用）
export {
  normalize,
  migrateConfig,
  defaultConfig,
  venueOptions,
  venueMatrixSelectField,
  classCodeOf,
  venueCodes,
  repairIncludes,
  cellMode,
  cellSpeedMode,
} from './model/schema.js';
export { classifyUnit, tierOf, unitClassKey } from './model/classify.js';
export {
  baseWaitEntries,
  baseRepairEntries,
  csbWaitEntries,
  csbRepairEntries,
  avaEntries,
  sumLeft,
  isThorBand,
  waitEstKey,
} from './model/entries.js';
export { hospitalByArmy };
export { KIND } from './model/kinds.js';
export { csbDeadlineSec, csbOpen, csbClosingSoon } from './model/gates.js';
export { makeBudget, takeItem, itemSpeedParam } from './venues/shared.js';
export { planBase } from './venues/base.js';
export { planCsb } from './venues/csb.js';
export { planAva } from './venues/ava.js';
