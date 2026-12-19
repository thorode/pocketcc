/**
 * feats/battle/war-dock/constants.js —— 战备坞协议号常量（服务器 ↔ 客户端契约；feat id = warDock，配置存储键沿用历史 mechaDock）。
 *
 * 证据来源：
 *   - 游戏源码 subpack2/RealMechaController（5501/5531 发送与 20032/20033/20059 落地）、
 *     Script/MechaController（MechaState/MechaResType 枚举）、subpack2/MechaMainPanel.repairBtnClick
 *     （1753/7585/815 三种维修手段的报文组装）、Script/ItemUtils.useItem（815）、
 *     Script/RequestId、Script/NRequestId、Script/NRequestIdV2（枚举数值）。
 *   - dashcam 录制实证（账号 14179309129759，母舰机体维修链路）：
 *     20032 push 载荷 {data:{cureCd,level,marching,skinId,mechaId,exp,armyType},isDelete:false}、
 *     5501 全量 mechas[]、5531 req {skillId,targetMechaId} → resp {skill:{skillId,useCount}}、
 *     20059 push {skills:[{skillId,useCount}]}。
 *
 * 纪律：只收 cmd 号与报文键；面板文案/调参留在实现文件。
 */

/** @type {number} MECHA_GET_ALL（NRequestId，V1 JSON）：拉取全部机甲，req {}（默认 body），resp 含 mechas[] 全量 */
export const CMD_MECHA_GET_ALL = 5501;

/** @type {number} PUSH_ONE_MECHA_CHANGE（推送）：单台机甲变更 {data:{mechaId,cureCd,marching,level,skinId,armyType,exp},isDelete} */
export const PUSH_MECHA_ONE_CHANGE = 20032;

/** @type {number} PUSH_ONE_MECHA_PART_CHANGE（推送）：单台机甲部件变更（载荷不解析，收到即全量刷新） */
export const PUSH_MECHA_PART_CHANGE = 20033;

/** @type {number} MECHA_SPECIAL_SKILL_INFOS（推送）：特殊技能次数 {skills:[{skillId,useCount}]} */
export const PUSH_MECHA_SKILL_INFOS = 20059;

/**
 * @type {number} MECHA_USE_SPECIAL_SKILL（NRequestIdV2，PBV2）：修理技能。
 * req {skillId,targetMechaId}；resp {skill:{skillId,useCount}}（RealMechaController 收到后回写 specialSkillInfo）。
 * 发送走原生 useMechaRepairSkill（保证游戏实例态同步），扩展只在应答侧做刷新兜底。
 */
export const CMD_MECHA_USE_SPECIAL_SKILL = 5531;

/**
 * @type {number} USE_CITY_SKILL（RequestId，V1 JSON）：城防维修。
 * req {skinId,mechaId}（skinId=DataConfig 6000086）；成功回调把 resp.d 交 UserData.updateCitySkillData。
 */
export const CMD_USE_CITY_SKILL = 1753;

/**
 * @type {number} CROSS_TREASURE_GRAIL_CURE_MECHA（NRequestId，PBV1）：圣杯（夺宝奇兵神器）维修。
 * req {header:{},crossTreasureGrailCureMecha:{mechaSpecId}}；成功判 pbAck.header.s===0。
 */
export const CMD_CROSS_TREASURE_GRAIL_CURE_MECHA = 7585;

/**
 * @type {number} ITEM_USE（RequestId，V1 JSON）：维修道具。
 * req {itemid,amount:1,param:String(mechaId)}（ItemUtils.useItem 同款组装）。
 */
export const CMD_ITEM_USE = 815;

/**
 * @type {number} GET_ALL_MY_MARCH_INFO（RequestId，V1 JSON）：全量本人行军。
 * req {}；resp {marches:[{marchInfo,armyInfoList:[{armyId,armyNum,...}]}]}（与 core/march.js 同源解码）。
 * 出征血量口径：armyInfoList 中 ARMY 表 mecha_id 非空的条目即机甲部队，armyNum = 机甲数量 = 血量。
 * 证据：dashcam 录制 856 resp 含 504401（机甲部队 armyId）×33。
 */
export const CMD_GET_ALL_MY_MARCH_INFO = 856;

/**
 * @type {number} USER_MARCH_INFO（推送）：本人行军状态变更，全状态都推（出发/到达/返程/到家）。
 * 载荷同 856 单条 {marchInfo,armyInfoList}；被攻击后 armyNum 下降即由此进入血量账本。
 */
export const PUSH_USER_MARCH_INFO = 10019;

