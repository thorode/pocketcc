// 战斗预设视图纯渲染：环语义、角标扇形与 +N、多队列选择气泡、补员计划气泡。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ringView,
  itemAria,
  marchBadgesHtml,
  renderMarchChoiceHtml,
  renderPlanHtml,
  renderInfoHtml,
} from '../../extension/src/feats/battle/war-dock/preset/view.js';
import { renderReportHtml } from '../../extension/src/feats/battle/war-dock/troop/view.js';

test('ringView：未就绪/空预设/占比档位与缺口角标', () => {
  assert.equal(ringView({ ready: false }).title, '战斗预设数据同步中');
  const empty = ringView({ ready: true, target: 0, covered: 0, marches: [] });
  assert.equal(empty.title, '空预设');
  const emptyMid = ringView({ ready: true, target: 0, covered: 0, marches: [{ id: 'm1' }] });
  assert.match(emptyMid.title, /行军中 1 支/);

  const full = ringView({ ready: true, target: 100, covered: 100, marches: [] });
  assert.equal(full.ratio, 1);
  assert.equal(full.color, '#8fd14f');
  assert.equal(full.badgeText, '');
  const mid = ringView({ ready: true, target: 100, covered: 50, marches: [] });
  assert.equal(mid.color, '#ffcc55');
  assert.equal(mid.badgeText, '缺50');
  assert.equal(mid.badgeClass, 'badge txt gap');
  const low = ringView({ ready: true, target: 100, covered: 49, marches: [] });
  assert.equal(low.color, '#ff6b5e');
  assert.match(low.title, /缺 51/);

  const marching = ringView({
    ready: true,
    marching: true,
    target: 100,
    covered: 99,
    marches: [{ id: 'm1' }],
  });
  assert.equal(marching.badgeText, '缺1');
  assert.match(marching.title, /行军 99\/100（99%） · 缺 1 · 行军中 1 支/);
});

test('ringView：英雄不齐并入标题（坞内改置灰，不再出角标），环改中性灰', () => {
  const full = ringView({ ready: true, target: 100, covered: 100, marches: [], heroMissing: 2 });
  assert.match(full.title, /可派 100\/100（100%） · 英雄不齐：2 名不在可派名单/);
  assert.equal(full.badgeText, '');
  assert.equal(full.color, '#8b98a4');
  const marching = ringView({
    ready: true,
    marching: true,
    target: 100,
    covered: 100,
    marches: [{ id: 'm1' }],
    heroMissing: 2,
  });
  assert.equal(marching.color, '#8fd14f');
  const nothing = ringView({ ready: true, target: 100, covered: 100, marches: [] });
  assert.match(nothing.title, /可派 100\/100（100%）$/);
  assert.equal(nothing.color, '#8fd14f');
  const empty = ringView({ ready: true, target: 0, covered: 0, marches: [], heroMissing: 1 });
  assert.match(empty.title, /空预设 · 英雄不齐：1 名不在可派名单/);
  assert.equal(ringView({ ready: false, heroMissing: 3 }).title, '战斗预设数据同步中');
});

test('itemAria：未就绪/空预设/含缺口与行军语义', () => {
  assert.equal(itemAria({ name: '战斗1', ready: false }), '战斗1（战斗预设数据同步中）');
  assert.equal(itemAria({ name: '战斗1', ready: true, target: 0 }), '战斗1（空预设）');
  assert.equal(
    itemAria({
      name: '战斗1',
      ready: true,
      target: 100,
      covered: 70,
      gap: 30,
      marches: [{ id: 'a' }, { id: 'b' }],
    }),
    '战斗1（可派 70/100，缺 30，行军中 2 支）',
  );
  assert.equal(
    itemAria({
      name: '战斗1',
      ready: true,
      marching: true,
      target: 100,
      covered: 99,
      gap: 1,
      marches: [{ id: 'a' }],
    }),
    '战斗1（行军 99/100，缺 1，行军中 1 支）',
  );
  assert.equal(
    itemAria({ name: '战斗1', ready: true, target: 100, covered: 100, gap: 0, heroMissing: 2 }),
    '战斗1（可派 100/100，英雄不齐 2 名）',
  );
  assert.equal(
    itemAria({ name: '战斗1', ready: true, target: 0, heroMissing: 1 }),
    '战斗1（空预设，英雄不齐 1 名）',
  );
});

