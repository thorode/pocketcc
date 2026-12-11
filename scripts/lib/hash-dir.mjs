// 构建期共用：目录内容摘要。发布包与 dev 产物共用同一口径，
// 保证「版本号@摘要前 8 位」在两种形态下含义一致。
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

/**
 * 对目录内全部文件按相对路径字典序依次喂入「路径\0内容\0」，算 sha256。
 * @param {string} dir 目录路径（正斜杠；相对路径按调用方 cwd 展开）
 * @param {{skip?: string[]}} [opt] 相对路径黑名单，用 / 分隔，如 ['dist/shell-id.json']
 * @returns {Promise<string>} 小写十六进制摘要
 */
export async function hashDir(dir, opt = {}) {
  const skip = new Set(opt.skip || []);
  const hash = createHash('sha256');
  const walk = async (rel) => {
    const ents = await readdir(rel ? `${dir}/${rel}` : dir, { withFileTypes: true });
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip.has(r)) continue;
      if (e.isDirectory()) {
        await walk(r);
      } else {
        hash.update(`${r}\0`);
        hash.update(await readFile(`${dir}/${r}`));
        hash.update('\0');
      }
    }
  };
  await walk('');
  return hash.digest('hex');
}
