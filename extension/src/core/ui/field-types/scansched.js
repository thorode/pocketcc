/**
 * 扫描时段字段类型 module（type:'scansched'，卡车争夺：默认 / 全天固定 / 自定义 三种策略）。
 *
 * 一个容器承载三块编辑区（按 scanMode 切换）：
 *   默认     —— 无编辑区（时段分布/频率由热力条与「当前刷新频率」只读行表达，不重复列清单）；
 *   全天固定 —— 一个扫描间隔走全天（不再提供静默时段）；
 *   自定义   —— 逐行 [起 ~ 止 ▶ 间隔 秒 ×]，可增删；未覆盖的时间不扫，开始≥结束视为跨午夜。
 * 模式按钮下方是全天扫描热力条（.pc-sch-track）：fd.track(c) 给出展开时段表与当前时刻，
 *   暖色=高频、深蓝=低频、空底=该时间不扫描，白色游标=当前时刻（当前所处时段只靠这条表达，
 *   不再在只读文本里重复）。不给 fd.track 的使用方不渲染该条（保持通用）。
 *   游标每 30s 一拍，且面板由收起转展开时立即补一拍：每拍优先走 assemble 挂上的 ctx 实时求值
 *   fd.track(c).nowSec（跨午夜/服务器校时/长时间收起后重开都自愈），求值不可用才退回
 *   首次渲染快照 + 本地钟差外推。时钟不可用（nowSec 非有限数）不画游标；之后求值恢复则补建。
 * 控件仍是原生 <input type=time>（外观/上下键/校验不变），只在 mount 里补一层数字键入：
 *   自己攒 0-9 键、按 HHMM / HMM 解析后整体回写 value，解决原生分段输入要求两次按键间隔很短的问题
 *   （830 / 0830 都能慢敲，不要求连打速度）。
 *
 * 值落顶层标量键（scanMode / scanFixedIv / scanSegs），
 *   与 registry.assignDefaults「数组拷两层、对象只拷一层」的口径对齐——容器型字段不引入嵌套对象共享。
 * 只做编辑与提交：间隔下限（4s）与时段展开由 feat 侧 configure 统一钳制。
 * 自定义行最多 24 行（与 feat 侧 sanitizeScan 的截断上限同源，add 到顶即不再追加）。
 *
 * 依赖面 = dom.js（escAttr）+ ctx（assemble 钩子挂装配级 ctx，供 ticker 实时求值）；不反查 fields.js/wire.js。
 */
import { escAttr } from '../dom.js';

const MODES = [
  { value: 'default', label: '默认' },
  { value: 'fixed', label: '全天固定' },
  { value: 'custom', label: '自定义时段' },
];

/** HH:MM 原样（非法给兜底），渲染用 */
function hm(v, dflt) {
  return /^\d{1,2}:\d{2}$/.test(String(v || '')) ? String(v) : dflt || '00:00';
}

/** 取自定义时段数组（非数组就地置 []，镜像 timeranges） */
function segsOf(c) {
  if (!Array.isArray(c.scanSegs)) c.scanSegs = [];
  return c.scanSegs;
}

/** 取行对象（越界返回 null） */
function rowOf(c, idx) {
  const list = segsOf(c);
  return idx >= 0 && idx < list.length ? list[idx] : null;
}

/** 间隔（秒）→ 热力档：≤5 极高频红 / 6–12 高频橙 / 13–20 中频浅蓝 / >20 低频深蓝 */
function toneOf(iv) {
  const n = Number(iv) || 0;
  if (n <= 5) return 'hot';
  if (n <= 12) return 'warm';
  if (n <= 20) return 'mid';
  return 'low';
}

/** 当日秒偏移 → 时间条百分比（保留两位，够游标与段边界对齐） */
function pct(sec) {
  return ((sec / 86400) * 100).toFixed(2);
}

/** 当日秒偏移 → HH:MM（取模 24h） */
function secHM(sec) {
  const s = ((Math.round(sec) % 86400) + 86400) % 86400;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
}

/** 热力档 → 面板配色变量（与图例 .pc-sch-k.tone-* 同源，变量定义在 .pc-sch-track 上） */
function toneVar(iv) {
  return 'var(--pc-sch-' + toneOf(iv) + ')';
}

