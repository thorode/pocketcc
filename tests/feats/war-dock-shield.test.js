// 护盾三阶段投影：未开盾看可用次数、开盾后环走持续时长倒计时、能量罩到点后走冷却 CD。
// 口径：道具盾时长 = ITEM.para2，次数 = 背包持有量；能量罩效果结束 = start+60*valid_time
// （SecretWeaponSkillNode），冷却结束 = 4169 end（PlayerSkillController.getSkillCdTime）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { createShield } from '../../extension/src/feats/battle/war-dock/shield/index.js';
import {
  renderGearHtml,
  ringView,
  statusLine,
} from '../../extension/src/feats/battle/war-dock/gear/view.js';
import { gameData, l10n, mecha } from '../../extension/src/core/game-api.js';

const real = {
  tableRows: l10n.tableRows,
  tableRow: l10n.tableRow,
  text: l10n.text,
  itemAmount: gameData.itemAmount,
  shieldTime: gameData.shieldTime,
  canShield: gameData.canShield,
  functionOnValue: gameData.functionOnValue,
  serverNow: mecha.serverNow,
};

after(() => {
  l10n.tableRows = real.tableRows;
  l10n.tableRow = real.tableRow;
  l10n.text = real.text;
  gameData.itemAmount = real.itemAmount;
  gameData.shieldTime = real.shieldTime;
  gameData.canShield = real.canShield;
  gameData.functionOnValue = real.functionOnValue;
  mecha.serverNow = real.serverNow;
});

const ITEM = { id: 910, type: 11, para2: 28800, name: 'item_name_910', icon: 'hudun' };
const SKILL = { id: 3, type: 3, time: 60, valid_time: 0, name: 'skill_name_3', icon: 'skill3' };

function stub(over) {
  const opts = over || {};
  l10n.tableRows = (t) => {
    if (t === 'ITEM') return opts.items === false ? [] : [ITEM];
    if (t === 'cd_skill') return opts.skills === false ? [] : [SKILL];
    return [];
  };
  l10n.tableRow = (t, id) => {
    if (t === 'ITEM' && Number(id) === 910) return ITEM;
    if (t === 'cd_skill' && Number(id) === 3) return SKILL;
    return null;
  };
  l10n.text = (k) => {
    if (k === 'item_name_910') return '和平护盾 8 小时';
    if (k === 'skill_name_3') return '能量罩';
    return String(k);
  };
  gameData.itemAmount = () => (opts.stock == null ? 3 : opts.stock);
  gameData.shieldTime = () => opts.shieldEnd || 0;
  gameData.canShield = () => (opts.gate == null ? true : opts.gate);
  gameData.functionOnValue = () => (opts.unlocked == null ? true : opts.unlocked);
  mecha.serverNow = () => (opts.now == null ? 1000 : opts.now);
}

/** 通过 4169 假应答把能量罩 start/end 灌进控制器（start/end 为毫秒）。 */
async function seedCdSkill(ctl, startSec, endSec) {
  ctl.setCtx({
    alive: () => true,
    net: {
      sendGuarded: () =>
        Promise.resolve({
          ok: true,
          data: {
            cdSkillInfo: {
              skills: [{ id: 3, start: startSec * 1000, end: endSec * 1000, cnt: 0 }],
            },
          },
        }),
    },
  });
  ctl.pullNow();
  await new Promise((r) => setTimeout(r, 0));
}

test('道具盾未开盾：角标显示可用次数，环满圈可开', () => {
  stub();
  const ctl = createShield({});
  const m = ctl.projectSlot({ src: 'item', ref: 910 });
  assert.equal(m.count, 3);
  assert.equal(m.usable, true);
  assert.equal(ringView(m, 1000).badgeText, '×3');
  assert.equal(ringView(m, 1000).ratio, 1);
  assert.equal(statusLine(m, 1000), '未开启 · 持有 ×3');
  assert.equal(m.actionLabel, '开启护盾');
  assert.equal(ctl.metaOf({ src: 'item', ref: 910 }), '可开启 · 持有 ×3');
});

test('道具盾开盾后：环走护盾持续时长倒计时，逐秒递减到点后回到可用次数', () => {
  stub({ shieldEnd: 15400 }); // para2=28800，剩 14400 → 半圈
  const ctl = createShield({});
  const m = ctl.projectSlot({ src: 'item', ref: 910 });
  assert.equal(m.active, true);
  assert.equal(m.durationSec, 28800);
  assert.equal(ringView(m, 1000).badgeText, '盾');
  assert.equal(ringView(m, 1000).ratio, 0.5);
  assert.equal(ringView(m, 8200).ratio, 0.25);
  assert.equal(statusLine(m, 1000), '护盾生效 · 剩余 4:00:00 · 可续时');
  // 到点即算结束（投影 30s 才重建，环不能停在半圈）
  assert.equal(ringView(m, 15400).badgeText, '×3');
  assert.equal(ringView(m, 15400).ratio, 1);
  assert.equal(statusLine(m, 15400), '未开启 · 持有 ×3');
});

test('道具盾禁开：角标提示禁用，有库存也不可开', () => {
  stub({ gate: false });
  const ctl = createShield({});
  const m = ctl.projectSlot({ src: 'item', ref: 910 });
  assert.equal(m.usable, false);
  assert.equal(ringView(m, 1000).badgeText, '禁');
  assert.equal(statusLine(m, 1000), '当前不可开盾（战争狂热/危险区）');
});

