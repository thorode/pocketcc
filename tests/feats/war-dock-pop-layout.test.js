// 回归：战备坞统一弹层标准（用户确认的补员气泡/抽屉交互作为所有槽的标准方案）
// 期望：所有槽共用 .pop 300×430 固定窗（小屏抽屉 68vh）、固定头尾 + 唯一滚动正文 .bd；
// 渠道行 flex-wrap 不挤压；报告态正文内独立滚动、材料汇总页不改变外高。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(
  new URL('../../extension/src/feats/battle/war-dock/dock/view.js', import.meta.url),
  'utf8',
);

test('war-dock 标准弹层：.pop 统一 300×430 flex 壳，小屏抽屉 68vh，旧 plan/wide 变体移除', () => {
  const popStart = src.indexOf('.pop {');
  assert.ok(popStart > 0);
  const popBlock = src.slice(popStart, src.indexOf('.pop[hidden]', popStart));
  assert.match(popBlock, /width:\s*300px;/);
  assert.match(popBlock, /height:\s*430px;/);
  assert.match(popBlock, /display:\s*flex;\s*flex-direction:\s*column;\s*overflow:\s*hidden;/);
  assert.match(src, /\.pop\[hidden\]\s*\{\s*display:\s*none;?\s*\}/);
  const sheet = src.indexOf('.pop.sheet {');
  assert.ok(sheet > popStart, '.pop.sheet 必须写在 .pop 之后覆盖宽度');
  assert.ok(
    src.includes(
      '.pop.sheet { left: 8px; right: 8px; bottom: 8px; top: auto; width: auto; max-height: 68vh; }',
    ),
  );
  assert.equal(src.includes('.pop.plan'), false, '计划态不再单独定义外壳');
  assert.equal(src.includes('.pop.wide'), false, '维修确认不再单独定义宽度');
});

test('war-dock 标准弹层：固定头尾 + 唯一滚动正文，内部列表不再各自限高', () => {
  assert.match(
    src,
    /\.pop \.hd, \.pop \.sub, \.pop \.cntline, \.pop \.herowarn, \.pop \.prog, \.pop \.progtxt, \.pop \.acts \{ flex: none; \}/,
  );
  assert.ok(src.includes('.pop .bd { flex: 1 1 auto; min-height: 0; overflow: auto; }'));
  assert.ok(src.includes('.pop .opts { display: grid; gap: 6px; }'));
  assert.ok(src.includes('.pop .mlist { display: grid; gap: 5px; }'));
  assert.match(src, /\.pop \.chs \{ display: grid; gap: 4px; \}/);
  assert.equal(src.includes('.pop .opts { display: grid; gap: 6px; max-height'), false);
  assert.equal(src.includes('.pop .mlist { display: grid; gap: 5px; max-height'), false);
  assert.equal(src.includes('.pop .chs { display: grid; gap: 4px; max-height'), false);
  assert.match(src, /\.pop \.miss \{ margin-top: 4px; display: grid; gap: 3px; \}/);
});

test('war-dock 气泡：渠道行弹性换行，原因列不再挤压渠道名', () => {
  const ch = src.slice(src.indexOf('.pop .ch {'), src.indexOf('.pop .fold {'));
  assert.match(ch, /display:\s*flex;\s*flex-wrap:\s*wrap;/);
  assert.equal(ch.includes('grid-template-columns'), false);
  assert.match(ch, /\.pop \.ch \.take\.done \{[^}]*max-width:\s*12em;/);
});

test('war-dock 补员计划：渠道恢复逐条行框（.chs/.ch），不保留兵种分节/紧凑顺序条样式', () => {
  assert.ok(src.indexOf('.pop .chs {') > 0, '应保留逐条渠道清单样式');
  assert.ok(src.indexOf('.pop .ch {') > 0, '应保留逐条渠道行样式');
  assert.equal(src.includes('.pop .rts'), false);
  assert.equal(src.includes('.pop .pitem'), false);
  assert.match(src, /\.pop \.ch \{[^}]*padding: 4px 8px;/);
});

test('war-dock 气泡：positionPop 测量前清掉旧内联宽度', () => {
  const pos = src.indexOf('function positionPop');
  assert.ok(pos > 0);
  const body = src.slice(pos, pos + 900);
  const clear = body.indexOf("popEl.style.width = '';");
  const measure = body.indexOf('popEl.offsetWidth');
  assert.ok(clear > 0 && measure > clear, '先清内联宽度再读 offsetWidth');
});

// 回归：机甲媒体带曾用 .visual.mecha，撞上坞槽图标通用 .mecha{width:56px;height:56px}，
// 媒体被压成 56px 宽（机甲图/芯片九宫格都挤在左侧）
test('war-dock 气泡：机甲媒体带不复用坞槽 .mecha 类，压缩后媒体修饰类独立命名', () => {
  // 机甲页补信息行/芯片页补属性汇总后，媒体带让出高度（140px，出征中 128px）
  assert.match(src, /\.pop \.visual\.mecha-stage \{ height: 140px/);
  assert.match(src, /\.pop \.visual\.mecha-stage\.sm \{ height: 128px/);
  assert.match(src, /\.pop \.visual\.mecha-stage\.chips \{/);
  assert.equal(src.includes('.pop .visual.mecha '), false);
  assert.equal(src.includes('.pop .visual.mecha {'), false);
  assert.equal(src.includes('.pop .visual.mecha.chips'), false);
});

// 芯片组改弧形摆放 + 详情浮层；词条进浮层滚动，不再在卡内汇总区撑高 430px 外框
test('war-dock 气泡：芯片弧形摆放 + 详情浮层，不撑高卡片', () => {
  assert.match(src, /\.pop \.chipboard\.arc \{ position: absolute; inset: 7px; display: block; \}/);
  assert.match(
    src,
    /\.pop \.chipboard\.arc \.chipcell\.core \{ width: 64px; height: 64px; left: 50%; top: 50%; \}/,
  );
  assert.match(src, /\.pop \.chiplayer \{ position: absolute; inset: 0;/);
  assert.match(src, /\.pop \.chipdetail \{[^}]*width: 272px;/);
  // 芯片页保留头部 TAB 后需让出 ~32px：套装行与行距收窄，保证 430 卡内 .bd 不滚动
  assert.match(src, /\.pop \.setlist \{ display: grid; gap: 3px; \}/);
  assert.match(src, /\.pop \.setrow \{[^}]*padding: 3px 8px; \}/);
  assert.equal(src.includes('.pop .chipattrs'), false);
  assert.equal(src.includes('.pop .agrid'), false);
});

test('war-dock 计划/报告：统一外高内换版面不改变外高（进度槽占位 + 报告独立滚动）', () => {
  assert.match(src, /\.pop \.progtxt \{ line-height: 14px; min-height: 14px; \}/);
  assert.match(src, /\.pop \.chs \{ display: grid; gap: 4px; \}/);
  assert.ok(
    src.includes('.pop.report .bd { display: flex; flex-direction: column; overflow: hidden; }'),
  );
  const chs = src.slice(src.indexOf('.pop.report .chs {'));
  assert.match(
    chs,
    /^\.pop\.report \.chs \{[^}]*flex: 1 1 auto;[^}]*min-height: 0;[^}]*overflow: auto;/,
  );
  assert.match(src, /\.pop \.costview \{[^}]*display: flex; flex-direction: column;/);
  assert.match(src, /\.pop \.ch\.costm \.take \{[^}]*color: #ffd166;/);
});
