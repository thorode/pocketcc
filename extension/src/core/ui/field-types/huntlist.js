/**
 * 怪物清单字段类型 module（type:'huntlist'，自动打野）。
 *
 * T2（架构审查候选 1）：render 迁自 fields.js 的 huntListInnerHTML，events 迁自 wire.js 的 huntlist change 委托。
 * 行集由 fd.catalog 驱动（可为运行时反查游戏表的 getter）；catalog 对齐与 key 反查收进本 module 内部 helper，
 * 不再依赖 wire.js boxTarget 的 align 钩子。dispatch 键 = fd.type，故旧 `.pc-hl:not(.pc-ct)` 类名撞车 hack 自然退役
 * （表格型 ctrlrow 容器同类名 pc-hl，但 fd.type='ctrlrow' 不会命中本 module）。
 *
 * 依赖面 = dom.js（escAttr / PLACEHOLDER_UNLIMITED）+ ctx；不反查 fields.js/wire.js。
 * 「已打」只读格（.pc-hlstat[data-hlstat] ← fd.todayText(key)）经本 module refreshText 钩子就地改文本
 *   （T5：panel.refreshTexts 的 data-hlstat 硬编分支退役，收编进 module，与 itemlist istock/ibought 同口径）。
 */
import { escAttr, PLACEHOLDER_UNLIMITED } from '../dom.js';

/** 正整数读数（0/NaN = 未设置） */
const posInt = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n | 0 : 0;
};

/**
 * 某行的等级齿轮 title 文案：自定义端点优先，缺失端点用系统默认补；两端都没有 →「自动」。
 * @param {object} r 存档行
 * @param {object|null} b 系统区间 {min,max,defMin,defMax,step,hint}
 * @returns {{text:string,custom:boolean}}
 */
function levelChipView(r, b) {
  const oMin = posInt(r && r.lvMin);
  const oMax = posInt(r && r.lvMax);
  const dMin = b ? posInt(b.defMin) : 0;
  const dMax = b ? posInt(b.defMax) : 0;
  let lo = oMin || dMin;
  let hi = oMax || dMax;
  if (!lo && !hi) return { text: '自动', custom: false };
  if (!lo) lo = hi;
  if (!hi) hi = lo;
  if (lo > hi) {
    const t = lo;
    lo = hi;
    hi = t;
  }
  const custom = !!(oMin || oMax) && !(b && lo === dMin && hi === dMax);
  return { text: lo === hi ? String(lo) : lo + '–' + hi, custom };
}

/** 系统区间：取 fd.levelBounds（可能触发后台 1029 查询），异常/缺省回 null */
function boundsFor(fd, mo) {
  if (!mo || typeof fd.levelBounds !== 'function') return null;
  try {
    return fd.levelBounds(mo) || null;
  } catch {
    return null;
  }
}

/**
 * 就地重画一枚齿轮按钮（确定/恢复默认后调用，不整卡重绘）。
 * @param {object} ctx 字段上下文
 * @param {string} key 行 key
 */
function paintLevelBtn(ctx, key) {
  const list = Array.isArray(ctx.c[ctx.fd.key]) ? ctx.c[ctx.fd.key] : [];
  let row = null;
  for (const r of list) if (r && r.key === key) row = r;
  if (!row) return;
  const mo = (ctx.fd.catalog || []).find((m) => m && m.key === key);
  const view = levelChipView(row, mo ? boundsFor(ctx.fd, mo) : null);
  for (const btn of ctx.box.querySelectorAll('.pc-lvbtn')) {
    if (btn.dataset.lv !== key) continue;
    btn.title = '等级：' + view.text + ' · 点击设置';
    btn.classList.toggle('pc-lvcustom', view.custom);
  }
}

/** 按 key 找已对齐存档行下标（对话框不在行节点内，不能走 rowIdx） */
function findRowIdx(ctx, key) {
  alignCatalog(ctx);
  const list = ctx.c[ctx.fd.key];
  if (!Array.isArray(list)) return -1;
  for (let i = 0; i < list.length; i++) if (list[i] && list[i].key === key) return i;
  return -1;
}

/**
 * 把输入端点收进系统范围并按步进对齐；返回 null 表示清空（跟随系统）。
 * @param {object|null} b 系统区间
 * @param {number} a FROM 原值（NaN/0=空）
 * @param {number} c TO 原值（NaN/0=空）
 * @returns {{min:number,max:number}|null}
 */
