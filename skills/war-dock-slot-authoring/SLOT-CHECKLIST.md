# 战备坞加槽检查清单

配套：`extension/docs/feat-war-dock.md` §8、`CONTRACTS.md`。
用法：逐项勾选；跳过项写明原因。路径均相对 `extension/src/feats/battle/war-dock/` 或 `extension/src/`。

## 0. 决策

- [ ] 槽内容的唯一标识符（`ref`）已确定：实体 id / 规格 id / 编队序号 / 技能 id。
- [ ] 动作边界已定：只读展示（A 类）/ 手动确认（A 类 + `use`）/ 计划→执行（B 类）。
- [ ] 数据来源已定：现有 ACL 投影 / 推送 / 需新拉取。需要新协议时证据（源码锚点或 dashcam 录制）已找到。
- [ ] 证据不足的路径明确降级为只读；不按经验写死协议字段。

## 1. 词汇表与标签

- [ ] `war-dock/slots.js` `normSlots` 的 kind 白名单已加入新 kind（否则读盘即丢）。
- [ ] `war-dock/index.js` `SLOT_KIND_LABEL` 已加中文名（快捷键标签用）。
- [ ] `core/ui/field-types/dockslots.js` `KIND_LABEL` 已加中文名（配置页用）。

## 2. 数据源（ACL）

- [ ] 只读投影放 `core/acl/**`（或复用现有 ACL），feat 内零 `game.get`、零符号链字面量。
- [ ] 如需新游戏符号，先写进 ACL；reactor `symbols` 是否需要追加已确认。
- [ ] 计数/状态口径有游戏源码或录制依据（写进文档 §10 或证据稿）。

## 3. 控制器

- [ ] 新建 `war-dock/<kind>/index.js`，导出 `create<Kind>(options)`。
- [ ] A 类实现：`setCtx/reset/projectSlot/candidates/metaOf/ringOf`；可选手动 `use`、`pullIfDue`。
- [ ] B 类追加：`beginRefresh/setView/openPlan/runExec/stopExec/checkExec`。
- [ ] 控制器不 import 其它 feat；共享数学放 `core/`；维修执行只走 `core/repair-capability`。
- [ ] 拉取有 TTL 自闸（如 30s），不在每个槽重复拉。

## 4. 装配（`war-dock/index.js`）

- [ ] `create<Kind>` 实例化并注入 `{ refresh }`（及必要依赖）。
- [ ] `refresh()` 增加 kind 分支，调用 `projectSlot`；返回空对象时槽自然跳过。
- [ ] `itemKeyOf(slot)` 增加前缀映射；前缀未被占用。
- [ ] `tick()`：A 类需要拉取时挂 `pullIfDue`；B 类挂 `checkExec` 并确认执行后签名能触发 refresh。
- [ ] `run(ctx)`：`setCtx`，B 类再 `setView`；订阅必要推送/应答，收到即 `refresh`。
- [ ] `pause()`：`reset()`（清定时器/回调/在途对象）。
- [ ] `configure(cfg)`：如涉及渠道/路线，调用对应 `setRoutes`。

## 5. 坞内视图

- [ ] 新建/复用 `<kind>/view.js`：环、角标、气泡 HTML；A 类道具优先复用 `gear/view.js`。
- [ ] `dock/view.js` 三处分派可达：`itemAria`、`applyRing`（或等价渲染段）、`activateItem`（点击分流）。
- [ ] 颜色/文案语义符合 §6.4；倒计时按绝对结束时刻每秒重算。
- [ ] 图标容器 `draggable="false"`；图标失败有首字占位与退避重试。
- [ ] 数据未就绪时中性环 + 空角标，不显示 `-`/假满环。

## 6. 气泡

- [ ] 使用现有单一气泡通道（互斥：维修确认/计划/多队列/道具），不新起浮层。
- [ ] 复用战备坞统一弹层骨架（`feat-war-dock.md` §5.5）：内容输出 `<div class="hd">` 固定头部 + 唯一可滚动 `<div class="bd">` 正文 + `<div class="acts">` 固定底栏；不自定义宽度/高度/内部列表滚动（`.bd` 内列表不设 `max-height`）。
- [ ] 底栏顺序统一：左辅助链接（如有）→ 主按钮（金色 `.ok` + `<kbd class="kbd">Y</kbd>`，可无）→ 最右关闭/取消（`class="close"`，不带键帽）；状态切换只换 `.bd`/文案，不移动底栏。
- [ ] 关闭路径齐全：点图标、点外部（执行中除外）、Esc、槽消失/目标变更/整坞隐藏。
- [ ] 主按钮可被 `Y/Enter` 触发；在途置灰时消费按键但不动作。
- [ ] 投影刷新时原位更新；目标/槽失效即关闭（旧快照过期）。
- [ ] `use()` 失败：保留气泡 + toast 原因；成功关闭；抛错按失败处理。

