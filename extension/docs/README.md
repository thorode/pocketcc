# extension/docs — 核心 API 设计文档与决策记录

`src/core/` 里的底座模块（battle / march / player / …）承载的是跨 feat 复用的设计决策：数据来源口径、与游戏运行时的边界、降级策略。这些内容既不适合塞进产品级 [README](../README.md)，也不该只活在源码头部注释里（检索性差、版本一挪动就散落）。本目录按「一个核心 API 一篇文档」收拢它们；跳模块的架构级取舍则收在 [`adr/`](adr/)（见下文「决策记录」）。

> 与仓库其他文档的分工：
>
> - 游戏侧反编译源码与逆向台账 — **游戏怎么实现的**（只读分析素材，作者本机目录，不入库）。
> - `.qoder/repowiki/` — 工具**自动生成**的 wiki（会被重生成覆盖，非手写真相）。
> - 本目录 — **pocketcc 自己的 API 怎么设计的、为什么**（决策与取舍的单一真相，随代码演进手工维护）。

## 文档索引

| 文档                                           | 模块                        | 一句话职责                                                                                |
| ---------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------- |
| [core/battle.md](core/battle.md)               | `src/core/battle.js`        | 行军发包载荷构造（三场景：快速/普通/活动派兵）                                            |
| [core/march.md](core/march.md)                 | `src/core/march.js`         | 行军统一抽象（取列表/名额/发撤/生命周期），归一 8 个 feat                                 |
| [core/item.md](core/item.md)                   | `src/core/item.js`          | 物品查询/标识薄工具层（持有量/中文名/奖励解析），收口 4 个 feat                           |
| [core/map.md](core/map.md)                     | `src/core/map.js`           | 世界地图常量真相+三系坐标转换+单窗 901 只读查询底座，收口 map-meta/coord 与 3 处 901 探针 |
| [core/cycle.md](core/cycle.md)                 | `src/core/cycle.js`         | A 原语：电平调和循环驱动器（单飞/合并/绝不停摆），已收口 P0 四 feat                       |
| [core/snapshot-pool.md](core/snapshot-pool.md) | `src/core/snapshot-pool.js` | D 原语：快照观测池（边沿推送即事实、无重放读通道时的入池/键控去重/延迟消耗）              |
| [core/resource.md](core/resource.md)           | `src/core/resource.js`      | 资源田编号真相+只读查询薄底座（groupType/族级天花板/`RESOURCE_MAX_LEVEL`）                |
| [core/world-state.md](core/world-state.md)     | `src/core/world/state.js`   | 世界态归一层（Kind/Place/Phase/Gen），为 `world` 门控与跨服图降级提供单一真相             |
| [core/reactor.md](core/reactor.md)             | `src/core/reactor.js`       | 功能调度中枢：spec 说明书驱动的生命周期装配、门控重算、`ctx.on.*` 退订托管                |
| [core/net.md](core/net.md)                     | `src/core/net.js`           | 网络底座：双通道 hook + 三 bus 命名空间 + promise 发包 + req↔resp reqTime 配对            |
| [core/registry.md](core/registry.md)           | `src/core/registry.js`      | 特征存储与运行时编排：descriptor 聚合 + 配置版本化（version/migrate/strictConfig）        |
| [core/storage.md](core/storage.md)             | `src/core/storage.js`       | UID 隔离存储抽象：双 blob + slot + raw 通道 + 每 blob 串行队列 + 上下文失效降级           |
| [core/ui.md](core/ui.md)                       | `src/core/acl/ui.js`        | 原生 UI 开关/回退：OpenUI/CloseUI 主路 + 组件 `close()` 逐层回退兜底（Esc 关窗/回退）     |

（规划中：core/player.md——后续同类 API 改动时补。）

