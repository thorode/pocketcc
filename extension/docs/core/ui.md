# core/acl/ui.js — 原生 UI 面板开关 / 回退

> 模块路径：`src/core/acl/ui.js`（从 `core/game-api.js` 的 ui 区段按域迁出）。
> 消费方：`feats/system/hotkey/close-popup.js`（Esc）、`feats/system/hotkey/open-bag.js`（B）、`feats/activity/secret-realm/capture.js`（代答后收窗）。

## 1. 职责与边界

- **管什么**：只触发游戏**原生**的开窗 / 关窗 / 回退动作——打开某语义面板、关闭指定面板、关闭当前栈顶弹窗或逐层回退。
- **不管什么**：不改写游戏数据（只读 + 调用红线）；不渲染自有面板（那是 `core/ui/`）；不做 feat 业务编排。
- **对外契约**：全部返回 `{ ok, err?, name? }` 形状。`err` 三态固定：
  - `unavailable` — 游戏符号漂移 / 缺方法，能力不可用；
  - `not_open` / `nothing` — 目标面板不在场（`not_open` 用于 `close`，`nothing` 用于 `closeTop`）；
  - `failed` — 游戏侧调用抛错。

## 2. 设计思路与取舍

核心问题是 **Esc「关闭/回退」到底调哪个 API**。真机探针（邮件三层场景）逐条证伪了看似合理的方案，最终锁定「组件 `close()`」。

- **✅ 采用：`CurrentUIDataInfo` → `CloseUI(descriptor)` 为主，组件 `close()` → 返回键接管者 `Back()` 为回退兜底**
  - 普通弹窗（如活动子页）：`CurrentUIDataInfo` 指向栈顶，`CloseUI` 直接关掉，等价面板 X。
  - 复合容器面板（如邮件）：`CloseUI` 只把子面板从 `DataPool` 摘除，**不触发内部视图切换**（分类视图 → 列表视图）。只有拦到 `CurrentUIDataInfo` 为 null 的兜底路径、按渲染层序取视觉栈顶、调用其脚本组件的 `close()`（+ `closeBtnClick()`），才与游戏内 `<` 回退按钮的**真实调用链**一致。
  - 编队类面板（如出征编队 `NBattleMain`）：**根组件是 `NBattleMainComponent` 而非 `BaseUI`，没有 `close()`**；且面板由非常规入口显示时 `CurrentUIDataInfo` 为 null，`DataPool['NBattleMain']` 却 active。游戏自身返回键由子树 `BattleEmPanel.onKeyDown(KEY.back) → Back()` 接管（源码实证）——`backKeyPanel` 在子树中广度优先找「`onKeyDown` + `Back` 成对」的组件并调 `Back()`，与玩家点 `<` 同源。
  - **去确认框（白名单直关）**：`NBattleMain` 的 `Back()` 对普通出征类型会先弹「是否确认退出战斗？」确认框，而确认按钮回调就是 `CloseUI(BattleMainPanel)`（源码实证）。`closeDirect` 对白名单面板直接走这一步，Esc 一步关闭、不弹确认；descriptor 缺失（符号漂移）时退化回 `backKeyPanel`（仍能关，但带确认框）。
  - 系统确认框（fws `MsgBox`，不入 `DataPool`）：`MsgBox.isMsgBoxShowing()` 为真时先 `clear()` 关它。

- **❌ 否决：`UIManager.LastCloseUI`**
  - 传字符串是空操作（源码内部访问 `e.name`，需传 descriptor 对象）；即便传真 descriptor，也只 `delete LoadingPanel` + 摘 `DataPool`，同样不触发邮件的视图切换。

- **❌ 否决：合成 DOM / Touch 事件点按钮**
  - `cc.Node` 收不到 DOM `keydown`；`dispatchEvent` / `TouchEvent` / `MouseEvent` 合成事件对 Cocos 的 `_touchListener` 全部无效（上一轮会话已逐一验证）。

- **关键取证手法**：给组件的候选方法挂 `console.trace` 钩子（`Object` 包一层 wrap），让用户**手动点一次 `<`**，从调用栈读到真实链是 `close()` → `closeBtnClick()`，据此复刻。

## 3. API 契约

