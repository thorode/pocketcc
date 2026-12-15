#!/usr/bin/env node
/**
 * 本地 CI 编排器（零新增依赖、完全离线）：把仓库既有检查串成 fast / full / replay 三档。
 *
 * 用法：
 *   node scripts/ci/run.mjs [--stage=fast|full|replay|all] [--keep-going] [--keep=N] [--show-last]
 *   --stage     档位（默认 full）
 *   --keep-going  单步失败后继续跑完（默认立即中止）
 *   --keep=N    报告保留份数（默认 10）
 *   --show-last 打印最近一次报告后退出
 *
 * 约定：
 *   - 每步都是「node <脚本> <参数>」独立子进程，不经 npm：避开 lifecycle 重复触发（prebuild 已含 arch）；
 *   - 不经过 shell，Windows / Linux / macOS 行为一致；
 *   - fast 档只查 git 暂存区的 JS/JSON（prettier + eslint，pre-commit 用）——格式闸门按改动增量收口，
 *     不把仓库历史格式漂移一次性扫进来；full 档跑全量闸门（lint / arch / test / ui snapshot / build，pre-push 用）；
 *   - 结果写 .ci/reports/<时间戳>/{report.md,report.json,logs/}，.ci/last.json 指向最近一次。
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const REPORTS_DIR = join(ROOT, '.ci', 'reports');
const LAST_FILE = join(ROOT, '.ci', 'last.json');
const MANIFEST_DIR = join(ROOT, 'scripts', 'verify-manifests');

const BIN = {
  eslint: join(ROOT, 'node_modules/eslint/bin/eslint.js'),
  prettier: join(ROOT, 'node_modules/prettier/bin/prettier.cjs'),
  depcruise: join(ROOT, 'node_modules/dependency-cruiser/bin/dependency-cruiser.mjs'),
};
const MAX_BUFFER = 64 * 1024 * 1024;

function parseArgs(argv) {
  const opt = { stage: 'full', keepGoing: false, keep: 10, showLast: false };
  for (const arg of argv) {
    if (arg === '--show-last') opt.showLast = true;
    else if (arg === '--keep-going') opt.keepGoing = true;
    else if (arg === '--staged')
      continue; // fast 档天然只查暂存区，保留此旗标供 hook 自述
    else if (arg.startsWith('--stage=')) opt.stage = arg.slice('--stage='.length);
    else if (arg.startsWith('--keep='))
      opt.keep = Math.max(1, Number(arg.slice('--keep='.length)) || 10);
    else {
      console.error(`[ci] 未知参数: ${arg}`);
      process.exit(2);
    }
  }
  return opt;
}

function gitOut(args) {
  const ret = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return ret.status === 0 ? (ret.stdout || '').trim() : '';
}

function shortSha() {
  return gitOut(['rev-parse', '--short', 'HEAD']) || 'unknown';
}

function branchName() {
  return gitOut(['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown';
}

function dirtyCount() {
  const porcelain = gitOut(['status', '--porcelain']);
  return porcelain ? porcelain.split(/\r?\n/).length : 0;
}

function stamp(date) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

function fmtDuration(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

function slugOf(name) {
  return name
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

function step(name, script, args, timeoutMs = 300000) {
  return { name, cmd: process.execPath, args: [script, ...args], timeoutMs };
}

function skip(name, reason) {
  return { name, skip: reason };
}

function stagedFiles() {
  const ret = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (ret.status !== 0) return [];
  return (ret.stdout || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function fastSteps() {
  const staged = stagedFiles();
  const lintable = staged.filter((f) => /\.(js|mjs|cjs)$/.test(f));
  const formattable = staged.filter((f) => /\.(js|mjs|cjs|json)$/.test(f));
  const steps = [];
  steps.push(
    formattable.length
      ? step('format (staged)', BIN.prettier, ['--check', ...formattable], 120000)
      : skip('format (staged)', '暂存区没有 JS/JSON 变更'),
  );
  steps.push(
    lintable.length
      ? step('lint (staged)', BIN.eslint, lintable, 120000)
      : skip('lint (staged)', '暂存区没有 JS 变更'),
  );
  return steps;
}

function fullSteps() {
  return [
    step('lint (eslint)', BIN.eslint, ['.'], 180000),
    step(
      'arch (dependency-cruiser)',
      BIN.depcruise,
      ['extension/src', '--config', '.dependency-cruiser.cjs'],
      120000,
    ),
    step('arch (size guard)', 'scripts/arch-size-guard.mjs', [], 120000),
    step('arch (slice fns)', 'scripts/check-slice-fns.mjs', [], 120000),
    { name: 'test (node --test)', cmd: process.execPath, args: ['--test'], timeoutMs: 600000 },
    step('ui snapshot (--check)', 'scripts/ui-snapshot.mjs', ['--check'], 120000),
    step('build (esbuild dev)', 'esbuild.config.mjs', [], 180000),
  ];
}

async function replaySteps() {
  if (!existsSync(MANIFEST_DIR)) return [skip('replay', 'scripts/verify-manifests 不存在')];
  const ids = readdirSync(MANIFEST_DIR)
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => basename(f, '.mjs'))
    .sort();
  const steps = [];
  for (const id of ids) {
    let reason = '';
    try {
      const mod = await import(pathToFileURL(join(MANIFEST_DIR, `${id}.mjs`)).href);
      const recs = Array.isArray(mod.default && mod.default.defaultRecs)
        ? mod.default.defaultRecs
        : [];
      const missing = recs.filter((p) => !existsSync(resolve(ROOT, p)));
      if (missing.length) reason = `缺本机录制 ${missing.length} 份（dashcam/store 不入库）`;
    } catch (err) {
      reason = `manifest 导入失败: ${err.message}`;
    }
    steps.push(
      reason
        ? skip(`replay ${id}`, reason)
        : { ...step(`replay ${id}`, 'scripts/replay/run.mjs', ['--manifest', id], 900000) },
    );
  }
  return steps;
}

async function collectSteps(stage) {
  if (stage === 'fast') return fastSteps();
  if (stage === 'replay') return replaySteps();
  if (stage === 'full') return fullSteps();
  return [...fullSteps(), ...(await replaySteps())];
}

function execute(s, logFile) {
  const started = Date.now();
  const ret = spawnSync(s.cmd, s.args, {
    cwd: ROOT,
    timeout: s.timeoutMs,
    maxBuffer: MAX_BUFFER,
    encoding: 'utf8',
    env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  const ms = Date.now() - started;
  const stdout = ret.stdout || '';
  const stderr = ret.stderr || '';
  const header = `$ ${[s.cmd, ...s.args].join(' ')}\n\n`;
  writeFileSync(logFile, `${header}--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}\n`, 'utf8');
  let status = 'PASS';
  let detail = '-';
  if (ret.error) {
    status = 'FAIL';
    detail =
      ret.error.code === 'ETIMEDOUT'
        ? `超时（>${Math.round(s.timeoutMs / 1000)}s）`
        : String(ret.error.message || ret.error.code || 'spawn error');
  } else if (ret.status !== 0) {
    status = 'FAIL';
    detail = `退出码 ${ret.status}`;
  }
  return { status, detail, ms, stdout, stderr, log: basename(logFile) };
}

function pruneReports(keep) {
  if (!existsSync(REPORTS_DIR)) return;
  const dirs = readdirSync(REPORTS_DIR)
    .filter((f) => /^\d{8}-\d{6}$/.test(f) && statSync(join(REPORTS_DIR, f)).isDirectory())
    .sort();
  for (const name of dirs.slice(0, Math.max(0, dirs.length - keep))) {
    rmSync(join(REPORTS_DIR, name), { recursive: true, force: true });
  }
}

function localTime(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
    `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  );
}

function writeReport(meta, results, dir) {
  const rows = results.map((r, i) => {
    const reason = r.status === 'SKIP' ? r.detail : r.detail === '-' ? '-' : r.detail;
    return `| ${i + 1} | ${r.name} | ${r.status} | ${r.ms ? fmtDuration(r.ms) : '-'} | ${reason} |`;
  });
  const dirty = meta.dirty > 0 ? `工作区有 ${meta.dirty} 处未提交变更` : '工作区干净';
  const md = [
    '# 本地 CI 报告',
    '',
    `- 时间：${localTime(meta.startedAt)}`,
    `- 分支：${meta.branch} @ ${meta.head}（${dirty}）`,
    `- 档位：${meta.stage}`,
    `- 结果：${meta.ok ? '通过' : '失败'}`,
    `- 总耗时：${fmtDuration(meta.durationMs)}`,
    '',
    '| # | 步骤 | 结果 | 耗时 | 说明 |',
    '|---|------|------|------|------|',
    ...rows,
    '',
    '逐步日志见同目录 `logs/`；命令与仓库无远端依赖，可直接复现。',
    '',
  ].join('\n');
  writeFileSync(join(dir, 'report.md'), md, 'utf8');
  writeFileSync(
    join(dir, 'report.json'),
    `${JSON.stringify({ ...meta, results }, null, 2)}\n`,
    'utf8',
  );
}

function showLast() {
  if (!existsSync(LAST_FILE)) {
    console.error('[ci] 还没有任何报告，先跑一次 `npm run verify`。');
    process.exit(1);
  }
  const last = JSON.parse(readFileSync(LAST_FILE, 'utf8'));
  const report = join(ROOT, last.report, 'report.md');
  if (!existsSync(report)) {
    console.error(`[ci] 报告已被清理：${last.report}`);
    process.exit(1);
  }
  process.stdout.write(readFileSync(report, 'utf8'));
}

async function main() {
  const opt = parseArgs(process.argv.slice(2));
  if (opt.showLast) return showLast();
  if (!['fast', 'full', 'replay', 'all'].includes(opt.stage)) {
    console.error(`[ci] 未知档位: ${opt.stage}（可选 fast/full/replay/all）`);
    process.exit(2);
  }

  const steps = await collectSteps(opt.stage);
  const started = new Date();
  const dir = join(REPORTS_DIR, stamp(started));
  const logs = join(dir, 'logs');
  mkdirSync(logs, { recursive: true });

  const startedAt = started.toISOString();
  const t0 = Date.now();
  const results = [];
  for (const s of steps) {
    if (s.skip) {
      results.push({ name: s.name, status: 'SKIP', detail: s.skip, ms: 0, log: null });
      console.log(`[ci] SKIP  ${s.name} — ${s.skip}`);
      continue;
    }
    console.log(`[ci] RUN   ${s.name}`);
    const logFile = join(
      logs,
      `${String(results.length + 1).padStart(2, '0')}-${slugOf(s.name)}.log`,
    );
    const r = execute(s, logFile);
    results.push({ name: s.name, status: r.status, detail: r.detail, ms: r.ms, log: r.log });
    if (r.status === 'PASS') {
      console.log(`[ci] PASS  ${s.name} (${fmtDuration(r.ms)})`);
    } else {
      console.log(`[ci] FAIL  ${s.name} (${fmtDuration(r.ms)}) — ${r.detail}`);
      const out = `${r.stdout}${r.stderr}`.trimEnd();
      if (out) process.stdout.write(`${out}\n`);
      if (!opt.keepGoing) break;
    }
  }

  const ok = results.every((r) => r.status !== 'FAIL');
  const meta = {
    stage: opt.stage,
    ok,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - t0,
    branch: branchName(),
    head: shortSha(),
    dirty: dirtyCount(),
  };
  writeReport(meta, results, dir);
  writeFileSync(
    LAST_FILE,
    `${JSON.stringify({ report: `.ci/reports/${basename(dir)}`, stage: opt.stage, ok }, null, 2)}\n`,
    'utf8',
  );
  pruneReports(opt.keep);

  const pass = results.filter((r) => r.status === 'PASS').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;
  const failed = results.length - pass - skipped;
  console.log(
    `\n[ci] ${ok ? '通过' : '失败'}: PASS ${pass} / SKIP ${skipped} / FAIL ${failed}` +
      ` — ${fmtDuration(meta.durationMs)}`,
  );
  console.log(`[ci] 报告: .ci/reports/${basename(dir)}/report.md`);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(`[ci] 编排器异常: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
