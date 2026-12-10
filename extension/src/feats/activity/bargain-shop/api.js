/**
 * activity/bargain-shop · ACL 适配器（只读游戏镜像，不调任何 updateXxx / sendXxx）。
 *
 * 只读三处游戏自有量（经 core 只读查询层，不触符号链）：
 *   - serverTime()：服务器秒，用于活动窗口闸（gameData.serverTime，缺省 0=不可判）；
 *   - myUid()：本人 UID 串（64 位按串比对），用于「自己分享的卡不砍」（自己砍自己无意义/必拒）；
 *   - couponCount()：背包「打折券」持有量（core/item 的 amount → gameData.itemAmount），
 *     用于「无券不砍」前置闸门（服端券不足会回 bf_discount20）。
 */
import { gameData } from '../../../core/game-api.js';
import { item } from '../../../core/item.js';
import { COUPON_ITEM_ID } from './constants.js';

/**
 * 砍价只读镜像组。
 */
export const bargain = {
  /**
   * 服务器时间（秒，实时读）。
   * @returns {number} 秒；不可用返回 0
   */
  serverTime() {
    try {
      return Number(gameData.serverTime()) || 0;
    } catch (e) {
      return 0;
    }
  },

  /**
   * 本人 UID 原始字符串（64 位按串比对，避免精度陷阱）。
   * @returns {string}
   */
  myUid() {
    try {
      return String(gameData.myUidStr() || '');
    } catch (e) {
      return '';
    }
  },

  /**
   * 背包「打折券」持有量（4124 每刀消耗 1 张）。
   * @returns {number} 张数；数据源不可用按 0（宁可不砍，等用户兑换后再试）
   */
  couponCount() {
    try {
      return item.amount(COUPON_ITEM_ID);
    } catch (e) {
      return 0;
    }
  },
};
