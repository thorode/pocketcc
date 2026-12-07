// 卡车争夺（truck-intercept）扫描时段表纯函数单测：配置收敛 / 时段展开 / 下一拍择点 / 择时下拍出口 + 整天节拍仿真。
// 断言的是「计划决策与运行时节拍」，不含发包形态与战果统计（后者由日志节拍对拍覆盖）。
// 回归红线一：拍点锚定在段起点，跨入新时段必须从新段起点重新计时（不是延续上一段的相位）。
// 回归红线二：同一拍点至多消费一次。服务器时钟是秒级截断、休眠走本地 setTimeout，早醒时若只取「不早于 now」的点
//   会重新命中刚打过的拍点 → 亚秒级 delay → 粘在同一点反复出列表。修法：nextScanTickAbs 以 lastPointMs 为下限
//   （严格晚于已消费拍点），且不在出口处抬 reloadGap 地板。
// 回归红线三：tick-hop 分段醒不消耗刷新次数（否则拍点间隔 > hopCap 的白天/深夜段每拍 2 次）。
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

// core 链里的 session 等模块在 import 期就挂常驻 setInterval——只对测试 harness 的定时器
// unref（否则 node --test 进程永不退出），不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const mod = await import('../../extension/src/feats/player/truck-intercept/index.js');
const {
  sanitizeScan,
  effectiveScanSegs,
  expandScanSegs,
  nextScanTickAbs,
  segAt,
  dayStartMs,
  planRefresh,
  SCHED,
  DEFAULT_SCAN_SEGS,
} = mod;
// 注册说明书（toModuleCfg / migrate 契约由 registry 消费，这里经 reactor.list 取同一份）
const { reactor } = await import('../../extension/src/core/reactor.js');

const DAY = 86400000;
const S = (hm) => {
  const [h, m] = hm.split(':').map(Number);
  return h * 3600 + m * 60;
};

// ── sanitizeScan：面板配置收敛 ─────────────────────────────────────────
test('sanitizeScan：非法模式回落 default，间隔钳到 4s 下限（reloadGap 3s + 1s 余量），非法时刻行直接丢弃', () => {
  const c = sanitizeScan({
    mode: 'weird',
    fixedIv: 1,
    quietOn: 'yes', // 存量旧键：静默概念已下线，必须被忽略
    segs: [
      { start: '08:30', end: '10:00', iv: 1 },
      { start: 'bad', end: '10:00', iv: 60 },
      { start: '10:00', end: '08:30', iv: 0 },
      null,
    ],
  });
  assert.equal(c.mode, 'default');
  assert.equal(c.fixedIv, SCHED.minIv, '固定间隔低于下限必须抬到 4s');
  assert.equal('quietOn' in c, false, '静默时段已从配置形状中移除');
  assert.deepEqual(c.segs, [
    { start: '08:30', end: '10:00', iv: 4 },
    { start: '10:00', end: '08:30', iv: 60 },
  ]);
  assert.equal(sanitizeScan(null).mode, 'default', 'null 也必须是合法默认配置');
});

// ── expandScanSegs：分钟区间 → 当日秒偏移 ───────────────────────────────
test('expandScanSegs：内置推荐时段展开为 9 段，按起点排序且覆盖 00:00–24:00', () => {
  assert.deepEqual(expandScanSegs(DEFAULT_SCAN_SEGS), [
    { s: 0, e: 1800, iv: 4 },
    { s: 1800, e: 10800, iv: 5 },
    { s: 10800, e: 25200, iv: 30 },
    { s: 25200, e: 32400, iv: 5 },
    { s: 32400, e: 39600, iv: 15 },
    { s: 39600, e: 50400, iv: 5 },
    { s: 50400, e: 61200, iv: 15 },
    { s: 61200, e: 72000, iv: 10 },
    { s: 72000, e: 86400, iv: 15 },
  ]);
});

