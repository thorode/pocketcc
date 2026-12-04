// red-bag 纯判据单测：聊天卡解析（t=56/llm 两形态/linkMsg 嵌套）+ 9895 QUERY 应答判定链
// （state/过期/已领/抢光）+ 额度闸。model.js 只依赖 constants.js 与 core/util，无浏览器全局，
// 不解 index.js（reactor 链），断言的是决策本身。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  int64Num,
  judgeClaimable,
  parseUserRedLink,
  quotaReached,
} from '../../extension/src/feats/activity/red-bag/model.js';

/** 造一条聊天推送（llm 默认 JSON 串）。 */
function msgWith(llm, more) {
  return Object.assign({ c: 'world', ct: '', fu: '111' }, { llm: llm }, more || {});
}

/** 造 9895 QUERY 应答 data。 */
function info(more) {
  return Object.assign(
    {
      state: 0,
      itemId: '79000001',
      endMs: { toNumber: () => 1796000000000 },
      records: [],
    },
    more || {},
  );
}

const ENV = { myUid: '999', serverSec: 1795000000, maxBags: 10 };

test('parseUserRedLink：llm/extra 均为 JSON 串时取出 uuid 与 endTime', () => {
  const link = parseUserRedLink(
    msgWith(
      JSON.stringify({
        t: 56,
        extra: JSON.stringify({
          uuidStr: '4951328126830535688',
          playerName: 's1.x',
          icon: 'icon_user_red',
          endTime: 1796000000,
        }),
      }),
    ),
  );
  assert.deepEqual(link, { uuid: '4951328126830535688', endTime: 1796000000 });
});

test('parseUserRedLink：llm/extra 已是对象时同样命中', () => {
  const link = parseUserRedLink(msgWith({ t: 56, extra: { uuidStr: '42', endTime: 1 } }));
  assert.deepEqual(link, { uuid: '42', endTime: 1 });
});

test('parseUserRedLink：linkMsg 嵌套优先顶替 llm 本体', () => {
  const link = parseUserRedLink(
    msgWith(
      JSON.stringify({
        t: 999,
        linkMsg: JSON.stringify({ t: 56, extra: { uuidStr: '7', endTime: 0 } }),
      }),
    ),
  );
  assert.deepEqual(link, { uuid: '7', endTime: 0 });
});

test('parseUserRedLink：非 56 / 缺 uuid / 缺 llm 一律 null', () => {
  assert.equal(parseUserRedLink(msgWith(JSON.stringify({ t: 55, extra: { uuidStr: '1' } }))), null);
  assert.equal(parseUserRedLink(msgWith(JSON.stringify({ t: 56, extra: {} }))), null);
  assert.equal(parseUserRedLink(msgWith('not-json')), null);
  assert.equal(parseUserRedLink(null), null);
});

test('judgeClaimable：可领态返回 ok', () => {
  assert.deepEqual(judgeClaimable(info(), ENV), { claim: true, reason: 'ok' });
});

test('judgeClaimable：state!=0 直接跳过（抢光/次数上限提示态）', () => {
  const v = judgeClaimable(info({ state: 1 }), ENV);
  assert.equal(v.claim, false);
  assert.equal(v.reason, 'state-1');
});

test('judgeClaimable：endMs 秒级已过期跳过（Long/number 两形态）', () => {
  assert.equal(
    judgeClaimable(info({ endMs: { toNumber: () => 1795000000 * 1000 } }), ENV).reason,
    'expired',
  );
  assert.equal(judgeClaimable(info({ endMs: (ENV.serverSec - 1) * 1000 }), ENV).reason, 'expired');
  assert.equal(judgeClaimable(info({ endMs: (ENV.serverSec + 60) * 1000 }), ENV).reason, 'ok');
});

test('judgeClaimable：records 含本人 uid（数字/字符串混合）判已领', () => {
  const v = judgeClaimable(info({ records: [{ uid: 999 }, { uid: '1000' }] }), ENV);
  assert.equal(v.claim, false);
  assert.equal(v.reason, 'self-received');
});

test('judgeClaimable：包数领满（records.length>=para4）判抢光', () => {
  const records = Array.from({ length: 10 }, (_, i) => ({ uid: String(2000 + i) }));
  const v = judgeClaimable(info({ records: records }), ENV);
  assert.equal(v.claim, false);
  assert.equal(v.reason, 'empty');
});

test('judgeClaimable：para4 未知（0）时不拦包满，交给服务端 state 兜底', () => {
  const records = Array.from({ length: 10 }, (_, i) => ({ uid: String(2000 + i) }));
  const v = judgeClaimable(info({ records: records }), { myUid: '999', serverSec: 0, maxBags: 0 });
  assert.equal(v.claim, true);
});

test('judgeClaimable：应答缺失/畸形 → no-info', () => {
  assert.equal(judgeClaimable(null, ENV).reason, 'no-info');
  assert.equal(judgeClaimable('x', ENV).reason, 'no-info');
});

test('quotaReached：达上限才拦；上限未知（<=0）放行', () => {
  assert.equal(quotaReached(10, 10), true);
  assert.equal(quotaReached(9, 10), false);
  assert.equal(quotaReached(99, 0), false);
});

test('int64Num：Long/number/字符串/null 归一', () => {
  assert.equal(int64Num({ toNumber: () => 123 }), 123);
  assert.equal(int64Num('456'), 456);
  assert.equal(int64Num(789), 789);
  assert.equal(int64Num(null), 0);
  assert.equal(
    int64Num({
      toNumber: () => {
        throw new Error('x');
      },
    }),
    0,
  );
});
