/**
 * activity/bargain-shop · 协议与活动窗口常量（惊喜折扣商城「砍一刀」）。
 *
 * 协议实证（公开 H5 客户端 game-subpack2.js `ActivityDiscountShopBargainPanel.onBtnBargainClick`）：
 *   `NET.send(RequestId.BARGAINSHOP_BARGAIN=4124, {aid:Number(bargain_aid), item_id:Number(bargain_item_id), uid:Number(FUuid)})`
 *   应答 `s===0` 为成功，`d`（JSON）= `{reward, reducePrice, isCritical}`：reward=砍的人所得奖励、
 *   reducePrice=本次为分享者降的价、isCritical=暴击标记（2026-12-10 录制实证；无 `bargain_reward` 字段）。
 * 分享卡（分享方 `ActivityDiscountShopBargainPanel` 的 `onClickShare` 构造）：
 *   聊天 `llm = {t:ChatShareLinkType.BARGAIN(3), bargain_aid, bargain_item_id, bargain_reward}`，
 *   分享者 uid = 该聊天消息的发件人 uid（FUuid）。
 * 求砍（本人分享后通知联盟）走 `BARGAINSHOP_HELP=4125 {aid,item_id}`，本 feat 不需要。
 *
 * 口径纪律：只收「服务器 ↔ 客户端契约」号与活动窗口；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/registry/activity.mjs（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/** @type {number} RequestId.BARGAINSHOP_BARGAIN，对聊天分享卡「砍一刀」（成功应答带 bargain_reward） */
export const CMD_BARGAIN_CUT = 4124;

/** @type {number} ChatShareLinkType.BARGAIN，聊天分享卡链接类型（llm.t=3） */
export const LINK_BARGAIN = 3;

/**
 * @type {number} ResponseId.PUSH_TOOL，背包道具数量推送（PushResponse.PushTool → `UserData.UpdateItems`）。
 * 载荷 `{itemId, amount}`；用于打折券到账/变化时补砍暂存的分享卡。
 */
export const CMD_PUSH_TOOL = 10401;

/**
 * @type {number} 砍一刀消耗的「打折券」道具 id。
 * 实证：竞品A/B 的 `bargainShop.onNewChatPush` 在同一条 4124 前用 `UserData.getItemAmount(3953010) > 0`
 * 判券（references/竞对逆向/竞品A/server-js.js · 竞品B server-js.js）；服端券不足回 `bf_discount20|打折券`。
 * 本地按背包持有量前置闸门，0 张不发 4124。
 */
export const COUPON_ITEM_ID = 3953010;

/**
 * @type {string} ActivityShowUIType.ActivityDiscountShopPanel，841 活动列表的活动类型串。
 * 游戏侧 ActivityComponent 以它映射 prefab `ea_prefab/activity/Discount/ActivityDiscountShopPanel`；
 * 面板置灰走 `gameData.activityIsOpen('showUiType', <本值>)`，与活动面板同源。
 */
export const SHOW_UI_TYPE_DISCOUNT_SHOP = 'ActivityDiscountShopPanel';

/**
 * 活动窗口（秒，epoch）。取自活动面板文案「2026/12/10 00:00 - 2026/12/16 23:59」（+08:00）。
 * 只在窗口内动作；窗口外聊天里本就不会出现分享卡，此闸为双保险。
 * TODO(后续优化)：活动复刻/换期时改为从 841 活动快照或配置推导，勿长期写死。
 * @type {number}
 */
export const WINDOW_START_SEC = Math.floor(Date.parse('2026-12-10T00:00:00+08:00') / 1000);

/** @type {number} 活动窗口止（2026-12-16 23:59:59 +08:00）epoch 秒 */
export const WINDOW_END_SEC = Math.floor(Date.parse('2026-12-16T23:59:59+08:00') / 1000);
