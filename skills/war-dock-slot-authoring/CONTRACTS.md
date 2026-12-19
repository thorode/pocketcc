# 战备坞契约速查

权威原文：`extension/docs/feat-war-dock.md` §4/§6/§7。本文件只做实现时的手边索引；冲突以文档与代码为准。

## 1. 归一化不变量（`war-dock/slots.js`）

`normSlots(v, groups)`：

1. 只收 `kind ∈ {mecha, troop, presetQueue, citySkill, potion, shield}`。
2. `ref > 0`；`kind[:src]:ref` 去重（先到先得）。
3. `shield.src` 归一 `'item'|'skill'`；其它 kind 不保留 `src`。
4. `enabled` 恒 `true`。
5. `target` 仅 troop 保留非负整数，其它 kind 恒 0。
6. `group` 未知/缺失回落首组（默认 `g1/分组1`）。
7. `hotkey` 非法丢弃；同键全坞唯一，先到先得。
8. **不截断数量**；`slots` 为数组（含空数组）即视为已迁移。

`normSlotGroups(v)`：去空/重复 id；空名补「分组 N」；空清单回落默认组。

## 2. itemKey / 投影 key

| kind        | key / itemKey   |
| ----------- | --------------- |
| mecha       | `m<mechaId>`    |
| troop       | `t<armyId>`     |
| presetQueue | `q<编队序号>`   |
| citySkill   | `c<skinId>`     |
| potion      | `p<itemId>`     |
| shield 道具 | `sh<itemId>`    |
| shield 技能 | `sk<cdSkillId>` |

三处必须一致：控制器投影的 `key`、`index.js` 的 `itemKeyOf(slot)`、快捷键 `view.fireSlot(itemKey)`。
新 kind 必须选未占用前缀，并让 `dock/view.js` 的节点缓存/`findItem` 能命中。

## 3. A 类控制器（只读 + 手动）

```js
{
  setCtx(ctx), reset(),
  projectSlot(slot),            // 投影（key/kind/name/iconPath + 状态字段）
  candidates(),                 // 配置页候选行；shield 需带 src
  metaOf(slot),                 // 配置页详情摘要（短句）
  ringOf(slot),                 // {cur, goal, tone:'ok'|'warn'|'bad'|'off'}
  pullIfDue(need), pullNow(),   // 可选：服务器态兜底拉取（TTL 自闸）
  use(m),                       // → Promise<{ok, msg?}>（确认气泡主按钮）
}
```

## 4. B 类控制器（计划/执行）

A 类必需接口之外追加：

```js
{
  beginRefresh(),               // 本轮环境快照（now/列表/编队），refresh 里只取一次
  setView(view),
  openPlan(t, slots),           // 只读试算 → 计划气泡
  runExec(plan, slots),         // 执行（单槽单飞）
  stopExec(),                   // abort：停发新包/唤醒等待，不回滚已发包
  checkExec(),                  // 1s tick 基线对账
}
```

执行对象至少包含：`slotId/ref/target/state/baseline{combat,hurt,hospital}/since/until/abort/progress`。
所有异步回调写状态前核对 `planExec` 身份（slotId 或对象引用）。

## 5. 投影公共字段

`projectSlot` 返回必须含 `kind/key/name/iconPath`；其余按内容：

- mecha：`mechaId/state/marching/cureCd/ringTotal/hpRatio/repairOptions`
- troop：`armyId/combat/hurt/hospital/producing/recast/boxed/target/ready`
- presetQueue：`presetIndex/target/covered/gap/deficient/replacements/heroMissing/marches/marching/iconPaths/ready`
- 道具三兄弟：见 §6

## 6. 道具类投影（`gear/view.js` 统一约定）

`kind/src/name/iconPath/usable/note/effect/actionLabel/status/active/activeEnd/remainSec/durationSec/count/cdEnd/cdSec`

- `activeEnd`/`cdEnd` 为绝对结束时刻，tick 每秒重算；不要缓存剩余秒数。
- `usable=false` 时按钮置灰，原因走 `note`。
- 颜色语义：绿=可用/达标、蓝=生效/出征、橙=冷却/警告、灰=不可用/未知。

