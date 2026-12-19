// 键位词表（core/keycodes.js）与热键注册表体检（core/hotkeys.js：conflictsOf/unbind/list）。
// 零 DOM 库：先最小桩化 window/document/chrome 再动态 import（同 tests/core/ui/field-types.test.js 范式）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const {
  isBareKeyCode,
  isModifierCode,
  isHotkeyCode,
  normHotkey,
  parseHotkey,
  formatKey,
  formatHotkey,
} = await import('../../extension/src/core/keycodes.js');
const { doc, bind, unbind, conflictsOf, list } =
  await import('../../extension/src/core/hotkeys.js');

test('keycodes：单键白名单与显示名', () => {
  assert.equal(isBareKeyCode('KeyB'), true);
  assert.equal(isBareKeyCode('Digit9'), true);
  assert.equal(isBareKeyCode('F1'), true);
  assert.equal(isBareKeyCode('F12'), true);
  assert.equal(isBareKeyCode('F13'), false);
  assert.equal(isBareKeyCode('ShiftLeft'), false);
  assert.equal(isBareKeyCode('Numpad1'), false);
  assert.equal(isBareKeyCode(''), false);
  assert.equal(formatKey('KeyB'), 'B');
  assert.equal(formatKey('Digit9'), '9');
  assert.equal(formatKey('F5'), 'F5');
  assert.equal(formatKey('ShiftLeft'), '');
});

test('keycodes：组合键解析、canonical 归一与角标缩写', () => {
  assert.equal(isModifierCode('ControlLeft'), true);
  assert.equal(isModifierCode('ShiftRight'), true);
  assert.equal(isModifierCode('KeyF'), false);

  assert.deepEqual(parseHotkey('Ctrl+KeyF'), {
    ctrl: true,
    alt: false,
    shift: false,
    base: 'KeyF',
  });
  assert.deepEqual(parseHotkey('Shift+Alt+Digit1'), {
    ctrl: false,
    alt: true,
    shift: true,
    base: 'Digit1',
  });
  assert.equal(parseHotkey('Ctrl+Ctrl+KeyF'), null); // 重复修饰键
  assert.equal(parseHotkey('Meta+KeyF'), null); // Meta 不开放
  assert.equal(parseHotkey('Ctrl+Escape'), null); // 基础键必须裸键词表内
  assert.equal(parseHotkey('KeyF'), null); // 裸键不走组合键解析

  assert.equal(isHotkeyCode('KeyF'), true);
  assert.equal(isHotkeyCode('Ctrl+KeyF'), true);
  assert.equal(isHotkeyCode('Ctrl+Escape'), false);
  assert.equal(isHotkeyCode('ShiftLeft'), false);

  assert.equal(normHotkey('KeyF'), 'KeyF');
  assert.equal(normHotkey('Shift+Ctrl+KeyF'), 'Ctrl+Shift+KeyF');
  assert.equal(normHotkey('Alt+Shift+Digit9'), 'Alt+Shift+Digit9');
  assert.equal(normHotkey('Meta+KeyF'), '');

  assert.equal(formatHotkey('KeyF'), 'F');
  assert.equal(formatHotkey('Ctrl+KeyF'), 'C_F');
  assert.equal(formatHotkey('Alt+Digit1'), 'A_1');
  assert.equal(formatHotkey('Shift+F5'), 'S_F5');
  assert.equal(formatHotkey('Shift+Ctrl+KeyF'), 'C_S_F');
  assert.equal(formatHotkey('Ctrl+Escape'), '');
  assert.equal(formatHotkey(''), '');
});

test('hotkeys conflictsOf：展示型/绑定命中，dynamic 不算内置，场景不重叠与 unbind 后消失', () => {
  doc({ id: 'tst.doc1', display: 'T', label: '测试展示键', where: '全域', keys: ['KeyT'] });
  bind({ id: 'tst.bind1', keys: ['KeyY'], scenes: ['NWorldMap'], handler: () => true });
  bind({
    id: 'tst.dyn1',
    keys: ['KeyU'],
    dynamic: true,
    scenes: ['NWorldMap'],
    handler: () => true,
  });

  assert.deepEqual(
    conflictsOf('KeyT').map((h) => h.id),
    ['tst.doc1'],
  );
  assert.equal(conflictsOf('KeyT')[0].source, 'doc');
  assert.deepEqual(
    conflictsOf('KeyY', ['NWorldMap']).map((h) => h.id),
    ['tst.bind1'],
  );
  assert.equal(conflictsOf('KeyY', ['NWorldMap'])[0].source, 'binding');
  assert.deepEqual(conflictsOf('KeyY', ['NHome']), []); // 场景不重叠
  assert.deepEqual(conflictsOf('KeyU'), []); // 动态业务绑定不算内置

  unbind('tst.bind1');
  assert.deepEqual(conflictsOf('KeyY'), []);
  assert.equal(
    list().some((h) => h.id === 'tst.bind1'),
    false,
  );
  unbind('tst.dyn1');
});