/**
 * 全天扫描热力条：0:00–24:00 一条横轴，按段间隔着色 + 白线游标标当前时刻。
 *   色带用单条 linear-gradient 画在 .pc-sch-bar 上：整条一次光栅化，段与段之间
 *   不会出现逐段元素布局造成的细缝/高矮差；每段只留一个透明热区 span 承载 hover 提示。
 *   数据全部来自 fd.track(c) = { segs:[{s,e,iv}], nowSec, atMs? }（秒偏移口径与 feat 调度同源）；
 *   data-now / data-at 是 ticker 实时求值失败时的外推锚点（渲染时刻 nowSec + 本地钟 Date.now）；
 *   nowSec 为 null 或非有限数（时钟不可用）时不画游标、不记锚点。
 * @param {object} c 该功能当前配置
 * @param {object} fd 字段描述符（track 提供者）
 * @returns {string}
 */
function trackHTML(c, fd) {
  if (typeof fd.track !== 'function') return '';
  const t = fd.track(c) || {};
  const segs = (Array.isArray(t.segs) ? t.segs : []).filter((x) => x && x.e > x.s);
  const rawNow = Number(t.nowSec);
  // nowSec 为 null（时钟不可用）时 Number(null)=0 仍是有限数，须先排除 null/undefined 再判有限
  const hasNow = t.nowSec != null && Number.isFinite(rawNow);
  const now = hasNow ? ((Math.round(rawNow) % 86400) + 86400) % 86400 : 0;
  const at = Number(t.atMs);
  // 渐变 stops：段区间上色、未覆盖区间透明（透出条底色=不扫描），边界与热区同源
  const stops = [];
  let acc = 0;
  const hot = segs
    .map((x) => {
      const s = (x.s / 86400) * 100;
      const e = (x.e / 86400) * 100;
      if (s > acc) stops.push(`rgba(0,0,0,0) ${acc.toFixed(2)}% ${s.toFixed(2)}%`);
      stops.push(`${toneVar(x.iv)} ${s.toFixed(2)}% ${e.toFixed(2)}%`);
      acc = Math.max(acc, e);
      return (
        `<span class="pc-sch-seg" style="left:${pct(x.s)}%;width:${pct(x.e - x.s)}%"` +
        ` title="${escAttr(secHM(x.s))}–${escAttr(secHM(x.e === 86400 ? 0 : x.e))} · ${Number(x.iv) || 0}s"></span>`
      );
    })
    .join('');
  if (acc < 100) stops.push(`rgba(0,0,0,0) ${acc.toFixed(2)}% 100%`);
  const bg = stops.length ? ` style="background:linear-gradient(to right,${stops.join(',')})"` : '';
  const axis = ['0:00', '6:00', '12:00', '18:00', '24:00'].map((x) => `<span>${x}</span>`).join('');
  const legend =
    `<span class="pc-sch-lgi"><i class="pc-sch-k tone-hot"></i>≤5s</span>` +
    `<span class="pc-sch-lgi"><i class="pc-sch-k tone-warm"></i>6–12s</span>` +
    `<span class="pc-sch-lgi"><i class="pc-sch-k tone-mid"></i>13–20s</span>` +
    `<span class="pc-sch-lgi"><i class="pc-sch-k tone-low"></i>&gt;20s</span>` +
    `<span class="pc-sch-lgi"><i class="pc-sch-k tone-none"></i>不扫描</span>`;
  return (
    `<div class="pc-sch-track"${hasNow ? ` data-now="${now}"` : ''} data-at="${Number.isFinite(at) ? at : Date.now()}">` +
    `<div class="pc-sch-bar"${bg} role="img" aria-label="全天扫描时段示意${hasNow ? `，当前 ${secHM(now)}` : ''}">` +
    `${hot}${hasNow ? `<span class="pc-sch-cur" style="left:${pct(now)}%"></span>` : ''}</div>` +
    `<div class="pc-sch-axis">${axis}</div>` +
    `<div class="pc-sch-legend">${legend}</div>` +
    `</div>`
  );
}

/**
 * 只重绘热力条（编辑区不动）：改动落定后让段色/边界立刻跟上新配置，
 * 又不像 ctx.refresh 那样整块重建、打断连续编辑或丢焦点。须在 commit 之后调（那时 feat 段表已重算）。
 * @param {object} ctx 事件级字段上下文 { c, fd, box }
 */
function refreshTrack(ctx) {
  if (typeof ctx.fd.track !== 'function' || !ctx.box) return;
  const host = ctx.box.querySelector('.pc-sch-track');
  if (!host) return;
  host.outerHTML = trackHTML(ctx.c, ctx.fd);
}

