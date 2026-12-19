// 机甲环语义：可战满绿、不可战/未开放空灰；出征按血量（未知时满蓝并标注）；损坏按维修冷却倒计时。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isActiveMecha } from '../../extension/src/feats/battle/war-dock/mecha/index.js';
import {
  ringView,
  renderConfirmHtml,
  renderInfoHtml,
} from '../../extension/src/feats/battle/war-dock/mecha/view.js';

function m(over) {
  return Object.assign(
    { kind: 'mecha', state: 3, hpRatio: -1, cureCd: 0, ringTotal: 0, repairOptions: [] },
    over || {},
  );
}

test('机甲可战：满环绿；不可战/未开放：空灰环（不用满圈冒充正常）', () => {
  const ready = ringView(m({ state: 3 }), 1000);
  assert.equal(ready.ratio, 1);
  assert.equal(ready.color, '#8fd14f');
  for (const state of [2, 1, 0]) {
    const rv = ringView(m({ state }), 1000);
    assert.equal(rv.ratio, 0);
    assert.equal(rv.color, '#9aa4ad');
  }
});

test('机甲出征：环按血量，无血量数据时满蓝并标注未知', () => {
  const hp = ringView(m({ state: 4, hpRatio: 0.4 }), 1000);
  assert.equal(hp.ratio, 0.4);
  assert.equal(hp.color, '#58b0ff');
  assert.equal(hp.title, '出征中 · 血量 40%');
  const unknown = ringView(m({ state: 4, hpRatio: -1 }), 1000);
  assert.equal(unknown.ratio, 1);
  assert.equal(unknown.title, '出征中 · 血量未知');
});

test('机甲损坏：环按维修冷却倒计时递减，可修/无手段切换扳手态', () => {
  const rv = ringView(m({ state: 5, cureCd: 1600, ringTotal: 1200 }), 1000);
  assert.equal(rv.ratio, 0.5);
  assert.equal(rv.color, '#ff8f4d');
  assert.equal(rv.damaged, true);
  assert.match(rv.badgeClass, /fix/);
  assert.equal(rv.badgeClass, 'badge fix off'); // 无维修手段：灰扳手
  assert.equal(
    ringView(m({ state: 5, cureCd: 1600, ringTotal: 1200, repairOptions: [1] }), 1000).badgeClass,
    'badge fix',
  );
});

test('维修确认：标准弹层骨架，主按钮提示 空格（Enter 也可触发），取消不提示 Esc', () => {
  const html = renderConfirmHtml(
    {
      mecha: { name: '机甲', cureCd: 1200 },
      manual: false,
      selected: { key: 'free', label: '免费维修', sub: '冷却完成' },
      options: [],
    },
    1000,
  );
  assert.match(html, /^<div class="hd"><span class="tt">维修「机甲」<\/span><\/div>/);
  assert.match(html, /<div class="bd"><div class="auto">/);
  assert.match(html, /确认维修<\/button>/);
  assert.equal(html.includes('<kbd'), false); // 主键=空格但不在按钮上显示键帽
  assert.match(html, /class="close">取消<\/button><\/div>$/);
  assert.equal(html.includes('Esc'), false);
  assert.equal(html.includes('Enter'), false);
});

test('机甲候选：NoOpen/None 视为未激活，不进入候选；不可战及之后状态保留', () => {
  for (const state of [0, 1, undefined, null]) {
    assert.equal(isActiveMecha({ state }), false);
  }
  for (const state of [2, 3, 4, 5]) {
    assert.equal(isActiveMecha({ state }), true);
  }
  assert.equal(isActiveMecha(null), false);
});

test('信息卡机甲页：媒体带用 mecha-stage（不复用坞槽 .mecha），立绘居中装入 176px 高', () => {
  const html = renderInfoHtml(
    m({ name: '机甲', level: 3, state: 3, iconPath: 'image/mecha/1002_icon_big' }),
    'mecha',
  );
  assert.match(html, /<div class="visual mecha-stage" aria-hidden="true">/);
  assert.match(html, /class="va va-mecha" data-ipath="image\/mecha\/1002_icon_big"/);
  assert.equal(html.includes('class="visual mecha"'), false);
});

test('信息卡机甲页：补等级/战力/兵种统计与部件/芯片/状态行，战力不重复成行', () => {
  const html = renderInfoHtml(
    m({
      name: '机甲',
      level: 101,
      state: 3,
      power: 1483000,
      armyTypeLabel: '陆军',
      parts: { installed: 7, total: 7 },
      chips: [{ position: 0 }, { position: 1 }],
      suitCount: 1,
    }),
    'mecha',
  );
  assert.match(html, /<div class="k">等级<\/div><div class="v">Lv.101<\/div>/);
  assert.match(html, /<div class="k">战力<\/div><div class="v info">1.48M<\/div>/);
  assert.match(html, /<div class="k">兵种<\/div><div class="v">陆军<\/div>/);
  assert.match(html, /部件完好<\/span><span class="rv">7 \/ 7<\/span>/);
  assert.match(html, /芯片<\/span><span class="rv">2 枚 · 套装 1 件<\/span>/);
  assert.match(html, /状态<\/span><span class="rv ok">可战<\/span>/);
  // 战力只在统计块出现一次，行里不重复
  assert.equal((html.match(/战力<\/span>/g) || []).length, 0);
});

