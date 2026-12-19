/** 机甲槽的环/角标/确认气泡内容（dock/view 只做 DOM 与事件装配）。 */
import { esc, fmtRemain } from '../dock/format.js';
import { fmtLargeNum } from '../../../../core/map.js';
import { statsHtml, rowLine, stateBox } from '../troop/view.js';

const WRENCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.7 6.3a6.5 6.5 0 0 1-8.6 8.2l-6.3 6.3a2.1 2.1 0 0 1-3-3l6.3-6.3a6.5 6.5 0 0 1 8.2-8.6l-3.2 3.2 1.4 2.5 2.5 1.4 2.7-3.7z"/></svg>';

const MARCH_SVG =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 11.2 21 3l-8.2 18-2.2-7.6L3 11.2z"/></svg>';

const RING_COLOR = {
  3: '#8fd14f',
  4: '#58b0ff',
  5: '#ff8f4d',
};

function stateText(state) {
  if (state === 3) return '可战';
  if (state === 4) return '出征中';
  if (state === 5) return '损坏';
  if (state === 2) return '不可战';
  return '未开放';
}

/**
 * 单机甲槽的渲染数据。
 * @param {object} m 投影
 * @param {number} nowSec 服务器秒
 * @returns {{ratio:number,color:string,damaged:boolean,badgeClass:string,badgeHtml:string,badgeText:string,title:string}}
 */
export function ringView(m, nowSec) {
  var state = m.state;
  // 定档环：只有可战给满环；不可战/未开放为空灰环，不用满圈冒充正常
  var ratio = state === 3 ? 1 : 0;
  if (state === 5) {
    var remain = Math.max(0, (m.cureCd || 0) - nowSec);
    var total = m.ringTotal > 0 ? m.ringTotal : 600;
    ratio = total > 0 ? Math.min(1, remain / total) : 1;
  } else if (state === 4) {
    // 出征中按血量；无血量数据时满蓝仅表示“出征中”，由 title 注明未知
    ratio = m.hpRatio >= 0 ? Math.max(0, Math.min(1, m.hpRatio)) : 1;
  }
  var badgeClass = 'badge';
  var badgeHtml = '';
  if (state === 4) {
    badgeClass = 'badge march';
    badgeHtml = MARCH_SVG;
  } else if (state === 5) {
    if (m.repairOptions && m.repairOptions.length) {
      badgeClass = 'badge fix';
      badgeHtml = WRENCH_SVG;
    } else {
      badgeClass = 'badge fix off';
      badgeHtml = WRENCH_SVG;
    }
  }
  var title = '';
  if (state === 4) {
    title =
      m.hpRatio >= 0 ? '出征中 · 血量 ' + Math.round(m.hpRatio * 100) + '%' : '出征中 · 血量未知';
  } else if (state === 5) {
    title = m.repairOptions && m.repairOptions.length ? '可维修' : '暂无维修手段';
  }
  return {
    ratio: ratio,
    color: RING_COLOR[state] || '#9aa4ad',
    damaged: state === 5,
    badgeClass: badgeClass,
    badgeHtml: badgeHtml,
    badgeText: '',
    title: title,
  };
}

export function itemAria(m) {
  return m.name + '（' + stateText(m.state) + '）';
}

/**
 * 芯片位号 → 弧形摆位类名：核心(0)居中，1-3 左列、4-6 右列。
 * 位序自上而下、左右镜像（间距与微旋转由 dock/view 的 .chipboard.arc 控制）。
 */
const ARC_CLASS = { 0: 'core', 1: 'l1', 2: 'l2', 3: 'l3', 4: 'r1', 5: 'r2', 6: 'r3' };

/**
 * 芯片组弧形摆放（只读展示：图标 + 等级角标，核心格额外描边）。
 * 只渲染已装备芯片，六枚外围沿弧线错位并轻微旋转（上下 ±6°、中间 ±2°）。
 * @param {object[]} chips 已装备芯片（mecha.chips 产物）
 * @returns {string}
 */
