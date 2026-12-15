/**
 * 异能秘境 feat（reactor id:'secretRealm'，活动设置分组）装配层。
 *
 * 门控：reactor 放行秘境图与家园大厅；七地图引擎的闸门仍是 realmActive()，组队另用 teamActive()
 *   = !realmActive()（家园/世界地图组队，进战场即停）；各引擎每拍/每事件复检，非对应场景即长睡。
 *   面板可用性另按活动阶段置灰（不在秘境图且活动未开启/实例未接管时整卡置灰，仅观感，不影响配置与启用）。
 * 总闸：feat enabled。拾取/增益井/拍宠物/BOSS 攻打+投喂+石头/商店低保/编队治疗默认生效、无独立开关；
 *   自动驾驶（含攻击警告应对）有面板开关（默关）；侦察囤情报无开关——选抓宠（drivePetLevel>0）且自动驾驶开启即默认生效。
 *
 * 引擎分工（细节见各文件头）：
 *   • capture.js 拍宠物：已在拍异能兽/BOSS（push 21530 capturingPetPos，BOSS 带 boss:1）后接管拍节奏——
 *     免费手拍打底、拖拽推送（21527 type=2，窗 2.0s）到达即拍、能量满 3 格放高分持续拍；心动时刻（type=5）
 *     投喂弹窗择优投喂后立刻关掉。只有大BOSS 窗额外自费投 behave 行 5/6 道具（8546）；不找怪、不派兵。
 *   • pickup.js 拾取：掉落箱物品/掉落箱宠物/资源点 bag 三类合并；面板按道具 ID 聚合，每行一个目标持有量 T，
 *     行内「拾」「店」是把它推向 T 的两个渠道（物品只有持有上限，没有渠道上限）；行首拖拽排序＝拾取优先级。
 *   • 增益井 buff：仅队长可装；三个槽位按 effect_buff 分类不重复（表内 6 类，默认拿 9200001/9200004/9200006），
 *     同类只在更强时等价替换；全不勾＝不限。
 *   • heal.js 编队治疗（系统默认，无开关）：白名单恒取 dataConfig(3035) 全量，掉血阈值系统常量
 *     tuning.healLossPct(10%)，受伤判据取 8584 应答的 armyPower/maxArmyPower，一拍一件逐件续拍
 *     直到恢复到阈值以上或用光，marchId 复用应答里的 Int64 对象。
 *   • boss.js BOSS 攻打（固定档 BOSS_AUTO，无面板开关）：push 21535 `state===21` 且自己停在**同区域** 176 平台时
 *     发 8521；石头档读 21539 账本逐点发 8548。区域配对是服务器独占判据，客户端不查 esrId，本地靠
 *     「试探 + 撞 enigma_realm142 降级该(平台,BOSS) 对」学习，被 142 拒时不拉黑 bossId。攻打/投喂/石头恒开、
 *     轮次无限、就近选档、relocate 恒关；仅队长可发（8521 驱动的是全队那一条行军）。
 *   • shop.js 商店补货：**低保（type3 跨店限量箱）为系统默认前置闸——无面板开关、与自动驾驶/清单勾选无关、
 *     队长队员同权**：到店先买低保，晶块不够买低保时本轮商店什么都不买；买到（或全场额度尽）后才轮到
 *     补货清单（#grabType3 只由前置闸调用）。补货项＝条目 shop=1 的道具；香肠 41011 恒补到 10（#grabSausage，
 *     与自动驾驶解耦：停店即买）；补货总闸＝清单任一行勾了「店」/自动驾驶开启/香肠低于目标（低保闸不受总闸限制）。
 *     **只在队伍已停靠 161 商店点（marchState=ARRIVED）时买货**，本引擎绝不开车，到店由 pilot kickShop 叫醒；
 *     到店先 8540 拉货单（每次到店只一次——8540 重查会把本店非 type3 货位的 getTime 归零），再逐项 8542 买；
 *     货行买完（`_lastNum=0`）而 T 未达时发 8543 刷新（每次扣 1 个 41010，dataConfig 3029 预检，余额耗尽即停）；
 *     type3 跨店限量不可刷。货表 `enigma_secret_realm_shop` 只运行时可枚举（离线无数据）。
 *   • pilot.js 自动驾驶：其余引擎都是「到点即干活」，本引擎是唯一的方向盘——决定下一个去哪。三源数据
 *     （表商店锚点 + 服务器权威 BOSS 坐标 + 901 主动拉视口）；受击逃帐→回攻→BOSS 档（21 开打 / 22 读秒窗上平台）
 *     →商店档→资源巡航→探索；到点 161 驻留买货、173/163 拿空即走、176/177 交给 boss.js。攻击警告应对
 *     （21534 验真后撤离/硬刚）已并入本引擎威胁块，仅队长自动驾驶生效；开启时 boss.js 让出非 BOSS 点的攻打行军；仅队长可发 8521。
 *     自动驾驶档不抓宠（drivePetLevel=0）时若已停在 172 野宠点立即撤出（beast-off-leave 档：不攻打、不拍、不当落脚）；
 *     手动档（drive 关）不接管拍宠节奏——capture 对任何星级都照常自动拍。
 *   • scout.js 侦察囤情报（无面板开关，派生闸＝自动驾驶开启且抓宠等级>0）：对 10018 快照里的就近野生点（172）先
 *     8536 BEAST_INFO 免费预检（应答带 beastId 即「已侦察」，直接囤、不花道具），无 beastId 且道具/冷却允许才
 *     8537 BEAST_SCOUT（扣 1 个 41001）；品质取 `enigma_beast[beastId].quality` 攒进内存缓存喂抓宠品质闸。
 *     只囤情报，不改变任何行车/攻打行为（172 不在巡航档）。
 *
 * 秘境是「独立活动/独立地图/独立战斗体系/独立背包」的隔离世界：
 *   - 场景名沿用 NWorldMap，进入标志是 watchingType===PAB（isPabBattleMap）；
 *   - 独立背包 roomBagInfo：与玩家主背包 UserData.bagInfo 无关，通过 ENIGMA_SECRET_ROOM_BAG_INFO push 同步；
 *   - 独立协议通道：req 走 TMWatchNetMgr.sendPBV2 → NetMgrSimple WebSocket，resp 回主 NetReciver；
 *   - **秘境隔离**：core/scene-watcher.js 的 world 门对 kind===pab 收口——秘境图内除显式声明 kinds:['pab'] 的
 *     本 feat 外一律 pause，故本 feat 无需声明 offInCombat，日常/战斗类 feat 也不用逐个声明。
 *
 * 分层：index.js 装配 + 七地图引擎（capture/pickup/heal/boss/shop/pilot/scout）+ 组队引擎（team.js，写包前过 session.js 场次闸）+ constants.js 协议字典；
 *   feats 间不互 import。
 */
import { reactor } from '../../../core/reactor.js';
import { createLog } from '../../../core/log.js';
import { exposeDebug } from '../../../core/devtools.js';
import { scene, gameData, gameConf, l10n, ui } from '../../../core/game-api.js';
import { secretRealm } from './api.js';
import { CaptureEngine } from './capture.js';
import { PickupEngine } from './pickup.js';
import { HealEngine } from './heal.js';
import { BossEngine } from './boss.js';
import { ShopEngine, shopItemIdSet, shopType3ItemIds } from './shop.js';
import { PilotEngine } from './pilot.js';
import { PLANS, planIds } from './plans.js';
import { ScoutEngine } from './scout.js';
import { TeamEngine, sanitizeTeamUids, sanitizeTeamPresets } from './team.js';
import { sunLocked, sessionStatusText } from './session.js';
import {
  CMD_MARCH_MOVE,
  TABLE_ITEM,
  TABLE_RSS_STATION,
  TABLE_BEAST,
  TABLE_BEAST_TYPE,
  TABLE_EFFECT_BUFF,
  ITEM_TYPE_PAB,
  DEFAULT_BUFF_EFFECTS,
  BUFF_SLOT_MAX,
  QUALITY_HIGH,
} from './constants.js';
import { configs, findFeature, saveFeature, applyFeature } from '../../../core/registry.js';
import { bus, EVT } from '../../../core/bus.js';

/** @type {ReturnType<createLog>} feat 日志器（tag=SECRETM，沿用 createLog 大写模块名规范） */
const log = createLog('SECRETM');

/** @type {object|null} reactor 上下文（install/run 时置入） */
var ctxRef = null;
/**
 * 当前激活的引擎实例（run 建、pause 停）。必须持有引用，否则引擎的 `stop()` 在全仓无调用方：
 *   reactor pause 只摘 ctx.on.* 登记的触发器，管不到引擎自建的 #timer / 在飞 await 循环，
 *   不存引用就会让「暂停前的陈旧快照」在 resume 后被旧引擎继续发成写请求。
 * @type {{pickup:object|null, capture:object|null, heal:object|null, boss:object|null, shop:object|null, drive:object|null, scout:object|null, team:object|null}}
 */
