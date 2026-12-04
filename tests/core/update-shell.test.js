// 壳更新提醒（shell.json）的判据离线单测：清单解析/生成对偶、更新判据、清单地址与下载路径纪律。
// update.js 顶层把构建期 define 读成模块常量，故须先备好全局桩再动态 import（与 update-policy.test.js 同款写法）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.__PCC_VERSION__ = '1.0.1';
globalThis.__OSS_BASE__ = 'https://pcc.example.test/ext/';
globalThis.__UPDATE_PUBKEY__ = 'test-pubkey-for-configured';

const U = await import('../../extension/src/core/update.js');

test('壳清单常量：固定文件名与 12h 软闸', () => {
  assert.equal(U.SHELL_FILE, 'shell.json');
  assert.equal(U.SHELL_CHECK_INTERVAL_MS, 12 * 60 * 60 * 1000);
});

test('parseShell/makeShell：生产消费对偶，往返不丢字段', () => {
  const raw = {
    latest: '1.0.2',
    id: 'ABC123DEF456',
    file: 'pocketcc-extension-1.0.2.zip',
    sha256: 'ABCDEF0123',
    size: 412345,
    notes: '壳更新：修正任务栏图标对齐',
    publishedAt: '2026-12-02T00:00:00.000Z',
  };
  const made = U.makeShell(raw);
  assert.equal(made.id, 'abc123def456', '壳身份统一小写');
  assert.equal(made.sha256, 'abcdef0123', '摘要统一小写');
  assert.deepEqual(U.parseShell(JSON.stringify(made)), made);
});

test('parseShell：缺 latest/file 或坏 JSON 一律回 null（绝不抛）', () => {
  assert.equal(U.parseShell('not json'), null);
  assert.equal(U.parseShell(null), null);
  assert.equal(U.parseShell({ latest: '', file: 'x.zip' }), null);
  assert.equal(U.parseShell({ latest: '1.0.2', file: '' }), null);
  assert.deepEqual(U.parseShell({ latest: '1.0.2', file: 'x.zip' }), {
    latest: '1.0.2',
    id: '',
    file: 'x.zip',
    sha256: '',
    size: 0,
    notes: '',
    publishedAt: '',
  });
});

test('parseShell：size 非法归 0，sha256 大小写归一', () => {
  const s = U.parseShell({ latest: '1', file: 'a.zip', size: 'abc', sha256: 'AAFF' });
  assert.equal(s.size, 0);
  assert.equal(s.sha256, 'aaff');
});

test('shellUpdateView：远端更高才提示，同版/更旧/缺件一律 null', () => {
  const base = {
    shellVer: '1.0.0',
    shellLatest: '1.0.2',
    shellFile: 'pocketcc-extension-1.0.2.zip',
    shellNotes: '说明',
  };
  assert.deepEqual(U.shellUpdateView(base), {
    ver: '1.0.2',
    file: 'pocketcc-extension-1.0.2.zip',
    notes: '说明',
  });
  assert.equal(U.shellUpdateView({ ...base, shellLatest: '1.0.0' }), null);
  assert.equal(U.shellUpdateView({ ...base, shellLatest: '0.9.9' }), null);
  assert.equal(U.shellUpdateView({ ...base, shellFile: '' }), null);
  assert.equal(U.shellUpdateView({}), null);
});

test('shellUpdateView（release 口径）：只比版本号，同号换包也不提示；身份串不带摘要', () => {
  const base = {
    shellVer: '1.0.1',
    shellId: '03b39054aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab',
    shellLatest: '1.0.1',
    shellLatestId: 'aa11bb22bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    shellFile: 'pocketcc-extension-1.0.1.zip',
  };
  assert.equal(U.shellUpdateView(base), null, '正式通道同号即同一份，重发靠抬号表达');
  const up = U.shellUpdateView({
    ...base,
    shellLatest: '1.0.2',
    shellLatestId: base.shellLatestId,
  });
  assert.equal(up.ver, '1.0.2', '正式通道 ver 就是版本号，摘要不进身份串');
});

test('shellUrl：基址取壳内常量，带防缓存时间戳；未配置基址回空串', () => {
  assert.equal(
    U.shellUrl(1700000000000),
    'https://pcc.example.test/ext/shell.json?_t=1700000000000',
  );
  assert.equal(U.shellUrl(1, ''), '');
  assert.equal(U.shellUrl(1, 'https://other.test/x/'), 'https://other.test/x/shell.json?_t=1');
});

test('清单里的 file 过不了 assertUrl 时：提示仍成立，下载地址在点击时回空', () => {
  const v = U.shellUpdateView({
    shellVer: '1.0.0',
    shellLatest: '2.0.0',
    shellFile: 'https://evil.example/x.zip',
  });
  assert.ok(v, '清单本身能提示（渲染层不依赖基址）');
  assert.equal(U.assertUrl(v.file), '', '拼地址时被相对路径纪律拒绝');
});
