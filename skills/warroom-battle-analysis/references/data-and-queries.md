# warroom 数据与查询模板

## 关键表

### buff_effects（静态开局编配，无回合维度）

`report_id, side('att'|'def'), player_seq, source_view, seq, item_ref, attr_slot, buff_id, name, raw_value, value_type, category, type, target, para_type1, para1, dict_version`

```sql
-- 某方按来源视图看条目数
SELECT source_view, COUNT(*) FROM buff_effects
WHERE report_id = :rid AND side = :side
GROUP BY source_view ORDER BY COUNT(*) DESC;

-- 百分比数值（value_type=10000 时 /100）
SELECT side, source_view, name, raw_value / 100.0 AS pct
FROM buff_effects
WHERE report_id = :rid AND value_type = 10000
  AND name LIKE '%攻击加成%';
```

`source_view` 常见值：`hero_equip`、`hero_equip_stone`、`hero_talent`、`mecha_chip`、`mecha_skill`、`enigma_beast`、`enigma_field`、`skin_effect`、`decoration_*`、`trace:HERO_SKILL`、`trace:HERO_EQUIP`、`trace:MECHA`、`trace:MATERIAL`、`trace:ARMY_EQUIP` 等。

**分源口径**：`trace:*` 是服务端总账（原始 JSON `traceEffectBuffs` 的 `{val, s, id}`），细分配置视图是拆分项；同一模块只取一套求和，避免重复计数。来源码 `s` 定义见 `warroom/src/buff-source.js` 与游戏 `BattleBuffCommon.js`。

**来源名纠错**：来源码 26 / `trace:MATERIAL` / 玩家字段 `newArmyEquips` 的正式名称是 **兵种装备**（客户端 `ArmyEquipNew028|兵种装备`），不是「材料」；游戏中「强化部件」是旧 `armyEquips` 系统，两者不可混称。

### battle_events（逐回合动态事件）

`report_id, idx, t, source, target, val, self_val, power, skill, hero, buff_id, tl, raw, kind, outcome, act_type, e_type, e_value, old_hit, trigger_type, ev_id, targets, nums, buff_src, buff_name, buff_type, buff_is_minus, buff_target, buff_value_type, buff_sustained, buff_debuff_time, skill_name, hero_name`

- **没有 `side`**：按 `source` 前缀推断，攻方 10001–10388、守方 50001+（新战报先抽样确认边界）。
- **没有 `round`**：按 `idx` 顺序结合原始 `battle.process` 的回合边界切分；`t` 是事件类型码，不是回合。
- `tl` 是 1.2s 结算拍时间戳，不是增益数值。
- `ADDMUTIBUFFS`：`source` 是施法方；`targets` 为目标、`nums` 为层数。
- `RemoveSkillBuff.source` 是携带者（buff 从谁身上消失），不是施加者。
- `sustained_buff` 不能当秒数，只作配置原值记录；逐回合覆盖以实际施加/移除事件为准。

```sql
-- 事件种类与阵营分布（先摸清编码）
SELECT kind, COUNT(*) c FROM battle_events
WHERE report_id = :rid GROUP BY kind ORDER BY c DESC;

-- 按 idx 桶统计施加层数（把 CASE 替换为核对后的回合边界）
SELECT CASE WHEN idx < :r2 THEN 1 WHEN idx < :r3 THEN 2 WHEN idx < :r4 THEN 3 ELSE 4 END AS round,
       SUM(CASE WHEN CAST(source AS INTEGER) < 50000 THEN 1 ELSE 0 END) AS att_events,
       SUM(CASE WHEN CAST(source AS INTEGER) >= 50000 THEN 1 ELSE 0 END) AS def_events
FROM battle_events
WHERE report_id = :rid AND kind = 'ADDMUTIBUFFS'
GROUP BY 1 ORDER BY 1;
```

长期表按 `kind`/`buff_id` 有索引；大表查询务必带 `report_id`。若发现缺失语义列，检查库版本并运行 `node cli.js parse`。

### dict_entries（字典与本地化）

`dict_version, category, key, value`；`category` 形如 `locale`、`table:effect_buff`、`table:hero`、`table:hero_awakening_skill`、`table:army_equip`、`table:item`。`value` 是 JSON 字符串（个别 locale 值为纯文本，解析时用 try/catch 兼容）。

