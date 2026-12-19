// 战备坞槽位词表（extension/src/feats/battle/war-dock/slots.js）：分组归一、槽位归一、分组切行。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { DEFAULT_GROUP_ID, normSlotGroups, normSlots, groupSlotRows } =
  await import('../../extension/src/feats/battle/war-dock/slots.js');

test('normSlotGroups：去空/去重/空名补默认，空清单回落分组1', () => {
  const empty = normSlotGroups(null);
  assert.deepEqual(empty, [{ id: DEFAULT_GROUP_ID, name: '分组1' }]);

  const gs = normSlotGroups([
    { id: 'g1', name: '  主力  ' },
    { id: 'g1', name: '重复' },
    { name: '无 id' },
    { id: 'g2', name: '   ' },
    null,
  ]);
  assert.deepEqual(gs, [
    { id: 'g1', name: '主力' },
    { id: 'g2', name: '分组2' },
  ]);
});

test('normSlots：未知组回落首组，非法/重复快捷键丢弃（同键先到先得）', () => {
  const groups = normSlotGroups([
    { id: 'g1', name: 'A' },
    { id: 'g2', name: 'B' },
  ]);
  const slots = normSlots(
    [
      { id: 's1', kind: 'mecha', ref: 1, group: 'g2', hotkey: 'KeyB' },
      { id: 's2', kind: 'mecha', ref: 2, group: 'nope', hotkey: 'KeyB' },
      { id: 's3', kind: 'troop', ref: 3, target: -5, hotkey: 'ShiftLeft' },
      { id: 's4', kind: 'shield', ref: 4, src: 'skill' },
      { id: 's5', kind: 'mecha', ref: 1 },
      { id: 's6', kind: 'unknown', ref: 6 },
    ],
    groups,
  );
  assert.equal(slots.length, 4);
  assert.deepEqual(
    slots.map((s) => s.id),
    ['s1', 's2', 's3', 's4'],
  );
  assert.equal(slots[0].group, 'g2');
  assert.equal(slots[0].hotkey, 'KeyB');
  assert.equal(slots[1].group, 'g1');
  assert.equal(slots[1].hotkey, undefined); // 同键后来者丢弃
  assert.equal(slots[2].target, 0); // 负数目标收口为 0
  assert.equal(slots[2].hotkey, undefined); // 非裸键丢弃
  assert.equal(slots[3].src, 'skill');
  assert.equal(slots[0].enabled, true);
});

test('normSlots：组合键按 canonical 归一，重复键先到先得，非法形态丢弃', () => {
  const groups = normSlotGroups(null);
  const slots = normSlots(
    [
      { id: 's1', kind: 'mecha', ref: 1, hotkey: 'Shift+Ctrl+KeyF' },
      { id: 's2', kind: 'mecha', ref: 2, hotkey: 'Ctrl+Shift+KeyF' },
      { id: 's3', kind: 'mecha', ref: 3, hotkey: 'Ctrl+ShiftLeft' },
      { id: 's4', kind: 'mecha', ref: 4, hotkey: 'Meta+KeyF' },
    ],
    groups,
  );
  assert.equal(slots[0].hotkey, 'Ctrl+Shift+KeyF');
  assert.equal(slots[1].hotkey, undefined);
  assert.equal(slots[2].hotkey, undefined);
  assert.equal(slots[3].hotkey, undefined);
});

test('groupSlotRows：按分组顺序切行，未知组回落首组，空组保留', () => {
  const groups = normSlotGroups([
    { id: 'g1', name: 'A' },
    { id: 'g2', name: 'B' },
    { id: 'g3', name: 'C' },
  ]);
  const slots = normSlots(
    [
      { id: 's1', kind: 'mecha', ref: 1, group: 'g2' },
      { id: 's2', kind: 'mecha', ref: 2, group: 'g1' },
      { id: 's3', kind: 'troop', ref: 3, group: 'zzz' },
    ],
    groups,
  );
  const rows = groupSlotRows(slots, groups);
  assert.deepEqual(
    rows.map((r) => r.id),
    ['g1', 'g2', 'g3'],
  );
  assert.deepEqual(
    rows.map((r) => r.slots.map((s) => s.id)),
    [['s2', 's3'], ['s1'], []],
  );
  assert.deepEqual(
    rows.map((r) => r.name),
    ['A', 'B', 'C'],
  );
});
