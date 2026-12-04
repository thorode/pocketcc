// 手机壳资产构建：① 按目标通道重建 extension/dist（保证壳产物与 bridge 同通道）；
// ② 打包 bridge-mobile.js → assets/pcc/；③ 从 extension/dist 同步壳产物；
// ④ 写 build-info.json（版本/通道/升级基址）供 shim 与壳同口径。
// 主程序（remote.js）固定随 APK 打包，OSS 只下发 JSON 配置，绝不下发可执行 JS。
// 通道必须与扩展本次构建一致：bridge 的 NS 由 __PCC_CHANNEL__ 派生，错通道会让 postMessage 协议静默失配，
// 所以这里不信任「现有 dist 恰好是目标通道」，而是自己驱动一次扩展构建。
// 远程升级（--channel=snapshot|release）只靠内置的验签公钥：客户端不含任何签名密钥，
// 配置必须通过「sha256 比对 + ECDSA P-256 验签」才写缓存并应用（伪造配置一律拒绝）。
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPDATE_PUBKEY_SPKI } from '../../extension/src/core/update-keys.js';

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, '..');
const repoRoot = resolve(mobileRoot, '..');
const distDir = resolve(repoRoot, 'extension', 'dist');
const outDir = resolve(mobileRoot, 'android', 'app', 'src', 'main', 'assets', 'pcc');

/** @type {string[]} 从 extension/dist 原样同步的本地产物（page-boot 在 App 内不需要） */
const SHELL_ARTIFACTS = ['anti-throttle.js', 'remote.js'];

/**
 * 读取 --name=value 形式的构建参数。
 * @param {string} name 参数名（不含 --）
 * @returns {string|undefined} 未提供时返回 undefined
 */
function argVal(name) {
  const p = process.argv.find((a) => a.startsWith(`--${name}=`));
  return p === undefined ? undefined : p.slice(2 + name.length + 1);
}

/**
 * 读扩展本次构建的通道 / 升级基址 / 版本。
 * esbuild.config.mjs 的 --print-update-config 是纯读取模式：不写盘、不构建，只回一行 JSON。
 * @param {'dev'|'snapshot'|'release'} channel 目标通道
 * @returns {{version:string, channel:string, ossBase:string, pubkeyConfigured:boolean}}
 */
function extensionConfig(channel) {
  const r = spawnSync(
    process.execPath,
    ['esbuild.config.mjs', '--print-update-config', `--channel=${channel}`],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  if (r.status !== 0) {
    throw new Error(`读取扩展构建配置失败：${r.stderr || r.stdout || 'unknown error'}`);
  }
  const line = String(r.stdout || '')
    .trim()
    .split('\n')
    .pop();
  try {
    return JSON.parse(line);
  } catch (e) {
    throw new Error(`无法解析扩展构建配置输出：${line}`, { cause: e });
  }
}

/**
 * 解析 esbuild 模块：优先本工程 node_modules，缺失时回落到仓库根的（根已有 esbuild 即可跑通）。
 * @returns {Promise<typeof import('esbuild')>}
 */
async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    // 本工程未 npm install：复用根 devDependencies 的 esbuild，避免为一次打包装第二份
    return createRequire(resolve(repoRoot, 'package.json'))('esbuild');
  }
}

/** @type {'dev'|'snapshot'|'release'} 手机壳目标通道（缺省 dev，与扩展一致） */
const channel = (function pickChannel() {
  const c = String(argVal('channel') ?? 'dev').trim();
  if (c !== 'dev' && c !== 'snapshot' && c !== 'release') {
    console.error(`[mobile] --channel 只认 dev / snapshot / release，收到「${c}」`);
    process.exit(1);
  }
  return c;
})();

/** @type {{version:string, channel:string, ossBase:string, pubkeyConfigured:boolean}} 扩展侧权威配置（基址/版本不在此复制） */
const ext = extensionConfig(channel);

// dev 不启用远程升级：基址一律空串（与扩展 dev 构建同语义）
const ossBase = channel === 'dev' ? '' : String(ext.ossBase || '').trim();

