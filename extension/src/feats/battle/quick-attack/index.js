/**
 * 快捷攻击（reactor 说明书形态）
 *
 * 世界地图打开目标面板时，用键盘快捷键对面板目标发起行军（默认 902 MARCH_WORLD_POINT；
 * 同盟增援类分支走 1205 ALLIANCE_Defend，见下）：
 *   [1]-[8]      以对应预设编队单次攻击；
 *   Shift+[1]-[8] 三连：第 1 发该预设，随后 2 发最小出征（Battle.plan().minimal()），次间固定间隔 TRIPLE_INTERVAL_MS。
 *
 * 归属分流与「出征上限」（增援类目标都有容量，发多了服务器拒/截断）：
 *   - 玩家城（NWorldCityPopup）：面板自己算好的 `_btnType`（0 ENEMY / 1 SELF / 2 FRIEND，源码实证
 *     `e[e.ENEMY=0]="ENEMY",e[e.SELF=1]="SELF",e[e.FRIEND=2]="FRIEND"`）直接作归属判据——
 *     敌城→attack(902, marchType 13)、自己的城→无动作、同盟玩家城→reinforce(1205, marchType 6)。
 *     `_btnType` 是游戏 onShow 里按「本盟 aid / TM teamId / Master teamId / TeamLegend forceId /
 *     Eni·CQ25 forceId / CQ25·CQ26 storm cMid / 默认 aid+cMid」整条链算出来的，与玩家眼睛一致，
 *     不在这里重写判定链（漂移时退回 aid 直比；仍判不了就不发——误打盟友比不发糟糕得多）。
 *   - 增援容量口径（本轮实证定论，两种单位不可混用）：
 *       * 城市/塔/固定建筑/联盟保卫战堡垒 = **士兵数**：城市走 222 `{beReinforceUid}` → `{nowNum,maxNum}`
 *         （dashcam 20261108T180936 seq=2685-2686: maxNum=190，随后 1205 的 armyNum 合计正好 190，
 *         最后一格 30<32 即游戏按剩余容量截断）；塔/建筑/堡垒 = force_capacity vs army_size。
 *       * 遗迹 = **队伍数** cohort_num（WorldSiteDetailPanel.getMarchLimit：仅 isMapBuildingOpen(1,SiteData.Id)
 *         时查 conqueror_battle_building/eni_conqueror_battle_building 的 cohort_num，占用数
 *         = UserData.getMarchDataById(PointId).length）——士兵数不参与该闸。
 *     容量满 → 本串中止（不发也不切皮）；士兵数可热剩余 → 按 pos 逐格截断（与游戏 QuickArmyEnterBtn 同口径），
 *     截完为空则不发。所有容量读取都 fail-open：符号/表/应答不可用 → 视为「不设闸」照发，交服务器判。
 *     各面板的容量来源（逐个源码实证，不通用猜测）：
 *       * 玩家城 = 222 Get_Assistance_Data（NWorldCityPopup.StartAssistance 的入参同源）；
 *       * 塔 = MAP_BUILDING.force_capacity vs 1034 应答 army_size（NWorldTowerPopup.armyHoldLabel）；
 *       * 固定建筑（AVA/八国/中立）= _buildData.force_capacity vs _detailData.army_size
 *         （三面板 AttackCityinfo 的 otherData.nowNum/maxNum 逐字同源）；
 *       * 堡垒 ViewType3 = ALLIANCE_BUILDING.force_capacity vs 1156 应答 march.army_size；
 *       * 遗迹 = cohort_num vs UserData.getMarchDataById(PointId).length（攻/增援同闸）。
 *     **容量闸只挂增援/驻军分支**：游戏 checkAllianceAssistanceMax 与
 *     checkAssistanceArmySpaceEnough 都只在 BattleType===PVP_Alliance_Assistance 时按 nowNum/maxNum 截断，
 *     建筑的 nowNum/maxNum 只进 otherData/展示——攻打分支绝不能截断（截了就是白送人头）。
 *   - 遗迹以外的「增援类同行军」：塔/BuffTower 驻军(TOWER_ASSISTANCE)、八国/AVA/中立固定建筑、堡垒
 *     全部与攻打走同一个 902（marchType 26/41/111·151·171·182/197/30），区别只在归属与容量；
 *     归属分流一律读面板自己算好的按钮态，不重写游戏那条跨服判定链：
 *       * 塔：selfNode/friendNode active → reinforce、enemyNode active → attack
 *         （NWorldTowerPopup.refreshUI/setCampUINode 互斥绘制，hideAll 先全关）；
 *       * 固定建筑：btnAssistance active → reinforce、btnAttack active → attack
 *         （三面板 updateView 开头先把 btnNode 子节点全置 false 再按阵营打开）。
 *     WorldSiteDetailPanel 只登记 ViewType 1（遗迹）与 3（联盟保卫战堡垒）；ViewType 4/6/7（塔/雪人/
 *     CAB 领地）由各自 popup 面板承担或不登记——同一 cls 多视图共用一个 read/gate，必须显式分派。
 *   - 发 1205（defend）的分支强制单波：游戏对同盟城增援有「本人在途该点 → 按钮变撤回」语义
 *     （NWorldCityPopup.onBtn_Assistance 的 getAssistanceMarchId），故该分支必过 uniqueTarget，
 *     且 Shift 三连让位（连发两波第二波必被自己的在途拦）；切皮照常走四相位（增援同样吃出征皮上限与主战皮 buff），
 *     区别只在相位 D：增援部队到达后驻守目标、不会自己返程，归位改挂「到达后的首个非在途态」，不等返程边沿。
 * 一个面板吃两个动作时（钢铁战车「上阵 / 进攻」）不额外占键位：[1]-[8] 仍是预设号，具体发哪个行军类型由
 * spec.branchOf 按面板态分流，Shift 的三连语义在该场景让位（spec.noTriple），见注册表 xl2 条目。
 *
 * 目标区/坐标来自「方案2」：拦截面板 prototype.onShow，游戏原逻辑填好目标数据后我们读它拷成纯标量存进
 * activePanel（默认读 this[spec.field] 的 tileX/tileY；坐标形状不同时由 spec.read 接管，如遗迹面板只有
 * _siteData.X/Y）。面板消失（prototype.onDisable）即清空 activePanel 并收起触屏快捷条。
 *
 * 监听生命周期（机制B）：键盘事件只能挂 window（cc.Node 收不到 DOM keydown），run/pause 挂摘、
 *   运行期常驻（与面板开合解耦，覆盖「feat 恢复前已打开面板」的时序缺口）；activePanel 单引用登记
 *   当前在场面板（一次只展示一个），onKeyDown 再复查 comp.isValid && node.activeInHierarchy 兜底。
 *
 * 触屏入口（移动端无键盘）：目标面板在场时屏幕右侧浮出快捷按钮条（touch-bar.js）——单击=发一波、
 *   长按 0.4s=连发三波，位置可拖动并按账号记住。按钮布局是 3×3 槽位（面板「按钮布局」拖拽排布），
 *   只渲染有数字的格子、空行空列自动收起。显隐由 activePanel + 面板配置 touchBar 三态驱动
 *   （auto=触屏设备显示 / on=始终 / off=关闭），与键盘两路共用 dispatchFire：归属分流/容量闸/
 *   切皮/节奏走同一条 attackFlow，差异只在入口。
 *
 * 依赖游戏运行时只「读 + 发包」，不调任何 Update/Delete 改写类方法（遵守 feat 只读+发包约束）。
 * 部分场景带面板态前置闸（spec.gate，按键瞬间只读复查）：游戏自己会拦的（如夺宝飞船「今日次数已用完」）
 * 不白发包，命中即一行 info 收摊，不发 902。
 * 门控（B 档，可行性报告 §7.2）：places:['base','world']（Home/NWorldMap 场景）+ kinds:['homeland','wushuang','kvk','csb','adp_war']——
 * 基地内同样放行（面板卡片不置灰、在基地打开目标面板/从聊天链接跳到目标时同样可发兵）；跨服战场图里
 * 照样要打（marchApi.resolve 已按战场换算 marchType），秘境由 world 门的 kind===pab 隔离自动拦、征服者球体不在场；
 * 盟决（adp_war，换服重连到对手战区的大地图）同样放行——攻玩家城仍走 NWorldCityPopup→902，marchType=13 原样发
 * （游戏 WorldUtils.dealMarchTypeWithSpecialMarch 只改写峡谷族/遗迹，盟决不换号），与游戏原生出征同包。
 * 属「战斗设置」：快捷战斗只在目标面板开着时按快捷键才发一波，是战斗时的手动辅助，
 * 故不声明 offInCombat（与日常行军自动化相反：战斗模式下仍照常生效）。挂钩对称可还原，功能停用即摘净。
 *
 * marchType 跨服漂移（无双峡谷等跨服战场实测）：注册表里存的是「本服基础值」，发包前经
 * core/game-api.js 的 march.resolve() 按当前战场换算（游戏原生 WorldUtils.dealMarchTypeWithSpecialMarch
 * 优先，符号漂移时降级本地兜底表 MARCH_FALLBACK）——跨服服下直接拿 13 打玩家城会被服务器拒。
 *
 * 出征自动切城皮（可选，默认关）：城皮 buff 收敛到 BattleArmyAddNum(153) → 每格出征上限 → 官方重算器算出膨胀兵数，
 * 而服务器按「发出时刻的上限」收兵、按「到达时刻的皮肤」结算。故面板开启后每满编波走四相位：
 *   A 预切出征皮（重算器吃到高上限）→ B 902 出征 → C 受理立即切回主战皮（部队带着主战 buff 到达）
 *   → D 开始返程按面板「待机皮肤」归位（比到家早 6–15s）；协议、RT 实测与全部取舍见同目录 skin-swap.js 头注释（报文实证）。
 * 三连只有波1 是满编有效战力（走 A→D 并入在途账本），波2/波3 的 minimal 陪次数不切皮；
 * 未启用/未选皮/两皮相同/皮未拥有/当前穿默认城皮（skinId 0，1 格藏城）→ 整条链短路（一个 855 也不发），
 * 行为与开关不存在时逐字节一致。
 * 节奏（报文实证 dashcam 20261126T025211 / 031109 / 034023 / 035440-城皮切换）：服务器把 855 换皮也计入 902 那条
 * `march_time_control_info001`（“操作过快”）全局节奏，且是**一条全局时钟**：距上一发被受理的 855 ≤1.863s 的 902 全拒、
 * ≥2.012s 的全过（15 样本零重叠）。反向：855→855 实测 2.05s / 4.16s 均 ret=0（四场 21 发零被拒），
 * 即切皮自身并不占用一道独立 CD（客户端那道 133310 CD 只装在 CastleSkinChangeView 里，直发 855 不经它）。
 * 因此：每波 902 前都要凑满距**任何一相位**最后一发 855
 * 的 SKIN_MARCH_GAP_MS（不只是本波 A 相——待机归位/在途回切那两发一样占节奏；退避重发也一样再过一道）；三连次间 TRIPLE_INTERVAL_MS；
 * 两个间隔定档 2000（五场 15 样本按结果分隔干净：≤1.863s 全拒、≥2.012s 全过；探测档 1800 已被 dashcam
 * 20261126T035440 证伪：since855 1.37/1.82/1.86s 三发全限流）；每波 902 上线时
 * 把实际间隔记成 `since855` 进日志，日后想再压档直接按「间隔 → 过/拒」对表；仍撞限流 → 同一载荷退避重发（不限流类拒绝依旧“被拒即中止”，不拿空兵白打）；
 * 本波确定没打出去 → 按待机档归位（revertSkinOnAbort），不让皮整场停在出征皮。
 *
 * 缺格补兵与英雄闸（本轮新增）：
 *   - 英雄闸：预设配了英雄但可派名单有缺（外出/死亡/治疗/驻防，任何原因）→ 整波不发，
 *     并 toast「预设英雄未全部归队，未发兵」；按键时先同步预检（零发包、不切皮），
 *     build 后再复检一次兜住竞态。攻击与增援统一拦；预设本来就没配英雄（如采集预设）不受影响。
 *   - 补兵（随功能常开，雷神默认不参与）：adjust 校准后因兵在外/机甲出征整格被剔的空缺格，
 *     自动用本队军种（出征英雄军种投票，平票看战力）等级最高的闲置部队补满；
 *     本军种没兵退用其它军种最高级的；补不到保持空缺照常发。三连波1 照常补，minimal 陪次波天然不补。
 */
import { sleep, parseData } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { game } from '../../../core/game.js';
import { march as marchApi, gameConf, gameData, l10n, ui } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { isTypingTarget } from '../../../core/hotkeys.js';
import { Battle } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { SKIN_MARCH_GAP_MS } from '../../../core/march-rhythm.js';
import { createTouchBar, normalizeTouchBarMode, normalizeTouchBarSlots } from './touch-bar.js';

import {
  CMD_MARCH_WORLD_POINT,
  CMD_ALLIANCE_DEFEND,
  CMD_GET_ASSISTANCE_DATA,
  CMD_ALLIANCE_GET_A_BUILDING_INFO,
} from './constants.js';
import {
  IDLE_MODE,
  SKIN_UNSET,
  REASON,
  normalizeSkinSwapCfg,
  preMarchSwap,
  afterMarchSwap,
  restoreIdleSkin,
  loadOf,
  arm as armSkinSwap,
  disarm as disarmSkinSwap,
  selfHeal as selfHealSkinSwap,
  msSinceLastSkinSend,
} from './skin-swap.js';

/**
 * 可攻击面板注册表（可扩展的唯一入口）：新增一个可攻击面板 = 往此数组追加一条 spec，
 * 快捷键分派 / 面板 onShow-onDisable 钩子 / 发包 / 三连逻辑全部零改动。
 * spec: { key 场景标识, label 日志展示, cls 面板类（game.get(cls).default）,
 *         field onShow 后 tileInfo 落在组件上的字段名,
 *         marchTypes.attack 本服基础 NMarchType（发包前由 marchApi.resolve 做跨服漂移换算）,
 *         marchTypes.attackV2 / .treasure / .alliance 可选：同面板其它实体（按 tileInfo.type 分流，见 pickBranch）
 *           的行军类型兜底值（世界 BOSS 面板一 class 多吃：BOSS_V2→attackV2、宝藏守卫→treasure、联盟机甲→alliance）,
 *         marchMembers 可选：行军类型以游戏 MarchType 枚举成员名为权威源（marchApi.typeOf 运行时取名，
 *           成员名收在 core/game-api.js SYM.marchEnum），marchTypes 数值仅作符号漂移兜底,
 *         gate 可选：按键瞬间的面板态前置闸 (comp, branch)=>string|null，返回串=拒绝原因（不发 902）、null=放行,
 *         branchOf 可选：一个面板吃两个动作时（区别不在地块实体类型，而在面板此刻的状态）由它决定本轮走 marchTypes
 *           的哪个分支键：(comp)=>分支键|null，返回 null=面板没有可做的动作（不发）；缺省走 pickBranch 的实体类型分流,
 *         noTriple 可选：true 时 Shift+[1-8] 不追加 minimal 波（一键一包、重复打同地块必被游戏自拦的场景），
 *         uniqueTarget 可选：true 或 (branch)=>boolean；为真时每一波上线前查「该地块是否已有本人在途行军」
 *           （gate 是同步的，这条要 await march 快照，故落在 attackFlow 里），命中即中止本串，不发也不切皮,
 *         uniqueTypes 可选：string[]（SYM.marchEnum 成员名）—— 在途闸只认这些 marchType 的行军，缺省不限
 *           （堡垒同游戏口径：任一 AL_MONSTER_DEFENSE 在途即不再发，不看坐标）,
 *         uniqueScope 可选：'tile'（缺省，同地块）| 'any'（同图任意位置，配 uniqueTypes 用）,
 *         verbs 可选：{ [branch]: 'attack'|'defend' }——分支走哪个发包动词；缺省 attack(902)，
 *           'defend' 走 1205 ALLIANCE_Defend（同盟增援），该分支强制单波，切皮照常（但不参与三连陪次）
 *         capacity 可选：容量读取器 (comp,target,branch)=>({now,max,unit:'troop'|'march',blocked?:boolean}|null|Promise)，
 *           null=不设闸（fail-open）；unit='troop' 按士兵数截断，'march' 按队伍数判满；
 *           blocked=true 表示目标明确不可增援（如 222 被拒），本串直接中止
 *         stay 可选：(comp,branch)=>boolean —— 该分支是否「驻留型」（增援/驻军：部队到达目标后驻守、
 *           不会自己返程）。相位 D 对驻留型改挂「到达后的首个非在途态」销账归位（实证：城市增援 2=ARRIVED、
 *           塔驻军 11=OCCUPY），不等 state 3/4；攻打类分支绝不能声明——到达态就是开战，归位必须等返程结算。
 *         read 可选：目标适配器 (comp)=>{x,y,siteId?,serverId?,entityType?}|null——面板把坐标存在非 tileInfo
 *           形状时由它接管（见 readSiteTarget：遗迹面板只有 _siteData.X/Y）；缺省读 field 指向的 tileX/tileY };
 * NMarchType 见 WorldMapCommon 的 MarchType 枚举。
 * @type {Array<{key:string, label:string, cls:string, field:string, marchTypes:object, marchMembers?:object, gate?:function(object,string):(string|null), read?:function(object):(object|null), branchOf?:function(object):(string|null), noTriple?:boolean, uniqueTarget?:boolean|function(string):boolean, uniqueTypes?:string[], uniqueScope?:string, verbs?:object, capacity?:function(object,object,string):(object|null|Promise), stay?:function(object,string):boolean }>}
 */
