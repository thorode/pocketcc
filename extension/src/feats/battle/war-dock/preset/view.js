/**
 * 战斗预设槽的环/行军队列角标/队列选择/补员计划/战斗预设信息卡渲染（dock/view 只做 DOM 与事件装配）。
 */
import { esc } from '../dock/format.js';
import { fmtLargeNum } from '../../../../core/map.js';
import {
  statsHtml,
  rowLine,
  stateBox,
  planStatsHtml,
  progView,
  laneRowsHtml,
  mergeLanes,
  routeRowsHtml,
} from '../troop/view.js';

const MARCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 11.2 21 3l-8.2 18-2.2-7.6L3 11.2z"/></svg>';

export const MAX_FAN = 3;

const CLOSE_SPAN_DIV = '</span></div>';

function marchLabel(m) {
  var st = Number(m && m.st) || 0;
  if (st === 1) return '前往';
  if (st === 3) return '返回';
  return '驻留';
}

/** 统一「行军状态」行：无行军=基地，行军中=目的地坐标。
 * 预设投影没有单条 march 字段，行军数据在 marches[]（取第一支，多队列另有选择气泡）。 */
function marchStatus(m) {
  var mr = (m && m.march) || (m && Array.isArray(m.marches) ? m.marches[0] : null);
  if (!mr) {
    var wip = !!(m && m.marching);
    return {
      text: wip ? '行军中' : '基地',
      status: wip ? '行军中' : '基地',
      tone: wip ? 'info' : '',
    };
  }
  var label = marchLabel(mr);
  return {
    text:
      label + ' (' + Math.round(Number(mr.tx) || 0) + ', ' + Math.round(Number(mr.ty) || 0) + ')',
    status: label,
    tone: 'info',
  };
}

/**
 * 编队英雄迷你头像行（缺头像的英雄跳过；缺失置灰打点）。
 * @param {Array<{path:string,miss:boolean}>} list 投影 heroes
 * @returns {string}
 */
function heroesHtml(list) {
  var arr = Array.isArray(list) ? list : [];
  var out = '<div class="heroes mini">';
  for (var i = 0; i < arr.length; i++) {
    var h = arr[i] || {};
    out +=
      '<span class="hero' +
      (h.miss ? ' miss' : '') +
      '">' +
      (h.path ? '<img data-ipath="' + esc(h.path) + '" hidden alt="">' : '') +
      (h.miss ? '<span class="hb">!</span>' : '') +
      '</span>';
  }
  return out + '</div>';
}

/**
 * 军阵图标（战鹰/毒蝎/狂鲨）：只显示图标，军阵名只进 title/aria；未配置/加载失败显示「阵」占位。
 * @param {{id:number,name:string,iconPath:string}} f 投影 formation
 * @returns {string}
 */
function formationIconHtml(f) {
  var fm = f || {};
  if (!(Number(fm.id) > 0)) return '';
  var label = fm.name || '军阵';
  return (
    '<span class="fmicon" role="img" aria-label="' +
    esc(label) +
    '" title="' +
    esc(label) +
    '">' +
    (fm.iconPath ? '<img data-ipath="' + esc(fm.iconPath) + '" hidden alt="">' : '') +
    '<span class="uph">阵</span></span>'
  );
}

/** 九宫格小标题：有军阵图标时「[图标] 出征单位」，无配置时退回文字「军阵 · 出征单位」。 */
function unitHeadHtml(f) {
  var ic = formationIconHtml(f);
  return ic ? ic + '<span>出征单位</span>' : '<span>军阵 · 出征单位</span>';
}

/**
 * 军阵出征单位九宫格（方案A）：格内只放大图标 + 右下角数量胶囊，等级/名称只进 title，空位虚线弱化。
 * @param {Array<{name:string,level:number,type:number,iconPath:string,num:number}>} cells 投影 cells
 * @returns {string}
 */
function fgridHtml(cells) {
  var arr = Array.isArray(cells) ? cells : [];
  var html = '';
  for (var i = 0; i < 9; i++) {
    var c = arr[i];
    if (!c) {
      html += '<div class="fcell empty"><span>空</span></div>';
      continue;
    }
    var num = Number(c.num) || 0;
    var tip = (c.name || '') + ' Lv.' + (Number(c.level) || 0) + ' ×' + num;
    html +=
      '<div class="fcell" title="' +
      esc(tip) +
      '"><span class="uico ' +
      (Number(c.type) === 101 ? 'tank' : 'air') +
      '">' +
      (c.iconPath ? '<img data-ipath="' + esc(c.iconPath) + '" hidden alt="">' : '') +
      '<span class="uph">' +
      esc((c.name || '?').slice(0, 1)) +
      '</span></span><span class="cnum">×' +
      num +
      '</span></div>';
  }
  return '<div class="fgrid" role="group" aria-label="出征单位九宫格">' + html + '</div>';
}

