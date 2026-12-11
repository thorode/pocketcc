import esbuild from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { UPDATE_PUBKEY_SPKI } from './extension/src/core/update-keys.js';
import { hashDir } from './scripts/lib/hash-dir.mjs';

const watch = process.argv.includes('--watch');
const release = process.argv.includes('--release');
// 日常发版只重建主程序（随包注入的那一个文件），其余支撑产物原地不动
const remoteOnly = process.argv.includes('--remote-only');

/**
 * 读取 --key=value 形式的构建参数
 * @param {string} name 参数名（不含 --）
 * @returns {string|undefined} 未提供时返回 undefined
 */
function argVal(name) {
  const p = process.argv.find((a) => a.startsWith(`--${name}=`));
  return p === undefined ? undefined : p.slice(2 + name.length + 1);
}

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/**
 * 升级基址的权威源（运行期不可改，全仓只有这一处需要人肉填）。
 * 填法：形如 `https://pcc-update.<你的域>/ext/`，**必须带结尾斜杠**；留空 = 该通道不启用远程升级，只跑包内产物。
 * 强烈建议用自有域名 CNAME 到 OSS bucket，而不是裸 `bucket.oss-<region>.aliyuncs.com`：
 * 地址烧在壳里且不提供可配置项，将来换 bucket / 换 region / 套 CDN 只需改 DNS，不必重发所有人手上的壳。
 * 两条发布通道必须各占一个目录：共用一份 latest.json 等于把快照推给正式版用户。
 */
const UPDATE_BASES = {
  release: 'https://pocketcc.oss-cn-beijing.aliyuncs.com/extension/release/',
  snapshot: 'https://pocketcc.oss-cn-beijing.aliyuncs.com/extension/snapshot/',
};

/**
 * 发布通道：dev（本地调试、不启用远程通道）/ snapshot（自己先吃的新构建）/ release（发给所有人的正式）。
 * 它是**版本号之外的独立维度**：manifest.version 只接受 1–4 段纯数字，而 cmpVer 会把「1.0.0-dev」算成等于「1.0.0」，
 * 把通道塞进版本号只会造成静默不更新。缺省：--release 构建归 release，其余归 dev（所以现有命令行为不变）。
 * @type {'dev'|'snapshot'|'release'}
 */
const channel = (function pickChannel() {
  const c = String(argVal('channel') ?? (release ? 'release' : 'dev')).trim();
  if (c !== 'dev' && c !== 'snapshot' && c !== 'release') {
    console.error(`[esbuild] --channel 只认 dev / snapshot / release，收到「${c}」`);
    process.exit(1);
  }
  return c;
})();
/** @type {boolean} 是否走远程通道：dev 恒为假，不注入基址与密钥、也不动 host_permissions */
const remote = channel !== 'dev';

/** @type {string} 本次构建实际注入的基址：dev 恒为空串（远程通道整体短路，只跑本地 entry） */
const ossBase = remote ? String(argVal('oss-base') ?? UPDATE_BASES[channel]).trim() : '';
/**
 * @type {boolean} 验签公钥是否就位（ECDSA P-256，公开常量、随壳入库）。
 * 客户端不再内联任何签名密钥：HMAC 密钥只存在于发布脚本里，用来生成兼容旧壳的 hmac 字段。
 */
const pubkeyConfigured = !!UPDATE_PUBKEY_SPKI;

// 只回报「本次构建会用的升级配置」然后退出：publish-oss.mjs 靠它取基址、通道与版本号，避免第二处常量。
// 放在任何写盘动作之前，保证这一模式是纯读取。
if (process.argv.includes('--print-update-config')) {
  console.log(
    JSON.stringify({ version: pkg.version, channel, ossBase, pubkeyConfigured: pubkeyConfigured }),
  );
  process.exit(0);
}

