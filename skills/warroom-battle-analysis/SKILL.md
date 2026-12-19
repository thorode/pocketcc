---
name: warroom-battle-analysis
description: 用 warroom（SQLite + 原始战报 JSON）深度分析 Top War 战报并产出中文 Markdown/PNG 报告。当用户要求分析某场战报（reportId）、对比双方核心差距、核对英雄技能与面板加成构成、拆解逐回合伤害/持续状态层数、分析增益与负面效果、给指定昵称玩家提建议，或要求把结论渲染成图片时使用。
---

# warroom 战报深度分析

## 交付原则

- 报告固定按「核心结论 → 给目标玩家的建议 → 一、核心差距 → 二、逐回合技能与增益贡献 → 三、特殊效果与负面效果全表」排序；用户明确要求结论和建议放最前。
- 先确认用户说的昵称对应哪一方（攻方 / 守方）及其游戏内昵称；页面标题写双方真实昵称与 uid，建议标题直接用用户称呼（如「给米粥的建议」），不要保留「如果某人是攻方」这类干扰性附注。
- 全文只出现游戏内正式名称、英雄名、技能名、魔石名与中文属性名；禁止把内部码（`buff_xxx`、`trace:*`、`type178`、技能 id）或英文枚举直接留给读者。
- 数值单位统一声明（本体系常用「万亿」）；百分比按游戏显示口径。所有数字必须由当前战报重新查询，禁止沿用旧报告或记忆中的数值。
- Markdown 渲染成图片后检查正文无残留 `###`、`**`、`#` 等控制符和内部 ID；脚本渲染后必须做这一步。

## 数据入口

在 `warroom/` 目录下操作：

- SQLite：`data/warroom.db`（主要表：`buff_effects`、`battle_events`、`dict_entries`、`reports`、`sides`、`side_players`、`side_units`、`damage_sources`）。
- 原始战报：`data/raw/<reportId 前 4 位>/<reportId>.json`（`battle.attacker` / `battle.defender`，玩家字段在 `players[0]`：`effectBuffs`、`traceEffectBuffs`、`heroList`、`newArmyEquips`、`armyEquips`、`formationV2`、`enigmas` 等）。
- 产物：`analysis/<reportId>-analysis.md` 与 `analysis/<reportId>-analysis.png`（`analysis/` 被 `.gitignore` 忽略）。
- 分析前先读 `warroom/src/html/data.js`、`attrs.js`、`ctx.js` 确认当前分源/解名口径；数据细节与 SQL 模板见 `references/data-and-queries.md`。

## 分析流程

### 1. 战局概览与回合桶

- 取总伤害、双方每回合直伤/持续伤害、回合末剩余战力、存活部队数与胜负，先回答「差多少、哪回合崩的」。
- `battle_events` 没有 `side` 和 `round` 列：按 `source` 前缀判阵营（攻方 10001–10388 段、守方 50001+ 段，先抽样确认），回合边界按 `idx` 顺序与事件结构切分（`t` 是事件类型码，不是回合；`tl` 是拍时间戳，不是增益数值）。不要凭记忆硬编码回合范围，遇到新战报先核对边界。

### 2. 面板与英雄技能加成归因

- 从 `buff_effects` 按 `source_view` / 属性分组汇总，区分「陆军」与「全部单位」口径；`trace:*` 是服务端总账，和细分配置视图（如 `mecha_chip`/`mecha_skill` 与 `trace:MECHA`）不能重复相加。
- 拆出英雄技能对攻击/生命的贡献：包括未上阵英雄的全局被动；把每一条追到具体英雄与技能名（`trace:HERO_SKILL` + `dict_entries` 的 `table:effect_buff` / `hero_skill` / `locale`）。
- 同时检查静态特殊属性：会心、闪避、命中、攻速、开场护盾、初始护盾、伤害加深/减免、防御、元素增强/抗性、英雄护盾效果、出征上限等，标明哪些对称、哪些是真实差距。

### 3. 技能与觉醒被动解码