> 另见：[`feat-控制模式归类.md`](feat-控制模式归类.md) —— 非单篇 API，而是全 feat「控制结构选型」的单一真相（A/B/C/E 四族归类 + 30 秒决策树 + 逐条重构顺序）。
>
> feat 侧协议台账（号段语义 / 闸门常量 / 状态枚举 + 每条判据的实录与反编译出处）也收在本目录，按 feat 一篇：
> [`异能兽培育.md`](异能兽培育.md)（`src/feats/player/beast-breed/index.js`）、
> [`feat-雷达任务.md`](feat-雷达任务.md)（`src/feats/player/radar-task/index.js`）、
> [`feat-战区宝藏.md`](feat-战区宝藏.md)（`src/feats/cq26/excav/index.js`，含「为什么不嗅探地图地块 / 不用 EventCenter」的通道选型取舍）、
> [`feat-霜之密所抢购.md`](feat-霜之密所抢购.md)（`src/feats/cq26/shop/index.js`，含「为何 burst 必须 `gate:false` 裸发 + 本地镜像收敛」「push 与 status 1→2 同秒 ⇒ 无可提前量」的取舍）、
> [`feat-机械制药.md`](feat-机械制药.md)（`src/feats/player/potion-craft/index.js`，制药 lane 单飞排产）、
> [`feat-快速修理.md`](feat-快速修理.md)（引擎 `src/core/repair/` + feat `src/feats/player/quick-repair/index.js`，英雄免费快速修理 + 医院加速，含「只开免费线」灰度用法）、
> [`feat-采集编队解锁.md`](feat-采集编队解锁.md)（`src/feats/player/gather-preset/`，军10 门控的客户端旁路 + 保存本地托管，含服务端「等级不足」实测与数据边界告知）、
> [`feat-war-dock-mecha.md`](feat-war-dock-mecha.md)（`src/feats/battle/war-dock/mecha/`，世界地图内联**战备坞**的机甲部分：圆环表达维修剩余/出征血量，四手段维修确认气泡，三带吸附拖拽（贴边/居中跟随视口）+ 出征机甲点击定位（flyMarch 失败退回 flyTo 目标点）+ 无双额外机甲口径，含未实证项清单）、
> [`feat-war-dock.md`](feat-war-dock.md)（**战备坞唯一权威文档，以 2026-12-16 代码为准**：产品定位与边界、六类槽功能地图、目录与数据流架构、槽位/分组数据模型与迁移、容器交互标准、槽内容契约、只算不发/单槽单飞/硬闸/对账的动作标准，以及新增槽类型的十二步加槽规范；配套 Skill `war-dock-slot-authoring`）、
> [`feat-war-dock-replenish.md`](feat-war-dock-replenish.md)（战备坞兵种补员手段清单与设置规范分析稿：修复/兵卡/训练/合兵/雷神逐项协议、前置、成本与证据分级，含证据缺口与待确认项）、
> [`feat-war-dock-p4.md`](feat-war-dock-p4.md)（战备坞 P4 补员计划与确认框口径与实现说明：输入就绪度、渠道试算、全链路即时硬闸、跨槽保护、计划对象、坞内确认气泡与降级，明确只算不发）、
> [`feat-war-dock-p5.md`](feat-war-dock-p5.md)（战备坞 P5 发包与对账：渠道权限与证据门槛、计划 v2 可执行句柄、单槽单飞状态机、在途令牌、对账来源、分阶段验收与待确认项；**P5a 已落地**——修复执行委托 quickRepair + 计数对账）、
> [`feat-红包自动领取.md`](feat-红包自动领取.md)（`src/feats/activity/red-bag/`，26FEB 联盟红包聊天边沿领取，含「841 无活动实例故不走 hub/9896」的取证状态表）、
> [`feat-假面舞会.md`](feat-假面舞会.md)（`src/feats/activity/mask-dance/`，2026 万圣节基地宝箱领取，含「协议已实证 + 运行时缺口待探针」的取证状态表）、
> [`feat-夺宝奇兵.md`](feat-夺宝奇兵.md)（`src/feats/activity/cs-hunt/`，事件/技能/组队/战斗装配四面板的逐行源码核验与方案定稿）。
>
> [`荒芜冰原-巨熊盛宴.md`](荒芜冰原-巨熊盛宴.md)（CQ26 **BWL 线**「巨熊盛宴」玩法说明，**纯逆向 + 录制实证、未实现 feat**）—— 阶段机（GATHER→FEED→SHOW，22032）+ 融冰 2103 / 小游戏 2129 / 礼盒 2106 / 密礼 2108·22064 / 能量喂养 22044 / **巨熊宝藏**（奖励宝箱 实体 315·2104/2105）逐条协议与实录数值；与采集线（NWL）互斥独立。
>
> [`acl-cq26-荒芜冰原.md`](acl-cq26-荒芜冰原.md)（`src/core/acl/game-data.js` 的 NWL 区段，**待实现**）—— 荒芜冰原 2111~2130 / 22071~22077 字段字典与投影契约，含「一个分区只有一种玩法」「`k` 就是 `wkid`」「`todayCanGatherTime` 是剩余、`todayCollectDuration` 是已用」等判据。
>
> [`feat-荒芜冰原-采集.md`](feat-荒芜冰原-采集.md)（**取证中 / 设计中**）—— 采集区域三腿（采集 2114 / 协助 2116 / 盗采 2115）当前的协议实证、扫描策略与调度设计；字段表指向 [`acl-cq26-荒芜冰原.md`](acl-cq26-荒芜冰原.md)，挑战区域指向 [`荒芜冰原-巨熊盛宴.md`](荒芜冰原-巨熊盛宴.md)。
>
> [`feat-荒芜冰原采集.md`](feat-荒芜冰原采集.md)（**历史稿，已重构**）—— 旧 `cq26WlGather` 的设计定稿：为何一个 feat 三腿合一、`2201→2120→901` 三层扫描的成本口径、三腿谓词与配额、对拍规则表。该实现已重构为 `cq26WlMine`「荒芜冰原矿区」（`src/feats/cq26/wl-mine/`），`legs.*`/`reserveSec`/`recallOnMature`/`speedUp` 全部废弃、配置经 v1→v2→v3 的 `migrate()` 折算，本篇仅作对照留档。