test('expandScanSegs：起=止视为全天（相邻同间隔段归一合并），普通跨午夜拆两段，非法行与空表返回 []', () => {
  assert.deepEqual(expandScanSegs([{ start: '05:00', end: '05:00', iv: 60 }]), [
    { s: 0, e: 86400, iv: 60 },
  ]);
  assert.deepEqual(expandScanSegs([{ start: '23:00', end: '01:00', iv: 30 }]), [
    { s: 0, e: 3600, iv: 30 },
    { s: 82800, e: 86400, iv: 30 },
  ]);
  assert.deepEqual(expandScanSegs([]), []);
  assert.deepEqual(expandScanSegs([{ start: 'x', end: '01:00', iv: 30 }]), []);
});

test('expandScanSegs：重叠行归一为不重叠区间，重叠处取最细间隔（面板展示与拍点同源）', () => {
  // 两行全天重叠：10s 与 15s → 归一为全天 10s（否则拍点是并集、5s 间隔局部出现）
  assert.deepEqual(
    expandScanSegs([
      { start: '00:00', end: '00:00', iv: 10 },
      { start: '00:00', end: '00:00', iv: 15 },
    ]),
    [{ s: 0, e: 86400, iv: 10 }],
  );
  // 部分重叠：12:00–24:00 @10s 被 18:00–24:00 @5s 切走尾段
  assert.deepEqual(
    expandScanSegs([
      { start: '12:00', end: '00:00', iv: 10 },
      { start: '18:00', end: '00:00', iv: 5 },
    ]),
    [
      { s: S('12:00'), e: S('18:00'), iv: 10 },
      { s: S('18:00'), e: 86400, iv: 5 },
    ],
  );
  // 归一后 segAt 与拍点同源：20:00 已按 5s 展示，不再误报第一行的 10s
  const merged = expandScanSegs([
    { start: '12:00', end: '00:00', iv: 10 },
    { start: '18:00', end: '00:00', iv: 5 },
  ]);
  assert.equal(segAt(merged, S('20:00')).iv, 5);
});

// ── effectiveScanSegs：三种策略 ─────────────────────────────────────────
test('effectiveScanSegs：默认 = 内置推荐时段（与热力条展示同源）', () => {
  assert.deepEqual(effectiveScanSegs({ mode: 'default' }), DEFAULT_SCAN_SEGS);
});

test('effectiveScanSegs：全天固定 = 全天一段（静默概念已下线，存量 quiet* 键被忽略）', () => {
  assert.deepEqual(effectiveScanSegs({ mode: 'fixed', fixedIv: 60 }), [
    { start: '00:00', end: '00:00', iv: 60 },
  ]);
  assert.deepEqual(
    effectiveScanSegs({
      mode: 'fixed',
      fixedIv: 60,
      quietOn: true,
      quietStart: '01:00',
      quietEnd: '09:00',
    }),
    [{ start: '00:00', end: '00:00', iv: 60 }],
  );
});

test('effectiveScanSegs：自定义按行生效；空表 = 不扫描（不是兜底全天）', () => {
  assert.deepEqual(
    effectiveScanSegs({
      mode: 'custom',
      segs: [{ start: '00:10', end: '02:00', iv: 10 }],
    }),
    [{ start: '00:10', end: '02:00', iv: 10 }],
  );
  assert.deepEqual(effectiveScanSegs({ mode: 'custom', segs: [] }), []);
});

// ── nextScanTickAbs：拍点契约 ───────────────────────────────────────────
/** 默认时段的展开表（dayStart=0） */
const EXP = expandScanSegs(DEFAULT_SCAN_SEGS);

test('nextScanTickAbs：首拍 = 段起点 + 间隔（不是段起点本身），且严格晚于 now', () => {
  // 00:00 整（00:00–00:30 段，4s）→ 首拍 00:00:04
  assert.equal(nextScanTickAbs(0, EXP, 0), 4000);
  // 00:30 整（新段起点，5s）→ 首拍 00:30:05
  assert.equal(nextScanTickAbs(1800000, EXP, 0), 1805000);
  assert.equal(nextScanTickAbs(1805000, EXP, 0), 1810000, 'now 恰在拍点上：取下一拍，不重复消费');
});

