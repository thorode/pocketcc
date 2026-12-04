// 生成本机正式签名材料（只跑一次）：
//   mobile/android/keystore/pocketcc-release.jks  +  mobile/android/keystore.properties
// 两者都已 gitignore；密码随机生成、只写入本地 properties，不打印到终端。
// 丢失 keystore 后无法覆盖安装旧包，务必自行备份（脚本结束会打印指纹便于对账）。
//
// 用法：node scripts/init-release-key.mjs

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const androidDir = resolve(here, '..', 'android');
const keystoreDir = resolve(androidDir, 'keystore');
const keystoreFile = resolve(keystoreDir, 'pocketcc-release.jks');
const propsFile = resolve(androidDir, 'keystore.properties');
const alias = 'pocketcc';

if (existsSync(keystoreFile) || existsSync(propsFile)) {
  console.error('[key] 已存在签名材料，拒绝覆盖：');
  console.error(`[key]   ${keystoreFile}`);
  console.error(`[key]   ${propsFile}`);
  console.error('[key] 如需换签名，请先自行备份并手动移除两者。');
  process.exit(1);
}

/**
 * 定位 keytool：JAVA_HOME > Android Studio 自带 JBR > PATH。
 * @returns {string|null} 可执行路径
 */
function findKeytool() {
  const exe = process.platform === 'win32' ? 'keytool.exe' : 'keytool';
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(resolve(process.env.JAVA_HOME, 'bin', exe));
  candidates.push('C:/Program Files/Android/Android Studio/jbr/bin/keytool.exe');
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  const probe = spawnSync('keytool', ['-help'], { stdio: 'ignore', shell: true });
  return probe.status === 0 ? 'keytool' : null;
}

const keytool = findKeytool();
if (!keytool) {
  console.error('[key] 找不到 keytool：请设置 JAVA_HOME，或安装 Android Studio。');
  process.exit(1);
}

// base64url 只含 [A-Za-z0-9_-]，避免 shell/properties 转义问题
const password = randomBytes(24).toString('base64url');
mkdirSync(keystoreDir, { recursive: true });

const dname = 'CN=PocketCC, OU=Mobile, O=PocketCC, L=Beijing, ST=Beijing, C=CN';
const gen = spawnSync(
  keytool,
  [
    '-genkeypair',
    '-v',
    '-keystore',
    keystoreFile,
    '-alias',
    alias,
    '-keyalg',
    'RSA',
    '-keysize',
    '2048',
    '-validity',
    '10000',
    '-storepass',
    password,
    '-keypass',
    password,
    '-dname',
    dname,
  ],
  { stdio: 'inherit' },
);
if (gen.status !== 0) {
  console.error('[key] keytool 生成失败');
  process.exit(gen.status || 1);
}

writeFileSync(
  propsFile,
  [
    '# 本机正式签名材料（gitignored）：丢失后无法覆盖安装旧包，务必离线备份 .jks 与本文件。',
    'storeFile=keystore/pocketcc-release.jks',
    `storePassword=${password}`,
    `keyAlias=${alias}`,
    `keyPassword=${password}`,
    '',
  ].join('\n'),
  { encoding: 'utf8', mode: 0o600 },
);

const list = spawnSync(
  keytool,
  ['-list', '-v', '-keystore', keystoreFile, '-storepass', password],
  {
    encoding: 'utf8',
  },
);
const sha = (list.stdout || '')
  .split(/\r?\n/)
  .find((line) => line.includes('SHA256:'))
  ?.trim();

console.log('[key] 已生成：');
console.log(`[key]   keystore : ${keystoreFile}`);
console.log(`[key]   props    : ${propsFile}`);
console.log(`[key]   alias    : ${alias}`);
if (sha) console.log(`[key]   ${sha}`);
console.log('[key] 请备份 keystore/ 与 keystore.properties（不要提交到仓库）。');
