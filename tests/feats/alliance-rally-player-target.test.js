// 联盟集结 · 「打玩家」集结拦截守卫。
// 动机：12003 自学习曾把玩家王座（pointType=10 Throne，占座者是玩家）学成面板行 #1001。默认未勾选虽不会自动打，
//   但用户明确不要这类行。两道闸：
//   ① FAMILY_GATES 增加 pt=10 玩家王座 always 拒绝（catalog() 的 familyReject 过滤同时让已落盘的学习行消失）；
//   ② playerTargetReject 按载荷 targetUid/targetPlayerInfo 判定（打怪 4 族 4.7 万条语料恒为空，打玩家必带），
//      在 learnTarget 与加入闸门两处调用，覆盖未来新增未登记的 PVP 实体。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../extension/src/feats/alliance/alliance-rally/index.js',
  ),
  'utf8',
);

test('玩家王座 pt=10 在 FAMILY_GATES 中 always 拒绝', () => {
  assert.match(src, /const PT_THRONE = 10;/);
  assert.match(src, /\{\s*pt:\s*PT_THRONE,\s*always:\s*'玩家王座 PVP 集结'\s*\}/);
});

test('playerTargetReject 按载荷玩家身份字段拒绝，并接入学习与加入两处', () => {
  const fnAt = src.indexOf('function playerTargetReject(');
  assert.ok(fnAt > 0, '缺少 playerTargetReject 定义');
  const fnBody = src.slice(fnAt, src.indexOf('function catalog('));
  assert.match(fnBody, /targetUid/);
  assert.match(fnBody, /targetPlayerInfo/);

  const learnAt = src.indexOf('function learnTarget(');
  const learnBody = src.slice(learnAt, src.indexOf('function persistTargets('));
  assert.match(learnBody, /playerTargetReject\(d\)/, 'learnTarget 必须拒学玩家目标');

  const pushAt = src.indexOf('function onAssemblyCreated(');
  const pushBody = src.slice(pushAt, src.indexOf('function isOwnRally('));
  const hits = pushBody.match(/playerTargetReject\(d\)/g) || [];
  assert.ok(hits.length >= 2, '推送路径须在学习前与加入前各拦一次，实际=' + hits.length);
});