## 7. 配置与候选

- [ ] `dockGroups()` 增加类别（`{key,label,items,subs?}`）；item 带 `kind/ref/name/iconPath`，shield 带 `src`。
- [ ] 描述符 `metaOf/ringOf` 增加 kind 分派；`groupsKey` 仍为 `slotGroups`。
- [ ] 添加器去重 `kind:src:ref` 正确；已占用项置灰；默认 target 规则正确（troop=当前可战，其它=0）。
- [ ] 名称/图标不落盘，始终从候选索引解析。
- [ ] 新 kind 不引入槽位数量上限；不截断存量。

## 8. 快捷键

- [ ] 无需新增绑定代码；确认 `itemKeyOf` 与投影 key 一致。
- [ ] 快捷键 label 使用 `SLOT_KIND_LABEL + ref`，能区分同类多槽。
- [ ] 在面板展开/整坞隐藏/遮挡/目标槽不在场时 `fireSlot` 返回 `false` 透传。

## 9. 动作（B 类必查）

- [ ] 点击只开计划气泡；执行只走主按钮/`Y`。
- [ ] 执行前重装即时计划，重验成本/加速覆盖/容量；覆盖不了整批整条放弃。
- [ ] 渠道按全局配置顺序试算/执行（无固定置顶）；合兵默认不参与；渠道仅全局。
- [ ] 单槽单飞：有在途时重开只读（进度/报告），不出现第二个执行按钮。
- [ ] 异步回调写状态前核对在途身份；`stopExec` 只 abort 不回滚。
- [ ] 基线对账（15s）+ 推送/1s 签名/30s 全量；不乐观填满，部分成功保留「缺 N」。
- [ ] 报告气泡保持打开只更新结论；用户关闭则静默。

## 10. 协议

- [ ] 新 cmd 收进 `war-dock/constants.js`（只收 cmd 与报文键）。
- [ ] 协议注册表按 cmd 升序追加，归属通道正确；`tests/protocol-registry.test.js` 通过。
- [ ] V1 JSON / PBV1 / PBV2 未混用；载荷与源码/录制一致。
- [ ] 新推送/应答在 `run` 订阅后能触发对应控制器刷新。

## 11. 测试

- [ ] `tests/feats/war-dock-slots.test.js`：新 kind 的归一化（合法/未知/去重/分组回落/热键）。
- [ ] 新控制器单测：投影字段、环/角标边界（0/超 100%/未就绪）、`use` 或 `openPlan` 分支。
- [ ] 气泡/快捷键测试（如新增点击分流）：互斥、Esc/Y、执行中不关闭。
- [ ] B 类：硬闸拦截、单飞、超时、部分成功对账各一条。
- [ ] 复用测试桩，不新增游戏全局依赖；纯函数优先。

## 12. 文档与闸门

- [ ] 更新 `extension/docs/feat-war-dock.md` §2 功能地图（环/角标/点击/自动能力）。
- [ ] 证据缺口/风险写入 §10；新协议证据出处写清。
- [ ] `npm run lint && npm run arch && npm test && npm run build` 全绿。
- [ ] 改字段渲染/CSS：`npm run ui-snapshot`，必要时 `npm run ui-snapshot:baseline`；`npm run ui-audit` 320/360 0 FAIL。
- [ ] 无法真机验证的项在交付说明中标注「未验证」，不写成已通过。

## 验收矩阵（摘自文档 §8.4）

1. 添加/移除/换组/排序/快捷键保存后，坞内顺序与配置一致。
2. 0 槽、遮挡、数据未就绪三种状态表现正确。
3. 点击分流、气泡互斥、Esc/Y、外部点击、执行中不关闭。
4. 快捷键透传条件正确。
5. A 类成功/拒绝/抛错三条路径；不自动重发。
6. B 类硬闸/单飞/中断/超时/部分成功对账。
7. 320/360 宽度不重叠、气泡为底部抽屉。
