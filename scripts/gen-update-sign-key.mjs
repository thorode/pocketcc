// 远程体验签密钥对生成（仅开发机，零第三方依赖）：
//   node scripts/gen-update-sign-key.mjs           # 首次生成
//   node scripts/gen-update-sign-key.mjs --force   # 轮换（会让所有已分发的新壳对旧清单验签失败，慎用）
// 产物：
//   ① 私钥 → 仓库根 `.update-sign-key.pem`（PKCS#8 PEM，gitignore；只给 publish-oss 签名用，绝不进客户端）
//   ② 公钥 → extension/src/core/update-keys.js 的 UPDATE_PUBKEY_SPKI（SPKI DER base64，入库随壳分发）
// 算法：ECDSA P-256；签名在 publish-oss.mjs 里以 IEEE P1363 格式产出，与客户端 WebCrypto 对齐。
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** @type {string} 仓库根目录（带尾斜杠） */
const root = fileURLToPath(new URL('../', import.meta.url))
  .replace(/\\/g, '/')
  .replace(/[^/]*$/, '');
const keyFile = `${root}.update-sign-key.pem`;
const pubFile = `${root}extension/src/core/update-keys.js`;
const force = process.argv.includes('--force');

if (existsSync(keyFile) && !force) {
  console.error(
    `[gen-key] 私钥已存在：${keyFile}\n` +
      '  它已与已分发的新壳绑定，重新生成会让这些壳对任意新清单一律验签失败。\n' +
      '  确要轮换请加 --force，并记住：新公钥必须随「新壳」一起发出去，旧壳救不回来。',
  );
  process.exit(1);
}

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

writeFileSync(keyFile, pem, { mode: 0o600 });

const src = readFileSync(pubFile, 'utf8');
const next = src.replace(
  /(export const UPDATE_PUBKEY_SPKI = OVERRIDE \|\| ')[^']*(')/,
  (_, head, tail) => `${head}${spki}${tail}`,
);
if (next === src && !src.includes(`'${spki}'`)) {
  console.error(`[gen-key] 写公钥失败：${pubFile} 里找不到 UPDATE_PUBKEY_SPKI 常量`);
  process.exit(1);
}
writeFileSync(pubFile, next);

/** @type {string} 公钥指纹：比对「发布端私钥」与「客户端内置公钥」是否同一对，出问题先看这 16 位 */
const fp = createHash('sha256').update(spki).digest('hex').slice(0, 16);
console.log(
  [
    '[gen-key] 密钥对已生成（ECDSA P-256）',
    `  私钥 → ${keyFile}（勿入库、勿进客户端；丢了只能换钥并随新壳重发）`,
    `  公钥 → ${pubFile.replace(root, '')}`,
    `  指纹 → ${fp}`,
    '',
    '  下一步：npm run publish:snapshot 会同时产出 hmac（兼容旧壳）与 sig（新壳验签）。',
    '  纪律：先发带 sig 的清单，再发内置公钥的新壳；顺序反了，新壳会拒绝所有新清单。',
  ].join('\n'),
);
