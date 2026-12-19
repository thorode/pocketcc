/**
 * 键位词表：槽位快捷键等「用户可配、由 core/hotkeys 统一分派」的键位口径。
 *
 * 基础键（裸键）只收字母/数字/F1-F12：Esc/Tab/Enter/Space 等导航/输入键留给系统与游戏。
 * 允许在基础键上叠加 Ctrl/Alt/Shift 修饰（canonical 序 Ctrl > Alt > Shift，如 `Ctrl+KeyF`）；
 * Meta（Win/Cmd）不开放——它是浏览器/系统级修饰键，误绑会吞掉窗口操作。
 * 裸键绑定只在无修饰键时触发；组合键绑定只在修饰键完全一致时触发（见 core/hotkeys.js dispatch）。
 */

/** @type {string[]} 修饰键 canonical 顺序（组合键编码/缩写均按此序） */
const MODS = ['Ctrl', 'Alt', 'Shift'];

/** @type {RegExp} 允许绑定的基础 event.code 形态 */
const BARE_KEY_RE = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2]))$/;

/** @type {RegExp} 纯修饰键的 event.code 形态（捕获时只等基础键，不报错） */
const MODIFIER_CODE_RE = /^(Control|Alt|Shift|Meta)(Left|Right)$/;

/**
 * 是否可作为裸键绑定（不含修饰键）。
 * @param {unknown} code event.code
 * @returns {boolean}
 */
export function isBareKeyCode(code) {
  return typeof code === 'string' && BARE_KEY_RE.test(code);
}

/**
 * 是否只是修饰键本身（ControlLeft/ShiftRight…）。
 * @param {unknown} code event.code
 * @returns {boolean}
 */
export function isModifierCode(code) {
  return typeof code === 'string' && MODIFIER_CODE_RE.test(code);
}

/**
 * 拆解组合键 code（如 `Ctrl+Alt+KeyF`）为修饰键标记 + 基础键。
 * 只接受 canonical 修饰名（重复/未知/空修饰均视为非法）；裸键不走本函数。
 * @param {unknown} code 组合键编码
 * @returns {{ctrl:boolean, alt:boolean, shift:boolean, base:string}|null}
 */
export function parseHotkey(code) {
  if (typeof code !== 'string') return null;
  const parts = code.split('+');
  if (parts.length < 2) return null;
  const base = parts.pop();
  if (!isBareKeyCode(base)) return null;
  const seen = Object.create(null);
  for (const p of parts) {
    if (MODS.indexOf(p) < 0 || seen[p]) return null;
    seen[p] = 1;
  }
  return { ctrl: !!seen.Ctrl, alt: !!seen.Alt, shift: !!seen.Shift, base: base };
}

/**
 * 归一快捷键编码：裸键原样，组合键按 canonical 序重排；非法 → ''。
 * @param {unknown} code event.code 或组合键编码
 * @returns {string}
 */
export function normHotkey(code) {
  if (isBareKeyCode(code)) return code;
  const p = parseHotkey(code);
  if (!p) return '';
  return (p.ctrl ? 'Ctrl+' : '') + (p.alt ? 'Alt+' : '') + (p.shift ? 'Shift+' : '') + p.base;
}

/**
 * 是否可作为槽位/业务快捷键（裸键或合法组合键）。
 * @param {unknown} code 键位编码
 * @returns {boolean}
 */
export function isHotkeyCode(code) {
  return isBareKeyCode(code) || !!parseHotkey(code);
}

/**
 * 基础键人话显示：KeyB → B、Digit9 → 9、F5 → F5；非法/缺省 → ''。
 * @param {unknown} code event.code
 * @returns {string}
 */
export function formatKey(code) {
  if (!isBareKeyCode(code)) return '';
  if (code.indexOf('Key') === 0) return code.charAt(3);
  if (code.indexOf('Digit') === 0) return code.charAt(5);
  return code;
}

/**
 * 快捷键缩写（角标用）：Ctrl+F → C_F、Alt+1 → A_1、Shift+F5 → S_F5、Ctrl+Shift+F → C_S_F；
 * 裸键沿用 formatKey（F → F）。非法 → ''。
 * @param {unknown} code 键位编码
 * @returns {string}
 */
export function formatHotkey(code) {
  const p = parseHotkey(code);
  if (!p) return formatKey(code);
  return (p.ctrl ? 'C_' : '') + (p.alt ? 'A_' : '') + (p.shift ? 'S_' : '') + formatKey(p.base);
}
