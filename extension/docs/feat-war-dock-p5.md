# 战备坞 · P5 发包与对账（设计稿）

> 状态：**P5a 已实现**（修复执行委托 quickRepair + 单槽单飞 + 计数对账，见 §12），**P5b–P5d 未实现**。本文是 [feat-war-dock.md](./feat-war-dock.md) §4.5 的展开件，定义「用户在补员计划气泡点确认 → 按渠道发包 → 在途去重 → 回执对账」的全部口径。
> P5 是写操作阶段：会真实消耗资源、改变部队结构，所有数量与成本以**发包前即时快照**和**服务端回执**为准，P4 的试算数字只作预览。
> 证据口径以 [feat-war-dock-replenish.md](./feat-war-dock-replenish.md) §6 为准；缺证据的渠道保持只读，不得按经验拼包。

## 0. 范围与原则

1. 只执行 P4 计划中 `status=use` 且 `confidence=exact` 的渠道；`limited/blocked` 仍只展示。
2. 分渠道灰度，先单渠道跑通状态机，再多渠道组合：
   - **P5a** 修复执行（经 quickRepair 能力，不新增维修发包路径）；
   - **P5b** 合兵 `205`；
   - **P5c** 训练 `101` 精确下单 + 整批加速 `163`（`180` 只用于补满营地，`143/118` 未证前不用于自动执行）；
   - **P5d** 雷神特训：新版 pb `4187/4184/4186`（旧版 `1725/1727/1728` 仅兼容，本账号不走）；
   - 兵卡 `232` 载荷与库存/落点已录，但落点算法依赖客户端地图与仓库容量，**P5 暂缓执行**。
3. 单槽单飞：同一槽位在 `submitting/pending/reconciling` 期间禁止再次确认；执行入口显示「结算中」。
4. 不自动无限重试；部分成功保留缺口角标，按服务端最新计数重算。
5. 发包前必须重新校验：计数、资源余额、队列容量、免费额度、加速池、跨槽保护。任一不满足 → 该渠道跳过，不降级为慢队列。
6. 所有发送经 `ctx.net.sendGuarded`；拒绝按槽位静默记录，不全局停顿、不连续 toast。

## 1. 权限与能力边界

| 渠道 | 发包权 | 协议 | 证据 |
|---|---|---|---|
| 修复（免费/道具/金币） | **quickRepair**（既定规则） | `220`，加速 `151/124/815` | ✅ 现有实现 |
| 兵卡放置 | 战备坞（暂缓） | 子包 `batchPutDownArmys` → `232 BAG_ARMY_BATCH_PUT {armyId,num,posList}`：`num`=仓库+地图总数，`posList` 只含地图落点（仓库全装为空）；`230 ARMYS_PUT {armys}` 为多兵种上图另一路径 | ✅ 源码 + 2026-12-12 录制（232/137/10203/10205） |
| 训练下单 | 战备坞 | 单兵 `101 BUILD_ORDER {id,x,y}`；批量 `180 BATCH_BUILD_ORDER {ids,posList}`（不带数量，服务端按队列余量+免费额度结算，应答 `{finishNowNum,num,trainingNum}`） | ✅ 源码+录制 |
| 训练加速 | 战备坞 | `163 TRAIN_ARMY_SPEED_UP_BY_BUILDS`：道具 `{buildingIds, items:[{itemId,itemCount}]}`；金币 `{buildingIds, isUseGold:1}`；逐实例 `143 {speeds:[{buildingid,armyid}], items:[{itemid,amount}]}` | ✅ 源码+录制（163 道具/金币、143 道具） |
| 合兵 | 战备坞 | `205 ARMY_BATCH_MERGE {armyIds:[部队实例id]}`（无目标字段），单批 ≤50（`unlimited_merge` 时 1000；录制实发 55） | ✅ 应答+推送（录制） |
| 雷神特训 | 战备坞 | 新版 pb：`4187 GET_GLORIOUS_WORLD_TRAINING`（队列）、`4184 START_GLORIOUS_WORLD_TRAINING {id,num}`、`4186 IMMEDIATELY_GLORIOUS_WORLD_TRAINING {id,num}`、`4177` 队列加速、`4178` 取消；旧版 JSON `1725/1727/1728` 仅兼容 | ✅ 新版录制 `4179/4184/4186/4187`（灵巧手臂 5 次/日、4186 钻石 82/兵） |