test('marchBadgesHtml：最多 3 个扇形角标，超出追加 +N；无行军返回空串', () => {
  assert.equal(marchBadgesHtml({ marches: [] }), '');
  const list = [
    { id: 'm1', st: 1, tx: 10, ty: 20 },
    { id: 'm2', st: 3, tx: 30, ty: 40 },
    { id: 'm3', st: 2, tx: 50, ty: 60 },
    { id: 'm4', st: 1, tx: 70, ty: 80 },
    { id: 'm5', st: 1, tx: 90, ty: 100 },
  ];
  const html = marchBadgesHtml({ marches: list });
  assert.match(html, /class="badge march fan f0" data-march-id="m1"/);
  assert.match(html, /class="badge march fan f1" data-march-id="m2"/);
  assert.match(html, /class="badge march fan f2" data-march-id="m3"/);
  assert.equal(html.includes('data-march-id="m4"'), false);
  assert.match(html, /class="badge march more" data-march-more="1"[^>]*>\+2</);
  assert.match(html, /队列 · 前往 \(10,20\)/);
  assert.match(html, /队列 · 返回 \(30,40\)/);
  assert.match(html, /队列 · 驻留 \(50,60\)/);
  const two = marchBadgesHtml({ marches: list.slice(0, 2) });
  assert.equal(two.includes('data-march-more'), false);
});

test('renderMarchChoiceHtml：列出行军队列按钮与关闭', () => {
  const html = renderMarchChoiceHtml({
    name: '战斗2',
    marches: [
      { id: 'm1', st: 1, tx: 10, ty: 20 },
      { id: 'm2', st: 3, tx: 30, ty: 40 },
    ],
  });
  assert.match(html, /<div class="sub">选择要定位的队列<\/div><div class="bd"><div class="mlist">/);
  assert.match(html, /战斗2 · 出行队列/);
  assert.match(html, /2 支/);
  assert.match(html, /data-march-id="m1"/);
  assert.match(html, /队列 1<\/span><span class="ms">前往 \(10, 20\)/);
  assert.match(html, /队列 2<\/span><span class="ms">返回 \(30, 40\)/);
  assert.match(html, /class="close">关闭<\/button><\/div>$/);
  assert.equal(html.includes('<kbd'), false);
  assert.equal(html.includes('Esc'), false);
});

