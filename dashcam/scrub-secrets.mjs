#!/usr/bin/env node
/* global console */
// 历史落盘脱敏：把 store 下已写入的 token 等凭证字段替换为 ***。
// 默认只扫描（dry-run），加 --apply 才重写文件；不生成备份（备份本身就是一份明文凭证）。
// 建议先停掉 dashcam 接收服务（npm start 那个进程）再 --apply，避免与 append 写竞争。
//
// 用法：
//   node scrub-secrets.mjs                # 扫描，报告哪些文件含敏感字段
//   node scrub-secrets.mjs --apply        # 原地重写（逐行流式，临时文件 + rename）
//   node scrub-secrets.mjs --root <目录>  # 指定落盘根（默认 ./store）
import { once } from 'node:events';
import { createReadStream, createWriteStream, existsSync, promises as fs } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import process from 'node:process';
import { redactJsonText } from '../extension/src/core/redact.js';

/** @type {string[]} 解析后的参数 */
const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
const rootAt = argv.indexOf('--root');
const ROOT = path.resolve(rootAt >= 0 && argv[rootAt + 1] ? argv[rootAt + 1] : 'store');

/**
 * 递归收集待扫描文件（只处理 dashcam 实际写出的 NDJSON，索引文件也一并过一遍）
 * @param {string} dir 目录
 * @param {string[]} out 输出
 * @returns {Promise<string[]>}
 */
async function collect(dir, out) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return out;
    throw e;
  }
  for (const ent of entries) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) await collect(p, out);
    else if (ent.isFile() && p.endsWith('.ndjson')) out.push(p);
  }
  return out;
}

/**
 * 流式重写单个文件：先扫描命中才写临时文件，避免为全量未命中的 48GB 反复落盘。
 * @param {string} file 原文件
 * @returns {Promise<{file:string, changed:boolean, lines:number}>}
 */
async function scrubFile(file) {
  if (!(await scanFile(file))) return { file, changed: false, lines: 0 };
  const tmp = `${file}.scrub-${process.pid}.tmp`;
  const input = createReadStream(file, { encoding: 'utf8' });
  const output = createWriteStream(tmp, { encoding: 'utf8' });
  const rl = createInterface({ input, crlfDelay: Infinity });
  let lines = 0;
  try {
    for await (const line of rl) {
      if (!output.write(redactJsonText(line) + '\n')) await once(output, 'drain');
      lines += 1;
    }
    await new Promise((resolve, reject) => output.end((err) => (err ? reject(err) : resolve())));
    await fs.rename(tmp, file);
    return { file, changed: true, lines };
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

/**
 * 只扫描：逐行判断，命中即停；不把整份文件读进内存（大会话可达数百 MB）。
 * @param {string} file 原文件
 * @returns {Promise<boolean>} 是否含敏感字段
 */
async function scanFile(file) {
  const input = createReadStream(file, { encoding: 'utf8' });
  const rl = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (redactJsonText(line) !== line) return true;
    }
    return false;
  } finally {
    rl.close();
    input.destroy();
  }
}

/**
 * 入口：扫描或应用，最后打印汇总。
 */
async function main() {
  if (!existsSync(ROOT)) {
    console.error(`[scrub] store not found: ${ROOT}`);
    process.exit(1);
  }
  const files = await collect(ROOT, []);
  console.log(`[scrub] root=${ROOT} files=${files.length} mode=${apply ? 'APPLY' : 'DRY-RUN'}`);
  if (apply) console.log('[scrub] 建议确认 dashcam 接收服务已停止；将原地重写，不生成备份。');
  let hit = 0;
  let failed = 0;
  for (const f of files) {
    try {
      if (apply) {
        const r = await scrubFile(f);
        if (r.changed) {
          hit += 1;
          console.log(`[scrub] rewritten ${path.relative(ROOT, f)} (${r.lines} lines)`);
        }
      } else {
        if (await scanFile(f)) {
          hit += 1;
          console.log(`[scrub] contains secrets: ${path.relative(ROOT, f)}`);
        }
      }
    } catch (e) {
      failed += 1;
      console.error(`[scrub] failed ${path.relative(ROOT, f)}: ${e.message}`);
    }
  }
  console.log(`[scrub] done: ${hit} ${apply ? 'rewritten' : 'matched'} file(s), ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error('[scrub] fatal:', e);
  process.exit(2);
});
