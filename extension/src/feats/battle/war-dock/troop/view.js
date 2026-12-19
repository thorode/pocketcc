/** 兵种槽的环/缺口角标/补员计划气泡内容（dock/view 只做 DOM 与事件装配）。 */
import { esc } from '../dock/format.js';
import { fmtLargeNum } from '../../../../core/map.js';
import { l10n } from '../../../../core/acl/l10n.js';
import { addCost, emptyCost } from './plan/shared.js';

/**
 * 统计块三格：[标签, 值, 色调]（色调 ok/warn/bad/info；缺省空）。
 * @param {Array<Array<string>>} items
 * @returns {string}
 */
export function statsHtml(items) {
  var out = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i];
    // 空标签格（如战斗预设第四格「行军状态」只显示值）不渲染 .k，避免留空行
    out.push(
      '<div class="stat">' +
        (it[0] ? '<div class="k">' + esc(it[0]) + '</div>' : '') +
        '<div class="v' +
        (it[2] ? ' ' + it[2] : '') +
        '">' +
        esc(it[1]) +
        '</div></div>',
    );
  }
  return '<div class="stats' + (items.length === 4 ? ' four' : '') + '">' + out.join('') + '</div>';
}

/**
 * 统一键值行（行军状态等）。
 * @param {string} k 键
 * @param {string} v 值
 * @param {string} [tone] 色调
 * @returns {string}
 */
export function rowLine(k, v, tone) {
  return (
    '<div class="rowline"><span class="rk">' +
    esc(k) +
    '</span><span class="rv' +
    (tone ? ' ' + tone : '') +
    '">' +
    esc(v) +
    '</span></div>'
  );
}

/**
 * 状态块：ok/warn/muted + 图标 + 标题 + 说明。
 * @param {'ok'|'warn'|'muted'} cls 色调
 * @param {string} icon 图标字符
 * @param {string} title 标题
 * @param {string} [hint] 说明
 * @returns {string}
 */
export function stateBox(cls, icon, title, hint) {
  return (
    '<div class="statebox ' +
    cls +
    '"><span class="si" aria-hidden="true">' +
    esc(icon) +
    '</span><span class="sb"><b>' +
    esc(title) +
    '</b>' +
    (hint ? '<span>' + esc(hint) + '</span>' : '') +
    '</span></div>'
  );
}

/**
 * 兵种主视觉带：真实兵种图居中，图未就绪保留首字占位。
 * @param {object} p 计划对象（iconPath/name）
 * @returns {string}
 */
export function visualHtml(p) {
  var path = String((p && p.iconPath) || '').trim();
  return (
    '<div class="visual" aria-hidden="true"><span class="va-ph">' +
    esc(((p && p.name) || '?').slice(0, 1)) +
    '</span>' +
    (path ? '<img class="va va-troop" data-ipath="' + esc(path) + '" hidden alt="">' : '') +
    '</div>'
  );
}

/**
 * 计划/报告的统计块：兵种为可战/目标/缺口，预设为可派（行军）/出征/缺口。
 * @param {object} p 计划对象
 * @returns {string}
 */
export function planStatsHtml(p) {
  var cnt = (p && p.counters) || {};
  var marching = !!(p && p.marching);
  var preset = !!p && p.kind === 'presetQueue';
  var target = Math.max(0, Number(p && p.target) || 0);
  var combat = Math.max(0, Number(cnt.combat) || 0);
  var gap = Math.max(0, Number(cnt.gap) || 0);
  var tone =
    target > 0 ? (combat >= target ? 'ok' : combat * 2 >= target ? 'warn' : 'bad') : 'warn';
  return statsHtml([
    [preset ? (marching ? '行军' : '可派') : '可战', fmtLargeNum(combat, false, true), tone],
    [
      marching ? '出征' : '目标',
      target > 0 ? fmtLargeNum(target, false, true) : '未设',
      target > 0 ? '' : 'info',
    ],
    [
      '缺口',
      target > 0 ? fmtLargeNum(gap, false, true) : '—',
      target > 0 ? (gap > 0 ? 'bad' : 'ok') : '',
    ],
  ]);
}

