// 补员计划气泡渲染（纯字符串）：执行中进度条 + 「中断」按钮、非执行态不出进度
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  progView,
  renderPlanHtml,
  renderReportHtml,
} from '../../extension/src/feats/battle/war-dock/troop/view.js';

const planOf = (over) =>
  Object.assign(
    {
      ref: 20100,
      name: '20100',
      target: 100,
      counters: { combat: 60, producing: 10, gap: 30, need: 30 },
      channels: [],
      routes: [
        { route: 'freeRepair', key: 'freeRepair', group: 'freeRepair', label: '免费修复' },
        { route: 'hospitalItem', key: 'repairItem', group: 'repairItem', label: '维修 · 道具加速' },
        { route: 'trainItem', key: 'trainItem', group: 'trainItem', label: '训练 · 道具加速' },
      ],
      summary: { covered: 30, stillGap: 0, cost: null, timeSec: 60 },
      notes: [],
    },
    over || {},
  );

test('progView：按排产缺口算百分比（done 封顶 need），无缺口只显示阶段', () => {
  assert.deepEqual(progView({ need: 30, done: 15, round: 2, stage: '合兵中' }), {
    pct: 50,
    line: '合兵中 · 第 2 轮 · 15/30 · 50%',
  });
  assert.deepEqual(progView({ need: 30, done: 40, round: 1, stage: '训练中' }), {
    pct: 100,
    line: '训练中 · 30/30 · 100%',
  });
  assert.deepEqual(progView({ need: 0, done: 0, round: 0, stage: '准备执行' }), {
    pct: 0,
    line: '准备执行',
  });
  assert.deepEqual(progView(null), { pct: 0, line: '执行中' });
});

test('progView：pending 时百分比封顶 99（排产已满但仍在加速/等落地）', () => {
  assert.deepEqual(progView({ need: 110, done: 110, round: 1, stage: '训练中' }, true), {
    pct: 99,
    line: '训练中 · 110/110 · 99%',
  });
  // 收尾（pending 解除）才允许 100
  assert.equal(progView({ need: 110, done: 110, round: 1, stage: '训练中' }).pct, 100);
});

test('renderPlanHtml：执行中渲染进度条与中断按钮，不再出现执行按钮', () => {
  const html = renderPlanHtml({
    plan: planOf(),
    exec: {
      canExec: false,
      pending: true,
      progress: { need: 30, done: 9, round: 2, stage: '训练中' },
    },
  });
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="30"/);
  assert.match(html, /width:30%/);
  assert.match(html, /训练中 · 第 2 轮 · 9\/30 · 30%/);
  assert.match(html, /data-stop="1">中断<\/button>/);
  assert.equal(html.includes('data-exec'), false);
  assert.equal(html.includes('Esc'), false);
  assert.equal(html.includes('仅试算'), false);
});

test('renderPlanHtml：非执行态不预留进度槽/无中断；可执行时才给执行按钮', () => {
  const trial = renderPlanHtml({ plan: planOf(), exec: { canExec: false, pending: false } });
  assert.equal(trial.includes('role="progressbar"'), false);
  assert.equal(trial.includes('prog idle'), false);
  assert.equal(trial.includes('data-stop'), false);
  assert.equal(trial.includes('data-exec'), false);
  assert.match(trial, /当前无可启用补员渠道/);
  assert.match(trial, /class="close">关闭<\/button>/);
  assert.equal(trial.includes('<kbd'), false);
  assert.equal(trial.includes('Esc'), false);

  const ready = renderPlanHtml({ plan: planOf(), exec: { canExec: true, pending: false } });
  assert.equal(ready.includes('prog idle'), false);
  assert.match(ready, /data-exec="1">执行补员<\/button>/);
  assert.equal(ready.includes('data-stop'), false);
  assert.equal(ready.includes('Esc'), false);
  assert.equal(ready.includes('关闭<kbd class="kbd">'), false);
  assert.match(ready, /按渠道顺序逐个执行 · 执行时自动接力/);
  // 头部统计块：可战/目标/缺口
  assert.match(ready, /<div class="k">可战<\/div><div class="v warn">60<\/div>/);
  assert.match(ready, /<div class="k">目标<\/div><div class="v">100<\/div>/);
  assert.match(ready, /<div class="k">缺口<\/div><div class="v bad">30<\/div>/);
  // 不再做渠道消耗预估：金额/时长只按执行回执报告，计划气泡里不出现
  assert.equal(ready.includes('金币'), false);
});

