// core/resource.js 双轴映射单测（fieldGroupOf / familyOfFieldGroup）：
// 面板家族码（1 油/5 粮/7 金/16 雷神）与田组码 floor(itemId/100)（1 金/5 油/7 粮/16 雷神）
// 在金/油/粮三族完全错位，历史 bug：把面板码直接当组码扫 RESOURCE 表，「粮食」任务派兵去采了石油田
// （实录：family=5 → groupTypeFor(5,5) → 506 石油田，10001 采集实测 oila 涨、soil 不动）。
// 本测钉住两轴换算真值与往返一致性，防止再次把面板码当组码用。
// 纯函数无外部依赖（不触 l10n 表查询），module 顶层 import 安全。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fieldGroupOf, familyOfFieldGroup, resource } from '../../extension/src/core/resource.js';

test('fieldGroupOf：面板家族码 → 田组码的真值表（金/油/粮三族错位）', () => {
  assert.equal(fieldGroupOf(1), 5, '面板石油 → 田组 5xx');
  assert.equal(fieldGroupOf(5), 7, '面板粮食 → 田组 7xx（曾错成 5xx=石油田）');
  assert.equal(fieldGroupOf(7), 1, '面板金矿 → 田组 1xx');
  assert.equal(fieldGroupOf(16), 16, '雷神两轴同号');
});

test('fieldGroupOf：未知/非法面板码回 0（调用方据此跳过发包，不误扫他族）', () => {
  assert.equal(fieldGroupOf(0), 0);
  assert.equal(fieldGroupOf(99), 0);
  assert.equal(fieldGroupOf(undefined), 0);
  assert.equal(fieldGroupOf('5'), 7, '字符串数字按 |0 归一');
});

test('familyOfFieldGroup：田组码 → 面板家族码的真值表（resourceMeta 反查口径）', () => {
  assert.equal(familyOfFieldGroup(5), 1, '506 石油田 → 面板石油 1');
  assert.equal(familyOfFieldGroup(7), 5, '706 粮食田 → 面板粮食 5');
  assert.equal(familyOfFieldGroup(1), 7, '106 金矿田 → 面板金矿 7');
  assert.equal(familyOfFieldGroup(16), 16, '雷神两轴同号');
  assert.equal(familyOfFieldGroup(15), 0, '遗迹田组 15 不是资源田组（不归属任何面板族）');
  assert.equal(familyOfFieldGroup(0), 0);
});

test('双向映射往返一致：四族往返回原值（单一真相自洽）', () => {
  for (const family of [1, 5, 7, 16]) {
    assert.equal(familyOfFieldGroup(fieldGroupOf(family)), family, `面板码 ${family} 往返`);
  }
  for (const group of [1, 5, 7, 16]) {
    assert.equal(fieldGroupOf(familyOfFieldGroup(group)), group, `田组码 ${group} 往返`);
  }
});

test('回归钉：粮食面板码 5 绝不能映射回田组 5（那正是石油田）', () => {
  assert.notEqual(fieldGroupOf(5), 5, '面板 5=粮食，田组 5=石油——历史 bug 的错位点');
  assert.notEqual(fieldGroupOf(1), 1, '面板 1=石油，田组 1=金矿');
  assert.notEqual(fieldGroupOf(7), 7, '面板 7=金矿，田组 7=粮食');
});

test('单例与具名导出同源（resource.fieldGroupOf === fieldGroupOf）', () => {
  assert.equal(resource.fieldGroupOf, fieldGroupOf);
  assert.equal(resource.familyOfFieldGroup, familyOfFieldGroup);
});