/**
 * 单兵种槽的渲染数据：环 = 可战/目标，缺口用文本胶囊角标。
 * @param {object} m 投影
 * @returns {{ratio:number,color:string,damaged:boolean,badgeClass:string,badgeHtml:string,badgeText:string,title:string}}
 */
export function ringView(m) {
  if (!m.ready) {
    return {
      ratio: 0,
      color: '#6f7f8e',
      damaged: false,
      badgeClass: 'badge',
      badgeHtml: '',
      badgeText: '',
      title: '兵种数据同步中',
    };
  }
  var target = Math.max(0, Number(m.target) || 0);
  var combat = Math.max(0, Number(m.combat) || 0);
  if (!(target > 0)) {
    return {
      ratio: 0,
      color: '#6f7f8e',
      damaged: false,
      badgeClass: 'badge',
      badgeHtml: '',
      badgeText: '',
      title: '可战 ' + combat + '（未设保有量目标）',
    };
  }
  var pct = Math.max(0, Math.min(1, combat / target));
  var tone = pct >= 0.9 ? '#8fd14f' : pct >= 0.5 ? '#ffcc55' : '#ff6b5e';
  var gap = Math.max(0, target - combat);
  return {
    ratio: pct,
    color: tone,
    damaged: false,
    badgeClass: gap > 0 ? 'badge txt gap' : 'badge',
    badgeHtml: '',
    badgeText: gap > 0 ? '缺' + gap : '',
    title:
      '可战 ' +
      combat +
      '/' +
      target +
      '（' +
      Math.round(pct * 100) +
      '%）' +
      (gap > 0 ? ' · 缺 ' + gap : ''),
  };
}

export function itemAria(m) {
  if (!m.ready) return m.name + '（兵种数据同步中）';
  if (!(m.target > 0)) return m.name + '（可战 ' + m.combat + '，未设目标）';
  return m.name + '（可战 ' + m.combat + '/' + m.target + '）';
}

/**
 * 成本摘要（资源键 coin/oil 走中文；道具优先展示配置表名，缺名回退 #id）。
 * itemEst 为预估枚数（显示 ≈），items 为确定枚数（显示 ×）；两者都未知时以
 * 「（枚数按回执）」注明，避免用户把道具名误读成只有 1 个。
 * 材料资源键：cost.resNames 优先，其次常见 ResourceType 中文名，未知回退「资源#id」。
 * @param {object|null} cost {res, resNames, items, itemNames, itemEst, gold, goldEst}
 * @returns {string}
 */
export function fmtCost(cost) {
  if (!cost) return '无消耗';
  var parts = [];
  var items = cost.items || {};
  var est = cost.itemEst || {};
  var names = cost.itemNames || {};
  var ids = Object.keys(items);
  Object.keys(est).forEach(function (id) {
    if (ids.indexOf(id) < 0) ids.push(id);
  });
  Object.keys(names).forEach(function (id) {
    if (ids.indexOf(id) < 0) ids.push(id);
  });
  ids.forEach(function (id) {
    var nm = names[id] || '道具#' + id;
    var n = Number(items[id]) || 0;
    var en = Number(est[id]) || 0;
    if (en > 0) parts.push(nm + ' ≈' + en);
    else if (n > 0) parts.push(nm + ' ×' + n);
    else parts.push(nm + '（枚数按回执）');
  });
  var resNames = cost.resNames || {};
  Object.keys(cost.res || {}).forEach(function (k) {
    var n = Number(cost.res[k]) || 0;
    if (!(n > 0)) return;
    var label = resNames[k] || RES_LABEL[k] || '资源#' + k;
    parts.push(label + ' ' + fmtLargeNum(n, false, true));
  });
  if (cost.gold > 0) parts.push('钻石 ' + fmtLargeNum(cost.gold, false, true));
  if (cost.goldEst > 0) parts.push('钻石≈' + fmtLargeNum(cost.goldEst, false, true));
  return parts.length ? parts.join(' · ') : '无消耗';
}

/**
 * 常见材料资源 id → 中文名（GameDefine.ResourceType + LocalUtils 名称键口径；
 * 未收录的 id 由调用方回退「资源#id」，不猜）。
 * @type {Object<string,string>}
 */