function chipBoardHtml(chips) {
  var arr = Array.isArray(chips) ? chips : [];
  var cells = '';
  for (var i = 0; i < arr.length; i++) {
    var c = arr[i] || {};
    var pos = Number(c.position);
    var cls = ARC_CLASS[pos];
    if (!cls) continue;
    var core = pos === 0;
    var tip =
      (core ? '核心' : pos + ' 号位') +
      (c.name ? ' · ' + c.name : '') +
      ' Lv.' +
      (Number(c.level) || 0);
    cells +=
      '<div class="chipcell ' +
      (core ? 'core' : cls) +
      '"><button type="button" class="chipbtn' +
      (core ? ' core' : '') +
      '" data-chip="' +
      pos +
      '" title="' +
      esc(tip) +
      '" aria-label="' +
      esc(tip) +
      '"><span class="cwrap">' +
      (c.icon ? '<img data-ipath="' + esc(c.icon) + '" alt="" hidden>' : '') +
      '<span class="clv">Lv' +
      (Number(c.level) || 0) +
      '</span></span></button></div>';
  }
  return (
    '<div class="chipboard arc rot" role="group" aria-label="机甲芯片组（弧形摆放：核心居中，左右各三枚）">' +
    cells +
    '</div>'
  );
}

function meshHtml(m, compact) {
  var path = String(m.iconPath || '').trim();
  return (
    '<div class="visual mecha-stage' +
    (compact ? ' sm' : '') +
    '" aria-hidden="true"><span class="va-ph">' +
    esc((m.name || '?').slice(0, 1)) +
    '</span>' +
    (path
      ? '<img class="va va-mecha' +
        (compact ? ' sm' : '') +
        '" data-ipath="' +
        esc(path) +
        '" hidden alt="">'
      : '') +
    '</div>'
  );
}

function chipsMediaHtml(m) {
  return '<div class="visual mecha-stage chips">' + chipBoardHtml(m.chips) + '</div>';
}

function marchLabel(march) {
  var st = Number(march && march.st) || 0;
  if (st === 1) return '前往';
  if (st === 3) return '返回';
  return '驻留';
}

/** 战力文案：无配置/未就绪时明确「未知」，不用 0 冒充。 */
function powerText(m) {
  var p = Math.max(0, Number(m && m.power) || 0);
  return p > 0 ? fmtLargeNum(p, false, true) : '未知';
}

/** 芯片数量行：`N 枚 · 套装 M 件`；未装备时给出口径。 */
function chipText(m) {
  var n = Array.isArray(m && m.chips) ? m.chips.length : 0;
  if (!n) return '未装备';
  var suit = Math.max(0, Number(m && m.suitCount) || 0);
  return n + ' 枚' + (suit > 0 ? ' · 套装 ' + suit + ' 件' : '');
}

/** 机甲信息行（战力/部件/芯片，缺配置的项不渲染，避免留空行）。 */
function mechaInfoRows(m, withStatus, withPower) {
  var out = '';
  if (withPower !== false && Number(m && m.power) > 0) out += rowLine('战力', powerText(m), 'info');
  var parts = (m && m.parts) || {};
  var total = Math.max(0, Number(parts.total) || 0);
  if (total > 0) {
    out += rowLine('部件完好', Math.max(0, Number(parts.installed) || 0) + ' / ' + total);
  }
  out += rowLine('芯片', chipText(m));
  if (withStatus) out += rowLine('状态', '可战', 'ok');
  return out ? '<div class="rows">' + out + '</div>' : '';
}

/** 单条汇总属性数值：百分比保留两位内小数，平铺值走大数格式。 */
function attrValue(a) {
  var num = Number(a && a.num) || 0;
  var sign = num > 0 ? '+' : '';
  if (a && a.percent) return sign + Math.round(num * 100) / 100 + '%';
  return sign + fmtLargeNum(num, false, true);
}

/**
 * 芯片套装属性：按核心芯片 set_id 取阈值（2/4/6 件），已激活高亮、未达显示进度。
 * @param {object} m 机甲投影
 * @returns {string}
 */
