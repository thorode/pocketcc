// 异能兽培育 · WAIT 闸门（一槽一单）与 19999 红点即时唤醒守卫（离线源码闸）。
// 动机：玩家希望「有人申请即抢着生」且一天能多次接受；游戏侧接受申请无每日次数上限，但唯一培育位一次只接一单：
//   - 新申请到达靠 19999 redPointList key=10 >0 立即 kick，不再等 ACTIVE/IDLE 定时拍；
//   - 同意前必须确认自家处于 WAIT，同意成功后用 1581 应答 info 回写状态并停手，避免剩余申请连撞服务器拒绝。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const featDir = path.join(root, 'extension/src/feats/player/beast-breed');
const src = readFileSync(path.join(featDir, 'index.js'), 'utf8');
const consts = readFileSync(path.join(featDir, 'constants.js'), 'utf8');

test('19999 红点推送：订阅 PUSH_RED_POINT_CHANGE，key=10 num>0 且自动同意开启时 kick', () => {
  assert.match(consts, /export const PUSH_RED_POINT_CHANGE = 19999;/);
  assert.ok(
    /ctx\.on\.push\(PUSH_RED_POINT_CHANGE, onRedPointPush\)/.test(src),
    'run 必须订阅 PUSH_RED_POINT_CHANGE',
  );
  assert.ok(/const RED_POINT_KEY_APPLY = 10;/.test(src), '申请红点 key=10 常量缺失');
  const m = src.match(/function onRedPointPush\(ev\) \{[\s\S]*?\n\}/);
  assert.ok(m, 'onRedPointPush 实现缺失');
  const body = m[0];
  assert.match(body, /cfg\.autoAgree === 'off'/, '关自动同意时 incoming 申请无需唤醒');
  assert.ok(/Number\(p\.key\) === RED_POINT_KEY_APPLY/.test(body), '必须按 key=10 过滤');
  assert.ok(/Number\(p\.num\) > 0/.test(body), '红点数为 0/负数不得唤醒');
  assert.match(body, /cycle\.kick\(\)/);
});

test('同意申请前检查自家处于 WAIT（只认 10132/1581 回写的 breedData.info）', () => {
  assert.ok(/function homeIsWait\(\) \{[\s\S]*?\n\}/.test(src), 'homeIsWait 实现缺失');
  assert.match(src, /\(inf\.breedingStatus \| 0\) === BREED_WAIT/);
  const m = src.match(/async function agreeApplies\([\s\S]*?\n\}/);
  assert.ok(m, 'agreeApplies 实现缺失');
  assert.ok(/homeIsWait\(\) === false/.test(m[0]), '非 WAIT 时必须整段跳过，不得发 1581');
});

test('一槽一单：同意成功后回写 1581 应答 info 并立即停手', () => {
  const m = src.match(/async function agreeApplies\([\s\S]*?\n\}/);
  assert.ok(m, 'agreeApplies 实现缺失');
  const body = m[0];
  const okIdx = body.indexOf('if (ret.code === 0)');
  assert.ok(okIdx >= 0, '同意成功分支缺失');
  const okBlock = body.slice(okIdx, okIdx + 500);
  assert.match(okBlock, /applyHomeInfo\(ret\.data\.info\)/, '必须用 1581 应答 info 回写培育位状态');
  const applyAt = body.indexOf('applyHomeInfo(ret.data.info)', okIdx);
  const breakAt = body.indexOf('break;', okIdx);
  assert.ok(breakAt > okIdx, '同意成功后必须立即停止本轮，不得继续对剩余申请发 1581');
  assert.ok(applyAt > okIdx && applyAt < breakAt, '先回写状态再停手');
  assert.ok(/function applyHomeInfo\(inf\) \{[\s\S]*?\n\}/.test(src), 'applyHomeInfo 实现缺失');
});
