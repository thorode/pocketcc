// legacy sendPB 发送 seam 回归：完整 pbAck 归一、header.d 拒因、false 门禁立即回落 CODE_NOT_SENT。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};
let transport;
let calls;
const receiver = { onMessage() {} };
const modules = {
  NetMgr: { NET: null },
  NetReciver: { getInstance: () => receiver },
};
globalThis.__require = (name) => modules[name] || null;
const { netApi } = await import('../../extension/src/core/net.js');

beforeEach(() => {
  calls = [];
  transport = {
    _heartbeatCode: 0,
    checkRequestIdNoRes: () => false,
    sendPB(cmd, data, target, cb) {
      calls.push({ cmd, data });
      cb({ pbAck: { header: { s: 0 }, shoppingCarBuy: { reward: {} } } });
      return true;
    },
  };
  modules.NetMgr.NET = transport;
  receiver.onMessage = function () {};
  assert.equal(netApi.install(), true);
});

afterEach(() => {
  netApi.uninstall();
});

test('sendPB 成功：data 保留完整 pbAck，不错误剥成 V2 data', async () => {
  const ret = await netApi.sendPB(4204, { header: {} });
  assert.equal(ret.ok, true);
  assert.deepEqual(ret.data.shoppingCarBuy, { reward: {} });
  assert.deepEqual(calls, [{ cmd: 4204, data: { header: {} } }]);
});

test('sendPB 拒绝：code 与 header.d reason 均保留', async () => {
  transport.sendPB = (cmd, data, target, cb) => {
    cb({ pbAck: { header: { s: 2001, d: 'not_ready' }, shoppingCarBuy: null } });
    return true;
  };
  const ret = await netApi.sendPB(4203, {});
  assert.equal(ret.ok, false);
  assert.equal(ret.code, 2001);
  assert.equal(ret.reason, 'not_ready');
});

test('sendPB 门禁返回 false：立即 reject，不等待永不来的应答', async () => {
  transport.sendPB = () => false;
  await assert.rejects(netApi.sendPB(4203, {}), /SendPB \[4203\] failed/);
});

test('sendGuarded(sendPB) 门禁 false：归一 CODE_NOT_SENT 并触发 onError', async () => {
  transport.sendPB = () => false;
  let errors = 0;
  const ret = await netApi.sendGuarded(
    4203,
    {},
    {
      protocol: 'sendPB',
      onError() {
        errors++;
      },
    },
  );
  assert.equal(ret.ok, false);
  assert.equal(ret.code, -1);
  assert.equal(errors, 1);
});

test('sendGuarded 原生回调使用捕获的 target，并在扩展解析前执行', async () => {
  const target = { native: true };
  const order = [];
  transport.send = (cmd, data, gotTarget, cb) => {
    assert.equal(gotTarget, target);
    cb({ s: 0, d: '{"ok":1}' });
    return true;
  };
  const ret = await netApi.sendGuarded(
    315,
    {},
    {
      nativeTarget: target,
      nativeCallback(ret) {
        assert.equal(this, target);
        assert.equal(ret.s, 0);
        order.push('native');
      },
    },
  );
  order.push('parsed');
  assert.equal(ret.ok, true);
  assert.deepEqual(order, ['native', 'parsed']);
});

test('sendPBV2 原生回调异常被隔离，服务器成功应答仍正常归一', async () => {
  transport.sendPBV2 = (cmd, data, target, cb) => {
    cb({ pbAckV2: { header: { s: 0 }, data: { rewardInfos: [] } } });
    return true;
  };
  const ret = await netApi.sendGuarded(
    316,
    {},
    {
      protocol: 'sendPBV2',
      nativeTarget: {},
      nativeCallback() {
        throw new Error('native UI drift');
      },
    },
  );
  assert.equal(ret.ok, true);
  assert.deepEqual(ret.data, { rewardInfos: [] });
});
