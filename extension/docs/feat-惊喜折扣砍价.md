# 惊喜折扣砍价（activity/bargain-shop）

> 活动期内自动对聊天里（全频道）出现的「惊喜折扣商城」分享卡「砍一刀」，只砍别人的、背包无打折券不砍、默认关闭。
> 另提供「砍价分享」（频道下拉）：把商城 9 个商品逐个分享到所选频道求砍，间隔取 60s 与服务端分享冷却的较大值（缺省约 2 分钟 1 个），全部完成自动停止。
> 以及「自动兑换打折券」：活动开启期间每天到限时兑换把打折券兑满上限。
> 面板：活动设置 → 惊喜折扣砍价（平级 feature 卡片，`id: bargainShop`，默认 `enabled:false`、`shareChannel:''`（关闭）、`autoExchange:false`）。
> 两个独立开关需展开卡片可见；`showFields:true` 同时保证这些参数落盘（组内子项不渲染详细参数、不持久化）。

## 玩法与触发

- 活动「惊喜折扣商城」12/10–12/16 期间，玩家把商品卡分享到聊天；他人点卡片「砍一刀」帮其降价、**砍的人得奖励**。
- 本 feat 监听聊天消息（频道 `push` + 私聊 `pm` 两类信封都订阅 = 全频道），认出砍价分享卡即直发 4124，不点卡、不开 UI、不移动。
- 判据：`llm.t === ChatShareLinkType.BARGAIN(3)` 或带 `bargain_aid`（与 `feats/system/chat/classify.js` 同口径）。
- 分享者 uid = 聊天消息发件人（FUuid）；**自己的分享跳过**（砍自己无意义/必拒）。按 `uid|aid|itemId` 去重。
- 场景门控（2026-12-12 真机实证后收紧）：仅本服 `homeland` 的 base/world 生效（`kinds:['homeland']`、`places:['base','world']`）。
  跳盟决/跨服/KVK/无双等敌对地图时 reactor 自动 pause（摘聊天订阅、清定时器），面板显示「当前场景/地图不适用」；
  秘境（pab）原本由隔离分支拦住，同样不跑。分享、砍价、自动兑换三者随整卡一起暂停；回到本服自动恢复。
  （旧版不声明门控 = 全放行，0 点跨服登录盟决期间仍照常分享/兑换。）

## 协议（公开 H5 实证）

- 分享卡对象（`ActivityDiscountShopBargainPanel.onClickShare` 构造）：
  `llm = {t:3(BARGAIN), bargain_aid, bargain_item_id, bargain_reward}`，作者 uid = 消息 FUuid。
- 砍（`onBtnBargainClick`，**V1 JSON `NET.send`**）：
  `RequestId.BARGAINSHOP_BARGAIN = 4124`，body `{aid:Number(bargain_aid), item_id:Number(bargain_item_id), uid:Number(FUuid)}`；
  应答 `s===0` 成功，`d`（JSON）= `{reward, reducePrice, isCritical}`：`reward`=砍的人所得奖励（含 `items[]`/资源）、
  `reducePrice`=本次为分享者降的价、`isCritical`=暴击标记（2026-12-10 录制实证；**无** `bargain_reward` 字段）。每刀消耗 1 张「打折券」。
- 背包道具数量推送 `10401 PUSH_TOOL` `{itemId, amount}`：打折券到账/消耗的读数来源，也是暂存卡补砍的触发信号。
- 拒绝 `s=3` 的 `d` 为多语言键：`discount_02`（该商品砍价次数已满）、`bf_discount20|打折券`（打折券数量不足）。
  每张分享卡只有 3 个砍价位（面板 `bargainInfo.length < 3`），是抢手速场景（2026-12-10 录制实证）。
- 求砍（本人分享后通知）走 `BARGAINSHOP_HELP = 4125 {aid:Number(activityId), item_id:Number(wareId)}`，「砍价分享」所选频道发出成功后发送。
- 限时兑换（autoExchange，常规活动 → 限时兑换，dashcam 20261210T182706 实证）：
  - 兑换行 = 活动列表 `ActivityExchange`（如 id=83200004）的 `atarget[]` 行（行 id 如 83000001，`rewardXml.item=3953010`）；
    今日已兑数 = 该行 `num`（841 快照 / 10904 推送随兑随更新）；每日上限 = CONVERT 表行(主键=行 id).`times`；消耗 = 该行 `needItem`。
  - `860 GET_CONVERT_REWARD {aid:活动id, tid:行id, convertNum:数量}` → `s===0`、`d={num:今日累计兑换次数, reward:{items:[…]}}`。
