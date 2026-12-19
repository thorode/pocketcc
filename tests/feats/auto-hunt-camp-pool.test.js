// 自动打野 · 难民营池（服务器真值）守卫（离线源码闸）。
// 动机：旧实现「先写信、再找兵」，兵被其它任务抢走时营地已开却无人打，信白丢（2026-12-16 实录：11 信/8 打/3 营无主）。
//   修复口径：难民营池 = 10018 tile + 10802 落点 + 本城 901 补漏的内存投影；
//   派发时先消费已开营地（不受当日配额限制），池空且明确能打（手握预设）才开信；
//   池容量 = 打野预设置数，崩溃后靠启动扫描重建（无需本地持久化）。
// 本闸防重构回退到「直接开信再找兵」或丢掉 10018 真值来源。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const srcPath = path.join(root, 'extension/src/feats/player/auto-hunt/index.js');
const constPath = path.join(root, 'extension/src/feats/player/auto-hunt/constants.js');

test('难民营池订阅 10018 tile 推送（自家营地创建/销毁真值来源）', () => {
  const consts = readFileSync(constPath, 'utf8');
  assert.match(consts, /export const PUSH_TILEINFO = 10018;/, 'PUSH_TILEINFO 常量缺失');
  const src = readFileSync(srcPath, 'utf8');
  assert.ok(
    /ctx\.on\.push\(PUSH_TILEINFO, onTilePush\)/.test(src),
    'run 必须订阅 PUSH_TILEINFO 维护难民营池',
  );
  assert.ok(/function onTilePush\(ev\)/.test(src), 'onTilePush 实现缺失');
});

test('难民营派发先消费池里营地、池空才开信（先找兵后写信）', () => {
  const src = readFileSync(srcPath, 'utf8');
  const m = src.match(/async function refugeeCampStep\([\s\S]*?\n\}/);
  assert.ok(m, 'refugeeCampStep 实现缺失');
  const body = m[0];
  const consumeAt = body.indexOf('pickOwnCamp(');
  const produceAt = body.indexOf('openRefugeeCamp(');
  assert.ok(consumeAt >= 0, '必须先从池里取已开营地（pickOwnCamp）');
  assert.ok(produceAt >= 0, '生产路径（openRefugeeCamp）缺失');
  assert.ok(consumeAt < produceAt, '消费必须先于生产：池里还有营地时不得再开信');
  const planAt = body.indexOf('pickPlan(');
  assert.ok(
    planAt >= 0 && planAt < produceAt,
    '必须手握可用预设（pickPlan）才发求救信——明确本轮能打才开',
  );
  assert.ok(
    /ownCamps\.size >= MCFG\.presets\.length/.test(body),
    '生产门槛必须包含「池容量 < 打野预设置数」（两队列最多两座营地）',
  );
});

test('难民营配额只拦开信、不拦消费；扫描失败不推断无营地', () => {
  const src = readFileSync(srcPath, 'utf8');
  assert.ok(/!quotaOpen && !seg\.openItem/.test(src), '配额满时仅跳过非营地行，营地行仍需进入消费');
  assert.ok(
    /gameData\.myWorldPos\(\)/.test(src),
    '补漏扫描必须以本城为中心（营地生成在开营者城池附近）',
  );
  const scan = src.match(/async function ensureOwnCamps\([\s\S]*?\n\}/);
  assert.ok(scan, 'ensureOwnCamps 实现缺失');
  assert.ok(
    /if \(!r\.ok\) \{[\s\S]*?return false;/.test(scan[0]),
    '901 扫描失败必须直接返回、不得清空缓存（失败≠没有营地）',
  );
  assert.ok(
    /scan-untrusted/.test(src),
    '池未核对（扫描失败/本城读不到）时必须阻断生产，不得把缓存空当无营地开信',
  );
  assert.ok(
    /lastLetterAt && now - lastLetterAt < cfg\.campLetterCooldownMs/.test(src),
    '开信冷却缺失：落点丢失/扫描失败时会盲开连发',
  );
});
