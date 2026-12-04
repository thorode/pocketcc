// OSS 发布一条龙（仅构建期，零第三方依赖）：
//   npm run publish:release      # 正式通道
//   npm run publish:snapshot     # 快照通道
// 职责：跑一次 release 构建 → 对远程配置 JSON 算 sha256 + ECDSA 签名
//      → 落「待上传件」到该通道的目录 → 生成/合并 latest.json → 自检升级地址/公钥三处同值 → 打印 OSS 控制台的上传清单与顺序。
// 密钥：ECDSA 私钥在仓库根 `.update-sign-key.pem`（gitignore，绝不入库/进客户端）；公钥在 extension/src/core/update-keys.js。
// 本脚本不直连 OSS：AccessKey 不落脚本、不进仓库，上传由控制台或 ossutil 手动执行（一次性配置见 extension/README.md）。
// 清单判据（字段名、versions 归并、相对路径合法性、字段缺省）一律复用客户端的 core/update.js，两侧不留第二套口径。
//
// 发布通道（--channel=snapshot|release，缺省 release）是单一旋钮，一次定下三件事：
//   基址（由 esbuild 的 UPDATE_BASES 按通道取）、待上传目录、分发包目录；三条线各自一份 latest.json，
//   所以快照不会推给正式版用户。两条通道的**发布身份**不同：正式按版本号（升不升号由你拿主意，转正就重跑一次 publish:release），
//   快照按「版本号@摘要前 8 位」：版本号可以长期钉在同一个号上，每次重发都是一份新正文（文件名与清单标签都跟着摘要走）。
import { readFile, writeFile, mkdir, rm, mkdtemp } from 'node:fs/promises';
import { createHash, createPublicKey, sign as cryptoSign } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  assertUrl,
  makeLatest,
  makeShell,
  parseLatest,
  parseShell,
  shaTag,
} from '../extension/src/core/update.js';
import { UPDATE_PUBKEY_SPKI, UPDATE_SIG_ALG } from '../extension/src/core/update-keys.js';

/** @type {string} 仓库根目录（正斜杠、带尾斜杠） */
const root = fileURLToPath(new URL('../', import.meta.url))
  .replace(/\\/g, '/')
  .replace(/[^/]*$/, '');
const node = process.execPath;

/**
 * 读取 --key=value 形式的命令行参数
 * @param {string} name 参数名（不含 --）
 * @returns {string|undefined} 未提供时为 undefined（区别于「传了空值」）
 */
function argVal(name) {
  const p = process.argv.find((a) => a.startsWith(`--${name}=`));
  return p === undefined ? undefined : p.slice(2 + name.length + 1);
}

/**
 * 中止并给出可执行的下一步指示
 * @param {string} message 说明
 * @returns {never}
 */
function die(message) {
  console.error(`[publish-oss] ${message}`);
  process.exit(1);
}

/** @type {boolean} 干跑：只算摘要与自检，不落任何待上传件 */
const dryRun = process.argv.includes('--dry-run');
/** @type {boolean} 同批发壳：额外产出 zip 安装包与 shell.json 提醒清单（日常只发远程体时不带此旗标，两个壳件一个字不碰） */
const withShell = process.argv.includes('--shell');

/** @type {'dev'|'snapshot'|'release'} 发布通道：目录与基址全由它派生（--oss-dir / --pkg-dir / --oss-base 可逐项覆写） */
const channel = String(argVal('channel') ?? 'release').trim();
if (channel === 'dev') {
  die(
    'dev 通道刻意不启用远程升级，没有可发布的正文：要发自己先吃的构建用 --channel=snapshot，发给所有人用 --channel=release。',
  );
}
if (channel !== 'snapshot' && channel !== 'release') {
  die(`--channel 只认 dev / snapshot / release，收到「${channel}」`);
}