## 决策记录（`adr/`）

跨模块的架构级取舍——那些「后来者会问为什么不是另一种做法」且难以逆转的决定，一篇一个，按序编号，放 [`adr/`](adr/)：

| 编号                                                 | 决定                           | 状态           |
| ---------------------------------------------------- | ------------------------------ | -------------- |
| [ADR-0001](adr/0001-uid-gated-build-distribution.md) | 构建期按 UID 出授权包          | 已被 0002 取代 |
| [ADR-0002](adr/0002-remote-bundle-delivery.md)       | 远程下发 bundle（历史方案）    | superseded     |
| [ADR-0004](adr/0004-remote-config-only.md)           | 固定主程序，远程只发配置 JSON  | accepted       |
| [ADR-0003](adr/0003-release-channels.md)             | 发布通道是版本号之外的独立维度 | accepted       |

与 `core/*.md`「一个 API 一篇」的分工：ADR 记的是**整体形态与有意反转**（为什么承担远程下发风险、为什么通道不能进版本号），API 文档记的是**模块内部的取舍**。新增一篇的格式与「什么时候值得写」见 skill `domain-modeling`。

## 统一模板（八节）

每篇 `<api>.md` 按以下小节组织，无内容的小节写「暂无」而不是删掉，保证跨篇可对读：

1. **职责与边界** — 这个模块管什么、明确不管什么；对外契约（产出物的字段形态等）。
2. **设计思路与取舍** — 为什么这么设计，**含被否决的备选方案与否决理由**。这节是文档的核心价值：代码能表达「是什么」，只有文档适合沉淀「为什么不是别的」。
3. **API 契约** — 方法签名、参数语义（含默认值与极性）、返回值形态。
4. **场景用法** — 以业务场景组织的调用示例，每个场景给出对应的底层语义。
5. **数据流与降级** — 从输入到产出的路径图；首选路径不可用时（符号漂移等）每档降级行为。
6. **坑与边界** — 实证踩过的坑、易误用处、混用风险。
7. **调试面** — 控制台直接可戳的表达式、日志 tag、探针工具。
8. **变更记录** — 追加式，带日期；重大 API 变更（改默认极性、删方法等）必须留痕。

## 维护约定

- **源码头部 JSDoc 与本目录文档同步改**：JSDoc 保留精简版（签名 + 一句话语义），设计思路与取舍的完整版只写在 docs；改 API 不动对应 `.md` 视为改动未完成。
- 文档内引用游戏源码结论时，只写游戏符号与报文实证，不写本机素材路径、文件名与行号（那些文件不入库，链接必死）。
- 事实以代码为准：文档与 `src/core/*.js` 冲突时，先读码核实，再修文档。