var engines = {
  pickup: null,
  capture: null,
  heal: null,
  boss: null,
  shop: null,
  drive: null,
  scout: null,
  team: null,
};
/**
 * 终局闩（大BOSS 死局→奖励弹窗 hold→本场收场）的**模块级**快照：
 *   `{fb, phase, until}`（fb=fightBeginTime 毫秒）。pilot 每次相位转场经 env.noteMatchOver 写穿；
 *   放模块级而非引擎实例：pause/resume/开关翻转会重建引擎（run 重跑），实例态会丢——
 *   用户拍板「大BOSS 死后哪怕再勾启用也不复活」，闩必须活过引擎重建；换场 fb 不同自然失效。
 *   页面刷新会丢（边界登记：刷新后同场再开驾驶会重新巡航，不假装跨会话持久）。
 * @type {{fb:number, phase:string, until:number}|null}
 */
var matchOver = null;
/**
 * WORLD_CHANGE 总线退订句柄（run 订阅、pause 退订）：世界态翻转（进图/切图）直接影响
 *   teamActive()=!realmActive()，须立即唤醒组队引擎复检，不等它从长睡里自然醒。
 * @type {function():void|null}
 */
var offWorld = null;
/**
 * 面板模块配置（configure 推入，引擎惰性读）：物品拾取/增益井/拍宠物三大能力默认生效、无独立开关，这里只剩可配置的子项——
 *   pickItems=itemlist 状态对象 `{ [idStr]: {on:0|1, shop?:0|1, max:number} }`，idStr 前缀 `item:`（道具维度，含资源点产出）/`pet:`；
 *     on=拾取渠道、shop=商店补货渠道（仅货表在售道具可勾）、max=两渠道共用的目标持有量 T；
 *   pickOrder=拖拽得到的池 key 序（下标即优先级，未排过序为空数组）；pickRank=它的反查表 `{key: idx}`（引擎用）；
 *   buffEffects=要拿的增益类（effect_buff 数组，默认三类；空=不限即六类全要）；
 *   boss=BOSS 攻打档 {enabled,order,maxRounds,stone,relocate,feed,smallBossMode,progress}：攻打/投喂/石头恒开、轮次无限、就近选档、
 *     relocate 恒关（不自动挪台）——大小BOSS 时间错开不同现，次序项不影响选目标；smallBossMode=面板「小BOSS 攻打」
 *     （0=不打 / 1=只打一只（就近，一局锁一次）/ 2=两只都打（左上先 1 刀→右下打到底））；
 *     progress=运行时进度账（leftHits 左上已成行刀数、soloPick 就近锁定的位置、soloHits 锁定只已成行刀数，
 *     场次键变化即清零，pilot 只读同账选平台）；大BOSS 表 region===21 恒打不受限；仅队长可发（引擎内 isTeamLeader 已闸）；
 *   shop=商店补货派生总闸 {enabled}（enabled 非用户勾选，而是 pickItems 是否存在 shop=1 项的派生态；且**只在队伍已停靠 161 商店点时**补货，见 shop.js；
 *     低保 type3 前置闸不受本总闸与 drive 约束——系统默认行为，队长/队员同权）；
 *   drive=自动驾驶 {enabled,wildEngage,bossEngage,shopDwellMs,hopMaxSec,petLevel,planeLeadSec,drivePlan}（enabled=面板 driveEnabled 总闸（默关）；wildEngage=driveWildEngage 野外区域迎敌 select（'evade'=主动避战（缺省，验真后的攻击警告即撤往就近安全点，警告第一优先级、任何进行中的事情让位）/'stand'=硬刚到底（原地应战不自动撤离））；bossEngage=driveBossEngage BOSS区域迎敌 select（'stand'=硬刚到底（缺省，平台是稀缺争夺位、1 局定胜负）/'evade'=主动避战）；两域仅队长自动驾驶生效，主动避战受交战锁约束（正式交战后奉陪到底、连输败退，见 pilot.js #fightLockKey）；BOSS 窗上平台/大BOSS 前定点商店勤务归开车方案（plans.js 含 BOSS 档即上平台、default 方案 shopErrand 旗标即勤务）；战败复活/连输 2 场即逃为系统默认行为（无子闸）；shopDwellMs=到店驻留毫秒（面板秒×1000，默认 25000）；mateDwellMs=队长领完后供队员继续拾取的停留窗毫秒（面板秒×1000，默认 5000；0=领完即走，井/箱真被领空则无论剩余都立即走，见 work-mode.js）；hopMaxSec=巡航单跳车程上限秒（面板 driveHopSec，默认 10；超限不长途直冲、就近资源/平台/野怪作跳板，见 pilot.js）；petLevel=drivePetLevel 抓宠等级 select（0=不抓宠：全程不去 172、已在 172 立即撤出且 capture 拒拍普通野宠窗；1~4=至少 N 星，喂给 #objective('beast') 的 minQ，见 pilot.js/plans.js beastOff）；planeLeadSec=drivePlaneLeadSec 大BOSS 开台前预置挪台窗口秒（夹 [0,600]，缺省 60=1 分钟，见 pilot.js #bossWindow lead 档）；drivePlan=开车方案 id（缺省 'default'，§15.8），见 pilot.js）。
 *   侦察无 modCfg 键：scout.js 直读 drive.enabled && drive.petLevel>0 派生闸（选抓宠即默认先侦察确认星级）。
 * @type {{pickItems:Object<string,{on:number,max:number,shop?:number}>, pickOrder:string[], pickRank:Object<string,number>, buffEffects:number[], boss:object, shop:{enabled:boolean}, drive:{enabled:boolean,wildEngage:string,bossEngage:string,shopDwellMs:number,mateDwellMs:number,hopMaxSec:number,petLevel:number,planeLeadSec:number,drivePlan:string}, team:{mode:string,day:string,uids:Array<{uid:string,name:string,on:boolean}>,autoMarch:boolean,autoGo:boolean,goDelayMin:number,presets:number[]}}}
 */
/**
 * BOSS 攻打固定档（面板只留一项「小BOSS 攻打」smallBossMode，其余无开关；该行随自动驾驶开关显隐）：攻打/投喂/石头恒开、轮次无限、就近选档，relocate（自动挪台，风险最高）恒关。
 *   仅队长可发——8521 驱动的是全队那一条行军（boss.js 内 isTeamLeader 已闸）；大小BOSS 时间错开、不同现，
 *   故次序项不影响选目标，order 保留 'guard' 仅因 boss.js #orderCmp 需要一个合法值。
 *   smallBossMode 由 buildModuleCfg 从面板归一注入（本常量里的 0=不打小BOSS）；progress 运行时新建
 *   （leftHits 记左上已成行刀数——两只都打时打满 1 刀即转右下；soloPick/soloHits 供只打一只锁定就近一只）。
 * @type {{enabled:boolean,order:string,maxRounds:number,stone:boolean,relocate:boolean,feed:boolean,smallBossMode:number}}
 */
const BOSS_AUTO = Object.freeze({
  enabled: true,
  order: 'guard',
  maxRounds: 0,
  stone: true,
  relocate: false,
  feed: true,
  smallBossMode: 0,
});

var modCfg = {
  pickItems: {},
  pickOrder: [],
  pickRank: {},
  buffEffects: DEFAULT_BUFF_EFFECTS.slice(),
  boss: Object.assign({}, BOSS_AUTO, {
    progress: { key: 0, leftHits: 0, soloPick: 0, soloHits: 0 },
  }),
  shop: { enabled: false },
  drive: {
    enabled: false,
    wildEngage: 'evade',
    bossEngage: 'stand',
    shopDwellMs: 25000,
    mateDwellMs: 5000,
    hopMaxSec: 10,
    drivePlan: 'default',
  },
  leave: { enabled: false },
  scout: { enabled: false },
  team: {
    mode: 'leader',
    day: 'sat',
    uids: [],
    autoMarch: false,
    autoGo: false,
    goDelayMin: 0,
    presets: [1, 0, 0],
  },
};

/**
 * 是否在异能秘境地图（真正场景闸门）：主世界场景名 NWorldMap 且 watchingType===PAB（isPabBattleMap）。
 * @returns {boolean}
 */
function realmActive() {
  return scene.name() === 'NWorldMap' && secretRealm.isPabBattleMap();
}

/** 组队只在非秘境战场执行：家园/世界地图建队、审批、派兵；进战场后队伍已定型、派兵已完成，引擎空转长睡。 */
function teamActive() {
  return !realmActive();
}

/**
 * 从配置表行取一个可展示的中文名：优先 `.name`（loc 键）→ `l10n.text()` 翻译；回退 `#id`。
 * @param {object} row 表行
 * @param {string|number} id 主键（用于回退展示）
 * @returns {string}
 */
function rowLabel(row, id) {
  const raw = row && (row.name || row.itemName || row.desc);
  if (raw) {
    try {
      const t = l10n.text(String(raw));
      if (t && t !== String(raw)) return t;
    } catch (e) {
      /* 翻译失败降级到原键 */
    }
    return String(raw);
  }
  return '#' + id;
}

/**
 * itemlist 状态对象的道具维度键前缀（`item:{itemId}`）；与 pickRow 查表口径一致。
 * @type {string}
 */
const KEY_ITEM = 'item:';

/**
 * itemId → 道具中文名（ITEM 表 `.name` loc 键 → 译文）；行缺失回 `#item:{id}`。
 * 资源点行本身无名字，名字来自它产出的道具（PabBagItem.updateResourceItem：`getTableDataById(rss_station, specId)` → `.item` → 画该道具图标）。
 * @param {number|string} itemId 道具 id
 * @returns {string}
 */