/** @type {{[k:string]:string}} 各通道的待上传目录（各持一份 latest.json，版本史互不串味）；与分发壳同在一个通道目录下，两者统一收在 extension/out/ 这个分发出口 */
const OSS_DIRS = {
  release: 'extension/out/release/oss',
  snapshot: 'extension/out/snapshot/oss',
};
/** @type {{[k:string]:string}} 各通道的分发目录（扩展 ID 不同，三份包可同时装在一个浏览器里）；叶名统一为 pocketcc-extension */
const PKG_DIRS = {
  release: 'extension/out/release/pocketcc-extension',
  snapshot: 'extension/out/snapshot/pocketcc-extension',
};

/** @type {string} 正式通道的分发目录（要发朋友的那份包） */
const PKG_DEFAULT = `${root}${PKG_DIRS.release}`;

/**
 * 归一命令行给的路径：反斜杠转正斜杠、去尾斜杠；绝对路径原样用，相对路径按仓库根展开
 * @param {string|undefined} raw 原值
 * @returns {string} 归一后的绝对路径，空值返回空串
 */
function resolvePath(raw) {
  const s = String(raw === undefined ? '' : raw)
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  if (!s) return '';
  return /^[A-Za-z]:?\//.test(s) ? s : `${root}${s.replace(/^\/+/, '')}`;
}

/**
 * 由手动指定的上传目录名派生分发包目录（让两个产物同父、不致两档一新一旧）：
 * 如 /tmp/x/oss → /tmp/x/pocketcc-extension、/tmp/x/oss-beta → /tmp/x/pocketcc-extension-beta。
 * 通道缺省目录不走这条（它们本就各自定在 PKG_DIRS 里）。
 * @param {string} dir 已归一的上传目录
 * @returns {string} 名字不合形态时返回空串（交调用方回落默认值）
 */
function derivePkg(dir) {
  const m = dir.match(/^(.*\/)oss(-[^/]+)?$/);
  return m ? `${m[1]}pocketcc-extension${m[2] || ''}` : '';
}

/** @type {boolean} 是否手改过待上传目录（此时分发壳目录也跟着按名字派生，避免两档一新一旧） */
const customOssDir = argVal('oss-dir') !== undefined;
/** @type {string} 待上传目录（本脚本产物，人工据此传 OSS） */
const ossDir = resolvePath(argVal('oss-dir')) || `${root}${OSS_DIRS[channel]}`;
/** @type {string} 本通道的分发目录缺省值 */
const pkgDefault = `${root}${PKG_DIRS[channel]}`;
/** @type {string} 分发目录（固定主程序 + 包内默认配置）；--pkg-dir= 优先，其次由 --oss-dir 派生，否则按通道取 */
let pkgDir =
  resolvePath(argVal('pkg-dir')) || (customOssDir ? derivePkg(ossDir) : '') || pkgDefault;

/**
 * 相对仓库根的显示形式，供日志用
 * @param {string} dir 绝对路径
 * @returns {string} 去掉根前缀后的相对路径
 */
function rel(dir) {
  return dir.startsWith(root) ? dir.slice(root.length) : dir;
}

if (channel !== 'release' || pkgDir !== pkgDefault) {
  console.log(
    `[publish-oss] 通道 ${channel}：待上传件→ ${rel(ossDir)}/，分发壳→ ${rel(pkgDir)}/` +
      `（正式通道仍为 ${OSS_DIRS.release}/ 与 ${PKG_DIRS.release}/）`,
  );
}
if (channel !== 'release' && pkgDir === PKG_DEFAULT) {
  console.warn(
    `[publish-oss] 注意：${channel} 通道仍会把分发包写进 ${rel(PKG_DEFAULT)}/，那是要发朋友的那一份。` +
      ` 请用 --pkg-dir= 指一个独立目录（或干脆不传，脚本会按通道落到 ${pkgDefault.slice(root.length)}/）。`,
  );
}

// ---- 1. 取本次构建会用到的升级配置（权威源在 esbuild.config.mjs 顶部常量，此处只读不复制）----

/** @type {string} 真实分发壳目录（仅供展示；干跑时构建会被引到临时位，这里仍指人手上那一份） */
const pkgReal = pkgDir;

