// 自动打野 · 战锤等级区间来源闸（离线源码闸）。
// 动机：战锤（group 44）在 MONSTER_GROUP.search_level 为空，曾把下限退化成 min=max=服务端上限（80），
//   导致面板只能选 80、选不到官方客户端集结搜索的 10–80 档位。官方口径（反编译实证）：
//   上限 = 10*floor(min(1029.level, 账号等级)/10)（auto_hunt 表 level_limit=1）；
//   下限 = search_level 首段，缺失时用客户端固定下限 10（集结搜索 _minLevel=10，按 10 级一档）；
//   1029 的 rsMinLevel 属资源搜索，不能拿来当战锤下限。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../extension/src/feats/player/auto-hunt/index.js',
  ),
  'utf8',
);

const fn = src.match(/function ensureHammerBounds\(groupType, force\) \{[\s\S]*?\n\}/);

test('战锤区间：上限按 1029 level 与账号等级较小值向下取整到 10 的倍数', () => {
  assert.ok(fn, 'ensureHammerBounds 实现缺失');
  assert.match(src, /const HAMMER_LEVEL_STEP = 10/);
  assert.match(fn[0], /var lv = gameData\.level\(\)/);
  assert.match(fn[0], /var base = lv > 0 && raw > lv \? lv : raw/);
  assert.match(fn[0], /var max = HAMMER_LEVEL_STEP \* Math\.floor\(base \/ HAMMER_LEVEL_STEP\)/);
});

test('战锤区间：下限缺失时回落官方客户端下限 10，不塌成 min=max=上限', () => {
  assert.ok(fn, 'ensureHammerBounds 实现缺失');
  assert.match(src, /const HAMMER_MIN_LEVEL = 10/);
  assert.match(fn[0], /if \(!\(lo > 0\)\) lo = HAMMER_MIN_LEVEL;/);
  assert.doesNotMatch(fn[0], /lo = max;\s*\/\/ 下限不可得/);
  assert.match(fn[0], /step: HAMMER_LEVEL_STEP/);
});