function itemLabel(itemId) {
  const row = itemId ? l10n.tableRow(TABLE_ITEM, itemId) : null;
  return row ? rowLabel(row, itemId) : '#' + KEY_ITEM + itemId;
}

/**
 * ITEM 行 → 游戏自身的持有上限。判据在 RealPabController.checkItemNumMax：
 * 只有 `type===171 && para1_v1` 的道具会被游戏按 `getItemNumById >= para1_v1` 拦住（弹 enigma_item_max_001），
 * 其余 type 直接返回 undefined → 游戏不拦，只有用户填的 max 起作用。
 * @param {object|null} row ITEM 表行
 * @returns {number} 上限（0 = 游戏不设限）
 */
function capOfItemRow(row) {
  if (!row || Number(row.type) !== ITEM_TYPE_PAB) return 0;
  return Math.max(0, Math.floor(Number(row.para1_v1) || 0));
}

/**
 * itemId → 游戏自身上限（面板重刷不重复查表；只缓存查到行的结果，表未就绪下次重查）。
 * @param {number|string} itemId 道具 id
 * @returns {number} 上限（0 = 游戏不设限）
 */
const _itemCap = {};
function itemCap(itemId) {
  const k = String(itemId);
  if (_itemCap[k] != null) return _itemCap[k];
  let row;
  try {
    row = l10n.tableRow(TABLE_ITEM, itemId);
  } catch (e) {
    /* 表未就绪 → 本次不缓存 */
    return 0;
  }
  if (!row) return 0;
  _itemCap[k] = capOfItemRow(row);
  return _itemCap[k];
}

/**
 * 异能兽 cfgId → 物种中文名（EnigmaBeastResCfg.getTypeCommonName：`enigma_beast_type[cfg.type].name1` 再过 getText）。
 * 物种名按 type 缓存（全表枚举时同一物种多品质行很多，避免逐行查表）。
 * @type {Object<number,string>}
 */
const _beastTypeName = {};

/**
 * 异能兽 cfgId → 显示名（取不到回 `#pet:{cfgId}`）。
 * @param {object} row enigma_beast 行
 * @param {number|string} cfgId 配置 id
 * @returns {string}
 */
function beastLabel(row, cfgId) {
  const type = row ? Number(row.type) : 0;
  if (!type) return '#pet:' + cfgId;
  if (!_beastTypeName[type]) {
    const trow = l10n.tableRow(TABLE_BEAST_TYPE, type);
    const key = trow && (trow.name1 || trow.name_type);
    if (key) {
      const t = l10n.text(String(key));
      _beastTypeName[type] = t && t !== String(key) ? t : String(key);
    } else {
      _beastTypeName[type] = '';
    }
  }
  return _beastTypeName[type] || '#pet:' + cfgId;
}

/**
 * 增益 buff 选项列表（面板 multiopts 数据源）：枚举 rss_station 里 `effect_buff != 0` 的行，
 * 按 effect_buff 去重成「增益类」（秘境三类：行军加速/伤害加深/攻击增强），类名取
 *   `EFFECTBUFF[effect_buff].string` 的 loc 译文（同 PabBuffItem.updateBuffNode）。
 * @returns {Array<{value:number,label:string}>}
 */
function buildBuffOptions() {
  const out = [];
  const seen = {};
  try {
    const rows = l10n.tableRows(TABLE_RSS_STATION) || [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const eff = r ? Number(r.effect_buff) || 0 : 0;
      if (!eff || seen[eff]) continue;
      seen[eff] = 1;
      let label = '增益#' + eff;
      const erow = l10n.tableRow(TABLE_EFFECT_BUFF, eff);
      const key = erow && erow.string;
      if (key) {
        const t = l10n.text(String(key));
        label = t && t !== String(key) ? t : String(key);
      }
      out.push({ value: eff, label: label });
    }
  } catch (e) {
    /* 表未就绪 → 空选项（面板不显示可勾项，引擎按「不限」跑） */
  }
  return out;
}

/**
 * 构建物品拾取面板的完整池（itemlist 数据源）。**按道具 ID 聚合**，两类来源合成一行：
 *   - `item:{itemId}` = ITEM 表 `type===171` 行（掉落箱物品，全表只 2 行）
 *     ∪ enigma_secret_realm_rss_station 非 buff 行的 `.item`（资源点产出道具，type 为 33/166/167 等）。
 *     rss_station 按点位分行，同一道具对应几十行（item=41001 有 44 个 specId、item=41009 有 5 个），逐 specId
 *     列行会出大量同名项；而数量上限本就按 `getItemNumById(itemId)` 计 → 只有道具维度语义正确。
 *   - `pet:{cfgId}`   = enigma_beast 全表（掉落箱宠物，不合并）。
 *   两渠道可得性：`shopSellable` = 该道具在货表 enigma_secret_realm_shop 在售（shopItemIdSet 运行时枚举），不在售/表未就绪时「店」勾选置灰；
 *   `pickDisabled` = 该道具无任何掉落/资源点来源（仅商店在售，如各档异能诱饵/秘境护盾）时「拾」勾选置灰；`pet:` 行恒 channel2Disabled（宠物不经商店售卖）。
 * 表未就绪/符号缺失时 try/catch 兜住，回空数组——面板显示「池为空」但不致命。
 * @returns {Array<{id:string,label:string,cap:number,shopSellable?:boolean,pickDisabled?:boolean,channel2Disabled?:boolean}>}
 */
function buildPickPool() {
  const rows = [];
  /** @type {Object<string,1>} 已登记的道具行（防两类来源重复、防多点位重复） */
  const seen = {};
  // 商店在售集（货表离线无数据，只运行时可枚；表未就绪回空对象 → 全部置灰，面板下次重刷自然恢复）
  const shopSet = shopItemIdSet(l10n);
  // type3（跨店共享限量、整场活动限购，如「传奇百兽碎片自选箱」）道具不进面板清单，由商店引擎到店按最高优先级自动买（见 shop.js #grabType3）
  const t3Set = shopType3ItemIds(l10n);
  try {
    const itemRows = l10n.tableRows(TABLE_ITEM) || [];
    for (let i = 0; i < itemRows.length; i++) {
      const r = itemRows[i];
      if (r && Number(r.type) === ITEM_TYPE_PAB && r.id != null && !t3Set[Number(r.id)]) {
        seen[KEY_ITEM + r.id] = 1;
        rows.push({
          id: KEY_ITEM + r.id,
          label: rowLabel(r, r.id),
          cap: capOfItemRow(r),
          shopSellable: shopSet[Number(r.id)] === 1,
        });
      }
    }
  } catch (e) {
    /* 表未就绪 → 跳过 */
  }
  try {
    const rssRows = l10n.tableRows(TABLE_RSS_STATION) || [];
    for (let i = 0; i < rssRows.length; i++) {
      const r = rssRows[i];
      if (!r || r.id == null) continue;
      if (Number(r.effect_buff) !== 0) continue; // buff 类走增益井 buffEffects 链路，不入拾取清单
      // rss_station 行无名字字段（PabBagItem.updateResourceItem 只读 .item/.item_num）→ 名字取它产出的道具，并按该道具合并成一行
      const itemId = Number(r.item) || 0;
      if (!itemId || t3Set[itemId] || seen[KEY_ITEM + itemId]) continue;
      seen[KEY_ITEM + itemId] = 1;
      rows.push({
        id: KEY_ITEM + itemId,
        label: itemLabel(itemId),
        cap: itemCap(itemId),
        shopSellable: shopSet[itemId] === 1,
      });
    }
  } catch (e) {
    /* 同上 */
  }
  // 仅商店在售、无任何掉落/资源点来源的道具（如各档异能诱饵、秘境护盾）：
  //   必须补进持有清单才能勾「店」补货；无拾取来源 → pickDisabled（「拾」置灰）。
  //   type3（跨店共享限量、整场活动限购）已在上面排除——不进面板，由商店引擎到店自动买。
  for (const itemIdStr of Object.keys(shopSet)) {
    const itemId = Number(itemIdStr) || 0;
    if (!(itemId > 0) || t3Set[itemId] || seen[KEY_ITEM + itemId]) continue;
    seen[KEY_ITEM + itemId] = 1;
    rows.push({
      id: KEY_ITEM + itemId,
      label: itemLabel(itemId),
      cap: itemCap(itemId),
      shopSellable: true,
      pickDisabled: true,
    });
  }
  try {
    const beastRows = l10n.tableRows(TABLE_BEAST) || [];
    for (let i = 0; i < beastRows.length; i++) {
      const r = beastRows[i];
      if (!r || r.cfgId == null) continue;
      rows.push({ id: 'pet:' + r.cfgId, label: beastLabel(r, r.cfgId), channel2Disabled: true });
    }
  } catch (e) {
    /* 同上 */
  }
  return rows;
}

/**
 * 活动快照的「场次相关」指纹：面板状态行与「参赛场次」置灰只依赖这四项。
 * @returns {string} 无快照回空串
 */
function sessionRevision() {
  const s = secretRealm.activitySnapshot();
  if (!s) return '';
  return [s.state, s.fightMs, s.stageEndMs, (s.battlesMs || []).join(',')].join('|');
}