test('nextScanTickAbs：跨段从新段起点重排相位（不延续上一段）', () => {
  // 00:29:59（3s 拍点已越界）→ 顺延到 00:30 段的首拍 00:30:05
  assert.equal(nextScanTickAbs(1799000, EXP, 0), 1805000);
  // 03:00 整（30s 段起点）→ 首拍 = 03:00:30
  assert.equal(nextScanTickAbs(S('03:00') * 1000, EXP, 0), S('03:00') * 1000 + 30000);
  // 07:00 整（5s 段起点）→ 首拍 = 07:00:05
  assert.equal(nextScanTickAbs(S('07:00') * 1000, EXP, 0), S('07:00') * 1000 + 5000);
});

test('nextScanTickAbs：lastPointMs 兜住早醒——已消费的拍点绝不再返回', () => {
  const tick = 1805000;
  // 早醒 0.8s：now 还在拍点前，但该拍点已记账 → 取下一拍
  assert.equal(nextScanTickAbs(tick - 800, EXP, 0, tick), tick + 5000);
  // 未记账时同一 now 仍会命中它（证明兜底确实来自 lastPointMs）
  assert.equal(nextScanTickAbs(tick - 800, EXP, 0, 0), tick);
});

test('nextScanTickAbs：跨日兜底——次日首段的首拍继续铺，不返回 null', () => {
  // 23:59:50 已过末段（止于 23:59）最后一拍 23:58:45；次日最近的拍点是 00:00:04
  assert.equal(nextScanTickAbs((23 * 3600 + 59 * 60 + 50) * 1000, EXP, 0), DAY + 4000);
  // 全天固定 60s：23:59:00 → 次日 00:01:00（首拍 = 起点 + 间隔）
  const full = expandScanSegs([{ start: '00:00', end: '00:00', iv: 60 }]);
  assert.equal(nextScanTickAbs(S('23:59:00') * 1000, full, 0), DAY + 60000);
});

test('nextScanTickAbs：空表返回 null；非零 dayStart 下拍点按 dayStart 平移', () => {
  assert.equal(nextScanTickAbs(0, [], 0), null);
  const dayStart = 1730822400000;
  assert.equal(nextScanTickAbs(dayStart + 1000, EXP, dayStart), dayStart + 4000);
  assert.equal(nextScanTickAbs(dayStart + 600000, EXP, dayStart), dayStart + 604000);
});

test('segAt：命中当前段；默认表覆盖到 24:00（23:59:30 仍有段）；空表返回 null', () => {
  assert.equal(segAt(EXP, S('00:05')).iv, 4);
  assert.equal(segAt(EXP, S('01:00')).iv, 5);
  assert.equal(segAt(EXP, S('12:00')).iv, 5);
  assert.equal(segAt(EXP, S('23:59') + 30).iv, 15, '默认时段无双缝：末段一直到 24:00');
  assert.equal(segAt(expandScanSegs([{ start: '20:00', end: '21:00', iv: 15 }]), S('21:30')), null);
  assert.equal(segAt([], 0), null);
});

test('dayStartMs：日帧来自服务器墙钟 0 点（UTC 16:00 日界），不依赖 daily.refreshMs 是否已同步', () => {
  // 回归：旧实现以 daily.refreshMs 回推 0 点，首次 6486 未回（refreshMs=0）时退化成 UTC 日界，
  // 时间条游标偏 8 小时（实测本地 02:52 白线画在 18:52）。现在由服务器钟直算。
  const nowMs = Date.UTC(2026, 11, 4, 18, 52, 0); // = 服务器本地（UTC+8）2026-12-05 02:52
  const dayStart = Date.UTC(2026, 11, 4, 16, 0, 0); // 服务器本地 0 点 = UTC 16:00
  assert.equal(dayStartMs(nowMs), dayStart);
  assert.equal((nowMs - dayStartMs(nowMs)) / 1000, S('02:52'), '日内秒偏移 = 本地墙钟时刻');
  assert.equal(dayStartMs(dayStart), dayStart, '日界线本身归于新一天');
  assert.equal(dayStartMs(dayStart - 1), dayStart - DAY, '日界线前 1ms 属于前一天');
  assert.equal(dayStartMs(0), 0, '时钟不可用返回 0');
});