- 修复执行**不**由战备坞直发 `220`。扩展 `core/repair-capability.js` 契约，由 quickRepair 实现执行入口，复用它已有的去重令牌与权威读确认。
- 修复能力未注册/未启用时，修复渠道在计划阶段已 `skip`，P5 不额外处理。
- 战备坞只 import `core/*`；不得反向 import quickRepair 或其他 feat。

## 2. 计划 v2：从「数量」到「可执行句柄」

P4 的纯函数计划只输出数量与成本；P5 需要在同一份计划里携带可执行句柄（仍是纯数据，不持有游戏对象）：

```js
channel.exec = {
  // 修复（交给 quickRepair 执行）
  repair: { lane: 'base'|'csb'|'ava', queueIds: [..], freeTake: n, itemId: num, gold: 0 },
  // 训练
  train: { buildingIds: [..], armyId, perUnitSec: null, free: n, itemId: num, gold: 0 }, // perUnitSec 取 101/10118 的 proLastTime
  // 合兵
  merge: { srcArmyId, armyIds: [部队实例id..], take: n },
  // 雷神
  thor: { groupId, rowId, needArmyId, num, item: 0, gold: 0, free: n }, // free = 灵巧手臂剩余日限；超出部分走 4186 钻石
}
```

为此需要两处只读投影补强（P5 前置）：

1. `core/acl/army.js` 增 `instances(armyId)`：返回 `[{id, armyId, state}]` 标量数组（`205` 需要部队实例 id；合并前只取 `state=0` 且 `WarehouseId=='0'`、`March==0` 的实例，源码 `findSameArmyItem` 同款过滤）。
2. `plan-snapshot.js` 保留医院队列 id / 营地 buildingId / 训练产物与单兵时长（`101` 应答或 `10118` 的 `proLastTime`）。医院队列 id 已在 quickRepair 快照内，经能力句柄暴露；营地 `id` 已在 `camp.forArmy` 快照内。

约束：计划对象仍不落盘、不持久化；确认后重新装配一次快照并重算，执行用的是**新计划**。

## 3. 执行顺序与硬闸

按钮确认后：

```text
buildPlan(新快照) → 过滤 status=use && confidence=exact
→ 按全局渠道顺序逐条执行
→ 每条执行前再次校验该渠道最小前置
→ 任一条被业务拒绝：只收短该渠道，继续后续渠道；用户中断/上下文失效才结束整槽
```

- 顺序仍由 `unitRoutes` 决定，按玩家配置顺序试算与执行（无固定置顶渠道）。
- 跨槽保护在重算计划时重新快照；执行期间不做「预留」，以单槽单飞避免并发争用。
- 修复：把计划中的伤兵队列交给 quickRepair 执行入口；由 quickRepair 决定免费/材料/加速的最终批形，战备坞只读取结果并推进状态机。
- 训练：免费额度内的 `101` 单兵由服务端即时结算（应答 `curProductNum:0`，无需加速包）；付费段用 `101` 逐次下单（精确 k），再以 `163` 整批加速覆盖队列时间，否则不下单（不允许慢队列残留）。`180` 批量只用于「补满营地」，请求不带数量，不能用来精确补 k。
- 合兵：只取 `state=0` 的源规格实例；单批 ≤50；不消耗目标规格自身。
- 雷神：仅目标槽为雷神规格；先 `4184` 用灵巧手臂日限即时完成（每次 `num` 使 `PUSH_HERO_SKILL_TIPS use` 递增），剩余数量用 `4186` 钻石立即完成（录制 82 钻/兵），不把兵留在慢队列；同时扣减被消耗的普通兵。

## 4. 状态机与在途去重

槽位级状态机：

```text
idle -> planning -> confirming -> submitting -> pending -> reconciling
     -> settled | partial | refused
```

- `submitting`：本槽执行令牌建立，按钮禁用；入口角标改「结算中」。
- `pending`：包已发出，等待回执/推送；不回退环、不乐观填满。
- `reconciling`：收到回执或权威推送后重读计数；连续 2 次权威读一致才落 `settled/partial`。
- `settled`：缺口归零，清除角标。
- `partial`：按最新计数重算缺口，保留「缺 N」，不自动重试。
- `refused`：记录首条业务拒绝码/原因，保留原状态与缺口，按槽位静默。