test('renderPlanHtml：统计块 + 行军状态行 + 缺口兵种与跨兵种去重渠道', () => {
  const plan = {
    kind: 'presetQueue',
    name: '战斗1',
    target: 100,
    counters: { combat: 60, gap: 40, need: 40, producing: 0 },
    items: [
      {
        armyId: 10,
        name: '坦克',
        level: 10,
        iconPath: 'p10',
        gap: 40,
        need: 100,
        have: 60,
        plan: {
          routes: [
            { route: 'trainItem', key: 'trainItem', label: '训练 · 道具加速' },
            { route: 'merge', key: 'merge', label: '同阶合兵' },
          ],
        },
      },
      {
        armyId: 11,
        name: '步兵',
        level: 9,
        gap: 8,
        need: 20,
        have: 12,
        plan: { routes: [] },
      },
    ],
    notes: ['说明一'],
  };
  const idle = renderPlanHtml({ plan, exec: { canExec: true, pending: false } });
  assert.match(idle, /补员计划 · 战斗1/);
  assert.match(idle, /<div class="k">可派<\/div><div class="v warn">60<\/div>/);
  assert.match(idle, /<div class="k">目标<\/div><div class="v">100<\/div>/);
  assert.match(idle, /<div class="k">缺口<\/div><div class="v bad">40<\/div>/);
  assert.match(
    idle,
    /<div class="rowline"><span class="rk">行军状态<\/span><span class="rv">基地<\/span><\/div>/,
  );
  // 缺口兵种：名称+等级 + 缺/目标
  assert.match(
    idle,
    /<div class="unit"><span class="un">坦克 Lv.10<\/span><span class="uv">缺 <b>40<\/b> \/ 目标 100<\/span><\/div>/,
  );
  assert.match(
    idle,
    /<div class="unit"><span class="un">步兵 Lv.9<\/span><span class="uv">缺 <b>8<\/b> \/ 目标 20<\/span><\/div>/,
  );
  // 补员渠道：跨兵种去重、不出现分节
  assert.match(
    idle,
    /<div class="ch"><span class="nm"><span class="ic">1<\/span><span class="lb">训练 · 道具加速<\/span><\/span><\/div>/,
  );
  assert.match(
    idle,
    /<div class="ch"><span class="nm"><span class="ic">2<\/span><span class="lb">同阶合兵<\/span><\/span><\/div>/,
  );
  assert.equal((idle.match(/class="chs"/g) || []).length, 1);
  assert.equal((idle.match(/class="ch"/g) || []).length, 2);
  assert.equal(idle.includes('pitem'), false);
  assert.equal(idle.includes('class="take"'), false);
  assert.equal(idle.includes('说明一'), false);
  assert.match(idle, /按渠道顺序逐个执行 · 执行时自动接力/);
  assert.match(idle, /data-exec="1">执行补员<\/button>/);
  assert.equal(idle.includes('data-stop'), false);
  assert.equal(idle.includes('prog idle'), false);
  assert.equal(idle.includes('Esc'), false);
  assert.equal(idle.includes('关闭<kbd class="kbd">'), false);

  const marchIdle = renderPlanHtml({
    plan: Object.assign({}, plan, { marching: true, march: { st: 1, tx: 512, ty: 388 } }),
    exec: { canExec: true, pending: false },
  });
  assert.match(marchIdle, /<div class="k">行军<\/div><div class="v warn">60<\/div>/);
  assert.match(marchIdle, /<div class="k">出征<\/div><div class="v">100<\/div>/);
  assert.match(
    marchIdle,
    /<span class="rk">行军状态<\/span><span class="rv info">前往 \(512, 388\)<\/span>/,
  );

  const pending = renderPlanHtml({
    plan,
    exec: {
      canExec: false,
      pending: true,
      progress: {
        need: 40,
        done: 12,
        round: 1,
        stage: '训练中',
        channels: [
          {
            armyId: 10,
            name: '坦克',
            key: 'trainItem',
            label: '训练 · 道具加速',
            state: 'done',
            take: 10,
          },
          {
            armyId: 10,
            name: '坦克',
            key: 'merge',
            label: '同阶合兵',
            state: 'skip',
            take: 0,
            reason: '无库存',
          },
        ],
      },
    },
  });
  assert.match(pending, /按渠道顺序逐个执行，可随时中断/);
  assert.equal(pending.includes('坦克'), false);
  assert.equal(pending.includes('缺口兵种'), false);
  assert.match(
    pending,
    /<span class="ic" aria-hidden="true">✓<\/span><span class="lb">训练 · 道具加速<\/span><\/span><span class="take">\+10<\/span>/,
  );
  assert.match(
    pending,
    /<span class="ic" aria-hidden="true">✓<\/span><span class="lb">同阶合兵<\/span><\/span><span class="take done">无库存<\/span>/,
  );
  assert.match(pending, /data-stop="1">中断<\/button>/);
  assert.equal(pending.includes('Esc'), false);
  assert.equal(pending.includes('data-exec'), false);

  const noExec = renderPlanHtml({ plan, exec: { canExec: false, pending: false } });
  assert.equal(noExec.includes('data-exec'), false);
  assert.equal(noExec.includes('data-stop'), false);
  assert.match(noExec, /当前无可启用补员渠道/);
  assert.match(noExec, /class="close">关闭<\/button>/);
  assert.equal(noExec.includes('<kbd'), false);
  assert.equal(noExec.includes('Esc'), false);
});