- 注册表：`scripts/protocol/registry/activity.mjs` cmd 860 / 4124 / 4125。

## 砍价分享（shareChannel）

- 用途：活动期内把自己的 9 个商品卡逐个分享到所选频道求砍；间隔 = max(本地 60s, 服务端分享冷却，缺省 120s)，全部处理完自动停止。
- 频道：面板「砍价分享」下拉选择——关闭 / 联盟 / 世界 / 游戏频道头发现的动态频道（跨服/KVK/群聊等活动房，口径同 `system/map/quick-jump`）。选「关闭」即不分享。
- 协议与游戏 `ActivityDiscountShopBargainPanel` 完全同序：
  1. `670 PostChatMsg`（`c` 取所选频道（联盟=2/世界=0/动态房对应频道号），`m='link'`，`llm=JSON.stringify({t:3, bargain_aid, bargain_item_id, bargain_reward})`，
     `custom` 走 `core/chat` 默认生成）；应答 `JSON.parse(ret.data).success===1` 才算发出。
  2. 分享卡发出后 `4125 BARGAINSHOP_HELP {aid:Number, item_id:Number}`（游戏 `shareCallBack` 同序）；失败只记 info，不回滚「已分享」。
- 商品表来源：`core/activity-hub.js` 的 841 快照（`extra.shopInfo`，键=商品 id，按 `order` 排序），不自行发 841/订阅活动推送。
  活动快照变化（10904/10912 推送或周期扫描）会 `kick` 分享循环。
- 选品：按 order 取第一个「未分享且 `bargainPlayerInfo.length < 3`」的商品；已满 3 刀（游戏分享按钮禁用）视为跳过。
- 节流：本地 60s 间隔与服务端全局冷却 `extra.bargainShopCd + DATACONFIG 20211112`（缺省 120s）取较大值，
  两者任一未到点都等待；服务端冷却口径若下发为毫秒（>1e11）自动识别，不重复放大。
- 账本：已分享商品 id + 上次分享时刻落 `storage.data`（`bargainShop.shareLedger`，UID 隔离，按活动 id 归档）；
  刷新/重开页面不重发；新一期活动 id 变化自动重置。账本未读回前不分享（防重复发）。
- 面板「惊喜折扣砍价」只读行显示 `已砍N次·打折券剩M`（M 为背包打折券余量，读数未就绪时显示「—」）。
- hub 只在分享频道非「关闭」时 attach（1min 兜底档），关闭或 pause 时手动 detach/unwatch。

## 自动兑换打折券（autoExchange）

- 触发：惊喜折扣商城活动开启（`gameData.activityIsOpen('showUiType','ActivityDiscountShopPanel')===true`）；活动关闭时不动作。
- 目标：常规活动 → 限时兑换里的打折券 `3953010`。活动快照 `ActivityExchange` 的 `atarget[]` 按 `rewardXml.item` 反查行（不写死行号）；每日上限/消耗取 CONVERT 表行（主键=行 id）`times`/`needItem`。
- 活动时间窗：候选 `ActivityExchange` 必须过自身 `begintime`/`endtime`（841 快照 epoch 秒；录制实证 83200004 = 1796832000–1797523199），防止把 860 打到未开始/已过期的期上。
- 流程（每轮）：
  1. 活动快照取 `atarget` 折扣券行，今日已兑 `num` 与本端 860 累计取大（跨日作废）；
  2. `剩余 = times - 今日已兑`；`可负担 = min(floor(背包/needItem各组数量))`；`num = min(剩余, 可负担)`；
  3. 发 `860 {aid, tid, convertNum:num}`；按应答 `d.num` 更新累计，成功后 2s 重读快照继续，直到剩余 0；
  4. 剩余 0，或同一日同一行**连续两次** 860 业务拒绝 → 落「今日已完成」日戳（服务器日界键），睡到下一个服务器 0 点 + 60s 缓冲后自动再来；
     首次拒绝先隔 5 分钟重试一次（瞬态拒绝不白丢一天，真到上限时快照 `num` 通常先收敛）；
  5. 货币不足 → 15 分钟重试；860 瞬态未发出（CODE_NOT_SENT）→ 30s 重试。
- 日戳 `storage.data`（`bargainShop.exchangeDay`，UID 隔离），刷新/重开当日不重复兑换；日界不可用时不落戳、退 15 分钟档。
- 兑换上限以服务端为准（行 `times` + 活动 `num`）；脚本不硬编码上限值。
