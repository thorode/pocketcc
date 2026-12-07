// 悬赏下田（bounty-farm）纯函数单测：任务筛选 / 缺口选族 / 状态文案。
// 说明：feat 模块的 import 链会触到浏览器全局（reactor 等），故测试内先最小桩化 window/document/chrome，
// 再用动态 import 取纯函数——不 stub 任何游戏符号（dailyQuests 投影在测试里以参数直喂）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

// core 链里的 session/player/scene-watcher 等模块在 import 期就挂常驻 setInterval（浏览器里常驻、
// Node 里会把测试进程拖到永不退出）——只对测试 harness 的定时器 unref，不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const mod = await import('../../extension/src/feats/player/auto-farm/bounty-farm.js');
const { familyOfCondition, questNeeds, nextFamily, formatStatus, isNeedDone } = mod;
const { liveGathered, estimateProgress, estimateBase } = mod;
const { holdWakeMs, msToNextDay } = mod;

test('familyOfCondition：5/3→石油(1)、7→粮食(5)、未知→0', () => {
  assert.equal(familyOfCondition(5), 1);
  assert.equal(familyOfCondition(3), 1);
  assert.equal(familyOfCondition(7), 5);
  assert.equal(familyOfCondition(0), 0);
  assert.equal(familyOfCondition(99), 0);
});

test('questNeeds：只收 condition 203 & state 0 & 目标>0 & 可映射资源；progress 封顶；done 判真', () => {
  const quests = [
    { id: '4007', progress: 3100, state: 0, condition: 203, conditionId: 5, conditionNum: 10000 },
    { id: '4006', progress: 12000, state: 0, condition: 203, conditionId: 7, conditionNum: 10000 }, // 超发封顶
    { id: '4008', progress: 0, state: 0, condition: 203, conditionId: 7, conditionNum: 10000 }, // 未完成
    { id: '5001', progress: 1, state: 0, condition: 101, conditionId: 5, conditionNum: 10000 }, // 非采集
    { id: '5002', progress: 1, state: 2, condition: 203, conditionId: 5, conditionNum: 10000 }, // 已领
    { id: '5003', progress: 0, state: 0, condition: 203, conditionId: 5, conditionNum: 0 }, // 目标 0
    { id: '5004', progress: 0, state: 0, condition: 203, conditionId: 99, conditionNum: 10 }, // 未知资源
  ];
  const needs = questNeeds(quests);
  assert.equal(needs.length, 3);
  assert.deepEqual(needs[0], {
    id: '4007',
    family: 1,
    target: 10000,
    progress: 3100,
    remaining: 6900,
    done: false,
  });
  assert.equal(needs[1].progress, 10000); // 超发封顶到目标
  assert.equal(needs[1].remaining, 0);
  assert.equal(needs[1].done, true);
  assert.equal(needs[2].done, false);
  assert.equal(isNeedDone(needs[1]), true);
  assert.equal(isNeedDone(needs[2]), false);
  assert.equal(isNeedDone(null), false);
  assert.deepEqual(questNeeds(null), []);
});

test('nextFamily：取缺口最大者；同缺口取先出现；全完成/空回 0', () => {
  const mk = (family, progress, target) => ({
    id: '',
    family,
    target,
    progress,
    remaining: target - progress,
    done: progress >= target,
  });
  assert.equal(nextFamily([mk(1, 3000, 10000), mk(5, 0, 10000)]), 5); // 粮食缺口更大
  assert.equal(nextFamily([mk(1, 0, 10000), mk(5, 0, 10000)]), 1); // 同缺口取先出现
  assert.equal(nextFamily([mk(1, 10000, 10000), mk(5, 10000, 10000)]), 0); // 全完成
  assert.equal(nextFamily([]), 0);
});

test('formatStatus：固定「粮 油」一行、进度/目标 K 口径、估算叠加、含已完成/已领取行、无任务文案', () => {
  const quests = [
    { id: '4006', progress: 3100, state: 0, condition: 203, conditionId: 5, conditionNum: 10000 }, // 油 3.1K
    { id: '4007', progress: 10000, state: 1, condition: 203, conditionId: 7, conditionNum: 10000 }, // 粮已完成（state 1 仍要显示）
    { id: '4005', progress: 1, state: 0, condition: 101, conditionId: 5, conditionNum: 1 }, // 非采集：忽略
  ];
  assert.equal(formatStatus(quests, '采集中'), '粮: 10K/10K 油: 3.1K/10K · 采集中');
  assert.equal(formatStatus(quests, ''), '粮: 10K/10K 油: 3.1K/10K');
  // 在途估算叠加：只影响对应任务 id，仍封顶 target
  assert.equal(formatStatus(quests, '', { 4006: 3310 }), '粮: 10K/10K 油: 3.3K/10K');
  assert.equal(formatStatus(quests, '', { 4006: 20000 }), '粮: 10K/10K 油: 10K/10K');
  assert.equal(formatStatus(quests, '', {}), '粮: 10K/10K 油: 3.1K/10K');
  // 只有一族有悬赏：另一族自然省略；已领取（state 2）同样显示
  assert.equal(
    formatStatus(
      [{ progress: 500, state: 2, condition: 203, conditionId: 7, conditionNum: 10000 }],
      '',
    ),
    '粮: 0.5K/10K',
  );
  assert.equal(
    formatStatus(
      [{ progress: 12345, state: 0, condition: 203, conditionId: 5, conditionNum: 10000 }],
      '',
    ),
    '油: 10K/10K', // 超发封顶到目标
  );
  assert.equal(
    formatStatus(
      [{ progress: 999, state: 0, condition: 203, conditionId: 5, conditionNum: 10000 }],
      '',
    ),
    '油: 1K/10K',
  );
  assert.equal(formatStatus([], '采集中'), '未发现采集悬赏');
  assert.equal(formatStatus(null, ''), '未发现采集悬赏');
});