test('renderPlanHtml：执行中渲染进度条与阶段文案（.prog/.progtxt 供原位刷新），执行前不预留', () => {
  const plan = {
    kind: 'presetQueue',
    name: '战斗1',
    target: 100,
    counters: { combat: 60, gap: 40, need: 40, producing: 0 },
    items: [
      {
        armyId: 10,
        name: '坦克',
        gap: 40,
        plan: { routes: [{ route: 'trainItem', key: 'trainItem', label: '训练 · 道具加速' }] },
      },
    ],
  };
  const html = renderPlanHtml({
    plan,
    exec: {
      canExec: false,
      pending: true,
      progress: {
        need: 40,
        done: 20,
        round: 1,
        stage: '训练中',
        channels: [
          {
            armyId: 10,
            name: '坦克',
            key: 'trainItem',
            label: '训练 · 道具加速',
            state: 'run',
            take: 20,
          },
        ],
      },
    },
  });
  assert.match(html, /class="prog" role="progressbar"[^>]*aria-valuenow="50"/);
  assert.match(html, /<div class="progtxt">训练中 · 20\/40 · 50%<\/div>/);
  assert.equal(html.includes('prog idle'), false);
  assert.match(html, /data-stop="1">中断/);
  assert.match(html, /按渠道顺序逐个执行，可随时中断/);
  assert.match(
    html,
    /<span class="ic" aria-hidden="true">▶<\/span><span class="lb">训练 · 道具加速<\/span><\/span><span class="take">已补 \+20<\/span>/,
  );
  // 执行中不再回落到执行前的「编号通道清单」与缺口兵种
  assert.equal(html.includes('1　训练 · 道具加速'), false);
  assert.equal(html.includes('缺口兵种'), false);

  const idle = renderPlanHtml({ plan, exec: { canExec: true, pending: false } });
  assert.equal(idle.includes('role="progressbar"'), false);
  assert.equal(idle.includes('prog idle'), false);
  assert.match(
    idle,
    /<div class="ch"><span class="nm"><span class="ic">1<\/span><span class="lb">训练 · 道具加速<\/span><\/span><\/div>/,
  );
});

test('renderPlanHtml：各兵种启用渠道跨兵种汇总去重，不区分兵种', () => {
  const routes = [
    { route: 'healWounded', key: 'healWounded', label: '重伤治疗' },
    { route: 'merge', key: 'merge', label: '同阶合兵' },
    { route: 'freeRepair', key: 'freeRepair', label: '维修 · 免费额度' },
  ];
  const plan = {
    kind: 'presetQueue',
    name: '战斗5',
    target: 94,
    counters: { combat: 0, gap: 94, need: 94, producing: 0 },
    items: [
      { armyId: 1, name: '冰山级航空母舰', gap: 63, plan: { routes } },
      { armyId: 2, name: '裂隙反坦克车', gap: 31, plan: { routes } },
    ],
  };
  const html = renderPlanHtml({ plan, exec: { canExec: true, pending: false } });
  assert.equal((html.match(/class="chs"/g) || []).length, 1);
  assert.equal((html.match(/class="ch"/g) || []).length, 3);
  assert.match(
    html,
    /<div class="ch"><span class="nm"><span class="ic">1<\/span><span class="lb">重伤治疗<\/span><\/span><\/div>/,
  );
  assert.match(
    html,
    /<div class="ch"><span class="nm"><span class="ic">3<\/span><span class="lb">维修 · 免费额度<\/span><\/span><\/div>/,
  );
  // 兵种名只出现在缺口兵种行，不随渠道清单按兵种重复分节
  assert.equal((html.match(/冰山级航空母舰/g) || []).length, 1);
  assert.equal((html.match(/裂隙反坦克车/g) || []).length, 1);
  assert.equal(html.includes('pitem'), false);
  assert.equal(html.includes('各兵种一致'), false);
  assert.equal(html.includes('class="rts"'), false);
  assert.equal((html.match(/重伤治疗/g) || []).length, 1);

  // 各兵种启用渠道不同：按首次出现顺序合并去重，仍是一份全局清单
  const diff = renderPlanHtml({
    plan: {
      kind: 'presetQueue',
      name: '战斗5',
      target: 10,
      counters: { combat: 0, gap: 10, need: 10, producing: 0 },
      items: [
        {
          armyId: 1,
          name: '甲',
          gap: 6,
          plan: { routes: [{ route: 'trainItem', key: 'trainItem', label: '训练 · 道具加速' }] },
        },
        {
          armyId: 2,
          name: '乙',
          gap: 4,
          plan: {
            routes: [
              { route: 'merge', key: 'merge', label: '同阶合兵' },
              { route: 'trainItem', key: 'trainItem', label: '训练 · 道具加速' },
            ],
          },
        },
      ],
    },
    exec: { canExec: true, pending: false },
  });
  assert.equal((diff.match(/class="ch"/g) || []).length, 2);
  assert.match(
    diff,
    /<div class="ch"><span class="nm"><span class="ic">1<\/span><span class="lb">训练 · 道具加速<\/span><\/span><\/div>/,
  );
  assert.match(
    diff,
    /<div class="ch"><span class="nm"><span class="ic">2<\/span><span class="lb">同阶合兵<\/span><\/span><\/div>/,
  );
  assert.equal((diff.match(/甲/g) || []).length, 1);
  assert.equal((diff.match(/乙/g) || []).length, 1);
});