if (channel !== 'dev' && ossBase && !UPDATE_PUBKEY_SPKI) {
  console.error(
    '[mobile] 远程升级通道缺验签公钥：先跑 node scripts/gen-update-sign-key.mjs' +
      '（公钥写进 extension/src/core/update-keys.js 后随壳分发）。',
  );
  process.exit(1);
}
if (channel !== 'dev' && !ossBase) {
  console.error(
    `[mobile] 扩展侧 ${channel} 通道未配升级基址（esbuild.config.mjs 的 UPDATE_BASES），无法启用远程升级。`,
  );
  process.exit(1);
}

/** @type {{version:string}} 版本真相源（与扩展共用根 package.json） */
const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));

/**
 * 按目标通道重建扩展产物（单一命令链的一部分）。
 * 不信任「现有 dist 恰好是目标通道」：NS（postMessage 命名空间/存储前缀）由 __PCC_CHANNEL__ 派生，
 * 错配时壳发的消息无人应答，功能整片静默失效——宁可多跑几秒 esbuild。
 * @param {'dev'|'snapshot'|'release'} ch 目标通道
 */
function buildExtension(ch) {
  const args = ['esbuild.config.mjs', `--channel=${ch}`];
  if (ch !== 'dev') args.push('--release');
  const r = spawnSync(process.execPath, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: Object.assign({}, process.env),
  });
  if (r.status !== 0) {
    console.error(`[mobile] 扩展 ${ch} 通道构建失败（见上方输出）`);
    process.exit(1);
  }
}

buildExtension(channel);

// 再校验产物：刚构建完还缺件只能是上游脚本坏了
const missing = SHELL_ARTIFACTS.filter((f) => !existsSync(resolve(distDir, f)));
if (missing.length > 0) {
  console.error(`[mobile] 扩展构建后仍缺产物：${missing.join(', ')}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });

const esbuild = await loadEsbuild();
await esbuild.build({
  entryPoints: [
    resolve(mobileRoot, 'js', 'bridge-mobile.js'),
    resolve(mobileRoot, 'js', 'mobile-ui.js'),
  ],
  outdir: outDir,
  bundle: true,
  format: 'iife',
  target: ['chrome110'],
  sourcemap: false,
  minify: false,
  legalComments: 'eof',
  logLevel: 'info',
  // 与扩展壳产物同通道；OSS 基址供 bridge-mobile.js 的升级通道使用
  // （dev 通道为空串，update.js 的 typeof 兜底会把通道判成「未配置」）；验签公钥由 update-keys.js 静态引入
  define: {
    __PCC_CHANNEL__: JSON.stringify(channel),
    __PCC_VERSION__: JSON.stringify(pkg.version),
    __OSS_BASE__: JSON.stringify(ossBase),
  },
});

for (const file of SHELL_ARTIFACTS) {
  copyFileSync(resolve(distDir, file), resolve(outDir, file));
}

// build-info 只放可公开的构建事实；密钥/私钥绝不落盘（客户端只内置验签公钥，随 update-keys.js 打包）
writeFileSync(
  resolve(outDir, 'build-info.json'),
  `${JSON.stringify(
    {
      version: pkg.version,
      channel: channel,
      ossBase: ossBase,
      apkBase: ossBase ? ossBase.replace('/extension/', '/mobile/android/') : '',
      pubkeyConfigured: !!UPDATE_PUBKEY_SPKI,
      builtAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);

console.log(
  `[mobile] 资产就绪 → ${outDir}\n` +
    `         通道 ${channel} · 版本 ${pkg.version} · 远程升级 ${ossBase && UPDATE_PUBKEY_SPKI ? `启用（${ossBase}）` : '未启用'}\n` +
    `         验签公钥 ${UPDATE_PUBKEY_SPKI ? '已内置（ECDSA P-256）' : '未配置'}\n` +
    '         包内主程序 有（所有通道固定随包；远程仅 JSON 配置）\n' +
    `         产物 ${SHELL_ARTIFACTS.concat('bridge-mobile.js', 'mobile-ui.js', 'build-info.json').join(', ')}`,
);
