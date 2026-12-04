// 口袋控制中心 — 远程体验签公钥（update-keys）。
// 公钥非机密：它只能验证签名，不能生成签名，入库是为了让构建端与两端客户端共用同一份常量。
// 私钥只在发布端，文件为仓库根的 `.update-sign-key.pem`（gitignore，绝不入库、绝不进客户端）。
// 生成/轮换：node scripts/gen-update-sign-key.mjs（轮换加 --force；换钥后必须随新壳一起发布，
// 旧壳内置的是旧公钥，对新清单会恒定验签失败）。
//
// 算法：ECDSA P-256 + SHA-256（WebView 110 / MV3 service worker 均原生支持；Ed25519 在 WebView 110 不可用）。
// 签名对象：`${ver}\n${sha256}` 的 UTF-8 字节；签名格式：IEEE P1363（r||s，64 字节）的 base64。

/** @type {string} 测试/构建期覆盖（正常构建不注入，取下方文件常量；单测靠它注入临时密钥对） */
const OVERRIDE = typeof __UPDATE_PUBKEY__ === 'string' ? __UPDATE_PUBKEY__ : '';

/** @type {string} ECDSA P-256 公钥（SPKI DER 的 base64；空串 = 未生成密钥，构建期 fail-fast） */
export const UPDATE_PUBKEY_SPKI =
  OVERRIDE ||
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMoYn7kd8wsQoqN6x+x6Y9/jRYRjIIlWrJwEjgAH1CaawFnVXuj6CJaBjyZY6YlsQPcf9p6PO/5BIPg2gIdi9jg==';

/** @type {string} 清单里 sigAlg 字段的标准写法（写进 latest.json，便于将来算法轮换时判别） */
export const UPDATE_SIG_ALG = 'ecdsa-p256-sha256';
