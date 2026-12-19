/**
 * 战斗预设统一展示名（战斗1~8 / 采集9~16）。
 * 存储与协议仍用数值编号：1~8 为战斗预设（PresetMarchType.DEFAEAULT=0），
 * 9~16 为采集预设（内部 index 减 8 对应采集页签 1~8）。
 */

/** @type {number} 战斗预设上限 */
export const BATTLE_PRESET_MAX = 8;

/**
 * 预设号 → 展示名（战斗N / 采集N）。
 * @param {number} n 预设号（1~8 战斗、9~16 采集）
 * @returns {string}
 */
export function presetLabel(n) {
  const v = Number(n) || 0;
  return (v > BATTLE_PRESET_MAX ? '采集' : '战斗') + v;
}

/**
 * 战斗预设下拉项（1~8）；传 zeroLabel 时前置 value=0 选项。
 * @param {string} [zeroLabel] 0 值选项文案（如「不攻打」「未指定」「单兵」）
 * @returns {Array<{value:number,label:string}>}
 */
export function battlePresetOptions(zeroLabel) {
  const out = zeroLabel == null ? [] : [{ value: 0, label: zeroLabel }];
  for (let i = 1; i <= BATTLE_PRESET_MAX; i++) out.push({ value: i, label: presetLabel(i) });
  return out;
}
