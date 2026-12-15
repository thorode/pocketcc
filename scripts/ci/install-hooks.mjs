#!/usr/bin/env node
/**
 * 安装本地 CI 的 git hooks（幂等、离线、零依赖）。
 *
 * 做什么：
 *   - 把 core.hooksPath 指到版本化的 .githooks/；仅当未设置或已指向 .githooks，
 *     绝不覆盖别人已有的自定义 hooks 路径；
 *   - POSIX 下给 hook 补 755（仓库在 Windows 上提交时 git 可能只记录 644）；
 *   - 不在 git 工作区内（如解压 tarball）时静默跳过。
 *
 * 触发时机：npm install（prepare 生命周期）/ npm run setup。
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const HOOKS_DIR = '.githooks';
const HOOK_FILES = ['pre-commit', 'pre-push'];

function git(args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

const inside = git(['rev-parse', '--is-inside-work-tree']);
if (inside.status !== 0 || (inside.stdout || '').trim() !== 'true') {
  console.log('[ci] 当前目录不是 git 工作区，跳过 hooks 安装。');
  process.exit(0);
}

const missing = HOOK_FILES.filter((f) => !existsSync(join(ROOT, HOOKS_DIR, f)));
if (missing.length) {
  console.error(`[ci] ${HOOKS_DIR}/ 缺少 hook 文件: ${missing.join(', ')}`);
  process.exit(1);
}

const current = git(['config', '--local', '--get', 'core.hooksPath']);
const currentValue = current.status === 0 ? current.stdout.trim() : '';
if (currentValue === HOOKS_DIR) {
  console.log(`[ci] hooks 已启用（core.hooksPath=${HOOKS_DIR}）。`);
} else if (!currentValue) {
  const set = git(['config', '--local', 'core.hooksPath', HOOKS_DIR]);
  if (set.status !== 0) {
    console.error(`[ci] 写入 core.hooksPath 失败: ${(set.stderr || '').trim()}`);
    process.exit(1);
  }
  console.log(`[ci] 已启用本地 CI hooks（core.hooksPath=${HOOKS_DIR}）。`);
} else {
  console.log(
    `[ci] 检测到自定义 core.hooksPath=${currentValue}，不覆盖。` +
      ` 如需启用本地 CI，请手动执行: git config --local core.hooksPath ${HOOKS_DIR}`,
  );
}

if (process.platform !== 'win32') {
  for (const f of HOOK_FILES) {
    try {
      chmodSync(join(ROOT, HOOKS_DIR, f), 0o755);
    } catch (err) {
      console.warn(`[ci] chmod ${HOOKS_DIR}/${f} 失败: ${err.message}`);
    }
  }
}
