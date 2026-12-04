/**
 * player/limited-time-offer · 协议号常量。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/** @type {number} RequestId.LIMITED_TIME_OFFER_SCORE_INFO，查询档位领取态（V1 send，空载荷 → {exchangeList:[{giftId,buyTimes}]}） */
export const CMD_OFFER_INFO = 741;

/** @type {number} RequestId.LIMITED_TIME_OFFER_SCORE_FREE_REWARD，领取每日免费奖励（V1 send，空载荷） */
export const CMD_FREE_REWARD = 742;

/** @type {number} RequestId.LIMITED_TIME_OFFER_SCORE_REWARD，领取进度档位奖励（V1 send，{giftId}） */
export const CMD_CLAIM_REWARD = 743;

/**
 * @type {number} PUSH_USER_DATA_COMMON：领取后回写 {limitedTimeOfferScoreFreeReward:"1"} + {limitedTimeOfferScore:"N"}；
 * 服务器每日 0 点推 {limitedTimeOfferScoreFreeReward:"0"} 重置可领（20261117 00:00:02 实证）。
 */
export const PUSH_USER_DATA_COMMON = 10053;

/** @type {number} push LOGIN：UserData 全量重同步，含两个 limitedTimeOffer 字段的日切态。 */
export const PUSH_LOGIN = 1;