test('renderReportHtml：预设计划默认跨兵种聚合渠道，「查看消耗」只按材料汇总', () => {
  const plan = {
    kind: 'presetQueue',
    name: '战斗1',
    target: 100,
    counters: { combat: 60, producing: 0, gap: 40, need: 40 },
  };
  const report = {
    lines: [
      {
        key: 'repair#10',
        label: '坦克 · 维修修复',
        repaired: 10,
        cost: {
          res: {},
          items: { 510002: 1 },
          itemNames: { 510002: '修理加速8小时' },
        },
      },
    ],
    totals: {
      healed: 0,
      repaired: 10,
      trained: 0,
      placed: 0,
      merged: 0,
      mergePlanned: 0,
      chainSteps: 0,
    },
    cost: {
      res: {},
      items: { 510002: 1 },
      itemNames: { 510002: '修理加速8小时' },
    },
    channels: [
      {
        armyId: 10,
        name: '坦克',
        key: 'freeRepair',
        label: '维修 · 免费额度',
        state: 'done',
        take: 10,
        reason: '',
      },
      {
        armyId: 10,
        name: '坦克',
        key: 'trainItem',
        label: '训练 · 道具加速',
        state: 'skip',
        take: 0,
        reason: '营地队列已满',
      },
      {
        armyId: 11,
        name: '步兵',
        key: 'freeRepair',
        label: '维修 · 免费额度',
        state: 'done',
        take: 5,
        reason: '',
      },
    ],
    stop: 'done',
    aborted: false,
    settled: 'landed',
    landed: 15,
  };
  const closed = renderReportHtml({ plan, exec: { report } });
  assert.match(closed, /补员报告 · 战斗1/);
  assert.match(closed, /data-report="1" aria-expanded="false">查看消耗<\/button>/);
  assert.match(closed, /class="chs"/);
  assert.equal((closed.match(/class="ch"/g) || []).length, 2);
  assert.match(
    closed,
    /<span class="ic" aria-hidden="true">✓<\/span><span class="lb">维修 · 免费额度<\/span><\/span><span class="take">\+15<\/span>/,
  );
  assert.match(
    closed,
    /<span class="ic" aria-hidden="true">✓<\/span><span class="lb">训练 · 道具加速<\/span><\/span><span class="take done">营地队列已满<\/span>/,
  );
  assert.equal(closed.includes('class="costview"'), false);
  assert.equal(closed.includes('总消耗'), false);
  assert.equal(closed.includes('修理加速8小时'), false);
  assert.equal(closed.includes('坦克'), false);
  assert.equal(closed.includes('步兵'), false);
  assert.equal(closed.includes('data-exec'), false);

  const opened = renderReportHtml({ plan, exec: { report, showReport: true } });
  assert.match(opened, /data-report="1" aria-expanded="true">收起消耗<\/button>/);
  assert.match(opened, /class="costview"/);
  assert.match(
    opened,
    /<span class="lb">修理加速8小时<\/span><\/span><span class="take">×1<\/span>/,
  );
  assert.equal((opened.match(/class="ch costm"/g) || []).length, 1);
  assert.match(opened, /按开修前后余额实测；钻石为约值/);
  // 查看消耗只留材料数量，不展示渠道去留/贡献
  assert.equal(opened.includes('data-ch='), false);
  assert.equal(opened.includes('维修 · 免费额度'), false);
  assert.equal(opened.includes('训练 · 道具加速'), false);
  assert.equal(opened.includes('坦克'), false);
  assert.equal(opened.includes('步兵'), false);
});