const RES_LABEL = {
  coin: '金币',
  oil: '油',
  1: '金币',
  2: '木材',
  3: '石油',
  5: '石油',
  6: '金属',
  7: '稀土',
  8: '煤炭',
  10: '钻石',
  11: '体力',
  20: '雷神元素',
};

/**
 * 执行中进度口径：pct=已完成/排产缺口（封顶 100），line=阶段 · 第N轮 · done/need。
 * pending 时百分比封顶 99：已排产但还在加速/等落地对账，100% 只留给真正收尾，
 * 避免「执行中 · 110/110 · 100%」这种停在满格不动的观感。
 * 分母为 0 时 pct=0、line 只显示阶段（由 CSS 流光提示仍在进行）。
 * @param {{need:number,done:number,round:number,stage:string}|null} progress
 * @param {boolean} [pending] 是否仍在执行
 * @returns {{pct:number,line:string}}
 */
export function progView(progress, pending) {
  var need = Math.max(0, Math.floor(Number(progress && progress.need) || 0));
  var done = Math.max(0, Math.floor(Number(progress && progress.done) || 0));
  if (need > 0) done = Math.min(done, need);
  var pct = need > 0 ? Math.max(0, Math.min(100, Math.round((done / need) * 100))) : 0;
  if (pending && pct > 99) pct = 99;
  var stage = (progress && progress.stage) || '执行中';
  var rnd = Math.max(0, Math.floor(Number(progress && progress.round) || 0));
  var line = stage + (rnd > 1 ? ' · 第 ' + rnd + ' 轮' : '');
  if (need > 0) line += ' · ' + done + '/' + need + ' · ' + pct + '%';
  return { pct: pct, line: line };
}

/**
 * 游戏图标占位：渲染时只留 data-ipath，由 dock/view 在插入 DOM 后经 LoadManager 换成 dataURL；
 * 路径不可得（表未就绪/符号缺失）时不出 img，行内回退 ◆ 占位。alt 留空避免破图占位。
 * @param {string} path bundle 路径
 * @returns {string}
 */
function iconHtml(path) {
  var p = String(path || '').trim();
  return p ? '<img class="ci" alt="" data-ipath="' + esc(p) + '" hidden>' : '';
}

/**
 * 资源键 → 展示元数据：coin/oil 走别名，数字键直接按 ResourceType；
 * 名称优先游戏本地化（resourceName），缺失回退静态中文表。
 * @param {string} k 成本键（'coin' / 'oil' / ResourceType 数字串）
 * @returns {{type:number,label:string,icon:string}}
 */
function resMeta(k) {
  var type = k === 'coin' ? 1 : k === 'oil' ? 3 : Number(k) || 0;
  var label =
    (type > 0 && l10n.resourceName(type)) || (k === 'oil' ? '油' : RES_LABEL[k]) || '资源#' + k;
  return { type: type, label: label, icon: type > 0 ? l10n.resourceIcon(type) : '' };
}

/**
 * 材料消耗条目（查看消耗页）：资源按 ResourceType 取游戏图标与名称，道具逐项列出
 * （确定 ×N / 预估 ≈N），钻石按 Gold(10) 图标；仅返回数量 > 0 的条目。
 * @param {object|null} cost {res, resNames, items, itemNames, itemEst, gold, goldEst}
 * @returns {{icon:string,label:string,num:string}[]}
 */
function costEntries(cost) {
  var out = [];
  if (!cost) return out;
  var res = cost.res || {};
  var resNames = cost.resNames || {};
  var coin = Math.max(Number(res.coin) || 0, Number(res[1]) || 0);
  if (coin > 0) pushResEntry(out, resMeta('coin'), coin, '');
  var oil = Math.max(Number(res.oil) || 0, Number(res[3]) || 0, Number(res[5]) || 0);
  if (oil > 0) pushResEntry(out, resMeta('oil'), oil, '');
  Object.keys(res).forEach(function (k) {
    var n = Number(res[k]) || 0;
    if (!(n > 0) || k === 'coin' || k === '1' || k === 'oil' || k === '3' || k === '5') return;
    pushResEntry(out, resMeta(k), n, resNames[k]);
  });
  var names = cost.itemNames || {};
  pushItemEntries(out, cost.items, names, '×');
  pushItemEntries(out, cost.itemEst, names, '≈');
  var gem = resMeta('10');
  var gold = Number(cost.gold) || 0;
  if (gold > 0) pushResEntry(out, gem, gold, '');
  var goldEst = Number(cost.goldEst) || 0;
  if (goldEst > 0) {
    out.push({ icon: gem.icon, label: gem.label, num: '≈' + fmtLargeNum(goldEst, false, true) });
  }
  return out;
}

