// 夺宝奇兵「密码大爆炸」聊天汇总纯函数测试（codebox.js）：完整视图切段、局部数字串（2 人队队友只报一位）、
// 全角/空白/标点归一、跨发送者按消息时间「后说覆盖先说」的二次修正（单人 / 多人同一规则）。
// 零 DOM 依赖：codebox.js 无 import，node 直测。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignPartial,
  merge,
  mergePeerMsgs,
  parseCodeSegments,
  viewToStr,
} from '../../extension/src/feats/activity/cs-hunt/codebox.js';

/** 只取完整视图片段（断言用） */
function views(text) {
  return parseCodeSegments(text)
    .filter((s) => s.view)
    .map((s) => s.view);
}

/** 只取局部数字串片段（断言用） */
function digits(text) {
  return parseCodeSegments(text)
    .filter((s) => s.digits)
    .map((s) => s.digits);
}

/** 构造一条聊天条目（时间按数组顺序由测试语义决定，mergePeerMsgs 只认传入顺序） */
function entry(uid, text) {
  return { uid: uid, segs: parseCodeSegments(text) };
}

test('完整视图：数字/掩码混合、尾部多打掩码均按定长 5 收取', () => {
  assert.deepEqual(views('95185'), [[9, 5, 1, 8, 5]]);
  assert.deepEqual(views('9----'), [[9, -1, -1, -1, -1]]);
  assert.deepEqual(views('xxxx5'), [[-1, -1, -1, -1, 5]]);
  assert.deepEqual(views('???8?'), [[-1, -1, -1, 8, -1]]);
  assert.deepEqual(views('0?????'), [[0, -1, -1, -1, -1]]);
  assert.deepEqual(views('???0??'), [[-1, -1, -1, 0, -1]]);
  assert.deepEqual(views('0?????'), views('０?????')); // 全角数字同归一
});

test('局部数字串：单个数字（含全角/前后空白/句读标点）切为 digits 片段', () => {
  assert.deepEqual(digits('1'), [[1]]);
  assert.deepEqual(digits('１'), [[1]]);
  assert.deepEqual(digits(' ９ '), [[9]]);
  assert.deepEqual(digits('\u3000８\u3000'), [[8]]); // 全角空格
  assert.deepEqual(digits('9。'), [[9]]);
  assert.deepEqual(digits('帮看下，１２，谢谢'), [[1, 2]]);
});

test('局部数字串：数字被其它符号/掩码包裹，仍提取裸数字', () => {
  assert.deepEqual(digits('-1'), [[1]]); // 横线打头（"-1" 不是负数）
  assert.deepEqual(digits('=1'), [[1]]);
  assert.deepEqual(digits('1?'), [[1]]);
  assert.deepEqual(digits('???8'), [[8]]);
  assert.deepEqual(digits('- 9'), [[9]]); // 符号与数字间有空格
});

test('中文数字：单字、整串视图、混掩码视图均可解析', () => {
  assert.deepEqual(digits('一'), [[1]]);
  assert.deepEqual(digits('九'), [[9]]);
  assert.deepEqual(digits('〇'), [[0]]);
  assert.deepEqual(digits('零'), [[0]]);
  assert.deepEqual(views('四三五零一'), [[4, 3, 5, 0, 1]]);
  assert.deepEqual(views('四三五？一'), [[4, 3, 5, -1, 1]]);
});

test('同一句里整串视图与修正数字并存：两类片段都保留且有序', () => {
  const segs = parseCodeSegments('435-0 1');
  assert.deepEqual(
    segs.map((s) => (s.view ? 'view' : 'digits')),
    ['view', 'digits'],
  );
});

test('噪声段丢弃：超长纯数字串/英文单词/纯掩码', () => {
  assert.deepEqual(parseCodeSegments('123456'), []);
  assert.deepEqual(parseCodeSegments('hello'), []);
  assert.deepEqual(parseCodeSegments('??????'), []);
});

test('alignPartial：个数与本端未知位相等才按序对位，否则弃', () => {
  assert.deepEqual(alignPartial([9], [2, 1, 7, 1, -1]), [2, 1, 7, 1, 9]);
  assert.deepEqual(alignPartial([4, 7], [2, -1, 7, -1, 1]), [2, 4, 7, 7, 1]);
  assert.equal(alignPartial([9], [2, -1, 7, -1, 1]), null); // 1 个数字对 2 个未知位
  assert.equal(alignPartial([9], [2, 1, 7, 1, 0]), null); // 本端无未知位
});

test('2 人队：队友只报一位填进本端唯一掩码位', () => {
  const own = [4, 3, 5, -1, 0];
  const peer = mergePeerMsgs([entry('a', '1')], own);
  assert.deepEqual(peer, [-1, -1, -1, 1, -1]);
  assert.deepEqual(merge([own, peer]), [4, 3, 5, 1, 0]);
});

