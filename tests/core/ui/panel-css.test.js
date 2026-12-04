// 面板样式表完整性单测：注释必须规范闭合、字号刻度变量必须有定义、引用不得悬空。
// 背景：注释里写 `--pc-fs-s*/--pc-fs-l*` 时，中间的 `*/` 会提前闭合 CSS 注释，剩余文本
// （`--pc-fs-l* 派生…`）以 `--` 起头被当成一条自定义属性名，把紧随其后的 `--pc-fs:clamp(…)`
// 整条吞进伪声明 → `--pc-fs` 未定义 → 全面板 font-size:var(--pc-fs) 回落 16px（大小屏都一样大）。
// 检测口径：按 CSS 规范扫描注释（遇到 `/*` 跳到最近的 `*/`），剥完若还残留 `/*` 或 `*/`，
// 就说明某条注释被内层 `*/` 提前截断，后续垃圾文本被当成了代码。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { PANEL_CSS } = await import('../../../extension/src/core/ui/panel-css.js');

/**
 * 按 CSS 规范剥注释：每条注释截止到最近的一个注释结束符（星号斜线），不支持嵌套。
 * @param {string} css 原始样式文本
 * @returns {string} 去掉注释后的代码文本（注释处留一个空格，避免前后 token 粘连）
 */
function stripComments(css) {
  let out = '';
  let i = 0;
  for (;;) {
    const start = css.indexOf('/*', i);
    if (start < 0) return out + css.slice(i);
    out += css.slice(i, start);
    const end = css.indexOf('*/', start + 2);
    if (end < 0) return out + css.slice(start);
    out += ' ';
    i = end + 2;
  }
}

/** 剥注释后的纯代码，供后续断言复用 @type {string} */
const code = stripComments(PANEL_CSS);

test('注释规范闭合：剥注释后不残留 /* 或 */', () => {
  assert.ok(!code.includes('/*'), '存在未闭合的 /*（注释被内层 */ 截断后垃圾入代码）');
  assert.ok(!code.includes('*/'), '存在孤立的 */（注释被提前闭合，后续文本被当成了代码）');
  // 数量配平：残留不带结束符的截断注释也能被这里抓住
  const opens = (PANEL_CSS.match(/\/\*/g) || []).length;
  const closes = (PANEL_CSS.match(/\*\//g) || []).length;
  assert.equal(opens, closes, `注释开闭数量不配平：/* ${opens} 个 / */ ${closes} 个`);
});

test('大括号配平', () => {
  const open = (code.match(/\{/g) || []).length;
  const close = (code.match(/\}/g) || []).length;
  assert.equal(open, close, `CSS 大括号不配平：{ ${open} 个 / } ${close} 个`);
});

test('--pc-fs 基准字号有定义，且是 12–13px 的流体刻度', () => {
  const def = code.match(
    /--pc-fs:\s*clamp\(\s*([\d.]+)px\s*,\s*calc\(([\d.]+)px \+ ([\d.]+)vw\)\s*,\s*([\d.]+)px\s*\)/,
  );
  assert.ok(def, '缺少 --pc-fs:clamp(min, calc(base + kvw), max) 定义');
  const [, min, base, slope, max] = def.map(Number);
  assert.ok(min >= 11 && max <= 14, `字号上下限落在 11–14px 之外：${min}–${max}px`);
  assert.ok(min < max && slope > 0, '缺少流体段：vw 系数必须为正且上限大于下限');
  // 下限所在视口 ≤400px、上限所在视口 ≈500px：手机更小、桌面回到原字号
  const hitMinVw = (min - base) / slope;
  const hitMaxVw = (max - base) / slope;
  assert.ok(hitMinVw <= 400, `12px 下限要覆盖到 400px 窄屏，当前在 ${hitMinVw}px 才触底`);
  assert.ok(hitMaxVw <= 520, `上限要在面板定宽 520 内触顶，当前在 ${hitMaxVw}px 才触顶`);
  assert.ok(code.includes('font-size:var(--pc-fs)'), '.pc-panel 未以 --pc-fs 作为基准字号');
});

test('所有 var(--pc-fs…) 引用都能解析到定义', () => {
  const defs = new Set((code.match(/--pc-fs[\w-]*\s*:/g) || []).map((s) => s.replace(/\s*:$/, '')));
  const refs = new Set((code.match(/var\((--pc-fs[\w-]*)/g) || []).map((s) => s.slice(4)));
  assert.ok(refs.size > 0, '样式表里没有引用任何 --pc-fs 刻度变量');
  const missing = [...refs].filter((r) => !defs.has(r));
  assert.deepEqual(missing, [], `引用了未定义的刻度变量：${missing.join(', ')}`);
});

test('sortlist 行体不拦手势：touch-action/cursor:grab 只在拖拽手柄上', () => {
  // 整行设 touch-action:none 会让触摸设备上任何从行体开始的纵向拖动都被浏览器吞掉（面板无法滚动）
  const rowRule = code.match(/\.pc-srow\{[^}]*\}/);
  assert.ok(rowRule, '缺少 .pc-srow 规则');
  assert.ok(
    !/touch-action/.test(rowRule[0]),
    '.pc-srow 不得设置 touch-action（会卡死触摸纵向滚动）',
  );
  assert.ok(
    !/cursor:\s*grab/.test(rowRule[0]),
    '.pc-srow 不得设置 grab 光标（整行可拖会误导拖拽区域）',
  );
  const handleRule = code.match(/\.pc-shandle\{[^}]*\}/);
  assert.ok(handleRule, '缺少 .pc-shandle 规则');
  assert.ok(
    /touch-action:\s*none/.test(handleRule[0]),
    '.pc-shandle 需要 touch-action:none 才能稳定拿到 pointermove',
  );
});

test('派生档位用 calc 跟着基准同步收敛，不写死 px', () => {
  const derived = code.match(/--pc-fs-[sl]\d\s*:\s*[^;]+;/g) || [];
  assert.ok(derived.length >= 8, `派生档位少于 8 个：${derived.length}`);
  for (const decl of derived) {
    assert.ok(decl.includes('var(--pc-fs)'), `派生档位没有跟随基准缩放：${decl.trim()}`);
  }
});
