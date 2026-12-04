// 自动打野 · 面板「已打」跳日归零守卫（离线源码闸）。
// 动机：rollDateIfNeeded 只挂在派发主干（体力闸/名额闸之后），夜间体力低于下限或名额满时
//   feat 停摆，0 点后无人 roll；面板「已打」格若走纯读会整夜显示昨天的旧账
//   （与 core/daily-stats.js「读路径补踢归零」同口径）。今日计数读值 todayText 必须先踢 roll，
//   防重构回退；且 dailyStateLoaded 守卫要在 roll 之前——未读回盘时不得触发日期改写/落盘
//   （alliance-rally formatToday 曾因 UI 路径抢先 roll 踩过 skip-save 误报）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const srcPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../extension/src/feats/player/auto-hunt/index.js',
);

test('auto-hunt todayText 读前踢跳日归零（防 0 点后面板显旧账）', () => {
  const src = readFileSync(srcPath, 'utf8');
  const m = src.match(/function todayText\(key\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'todayText 实现缺失');
  const body = m[0];
  const loadedAt = body.indexOf('dailyStateLoaded');
  const rollAt = body.indexOf('rollDateIfNeeded()');
  assert.ok(
    rollAt >= 0,
    'todayText 必须调 rollDateIfNeeded()（读路径懒式归零，防夜间停摆跨 0 点显旧账）',
  );
  assert.ok(
    loadedAt >= 0 && loadedAt < rollAt,
    'dailyStateLoaded 守卫必须在 roll 之前（未读回盘时不得改写日期/落盘）',
  );
});