/**
 * @type {number} GET_WAREHOUSE_INFO（RequestId，V1 JSON）：单座驻兵仓容量。
 * req {buildId:仓库建筑实例id}；resp {latticeNum, addLatticeNum, ...}（latticeNum=总格数，占用按
 * UserData.Armys 里 WarehouseId 计数）。证据：BagBatchPutArmy.batchPutDownArmys 放置前逐仓查询。
 */
export const CMD_GET_WAREHOUSE_INFO = 137;

/**
 * @type {number} BAG_ARMY_BATCH_PUT（RequestId，V1 JSON）：兵卡批量放置。
 * req {armyId, num, posList}：num=本次放置总数，posList=地图落点（只含锚点）；
 * 仓库优先分支下 num 不超过驻兵仓空位时 posList 为空、全部入库。
 * resp {armies:[...]}（实际落库实例；缺失或空=未落成）。
 * 证据：BagBatchPutArmy.batchPutDownArmys/dealHaveWareHousePut + dashcam 20261212（232/137/10203/10205）。
 */
export const CMD_BAG_ARMY_BATCH_PUT = 232;

/**
 * @type {number} BUILD_ORDER（RequestId，V1 JSON）：单个训练下单。
 * req {id:营地实例id, x, y}（x/y 由 HomeMap.GetFreePosForArmy 选空位）；
 * resp {building:{curProductNum,productIds,proTime,proLastTime}}，curProductNum=0 即免费额度即时完成。
 */
export const CMD_BUILD_ORDER = 101;

/**
 * @type {number} TRAIN_ARMY_SPEED_UP_BY_BUILDS（RequestId，V1 JSON）：按营地整批加速队列。
 * 道具 {buildingIds,items:[{itemId,itemCount}]}；金币 {buildingIds,isUseGold:1}。
 */
export const CMD_TRAIN_SPEED_BY_BUILDS = 163;

/**
 * @type {number} ARMY_BATCH_MERGE（RequestId，V1 JSON）：同规格两两合兵。
 * req 只有 {armyIds:[部队实例id]}（单批 ≤50）；resp {res:'suc',armyId,targetIds,src_size}。
 */
export const CMD_ARMY_BATCH_MERGE = 205;

/**
 * @type {number} ARMY_WAREHOUSE_MERGE（RequestId，V1 JSON）：仓库内同规格逐对合兵。
 * req {buildId:仓库实例id, delId:被消耗实例id, targetId:升阶保留实例id}；
 * 证据：WareHouseNPanelCell 仓库格拖拽 → SUBPACK_WARE_HOUSE{name:'ARMY_WAREHOUSE_MERGE',args:[WarehouseId,Id,targetId]}。
 */
export const CMD_ARMY_WAREHOUSE_MERGE = 218;

/**
 * @type {number} AUTO_DOWN_ALL_ARMY（NRequestIdV2，PBV2）：一键治疗重伤（降级合成）。
 * req 只有 {armyType}（101/201/301，0=全部），服务端把该军种全部 State=1 重伤各降 1 级；
 * 无 ids/数量参数，客户端闸见 HospitalComponentNew.updateOneClickDownActive（等级/区服白名单/功能开关）。
 * 必须走 sendPBV2：V1 send 会被服务器当坏包断链（dashcam 20261213 实证：无应答 + 客户端连登）。
 */
export const CMD_AUTO_DOWN_ALL_ARMY = 244;

/**
 * @type {number} ARMY_CANCEL_PRODUCE（RequestId，V1 JSON）：撤销营地队列中的单个生产实例。
 * req {buildingid, armyid}（armyid 为队列部队实例 id，即 101 回执 building.productIds 的元素）。
 * 证据：ArmyItem.OnSureCancelBuildClick → NET.send(T.RequestId.ARMY_CANCEL_PRODUCE,{buildingid,armyid})。
 */
export const CMD_ARMY_CANCEL_PRODUCE = 207;

/**
 * @type {number} GET_CITY_SKILL_DATA（RequestId，V1 JSON）：城皮技能冷却/次数全量。
 * req {}；resp {skinSkills:[{skinId,endTime,dailyCnt}]}（endTime=冷却结束秒，dailyCnt=当日已用次数）。
 * 证据：PlayerSkillPanel/CitySkillData 读链与 feats/player/city-skill（1752 拉取、1753 使用）同源。
 */
export const CMD_GET_CITY_SKILL_DATA = 1752;

