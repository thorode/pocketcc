// 异能秘境场次闸回归：每周两场（周六/周日）、一个号一个活动周期只能打一场的纯函数判据。
// 场次按 battleTimeMsList 序号判定（0=周六第一场、1=周日第二场），不依赖浏览器时区；
// 写包闸口径 = 配置场次 == 本人报名场次(fightTime) 且该场尚未开战。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { dayIndex, daySessionMs, sessionGate, sunLocked, effectiveDay, sessionStatusText } =
  await import('../../extension/src/feats/activity/secret-realm/session.js');

const NOW = 1_791_000_000_000;
/** 周六场（已过）、周日场（未来 1h）；两场相隔 23h 与实机一致 */
const SAT = NOW - 23 * 3600e3;
const SUN = NOW + 3600e3;

/** 归一快照桩（字段口径同 api.parseActivityInfo） */
function snap(over) {
  return Object.assign(
    {
      type: 1,
      state: 3,
      startMs: NOW - 30 * 3600e3,
      endMs: NOW + 12 * 3600e3,
      fightMs: 0,
      stageEndMs: SUN,
      battlesMs: [SAT, SUN],
      prepareSec: 1800,
      fightDurSec: 3300,
      at: NOW,
    },
    over,
  );
}

test('dayIndex / daySessionMs：序号口径取场次，缺失回 0', () => {
  assert.equal(dayIndex('sat'), 0);
  assert.equal(dayIndex('sun'), 1);
  assert.equal(dayIndex(''), -1);
  assert.equal(dayIndex(undefined), -1);

  assert.equal(daySessionMs(snap(), 'sat'), SAT);
  assert.equal(daySessionMs(snap(), 'sun'), SUN);
  assert.equal(daySessionMs(snap({ battlesMs: [SAT] }), 'sun'), 0, '本周期无第二场');
  assert.equal(daySessionMs(snap({ battlesMs: [] }), 'sat'), 0);
  assert.equal(daySessionMs(null, 'sat'), 0);
});

test('sessionGate：配置场次 == 报名场次且未开战才放行', () => {
  // 兼容/防御：未声明场次或无快照不设闸（tc.ok 已保证正常路径有快照）
  assert.deepEqual(sessionGate(snap(), '', NOW), { ok: true, reason: 'no-day' });
  assert.deepEqual(sessionGate(null, 'sat', NOW), { ok: true, reason: 'no-snapshot' });

  // 周六：报名周六、未开战 → 放行（用未来周六场，SAT 本身是已过场次）
  const satFuture = NOW + 3600e3;
  assert.equal(
    sessionGate(
      snap({ battlesMs: [satFuture, satFuture + 23 * 3600e3], fightMs: satFuture }),
      'sat',
      NOW,
    ).ok,
    true,
  );
  // 周日：报名周日、未开战 → 放行（周六窗口也可提前组队，游戏 getCreateOrJoinTeamTips 不拦）
  assert.deepEqual(sessionGate(snap({ fightMs: SUN }), 'sun', NOW), { ok: true, reason: 'ok' });

  // 未报名：游戏内连组队按钮都不出（PabTeamBtn 要求 fightTime>0）
  assert.deepEqual(
    sessionGate(snap({ battlesMs: [satFuture, satFuture + 23 * 3600e3], fightMs: 0 }), 'sat', NOW),
    { ok: false, reason: 'not-signed' },
  );
  // 报名场次与配置不符：服务端会按「所选战场时间不一致」拒
  assert.deepEqual(
    sessionGate(
      snap({
        battlesMs: [satFuture, satFuture + 23 * 3600e3],
        fightMs: satFuture + 23 * 3600e3,
      }),
      'sat',
      NOW,
    ),
    { ok: false, reason: 'sign-mismatch' },
  );
  assert.deepEqual(sessionGate(snap({ fightMs: SAT }), 'sun', NOW), {
    ok: false,
    reason: 'sign-mismatch',
  });
  // 所选场次已开战/已结束：FAQ10 不可再组队、FAQ23 不可参与后续场次
  assert.deepEqual(sessionGate(snap({ fightMs: SAT }), 'sat', NOW), {
    ok: false,
    reason: 'session-passed',
  });
  // 本周期无该场（如只回了一场却配置周日）
  assert.deepEqual(sessionGate(snap({ battlesMs: [SAT], fightMs: SAT }), 'sun', NOW), {
    ok: false,
    reason: 'no-session',
  });
});