/** 模式按钮 + 热力条 + 当前策略的编辑区 */
function modeHTML(c, fd) {
  const mode = c.scanMode === 'fixed' || c.scanMode === 'custom' ? c.scanMode : 'default';
  const tabs = MODES.map(
    (m) =>
      `<button type="button" class="pc-sch-mode${m.value === mode ? ' active' : ''}" data-mode="${m.value}" aria-pressed="${m.value === mode}">${m.label}</button>`,
  ).join('');
  let body;
  if (mode === 'fixed') {
    body =
      `<div class="pc-sch-frow"><span class="pc-sch-flab">扫描间隔</span>` +
      `<input type="number" class="pc-sch-iv" data-part="fixedIv" min="4" step="1" value="${escAttr(c.scanFixedIv)}">` +
      `<span class="pc-sch-unit">秒</span></div>` +
      `<div class="pc-rnghint">全天统一节奏，最小 4 秒（游戏列表重随机节流下限 3 秒 + 1 秒请求往返余量）。</div>`;
  } else if (mode === 'custom') {
    const rows = segsOf(c)
      .map(
        (r, i) =>
          `<div class="pc-sch-row">` +
          `<input type="time" class="pc-tinp pc-sch-time" data-part="start" data-idx="${i}" value="${escAttr(hm(r && r.start, '00:00'))}">` +
          `<span class="pc-tdash">~</span>` +
          `<input type="time" class="pc-tinp pc-sch-time" data-part="end" data-idx="${i}" value="${escAttr(hm(r && r.end, '00:00'))}">` +
          `<span class="pc-sch-ico" title="扫描间隔">▶</span>` +
          `<input type="number" class="pc-sch-iv" data-part="iv" data-idx="${i}" min="4" step="1" value="${escAttr(r && r.iv)}">` +
          `<span class="pc-sch-unit">秒</span>` +
          `<button type="button" class="pc-sch-del" data-idx="${i}" title="删除时段" aria-label="删除时段">×</button>` +
          `</div>`,
      )
      .join('');
    body =
      `<div class="pc-sch-rows">${rows || '<div class="pc-rnghint">无时段，点下方＋添加；空表 = 不扫描</div>'}</div>` +
      `<button type="button" class="pc-sch-add">＋ 添加时段</button>` +
      `<div class="pc-rnghint">未覆盖的时间不扫描；开始≥结束视为跨午夜；最多 24 行，间隔最小 4 秒。时间直接敲数字：830 / 0830 都行，不要求连打速度。</div>`;
  } else {
    // 默认策略：分布与频率均由热力条（段色 + 图例 + 游标）表达，不再重复列时段清单；
    // 具体秒数看「当前刷新频率」只读行，想改就切「自定义时段」。
    body = '';
  }
  return `<div class="pc-sch-modes" role="group" aria-label="扫描策略">${tabs}</div>${trackHTML(c, fd)}${body}`;
}

// ── 原生 type=time 的数字键入层（只在 mount 里接面板级委托，作用域限 .pc-sch-time）──
// 原生分段输入约 1s 内要连打两次数字才会拼成两位数；这里只接管 0-9：攒缓冲、按 HHMM / HMM 解析后整体回写。
// 规则：默认从「时」收——1 位=时；2 位 ≤23 仍是时，否则第 2 位起进分；点右半边则从「分」开始收（1 位=0X 分）。
// 写完派发 input（内存同步）/ change（完整一轮才派发，触发 commit）。
const typingStateMap = new WeakMap();

function typingState(inp) {
  let st = typingStateMap.get(inp);
  if (!st) {
    st = { buf: '', anchor: 'h' };
    typingStateMap.set(inp, st);
  }
  return st;
}

function timeParts(v) {
  const mm = /^(\d{1,2}):(\d{2})/.exec(v || '');
  return mm
    ? { h: Math.min(23, parseInt(mm[1], 10)), m: Math.min(59, parseInt(mm[2], 10)) }
    : { h: 0, m: 0 };
}

function pad2(n) {
  return (n < 10 ? '0' : '') + n;
}

function writeTime(inp, h, m) {
  inp.value = pad2(Math.max(0, Math.min(23, h | 0))) + ':' + pad2(Math.max(0, Math.min(59, m | 0)));
}

function fire(inp, type) {
  inp.dispatchEvent(new Event(type, { bubbles: true }));
}