- 主动技能、觉醒技能、装备魔石与全局被动都要解码完整文案和参数：`effect_buff.string` 去 `locale` 取文案，`para` 数组按占位符填充；`hero_skill_key_id` 里的 `<id=200>`/`<id=201>` 等指向参数下标。
- 区分「双方同名同数值」与「数值/触发/覆盖不同」：上阵组合相同时先确认开局增益基数是否对称，再把差距归因到触发次数、存活部队、装备强化与负面状态覆盖。
- 统计主动技能实际触发次数时排除开局给每个单位挂被动的 9 次判定；逐回合统计每个技能链的直伤、持续伤害与平均每次触发伤害。

### 4. 逐回合持续状态与负面效果

- 动态施加/移除/结算从 `battle_events` 取：`ADDMUTIBUFFS` 的 `source` 是施法方，`targets`/`nums` 是目标与层数；`RemoveSkillBuff.source` 是携带者不是施加者；`sustained_buff` 不是秒数/拍数。
- 持续状态按机制归族，不要按技能名当互不相干的伤害：例如超视制导、谐振、磁化脉冲、磁暴箭雨、装备磁场都属于同一【磁暴】家族，应按「每回合新施加层数 / 总层数 × 每层折算伤害」拆解。
- 负面效果逐项核对：低攻击类（【虚弱】）、回合末结算类（【磁暴】）、控制类（【缴械】）、【点燃】等；场中没有出现的状态要明确写「本场未出现」，同时说明对应减伤被动实际只对哪些状态生效。
- 用「层数」和「每层折算伤害」双视角解释滚雪球：层数领先不等于伤害领先，还要结合攻击/生命底子、减伤、目标减员和虚弱压制。

### 5. 特殊效果增益

- 单列开局主动技能特殊增益（【生命增强】【攻击增强】【铁壁】【部队伤害减免】等），核对双方基数和持续回合。
- 单列装备魔石效果（伤害加深/减免、增伤强化、追加铁壁、【虚弱】/【磁暴】施加等），同时列双方件数与数值版本；不要只看面板，注意隐藏的开场控制装备、支援技能和魔石强化。
- 把静态账面优势与动态战斗结果对比，明确指出哪方账面更强、哪方实际打得更疼，以及差异发生在哪一回合。

### 6. 建议与报告落地

- 建议按优先级给可执行路径：全局被动/技能补齐 → 面板底盘 → 保住关键触发链与存活 → 针对某回合爆发的抗性/装备调整。
- 建议绑定战报证据（具体技能名、件数、层数、回合），避免空泛；结论在前，详细表格在后。
- 写完后渲染并校验：

```bash
cd /path/to/pocketcc/warroom
node ../skills/warroom-battle-analysis/scripts/render_md.mjs \
  analysis/<id>-analysis.md /tmp/<id>-analysis.html
node ../skills/warroom-battle-analysis/scripts/screenshot.mjs \
  /tmp/<id>-analysis.html analysis/<id>-analysis.png
```

渲染后检查 HTML 纯文本是否存在 Markdown 控制符或内部 ID；若残留则先修 Markdown 再重新渲染。

## 口径与常见坑

- `buff_effects.value_type=10000` 时 `raw_value / 100` 才是百分比；`category=1` 是静态编配。
- 静态 `buff_effects` 没有回合维度；回合/动态状态只能从 `battle_events` 与原始 JSON 取。
- 战报显示名与内部枚举不一致：`trace:MATERIAL`（来源码 26、`newArmyEquips`）在游戏里的正式名称是 **兵种装备**，绝不能写成「材料」；「强化部件」「兵种装备」「英雄装备/魔石」是不同系统，按 `warroom/src/html/data.js` 与游戏 locale 核对后再写。
- 不要把旧报告的概数直接复用：本次口径曾出现攻击/生命合计、坚不可破追加比例、来源清单与实际字典不一致的情况，必须重新按当前库核算。
- 双方数据可能一侧有而另一侧没有（隐藏支援技能、专属魔石、开场缴械）；汇总表要显式列 0 或「无」，不能省略。
- 图片样式脚本依赖 macOS 的 Google Chrome 与 Node 24+；脚本参数为 `mdPath htmlPath` 与 `htmlPath pngPath`。

## Resources

- `references/data-and-queries.md`：表结构、查询模板、症状排查清单与本次战报验证过的口径。
- `scripts/render_md.mjs`：Markdown → 单文件 HTML（支持标题/表格/引用/列表/粗体/行内代码/hr/footer）。
- `scripts/screenshot.mjs`：Headless Chrome 全页 PNG 截图（1240 宽、DPR 2）。