| 方法                              | 签名                                           | 语义                                                                                                                                                                          |
| --------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open(semantic, ...args)`         | 语义名 → `SYM.uiPanels` → `UIDataInfo[member]` | 转发给 `UIManager.OpenUI(descriptor, ...args)`；args 传分页 index / 目标道具等                                                                                                |
| `openBag()`                       | —                                              | `open('bag')` 便捷入口（B 键）                                                                                                                                                |
| `close(semantic)`                 | 语义名                                         | **先验在场**再 `CloseUI(descriptor)`，异常回落 `Close(name)`                                                                                                                  |
| `closeTop()`                      | —                                              | Esc 键：MsgBox 在场先 `clear()`；主路径 `CloseUI(CurrentUIDataInfo)`；兜底按 `siblingIndex` 取栈顶，依次尝试组件 `close()` → 白名单直关 `closeDirect` → 返回键接管者 `Back()` |
| `backPanel(mgr, name)`（私有）    | —                                              | 从 `DataPool[name]` 取节点，找带 `close` 的脚本组件，调 `close()`（有则再 `closeBtnClick()`）                                                                                 |
| `closeDirect(mgr, name)`（私有）  | —                                              | 白名单面板（目前仅 `NBattleMain`）直关：`CloseUI(descriptor)`（= 确认框「确定」按钮回调）；descriptor 取 `UIDataInfo.BattleMainPanel`，缺失时按 `descriptor.name` 反查兜底    |
| `backKeyPanel(mgr, name)`（私有） | —                                              | 从 `DataPool[name]` 子树广度优先找「`onKeyDown` + `Back` 成对」的组件（游戏返回键接管者特征），调 `Back()`；节点预算 1200 防大树                                              |

**`closeTop` 兜底选栈顶的判据**：同一父（PopLayer）下 `getSiblingIndex()` 越大 = 渲染越靠上 = 视觉栈顶。这是 Cocos 兄弟节点的绘制次序，比 DataPool 键序可靠。

## 4. 场景用法

- **Esc 关普通弹窗**：`closeTop()` → `CurrentUIDataInfo` 非空 → `CloseUI` 命中 → `{ok:true, name}`。
- **Esc 从邮件分类视图回列表（层 2 → 层 1）**：`CurrentUIDataInfo` 为 null（子弹窗关闭后游标清空）→ 兜底取 sibIdx 最大者（NMailListPanel）→ `backPanel` 调其组件 `close()` → 视图切回列表，`{ok:true, name:'NMailListPanel'}`。
- **Esc 关整个邮件（层 1 → 关闭）**：只剩 NMailGroupPanel 在场 → 兜底取它 → 组件 `close()` 关掉整个面板。
- **代答限时弹窗后收窗**（capture.js）：`close('pabFeedPopup')` 走 `CloseUI(descriptor)`；**必须先验在场**（见 §6）。

## 5. 数据流与降级

```
closeTop()
  ├─ MsgBox.isMsgBoxShowing() 真 ──────────────→ MsgBox.clear() → {ok:true, name:'MsgBox'}
  ├─ uiMgrClass().Instance() 取不到 ─────────────→ {ok:false, err:'unavailable'}
  ├─ 无 CloseUI 且无 Close ──────────────────────→ {ok:false, err:'unavailable'}
  ├─ CurrentUIDataInfo.name 存在（主路径）
  │    ├─ CloseUI(cur) → 面板仍在场 → backPanel(close) → backKeyPanel(Back) → ok
  │    ├─ CloseUI(cur) → 面板仍在场且两级回退都未命中 → {ok:false, err:'failed'}（诚实失败）
  │    ├─ CloseUI(cur) → 面板已关   → ok
  │    └─ 抛错 → 回落 Close(nm) → 仍抛错 → {err:'failed'}（warn）
  └─ 兜底路径（游标为空、容器面板在场）
       └─ DataPool 取 active 且 sibIdx 最大者 → backPanel(close) → closeDirect(白名单直关) → backKeyPanel(Back)
            ├─ 命中任一回退 → {ok:true, name}
            └─ 都未命中 / 空池 → {ok:false, err:'nothing'}