test('renderPlanHtml：无可执行渠道时只留标题+计数+状态，不渲染通道/说明/未采用', () => {
  const html = renderPlanHtml({
    plan: planOf({
      routes: [],
      counters: { combat: 60, producing: 10, gap: 30, need: 30 },
      notes: ['场景说明'],
    }),
    exec: { canExec: false, pending: false },
  });
  assert.match(html, /当前无可启用补员渠道/);
  assert.equal(html.includes('prog idle'), false);
  assert.equal(html.includes('预计补齐'), false);
  assert.equal(html.includes('未采用'), false);
  assert.equal(html.includes('说明'), false);
  assert.equal(html.includes('class="chs"'), false);
  assert.equal(html.includes('按执行回执'), false);
});

test('renderPlanHtml：缺口为 0 时显示已满足目标，同样不堆细节', () => {
  const html = renderPlanHtml({
    plan: planOf({
      target: 100,
      counters: { combat: 100, producing: 0, gap: 0, need: 0 },
      channels: [],
      summary: { covered: 0, stillGap: 0, cost: null, timeSec: 0 },
    }),
    exec: { canExec: false, pending: false },
  });
  assert.match(html, /已满足保有量目标/);
  assert.equal(html.includes('预计补齐'), false);
});

test('renderPlanHtml：未设目标时不冒充“已满足”，引导先设目标且不出执行按钮', () => {
  const html = renderPlanHtml({
    plan: planOf({
      target: 0,
      counters: { combat: 80, producing: 0, gap: 0, need: 0 },
      channels: [],
      summary: { covered: 0, stillGap: 0, cost: null, timeSec: 0 },
    }),
    exec: { canExec: true, pending: false },
  });
  assert.match(html, /未设保有量目标/);
  assert.equal(html.includes('已满足保有量目标'), false);
  assert.equal(html.includes('data-exec="1"'), false);
  assert.match(html, /<div class="k">目标<\/div><div class="v info">未设<\/div>/);
});

test('renderPlanHtml：执行前只列启用通道（编号+名称），不预测量/不出动作与消耗细节', () => {
  const html = renderPlanHtml({
    plan: planOf({
      routes: [
        { route: 'freeRepair', key: 'freeRepair', label: '免费修复' },
        { route: 'hospitalItem', key: 'repairItem', label: '维修 · 道具加速' },
        { route: 'armyCard', key: 'armyBox', label: '背包/兵卡' },
        { route: 'merge', key: 'merge', label: '同阶合兵' },
        { route: 'thor', key: 'thor', label: '雷神特训' },
      ],
    }),
    exec: { canExec: true, pending: false },
  });
  assert.match(
    html,
    /<div class="ch"><span class="nm"><span class="ic">1<\/span><span class="lb">免费修复<\/span><\/span><\/div>/,
  );
  assert.match(
    html,
    /<div class="ch"><span class="nm"><span class="ic">5<\/span><span class="lb">雷神特训<\/span><\/span><\/div>/,
  );
  assert.equal((html.match(/class="chs"/g) || []).length, 1);
  assert.equal((html.match(/class="ch"/g) || []).length, 5);
  // 执行前不预测数量、不给动作细节，等执行回执出报告
  assert.equal(html.includes('class="take"'), false);
  assert.equal(html.includes('预计补齐'), false);
  assert.equal(html.includes('训练 20 兵'), false);
  assert.equal(html.includes('开修 2 台'), false);
  assert.equal(html.includes('金币'), false);
  assert.equal(html.includes('训练加速8小时'), false);
  assert.equal(html.includes('石油'), false);
  assert.equal(html.includes('执行完成后按实际回执出消耗报告'), false);
});