在途令牌（按渠道最小粒度）：

| 渠道 | 令牌 |
|---|---|
| 修复 | 复用 quickRepair 的队列令牌，不另建 |
| 训练 | `buildingId + armyId`（下单）；`buildingId`（整批加速） |
| 合兵 | 源部队实例 id 集合 |
| 雷神 | `type/groupId`（`4184/4186` 同一行 `id`） |

令牌只在权威读确认后清除，不设 TTL；已发未确认的令牌绝不第二枪。

## 5. 对账来源

| 渠道 | 回执/推送 | 落状态 |
|---|---|---|
| 修复 | `10120`、`13006`、`220` 应答 `orderQueues` | quickRepair 既有链路 |
| 训练 | `101` 应答 `{building}`、`180` 应答 `{finishNowNum,num,trainingNum}`、`10118`、`10053`、`10205` | 营地 `curProductNum/productIds`、实例 `state 2→0` |
| 兵卡 | `232` 应答 `{armies}`、`10203`、`10205`、`137`、`10102`（占地回显） | 兵箱库存与落图/入库 |
| 合兵 | `205` 应答 `{res:'suc', armyId, targetId/targetIds}` + `Army_Batch_Merge_Suc` | 规格分布 |
| 雷神 | `4187` 队列、`4184/4186` 应答、`11041 PUSH_HERO_SKILL_TIPS`、`10201/10205` | 特训队列 `list[t].ids`、雷神实例落库、灵巧手臂 `use` |

- 对账以 ACL 计数为准；本地计划数量不参与结算。
- 任一权威读显示目标已满足 → 立即 `settled`，不再为剩余渠道发包。

## 6. 气泡与交互（P5 增量）

- P4 气泡底部「关闭」旁新增「执行」；`use` 行保持只读展示。
- 存在 `limited/blocked` 渠道时，执行按钮文案注明「仅执行可用渠道」。
- 合兵/雷神执行前加一行副作用提示（「将消耗低一级部队 N 个」/「将消耗普通兵 N 个」），不弹第二层确认框。
- 执行中：按钮替换为「结算中…」，行状态逐条更新；关闭气泡不中断执行，入口角标维持「结算中」。
- 失败：行内标拒绝原因（静默，不 toast 连发）；缺口角标保留。
- 目标为 0 / 无缺口 / ACL 未就绪：不出现执行按钮（沿用 P4 点击语义）。

## 7. 失败与降级

| 情形 | 处理 |
|---|---|
| 业务拒绝（如 `param error`） | 停本槽剩余渠道，记首条原因，进入 `refused`；不自动重试 |
| 网络异常/结果未知 | 进入 `reconciling`，先按权威读确认，再决定是否允许用户重试 |
| 部分渠道成功 | `partial`，按最新计数保留缺口；按钮可再次点击（重新计划） |
| 数据未就绪 | 不执行，提示「数据同步中」 |
| quickRepair 未启用 | 修复渠道本就不在 `use` 列表；其余渠道照常 |
| 232 落点/143 折算未验 | 兵卡不执行；训练只用 `101`+`163`，`143/118` 不作为自动执行路径 |

## 8. 测试

单元测试（纯函数 + 注入 fake net）：

1. `exec` 载荷快照：计划 v2 的 `queueIds/buildingIds/armyIds` 与纯函数输入一致。
2. `205` 载荷只含 `state=0` 源实例、单批 ≤50、跨槽保护后数量正确。
3. `163` 道具/金币两种 body 与 `buildingIds` 集合正确；时间池不足 → 不下单。
4. `4184/4186` 载荷与数量上限；灵巧手臂剩余为 0 时只用 `4186`；目标非雷神 → 不出现执行。
5. 单槽单飞：`submitting/pending` 期间重复确认被拒。
6. 业务拒绝：停本槽剩余渠道、状态 `refused`、无重试。
7. 对账：推送后 `settled/partial` 与缺口重算正确。
8. 兵卡暂缓：`232` 渠道即使 `use` 也不执行（或计划阶段直接 `blocked`）。

不做真实发包的自动化测试；执行层用 fake net 断言 cmd/body，再靠真机单渠道录制验收。

