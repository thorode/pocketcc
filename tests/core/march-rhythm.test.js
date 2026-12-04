// core/march-rhythm（855→902 共享行军节奏时钟）不变量单测：注入 now 验证口径 + mock timers 驱动等待，
// 零真实时钟。覆盖：从未发过 855 = Infinity/零等待、mark 后按差额补足、差额已过立即放行、reset 复位。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  SKIN_MARCH_GAP_MS,
  markSkinSent,
  msSinceLastSkinSend,
  waitMarchRhythm,
  resetMarchRhythm,
} from '../../extension/src/core/march-rhythm.js';

test('msSinceLastSkinSend：从未发过 855 = Infinity；mark 后按注入墙钟算差', () => {
  resetMarchRhythm();
  assert.equal(msSinceLastSkinSend(), Infinity, '本场未切过皮 → Infinity（调用方零等待）');
  assert.equal(msSinceLastSkinSend(123456), Infinity, '注入墙钟也不改变「从未发过」的语义');

  markSkinSent(1000);
  assert.equal(msSinceLastSkinSend(1000), 0, '刚发完 → 0');
  assert.equal(msSinceLastSkinSend(3000), 2000, '2s 前发过 → 2000');

  resetMarchRhythm();
  assert.equal(msSinceLastSkinSend(), Infinity, '复位后回到未发过');
});

test('markSkinSent：缺省参数记真实墙钟（发包瞬间占拍）', () => {
  resetMarchRhythm();
  const t0 = Date.now();
  markSkinSent();
  const since = msSinceLastSkinSend();
  assert.equal(Number.isFinite(since), true, '无参调用必须落到真实时钟');
  assert.ok(since >= 0, `差值不得为负，实得 ${since}`);
  assert.ok(Date.now() - t0 < 1000, '记的是「此刻」，不是其它时刻');
  resetMarchRhythm();
});

test('waitMarchRhythm：gap 内补足差额，差额已过立即放行', async (t) => {
  resetMarchRhythm();
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    mock.timers.reset();
    resetMarchRhythm();
  });

  assert.equal(await waitMarchRhythm(), 0, '从未发过 855 → 零等待');

  markSkinSent(Date.now() - 5000);
  assert.equal(await waitMarchRhythm(3000), 0, '距上一发 5s、档位 3s → 已过档，零等待');

  markSkinSent(Date.now());
  const p = waitMarchRhythm(500);
  let settled = false;
  p.then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false, '差额未满时不得提前放行');

  mock.timers.tick(200);
  await Promise.resolve();
  assert.equal(settled, false, 'tick 200ms 后仍差 ~300ms');

  mock.timers.tick(400);
  const waited = await p;
  assert.equal(settled, true, '补足差额后放行');
  assert.equal(waited > 0, true, `实际等待过，返回等待毫秒，实得 ${waited}`);
  assert.equal(waited <= 500, true, '等待额不超过档位');
});

test('SKIN_MARCH_GAP_MS：定档 2000（实测分隔带 (1.863s, 2.012s] 的上界内侧）', () => {
  assert.equal(SKIN_MARCH_GAP_MS, 2000);
});