test('2 人队：队友先报一位再纠正，后发数字覆盖先发数字', () => {
  const own = [4, 3, 5, -1, 0];
  const peer = mergePeerMsgs([entry('a', '1'), entry('a', '不对，是９')], own);
  assert.deepEqual(merge([own, peer]), [4, 3, 5, 9, 0]);
});

test('2 人队：先发整串视图、后发一位修正，同样以修正为准', () => {
  const own = [4, 3, 5, -1, 0];
  const peer = mergePeerMsgs([entry('a', '435-0'), entry('a', ' 7 ')], own);
  // 队友整串已知 4 位、修正只报 1 位：对不齐其已知位，退回按本端唯一未知位对位
  assert.deepEqual(merge([own, peer]), [4, 3, 5, 7, 0]);
});

test('5 人队：本端 4 掩码，队友只报一位对不齐 → 整条弃（等完整视图）', () => {
  const own = [2, -1, -1, -1, -1];
  assert.equal(mergePeerMsgs([entry('a', '7')], own), null);
  assert.equal(mergePeerMsgs([entry('a', '12')], own), null);
  const peer = mergePeerMsgs([entry('a', '?1?35')], own);
  assert.deepEqual(merge([own, peer]), [2, 1, -1, 3, 5]);
});

test('5 人队：队友先发完整视图、后只发一位修正，按他自己报过的已知位对位', () => {
  const own = [2, -1, -1, -1, -1];
  const peer = mergePeerMsgs([entry('a', '?3???'), entry('a', '9')], own);
  assert.deepEqual(merge([own, peer]), [2, 9, -1, -1, -1]);
});

test('5 人队：队友先发整串视图、后裸数字纠正该位（---9- → 8）', () => {
  const own = [2, 1, -1, -1, -1];
  const peer = mergePeerMsgs([entry('a', '---9-'), entry('a', '8')], own);
  assert.deepEqual(merge([own, peer]), [2, 1, -1, 8, -1]);
});

test('多人：各自修正互不串位，同一位置以后说为准（跨发送者也适用）', () => {
  const own = [2, -1, -1, -1, -1];
  // a 报第 2 位=3、b 报第 2 位=1（b 更晚），a 再纠正为 9（最晚）→ 9 胜出
  const peer = mergePeerMsgs([entry('a', '?3???'), entry('b', '?1???'), entry('a', '9')], own);
  assert.deepEqual(merge([own, peer]), [2, 9, -1, -1, -1]);
});

test('多人：每个队友补不同位，裸数字修正落到各自报过的位', () => {
  const own = [2, -1, -1, -1, -1];
  const peer = mergePeerMsgs(
    [entry('a', '?3???'), entry('b', '???5?'), entry('a', '7'), entry('b', '4')],
    own,
  );
  assert.deepEqual(merge([own, peer]), [2, 7, -1, 4, -1]);
});

test('多人：多名队友整串视图逐位互补，本端已知位恒优先', () => {
  const own = [2, 1, -1, -1, -1];
  const peer = mergePeerMsgs([entry('a', '215??'), entry('b', '21??0')], own);
  assert.deepEqual(merge([own, peer]), [2, 1, 5, -1, 0]);
  // 若队友报错本端已知位，本端仍优先
  const bad = mergePeerMsgs([entry('a', '995??')], own);
  assert.deepEqual(merge([own, bad]), [2, 1, 5, -1, -1]);
});

test('2 人队：队友只发「-1---」完整视图（1 位已知 + 4 掩码），补进本端唯一掩码位', () => {
  assert.deepEqual(views('-1---'), [[-1, 1, -1, -1, -1]]);
  const own = [4, -1, 5, 3, 0];
  const peer = mergePeerMsgs([entry('a', '-1---')], own);
  assert.deepEqual(merge([own, peer]), [4, 1, 5, 3, 0]);
  // 若队友已知位落在本端已知位上（非互补位），不产生新信息，本端视图不变
  const own2 = [4, 3, 5, -1, 0];
  assert.equal(mergePeerMsgs([entry('a', '-1---')], own2), null);
  assert.deepEqual(merge([own2, null]), [4, 3, 5, -1, 0]);
  // 同一句里带说明文字也能切出该完整视图
  assert.deepEqual(views('我这里是-1---'), [[-1, 1, -1, -1, -1]]);
});

test('2 人队：队友先报「-1---」再报裸数字纠正，仍按他报过的已知位落位', () => {
  const own = [4, -1, 5, 3, 0];
  const peer = mergePeerMsgs([entry('a', '-1---'), entry('a', '7')], own);
  assert.deepEqual(merge([own, peer]), [4, 7, 5, 3, 0]);
});

test('viewToStr 仍按定长 5 输出（广播契约不变）', () => {
  assert.equal(viewToStr([4, 3, 5, -1, 0]), '435-0');
  assert.equal(viewToStr([-1, -1, -1, 9, -1]), '---9-');
});
