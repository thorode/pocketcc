/**
 * 槽位网格字段类型 module（type:'slotgrid'）。
 *
 * 双九宫格槽位编辑器：左侧金色格 = 已装配（值数组的位置即格子），右侧中性格 = 未装配
 * （池值按序填入）。把右侧数字拖进左格即启用，左格间拖动换位，左格拖回右侧即移除。
 * 两栏之间一条双向箭头提示可互相拖拽（纯装饰，不参与命中与拖拽）。
 * 值 = 长度 rows*cols 的数组（行优先，空位为 0），与消费方的
 * 空位语义一致。典型消费者：快捷战斗的触屏快捷条按钮布局（空行空列由消费方渲染时裁掉，
 * 本控件始终按完整网格展示，便于继续拖放）。
 *
 * 装配范式同 sortlist：assemble/sync 同源 mountSlotGrid，pointer 拖拽直接绑定
 * （闭包态 + window 监听不套 dispatcher），落点命中用格子/池的 rect 手工检测
 * （不依赖 document.elementFromPoint，面板在 Shadow DOM 内同样可靠）；
 * 松手真的变更过才回写 arr → 重刷重绑 → ctx.commit()（存档热更）。
 *
 * 依赖面 = dom（escAttr/findFieldDescriptor）+ registry（configs/findFeature）+ ctx（commit）。
 */
import { escAttr, findFieldDescriptor } from '../dom.js';
import { configs, findFeature } from '../../registry.js';

/** @type {number} 起拖位移阈值（px）：小于它算点按，不改数据 */
const DRAG_SLOP_PX = 4;

/**
 * 两栏之间的双向箭头路径（viewBox 16×18 的实心双头箭头，一条 path 一次填充）：
 * 杆厚 4.5、两端三角高 5.2、左右尖分别在 x=0.4 / 15.6。用填充而非描边，窄尺寸下不会发细。
 * @type {string}
 */
const ARROW_D = 'M.4 9L5 3.8V6.75H11V3.8L15.6 9L11 14.2V11.25H5V14.2Z';

/**
 * 值是否算「已占用」（0 / 空串 / null / undefined 均为空位，与触屏快捷条的槽位语义对齐）。
 * @param {*} v 槽位元素
 * @returns {boolean}
 */
function occupied(v) {
  return v !== undefined && v !== null && v !== 0 && v !== '';
}

/**
 * 槽位网格内层 HTML：标题行 + 左已装配金色九宫格 + 右未装配九宫格 + hint。
 * @param {Array} arr 当前槽位数组（行优先；非数组按空网格渲染）
 * @param {object} fd 字段描述符（rows/cols/pool/label/hint）
 * @returns {string}
 */
function slotGridInnerHTML(arr, fd) {
  const rows = Math.max(1, fd.rows || 3);
  const cols = Math.max(1, fd.cols || 3);
  const size = rows * cols;
  const list = Array.isArray(arr) ? arr : [];
  const cells = [];
  for (let i = 0; i < size; i++) {
    const v = list[i];
    cells.push(
      occupied(v)
        ? `<div class="pc-sgcell pc-sgon" data-slot="${i}" data-v="${escAttr(String(v))}" ` +
            `title="拖到别的格子换位，拖到右侧即隐藏">${escAttr(String(v))}</div>`
        : `<div class="pc-sgcell" data-slot="${i}"></div>`,
    );
  }
  const used = new Set(list.filter(occupied).map(String));
  const pool = (Array.isArray(fd.pool) ? fd.pool : []).filter((v) => !used.has(String(v)));
  const poolCells = [];
  for (let i = 0; i < size; i++) {
    const v = pool[i];
    poolCells.push(
      occupied(v)
        ? `<div class="pc-sgcell pc-sgpon" data-v="${escAttr(String(v))}" ` +
            `title="拖进左侧金格即显示">${escAttr(String(v))}</div>`
        : `<div class="pc-sgcell"></div>`,
    );
  }
  // 格子边长由 CSS 变量控制（窄屏 40→36/32px，给两栏之间的换向箭头腾位，见 panel-css）
  const tpl = `grid-template-columns:repeat(${cols},var(--pc-sg-cell))`;
  return (
    `<div class="pc-sgtitle"><span class="pc-rngtitle">${escAttr(fd.label || '布局')}</span>` +
    `<span class="pc-rnghint">拖动数字排布，空行空列自动收起</span></div>` +
    `<div class="pc-sgcols">` +
    `<div class="pc-sggrid" style="${tpl}">${cells.join('')}</div>` +
    '<div class="pc-sgswap" aria-hidden="true"><svg class="pc-sgvec" viewBox="0 0 16 18" ' +
    `preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d="${ARROW_D}"/></svg></div>` +
    `<div class="pc-sgpoolgrid" style="${tpl}">${poolCells.join('')}</div>` +
    `</div>` +
    (fd.hint ? `<div class="pc-rnghint">${escAttr(fd.hint)}</div>` : '')
  );
}

/**
 * 装配槽位网格容器（.pc-slotgrid）：pointer 拖拽（右格→左格填入 / 左格换位 / 左格→右格移除）。
 * @param {HTMLElement} box .pc-slotgrid 容器
 * @param {object} ctx 字段上下文（commit 收口 save+apply+log）
 */