function normalizeLevelInput(b, a, c) {
  let lo = Number.isFinite(a) && a > 0 ? a | 0 : 0;
  let hi = Number.isFinite(c) && c > 0 ? c | 0 : 0;
  if (!lo && !hi) return null;
  if (b) {
    if (!lo) lo = posInt(b.defMin);
    if (!hi) hi = posInt(b.defMax);
    const step = posInt(b.step) || 1;
    if (step > 1) {
      if (lo) lo = Math.round(lo / step) * step;
      if (hi) hi = Math.round(hi / step) * step;
    }
    if (lo && b.min && lo < b.min) lo = b.min;
    if (hi && b.max && hi > b.max) hi = b.max;
    if (lo && b.max && lo > b.max) lo = b.max;
    if (hi && b.min && hi < b.min) hi = b.min;
  } else {
    if (!lo) lo = hi;
    if (!hi) hi = lo;
  }
  if (!lo && !hi) return null;
  if (lo > hi) {
    const t = lo;
    lo = hi;
    hi = t;
  }
  if (b && lo === posInt(b.defMin) && hi === posInt(b.defMax)) return null;
  return { min: lo, max: hi };
}

/**
 * 内层 HTML：每种怪一行（行集由 fd.catalog 给出），逐行可编辑。
 * 列：怪物 | 方式（select）| 攻打数量（0=不限）| 已打（只读，fd.todayText(key)）| ⚙ 等级（无等级入口的行留空）| ☑ 参与。
 * 行序恒等于本次渲染的 fd.catalog 下标，行身份同时钉在 data-hkey 上（目录刷新重排后委托靠 key 回写）。
 * 签名照渲染表 (val, fd, c, fid)，用 val/fd/fid（c 不用）。
 * @param {Array<object>} list 当前清单（configs[fid][fd.key]，按 key 匹配）
 * @param {object} fd 字段描述符（label / hint / todayText / catalog）
 * @param {string} fid 功能 id（「已打」只读格挂 data-fid 供 refreshTexts 回查）
 * @returns {string}
 */