/**
 * 落一次活动快照（9470 应答 / 21538 推送的统一入口）：场次相关字段翻转时推一次面板刷新。
 *   select 的函数式 options 只在渲染时求值一次，不播报则面板开着时「周日」置灰不会自愈
 *   （服务端 19:30 自动登记 fightTime 后仍灰）。只发 ui.refresh（重算只读文本与函数式下拉），
 *   不 rebuild 卡片，避免打断用户正在操作的面板。
 * @param {object|null} info 服务端 info
 */
function noteActivityAndRefresh(info) {
  const before = sessionRevision();
  secretRealm.noteActivityInfo(info);
  if (sessionRevision() !== before) bus.emit(EVT.UI_REFRESH);
}

/**
 * 装配注入两引擎的运行底座（全走 getter 惰性读实时态，引擎不反向 import 本文件避免循环依赖）。
 * 引擎自己 import 的 constants（tuning/specId/表名）不经 env 透。
 * @returns {object} env
 */
function buildEnv() {
  // 扩展自身 8521 意图队列（1115 问题5/10 手动接管检测）：发送前记 {x,y,ts}，pilot 经 ctx.on.req(8521)
  //   订阅本端发包与本队列匹配——命中=扩展自身行为（消费掉），不命中=用户手动行军 → 暂停驾驶。
  //   sendSecret(8521) 与 sendMarch 双口都记（boss 走 sendMarch→原 sendSecret，只包一口会漏）。
  const marchIntents = [];
  const noteMarchIntent = function (data) {
    const x = Math.floor(Number(data && data.x));
    const y = Math.floor(Number(data && data.y));
    if (!(x > 0) || !(y > 0)) return;
    const now = Date.now();
    marchIntents.push({ x: x, y: y, ts: now });
    // TTL + 容量双清扫：未匹配的意图（发包被在途闸拦下等）只留近 10s/16 条，防无界增长
    while (marchIntents.length && (marchIntents.length > 16 || now - marchIntents[0].ts > 10000))
      marchIntents.shift();
  };
  return {
    alive: function () {
      return !!(ctxRef && ctxRef.alive());
    },
    realmActive: realmActive,
    teamActive: teamActive,
    net: ctxRef && ctxRef.net,
    cfg: function () {
      return modCfg;
    },
    // 发包两口薄包装：自动注入宿主当前取消信号（每次 activate 新建），pause 后在飞守卫 abort 早收口，
    //   不再白等满 4s 超时窗；其余只读方法原样透传。引擎侧 18 处调用点零改动。
    //   8521 双口（sendSecret/sendMarch）额外记 intent（手动接管检测，见 buildEnv 头部队列注）。
    secret: Object.assign({}, secretRealm, {
      // 引擎自己拉的 9470 也走统一入口：落地后场次翻转即时刷面板（与 21538 推送同口径）
      noteActivityInfo: noteActivityAndRefresh,
      sendSecret: function (cmd, data) {
        if (cmd === CMD_MARCH_MOVE) noteMarchIntent(data);
        return secretRealm.sendSecret(cmd, data, ctxRef && ctxRef.signal);
      },
      sendSecretJson: function (cmd, data) {
        return secretRealm.sendSecretJson(cmd, data, ctxRef && ctxRef.signal);
      },
      sendMarch: function (x, y) {
        noteMarchIntent({ x: x, y: y });
        return secretRealm.sendMarch(x, y);
      },
    }),
    gameData: gameData,
    gameConf: gameConf,
    l10n: l10n,
    // 心动时刻（投喂弹窗）投完要原生收窗，不留给弹窗自己的倒数归零再随机投一票
    ui: ui,
    log: log,
    // 方向盘→商店引擎的「催买」口：pilot 到达 161 时踢一脚。商店引擎平时睡满 shopSweepMs(10min)，
    //   而队伍到店只停 driveShopDwellMs(25s)——不叫醒就是「到店也不买货」。
    //   惰性取 engines.shop（env 在 run() 里先于引擎构造，故只能闭包读模块级引用）。
    kickShop: function () {
      const e = engines.shop;
      if (e && typeof e.kick === 'function') e.kick();
    },
    // 商店引擎→方向盘的账本口：8540/8542/8543 应答后回写本店 `time/sausage/piece`。
    //   pilot 的 shopStage 节拍、选店「香肠没买过」优先、exitStage 的百兽箱判据全靠这本账；
    //   shop 引擎本身不开车，账只喂给方向盘做选点排序。
    markShopLedger: function (key, patch) {
      const e = engines.drive;
      if (e && typeof e.markShopLedger === 'function') e.markShopLedger(key, patch);
    },
    // 商店引擎→方向盘的「刷店止损，提前离店」口（四-2）：连续刷不中香肠货位达阈 → 本店停刷，
    //   若正驻留该店则截短驻留当拍离店（防重派靠 pilot 离站 #consume）。读不到（pilot 未起）静默降级。
    shopRefreshGiveUp: function (key) {
      const e = engines.drive;
      if (e && typeof e.shopRefreshGiveUp === 'function') e.shopRefreshGiveUp(key);
    },
    // 拾取引擎→方向盘的「队长已领完（本轮无可领候选）」口：pickup 不引 pilot（§14.1 零引用红线），经 env 惰性回灌。
    //   服务器看仍非空（余货是队员的）→ 判空失效→只能由 pickup 主动报；pilot 收到开始「队员拾取窗口」，
    //   不再即时离站（窗口 0 才当拍走）。凭窗防重派靠离站时的 #consume。读不到（pilot 未起）静默降级。
    markTileDone: function (key) {
      const e = engines.drive;
      if (e && typeof e.markTileDone === 'function') e.markTileDone(key);
    },
    // 终局闩三口（pilot 写穿/恢复、boss 让闸）：模块级 matchOver 活过引擎重建，见其字段注。
    getMatchOver: function () {
      return matchOver;
    },
    noteMatchOver: function (mo) {
      matchOver = mo || null;
    },
    endgameActive: function () {
      return !!matchOver;
    },
    // 打野档的品质闸：读 scout.js 的侦察账；未侦察回 null（pilot 按未知品质当 2 处理）。
    scoutQuality: function (x, y) {
      const e = engines.scout;
      return e && typeof e.qualityAt === 'function' ? e.qualityAt(x, y) : null;
    },
    // 收场判据的「背包拿满」（exitStage 第三级）：高品质只数 ≥ 携带容量。
    //   两侧读不到（容量回 0 / 清单键缺失）一律回 false——宁可不收场，不可误收场。
    petPackFull: petPackIsFull,
    // 手动接管匹配口（1115 问题5/10）：坐标相等 + ts 在 2s 窗内 → 消费该 intent 回 true（扩展自身发送）；
    //   否则回 false（用户手动）。pilot 订阅本端 8521 后逐笔匹配，不命中即置暂停位。
    marchIntentMatch: function (x, y, ts) {
      const now = Number(ts) || Date.now();
      for (let i = 0; i < marchIntents.length; i++) {
        const it = marchIntents[i];
        if (it.x === x && it.y === y && Math.abs(now - it.ts) <= 2000) {
          marchIntents.splice(i, 1);
          return true;
        }
      }
      return false;
    },
    // 手动接管＝自动取消自动驾驶勾选（二轮收口）：用户手发 8521 与扩展 intent 不匹配时 pilot 调本口，
    //   把面板 driveEnabled 落盘置 false 并走 applyFeature 单一路径停摆（≡ 用户手取消勾选，重启不复活）；
    //   再 emit UI_REFRESH{rebuild} 让面板 checkbox 同步成未勾（面板关着记 pendingRebuild、开面板补）。
    //   再次勾选即恢复（无闩锁）。已 false 直接 return（幂等：接管期间逐笔手动行军不重复落盘）。
    driveAutoOff: function () {
      const c = configs['secretRealm'];
      if (!c || c.driveEnabled === false) return;
      c.driveEnabled = false;
      const f = findFeature('secretRealm');
      if (!f) return;
      saveFeature(f);
      applyFeature(f);
      bus.emit(EVT.UI_REFRESH, { rebuild: 'secretRealm' });
      log.info('drive auto-off: user manual march took over (driveEnabled persisted false).');
    },
    // boss→pilot 的在途转向快照口（1115 问题4②让位闸）：惰性读 pilot steerState，无 TO/未起回 null。
    pilotSteer: function () {
      const e = engines.drive;
      return e && typeof e.steerState === 'function' ? e.steerState() : null;
    },
  };
}

/**
 * 秘境宠物携带背包是否已被高品质（`QUALITY_HIGH` 及以上）填满。
 * 判据：`roomBagInfo.beastInfo` 里 `enigma_beast.quality >= QUALITY_HIGH` 的只数 >= `dataConfig(3017) + PabExtraPackItemNum`。
 * @returns {boolean}
 */
function petPackIsFull() {
  const cap = secretRealm.petPackCapacity();
  if (!(cap > 0)) return false;
  const pets = secretRealm.getRoomBagPets();
  if (!Array.isArray(pets)) return false;
  let n = 0;
  for (let i = 0; i < pets.length; i++) {
    const b = pets[i];
    if (!b || !b.cfgId) continue;
    let row;
    try {
      row = l10n.tableRow(TABLE_BEAST, b.cfgId);
    } catch (e) {
      row = null;
    }
    const q = row ? Number(row.quality) : NaN;
    if (Number.isFinite(q) && q >= QUALITY_HIGH) n++;
  }
  return n >= cap;
}