/**
 * 资源条目入列：优先使用成本自带的资源名，缺失回退 ResourceType 名称。
 * @param {object[]} out costEntries 输出
 * @param {{icon:string,label:string}} meta resMeta 产物
 * @param {number} n 数量
 * @param {string} label 覆盖名称（空串用 meta.label）
 */
function pushResEntry(out, meta, n, label) {
  out.push({ icon: meta.icon, label: label || meta.label, num: fmtLargeNum(n, false, true) });
}

/**
 * 道具条目入列：每个道具单独一行（名称 + 确定/预估枚数），不再合并成一枚汇总徽标。
 * @param {object[]} out costEntries 输出
 * @param {Object<string,number>|undefined} map items / itemEst
 * @param {Object<string,string>} names 道具 id→展示名
 * @param {string} prefix 数量前缀（× 确定 / ≈ 预估）
 */
function pushItemEntries(out, map, names, prefix) {
  var obj = map || {};
  Object.keys(obj).forEach(function (id) {
    var n = Number(obj[id]) || 0;
    if (!(n > 0)) return;
    out.push({ icon: l10n.itemIcon(id), label: names[id] || '道具#' + id, num: prefix + n });
  });
}

/**
 * 材料消耗行：名称 + 数量（图标来自游戏 bundle，无图标保留 ◆ 占位）。
 * @param {{icon:string,label:string,num:string}} e costEntries 条目
 * @returns {string}
 */
function costRowHtml(e) {
  return (
    '<div class="ch costm"><span class="nm"><span class="ic" aria-hidden="true">' +
    (e.icon ? iconHtml(e.icon) : '◆') +
    '</span><span class="lb">' +
    esc(e.label) +
    '</span></span><span class="take">' +
    esc(e.num) +
    '</span></div>'
  );
}

/**
 * 查看消耗页：只按材料汇总（名称 + 数量），不列渠道归属/贡献；无消耗给兜底文案。
 * @param {object|null} cost {res, resNames, items, itemNames, itemEst, gold, goldEst}
 * @returns {string}
 */
function costViewHtml(cost) {
  var entries = costEntries(cost);
  var list = entries.length
    ? '<div class="chs">' + entries.map(costRowHtml).join('') + '</div>'
    : '<div class="auto">无消耗</div>';
  return (
    '<div class="costview">' + list + '<div class="note">按开修前后余额实测；钻石为约值</div></div>'
  );
}

/**
 * 动作口径：治疗/开修/开箱/训练/合兵（顺序与执行摘要一致）。
 * withPlan 时合兵带计划分母（中断摘要合计用），明细行只记实际对数与材料步。
 * @param {object} o 报告行或 totals
 * @param {boolean} withPlan 是否带 mergePlanned 分母
 * @returns {string[]}
 */
function actionParts(o, withPlan) {
  var parts = [];
  if (o.healed > 0) parts.push('重伤治疗 ' + o.healed);
  if (o.repaired > 0) parts.push('修复 ' + o.repaired + ' 台');
  if (o.placed > 0) parts.push('开箱 ' + o.placed);
  if (o.trained > 0) parts.push('训练 ' + o.trained);
  if (o.merged > 0 || (withPlan && o.mergePlanned > 0) || o.chainSteps > 0) {
    var q = (o.merged || 0) + (withPlan && o.mergePlanned > 0 ? '/' + o.mergePlanned : '');
    parts.push('合兵 ' + q + ' 对' + (o.chainSteps > 0 ? '（材料步 ' + o.chainSteps + '）' : ''));
  }
  return parts;
}

