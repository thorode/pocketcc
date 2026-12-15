// dashcam 端点收口：配置只留端口，旧完整 URL 仅接受 loopback 并取端口，外部主机回落默认。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const E = await import('../../extension/src/core/dashcam-endpoint.js');

test('normalizePort：合法端口透传，越界/非法回落 7391', () => {
  assert.equal(E.normalizePort(7391), 7391);
  assert.equal(E.normalizePort('8000'), 8000);
  assert.equal(E.normalizePort(0), 7391);
  assert.equal(E.normalizePort(65536), 7391);
  assert.equal(E.normalizePort('abc'), 7391);
});

test('portFromConfig：优先 port，旧 URL 只认 loopback，外部主机绝不外带', () => {
  assert.equal(E.portFromConfig({ port: 8123 }, 'ingestUrl'), 8123);
  assert.equal(E.portFromConfig({ ingestUrl: 'http://127.0.0.1:9000/ingest' }, 'ingestUrl'), 9000);
  assert.equal(E.portFromConfig({ logUrl: 'http://localhost:9001/log' }, 'logUrl'), 9001);
  assert.equal(E.portFromConfig({ ingestUrl: 'https://evil.example/x' }, 'ingestUrl'), 7391);
  assert.equal(E.portFromConfig({ ingestUrl: 'http://10.0.0.8:9000/x' }, 'ingestUrl'), 7391);
  assert.equal(E.portFromConfig({}, 'ingestUrl'), 7391);
});

test('portFromUrl：仅 loopback 提取端口，外部/非法返回 null', () => {
  assert.equal(E.portFromUrl('http://127.0.0.1:9000/ingest'), 9000);
  assert.equal(E.portFromUrl('http://localhost/log'), 7391);
  assert.equal(E.portFromUrl('https://evil.example:9000/ingest'), null);
  assert.equal(E.portFromUrl('not a url'), null);
  assert.equal(E.portFromUrl(null), null);
});

test('loopbackUrl：主机与路径固定，端口经归一', () => {
  assert.equal(E.loopbackUrl(7391, 'ingest'), 'http://127.0.0.1:7391/ingest');
  assert.equal(E.loopbackUrl(9999, 'log'), 'http://127.0.0.1:9999/log');
  assert.equal(E.loopbackUrl('bad', 'ingest'), 'http://127.0.0.1:7391/ingest');
});