/**
 * 安装：置上下文。游戏符号（pabController/watchNet/mapNewBiz/dataCenter）由 reactor 依 spec.symbols
 *   经 CAPS 统一自检，此处不再重复探测；缺符号时 reactor 不会跑到 install。引擎在 run（激活）时按最新 env 构建。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  log.info('installed.');
  return true;
}

/**
 * pickItems 归一化：保留对象本体、丢弃非法键/值；on 归 0/1、shop 归 0/1、max 归 >=0 整数（0=补/拾到携带上限）；空/缺省回 {}。
 * `item:{itemId}` 键额外把 max 夹到游戏自身上限（para1_v1）——旧存档里超出上限的值会被修正，
 * 与面板输入框的自动修正同口径（pet 键无上限概念，不动；pet 键也不长 shop 标志）。
 * @param {*} raw registry 传入的原值
 * @returns {Object<string,{on:number,max:number,shop:number}>}
 */
function sanitizePickItems(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const e = raw[k];
    if (!e || typeof e !== 'object') continue;
    const on = Number(e.on) === 0 ? 0 : 1;
    const shop = Number(e.shop) === 1 ? 1 : 0;
    let max = Math.max(0, Math.floor(Number(e.max) || 0));
    if (max > 0 && k.indexOf(KEY_ITEM) === 0) {
      const cap = itemCap(k.slice(KEY_ITEM.length));
      if (cap > 0 && max > cap) max = cap;
    }
    if (on === 1 && max === 0 && shop === 0) continue; // 默认态（拾取开、无目标、不补货）不落盘，保持存档精简
    out[k] = { on: on, max: max, shop: shop };
  }
  return out;
}

/**
 * buffEffects 归一化：只留正整数 effect_buff id，去重；非数组→ []（[]=不限，六类全要）。
 * 传 max 时照面板同口径截断（旧存档超额时只留前 max 类，与槽位数对齐）。
 * @param {*} raw registry 传入的原值
 * @param {number} [max] 最多保留类数（缺省不截）
 * @returns {number[]}
 */
function sanitizeBuffEffects(raw, max) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const v = Number(raw[i]) || 0;
    if (v > 0 && out.indexOf(v) < 0) out.push(v);
  }
  const cap = Math.max(0, Math.floor(Number(max) || 0));
  return cap > 0 ? out.slice(0, cap) : out;
}

/**
 * pickOrder 归一化：只留非空字符串项、去重（以首次出现为准），再剔除**当前池里已不存在**的残留 id。
 * 池为空时不动原值：表未就绪/符号缺失只是这一次读不到池，把用户拖出来的排序账清掉是事故不是归一化。
 * @param {*} raw registry 传入的原值
 * @returns {string[]} 池 key 数组（下标即拾取优先级）
 */
function sanitizePickOrder(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length; i++) {
    const k = raw[i];
    if (typeof k !== 'string' || !k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  if (!out.length) return out;
  const pool = buildPickPool();
  if (!pool.length) return out; // 表未就绪 → 原样保留
  const live = new Set(
    pool.map(function (p) {
      return String(p && p.id);
    }),
  );
  return out.filter(function (k) {
    return live.has(k);
  });
}

/**
 * 商店补货总闸（派生）：持有清单里只要勾了任一行的「店」渠道（条目 shop=1）即视为开启补货，
 * 没有独立的 shopEnabled 勾选——补货是清单勾选的派生态。
 * @param {Object<string,{shop?:number}>} pickItems sanitizePickItems 产物
 * @returns {boolean}
 */
function shopRestockWanted(pickItems) {
  const keys = Object.keys(pickItems || {});
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].indexOf(KEY_ITEM) === 0 && Number(pickItems[keys[i]].shop) === 1) return true;
  }
  return false;
}

/**
 * 面板的平铺自动驾驶字段 → 引擎用的嵌套对象（秒字段保留原值，sanitizeDrive 负责编毫秒）。
 * @param {object} c 面板原配置
 * @returns {{enabled:boolean,wildEngage:string,bossEngage:string,shopDwellSec:number,mateDwellSec:number,hopSec:number,petLevel:number,planeLeadSec:number,drivePlan:string}}
 */
function pickDriveRaw(c) {
  return {
    enabled: c && c.driveEnabled === true,
    wildEngage: c && c.driveWildEngage != null ? String(c.driveWildEngage) : 'evade',
    bossEngage: c && c.driveBossEngage != null ? String(c.driveBossEngage) : 'stand',
    shopDwellSec: c && c.driveShopDwell != null ? c.driveShopDwell : 25,
    mateDwellSec: c && c.driveMateDwell != null ? c.driveMateDwell : 5,
    hopSec: c && c.driveHopSec != null ? c.driveHopSec : 10,
    petLevel: c && c.drivePetLevel != null ? c.drivePetLevel : 4,
    planeLeadSec: c && c.drivePlaneLeadSec != null ? c.drivePlaneLeadSec : 60,
    drivePlan: c && c.drivePlan != null ? String(c.drivePlan) : 'default',
  };
}

/**
 * drive 归一化：enabled 归布尔；wildEngage/bossEngage 归 'stand'/'evade'（野外缺省 'evade'=验真后立即转移，BOSS 缺省 'stand'=硬刚到底）；秒→毫秒并夹 [0,300s]（非法回默认 25s）；drivePlan 校验为已注册方案 id（非法回落 'default'）。
 * @param {*} raw pickDriveRaw 产物
 * @returns {{enabled:boolean,wildEngage:string,bossEngage:string,shopDwellMs:number,mateDwellMs:number,hopMaxSec:number,petLevel:number,planeLeadSec:number,drivePlan:string}}
 */
function sanitizeDrive(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  let sd = Number(e.shopDwellSec);
  if (!Number.isFinite(sd)) sd = 25;
  if (sd < 0) sd = 0;
  else if (sd > 300) sd = 300;
  // 队员拾取窗口（秒）：夹 [0,60]，非法/缺省回 5；0=队长领完即走。
  let md = Number(e.mateDwellSec);
  if (!Number.isFinite(md)) md = 5;
  if (md < 0) md = 0;
  else if (md > 60) md = 60;
  let hs = Number(e.hopSec);
  if (!Number.isFinite(hs) || hs <= 0) hs = 10;
  else if (hs > 120) hs = 120;
  // 抓宠等级（星）：0=不抓宠，1~4=至少 N 星；夹 [0,4] 整数，非法回 4（对齐 defaults.drivePetLevel）。
  let plv = Number(e.petLevel);
  if (!Number.isFinite(plv)) plv = 4;
  else if (plv < 0) plv = 0;
  else if (plv > 4) plv = 4;
  plv = Math.round(plv);
  // 大BOSS 开台前预置挪台窗口（秒）：夹 [0,600]，支持 30=半分钟等小于 1 分钟；非法回 60（对齐 drivePlaneLeadSec 缺省）。
  let pl = Number(e.planeLeadSec);
  if (!Number.isFinite(pl) || pl < 0) pl = 60;
  else if (pl > 600) pl = 600;
  const plan = PLANS[e.drivePlan] ? String(e.drivePlan) : 'default';
  return {
    enabled: e.enabled === true,
    wildEngage: e.wildEngage === 'stand' ? 'stand' : 'evade',
    bossEngage: e.bossEngage === 'evade' ? 'evade' : 'stand',
    shopDwellMs: sd * 1000,
    mateDwellMs: Math.round(md * 1000),
    hopMaxSec: hs,
    petLevel: plv,
    planeLeadSec: pl,
    drivePlan: plan,
  };
}

/**
 * 面板「小BOSS 攻打」→ boss.smallBossMode：只认 0=不打 / 1=只打一只（就近）/ 2=两只都打，其余回 0。
 *   位置由本体坐标归属固定锚点（constants.pabSmallBossPick），与每场轮换的 bossId 无关。
 * @param {*} v 面板原值
 * @returns {number}
 */
function sanitizeSmallBossMode(v) {
  const n = Math.floor(Number(v));
  return n === 1 || n === 2 ? n : 0;
}

/**
 * 面板配置 → 模块配置（registry 侧 toModuleCfg 的**唯一**归一化入口；configure 直接整体接收本函数产物，
 *   绝不再调一次，否则嵌套产物会被当成面板平铺配置二次归一，见 configure 的踩坑注释）。
 * 物品拾取/增益井/拍宠物/编队治疗无开关（恒生效），故只归一可配置子项 pickItems / pickOrder / buffEffects / boss / shop / drive / team。
 * `pickRank` 由 pickOrder 预先摊平成 `{池 key: 下标}`：拾取排序每批候选都要查序，不在热路径上做 indexOf。
 * @param {object} c 面板原配置
 * @returns {{pickItems:object, pickOrder:string[], pickRank:Object<string,number>, buffEffects:number[], boss:object, shop:object}}
 */
