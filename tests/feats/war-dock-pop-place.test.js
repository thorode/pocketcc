// 气泡定位（纯函数）：右→左→上→下 取第一个完整放得下的空侧；窄屏全放不下改底部抽屉
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  placePop,
  POP_GAP,
  POP_MARGIN,
  POP_WIDTH,
} from '../../extension/src/feats/battle/war-dock/dock/place.js';

const rect = (left, top, width, height) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

const POP_W = POP_WIDTH;
const POP_H = 430;

test('POP_WIDTH 与统一弹层 CSS 同步为 300', () => {
  assert.equal(POP_WIDTH, 300);
});

test('坞在左侧：优先放右侧，且纵向以被点图标居中', () => {
  const dock = rect(0, 400, 120, 56);
  const anchor = rect(20, 400, 56, 56);
  const res = placePop(720, 800, anchor, dock, POP_W, POP_H);
  assert.equal(res.sheet, false);
  assert.equal(res.side, 'right');
  assert.equal(res.left, dock.right + POP_GAP);
  assert.equal(res.top, (anchor.top + anchor.bottom) / 2 - POP_H / 2);
});

test('坞贴右：右侧放不下时翻到左侧，绝不夹回压住坞', () => {
  const dock = rect(600, 400, 120, 56);
  const anchor = rect(650, 400, 56, 56);
  const res = placePop(720, 800, anchor, dock, POP_W, POP_H);
  assert.equal(res.side, 'left');
  assert.equal(res.left, dock.left - POP_GAP - POP_W);
  const popRight = res.left + POP_W;
  assert.ok(popRight <= dock.left - POP_GAP);
});

test('两横侧都放不下：翻到坞上方', () => {
  const dock = rect(140, 600, 120, 56);
  const anchor = rect(162, 600, 56, 56);
  const res = placePop(400, 700, anchor, dock, POP_W, POP_H);
  assert.equal(res.side, 'top');
  assert.equal(res.top, dock.top - POP_GAP - POP_H);
});

test('坞贴顶且横侧无空间：翻到下方', () => {
  const dock = rect(0, 8, 360, 56);
  const anchor = rect(150, 8, 56, 56);
  const res = placePop(400, 700, anchor, dock, POP_W, POP_H);
  assert.equal(res.side, 'bottom');
  assert.equal(res.top, dock.bottom + POP_GAP);
});

test('窄屏四向全放不下：降级底部抽屉', () => {
  const dock = rect(0, 500, 360, 56);
  const anchor = rect(152, 500, 56, 56);
  const res = placePop(360, 640, anchor, dock, POP_W, 500);
  assert.equal(res.sheet, true);
  assert.equal(res.side, 'bottom');
});

test('keep：原侧放得下时保持原顶边，内容高度变化不重新居中', () => {
  const dock = rect(0, 400, 120, 56);
  const anchor = rect(20, 400, 56, 56);
  const res = placePop(720, 800, anchor, dock, POP_W, 200, {
    side: 'right',
    top: 120,
    sheet: false,
  });
  assert.equal(res.side, 'right');
  assert.equal(res.top, 120);
  assert.equal(res.sheet, false);
});

test('keep：原顶边越界时夹回视口内仍保持原侧', () => {
  const dock = rect(0, 400, 120, 56);
  const anchor = rect(20, 400, 56, 56);
  const res = placePop(720, 800, anchor, dock, POP_W, 300, {
    side: 'right',
    top: 700,
    sheet: false,
  });
  assert.equal(res.side, 'right');
  assert.equal(res.top, 800 - POP_MARGIN - 300);
});

test('keep：抽屉保持抽屉，内容变矮也不弹回坞侧', () => {
  const dock = rect(0, 500, 360, 56);
  const anchor = rect(152, 500, 56, 56);
  const res = placePop(360, 640, anchor, dock, POP_W, 100, {
    side: 'bottom',
    top: null,
    sheet: true,
  });
  assert.equal(res.sheet, true);
});

test('keep：原落点放不下（压坞）时回到常规选位', () => {
  const dock = rect(140, 600, 120, 56);
  const anchor = rect(162, 600, 56, 56);
  const res = placePop(720, 800, anchor, dock, POP_W, 110, {
    side: 'top',
    top: 520,
    sheet: false,
  });
  assert.equal(res.side, 'right');
  assert.equal(res.sheet, false);
});

test('所有非抽屉落点都在视口留白内且不与坞相交', () => {
  const cases = [
    [720, 800, rect(0, 400, 120, 56), rect(20, 400, 56, 56)],
    [720, 800, rect(600, 400, 120, 56), rect(650, 400, 56, 56)],
    [400, 700, rect(140, 600, 120, 56), rect(162, 600, 56, 56)],
    [400, 700, rect(0, 8, 360, 56), rect(150, 8, 56, 56)],
  ];
  for (const [vw, vh, dock, anchor] of cases) {
    const res = placePop(vw, vh, anchor, dock, POP_W, POP_H);
    assert.equal(res.sheet, false);
    const pop = rect(res.left, res.top, POP_W, POP_H);
    assert.ok(pop.left >= POP_MARGIN && pop.top >= POP_MARGIN);
    assert.ok(pop.right <= vw - POP_MARGIN && pop.bottom <= vh - POP_MARGIN);
    const overlapW = Math.min(pop.right, dock.right) - Math.max(pop.left, dock.left);
    const overlapH = Math.min(pop.bottom, dock.bottom) - Math.max(pop.top, dock.top);
    assert.ok(overlapW <= 0 || overlapH <= 0);
  }
});
