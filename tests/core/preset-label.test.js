import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BATTLE_PRESET_MAX,
  battlePresetOptions,
  presetLabel,
} from '../../extension/src/core/preset-label.js';

test('presetLabel：1~8 战斗、9~16 采集，非法值按 0 兜底', () => {
  assert.equal(BATTLE_PRESET_MAX, 8);
  assert.equal(presetLabel(1), '战斗1');
  assert.equal(presetLabel(8), '战斗8');
  assert.equal(presetLabel(9), '采集9');
  assert.equal(presetLabel(16), '采集16');
  assert.equal(presetLabel(0), '战斗0');
  assert.equal(presetLabel('5'), '战斗5');
  assert.equal(presetLabel('12'), '采集12');
});

test('battlePresetOptions：不含 0 与含 zeroLabel 两种形态', () => {
  const plain = battlePresetOptions();
  assert.equal(plain.length, 8);
  assert.deepEqual(plain[0], { value: 1, label: '战斗1' });
  assert.deepEqual(plain[7], { value: 8, label: '战斗8' });

  const withZero = battlePresetOptions('未指定');
  assert.equal(withZero.length, 9);
  assert.deepEqual(withZero[0], { value: 0, label: '未指定' });
  assert.deepEqual(withZero[1], { value: 1, label: '战斗1' });
  assert.deepEqual(withZero[8], { value: 8, label: '战斗8' });
});
