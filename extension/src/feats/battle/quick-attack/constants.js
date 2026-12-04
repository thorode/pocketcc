/**
 * battle/quick-attack · 协议号常量（B6 就近收编：原散在 feat 实现文件的 CMD_/PUSH_ 定义 verbatim 迁入）。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/** @type {number} RequestId.MARCH_WORLD_POINT：世界地图行军；仅用于发攻前的同 cmd 在途频控（发送走 core/march.attack） */
export const CMD_MARCH_WORLD_POINT = 902;

/**
 * @type {number} RequestId.ALLIANCE_Defend：同盟增援（城市/盟友基地），marchType=ALLIANCE_REINFORCE(6)。
 * 仅用于发兵前的同 cmd 在途频控；发送走 core/march.defend（报文实证 dashcam 20261108T180936 seq=2702）。
 */
export const CMD_ALLIANCE_DEFEND = 1205;

/** @type {number} RequestId.Get_Assistance_Data：同盟玩家城增援容量（{beReinforceUid} → {nowNum,maxNum}，士兵数） */
export const CMD_GET_ASSISTANCE_DATA = 222;

/** @type {number} RequestId.ALLIANCE_GET_A_BUILDING_INFO：联盟保卫战堡垒驻军兵力（{id} → {march.army_size}） */
export const CMD_ALLIANCE_GET_A_BUILDING_INFO = 1156;