if (remote && ossBase && !pubkeyConfigured) {
  console.error(
    '[esbuild] 配了升级基址但没有验签公钥：先跑 node scripts/gen-update-sign-key.mjs。' +
      '缺公钥的包客户端会把通道判为「未配置」，发出去永远不会自升级。',
  );
  process.exit(1);
}
if (remote && !ossBase) {
  console.warn('[esbuild] 未配升级基址：远程通道不启用，产物只跑包内产物。');
}
if (remote) {
  const chan = ossBase && pubkeyConfigured ? `通道 ${ossBase}` : '通道未配置（只跑包内产物）';
  console.log(
    `[esbuild] ${channel} 构建 rev=${pkg.version}${remoteOnly ? ' (仅主程序)' : ''} · ${chan}`,
  );
}

// 版本单一真相源同步：把根 package.json 的 version 写回 extension/manifest.json，
// 消除 dev 加载时 manifest 版本与真相源漂移（分发包的 version 由 package-release.mjs 另覆写）。
{
  const manifestUrl = new URL('./extension/manifest.json', import.meta.url);
  const manifestRaw = readFileSync(manifestUrl, 'utf8');
  // 只精准替换顶层 "version" 值，保留原有紧凑格式（不误伤 manifest_version）。
  const nextRaw = manifestRaw.replace(/("version"\s*:\s*")[^"]*(")/, `$1${pkg.version}$2`);
  if (nextRaw !== manifestRaw) {
    writeFileSync(manifestUrl, nextRaw);
    console.log(`[esbuild] manifest.version 同步为 ${pkg.version}`);
  }
}

// 升级基址与 manifest.host_permissions 同处同步（“三处同值”由构建而不靠人肉维护）：
// 传了 --oss-base= 就把它的 origin 补进 host_permissions（缺则 SW 的 GET 直接被拦）；未传（dev）不动 manifest。
if (ossBase) {
  const manifestUrl = new URL('./extension/manifest.json', import.meta.url);
  const raw = readFileSync(manifestUrl, 'utf8');
  const hit = raw.match(/("host_permissions"\s*:\s*\[)([^\]]*)(\])/);
  if (!hit) {
    console.warn('[esbuild] manifest 里找不到 host_permissions 数组，升级域名需手工添加');
  } else {
    const need = `${new URL(ossBase).origin}/*`;
    const list = JSON.parse(`[${hit[2]}]`);
    if (!list.includes(need)) {
      const at = hit.index + hit[1].length;
      writeFileSync(
        manifestUrl,
        `${raw.slice(0, at)}${hit[2]}${hit[2].trim() ? ', ' : ''}"${need}"${raw.slice(at + hit[2].length)}`,
      );
      console.log(`[esbuild] manifest.host_permissions 追加 ${need}`);
    }
  }
}

const common = {
  bundle: true,
  format: 'iife',
  target: ['chrome110'],
  sourcemap: !release,
  minify: release,
  legalComments: release ? 'none' : 'eof',
  logLevel: 'info',
  // 编译期常量注入：各入口（remote/anti-throttle/bridge/background/popup）独立打包内联同一份值。
  // 升级通道只注入基址（远程通道才给值）；验签公钥是公开常量，由 core/update-keys.js 静态引入。
  define: {
    __PCC_VERSION__: JSON.stringify(pkg.version),
    // 发布通道名：供主程序/支撑入口派生存储前缀、postMessage 命名空间与面板展示（release 为空后缀，保证存量数据零迁移）。
    __PCC_CHANNEL__: JSON.stringify(channel),
    __OSS_BASE__: JSON.stringify(ossBase),
    // dev 专属调试探针闸门（core/devtools.js）：非 release=true 保留，release=false 配合 minify 死代码消除。
    __DEVTOOLS__: JSON.stringify(!release),
  },
};

// 支撑入口：配置状态机、页间桥、dashcam 转发；主程序（remote.entry.js）由 manifest 直接注入。
const supportGroup = [
  {
    ...common,
    entryPoints: ['extension/src/anti-throttle.js'],
    outfile: 'extension/dist/anti-throttle.js',
  },
  {
    ...common,
    entryPoints: ['extension/src/page-boot.js'],
    outfile: 'extension/dist/page-boot.js',
  },
  {
    ...common,
    entryPoints: ['extension/src/token-shim.js'],
    outfile: 'extension/dist/token-shim.js',
  },
  { ...common, entryPoints: ['extension/src/bridge.js'], outfile: 'extension/dist/bridge.js' },
  {
    ...common,
    entryPoints: ['extension/src/background.js'],
    outfile: 'extension/dist/background.js',
  },
  {
    ...common,
    entryPoints: ['extension/src/popup.js'],
    outfile: 'extension/dist/popup.js',
  },
];
// 主程序：feats + core 全量，固定随扩展包发布；manifest.content_scripts 直接注入，远程通道只更新 JSON 配置。
const remoteGroup = [
  {
    ...common,
    entryPoints: ['extension/src/remote.entry.js'],
    outfile: 'extension/dist/remote.js',
  },
];
const builds = remoteOnly ? remoteGroup : supportGroup.concat(remoteGroup);

/**
 * 给本地加载的 extension/ 也写一份 dist/shell-id.json（与分发包 scripts/lib/hash-dir.mjs 同算法），
 * 面板的「壳版本」才能显示「版本号@摘要前 8 位」。摘要覆盖 dist 里随包分发/执行的全部产物；
 * 分发包的壳身份仍由 package-release.mjs 按整包重算，两者互不覆盖。
 * @returns {Promise<string>} 小写十六进制摘要
 */
async function writeShellId() {
  const id = await hashDir('extension/dist', { skip: ['shell-id.json'] });
  const { writeFile } = await import('node:fs/promises');
  await writeFile('extension/dist/shell-id.json', JSON.stringify({ id }, null, 2) + '\n');
  return id;
}

/** @type {ReturnType<typeof setTimeout>|null} watch 下多入口并行重编，合并成一次写盘 */
let shellIdTimer = null;
const shellIdPlugin = {
  name: 'pcc-shell-id',
  setup(build) {
    build.onEnd((res) => {
      if (res.errors.length) return;
      if (shellIdTimer) clearTimeout(shellIdTimer);
      shellIdTimer = setTimeout(() => {
        shellIdTimer = null;
        writeShellId().catch((e) => console.warn('[esbuild] 写 dist/shell-id.json 失败', e));
      }, 200);
    });
  },
};

if (watch) {
  const withShellId = remoteOnly
    ? builds
    : builds.map((b) => ({ ...b, plugins: [...(b.plugins || []), shellIdPlugin] }));
  const ctxs = await Promise.all(withShellId.map((b) => esbuild.context(b)));
  await Promise.all(ctxs.map((c) => c.watch()));
  console.log('[esbuild] watching... (Ctrl+C to stop)');
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  // 以下两件都是支撑产物：只重建主程序时不碰（popup.html 是静态资源（manifest action 指向 dist/popup.html），esbuild 不处理 HTML，构建时原样拷入 dist）
  if (!remoteOnly) {
    const { copyFile } = await import('node:fs/promises');
    await copyFile(
      new URL('./extension/src/popup.html', import.meta.url),
      new URL('./extension/dist/popup.html', import.meta.url),
    );
    const shellId = await writeShellId();
    console.log(`[esbuild] dist 壳身份 ${shellId.slice(0, 8)}`);
  }
  // 构建元信息 sidecar（仅 release）：记录本次产物的版本号，供下游打包脚本消费后删除；
  // 非 release 不产出（旧残留先删）。
  if (!remoteOnly) {
    const { writeFile, rm } = await import('node:fs/promises');
    const sidecar = new URL('./extension/dist/build-info.json', import.meta.url);
    if (release) {
      await writeFile(sidecar, JSON.stringify({ version: pkg.version, channel }));
    } else {
      await rm(sidecar, { force: true });
    }
  }
}
