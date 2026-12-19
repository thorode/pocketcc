// 阿米的药剂：生效中环走蓝环并按绝对结束时刻逐秒递减（不是投影快照），未生效显示库存次数。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { createPotion } from '../../extension/src/feats/battle/war-dock/potion/index.js';
import { ringView, statusLine } from '../../extension/src/feats/battle/war-dock/gear/view.js';
import { gameData, l10n, mecha } from '../../extension/src/core/game-api.js';

const real = {
  tableRow: l10n.tableRow,
  text: l10n.text,
  itemAmount: gameData.itemAmount,
  buffStateEndTime: gameData.buffStateEndTime,
  serverNow: mecha.serverNow,
};

after(() => {
  l10n.tableRow = real.tableRow;
  l10n.text = real.text;
  gameData.itemAmount = real.itemAmount;
  gameData.buffStateEndTime = real.buffStateEndTime;
  mecha.serverNow = real.serverNow;
});

const ITEM = { id: 5101101, name: 'item_name_5101101', icon: 'tuwen1' };

function stub(over) {
  const opts = over || {};
  l10n.tableRow = (t, id) => (t === 'ITEM' && Number(id) === 5101101 ? ITEM : null);
  l10n.text = (k) => {
    if (k === 'item_name_5101101') return '狂热涂纹';
    return String(k);
  };
  gameData.itemAmount = () => (opts.stock == null ? 3 : opts.stock);
  // 按 stateId 取值（BuffPool.getStateDataById 只认 stateId）；错误传 effectId 时查询落空 → 永不生效
  gameData.buffStateEndTime = (id) => (Number(id) === 70040 ? opts.buffEnd || 0 : 0);
  mecha.serverNow = () => (opts.now == null ? 1000 : opts.now);
}

test('药剂未生效：满绿环 + 库存次数', () => {
  stub();
  const ctl = createPotion({});
  const m = ctl.projectSlot({ ref: 5101101 });
  assert.equal(m.active, false);
  assert.equal(ringView(m, 1000).badgeText, '×3');
  assert.equal(ringView(m, 1000).ratio, 1);
  assert.equal(ringView(m, 1000).color, '#8fd14f');
  assert.equal(statusLine(m, 1000), '持有 ×3 · 可叠加时长');
});

test('药剂生效中：蓝环按绝对结束时刻逐秒递减，到点回到库存态', () => {
  stub({ buffEnd: 2800 }); // 剩 1800 秒 → 满环起点
  const queried = [];
  gameData.buffStateEndTime = (id) => {
    queried.push(Number(id));
    return Number(id) === 70040 ? 2800 : 0;
  };
  const ctl = createPotion({});
  const m = ctl.projectSlot({ ref: 5101101 });
  assert.equal(m.active, true);
  assert.equal(m.activeEnd, 2800);
  assert.ok(queried.includes(70040), '应按 stateId 70040 查询生效结束时刻');
  assert.ok(!queried.includes(990117), '990117 是 effectId，不能当 stateId 查询');
  assert.equal(ringView(m, 1000).badgeText, '续');
  assert.equal(ringView(m, 1000).ratio, 1);
  assert.equal(ringView(m, 1000).color, '#58b0ff');
  assert.equal(ringView(m, 1900).ratio, 0.5); // 剩 900/1800
  assert.equal(statusLine(m, 1900), '生效中 · 剩余 15:00');
  // 到点当秒切回库存态，不靠 30s 投影重建
  assert.equal(ringView(m, 2800).badgeText, '×3');
  assert.equal(statusLine(m, 2800), '持有 ×3 · 可叠加时长');
});

test('药剂无库存：灰环角标显示缺', () => {
  stub({ stock: 0 });
  const ctl = createPotion({});
  const m = ctl.projectSlot({ ref: 5101101 });
  assert.equal(ringView(m, 1000).badgeText, '缺');
  assert.match(statusLine(m, 1000), /背包无库存/);
});