test('liveGathered/estimateProgress：田详情同源推算（gst+speed+cap）与推送后增量叠加', () => {
  const held = { gst: 1000, spd: 62, cap: 74490 }; // 采集起点 epoch 秒；62/s；上限 7.449 万
  // 10s 采了 620（62/s）
  assert.equal(liveGathered(held, 1010000), 620);
  // 采满封顶 cap（74490/62≈1201.5s，取 1202s 时刻）
  assert.equal(liveGathered(held, 2202000), 74490);
  // 未开始/缺参 → 0
  assert.equal(liveGathered({ gst: 0, spd: 62, cap: 74490 }, 9e12), 0);
  assert.equal(liveGathered(null, 9e12), 0);
  // 推送早于采集起点 → 增量 = 当前全部已采量
  assert.equal(estimateProgress(3000, held, 900000, 1010000), 3620);
  // 推送在采集途中（第 5s 已采 310）→ 只叠加之后的增量
  assert.equal(estimateProgress(3000, held, 1005000, 1010000), 3310);
  // 无在途参数 → 原样返回推送值
  assert.equal(estimateProgress(3000, null, 1005000, 1010000), 3000);
  // 无基线（0，如重启后没收到过推送）→ 保守不叠加（登录全量投影可能已含在途量）
  assert.equal(estimateProgress(3000, held, 0, 1010000), 3000);
});

test('estimateBase：推送/派兵/重载三态基线选点（防「无推送永不累加」达标不撤）', () => {
  const disp = 1796406414000; // 派兵时刻
  // 无推送 + 本会话自派兵 → 用派兵时刻（采集从到位后才开始，增量必不在投影里）
  assert.equal(estimateBase(0, { dispatchedAt: disp, self: true }), disp);
  // 无推送 + 重载恢复且投影已变/无快照 → 0（投影可能已含在途量，宁可不叠）
  assert.equal(estimateBase(0, { dispatchedAt: disp }), 0);
  assert.equal(estimateBase(0, { dispatchedAt: disp, self: false }), 0);
  // 无推送 + 重载恢复且投影仍等于派兵快照（progressAtDispatch）→ 用派兵时刻（增量必不在投影里）
  assert.equal(estimateBase(0, { dispatchedAt: disp, progressAtDispatch: 4845 }, 4845), disp);
  assert.equal(estimateBase(0, { dispatchedAt: disp, progressAtDispatch: 0 }, 0), disp); // 0 是合法快照
  assert.equal(estimateBase(0, { dispatchedAt: disp, progressAtDispatch: 4845 }, 5000), 0); // 投影已刷新→保守
  assert.equal(estimateBase(0, { dispatchedAt: disp, progressAtDispatch: 4845 }), 0); // 未传当前投影→保守
  // 本会话自派兵不受快照判据影响（投影采样必在派兵前）
  assert.equal(
    estimateBase(0, { dispatchedAt: disp, self: true, progressAtDispatch: 4845 }, 9999),
    disp,
  );
  // 有推送且晚于派兵 → 用推送时刻（推送是全量快照，须按推送时刻减掉已含在途量）
  assert.equal(estimateBase(disp + 60000, { dispatchedAt: disp, self: true }), disp + 60000);
  assert.equal(
    estimateBase(disp + 60000, { dispatchedAt: disp, progressAtDispatch: 4845 }, 5000),
    disp + 60000,
  );
  // 有推送但早于派兵 → 用派兵时刻（推送采样在采集开始前，从派出起算不丢增量）
  assert.equal(estimateBase(disp - 60000, { dispatchedAt: disp, self: true }), disp);
  assert.equal(estimateBase(disp - 60000, { dispatchedAt: disp }), disp);
  // 无账本/无派兵时刻 → 0
  assert.equal(estimateBase(0, null), 0);
  assert.equal(estimateBase(0, { dispatchedAt: 0, self: true }), 0);
});

test('holdWakeMs：剩余缺口/实测速率定时唤醒（clamp 5s..60s）', () => {
  const cap = 60000;
  const held = { gst: 1000, spd: 62, cap: 74490 };
  // 剩余 620 → 10s + 2s 结算余量
  assert.equal(holdWakeMs({ target: 10000, progress: 9380, est: 9380 }, held, cap), 12000);
  // est 优先于 progress（在途推算已含的增量）
  assert.equal(holdWakeMs({ target: 10000, progress: 0, est: 9380 }, held, cap), 12000);
  // 剩余超出上限 → 封顶（兜住机械田让位响应/漏推）
  assert.equal(holdWakeMs({ target: 10000, progress: 0, est: 0 }, held, cap), cap);
  // 未到位/没拿到实测速率 → 封顶轮询
  assert.equal(holdWakeMs({ target: 10000, progress: 0, est: 0 }, null, cap), cap);
  assert.equal(
    holdWakeMs({ target: 10000, progress: 0, est: 0 }, { gst: 0, spd: 0, cap: 0 }, cap),
    cap,
  );
  // 剩余很小 → 5s 下限防空转
  assert.equal(holdWakeMs({ target: 10000, progress: 9999, est: 9999 }, held, cap), 5000);
});

test('msToNextDay：本地次日 0 点毫秒（含跨月/跨年）', () => {
  assert.equal(msToNextDay(new Date(2026, 11, 5, 12, 0, 0).getTime()), 12 * 3600 * 1000);
  assert.equal(msToNextDay(new Date(2026, 11, 5, 0, 0, 0).getTime()), 24 * 3600 * 1000);
  assert.equal(msToNextDay(new Date(2026, 11, 31, 23, 0, 0).getTime()), 3600 * 1000); // 跨年
});