## 9. 分阶段验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| P5a | 状态机 + 修复执行委托 quickRepair | 点击确认只触发一次修复批次；重复点击被挡；对账后缺口更新 |
| P5b | 合兵 `205` 单渠道 | 2 个低一级 → 1 个目标；跨槽保护不破；应答后计数正确 |
| P5c | 训练 `101` 精确下单 + `163` 加速 | 免费额度内即时完成；付费批整批即时完成，无慢队列残留；`180` 仅补满营地 |
| P5d | 雷神特训新版 pb `4184/4186` | 仅雷神槽；灵巧手臂日限内即时完成、超出按 82 钻/兵；普通兵扣减正确；成本与数量符合行配置 |
| P6 | 真实录制回归、灰度 | 录制对拍无回归 |

## 10. 待确认决策

| # | 问题 | 建议 |
|---|---|---|
| Q1 | 修复执行是否委托 quickRepair（踢一拍/扩展 execute），而不是战备坞直发维修包 | 委托；扩展能力契约，不复制选队与去重 |
| Q2 | 合兵/雷神执行是否加二次确认 | 不加弹窗，只用行内副作用提示 + 执行按钮；默认渠道仍关闭/仅雷神槽 |
| Q3 | 某渠道业务拒绝后是否继续剩余渠道 | 不继续，整槽进入 `refused`，避免级联误消耗 |
| Q4 | 训练付费段是否允许「分批多次执行」覆盖缺口 | 允许用户再次点击重新计划；单次执行不跨拍拆批 |
| Q5 | 兵卡 `232` 已录但落点未验期间是否保留渠道开关 | 保留配置与只读展示，执行层灰置；落点与仓库容量在真机确认后单独开 |
| Q6 | 执行期间关闭气泡是否中断 | 不中断；执行与 UI 展示解耦，入口角标显示「结算中」 |

## 11. 明确不做（P5 之外）

- 自动补员（无需点击的常驻执行）：P6 之后再议，需全局开关 + 槽位开关双开。
- 雷神置换 `229`：雷神兵同军种换装，总保有量不变，不属于补员，不做执行。
- `232` 兵卡落点自动搜索、`143` 的 amount↔时长折算、`118 SPEED_ARMY`：证据补齐前不执行。
- 跨槽并发执行、队列级重排、失败自动重试与指数退避。

## 12. 实现记录

### 2026-12-11 · P5a（修复执行委托 + 计数对账）

实现面拆成两半，边界即发包权：

| 侧 | 位置 | 内容 |
|---|---|---|
| 能力提供方 | `core/repair` 引擎注册的 `execute()`（经 `core/repair-capability.js`，与 quickRepair feat 启用态无关） | 在飞拍之后串行补跑一拍；`{ok}` 只表示「本拍跑完」，**不保证发包**；20s 未跑完按 `timeout` 返回 |
| 消费方 | `feats/battle/war-dock/troop/index.js`（补员）与 `preset/index.js`（战斗预设）的 `runPlanExec/checkPlanExec` | 单槽 `planExec` 状态机 + 基线计数对账；不发维修包、不复制选队 |

实际口径（与上文设计稿的差异一并注明）：

- **执行按钮**只在计划含 `use` 的修复行（`freeRepair/repairItem/repairGold`）时出现；文案「执行修复」，副标题「仅执行修复渠道，其余仍只试算」。点了执行 ≠ 只执行那几行——委托给 quickRepair 的通用拍，最终批形由其硬闸/去重决定。
- **单槽单飞**：点击即置按钮 `pending`（「结算中…」）并 `planExec={slotId,ref,baseline}`；`openTroopPlan` 对同槽在途计划继续禁用按钮。**未做**入口角标「结算中」——在途状态只在气泡按钮上表达（关闭气泡不中断执行）。
- **对账**：以 `army.states(ref)` 基线为参照，`combat` 上升或 `hurt+hospital` 下降即视为落地 → 关闭计划气泡 + toast「修复已执行，计数按推送更新」；15s 内无变化静默恢复按钮（保留缺口，可重试）；`execute()` 返回 `!ok` 时立即恢复按钮并记 info 日志，不重试。
- **维修能力未就绪**（引擎未加载或游戏依赖未解析）：不置在途，toast「维修能力未就绪，无法执行修复」，计划保持只读。
- `pause()` 清空 `planExec`；执行中的 promise 回来时按 `slotId` 复核，已被清空则直接丢弃。
- 训练/合兵/雷神/兵卡的执行句柄与 `plan v2` 载荷尚未落地，仍按 §9 的 P5b–P5d 推进；修复渠道也因此**不新增**任何发包证据依赖（全部复用 quickRepair 既有链路）。