test('renderPlanHtml：执行中逐通道给状态与已补数量（✓完成/✓跳过/▶当前/○未轮到）', () => {
  const html = renderPlanHtml({
    plan: planOf(),
    exec: {
      canExec: false,
      pending: true,
      progress: {
        need: 30,
        done: 9,
        round: 2,
        stage: '训练中',
        channels: [
          { key: 'repairItem', label: '维修 · 道具加速', state: 'done', take: 5, reason: '' },
          { key: 'armyBox', label: '背包/兵卡', state: 'skip', take: 0, reason: '背包为空' },
          { key: 'trainItem', label: '训练 · 道具加速', state: 'run', take: 4, reason: '' },
          { key: 'merge', label: '同阶合兵', state: 'wait', take: 0, reason: '' },
        ],
      },
    },
  });
  assert.match(html, /role="progressbar"/);
  assert.match(html, /训练中 · 第 2 轮 · 9\/30 · 30%/);
  assert.match(
    html,
    /<span class="ic" aria-hidden="true">✓<\/span><span class="lb">维修 · 道具加速<\/span><\/span><span class="take">\+5<\/span><\/div><div class="ch"/,
  );
  assert.match(
    html,
    /<span class="ic" aria-hidden="true">✓<\/span><span class="lb">背包\/兵卡<\/span><\/span><span class="take done">背包为空<\/span>/,
  );
  assert.match(
    html,
    /<span class="ic" aria-hidden="true">▶<\/span><span class="lb">训练 · 道具加速<\/span><\/span><span class="take">已补 \+4<\/span>/,
  );
  assert.match(
    html,
    /class="ch next"[^>]*><span class="nm"><span class="ic" aria-hidden="true">○<\/span><span class="lb">同阶合兵<\/span>/,
  );
  assert.match(html, /data-stop="1">中断<\/button>/);
  // 执行中只按通道给状态，不回到执行前的「编号通道清单」
  assert.equal(html.includes('1　免费修复'), false);
});