/**
 * 单战斗预设槽的环与缺口角标：环 = 可派/目标，缺口用文本胶囊角标。
 * 英雄不齐（heroMissing>0 且未行军）不占角标位：头像置灰、环改中性灰（与「可派」绿环区分禁用态），
 * 原因只并入标题/aria，点击时弹补员计划。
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
      title: '战斗预设数据同步中',
    };
  }
  var heroN = Math.max(0, Number(m.heroMissing) || 0);
  var heroNote = heroN > 0 ? '英雄不齐：' + heroN + ' 名不在可派名单' : '';
  var target = Math.max(0, Number(m.target) || 0);
  var covered = Math.max(0, Number(m.covered) || 0);
  var marchN = Array.isArray(m.marches) ? m.marches.length : 0;
  if (!(target > 0)) {
    return {
      ratio: 0,
      color: '#6f7f8e',
      damaged: false,
      badgeClass: 'badge',
      badgeHtml: '',
      badgeText: '',
      title:
        (m.meta || '空预设' + (marchN > 0 ? ' · 行军中 ' + marchN + ' 支' : '')) +
        (heroNote ? ' · ' + heroNote : ''),
    };
  }
  var pct = Math.max(0, Math.min(1, covered / target));
  var heroMiss = heroN > 0 && !m.marching;
  var tone = heroMiss ? '#8b98a4' : pct >= 0.9 ? '#8fd14f' : pct >= 0.5 ? '#ffcc55' : '#ff6b5e';
  var gap = Math.max(0, target - covered);
  return {
    ratio: pct,
    color: tone,
    damaged: false,
    badgeClass: gap > 0 ? 'badge txt gap' : 'badge',
    badgeHtml: '',
    badgeText: gap > 0 ? '缺' + gap : '',
    title:
      (m.marching ? '行军 ' : '可派 ') +
      covered +
      '/' +
      target +
      '（' +
      Math.round(pct * 100) +
      '%）' +
      (gap > 0 ? ' · 缺 ' + gap : '') +
      (marchN > 0 ? ' · 行军中 ' + marchN + ' 支' : '') +
      (heroNote ? ' · ' + heroNote : ''),
  };
}

export function itemAria(m) {
  if (!m.ready) return m.name + '（战斗预设数据同步中）';
  var heroSuffix =
    Math.max(0, Number(m.heroMissing) || 0) > 0
      ? '，英雄不齐 ' + Math.max(0, Number(m.heroMissing) || 0) + ' 名'
      : '';
  if (!(m.target > 0)) return m.name + '（空预设' + heroSuffix + '）';
  return (
    m.name +
    '（' +
    (m.marching ? '行军 ' : '可派 ') +
    m.covered +
    '/' +
    m.target +
    (m.gap > 0 ? '，缺 ' + m.gap : '') +
    (m.marches && m.marches.length ? '，行军中 ' + m.marches.length + ' 支' : '') +
    heroSuffix +
    '）'
  );
}

/**
 * 行军队列角标：最多 3 个蓝色箭头扇形分布，超过时追加 +N；单队列保持与机甲相同的右上角标。
 * @param {object} m 投影
 * @returns {string}
 */
export function marchBadgesHtml(m) {
  var list = Array.isArray(m && m.marches) ? m.marches : [];
  if (!list.length) return '';
  var shown = list.slice(0, MAX_FAN);
  var html = shown
    .map(function (mm, i) {
      var tip =
        '队列 · ' +
        marchLabel(mm) +
        ' (' +
        Math.round(Number(mm.tx) || 0) +
        ',' +
        Math.round(Number(mm.ty) || 0) +
        ')';
      return (
        '<span class="badge march fan f' +
        i +
        '" data-march-id="' +
        esc(mm.id) +
        '" title="' +
        esc(tip) +
        '">' +
        MARCH_SVG +
        '</span>'
      );
    })
    .join('');
  if (list.length > shown.length) {
    html +=
      '<span class="badge march more" data-march-more="1" title="共 ' +
      list.length +
      ' 支队列，点击查看">+' +
      (list.length - shown.length) +
      '</span>';
  }
  return html;
}