/**
 * 实际落地兵数近似：治疗/开修/开箱/训练/合兵各计 1 兵。
 * @param {object} t totals
 * @returns {number}
 */
function landedCount(t) {
  return (
    (Number(t.healed) || 0) +
    (Number(t.repaired) || 0) +
    (Number(t.placed) || 0) +
    (Number(t.trained) || 0) +
    (Number(t.merged) || 0)
  );
}

/**
 * 报告行按渠道聚合：同一渠道的多个内部动作合并成一行，数量与消耗相加。
 * @param {object[]} lines 执行回执行
 * @returns {object[]} 展示行
 */
function mergeReportLines(lines) {
  var order = [];
  var map = Object.create(null);
  (Array.isArray(lines) ? lines : []).forEach(function (ln) {
    if (!ln) return;
    var gk = ln.group || ln.label || ln.key || '';
    var g = map[gk];
    if (!g) {
      g = {
        key: gk,
        label: ln.label || ln.key || gk,
        healed: 0,
        repaired: 0,
        trained: 0,
        placed: 0,
        merged: 0,
        mergePlanned: 0,
        chainSteps: 0,
        cost: null,
      };
      map[gk] = g;
      order.push(g);
    }
    g.healed += Number(ln.healed) || 0;
    g.repaired += Number(ln.repaired) || 0;
    g.trained += Number(ln.trained) || 0;
    g.placed += Number(ln.placed) || 0;
    g.merged += Number(ln.merged) || 0;
    g.mergePlanned += Number(ln.mergePlanned) || 0;
    g.chainSteps += Number(ln.chainSteps) || 0;
    if (ln.cost) {
      if (!g.cost) g.cost = emptyCost();
      addCost(g.cost, ln.cost);
    }
  });
  return order;
}

/** 通道状态图标（执行中/报告共用） */
const LANE_ICON = {
  done: '✓',
  skip: '✓',
  run: '▶',
  aborted: '✕',
  wait: '○',
  unreached: '○',
};

/**
 * 通道状态签名：dock/view 用它判断是否需要整块重绘通道行（只在通道边界变化，不逐帧重建）。
 * @param {object[]} chs progress.channels
 * @returns {string}
 */
export function laneSig(chs) {
  var arr = chs || [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var c = arr[i] || {};
    out.push(
      [c.armyId || '', c.key || '', c.state || '', Number(c.take) || 0, c.reason || ''].join(':'),
    );
  }
  return out.join('|');
}

/** 预执行通道行：只列启用通道（编号 + 名称），不做数量预测。 */
export function routeRowsHtml(routes) {
  var arr = routes || [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var r = arr[i] || {};
    out.push(
      '<div class="ch"><span class="nm"><span class="ic">' +
        (i + 1) +
        '</span><span class="lb">' +
        esc(r.label || r.key || '') +
        '</span></span></div>',
    );
  }
  return out.join('');
}

/**
 * 单条通道行：✓完成 +N / ✓跳过（原因）/ ▶当前 / ○未轮到 / ✕中断。
 * 图标与文案分包（.ic/.lb），窄气泡里图标不随文案折行；报告态可带动作明细次行。
 * @param {object} c 通道进度/报告行
 * @returns {string}
 */
function laneRowHtml(c) {
  var st = c.state || 'wait';
  var take = Math.max(0, Number(c.take) || 0);
  if (!take && c.actions) take = landedCount(c.actions);
  var icon = LANE_ICON[st] || '○';
  var cls =
    st === 'run'
      ? 'ch cur'
      : st === 'wait' || st === 'unreached' || st === 'aborted'
        ? 'ch next'
        : 'ch';
  var tail = '';
  if ((st === 'done' || st === 'run') && take > 0) {
    tail = '<span class="take">' + (st === 'run' ? '已补 +' : '+') + take + '</span>';
  } else if (c.reason) {
    tail = '<span class="take done">' + esc(c.reason) + '</span>';
  } else if (st === 'skip') {
    tail = '<span class="take done">跳过</span>';
  }
  var sub = '';
  if (st === 'done' && c.actions) {
    var parts = actionParts(c.actions, false);
    if (parts.length) sub = '<span class="subx">' + esc(parts.join(' · ')) + '</span>';
  }
  return (
    '<div class="' +
    cls +
    '" data-ch="' +
    esc(String(c.armyId || '') + ':' + String(c.key || '')) +
    '"><span class="nm"><span class="ic" aria-hidden="true">' +
    icon +
    '</span><span class="lb">' +
    esc(c.label || c.key || '') +
    '</span></span>' +
    tail +
    sub +
    '</div>'
  );
}