function huntListInnerHTML(list, fd, fid) {
  const catalog = fd.catalog || [];
  const stored = Array.isArray(list) ? list : [];
  const byKey = {};
  for (const r of stored) if (r && r.key) byKey[r.key] = r;
  const today = typeof fd.todayText === 'function' ? fd.todayText : () => '';
  const optsHTML = (modes, sel) =>
    (modes || [])
      .map(
        (o) =>
          `<option value="${escAttr(String(o.value))}"${String(o.value) === String(sel) ? ' selected' : ''}>${escAttr(String(o.label))}</option>`,
      )
      .join('');
  const head =
    `<div class="pc-hlrow pc-hlhead">` +
    `<span class="pc-hlname">怪物</span>` +
    `<span class="pc-hlmode">方式</span>` +
    `<span class="pc-hlcnt">数量</span>` +
    `<span class="pc-hldone">已打</span></div>`;
  const rows = catalog
    .map((mo, i) => {
      const r = byKey[mo.key] || {};
      const count0 = Number.isFinite(r.count) ? r.count | 0 : mo.defaultCount | 0;
      const countCap = Number.isFinite(mo.maxCount) && mo.maxCount > 0 ? mo.maxCount | 0 : 0;
      const count = countCap > 0 && count0 > countCap ? countCap : count0;
      const mode = r.mode != null ? r.mode : mo.defaultMode;
      const on = r.on === undefined ? !!mo.defaultOn : !!r.on;
      // 行名可能被截断：title 带上完整怪名，悬停/长按可取全值（1.4.10 截断须有全值路径）
      const levelNote =
        mo.levelMode === 'dynamic'
          ? '搜索等级由本地表实时反查'
          : mo.levelMode === 'server'
            ? '搜索等级由服务端下发'
            : '';
      const title = mo.openItem
        ? `${mo.label} · 用求救信(${mo.openItem})开营 · 无每日上限`
        : `${mo.label} · groupType ${mo.groupType} / pointType ${mo.pointType}${levelNote ? ' / ' + levelNote : ''}`;
      const hasLevel = mo.pointType === 1 || mo.pointType === 3;
      const lv = hasLevel ? levelChipView(r, boundsFor(fd, mo)) : { text: '', custom: false };
      // 齿轮入口：等级值不常显（避免整行视觉噪音），当前区间收在 title/弹层里
      const lvLine = hasLevel
        ? `<div class="pc-lvline"><button type="button" class="pc-lvbtn${lv.custom ? ' pc-lvcustom' : ''}" data-lv="${escAttr(String(mo.key))}" title="等级：${escAttr(lv.text)} · 点击设置" aria-label="设置「${escAttr(String(mo.label))}」的搜索等级区间">` +
          `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.14 12.94a7.1 7.1 0 0 0 .06-.94 7.1 7.1 0 0 0-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.61-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54A.5.5 0 0 0 13.9 2h-3.8a.5.5 0 0 0-.49.42l-.36 2.54c-.59.24-1.13.56-1.62.94l-2.39-.96a.5.5 0 0 0-.61.22L2.71 8.48a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.13.22.39.3.61.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.04.24.25.42.49.42h3.8c.24 0 .45-.18.49-.42l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.48 0 .61-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"/></svg></button></div>`
        : '';
      return (
        `<div class="pc-hlrow" data-idx="${i}" data-hkey="${escAttr(String(mo.key))}">` +
        `<span class="pc-hlname" title="${escAttr(title)}"><span class="pc-hllabel">${escAttr(String(mo.label))}</span></span>` +
        `<select class="pc-hlmode pc-hlsel" data-part="mode" title="攻打方式">${optsHTML(mo.modes, mode)}</select>` +
        `<input type="number" class="pc-hlcnt pc-hln" data-part="count" min="0"${countCap > 0 ? ` max="${countCap}"` : ''} step="1" value="${count > 0 ? count : ''}" placeholder="${PLACEHOLDER_UNLIMITED}" title="攻打数量；留空 = 不限${countCap > 0 ? `（上限 ${countCap}）` : ''}">` +
        `<span class="pc-fval pc-hlstat" data-fid="${fid}" data-fkey="${fd.key}" data-hlstat="${escAttr(String(mo.key))}" title="今日已打数量">${escAttr(String(today(mo.key) || ''))}</span>` +
        lvLine +
        `<input type="checkbox" class="pc-hlon pc-hlchk" data-part="on"${on ? ' checked' : ''} title="勾选=纳入猎杀范围" aria-label="纳入猎杀「${escAttr(String(mo.label))}」">` +
        `</div>`
      );
    })
    .join('');
  // 一次只编辑一行：共享弹层由齿轮打开，点层外/取消/Esc 都不落盘
  const lvDlg =
    `<dialog class="pc-lvdlg" aria-labelledby="pc-lvttl-${fid}">` +
    `<div class="pc-lvbox">` +
    `<div class="pc-lvttl"><span class="pc-lvname" id="pc-lvttl-${fid}">等级区间</span><span class="pc-lvsub"></span></div>` +
    `<div class="pc-lvinputs"><input class="pc-hln pc-lvfrom" type="number" inputmode="numeric" placeholder="自动" aria-label="起始等级"><span>–</span><input class="pc-hln pc-lvto" type="number" inputmode="numeric" placeholder="自动" aria-label="结束等级"></div>` +
    `<div class="pc-lvhint"></div>` +
    `<div class="pc-lvnote">留空 = 跟随系统默认，只影响搜索等级</div>` +
    `<div class="pc-lvacts"><button type="button" class="pc-lvreset" data-lvact="reset">恢复默认</button><span class="sp"></span>` +
    `<button type="button" class="pc-lvcancel" data-lvact="cancel">取消</button>` +
    `<button type="button" class="pc-lvok" data-lvact="ok">确定</button></div>` +
    `</div></dialog>`;
  return (
    `<div class="pc-hltop">` +
    `<span class="pc-rngtitle">${escAttr(fd.label || '怪物清单')}</span>` +
    `</div>` +
    head +
    (rows || '<div class="pc-rnghint">清单为空</div>') +
    lvDlg +
    (fd.hint ? `<div class="pc-rnghint">${escAttr(fd.hint)}</div>` : '')
  );
}

/**
 * 按 catalog 全量对齐存档数组：逐 key 保留已存值、补齐缺失行、剔除目录已删行，令「下标==catalog 下标==该行 key」。
 * 迁自 wire.js hlTarget 的 align 钩子。存档可能早于目录新增行或顺序错位，直接按下标写会勾到别的怪行、新 key 行永不落盘。
 * @param {object} ctx 字段上下文
 */
