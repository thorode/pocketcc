// 运行环境判据（安卓 App / 浏览器扩展）：同一个远程体 bundle 跑两种宿主，面板要能说清
// 「壳」从哪来——安卓的壳随 APK 冻结（换壳走 APK），扩展的壳可单独替换（shell.json / 内置提醒）。
// 并且 1.0.0 壳的内置提醒只对扩展宿主生效：安卓旧 APK 弹「解压替换扩展目录」是错误指引。
// 与 update-display.test.js 同范式（零 DOM 桩 + 动态 import），但按快照通道构建：内置提醒常量只在 snapshot 非空。
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'UTC';
globalThis.__PCC_VERSION__ = '1.0.1';
globalThis.__PCC_CHANNEL__ = 'snapshot';
globalThis.__OSS_BASE__ = 'https://pcc.example.test/ext/snapshot/';
globalThis.__UPDATE_PUBKEY__ = 'test-pubkey-for-configured';

globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const { buildUpdateBanner, buildUpdateSys, updateBannerView } =
  await import('../../../extension/src/core/ui/panel.js');
const { hostKind } = await import('../../../extension/src/core/host.js');

/**
 * 合成「1.0.0 壳、远程体已是最新」快照：横幅只剩内置提醒这一支可开口。
 * @returns {object}
 */
function snap() {
  return {
    state: 'uptodate',
    reason: 'same',
    runningVer: '1.0.1',
    runningFrom: 'cache',
    runningSha: '11aa22bb33cc44dd55ee66ff77aa88bb99cc00dd11ee22ff33aa44bb55cc66dd',
    readyVer: '1.0.1',
    readySha: '9f2c1b7ad4e80635f1cc07e2b83a4d6e5f70a9c1b2d3e4f506172839a0b1c2d3',
    pendingId: '',
    checkedAt: 0,
    failCount: 0,
    lastErr: '',
    notes: '',
    shellVer: '1.0.0',
    autoCheck: true,
    dismissedId: '',
    blockedId: '',
    fuseTripped: false,
    revoked: false,
  };
}

test('hostKind：没有 __pccNative 就是浏览器扩展（扩展任何页面都不注入它）', () => {
  assert.equal(hostKind(), 'ext');
  // 安卓宿主由 MainActivity.addJavascriptInterface(bridge, "__pccNative") 注入
  globalThis.window.__pccNative = {};
  assert.equal(hostKind(), 'android');
  delete globalThis.window.__pccNative;
  assert.equal(hostKind(), 'ext');
});

test('扩展宿主：内置提醒照常开口，系统卡写明浏览器扩展', () => {
  const v = updateBannerView(snap());
  assert.equal(v.tone, 'warn');
  assert.match(v.text, /扩展壳 v1\.0\.1 可更新/);
  assert.ok(buildUpdateBanner(snap()).includes('pc-upd-remind'));
  const sys = buildUpdateSys(snap(), {});
  assert.ok(sys.includes('运行环境'), sys);
  assert.ok(sys.includes('浏览器扩展'), sys);
  assert.match(sys, /壳 v1\.0\.0 · 可升 v1\.0\.1/);
  assert.ok(sys.includes('pc-upd-remind'), sys);
});

test('安卓宿主：同号壳不弹扩展换壳提醒（更新走 APK），版本读数标注（安卓）', () => {
  globalThis.window.__pccNative = {};
  assert.equal(updateBannerView(snap()), null, '安卓旧壳不该被引去换扩展目录');
  assert.equal(buildUpdateBanner(snap()), '');
  const sys = buildUpdateSys(snap(), {});
  assert.ok(sys.includes('安卓 App'), sys);
  assert.match(sys, /壳 v1\.0\.0（安卓）/, '报障时一眼分清是 APK 里的壳');
  assert.ok(!sys.includes('可升'), sys);
  assert.ok(!sys.includes('pc-upd-remind'), sys);
  delete globalThis.window.__pccNative;
});
