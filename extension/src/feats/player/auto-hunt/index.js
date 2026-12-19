/**
 * 自动打野（autoHunt）- 日常 feat：按「怪物清单」维持多种野怪的在途讨伐，带体力边界闸与自动补药。
 *
 * 用户口径（怪物清单表格：一行一种怪，勾选=纳入猎杀范围；参照「机甲捐赠」的表格范式而非分段）：
 *   全局区   —— 体力边界 minStamina（体力 ≥ 此值才开打）、autoRefill（体力不足自动补药）、打野预设池 presets（动态增删、每个预设只进一次、按序取能出兵者）。
 *   怪物清单 —— 一行一种怪，固定行不可增删：怪物 | 方式（下拉，选项随该行而变）| 攻打数量（0=不限）| 已打（今日已打，只读）| ☑ 参与。
 *              「同时打好几种怪」= 勾多行；行未勾选则该种怪不参与。
 *              「已打」= 本 feat 本地当日派发计数（storage.data 持久、跳日归零）。惧星已拆出为独立 feat「惧星集结」（fearStarRally）。
 *   多预设出兵 —— 派发一个目标时按 presets 顺序遍历，对预设 n 调 Battle().plan().preset(n).adjust().build()（adjust 已排除在途兵），
 *              取第一个「能出兵」（armyListNew 非空、且配了英雄则英雄已就绪）者发 902/1201；全池无兵则该目标本轮不派、等唤醒。
 *
 * 打法与协议（报文实证：发起攻打野怪 / 打野怪-5连 / 集结5人打锤子 / 补充体力四趟实录）：
 *   搜野怪 906 WORLD_SEARCH_MONSTER —— req {minLevel,maxLevel,groupType,pointType}；resp {point:{x,y,id,pointType,m:{itemId,level,expireTime}}}，服务端直接回一个可打点（视口无关，Home 可跑）。
 *        pointType=tab：1 野怪（无需集结）、3 集结（战锤）。groupType=怪物 species（黑雷神陆军 61、黑暗陆军 43、黑暗海军 42、黑暗空军 41、战锤 44，实证于实录报文与游戏内 906 搜索）。
 *        等级：每行可选 FROM–TO 区间（留空=跟随系统默认）。
 *          野怪行（pointType=1）由 resolveHuntRange 从 MONSTER_REFRESH / data_config 1110·1119·1120 / UserData.Level 运行时反查；
 *          战锤（pointType=3）上限来自 1029 SEARCH_HAMMER_BOSS_MAXLEVEL 的 level（按服务端 level 与账号等级较小值向下取整到 10 的倍数），
 *          下限取 MONSTER_GROUP.search_level 首段，该列为空时用官方客户端集结搜索的固定下限 10（1029 不下发下限；rsMinLevel 是资源搜索口径）；
 *          任一来源未就绪且用户未填区间 → 本轮跳过该行，不拿常数冒充系统范围。
 *        黑暗军团(41/42/43) 实测大区间会搜空：自动区间首次搜空时记入 rangeBroken，本会话内该 group 退化为只搜最高档。
 *   无集结行军 902 MARCH_WORLD_POINT —— 走 core/march.attack() 组 canonical body；marchType 5 单打（实录报文实证）、42 五连（实录报文实证）。
 *   创建集结 1201 —— 直发 req {marchType:8,x,y,time:60,armyList,armyListNew,heroList,trapList,formation:0,formationV2}（无 break/extraArmy，集结实录实证）。
 *        「5 人 / 10 人」不是请求字段：同一 1201 body、体力扣减不同（据玩家口径 5 人扣 10 体力、10 人扣 20 体力），故按「攻打方式」给每档记一个体力下限 seg.cost，派前若体力不足该档即跳过（不硬发）。
 *   难民营（道具开营，非 906 搜索）—— 用一张求救信开一个营地：815 ITEM_USE req {itemid:1700039,amount:1} → 服务器推 10802 PUSH_FIND_REFUGEECAMP {x,y}（落点唯一来源）→ 1201 集结（body 同战锤）。难民营集结实录报文实证。
 *     池 = 服务器真值的内存投影：10018 tile 增量（pointType=18 且 m.uid==本人，携带 expireTime=开营+1800s）+ 10802 落点 + 本城 901 窗补漏扫描；
 *     生产/消费分离——先打池里已开营地（不受当日配额限制），池空且「明确本轮能打」（配额未满 + 池容量<预设置数 + 开信冷却 + 背包有信 + 手握预设）才开信。
 *     这样兵被其它任务抢走时营地留在池里重试而不是白开；崩溃后启动扫描即可重建池（营地由服务器 30 分钟 TTL 兜底，无需本地持久化）。
 *   难民营行启用时装载「镜头抑制器」（core/game-api nav.camGuard）——游戏收到 10802 会自行把镜头甩到新营地（连开多营即「乱飞」）；
 *     本玩法经 net.onPreInbound 抢在原生处理器前登记落点坐标，按坐标命中吞掉那一次自动跳转（坐标不匹配的玩家手动跳转不受影响、无时间窗口）。
 *   体力 —— gameData.energy(1)→{point,pointMax}（push 10021 type:1,point,pointMax,reason）；补充 815 ITEM_USE req {itemid,amount}（小体力 600001+10 / 大体力 600002+50 / 纯情花 700003+30 / 浪漫心 700004+30）。
 *        体力不足且勾 autoRefill → 挑四种药剂里持有量最多者（item.pickMostHeld）发 815 amount:1，等 10021 刷新镜像后再判；仍不足且无货 → 空转退避。
 *
 * 生命周期由 reactor 托管：places 限定 base/world、kinds homeland、战斗模式暂停（offInCombat，同 auto-farm）；
 *   触发源（run 点火 / 10019 回城唤醒 / 10021 体力变化 / 配置变更 / 兜底定时）全部汇入 cycle.kick，在飞合并为一次补扫；
 *   10018 tile 增量只写难民营池快照、不唤醒（约 3 条/秒，唤醒会把兜底拍打成高频）。
 *   「攻打数量」= 该行当日总量上限：以本地当日已派计数（dailyState.counts）封顶，当日打满 count 个即停手、跨自然日自动归零；0=不限则不设日总量上限、参与轮转持续补派。派发节奏由全局行军名额（march.freeSlots）与逐条间隔裁决，不再按 itemId 统计在途并发（旧「维持 N 条在途」语义下，一回城即再派，难民营会持续吞求救信）。
 *   难民营行的「攻打数量」只拦开新信、不拦打已开营地：存量营地是服务器上已付费的，清完才停，避免调小配额或跨日时信沉没。
 *   多行均分（雨露均沾）：每次 cyclePass 每个勾选行最多派 1 条，起始行按持久游标逐拍轮转，避免固定首行（如不限的黑暗陆军）单拍吃满共享行军队列、把其余勾选行饿死；空闲名额跨拍均摊。
 *
 * 配置链路（防「激活不打野」）：registry 把 {enabled, ...toModuleCfg(c)} 推给 reactor.setConfig → configure。故 toModuleCfg 产出的就是归一化运行时配置，
 *   configure 只整体赋值、绝不二次归一（曾在此踩坑：configure 再 normalize 一次读不到已归一结构里的扁平键，导致全部段判未启用而静默停摆）。
 */
import { parseData, sleep, todayStr } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { storage } from '../../../core/storage.js';
import { bus, EVT } from '../../../core/bus.js';
import { gameData, gameConf, l10n, nav, worldMap } from '../../../core/game-api.js';
import { Battle } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { item } from '../../../core/item.js';
import { map } from '../../../core/map.js';
import { createCycle } from '../../../core/cycle.js';

