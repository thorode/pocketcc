// 异能秘境场次闸回归：每周两场（周六/周日）、一个号一个活动周期只能打一场的纯函数判据。
// 场次按 battleTimeMsList 序号判定（0=周六第一场、1=周日第二场），不依赖浏览器时区；
// 写包闸口径 = 配置场次 == 本人报名场次(fightTime) 且该场尚未开战。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { dayIndex, daySessionMs, sessionGate, sunLocked, sessionStatusText } =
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

test('sunLocked：周六场开战后，报名未顺延到周日即禁选', () => {
  assert.equal(sunLocked(null, NOW), false);
  // 周六场开战前：两场都可自由选择
  assert.equal(sunLocked(snap({ fightMs: 0 }), SAT - 3600e3), false);
  // 周六已开战且报名仍是周六（已参加/已错过）→ 周日锁定
  assert.equal(sunLocked(snap({ fightMs: SAT }), NOW), true);
  assert.equal(sunLocked(snap({ fightMs: 0 }), NOW), true);
  // 服务端已把报名顺延到未来周日场（FAQ20）→ 周日可选
  assert.equal(sunLocked(snap({ fightMs: SUN }), NOW), false);
  // 本周期没有第二场：锁无可锁
  assert.equal(sunLocked(snap({ battlesMs: [SAT], fightMs: SAT }), NOW), false);
});

test('sessionStatusText：两场时刻 + 报名场次，已过场次标 (已过)', () => {
  assert.equal(sessionStatusText(null, NOW), '—');
  const text = sessionStatusText(snap({ fightMs: SAT }), NOW);
  assert.ok(text.includes('已报名周六'), text);
  assert.ok(text.includes('(已过)'), text);
  assert.ok(text.includes('周日'), text);
  assert.equal(sessionStatusText(snap({ fightMs: SUN }), NOW).includes('已报名周日'), true);
  assert.equal(sessionStatusText(snap({ fightMs: 0 }), NOW).includes('未报名'), true);
  assert.equal(sessionStatusText(snap({ battlesMs: [] }), NOW), '周六 — · 周日 — · 未报名');
});