function alignCatalog(ctx) {
  const fd = ctx.fd;
  const c = ctx.c;
  if (!Array.isArray(fd.catalog)) return; // 无目录不对齐（本 module 仅 huntlist 命中，正常情况下恒有 catalog）
  const prev = Array.isArray(c[fd.key]) ? c[fd.key] : [];
  const stored = {};
  for (const r of prev) if (r && r.key) stored[r.key] = r;
  c[fd.key] = fd.catalog.map((mo) => {
    const old = stored[mo.key];
    return old
      ? { ...old }
      : { key: mo.key, count: mo.defaultCount | 0, mode: mo.defaultMode, on: !!mo.defaultOn };
  });
}

/**
 * 行下标：优先用该行 data-hkey 到（已对齐的）存档数组反查；目录刷新重排后「下标==DOM 行序」不再成立，
 * key 反查对静态/动态目录都等价（旧行无 hkey 仍按 data-idx 回落，行为不变）。迁自 wire.js hlIdx。
 * @param {Element} el 事件目标
 * @param {Array<object>} list 已对齐的存档数组
 * @returns {number} 行下标，未命中 -1
 */
function rowIdx(el, list) {
  const row = el && el.closest ? el.closest('.pc-hlrow') : null;
  const hk = row && row.dataset ? row.dataset.hkey : '';
  if (hk) {
    for (let i = 0; i < list.length; i++) if (list[i] && list[i].key === hk) return i;
  }
  const r = el && el.closest ? el.closest('.pc-hlrow[data-idx]') : null;
  return r ? +r.dataset.idx : -1;
}

/** 对齐 catalog + 反查行下标，返回 {list, idx}；越界/无目录返回 null */
function resolveRow(ctx, el) {
  alignCatalog(ctx);
  const list = ctx.c[ctx.fd.key];
  if (!Array.isArray(list)) return null;
  const idx = rowIdx(el, list);
  if (idx < 0 || idx >= list.length) return null;
  return { list, idx };
}

/**
 * 「已打」只读格就地改文本（panel.refreshTexts 的 .pc-fval 通路）：值按行 key 从 fd.todayText 取（无则不刷）。
 * 值随数据变、行结构不变，绝不整块重刷（勾选/方式/数量监听绑在行节点上）。
 * @param {Element} el .pc-fval.pc-hlstat 只读格（带 data-hlstat 行 key）
 * @param {object} ctx 字段上下文（fd = huntlist 顶层描述符）
 */
function refreshHuntText(el, ctx) {
  const key = el.dataset.hlstat;
  if (key == null || typeof ctx.fd.todayText !== 'function') return;
  const next = String(ctx.fd.todayText(key) || '');
  if (el.textContent !== next) el.textContent = next;
}

