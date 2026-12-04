/**
 * activity/red-bag · ACL 适配器（只读游戏镜像，不调任何 updateXxx / sendXxx）。
 *
 * 读三处游戏自有镜像（全部由服务器推送维护，本层只读）：
 *   - UserData.getUserRedReciveNum()[289]：联盟红包「今日已领次数」。289=NEWYEAR2026_RED_USER_BUILD，
 *     由 10053 PUSH_USER_DATA_COMMON 的 redBagRecCnt 逐键合并（PushResponse 实证），跨日由服务器重置后回推；
 *   - UserData.getUserRedReciveUuids()：已领红包 uuid 列表，由 21778 PUSS_26FEB_REWARDED_INFO
 *     {type:1|2, rewardedUuids[]} 维护（type=1 先清空再填）；
 *   - DataConfig 251222003：每日领取上限，与 RedBagUser2026Pop.labTodayLastTime 同源。
 * 表行 ITEM.para4 = 每个红包的总包数（RedBagUser2026Pop.getMaxCanReciveNumByItemId 同口径）。
 */
import { createAcl } from '../../../core/acl-engine.js';
import { gameConf, gameData, l10n } from '../../../core/game-api.js';
import { CFG_DAILY_LIMIT, ENTITY_USER_RED_BUILD } from './constants.js';

const { userData } = createAcl('REDBAGAPI');

/**
 * 联盟红包只读镜像组。
 */
export const redBag = {
  /**
   * 每日领取上限（DataConfig 251222003）。
   * @returns {number} 上限；配置缺失/不可读返回 0（调用方按「未知」放行给服务端判）
   */
  dailyLimit() {
    return Math.max(0, Number(gameConf.dataConfig(CFG_DAILY_LIMIT)) || 0);
  },

  /**
   * 今日已领次数（游戏镜像）。镜像对象恒存在（UserData 构造初始化 {}），键缺失记 0。
   * @returns {number|null} 次数；UserData 不可用返回 null（区别于「0 次」）
   */
  claimedCount() {
    var u = userData();
    if (!u || typeof u.getUserRedReciveNum !== 'function') return null;
    try {
      var map = u.getUserRedReciveNum() || {};
      return Number(map[ENTITY_USER_RED_BUILD]) || 0;
    } catch (e) {
      return null;
    }
  },

  /**
   * 已领红包 uuid 列表（游戏镜像，21778 推送维护）。
   * @returns {string[]} uuid 字符串数组；不可用返回空数组
   */
  claimedUuids() {
    var u = userData();
    if (!u || typeof u.getUserRedReciveUuids !== 'function') return [];
    try {
      var list = u.getUserRedReciveUuids();
      return Array.isArray(list) ? list.map(String) : [];
    } catch (e) {
      return [];
    }
  },

  /**
   * 服务器时间（秒，实时读）。
   * @returns {number} 秒；不可用返回 0
   */
  serverTime() {
    return gameData.serverTime();
  },

  /**
   * 本人 UID 原始字符串（64 位按串比对，避免精度陷阱）。
   * @returns {string}
   */
  myUid() {
    return gameData.myUidStr();
  },

  /**
   * 红包总包数（ITEM 表 para4；RedBagUser2026Pop 同口径，缺省 1）。表名经 l10n 语义别名
   * 'ITEM' → TableName.ITEM('item') 解析。
   * @param {string|number} itemId 红包道具 id（应答 itemId）
   * @returns {number} 总包数；表行不可用返回 0（调用方跳过抢光判据）
   */
  itemMaxBags(itemId) {
    if (itemId == null) return 0;
    var row = l10n.tableRow('ITEM', String(itemId));
    if (!row) return 0;
    return Math.max(1, Number(row.para4) || 1);
  },
};
