// postMessage 安全边界单测：
//   1. dashcam URL 只认本地接收器两个端点，页面消息不能再把录制内容 POST 到任意地址；
//   2. 通用 storage 代理不得写入升级三键，否则页面脚本可伪造缓存正文，刷新后被主程序当配置应用；
//   3. 升级缓存缺 hmac 时拒绝作为可应用正文，堵住老缓存/外部写坏留下的未签名配置。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const KEY = 'pcc-update-key-for-test';
globalThis.__UPDATE_KEY__ = KEY;
globalThis.__OSS_BASE__ = 'https://pcc.example.test/ext/';

const U = await import('../../extension/src/core/update.js');

/**
 * 读扩展源码（文本断言用）
 * @param {string} rel 相对 extension/src 的路径
 * @returns {string}
 */
function src(rel) {
  return readFileSync(new URL(`../../extension/src/${rel}`, import.meta.url), 'utf8');
}

test('dashcam URL 白名单：只放行 127.0.0.1/localhost:7391 的 /ingest 与 /log', () => {
  assert.equal(U.assertDashcamUrl('http://127.0.0.1:7391/ingest', 'ingest'), true);
  assert.equal(U.assertDashcamUrl('http://localhost:7391/log?x=1', 'log'), true);
  assert.equal(U.assertDashcamUrl('http://localhost/log', 'log'), true);
  assert.equal(U.assertDashcamUrl('http://127.0.0.1:7391/log', 'ingest'), false);
  assert.equal(U.assertDashcamUrl('http://127.0.0.1:7391/ingest/extra', 'ingest'), false);
  assert.equal(U.assertDashcamUrl('http://127.0.0.1:1234/ingest', 'ingest'), false);
  assert.equal(U.assertDashcamUrl('http://evil.test/ingest', 'ingest'), false);
  assert.equal(U.assertDashcamUrl('https://127.0.0.1:7391/ingest', 'ingest'), false);
  assert.equal(U.assertDashcamUrl('http://user@127.0.0.1:7391/ingest', 'ingest'), false);
  assert.equal(U.assertDashcamUrl('javascript:alert(1)', 'ingest'), false);
  assert.equal(U.assertDashcamUrl('', 'ingest'), false);
});

test('background：flush 消息按类型分别校验 /ingest 与 /log', () => {
  const bg = src('background.js');
  assert.ok(
    bg.includes("const task = msg.type === 'dashcam-flush' ? ingest(msg) : ingestLog(msg);"),
    '报文/日志未分流到各自白名单',
  );
  assert.ok(bg.includes('assertDashcamUrl(url, kind)'), 'postDashcam 未校验 URL');
  assert.ok(bg.includes("'ingest',"), '报文未指定 ingest 白名单类型');
  assert.ok(bg.includes("'log',"), '日志未指定 log 白名单类型');
});

test('bridge：通用 storage 代理拒绝写入升级三键', () => {
  const bridge = src('bridge.js');
  assert.ok(bridge.includes('canWriteStorageKey(key)'), 'set/remove 未走升级键保护');
  assert.ok(bridge.includes('k !== CACHE_KEY'), '升级缓存键未列入黑名单');
  assert.ok(bridge.includes('k !== STATE_KEY'), '升级状态键未列入黑名单');
  assert.ok(bridge.includes('k !== PREF_KEY'), '升级偏好键未列入黑名单');
  assert.ok(bridge.includes("!k.startsWith('pccupd:')"), '未覆盖非正式通道的 pccupd.* 键');
});

test('background：缓存应用前重新验签，缺 hmac 一律拒绝', () => {
  const bg = src('background.js');
  assert.ok(bg.includes('await verifyCached(loaded)'), '读缓存时未重新验签');
  assert.ok(bg.includes("verifyIntegrity(rec.text, rec.sha256 || '', rec.hmac || '')"));
  assert.ok(bg.includes('cached.hmac = tags.hmac'), '下载落盘未保存 hmac，执行前无法复验');
});
