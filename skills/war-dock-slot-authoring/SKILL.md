---
name: war-dock-slot-authoring
description: 战备坞（world 地图通用坞槽，feat id warDock / src/feats/battle/war-dock）新增槽类型与改槽交互/动作的规范指引。覆盖槽位词表与归一化、内容控制器契约（projectSlot/ringOf/metaOf/candidates/use 或计划执行）、坞内环/角标/气泡、快捷键与 itemKey、dockslots 配置注入、只算不发/单槽单飞/硬闸/对账动作标准、迁移与测试闸门。当用户提到给战备坞加槽、新增槽类型、接入坞槽、改坞槽交互或动作、war-dock、warDock 时使用。
---

# 战备坞加槽规范

权威文档：`extension/docs/feat-war-dock.md`（以代码为准）。本 Skill 是它的执行版：先读文档，再照清单改。

## 何时使用

- 给战备坞新增一类槽（新 kind），或把现有游戏能力接进坞槽。
- 修改坞槽的点击分流、气泡、快捷键、环/角标语义。
- 给坞槽接计划/执行/对账（B 类内容）。

不适用：只改配色/文案微调（直接改对应 `view.js`）；改战备坞之外的 feat。

## 工作流

### 1. 读文档（必读章节）

`extension/docs/feat-war-dock.md`：

- §5 交互标准（容器行为，不可绕过）
- §6 槽内容契约（A 类/B 类接口、key 规则、道具字段、配置描述符）
- §7 动作标准（只算不发、硬闸、单飞、对账、错误口径）
- §8 加槽规范（十二步清单 + 验收矩阵）

### 2. 找参照实现（读全，不只看片段）

| 新槽形态 | 参照 |
| --- | --- |
| 只读 + 手动使用（道具/技能类） | `war-dock/cityskill/`、`war-dock/potion/`、`war-dock/shield/` + `war-dock/gear/view.js` |
| 只读 + 补员计划 + 执行对账 | `war-dock/troop/`（plan/、exec/、checkExec） |
| 计划执行 + 匹配模型 | `war-dock/preset/`（model.js、复用 troop 引擎） |
| 既有实体投影 + 多状态环 | `war-dock/mecha/`（状态环、行军账本、四手段） |

同时读 `war-dock/index.js` 的装配段（refresh 分派、itemKeyOf、dockGroups、字段描述符、run/pause）与 `war-dock/slots.js`。

### 3. 按清单落地

逐项完成 `SLOT-CHECKLIST.md`；接口签名与字段看 `CONTRACTS.md`。任何一步跳过都要在最终说明里写明原因。

### 4. 验证

```bash
npm run lint && npm run arch && npm test
npm run build
# 改动 dockslots 渲染/CSS 时：
npm run ui-snapshot && npm run ui-audit
```

再按文档 §8.4 验收矩阵逐条自查；无法真机验证的项要明确说明「未验证」。

## 硬性红线

1. **feat id / 菜单 ID 用 `warDock`；存储键与几何键保留历史值**（`pocketcc.feat.mechaDock` / `pocketcc.mechaDock.geom`）。改存储键 = 全量用户配置丢失。
2. **读盘不截断**。`normSlots` 只修不删；上限只拦配置页「添加」；旧 kind 行为不得改变。
3. **容器不写业务分支**。`dock/` 不认识具体 kind；内容差异留在 `<kind>/`，通过投影字段与回调接入。
4. **key 三处一致**：`projectSlot().key` = `itemKeyOf(slot)` = `fireSlot` 使用的 itemKey；新 kind 用未占用前缀。
5. **图标 `draggable="false"`**。含配置页缩略图；否则原生拖拽打断 pointer 事件流。
6. **只算不发**。点击只开气泡；执行只走主按钮/`Y`；执行前重装即时计划并重验硬闸，绝不发慢队列。
7. **单槽单飞 + 在途令牌**。异步回调写状态前核对 `planExec` 身份；中断只停发不回滚。
8. **道具类只手动**。技能/药剂/护盾永不自动释放；`use()` 失败保留气泡并提示。
9. **协议先注册**。新 cmd 进 `constants.js` 并按 cmd 升序追加注册表，过 `tests/protocol-registry.test.js`；V1/PBV1/PBV2 不混用。
10. **ACL 边界**。游戏符号只在 `core/acl/**`；feat 内不得 `game.get` 或裸写符号链；feat 间不互相 import。

## 交付要求

- 说明新增/修改的文件清单，以及每步清单的完成情况。
- 列出新增单测与闸门结果；UI 改动注明是否在 320/360 两档验证。
- 存在证据缺口或未真机验证的路径时，显式标注「只读/未验证」，不得按经验写死协议。
- 同步更新 `extension/docs/feat-war-dock.md` §2 功能地图与该 kind 的证据/风险条目。