```

## 6. 坑与边界

- **`CloseUI` 对不在场面板有副作用**：仍会 `EVENT.emit(CLOSEUI)` 并走 `LastCloseUI`（无条件 `delete LoadingPanel[name]`、改写 `CurrentUIDataInfo`）。因此 `close()` 必须**先验在场**再调，判据含「正在异步加载」（`LoadingPanel[name]` 为真）。
- **`CloseUI` / `LastCloseUI` 都不能触发复合面板内部视图切换**——这是本次改造的根因；只有组件 `close()` 走完整回退链。别再用 UIManager 层方法去「回退」邮件类面板。
- **组件 `close()` 需成对补 `closeBtnClick()`**：邮件 `<` 的真实链两步都跑，缺一视图不切。`backPanel` 里对 `closeBtnClick` 做了存在性判断，非邮件面板无此方法时安全跳过。
- **`_components` vs `components`**：Cocos 2.x 该节点只暴露 `_components`，探针/取组件用 `node._components || node.components`。
- **`getSiblingIndex` 判栈顶的前提**是同一父节点下的兄弟；跨父（不同 wrapper）时该值不可比。当前邮件场景两面板同挂 PopLayer，成立。
- **`Back()` 可能弹游戏确认框**（出征编队普通类型：`MsgBox.show` 的取消/确认，确认回调才 `CloseUI(BattleMainPanel)`）——这是游戏返回键的原生行为，不是副作用；下一次 Esc 由第零层 `MsgBox.clear()` 收掉。特殊 `CurBattleData.Type`（CrossPVP 等）下 `Back()` 会重定向打开其他面板，同样属游戏行为。
- **`backKeyPanel` 的「`onKeyDown` + `Back` 成对」双特征是防误调的闸**：普通业务组件即便有同名 `Back` 也没有 `onKeyDown`，不会命中。
- **`MsgBox.clear()` 会清空整个确认框栈**（正常只有当前一个；`close` 需要条目对象，拿不到才用 clear）。
- **出征编队场景实证（2026-12-08）**：`CurrentUIDataInfo=null`、`DataPool['NBattleMain'].active=true`、根组件 `t|CCClass` 无 `close`，Esc 连击三次全部 `no popup to close.`——修复前 closeTop 兜底只因「根组件无 close」空转。
- **`closeDirect` 的白名单是刻意窄的**（仅 `NBattleMain`）：特殊 `CurBattleData.Type`（CrossPVP/护盾选择等）下游戏 `Back()` 有「先开后续面板再关」的重定向，直关会吞掉该流程；普通出征与预设定制的确认回调才是纯 `CloseUI`。进新面板前先核对它的 `Back()` 分支。

## 7. 调试面

- 日志 tag：`GAMEAPI`（`ui.close` / `ui.open` / `ui.closeTop` 的 warn），热键侧 tag `CLOSE_POPUP`。
- 真机探针（控制台直戳，只读）：
  ```js
  var mgr = __require('UIManager').default.Instance();
  mgr.CurrentUIDataInfo; // 主/兜底路径分流
  Object.keys(mgr.DataPool).filter((k) => mgr.DataPool[k] && mgr.DataPool[k].active !== false); // 在场面板
  mgr.DataPool['NMailListPanel'].getSiblingIndex(); // 视觉层序
  ```
- **取证某面板 `<` 的真实调用链**：给组件方法挂 `console.trace` 包装，手动点一次 `<` 读栈。

## 8. 变更记录

- **2026-12**：`closeTop` 新增第零层 `MsgBox.clear()`（确认框优先）与两级回退中的 `backKeyPanel`（子树找 `onKeyDown` + `Back` 组件，模拟游戏返回键）；白名单面板（`NBattleMain`）新增 `closeDirect` 直关通道去掉「确认退出战斗」弹框；主路径「CloseUI 后面板仍在场且回退失败」从谎报 `ok:true` 改为 `{ok:false, err:'failed'}`。修复出征编队 `NBattleMain` 上 Esc「完全没反应」（根组件无 `close`、游标为 null 时兜底空转）。
- **2026-11**：`backPanel` 从 `UIManager.LastCloseUI(name)` 改为「取 `DataPool[name]` 的脚本组件调 `close()` + `closeBtnClick()`」；`closeTop` 兜底路径改为按 `getSiblingIndex` 取视觉栈顶。修复邮件三层场景「层 2 → 层 1 回退无响应」。根因经真机 `console.trace` 钩子取证：UIManager 层 API 只改 DataPool，不触发复合面板内部视图切换。
- **早期**：`ui` 区段从 `core/game-api.js` 按域迁出为 `core/acl/ui.js`（行为零变化）。