/** 多队列选择列表 HTML（点击项跳转对应队列；统一弹层骨架，列表在 .bd 内独立滚动）。 */
export function renderMarchChoiceHtml(m) {
  var list = Array.isArray(m && m.marches) ? m.marches : [];
  var rows = list
    .map(function (mm, i) {
      return (
        '<button type="button" class="mrow" data-march-id="' +
        esc(mm.id) +
        '"><span class="mt">队列 ' +
        (i + 1) +
        '</span><span class="ms">' +
        esc(marchLabel(mm)) +
        ' (' +
        Math.round(Number(mm.tx) || 0) +
        ', ' +
        Math.round(Number(mm.ty) || 0) +
        ')</span></button>'
      );
    })
    .join('');
  return (
    '<div class="hd"><span class="tt">' +
    esc(m.name || '') +
    ' · 出行队列</span><span class="pill ok">' +
    list.length +
    ' 支</span></div>' +
    '<div class="sub">选择要定位的队列</div>' +
    '<div class="bd"><div class="mlist">' +
    rows +
    '</div></div>' +
    '<div class="acts"><button type="button" class="close">关闭</button></div>'
  );
}

/**
 * 跨兵种汇总启用的补员渠道：同一渠道只列一次，按首次出现顺序保留；
 * 补员计划不按兵种/单位区分，渠道清单全局共用一份。
 * @param {object[]} items 预设计划项
 * @returns {object[]}
 */
function itemRoutes(items) {
  var arr = Array.isArray(items) ? items : [];
  var out = [];
  var seen = Object.create(null);
  for (var i = 0; i < arr.length; i++) {
    var routes = (arr[i] && arr[i].plan && arr[i].plan.routes) || [];
    for (var j = 0; j < routes.length; j++) {
      var r = routes[j] || {};
      var k = String(r.key || r.route || r.label || '');
      if (!k || seen[k]) continue;
      seen[k] = 1;
      out.push(r);
    }
  }
  return out;
}

/** 缺口兵种行：`名称 Lv.N` + `缺 N / 目标 M`。 */
function unitHtml(it) {
  var level = Math.max(0, Number(it && it.level) || 0);
  var gap = Math.max(0, Number(it && it.gap) || 0);
  var need = Math.max(0, Number(it && it.need) || (Number(it && it.have) || 0) + gap);
  return (
    '<div class="unit"><span class="un">' +
    esc((it && it.name) || '') +
    (level > 0 ? ' Lv.' + level : '') +
    '</span><span class="uv">缺 <b>' +
    fmtLargeNum(gap, false, true) +
    '</b> / 目标 ' +
    fmtLargeNum(need, false, true) +
    '</span></div>'
  );
}

/**
 * 战斗预设补员计划气泡 HTML（事件绑定留在 dock/view）。
 * 头部统计块 + 统一「行军状态」行 + 英雄不齐横幅（迷你头像）+ 缺口兵种与跨兵种去重渠道；
 * 执行中正文换成进度与逐渠道状态；不预留空进度槽。
 * @param {object} planPop {plan, exec}
 * @returns {string}
 */
export function renderPlanHtml(planPop) {
  var p = (planPop && planPop.plan) || {};
  var exec = (planPop && planPop.exec) || {};
  var cnt = p.counters || {};
  var gap = Math.max(0, Number(cnt.gap) || 0);
  var heroN = Math.max(0, Number(p.heroMissing) || 0);
  var heroes = Array.isArray(p.heroes) ? p.heroes : [];
  var items = Array.isArray(p.items) ? p.items : [];
  var routes = itemRoutes(items);
  var ms = marchStatus(p);
  var subText;
  if (exec.pending) subText = '按渠道顺序逐个执行，可随时中断';
  else if (exec.canExec && gap > 0) subText = '按渠道顺序逐个执行 · 执行时自动接力';
  else if (gap > 0) subText = '当前无可启用补员渠道';
  else if (heroN > 0) subText = '兵员已齐 · 待英雄归队';
  else subText = '已满足战斗预设需求';
  var execBtn = exec.pending
    ? '<button type="button" class="stop" data-stop="1">中断</button>'
    : exec.canExec && gap > 0
      ? '<button type="button" class="ok" data-exec="1">执行补员</button>'
      : '';
  var herowarn =
    heroN > 0
      ? '<div class="herowarn">' +
        (heroes.length ? heroesHtml(heroes) : '') +
        '<span class="hw-txt">英雄不齐 · ' +
        heroN +
        ' 名不在可派名单（出征前需全部归队）</span></div>'
      : '';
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
  var body;
  if (exec.pending) {
    var chs = exec.progress && exec.progress.channels;
    body =
      chs && chs.length
        ? '<div class="chs">' + laneRowsHtml(mergeLanes(chs)) + '</div>'
        : routes.length
          ? '<div class="chs">' + routeRowsHtml(routes) + '</div>'
          : '';
  } else if (items.length) {
    body =
      '<div class="section"><div class="blocktitle">缺口兵种</div><div class="units">' +
      items.map(unitHtml).join('') +
      '</div></div>';
    body += routes.length
      ? '<div class="section"><div class="blocktitle">补员渠道（按顺序接力）</div><div class="chs">' +
        routeRowsHtml(routes) +
        '</div></div>'
      : stateBox(
          'warn',
          '!',
          '没有启用中的补员渠道',
          '到战备坞配置页启用至少一个渠道后，再重新打开计划。',
        );
  } else if (heroN > 0) {
    body = stateBox('warn', '!', '兵员已齐，等待英雄归队', '英雄全部归队后才能出征；无需补兵。');
  } else {
    body = stateBox('ok', '✓', '已满足战斗预设需求', '兵员与英雄均齐全，可随时出征。');
  }
  return (
    '<div class="hd"><span class="tt">补员计划 · ' +
    esc(p.name || '') +
    CLOSE_SPAN_DIV +
    '<div class="sub">' +
    esc(subText) +
    '</div>' +
    planStatsHtml(p) +
    '<div class="rows">' +
    rowLine('行军状态', ms.text, ms.tone) +
    '</div>' +
    herowarn +
    progHtml +
    '<div class="bd">' +
    body +
    '</div>' +
    '<div class="acts">' +
    execBtn +
    '<button type="button" class="close">关闭</button></div>'
  );
}