// 干跑绝不碰分发壳：只为取到与待传件同批的 remote.js 算摘要，壳构建固定落到临时位，
// 绝不覆盖人手上真实分发包的目录（那里可能正用于重装/比对）。壳里只嵌入基址与公开公钥，私钥不落任何产物。
if (dryRun) pkgDir = `${root}.reviewtmp/dryrun-pkg-${channel}`;
/** @type {string} 签名私钥路径：--sign-key= > 环境变量 PCC_SIGN_KEY_FILE > 仓库根 .update-sign-key.pem */
const signKeyPath =
  resolvePath(argVal('sign-key')) ||
  resolvePath(process.env.PCC_SIGN_KEY_FILE) ||
  `${root}.update-sign-key.pem`;
/** @type {string} 签名私钥（PEM）：只在本脚本内存中使用，绝不写进任何产物 */
let signPem = '';
try {
  signPem = await readFile(signKeyPath, 'utf8');
} catch {
  die(
    `读不到签名私钥 ${signKeyPath}：先跑 node scripts/gen-update-sign-key.mjs，` +
      '或用 --sign-key= / 环境变量 PCC_SIGN_KEY_FILE 指定。',
  );
}
if (!UPDATE_PUBKEY_SPKI) {
  die(
    '客户端内置公钥为空：先跑 node scripts/gen-update-sign-key.mjs 生成密钥对（公钥会写进 update-keys.js）。',
  );
}
/** @type {string} 由私钥导出的公钥（base64）：必须与客户端内置的那把逐字相同，否则新壳全部验签失败 */
let pubFromKey = '';
try {
  pubFromKey = createPublicKey(signPem).export({ type: 'spki', format: 'der' }).toString('base64');
} catch {
  die(`签名私钥不是合法的 PEM（${signKeyPath}）`);
}
if (pubFromKey !== UPDATE_PUBKEY_SPKI) {
  die(
    '签名私钥与客户端内置公钥不是一对：签出来的清单新壳会全部验签失败。' +
      '确认 --sign-key 指向的私钥文件；确需轮换请重跑 gen-update-sign-key --force 并随新壳发布公钥。',
  );
}

/**
 * @type {string[]} 下发给构建的覆写参数：探测与正式构建共用同一份，保证「读到的配置」就是「构建用的配置」。
 *   通道一律显式传（目录与基址都由它派生），基址只在人显式给了才传；壳构建不再需要任何密钥（验签公钥随源码引入）。
 */
const overrides = [`--channel=${channel}`];
if (argVal('oss-base') !== undefined) overrides.push(`--oss-base=${argVal('oss-base')}`);
if (pkgDir !== pkgDefault) overrides.push(`--out-dir=${pkgDir}`);

/**
 * 直跑一个 node 脚本并回 stdout；非零退出即中断
 * @param {string} script 相对仓库根的脚本路径
 * @param {string[]} args 命令行参数
 * @param {boolean} echo 是否把子进程日志直通到本终端
 * @returns {string} 子进程 stdout
 */
