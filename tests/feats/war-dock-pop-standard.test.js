// 战备坞统一弹层骨架：所有槽气泡共用「固定头部 .hd + 唯一滚动正文 .bd + 固定底栏 .acts」，
// 底栏统一左辅助链接、右主按钮、最右关闭，状态切换只换 .bd 内容。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderConfirmHtml } from '../../extension/src/feats/battle/war-dock/mecha/view.js';
import { renderGearHtml } from '../../extension/src/feats/battle/war-dock/gear/view.js';
import { renderMarchChoiceHtml } from '../../extension/src/feats/battle/war-dock/preset/view.js';
import {
  renderPlanHtml,
  renderReportHtml,
} from '../../extension/src/feats/battle/war-dock/troop/view.js';

function assertShell(html, closeText) {
  assert.ok(html.startsWith('<div class="hd">'), '首个块应为固定头部 .hd');
  assert.equal((html.match(/<div class="bd">/g) || []).length, 1, '应只有一个可滚动正文 .bd');
  const bd = html.lastIndexOf('<div class="bd">');
  const acts = html.lastIndexOf('<div class="acts">');
  assert.ok(bd > 0 && acts > bd, '.bd 应在 .acts 之前');
  assert.match(html.slice(acts), new RegExp('class="close">' + closeText + '</button></div>$'));
}

const plan = {
  ref: 20100,
  name: '20100',
  target: 100,
  counters: { combat: 60, producing: 10, gap: 30, need: 30 },
  routes: [{ route: 'freeRepair', key: 'freeRepair', group: 'freeRepair', label: '免费修复' }],
  notes: [],
};

test('统一弹层：维修确认自动/手动均为固定骨架，切换只换 .bd', () => {
  const base = {
    mecha: { name: '机甲', cureCd: 1200 },
    selected: { key: 'free', label: '免费维修', sub: '冷却完成' },
    options: [
      { key: 'free', label: '免费维修', sub: '冷却完成', disabled: false },
      { key: 'item', label: '道具加速', sub: '持有 ×1', disabled: false },
    ],
  };
  const auto = renderConfirmHtml(Object.assign({ manual: false }, base), 1000);
  const manual = renderConfirmHtml(Object.assign({ manual: true }, base), 1000);
  assertShell(auto, '取消');
  assertShell(manual, '取消');
  assert.ok(auto.includes('<div class="bd"><div class="auto">'));
  assert.ok(manual.includes('<div class="bd"><div class="opts"'));
  // 底栏顺序：左辅助链接 → 主按钮 → 最右关闭
  const acts = auto.slice(auto.lastIndexOf('<div class="acts">'));
  assert.ok(acts.indexOf('class="link"') < acts.indexOf('class="ok"'));
  assert.ok(acts.indexOf('class="ok"') < acts.indexOf('class="close"'));
});

test('统一弹层：道具气泡可用/不可用/在途均为固定骨架，主按钮在关闭左侧', () => {
  const usable = renderGearHtml(
    { kind: 'potion', name: '加速', usable: true, stock: 1, actionLabel: '使用' },
    1000,
    false,
  );
  assertShell(usable, '关闭');
  const acts = usable.slice(usable.lastIndexOf('<div class="acts">'));
  assert.ok(acts.indexOf('data-gear-use') < acts.indexOf('class="close"'));

  const off = renderGearHtml(
    { kind: 'potion', name: '加速', usable: false, stock: 0 },
    1000,
    false,
  );
  assertShell(off, '关闭');
  assert.equal(off.includes('data-gear-use'), false);

  const pending = renderGearHtml(
    { kind: 'potion', name: '加速', usable: true, stock: 1, actionLabel: '使用' },
    1000,
    true,
  );
  assertShell(pending, '关闭');
  assert.match(pending, /class="ok" data-gear-use="1" disabled>发送中…<\/button>/);
});

test('统一弹层：多队列选择列表收入 .bd，底栏只留关闭', () => {
  const html = renderMarchChoiceHtml({
    name: '战斗2',
    marches: [
      { id: 'm1', st: 1, tx: 10, ty: 20 },
      { id: 'm2', st: 3, tx: 30, ty: 40 },
    ],
  });
  assertShell(html, '关闭');
  assert.match(html, /<div class="bd"><div class="mlist">/);
});

test('统一弹层：补员计划/报告沿用标准骨架，报告底栏左侧查看消耗、最右关闭', () => {
  const idle = renderPlanHtml({ plan, exec: { canExec: true, pending: false } });
  assertShell(idle, '关闭');
  assert.ok(idle.includes('<div class="bd">'));
  const report = renderReportHtml({
    plan,
    exec: {
      report: {
        lines: [],
        stop: false,
        aborted: false,
        settled: 'landed',
        cost: null,
      },
    },
  });
  assertShell(report, '关闭');
  const acts = report.slice(report.lastIndexOf('<div class="acts">'));
  assert.ok(acts.indexOf('data-report') < acts.indexOf('class="close"'));
});