function digitInto(inp, d) {
  const st = typingState(inp);
  const cur = timeParts(inp.value);
  st.buf += d;
  const buf = st.buf;
  let h = cur.h;
  let m = cur.m;
  let done = false;
  if (st.anchor === 'm') {
    if (buf.length === 1) {
      m = parseInt(buf, 10);
    } else {
      m = parseInt(buf.slice(0, 2), 10);
      done = true;
    }
  } else if (buf.length === 1) {
    h = parseInt(buf, 10);
  } else {
    const two = parseInt(buf.slice(0, 2), 10);
    const hd = two <= 23 ? 2 : 1;
    h = two <= 23 ? two : parseInt(buf.charAt(0), 10);
    const rem = buf.slice(hd);
    if (rem.length === 1) m = parseInt(rem, 10);
    else if (rem.length >= 2) {
      m = parseInt(rem.slice(0, 2), 10);
      done = true;
    }
  }
  writeTime(inp, h, m);
  fire(inp, 'input');
  if (done) {
    st.buf = '';
    fire(inp, 'change');
  }
}

/**
 * 单条时间条的游标推进（一拍）。
 *   优先向 assemble 挂上的装配级 ctx 实时求值 fd.track(c).nowSec——跨午夜、服务器校时、面板收起
 *   很久后重开都能一次归位；求值不可用（无 ctx / 时钟未就绪 / 求值抛错）则退回首次渲染快照
 *   （data-now + data-at）按本地钟差外推。
 *   首次渲染时时钟不可用而没画游标（无 .pc-sch-cur），本次求值有效则补建一根。
 * @param {Element} track .pc-sch-track 元素
 */
function tickTrack(track) {
  const bar = track.querySelector('.pc-sch-bar');
  if (!bar) return;
  let live = null;
  const box = track.closest ? track.closest('.pc-sch') : null;
  const ctx = box && box.__pcScanCtx;
  if (ctx && ctx.fd && typeof ctx.fd.track === 'function') {
    try {
      const t = ctx.fd.track(ctx.c) || {};
      const n = Number(t.nowSec);
      if (t.nowSec != null && Number.isFinite(n)) live = n;
    } catch (e) {
      /* 求值异常：退回快照外推，不打断 ticker */
    }
  }
  let sec;
  if (live != null) {
    sec = live;
    // 回写锚点：下次求值不可用时从这个时刻继续外推
    track.dataset.now = String(((Math.round(live) % 86400) + 86400) % 86400);
    track.dataset.at = String(Date.now());
  } else {
    const now0 = Number(track.dataset.now);
    const at = Number(track.dataset.at);
    if (!isFinite(now0) || !isFinite(at)) return; // 时钟不可用且无锚点：不画也不推
    sec = now0 + (Date.now() - at) / 1000;
  }
  sec = ((Math.round(sec) % 86400) + 86400) % 86400;
  let cur = track.querySelector('.pc-sch-cur');
  if (!cur) {
    if (live == null) return;
    const doc = track.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;
    cur = doc.createElement('span');
    cur.className = 'pc-sch-cur';
    bar.appendChild(cur);
  }
  cur.style.left = pct(sec) + '%';
}

/**
 * 时间条游标 ticker：每 30s 一拍（面板不可见时跳过），面板由 hidden 转可见时立即补一拍。
 *   拍内推进逻辑见 tickTrack（优先实时求值、快照外推兜底）。
 *   收起期间不跑是省开销，但重开必须立刻归位——否则跨午夜后第一眼看到的还是收起前的位置
 *   （openPanel 只翻 hidden、不重建时间条，旧位置会一直显示到下个 30s 拍）。
 * @param {Element} panel 面板根
 */
