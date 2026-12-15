// token 脱敏：结构化键、JSON 文本、raw.d 的 JSON-in-string、printf 拼入的 token= 都要覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const R = await import('../../extension/src/core/redact.js');

test('isSensitiveKey：忽略大小写与分隔符，非凭证键不误伤', () => {
  assert.equal(R.isSensitiveKey('serverInfoToken'), true);
  assert.equal(R.isSensitiveKey('access_token'), true);
  assert.equal(R.isSensitiveKey('Authorization'), true);
  assert.equal(R.isSensitiveKey('watchToken'), true);
  assert.equal(R.isSensitiveKey('csrf-token'), true);
  assert.equal(R.isSensitiveKey('tokenHash'), false);
  assert.equal(R.isSensitiveKey('tokenExpire'), false);
  assert.equal(R.isSensitiveKey('word'), false);
});

test('redactJsonText：普通 JSON、转义 JSON 与裸 token= 都替换为 ***', () => {
  assert.equal(R.redactJsonText('{"serverInfoToken":"ABC"}'), '{"serverInfoToken":"***"}');
  assert.equal(R.redactJsonText('{"watchToken":"ABC"}'), '{"watchToken":"***"}');
  assert.equal(
    R.redactJsonText('{"raw":"{\\"serverInfoToken\\":\\"ABC\\"}"}'),
    '{"raw":"{\\"serverInfoToken\\":\\"***\\"}"}',
  );
  assert.equal(R.redactJsonText('token=eyJhbGciOiJIUzI1NiJ9 rest'), 'token=*** rest');
  assert.equal(
    R.redactJsonText('authorization: Bearer eyJhbGciOiJIUzI1NiJ9'),
    'authorization: Bearer ***',
  );
  assert.equal(R.redactJsonText('token=short'), 'token=short');
  assert.equal(R.redactJsonText('plain text'), 'plain text');
  assert.equal(
    R.redactJsonText('{"serverInfoToken":"A"}\\n{"serverInfoToken":"B"}'),
    '{"serverInfoToken":"***"}\\n{"serverInfoToken":"***"}',
  );
});

test('redactForLog：深拷贝并替换嵌套键，原对象不被改写', () => {
  const src = { serverInfoToken: 'ABC', nested: { access_token: 'X', ok: 1 } };
  const out = R.redactForLog(src);
  assert.deepEqual(out, { serverInfoToken: '***', nested: { access_token: '***', ok: 1 } });
  assert.equal(src.serverInfoToken, 'ABC');
  assert.notEqual(out, src);
});

test('redactForLog：循环引用不抛且保留非敏感结构', () => {
  const a = { token: 'ABC', ok: 1 };
  a.self = a;
  const out = R.redactForLog(a);
  assert.equal(out.token, '***');
  assert.equal(out.ok, 1);
  assert.equal(out.self, '[circular]');
});