test('renderReportHtml：跨兵种同渠道合并贡献与原因（跳过原因优先于未轮到）', () => {
  const plan = {
    kind: 'presetQueue',
    name: '战斗5',
    target: 94,
    counters: { combat: 0, producing: 0, gap: 94, need: 94 },
  };
  const report = {
    channels: [
      {
        armyId: 1,
        name: '甲',
        key: 'healWounded',
        label: '重伤治疗',
        state: 'skip',
        take: 0,
        reason: '目标规格重伤不足',
      },
      {
        armyId: 1,
        name: '甲',
        key: 'trainItem',
        label: '训练 · 道具加速',
        state: 'done',
        take: 60,
        actions: { trained: 60 },
      },
      {
        armyId: 2,
        name: '乙',
        key: 'healWounded',
        label: '重伤治疗',
        state: 'unreached',
        take: 0,
        reason: '缺口已覆盖',
      },
      {
        armyId: 2,
        name: '乙',
        key: 'trainItem',
        label: '训练 · 道具加速',
        state: 'done',
        take: 37,
        actions: { trained: 37 },
      },
      {
        armyId: 2,
        name: '乙',
        key: 'armyBox',
        label: '背包/兵卡',
        state: 'unreached',
        take: 0,
        reason: '缺口已覆盖',
      },
    ],
    totals: {
      healed: 0,
      repaired: 0,
      trained: 97,
      placed: 0,
      merged: 0,
      mergePlanned: 0,
      chainSteps: 0,
    },
    cost: null,
    stop: '缺口已覆盖',
    aborted: false,
    settled: 'landed',
    landed: 97,
  };
  const base = renderReportHtml({ plan, exec: { report } });
  assert.equal((base.match(/data-ch=/g) || []).length, 3);
  assert.match(
    base,
    /<span class="lb">重伤治疗<\/span><\/span><span class="take done">目标规格重伤不足<\/span>/,
  );
  assert.equal(base.includes('目标规格重伤不足；缺口已覆盖'), false);
  assert.match(
    base,
    /<span class="lb">训练 · 道具加速<\/span><\/span><span class="take">\+97<\/span><span class="subx">训练 97<\/span>/,
  );
  assert.match(
    base,
    /<span class="lb">背包\/兵卡<\/span><\/span><span class="take done">缺口已覆盖<\/span>/,
  );
  assert.equal((base.match(/重伤治疗/g) || []).length, 1);
  assert.equal((base.match(/训练 · 道具加速/g) || []).length, 1);
  assert.equal((base.match(/缺口已覆盖/g) || []).length, 1);
  assert.equal(base.includes('class="costview"'), false);
  assert.equal(base.includes('总消耗'), false);
  assert.equal(base.includes('甲'), false);
  assert.equal(base.includes('乙'), false);

  const opened = renderReportHtml({ plan, exec: { report, showReport: true } });
  assert.match(opened, /class="costview"/);
  assert.match(opened, /class="auto">无消耗<\/div>/);
  assert.match(opened, /按开修前后余额实测；钻石为约值/);
  // 消耗页不混入渠道汇总
  assert.equal(opened.includes('data-ch='), false);
  assert.equal(opened.includes('重伤治疗'), false);
  assert.equal(opened.includes('训练 · 道具加速'), false);
  assert.equal(opened.includes('背包/兵卡'), false);
  assert.equal(opened.includes('甲'), false);
  assert.equal(opened.includes('乙'), false);
});