function buildModuleCfg(c) {
  const raw = c || {};
  const order = sanitizePickOrder(raw.pickOrder);
  const rank = {};
  for (let i = 0; i < order.length; i++) if (rank[order[i]] == null) rank[order[i]] = i;
  const pickItems = sanitizePickItems(raw.pickItems);
  return {
    pickItems: pickItems,
    pickOrder: order,
    pickRank: rank,
    buffEffects: sanitizeBuffEffects(c && c.buffEffects, BUFF_SLOT_MAX),
    // boss.smallBossMode：面板「小BOSS 攻打」三档（0=不打 / 1=只打一只（就近）/ 2=两只都打）；
    // progress 每次新对象（leftHits/soloPick/soloHits 由 boss.js 运行时记账、pilot 只读）。
    boss: Object.assign({}, BOSS_AUTO, {
      smallBossMode: sanitizeSmallBossMode(raw.smallBossMode),
      progress: { key: 0, leftHits: 0, soloPick: 0, soloHits: 0 },
    }),
    // 商店无独立开关：只要持有清单里有任一行勾了「店」渠道就自动补货（enabled 为派生态，供 shop.js #tick 读）
    shop: { enabled: shopRestockWanted(pickItems) },
    drive: sanitizeDrive(pickDriveRaw(raw)),
    team: {
      mode: raw.teamMode === 'member' ? 'member' : 'leader',
      // 参赛场次：周六=本周期第一场、周日=第二场；旧档无此键时由 defaults 补 sat
      day: raw.teamDay === 'sun' ? 'sun' : 'sat',
      uids: sanitizeTeamUids(raw.teamUids),
      autoMarch: raw.teamAutoMarch === true,
      autoGo: raw.teamAutoGo === true,
      goDelayMin: Math.max(0, Math.min(60, Math.floor(Number(raw.teamGoDelayMin) || 0))),
      presets: sanitizeTeamPresets([
        raw.teamMarchPreset1,
        raw.teamMarchPreset2,
        raw.teamMarchPreset3,
      ]),
    },
  };
}

/**
 * 接收模块配置（registry 经 toModuleCfg 推入）：持有清单状态对象（含 shop 渠道标志）+ 拖拽优先级序 + 增益类勾选 + BOSS/商店/自动驾驶子配置。
 * @param {object} c 归一化后的模块配置（buildModuleCfg 产物），不是面板平铺配置
 */
function configure(c) {
  // c 已是 registry 调 toModuleCfg(=buildModuleCfg) 产出的运行时形状，直接整体接收；**绝不二次归一**——
  //   二次 buildModuleCfg 会用面板平铺键（driveEnabled/drivePetLevel）
  //   去读嵌套产物，一律读不到 → drive 开关被强制回落 false（pickItems/buffEffects/
  //   pickOrder 因两种形态同构而侥幸存活，故症状只有「开关型」能力全哑，不易看出来）。
  if (c) modCfg = c;
}

/**
 * 收掉所有引擎（幂等）：只清各自的定时器与待发队列，事件退订仍由 reactor 统一摘除。
 * 停用异常不阻断（下一个引擎照收），且引用一律置 null，免得脏实例被当成还活着。
 */
function stopEngines() {
  for (const k of ['pickup', 'capture', 'heal', 'boss', 'shop', 'drive', 'scout', 'team']) {
    const e = engines[k];
    if (!e) continue;
    engines[k] = null;
    try {
      if (typeof e.stop === 'function') e.stop();
    } catch (err) {
      // error 级判据：stop 抛错意味该引擎的定时器/在飞循环可能没收干，仍会继续发写请求，
      //   不是偶发抖动——属 core/log.js 第 1) 条「确定性停摆」，需人工重启该能力。
      log.error('%s engine stop threw.', k, err);
    }
  }
}

/**
 * 暂停钩子（core/reactor.js 的 pause() 末尾调）：引擎自建的定时器/队列不在 ctx.on.* 托管范围内，只能这里显式收。
 */
function pause() {
  stopEngines();
  if (offWorld) {
    offWorld();
    offWorld = null;
  }
}

/**
 * 运行（激活）：起七地图引擎与组队引擎。拾取靠事件订阅（退订由 reactor 托管），其余靠 createCycle 电平循环；
 *   各引擎内部复检 realmActive()/teamActive()/alive()：不在对应场景或未激活时睡长拍（组队 60s/地图 60s，
 *   活动期外组队 10min，阶段边界睡到 currStageEndTimeMs），由推送/切图 kick 早醒；resume 重跑 run 时 start 幂等。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  // resume 会重跑 run：先把上一轮可能残留的引擎收掉（定时器/配对队列），避免新旧两引擎并发发同一批 GET
  stopEngines();
  const env = buildEnv();
  engines.pickup = new PickupEngine(env);
  engines.pickup.start(ctx);
  engines.capture = new CaptureEngine(env);
  // 传 ctx：拍宠物要订阅 push 21527（拖拽窗口只有 2.0s，等不起下一拍的 capturingInfo 回写）
  engines.capture.start(ctx);
  // 传 ctx：治疗要订阅 8584 应答（血量只能从应答拿，一拍内同步等不到它）；系统默认生效无开关，非秘境即长睡
  engines.heal = new HealEngine(env);
  engines.heal.start(ctx);
  // 传 ctx：BOSS 攻打要订阅 21535/21521（状态机与在位现场）+ 10018（平台 esrId 快照，只写不 kick）
  engines.boss = new BossEngine(env);
  engines.boss.start(ctx);
  // 不传 ctx：商店补货是纯电平轮巡（sendSecret promise，无 push 订阅）；低保（type3）前置闸系统默认生效（队长/队员同权），
  //   补货部分持有清单任一行勾了「店」渠道或自动驾驶开启即自动跑（sc.enabled 为派生态），否则长睡；
  //   且只在队伍已停靠 161 商店点时补货（引擎绝不主动开车，见 shop.js 文件头）
  engines.shop = new ShopEngine(env);
  engines.shop.start(ctx);
  // 自动驾驶引擎（driveEnabled，默关）：商店坐标读表锚点、BOSS 坐标读服务器权威态、
  //   候选池靠 901 主动拉视口（10018 只作兑底）；受击逃帐/回攻/上平台/到店买货/资源巡航统一方向盘（仅队长发 8521）；
  //   攻击警告应对（21534 验真后按野外/BOSS 分域迎敌档 driveWildEngage/driveBossEngage 处置）已并入本引擎威胁块；
  //   开启时 boss.js 让出非 BOSS 点的攻打行军，见 pilot.js 文件头
  engines.drive = new PilotEngine(env);
  engines.drive.start(ctx);
  // 调试面（core 代挂，游玩层不直接摸 window.pocketcc；release 构建 __DEVTOOLS__=false 时为空操作）：
  //   方向盘的三类料源（表锚点商店 / BOSS 权威坐标 / 901 视口）与闸门/相位在外部完全不可见，
  //   实战「一次都没动」时无法区分没启动 / 无候选 / 某闸常闭，故把实例开放给控制台只读：
  //   `pocketcc.secretRealmDrive.debugState()`。
  exposeDebug('secretRealmDrive', engines.drive);
  // 侦察囤情报引擎（无面板开关，派生闸＝drive.enabled && drive.petLevel>0：选抓宠即默认先侦察确认星级，
  //   不抓宠/drive 关时情报无消费者）：候选双源＝10018 视口 push + 无候选时主动 901 扫图（只收单跳车程内野生点，
  //   与打野派车同尺）；先 8536 免费预检、无 beastId 且库存/冷却允许才 8537 花 41001 侦察（产量巨大不设余量预算）；
  //   品质攒进内存缓存喂抓宠品质闸、不改变任何行车/攻打行为（猎宠发车归 pilot 打野档）；仅本人背包动作不要求队长，见 scout.js 文件头
  engines.scout = new ScoutEngine(env);
  engines.scout.start(ctx);
  // 组队只在非秘境战场执行；TeamEngine 自复检 teamActive()，七地图引擎仍只认 realmActive()。
  engines.team = new TeamEngine(env);
  engines.team.start(ctx);
  // 活动信息推送 21538（全量 info）：落快照并唤醒组队引擎——开赛/换挡/关赛即时生效，
  //   不依赖长睡到点（9470 只在边界补拉，平日靠这条推送与 WORLD_CHANGE 唤醒）。
  const tp = secretRealm.teamProtocols();
  if (tp.pushInfo > 0) {
    ctx.on.push(tp.pushInfo, (ev) => {
      const body = ev && ev.data ? ev.data.info || ev.data : null;
      if (body) noteActivityAndRefresh(body);
      const t = engines.team;
      if (t && typeof t.kick === 'function') t.kick();
    });
  }
  // 进/出秘境或切图：teamActive() 翻面，立即 kick 一拍让组队引擎按新场景重判
  //   （否则 60s 场景外长睡要等整个休眠周期）。bus 不经 ctx.on，故 pause 时手动退订。
  if (!offWorld) {
    offWorld = bus.on(EVT.WORLD_CHANGE, () => {
      const t = engines.team;
      if (t && typeof t.kick === 'function') t.kick();
    });
  }
  // 商店计划倒计时：面板只读行需要每秒重算（面板关着时 core 侧 EVT.UI_REFRESH 早退，无 DOM 开销）。
  //   只在自动驾驶开着且身处秘境时播报，其余时段这一拍直接返回；句柄由 reactor 托管、pause 自动清。
  ctx.setInterval(function () {
    if (!modCfg.drive || !modCfg.drive.enabled) return;
    if (!realmActive()) return;
    bus.emit(EVT.UI_REFRESH);
  }, 1000);
  log.info(
    'started (item overrides=%d, buff classes=%d, boss=%s/%s, stone=%s, shop=%s, drive=%s/wild=%s/boss=%s/petLevel=%d).',
    Object.keys(modCfg.pickItems).length,
    modCfg.buffEffects.length,
    modCfg.boss.enabled ? 'on' : 'off',
    modCfg.boss.order,
    modCfg.boss.stone ? 'on' : 'off',
    modCfg.shop.enabled ? 'on' : 'off',
    modCfg.drive.enabled ? 'on' : 'off',
    modCfg.drive.wildEngage,
    modCfg.drive.bossEngage,
    modCfg.drive.petLevel,
  );
  // 跑前录制提醒（只读提醒，不改任何面板默认值与日志等级定义）：本 feat 的决策依据几乎全在 debug，
  //   而日志上送/报文录制两个开关缺省都是关——忘开任一 = 这场试验没有离线证据。
  //   中文面板名经 %s 代入，属数据不是模板（见 core/log.js 英文例外条款）。
  log.info(
    'rec reminder: set panel「%s」minLvl=debug and enable「%s」before this match.',
    '日志上送',
    '报文录制',
  );
}

/**
 * 自动驾驶设置组只在「队长模式」出现：该组全部子项仅队长生效（队员模式由队长那一条行军驱动），
 *   队员模式隐藏但值保留，切回队长模式即恢复。
 * @param {object} cfg 面板配置
 * @returns {boolean}
 */