function run(script, args, echo) {
  const r = spawnSync(node, [`${root}${script}`, ...args], {
    stdio: echo ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    if (!echo) console.error(r.stderr || '');
    die(`${script} 失败（exit ${r.status}）`);
  }
  return String(r.stdout || '');
}

const probed = run(
  'esbuild.config.mjs',
  ['--release', '--print-update-config', ...overrides],
  false,
)
  .trim()
  .split('\n')
  .pop();

/** @type {{version?:string, channel?:string, ossBase?:string, pubkeyConfigured?:boolean}} */
let cfg;
try {
  cfg = JSON.parse(probed || '{}');
} catch {
  die(`读取升级配置失败：esbuild --print-update-config 输出不是 JSON（原文：${probed}）`);
}
if (!cfg.pubkeyConfigured) die('构建侧没有验签公钥：先跑 node scripts/gen-update-sign-key.mjs。');

/** @type {string} 升级基址（客户端唯一信任的地址来源，永远来自壳内常量而非清单） */
const base = String(cfg.ossBase || '');
if (!base) {
  die(
    '升级基址未配置：编辑 esbuild.config.mjs 顶部的 UPDATE_BASE（形如 https://pcc-update.<你的域>/ext/，带结尾斜杠），' +
      '或临时传 --oss-base=<地址>。',
  );
}
if (base.includes('<') || base.includes('>')) die(`升级基址仍是占位值：${base}`);
if (!base.endsWith('/')) die(`升级基址必须以 / 结尾：${base}`);
/** @type {URL} 解析并校验协议；OSS 裸 bucket 域名与自有域名 CNAME 都走 https */
let baseObj;
try {
  baseObj = new URL(base);
} catch {
  die(`升级基址不是合法 URL：${base}`);
}
if (baseObj.protocol !== 'https:')
  die(`升级基址必须是 https（当前 ${baseObj.protocol}//）：${base}`);

/** @type {string} 版本单一真相源（根 package.json），扩展包与远程配置同批产出，共用它 */
/**
 * 用系统压缩后端把分发目录打成 zip：不手写 zip 格式（store-only 不压缩会让包大 4 倍，也没必要自己实现）。
 * zip 内顶层目录名保持 pocketcc-extension，与 README 的手动安装步骤逐字一致。
 * @param {string} srcDir 分发目录（绝对路径，叶名为 pocketcc-extension）
 * @param {string} outZip 目标 zip 绝对路径
 */
function zipPackage(srcDir, outZip) {
  const quoted = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const r =
    process.platform === 'win32'
      ? spawnSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Compress-Archive -LiteralPath ${quoted(srcDir)} -DestinationPath ${quoted(outZip)} -Force`,
          ],
          { encoding: 'utf8' },
        )
      : spawnSync('zip', ['-qr', outZip, basename(srcDir)], {
          cwd: dirname(srcDir),
          encoding: 'utf8',
        });
  if (r.status !== 0) {
    die(
      `生成壳安装包失败（${process.platform === 'win32' ? 'Compress-Archive' : 'zip'}）：` +
        `${(r && (r.stderr || r.error)) || ''}。可人工压缩 ${srcDir}/ 后重跑。`,
    );
  }
}

const version = String(cfg.version || '');
if (!/^\d+(\.\d+)*$/.test(version)) die(`版本号形态异常：${version}（应为点分数字）`);
if (cfg.channel && cfg.channel !== channel) {
  die(
    `通道不一致：本脚本按 --channel=${channel} 走，构建侧却报了 ${cfg.channel}（检查参数是否被 npm 吞掉）。`,
  );
}

// 文件名在算完摘要之后才定得下（快照通道要把摘要编进名字），故这一步推到 §4；此处先校验版本号形态与通道一致性。

// ---- 2. 一次构建出全套产物（同一次构建保证「要传 OSS 的配置」与「分发包内默认配置」逐字节一致）----
// pkgDir / ossDir 已在前面按 --oss-dir / --pkg-dir 定好，快照通道下两者都偏离默认值。
run('scripts/package-release.mjs', overrides, true);

/**
 * 读一个文本文件，读不到即中断
 * @param {string} path 绝对路径
 * @param {string} hint 失败提示
 * @returns {Promise<string>} 文件内容
 */
async function mustRead(path, hint) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    die(`${path} 读不到：${hint}`);
  }
}

// ---- 3. 算完整性标记（node:crypto 口径，与客户端 crypto.subtle 同结果由 tests/core/update-integrity.test.js 守住）----
const text = await mustRead(
  `${pkgDir}/config/pocketcc-remote-config.json`,
  '远程通道现在只发布 JSON 配置：请先编辑 extension/config/pocketcc-remote-config.json',
);
if (!text.trim()) die('远程配置为空，拒绝发布');
const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
const size = Buffer.byteLength(text, 'utf8');
// 签名对象与客户端逐字节一致：`${ver}\n${sha256}`；格式必须是 IEEE P1363（WebCrypto 口径），Node 默认 DER 会验不过
const sig = cryptoSign('sha256', Buffer.from(`${version}\n${sha256}`, 'utf8'), {
  key: signPem,
  dsaEncoding: 'ieee-p1363',
}).toString('base64');

// ---- 4. 正文文件名：拿到摘要才定得了名，所以必放在 §3 之后 ----
// 正式通道：名字只含版本号，一号一份，「你在用哪版」由版本号回答；同号重发属误操作（下面 §6 会给出警告）。
// 快照通道：名字带摘要前 8 位（与客户端 identityOf 的身份串同源），于是同一版本号的重发是一份新对象，
//   而不是把旧对象覆盖掉——正文走 immutable 长缓存，同名不同字节会让已下过旧正文的机器直接验签失败并计入熔断。
// 两种形态都必须过客户端 assertUrl，否则清单里的 file 拼不出地址。
const file =
  channel === 'release'
    ? `pocketcc-remote-config-${version}.json`
    : `pocketcc-remote-config-${version}-${shaTag(sha256)}.json`;
if (!assertUrl(file, base)) die(`正文文件名被客户端判为非法路径：${file}`);

// ---- 5. 地址/公钥三处同值自检：源码常量 → 已内联进壳的产物 → manifest 放行域名 ----
const built = await mustRead(`${pkgDir}/dist/background.js`, '壳的 service worker 产物缺失');
if (!built.includes(base)) {
  die('构建产物里找不到升级基址，说明 __OSS_BASE__ 注入没生效（检查 esbuild 构建日志）。');
}
if (!built.includes(UPDATE_PUBKEY_SPKI)) {
  die(
    '构建产物里找不到验签公钥：壳未重新构建，或 update-keys.js 尚未生成（先跑 gen-update-sign-key）。',
  );
}
const manifest = JSON.parse(await mustRead(`${pkgDir}/manifest.json`, '分发包缺 manifest.json'));
const needHost = `${baseObj.origin}/*`;
if (!Array.isArray(manifest.host_permissions) || !manifest.host_permissions.includes(needHost)) {
  die(
    `分发包 manifest.host_permissions 缺 ${needHost}（缺则 SW 的 GET 直接被浏览器拦掉）。` +
      ' 正常由 esbuild 构建时自动追加，若仍缺失请检查 manifest 里 host_permissions 数组的书写形态。',
  );
}
if (manifest.version !== version) {
  die(
    `分发包 manifest.version=${manifest.version} 与版本真相源 ${version} 不一致（包与配置必须同批）。`,
  );
}

// ---- 6. 生成/合并清单 ----
const latestPath = `${ossDir}/latest.json`;
/** @type {ReturnType<typeof parseLatest>|undefined} 既往清单（首次发布或文件损坏归 null）；min/shellMin 属人工吊销旋钮，绝不自动上抬 */
let prev;
try {
  prev = parseLatest(await readFile(latestPath, 'utf8'));
} catch {
  prev = null;
}
const notes = String(argVal('notes') || '');
const min = String(argVal('min') ?? (prev ? prev.min : '')).trim();
const shellMin = String(argVal('shell-min') ?? (prev ? prev.shellMin : '')).trim();
// 同号不同摘要：正式通道是误操作（客户端按版本号高低决定要不要重下，已拿到该号的机器不会再拉）；
// 快照通道则正是设计本意——靠摘要而非版本号推更新，新版名字不撞、客户端 pickBundle 也会按摘要放行。
if (
  channel === 'release' &&
  prev &&
  prev.latest === version &&
  prev.sha256 &&
  prev.sha256 !== sha256
) {
  console.warn(
    `[publish-oss] 注意：清单里 v${version} 已有一份摘要不同的配置。客户端按版本高低决定要不要重下，` +
      `已拿到 v${version} 的机器不会再拉这一份——同版本号重发请升版本（patch++）。`,
  );
}

/** @type {object} 待上传的清单：由客户端同一模块的 makeLatest 生成，字段名不可能与 parseLatest 走岔 */
const manifestJson = makeLatest({
  latest: version,
  min: min,
  shellMin: shellMin,
  file: file,
  sha256: sha256,
  sig: sig,
  sigAlg: UPDATE_SIG_ALG,
  size: size,
  notes: notes,
  prev: prev,
  added: [{ ver: version, file: file, notes: notes, sha256: sha256, sig: sig }],
  publishedAt: new Date().toISOString(),
});

// ---- 6b. 壳安装包与提醒清单（--shell）：同批发壳才产出，日常发远程体一个字不碰 ----
/** @type {string} 壳安装包文件名（本次发布没有壳件时为空串） */
let shellZipName = '';
/** @type {ReturnType<typeof makeShell>|null} 壳清单（null = 本批不发壳） */
let shellJson = null;
if (withShell) {
  // 壳内容身份（快照通道的发布身份靠它）：package-release 已按包内容摘要写进 dist/shell-id.json，这里与清单共用同一份
  let shellId = '';
  try {
    shellId = String(JSON.parse(await readFile(`${pkgDir}/dist/shell-id.json`, 'utf8')).id || '')
      .trim()
      .toLowerCase();
  } catch {
    // 文件缺失/坏 JSON：下面统一按空值中止（提示先跑 package-release）
  }
  if (!shellId) die(`分发包缺 dist/shell-id.json（package-release 未写壳身份）：${pkgDir}`);
  // 壳安装包文件名：正式通道只含版本号（一号一份，重发即误操作）；快照通道带内容摘要前 8 位，
  // 与远程体正文同一纪律——同号换包落在不同对象名上，immutable 缓存不被违背，客户端也靠它认出「同号换包」。
  shellZipName =
    channel === 'release'
      ? `pocketcc-extension-${version}.zip`
      : `pocketcc-extension-${version}-${shaTag(shellId)}.zip`;
  if (!assertUrl(shellZipName, base)) die(`壳安装包文件名被客户端判为非法路径：${shellZipName}`);
  // 干跑时 zip 落到系统临时目录、算完即删；正式发布直接落到待上传目录
  const zipRoot = dryRun ? await mkdtemp(join(tmpdir(), 'pcc-shell-')) : ossDir;
  const zipPath = join(zipRoot, shellZipName);
  await mkdir(zipRoot, { recursive: true });
  await rm(zipPath, { force: true });
  zipPackage(pkgDir, zipPath);
  const zipBuf = await readFile(zipPath);
  const zipSha = createHash('sha256').update(zipBuf).digest('hex');
  const zipSize = zipBuf.length;
  // 既往壳清单：正式通道按版本号判新旧，同号重发属误操作（且会覆盖 immutable 的同名 zip）；
  // 快照通道同号换包正是设计本意（身份=版本号@id8），不告警。
  let prevShell = null;
  try {
    prevShell = parseShell(await readFile(`${ossDir}/shell.json`, 'utf8'));
  } catch {
    // 首次发壳或清单损坏：按无既往壳清单处理
  }
  if (
    channel === 'release' &&
    prevShell &&
    prevShell.latest === version &&
    prevShell.sha256 &&
    prevShell.sha256 !== zipSha
  ) {
    console.warn(
      `[publish-oss] 注意：shell.json 里 v${version} 已有一份摘要不同的安装包。` +
        '正式通道客户端只按版本号高低提醒，同号重发壳不会触发任何提示——发壳请抬版本号（Z++）。',
    );
  }
  shellJson = makeShell({
    latest: version,
    id: shellId,
    file: shellZipName,
    sha256: zipSha,
    size: zipSize,
    notes: String(argVal('shell-notes') ?? notes),
    publishedAt: new Date().toISOString(),
  });
  console.log(
    `[publish-oss] 壳安装包：${shellZipName}（${(zipSize / 1024 / 1024).toFixed(2)} MiB，id=${shaTag(shellId)}，zip sha256=${zipSha.slice(0, 12)}…）`,
  );
  if (dryRun) await rm(zipRoot, { recursive: true, force: true });
}

// ---- 7. 落待上传件（旧版本正文留在目录里不删，供 versions[] 回滚索引）----
if (dryRun) {
  console.log(
    `[publish-oss] 干跑结束：待上传件未落盘；分发壳只构建到 ${rel(pkgDir)}/，${rel(pkgReal)}/ 未动。`,
  );
} else {
  await mkdir(ossDir, { recursive: true });
  await writeFile(`${ossDir}/${file}`, text);
  // zip 已由 6b 直接写进 ossDir；两个清单最后落盘（与上传顺序同纪律）
  if (shellJson) await writeFile(`${ossDir}/shell.json`, JSON.stringify(shellJson, null, 2) + '\n');
  await writeFile(latestPath, JSON.stringify(manifestJson, null, 2) + '\n');
}

/** @type {string} 本批的发布身份串（与客户端 identityOf 同口径：正式=版本号，快照=版本号@摘要前 8 位） */
const identity = channel === 'release' ? version : `${version}@${shaTag(sha256)}`;

// ---- 8. 打印上传清单与顺序（顺序反了会让客户端指向一个还不存在的文件）----
/** @type {string[]} 上传行（数据文件在前，清单最后；正文与 zip 走 immutable，两个清单 no-cache） */
const uploads = [
  `  1) ${rel(ossDir)}/${file}  →  ${base}${file}`,
  '     Cache-Control: public, max-age=31536000, immutable',
];
if (shellJson) {
  uploads.push(
    `  2) ${rel(ossDir)}/${shellZipName}  →  ${base}${shellZipName}`,
    '     Cache-Control: public, max-age=31536000, immutable',
  );
}
// 清单序号随壳件有无推移：永远是最末尾的一到两个
const listIdx = shellJson ? 3 : 2;
uploads.push(
  `  ${listIdx}) ${rel(ossDir)}/latest.json  →  ${base}latest.json`,
  '     Cache-Control: no-cache   ← 必设，否则新版被缓存挡住，最长要等一轮 alarms 才看得见',
);
if (shellJson) {
  uploads.push(
    `  ${listIdx + 1}) ${rel(ossDir)}/shell.json  →  ${base}shell.json`,
    '     Cache-Control: no-cache',
  );
}
console.log(
  [
    '',
    `[publish-oss] v${version}（通道 ${channel}）待上传件已就绪${dryRun ? '（干跑，未落盘）' : ''}：`,
    ...uploads,
    '',
    '  先传配置并确认能 GET 到，再传清单。',
    `  发布身份：v${identity}` +
      (channel === 'release'
        ? ''
        : '（版本号不动、靠摘要推更新；页脚/面板/配置文件名都是这一段，报障时念得出是哪一份）'),
    `  配置 sha256=${sha256.slice(0, 12)}… size=${size}B`,
    `  签名 sig=${sig.slice(0, 16)}… sigAlg=${UPDATE_SIG_ALG} 公钥指纹=${createHash('sha256').update(UPDATE_PUBKEY_SPKI).digest('hex').slice(0, 16)}`,
    `  清单 min=${min || '(不限)'} shellMin=${shellMin || '(不限)'} versions=[${manifestJson.versions.map((v) => v.ver).join(', ')}]`,
    ...(shellJson
      ? [
          `  壳提醒 shell.json：latest=${version}${channel === 'release' ? '' : `@${shaTag(shellJson.id)}`} file=${shellZipName}（装了旧壳的机器拉到此清单才看得到提示；旧壳不拉）`,
        ]
      : []),
    '',
    `  本批基址：${base}`,
    channel === 'release'
      ? `  朋友侧无需任何动作（刷新页面即在下一次启动时生效）。只有包改了才需重发 ${rel(pkgReal)}/。`
      : `  本批只影响装了 ${channel} 通道包的机器（扩展 ID 与正式版不同）；` +
        `正式通道用户读的是另一个基址，看不到 ${base}，不受影响。`,
  ].join('\n'),
);