/** 平铺通道行（兵种计划）。 */
export function laneRowsHtml(chs) {
  var arr = chs || [];
  var out = [];
  for (var i = 0; i < arr.length; i++) out.push(laneRowHtml(arr[i] || {}));
  return out.join('');
}

/**
 * 跨兵种聚合通道行：同一渠道（key）在战斗预设会按兵种重复出现，
 * 进度与报告只看汇总，按首次出现顺序合并贡献、动作、消耗与去留原因，不再区分兵种。
 * @param {object[]} chs 通道行（执行进度/报告）
 * @returns {object[]}
 */
export function mergeLanes(chs) {
  var arr = Array.isArray(chs) ? chs : [];
  var order = [];
  var map = Object.create(null);
  for (var i = 0; i < arr.length; i++) {
    var c = arr[i];
    if (!c) continue;
    var k = String(c.key || c.label || 'other');
    var m = map[k];
    if (!m) {
      m = {
        key: k,
        label: c.label || c.key || '',
        take: 0,
        actions: null,
        cost: null,
        flags: {
          run: false,
          skip: false,
          done: false,
          aborted: false,
          unreached: false,
          wait: false,
        },
        reasonsRun: [],
        reasonsWait: [],
      };
      map[k] = m;
      order.push(m);
    }
    var take = Math.max(0, Number(c.take) || 0);
    if (!take && c.actions) take = landedCount(c.actions);
    m.take += take;
    var st = c.state || 'wait';
    if (st === 'run') m.flags.run = true;
    else if (st === 'skip') m.flags.skip = true;
    else if (st === 'done') m.flags.done = true;
    else if (st === 'aborted') m.flags.aborted = true;
    else if (st === 'unreached') m.flags.unreached = true;
    else m.flags.wait = true;
    if (c.actions) {
      if (!m.actions) {
        m.actions = {
          healed: 0,
          repaired: 0,
          placed: 0,
          trained: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
        };
      }
      m.actions.healed += Number(c.actions.healed) || 0;
      m.actions.repaired += Number(c.actions.repaired) || 0;
      m.actions.placed += Number(c.actions.placed) || 0;
      m.actions.trained += Number(c.actions.trained) || 0;
      m.actions.merged += Number(c.actions.merged) || 0;
      m.actions.mergePlanned += Number(c.actions.mergePlanned) || 0;
      m.actions.chainSteps += Number(c.actions.chainSteps) || 0;
    }
    if (c.cost) {
      if (!m.cost) m.cost = emptyCost();
      addCost(m.cost, c.cost);
    }
    if (c.reason) {
      var bucket = st === 'wait' || st === 'unreached' ? m.reasonsWait : m.reasonsRun;
      if (bucket.indexOf(c.reason) < 0) bucket.push(c.reason);
    }
  }
  var out = [];
  for (var j = 0; j < order.length; j++) {
    var o = order[j];
    var f = o.flags;
    var state;
    if (f.run) state = 'run';
    else if (o.take > 0) state = 'done';
    else if (f.skip) state = 'skip';
    else if (f.aborted) state = 'aborted';
    else if (f.done) state = 'done';
    else if (f.unreached && !f.wait) state = 'unreached';
    else state = 'wait';
    var reasons = o.reasonsRun.length ? o.reasonsRun : o.reasonsWait;
    out.push({
      key: o.key,
      label: o.label,
      state: state,
      take: o.take,
      reason: reasons.join('；'),
      actions: o.actions,
      cost: o.cost,
    });
  }
  return out;
}

/**
 * 报告行转通道行：动作/数量/去留与计划执行中共用同一套 .ch 视觉。
 * @param {object[]} channels 执行通道快照
 * @param {object[]} lines 回执行（无通道快照时兜底）
 * @returns {{rows:object[]}|null}
 */