import {
  CMD_MARCH_WORLD_POINT,
  CMD_CREATE_RALLY,
  CMD_ITEM_USE,
  CMD_SEARCH_HAMMER_MAXLEVEL,
  PUSH_ENERGY,
  PUSH_TILEINFO,
  PUSH_FIND_REFUGEECAMP,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=AUTO-HUNT） */
const log = createLog('AUTO-HUNT');

/** @type {number} ActivityItem.refugeeLetter：求救信道具 id（815 用一张开一个难民营，真机报文实证） */
const REFUGEE_LETTER = 1700039;
/** @type {number} 世界图难民营 pointType（tile 实测 18；m.uid=开营者、m.itemId=12、m.expireTime=开营+1800s） */
const CAMP_POINT_TYPE = 18;
/** @type {number} 难民营存活时长（秒）：10802 落地后 tile.expireTime 固定为开营时刻 +1800（实录逐次核对） */
const CAMP_TTL_SEC = 1800;

/** @type {string} 当日已打计数持久态的数据 blob 逻辑名（与配置分离：频繁写入走 storage.data，面板导出/导入只涉配置） */
const DAILY_STATE_NAME = 'autoHunt.daily';
/**
 * @type {number} 落盘单飞闸门的看门狗超时（毫秒）。storage.data.set 要等 bridge 回执才落定，回执丢失会让
 * Promise 永不 settle、闸门卡死等于本会话再也不落盘——超时后强制复位，后续修改照常重试。
 */
const SAVE_STUCK_MS = 10000;

/** @type {number} 行军类型：野怪单打（ATTACK_MONSTER，183821 实证） */
const MT_ATTACK = 5;
/** @type {number} 行军类型：野怪 5 连打（184302 实证） */
const MT_COMBO = 42;
/** @type {number} 行军类型：创建集结主行军（MarchType.ALLIANCE_RALLY_BATTLE，192612 实证） */
const MT_RALLY = 8;
/** @type {number} 1201 集结等待时长（秒，报文实证固定 60） */
const RALLY_WAIT_TIME = 60;

/**
 * @type {string} 902/1201 拒绝载荷里「操作过快」的服务器全局限流文案键。与「点失效」真拒不同：目标有效、不拉黑，
 * 命中即中止本轮 + 指数退避重排下轮（照抄 auto-farm 口径）。
 */
const ERR_RATE_LIMIT = 'march_time_control_info001';

/** @type {number} 体力类型编码（UserData.getEnergy(1)） */
const STAMINA_TYPE = 1;
/**
 * 体力药剂候选池（itemId，恢复量服务端定：600001+10/600002+50/700003+30/700004+30）。
 * pickMostHeld 取持有量最多者，并列按本数组靠前者（把恢复量大者放前，尽量一次补足）。
 * @type {number[]}
 */
const STAMINA_POTS = [600002, 600001, 700003, 700004];

/**
 * 攻打方式枚举 → 面板标签、派发所需 marchType、是否集结、该档体力下限 cost（派前若体力 < cost 即跳过、不硬发）。
 * cost 据玩家口径：战锤 5 人扣 10、10 人扣 20；单打/5连的具体扣减未实证 → 记 0（只受全局体力下限约束，不足由服务器拒 + 退避自然收敛）。
 * @type {Object<string,{label:string,marchType:number,rally:boolean,cost:number}>}
 */
const MODES = {
  single: { label: '单打', marchType: MT_ATTACK, rally: false, cost: 0 },
  combo: { label: '五连', marchType: MT_COMBO, rally: false, cost: 0 },
  rally5: { label: '五人', marchType: MT_RALLY, rally: true, cost: 10 },
  rally10: { label: '十人', marchType: MT_RALLY, rally: true, cost: 20 },
};

/**
 * 怪物目录（数据驱动，可扩展位）。清单固定行来源，每种怪一行；modes 为该行「攻打方式」下拉的候选（引用 MODES 键）。
 * groupType/pointType 均实证于实录报文与游戏内 906 搜索（稳定协议身份，不随版本漂移）。
 * 等级上下限不入目录：野怪行（pointType=1）派发时由 resolveHuntRange 从游戏本地表运行时反查；
 *   战锤（pointType=3）走 1029 服务端等级 + MONSTER_GROUP.search_level 下限（缺失时用官方客户端下限 10）。二者均不可得且用户未填区间时跳过该行。
 * openItem 非空者为「道具开营」类（难民营）：不走 906 搜索，改用一张该道具(815)开点 + 10802 落点，故无 groupType/pointType。
 * @type {Array<{key:string,label:string,modes:string[],defaultMode:string,maxCount?:number,groupType?:number,pointType?:number,openItem?:number}>}
 */
const MONSTERS = [
  {
    key: 'wild',
    label: '黑雷神陆军',
    groupType: 61,
    pointType: 1,
    modes: ['single', 'combo'],
    defaultMode: 'single',
  },
  {
    key: 'dark1',
    label: '黑暗陆军',
    groupType: 43,
    pointType: 1,
    modes: ['single', 'combo'],
    defaultMode: 'single',
  },
  {
    key: 'dark2',
    label: '黑暗海军',
    groupType: 42,
    pointType: 1,
    modes: ['single', 'combo'],
    defaultMode: 'single',
  },
  {
    key: 'dark3',
    label: '黑暗空军',
    groupType: 41,
    pointType: 1,
    modes: ['single', 'combo'],
    defaultMode: 'single',
  },
  {
    key: 'warHammer',
    label: '战锤',
    groupType: 44,
    pointType: 3,
    modes: ['rally5', 'rally10'],
    defaultMode: 'rally5',
  },
  {
    key: 'refugeeCamp',
    label: '难民营',
    modes: ['rally5', 'rally10'],
    defaultMode: 'rally5',
    openItem: REFUGEE_LETTER,
  },
];

/** @type {number} data_config 1110 world_v1_monster_group_id：'|' 分隔的新世界野怪 group 名单，命中者走「不受旧野怪上限钳制」的口径（实证游戏 WorldMonsterModel.isNWorldTransformNMonster 即读此项） */
const CFG_WORLD_V1_GROUPS = 1110;
/** @type {number} data_config 1119 new world monster level floor：新世界野怪搜索下限（实证游戏 AutoHuntMonsterSettingPop.updateMonsterSearchLevel） */
const CFG_NEW_MONSTER_MIN_LEVEL = 1119;
/** @type {number} data_config 1120 world_v1_oldmonster_max_level：旧野怪搜索等级上限（当前 86，即黑暗军团硬编码 86 的真相源） */
const CFG_OLD_MONSTER_MAX_LEVEL = 1120;

/**
 * 运行时反查某野怪 group 的系统搜索区间（上下限）。
 * 复刻游戏 AutoHuntMonsterSettingPop.updateMonsterSearchLevel 的 searchType==1 口径（真相全走 ACL 只读面）：
 *   旧野怪（group 不在 data_config 1110）：min=Level+minOffset，max=Level+maxOffset，二者再钳 data_config 1120；
 *   新世界野怪（命中 1110，如黑雷神陆军 61）：min=max(Level+minOffset, data_config 1119)，max=Level+maxOffset。
 *   minOffset/maxOffset = MONSTER_REFRESH 表 level_relative 列的最小/最大值（游戏侧以 0 为基线，只让更小/更大覆盖）。
 * 新世界下限本应再取 MONSTER_RFRESH_WORLD_V1 的当前阶段 ratio_<level> 偏移，但该阶段等级依赖 OpenFunction 控制器；
 *   本 feat 不碰该私有模型，改以 MONSTER_REFRESH 全局下限 + 1119 地板兜底（更宽松、只会多搜低档，不越上限）。
 * 任一输入不可得（表未就绪 / 账号等级为 0）→ 返回 null，调用方不得拿常数冒充系统范围。
 * @param {number} groupType 野怪 species（906 groupType）
 * @returns {{min:number,max:number,step:number,defMin:number,defMax:number,hint:string}|null}
 */
function resolveHuntRange(groupType) {
  try {
    var rows = l10n.tableRows('MONSTER_REFRESH');
    if (!rows || !rows.length) return null;
    var minOff = 0;
    var maxOff = 0;
    for (var i = 0; i < rows.length; i++) {
      var lr = Number(rows[i].level_relative);
      if (!isFinite(lr)) continue;
      if (lr < minOff) minOff = lr;
      if (lr > maxOff) maxOff = lr;
    }
    var lv = gameData.level();
    if (!(lv > 0)) return null;
    var min = lv + minOff;
    var max = lv + maxOff;
    var v1 = String(gameConf.dataConfig(CFG_WORLD_V1_GROUPS) || '').split('|');
    var isWorldV1 = groupType != null && v1.indexOf(String(groupType)) >= 0;
    if (isWorldV1) {
      var floor = Number(gameConf.dataConfig(CFG_NEW_MONSTER_MIN_LEVEL));
      if (isFinite(floor) && floor > 0 && min < floor) min = floor;
    } else {
      var cap = Number(gameConf.dataConfig(CFG_OLD_MONSTER_MAX_LEVEL));
      if (isFinite(cap) && cap > 0) {
        if (max > cap) max = cap;
        if (min > cap) min = cap;
      }
    }
    if (min < 1) min = 1;
    if (max < 1) return null;
    if (min > max) min = max;
    return {
      min: min | 0,
      max: max | 0,
      step: 1,
      defMin: min | 0,
      defMax: max | 0,
      hint: '账号 ' + lv + ' 级 · 系统范围 ' + (min | 0) + '–' + (max | 0),
    };
  } catch (e) {
    return null;
  }
}

/** @type {number} 战锤集结搜索的等级档位步进（官方客户端按 10 级一档：10/20/…/80） */
const HAMMER_LEVEL_STEP = 10;
/** @type {number} 战锤集结搜索的等级下限兜底：官方客户端写死 10（1029 只下发上限，rsMinLevel 属资源搜索） */
const HAMMER_MIN_LEVEL = 10;
/** @type {number} 战锤集结等级查询结果缓存时长（毫秒）：等级随版本/活动变动，过期重查 */
const HAMMER_BOUNDS_TTL_MS = 1000 * 60 * 10;
/** @type {{min:number,max:number,step:number,defMin:number,defMax:number,hint:string,at:number}|null} 1029 反查到的战锤区间缓存 */
var hammerBounds = null;
/** @type {Promise<object|null>|null} 1029 在途查询（并发渲染/派发共用一次请求） */
var hammerBoundsLoading = null;

/**
 * 战锤下限：MONSTER_GROUP.search_level 的首段（若版本配置了该列就用配置值）。
 * group=44 当前该列为空 → 0（调用方回落到官方客户端固定下限 10，与集结搜索一致）。
 * @param {number} groupType 战锤 group（44）
 * @returns {number}
 */
function warHammerMinLevel(groupType) {
  try {
    var mg = l10n.tableRow('MONSTER_GROUP', groupType);
    var parts = String((mg && mg.search_level) || '').split('|');
    var lo = Number(parts[0]);
    return isFinite(lo) && lo > 0 ? lo | 0 : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 战锤区间：查询 1029 取服务端等级（复刻官方集结搜索口径，证据见 WorldMapMonsterSearchComponentNew / AutoHuntMonsterSettingPop）：
 *   上限 = 10*floor(min(d.level, 账号等级)/10)（auto_hunt 表 group=44 的 level_limit=1，服务端等级再按账号等级收敛）；
 *   下限 = MONSTER_GROUP.search_level 首段（group=44 当前为空）→ 官方客户端固定下限 10（集结搜索 _minLevel=10，按 10 级一档）。
 * 1029 只下发上限，不携带下限；rsMinLevel/资源搜索口径不能拿来当战锤下限。
 * 查询失败/未安装网络底座 → null（调用方跳过，等待下次重试）。
 * @param {number} groupType 战锤 group（44）
 * @param {boolean} [force] 忽略缓存强制重查
 * @returns {Promise<{min:number,max:number,step:number,defMin:number,defMax:number,hint:string,at:number}|null>}
 */
function ensureHammerBounds(groupType, force) {
  var now = Date.now();
  if (!force && hammerBounds && now - hammerBounds.at < HAMMER_BOUNDS_TTL_MS) {
    return Promise.resolve(hammerBounds);
  }
  if (hammerBoundsLoading) return hammerBoundsLoading;
  if (!net) return Promise.resolve(hammerBounds && hammerBounds.at ? hammerBounds : null);
  hammerBoundsLoading = (function () {
    return net
      .send(CMD_SEARCH_HAMMER_MAXLEVEL, {})
      .then(function (r) {
        if (!r || !r.ok) return null;
        var d = parseData(r.data) || {};
        var raw = Number(d.level);
        if (!(raw > 0)) return null;
        var lv = gameData.level();
        var base = lv > 0 && raw > lv ? lv : raw;
        var max = HAMMER_LEVEL_STEP * Math.floor(base / HAMMER_LEVEL_STEP);
        if (!(max > 0)) return null;
        var lo = warHammerMinLevel(groupType);
        if (!(lo > 0)) lo = HAMMER_MIN_LEVEL;
        if (lo > max) lo = max;
        hammerBounds = {
          min: lo | 0,
          max: max | 0,
          step: HAMMER_LEVEL_STEP,
          defMin: lo | 0,
          defMax: max | 0,
          hint:
            '服务端 ' + raw + ' 级 · 账号 ' + (lv > 0 ? lv + ' 级' : '未知') + ' · 每 10 级一档',
          at: Date.now(),
        };
        pokePanel({ rebuild: 'autoHunt' }); // 面板正开着时把「读取中」刷成区间
        return hammerBounds;
      })
      .catch(function (e) {
        log.debug('hammer max level query failed: %s', e && e.message);
        return null;
      })
      .then(function (v) {
        hammerBoundsLoading = null;
        return v || hammerBounds; // 重查失败时沿用旧缓存，避免战锤行因一次查询失败整行停摆
      });
  })();
  return hammerBoundsLoading;
}

/**
 * 面板渲染用的同步区间快照：缓存新鲜则直接用；过期/缺失则后台重查（查回后经 UI_REFRESH{rebuild} 重绘）。
 * @param {number} groupType 战锤 group（44）
 * @returns {object|null}
 */
function hammerBoundsSync(groupType) {
  if (hammerBounds && Date.now() - hammerBounds.at < HAMMER_BOUNDS_TTL_MS) return hammerBounds;
  ensureHammerBounds(groupType, false);
  return hammerBounds;
}

/**
 * 字段渲染用：某目录行的系统等级区间（难民营/不可得 → null）。
 * @param {object} mo 目录行
 * @returns {object|null}
 */
function boundsForMonster(mo) {
  if (!mo || mo.openItem) return null;
  if (mo.pointType === 1) return resolveHuntRange(mo.groupType);
  if (mo.pointType === 3) return hammerBoundsSync(mo.groupType);
  return null;
}

/**
 * 内置调优常量（面板不暴露；active/idle 两档兜底同 auto-farm 惯例）。
 * @type {object}
 */
const cfg = {
  /** 仍有缺位未补/名额不足时的兜底扫描间隔（毫秒）：1 分钟 */
  activeScanInterval: 1000 * 60,
  /** 全部达标（或体力不足且未勾自动补药，等自然回体）时的兜底间隔（毫秒）：10 分钟（正常靠 10019/10021 唤醒） */
  idleScanInterval: 1000 * 60 * 10,
  /** 逐条 902/1201 之间的休眠（毫秒）：防 marches 入表延迟导致同轮超发 + 规避服务器行军时间限流 */
  marchInterval: 1000 * 8,
  /** 用完一枚体力药剂后重判体力的短间隔（毫秒）：等 10021 落地刷新 UserData 镜像 */
  energyRecheckMs: 1000 * 3,
  /** 推送唤醒补扫的最小间隔（毫秒）：合并突发回城/体力推送 */
  pushScanMinGap: 1000 * 4,
  /** 撞全局限流后的退避基数（毫秒）：按 streak 指数退避重排下轮 */
  rateLimitBackoffMs: 1000 * 15,
  /** 限流退避封顶（毫秒） */
  rateLimitBackoffMaxMs: 1000 * 60,
  /** 用一张求救信(815)后等 10802 落点推送的超时（毫秒）：超时未收到即本轮放弃该营地 */
  refugeeWaitMs: 1000 * 6,
  /** 难民营池补漏扫描间隔（毫秒）：10018 增量为主，本城 901 窗只做兜底（缓存空或超此间隔才扫） */
  campScanMs: 1000 * 60,
  /** 难民营 901 扫描窗（格，宽高同值）：实测营地落点距本城 ≤5 格，±20 足够宽松 */
  campScanWin: 40,
  /** 发求救信后的开信冷却（毫秒）：落点丢失/扫描失败时防盲开连发（一封信对应一座 30 分钟营地） */
  campLetterCooldownMs: 1000 * 60,
  /** 打掉一座营地后的本地冷却（毫秒）：tile 销毁推送到达前防重复集结；须大于集结等待 60s */
  campAttackCooldownMs: 1000 * 120,
  /** 集结被拒后的重点冷却（毫秒）：让 10018/901 先复位缓存，避免同一失效点连拒 */
  campRetryCooldownMs: 1000 * 15,
};

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net;
/** @type {object|null} reactor 注入的上下文；alive() 反映运行态 */
var ctxRef = null;
/** @type {boolean} install 幂等守卫 */
var installed = false;

/** @type {object} 模块配置（configure 灌入）：{minStamina,autoRefill,presets:number[],segs:归一化行[]} */
var MCFG = normalizeHunt({});

/** @type {boolean} 上轮是否仍有缺位未补 / 名额不足（决定 active/idle 两档兜底间隔） */
var backlogActive = false;
/** @type {boolean} 上一拍是否为「用药后等体力刷新」（决定 energyRecheckMs 短档） */
var waitingEnergy = false;
/** @type {number} 连续撞全局限流次数（指数退避）；任一发包成功受理即归零 */
var rateLimitStreak = 0;
/** @type {number} 上次推送唤醒的墙钟时刻（毫秒），合并突发 */
var lastPushWakeAt = 0;
/** @type {number} 轮转派发游标：cyclePass 起始行下标，逐拍后移以均摊「优先补派」权（雨露均沾的跨拍公平） */
var rrCursor = 0;
/**
 * 本地被拒/失效点黑名单（"x,y" 键，run 时清空）：902/1201 被拒零成本，拉黑换下一候选，避免每拍在同一无效点吃拒。
 * @type {Set<string>}
 */
var blacklist = new Set();
/**
 * 自动区间 906 搜空的野怪 group（run 时清空）：黑暗军团等对宽区间不友好的 group 首次搜空后退化为只搜最高档，
 * 避免每次派发都先吃一次空回复。用户显式设了区间则不受此集合影响（尊重筛选意图）。
 * @type {Set<number>}
 */
var rangeBroken = new Set();
/**
 * 等待「用求救信(815)后 10802 落点」的 resolver 队列（FIFO：一张信开一个营，按发送顺序认领回推）。
 * @type {Array<function({x:number,y:number}|null):void>}
 */
var refugeeWaiters = [];
/**
 * 本轮运行内「难民营已勾选但背包读不到求救信而跳过」是否已提示过一次（逐拍重演同一条件会刷屏，故 once 闸门）。
 * @type {boolean}
 */
var refugeeNoLetterNoted = false;
/**
 * 自家难民营池（服务器真值的内存投影，key="x,y"，run 时清空）：
 * {key,x,y,id,expire(秒),attackedAt(毫秒),retryAt(毫秒)}。来源 = 10018 tile 增量 + 10802 落点 + 本城 901 补漏扫描；
 * 营地被摧毁/过期后由 tile 推送或扫描剔除。不落盘——崩溃后靠启动扫描重建，营地由服务器 30 分钟兜底。
 * @type {Map<string,{key:string,x:number,y:number,id:string,expire:number,attackedAt:number,retryAt:number}>}
 */
var ownCamps = new Map();
/** @type {boolean} 901 补漏扫描是否在途（异步防并发） */
var campScanInFlight = false;
/** @type {number} 上次 901 补漏扫描的墙钟时刻（毫秒） */
var lastCampScanAt = 0;
/** @type {number} 上次发求救信(815)的墙钟时刻（毫秒）：开信冷却基准，防落点丢失后盲开连发 */
var lastLetterAt = 0;
/** @type {boolean} 最近一次补漏扫描是否成功：扫描失败时不得把「缓存空」当成「没有营地」而开信 */
var lastCampScanOk = false;

/**
 * 当日已打计数持久态：{ date:'YYYY-MM-DD', counts:{ <key>:number } }。
 * 懒加载：首次 alive 时从 storage.data.get 读回；跳日自动归零。
 * @type {{date:string, counts:Object<string,number>}}
 */
var dailyState = { date: '', counts: {} };
/** @type {boolean} 持久态是否已读回（未读回前计数按 0 处理且不允许落盘，防拿内存全 0 覆掉盘上真值） */
var dailyStateLoaded = false;
/** @type {boolean} 是否有一笔写入在飞（单飞合并，不叠加排队） */
var dailyStateSaving = false;
/** @type {number} 落盘世代号：看门狗复位闸门后，迟到的旧回执不得再去动新一轮的闸门 */
var saveSeq = 0;

/**
 * 功能是否仍在运行（在飞流程与定时器的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 902/1201 被拒裸串 → 语言键：被拒时 data 常是 "语言键,参数" 形式的裸串（受理才是整包 JSON），取首个逗号前作为键。
 * @param {*} data net.Ret.data
 * @returns {string|null}
 */
function rejectErrKey(data) {
  if (typeof data !== 'string' || !data) return null;
  var comma = data.indexOf(',');
  return comma >= 0 ? data.slice(0, comma) : data;
}

// ── 配置归一 ────────────────────────────────────────────────────────
/**
 * 面板原始配置 → 归一化运行时配置（toModuleCfg 用；configure 只整体赋值、不再调本函数）。
 * 清单行按 MONSTERS 顺序重建（保证 tally/派发下标稳定），逐行钳值 + 校验攻打方式在该行候选内。
 * @param {object} raw 面板 configs 快照（{minStamina,autoRefill,presets:number[],huntlist:[{key,min,max,mode,count,on}]}）
 * @returns {object} { minStamina, autoRefill, presets:number[], segs:Array }
 */
function normalizeHunt(raw) {
  raw = raw || {};
  // 预设池：战斗预设 1~8，去重、剔非法、按用户勾选顺序保留（出兵按此序取可用者）
  var presets = [];
  var rawP = Array.isArray(raw.presets) ? raw.presets : [];
  for (var i = 0; i < rawP.length; i++) {
    var p = Number(rawP[i]) | 0;
    if (p >= 1 && p <= 8 && presets.indexOf(p) < 0) presets.push(p);
  }
  // 清单行按 key 索引（面板行序对齐 catalog，但用 key 匹配更稳）
  var byKey = {};
  var hunt = Array.isArray(raw.huntlist) ? raw.huntlist : [];
  for (var h = 0; h < hunt.length; h++) {
    var r = hunt[h];
    if (r && r.key) byKey[r.key] = r;
  }
  var segs = [];
  for (var m = 0; m < MONSTERS.length; m++) {
    var mo = MONSTERS[m];
    var row = byKey[mo.key] || {};
    // 攻打方式：必须在该行候选内，非法/缺省回落该怪默认打法
    var mode = MODES[row.mode] && mo.modes.indexOf(row.mode) >= 0 ? row.mode : mo.defaultMode;
    // 等级区间：0=跟随系统（运行时反查上下限），非 0 为用户自定义端点；单端点缺失时由另一端点/系统值补齐
    var lvMin = Math.max(0, Number(row.lvMin) | 0);
    var lvMax = Math.max(0, Number(row.lvMax) | 0);
    if (lvMin > 0 && lvMax > 0 && lvMin > lvMax) {
      var lvTmp = lvMin;
      lvMin = lvMax;
      lvMax = lvTmp;
    }
    var mm = MODES[mode];
    var count = Math.max(0, Number(row.count) | 0);
    if (mo.maxCount > 0 && count > mo.maxCount) count = mo.maxCount; // 该行有硬上限（maxCount）则钳位
    segs.push({
      key: mo.key,
      label: mo.label,
      on: !!row.on,
      groupType: mo.groupType,
      pointType: mo.pointType,
      mode: mode,
      marchType: mm.marchType,
      rally: mm.rally,
      cost: mm.cost,
      lvMin: lvMin,
      lvMax: lvMax,
      count: count,
      openItem: mo.openItem || 0,
    });
  }
  return {
    minStamina: Math.max(0, Number(raw.minStamina) | 0),
    autoRefill: !!raw.autoRefill,
    presets: presets,
    segs: segs,
  };
}

/**
 * 从池里挑第一个「本轮未被占用且能出兵」的战斗预设并组 MarchData（纯本地读预设 + adjust 排除在途，零发包）。
 * armyListNew 空多半意味着该部队已全在外；配了英雄但可派英雄为空是回城推送与英雄释放的竞争窗口——均视为该预设本轮不可用、顺延下一。
 * @param {number[]} presets 预设池（1~8）
 * @param {Set<number>} [usedThisCycle] 本轮已占用预设集合（调用方每轮新建、跨轮不复用）：命中即跳过，取用时登记，
 *   令「1 预设 = 1 路并发」，杜绝同一拍内多个勾选行重复占用同一预设的英雄（服务端仍算在途 → hero_mutually_exclusive_tip）。
 * @returns {object|null} MarchData 或 null（全池无可用预设）
 */
function buildPlanFromPool(presets, usedThisCycle) {
  var picked = pickPlan(presets, usedThisCycle);
  return picked ? picked.plan : null;
}

/**
 * 按预设号组 MarchData（纯本地读 + adjust 排除在途）；兵全在外/英雄未释放回 null。
 * @param {number} preset 战斗预设号（1~8）
 * @returns {object|null} MarchData
 */
function buildPlan(preset) {
  var plan = new Battle().plan().preset(preset).adjust().build();
  if (!plan.armyListNew.length) return null; // 该部队兵已全在外
  if (plan.presetHasHeroes && !plan.heroList.length) return null; // 英雄未释放
  return plan;
}

/**
 * 与 buildPlanFromPool 同口径，但回吐命中的预设号：难民营「先手写信、落点后再复验同一路」需要知道用的是哪一路。
 * @param {number[]} presets 预设池（1~8）
 * @param {Set<number>} [usedThisCycle] 本轮已占用预设集合（命中即登记）
 * @returns {{preset:number, plan:object}|null}
 */
function pickPlan(presets, usedThisCycle) {
  for (var i = 0; i < presets.length; i++) {
    var preset = presets[i];
    if (usedThisCycle && usedThisCycle.has(preset)) continue; // 本轮已派，同拍不再复用同一套英雄
    var plan = buildPlan(preset);
    if (!plan) continue;
    if (usedThisCycle) usedThisCycle.add(preset); // 登记占用：无论随后派成/派败，本轮该预设不再复用
    return { preset: preset, plan: plan };
  }
  return null;
}

// ── 当日计数（面板「已打」列） ──────────────────────────────────────
/**
 * 推一次面板刷新（open 时 refreshTexts 扫 DOM 重算「已打」格；payload.rebuild 指定 fid 时整卡重绘）。
 * @param {object} [payload] UI_REFRESH 载荷（如 {rebuild:'autoHunt'}）
 */
function pokePanel(payload) {
  bus.emit(EVT.UI_REFRESH, payload);
}

/** 跳日自动归零：当前日期与持久态不同则重置 counts 并落盘（未读回前不动，防半截态）。 */
function rollDateIfNeeded() {
  if (!dailyStateLoaded) return;
  var today = todayStr();
  if (dailyState.date !== today) {
    dailyState.date = today;
    dailyState.counts = {};
    persistDaily();
  }
}

/** 异步读回当日计数（首调完成前计数按 0 处理）；读回后刷面板把 '-' 占位换成真实值。 */
function ensureDailyLoaded() {
  if (dailyStateLoaded) {
    rollDateIfNeeded();
    return;
  }
  Promise.resolve(storage.data.get(DAILY_STATE_NAME))
    .then(function (saved) {
      dailyStateLoaded = true;
      if (saved && typeof saved === 'object' && typeof saved.date === 'string') {
        dailyState.date = saved.date;
        dailyState.counts = saved.counts && typeof saved.counts === 'object' ? saved.counts : {};
      }
      rollDateIfNeeded();
      pokePanel();
    })
    .catch(function (err) {
      log.warn('daily state load failed, will retry next run. %s', err && err.message);
    });
}

/**
 * 保存 daily state（单飞 + 看门狗）：未读回前绝不写盘；写入靠 bridge 回执落定，回执丢失超时强制复位闸门。
 */
function persistDaily() {
  if (dailyStateSaving) return;
  if (!dailyStateLoaded) return;
  dailyStateSaving = true;
  var seq = ++saveSeq;
  var snapshot = { date: dailyState.date, counts: Object.assign({}, dailyState.counts) };
  // 看门狗刻意不托管：一次性自清 latch 守卫，pause 后到点仅复位闸门无写动作；
  //   若托管被 pause 清掉、save Promise 又悬跨 pause，latch 反会卡死（同 alliance-rally 口径）。
  var watchdog = setTimeout(function () {
    log.warn('daily state save pending over %dms, reset latch.', SAVE_STUCK_MS);
    releaseSaveLatch(seq);
  }, SAVE_STUCK_MS);
  Promise.resolve(storage.data.set(DAILY_STATE_NAME, snapshot))
    .catch(function (err) {
      log.warn('daily state save failed. %s', err && err.message);
    })
    .then(function () {
      clearTimeout(watchdog);
      releaseSaveLatch(seq);
    });
}

/**
 * 释放落盘单飞闸门（世代号不符＝已被看门狗复位过、闸门已属新一轮，不再处理）。
 * @param {number} seq 发起写入时的世代号
 */
function releaseSaveLatch(seq) {
  if (seq !== saveSeq) return;
  dailyStateSaving = false;
}

/**
 * 成功派发一条后本地计数 +1 + 异步落盘 + 推面板刷新。
 * @param {string} key 怪物行 key
 */
function bumpDailyCount(key) {
  rollDateIfNeeded();
  dailyState.counts[key] = (dailyState.counts[key] | 0) + 1;
  persistDaily();
  pokePanel();
}

/**
 * 面板「已打」列取值：本地当日派发计数（未读到显 '-'）。
 * 读前踢一跳日归零：归零只挂在派发主干（体力/名额闸之后）时，夜间停手不派发→0 点后
 * 无人 roll，面板会整夜显示昨天的旧账；读路径补踢一次日期比较（零 I/O），打开面板即收敛。
 * @param {string} key 怪物行 key
 * @returns {string}
 */
function todayText(key) {
  if (!dailyStateLoaded) return '-';
  rollDateIfNeeded();
  return String(dailyState.counts[key] | 0);
}

/**
 * 该行当日已派计数（「攻打数量」= 当日总量封顶的读值；未读到/无记录按 0）。
 * @param {string} key 怪物行 key
 * @returns {number}
 */
function dailyDone(key) {
  return dailyState.counts[key] | 0;
}

// ── 候选与派发 ──────────────────────────────────────────────────────
/**
 * 某行的实际搜索区间：用户端点优先，缺失端点用系统反查值补齐；两端都没有 → null（本轮跳过）。
 * 战锤的系统值来自 1029（异步），野怪来自本地表（同步）。端点会钳进系统范围并按步进对齐。
 * @param {object} seg 归一化清单行
 * @returns {Promise<{min:number,max:number,auto:boolean}|null>}
 */
async function effectiveHuntRange(seg) {
  var b = null;
  if (seg.pointType === 1) b = resolveHuntRange(seg.groupType);
  else if (seg.pointType === 3) b = await ensureHammerBounds(seg.groupType, false);
  var oMin = seg.lvMin > 0 ? seg.lvMin | 0 : 0;
  var oMax = seg.lvMax > 0 ? seg.lvMax | 0 : 0;
  var auto = !(oMin || oMax);
  var min = oMin || (b ? b.defMin : 0);
  var max = oMax || (b ? b.defMax : 0);
  if (!min && !max) return null;
  if (!min) min = max;
  if (!max) max = min;
  if (b) {
    if (min < b.min) min = b.min;
    if (max > b.max) max = b.max;
    var step = b.step > 0 ? b.step : 1;
    if (step > 1) {
      min = Math.round(min / step) * step;
      max = Math.round(max / step) * step;
      if (min < b.min) min = b.min;
      if (max > b.max) max = b.max;
    }
  }
  if (min > max) {
    var t = min;
    min = max;
    max = t;
  }
  return { min: min | 0, max: max | 0, auto: auto };
}

/**
 * 为一行搜一个可打点（906，服务端返回一个点）。永不 reject。
 * 自动区间首次搜空且 min≠max 时，对野怪行退化为只搜最高档并记入 rangeBroken（黑暗军团等宽区间不友好）；
 * 用户显式区间搜空则如实返回 null，不越出用户筛选范围。
 * @param {object} seg 归一化清单行
 * @param {Set<string>} taken 本轮已派点键
 * @returns {Promise<{x:number,y:number}|null>}
 */
async function searchPoint(seg, taken) {
  var range = await effectiveHuntRange(seg);
  if (!range) return null;
  var body = {
    minLevel: range.min,
    maxLevel: range.max,
    groupType: seg.groupType,
    pointType: seg.pointType,
  };
  // 906 只读骨架（isSending 门/异常吞掉/取点）下沉 map.searchPoint；黑名单/taken 业务谓词留本 feat
  var r = await map.searchPoint(net, body);
  var pt = r.point;
  if (!pt && range.auto && range.min !== range.max && !rangeBroken.has(seg.groupType)) {
    rangeBroken.add(seg.groupType);
    log.info(
      'range search empty group=%d %d-%d, fallback to max %d for this session.',
      seg.groupType,
      range.min,
      range.max,
      range.max,
    );
    r = await map.searchPoint(net, {
      minLevel: range.max,
      maxLevel: range.max,
      groupType: seg.groupType,
      pointType: seg.pointType,
    });
    pt = r.point;
  }
  if (!pt) return null;
  var key = (pt.x | 0) + ',' + (pt.y | 0);
  if (blacklist.has(key)) return null;
  if (taken.has(key)) return null;
  return { x: pt.x | 0, y: pt.y | 0 };
}

// ── 难民营池（服务器真值的内存投影） ────────────────────────────────
/**
 * @param {number} x 世界 x
 * @param {number} y 世界 y
 * @returns {string} 池键
 */
function campKey(x, y) {
  return (x | 0) + ',' + (y | 0);
}

/** @returns {string} 本人 uid 字符串（取不到为空串） */
function selfUid() {
  return gameData.myUidStr();
}

/**
 * 写入/刷新一条自家营地（10018 tile / 901 扫描 / 10802 落点共用）。
 * 同坐标的新一代营地 expireTime 比旧实例晚约一个 TTL（1800s），据此重置 attackedAt/retryAt；
 *   不能用 id 判代际（同点营地的瓦片 id 会复用），也不能用小阈值（10802 兜底 expire 与服务器时钟有秒级偏差）。
 * @param {number} x 世界 x
 * @param {number} y 世界 y
 * @param {*} id 瓦片 id（10802 落点没有，传 null）
 * @param {number} expireSec 服务器 expireTime（秒；0=未知，按 CAMP_TTL_SEC 兜底）
 * @param {number} nowSec 当前秒
 */
function putOwnCamp(x, y, id, expireSec, nowSec) {
  var k = campKey(x, y);
  var prev = ownCamps.get(k);
  var exp = Number(expireSec) || 0;
  if (exp > 1e11) exp = Math.floor(exp / 1000); // 兼容毫秒口径
  if (!(exp > 0)) exp = nowSec + CAMP_TTL_SEC;
  var reset = !prev || exp > (prev.expire | 0) + 60; // 明显更晚的过期时刻 = 同点新营地实例
  ownCamps.set(k, {
    key: k,
    x: x | 0,
    y: y | 0,
    id: id != null && id !== '' ? String(id) : prev ? prev.id : '',
    expire: exp,
    attackedAt: reset ? 0 : prev.attackedAt,
    retryAt: reset ? 0 : prev.retryAt,
  });
}

/**
 * 清掉已过期（服务器 expireTime 已到）的营地：池只保留可打实例。
 * @param {number} nowMs 墙钟毫秒
 */
function pruneOwnCamps(nowMs) {
  var nowSec = Math.floor(nowMs / 1000);
  ownCamps.forEach(function (c, k) {
    if (c.expire > 0 && c.expire <= nowSec) ownCamps.delete(k);
  });
}

/**
 * 取一座可打营地：最先过期者优先；跳过本拍已占点（taken）、刚打完（营地冷却）、刚被拒（重点冷却）。
 * @param {Set<string>} taken 本拍已派点键
 * @param {number} nowMs 墙钟毫秒
 * @returns {object|null}
 */
function pickOwnCamp(taken, nowMs) {
  pruneOwnCamps(nowMs);
  var best = null;
  ownCamps.forEach(function (c) {
    if (taken.has(c.key)) return;
    if (c.attackedAt && nowMs - c.attackedAt < cfg.campAttackCooldownMs) return;
    if (c.retryAt && nowMs < c.retryAt) return;
    if (!best || c.expire < best.expire) best = c;
  });
  return best;
}

/**
 * 1201 被拒（非限流）后给该营地一个重点冷却，让 10018/901 先把缓存复位，避免同一失效点连拒。
 * @param {{x:number,y:number}} cand 目标营地
 * @param {number} nowMs 墙钟毫秒
 */
function markCampRetry(cand, nowMs) {
  var c = ownCamps.get(campKey(cand.x, cand.y));
  if (c) c.retryAt = nowMs + cfg.campRetryCooldownMs;
}

/**
 * 10018 瓦片增量：维护自家难民营池（创建/刷新/销毁）。
 * 口径：pointType=18 且 m.uid==本人 → 入池；同点瓦片换成非我方营地/非营地 → 移除。
 * 10018 是视口增量、约 3 条/秒，只写快照不 kick（唤醒交给 10019/10021 与周期兜底）。
 * @param {object} ev bus 事件（ev.data = {pointInfos:[{x,y,pointType,m}]}，平铺）
 */
function onTilePush(ev) {
  if (!aliveFn()) return;
  var d = ev && ev.data;
  if (!d || typeof d !== 'object') return;
  var list = Array.isArray(d.pointInfos) ? d.pointInfos : null;
  if (!list) return;
  var me = selfUid();
  if (!me) return;
  var nowSec = Math.floor(Date.now() / 1000);
  for (var i = 0; i < list.length; i++) {
    var p = list[i];
    if (!p || p.x == null || p.y == null) continue;
    var k = campKey(p.x, p.y);
    var m = p.m && typeof p.m === 'object' ? p.m : null;
    if ((Number(p.pointType) | 0) === CAMP_POINT_TYPE) {
      if (m && String(m.uid) === me) putOwnCamp(p.x, p.y, p.id, m.expireTime, nowSec);
      else if (m) ownCamps.delete(k); // 同点已是别人的营地
      // m 缺失：信息不足，保留缓存交给 901 补漏
    } else if (ownCamps.has(k)) {
      ownCamps.delete(k); // 该格已不是营地（被摧毁/过期/换成其它点）
    }
  }
}

/**
 * 池补漏：10018 增量为主；距上次扫描超 campScanMs 时，以本城为中心拉一刀 901。
 * 扫描失败绝不推断「没有营地」（不清缓存），并回报 false 让生产闸门停手（开信冷却只做二次兜底）。
 * @returns {Promise<boolean>} 当前缓存是否可信（最近一次扫描成功；节流/在途时沿用上次结论）
 */
async function ensureOwnCamps() {
  var now = Date.now();
  pruneOwnCamps(now);
  if (campScanInFlight) return lastCampScanOk;
  if (now - lastCampScanAt < cfg.campScanMs) return lastCampScanOk; // 全局节流：空池也不逐拍连扫，10018 增量负责实时性
  if (!net || net.isSending(map.CMD_GET_WORLD_INFO)) return lastCampScanOk; // 901 同通道在途
  var pos = gameData.myWorldPos();
  if (!pos || !(worldMap.serverId() | 0) || !selfUid()) {
    lastCampScanOk = false; // 本城/服号/uid 读不到：无法核对池，生产闸门停手
    return false;
  }
  var me = selfUid();
  campScanInFlight = true;
  lastCampScanAt = now;
  lastCampScanOk = false;
  var r = await map.fetchWindow(net, pos.x, pos.y, {
    k: worldMap.serverId() | 0,
    width: cfg.campScanWin,
    height: cfg.campScanWin,
    viewLevel: 1,
    marchInfo: false,
  });
  campScanInFlight = false;
  if (!aliveFn()) return false;
  if (!r.ok) {
    log.debug('refugee camp scan not ok. code=%s', r.code);
    return false;
  }
  var nowSec = Math.floor(now / 1000);
  var half = cfg.campScanWin / 2;
  var seen = {};
  for (var i = 0; i < r.points.length; i++) {
    var p = r.points[i];
    if (!p || (Number(p.pointType) | 0) !== CAMP_POINT_TYPE) continue;
    var m = p.m && typeof p.m === 'object' ? p.m : null;
    if (!m || String(m.uid) !== me) continue;
    seen[campKey(p.x, p.y)] = true;
    putOwnCamp(p.x, p.y, p.id, m.expireTime, nowSec);
  }
  // 窗内未见 = 服务器侧已消失（被摧毁/过期）；窗外/贴边条目保留（窗口边界口径不承诺，宁可留着等 10018）
  ownCamps.forEach(function (c, key) {
    var dx = Math.abs(c.x - pos.x);
    var dy = Math.abs(c.y - pos.y);
    if (dx <= half - 1 && dy <= half - 1 && !seen[key]) ownCamps.delete(key);
  });
  lastCampScanOk = true; // 本城窗内已与服务器对齐：缓存空即可信
  log.debug('refugee camp scan done. own=%d', ownCamps.size);
  return true;
}

/**
 * 10802 PUSH_FIND_REFUGEECAMP 落点推送：入池（我方用信开营，含玩家手动开信）+ 交给最早的一个等待者。
 * ctx.on.push 递来的是 Event 包装（业务坐标在 ev.data，net 层已把 e.d 串解析成 {x,y}）；
 * 直接对 Event 走 parseData 只会拿到包装体、读不到 x/y（历史 bug：营地永不落点）。
 * @param {object} ev 推送事件（Event，含 .data）
 */
function onRefugeeCampPush(ev) {
  var d = parseData((ev && ev.data) || ev) || {};
  var pos = d.x != null && d.y != null ? { x: d.x | 0, y: d.y | 0 } : null;
  if (pos && aliveFn()) putOwnCamp(pos.x, pos.y, null, 0, Math.floor(Date.now() / 1000));
  var w = refugeeWaiters.shift();
  if (w) w(pos);
}

/**
 * 10802「抢在游戏原生处理器之前」观察（net.onPreInbound）：若这是我方自动开营触发的（有在途等待者），
 * 先把落点坐标登记进镜头抑制表，赶在游戏同 tick 内发起的 gotoWorldAndDo/WorldMapJumpToTile 前入表，
 * 确保吞掉那次甩镜头。非我方开营（玩家手动用信，无等待者）则不登记，让其照常飞至营地。
 * @param {object} ev Event（含 .data {x,y}）
 */
function onRefugeeCampPre(ev) {
  if (!refugeeWaiters.length) return; // 只抑我方自动开营引发的镜头
  nav.camGuard.install(); // 惰性补装（进世界图后控制器实例才在）
  var d = parseData((ev && ev.data) || ev) || {};
  if (d.x != null && d.y != null) nav.camGuard.arm(d.x | 0, d.y | 0);
}

/**
 * 难民营行是否启用（决定镜头抑制器装/摘）。openItem 非空且 on 者为道具开营类（难民营）。
 * @returns {boolean}
 */
function refugeeRowOn() {
  for (var i = 0; i < MCFG.segs.length; i++) {
    var s = MCFG.segs[i];
    if (s.openItem && s.on) return true;
  }
  return false;
}

/**
 * 依难民营行开关同步镜头抑制器的装/摘（仅运行态装；停运行由 pause 统一摘）。
 * 装：包两条跳转入口 + 抢跑登记 10802 落点；摘：还原入口 + 退订观察。
 */
function syncCamGuard() {
  if (!aliveFn() || !net) return;
  if (refugeeRowOn()) {
    nav.camGuard.install();
    if (!offCamPre) offCamPre = net.onPreInbound(PUSH_FIND_REFUGEECAMP, onRefugeeCampPre);
  } else if (offCamPre) {
    offCamPre();
    offCamPre = null;
    nav.camGuard.uninstall();
  }
}

/**
 * 开一个难民营并等其落点（道具开营，非 906）：发 815 {itemid:1700039,amount:1} → 等 10802 回推 {x,y}（cfg.refugeeWaitMs 超时）。
 * 背包无求救信 / 815 在途 / 超时未回推 → 回 null（永不 reject）。落点由 onRefugeeCampPush 入池，
 * 黑名单/taken 裁决留在消费端（营地坐标不复用，拉黑无意义）。
 * @param {object} seg 归一化清单行（seg.openItem 为求救信 id）
 * @returns {Promise<{x:number,y:number}|null>}
 */
async function openRefugeeCamp(seg) {
  var letter = seg.openItem | 0;
  if (!letter || item.amount(letter) <= 0) return null; // 背包无求救信
  if (net.isSending(CMD_ITEM_USE)) return null; // 815 在途（可能与补药撞车）→ 本轮跳过
  lastLetterAt = Date.now(); // 开信冷却基准：防止落点丢失/扫描失败后盲开连发
  log.info(
    'refugee camp: using one distress letter (id=%d), send 815 to open camp, waiting for 10802 landing (timeout %dms).',
    letter,
    cfg.refugeeWaitMs,
  );
  var pos = await new Promise(function (resolve) {
    var timer = 0;
    var signal = ctxRef ? ctxRef.signal : null;
    var wrapper = function (p) {
      ctxRef.clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      var idx = refugeeWaiters.indexOf(wrapper);
      if (idx >= 0) refugeeWaiters.splice(idx, 1);
      resolve(p);
    };
    // pause → abort 早醒收口（回 null，与超时路径同构）：不可只靠托管清 timer——Promise 永挂会卡死 cycle 单飞
    function onAbort() {
      wrapper(null);
    }
    timer = ctxRef.setTimeout(function () {
      wrapper(null);
    }, cfg.refugeeWaitMs);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    refugeeWaiters.push(wrapper);
    net.send(CMD_ITEM_USE, { itemid: letter, amount: 1 }).catch(function (err) {
      log.warn('815 refugee letter use threw. %s', err && err.message);
    });
  });
  if (!aliveFn()) return null;
  if (!pos) {
    log.debug(
      'refugee camp: 815 sent but no 10802 landing push within %dms, give up this camp this round.',
      cfg.refugeeWaitMs,
    );
    return null;
  }
  log.info('refugee camp: 10802 landing at x=%d y=%d.', pos.x, pos.y);
  return pos;
}

/**
 * 难民营行一次派发：先消费（打已开营地，不受当日配额限制），池空才生产（开信）。
 * 生产门槛 = 配额未满 + 池容量 < 预设置数 + 开信冷却已过 + 背包有信 + 手握可用预设（明确本轮能打才开）。
 * 落点后复验同一预设的兵（815 等待窗口内可能被其它任务抢走）；复验失败营地留在池里下一拍重试，信不白丢。
 * @param {object} seg 归一化清单行
 * @param {Set<number>} presetsUsed 本轮已占用预设
 * @param {Set<string>} taken 本轮已派点键
 * @param {boolean} quotaOpen 当日配额是否未满（只拦生产，不拦消费）
 * @returns {Promise<{state:string, cand?:object}>} state:
 *   attacked / rejected / rate-limited / no-plan / capacity / cooldown / quota / no-letter / no-landing /
 *   scan-untrusted / busy / aborted
 */
async function refugeeCampStep(seg, presetsUsed, taken, quotaOpen) {
  var reconciled = await ensureOwnCamps();
  if (!aliveFn()) return { state: 'aborted' };
  var now = Date.now();

  // 1) 消费：打已开营地（配额满也继续——营地是服务器上已付费的存量）
  var camp = pickOwnCamp(taken, now);
  if (camp) {
    if (net.isSending(CMD_CREATE_RALLY)) return { state: 'busy' }; // 1201 同通道在途
    var plan = buildPlanFromPool(MCFG.presets, presetsUsed);
    if (!plan) return { state: 'no-plan' }; // 兵在外：营地不丢，等回城/唤醒重试
    var ret = await createRally(camp, plan);
    if (!aliveFn()) return { state: 'aborted' };
    if (ret.ok) {
      camp.attackedAt = Date.now();
      bumpDailyCount(seg.key);
      taken.add(camp.key);
      log.info('refugee camp rally ok (consume). x=%d y=%d id=%s', camp.x, camp.y, camp.id || '-');
      return { state: 'attacked', cand: camp };
    }
    var errKey = rejectErrKey(ret.data);
    if (errKey === ERR_RATE_LIMIT) {
      log.info('refugee camp rally rate-limited. x=%d y=%d', camp.x, camp.y);
      return { state: 'rate-limited', cand: camp };
    }
    markCampRetry(camp, Date.now());
    log.info(
      'refugee camp rally rejected. x=%d y=%d code=%s why=%s (kept in pool)',
      camp.x,
      camp.y,
      ret.code,
      errKey || '-',
    );
    return { state: 'rejected', cand: camp };
  }

  // 2) 生产：池空才开信（明确本轮能打才开，避免开出无主营地）
  if (!reconciled) return { state: 'scan-untrusted' }; // 池没核对过（扫描失败/本城读不到）：不得把缓存空当无营地
  if (!quotaOpen) return { state: 'quota' };
  if (ownCamps.size >= MCFG.presets.length) return { state: 'capacity' };
  if (lastLetterAt && now - lastLetterAt < cfg.campLetterCooldownMs) return { state: 'cooldown' };
  var letter = seg.openItem | 0;
  if (letter <= 0 || item.amount(letter) <= 0) {
    if (!refugeeNoLetterNoted) {
      refugeeNoLetterNoted = true;
      log.info(
        'refugee camp selected, but inventory reads distress letter (id=%d) amount=%d, treated as no-letter and this row is skipped. If letters really exist, it is usually that the tool bag was not synced into UserData._items after login (getItemAmount only reads _items) — using one letter to trigger 10401 PUSH_TOOL will restore reading.',
        letter,
        item.amount(letter),
      );
    }
    return { state: 'no-letter' };
  }
  if (net.isSending(CMD_CREATE_RALLY)) return { state: 'busy' };
  var picked = pickPlan(MCFG.presets, presetsUsed);
  if (!picked) return { state: 'no-plan' }; // 手握不了兵就不写信
  var cand = await openRefugeeCamp(seg);
  if (!aliveFn()) return { state: 'aborted' };
  if (!cand) return { state: 'no-landing' }; // 信可能已扣：开信冷却兜底 + 扫描/推送把营地捞回池
  // 815 等待窗口内兵可能被其它任务抢走：复验同一预设，失败再顺延其它预设
  var plan2 = buildPlan(picked.preset) || buildPlanFromPool(MCFG.presets, presetsUsed);
  if (!plan2) return { state: 'no-plan', cand: cand }; // 营地已在池里，下一拍消费
  var ret2 = await createRally(cand, plan2);
  if (!aliveFn()) return { state: 'aborted' };
  if (ret2.ok) {
    var c2 = ownCamps.get(campKey(cand.x, cand.y));
    if (c2) c2.attackedAt = Date.now();
    bumpDailyCount(seg.key);
    taken.add(campKey(cand.x, cand.y));
    log.info('refugee camp open+rally ok. x=%d y=%d', cand.x, cand.y);
    return { state: 'attacked', cand: cand };
  }
  var err2 = rejectErrKey(ret2.data);
  if (err2 === ERR_RATE_LIMIT) {
    log.info('refugee camp open+rally rate-limited. x=%d y=%d', cand.x, cand.y);
    return { state: 'rate-limited', cand: cand };
  }
  markCampRetry(cand, Date.now());
  log.info(
    'refugee camp landed but rally rejected. x=%d y=%d code=%s why=%s (kept in pool for retry)',
    cand.x,
    cand.y,
    ret2.code,
    err2 || '-',
  );
  return { state: 'rejected', cand: cand };
}

/**
 * 发一条打野行军 902（单打/5连）：经 core/march.attack 统一组 canonical body + isSending(902) 去重。永不 reject。
 * @param {{x:number,y:number}} coord 目标点
 * @param {number} marchType 5 单打 / 42 5连
 * @param {object} plan MarchData
 * @returns {Promise<object>} net.Ret
 */
async function sendAttack(coord, marchType, plan) {
  return await march.attack({
    marchType: marchType,
    target: { x: coord.x, y: coord.y },
    data: plan,
  });
}

/**
 * 创建集结 1201（战锤集结）：feat 直发（同 alliance-rally 的 1204 不下沉 core）。body 逐键照抄集结实录报文（无 break/extraArmy）。
 * isSending(1201) 去重。永不 reject。
 * @param {{x:number,y:number}} coord 目标点
 * @param {object} plan MarchData
 * @returns {Promise<object>} net.Ret
 */
async function createRally(coord, plan) {
  return net.sendGuarded(
    CMD_CREATE_RALLY,
    {
      marchType: MT_RALLY,
      x: coord.x,
      y: coord.y,
      time: RALLY_WAIT_TIME,
      armyList: plan.armyListNew,
      armyListNew: plan.armyListNew,
      heroList: plan.heroList,
      trapList: plan.trapList,
      formation: 0,
      formationV2: plan.formationV2,
    },
    {
      fallback: net.Ret.from(march.NOT_SENT, null),
      onError: function (err) {
        log.warn('1201 send error. x=%s;y=%s', coord.x, coord.y, err);
      },
    },
  );
}

/**
 * 用一枚体力药剂（815 ITEM_USE {itemid,amount:1}）。镜像靠随后 10021 推送刷新，此处只发不等。永不 reject。
 * @param {number} itemId 药剂 itemId
 * @returns {Promise<void>}
 */
async function useStaminaItem(itemId) {
  var ret = await net.sendGuarded(
    CMD_ITEM_USE,
    { itemid: itemId, amount: 1 },
    {
      onError: function (err) {
        log.warn('815 use threw. %s', err && err.message);
      },
    },
  );
  if (ret && ret.ok) log.info('used stamina potion. itemId=%d', itemId);
}

// ── 周期引擎 ────────────────────────────────────────────────────────
/**
 * 单轮主体：体力闸 →（不足则补药/退避）→ 达标后轮转补缺位（每轮给每个仍有缺位的行各派 1 条 → 搜点 → 池里挑本轮未占用的可用预设 → 派发）；并发度=可用预设数（非勾选行数），多行均分名额。
 * 早退只置 backlogActive / waitingEnergy，下拍间隔由 cycleRun 末尾统一裁决。
 * @returns {Promise<void>}
 */
async function cyclePass() {
  var segs = [];
  for (var i = 0; i < MCFG.segs.length; i++) {
    var s = MCFG.segs[i];
    if (s.on) segs.push(s);
  }
  if (!segs.length) {
    backlogActive = false;
    return;
  }
  if (!MCFG.presets.length) {
    backlogActive = false;
    log.debug('no hunt preset configured, idle.');
    return;
  }

  // 体力边界闸（全局下限）
  var en = gameData.energy(STAMINA_TYPE);
  var stamina = en ? en.point : null;
  if (stamina == null) {
    // 体力镜像读不到（未就绪）：本轮不动，按 active 档稍后再判
    backlogActive = true;
    return;
  }
  if (stamina < MCFG.minStamina) {
    waitingEnergy = false;
    if (!MCFG.autoRefill) {
      backlogActive = false; // 未勾自动补药：等自然回体（10021 唤醒 / idle 兜底重判）
      log.debug('stamina %d < min %d, refill off, idle.', stamina, MCFG.minStamina);
      return;
    }
    var pot = item.pickMostHeld(STAMINA_POTS);
    if (!pot) {
      backlogActive = false; // 想补但无货：空转退避（idle 档）
      log.debug(
        'stamina %d < min %d, refill on but no potion held, idle.',
        stamina,
        MCFG.minStamina,
      );
      return;
    }
    await useStaminaItem(pot.itemId);
    waitingEnergy = true; // 用药后走短档等 10021 刷新再判
    return;
  }
  waitingEnergy = false;

  // 跳日归零：当日已派计数跨自然日重置，令「攻打数量」的当日封顶按新日重新起算
  rollDateIfNeeded();

  // 全局名额闸门
  var free = march.freeSlots();
  if (free <= 0) {
    log.debug('no free march slot, wait for arrival wake.');
    backlogActive = true;
    return;
  }

  var taken = new Set();
  var presetsUsed = new Set(); // 本轮已占用的预设：令「1 预设 = 1 路并发」，杜绝同拍多个勾选行重复占用同一套英雄（→ hero_mutually_exclusive_tip）
  var attempted = 0;
  var succeeded = 0;
  // 轮转派发（雨露均沾）：本轮每个勾选行最多派 1 条，且起始行按持久游标 rrCursor 轮转，
  // 使空闲名额优先轮到「上次排在末尾」的行，杜绝固定首行（如不限的黑暗陆军）在单拍内吃满共享行军队列、把其余勾选行饿死。
  // 并发度由「预设池里本轮尚未占用的可用预设数」决定（非勾选行数）：1 个预设每轮最多派 1 路，勾选多行只是让这 1 路轮流换目标；
  // 2 个预设可同拍各派 1 路（哪怕只勾 1 行，两路打同一种怪）。未填满的空闲名额留 active 档 / 回城唤醒，下一拍游标后移继续均摊。
  var n = segs.length;
  for (var step = 0; step < n && free > 0; step++) {
    var si = (rrCursor + step) % n;
    var seg = segs[si];
    // 「攻打数量」= 该行当日总量上限：当日已派满 count 个即停手（跨自然日 rollDateIfNeeded 归零）；未读到当日计数前保守不派封顶行，防启动瞬间误发；count=0(不限) 不受此限
    // 难民营行例外：配额只拦开信、不拦消费——场上已开的营地继续打，避免信沉没（存量营地 = 已付费）
    var quotaOpen = true;
    if (seg.count > 0) {
      if (!dailyStateLoaded) continue;
      quotaOpen = dailyDone(seg.key) < seg.count;
      if (!quotaOpen && !seg.openItem) continue;
    }
    if (stamina < seg.cost) continue; // 体力不够该档（如 10 人集结扣 20），跳过该行不硬发

    // 道具开营类（难民营）：服务器真值驱动——先消费池里已开营地，池空且明确能打才开信
    if (seg.openItem) {
      var cr = await refugeeCampStep(seg, presetsUsed, taken, quotaOpen);
      if (!aliveFn()) return;
      if (cr.state === 'aborted') return;
      if (cr.state === 'busy') {
        backlogActive = true;
        break; // 1201 同通道在途：本轮到此为止，交下拍/唤醒续派
      }
      if (cr.state === 'rate-limited') {
        rateLimitStreak++;
        log.info(
          'hunt march rate-limited, stop burst and back off. seg=%s streak=%d',
          seg.label,
          rateLimitStreak,
        );
        break; // 撞全局限流：中止本轮剩余行，交退避定时统一重试
      }
      if (cr.state === 'no-plan') {
        log.debug('no free hunt preset this cycle. seg=%s', seg.label);
        backlogActive = true;
        break; // 全池无可用预设（兵在外/本轮已占）：营地留在池里，等回城唤醒
      }
      if (cr.state === 'scan-untrusted') {
        backlogActive = true; // 池未核对（扫描失败/本城读不到）：保持 active，下一拍重扫，不开信
        continue;
      }
      if (cr.state === 'attacked' || cr.state === 'rejected') {
        attempted++;
        if (cr.state === 'attacked') {
          rateLimitStreak = 0;
          free--;
          stamina = Math.max(0, stamina - seg.cost);
          succeeded++;
        }
        if (free > 0) await sleep(cfg.marchInterval, ctxRef && ctxRef.signal);
      }
      // capacity / cooldown / quota / no-letter / no-landing：本行本轮无动作，继续均摊其它行
      continue;
    }

    var sendCmd = seg.rally ? CMD_CREATE_RALLY : CMD_MARCH_WORLD_POINT;
    if (net.isSending(sendCmd)) {
      backlogActive = true;
      break; // 同类写请求在途：本轮到此为止，交下拍/唤醒续派
    }
    var cand = await searchPoint(seg, taken);
    if (!aliveFn()) return;
    if (!cand) continue; // 该行暂无合格候选（906 无点/全被拉黑）→ 跳过该行，不影响其它行本轮的均摊
    var plan = buildPlanFromPool(MCFG.presets, presetsUsed);
    if (!plan) {
      log.debug(
        'no free hunt preset this cycle (all out of troops or already dispatched). seg=%s',
        seg.label,
      );
      backlogActive = true;
      break; // 全池无可用预设（兵在外 / 本轮已占）：整体等回城唤醒，不再逐行空搜
    }
    var ck = cand.x + ',' + cand.y;
    var ret = seg.rally
      ? await createRally(cand, plan)
      : await sendAttack(cand, seg.marchType, plan);
    if (!aliveFn()) return;
    attempted++;
    if (ret.ok) {
      taken.add(ck);
      rateLimitStreak = 0;
      free--;
      // 集结按已知档位扣减估算体力（单打/5连 cost=0 不估算，交由服务器拒 + 退避收敛）
      stamina = Math.max(0, stamina - seg.cost);
      succeeded++;
      bumpDailyCount(seg.key); // 本地当日已打 +1
      log.info('hunt march ok. seg=%s mode=%s x=%d y=%d', seg.label, seg.mode, cand.x, cand.y);
    } else {
      var errKey = rejectErrKey(ret.data);
      if (errKey === ERR_RATE_LIMIT) {
        rateLimitStreak++;
        log.info(
          'hunt march rate-limited, stop burst and back off. seg=%s streak=%d',
          seg.label,
          rateLimitStreak,
        );
        break; // 撞全局限流：中止本轮剩余行，交退避定时统一重试
      }
      blacklist.add(ck); // 点失效/被抢等真拒：拉黑换下一候选（本轮该行该次作废）
      log.info(
        'hunt march rejected. seg=%s x=%d y=%d code=%s why=%s',
        seg.label,
        cand.x,
        cand.y,
        ret.code,
        errKey || '-',
      );
    }
    if (free > 0) await sleep(cfg.marchInterval, ctxRef && ctxRef.signal); // 逐条之间休眠，防 marches 入表延迟超发 + 规避行军时间限流；pause 早醒（循环内 aliveFn 闸门兜住不多发包）
  }
  // 游标后移一位：把「优先补派」权轮给下一行，跨拍均摊（n<=0 时保持 0）
  if (n > 0) rrCursor = (rrCursor + 1) % n;
  // 当日仍有额度未打满的封顶行 → active 档尽快续派；不限行（count=0）只要有空闲名额也留 active；全部封顶行已打满且无不限行 → idle（勿空转）
  var remaining = 0;
  var hasUnlimited = false;
  var campPending = false;
  pruneOwnCamps(Date.now());
  for (var ri = 0; ri < segs.length; ri++) {
    if (segs[ri].count > 0) remaining += Math.max(0, segs[ri].count - dailyDone(segs[ri].key));
    else hasUnlimited = true;
    if (segs[ri].openItem && ownCamps.size > 0) campPending = true; // 池里还有自家营地：active 档尽快打完
  }
  backlogActive = remaining > 0 || (hasUnlimited && free > 0) || campPending;
  if (attempted)
    log.debug(
      'cycle dispatched. attempted=%d succeeded=%d remaining=%d',
      attempted,
      succeeded,
      remaining,
    );
}

/**
 * 单轮调度：跑 cyclePass → 返回下拍间隔（毫秒；<=0=立即补扫）。
 * 择时优先序：限流退避 > 用药后等体力 > 本轮在飞有外部触发 > active/idle 两档。
 * @returns {Promise<number>}
 */
async function cycleRun() {
  await cyclePass();
  if (rateLimitStreak > 0) {
    return Math.min(
      cfg.rateLimitBackoffMs * (1 << Math.min(rateLimitStreak - 1, 5)),
      cfg.rateLimitBackoffMaxMs,
    );
  }
  if (waitingEnergy) return cfg.energyRecheckMs;
  if (cycle.pending) return 0;
  return backlogActive ? cfg.activeScanInterval : cfg.idleScanInterval;
}

/** @type {{kick: function(), pending: boolean}} 调和循环驱动器（fallback 取 active 档） */
const cycle = createCycle({
  log: log,
  alive: aliveFn,
  run: cycleRun,
  fallback: cfg.activeScanInterval,
});

// ── 推送入口 ────────────────────────────────────────────────────────
/**
 * 推送唤醒（去抖）：距上次补扫 < pushScanMinGap 则忽略，靠兜底定时收尾。
 */
function pushWake() {
  if (!aliveFn()) return;
  var wall = Date.now();
  if (wall - lastPushWakeAt < cfg.pushScanMinGap) return;
  lastPushWakeAt = wall;
  cycle.kick();
}

/** @type {Function|null} march.onHomeReturn 退订句柄（防 resume 重激活重复注册） */
var offHomeReturn = null;

/** @type {Function|null} 难民营镜头抑制：net.onPreInbound(10802) 退订句柄（随难民营行开关装/摘） */
var offCamPre = null;

/**
 * 行军到家（10019 复播）→ 名额释放 + 目标可能刷新 → 唤醒补派。
 * 只认本 feat 的打野类行军（marchType 5/42/8）回城；延迟 1.5s 给英雄释放推送落地（同 auto-farm 副防线）。
 * @param {object} m 归一化 March
 */
function onHuntMarchHome(m) {
  if (!aliveFn()) return;
  var mt = m && m.type | 0;
  if (mt !== MT_ATTACK && mt !== MT_COMBO && mt !== MT_RALLY) return;
  ctxRef.setTimeout(function () {
    if (aliveFn()) pushWake();
  }, 1500); // 托管：pause 自动清，不再留空转 timer（回调内 aliveFn 保留作双保险）
}

/**
 * 10021 体力推送：体力变化（回体 / 用药 / 讨伐扣减）→ 去抖唤醒重判体力闸。
 */
function onEnergyPush() {
  pushWake();
}

// ── 生命周期 ────────────────────────────────────────────────────────
/**
 * 安装：取网络底座。缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;
  net = ctx.net;
  if (!net.install()) {
    net = null;
    log.warn('install failed. missing=pocketcc.net');
    return false;
  }
  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 配置灌入：直接整体接收 toModuleCfg 已归一化的运行时配置（绝不二次归一，见文件头「配置链路」）。
 * 运行中即时唤醒一轮让新配置生效。
 * @param {object} partial reactor 推送的 { enabled, minStamina, autoRefill, presets, segs }（toModuleCfg 产出）
 * @returns {object} MCFG
 */
function configure(partial) {
  if (!partial || !partial.segs) return MCFG;
  MCFG = partial;
  syncCamGuard(); // 难民营行可能被勾选/取消 → 同步镜头抑制器
  if (installed && aliveFn()) cycle.kick();
  return MCFG;
}

/**
 * 运行：复位内存态 → 挂 10019/10021 → 点火。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  backlogActive = false;
  waitingEnergy = false;
  rateLimitStreak = 0;
  lastPushWakeAt = 0;
  blacklist = new Set();
  rangeBroken = new Set();
  refugeeWaiters = [];
  refugeeNoLetterNoted = false;
  ownCamps = new Map();
  campScanInFlight = false;
  lastCampScanAt = 0;
  lastCampScanOk = false;
  lastLetterAt = 0;
  ensureDailyLoaded(); // 读回当日已打计数（面板「已打」列与本地计数闸门依赖）
  ctx.on.push(PUSH_ENERGY, onEnergyPush);
  ctx.on.push(PUSH_TILEINFO, onTilePush); // 自家难民营 tile 增量（创建/销毁的真值来源，不 kick）
  ctx.on.push(PUSH_FIND_REFUGEECAMP, onRefugeeCampPush);
  if (offHomeReturn) offHomeReturn(); // 先退再挂，防 resume 重激活重复注册
  offHomeReturn = march.onHomeReturn(onHuntMarchHome);
  syncCamGuard(); // 难民营行启用则装镜头抑制 + 抢跑登记 10802 落点
  ensureHammerBounds(44, false); // 预热战锤服务端等级（面板区间与派发共用缓存；失败等下次重试）
  var onSegs = 0;
  for (var i = 0; i < MCFG.segs.length; i++) if (MCFG.segs[i].on) onSegs++;
  log.info('started. presets=%d segsOn=%d', MCFG.presets.length, onSegs);
  cycle.kick();
}

/**
 * 停用：收 march.onHomeReturn 常驻复播句柄与镜头抑制（非 ctx 级、框架不代退）；cycle 靠 alive() 自然停摆。
 * 生命周期定时器（1500ms 唤醒/难民营等待）已 ctx 托管由框架代清，难民营等待另经 signal abort 早醒收口。
 */
function pause() {
  if (offHomeReturn) {
    offHomeReturn();
    offHomeReturn = null;
  }
  if (offCamPre) {
    offCamPre();
    offCamPre = null;
  }
  nav.camGuard.uninstall(); // 摘镜头抑制：还原游戏跳转方法
  // 兜底唤醒在途「等 10802」的 resolver（回 null）：主路径是 signal abort 早醒（wrapper 自摘），
  //   这里再扫一遍防漏（正常时列表已空，空操作）
  var ws = refugeeWaiters;
  refugeeWaiters = [];
  for (var wi = 0; wi < ws.length; wi++) ws[wi](null);
}

// ── 面板 descriptor ─────────────────────────────────────────────────
/**
 * 生成 defaults：全局项 + 怪物清单固定行（每种怪一行，默认未勾选、数量 1、该行默认打法；等级不入配置，固定搜最高档）。
 * @returns {object}
 */
function buildDefaults() {
  var huntlist = MONSTERS.map(function (mo) {
    return {
      key: mo.key,
      count: 1,
      mode: mo.defaultMode,
      on: false,
    };
  });
  return {
    enabled: false,
    minStamina: 0,
    autoRefill: false,
    presets: [],
    huntlist: huntlist,
  };
}

/**
 * 生成 fields：全局区（体力下限 / 自动补药 / 打野预设池）+ 怪物清单（表格，固定行）。
 * @returns {object[]}
 */
function buildFields() {
  var catalog = MONSTERS.map(function (mo) {
    return {
      key: mo.key,
      label: mo.label,
      groupType: mo.groupType,
      pointType: mo.pointType,
      // 野怪行本地表实时、战锤服务端下发、难民营无等级（仅用于行 title 说明，不是可搜索范围）
      levelMode: mo.openItem ? 'none' : mo.pointType === 1 ? 'dynamic' : 'server',
      defaultCount: 1,
      defaultOn: false,
      defaultMode: mo.defaultMode,
      maxCount: mo.maxCount,
      openItem: mo.openItem || 0,
      modes: mo.modes.map(function (mk) {
        return { value: mk, label: MODES[mk].label };
      }),
    };
  });
  return [
    {
      key: 'minStamina',
      label: '体力下限(≥才开打)',
      type: 'number',
      min: 0,
      step: 1,
      hint: '体力低于此值即停手；配 0 = 不设门槛',
    },
    {
      key: 'autoRefill',
      label: '体力不足自动补药',
      type: 'checkbox',
      hint: '勾选则体力不足时自动用持有量最多的体力药剂补足；不勾则不足即空转等回体',
    },
    {
      key: 'presets',
      label: '打野战斗预设池',
      type: 'presetpool',
      max: 8,
    },
    {
      key: 'huntlist',
      label: '怪物清单',
      type: 'huntlist',
      catalog: catalog,
      todayText: todayText,
      // 每行等级区间的系统上下限（同步快照；战锤首次渲染会后台查 1029，回来重绘）
      levelBounds: boundsForMonster,
    },
  ];
}

reactor.register({
  id: 'autoHunt',
  label: '自动打野',
  storageKey: 'pocketcc.feat.autoHunt',
  symbols: ['presetMarch', 'heroController', 'mechaController', 'formationAdv', 'marchStorage'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: true,
  defaults: buildDefaults(),
  fields: buildFields(),
  toModuleCfg: function (c) {
    return normalizeHunt(c);
  },
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