const QUICK_ATTACK_TARGETS = [
  {
    key: 'city',
    label: '城市',
    cls: 'NWorldCityPopup',
    field: 'tileInfo',
    // 一个面板吃两个动作：敌城→攻打(902/13)，同盟玩家城→增援(1205/6)，自己的城→无动作。
    // 归属由面板 onShow 自己算好的 _btnType 分流（见 cityBranch），不重写游戏那条长判定链。
    // 跨服战场攻城的 marchType 漂移仍由 resolve 处理（13→150/170/110/181）；增援 6 不参与漂移。
    marchTypes: { attack: 13, reinforce: 6 },
    marchMembers: { attack: 'attackPlayer', reinforce: 'allianceReinforce' },
    verbs: { reinforce: 'defend' },
    branchOf: cityBranch,
    read: readCityTarget,
    gate: cityGate,
    capacity: cityCapacity,
    // 增援分支必须查在途（游戏此时按钮语义是撤回）；攻打分支保持改前行为（不查）。
    uniqueTarget: function (branch) {
      return branch === 'reinforce';
    },
    // 驻留型：增援部队到达盟友城后驻守（实证 10019 停在 state2=ARRIVED，撤回才返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  }, // ATTACK_PLAYER（跨服战场经 resolve 漂移到 150/170/110/181）/ ALLIANCE_REINFORCE（1205）
  {
    key: 'monster',
    label: '野怪',
    cls: 'NWorldMapEnemy',
    field: 'tileInfo',
    marchTypes: { attack: 5 },
  }, // ATTACK_MONSTER
  {
    key: 'nMonster',
    label: '新野怪',
    cls: 'NWorldMapNEnemy',
    field: '_tileInfo',
    marchTypes: { attack: 5 },
  }, // ATTACK_MONSTER
  {
    key: 'mine',
    label: '矿点',
    cls: 'NWorldResourcePopup',
    // 字段名是单下划线 `_tileInfo`（源码 onShow 首参落这里；写成 tileInfo 会永远读不到坐标、快捷键静默失灵）
    field: '_tileInfo',
    marchTypes: { attack: 3 },
    // 以游戏 MarchType 枚举为权威源（GATHER_RESOURCE=3）；数值仅符号漂移兜底
    marchMembers: { attack: 'gatherResource' },
    gate: mineGate,
    // 采集 = 驻留型：部队到达后进 GATHERING(5) 一直采集，不会自己返程（满载/手动撤回才回），
    // 相位 D 必须挂「到达后的首个非在途态」；否则待机皮要等 15 分钟看门狗兜底（真机反馈：下资源点后不回待机皮）。
    stay: function () {
      return true;
    },
  }, // GATHER_RESOURCE 位（无主采集/盟友帮忙采/敌方抢采同号，游戏 AttackPVR 一个包）
  // 世界 BOSS 面板（一 class 吃四实体，按 tileInfo.type 分流，口径同游戏 WorldBossDetailPanel._onClickAttackBtn）：
  //   普通 Boss(11)=ATTACK_WORLDBOSS(14)；BOSS_V2 实体(298)=ATTACK_WORLD_BOSS_V2(298)；宝藏守卫（高级/低级，
  //   实体 TREASURE_MAP_WORLD_BOSS=32）=ATTACK_TREASURE_MAP_WORLD_BOSS(36)；联盟机甲（老版，实体 ALLIANCE_BOSS=17）
  //   =ALLIANCE_BOSS(18)。行军类型走游戏枚举成员名；18/298/36 均不参与跨服漂移（dealMarchTypeWithSpecialMarch
  //   只改写 ATTACK_PLAYER/THRONE/WORLD_SITE）。V3 机甲是另一套实体与面板（NWorldMapAllianceBossV3），不会命中本钩子。
  {
    key: 'boss',
    label: '世界BOSS/守卫/机甲',
    cls: 'WorldBossDetailPanel',
    field: 'tileInfo',
    marchTypes: { attack: 14, attackV2: 298, treasure: 36, alliance: 18 },
    marchMembers: {
      attack: 'attackWorldBoss',
      attackV2: 'attackWorldBossV2',
      treasure: 'attackTreasureMapWorldBoss',
      alliance: 'allianceBoss',
    },
    gate: bossGate,
  },
  // 夺宝飞船（截图中「XX小队的夺宝团」弹窗）：点世界地图 pointType=133 的点打开
  // NWorldMapCrossTreasure（NWorldMapTileClickUtils.clickCrossTreasure），「拦截」按钮走
  // BattleType.CROSS_TREASURE_ATTACK_TREASURE → 902 marchType=138 CS_ATTACK_TREASURE（实录实证：
  // 应答 target.targetType=133、body 与其余场景同形，无额外字段）。坐标取 onShow 填好的 _tileInfo.tileX/tileY。
  {
    key: 'csShip',
    label: '夺宝飞船',
    cls: 'NWorldMapCrossTreasure',
    field: '_tileInfo',
    marchTypes: { attack: 138 },
    marchMembers: { attack: 'csAttackTreasure' },
    gate: csShipGate,
  },
  // 王者遗迹（截图中「王者遗迹—守卫（西）」）：点世界地图遗迹点走 NWorldMapTileClickUtils.clickWorldSite，
  // 开 UIDataInfo.WorldSitePanel（prefab WorldSitePanelNew，组件类即 WorldSitePanelV4；bundle __subpack）。
  // 目标坐标不在 tileInfo 而在面板自己按 siteId 取回的 _siteData（X/Y，故需 read 适配器）；单人攻击链
  // onAttackClick → canAttackFortress → GameTools.WorldSiteMarch → CommonTools.sureSendWorldSiteMarch → 902
  // marchType=WORLD_SITE(17)，遗迹战时由游戏漂到 CONQUEROR_ATTACK(103)（故 resolve 要拿 siteId）。
  // 同一个面板按归属是两个动作：别盟/无主→攻打（onAttackClick），己盟占领→增援（onReinforceFight /
  // btnReinForce 进的详情面板），两者最终都调 WorldSiteMarch(siteData) → 同一包，差异由 siteGate 分闸承担。
  // relicRuleVersion!==1 的新规则遗迹走 WorldRuinedbuildPanel（bundle activity/ActivityRuined，未逆向），本钩子不命中。
  {
    key: 'site',
    label: '王者遗迹',
    cls: 'WorldSitePanelV4',
    field: '_siteData',
    marchTypes: { attack: 17 },
    marchMembers: { attack: 'worldSite' },
    read: readSiteTarget,
    gate: siteGate,
    // cohort_num 约束「我方到该点队伍数」，攻/增援同闸（WorldSiteDetailPanel 出师表同口径）
    capacity: siteCapacity,
    // 己盟遗迹增援 = 驻留型（部队驻守遗迹不回程）；攻打不声明（归位须等返程结算）
    stay: function (comp) {
      return siteMine(comp);
    },
  },
  // 同一系列的「遗迹出兵详情」弹窗（WorldSiteDetailPanel，由 V4 面板的 onCollect/onReinforce 调
  // ShowWorldSiteView(PointId) 开）：同一个 cls 吃多个视图，只登记两个确定的征兵视图——
  //   ViewType=1（遗迹）：onFightClick → GameTools.WorldSiteMarch(SiteData) → 902 WORLD_SITE(17)；
  //   ViewType=3（联盟保卫战堡垒，ShowALDefenderMonsterView）：onFightClick 先扫任一 AL_MONSTER_DEFENSE
  //     在途（不看坐标）→ alMonsterSiege 活动闸 → 1156 取 march.army_size → 902 AL_MONSTER_DEFENSE(30)，
  //     目标坐标 = _TileInfo.extData.pt（不是 tileX/tileY）。
  // 其余视图（4=塔、6=雪人、7=CAB 领地、10/11=边境等）一律不登记：同一 cls 只能一个 spec，
  // 靠 branchOf 把非征兵视图挡在门外，避免对象池残留 SiteData 被当成遗迹发出去。
  {
    key: 'siteDetail',
    label: '遗迹/堡垒出兵详情',
    cls: 'WorldSiteDetailPanel',
    field: 'SiteData',
    marchTypes: { relic: 17, fort: 30 },
    marchMembers: { relic: 'worldSite', fort: 'alMonsterDefense' },
    branchOf: siteDetailBranch,
    read: readSiteDetailTarget,
    gate: siteDetailGate,
    capacity: siteDetailCapacity,
    uniqueTypes: ['alMonsterDefense'],
    uniqueTarget: function (branch) {
      return branch === 'fort';
    },
    uniqueScope: 'any',
    // 堡垒增援（联盟保卫战）= 驻留型：到达后上墙驻守，不自己返程
    stay: function (comp, branch) {
      return branch === 'fort';
    },
  },
  // 机械大师的塔（NWorldTowerPopup，subpack2）：资源塔/兵营/增益塔共用一个面板，本塔与友方塔都在
  // 「驻军」语义（onSelfArmyInClick / onHelpBtnClick → showSiteDetail → armyInCallBack → TOWER_ASSISTANCE /
  // TOWER_COLLECT），敌方走 onAttackBtnClick → ATTACK_TOWER；三条 BattleType 在 RealNBattleModel
  // start_ATTACK_TOWER 里恒发 marchType 26，故只需分归属、不需分行军类型。
  // 归属不重算：refreshUI/setCampUINode 把 selfNode/friendNode/enemyNode 互斥绘制（hideAll 先全关），
  // 直接读面板算好的按钮态——跨服 TM/Master/TeamLegend/Eni 那条 teamId/forceId/cMid 长链不在这里重写。
  {
    key: 'tower',
    label: '机械塔',
    cls: 'NWorldTowerPopup',
    field: '_tileInfo',
    marchTypes: { attack: 26, reinforce: 26 },
    marchMembers: { attack: 'attackTower', reinforce: 'attackTower' },
    branchOf: towerBranch,
    gate: towerGate,
    // 驻军容量：MAP_BUILDING.force_capacity vs 1034 应答 army_size（面板 armyHoldLabel 同源）
    capacity: towerCapacity,
    uniqueTarget: function (branch) {
      return branch === 'reinforce';
    },
    // 驻军 = 驻留型（实证 10019 停在 state11=OCCUPY，撤回才返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  // 固定建筑三兄弟（本端阵营→按钮看面板，增援=驻军；敌方→攻打）：
  //   AVA（AVAFixedBuilidngPop，无双峡谷四代共用；源码拼写就是 Builidng）、
  //   八国（NEightCountryFixedBuildingPop，KVK_BUILDING）、
  //   中立（EniNeutralFixedBuildingPop，cnc_map_building）。
  // 三者 AttackCityinfo 组包同构：nowNum=_detailData.army_size、maxNum=_buildData.force_capacity，
  // 并做「同地块同 marchType 在途 → defend_alliance_15」自拦（攻/增援都查）。
  {
    key: 'avaBuild',
    label: 'AVA固定建筑',
    cls: 'AVAFixedBuilidngPop',
    field: '_tileInfo',
    marchTypes: { attack: 111, reinforce: 111 },
    // 四代共用一个面板：marchType 由服旗选（TM→151 / 大师→171 / 传奇→182 / 默认新 CAB→111）
    marchMembers: { attack: avaBuildMember, reinforce: avaBuildMember },
    branchOf: fixedBranch,
    gate: fixedGate,
    capacity: fixedCapacity,
    uniqueTarget: true,
    // 驻军 = 驻留型（同塔：到达后驻守建筑，不自己返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  {
    key: 'kvkBuild',
    label: '八国固定建筑',
    cls: 'NEightCountryFixedBuildingPop',
    field: 'tileInfo',
    marchTypes: { attack: 41, reinforce: 41 },
    marchMembers: { attack: 'toKvkWorldBuild', reinforce: 'toKvkWorldBuild' },
    read: readKvkBuildTarget,
    branchOf: fixedBranch,
    gate: fixedGate,
    capacity: fixedCapacity,
    uniqueTarget: true,
    // 驻军 = 驻留型（同塔：到达后驻守建筑，不自己返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  {
    key: 'cncBuild',
    label: '中立城固定建筑',
    cls: 'EniNeutralFixedBuildingPop',
    field: '_tileInfo',
    marchTypes: { attack: 197, reinforce: 197 },
    marchMembers: { attack: 'toCncWorldBuilding', reinforce: 'toCncWorldBuilding' },
    branchOf: fixedBranch,
    gate: fixedGate,
    capacity: fixedCapacity,
    uniqueTarget: true,
    // 驻军 = 驻留型（同塔：到达后驻守建筑，不自己返程）
    stay: function (comp, branch) {
      return branch === 'reinforce';
    },
  },
  // 钢铁战车（XL2 战区对决）：我方龙与敌方龙共用一个面板 WorldDragonKingDuelPop（subpack2，点地块由
  // NWorldMapTileClickUtils 开），「上阵」与「进攻」是两个行军类型。两个按钮在游戏 refreshUI 里互斥绘制
  // （joinBtn 仅「我方龙 + MATCH_DAY」、battleBtn 仅「敌方龙 + FIGHT_DAY」），故 [1]-[8] 由 xl2Branch 看面板态
  // 分流即可，不需额外键位。载荷已由真人录制逐键对过（dashcam 20261126T050256-钢铁战车 seq=2147，应答成功）：
  //   marchType=267、armyList===armyListNew（条目只 pos/armyId/armyNum）、break=0、formation=0、
  //   formationV2=预设军阵号、extraArmy={}、**无 ext 键**；应答为单条行军（9 个兵格共用一个 marchId）。
  // 268 与 267 同出面板 joinBattleClick → start_SH_FIRST_STAGE_DEFEND，只换行军类型号（未录到，同构外推）；
  // 269 FAKE_MARCH 是同地块上的系统假行军，勿混。行军类型以游戏 MarchType 成员名为权威源，数值仅漂移兜底。
  {
    key: 'xl2',
    label: '钢铁战车',
    cls: 'WorldDragonKingDuelPop',
    field: '_tileInfo',
    marchTypes: { join: 267, battle: 268 },
    marchMembers: { join: 'xl2DuelJoin', battle: 'xl2DuelBattle' },
    branchOf: xl2Branch,
    gate: xl2Gate,
    noTriple: true,
    uniqueTarget: true,
  },
];

/**
 * DATACONFIG 配置号：每日可拦截夺宝飞船的次数上限（源码实证 NWorldMapCrossTreasure.onBtnClickAttck：
 * `Number(getDataConfigData(290022)) - pointInfo.fightNum <= 0` → tips cs_treasure266，游戏自己不发）。
 * 取不到配置按 0（不设次数闸，交由服务器拒）。
 * @type {number}
 */
const CFG_CS_SHIP_ATTACK_LIMIT = 290022;

/**
 * DATACONFIG 配置号：每日可领取藏宝守卫（宝藏 BOSS）排名奖励的参战次数上限。源码实证
 * WorldBossDetailPanel.onClickAttackBtn：`_tAttackCount >= getDataConfigData(130168)` 且
 * `UserData.ConfirmAttackTreasure` 仍为真时游戏弹二次确认（treasure_guild_0001=继续攻击将无法获得排名奖励）。
 * 取不到配置按 0（不设闸，交由服务器拒）。
 * @type {number}
 */
const CFG_TREASURE_BOSS_REWARD_LIMIT = 130168;

/**
 * DATACONFIG 配置号：入盟后多久才能攻打联盟机甲（与 JoinTime/ServerTime 同单位，这里原样复刻游戏的
 * 比较式，不假设单位）。源码实证 WorldBossDetailPanel._onClickAttackBtn：`JoinTime + 25009 > ServerTime`
 * 时游戏只弹 allianceMachine038。取不到配置按 0（不设闸）。
 * @type {number}
 */
const CFG_ALLIANCE_JOIN_LIMIT = 25009;

/**
 * DATACONFIG 配置号：打别人联盟机甲时的每日协助次数上限（源码实证同处：`UserData.AlBossHelpCount >= 25014`
 * 时游戏弹 allianceMachine072）。取不到配置按 0（不设闸）。
 * @type {number}
 */
const CFG_ALLIANCE_HELP_LIMIT = 25014;

/**
 * 世界 BOSS 面板前置闸（只读）：按地块实体类型分派，普通/二期世界 BOSS 无闸。
 * 宝藏守卫见 treasureBossGate，联盟机甲见 allianceBossGate。符号缺失时两闸均按放行，交服务器裁决。
 * @param {object} comp WorldBossDetailPanel 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function bossGate(comp) {
  var tile = comp.tileInfo;
  if (!tile) return null;
  if (marchApi.isTreasureBoss(tile.type)) return treasureBossGate(comp);
  if (marchApi.isAllianceBoss(tile.type)) return allianceBossGate(comp);
  return null;
}

/**
 * 宝藏守卫前置闸：只对宝藏守卫生效——今日参战次数已达排名奖励上限、且用户本次登录还没在
 * 面板上点过「继续攻击」（游戏侧 ConfirmAttackTreasure 仍为真，点一下就会被弹确认框）时不代发这个决定，
 * 一行 info 收摊；用户已确认过（该位被游戏置 false）则照发。
 * 面板自己的 _tAttackCount 来自 GET_JION_ALL_RCTIME 应答，未落地时为 undefined（按 0 放行）。
 * @param {object} comp WorldBossDetailPanel 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function treasureBossGate(comp) {
  var limit = Number(gameConf.dataConfig(CFG_TREASURE_BOSS_REWARD_LIMIT)) || 0;
  if (!limit) return null;
  var used = comp._tAttackCount | 0;
  if (used < limit) return null;
  var ud = (dataCenter && dataCenter.UserData) || null;
  // 游戏把「已确认继续」存在 UserData.ConfirmAttackTreasure（默认 true，确认后置 false）；取不到 UserData
  // 时按已确认处理（宁可多发一波，也不因符号漂移把功能按死）。
  if (ud && ud.ConfirmAttackTreasure === true) {
    return 'treasure-reward-cap ' + used + '/' + limit;
  }
  return null;
}

/**
 * 联盟机甲（老版）前置闸：逐条复刻游戏 _onClickAttackBtn 的自拦与面板按钮绘制条件。
 *   1) 不在盟（游戏弹 allianceMachine079）；
 *   2) 入盟时长不足 CFG_ALLIANCE_JOIN_LIMIT（游戏弹 allianceMachine038）；
 *   3) 打别人机甲时：游戏只在「战斗期 abState=1 且已开放协助 help=1」才绘出攻击按钮，否则按钮根本不显示；
 *      协助口径下再查今日已协助次数 CFG_ALLIANCE_HELP_LIMIT（游戏弹 allianceMachine072）；
 *   4) 攻击 CD：onShow 先把 _attackCDEndTime 置 -1 再问 ALLIANCE_BOSS_CD，应答带 time 才回填——停在 -1
 *      意味着 CD 未知（游戏此时点攻击按钮无任何反应），这里同样不发；_attackCDEndTime > ServerTime 是游戏
 *      把按钮置灰的冷却期（cdLabel 显示 allianceMachine015）。体力不足（MONSTER_GROUP.cost_energy）不预校，
 *      与其余场景一致，游戏会弹 BuyEnergyPanel、服务器会拒。
 * 各闸只在对应符号/配置取得到时生效，读不到就放行（宁多发一个被拒的包，不因符号漂移把功能按死）。
 * @param {object} comp WorldBossDetailPanel 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function allianceBossGate(comp) {
  var ud = (dataCenter && dataCenter.UserData) || null;
  var al = ud && ud.Alliance;
  if (!al || typeof al.isInAlliance !== 'function') return null;
  var inAlliance;
  try {
    inAlliance = !!al.isInAlliance();
  } catch (e) {
    return null; // 判定器不可用：交服务器
  }
  if (!inAlliance) return 'not-in-alliance';
  var now = (+dataCenter.ServerTime || 0) | 0;
  var joinLimit = parseInt(String(gameConf.dataConfig(CFG_ALLIANCE_JOIN_LIMIT)), 10) || 0;
  var joinTime = Number(al.JoinTime) || 0;
  if (joinLimit && joinTime && now && joinTime + joinLimit > now) {
    return 'join-cd ' + (joinTime + joinLimit - now) + 's';
  }
  var ext = (comp.tileInfo && comp.tileInfo.extData) || null;
  if (ext && String(ext.allianceId) !== String(al.Aid)) {
    // 别人的机甲：abState 非战斗期或未开放协助时游戏连攻击按钮都不绘出
    var abState = Number(ext.abState);
    var help = Number(ext.help);
    if (!(abState === 1 && help === 1))
      return 'not-attackable abState=' + ext.abState + ';help=' + ext.help;
    var helpLimit = parseInt(String(gameConf.dataConfig(CFG_ALLIANCE_HELP_LIMIT)), 10) || 0;
    var helped = Number(ud.AlBossHelpCount) | 0;
    if (helpLimit && helped >= helpLimit) return 'help-limit ' + helped + '/' + helpLimit;
  }
  var cd = Number(comp._attackCDEndTime);
  if (cd === -1) return 'cd-unknown';
  if (cd > 0 && now && cd - now > 0) return 'in-cd ' + (cd - now) + 's';
  return null;
}

/**
 * 夺宝飞船面板前置闸：逐条复刻游戏 onBtnClickAttck 的三道只读判定，命中即回拒绝原因串、放行回 null。
 * 数据源是面板自己的 7571 CROSS_TREASURE_POINT_INFO 应答（_crossTreasurePointInfo），本函数不发包；
 * 应答尚未落地（面板刚打开）时一律放行——无从判定交给服务器，宁多打一个被拒的包也不误拦能打的目标。
 * @param {object} comp NWorldMapCrossTreasure 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function csShipGate(comp) {
  var info = comp._crossTreasurePointInfo;
  if (!info) return null;
  // 黑名单（游戏弹 cs_treasure489）：实录里服务器多数时候不下发该键，undefined 即假
  if (info.inBlackList) return 'inBlackList';
  // 归属闸：只有 pointSid==本人 ServerId（本服队伍派出的飞船）游戏才绘出「拦截」按钮
  var ud = (dataCenter && dataCenter.UserData) || null;
  var mine = ud && ud.ServerId;
  if (mine != null && info.pointSid != null && Number(info.pointSid) !== Number(mine)) {
    return 'notMyServer pointSid=' + info.pointSid + ';mine=' + mine;
  }
  // 每日次数：fightNum 为今日已拦截次数
  var limit = Number(gameConf.dataConfig(CFG_CS_SHIP_ATTACK_LIMIT)) || 0;
  if (limit && (info.fightNum | 0) >= limit) {
    return 'daily-limit ' + (info.fightNum | 0) + '/' + limit;
  }
  return null;
}

/** @type {number} GameDefine.ResourceType.AllianceDuelMine=30：联盟对决矿（游戏换用 Alliance_Duel_Mine_March=164，不是采集 3） */
const RES_TYPE_ALLIANCE_DUEL_MINE = 30;

/**
 * 矿点面板前置闸（只读）：同一套「采集/攻打」动作（902 marchType=3，游戏 AttackPVR 的 GATHER_RESOURCE），
 * 但面板态决定有没有派兵语义——逐条复刻 NWorldResourcePopup.refresh/showNobodyPop 的绘制条件：
 *   - 自己的田（_resInfo.ownerId === 自己 UID）：面板只有撤回/详情/表情，没有采集按钮 → 不发；
 *   - 联盟对决矿（RESOURCE type=30）：游戏走 Alliance_Duel_Mine_March(164)，3 不是它的包 → 不发；
 *   - 无主但落在别的联盟领地（extData.aid 非 0 且非本盟 Aid）：游戏把采集按钮隐藏（showNobodyPop）→ 不发；
 *   - 其余（无主/盟友/敌方）放行：盟友田帮忙采、敌方田抢采，游戏都走同一个 AttackPVR。
 * 面板数据尚未落地（_resInfo 缺）时一律放行，交服务器裁决——与其余闸同口径。
 * @param {object} comp NWorldResourcePopup 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function mineGate(comp) {
  var info = comp._resInfo;
  if (!info) return null;
  if ((Number(info.type) | 0) === RES_TYPE_ALLIANCE_DUEL_MINE) return 'alliance-duel-mine';
  var ud = (dataCenter && dataCenter.UserData) || null;
  var owner = info.ownerId != null ? String(info.ownerId) : null;
  if (ud && ud.UID != null && owner != null && owner === String(ud.UID)) return 'self-mine';
  if (owner === '0') {
    var ext = comp._tileInfo && comp._tileInfo.extData;
    var al = ud && ud.Alliance;
    var aid = ext && ext.aid != null ? String(ext.aid) : '0';
    if (aid !== '0' && al && al.Aid != null && aid !== String(al.Aid)) return 'foreign-territory';
  }
  return null;
}

/**
 * 钢铁战车面板的动作分流（spec.branchOf）：同一个 class 靠「我方龙 / 敌方龙」分两个动作，判据直接读面板
 * 自己算好的 `_isEnemy`（onShow：`Number(_tileInfo.extData.childType)===EDragonKingType.ENEMY`），不重造枚举。
 * 敌龙→进攻（battle）、我方龙→上阵（join）；该阶段能不能真发由 xl2Gate 复查按钮绘制态。
 * @param {object} comp WorldDragonKingDuelPop 组件实例
 * @returns {string} marchTypes / marchMembers 里的分支键名
 */
function xl2Branch(comp) {
  return comp._isEnemy ? 'battle' : 'join';
}

/**
 * 钢铁战车前置闸：逐条复刻 refreshUI 绘制两个按钮的条件与 joinBattleClick 里的自拦，不另造规则。
 *   battle（敌方龙·进攻 268）：battleBtn 只在 `_isEnemy && state===FIGHT_DAY` 绘制，`interactable` 还要
 *     `_fightStateInfo.state===EDuelFightState.FIGHT`（布防期按钮是灰的，游戏自己不给点）；今日剩余次数
 *     `_canFightNum<=0` 时游戏 ShowTips("xl_fight_error_04") 且不发。
 *   join（我方龙·上阵 267）：joinBtn 只在 `!_isEnemy && state===MATCH_DAY` 绘制，其余阶段（开战后/结算/未开）
 *     根本不显示这个按钮。
 * 与其余闸「读不到就放行」相反：这里读的是面板 onShow 已填好的字段，缺了就是没落地，放行只会把一个
 * 游戏一定不会发的包丢给服务器，故按钮取不到时按「不在场」拦，表现为一行 info 日志。
 * @param {object} comp WorldDragonKingDuelPop 组件实例
 * @param {string} branch xl2Branch 给出的分支键
 * @returns {string|null} 拒绝原因；null=可发
 */
function xl2Gate(comp, branch) {
  if (branch === 'battle') {
    var b = comp.battleBtn;
    if (!b || !b.node || b.node.active === false) return 'battle-btn-hidden';
    if (b.interactable === false) return 'battle-btn-disabled';
    if ((comp._canFightNum | 0) <= 0) return 'no-fight-times';
    return null;
  }
  var j = comp.joinBtn;
  if (!j || !j.node || j.node.active === false) return 'join-btn-hidden';
  return null;
}

/** @type {number} NWorldCityPopup `_btnType` 的敌城位（源码 `e[e.ENEMY=0]="ENEMY"`） */
const CITY_BTN_ENEMY = 0;
/** @type {number} 同上：自己的城 */
const CITY_BTN_SELF = 1;
/** @type {number} 同上：本盟/同盟玩家的城 */
const CITY_BTN_FRIEND = 2;

/**
 * FunctionKey **值串**：联盟集结（游戏 onBtn_Assistance 首闸，未开则 tips 100349）。
 * 取 GameDefine 的 `AlliacneAssemlby="reinforcement"`——成员名与值串不同构（源码拼写 Assemlby），
 * 而 UserData.FunctionOn 按值串查 _Switchs（updateSwitch 同键），传成员名会恒差不到而误拦。
 * @type {string}
 */
const FUNC_KEY_ALLIANCE_ASSEMBLY = 'reinforcement';

/** @type {number} 建筑 id：援军/集结营地（无此建筑则游戏不绘增援，onBtn_Assistance 里 2501） */
const BUILDING_ID_ASSIST = 2501;

/**
 * 玩家城目标读取（read 适配器）：城市弹窗坐标就在 tileInfo.tileX/tileY（源码 AttackCityinfo 逐字），
 * 直接复用默认适配器；cityInfo 由具体闸/容量读取器现读面板（这里不重复克降）。
 * @param {object} comp NWorldCityPopup 组件实例
 * @returns {object|null} {x,y,serverId,entityType}；坐标缺失返回 null
 */
function readCityTarget(comp) {
  return readTileTarget(comp.tileInfo);
}

/**
 * 玩家城的归属分流（spec.branchOf）：直接读面板 onShow 算好的 `_btnType`——它是按「本盟 aid / TM teamId /
 * Master teamId / TeamLegend forceId / Eni·CQ25 forceId / 风暴 cMid / 默认 aid+cMid」整条链算出来的，
 * 与玩家看到的「增援/攻击」按钮一致，不在这里重写那条长链。
 * `_btnType` 缺失/漂移时退回 aid 直比（cityInfo.aid vs Alliance.Aid）：仍判不了就回 null 不发——
 * 误打盟友比不发糟糕得多。自己的城恒不下发（游戏也不绘任何出征按钮）。
 * @param {object} comp NWorldCityPopup 组件实例
 * @returns {'attack'|'reinforce'|null} 分支键；null=无可做动作
 */
function cityBranch(comp) {
  var bt = comp._btnType;
  if (bt === CITY_BTN_ENEMY) return 'attack';
  if (bt === CITY_BTN_FRIEND) return 'reinforce';
  if (bt === CITY_BTN_SELF) return null;
  // 面板字段缺失：用 cityInfo 自己判一次（游戏 onBtn_Assistance 的归属链同样是 cityInfo.aid）
  var info = comp.cityInfo || null;
  var ud = (dataCenter && dataCenter.UserData) || null;
  if (!info || !ud) return null;
  if (info.pid != null && String(info.pid) === String(ud.UID)) return null;
  var al = ud.Alliance;
  var aid = al && al.Aid != null && al.Aid > 0 ? al.Aid : null;
  if (aid != null && info.aid != null) {
    return String(info.aid) === String(aid) ? 'reinforce' : 'attack';
  }
  return null;
}

/**
 * 玩家城前置闸（只对增援分支）：逐字复刻 onBtn_Assistance 的两道只读闸，不白发 1205。
 *   1) 联盟集结功能未开（游戏 tips 100349）；
 *   2) 没有援军/集结营地 2501（游戏 tips buildingConfig）——没建这栋楼就根本不能增援。
 * 两道都按三态 fail-open：读不到（null）不拦，交服务器。
 * @param {object} comp NWorldCityPopup 组件实例
 * @param {string} branch 分支键
 * @returns {string|null} 拒绝原因；null=可发
 */
function cityGate(comp, branch) {
  if (branch !== 'reinforce') return null;
  var open = gameData.functionOnValue(FUNC_KEY_ALLIANCE_ASSEMBLY);
  if (open === false) return 'alliance-assembly-off';
  var has = gameData.hasBuilding(BUILDING_ID_ASSIST);
  if (has === false) return 'no-assist-building';
  return null;
}

/**
 * 玩家城增援容量（只对增援分支）：发 222 Get_Assistance_Data（攻/守两路唯一的容量权威源，
 * 游戏 StartAssistance 收到 nowNum/maxNum 后才进 AttackCityinfo）。单位=士兵数。
 * 应答被拒/畸形时回 blocked=true（游戏此时根本不发兵），让本串直接中止而不是连发被拒的 1205。
 * @param {object} comp NWorldCityPopup 组件实例
 * @param {object} target 目标（未用，仅保持签名）
 * @param {string} branch 分支键
 * @returns {Promise<{now:number,max:number,unit:string,blocked?:boolean}|null>}
 */
async function cityCapacity(comp, target, branch) {
  if (branch !== 'reinforce') return null;
  var info = comp.cityInfo || null;
  if (!info || info.pid == null) return null;
  var n = net;
  if (!n) return null;
  var ret = await n.send(CMD_GET_ASSISTANCE_DATA, { beReinforceUid: String(info.pid) });
  if (!ret || !ret.ok) {
    log.info(
      'assist capacity rejected, no reinforce. x=%d;y=%d;code=%d;data=%s',
      target.x,
      target.y,
      ret ? ret.code : -1,
      ret ? ret.data : '-',
    );
    return { now: 0, max: 0, unit: 'troop', blocked: true };
  }
  var d = parseData(ret.data);
  var max = Number(d && d.maxNum);
  var now = Number(d && d.nowNum);
  if (!isFinite(max) || max <= 0) return null; // 上限读不到 = 不设闸（fail-open，交服务器）
  return { now: isFinite(now) && now > 0 ? now : 0, max: max, unit: 'troop' };
}

/**
 * 该地块是否已有本人在途行军（等价面板的第一道闸：`getAllMyMarches()` 比 `target_tx/ty` → ShowTips("xl_fight_error_03")
 * 且不发）。数据源是 march 的内存快照（856 播种 + 10019 边沿维护，稳态零网络），读不到回空数组即「未知不拦」。
 * uniqueScope='any' 时忽略坐标（堡垒同游戏口径：任一 AL_MONSTER_DEFENSE 在途即不再发）；uniqueTypes 收窄
 * 到指定 marchType（符号漂移取不到成员值时退回不限类型，宁可多拦一波不误发）。
 * @param {object} target {x,y}
 * @param {string[]} [types] SYM.marchEnum 成员名列表
 * @param {string} [scope] 'tile'（缺省）| 'any'
 * @returns {Promise<string|null>} 占用中的行军 id；无则 null
 */
async function busyMarchAt(target, types, scope) {
  var ms = await march.list({ cache: true });
  var want = null;
  if (types && types.length) {
    want = {};
    for (var t = 0; t < types.length; t++) {
      var v = marchApi.typeOf(types[t], 0);
      if (v) want[v] = true;
    }
    if (!Object.keys(want).length) want = null;
  }
  for (var i = 0; i < ms.length; i++) {
    var m = ms[i];
    if (!m) continue;
    if (want && !want[m.type]) continue;
    if (scope !== 'any') {
      if (!m.target || m.target.x !== target.x || m.target.y !== target.y) continue;
    }
    if (march.isOccupying(m)) return m.id;
  }
  return null;
}

/**
 * 士兵数汇总（Battle().build() 的 armyListNew 各格 + extraArmy）。
 * @param {object} data MarchData
 * @returns {number}
 */
function sumTroops(data) {
  var sum = 0;
  var list = (data && data.armyListNew) || [];
  for (var i = 0; i < list.length; i++) sum += list[i].armyNum | 0;
  var extra = data && data.extraArmy;
  if (extra && extra.armyId) sum += extra.armyNum | 0;
  return sum;
}

/**
 * 按剩余容量截断出征部队（游戏 checkAllianceAssistanceMax / checkAssistanceArmySpaceEnough 的「多退少补」）：
 * 按 pos 顺序逐格占满，最后一格截到剩余数（截到 0 的格移除），extraArmy 排最后截。
 * 就地改写 data.armyListNew 并返回截后总兵数（armyList 与 armyListNew 在 core/march 里同引用，自动同步）。
 * @param {object} data MarchData（本次 build 新建，可直接改写）
 * @param {number} remain 剩余可派士兵数
 * @returns {number} 截后总兵数
 */
function truncateTroops(data, remain) {
  remain = Math.max(0, remain | 0);
  var list = (data && data.armyListNew) || [];
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    var n = it.armyNum | 0;
    if (n <= 0) continue;
    if (remain <= 0) break;
    if (n > remain) {
      it.armyNum = remain;
      out.push(it);
      remain = 0;
      break;
    }
    out.push(it);
    remain -= n;
  }
  data.armyListNew = out;
  var extra = data && data.extraArmy;
  if (extra && extra.armyId && (extra.armyNum | 0) > 0) {
    if (remain <= 0) data.extraArmy = {};
    else if ((extra.armyNum | 0) > remain) extra.armyNum = remain;
  }
  return sumTroops(data);
}

/**
 * DATACONFIG 配置号：各等级遗迹的「本盟拥有数上限」（竖线分隔，段内第二项）。源码实证
 * WorldSitePanelV4.canAttackFortress：取不到配置时默认 2；当前等级拥有数等于该上限时游戏弹
 * server_schedule_tips_022（拥有当前等级遗迹达到上限，继续占领也不会获得此遗迹）并不发 902。
 * @type {number}
 */
const CFG_SITE_OWNED_LIMIT = 133610;

/**
 * WorldSiteState 数值（GameDefine 枚举：CLOSE=0、FIGHT=1、PEACE=2）。与 radar-task 的 STAMINA_TYPE 同类：
 * 只为面板态闸取值，不为其单独扩一层符号；漂移时闸失效放行（交服务器），不影响发包。
 * @type {number}
 */
const WORLD_SITE_STATE_FIGHT = 1;
/** @type {number} 同上：和平态（未开放攻打，游戏弹 wonder_041） */
const WORLD_SITE_STATE_PEACE = 2;

/** @type {string} FunctionKey 值串：遗迹之战玩法开关（增援按钮绘制条件之一，同游戏 isNewSiteOpen） */
const FUNC_KEY_BATTLE_OF_RELICS = 'Battle_of_relics';

/**
 * 遗迹面板目标读取（read 适配器）：坐标不在 tileInfo.tileX/tileY，而在面板 onShow 里用
 * `UserData.getWorldSitgeById(siteId, serverId)` 取回的 _siteData（字段名 X/Y，大写）；老版面板同名
 * 数据挂在 SiteData（大写 S），一并兼容。siteId 取 PointId（游戏 sureSendWorldSiteMarch 同口径），
 * 它是遗迹 marchType 17→103 漂移的唯一入参。
 * @param {object} comp WorldSitePanelV4 组件实例
 * @returns {object|null} {x,y,serverId,siteId}；数据未落地返回 null（面板不登记，快捷键自然失效）
 */
function readSiteTarget(comp) {
  var site = comp._siteData || comp.SiteData || null;
  var init = comp._initParams || null;
  var x = site && site.X != null ? site.X : null;
  var y = site && site.Y != null ? site.Y : null;
  if (x == null || y == null) {
    // 兜底：个别面板把坐标只留在地块信息里（V4 onShow 第 6 参 → _initParams.tileInfo）。
    // 两种字段名都试；都没有才判失败——失败会让快捷键静默失灵，这里宁多探一次。
    var tile = init && init.tileInfo;
    if (tile) {
      x = tile.tileX != null ? tile.tileX : tile.x != null ? tile.x : null;
      y = tile.tileY != null ? tile.tileY : tile.y != null ? tile.y : null;
    }
    if (x == null || y == null) return null;
  }
  return {
    x: x | 0,
    y: y | 0,
    serverId: (init && init.serverId) || undefined,
    siteId: site && site.PointId != null ? site.PointId : init && init.siteId,
  };
}

/** @type {number} WorldSiteDetailPanel 的「遗迹」视图位（onShow 第一参，ShowWorldSiteView） */
const SITE_DETAIL_VIEW_RELIC = 1;
/** @type {number} 同上：「联盟保卫战堡垒」视图位（ShowALDefenderMonsterView） */
const SITE_DETAIL_VIEW_FORT = 3;

/**
 * 遗迹/堡垒出兵详情面板的动作分流（spec.branchOf）：同一个 cls 吃多个视图，只放行两个确定的征兵视图。
 *   ViewType=1 → 'relic'（902 WORLD_SITE）
 *   ViewType=3 → 'fort'（联盟保卫战堡垒，902 AL_MONSTER_DEFENSE）
 * 其余视图（2/9 王座、4/6 塔·雪人、5/7 联盟领地、10/11 边境、12 GVE 怪）一律回 null：
 * 面板复用/对象池下 SiteData 可能是上一份残留，不能只靠数据字段判型。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @returns {'relic'|'fort'|null} 分支键
 */
function siteDetailBranch(comp) {
  var vt = comp._ViewType | 0;
  if (vt === SITE_DETAIL_VIEW_RELIC) return 'relic';
  if (vt === SITE_DETAIL_VIEW_FORT) return 'fort';
  return null;
}

/**
 * 遗迹/堡垒出兵详情面板的目标读取：按视图分派到各自的坐标形状。
 *   ViewType=1（遗迹）→ readSiteTarget（_siteData/SiteData 的 X/Y）；
 *   ViewType=3（堡垒）→ readFortTarget（_TileInfo.extData.pt）。
 * 其余视图返回 null（面板不登记，快捷键自然让位）。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @returns {object|null} {x,y,siteId?,fortId?,fortBid?}；非征兵视图或数据未落地返回 null
 */
function readSiteDetailTarget(comp) {
  var vt = comp._ViewType | 0;
  if (vt === SITE_DETAIL_VIEW_RELIC) return readSiteTarget(comp);
  if (vt === SITE_DETAIL_VIEW_FORT) return readFortTarget(comp);
  return null;
}

/**
 * 堡垒目标读取（ViewType=3）：坐标不在 tileX/tileY，而在 `_TileInfo.extData.pt`（游戏 onFightClick 的
 * `new cc.Vec2(extData.pt.x, extData.pt.y)` 逐字）；extData.id 是 1156 的请求入参，bid 是
 * ALLIANCE_BUILDING 表行主键（force_capacity 从这里取）。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @returns {object|null} {x,y,serverId,fortId,fortBid}；数据未落地返回 null
 */
function readFortTarget(comp) {
  var tile = comp._TileInfo || null;
  var ext = tile && tile.extData;
  var pt = ext && ext.pt;
  if (!pt || pt.x == null || pt.y == null) return null;
  return {
    x: pt.x | 0,
    y: pt.y | 0,
    serverId: tile.serverId,
    fortId: ext.id,
    fortBid: ext.bid,
  };
}

/**
 * 遗迹/堡垒出兵详情面板的前置闸：按分支分派（遗迹走 siteGate 的归属双闸，堡垒走 alMonsterSiege 活动闸）。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @param {string} branch 分支键
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteDetailGate(comp, branch) {
  if (branch === 'fort') return fortGate();
  return siteGate(comp);
}

/**
 * 遗迹/堡垒出兵详情面板的容量读取：按分支分派（两者单位/数据源完全不同，不可合并）。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @param {object} target 目标
 * @param {string} branch 分支键
 * @returns {object|null|Promise} 容量描述
 */
function siteDetailCapacity(comp, target, branch) {
  if (branch === 'fort') return fortCapacity(comp, target);
  return siteCapacity(comp, target);
}

/**
 * 堡垒前置闸：逐字复刻 WorldSiteDetailPanel ViewType=3 的活动自拦——
 * `getActivityByActivitytype(26)` 存在、`alMonsterSiege` 在、`nextTime !== INT32_MAX`（未排期哨兵）
 * 才会发；否则游戏直接 return。三态：读不到（null）放行，交服务器。
 * @returns {string|null} 拒绝原因；null=可发
 */
function fortGate() {
  var open = gameData.alMonsterSiegeOpen();
  if (open === false) return 'al-monster-siege-off';
  return null;
}

/**
 * 堡垒容量：ALLIANCE_BUILDING[bid].force_capacity（maxNum）vs 1156 ALLIANCE_GET_A_BUILDING_INFO
 * 应答的 `march.army_size`（nowNum）——两者就是游戏 onFightClick 组 otherData 时用的同一对数。
 * 单位=士兵数。表行/应答读不到就 fail-open（null），交服务器判。
 * @param {object} comp WorldSiteDetailPanel 组件实例
 * @param {object} target {x,y,fortId,fortBid}
 * @returns {Promise<{now:number,max:number,unit:string}|null>}
 */
async function fortCapacity(comp, target) {
  var bid = target && target.fortBid;
  var id = target && target.fortId;
  if (bid == null || id == null) return null;
  var row = l10n.tableRow('ALLIANCE_BUILDING', bid);
  var max = row ? Number(row.force_capacity) : NaN;
  if (!isFinite(max) || max <= 0) return null;
  var n = net;
  if (!n) return null;
  var ret = await n.send(CMD_ALLIANCE_GET_A_BUILDING_INFO, { id: id });
  if (!ret || !ret.ok) {
    log.info(
      'fort capacity rejected, no cap. x=%d;y=%d;code=%d;data=%s',
      target.x,
      target.y,
      ret ? ret.code : -1,
      ret ? ret.data : '-',
    );
    return null;
  }
  var d = parseData(ret.data);
  var now = Number(d && d.march && d.march.army_size);
  if (!isFinite(now) || now < 0) return null;
  return { now: now, max: max, unit: 'troop' };
}

/**
 * 面板上的遗迹数据：V4 面板用 `_siteData`（onShow 按 siteId 取回），老版/详情面板用 `SiteData`。
 * @param {object} comp WorldSitePanelV4 / WorldSiteDetailPanel 组件实例
 * @returns {object|null}
 */
function siteDataOf(comp) {
  return comp._siteData || comp.SiteData || null;
}

/**
 * 遗迹面板前置闸（按归属分派，口径同游戏自己的按钮绘制）：同一个面板在两种归属下是两个动作——
 *   己盟占领 → 增援（btnReinForce，只校在盟 + 按钮可见条件）；
 *   其它（别盟占领/无主）→ 攻打（btnAttack，逐条复刻 canAttackFortress）。
 * 两路发包完全相同（WorldSiteMarch(siteData) → 902 marchType=17，服务器按归属自行判是增援还是攻打），
 * 差异只在“游戏自己会不会拦 / 会不会绘出这个按钮”，故只需分闸、不需分行军类型分支。
 * @param {object} comp WorldSitePanelV4 / WorldSiteDetailPanel（ViewType=1）组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteGate(comp) {
  var site = siteDataOf(comp);
  if (!site) return 'no-site-data';
  var own = siteOwnership(site);
  // 归属判定与游戏 updateView 同口径：Alliance.Aid>0 才算在盟。
  // 不用 isInAlliance() 做硬拦：跨服登录窗口期控制器可能未就绪而返回 false，会 把「增援」误判成
  // 「攻打」再被 peace-not-ours 拦掉。Aid 读不到时无法判归属，放行交服务器裁决 （宁多一个被拒包，不静默失灵）。
  if (!own.aid) return null;
  // updateView：btnReInForce.active 仅在 Owner.Aid===本盟 Aid 时置 true，otherNodes（侦查/集结/攻打）只在异或时绘出
  return own.mine ? siteReinforceGate(site) : siteAttackGate(site, own.ud, own.al);
}

/**
 * 遗迹归属判定（siteGate 与「驻留型」stay 判定共用同一口径，不得两处各写一份）：
 * Alliance.Aid>0 才算在盟（跨服登录窗口期控制器可能未就绪，isInAlliance 不可靠）；
 * 本盟 Aid 与 Owner.Aid 相等才算己方（updateView 的 btnReInForce 判据）。
 * @param {object} site 遗迹数据
 * @returns {{ud:(object|null), al:(object|null), aid:(number|null), mine:boolean}} aid=null 表示读不到归属
 */
function siteOwnership(site) {
  var ud = (dataCenter && dataCenter.UserData) || null;
  var al = ud && ud.Alliance;
  var aid = al && al.Aid != null && al.Aid > 0 ? al.Aid : null;
  var mine = !!(aid && site && site.Owner && String(site.Owner.Aid) === String(aid));
  return { ud: ud, al: al, aid: aid, mine: mine };
}

/**
 * 当前面板的遗迹是否己盟占领（spec.stay 用）：与 siteGate 同一归属口径，
 * 读不到（无站点/无盟/无 Owner）一律 false——当归攻打处理，归位等返程结算，宁慢不错。
 * @param {object} comp WorldSitePanelV4 组件
 * @returns {boolean}
 */
function siteMine(comp) {
  return siteOwnership(siteDataOf(comp)).mine;
}

/**
 * 增援闸（己盟占领的遗迹）：游戏在 onReinforceClick 里只校在盟（wonder_037），再加按钮绘制条件
 * `isNewSiteOpen() || State===FIGHT`。功能位走 functionOnValue 三态：读不到（null）按放行，
 * 只有明确未开且不在战斗态（那时游戏根本不绘增援按钮）才拦。
 * @param {object} site 遗迹数据
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteReinforceGate(site) {
  var open = gameData.functionOnValue(FUNC_KEY_BATTLE_OF_RELICS);
  if (open === false && site.State !== WORLD_SITE_STATE_FIGHT) return 'relics-off-not-fight';
  return null;
}

/**
 * 攻打闸（别盟占领/无主的遗迹）：逐条复刻游戏 canAttackFortress（体力与护盾确认不预校，口径同其余场景）。
 *   1) 遗迹处于和平态且非本盟占领 → wonder_041；
 *   2) 本盟在该 stronghold_level 上已拥有 CFG_SITE_OWNED_LIMIT 个遗迹 → server_schedule_tips_022
 *      （该闸只对攻打量存在：给自己遗迹增援不经 canAttackFortress，误用会把满级占领的盟完全面板锁死）。
 * 各闸只在对应配置/等级取得到时生效，读不到就放行（宁多发一个被拒的包，不因符号漂移把功能按死）。
 * @param {object} site 遗迹数据
 * @param {object} ud UserData
 * @param {object} al 本盟数据
 * @returns {string|null} 拒绝原因；null=可发
 */
function siteAttackGate(site, ud, al) {
  if (
    site.State === WORLD_SITE_STATE_PEACE &&
    site.Owner &&
    String(site.Owner.Aid) !== String(al.Aid)
  ) {
    return 'peace-not-ours';
  }
  var level = (site.DistrictData && site.DistrictData.stronghold_level) | 0;
  var getNum =
    typeof ud.getWorldSiteNumOwnedByLevel === 'function' ? ud.getWorldSiteNumOwnedByLevel : null;
  if (!level || !getNum) return null;
  // 段内第二项=该等级上限（游戏缺省 2）；配置或拥有数读不到时不设闸
  var limit = 2;
  var seg = String(gameConf.dataConfig(CFG_SITE_OWNED_LIMIT) || '').split('|')[level - 1];
  var parts = seg ? seg.split(',') : null;
  if (parts && parts.length > 1) limit = parseInt(parts[1], 10) || limit;
  var owned;
  try {
    owned = getNum.call(ud, al.Aid, level);
  } catch (e) {
    return null;
  }
  if (owned != null && owned === limit) return 'owned-cap L' + level + '/' + owned;
  return null;
}

/**
 * 遗迹容量：cohort_num（队伍数上限）vs 我方到该点队伍数——WorldSiteDetailPanel 出师表同口径：
 *   `getMarchLimit()` 取 conqueror_battle_building 行的 cohort_num，占用数 = getMarchDataById(PointId).length。
 * 与其余容量（士兵数）**单位不同**：这里只数队伍，不看兵力；攻/增援都设闸（约束的是「我方去这个点的队数」）。
 * 上限/占用任一读不到（null）就 fail-open——未知既不当 0 也不当满。
 * @param {object} comp 遗迹面板组件实例
 * @returns {{now:number,max:number,unit:string}|null}
 */
function siteCapacity(comp) {
  var site = siteDataOf(comp);
  if (!site) return null;
  var limit = gameData.siteMarchLimit(site.Id);
  if (limit == null || limit <= 0) return null;
  var used = gameData.pointMarchCount(site.PointId);
  if (used == null) return null;
  return { now: used, max: limit, unit: 'march' };
}

/**
 * 塔的归属分流（spec.branchOf）：不重算阵营，直接读 NWorldTowerPopup 自己画好的按钮节点——
 * `refreshUI`/`setCampUINode` 在 hideAll()（selfNode/friendNode/enemyNode 全关）之后互斥打开一个：
 *   本塔（`_towerInfo.pid===UID`）或本阵营（aid/teamId/forceId/cMid 整条链）→ selfNode 或 friendNode；
 *   其余 → enemyNode。驻军（TOWER_ASSISTANCE / TOWER_COLLECT）与攻打（ATTACK_TOWER）在
 * RealNBattleModel.start_ATTACK_TOWER 里恒发 marchType 26，所以两分支只差容量闸。
 * `_towerInfo` 未落地（1034 未回）时游戏也不画任何按钮 → 回 null 不发。
 * @param {object} comp NWorldTowerPopup 组件实例
 * @returns {'attack'|'reinforce'|null}
 */
function towerBranch(comp) {
  if (!comp._towerInfo) return null;
  var self = !!(comp.selfNode && comp.selfNode.active);
  var friend = !!(comp.friendNode && comp.friendNode.active);
  var enemy = !!(comp.enemyNode && comp.enemyNode.active);
  if (self || friend) return 'reinforce';
  if (enemy) return 'attack';
  return null;
}

/**
 * 塔的前置闸：1034 应答未落地（_towerInfo 缺失）时无可用数据，不发。
 * 建造中/满级锁定等情形面板自己 hideAll，branch 已回 null，这里不重复。
 * @param {object} comp NWorldTowerPopup 组件实例
 * @returns {string|null} 拒绝原因；null=可发
 */
function towerGate(comp) {
  if (!comp._towerInfo) return 'no-tower-info';
  return null;
}

/**
 * 塔的驻军容量（只对增援/驻军分支）：`_cfg.force_capacity`（MAP_BUILDING 行）vs `_towerInfo.army_size`
 * （1034 GET_TOWERINFO 应答），单位=士兵数——面板 `armyHoldLabel = army_size + "/" + force_capacity` 同源。
 * 攻塔不截断（游戏只在驻军/采集路径拦满），容量读不到就 fail-open。
 * @param {object} comp NWorldTowerPopup 组件实例
 * @param {object} target 目标（未用，仅保持签名）
 * @param {string} branch 分支键
 * @returns {{now:number,max:number,unit:string}|null}
 */
function towerCapacity(comp, target, branch) {
  if (branch !== 'reinforce') return null;
  var info = comp._towerInfo;
  var row = comp._cfg;
  if (!info || !row) return null;
  var max = Number(row.force_capacity);
  var now = Number(info.army_size);
  if (!isFinite(max) || max <= 0 || !isFinite(now) || now < 0) return null;
  return { now: now, max: max, unit: 'troop' };
}

/**
 * 固定建筑（AVA/八国/中立）的归属分流（spec.branchOf）：三个面板的 updateView 开头都把
 * `btnNode.node.children` 全置 false 再按阵容开一支，所以直接读面板按钮态：
 *   btnAssistance active → reinforce（本阵营驻军）
 *   btnAttack active → attack（敌方）
 * 迷你地图/观战等 `btnNode.node.active=false` 的情形整个按钮区不展示 → 回 null 不发。
 * @param {object} comp AVAFixedBuilidngPop / NEightCountryFixedBuildingPop / EniNeutralFixedBuildingPop
 * @returns {'attack'|'reinforce'|null}
 */
function fixedBranch(comp) {
  var box = comp.btnNode && comp.btnNode.node;
  if (box && box.active === false) return null;
  var assist = !!(comp.btnAssistance && comp.btnAssistance.active);
  var attack = !!(comp.btnAttack && comp.btnAttack.active);
  if (assist && !attack) return 'reinforce';
  if (attack && !assist) return 'attack';
  return null;
}

/**
 * 固定建筑的前置闸：`_buildData`（表行）与 `_detailData`（驻军/状态）都是游戏中Show 已填好的，
 * 缺了就是没落地，放行只会把一个游戏一定不会发的包丢给服务器——按「不在场」拦（同 xl2Gate 口径）。
 * @param {object} comp 三个固定建筑面板任一
 * @returns {string|null} 拒绝原因；null=可发
 */
function fixedGate(comp) {
  if (!comp._buildData) return 'no-build-data';
  if (!comp._detailData) return 'no-detail-data';
  return null;
}

/**
 * 固定建筑的驻军容量（只对增援分支）：`_buildData.force_capacity` vs `_detailData.army_size`，
 * 与三个面板 AttackCityinfo 的 `otherData.nowNum/maxNum` 逐字同源；单位=士兵数，攻打不截断。
 * @param {object} comp 三个固定建筑面板任一
 * @param {object} target 目标（未用，仅保持签名）
 * @param {string} branch 分支键
 * @returns {{now:number,max:number,unit:string}|null}
 */
function fixedCapacity(comp, target, branch) {
  if (branch !== 'reinforce') return null;
  var row = comp._buildData;
  var detail = comp._detailData;
  if (!row || !detail) return null;
  var max = Number(row.force_capacity);
  var now = Number(detail.army_size);
  if (!isFinite(max) || max <= 0 || !isFinite(now) || now < 0) return null;
  return { now: now, max: max, unit: 'troop' };
}

/**
 * 八国（KVK）固定建筑目标读取：坐标不在 tileX/tileY，而是 `tileInfo.extData.rpt || extData.pt`
 * （游戏 AttackCityinfo 逐字：`extData.rpt ? v2(rpt.x,rpt.y) : v2(pt.x,pt.y)`）。
 * @param {object} comp NEightCountryFixedBuildingPop 组件实例
 * @returns {object|null} {x,y,serverId}；数据未落地返回 null
 */
function readKvkBuildTarget(comp) {
  var tile = comp.tileInfo || null;
  var ext = tile && tile.extData;
  if (!ext) return null;
  var pt = ext.rpt || ext.pt;
  if (!pt || pt.x == null || pt.y == null) return null;
  return { x: pt.x | 0, y: pt.y | 0, serverId: tile.serverId };
}

/**
 * AVA 固定建筑的 marchType 成员名（函数值，供 resolveMarchType 逐次求值）：四代共用一个面板，
 * 游戏按服旗选号（AttackCityinfo：TM→TM_WORLD_BUILD、Master→MASTER_WORLD_BUILD、
 * TeamLegend→TEAM_LEGEND_WORLD_BUILD、默认（新 CAB）→TO_AVA_WORLD_BUILD）。
 * 判定顺序与游戏一致；符号缺失时全 false → 回 AVA 默认值。
 * @returns {string} SYM.marchEnum 成员名
 */
function avaBuildMember() {
  var f = marchApi.flags();
  if (f.tm) return 'tmWorldBuild';
  if (f.master) return 'masterWorldBuild';
  if (f.teamLegend) return 'teamLegendWorldBuild';
  return 'toAvaWorldBuild';
}

/**
 * marchType 兜底数值表：只在游戏枚举/判定器符号漂移时兜底（主路径向游戏运行时取名值）。
 * 数值出处：WorldMapCommon.MarchType + WorldUtils.dealMarchTypeWithSpecialMarch 优先级链 AVA→TM→MASTER→TEAM_LEGEND。
 * @type {{attackPlayer:number, tm:number, master:number, ava:number, teamLegend:number, worldSite:number}}
 */
const MARCH_FALLBACK = {
  attackPlayer: 13,
  tm: 150,
  master: 170,
  ava: 110,
  teamLegend: 181,
  worldSite: 17,
};

/** @type {number} 三连次间间隔（毫秒，内置常量，不在面板配置）；与节奏闸同属一条服务器窗，取同档 2000 */
const TRIPLE_INTERVAL_MS = 2000;

/**
 * 902 拒绝载荷里的「操作过快」限流键（报文实证 dashcam 20261126T025211-城皮切换：`code=3`、
 * 载荷裸串 `march_time_control_info001`）：服务器对行军类操作的全局节奏控制，**瞬时可恢复信号**，
 * 与「目标被抢/失效」不同类——不能当成终拒直接掉整串三连（同口径先例：floatcar、auto-farm）。
 */
const ERR_RATE_LIMIT = 'march_time_control_info001';

/** @type {number} 撞限流后同一波的重试次数上限（超过才放弃本波） */
const RATE_RETRY_MAX = 2;

/**
 * 撞限流后的重试等待（毫秒）。报文实证：上一发 902 后 1.1s 再发必拒，隔 2.5s 与 7.2s 的都过。
 * 取 2500 而非与 SKIN_MARCH_GAP_MS 同值：退避落点必须已越过实测过档（2012ms）并留量，否则“Retry 又白打一发”。
 * 重发前的节奏闸只补剩余差额，最坏两段等待相接 ≈ 4.5s，仅当退避窗内又发过 855 才会发生。
 */
const RATE_RETRY_MS = 2500;

/**
 * 902 上线瞬间「距上一发真上线的 855」已过多少毫秒（节奏常量定档用的探针读数）。
 * @returns {number} 毫秒；-1 = 本场从未发过 855（零等待基准）
 */
function gapSinceSkinSend() {
  var v = msSinceLastSkinSend();
  return Number.isFinite(v) ? Math.round(v) : -1;
}

/**
 * 行军节奏闸：距「最后一发真上线的 855」不足 SKIN_MARCH_GAP_MS 就补足差值再放行。
 * 档位与实证见 core/march-rhythm.js（五场 15 样本：≤1863ms 全拒、≥2012ms 全过 ⇒ 阈值 (1.863, 2.012]，取 2000；
 * 1800 探测档已被 dashcam 20261126T035440 三发全拒当场否掉）。时钟本体也在那里（A/C/D/revert 四出口 + 跨 feat 的 855 共用）；
 * core/march.attack 已对每发 902 兜底过闸，本函数多守一道 alive 中断与 since855 探针日志。
 * **每一次 902 上线前都要过一遍**（首发与退避重发同等）：重发等待窗内相位 D/C 可能又发了 855
 * 把全局时钟重置（报文实证 dashcam 20261126T035440：D 相归位落在两次重发之间，第二次重发时 since855 只剩 1.373s，必拒）。
 * @param {string} key 目标键（日志定位）
 * @param {number} stepNo 本串三连的第几波（1 起）
 * @returns {Promise<boolean>} false = 等待期间被停用，调用方直接收流
 */
async function waitMarchRhythm(key, stepNo) {
  var rhythm = SKIN_MARCH_GAP_MS - msSinceLastSkinSend();
  if (rhythm <= 0) return true;
  log.debug('wait march rhythm before 902. key=%s;step=%d;wait=%dms', key, stepNo, rhythm);
  await sleep(rhythm, ctxRef && ctxRef.signal);
  return aliveFn();
}

/**
 * 从 902 拒绝应答里取文案键（与 floatcar 同口径）：被拒应答的 data 本就是文本，首个逗号前即语言键。
 * @param {*} data net.Ret.data
 * @returns {string|null} 键名；非串/空回 null
 */
function rejectErrKey(data) {
  if (typeof data !== 'string' || !data) return null;
  var comma = data.indexOf(',');
  return comma >= 0 ? data.slice(0, comma) : data;
}

/**
 * 生成模块 cfg：内置常量（各场景默认启用、行军类型取自注册表、三连间隔）+ 面板「城皮切换」「缺格补兵」区段归一。
 * @param {object} [c] 面板 cfg（registry.applyFeature 推入）；缺省时切皮区段回落「未启用 + 未选择」、
 *   补军区段回落「不用雷神」，与旧版无面板字段时的行为逐字节一致（零回归）。
 * @returns {object} { tripleIntervalMs, targets: { <key>: { enabled, marchTypes } }, skinSwap, refillThor }
 */
function buildModuleCfg(c) {
  var targets = {};
  QUICK_ATTACK_TARGETS.forEach(function (spec) {
    targets[spec.key] = { enabled: true, marchTypes: Object.assign({}, spec.marchTypes) };
  });
  return {
    tripleIntervalMs: TRIPLE_INTERVAL_MS,
    touchBar: normalizeTouchBarMode(c && c.touchBar),
    touchBarSlots: normalizeTouchBarSlots(c && c.touchBarSlots),
    targets: targets,
    skinSwap: normalizeSkinSwapCfg(c || {}),
    // 缺格补兵：补兵随功能常开，只有「是否允许占用雷神兵」一个面板项（默认关）
    refillThor: !!(c && c.refillThor),
  };
}

/** @type {ReturnType<createLog>} 模块日志器（tag=QUICK_ATTACK） */
const log = createLog('QUICK_ATTACK');

/** @type {object|null} 网络底座（install 时取） */
var net;
/** @type {object|null} DataCenter.DATA（install 依赖符；夺宝飞船归属闸读 UserData.ServerId） */
var dataCenter;

/** @type {object|null} reactor 注入的上下文；alive() 反映运行态，pause 后置否让在飞三连自然中断 */
var ctxRef = null;

/**
 * 模块内部配置：{ tripleIntervalMs:number, touchBar:'auto'|'on'|'off', touchBarSlots:number[9],
 *   targets:{ <key>:{ enabled:boolean, marchTypes:{ attack:number } } } }
 * 初值即内置常量（见本文件 buildModuleCfg）；面板只出启用开关与显示档，不覆盖这些值。
 * @type {object}
 */
var cfg = buildModuleCfg();

/** @type {Object<string,object|null>} spec.cls -> 解析到的面板类（首次解析失败为 null，hookSpec 惰性重解析） */
var classOf = {};

/** @type {Map<string,Array<function():void>>} spec.cls -> 该面板当前已挂的还原函数数组（onShow/onDisable）；非空即已 hook */
var hooks = new Map();

/** @type {number} 面板类缺失时的重试周期（毫秒）：世界地图子包可能晚于启用时机加载 */
const CLASS_RETRY_MS = 5000;

/** @type {number} 触屏条在场复查周期（毫秒）：个别面板关闭漏触发 onDisable 时靠它兜底收起 */
const BAR_WATCH_MS = 500;

/** @type {number} 类重试托管定时器句柄（ctx.setInterval；-1=未启动；挂满即自停） */
var retryTimer = -1;

/** @type {{spec:object, comp:object, target:object}|null} 当前在场面板；一次只展示一个，故单引用 */
var activePanel = null;

/** @type {ReturnType<createTouchBar>|null} 触屏快捷条实例（run 建 / pause 毁；DOM 生命周期跟 feat 运行态） */
var touchBar = null;

/** @type {boolean} keydown 监听是否已挂（attachKey/detachKey 维护，保证全局最多一个） */
var keyListening = false;

/** @type {boolean} install 幂等守卫 */
var installed = false;

/**
 * 功能是否仍在运行（在飞流程的 await 回来后的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 切皮宿主面（skin-swap 相位 D 收尾链 / 看门狗 / 自愈的唯一依赖入口）。
 * cfg 取闭包现值（面板热更即时生效，不必重挂），net/ctx 同样现读（install 前为 null 则由对侧短路）。
 * @returns {{net:object|null, ctx:object|null, cfg:function():object, alive:function():boolean}}
 */
function swapHost() {
  return { net: net, ctx: ctxRef, cfg: () => cfg.skinSwap, alive: aliveFn };
}

// ── 键盘监听挂/摘 ──────────────────────────────────────────────────────
/**
 * 挂 keydown 捕获监听（幂等：已挂则直接返回）。
 * 监听目标是 window 而非 document：捕获阶段 window 先于 document，游戏/热键注册表在 document 层
 * stopPropagation 也拦不住它；同一 target 上的 stopPropagation 不妨碍其他监听器（仅 stopImmediate 会）。
 * 监听由 run/pause 挂摘（运行期常驻），不再跟面板 onShow 联动——否则「feat 恢复前就打开的面板」
 * 永远等不到监听，按键全无反应（天梯实测 keydown.listeners=[] 即此形态）。
 */
function attachKey() {
  if (keyListening) return;
  window.addEventListener('keydown', onKeyDown, true);
  keyListening = true;
}

/**
 * 摘 keydown 监听（幂等）
 */
function detachKey() {
  if (!keyListening) return;
  window.removeEventListener('keydown', onKeyDown, true);
  keyListening = false;
}

// ── 面板 onShow / onDisable 包装（拦在面板自己身上）─────────────────────
/**
 * 面板出现：让游戏原 onShow 先跑（填好 tileInfo / _siteData），再把目标登记进 activePanel。
 * 覆盖式：新面板直接替换旧登记（一次只展示一个面板）；监听常驻挂在外层，不在这里动手。
 * @param {object} spec 场景定义
 * @param {object} comp 面板组件实例（this）
 */
function onPanelShow(spec, comp) {
  // info 而非静默：功能暂停时开面板不登记是「之后按键全无反应」的典型前因，低频事件必须留痕
  if (!aliveFn()) {
    log.info('panel shown while paused, skip. key=%s', spec.key);
    return;
  }
  var t = cfg.targets[spec.key];
  if (!t || !t.enabled) return;

  // 默认适配器读 tileInfo.tileX/tileY；遗迹这类坐标不在地块信息上的面板由 spec.read 接管
  var target = spec.read ? spec.read(comp) : readTileTarget(comp[spec.field]);
  if (!target || target.x == null || target.y == null) {
    // info 而非 debug：面板开了却读不到目标 = 快捷键失灵的直接证据（低频事件），必须进默认日志流
    log.info('panel shown without tile coords, skip. key=%s', spec.key);
    return;
  }

  // 监听已由 run 常驻挂载（window 捕获），这里只登记面板；悬空引用由按键时的在场校验兜底
  activePanel = { spec: spec, comp: comp, target: target };
  // info：每次手动开面板一条，是「按键为什么有/没有反应」的第一现场（debug 档默认不进日志流）
  log.info(
    'panel active. key=%s;x=%d;y=%d;siteId=%s',
    spec.key,
    activePanel.target.x,
    activePanel.target.y,
    activePanel.target.siteId != null ? activePanel.target.siteId : '-',
  );
  // 触屏快捷条跟面板显隐：有面板才浮出按钮，关面板即收起
  syncTouchBar();
}

/**
 * 默认目标适配器：从 onShow 已填好的地块信息（tileInfo/_tileInfo）拷出纯标量目标。
 * entityType 一并带上，供同面板多实体分流（见 pickBranch）。
 * @param {object} tile 面板上的地块信息对象
 * @returns {object|null} {x,y,serverId,subMap,entityType}；坐标缺失返回 null
 */
function readTileTarget(tile) {
  if (!tile || tile.tileX == null || tile.tileY == null) return null;
  return {
    x: tile.tileX | 0,
    y: tile.tileY | 0,
    serverId: tile.serverId,
    subMap: tile.subMap,
    // 地块实体类型原值（boss 场景靠它区分普通/BOSS_V2/宝藏守卫/联盟机甲）
    entityType: tile.type,
  };
}

/**
 * 面板消失：若消失的正是当前 activePanel 的面板，清空登记（监听常驻，由 run/pause 管）。
 * @param {object} comp 面板组件实例（this）
 */
function onPanelDisable(comp) {
  if (activePanel && activePanel.comp === comp) {
    activePanel = null;
    syncTouchBar();
  }
}

/**
 * 用一个原型方法包装：实例属性遮蔽原型，仅当最外层还是自己时才还原。
 * @param {object} proto 目标 prototype
 * @param {string} name 方法名 onShow/onDisable
 * @param {function(...):void} after 原方法执行完后回调（收 this 与实参数组）
 * @returns {function} 还原函数
 */
function wrapProto(proto, name, after) {
  var hadOwn = Object.prototype.hasOwnProperty.call(proto, name);
  var orig = hadOwn ? proto[name] : typeof proto[name] === 'function' ? proto[name] : null;
  var wrapper = function () {
    var ret;
    if (orig) ret = orig.apply(this, arguments);
    try {
      after(this, arguments);
    } catch (err) {
      log.warn('%s wrapper threw.', name, err);
    }
    return ret;
  };
  proto[name] = wrapper;
  return function () {
    if (proto[name] === wrapper) {
      if (hadOwn) proto[name] = orig;
      else delete proto[name];
    }
  };
}

/**
 * 挂一个场景的面板钩子（幂等：已 hook 的 cls 跳过）。
 * 面板类首次解析不到不阻断（典型：基地里首次启用时世界地图子包尚未加载）：
 * 保留 classOf=null，由 retryHooks 在运行期周期重试，挂满即停。
 * @param {object} spec 场景定义
 */
function hookSpec(spec) {
  if (hooks.has(spec.cls)) return;
  var Klass = classOf[spec.cls];
  if (!Klass) {
    var mod = game.get(spec.cls);
    Klass = (mod && mod.default) || null;
    classOf[spec.cls] = Klass;
  }
  if (!Klass || !Klass.prototype) {
    log.debug('panel class not loaded yet. cls=%s', spec.cls);
    return;
  }
  var proto = Klass.prototype;
  var restores = [
    wrapProto(proto, 'onShow', function (self) {
      onPanelShow(spec, self);
    }),
    wrapProto(proto, 'onDisable', function (self) {
      onPanelDisable(self);
    }),
  ];
  hooks.set(spec.cls, restores);
}

/**
 * 重试挂载尚未就绪的面板类；全部挂满（hooks 数 == 注册表条数）即停掉定时器。
 */
function retryHooks() {
  if (!aliveFn()) return;
  QUICK_ATTACK_TARGETS.forEach(hookSpec);
  if (hooks.size >= QUICK_ATTACK_TARGETS.length) stopClassRetry();
}

/**
 * 启动类重试轮询（幂等；托管定时器，pause 自动清，句柄复位由 stopClassRetry 负责）。
 */
function startClassRetry() {
  if (retryTimer >= 0 || !ctxRef) return;
  retryTimer = ctxRef.setInterval(retryHooks, CLASS_RETRY_MS);
}

/**
 * 停止类重试轮询并复位句柄（resume 后 run 重新评估是否再启）。
 */
function stopClassRetry() {
  if (retryTimer < 0) return;
  if (ctxRef) ctxRef.clearInterval(retryTimer);
  retryTimer = -1;
}

/**
 * 摘掉全部面板钩子 + 键盘监听 + activePanel（功能停用时）。
 */
function unhookAll() {
  hooks.forEach(function (restores) {
    restores.forEach(function (r) {
      r();
    });
  });
  hooks.clear();
  detachKey();
  activePanel = null;
}

// ── 键盘分派 ───────────────────────────────────────────────────────────
/**
 * 解析按键 → { digit:1..8|null, triple:boolean }。以 event.code 为主（与 Shift 无关，最稳），
 * event.key 数字/符号兜底。ctrl/alt/meta 组合、以及「正在输入框打字」（core/hotkeys isTypingTarget，
 * 已穿透 Shadow DOM 取真实焦点元素）一律忽略，热键让位给打字。
 * @param {KeyboardEvent} e
 * @returns {{digit:number|null, triple:boolean}}
 */
function readHotkey(e) {
  if (isTypingTarget(e)) return { digit: null, triple: false };
  if (e.ctrlKey || e.altKey || e.metaKey) return { digit: null, triple: false };

  var digit = 0;
  var m = typeof e.code === 'string' && /^Digit([1-8])$/.exec(e.code);
  if (m) {
    digit = parseInt(m[1], 10);
  } else {
    var k = e.key;
    if (k >= '1' && k <= '8') digit = k.charCodeAt(0) - 48;
    else {
      var symbols = { '!': 1, '@': 2, '#': 3, $: 4, '%': 5, '^': 6, '&': 7, '*': 8 };
      if (symbols[k]) digit = symbols[k];
    }
  }
  return { digit: digit || null, triple: !!e.shiftKey };
}

/** @type {number} 懒登记扫描冷却（毫秒）：连按无面板时避免每键整树遍历 */
const ADOPT_COOLDOWN_MS = 1000;

/** @type {number} 上次懒登记扫描时刻（0=从未扫过） */
var lastAdoptAt = 0;

/**
 * 按键时懒登记：activePanel 为空时从 cc 场景树找当前在场面板并补登记。
 * 覆盖三类「onShow 没登记上」：① 面板在 feat 暂停期打开（onPanelShow 早退，resume 不补登记）；
 * ② 对象池复用/实例属性遮蔽导致 onShow 包装未触发；③ 先开面板后启用功能。
 * 只认注册表里的类（instanceof）+ 激活节点 + 目标可读，不会误登记别家面板；失败后 1s 内不重复扫。
 * @returns {{spec:object, comp:object, target:object}|null}
 */
function adoptLivePanel() {
  var now = Date.now();
  if (now - lastAdoptAt < ADOPT_COOLDOWN_MS) return null;
  lastAdoptAt = now;
  try {
    if (typeof cc === 'undefined' || !cc || !cc.director) return null;
    var scene = cc.director.getScene();
    if (!scene) return null;
    var cand = [];
    QUICK_ATTACK_TARGETS.forEach(function (spec) {
      var t = cfg.targets[spec.key];
      var Klass = classOf[spec.cls];
      if (Klass && t && t.enabled) cand.push({ spec: spec, Klass: Klass });
    });
    if (!cand.length) return null;
    var stack = [scene];
    while (stack.length) {
      var n = stack.pop();
      if (!n) continue;
      var ch = n.children;
      if (ch) for (var j = 0; j < ch.length; j++) stack.push(ch[j]);
      if (!n.activeInHierarchy) continue;
      var comps = n._components;
      if (!comps) continue;
      for (var i = 0; i < comps.length; i++) {
        var c = comps[i];
        for (var k = 0; k < cand.length; k++) {
          if (!(c instanceof cand[k].Klass)) continue;
          var spec = cand[k].spec;
          var target = spec.read ? spec.read(c) : readTileTarget(c[spec.field]);
          if (!target || target.x == null || target.y == null) continue;
          return { spec: spec, comp: c, target: target };
        }
      }
    }
  } catch (err) {
    log.debug('adopt scan failed: %s', err && err.message);
  }
  return null;
}

/**
 * keydown 分派：校验在场面板 -> 解热键 -> 交给 dispatchFire（与触屏快捷条共用执行体）。
 * @param {KeyboardEvent} e 键盘事件
 */
function onKeyDown(e) {
  // debug：按键静默出口的唯一线索（alive=false → feat 被门控暂停）
  if (!aliveFn()) {
    log.debug('key ignored. alive=false');
    return;
  }
  // 懒登记：面板在 feat 暂停期打开（onPanelShow 早退）、或钩子未触发时，按键现场从场景树补登记。
  // 这是「面板开着但按键全无反应」的最后一道兜底，补到即按正常链路继续本次按键。
  if (!activePanel) {
    var adopted = adoptLivePanel();
    if (!adopted) {
      log.debug('key ignored. alive=true;panel=none');
      return;
    }
    activePanel = adopted;
    log.info(
      'panel adopted at keypress. key=%s;x=%d;y=%d',
      adopted.spec.key,
      adopted.target.x,
      adopted.target.y,
    );
    // 懒登记补到的面板也要浮出快捷条（与 onPanelShow 同口径）
    syncTouchBar();
  }

  if (!hasLivePanel()) return;

  var hk = readHotkey(e);
  if (!hk.digit) return;

  var t = cfg.targets[activePanel.spec.key];
  if (!t || !t.enabled) return;

  e.preventDefault();
  e.stopPropagation();
  dispatchFire(hk.digit, hk.triple);
}

/**
 * 在场面板复查（键盘与触屏按钮共用）：onDisable 漏触发时（切场景/对象池复用未 destroy），
 * 面板实际已不在场则收摊并同步快捷条显隐——面板已死还留着按钮，点下去只会静默无效。
 * @returns {boolean} 面板仍可发车
 */
function hasLivePanel() {
  if (!activePanel) return false;
  var comp = activePanel.comp;
  var node = comp && comp.node;
  if (!comp || comp.isValid === false || (node && node.activeInHierarchy === false)) {
    activePanel = null;
    syncTouchBar();
    return false;
  }
  return true;
}

/**
 * 解出预设号后的执行体（键盘 1-8 / Shift+1-8 与触屏快捷条共用）：
 * 面板态分支 -> 前置闸 -> 组装单次/三连计划 -> 交给 attackFlow。
 * @param {number} digit 预设号 1-8
 * @param {boolean} triple 是否三连
 */
function dispatchFire(digit, triple) {
  var spec = activePanel.spec;
  var target = activePanel.target;
  var comp = activePanel.comp;

  // 面板态分支（可选 spec.branchOf）：一个面板吃两个动作时先定本轮发哪个行军类型（如钢铁战车上阵/进攻），
  // 再连同分支一起交给前置闸与发包链。判据抛错/无动作时直接收摊：发错动作比不发难查得多。
  var branch = null;
  if (spec.branchOf) {
    try {
      branch = spec.branchOf(comp) || null;
    } catch (err) {
      log.warn('branch resolver threw, skip. key=%s', spec.key, err);
      return;
    }
    if (!branch) {
      log.info('panel offers no action, skip. key=%s', spec.key);
      return;
    }
  }

  // 面板态前置闸（可选 spec.gate，收 branch）：游戏自己就会拦的场景（次数用完/黑名单/非本服飞船）不白发 902。
  // 闸内只读面板已有数据，抛错时按放行处理（宁被服务器拒也不因判据异常而静默失灵）。
  if (spec.gate) {
    var why = null;
    try {
      why = spec.gate(comp, branch);
    } catch (err) {
      log.warn('panel gate threw, send anyway. key=%s', spec.key, err);
    }
    if (why) {
      log.info(
        'attack blocked by panel gate. key=%s;branch=%s;reason=%s;x=%d;y=%d',
        spec.key,
        branch || 'attack',
        why,
        target.x,
        target.y,
      );
      return;
    }
  }

  var planList = [{ kind: 'preset', index: digit }];
  // Shift/长按 = 三连；一键一包的场景（spec.noTriple，如钢铁战车同地块重复派必被游戏自拦）让位，不白掉两波队列名额
  if (triple && !spec.noTriple) {
    planList.push({ kind: 'minimal' }, { kind: 'minimal' });
  }

  // 英雄闸（同步预检，零发包）：预设配了英雄但可派名单有缺（外出/死亡/治疗/驻防，任何原因）→ 整波不发。
  // 放在这里而非 attackFlow 内：不进流程就不白切皮、不吃 855 节奏；build 后还有一次同口径复检兜住竞态。
  var heroChk = new Battle().plan().preset(digit).heroStatus();
  if (heroChk && heroChk.missing.length) {
    log.info(
      'hero not ready, skip. key=%s;digit=%d;expected=%d;ready=%d',
      spec.key,
      digit,
      heroChk.expected,
      heroChk.ready,
    );
    ui.toast('预设英雄未全部归队，未发兵');
    return;
  }

  attackFlow(spec, target, planList, branch, comp).catch(function (err) {
    log.warn('attack flow threw!', err);
  });
}

/**
 * 触屏快捷条按钮入口：与键盘 1-8 同口径复查后在飞。
 * 按钮只在面板在场时可见，这里仍复查 alive/在场（DOM 显隐可能滞后一帧），统一走 dispatchFire。
 * @param {number} digit 预设号 1-8
 * @param {boolean} triple 是否三连（长按）
 */
function barFire(digit, triple) {
  if (!aliveFn()) {
    log.debug('bar fire ignored. alive=false;digit=%d', digit);
    return;
  }
  if (!hasLivePanel()) return;
  var t = cfg.targets[activePanel.spec.key];
  if (!t || !t.enabled) return;
  log.info('bar fire. key=%s;digit=%d;triple=%d', activePanel.spec.key, digit, triple ? 1 : 0);
  dispatchFire(digit, triple);
}

/**
 * 触屏快捷条是否该显示（面板配置三态：auto 按 pointer:coarse 判定；matchMedia 缺失按桌面处理）。
 * @returns {boolean}
 */
function touchBarWanted() {
  var mode = cfg.touchBar;
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  try {
    return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  } catch (err) {
    return false;
  }
}

/** 同步快捷条显隐：唯一入口（面板登记/清空、配置变化、懒登记都走这里） */
function syncTouchBar() {
  if (!touchBar) return;
  touchBar.setSlots(cfg.touchBarSlots);
  if (activePanel && aliveFn() && touchBarWanted()) touchBar.show();
  else touchBar.hide();
}

/**
 * 触屏条在场看门狗（托管定时器，pause 自动清）：onDisable 是主路径，但个别面板关闭走
 * 节点隐藏/对象池复用不触发它，按钮会残留屏上——这里周期做一次只读在场复查
 * （无面板/无条时零动作），失效即沿 hasLivePanel 的收摊路径清登记并收起。
 */
function barWatch() {
  if (!touchBar || !activePanel) return;
  hasLivePanel();
}

/**
 * 本波确定没打出去时的收尾：A 相真切过出征皮就把皮按待机档归位。
 * 报文实证 dashcam 20261126T025211：902 被拒时相位 C（只在回包 ok 时跑）不执行，皮整场停在出征皮
 * ——下一波只能拿一行 `pre skip already-on-target` 兼说“其实上一波没打”。
 * 账本里还有在途波次时 restoreIdleSkin 自己会让位给相位 D，不抢切。
 * @param {boolean} full 本波是否满编（只有满编波才会走 A 相）
 * @param {object|null} swap preMarchSwap 产物
 * @returns {Promise<void>}
 */
async function revertSkinOnAbort(full, swap) {
  if (!full || !swap || swap.skipped || swap.reason !== REASON.SWITCH) return;
  var r = await restoreIdleSkin({
    cfg: cfg.skinSwap,
    net: net,
    signal: ctxRef && ctxRef.signal,
  });
  // 真发了包（切成果/被拒）才 info；链不在场、已在目标皮、账本非空（交相位 D）都是循环态 no-op
  var emit = r.reason === REASON.SWITCH || r.reason === REASON.REJECTED ? log.info : log.debug;
  emit(
    'skin revert after abort. reason=%s;landed=%s;code=%d;rt=%dms',
    r.reason,
    r.landed,
    r.code,
    r.rtMs,
  );
}

/**
 * 一串行军流程：串行逐发、同步等待回包，永不 reject。每发前复查闸门（存活/行军槽/902 在途/兵量），
 * 发空兵或被拒即中止后续（不派空兵打世界目标）；**例外**：`march_time_control_info001` 是服务器瞬时限流，
 * 同一载荷退避重发最多 RATE_RETRY_MAX 次（不拉黑、不掉整串三连）；本发回包后 sleep(tripleIntervalMs) 再发下一发。
 * @param {object} spec 场景定义
 * @param {object} target {x,y,entityType}
 * @param {object[]} planList 逐项 {kind:'preset'|'minimal', index?}
 * @param {string} [branch] 面板态分支键（spec.branchOf 给出）；缺省时按地块实体类型分流
 * @param {object} [comp] 面板组件实例（capacity 读取器要现读面板字段）
 */
async function attackFlow(spec, target, planList, branch, comp) {
  var t = (cfg.targets[spec.key] && cfg.targets[spec.key].marchTypes) || {};
  var key = branch || pickBranch(spec, target);
  var base = t[key] | 0;
  if (!base) {
    log.warn('no marchType configured, abort. key=%s;branch=%s', spec.key, key);
    return;
  }
  // 发包动词（spec.verbs[branch]）：attack=902 MARCH_WORLD_POINT，defend=1205 ALLIANCE_Defend（同盟城增援）
  var verb = (spec.verbs && spec.verbs[key]) || 'attack';
  var cmd = verb === 'defend' ? CMD_ALLIANCE_DEFEND : CMD_MARCH_WORLD_POINT;
  var marchType = resolveMarchType(spec, target, key);
  var swapCfg = cfg.skinSwap;
  // 1205 增援强制单波：游戏对同盟城增援有「在途即变撤回」语义，连发第二波必被自己的在途拦
  if (verb === 'defend' && planList.length > 1) {
    log.debug('defend verb is single-wave, trim plan. key=%s;waves=%d', spec.key, planList.length);
    planList = planList.slice(0, 1);
  }
  // 在途闸（spec.uniqueTarget，可函数化）：缺省同地块；uniqueScope='any' 忽略坐标（堡垒口径）
  var unique =
    typeof spec.uniqueTarget === 'function' ? !!spec.uniqueTarget(key) : !!spec.uniqueTarget;
  // 驻留型分支（spec.stay，增援/驻军）：部队到达后驻守目标、不自己返程，
  // 相位 D 必须改挂到达边沿（城市增援 state2 / 塔驻军 state11），否则待机皮要等 15 分钟看门狗兜底。
  var stay = !!(spec.stay && spec.stay(comp, key));

  // 目标容量：开始前读一次，逐波扣减（士兵数截断 / 队伍数扣 1）。
  // 只对声明了 capacity 的 spec 且只在增援分支生效（capacity 内部自己判 branch），攻打不截断。
  var cap = null;
  var remain = Infinity;
  if (spec.capacity) {
    try {
      cap = await spec.capacity(comp, target, key);
    } catch (err) {
      log.warn('capacity reader threw, send without cap. key=%s;branch=%s', spec.key, key, err);
    }
    if (!aliveFn()) return;
    if (cap && cap.blocked) {
      log.info('target not reinforceable, abort. key=%s;branch=%s', spec.key, key);
      return;
    }
    if (cap) {
      remain = Number(cap.max) - Number(cap.now);
      log.info(
        'target capacity. key=%s;branch=%s;now=%d;max=%d;unit=%s;remain=%d',
        spec.key,
        key,
        cap.now,
        cap.max,
        cap.unit,
        remain,
      );
      if (!(remain > 0)) {
        log.info(
          'target capacity full, abort. key=%s;branch=%s;now=%d;max=%d',
          spec.key,
          key,
          cap.now,
          cap.max,
        );
        return;
      }
    }
  }

  for (var i = 0; i < planList.length; i++) {
    if (!aliveFn()) return;

    if (!march.canMarch()) {
      log.info('no free march slot, abort. key=%s;step=%d', spec.key, i + 1);
      return;
    }
    if (net.isSending(cmd)) {
      log.info('march in flight, abort. key=%s;step=%d;cmd=%d', spec.key, i + 1, cmd);
      return;
    }
    // 同地块唯一闸（spec.uniqueTarget）：面板自己的第一道闸就是「该点已有本人行军」→ xl_fight_error_03 且不发。
    // 放在切皮之前查，免得白切一趟城皮；gate 是同步的，这条要 await march 快照，故落在流程里。
    if (unique && (await busyMarchAt(target, spec.uniqueTypes, spec.uniqueScope))) {
      log.info(
        'own march already on this tile, abort. key=%s;step=%d;x=%d;y=%d',
        spec.key,
        i + 1,
        target.x,
        target.y,
      );
      return;
    }

    var step = planList[i];
    // 三连只有波1 是满编预设（有效战力）：切皮只跟满编波走，陪次数的 minimal 波照发不切、不入账。
    // 增援（defend/1205）与攻打同属满编出征：A 相预切让重算器吃到出征皮上限（多带兵，随后仍按容量截断），
    // C 相回切让到达时刻按主战皮结算 buff——增援驻防同样适用，故不再按动词排除。
    var full = step.kind === 'preset';

    // ── 相位 A 预切（仅满编波）：切出征皮 → 等兵数重算膨胀；未落地一律照常出征。
    // 未启用/未选皮/两皮相同/未拥有时 preMarchSwap 自己短路（零发包），这里只留一行 debug 原因。
    var swap = null;
    if (full) {
      swap = await preMarchSwap({
        cfg: swapCfg,
        net: net,
        signal: ctxRef && ctxRef.signal,
        presetIndex: step.index,
      });
      if (!aliveFn()) return;
      if (swap.skipped) {
        log.debug('skin swap pre skip. key=%s;step=%d;reason=%s', spec.key, i + 1, swap.reason);
      } else {
        log.info(
          'skin swap pre. key=%s;step=%d;reason=%s;landed=%s;code=%d;rt=%dms;base=%s;load=%s',
          spec.key,
          i + 1,
          swap.reason,
          swap.landed,
          swap.code,
          swap.rtMs,
          swap.base,
          swap.load,
        );
      }
    }

    // 行军节奏闸：902 必须距「我们最后一发真上线的 855」凑满 SKIN_MARCH_GAP_MS（实测分隔带 (1.863s, 2.012s]，定档 2000）。
    // 不区分是哪一相位发的：待机归位(D) / 在途回切(C) / 放弃回切(revert) 占同一条全局时钟——
    // 「待机=出征皮」时 A 相 no-op，玩家一见部队返程就按键，撞的正是 D 相刚发的那发，只看本波 A 相兜不住。
    // 从未发过 855（未启用/未选皮）= Infinity → 零等待，与无切皮功能时逐字节一致。
    if (!(await waitMarchRhythm(spec.key, i + 1))) return;

    var plan = new Battle().plan();
    if (step.kind === 'preset')
      plan.preset(step.index).adjust().autoFill({ allowThor: !!cfg.refillThor });
    else plan.minimal();
    var marchData = plan.build();

    // 补位摘要（明细 BATTLE tag 在 core/battle.js，这里补一行 QUICK_ATTACK 供跨 tag 关联排查）
    var af = marchData.autoFillInfo;
    if (af && af.filled.length) {
      log.info(
        'auto fill. key=%s;step=%d;branch=%d;filled=%s;skipped=%s',
        spec.key,
        i + 1,
        af.branch,
        af.filled
          .map(function (f) {
            return f.pos + ':' + f.armyId + (f.cross ? '*' : '');
          })
          .join(','),
        af.skipped.length ? af.skipped.join(',') : '-',
      );
    }

    // 英雄闸复检（build 后再读一次可派名单，兜住预检→切皮→build 之间的竞态）：口径同 heroStatus，
    // 不做 heroList 长度比较——那是「可派遣+数量上限」双重截断，会把上阵名额缩减误报成英雄外出。
    // 攻击（902）与增援（1205）共用本流程，统一拦；命中时可能已白切一次皮，由 revertSkinOnAbort 归位。
    var heroChk = plan.heroStatus();
    if (heroChk && heroChk.missing.length) {
      log.info(
        'hero not ready after recalc, abort. key=%s;step=%d;expected=%d;ready=%d',
        spec.key,
        i + 1,
        heroChk.expected,
        heroChk.ready,
      );
      await revertSkinOnAbort(full, swap);
      ui.toast('预设英雄未全部归队，未发兵');
      return;
    }

    if (!marchData.armyListNew.length) {
      log.warn('no army to dispatch, abort. key=%s;step=%d;kind=%s', spec.key, i + 1, step.kind);
      await revertSkinOnAbort(full, swap);
      return;
    }
    // 容量闸：士兵数单位按剩余容量逐格截断本波（与游戏 QuickArmyEnterBtn 同口径），
    // 队伍数单位只看条数（一发一队）；截到空 = 目标已无驻军空间，本串中止。
    if (cap) {
      if (cap.unit === 'march') {
        if (remain < 1) {
          log.info('target march cap reached, abort. key=%s;step=%d', spec.key, i + 1);
          await revertSkinOnAbort(full, swap);
          return;
        }
        remain -= 1;
      } else {
        var waveLoad = sumTroops(marchData);
        if (remain < waveLoad) {
          var cut = truncateTroops(marchData, remain);
          log.info(
            'trim to target capacity. key=%s;step=%d;wave=%d;remain=%d;trimmed=%d',
            spec.key,
            i + 1,
            waveLoad,
            remain,
            cut,
          );
          if (cut <= 0) {
            log.info('no troop room on target, abort. key=%s;step=%d', spec.key, i + 1);
            await revertSkinOnAbort(full, swap);
            return;
          }
          remain = 0;
        } else {
          remain -= waveLoad;
        }
      }
    }
    var sentLoad = loadOf(marchData);

    // since855：902 上线时距上一发 855 的真实毫秒数（-1 = 本场未切过皮），节奏常量定档用的读数
    var sentGap855 = gapSinceSkinSend();
    var ret = await (verb === 'defend' ? march.defend : march.attack)({
      marchType: marchType,
      target: target,
      data: marchData,
    });
    if (!aliveFn()) return;

    // 限流（操作过快）不是“这波不能打”，只是“这一刻不给打”：同一载荷退避重发，最多 RATE_RETRY_MAX 次。
    // 不拉黑目标、不中止整串三连（目标仍然有效）；非限流拒 / 退避耗尽才落到下面的终拒分支。
    for (var attempt = 0; !ret.ok && attempt < RATE_RETRY_MAX; attempt++) {
      if (rejectErrKey(ret.data) !== ERR_RATE_LIMIT) break;
      log.info(
        'march rate limited, retry same wave. cmd=%d;key=%s;step=%d;attempt=%d;wait=%dms;since855=%d;data=%s',
        cmd,
        spec.key,
        i + 1,
        attempt + 1,
        RATE_RETRY_MS,
        sentGap855,
        ret.data,
      );
      await sleep(RATE_RETRY_MS, ctxRef && ctxRef.signal);
      if (!aliveFn()) return;
      if (!march.canMarch()) {
        log.info('no free march slot before retry, abort. key=%s;step=%d', spec.key, i + 1);
        await revertSkinOnAbort(full, swap);
        return;
      }
      // 退避窗内又发过 855（相位 D 归位/C 相回切落在睡眠里）→ 时钟已被重置，重发前重新凑满间隔，否则这一发照样限流
      if (!(await waitMarchRhythm(spec.key, i + 1))) return;
      sentGap855 = gapSinceSkinSend();
      ret = await (verb === 'defend' ? march.defend : march.attack)({
        marchType: marchType,
        target: target,
        data: marchData,
      });
      if (!aliveFn()) return;
    }

    if (ret.ok) {
      log.info(
        'march ok. cmd=%d;key=%s;step=%d/%d;marchType=%d(base=%d);x=%d;y=%d;load=%d;preSwapBase=%s;since855=%d',
        cmd,
        spec.key,
        i + 1,
        planList.length,
        marchType,
        base,
        target.x,
        target.y,
        sentLoad,
        swap && swap.base != null ? swap.base : '-',
        sentGap855,
      );
      // ── 相位 C 在途回切：行军一回包就穿回主战皮（不等到达），并把本波登记进在途账本等相位 D ──
      if (full) {
        var dret = parseData(ret.data);
        var c = await afterMarchSwap({
          cfg: swapCfg,
          net: net,
          signal: ctxRef && ctxRef.signal,
          marchId: (dret && dret.marchInfo && dret.marchInfo.marchId) || null,
          stay: stay,
        });
        var line = 'skin swap post. key=%s;step=%d;reason=%s;landed=%s;code=%d;rt=%dms;tracked=%s';
        // 真发了包（切成果 / 被服务器拒）才 info；链不在场与零发包 no-op 走 debug（循环态降噪）
        var emit =
          c.reason === REASON.SWITCH || c.reason === REASON.REJECTED ? log.info : log.debug;
        emit(line, spec.key, i + 1, c.reason, c.landed, c.code, c.rtMs, c.tracked);
        if (!aliveFn()) return;
      }
    } else {
      log.info(
        'march rejected, abort combo. cmd=%d;key=%s;step=%d;code=%d;marchType=%d;base=%d;flags=%s;since855=%d;data=%s',
        cmd,
        spec.key,
        i + 1,
        ret.code,
        marchType,
        base,
        JSON.stringify(marchApi.flags()),
        sentGap855,
        ret.data,
      );
      await revertSkinOnAbort(full, swap);
      return;
    }

    if (i < planList.length - 1) {
      await sleep(cfg.tripleIntervalMs, ctxRef && ctxRef.signal);
    }
  }
}

/**
 * 同面板多实体分流：一个面板类吃多种地块实体时，按地块实体类型挑注册表里的行军类型分支名。
 * 判定序与游戏 WorldBossDetailPanel._onClickAttackBtn 一致：BOSS_V2 → attackV2、宝藏守卫 → treasure、
 * 联盟机甲 → alliance、其余（普通世界 BOSS）→ attack。四型互斥，先后序不影响结果。
 * 未声明该分支的 spec 不参与分流（恒 attack，行为与改前一致）。
 * @param {object} spec 场景定义
 * @param {object} target {x,y,entityType}
 * @returns {string} marchTypes / marchMembers 里的分支键名
 */
function pickBranch(spec, target) {
  var t = (cfg.targets[spec.key] && cfg.targets[spec.key].marchTypes) || {};
  if (t.attackV2 && marchApi.isBossV2(target.entityType)) return 'attackV2';
  if (t.treasure && marchApi.isTreasureBoss(target.entityType)) return 'treasure';
  if (t.alliance && marchApi.isAllianceBoss(target.entityType)) return 'alliance';
  return 'attack';
}

/**
 * 本次出征的 marchType：先定分支（面板态 branchOf 优先，否则按地块实体类型分流），再做跨服战场漂移换算。
 * target 一并交给 resolve：遗迹的 17→103 要看 siteId（其余场景 resolve 不读它）。
 * @param {object} spec 场景定义
 * @param {object} target {x,y,entityType,siteId?}
 * @param {string} [branch] 已定分支键（attackFlow 传入）
 * @returns {number}
 */
function resolveMarchType(spec, target, branch) {
  var t = (cfg.targets[spec.key] && cfg.targets[spec.key].marchTypes) || {};
  var bkey = branch || pickBranch(spec, target);
  // 声明了枚举成员名的分支（世界 BOSS 四型/遗迹/塔/固定建筑）：以游戏 MarchType 运行时值为权威源，
  // marchTypes 数值仅漂移兜底。成员名可以是函数值（AVA 固定建筑按服旗选 TM/大师/传奇/新 CAB 四代号）。
  var mv = spec.marchMembers && spec.marchMembers[bkey];
  var member = typeof mv === 'function' ? mv() : mv;
  var base = member ? marchApi.typeOf(member, t[bkey] | 0) : t[bkey] | 0;
  var resolved = marchApi.resolve(base, MARCH_FALLBACK, target);
  if (resolved !== base)
    log.warn(
      'marchType drift. key=%s;base=%d->%d;flags=%s',
      spec.key,
      base,
      resolved,
      JSON.stringify(marchApi.flags()),
    );
  return resolved;
}

/**
 * 注入模块配置：`tripleIntervalMs`/`targets` 是内置常量（面板不出这两项，随 toModuleCfg 原样推入），
 * `skinSwap`/`refillThor` 是面板可调区段 —— 热更后下一波攻击即生效（相位 D 的宿主面与补位决策都现读 cfg）。
 * enabled=false 时顺带摘净钩子（reactor 稍后会 pause；此处保证停用不留常驻包装）。
 * @param {object} partial { enabled, tripleIntervalMs, targets:{ <key>:{enabled,marchTypes} }, skinSwap, refillThor }
 * @returns {object} 当前 cfg
 */
function configure(partial) {
  if (!partial) return cfg;
  if (typeof partial.tripleIntervalMs === 'number' && partial.tripleIntervalMs >= 0) {
    cfg.tripleIntervalMs = partial.tripleIntervalMs;
  }
  var targets = partial.targets;
  if (targets) {
    QUICK_ATTACK_TARGETS.forEach(function (spec) {
      var t = targets[spec.key];
      if (!t) return;
      var cur =
        cfg.targets[spec.key] ||
        (cfg.targets[spec.key] = { enabled: true, marchTypes: Object.assign({}, spec.marchTypes) });
      if (typeof t.enabled === 'boolean') cur.enabled = t.enabled;
      if (t.marchTypes && typeof t.marchTypes.attack === 'number' && t.marchTypes.attack > 0) {
        cur.marchTypes.attack = t.marchTypes.attack;
      }
    });
  }
  // 城皮切换：只认归一后的区段（normalizeSkinSwapCfg 幂等，面板键形态与已归一形态都吃得下）
  if (partial.skinSwap) cfg.skinSwap = normalizeSkinSwapCfg(partial.skinSwap);
  // 缺格补兵：只调「是否允许占用雷神兵」，热更立即生效（下一波 build 即按新值）
  if (typeof partial.refillThor === 'boolean') cfg.refillThor = partial.refillThor;
  // 触屏快捷条三态：配置热更即时生效（auto/on/off 切换后无需重开面板）
  if (partial.touchBar != null) {
    cfg.touchBar = normalizeTouchBarMode(partial.touchBar);
    syncTouchBar();
  }
  // 按钮布局：拖拽排布后即时重渲染快捷条（syncTouchBar 统一把 slots 推给实例）
  if (partial.touchBarSlots != null) {
    cfg.touchBarSlots = normalizeTouchBarSlots(partial.touchBarSlots);
    syncTouchBar();
  }
  if (partial.enabled === false) unhookAll();
  return cfg;
}

/**
 * 安装：取网络 + 数据中心，解析各场景面板类（缺类仅记日志，不阻断其它场景）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;

  var missing = [];

  net = ctx.net;
  if (!net.install()) {
    missing.push('pocketcc.net');
    net = null;
  }

  dataCenter = game.get('DataCenter');
  dataCenter = (dataCenter && dataCenter.DATA) || (missing.push('DataCenter'), null);

  QUICK_ATTACK_TARGETS.forEach(function (spec) {
    var mod = game.get(spec.cls);
    classOf[spec.cls] = (mod && mod.default) || null;
    // 类未加载属可预期时序（基地内首次启用时世界地图子包未就绪），不记 warn；
    // run 里未挂满会启动 retryHooks 周期重试，挂满后 hooks.size 体现真实可hook 数。
    if (!classOf[spec.cls]) log.debug('panel class not loaded yet. cls=%s', spec.cls);
  });

  if (missing.length) {
    net = null;
    dataCenter = null;
    log.warn('install failed. missing=%s', missing.join(';'));
    return false;
  }

  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 运行：复位面板登记态、挂常驻按键监听（window 捕获），再按注册表挂面板钩子。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  activePanel = null;
  // 触屏快捷条：DOM 生命周期跟 run/pause（pause 销毁、resume 重建），点击回 barFire 走同一条发包链
  touchBar = createTouchBar({ onFire: barFire, slots: cfg.touchBarSlots });
  // 面板关闭的漏触发兜底：条最迟半个周期内跟着面板收起（托管定时器，pause 自动清）
  ctx.setInterval(barWatch, BAR_WATCH_MS);
  // 按键监听运行期常驻：与面板开关解耦，覆盖「feat 恢复前已打开面板」的时序缺口
  attachKey();
  QUICK_ATTACK_TARGETS.forEach(hookSpec);
  // 未挂满（面板类晚加载 / 首启在基地）：启动周期重试，进世界地图子包就绪后自动补齐，挂满即停。
  if (hooks.size < QUICK_ATTACK_TARGETS.length) startClassRetry();
  // 相位 D（部队一开始返程就归位待机皮）的订阅是 feat 自持的 march.onStateChange，不在 reactor 触发器清单里：
  //   run 挂（arm 内部先摘再挂，resume 重跑不会重复注册）、pause 摘。
  armSkinSwap(swapHost());
  log.info(
    'started, hooks=%d;skinSwap=%s;touchBar=%s;battlefield=%s',
    hooks.size,
    cfg.skinSwap && cfg.skinSwap.enabled ? 'on' : 'off',
    cfg.touchBar,
    JSON.stringify(marchApi.flags()),
  );
  // 自愈一次（不 await：它带一次 855 往返，不能拖住快捷键挂载）；抛错只 warn，切皮失败绝不影响打靶
  selfHealSkinSwap(swapHost()).catch(function (err) {
    log.warn('855 self-heal threw.', err);
  });
}

/**
 * 停用：摘掉切皮链（march.onStateChange 订阅 + 在途账本 + 看门狗句柄引用）与按键监听。
 * 切皮订阅不摘就会在功能停用后仍按陈旧配置切皮肤（reactor 的触发器摘除管不到这条自持订阅）。
 */
function pause() {
  disarmSkinSwap();
  stopClassRetry();
  // 触屏快捷条随暂停销毁（resume 由 run 重建）：按钮留在屏上会把「暂停了怎么还能点」变成误发
  if (touchBar) {
    touchBar.destroy();
    touchBar = null;
  }
  // 门控暂停：按键监听一并摘（resume 由 run 重挂）；暂停期按键本就该无反应，不留常驻监听空转
  detachKey();
}

// ── 面板 descriptor（「城皮切换」区段）───────────────────────────────────
/**
 * 「出征皮肤 / 主战皮肤」下拉数据源：哨兵项（未选择 = 整条切皮链短路）+ gameData.castleFaces() 逐项。
 * 同步求值、**不发包**（它是 buildPanelHTML 求值链上的一环，口径同 potion-craft 的 formulaOptions）；
 * 清单为空（本场还没同步过 854/10905、或符号漂移）只给一条提示项，不出空下拉。
 * @returns {Array<{value:number, label:string}>}
 */
function skinOptions() {
  var faces = gameData.castleFaces() || [];
  if (!faces.length) return [{ value: SKIN_UNSET, label: '无有效城皮（不自动切皮）' }];
  return [{ value: SKIN_UNSET, label: '未选择（不自动切皮）' }].concat(
    faces.map(function (f) {
      return { value: f.skinId, label: f.name };
    }),
  );
}

/** @type {Array<{value:number, label:string}>} 「待机皮肤」两档（值即 skin-swap 的 IDLE_MODE，面板与决策层同源） */
const IDLE_MODE_OPTIONS = [
  { value: IDLE_MODE.BATTLE, label: '主战皮肤（防御加成最强）' },
  { value: IDLE_MODE.MARCH, label: '出征皮肤（下次出征不用等）' },
];

/**
 * 触屏快捷条字段：显隐三态（auto/on/off）+ 按钮布局（3×3 槽位拖拽）。
 * 放在卡片最前：玩家一眼能把「手机上为何多了一排按钮」关掉。
 * @type {Array<object>}
 */
const TOUCH_BAR_FIELDS = [
  {
    key: 'touchBar',
    type: 'select',
    label: '显示方式',
    section: '触屏快捷条',
    options: [
      { value: 'auto', label: '自动（触屏设备显示）' },
      { value: 'on', label: '始终显示' },
      { value: 'off', label: '关闭（只用键盘）' },
    ],
    hint: '目标面板打开时浮出快捷按钮条：单击发一波，长按三连；拖动顶部把手可挪位置，位置按账号记住。',
  },
  {
    key: 'touchBarSlots',
    type: 'slotgrid',
    label: '按钮布局',
    section: '触屏快捷条',
    rows: 3,
    cols: 3,
    pool: [1, 2, 3, 4, 5, 6, 7, 8],
    hint: '左侧金色格是已显示按钮，右侧是未显示的：拖进即显示，拖回右侧即隐藏；全空行、列自动收起。',
  },
];

/**
 * 面板字段：开关 + 两张皮 + 待机档 + 两行说明。
 * 说明文字用 type:'note'（renderCheckbox 不消费 hint，挂在开关上会静默不渲染）。
 * 三张皮的选择**不做 showIf 收起**：玩家要在翻开关之前就能先把皮挑好（选项表同步读本地数据，不发包）。
 * @type {Array<object>}
 */
const SKIN_SWAP_FIELDS = [
  { key: 'skinSwapEnabled', type: 'checkbox', label: '出征自动切城皮', section: '城皮切换' },
  {
    key: '_skinSwapNote',
    type: 'note',
    section: '城皮切换',
    text:
      '每次出征前自动换上「出征皮肤」多带兵，部队一出发就马上换回「主战皮肤」，加成按主战皮肤算。' +
      '两张都挑好才会换：任一张留「未选择」、或两张挑成同一个，就一张也不换。' +
      '当前穿的是默认城皮（1 格小城）时也不换：保留藏城用的小城，不会自动换成大城皮。',
  },
  {
    key: 'swapSkinMarch',
    type: 'select',
    label: '出征皮肤',
    section: '城皮切换',
    options: skinOptions,
  },
  {
    key: 'swapSkinBattle',
    type: 'select',
    label: '主战皮肤',
    section: '城皮切换',
    options: skinOptions,
  },
  {
    key: 'swapIdleMode',
    type: 'select',
    label: '待机皮肤',
    section: '城皮切换',
    options: IDLE_MODE_OPTIONS,
  },
  {
    key: '_skinIdleNote',
    type: 'note',
    section: '城皮切换',
    text:
      '部队开始返程时把城换回「待机皮肤」：选「主战皮肤」防御最强，但下次出征要多等约 2 秒；' +
      '选「出征皮肤」点了就走，防御弱一档。皮肤过期后自动不再换。',
  },
];

/**
 * 面板字段：「缺格补兵」区段（补兵随功能常开，只留雷神勾选 + 一行说明）。
 * 说明文字用 type:'note'（renderCheckbox 不消费 hint，挂在开关上会静默不渲染）。
 * @type {Array<object>}
 */
const REFILL_FIELDS = [
  { key: 'refillThor', type: 'checkbox', label: '补兵使用雷神兵', section: '缺格补兵' },
  {
    key: '_refillNote',
    type: 'note',
    section: '缺格补兵',
    text: '队伍有空位时自动补兵：优先同军种最高级闲置部队，没兵再用其它军种；勾选后雷神兵优先参与。',
  },
];

/**
 * 向 reactor 注册本功能说明书：places:['base','world'] + kinds:['homeland','wushuang','kvk','csb','adp_war']（B 档，基地与大世界都放行），
 * 不声明 offInCombat（战斗设置本就是战斗时的手动辅助）。
 */
reactor.register({
  id: 'quickAttack',
  label: '快捷攻击',
  storageKey: 'pocketcc.feat.quickAttack',
  symbols: [
    'dataCenter',
    'marchType',
    'worldUtils',
    'presetMarch',
    'heroController',
    'mechaController',
    'formationAdv',
    'marchStorage',
  ],
  // B 档（可行性报告 §7.2）：本服/无双峡谷/天梯战场图（KVK 三形态与 CSB 跨服天梯）/盟决（adp_war，换服重连敌对战区）都要能快捷攻击；
  // 秘境由 world 门 kind===pab 隔离、征服者球体（place=sphere）不在本表放行范围。
  // base 放行：基地内卡片不置灰，基地里打开目标面板时同样可用（世界地图面板类晚加载由 retryHooks 惰性补齐）。
  kinds: ['homeland', 'wushuang', 'kvk', 'csb', 'adp_war'],
  places: ['base', 'world'],
  // 战斗设置类：不声明 offInCombat，战斗模式下依然生效（快捷战斗本就是战斗时的手动辅）
  defaults: {
    enabled: false,
    // 触屏快捷条默认 auto：只在粗指针（触屏）设备显示，桌面端行为与改前逐字节一致
    touchBar: 'auto',
    // 按钮布局：默认只放常用的 1-3（3×3 九宫格行优先，0=空位；玩家可在面板里拖拽增删）
    touchBarSlots: [1, 2, 3, 0, 0, 0, 0, 0, 0],
    // 城皮切换：默认关 + 两皮未选（哨兵）+ 待机回主战皮——未动面板时行为与改前逐字节一致
    skinSwapEnabled: false,
    swapSkinMarch: SKIN_UNSET,
    swapSkinBattle: SKIN_UNSET,
    swapIdleMode: IDLE_MODE.BATTLE,
    // 缺格补兵：补兵常开，雷神兵默认不参与（勾选后才按等级参与排序）
    refillThor: false,
  },
  fields: TOUCH_BAR_FIELDS.concat(SKIN_SWAP_FIELDS, REFILL_FIELDS),
  toModuleCfg: buildModuleCfg,
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});