function driveLeaderVisible(cfg) {
  return !!(cfg && cfg.teamMode === 'leader');
}

/** 自动驾驶设置组子项：队长模式 + 自动驾驶总闸都开时才出现。 */
function driveLeaderOn(cfg) {
  return !!(cfg && cfg.driveEnabled && cfg.teamMode === 'leader');
}

reactor.register({
  id: 'secretRealm',
  label: '异能秘境',
  storageKey: 'pocketcc.feat.secretRealm',
  symbols: ['pabController', 'watchNet', 'mapNewBiz', 'dataCenter'],
  // 秘境隔离（P3 第 4 刀，原 core/pab-watcher.js 并入 world-state）：kind===pab 时 world 门只放行 kinds 显式含 'pab' 的 feat。
  // 家园大厅允许运行组队引擎，其余地图动作仍由 realmActive() 二次收紧。
  kinds: ['pab', 'homeland'],
  places: ['world', 'base'], // 世界/大厅组队建队、审批、派兵；进战场即由 teamActive() 停，七地图引擎仍由 realmActive() 收紧
  // 面板可用性：秘境图内常亮；大厅里只有活动在期（阶段 1~4）才亮，未开启/实例未接管整卡置灰。
  // 纯观感：置灰不禁止勾选与改参数，活动开启后自动恢复。
  available: function () {
    if (realmActive()) return true;
    var state = secretRealm.activityState();
    if (state == null) return { ok: false, reason: '异能秘境活动未开启' };
    return state >= 1 && state <= 4 ? true : { ok: false, reason: '异能秘境活动未开启' };
  },
  // 不声明 offInCombat：本 feat 是停靠态拾取/拍宠物，无战斗语义；秘境地图内其它 feat 由 world 门的 kind===pab 隔离统一规避
  defaults: {
    enabled: false,
    pickItems: {},
    pickOrder: [],
    buffEffects: DEFAULT_BUFF_EFFECTS.slice(),
    driveEnabled: false,
    driveWildEngage: 'evade',
    driveBossEngage: 'stand',
    driveShopDwell: 25,
    driveMateDwell: 5,
    driveHopSec: 10,
    drivePetLevel: 4,
    drivePlaneLeadSec: 60,
    drivePlan: 'default',
    smallBossMode: 1,
    teamDay: 'sat',
    teamMode: 'leader',
    teamUids: [],
    teamAutoMarch: false,
    teamAutoGo: false,
    teamGoDelayMin: 0,
    teamMarchPreset1: 1,
    teamMarchPreset2: 0,
    teamMarchPreset3: 0,
  },
  // 配置版本 v4：野外/BOSS 双域迎敌 select（driveWarnStand 布尔废弃）；v3 组队字段、v2 抓宠与侦察迁移仍保留。
  // teamDay（参赛场次）为后加键：读盘时 assignDefaults 先给存量档补默认值，无需升版本。
  version: 4,
  /**
   * 旧档迁移：v0/v1 的 driveBeast(布尔)+driveBeastQuality(1~5) → v2 的 drivePetLevel(0~4)；v3 增加组队字段；
   *   v4 把 driveWarnStand 布尔拆成野外/BOSS 双域迎敌 select：勾过=两域都 'stand'（保留旧意愿）；
   *   未勾 → 野外 'evade'、BOSS 落新缺省 'stand'（有意的行为变更：BOSS 平台 1 局定胜负，撤离无正收益）。
   * 不替用户猜新意愿：原来关打野→不抓宠(0)；原来开→旧星级夹 [1,4]（旧 5 星夹到 4，select 上限）。
   * 旧键迁移后删除（返回新对象：registry 会先清 c 再 assign 产物，同引用返回会丢配置）。
   * @param {object} c 存量配置（已与 defaults 合并）
   * @param {number} from 存量版本号（无 _v 的旧数据为 0）
   * @returns {object} 迁移后配置
   */
  migrate: function (c, from) {
    if (from >= 4) return c;
    const out = Object.assign({}, c);
    // v4：攻击警告硬刚到底 checkbox → 野外/BOSS 双域迎敌 select（按 UID 隔离的存量档各自迁移）
    out.driveWildEngage = out.driveWarnStand === true ? 'stand' : 'evade';
    out.driveBossEngage = 'stand';
    delete out.driveWarnStand;
    if (from >= 3) {
      log.info('config migrated to v4 (from v%d): wildEngage=%s.', from | 0, out.driveWildEngage);
      return out;
    }
    out.teamMode = out.teamMode === 'member' ? 'member' : 'leader';
    out.teamUids = sanitizeTeamUids(out.teamUids);
    out.teamAutoMarch = out.teamAutoMarch === true;
    out.teamAutoGo = out.teamAutoGo === true;
    out.teamGoDelayMin = Math.max(0, Math.min(60, Math.floor(Number(out.teamGoDelayMin) || 0)));
    out.teamMarchPreset1 = sanitizeTeamPresets([out.teamMarchPreset1])[0];
    out.teamMarchPreset2 = sanitizeTeamPresets([out.teamMarchPreset2])[0];
    out.teamMarchPreset3 = sanitizeTeamPresets([out.teamMarchPreset3])[0];
    if (from >= 2) return out;
    const q = Number(out.driveBeastQuality);
    let lv = Number.isFinite(q) ? Math.round(q) : 4;
    if (lv < 1) lv = 1;
    else if (lv > 4) lv = 4;
    out.drivePetLevel = out.driveBeast === false ? 0 : lv;
    delete out.driveBeast;
    delete out.driveBeastQuality;
    delete out.autoLeaveEnabled;
    delete out.scoutEnabled;
    log.info('config migrated to v4 (from v%d): drivePetLevel=%d.', from | 0, out.drivePetLevel);
    return out;
  },
  fields: [
    {
      key: '_teamSession',
      type: 'text',
      label: '本周期场次',
      section: '自动组队',
      get: function () {
        return sessionStatusText(secretRealm.activitySnapshot(), Date.now());
      },
    },
    {
      key: 'teamDay',
      type: 'select',
      label: '参赛场次',
      section: '自动组队',
      options: function () {
        // 周日置灰 = 周六场已开战且服务端没把报名顺延到周日（sunLocked 与写包闸同口径）：
        // 已参加过周六的号服务端不会再允许参加周日（FAQ23），此时候选只剩周六（已过则等下周期）。
        return [
          { value: 'sat', label: '周六（第一场）' },
          {
            value: 'sun',
            label: '周日（第二场）',
            disabled: sunLocked(secretRealm.activitySnapshot(), Date.now()),
          },
        ];
      },
      hint: '每周两场一个号只能参加一场：周六=本周期第一场、周日=第二场。发建队/申请/审批/派兵前校验本号报名场次与该选择一致且尚未开战，不一致或已过即停写。配置场次已过而另一场未开战、且本号未报名或已顺延到该场时，自动跟随当日场（周日 19:30 战备开始服务端自动登记，无需在游戏内选）。周日置灰=本周期已用掉（报名指向已过的周六场）或周日场已开战。',
    },
    {
      key: 'teamMode',
      type: 'select',
      label: '组队模式',
      section: '自动组队',
      options: [
        { value: 'leader', label: '队长模式' },
        { value: 'member', label: '队员模式' },
      ],
      hint: '队长模式=没队伍时自动建队，并只给清单中勾选的队员审批；队员模式=只申请清单中勾选队长创建的队伍。',
    },
    {
      key: 'teamUids',
      type: 'uidlist',
      label: '组队 UID 清单',
      section: '自动组队',
      itemCheck: true,
      itemLabel: '玩家',
      max: 10,
      hint: '同一份清单随模式切换含义：队长模式只审批勾选队员；队员模式只申请勾选队长的队伍。未勾选不会审批或申请。',
    },
    {
      key: 'teamAutoMarch',
      type: 'checkbox',
      label: '自动派兵',
      section: '自动组队',
      hint: '默认关。仅给本人尚未派兵的队伍派出下面三槽预设；不自动准备、不开始战斗、不退出队伍。三槽共享兵力/英雄/军阵额度。',
    },
    ...[1, 2, 3].map(function (slot) {
      return {
        key: 'teamMarchPreset' + slot,
        type: 'select',
        label: '派兵队列 ' + slot,
        section: '自动组队',
        options: [
          { value: 0, label: '空槽' },
          { value: 1, label: '战斗预设 1' },
          { value: 2, label: '战斗预设 2' },
          { value: 3, label: '战斗预设 3' },
          { value: 4, label: '战斗预设 4' },
          { value: 5, label: '战斗预设 5' },
          { value: 6, label: '战斗预设 6' },
          { value: 7, label: '战斗预设 7' },
          { value: 8, label: '战斗预设 8' },
        ],
        showIf: function (cfg) {
          return !!(cfg && cfg.teamAutoMarch);
        },
        hint: '三槽按顺序派出，可选同一预设；0=空槽。派兵前一次性重算三槽共享额度。',
      };
    }),
    {
      key: 'teamAutoGo',
      type: 'checkbox',
      label: '自动出发',
      section: '自动组队',
      hint: '默认关。开战后（战斗阶段）由队长自动发「出发」全队进战场；仅队长生效、需全员已派兵；手动出发过不会重复发。',
    },
    {
      key: 'teamGoDelayMin',
      type: 'number',
      label: '延迟出发(分钟)',
      section: '自动组队',
      min: 0,
      step: 1,
      showIf: function (cfg) {
        return !!(cfg && cfg.teamAutoGo);
      },
      hint: '从开战时刻起延迟多少分钟发「出发」（0~60，默认 0=开战立即发）。',
    },
    {
      key: '_teamGo',
      type: 'text',
      label: '出发状态',
      section: '自动组队',
      showIf: function (cfg) {
        return !!(cfg && cfg.teamAutoGo);
      },
      get: function () {
        return TeamEngine.goStatusText();
      },
      hint: '自动出发的最近结果：成功、被拒后重试中还剩几次、或已停止重试请手动出发（含服务端文案与时刻）。',
    },
    {
      key: 'pickItems',
      type: 'itemlist',
      label: '持有清单',
      section: '物品持有',
      sortable: true,
      orderKey: 'pickOrder',
      // 两渠道共用一个目标持有量 T（行内数字）：拾取勾 on、商店补货勾 shop（channel2）——
      //   物品只有持有上限、没有渠道上限，所以两渠道共用同一份清单（补货渠道由 channel2 表达）。
      channel2: {
        key: 'shop',
        label: '商店',
        aLabel: '拾取',
        title:
          '勾选=商店补货渠道（自动生效，无需另开总闸）：队伍停在商店点（161、已到达）时自动买到此行目标持有量；货行额度买完而目标未达时自动发 8543 刷新（需人造水晶 41010 够，不足即停）；仅货表在售道具可勾，type3 全场限量不可刷',
        disabledOf: function (it) {
          return !!it.channel2Disabled || it.shopSellable === false;
        },
      },
      topHint:
        '可拖拽排序，越靠前越先拾；拾取/商店=两个渠道勾选，数字=目标持有量（0=补/拾到携带上限，超出自动修正）',
      items: buildPickPool,
      hint: '拾取=自动捡掉落箱/资源点；商店=停店时自动补货，两者共用目标持有量（谁先到谁停）。置灰=该渠道不可用。',
    },
    {
      key: 'buffEffects',
      type: 'multiopts',
      label: '增益选项',
      section: '增益井 buff',
      stack: true,
      maxSelect: BUFF_SLOT_MAX,
      options: buildBuffOptions,
      hint: '空=六类全要；三槽不装同类、更强自动替换，每轮最多装一枚。仅队长生效。',
    },
    {
      key: 'driveEnabled',
      type: 'checkbox',
      label: '自动驾驶（异能井/商店/BOSS）',
      section: '自动驾驶',
      showIf: driveLeaderVisible,
      hint: '默认关（风险最高）：开启后自动驾驶统一决定去向——受击逃营帐、BOSS 窗上平台、缺料去商店、空闲巡航资源/掉落箱。仅队长模式可见、仅队长生效。',
    },
    {
      key: '_shopPlan',
      type: 'text',
      label: '商店计划',
      section: '自动驾驶',
      showIf: driveLeaderOn,
      get: function () {
        try {
          const e = engines.drive;
          return e && typeof e.shopPlanText === 'function' ? e.shopPlanText() : '—';
        } catch (err) {
          return '—';
        }
      },
      hint: '下一趟去商店的计划与倒计时：去店中 / 在店补货剩余 / 距大BOSS前商店勤务 / 距下次巡店 / 冷却 / 香肠缺口（空闲即去）。大BOSS 死后改为回商店待命（安全区），不再采购。',
    },
    {
      key: 'driveWildEngage',
      type: 'select',
      label: '野外区域迎敌',
      section: '自动驾驶',
      options: [
        { value: 'evade', label: '主动避战' },
        { value: 'stand', label: '硬刚到底' },
      ],
      showIf: driveLeaderOn,
      hint: '野外=井/掉落箱/野宠点/商店/营帐等非 BOSS 点。主动避战（默认）：验真后的攻击警告第一优先级，任何进行中的事情让位，自动撤往就近安全点；硬刚到底：任何点位原地应战不自动撤离（照常干活）。避战只作用于正式交战之前：一旦正式交战即奉陪到底，连输 2 场才败退。仅队长自动驾驶生效；无敌方 UID 的误告始终忽略。',
    },
    {
      key: 'driveBossEngage',
      type: 'select',
      label: 'BOSS区域迎敌',
      section: '自动驾驶',
      options: [
        { value: 'stand', label: '硬刚到底' },
        { value: 'evade', label: '主动避战' },
      ],
      showIf: driveLeaderOn,
      hint: 'BOSS区域=大小BOSS 停泊平台与本体。硬刚到底（默认）：平台是稀缺争夺位、1 局定胜负，被打原地应战，战败复活后自动回平台重新找落脚点；主动避战：交战前收到警告即撤，正式交战后同样奉陪到底。仅队长自动驾驶生效。',
    },
    {
      key: 'driveShopDwell',
      type: 'number',
      label: '商店驻留(秒)',
      section: '自动驾驶',
      min: 0,
      step: 1,
      showIf: driveLeaderOn,
      hint: '到店后驻留多久补货，驻留满即离店（默认 25s）。',
    },
    {
      key: 'driveMateDwell',
      type: 'number',
      label: '队员拾取窗口(秒)',
      section: '自动驾驶',
      min: 0,
      max: 60,
      step: 1,
      showIf: driveLeaderOn,
      hint: '队长领完后原地停留不超过 N 秒供队员继续拾取（默认 5s，0=领完即走）；井/箱被领空则立即离开。',
    },
    {
      key: 'driveHopSec',
      type: 'number',
      label: '最长单跳车程(秒)',
      section: '自动驾驶',
      min: 1,
      step: 1,
      showIf: driveLeaderOn,
      hint: '巡航单跳车程上限（秒，默认 10）：目标超出则就近找跳板分步逼近，不长途直冲。调大=更远也直冲，调小=更保守。',
    },
    {
      key: 'drivePetLevel',
      type: 'select',
      label: '抓宠等级',
      section: '自动驾驶',
      options: [
        { value: 0, label: '不抓' },
        { value: 1, label: '至少1星' },
        { value: 2, label: '至少2星' },
        { value: 3, label: '至少3星' },
        { value: 4, label: '至少4星' },
      ],
      showIf: driveLeaderOn,
      hint: '不抓=完全不打野（172 不当落脚/跳板；已停在野宠点立即撤出、拒拍）；≥N 星只抓不低于 N 星野宠，未侦察按 2 星计。选抓宠后侦察默认生效（先免费预检确认星级）。手动接管时本开关随自动驾驶自动取消，再勾即恢复。',
    },
    {
      key: 'smallBossMode',
      type: 'select',
      label: '小BOSS 攻打',
      section: '自动驾驶',
      options: [
        { value: 0, label: '不打' },
        { value: 1, label: '只打一只' },
        { value: 2, label: '两只都打' },
      ],
      // 与抓宠等级/开车方案等自动驾驶子项同口径：队员模式或 driveEnabled 关时整行隐藏（值保留，切回/重开后恢复）。
      showIf: driveLeaderOn,
      hint: '不打=放弃小BOSS（大BOSS 恒打）；只打一只=按就近原则选中一只打到底；两只都打=先打左上 1 次、随即转右下打到底。仅队长生效。',
    },
    {
      key: 'drivePlaneLeadSec',
      type: 'number',
      label: '大BOSS提前到场(秒)',
      section: '自动驾驶',
      min: 0,
      max: 600,
      step: 1,
      showIf: driveLeaderOn,
      hint: '大BOSS 开台读秒剩本秒数时提前挪到就近平台（默认 60，行军约 31~44s）。调大=更早占台，调小=更贴点。',
    },
    {
      key: 'drivePlan',
      type: 'select',
      label: '开车方案',
      section: '自动驾驶',
      options: function () {
        return planIds().map(function (id) {
          return { value: id, label: (PLANS[id] && PLANS[id].label) || id };
        });
      },
      showIf: driveLeaderOn,
      hint: '切换方案后需停止再开启自动驾驶才生效（整场不热切）。',
    },
  ],
  toModuleCfg: buildModuleCfg,
  configure: configure,
  install: install,
  run: run,
  pause: pause,
});
