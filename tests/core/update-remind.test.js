// 1.0.0 壳内置升级提醒的离线单测：只提醒不阻断、纯版本号比较、地址拼接走相对路径纪律。
// update.js 顶层把构建期 define 读成模块常量，故须先备好全局桩再动态 import（与 update-shell.test.js 同款写法）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.__PCC_VERSION__ = '1.0.1';
globalThis.__PCC_CHANNEL__ = 'snapshot';
globalThis.__OSS_BASE__ = 'https://pcc.example.test/ext/snapshot/';
globalThis.__UPDATE_PUBKEY__ = 'test-pubkey-for-configured';

const U = await import('../../extension/src/core/update.js');
const R = await import('../../extension/src/core/shell-remind.js');

const target = { ver: '1.0.1', file: 'pocketcc-extension-1.0.1-e61e2d96.zip', notes: '' };

test('SHELL_REMIND：snapshot 构建指向 1.0.1 快照壳安装包', () => {
  assert.equal(R.SHELL_REMIND.ver, '1.0.1');
  assert.equal(R.SHELL_REMIND.file, 'pocketcc-extension-1.0.1-e61e2d96.zip');
});

test('shellRemindView：1.0.0 壳提醒，拼出本通道下载地址', () => {
  assert.deepEqual(U.shellRemindView({ shellVer: '1.0.0', target }), {
    ver: '1.0.1',
    url: 'https://pcc.example.test/ext/snapshot/pocketcc-extension-1.0.1-e61e2d96.zip',
    notes: '',
  });
});

test('shellRemindView：1.0.1 起由 shell.json 接管，达标/更高版本不提醒', () => {
  assert.equal(U.shellRemindView({ shellVer: '1.0.1', target }), null);
  assert.equal(U.shellRemindView({ shellVer: '1.0.2', target }), null);
  assert.equal(U.shellRemindView({ shellVer: '', target }), null, '壳版本未知时不猜');
});

test('shellRemindView：目标缺失或坏 file 的边界', () => {
  assert.equal(U.shellRemindView({ shellVer: '1.0.0', target: null }), null);
  assert.equal(U.shellRemindView({ shellVer: '1.0.0', target: { ver: '', file: 'x.zip' } }), null);
  assert.equal(U.shellRemindView({ shellVer: '1.0.0', target: { ver: '1.0.1', file: '' } }), null);
  const bad = U.shellRemindView({
    shellVer: '1.0.0',
    target: { ver: '1.0.1', file: 'https://evil/x.zip' },
  });
  assert.ok(bad, '提示本身仍成立');
  assert.equal(bad.url, '', '绝对地址被相对路径纪律拒绝');
});

test('shellRemindView：base 可注入，基址不可用时 url 回空串', () => {
  const v = U.shellRemindView({ shellVer: '1.0.0', target, base: 'https://other.test/x/' });
  assert.equal(v.url, 'https://other.test/x/pocketcc-extension-1.0.1-e61e2d96.zip');
  assert.equal(U.shellRemindView({ shellVer: '1.0.0', target, base: '' }).url, '');
});