## 7. 配置描述符（`index.js` → `dockslots`）

| 项                              | 约定                                                                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `groups()`                      | `[{key,label,items,subs?}]`；item 至少 `{ref,name,iconPath}`，可带 `kind/src/level/meta/type/combat/owned`；`kind` 缺省按类别 key 推断 |
| `groupsKey`                     | `slotGroups`                                                                                                                           |
| `groupList(c)`                  | `normSlotGroups(c.slotGroups)`                                                                                                         |
| `hotkeyConflicts(code)`         | `conflictsOf(code, ['NWorldMap'])`                                                                                                     |
| `metaOf(slot)` / `ringOf(slot)` | 按 kind 分派；未知 kind 返回空/灰环                                                                                                    |
| `mechaList/troopList`           | 旧描述符兼容，新类别不要依赖                                                                                                           |

字段模块不 import ACL/feat；候选、详情、环全部由描述符注入。
新增 kind 同步两处标签：`index.js` `SLOT_KIND_LABEL`、`dockslots.js` `KIND_LABEL`。

## 8. 生命周期挂点（`war-dock/index.js`）

| 时机             | 要做什么（B 类）                 | A 类                     |
| ---------------- | -------------------------------- | ------------------------ |
| `refresh()`      | 投影分派；`mi.hk = formatHotkey` | 投影分派                 |
| `tick()`         | `checkExec()`                    | 需要时 `pullIfDue(need)` |
| `run(ctx)`       | `setCtx(ctx)`、`setView(view)`   | `setCtx(ctx)`            |
| `pause()`        | `reset()`                        | `reset()`                |
| `configure(cfg)` | `setRoutes(...)`（如涉及渠道）   | 无                       |

推送/应答订阅在 `run` 中 `ctx.on.push/ctx.on.resp`，收到即 `refresh`；暂停由 reactor 自动摘除。

## 9. 动作标准速记

1. 点击 = 开气泡；执行 = 主按钮 / `Y`。
2. 执行前重装即时计划（不用旧快照），重验「成本可行 + 加速覆盖 + 容量」。
3. 覆盖不了整批 → 整条渠道放弃；渠道按全局配置顺序试算/执行（无固定置顶）；合兵默认不参与。
4. 单槽单飞；重开气泡只读（进度/报告）；中断只停发。
5. 对账：推送 + 1s 签名 + 15s 基线 + 30s 全量；不乐观填满，部分成功保留「缺 N」。
6. 业务拒绝按槽静默；数据未就绪不显示 `-`/假满环。

## 10. 统一弹层骨架（`dock/view.js` + 各 `<kind>/view.js`）

| 约定     | 要求                                                                                                                                     |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 外壳     | `.pop` 固定 300×430、flex 纵排、`overflow: hidden`；小屏（<420px 或四向放不下）加 `.sheet` 变底部抽屉，上限 `68vh`                       |
| 头部     | 内容从 `<div class="hd"><span class="tt">标题</span>[胶囊]</div>` 起，随后 `.sub`；可选 `.cntline`/`.herowarn`/`.prog`/`.progtxt`        |
| 正文     | 唯一 `<div class="bd">…</div>` 可滚动（`flex:1 1 auto; min-height:0; overflow:auto`）；内部列表不设 `max-height`/滚动                    |
| 底栏     | 固定 `<div class="acts">`：左辅助 `.link`（可选）→ 主按钮 `.ok` + `<kbd class="kbd">Y</kbd>`（可选）→ 最右 `.close`（关闭/取消，无键帽） |
| 状态切换 | 自动/手动、执行中/报告、查看消耗等只换 `.bd` 或按钮文案，不改外高/底栏位置                                                               |
| 事件类名 | 关闭/取消统一 `class="close"`；主按钮由 `popPrimaryByKey` 按 `.ok` / `[data-exec]` / `[data-stop]` / `[data-gear-use]` 分派              |