function reportLaneRows(channels, lines) {
  if (Array.isArray(channels) && channels.length) {
    return {
      rows: channels.map(function (ch) {
        return Object.assign({}, ch, { state: ch.state || 'done' });
      }),
    };
  }
  var merged = mergeReportLines(lines || []);
  if (!merged.length) return null;
  return {
    rows: merged.map(function (ln) {
      return {
        state: 'done',
        key: ln.key,
        label: ln.label || ln.key || '',
        actions: ln,
        cost: ln.cost,
      };
    }),
  };
}

/**
 * 补员报告 HTML（执行完成/中断后原地替换计划气泡；事件绑定留在 dock/view）。
 * 渠道去留/贡献默认展示（跨兵种按渠道聚合）；底部「查看消耗」切换为按材料汇总页（仅名称+数量），
 * 固定高度内换版面，整个对话框高度不变。
 * @param {object} planPop {plan, exec:{report:{lines,channels,totals,cost,stop,aborted,settled}, showReport}}
 * @returns {string}
 */
export function renderReportHtml(planPop) {
  var p = (planPop && planPop.plan) || {};
  var exec = (planPop && planPop.exec) || {};
  var rep = exec.report || {};
  var showReport = !!exec.showReport;
  var totals = rep.totals || {};
  var cnt = p.counters || {};
  var gap = Math.max(0, Number(cnt.gap) || 0);

  var rowInfo = reportLaneRows(rep.channels, rep.lines);
  var rows = rowInfo ? mergeLanes(rowInfo.rows) : [];
  var detailHtml =
    rowInfo && rows.length
      ? '<div class="chs">' + laneRowsHtml(rows) + '</div>'
      : '<div class="auto">本次没有收到落地的动作回执</div>';

  // 回执口径（已发成功）+ 结算口径（实际可战增量）取大：结算只上调、不抹掉已证实的动作，
  // 避免执行包的消费回执与槽内实际落地在并发出征时互相打架。
  var acks = landedCount(totals);
  var actual =
    rep.settled === 'landed' && rep.landed != null ? Math.max(0, Number(rep.landed) || 0) : 0;
  var total = Math.max(acks, actual);
  var covered = gap > 0 ? Math.min(total, gap) : total;
  var pct =
    gap > 0 ? Math.max(0, Math.min(100, Math.round((covered / gap) * 100))) : total > 0 ? 100 : 0;
  var summaryLine;
  if (rep.aborted) {
    summaryLine = '中断前已发 · ' + (actionParts(totals, true).join(' · ') || '中断前无可确认动作');
  } else if (gap > 0) {
    summaryLine = '已补 +' + total + ' 兵 · 覆盖 ' + covered + ' / 缺口 ' + gap + ' · ' + pct + '%';
  } else {
    summaryLine = '本次实际落地 +' + total + ' 兵';
  }

  var warn = totals.short
    ? '<div class="warnline">部分渠道资源不足/被拒，已按实际收短记录</div>'
    : '';
  var visual = p.kind === 'presetQueue' ? '' : visualHtml(p);

  var sub = rep.aborted
    ? '中断原因：' + (rep.stop || '用户中断')
    : rep.stop && rep.stop !== 'done' && rep.stop !== '缺口已覆盖'
      ? '停止原因：' + rep.stop
      : '按渠道顺序执行完成';
  if (!rep.aborted) {
    if (rep.settled === 'landed') sub += ' · 已核对到兵种计数变化';
    else if (rep.settled === 'unconfirmed')
      sub += ' · 暂未观测到计数变化（推送可能延迟，可重开计划查看）';
    else sub += ' · 等待落地对账…';
  }

  return (
    '<div class="hd"><span class="tt">补员报告 · ' +
    esc(p.name || '') +
    '</span><span class="pill ' +
    (rep.aborted ? 'warn' : 'ok') +
    '">' +
    (rep.aborted ? '已中断' : '已执行') +
    '</span></div>' +
    '<div class="sub">' +
    esc(sub) +
    '</div>' +
    planStatsHtml(p) +
    '<div class="prog done' +
    (rep.aborted ? ' aborted' : '') +
    '" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
    pct +
    '"><i style="width:' +
    pct +
    '%"></i></div>' +
    '<div class="progtxt">' +
    esc(summaryLine) +
    '</div>' +
    '<div class="bd">' +
    visual +
    warn +
    (showReport ? costViewHtml(rep.cost) : detailHtml) +
    '</div>' +
    '<div class="acts"><button type="button" class="link" data-report="1" aria-expanded="' +
    (showReport ? 'true' : 'false') +
    '">' +
    (showReport ? '收起消耗' : '查看消耗') +
    '</button><button type="button" class="close">关闭</button></div>'
  );
}

