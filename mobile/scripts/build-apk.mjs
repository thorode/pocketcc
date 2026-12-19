// 手机 APK 一键出包：① 按通道构建资产（内部驱动 scripts/build.mjs，含扩展重建）；② gradle assemble<variant>；
// ③ 归档到 mobile/out/android/<channel>/pocketcc.apk；正式通道再出 oss/（apk + apk.json）待手动上传。
//
// 用法：node scripts/build-apk.mjs --channel=<dev|snapshot|release> [--variant=debug|release] [--gradle=<path>] [--notes=<更新说明>] [--offline]
//   dev      ：不启用远程升级（壳由本地构建，改代码就重装）；日常调试用。
//   snapshot ：连 snapshot OSS 通道，APK 不带本体，启动时从 OSS 拉取并验签；验证/自用用。
//   release  ：连 release OSS 通道，同上；**发布前先 npm run publish:release**，否则 first-launch 下载失败。
// variant：不指定时 dev→debug，snapshot/release→release；release 需先跑 scripts/init-release-key.mjs，
//          否则自动回退 debug 签名（显式 --variant=release 则报错，避免误发未签名包）。
// offline：gradle 加 --offline，纯用 GRADLE_USER_HOME 缓存解析依赖（断网出包；新机器首次构建不要用）。
// 远程通道只靠内置的验签公钥（extension/src/core/update-keys.js）：APK 里不含任何签名密钥。
// 通道只在这里和 build.mjs 解析一次，gradle 侧不关心通道——资产已写好，同一 applicationId 覆盖安装。

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, '..');
const androidDir = resolve(mobileRoot, 'android');

/**
 * 读取 --name=value 形式的参数。
 * @param {string} name 参数名
 * @returns {string} 参数值（缺省为空串）
 */
function argVal(name) {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : '';
}

const channel = argVal('channel') || 'dev';
if (!['dev', 'snapshot', 'release'].includes(channel)) {
  console.error(`[apk] 未知通道: ${channel}（可选 dev|snapshot|release）`);
  process.exit(1);
}

/**
 * 读取 android/keystore.properties，判断 release 签名是否可用。
 * 与 app/build.gradle.kts 同口径：storeFile 存在 + storePassword/keyAlias 非空。
 * @returns {boolean}
 */
function hasReleaseKey() {
  const propsFile = resolve(androidDir, 'keystore.properties');
  if (!existsSync(propsFile)) return false;
  const props = Object.fromEntries(
    readFileSync(propsFile, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const idx = line.indexOf('=');
        return [line.slice(0, idx).trim(), line.slice(idx + 1).trim()];
      }),
  );
  if (!props.storePassword || !props.keyAlias || !props.storeFile) return false;
  const store = resolve(androidDir, props.storeFile);
  return existsSync(store);
}

const explicitVariant = argVal('variant');
if (explicitVariant && !['debug', 'release'].includes(explicitVariant)) {
  console.error(`[apk] 未知 variant: ${explicitVariant}（可选 debug|release）`);
  process.exit(1);
}
const releaseAvailable = hasReleaseKey();
let variant = explicitVariant || (channel === 'dev' ? 'debug' : 'release');
if (variant === 'release' && !releaseAvailable) {
  if (explicitVariant === 'release') {
    console.error('[apk] 缺少正式签名：先运行 node scripts/init-release-key.mjs');
    process.exit(1);
  }
  console.warn('[apk] 未找到可用正式签名，回退 debug 签名包（可先跑 init-release-key.mjs）');
  variant = 'debug';
}

/**
 * 定位 gradle：显式参数 > GRADLE_HOME > PATH > 本机常见安装位（gradle-dist）。
 * 返回的 cmd 统一交给 shell 解释（Windows 下裸 `gradle` / `gradle.bat` 都能解析）。
 * @returns {{cmd:string}|null}
 */
