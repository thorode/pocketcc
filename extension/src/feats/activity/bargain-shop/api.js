/**
 * activity/bargain-shop · ACL 适配器（只读游戏镜像，不调任何 updateXxx / sendXxx）。
 *
 * 只读三处游戏自有量（经 core 只读查询层，不触符号链）：
 *   - serverTime()：服务器秒，用于活动窗口闸（gameData.serverTime，缺省 0=不可判）；
 *   - myUid()：本人 UID 串（64 位按串比对），用于「自己分享的卡不砍」（自己砍自己无意义/必拒）；
 *   - couponCount()：背包「打折券」持有量（core/item 的 amount → gameData.itemAmount），
 *     用于「无券不砍」前置闸门（服端券不足会回 bf_discount20）。
 *   - shareCdSec()：游戏分享全局冷却秒（配置表 DATACONFIG 20211112，缺省 120），
 *     自动分享按它与本地 60s 间隔取较大值节流（面板 `sharedTime+sharedCD` 闸同源）。
 *   - convertRow()/itemAmount()：兑换行配置（CONVERT 表，times=每日上限、needItem=消耗）与背包余额（只读）。
 */
import { gameData, gameConf, l10n } from '../../../core/game-api.js';
import { item } from '../../../core/item.js';
import { COUPON_ITEM_ID } from './constants.js';

/** @type {string} DATACONFIG 行 id：惊喜折扣商城分享冷却秒（游戏 ActivityDiscountShopPanel.resetWaresData 同源） */
const SHARE_CD_CONFIG_ID = 20211112;

/** @type {number} 配置缺省分享冷却秒（游戏侧 `l&&l.value?...:120` 同口径） */
const SHARE_CD_DEFAULT_SEC = 120;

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

  /**
   * 商品卡分享的全局冷却秒（DATACONFIG 20211112，游戏侧缺省 120）。
   * @returns {number} 秒；读不到按缺省（保守节流）
   */
  shareCdSec() {
    try {
      var v = Number(gameConf.dataConfig(SHARE_CD_CONFIG_ID));
      return v > 0 ? v : SHARE_CD_DEFAULT_SEC;
    } catch (e) {
      return SHARE_CD_DEFAULT_SEC;
    }
  },

  /**
   * CONVERT 配置表行（活动兑换行的配置：`times`=每日上限、`needItem`=消耗串、`rewardItem` 等），只读。
   * 游戏 `ActivityController.getConvertList`：`getTableDataById(TableName.CONVERT, String(atarget行id))`，
   * 即表主键 = 活动 atarget[].id（录制实证：行 id=83000001 对应 convert 表行）。
   * @param {string|number} rowId 活动 atarget 行 id
   * @returns {object|null} 表未就绪/无该行回 null
   */
  convertRow(rowId) {
    try {
      return l10n.tableRow('CONVERT', String(rowId));
    } catch (e) {
      return null;
    }
  },

  /**
   * 背包某道具持有量（兑换消耗余额判定用）。
   * @param {number|string} itemId 道具 id
   * @returns {number} 数据源不可用按 0
   */
  itemAmount(itemId) {
    try {
      return item.amount(Number(itemId));
    } catch (e) {
      return 0;
    }
  },
};
