/**
 * activity/red-bag · 协议与配置常量（26FEB 联盟红包，l10n 名 2026_hongbao_003）。
 * 口径纪律：只收「服务器 ↔ 客户端契约」号与配置 id；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/** @type {number} NRequestIdV2.REQ_26FEB_RECEIVE_PERSONAL_RED_BAG，联盟红包查询/领取（type 区分） */
export const CMD_PERSONAL_RED_BAG = 9895;

/** @type {number} 9895 的 type 参数：查询红包详情（不消耗每日额度）REQ_26FEB_RECEIVE_PERSONAL_RED_BAG enum QUERY */
export const TYPE_QUERY = 1;

/** @type {number} 9895 的 type 参数：领取（消耗每日额度，成功应答带 reward）enum RECEIVE */
export const TYPE_RECEIVE = 2;

/** @type {number} DataConfig 251222003，联盟红包每日领取次数上限（RedBagUser2026Pop labTodayLastTime 同源） */
export const CFG_DAILY_LIMIT = 251222003;

/** @type {number} ChatShareLinkType.USER_RED_2026，聊天卡片分享链接类型（llm.t=56） */
export const LINK_USER_RED_2026 = 56;

/** @type {number} WorldMapEntityType.NEWYEAR2026_RED_USER_BUILD，UserData 领取次数镜像的键（WorldMapCommon 实证=289） */
export const ENTITY_USER_RED_BUILD = 289;