function mountSlotGrid(box, ctx) {
  const fid = box.dataset.id;
  const f = findFeature(fid);
  if (!f) return;
  const fd = findFieldDescriptor(f, box.dataset.fkey);
  if (!fd) return;
  const c = configs[fid];
  const rows = Math.max(1, fd.rows || 3);
  const cols = Math.max(1, fd.cols || 3);
  const size = rows * cols;
  // 数据自愈：形状不符（旧存档/脏值）回默认副本并落一次盘。
  // 必须 slice：registry 只在键缺失时克隆 defaults，直接取引用会被下面的写回穿默认值。
  let repaired = false;
  if (!Array.isArray(c[fd.key]) || c[fd.key].length !== size) {
    const def = Array.isArray(f.defaults[fd.key]) ? f.defaults[fd.key].slice(0, size) : [];
    while (def.length < size) def.push(0);
    c[fd.key] = def;
    repaired = true;
  }
  const arr = c[fd.key];

  /** @type {Map<string, *>} 池项字符串 -> 原值（写回保留原类型） */
  const valByStr = new Map();
  (Array.isArray(fd.pool) ? fd.pool : []).forEach((v) => valByStr.set(String(v), v));
  /** 池字符串还原为原值（未知值按字符串写回） */
  const rawOf = (s) => (valByStr.has(s) ? valByStr.get(s) : s);

  /** @type {{el:HTMLElement, src:'cell'|'pool', slot:number, value:string, sx:number, sy:number, moved:boolean, hover:HTMLElement|null}|null} */
  let drag = null;

  /**
   * 丢手落点：先查左侧已装配格（逐格 rect），再查右九宫格整块（拖回任意位置即移除）。
   * @param {number} x 指针 clientX
   * @param {number} y 指针 clientY
   * @returns {HTMLElement|null} 命中的左格 / 右网格容器 / null
   */
  const hitTest = (x, y) => {
    const cells = box.querySelectorAll('.pc-sggrid .pc-sgcell');
    for (const cell of cells) {
      const r = cell.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return cell;
    }
    const pool = box.querySelector('.pc-sgpoolgrid');
    if (pool) {
      const r = pool.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return pool;
    }
    return null;
  };

  /**
   * 执行落点变更：右格→左格填入（目标格原值自动回池）；左格→左格交换（目标空则原格清空）；
   * 左格→右格清空该格。无净变化时返回 false（不触发提交）。
   * @param {object} d 拖拽态
   * @param {HTMLElement} target 落点（左格或右网格容器）
   * @returns {boolean} 是否改动了 arr
   */
  const applyDrop = (d, target) => {
    if (target.classList.contains('pc-sgpoolgrid')) {
      // 落回右九宫格：已装配项移除（池由「全量 - 已占用」渲染，自动出现）
      if (d.src !== 'cell' || !occupied(arr[d.slot])) return false;
      arr[d.slot] = 0;
      return true;
    }
    const slot = Number(target.dataset.slot);
    if (d.src === 'cell') {
      if (slot === d.slot) return false;
      const moved = arr[d.slot];
      arr[d.slot] = arr[slot];
      arr[slot] = moved;
      return true;
    }
    // 右格 → 左格：直接覆盖（原值回到池，渲染时自动出现）
    if (String(arr[slot]) === String(rawOf(d.value))) return false;
    arr[slot] = rawOf(d.value);
    return true;
  };

  /** 拖拽移动：越阈值后进入拖动态并高亮落点 */
  const onMove = (ev) => {
    if (!drag) return;
    if (!drag.moved) {
      if (Math.abs(ev.clientX - drag.sx) + Math.abs(ev.clientY - drag.sy) < DRAG_SLOP_PX) return;
      drag.moved = true;
      drag.el.classList.add('pc-sgdrag');
    }
    if (ev.cancelable) ev.preventDefault();
    const hit = hitTest(ev.clientX, ev.clientY);
    if (hit !== drag.hover) {
      if (drag.hover) drag.hover.classList.remove('pc-sghover');
      drag.hover = hit;
      if (hit) hit.classList.add('pc-sghover');
    }
  };

  /** 松手：清理视觉效果；真移动且落在有效目标上才改数据 → 重刷重绑 → 存档热更 */
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    const d = drag;
    drag = null;
    if (!d) return;
    d.el.classList.remove('pc-sgdrag');
    if (d.hover) d.hover.classList.remove('pc-sghover');
    if (!d.moved || !d.hover) return;
    if (!applyDrop(d, d.hover)) return;
    box.innerHTML = slotGridInnerHTML(arr, fd);
    bind();
    ctx.commit();
  };

  /** 起拖：记住来源与锚点，move/up 挂 window（指针移出面板仍持续送达） */
  const onDown = (e) => {
    if (drag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = e.currentTarget;
    const isCell = el.classList.contains('pc-sgon');
    const isPool = el.classList.contains('pc-sgpon');
    if (!isCell && !isPool) return;
    if (e.cancelable) e.preventDefault();
    drag = {
      el,
      src: isCell ? 'cell' : 'pool',
      slot: isCell ? Number(el.dataset.slot) : -1,
      value: el.dataset.v,
      sx: e.clientX,
      sy: e.clientY,
      moved: false,
      hover: null,
    };
    try {
      el.setPointerCapture(e.pointerId);
    } catch (err) {
      /* 不支持则靠 window 冒泡兜底 */
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  /** 给当前可拖元素（左格已装配项 + 右格未装配项）挂起拖 */
  const bind = () => {
    box.querySelectorAll('.pc-sgcell.pc-sgon, .pc-sgcell.pc-sgpon').forEach((el) => {
      el.addEventListener('pointerdown', onDown);
    });
  };

  box.innerHTML = slotGridInnerHTML(arr, fd);
  bind();
  if (repaired) ctx.commit();
}

/** 槽位网格类型（box 容器，有状态装配 assemble/sync 同源 mountSlotGrid；interface 形状见 index.js 头注释） */
export const slotgridType = {
  type: 'slotgrid',
  kind: 'box',
  cls: 'pc-slotgrid',
  render: (val, fd) => slotGridInnerHTML(val, fd),
  assembleSel: '.pc-slotgrid',
  assemble: mountSlotGrid,
  sync: mountSlotGrid,
};