test('sunLocked：本周期已用掉或周日已开战才禁选，未报名不锁', () => {
  assert.equal(sunLocked(null, NOW), false);
  // 周六场开战前：两场都可自由选择
  assert.equal(sunLocked(snap({ fightMs: 0 }), SAT - 3600e3), false);
  // 周六已开战且报名仍是周六（已参加/已错过）→ 周日锁定
  assert.equal(sunLocked(snap({ fightMs: SAT }), NOW), true);
  // 未报名(fightMs=0)=等服务端在周日战备开始自动登记，不是锁死（否则周日整天选不了场）
  assert.equal(sunLocked(snap({ fightMs: 0 }), NOW), false);
  // 服务端已把报名顺延到未来周日场（FAQ20）→ 周日可选
  assert.equal(sunLocked(snap({ fightMs: SUN }), NOW), false);
  // 周日场已开战：本周期已无可参赛场次
  assert.equal(sunLocked(snap({ fightMs: 0 }), SUN + 1000), true);
  assert.equal(sunLocked(snap({ fightMs: SUN }), SUN + 1000), true);
  // 本周期没有第二场：锁无可锁
  assert.equal(sunLocked(snap({ battlesMs: [SAT], fightMs: SAT }), NOW), false);
});

test('effectiveDay：配置场次已过且另一场未开战、报名未指向已过场次时跟随当日场', () => {
  // 旧档默认 sat：周六已过、周日未到，未报名/已顺延周日 → 跟随 sun
  assert.equal(effectiveDay('sat', snap({ fightMs: 0 }), NOW), 'sun');
  assert.equal(effectiveDay('sat', snap({ fightMs: SUN }), NOW), 'sun');
  // 报过周六（fightMs=已过场次）：本周期已用掉，不跟（FAQ23）
  assert.equal(effectiveDay('sat', snap({ fightMs: SAT }), NOW), 'sat');
  // 配置场次还没到：按配置
  const satFuture = NOW + 3600e3;
  assert.equal(
    effectiveDay('sat', snap({ battlesMs: [satFuture, satFuture + 23 * 3600e3] }), NOW),
    'sat',
  );
  assert.equal(effectiveDay('sun', snap({ fightMs: SUN }), NOW), 'sun');
  // 另一场也已过（周日已开战）：无场可跟
  assert.equal(effectiveDay('sat', snap({ fightMs: 0 }), SUN + 1000), 'sat');
  // 本周期只有一场 / 无快照 / 非法 day：原样返回
  assert.equal(effectiveDay('sat', snap({ battlesMs: [SAT] }), NOW), 'sat');
  assert.equal(effectiveDay('sat', null, NOW), 'sat');
  assert.equal(effectiveDay('', snap(), NOW), '');
});

test('sessionStatusText：报名状态前置 + 两场时刻，已过场次标 (已过)', () => {
  assert.equal(sessionStatusText(null, NOW), '—');
  const text = sessionStatusText(snap({ fightMs: SAT }), NOW);
  assert.ok(text.startsWith('已报名周六'), text);
  assert.ok(text.includes('(已过)'), text);
  assert.ok(text.includes('周日'), text);
  assert.equal(sessionStatusText(snap({ fightMs: SUN }), NOW).startsWith('已报名周日'), true);
  // 未报名且周六已过、周日未开打：补自动登记提示（战备开始 = SUN - prepareSec）
  const pending = sessionStatusText(snap({ fightMs: 0 }), NOW);
  assert.ok(pending.startsWith('未报名（'), pending);
  assert.ok(pending.includes('自动登记周日'), pending);
  // 战备已开始仍未登记：报名已截止
  const cut = SUN - 1800e3;
  assert.ok(
    sessionStatusText(snap({ fightMs: 0 }), cut + 1000).includes('报名已截止'),
    '战备开始后未登记应提示截止',
  );
  assert.equal(sessionStatusText(snap({ battlesMs: [] }), NOW), '未报名 · 周六 — · 周日 —');
});