```sql
-- 查本地化中文
SELECT value FROM dict_entries
WHERE category = 'locale' AND key = :localeKey;

-- 查 buff 名称文案键
SELECT key, json_extract(value, '$.string') AS locale_key, value
FROM dict_entries WHERE category = 'table:effect_buff' AND key = :buffId;
```

技能文案里的 `{0}`/`{1}` 用 `para` 数组填充；`hero_skill_key_id` 的 `<id=200>` 取 `para[0]`，`<id=201>` 取 `para[1]`，再按 `value_type` 换算百分比（本体系常见除 100，最终以文案显示为准）。

## 原始 JSON 常用路径

- 侧信息：`battle.attacker` / `battle.defender`
- 玩家：`battle.<side>.players[0]`
  - `effectBuffs`、`traceEffectBuffs`（`{val,s,id}`）
  - `heroList`（上阵英雄、技能等级、觉醒等级、专属）
  - `newArmyEquips.equips[] {eid,pos,suit}`（兵种装备，eid 910xxx 等）
  - `armyEquips[] {itemId,pos,armyType}`（旧强化部件）
  - `effectDecorations`、`effectSkins`、`formationV2`、`enigmas`、`mechas2`
- 事件日志在 `battle.process` 或解析后的 `battle_events.raw`；回合结束/存活快照按 `battle_events` 的 power 快照或 `side_units` 对账。

## 症状 → 查法

| 症状 | 检查 |
|---|---|
| 面板加成差很多 | 先分「英雄技能 / 兵种装备 / 装饰 / 英雄装备 / 军阵 / 皮肤 / 异能兽 / 异能领域」；勾出未上阵英雄的全局被动 |
| 技能单次伤害差 1.5–2 倍 | 核对攻击加成「1+合计」倍率、生命加成倍率、伤害加深/减免、目标减员 |
| 某回合突然崩盘 | 该回合主动技能触发次数、新施加持续状态层数、新施加【虚弱】层数、存活单位与铁壁追加轮 |
| 持续伤害占比高 | 按来源视图/技能拆每回合层数、总层数、每层折算伤害；检查是否同属【磁暴】家族 |
| 账面减免高却被打穿 | 检查隐藏增益（开场减伤/支援技能/专属魔石）、负面状态覆盖、是否一方被【缴械】或【虚弱】 |
| 报告图片有 `###` 或英文码 | 修 Markdown → 重跑 `scripts/render_md.mjs` 与 `scripts/screenshot.mjs` → 检查 HTML 纯文本 |

## 本报告验证过的口径（示例报告 4976432253105215495）

- 攻方 宝总 `756102735886`，守方 書院🔥米粥 `14387088953406`；双方上阵 5 星萨拉/罗尔/艾拉。
- 主动技能 10169 超视制导（+50.66%【生命增强】整场、42.66% 4 连击、2–3 目标 40%【磁暴】）；10170 火焰咆哮（+25.98%【铁壁】、3 连击 132.48%）；10174 磁暴箭雨（+99.81%【攻击增强】整场、4 连击 58.61%、引爆【磁暴】）。
- 觉醒被动：谐振（追加【磁暴】、我方【磁暴】/【点燃】伤害 -25%）、磁化脉冲（【磁暴】伤害 +40%、额外 1 层【磁暴】）、猎杀之影（【磁暴】效果 +50%、有【铁壁】时萨拉额外释放 1 次 50% 伤害、每轮最多 3 次）。
- 本场【磁暴】家族来源：超视制导、谐振、磁化脉冲、磁暴箭雨、装备磁场 400111、守方专属磁场 4001111；未出现【点燃】；出现【缴械】（脉冲干扰器 910035）与【虚弱】（冲击 400110/振荡 400115）。
- 铁壁实际覆盖：第 1 回合施加保留到第 2 回合末，第 3 回合由坚不可破追加 1 轮（追加为原效果 22% 攻 / 15% 守）。
- 静态特殊属性：守方强在开场护盾、英雄护盾效果 +10%、防御、伤害加深；攻方强在伤害减免、陆军元素抗性、英雄技能攻击/生命倍率；会心/闪避/命中/攻速基本对称。