function setBonusHtml(m) {
  var chips = Array.isArray(m && m.chips) ? m.chips : [];
  if (!chips.length) {
    return stateBox('muted', 'i', '未装备芯片', '到机库给该机甲装上芯片后，这里展示套装属性。');
  }
  var set = m && m.chipSet;
  if (!set || !Array.isArray(set.tiers) || !set.tiers.length) {
    return stateBox('muted', 'i', '未激活套装', '装上核心芯片并凑齐同套芯片后，这里展示套装属性。');
  }
  var rows = set.tiers
    .map(function (t) {
      return (
        '<div class="setrow' +
        (t.active ? ' on' : ' lock') +
        '"><span class="slv">' +
        esc(t.label) +
        '</span><span class="sname">' +
        esc(t.desc) +
        '</span><span class="sbadge">' +
        (t.active ? '已激活' : set.count + ' / ' + t.need) +
        '</span></div>'
      );
    })
    .join('');
  return (
    '<div class="section"><div class="blocktitle">套装属性<span class="r">' +
    esc(set.name) +
    ' ' +
    set.count +
    ' 件</span></div><div class="setlist">' +
    rows +
    '</div></div>'
  );
}

/** 单枚芯片详情浮层：固定词条 + 随机词条（点击芯片格打开，点浮层关闭）。 */
function chipDetailHtml(c, set) {
  var pos = Number(c.position);
  var level = Number(c.level) || 0;
  var max = Number(c.maxLevel) || 0;
  var name = c.name || '未命名芯片';
  var setOn = set && set.count > 0 && c.setGroup > 0;
  var sub = (pos === 0 ? '核心位' : pos + ' 号位') + (setOn ? ' · ' + set.name : '');
  var rowsHtml = function (list) {
    var arr = Array.isArray(list) ? list : [];
    if (!arr.length) return '<div class="rows">' + rowLine('词条', '暂无') + '</div>';
    return (
      '<div class="rows">' +
      arr
        .map(function (a) {
          return rowLine(a.name, attrValue(a), a.percent ? 'info' : '');
        })
        .join('') +
      '</div>'
    );
  };
  return (
    '<div class="chipdetail" data-detail="' +
    pos +
    '" hidden>' +
    '<div class="hd"><span class="tt">芯片 · ' +
    esc(name) +
    '</span><span class="pill ok">Lv.' +
    level +
    '</span></div>' +
    '<div class="sub">' +
    esc(sub) +
    '</div>' +
    '<div class="bd">' +
    '<div class="chipintro">' +
    (c.icon ? '<img data-ipath="' + esc(c.icon) + '" alt="" hidden>' : '') +
    '<div><div class="cin">' +
    esc(name) +
    '</div><div class="cis">Lv.' +
    level +
    (max > 0 ? ' · 最高 Lv.' + max : '') +
    '</div></div></div>' +
    '<div class="blocktitle">固定词条</div>' +
    rowsHtml(c.fixed) +
    '<div class="blocktitle">随机词条</div>' +
    rowsHtml(c.rand) +
    '</div></div>'
  );
}

/** 芯片详情浮层容器：所有已装备芯片各一份，默认隐藏。 */
function chipLayerHtml(m) {
  var chips = Array.isArray(m && m.chips) ? m.chips : [];
  var set = m && m.chipSet;
  var valid = chips.filter(function (c) {
    return ARC_CLASS[Number(c && c.position)] != null;
  });
  if (!valid.length) return '';
  return (
    '<div class="chiplayer" hidden role="dialog" aria-modal="true" aria-label="芯片详情">' +
    valid
      .map(function (c) {
        return chipDetailHtml(c, set);
      })
      .join('') +
    '</div>'
  );
}

/**
 * 机甲信息卡（可战/出征中/不可战；损坏态仍走维修确认卡）。
 * TAB 切换 [1]机甲 / [2]芯片组：TAB 栏固定在副标题下（两页同高、切页不跳），
 * 正文只换页：机甲页先统计格再媒体，芯片页直接弧形芯片组。
 * @param {object} m 机甲投影
 * @param {'mecha'|'chips'} tab 当前页
 * @returns {string}
 */
