// 开机自启开标签的判定回归：只开勾选∩库内∩未被占用；存在归属未知标签时整体不开（宁缺勿重）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeStartupDelaySec,
  planStartupOpen,
  startupPrefsOf,
  wantedUidsOf,
} from '../../extension/src/core/startup-plan.js';

test('wantedUidsOf：只保留纯数字 UID，缺省/脏值按空集', () => {
  assert.deepEqual([...wantedUidsOf({ uids: ['123', 456, 'x', '', ' 7 '] })], ['123', '456']);
  assert.equal(wantedUidsOf(undefined).size, 0);
  assert.equal(wantedUidsOf({ uids: 'not-array' }).size, 0);
});

test('normalizeStartupDelaySec：默认 60 秒，clamp 60–1800 并取整', () => {
  assert.equal(normalizeStartupDelaySec(undefined), 60);
  assert.equal(normalizeStartupDelaySec('bad'), 60);
  assert.equal(normalizeStartupDelaySec(0), 60);
  assert.equal(normalizeStartupDelaySec(30), 60);
  assert.equal(normalizeStartupDelaySec(60), 60);
  assert.equal(normalizeStartupDelaySec('90'), 90);
  assert.equal(normalizeStartupDelaySec(61.6), 62);
  assert.equal(normalizeStartupDelaySec(99999), 1800);
});

test('startupPrefsOf：旧值只有 uids 时默认 60 秒且固定标签', () => {
  const old = startupPrefsOf({ uids: ['1417'] });
  assert.deepEqual([...old.uids], ['1417']);
  assert.equal(old.delaySec, 60);
  assert.equal(old.pinned, true);

  const custom = startupPrefsOf({ uids: [], delaySec: 120, pinned: false });
  assert.equal(custom.uids.size, 0);
  assert.equal(custom.delaySec, 120);
  assert.equal(custom.pinned, false);

  assert.deepEqual(startupPrefsOf(null), { uids: new Set(), delaySec: 60, pinned: true });
});

test('planStartupOpen：取勾选∩库内，排除已占用，按 lastLoginTime 从新到旧', () => {
  const entries = {
    1: { lastLoginTime: 100 },
    2: { lastLoginTime: 300 },
    3: { lastLoginTime: 200 },
  };
  const plan = planStartupOpen({
    wanted: new Set(['1', '2', '3', '9']),
    entries,
    openUids: new Set(['3']),
    unknownTabs: 0,
  });
  assert.deepEqual(plan, { open: ['2', '1'], blocked: false });
});

test('planStartupOpen：存在归属未知的标签即整体不开（避免重复登录互踢）', () => {
  const entries = { 1: {}, 2: {} };
  const plan = planStartupOpen({
    wanted: new Set(['1', '2']),
    entries,
    openUids: new Set(),
    unknownTabs: 1,
  });
  assert.deepEqual(plan, { open: [], blocked: true });
});

test('planStartupOpen：勾选为空或全不在库内时无事可做', () => {
  assert.deepEqual(
    planStartupOpen({ wanted: new Set(), entries: {}, openUids: new Set(), unknownTabs: 0 }),
    {
      open: [],
      blocked: false,
    },
  );
  assert.deepEqual(
    planStartupOpen({
      wanted: new Set(['8']),
      entries: { 1: {} },
      openUids: new Set(),
      unknownTabs: 0,
    }),
    { open: [], blocked: false },
  );
});