function mountTrackTicker(panel) {
  if (panel.__pcSchTicker) return;
  panel.__pcSchTicker = true;
  const tickAll = () => {
    if (typeof panel.getClientRects === 'function' && !panel.getClientRects().length) return;
    panel.querySelectorAll('.pc-sch-track').forEach(tickTrack);
  };
  const h = setInterval(tickAll, 30000);
  // node 测试环境：句柄带 unref 时不让常驻 ticker 拖住进程退出（浏览器 setInterval 返回数字，无此方法）
  if (h && typeof h.unref === 'function') h.unref();
  // 收起→展开（openPanel 只翻 hidden 属性）：立即补一拍，不等下个 30s
  if (typeof MutationObserver === 'function') {
    try {
      new MutationObserver(() => {
        if (!panel.hidden) tickAll();
      }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    } catch (e) {
      /* 观察器不可用：仅靠定时器 */
    }
  }
}

/**
 * 面板级装配：数字键入层与时间条游标 ticker 每面板各装一次（卡体重建不重绑）。
 * @param {Element} panel 面板根
 */
function mount(panel) {
  mountTimeTyping(panel);
  mountTrackTicker(panel);
}

/**
 * 原生 type=time 的数字键入层：自己攒 0-9 键，按 HHMM / HMM 解析后整体回写 value。
 * @param {Element} panel 面板根
 */
function mountTimeTyping(panel) {
  if (panel.__pcScanTyping) return;
  panel.__pcScanTyping = true;
  panel.addEventListener('pointerdown', (e) => {
    const inp = e.target && e.target.closest ? e.target.closest('input.pc-sch-time') : null;
    if (!inp) return;
    const rect = inp.getBoundingClientRect();
    const st = typingState(inp);
    st.buf = '';
    st.anchor = e.clientX - rect.left < rect.width * 0.5 ? 'h' : 'm';
  });
  panel.addEventListener('focusin', (e) => {
    const inp = e.target;
    if (inp && inp.classList && inp.classList.contains('pc-sch-time')) typingState(inp).buf = '';
  });
  panel.addEventListener('keydown', (e) => {
    const inp = e.target;
    if (!inp || !inp.classList || !inp.classList.contains('pc-sch-time')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key >= '0' && e.key <= '9' && e.key.length === 1) {
      e.preventDefault();
      digitInto(inp, e.key);
      return;
    }
    if (e.key === 'Enter' || e.key === 'Escape') typingState(inp).buf = '';
  });
}

/** 扫描时段类型（box 容器；interface 形状见 index.js 头注释） */
export const scanschedType = {
  type: 'scansched',
  kind: 'box',
  cls: 'pc-sch',
  render(val, fd, c) {
    void val;
    return modeHTML(c, fd);
  },
  mount: mount,
  // 装配时把装配级 ctx 挂到容器上：ticker 每拍据此实时求值 fd.track(c).nowSec（跨午夜/校时自愈）
  assembleSel: '.pc-sch',
  assemble(box, ctx) {
    box.__pcScanCtx = ctx;
  },
  events: [
    {
      on: 'click',
      sel: '.pc-sch-mode',
      run(e, ctx) {
        const btn = e.target.closest('.pc-sch-mode');
        if (!btn) return;
        ctx.c.scanMode = btn.dataset.mode;
        ctx.commit(); // 先落盘让 feat 重算段表，再整块重绘（track 读的是运行时段表）
        ctx.refresh();
      },
    },
    {
      on: 'click',
      sel: '.pc-sch-add',
      run(e, ctx) {
        if (segsOf(ctx.c).length >= 24) return; // 与 feat 侧 sanitizeScan 的 24 行上限同源，到顶不再追加
        segsOf(ctx.c).push({ start: '09:00', end: '18:00', iv: 60 });
        ctx.commit();
        ctx.refresh();
      },
    },
    {
      on: 'click',
      sel: '.pc-sch-del',
      run(e, ctx) {
        const btn = e.target.closest('.pc-sch-del');
        if (!btn) return;
        const list = segsOf(ctx.c);
        const idx = +btn.dataset.idx;
        if (idx < 0 || idx >= list.length) return;
        list.splice(idx, 1);
        ctx.commit();
        ctx.refresh();
      },
    },
    {
      // 敲字实时同步进内存（不落盘）：防止未 blur 的编辑被增删/切策略的整块重绘吞掉
      on: 'input',
      sel: '.pc-sch-time,.pc-sch-iv',
      run(e, ctx) {
        const el = e.target;
        const part = el.dataset.part;
        const idx = +el.dataset.idx;
        if (el.classList.contains('pc-sch-time')) {
          const row = rowOf(ctx.c, idx);
          if (row) row[part === 'end' ? 'end' : 'start'] = el.value;
          return;
        }
        if (part === 'fixedIv') {
          ctx.c.scanFixedIv = el.value;
        } else if (part === 'iv') {
          const row = rowOf(ctx.c, idx);
          if (row) row.iv = el.value;
        }
      },
    },
    {
      on: 'change',
      sel: '.pc-sch-time',
      run(e, ctx) {
        const el = e.target;
        const row = rowOf(ctx.c, +el.dataset.idx);
        if (row) row[el.dataset.part === 'end' ? 'end' : 'start'] = el.value || '00:00';
        ctx.commit();
        refreshTrack(ctx);
      },
    },
    {
      on: 'change',
      sel: '.pc-sch-iv',
      run(e, ctx) {
        const el = e.target;
        const part = el.dataset.part;
        let n = parseInt(el.value, 10);
        if (!isFinite(n)) n = part === 'fixedIv' ? 30 : 60;
        n = Math.max(4, n);
        el.value = n;
        if (part === 'fixedIv') {
          ctx.c.scanFixedIv = n;
        } else {
          const row = rowOf(ctx.c, +el.dataset.idx);
          if (row) row.iv = n;
        }
        ctx.commit();
        refreshTrack(ctx);
      },
    },
  ],
};