/**
 * 补员计划气泡 HTML（事件绑定留在 dock/view）。
 * 头部统计块 + 兵种主视觉带 + 状态块/渠道清单；进度条只在执行中出现。
 * 结束后的去留与贡献见 renderReportHtml。
 * @param {object} planPop {plan, exec}
 * @returns {string}
 */
export function renderPlanHtml(planPop) {
  var p = planPop.plan;
  var cnt = p.counters || {};
  var target = Math.max(0, Number(p.target) || 0);
  var gap = Math.max(0, Number(cnt.gap) || 0);
  var producing = Math.max(0, Number(cnt.producing) || 0);
  var routes = Array.isArray(p.routes) ? p.routes : [];
  var exec = planPop.exec || {};
  var subText;
  if (exec.pending) subText = '按渠道顺序逐个执行，可随时中断';
  else if (!(target > 0)) subText = '未设保有量目标，先在坞槽配置里设置目标';
  else if (exec.canExec) subText = '按渠道顺序逐个执行 · 执行时自动接力';
  else subText = gap > 0 ? '当前无可启用补员渠道' : '已满足保有量目标';
  var execBtn = exec.pending
    ? '<button type="button" class="stop" data-stop="1">中断</button>'
    : exec.canExec && target > 0
      ? '<button type="button" class="ok" data-exec="1">执行补员</button>'
      : '';
  var foot =
    '<div class="acts">' +
    execBtn +
    // 关闭是默认按钮，空格/Enter 都能触发，但不显示键帽提示
    '<button type="button" class="close">关闭</button></div>';
  var head =
    '<div class="hd"><span class="tt">补员计划 · ' +
    esc(p.name || '') +
    '</span></div>' +
    '<div class="sub">' +
    esc(subText) +
    '</div>' +
    planStatsHtml(p) +
    (producing > 0 ? '<div class="cntline">在产 ' + producing + '</div>' : '');

  var progHtml = '';
  if (exec.pending) {
    var pv = progView(exec.progress, true);
    progHtml =
      '<div class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
      pv.pct +
      '"><i style="width:' +
      pv.pct +
      '%"></i></div>' +
      '<div class="progtxt">' +
      esc(pv.line) +
      '</div>';
  }

  var body = visualHtml(p);
  if (exec.pending) {
    var chs = exec.progress && exec.progress.channels;
    body +=
      chs && chs.length
        ? '<div class="chs">' + laneRowsHtml(mergeLanes(chs)) + '</div>'
        : routes.length
          ? '<div class="chs">' + routeRowsHtml(routes) + '</div>'
          : '';
  } else if (!(target > 0)) {
    body += stateBox('muted', '－', '尚未设置保有量目标', '设置目标后才能计算缺口并生成补员计划。');
  } else if (gap <= 0) {
    body += stateBox(
      'ok',
      '✓',
      '保有量已达标，无需补员',
      '不发送任何补员请求；可到战备坞配置页调整保有量目标。',
    );
  } else if (!routes.length) {
    body += stateBox(
      'warn',
      '!',
      '没有启用中的补员渠道',
      '到战备坞配置页启用至少一个渠道后，再重新打开计划。',
    );
  } else {
    body +=
      '<div class="blocktitle">补员渠道（按顺序接力）</div><div class="chs">' +
      routeRowsHtml(routes) +
      '</div>';
  }
  return head + progHtml + '<div class="bd">' + body + '</div>' + foot;
}