/** 怪物清单类型（box 容器，三路声明式 change 事件 + 只读格 refreshText；interface 形状见 index.js 头注释） */
export const huntlistType = {
  type: 'huntlist',
  kind: 'box',
  cls: 'pc-hl',
  render: (val, fd, c, fid) => huntListInnerHTML(val, fd, fid),
  refreshText: refreshHuntText,
  /**
   * 弹层点外关闭：原生 dialog 的模态遮罩点击目标是 dialog 自身（内容点击目标是内部节点），
   * 故只认 target===dialog；Esc 由浏览器原生关闭，取消语义天然成立（不提交）。
   * @param {Element} panel 面板根
   */
  mount(panel) {
    panel.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      const dlg = t.closest('.pc-lvdlg[open]');
      if (dlg && t === dlg && typeof dlg.close === 'function') dlg.close();
    });
  },
  events: [
    // 等级齿轮：打开共享弹层，预填当前自定义值或系统默认
    {
      on: 'click',
      sel: '.pc-lvbtn',
      run(e, ctx) {
        const btn = e.target.closest('.pc-lvbtn');
        const r = resolveRow(ctx, btn);
        if (!r) return;
        const dlg = ctx.box.querySelector('.pc-lvdlg');
        if (!dlg) return;
        const mo = (ctx.fd.catalog || [])[r.idx];
        if (!mo) return;
        const row = r.list[r.idx];
        const b = boundsFor(ctx.fd, mo);
        const from = dlg.querySelector('.pc-lvfrom');
        const to = dlg.querySelector('.pc-lvto');
        dlg.dataset.hkey = mo.key;
        dlg.querySelector('.pc-lvname').textContent = (mo.label || '') + ' · 等级区间';
        dlg.querySelector('.pc-lvsub').textContent = b ? b.hint || '' : '系统数据未就绪';
        from.value = posInt(row.lvMin) || (b ? posInt(b.defMin) : '') || '';
        to.value = posInt(row.lvMax) || (b ? posInt(b.defMax) : '') || '';
        for (const el of [from, to]) {
          if (b) {
            el.min = String(b.min);
            el.max = String(b.max);
            el.step = String(posInt(b.step) || 1);
            el.placeholder = '';
          } else {
            el.removeAttribute('min');
            el.removeAttribute('max');
            el.step = '1';
            el.placeholder = '自动';
          }
        }
        if (!from.value) from.placeholder = '自动';
        if (!to.value) to.placeholder = '自动';
        dlg.querySelector('.pc-lvhint').textContent = b
          ? '可填 ' + b.min + ' – ' + b.max + '，步进 ' + (posInt(b.step) || 1)
          : '留空 = 跟随系统；服务端数据就绪后自动校正';
        if (typeof dlg.showModal === 'function') dlg.showModal();
        else dlg.setAttribute('open', '');
        from.focus();
      },
    },
    // 弹层动作：恢复默认 / 取消 / 确定（只有确定与恢复默认落盘）
    {
      on: 'click',
      sel: '[data-lvact]',
      run(e, ctx) {
        const btn = e.target.closest('[data-lvact]');
        const dlg = btn.closest('.pc-lvdlg');
        if (!dlg) return;
        const key = dlg.dataset.hkey;
        const idx = findRowIdx(ctx, key);
        const act = btn.dataset.lvact;
        const close = () => {
          if (typeof dlg.close === 'function') dlg.close();
          else dlg.removeAttribute('open');
        };
        if (act === 'cancel') {
          close();
          return;
        }
        if (idx < 0) {
          close();
          return;
        }
        const mo = (ctx.fd.catalog || [])[idx];
        const row = ctx.c[ctx.fd.key][idx];
        if (act === 'reset') {
          delete row.lvMin;
          delete row.lvMax;
        } else if (act === 'ok') {
          const a = parseInt(dlg.querySelector('.pc-lvfrom').value, 10);
          const c = parseInt(dlg.querySelector('.pc-lvto').value, 10);
          const out = normalizeLevelInput(
            mo ? boundsFor(ctx.fd, mo) : null,
            isNaN(a) ? 0 : a,
            isNaN(c) ? 0 : c,
          );
          if (out) {
            row.lvMin = out.min;
            row.lvMax = out.max;
          } else {
            delete row.lvMin;
            delete row.lvMax;
          }
        } else {
          return;
        }
        paintLevelBtn(ctx, key);
        ctx.commit();
        close();
      },
    },
    // 参与开关：勾选=纳入猎杀范围（bool 就地写回，不重刷）
    {
      on: 'change',
      sel: '.pc-hlchk',
      run(e, ctx) {
        const r = resolveRow(ctx, e.target);
        if (!r) return;
        r.list[r.idx][e.target.dataset.part] = !!e.target.checked;
        ctx.commit();
      },
    },
    // 攻打方式：字符串键就地写回
    {
      on: 'change',
      sel: '.pc-hlsel',
      run(e, ctx) {
        const r = resolveRow(ctx, e.target);
        if (!r) return;
        r.list[r.idx][e.target.dataset.part] = e.target.value;
        ctx.commit();
      },
    },
    // 攻打数量：负归 0 + 该行硬上限钳位（0 仍表不限）+ count 0 留空回写（placeholder「不限」）
    {
      on: 'change',
      sel: '.pc-hln',
      run(e, ctx) {
        const el = e.target;
        const r = resolveRow(ctx, el);
        if (!r) return;
        const part = el.dataset.part;
        let v = parseInt(el.value, 10);
        if (isNaN(v) || v < 0) v = 0;
        if (part === 'count') {
          const cat = ctx.fd.catalog && ctx.fd.catalog[r.idx];
          const cap =
            cat && Number.isFinite(cat.maxCount) && cat.maxCount > 0 ? cat.maxCount | 0 : 0;
          if (cap > 0 && v > cap) v = cap;
        }
        el.value = part === 'count' && v === 0 ? '' : v;
        r.list[r.idx][part] = v;
        ctx.commit();
      },
    },
  ],
};
