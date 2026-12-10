/**
 * feats/player/mecha-dock/constants.js —— 机甲坞协议号常量（服务器 ↔ 客户端契约）。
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