### 2026-12-12 · 录制核对（P5b/P5c 前置证据）

对账号 15596140531952 的 dashcam 20261212 会话逐条核对，直接影响执行句柄设计：

- **合兵 `205`**：请求体只有 `{armyIds:[…]}`（无目标/数量字段）；实录 55 个同规格实例（源 `30100`、全部 `state=0`），应答 `{res:'suc', src_size:55, armyId:30101, targetIds:28}`；紧随 `10205` 推送 27 个幸存实例就地升级为 `30101`，奇数剩 1 个保持源规格且仍在 `targetIds` 中。
  - 批上限 = `_mergeMaxNum=50`，账号开 `unlimited_merge` 时 1000 → 该录制实发 55 属例外；我们的执行句柄默认按 ≤50 分批，始终安全。
  - 配对由服务器完成：`floor(n/2)` 对升级、奇数留 1 个；**对账用登录/`10205` 计数，不按请求条数**。
  - 源实例资格以源码 `findSameArmyItem` 为准：同 `armyId`、`state=0`、`March==0`、`WarehouseId=='0'`。
- **逐实例加速 `143`**：`{speeds:[{buildingid, armyid}], items:[{itemid:500002, amount:2}]}`，一包一个生产实例；成功回执后 `10205` 推该实例 `state 2→0`。`amount` 与剩余时长的折算未证；执行不走 `143`，只用 `163`。
- **整批加速 `163`**：道具 `{buildingIds:[…], items:[{itemId:500002, itemCount:5}]}`（实录单营地 5 枚）；金币 `{buildingIds,isUseGold:1}` 也已录（金币 22668→22391，营地 `curProductNum→0`）。
- **训练下单**：`101 BUILD_ORDER {id,x,y}` 为单兵下单，应答 `{building:{curProductNum,productIds,proTime,proLastTime}}`；实测 52 次应答 `curProductNum:0`（免费额度即时完成），8 次 `proLastTime:34273`（进入队列）。`180 BATCH_BUILD_ORDER {ids,posList}` 不带数量，应答 `{finishNowNum,num,trainingNum}`，样本 `finishNowNum/trainingNum` 为 50/100、80/135、0/35。
- **兵卡放置**：`232 {armyId,num,posList}` 已录（`num` 含仓库数、`posList` 仅为地图落点，库满时全落地图），配合 `137`（`latticeNum` 62/277）与 `10203/10205` 核对；`posList` 由客户端 `HomeMap.getFreePosFromScreenCenter` 依地图空闲位计算，落点仍需真机确认 → P5 灰置。`230 {armys:[{armyId,x,y}]}` 是多兵种上图另一路径，不在本渠道。
- **雷神特训（新版）**：账号 15596140531952 走 `WeaponLaboratoryMain → ThorArmyProductionPanel`，录到 `4179/4187/4184/4186`。`4184 {id:45211,num:1}` 后 `PUSH_HERO_SKILL_TIPS {all:5,use:1,heroId:123}`，`num:4` 后 `use:5`——即灵巧手臂每日 5 次免费即时完成，5 个雷神兵全部即时入库；随后 `4186 num:1/2` 分别扣 82/164 钻（82 钻/兵）并即时入库。`4177`（队列中加速）未出现；旧版 `1724–1728/11028` 未出现，无需再补，P5d 以新版 pb 为主路径。
- **兵卡落点**：`(13,45)`、`(25,13)` 不是固定点位。`BagBatchPutArmy.getFreePosForMilitaryUnit` 调 `HomeMap.getFreePosFromScreenCenter`：屏幕中心 → 地图格 → `getPosNearBy` 以半径 40 逐圈外扩，取第一个合法锚点，`checkArmyPutEnable` 校验占地。两次放置镜头中心不同，故锚点不同；`232 num=1 + posList 长度 1` 反推仓库空位 `a=0`，全部落地图。`10102` 回显 4 格 = 锚点 + `(x+1,y+1)/(x-1,y+1)/(x,y+2)`，与 2×2 占格公式一致。执行层若要自动放置，必须复刻该搜索并维护地图占用，不能复用录制坐标。