/**
 * @type {number} USE_CITY_SKILL（RequestId，V1 JSON）：自身城市主动技能。
 * req 只有 {skinId}（PlayerSkillCastleItem 默认分支）；resp {skinId,endTime,dailyCnt}（无 reward）。
 * 注意：同号也用于送礼 {skinId,targetUid}（skill_type 7）与城防维修 {skinId,mechaId}，本 feat 只发自身形态。
 */
export const CMD_USE_CITY_SKILL_SELF = 1753;

/**
 * @type {number} GET_MYWORLDCITY_SHIELD（RequestId，V1 JSON）：拉取本人护盾结束时刻。
 * req {}；resp {shieldTime:epoch秒}（缺省/0=无盾）。证据：BagPanel HuDun 分支 916 → t.d.shieldTime。
 */
export const CMD_GET_MYWORLDCITY_SHIELD = 916;

/**
 * @type {number} PeaceShieldHandler（RequestId，V1 JSON）：开启护盾道具。
 * req {itemId,amount:1,isPurchase:0}（自动防御真机实证）；时长取 ITEM.para2 秒，服务端最终裁决。
 */
export const CMD_OPEN_SHIELD_ITEM = 910;

/**
 * @type {number} CD_SKILL_INFO（NRequestId，PBV1）：秘密武器特技次数/冷却全量。
 * req {header:{}}；pbAck.cdSkillInfo.skills[]={id,start,end,cnt}（start/end 为 protobuf Long 毫秒）。
 * 证据：PlayerSkillController.requestSkillData 与 secret-weapon-drop feat 4169 同源。
 */
export const CMD_CD_SKILL_INFO = 4169;

/**
 * @type {number} CD_SKILL_USE（NRequestId，PBV1）：秘密武器特技（type 3 = 能量罩护盾）。
 * req {header:{},cdSkillUse:{id,param:[]}}；pbAck.cdSkillUse.skill={id,start,end,cnt}。
 */
export const CMD_CD_SKILL_USE = 4170;

/** @type {number} USER_SHIELD_PUSH（推送 10172）：护盾时间变化，收到即拉 916 对账 */
export const PUSH_USER_SHIELD = 10172;

/** @type {number} PUSH_TOOL（推送 10401）：背包道具数量变化（{itemId,amount}），涂纹库存即时刷新 */
export const PUSH_TOOL = 10401;

/** @type {number} PUSH_STATE（推送 10460）：buff 状态变化（涂纹生效/到期），环与角标即时刷新 */
export const PUSH_STATE = 10460;

/** @type {number} PUSH_PRESET_MARCH_DATA（推送 11016）：城防战斗预设数据变化，收到即刷新战斗预设槽 */
export const PUSH_PRESET_MARCH_DATA = 11016;

/**
 * @type {number} GET_GLORIOUS_WORLD_TRAINING（NRequestId，PBV1）：雷神特训队列全量。
 * req {header:{}, getGloriousWorldTraining:{}}；
 * resp pbAck.getGloriousWorldTraining.list[]={t,id,st,et,cSt,cEt,ids[]}（一行一个军种 101/201/301；
 * ids=队列中部队实例 id，空数组=无队列）、changeInfo[]={armyType,lastChangeTime}。
 */
export const CMD_GET_GLORIOUS_WORLD_TRAINING = 4187;

/**
 * @type {number} START_GLORIOUS_WORLD_TRAINING（NRequestId，PBV1）：开雷神特训。
 * req {header:{}, startGloriousWorldTraining:{id:训练行 id, num}}；resp 空子字段。
 * 灵巧手臂等英雄的立即完成次数由服务端自动扣减（客户端无感；11041 推送 use 计数）。
 * 证据：dashcam 20261212（4184 num=1/4 → 11041 use=1/5 + PUSH_ARMY state=0）。
 */
export const CMD_START_GLORIOUS_WORLD_TRAINING = 4184;

/**
 * @type {number} IMMEDIATELY_GLORIOUS_WORLD_TRAINING（NRequestId，PBV1）：钻石即时完成一批。
 * req {header:{}, immediatelyGloriousWorldTraining:{id, num}}；resp 空子字段。
 * 钻石价 = ceil(ceil(单兵秒×num/60)×DataConfig 1102)（20261212 实证 82 钻/兵）。
 * 与 4184 互斥：已有队列时客户端只走 4177 加速，不再发 4186。
 */
export const CMD_IMMEDIATELY_GLORIOUS_WORLD_TRAINING = 4186;

/** @type {number} PUSH_HERO_SKILL_TIPS（推送 11041）：英雄技能次数 {all,use,heroId,type}；雷神免费即时=heroId 123 */
export const PUSH_HERO_SKILL_TIPS = 11041;