test('信息卡机甲页：战力缺配置显示未知，部件/芯片行仍给出可读口径', () => {
  const html = renderInfoHtml(m({ name: '机甲', level: 5, state: 3 }), 'mecha');
  assert.match(html, /<div class="k">战力<\/div><div class="v info">未知<\/div>/);
  assert.match(html, /<div class="k">兵种<\/div><div class="v">未知<\/div>/);
  assert.match(html, /芯片<\/span><span class="rv">未装备<\/span>/);
  assert.equal(html.includes('部件完好'), false);
  assert.match(html, /状态<\/span><span class="rv ok">可战<\/span>/);
});

test('信息卡机甲页：出征中压缩媒体带（sm），血量条后补战力/部件/芯片行', () => {
  const html = renderInfoHtml(
    m({
      name: '机甲',
      state: 4,
      hpRatio: 0.82,
      power: 980000,
      iconPath: 'image/mecha/m_icon_big',
      parts: { installed: 6, total: 7 },
      chips: [{ position: 0 }],
      march: { st: 1, tx: 512, ty: 348 },
    }),
    'mecha',
  );
  assert.match(html, /<div class="visual mecha-stage sm" aria-hidden="true">/);
  assert.match(html, /class="va va-mecha sm"/);
  assert.match(html, /class="stats four"/);
  assert.match(html, /<div class="k">坐标<\/div><div class="v">512, 348<\/div>/);
  assert.match(html, /<div class="bar"><i style="width:82%"><\/i><\/div>/);
  assert.match(html, /战力<\/span><span class="rv info">980K<\/span>/);
  assert.match(html, /部件完好<\/span><span class="rv">6 \/ 7<\/span>/);
  assert.match(html, /芯片<\/span><span class="rv">1 枚<\/span>/);
});

test('信息卡芯片页：弧形摆放 + 套装属性 + 芯片详情浮层', () => {
  const chip = (position, name) => ({
    position,
    name,
    level: 25,
    maxLevel: 30,
    icon: 'image/chip/' + position,
    setId: 7,
    setGroup: 7,
    fixed: [{ buffId: '1', name: '机甲攻击', percent: true, num: 8 }],
    rand: [{ buffId: '2', name: '暴击伤害', percent: true, num: 12 }],
  });
  const html = renderInfoHtml(
    m({
      name: '机甲',
      state: 3,
      chips: [chip(0, '核心'), chip(1, '左一'), chip(4, '右一')],
      chipSet: {
        name: '破军',
        count: 4,
        tiers: [
          { need: 2, label: '2 件', desc: '机甲攻击 +5%', active: true },
          { need: 4, label: '4 件', desc: '机甲生命 +10%', active: true },
          { need: 6, label: '6 件', desc: '机甲防御 +15%', active: false },
        ],
      },
    }),
    'chips',
  );
  // TAB 栏固定在副标题下、正文之上（两页同高，切页不跳位），芯片页也必须有（否则切不回去）
  assert.match(html, /<\/div><div class="tabs" role="tablist" aria-label="机甲视图">/);
  assert.ok(
    html.indexOf('class="tabs"') < html.indexOf('<div class="bd">'),
    'TAB 应在正文 .bd 之前',
  );
  assert.match(html, /class="tab" role="tab" aria-selected="false" data-mecha-tab="mecha"/);
  assert.match(html, /class="tab on" role="tab" aria-selected="true" data-mecha-tab="chips"/);
  assert.match(html, /<div class="visual mecha-stage chips">/);
  assert.match(html, /role="group" aria-label="机甲芯片组（弧形摆放：核心居中，左右各三枚）"/);
  assert.equal((html.match(/class="chipcell/g) || []).length, 3);
  assert.match(html, /class="chipcell l1"><button type="button" class="chipbtn" data-chip="1"/);
  assert.match(html, /class="chipcell r1"><button type="button" class="chipbtn" data-chip="4"/);
  assert.match(
    html,
    /class="chipcell core"><button type="button" class="chipbtn core" data-chip="0"/,
  );

  assert.match(html, /<div class="blocktitle">套装属性<span class="r">破军 4 件<\/span><\/div>/);
  assert.equal((html.match(/class="setrow on"/g) || []).length, 2);
  assert.match(
    html,
    /class="setrow lock"><span class="slv">6 件<\/span><span class="sname">机甲防御 \+15%<\/span><span class="sbadge">4 \/ 6<\/span>/,
  );
  assert.match(html, /<span class="sbadge">已激活<\/span>/);

  assert.match(html, /<div class="chiplayer" hidden role="dialog"/);
  assert.equal((html.match(/class="chipdetail"/g) || []).length, 3);
  assert.match(html, /class="chipdetail" data-detail="0" hidden/);
  assert.match(html, /<div class="blocktitle">固定词条<\/div>/);
  assert.match(html, /<div class="blocktitle">随机词条<\/div>/);
  assert.match(html, /机甲攻击<\/span><span class="rv info">\+8%<\/span>/);
  assert.match(html, /暴击伤害<\/span><span class="rv info">\+12%<\/span>/);
});

test('信息卡芯片页：未装备芯片/未激活套装给出空态', () => {
  const empty = renderInfoHtml(m({ name: '机甲', state: 3, chips: [] }), 'chips');
  assert.match(empty, /未装备芯片/);
  const noSet = renderInfoHtml(
    m({ name: '机甲', state: 3, chips: [{ position: 1, name: '散件', level: 2 }] }),
    'chips',
  );
  assert.match(noSet, /未激活套装/);
  assert.match(noSet, /class="chipcell l1"/);
});