test('renderPlanHtml：英雄不齐横幅带迷你头像（有缺口随计划、无缺口改为待英雄归队）', () => {
  const plan = {
    kind: 'presetQueue',
    name: '战斗1',
    target: 100,
    heroMissing: 2,
    heroes: [{ path: 'h1' }, { path: 'h2', miss: true }, { path: 'h3', miss: true }],
    counters: { combat: 100, gap: 0, need: 0, producing: 0 },
    items: [],
  };
  const html = renderPlanHtml({ plan, exec: { canExec: false, pending: false } });
  assert.match(html, /兵员已齐 · 待英雄归队/);
  assert.match(html, /英雄不齐 · 2 名不在可派名单（出征前需全部归队）/);
  assert.match(html, /class="herowarn"><div class="heroes mini">/);
  assert.match(html, /<img data-ipath="h1" hidden/);
  assert.match(
    html,
    /class="hero miss"><img data-ipath="h2" hidden[^>]*><span class="hb">!<\/span>/,
  );
  assert.match(html, /statebox warn/);

  const gapped = renderPlanHtml({
    plan: Object.assign({}, plan, {
      counters: { combat: 60, gap: 40, need: 40, producing: 0 },
      items: [{ name: '坦克', level: 10, gap: 40, need: 100, plan: { routes: [] } }],
    }),
    exec: { canExec: true, pending: false },
  });
  assert.match(gapped, /英雄不齐 · 2 名不在可派名单/);
  assert.match(gapped, /缺口兵种/);

  const none = renderPlanHtml({
    plan: Object.assign({}, plan, { heroMissing: 0, heroes: [] }),
    exec: { canExec: false, pending: false },
  });
  assert.equal(none.includes('herowarn'), false);
  assert.match(none, /已满足战斗预设需求/);
});