export function renderInfoHtml(m, tab) {
  var chip = tab === 'chips';
  var state = Number(m.state) || 0;
  var marching = state === 4;
  var pill = marching
    ? '<span class="pill info">出征中</span>'
    : state === 3
      ? '<span class="pill ok">可战</span>'
      : '<span class="pill warn">不可战</span>';
  var sub;
  if (marching)
    sub =
      '行军中 · ' +
      marchLabel(m.march) +
      ' (' +
      Math.round(Number(m.march && m.march.tx) || 0) +
      ', ' +
      Math.round(Number(m.march && m.march.ty) || 0) +
      ')';
  else if (state === 3) sub = '状态正常，可随时出征';
  else sub = '当前不可战';
  var tabs =
    '<div class="tabs" role="tablist" aria-label="机甲视图">' +
    '<button type="button" class="tab' +
    (chip ? '' : ' on') +
    '" role="tab" aria-selected="' +
    (chip ? 'false' : 'true') +
    '" data-mecha-tab="mecha"><span class="tk">1</span>机甲</button>' +
    '<button type="button" class="tab' +
    (chip ? ' on' : '') +
    '" role="tab" aria-selected="' +
    (chip ? 'true' : 'false') +
    '" data-mecha-tab="chips"><span class="tk">2</span>芯片组</button>' +
    '</div>';
  var media = meshHtml(m, marching);
  var hp = Math.max(
    0,
    Math.min(100, Math.round((Number(m.hpRatio) >= 0 ? Number(m.hpRatio) : 0) * 100)),
  );
  var body;
  if (chip) {
    var chips = Array.isArray(m.chips) ? m.chips : [];
    body = chips.length
      ? chipsMediaHtml(m) + setBonusHtml(m) + chipLayerHtml(m)
      : stateBox(
          'muted',
          'i',
          '未装备芯片',
          '到机库给该机甲装上芯片后，这里展示芯片组与套装属性。',
        );
  } else if (marching) {
    var coord = m.march
      ? Math.round(Number(m.march.tx) || 0) + ', ' + Math.round(Number(m.march.ty) || 0)
      : '—';
    body =
      statsHtml([
        ['血量', Number(m.hpRatio) >= 0 ? hp + '%' : '未知', 'info'],
        ['队列', '1 支'],
        ['状态', marchLabel(m.march), 'info'],
        ['坐标', coord],
      ]) +
      media +
      '<div class="bar"><i style="width:' +
      hp +
      '%"></i></div>' +
      mechaInfoRows(m, false);
  } else if (state === 3) {
    body =
      media +
      statsHtml([
        ['等级', 'Lv.' + (Number(m.level) || 0), ''],
        ['战力', powerText(m), 'info'],
        ['兵种', m.armyTypeLabel || '未知', ''],
      ]) +
      mechaInfoRows(m, true, false);
  } else {
    body =
      media +
      stateBox(
        'muted',
        '!',
        '当前无法出征',
        'Lv.' +
          (Number(m.level) || 0) +
          ' · 部件不全或其他原因导致不可战；状态恢复前不参与战斗预设出征/补位。',
      ) +
      mechaInfoRows(m, false);
  }
  var locate = marching
    ? '<button type="button" class="ok" data-mecha-locate="1">定位队列</button>'
    : '';
  return (
    '<div class="hd"><span class="tt">机甲 · ' +
    esc(m.name) +
    '</span>' +
    pill +
    '</div>' +
    '<div class="sub">' +
    esc(sub) +
    '</div>' +
    tabs +
    '<div class="bd">' +
    body +
    '</div>' +
    '<div class="acts">' +
    locate +
    '<button type="button" class="close">关闭</button></div>'
  );
}

/**
 * 维修手段选项（确认气泡列全部四类，不可用置灰）。
 * @param {object} rep repairers 快照
 * @returns {object[]}
 */
