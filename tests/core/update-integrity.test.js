// 完整性「两侧同口径」单测：构建侧 node:crypto 与运行侧 crypto.subtle 必须逐字节同结果。
// 发布脚本算出的 sha256 / ECDSA 签名若在客户端算成另一种结果，验签会恒定失败（远程通道形同虚设）；
// 签名必须用 IEEE P1363（Node 默认 DER 会验不过），签名对象是 `${ver}\n${sha256}`。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';

const KEY = 'pcc-update-key-for-test';
globalThis.__OSS_BASE__ = 'https://pcc.example.test/ext/';

// 签名对拍用临时密钥对：测试自足，不依赖仓库根是否已生成真实密钥；
// update-keys.js 支持 __UPDATE_PUBKEY__ 覆盖，故须在 import 前备好。
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PRIVATE_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const PUBLIC_SPKI = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
globalThis.__UPDATE_PUBKEY__ = PUBLIC_SPKI;

const U = await import('../../extension/src/core/update.js');
const OTHER_PEM = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
  type: 'pkcs8',
  format: 'pem',
});

/**
 * 构建侧 SHA-256 口径（发布脚本同款实现）
 * @param {string} text 正文
 * @returns {string} 小写 hex
 */
function buildSha(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 构建侧 HMAC-SHA256 口径（发布脚本同款实现，仅供旧壳兼容字段）
 * @param {string} text 正文
 * @param {string} key 密钥
 * @returns {string} 小写 hex
 */
function buildMac(text, key) {
  return createHmac('sha256', key).update(text, 'utf8').digest('hex');
}

/**
 * 构建侧签名口径（发布脚本同款实现：IEEE P1363 + base64）
 * @param {string} ver 版本号
 * @param {string} sha256 正文摘要
 * @param {string} [pem] 私钥
 * @returns {string} 签名 base64
 */
function buildSig(ver, sha256, pem = PRIVATE_PEM) {
  return sign('sha256', Buffer.from(`${ver}\n${sha256}`, 'utf8'), {
    key: pem,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
}

/** @type {string[]} 覆盖多字节、代理对与跨 64KB 分块的样本 */
const SAMPLES = [
  'hello',
  '{"cmd":10912,"ok":true}',
  '口袋控制中心由晚风开发并免费分享',
  'emoji 🎯 surrogate pair 探针',
  'x'.repeat(70000),
  '',
];

test('SHA-256：构建侧与运行侧对同一正文逐样本同结果', async () => {
  for (const text of SAMPLES) {
    assert.equal(await U.digestHex(text), buildSha(text), `摘要不一致: ${text.slice(0, 20)}`);
  }
});

test('HMAC-SHA256：构建侧与运行侧对同一正文逐样本同结果（仅旧壳兼容字段）', async () => {
  for (const text of SAMPLES) {
    assert.equal(await U.hmacHex(text, KEY), buildMac(text, KEY));
  }
  // 密钥不同则摘要不同（防「密钥没生效」这类静默退化）
  assert.notEqual(await U.hmacHex('abc', KEY), await U.hmacHex('abc', 'other-key'));
});

test('verifySignature：Node 签、客户端 WebCrypto 验，逐样本同结果', async () => {
  for (const text of SAMPLES) {
    const sha = buildSha(text);
    const sig = buildSig('1.5.0', sha);
    assert.equal(await U.verifySignature('1.5.0', sha, sig, PUBLIC_SPKI), true);
  }
});

test('verifySignature：版本号/摘要/公钥任一被换即验不过', async () => {
  const sha = buildSha('正文');
  const sig = buildSig('1.5.0', sha);
  assert.equal(await U.verifySignature('1.5.1', sha, sig, PUBLIC_SPKI), false, '版本号进签名');
  assert.equal(await U.verifySignature('1.5.0', buildSha('别的正文'), sig, PUBLIC_SPKI), false);
  const otherSpki = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64');
  assert.equal(await U.verifySignature('1.5.0', sha, sig, otherSpki), false, '换公钥即验不过');
  assert.equal(await U.verifySignature('1.5.0', sha, '', PUBLIC_SPKI), false, '空签名直接拒');
});

test('verifyIntegrity：摘要 + 签名双验通过回正文摘要', async () => {
  const text = 'pocketcc remote bundle 正文';
  const sha = buildSha(text);
  const r = await U.verifyIntegrity(
    text,
    '1.5.0',
    { sha256: sha, hmac: buildMac(text, KEY), sig: buildSig('1.5.0', sha) },
    PUBLIC_SPKI,
  );
  assert.deepEqual(r, { ok: true, reason: '', sha256: sha });
});

test('verifyIntegrity：篡改正文/换签名/缺标记一律拒，且不再回落 HMAC', async () => {
  const text = '原始正文';
  const sha = buildSha(text);
  const sig = buildSig('1.5.0', sha);
  const hmac = buildMac(text, KEY);

  const tampered = await U.verifyIntegrity(
    text + ' ',
    '1.5.0',
    { sha256: sha, sig: sig },
    PUBLIC_SPKI,
  );
  assert.equal(tampered.ok, false);
  assert.equal(tampered.reason, 'sha-mismatch');
  assert.notEqual(tampered.sha256, sha); // 回实际摘要，便于日志定位

  const forged = await U.verifyIntegrity(
    text,
    '1.5.0',
    { sha256: sha, sig: buildSig('1.5.0', sha, OTHER_PEM) },
    PUBLIC_SPKI,
  );
  assert.equal(forged.reason, 'sig-mismatch');

  // 只有 hmac 没有 sig：新壳不回落，直接拒（清单必须由新版发布脚本双写）
  const legacy = await U.verifyIntegrity(text, '1.5.0', { sha256: sha, hmac: hmac }, PUBLIC_SPKI);
  assert.equal(legacy.reason, 'no-sig');

  assert.equal(
    (await U.verifyIntegrity(text, '1.5.0', { sig: sig }, PUBLIC_SPKI)).reason,
    'no-tag',
  );
  assert.equal(
    (await U.verifyIntegrity(text, '1.5.0', { sha256: sha, sig: sig }, '')).reason,
    'no-key',
  );
});

test('verifyIntegrity：摘要大小写不敏感（清单里写大写也应通过）', async () => {
  const text = 'mixed case tag';
  const sha = buildSha(text);
  const ok = await U.verifyIntegrity(
    text,
    '1.5.0',
    { sha256: sha.toUpperCase(), sig: buildSig('1.5.0', sha) },
    PUBLIC_SPKI,
  );
  assert.equal(ok.ok, true);
});

test('verifyCachedBundle：v2 记录重验通过；旧记录/缺签名/篡改正文一律不可执行', async () => {
  const text = 'console.info("bundle")';
  const sha = buildSha(text);
  const good = {
    v: U.CACHE_SCHEMA,
    ver: '1.5.0',
    text,
    sha256: sha,
    sig: buildSig('1.5.0', sha),
  };
  assert.equal((await U.verifyCachedBundle(good)).ok, true);

  const legacy = { ...good, v: 1 };
  assert.equal((await U.verifyCachedBundle(legacy)).reason, 'legacy-cache');

  const noSig = { ...good, sig: '' };
  assert.equal((await U.verifyCachedBundle(noSig)).reason, 'no-sig');

  const tampered = { ...good, text: text + '\n// injected' };
  assert.equal((await U.verifyCachedBundle(tampered)).reason, 'sha-mismatch');

  assert.equal((await U.verifyCachedBundle(null)).reason, 'empty');
});