/**
 * 战斗预设信息卡（兵员已齐 / 行军中）：统计块 + 统一「行军状态」行 +
 * 编队英雄头像 + 军阵出征单位九宫格；行军中主按钮「定位队列」。
 * @param {object} m 槽投影
 * @returns {string}
 */
export function renderInfoHtml(m) {
  var p = m || {};
  var marching = !!p.marching;
  var target = Math.max(0, Number(p.target) || 0);
  var covered = Math.max(0, Number(p.covered) || 0);
  var gap = Math.max(0, Number(p.gap) || 0);
  var heroN = Math.max(0, Number(p.heroMissing) || 0);
  var heroes = Array.isArray(p.heroes) ? p.heroes : [];
  var cells = Array.isArray(p.cells) ? p.cells : [];
  var ms = marchStatus(p);
  var pill = marching
    ? '<span class="pill info">行军中</span>'
    : '<span class="pill ok">可派</span>';
  var sub;
  if (marching) {
    sub =
      '行军 ' +
      fmtLargeNum(covered, false, true) +
      ' / 出征 ' +
      fmtLargeNum(target, false, true) +
      (gap > 0 ? ' · 战损缺 ' + fmtLargeNum(gap, false, true) : '');
  } else if (heroN > 0) {
    sub = '英雄不齐 · ' + heroN + ' 名不在可派名单';
  } else {
    sub = '兵员已齐 · 英雄齐全，可随时出征';
  }
  var tone = marching
    ? 'info'
    : target > 0
      ? covered >= target
        ? 'ok'
        : covered * 2 >= target
          ? 'warn'
          : 'bad'
      : 'warn';
  var stats = statsHtml([
    [marching ? '行军' : '可派', fmtLargeNum(covered, false, true), tone],
    [marching ? '出征' : '目标', fmtLargeNum(target, false, true), ''],
    ['缺口', fmtLargeNum(gap, false, true), gap > 0 ? 'warn' : 'ok'],
    // 第四格只显示行军状态值（驻留/前往/返回/基地），坐标留在副标题与计划行
    ['', ms.status, ms.tone],
  ]);
  // 两态共用同一小标题（军阵图标 + 迷你英雄 + 计数）：46px 单位图标九宫格在 430 高内不滚动
  var body =
    '<div class="section"><div class="blocktitle shead">' +
    unitHeadHtml(p.formation) +
    '<span class="sp"></span>' +
    (heroes.length ? heroesHtml(heroes) : '') +
    '<span class="rnum">' +
    (marching ? '有效 ' : '共 ') +
    fmtLargeNum(marching ? covered : target, false, true) +
    '</span></div>' +
    fgridHtml(cells) +
    '</div>';
  var locate = marching
    ? '<button type="button" class="ok" data-preset-locate="1">定位队列</button>'
    : '';
  return (
    '<div class="hd"><span class="tt">战斗预设 · ' +
    esc(p.name || '') +
    '</span>' +
    pill +
    '</div>' +
    '<div class="sub">' +
    esc(sub) +
    '</div>' +
    stats +
    '<div class="bd">' +
    body +
    '</div>' +
    '<div class="acts">' +
    locate +
    '<button type="button" class="close">关闭</button></div>'
  );
}