// ── planRefresh：出口契约 ──────────────────────────────────────────────
/** 运行时状态快照：默认只给刷新点，其余闸门按需覆盖 */
function st(over = {}) {
  return {
    maxDaily: 0, // 0 ⇒ 跳过「成功配额耗尽」闸门
    dailyLeft: 0,
    refreshMs: DAY, // 游戏日 0 点锚在 0，刷新点即次日 0 点
    activeRefresh: 120000,
    idleRefresh: 600000,
    flipBuffer: 20000,
    ...over,
  };
}

test('planRefresh：tick 出口 delay = 拍点 - now，point 是完整绝对时刻（不得 Int32 截断）', () => {
  const dayStart = 1730822400000;
  const now = dayStart + 605000; // 00:10:05，落在 00:00–00:30 段（4s 相位：605→608）
  const p = planRefresh(now, EXP, dayStart, st({ refreshMs: dayStart + DAY }), 0);
  assert.equal(p.reason, 'tick');
  assert.equal(p.point, dayStart + 608000);
  assert.equal(p.delay, 3000);
  assert.ok(Number.isFinite(p.point) && p.point > 2 ** 31, 'point 必须是完整 epoch 毫秒');
});

test('planRefresh：拍点间隔 > hopCap 时夹成 tick-hop，point 仍返回原拍点', () => {
  // 自定义单段 03:00–04:00 每 30min：首拍距 0 点 1.5h > hopCap，必须分段睡
  const sparse = expandScanSegs([{ start: '03:00', end: '04:00', iv: 1800 }]);
  const p = planRefresh(0, sparse, 0, st(), 0);
  assert.equal(p.reason, 'tick-hop');
  assert.equal(p.delay, SCHED.hopCap);
  assert.equal(p.point, S('03:00') * 1000 + 1800000);
});

test('planRefresh：quota / no-refresh-point / no-scan 三个睡到日界的出口取值正确', () => {
  const quota = planRefresh(S('01:00') * 1000, EXP, 0, st({ maxDaily: 4, dailyLeft: 0 }), 0);
  assert.equal(quota.reason, 'quota');
  assert.equal(quota.delay, DAY - S('01:00') * 1000 + 20000);
  assert.equal(quota.point, 0);
  const none = planRefresh(0, EXP, 0, st({ refreshMs: 0 }), 0);
  assert.equal(none.reason, 'no-refresh-point');
  assert.equal(none.delay, 120000);
  const empty = planRefresh(S('01:00') * 1000, [], 0, st(), 0);
  assert.equal(empty.reason, 'no-scan');
  assert.equal(empty.delay, DAY - S('01:00') * 1000);
  assert.equal(empty.point, 0);
});

test('planRefresh：lastPointMs 透传——已消费拍点之后才排下一拍', () => {
  const tick = 1805000; // 00:30:05（5s 段第二拍）
  const p = planRefresh(tick - 800, EXP, 0, st(), tick);
  assert.equal(p.point, tick + 5000);
});

// ── 整天节拍仿真（运行时口径）：拍点不重不漏、跨段复位 ──────────────────
/**
 * 与 cycleRun 同构的仿真：唤醒 → tick-hop 只重查表不计数 → 否则一次列表往返（耗时 rt）并记账 lastPointMs。
 * @param {Array<{s:number,e:number,iv:number}>} segs 展开后的时段表
 * @param {number} startMs 起点（dayStart 为 0）
 * @param {number} endMs 终点
 * @param {number} [rt] 一轮往返耗时（实测 ~0.3s）
 * @returns {number[]} 实际出列表的拍点（绝对 ms）
 */
function simDay(segs, startMs, endMs, rt = 300) {
  const points = [];
  let now = startMs;
  let last = 0;
  for (let guard = 0; guard < 100000; guard++) {
    const p = planRefresh(now, segs, 0, st(), last);
    if (p.reason !== 'tick' && p.reason !== 'tick-hop') break;
    if (p.reason === 'tick-hop') {
      now += p.delay;
      continue;
    }
    if (p.point >= endMs) break;
    points.push(p.point);
    last = Math.max(last, p.point);
    now = p.point + rt;
  }
  return points;
}

