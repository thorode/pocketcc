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
 * 求砍（本人分享后通知）走 `BARGAINSHOP_HELP=4125 {aid,item_id}`，砍价分享（所选频道）发出成功后发送。
 * 自动兑换打折券（活动 `ActivityExchange` 的「兑换」行，如 `活动 id=83200004 / 行 id=83000001 / 奖励 3953010`）：
 *   `GET_CONVERT_REWARD=860 {aid:活动id, tid:atarget行id, convertNum:数量}`，应答 `s===0`、
 *   `d={num:今日该行累计兑换次数, reward:{items:[{itemId,itemCount}]}, aid, tid}`
 *   （dashcam 20261210T182706 打折券兑换 + 20261127T183202 实证）。今日已兑次数也可直接读 841 快照
 *   `活动.atarget[].num`（10904 推送随兑随更新，同上两条录制实证）。
 *   注意：这是「常规活动 → 限时兑换」的真实协议；早期误判的 MINING 表 4105/877 路线在真机上不存在对应行。
 *   （4105/877 相关常量已移除，协议注册表同步更新。）
 *
 * 口径纪律：只收「服务器 ↔ 客户端契约」号与活动窗口；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/registry/activity.mjs（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/** @type {number} RequestId.BARGAINSHOP_BARGAIN，对聊天分享卡「砍一刀」（成功应答带 bargain_reward） */
export const CMD_BARGAIN_CUT = 4124;

/**
 * @type {number} RequestId.BARGAINSHOP_HELP，本人商品卡分享到聊天后「求砍」通知。
 * 游戏 `ActivityDiscountShopBargainPanel.shareCallBack`：分享卡发出后 `NET.send(4125, {aid:Number(aid), item_id:Number(id)})`。
 */
export const CMD_BARGAIN_HELP = 4125;

/**
 * @type {number} RequestId.GET_CONVERT_REWARD，活动兑换行换取奖励（「常规活动 → 限时兑换」的兑换按钮）。
 * 游戏 `ActivityController` 兑换回调：`NET.send(860, {aid:activityConfig.id, tid:行id, convertNum:数量})`，
 * `s===0` 成功、`d={num:今日累计兑换次数, reward:{items:[…]}}`（dashcam 20261210T182706 与 20261127T183202 实证）。
 */
export const CMD_GET_CONVERT_REWARD = 860;

/**
 * @type {string} ActivityShowUIType.ActivityExchange，841 活动列表里「常规活动 → 限时兑换」的活动类型串。
 * 打折券兑换行（atarget[].rewardXml.item===3953010）挂在这个活动的 atarget 列表里（录制实证）。
 */
export const SHOW_UI_TYPE_EXCHANGE = 'ActivityExchange';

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