test('renderInfoHtml：空闲信息卡（英雄 + 军阵九宫格 + 行军状态基地）', () => {
  const html = renderInfoHtml({
    kind: 'presetQueue',
    name: '战斗3',
    ready: true,
    marching: false,
    target: 100,
    covered: 100,
    gap: 0,
    heroMissing: 0,
    heroes: [{ path: 'h1' }, { path: 'h2' }, { path: 'h3' }],
    cells: [
      { name: '金弓轰炸机', level: 10, type: 301, iconPath: 'a10', num: 30 },
      { name: '金弓轰炸机', level: 10, type: 301, iconPath: 'a10', num: 30 },
      { name: '金弓轰炸机', level: 9, type: 301, iconPath: 'a9', num: 20 },
      { name: '重型坦克', level: 9, type: 101, iconPath: 't9', num: 20 },
    ],
  });
  assert.match(html, /战斗预设 · 战斗3<\/span><span class="pill ok">可派<\/span>/);
  assert.match(html, /兵员已齐 · 英雄齐全，可随时出征/);
  assert.match(html, /<div class="k">可派<\/div><div class="v ok">100<\/div>/);
  assert.match(html, /<div class="stat"><div class="v">基地<\/div><\/div>/);
  assert.equal(html.includes('行军状态'), false);
  assert.equal(html.includes('编队英雄'), false);
  assert.match(html, /class="heroes mini"/);
  assert.match(html, /<span class="rnum">共 100<\/span>/);
  assert.match(html, /军阵 · 出征单位<\/span><span class="sp"><\/span>/);
  assert.equal((html.match(/class="fcell/g) || []).length, 9);
  assert.equal((html.match(/class="fcell empty"/g) || []).length, 5);
  assert.match(html, /<span class="uico air"><img data-ipath="a10" hidden/);
  assert.match(html, /<span class="uico tank"><img data-ipath="t9" hidden/);
  assert.match(html, /<span class="cnum">×30<\/span>/);
  assert.equal(html.includes('clv'), false);
  assert.match(html, /title="金弓轰炸机 Lv\.10 ×30"/);
  assert.match(html, /aria-label="出征单位九宫格"/);
  assert.equal(html.includes('data-preset-locate'), false);
  assert.match(html, /class="close">关闭<\/button>/);
});

test('renderInfoHtml：行军中信息卡（统计 + 目的地 + 有效数 + 定位队列）', () => {
  const html = renderInfoHtml({
    kind: 'presetQueue',
    name: '战斗3',
    ready: true,
    marching: true,
    march: { st: 1, tx: 512, ty: 388 },
    target: 100,
    covered: 92,
    gap: 8,
    heroMissing: 0,
    heroes: [{ path: 'h1' }, { path: 'h2' }, { path: 'h3' }],
    cells: [{ name: '金弓轰炸机', level: 10, type: 301, iconPath: 'a10', num: 28 }],
  });
  assert.match(html, /战斗预设 · 战斗3<\/span><span class="pill info">行军中<\/span>/);
  assert.match(html, /行军 92 \/ 出征 100 · 战损缺 8/);
  assert.match(html, /<div class="k">行军<\/div><div class="v info">92<\/div>/);
  assert.match(html, /<div class="k">缺口<\/div><div class="v warn">8<\/div>/);
  assert.match(html, /<div class="stat"><div class="v info">前往<\/div><\/div>/);
  assert.equal(html.includes('行军状态'), false);
  assert.match(
    html,
    /class="blocktitle shead"><span>军阵 · 出征单位<\/span><span class="sp"><\/span>/,
  );
  assert.match(html, /class="heroes mini"/);
  assert.match(html, /<span class="rnum">有效 92<\/span>/);
  assert.equal(html.includes('clv'), false);
  assert.match(html, /data-preset-locate="1">定位队列<\/button>/);
  assert.equal(html.includes('编队英雄'), false);
});

test('renderInfoHtml：军阵以图标展示（名只进 title/aria），未配置退回文字小标题', () => {
  const base = {
    kind: 'presetQueue',
    name: '战斗1',
    ready: true,
    marching: true,
    target: 294,
    covered: 190,
    gap: 104,
    heroMissing: 0,
    heroes: [],
    cells: [],
    marches: [{ id: 'm1', st: 1, tx: 512, ty: 348 }],
  };
  const html = renderInfoHtml(
    Object.assign({}, base, {
      formation: { id: 1, name: '军阵：狂鲨', iconPath: 'image/fightFormationAdv/item/icon_1' },
    }),
  );
  assert.match(
    html,
    /<span class="fmicon" role="img" aria-label="军阵：狂鲨" title="军阵：狂鲨"><img data-ipath="image\/fightFormationAdv\/item\/icon_1" hidden alt=""><span class="uph">阵<\/span><\/span><span>出征单位<\/span>/,
  );
  assert.equal(html.includes('军阵 · 出征单位'), false);

  const fallback = renderInfoHtml(
    Object.assign({}, base, { formation: { id: 0, name: '', iconPath: '' } }),
  );
  assert.match(fallback, /<span>军阵 · 出征单位<\/span>/);
  assert.equal(fallback.includes('fmicon'), false);
});

// 回归：坞槽投影只有 marches[]（无单条 march），行军卡曾把状态错显成「基地」（用户实机反馈）
test('renderInfoHtml：行军状态回退读 marches[0]，无坐标时标注行军中', () => {
  const base = {
    kind: 'presetQueue',
    name: '战斗1',
    ready: true,
    marching: true,
    target: 294,
    covered: 190,
    gap: 104,
    heroMissing: 0,
    heroes: [],
    cells: [],
  };
  const byList = renderInfoHtml(
    Object.assign({}, base, { marches: [{ id: 'm1', st: 3, tx: 512, ty: 348 }] }),
  );
  assert.match(byList, /<div class="stat"><div class="v info">返回<\/div><\/div>/);
  const noCoord = renderInfoHtml(Object.assign({}, base, { marches: [] }));
  assert.match(noCoord, /<div class="stat"><div class="v info">行军中<\/div><\/div>/);
});