test('仿真红线（运行时节拍）：默认时段整天不重复消费同一拍点，且每拍都落在所属段内', () => {
  const points = simDay(EXP, 0, DAY);
  const seen = new Set();
  for (const t of points) {
    assert.ok(!seen.has(t), `拍点 ${t} 被消费了两次`);
    seen.add(t);
    const sec = t / 1000;
    const seg = EXP.find((x) => sec >= x.s && sec < x.e);
    assert.ok(seg, `拍点 ${t} 不在任何扫描段内`);
    assert.equal((sec - seg.s) % seg.iv, 0, `拍点 ${t} 未锚定在段起点（${seg.s}s / ${seg.iv}s）`);
  }
  // 默认时段的计划拍点数（∈(s,e) 的格格数）：449+1799+479+1439+479+2159+719+1079+959
  assert.equal(points.length, 9561);
});

test('仿真形状：跨段复位——每个段的首拍都恰好是「段起点 + 段间隔」', () => {
  const points = simDay(EXP, 0, DAY);
  const firstOf = (seg) => points.find((t) => t / 1000 >= seg.s && t / 1000 < seg.e);
  for (const seg of EXP) {
    assert.equal(firstOf(seg), (seg.s + seg.iv) * 1000, `段 ${seg.s}s 的首拍必须复位`);
  }
});

test('仿真：全天固定 60s 从 00:00 铺到 23:59，间隔恒定', () => {
  const full = expandScanSegs([{ start: '00:00', end: '00:00', iv: 60 }]);
  const points = simDay(full, 0, DAY);
  assert.equal(points.length, 1439, '00:01..23:59 共 1439 拍');
  for (let i = 1; i < points.length; i++) assert.equal(points[i] - points[i - 1], 60000);
});

// ── 注册说明书契约（registry 消费）：面板键 → 运行时键映射 + 版本迁移 ──
test('toModuleCfg：面板顶层 scan* 键归一到运行时 scan.{mode,fixedIv,segs}', () => {
  const spec = reactor.list().find((s) => s.id === 'truckIntercept');
  assert.ok(spec && typeof spec.toModuleCfg === 'function');
  const out = spec.toModuleCfg({
    scanMode: 'custom',
    scanFixedIv: 45,
    scanQuietOn: true, // 存量旧键：不得再进运行时配置
    scanSegs: [{ start: '00:10', end: '02:00', iv: 10 }],
  });
  assert.deepEqual(out.scan, {
    mode: 'custom',
    fixedIv: 45,
    segs: [{ start: '00:10', end: '02:00', iv: 10 }],
  });
});

test('migrate(v3→v4)：删 refreshCap/refreshPreset 与静默旧键，战力比空值回填 1.5/1.2/0.8，scan* 存量键原样保留', () => {
  const spec = reactor.list().find((s) => s.id === 'truckIntercept');
  assert.ok(spec && typeof spec.migrate === 'function');
  const out = spec.migrate({
    refreshCap: 500,
    refreshPreset: 'busy',
    scanMode: 'custom',
    scanQuietOn: true,
    scanQuietStart: '01:00',
    scanQuietEnd: '09:00',
    scanSegs: [{ start: '09:00', end: '18:00', iv: 60 }],
    ratioCounter: '',
    ratioSame: 0,
    ratioCountered: -1,
  });
  assert.equal('refreshCap' in out, false);
  assert.equal('refreshPreset' in out, false);
  assert.equal('scanQuietOn' in out, false);
  assert.equal('scanQuietStart' in out, false);
  assert.equal('scanQuietEnd' in out, false);
  assert.equal(out.ratioCounter, 1.5, '空串回填默认 1.5');
  assert.equal(out.ratioSame, 1.2, '0 回填默认 1.2');
  assert.equal(out.ratioCountered, 0.8, '负数回填默认 0.8');
  assert.equal(out.scanMode, 'custom');
  assert.deepEqual(out.scanSegs, [{ start: '09:00', end: '18:00', iv: 60 }]);
});