function findGradle() {
  const explicit = argVal('gradle');
  if (explicit) return { cmd: `"${explicit}"` };
  const home = process.env.GRADLE_HOME;
  if (home) {
    const p = resolve(home, 'bin', process.platform === 'win32' ? 'gradle.bat' : 'gradle');
    if (existsSync(p)) return { cmd: `"${p}"` };
  }
  const probe = spawnSync('gradle', ['--version'], { stdio: 'ignore', shell: true });
  if (probe.status === 0) return { cmd: 'gradle' };
  // 常见手装位置：~/gradle-dist/gradle-<版本>/bin/gradle[.bat]
  const distRoot = resolve(homedir(), 'gradle-dist');
  if (existsSync(distRoot)) {
    const versions = readdirSync(distRoot)
      .filter((d) => /^gradle-[\d.]+$/.test(d))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const p = resolve(distRoot, v, 'bin', process.platform === 'win32' ? 'gradle.bat' : 'gradle');
      if (existsSync(p)) return { cmd: `"${p}"` };
    }
  }
  return null;
}

/**
 * 算文件 sha256（流式，APK 有十几 MB）。
 * @param {string} file 文件路径
 * @returns {Promise<string>}
 */
function sha256File(file) {
  return new Promise((resolveHash, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => h.update(chunk))
      .on('end', () => resolveHash(h.digest('hex')))
      .on('error', reject);
  });
}

// ① 资产：交给 build.mjs（它会重建 extension/dist、打包 bridge、写 build-info、清理遗留基线）
const assetArgs = [resolve(here, 'build.mjs'), `--channel=${channel}`];
const asset = spawnSync(process.execPath, assetArgs, {
  cwd: mobileRoot,
  stdio: 'inherit',
  env: process.env,
});
if (asset.status !== 0) process.exit(asset.status || 1);

// ② gradle：JAVA_HOME 无效时依次探测常见 JDK 位置（Android Studio JBR / C:/opt/jdk / PATH java）
const gradle = findGradle();
if (!gradle) {
  console.error('[apk] 找不到 gradle：用 --gradle=<path> 或设 GRADLE_HOME / PATH');
  process.exit(1);
}
const javaExe = process.platform === 'win32' ? 'java.exe' : 'java';

/**
 * 判断目录是否是可用 JDK/JRE 根（bin/java 存在）。
 * @param {string|undefined} home JAVA_HOME 候选
 * @returns {boolean}
 */
function isValidJavaHome(home) {
  return Boolean(home) && existsSync(resolve(home, 'bin', javaExe));
}

/**
 * 找一个可用 JAVA_HOME：环境变量 > 常见安装目录 > PATH 里的 java 反推。
 * @returns {string} 找不到时返回空串（交给 PATH）
 */
function findJdkHome() {
  if (isValidJavaHome(process.env.JAVA_HOME)) return process.env.JAVA_HOME;
  const roots = [
    'C:/Program Files/Android/Android Studio/jbr',
    'C:/opt/jdk',
    'C:/Program Files/Java',
    process.env.LOCALAPPDATA
      ? resolve(process.env.LOCALAPPDATA, 'Programs/Android Studio/jbr')
      : '',
  ];
  for (const root of roots) {
    if (!root) continue;
    if (isValidJavaHome(root)) return root;
    if (!existsSync(root)) continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = resolve(root, entry.name);
      if (isValidJavaHome(candidate)) return candidate;
    }
  }
  const where = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['java'], {
    encoding: 'utf8',
    shell: true,
  });
  const first = (where.stdout || '').split(/\r?\n/)[0].trim();
  if (first) {
    const home = resolve(dirname(first), '..');
    if (isValidJavaHome(home)) return home;
  }
  return '';
}

const env = Object.assign({}, process.env);
if (!isValidJavaHome(env.JAVA_HOME)) {
  const home = findJdkHome();
  if (home) env.JAVA_HOME = home;
  else delete env.JAVA_HOME;
}
console.log(
  `[apk] 通道=${channel} · variant=${variant} · 正式签名=${releaseAvailable ? '有' : '无'} · gradle=${gradle.cmd} · JAVA_HOME=${env.JAVA_HOME || '(自带)'}`,
);
// 参数都是本文件内的字面量，拼成一条命令交给 shell（避免 spawnSync 的 shell+args 弃用告警）
const gradleTask = variant === 'release' ? 'assembleRelease' : 'assembleDebug';
// --offline：跳过 google()/mavenCentral() 元数据刷新，纯用 GRADLE_USER_HOME 缓存解析依赖（断网出包用；
// 依赖未缓存过的新机器上会构建失败，去掉该参数联网跑一次即可）。
const gradleOffline = process.argv.includes('--offline') ? ' --offline' : '';
const built = spawnSync(`${gradle.cmd} ${gradleTask} --console=plain${gradleOffline}`, {
  cwd: androidDir,
  stdio: 'inherit',
  env: env,
  shell: true,
});
if (built.status !== 0) process.exit(built.status || 1);

