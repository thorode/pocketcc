/**
 * 气泡定位（纯函数，dock/view 只负责读写样式）。
 * 依次尝试坞的 右→左→上→下 空侧；贴边夹取会把气泡压回坞身，所以
 * 只有「完整放得下」的候选才直接用，全放不下时小屏降级为底部抽屉。
 */

/** @type {number} 气泡与坞/图标的间距（px） */
export const POP_GAP = 12;

/** @type {number} 距视口边缘留白（px） */
export const POP_MARGIN = 8;

/** @type {number} 气泡固定宽（px，与 CSS .pop width 同步：战备坞统一弹层 300×430） */
export const POP_WIDTH = 300;

/** @type {number} 低于此视口宽时，四向都放不下改用底部抽屉（px） */
export const SHEET_MAX_W = 420;

/**
 * @typedef {{left:number, top:number, right:number, bottom:number}} Rect
 * @typedef {{side:'right'|'left'|'top'|'bottom', left:number, top:number, sheet:boolean}} Placement
 */

/** @param {Rect} r @param {number} vw @param {number} vh @returns {boolean} */
function inside(r, vw, vh) {
  return (
    r.left >= POP_MARGIN &&
    r.top >= POP_MARGIN &&
    r.right <= vw - POP_MARGIN &&
    r.bottom <= vh - POP_MARGIN
  );
}

/** @param {Rect} a @param {Rect} b @returns {number} 相交面积 */
function overlapArea(a, b) {
  var w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  var h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/** @param {number} v @param {number} lo @param {number} hi @returns {number} */
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(v, hi));
}

/**
 * 四个候选位（横放取坞外缘，纵放取被点图标中线，天然不压坞）。
 * @param {Rect} anchor 被点图标
 * @param {Rect} dock 整坞
 * @param {number} pw @param {number} ph
 * @returns {Array<{side:string, left:number, top:number, right:number, bottom:number}>}
 */
function candidates(anchor, dock, pw, ph) {
  var ax = (anchor.left + anchor.right) / 2;
  var ay = (anchor.top + anchor.bottom) / 2;
  var cx = ax - pw / 2;
  return [
    { side: 'right', left: dock.right + POP_GAP, top: ay - ph / 2 },
    { side: 'left', left: dock.left - POP_GAP - pw, top: ay - ph / 2 },
    { side: 'top', left: cx, top: dock.top - POP_GAP - ph },
    { side: 'bottom', left: cx, top: dock.bottom + POP_GAP },
  ].map(function (c) {
    return {
      side: c.side,
      left: c.left,
      top: c.top,
      right: c.left + pw,
      bottom: c.top + ph,
    };
  });
}

/**
 * 计算气泡落点。
 * keep：同一气泡已展示时的旧落点——计划→进度→报告内容高度变化时优先原地不动
 * （保持原侧与原顶边；抽屉保持抽屉），仅当新高度在原位放不下才重新选位。
 * @param {number} vw 视口宽
 * @param {number} vh 视口高
 * @param {Rect} anchor 被点图标（箭头指向它）
 * @param {Rect} dock 整坞矩形
 * @param {number} pw 气泡宽
 * @param {number} ph 气泡高
 * @param {{side:string, top:number|null, sheet:boolean}|null} [keep] 旧落点
 * @returns {Placement}
 */
export function placePop(vw, vh, anchor, dock, pw, ph, keep) {
  if (keep && keep.sheet) return { side: 'bottom', left: 0, top: 0, sheet: true };
  if (keep && keep.side) {
    var list0 = candidates(anchor, dock, pw, ph);
    for (var k = 0; k < list0.length; k++) {
      var c0 = list0[k];
      if (c0.side !== keep.side) continue;
      var top0 = keep.top != null ? keep.top : c0.top;
      top0 = clamp(top0, POP_MARGIN, Math.max(POP_MARGIN, vh - POP_MARGIN - ph));
      var r0 = { left: c0.left, top: top0, right: c0.right, bottom: top0 + ph };
      if (inside(r0, vw, vh) && overlapArea(r0, dock) === 0) {
        return { side: c0.side, left: c0.left, top: top0, sheet: false };
      }
    }
  }
  var list = candidates(anchor, dock, pw, ph);
  for (var i = 0; i < list.length; i++) {
    if (inside(list[i], vw, vh)) {
      return { side: list[i].side, left: list[i].left, top: list[i].top, sheet: false };
    }
  }
  if (vw < SHEET_MAX_W) return { side: 'bottom', left: 0, top: 0, sheet: true };
  // 宽屏仍全放不下（坞占满视口）：夹回视口，取压坞最少的一侧
  var best = { side: 'right', left: POP_MARGIN, top: POP_MARGIN, sheet: false };
  var bestScore = Infinity;
  for (var j = 0; j < list.length; j++) {
    var c = list[j];
    var left = clamp(c.left, POP_MARGIN, Math.max(POP_MARGIN, vw - POP_MARGIN - pw));
    var top = clamp(c.top, POP_MARGIN, Math.max(POP_MARGIN, vh - POP_MARGIN - ph));
    var r = { left: left, top: top, right: left + pw, bottom: top + ph };
    var out =
      Math.max(0, POP_MARGIN - r.left) +
      Math.max(0, r.right - (vw - POP_MARGIN)) +
      Math.max(0, POP_MARGIN - r.top) +
      Math.max(0, r.bottom - (vh - POP_MARGIN));
    var score = overlapArea(r, dock) * 1000 + out;
    if (score < bestScore) {
      bestScore = score;
      best = { side: c.side, left: left, top: top, sheet: false };
    }
  }
  return best;
}