export function buildOptions(rep) {
  var out = [];
  if (!rep) return out;
  (rep.skills || []).forEach(function (s) {
    out.push({
      key: 'skill:' + s.skillId,
      kind: 'skill',
      skillId: s.skillId,
      label: s.name || '修理技能 ' + s.skillId,
      sub: '剩余 ' + s.times + ' 次',
      disabled: !(s.times > 0),
    });
  });
  var c = rep.castle || {};
  out.push({
    key: 'castle',
    kind: 'castle',
    skinId: c.skinId || 0,
    label: '城防技能',
    sub: c.active ? '可用' : '未生效',
    disabled: !c.active,
  });
  var g = rep.grail || { times: 0 };
  out.push({
    key: 'grail',
    kind: 'grail',
    label: '圣杯修复',
    sub: '剩余 ' + (g.times || 0) + ' 次',
    disabled: !(g.times > 0),
  });
  (rep.items || []).forEach(function (it) {
    out.push({
      key: 'item:' + it.itemId,
      kind: 'item',
      itemId: it.itemId,
      label: it.name || '道具 ' + it.itemId,
      sub: '持有 ' + it.amount,
      disabled: !(it.amount > 0),
    });
  });
  return out;
}

/**
 * 自动首选手段：按面板配置顺序取第一个可用项。
 * @param {object[]} options buildOptions 产物
 * @param {string[]} order 面板顺序
 * @param {Object<string,boolean>} off 不参与集合
 * @returns {object|null}
 */
export function pickAutoOption(options, order, off) {
  for (var k = 0; k < order.length; k++) {
    var kind = order[k];
    if (off[kind]) continue;
    for (var i = 0; i < options.length; i++) {
      if (options[i].kind === kind && !options[i].disabled) return options[i];
    }
  }
  return null;
}

/**
 * 确认气泡 HTML（事件绑定留在 dock/view）。与其余槽共用统一弹层骨架：
 * 固定头部（标题/副标题）+ 唯一可滚动正文 .bd + 固定底栏 .acts（左辅助链接、主按钮、最右关闭）。
 * 自动/手工切换只换 .bd 内容，外框高度与底栏位置不变。
 * @param {object} confirm {mecha, selected, manual, options}
 * @param {number} nowSec 服务器秒
 * @returns {string}
 */
export function renderConfirmHtml(confirm, nowSec) {
  var m = confirm.mecha;
  var remain = Math.max(0, (m.cureCd || 0) - nowSec);
  var sel = confirm.selected;
  var body;
  if (confirm.manual) {
    body =
      '<div class="opts" role="radiogroup" aria-label="维修手段">' +
      confirm.options
        .map(function (o) {
          var checked = sel && sel.key === o.key;
          return (
            '<button type="button" class="opt" role="radio" aria-checked="' +
            (checked ? 'true' : 'false') +
            '" data-key="' +
            esc(o.key) +
            '"' +
            (o.disabled ? ' disabled' : '') +
            '><span class="nm">' +
            esc(o.label) +
            '</span><span class="cnt">' +
            esc(o.sub) +
            '</span></button>'
          );
        })
        .join('') +
      '</div>';
  } else {
    body =
      '<div class="auto">将使用：<b>' +
      esc(sel ? sel.label : '暂无可用手段') +
      '</b>' +
      (sel ? ' · ' + esc(sel.sub) : '') +
      '</div>';
  }
  return (
    '<div class="hd"><span class="tt">维修「' +
    esc(m.name) +
    '」</span></div>' +
    '<div class="sub">剩余 ' +
    fmtRemain(remain) +
    ' · ' +
    (confirm.manual ? '手动选择，不自动换手段' : '自动择优，被拒自动换下一种') +
    '</div>' +
    '<div class="bd">' +
    body +
    '</div>' +
    '<div class="acts">' +
    '<button type="button" class="link">' +
    (confirm.manual ? '收起列表' : '手动选择') +
    '</button>' +
    '<button type="button" class="ok"' +
    (sel ? '' : ' disabled') +
    '>确认维修</button>' +
    '<button type="button" class="close">取消</button></div>'
  );
}