// ③ 产物归档：mobile/out/android/<channel>/pocketcc.apk（安装/调试用），附 sha256 方便对账。
// 平台层（android）在通道层之上：将来 ios 出包走 out/ios/<channel>/，两平台互不覆盖。
const version = JSON.parse(readFileSync(resolve(mobileRoot, '..', 'package.json'), 'utf8')).version;
const apkDir = resolve(androidDir, 'app', 'build', 'outputs', 'apk', variant);
const apk = resolve(apkDir, variant === 'release' ? 'app-release.apk' : 'app-debug.apk');
if (!existsSync(apk)) {
  const unsigned = resolve(apkDir, 'app-release-unsigned.apk');
  if (existsSync(unsigned)) {
    console.error('[apk] Release 产物未签名：先运行 node scripts/init-release-key.mjs');
  } else {
    console.error(`[apk] 构建完成但找不到产物: ${apk}`);
  }
  process.exit(1);
}
const outDir = resolve(mobileRoot, 'out', 'android', channel);
mkdirSync(outDir, { recursive: true });
const dest = resolve(outDir, 'pocketcc.apk');
copyFileSync(apk, dest);
const sha = await sha256File(dest);
const mb = (statSync(dest).size / 1024 / 1024).toFixed(2);
console.log(`[apk] ${dest}`);
console.log(`[apk] ${mb} MB · sha256 ${sha}`);

// ④ 自更新发布件：apk + apk.json（清单与对象名强绑定），手动上传到 OSS 的 mobile/<channel>/
if (channel !== 'dev') {
  const ossOut = resolve(outDir, 'oss');
  mkdirSync(ossOut, { recursive: true });
  const [major = 0, minor = 0, patch = 0] = version
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const versionCode = major * 10000 + minor * 100 + patch;
  const shaTag = sha.slice(0, 8);
  // 发布件后缀用 .apk.bin：阿里云 OSS 默认域名禁发 .apk/.ipa（ApkDownloadForbidden），内容仍是 APK。
  const apkName =
    channel === 'release' ? `pocketcc-${version}.apk.bin` : `pocketcc-${version}-${shaTag}.apk.bin`;
  const manifestFile = resolve(ossOut, 'apk.json');

  // release 只认版本号：同号换包永远送不到客户端，必须在出包阶段拦住。
  if (channel === 'release' && existsSync(manifestFile)) {
    let prev = null;
    try {
      prev = JSON.parse(readFileSync(manifestFile, 'utf8'));
    } catch (e) {
      console.warn(`[apk] 旧 apk.json 无法解析，跳过同号检查：${e.message}`);
    }
    if (prev && prev.version === version && prev.sha256 && prev.sha256 !== sha) {
      console.error(
        `[apk] release 同号换包不会送达（${version} 已发布过不同内容）：` +
          '客户端只认版本号，请抬版本号后重发。',
      );
      process.exit(1);
    }
  }

  // oss/ 是待上传目录：每次出包只留本次发布件，避免旧件被误传（apk.json 随后覆盖）。
  for (const name of readdirSync(ossOut)) {
    if (name.startsWith('pocketcc-') && name !== apkName) rmSync(resolve(ossOut, name));
  }

  const released = resolve(ossOut, apkName);
  copyFileSync(dest, released);
  const notes = argVal('notes').trim();
  const manifest = {
    channel,
    version,
    versionCode,
    apk: apkName,
    sha256: sha,
    size: statSync(released).size,
    ...(notes ? { notes } : {}),
    publishedAt: new Date().toISOString(),
  };
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  const identity = channel === 'release' ? version : `${version}@${shaTag}`;
  console.log(`[apk] 发布件 → ${ossOut}`);
  console.log(
    `[apk] 身份 ${identity} · 上传顺序 ${apkName} → apk.json（OSS 目录 mobile/android/${channel}/）`,
  );
}

if (channel === 'release') {
  console.log(
    '[apk] 注意：release 通道需先发布过正文（npm run publish:release），否则首次启动拉不到本体',
  );
}