test('道具盾无库存：角标缺，说明获得途径', () => {
  stub({ stock: 0 });
  const ctl = createShield({});
  const m = ctl.projectSlot({ src: 'item', ref: 910 });
  assert.equal(m.usable, false);
  assert.equal(ringView(m, 1000).badgeText, '缺');
  assert.match(m.note, /背包暂无该护盾/);
});

test('能量罩无记录：可释放，角标显示 1 次', () => {
  stub();
  const ctl = createShield({});
  const m = ctl.projectSlot({ src: 'skill', ref: 3 });
  assert.equal(m.usable, true);
  assert.equal(m.count, 1);
  assert.equal(ringView(m, 1000).badgeText, '×1');
  assert.equal(statusLine(m, 1000), '可释放');
  assert.equal(m.durationSec, 3600); // time=60 分钟
});

test('能量罩生效中：环按 time 时长倒计时，结束后进入冷却 CD', async () => {
  stub();
  const ctl = createShield({});
  await seedCdSkill(ctl, 1000, 8200); // 效果到 4600（60 分钟），冷却到 8200（再 60 分钟）
  const m = ctl.projectSlot({ src: 'skill', ref: 3 });
  assert.equal(m.active, true);
  assert.equal(m.usable, false);
  assert.equal(m.count, 0);
  assert.equal(m.durationSec, 3600);
  assert.equal(ringView(m, 1000).badgeText, '盾');
  assert.equal(ringView(m, 1000).ratio, 1);
  assert.equal(ringView(m, 2800).ratio, 0.5); // 剩 24 分钟 → 半圈下递减，不是满圈
  assert.equal(statusLine(m, 1000), '护盾生效 · 剩余 1:00:00');
  assert.equal(statusLine(m, 2800), '护盾生效 · 剩余 30:00');
  const rejected = await ctl.use(m);
  assert.equal(rejected.ok, false);
  assert.match(rejected.msg, /护盾生效中/);

  // 效果结束 → 冷却段：环走 end-效果结束 的 CD
  const cooling = ctl.projectSlot({ src: 'skill', ref: 3 });
  assert.equal(ringView(cooling, 4600).badgeText, 'CD');
  assert.equal(ringView(cooling, 4600).ratio, 1);
  assert.equal(ringView(cooling, 6400).ratio, 0.5);
  assert.equal(statusLine(cooling, 6400), '冷却 30:00');
  stub({ now: 5000 }); // metaOf 按当前服务器时间重投影
  assert.equal(ctl.metaOf({ src: 'skill', ref: 3 }), '冷却中 · 53:20');

  // 冷却到点 → 回到可释放
  assert.equal(ringView(cooling, 8200).badgeText, '×1');
  assert.equal(statusLine(cooling, 8200), '可释放');
});

test('能量罩生效时道具盾槽按来源归属：保持未开启 ×3，不跟着共用城盾时间画盾', async () => {
  stub({ shieldEnd: 4600 }); // 与能量罩效果结束（1000+3600）对齐 → 城盾由能量罩提供
  const ctl = createShield({});
  await seedCdSkill(ctl, 1000, 8200);
  const m = ctl.projectSlot({ src: 'item', ref: 910 });
  assert.equal(m.active, false);
  assert.equal(m.count, 3);
  assert.equal(ringView(m, 1000).badgeText, '×3');
  assert.equal(statusLine(m, 1000), '未开启 · 持有 ×3');

  // 城盾结束与能量罩效果不对齐（道具盾或其他来源）→ 道具槽照常显示生效
  stub({ shieldEnd: 15400 });
  const item = ctl.projectSlot({ src: 'item', ref: 910 });
  assert.equal(item.active, true);
  assert.equal(ringView(item, 1000).badgeText, '盾');
});

test('能量罩未解锁：角标锁，说明解锁条件', () => {
  stub({ unlocked: false });
  const ctl = createShield({});
  const m = ctl.projectSlot({ src: 'skill', ref: 3 });
  assert.equal(m.locked, true);
  assert.equal(ringView(m, 1000).badgeText, '锁');
  assert.equal(statusLine(m, 1000), '特技未解锁');
  assert.match(m.note, /秘密武器未解锁/);
});

test('道具气泡：标准弹层骨架，使用键提示 空格，关闭不显示键帽；不可用时不再渲染多余按钮', () => {
  const usable = renderGearHtml(
    { kind: 'potion', name: '加速', usable: true, stock: 1, actionLabel: '使用' },
    1000,
    false,
  );
  assert.match(usable, /^<div class="hd"><span class="tt">加速<\/span><\/div>/);
  assert.match(usable, /<div class="bd">/);
  assert.match(usable, /使用<\/button><button type="button" class="close">关闭<\/button><\/div>$/);
  assert.equal(usable.includes('Esc'), false);
  assert.equal(usable.includes('关闭<kbd class="kbd">'), false);

  const off = renderGearHtml(
    { kind: 'potion', name: '加速', usable: false, stock: 0 },
    1000,
    false,
  );
  assert.match(off, /class="close">关闭<\/button><\/div>$/);
  assert.equal(off.includes('data-gear-use'), false);
  assert.equal(off.includes('不可用</button>'), false);
  assert.equal(off.includes('<kbd'), false);
  assert.equal(off.includes('Esc'), false);
});