test('renderReportHtml：中断态默认展示进度与渠道汇总，「查看消耗」切到材料汇总页', () => {
  const cost = {
    res: { coin: 126 },
    items: { 510002: 1 },
    itemNames: { 510002: '训练加速8小时' },
    gold: 0,
    goldEst: 30,
  };
  const report = {
    lines: [
      {
        key: 'repair',
        label: '维修修复',
        repaired: 2,
        cost: { ...cost, res: {} },
      },
      { key: 'trainItem', label: '训练', trained: 20, cost },
    ],
    totals: {
      healed: 0,
      repaired: 2,
      trained: 20,
      placed: 0,
      merged: 0,
      mergePlanned: 0,
      chainSteps: 0,
      short: true,
    },
    cost,
    stop: '用户中断',
    aborted: true,
  };
  const base = renderReportHtml({ plan: planOf(), exec: { report } });
  assert.match(base, /补员报告 · 20100/);
  assert.match(base, /pill warn">已中断/);
  assert.match(base, /中断原因：用户中断/);
  assert.match(base, /<div class="k">可战<\/div><div class="v warn">60<\/div>/);
  assert.match(base, /<div class="k">目标<\/div><div class="v">100<\/div>/);
  assert.match(base, /<div class="k">缺口<\/div><div class="v bad">30<\/div>/);
  assert.match(base, /class="prog done aborted" role="progressbar"[^>]*aria-valuenow="73"/);
  assert.match(base, /中断前已发 · 修复 2 台 · 训练 20/);
  assert.match(base, /资源不足\/被拒/);
  assert.match(base, /data-report="1" aria-expanded="false">查看消耗<\/button>/);
  // 渠道去留与动作明细常显
  assert.match(base, /class="chs"/);
  assert.match(
    base,
    /<span class="lb">维修修复<\/span><\/span><span class="take">\+2<\/span><span class="subx">修复 2 台<\/span>/,
  );
  assert.match(
    base,
    /<span class="lb">训练<\/span><\/span><span class="take">\+20<\/span><span class="subx">训练 20<\/span>/,
  );
  // 总消耗默认收起（正文仍是渠道去重，不出现材料消耗页）
  assert.equal(base.includes('class="costview"'), false);
  assert.equal(base.includes('总消耗'), false);
  assert.equal(base.includes('title="训练加速8小时 ×1"'), false);
  assert.equal(base.includes('≈30'), false);
  assert.equal(base.includes('按开修前后余额实测'), false);
  assert.equal(base.includes('<details'), false);
  // 图标只来自游戏 bundle（data-ipath 占位或纯文字），不再内联自绘 SVG
  assert.equal(base.includes('<svg'), false);
  assert.equal(base.includes('data-exec'), false);
  assert.equal(base.includes('data-stop'), false);

  const opened = renderReportHtml({ plan: planOf(), exec: { report, showReport: true } });
  assert.match(opened, /data-report="1" aria-expanded="true">收起消耗<\/button>/);
  assert.match(opened, /class="costview"/);
  assert.match(opened, /class="warnline">部分渠道资源不足\/被拒/);
  // 查看消耗只按材料列数量，不展示渠道去留/贡献
  assert.equal(opened.includes('data-ch='), false);
  assert.equal(opened.includes('维修修复'), false);
  assert.match(
    opened,
    /<div class="ch costm"><span class="nm"><span class="ic" aria-hidden="true">◆<\/span><span class="lb">金币<\/span><\/span><span class="take">126<\/span><\/div>/,
  );
  assert.match(
    opened,
    /<span class="lb">训练加速8小时<\/span><\/span><span class="take">×1<\/span>/,
  );
  assert.match(opened, /<span class="lb">钻石<\/span><\/span><span class="take">≈30<\/span>/);
  assert.match(opened, /按开修前后余额实测；钻石为约值/);
});

test('renderReportHtml：维修材料（石油/雷神元素）与加速道具按材料逐行展示，口径注释为余额实测', () => {
  const res = { 3: 4555060, 20: 7296 };
  const html = renderReportHtml({
    plan: planOf(),
    exec: {
      showReport: true,
      report: {
        lines: [
          {
            key: 'repair',
            label: '维修修复',
            repaired: 19,
            cost: {
              res,
              items: { 510002: 19 },
              itemNames: { 510002: '修理加速8小时' },
            },
          },
        ],
        totals: {
          healed: 0,
          repaired: 19,
          trained: 0,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
          short: false,
        },
        cost: { res, items: { 510002: 19 }, itemNames: { 510002: '修理加速8小时' } },
        stop: 'done',
        aborted: false,
        settled: 'landed',
        landed: 19,
      },
    },
  });
  assert.match(html, /class="costview"/);
  assert.match(html, /<span class="lb">油<\/span><\/span><span class="take">4.55M<\/span>/);
  assert.match(html, /<span class="lb">雷神元素<\/span><\/span><span class="take">7.29K<\/span>/);
  assert.match(
    html,
    /<span class="lb">修理加速8小时<\/span><\/span><span class="take">×19<\/span>/,
  );
  assert.equal((html.match(/class="ch costm"/g) || []).length, 3);
  assert.equal(html.includes('data-ch='), false);
  assert.equal(html.includes('维修修复'), false);
  assert.match(html, /按开修前后余额实测；钻石为约值/);
});

test('renderReportHtml：结算落地数回填覆盖（纯加速完成也计 +N，不再显示 0）', () => {
  const html = renderReportHtml({
    plan: planOf({
      target: 1,
      counters: { combat: 0, producing: 0, gap: 1, need: 1 },
    }),
    exec: {
      report: {
        lines: [
          {
            key: 'repair',
            label: '维修修复',
            repaired: 1,
            cost: { items: { 510000: 4 }, itemNames: { 510000: '修理加速5分钟' } },
          },
        ],
        totals: {
          healed: 0,
          repaired: 0,
          trained: 0,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
        },
        cost: null,
        stop: '修复已执行，无需接力',
        aborted: false,
        settled: 'landed',
        landed: 1,
      },
    },
  });
  assert.match(html, /覆盖 1 \/ 缺口 1/);
  assert.match(html, /width:100%/);
  assert.match(html, /停止原因：修复已执行，无需接力/);
  assert.match(html, /已核对到兵种计数变化/);
  // 渠道汇总默认展示（结算落地 1 台）；总消耗默认收起
  assert.match(html, /class="chs"/);
  assert.match(html, /修复 1 台/);
  assert.equal(html.includes('class="costview"'), false);
  assert.equal(html.includes('总消耗'), false);
  const opened = renderReportHtml({
    plan: planOf({ target: 1, counters: { combat: 0, producing: 0, gap: 1, need: 1 } }),
    exec: {
      showReport: true,
      report: {
        lines: [
          {
            key: 'repair',
            label: '维修修复',
            repaired: 1,
            cost: { items: { 510000: 4 }, itemNames: { 510000: '修理加速5分钟' } },
          },
        ],
        totals: {
          healed: 0,
          repaired: 0,
          trained: 0,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
        },
        cost: null,
        stop: '修复已执行，无需接力',
        aborted: false,
        settled: 'landed',
        landed: 1,
      },
    },
  });
  assert.match(opened, /class="costview"/);
  assert.match(opened, /class="auto">无消耗<\/div>/);
  assert.match(opened, /按开修前后余额实测；钻石为约值/);
  assert.equal(opened.includes('data-ch='), false);
  assert.equal(opened.includes('修复 1 台'), false);
});

test('renderReportHtml：缺口为 0 且实际落地 >0 时进度按完成展示 100%', () => {
  const html = renderReportHtml({
    plan: planOf({
      target: 100,
      counters: { combat: 100, producing: 0, gap: 0, need: 0 },
    }),
    exec: {
      report: {
        lines: [{ key: 'merge', label: '合兵', merged: 1, cost: null }],
        totals: {
          healed: 0,
          repaired: 0,
          trained: 0,
          placed: 0,
          merged: 1,
          mergePlanned: 0,
          chainSteps: 0,
        },
        cost: null,
        stop: 'done',
        aborted: false,
        settled: 'landed',
        landed: 1,
      },
    },
  });
  assert.match(html, /class="prog done" role="progressbar"[^>]*aria-valuenow="100"/);
  assert.match(html, /width:100%/);
  assert.match(html, /本次实际落地 \+1 兵/);
});

test('renderReportHtml：对账期重开（已提交未结算）展示已执行回执与等待对账，不再出现执行中/中断', () => {
  const html = renderReportHtml({
    plan: planOf(),
    exec: {
      canExec: false,
      pending: false,
      report: {
        lines: [{ key: 'repair', label: '维修修复', repaired: 1, cost: null }],
        totals: {
          healed: 0,
          repaired: 0,
          trained: 0,
          placed: 0,
          merged: 0,
          mergePlanned: 0,
          chainSteps: 0,
        },
        cost: null,
        stop: '修复已执行，无需接力',
        aborted: false,
      },
    },
  });
  assert.match(html, /pill ok">已执行/);
  assert.match(html, /等待落地对账/);
  assert.match(html, /class="prog done" role="progressbar"/);
  assert.equal(html.includes('data-stop'), false);
  assert.equal(html.includes('data-exec'), false);
  assert.equal(html.includes('执行中'), false);
});

test('renderReportHtml：完成态默认展示覆盖结论与渠道汇总，「查看消耗」切到材料汇总页', () => {
  const report = {
    lines: [{ key: 'merge', label: '合兵', merged: 4, chainSteps: 2, cost: null }],
    totals: {
      healed: 0,
      repaired: 0,
      trained: 0,
      placed: 0,
      merged: 4,
      mergePlanned: 6,
      chainSteps: 2,
    },
    cost: null,
    stop: '缺口已覆盖',
    aborted: false,
    settled: 'landed',
  };
  const html = renderReportHtml({ plan: planOf(), exec: { report } });
  assert.match(html, /pill ok">已执行/);
  assert.match(html, /按渠道顺序执行完成 · 已核对到兵种计数变化/);
  assert.match(html, /已补 \+4 兵 · 覆盖 4 \/ 缺口 30 · 13%/);
  assert.match(html, /class="prog done" role="progressbar"[^>]*aria-valuenow="13"/);
  assert.match(html, /width:13%/);
  assert.match(html, /data-report="1" aria-expanded="false">查看消耗<\/button>/);
  assert.match(html, /class="chs"/);
  assert.match(
    html,
    /<span class="lb">合兵<\/span><\/span><span class="take">\+4<\/span><span class="subx">合兵 4 对（材料步 2）<\/span>/,
  );
  assert.equal(html.includes('class="costview"'), false);
  assert.equal(html.includes('总消耗'), false);
  assert.equal(html.includes('无消耗'), false);

  const opened = renderReportHtml({ plan: planOf(), exec: { report, showReport: true } });
  assert.match(opened, /data-report="1" aria-expanded="true">收起消耗<\/button>/);
  assert.match(opened, /class="costview"/);
  assert.match(opened, /class="auto">无消耗<\/div>/);
  assert.match(opened, /按开修前后余额实测；钻石为约值/);
  // 消耗页不再混入渠道明细
  assert.equal(opened.includes('data-ch='), false);
  assert.equal(opened.includes('合兵 4 对（材料步 2）'), false);
  assert.equal(opened.includes('<details'), false);
});
