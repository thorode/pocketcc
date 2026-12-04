# feat · 红包自动领取（`redBag`，当前覆盖 26FEB 联盟红包）

> 代码：[`src/feats/activity/red-bag/`](../src/feats/activity/red-bag/)（`index.js` 聊天边沿 + 串行领取；`model.js` 纯判据；`api.js` 只读游戏镜像；`constants.js` 协议/配置号）· 面板：活动设置 → **基础设置 → 红包自动领取** · 形态：聊天 push 边沿触发（与 `birthday-bless` 同族「只读+发包」）。
>
> 命名依据：游戏 l10n 官方叫法「联盟红包」（`2026_hongbao_003`），别名「指挥官红包」（`2026_hongbao_008`，限制依据 `_014`=只能领自己所在联盟的）。同活动的「世界红包」（`ActivityNewYear_XY_key3`，地图红包点 + 派兵捡）不在本 feat 范围，将来并入时共用本开关。

---

## 0. 用法说明

**它做什么**：联盟玩家发「联盟红包」后，聊天频道出现红包卡片（分享链接 `t=56`）。本 feat 监听到卡片即走协议查详情并领取——**不移动、不点地图、不开 UI**。每日额度 10 次（DataConfig 251222003），先到先得、包满即止。

**怎么开**：面板 → 活动设置 → 基础设置 → **红包自动领取**，拨开关即可（默认关）。开关行内联「已完成 x/10」为只读进度（读游戏镜像，不本地记账）。

**内置闸门**（无面板参数）：已领（`records` 含本人 uid）→ 包满（`records.length >= ITEM.para4`，抢光）→ 过期（`endMs <= ServerTime`）→ 今日额度（`getUserRedReciveNum()[289] >= 251222003`）→ 才发 RECEIVE。每包处理前随机 1~3s（拟手速）。

---

## 1. 协议清单

| cmd  | 名称                                        | req                     | resp 关键载荷                                                                                                            | 本 feat                                        |
| ---- | ------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| 9895 | `REQ_26FEB_RECEIVE_PERSONAL_RED_BAG` type=1 | `{uuidStr, type:1}`     | `{state, itemId, records[{uid,playerInfo,itemNum,createMs,headFrameId}], sendPlayerInfo, sendHeadFrameId, endMs(Int64 毫秒)}` | QUERY 预检（不消耗额度）                       |
| 9895 | 同上 type=2                                 | `{uuidStr, type:2}`     | 同构 + **`reward`**（CommonRewardPanel 服务器奖励）                                                                        | RECEIVE 领取；**成功唯一判据 = reward 非空** |

数据源（只读游戏镜像，不额外发包）：

| 来源                               | 字段                                  | 用途                                        |
| ---------------------------------- | ------------------------------------- | ------------------------------------------- |
| DataConfig `251222003`             | 次数上限                              | 每日额度闸（与 `RedBagUser2026Pop.labTodayLastTime` 同源） |
| `UserData.getUserRedReciveNum()[289]` | 今日已领次数                       | 额度闸 + 面板进度；289=`NEWYEAR2026_RED_USER_BUILD`，由 10053 `redBagRecCnt` 逐键合并 |
| `UserData.getUserRedReciveUuids()` | 已领 uuid 数组                        | 去重；由 21778 `PUSS_26FEB_REWARDED_INFO {type,rewardedUuids[]}` 维护（type=1 先清后填） |
| `ITEM` 表 `para4`                  | 每包总包数                            | 抢光判据（`RedBagUser2026Pop.getMaxCanReciveNumByItemId` 同口径） |

---

## 2. 触发源为什么只有聊天卡

- `showUiType=ActivityRedPacket2026` 的 26FEB 红包活动在本仓库**全部 dashcam 录制中零命中**（`grep -rl "ActivityRedPacket2026" dashcam/store/rec/` 无输出），`9896`（个人红包列表）也从未被调用——活动面板/活动实例在本账号不可得，**无 aid 可发 9896 兜底**。
- 聊天卡与世界上玩家红包点（实体 `NEWYEAR2026_RED_USER_BUILD=289`）才是真实入口；点卡「前往」只做 9898 查坐标 + 移动，领取动作独立于坐标（竞品B 实证 RECEIVE 全程不移动）。
- 故本 feat 不接 `activity-hub`（无活动快照可 watch）、不发 841/3103，也不订阅 `PUSH_ACT_WORLD_RED_DOT_INFO`（不含 uuid，无法定位到包）。

**载荷形状**（`NNewShareRedUser2026.updateShareLinkMsg` 实证）：`chatShareLinkData.extra = {uuidStr, playerName, icon, endTime(秒)}`。`llm`/`extra` 的 JSON 串与已解析对象两种形态都吃；`llm.linkMsg` 嵌套优先顶替。

---

## 3. 取证状态

| 项                              | 证据                                                                 | 状态 |
| ------------------------------- | -------------------------------------------------------------------- | ---- |
| QUERY 请求体                    | dashcam `14179309129759`（20261129T174019）QUERY 4 发全为 `{uuidStr:"4951328126830535688",type:1}`；面板已抢光态（records=10=para4） | ✅ 实证 |
| QUERY 应答结构                  | 游戏源码 `RedBagUser2026Pop.updateUI` 全字段读取                      | ✅ 源码 |
| RECEIVE 成功应答（reward 形态）  | **无本账号录制样本**；源码 `if(e.reward) OpenUI(CommonRewardPanel,{serverReward:e.reward})`；竞品B `RedPacket2026` 同链路直领 | ⚠️ 源码+竞品推断 |
| 不移动即可领                    | 竞品B server-js.js L26905 `RedPacket2026` 实证（QUERY→RECEIVE 全程无移动/无 UI） | ✅ 竞品 |
| 每日上限 10                     | `RedBagUser2026Pop` 读 DataConfig 251222003；竞品同源                 | ✅ 源码 |
| 已领次数/已领 uuid 镜像          | `PushResponse` 10053 `redBagRecCnt` / 21778 `rewardedUuids` 维护      | ✅ 源码 |

**待补实证**：RECEIVE 成功应答的 `reward` 具体形态（推断 `{resource:{gold:N}}`，与生日红包 3567 `rewardResult.resource.gold` 同族）；若 reward 实际为空对象/不含 resource，成功日志 gold 记 0，不影响领取动作本身。

---

## 4. 失败与重试

- `CODE_NOT_SENT`（9895 同 cmd 在途）：3s 后重试至多 3 次，超过放弃并告警。
- 业务拒绝（code≠0）：`info` 记 `code/data`，不重试（额度/阶段/时序类拒绝重发无意义）。
- 预检不可领（state≠0/过期/已领/抢光）：`debug` 留痕后丢弃，同一 uuid 不再处理（`seen` 表跨 pause 保留，容量 512）。
- 应答无 `reward`：按未获得记 `info`，**不得记成功**（空应答误判是既有缺陷模式）。
