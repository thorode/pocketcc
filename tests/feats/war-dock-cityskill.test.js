// 城皮技能投影：图标走游戏 changePic 口径（SKIN.pic_new 优先、pic 兜底），
// 效果文本走 SkinSkillDetailNode 同源字段（city_skill_desc + skill_desc_para）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { createCitySkill } from '../../extension/src/feats/battle/war-dock/cityskill/index.js';
import { CMD_USE_CITY_SKILL_SELF } from '../../extension/src/feats/battle/war-dock/constants.js';
import { ringView, statusLine } from '../../extension/src/feats/battle/war-dock/gear/view.js';
import { gameData, l10n, mecha } from '../../extension/src/core/game-api.js';

const real = {
  tableRows: l10n.tableRows,
  tableRow: l10n.tableRow,
  text: l10n.text,
  castleFaces: gameData.castleFaces,
  citySkillState: gameData.citySkillState,
  citySkillBuff: gameData.citySkillBuff,
  nextDailyResetTs: gameData.nextDailyResetTs,
  serverNow: mecha.serverNow,
};

after(() => {
  l10n.tableRows = real.tableRows;
  l10n.tableRow = real.tableRow;
  l10n.text = real.text;
  gameData.castleFaces = real.castleFaces;
  gameData.citySkillState = real.citySkillState;
  gameData.citySkillBuff = real.citySkillBuff;
  gameData.nextDailyResetTs = real.nextDailyResetTs;
  mecha.serverNow = real.serverNow;
});

function stubTables(skinOver, cfgOver) {
  const skin = Object.assign(
    {
      id: 9001,
      name: 'skin_name_9001',
      city_skill_id: 501,
      pic: 'image/old/9001',
      pic_new: 'image/new/9001',
    },
    skinOver,
  );
  const cfg = Object.assign(
    {
      id: 501,
      name: 'city_skill_501',
      city_skill_desc: 'city_skill_desc_501',
      skill_desc_para: '20|30',
      times_perday: 2,
      cd_time: 1800,
      skill_type: 1,
      object_type: 1,
    },
    cfgOver,
  );
  l10n.tableRows = (t) => (t === 'skill_table' ? [{ type: 1, function_id: 9001 }] : []);
  l10n.tableRow = (t, id) => {
    if (t === 'SKIN' && Number(id) === 9001) return skin;
    if (t === 'City_Skill' && Number(id) === 501) return cfg;
    return null;
  };
  l10n.text = (k, a, b) => {
    if (k === 'city_skill_desc_501') return '攻击 +' + a + '%，持续 ' + b + ' 秒';
    if (k === 'city_skill_501') return '能量矩阵';
    if (k === 'skin_name_9001') return '测试城皮';
    return String(k);
  };
  gameData.castleFaces = () => [{ skinId: 9001 }];
  gameData.citySkillState = () => null;
  gameData.citySkillBuff = () => null;
  gameData.nextDailyResetTs = () => 5000;
  mecha.serverNow = () => 1000;
}

function stubSkillWorld(opt) {
  const rows = opt.rows || [];
  const skins = opt.skins || {};
  const cfgs = opt.cfgs || {};
  const texts = opt.texts || {};
  l10n.tableRows = (t) => (t === 'skill_table' ? rows : []);
  l10n.tableRow = (t, id) => {
    const k = Number(id);
    if (t === 'SKIN') return skins[k] || null;
    if (t === 'City_Skill') return cfgs[k] || null;
    return null;
  };
  l10n.text = function (k) {
    const key = String(k);
    if (Object.prototype.hasOwnProperty.call(texts, key)) {
      const v = texts[key];
      if (typeof v === 'function') return v.apply(null, Array.prototype.slice.call(arguments, 1));
      return v;
    }
    return key;
  };
  gameData.castleFaces = () => (opt.faces || []).map((skinId) => ({ skinId }));
  gameData.citySkillState = opt.state || (() => null);
  gameData.citySkillBuff = opt.buff || (() => null);
  gameData.nextDailyResetTs = opt.nextDailyResetTs || (() => 5000);
  mecha.serverNow = opt.now || (() => 1000);
}

test('城皮技能图标：pic_new 优先，缺失回落 pic（游戏 changePic 同口径）', () => {
  stubTables();
  const ctl = createCitySkill({});
  assert.equal(ctl.projectSlot({ ref: 9001 }).iconPath, 'image/new/9001');
  assert.equal(ctl.candidates()[0].iconPath, 'image/new/9001');

  stubTables({ pic_new: '' });
  assert.equal(ctl.projectSlot({ ref: 9001 }).iconPath, 'image/old/9001');
  assert.equal(ctl.candidates()[0].iconPath, 'image/old/9001');
});

test('城皮技能效果：city_skill_desc 带模板参数，缺键回落城市主动技能', () => {
  stubTables();
  const ctl = createCitySkill({});
  assert.equal(ctl.projectSlot({ ref: 9001 }).effect, '攻击 +20%，持续 30 秒');

  stubTables(null, { city_skill_desc: '', desc: '' });
  assert.equal(ctl.projectSlot({ ref: 9001 }).effect, '城市主动技能');
});

// 日界锚点：0 点 = 57600、次日 0 点 = 144000（GAME_DAY_RESET_OFFSET=16h）
function stubDay(nowSec) {
  mecha.serverNow = () => nowSec;
  gameData.nextDailyResetTs = () => 144000;
}

test('城皮技能可用态：每日次数用尽锁到次日 0 点，环按今日 0 点起算并随时长递减', () => {
  stubTables();
  stubDay(100800); // 正午：今日已过 12h，距次日 0 点还剩 12h
  gameData.citySkillState = () => ({ cdTime: 0, count: 2 });
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.usable, false);
  assert.equal(m.dailyLock, true);
  assert.equal(m.cdEnd, 144000);
  assert.equal(m.durationSec, 86400); // 总长 = 今日 0 点 → 恢复点
  assert.equal(m.remainSec, 43200);
  assert.match(m.note, /今日次数已用完，次日 0 点恢复/);
  assert.equal(ctl.metaOf({ ref: 9001 }), '今日已用完');
  assert.equal(ringView(m, 100800).badgeText, 'CD');
  assert.equal(ringView(m, 100800).ratio, 0.5);
  assert.match(statusLine(m, 100800), /次日 0 点恢复/);
  // 逐秒递减：0 点满圈、临近 0 点近空——刷新后不再永远满格
  assert.equal(ringView(m, 57600).ratio, 1);
  assert.equal(ringView(m, 140400).ratio, 3600 / 86400);
});

test('城皮技能每日锁环：不依赖施放时刻（刷新丢失 castAt 也按今日 0 点锚定）', () => {
  stubTables(null, { cd_time: 1800, times_perday: 1 });
  stubDay(100800);
  gameData.citySkillState = () => ({ cdTime: 111600, count: 1 }); // 100800 施放 + 3h CD，但次数用尽锁到 144000
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.cdEnd, 144000);
  assert.equal(m.durationSec, 86400);
  assert.equal(ringView(m, 100800).ratio, 0.5);
  assert.equal(ringView(m, 130000).ratio, 14000 / 86400);
});

test('城皮技能生效期：环走效果持续倒计时，冷却目标仍在副标题后段生效', () => {
  stubTables(null, { cd_time: 0, times_perday: 1, buff_time: 300 });
  gameData.citySkillState = () => ({ cdTime: 0, count: 1 });
  gameData.citySkillBuff = () => ({ startTime: 1000, endTime: 1250 });
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.effectActive, true);
  assert.equal(m.effectRemainSec, 250);
  assert.equal(m.effectSec, 250);
  assert.equal(m.usable, false);
  assert.equal(ringView(m, 1000).badgeText, '效');
  assert.equal(ringView(m, 1000).ratio, 1);
  assert.equal(ringView(m, 1125).ratio, 0.5);
  assert.match(statusLine(m, 1000), /生效中 · 剩余/);
  assert.equal(ringView(m, 1300).badgeText, 'CD');
  assert.match(statusLine(m, 1300), /次日 0 点恢复/);
});

test('城皮技能可叠加：效果生效中但仍可再次释放时，环留效果倒计时、副标题标可再次释放', () => {
  stubTables(); // times_perday=2
  gameData.citySkillState = () => ({ cdTime: 0, count: 1 });
  gameData.citySkillBuff = () => ({ startTime: 1000, endTime: 1600 });
  const ctl = createCitySkill({});
  const m = ctl.projectSlot({ ref: 9001 });
  assert.equal(m.usable, true);
  assert.equal(m.effectActive, true);
  assert.equal(ringView(m, 1000).badgeText, '效');
  assert.match(statusLine(m, 1000), /今日还可释放 1 次/);
});

test('城皮技能冷却环：按配置冷却时长从满圈递减，缺失时长保持满圈', () => {
  stubTables(null, { cd_time: 3600 });
  gameData.citySkillState = () => ({ cdTime: 4600, count: 0 }); // now=1000 → 刚用完，剩 3600
  const ctl = createCitySkill({});
  const just = ctl.projectSlot({ ref: 9001 });
  assert.equal(just.remainSec, 3600);
  assert.equal(just.durationSec, 3600);
  assert.equal(ringView(just, 1000).ratio, 1);
  assert.equal(ringView(just, 1000).badgeText, 'CD');

  gameData.citySkillState = () => ({ cdTime: 2800, count: 0 }); // 剩 1800 / 总 3600
  const half = ctl.projectSlot({ ref: 9001 });
  assert.equal(ringView(half, 1000).ratio, 0.5);

  stubTables(null, { cd_time: 0 });
  gameData.citySkillState = () => ({ cdTime: 2800, count: 0 });
  const unknown = ctl.projectSlot({ ref: 9001 });
  assert.equal(unknown.remainSec, 1800);
  assert.equal(ringView(unknown, 1000).ratio, 1);
});

test('城皮技能候选：未拥有城皮对应的技能不进入选择器', () => {
  stubTables();
  gameData.castleFaces = () => [];
  const ctl = createCitySkill({});
  assert.deepEqual(ctl.candidates(), []);
  // 已配置的旧槽仍保留投影，便于配置页发现并移除，不因候选过滤而报错
  assert.equal(ctl.projectSlot({ ref: 9001 }).owned, false);

  gameData.castleFaces = () => [{ skinId: 9001 }];
  assert.equal(ctl.candidates()[0].ref, 9001);
});

test('城皮技能候选：互斥组内首行未拥有时仍选后续已拥有行（玩家拥有非首行皮肤）', () => {
  const base = {
    rows: [
      { type: 1, function_id: 1780000, skill_table_group_rank: 1 },
      { type: 1, function_id: 1853000, skill_table_group_rank: 2 },
      { type: 1, function_id: 2015000, skill_table_group_rank: 4 },
    ],
    skins: {
      1780000: {
        id: 1780000,
        name: 'skin_1780000',
        city_skill_id: 601,
        city_skill_exclude: 1,
        pic_new: 'image/1780000',
      },
      1853000: {
        id: 1853000,
        name: 'skin_1853000',
        city_skill_id: 602,
        city_skill_exclude: 1,
        pic_new: 'image/1853000',
      },
      2015000: {
        id: 2015000,
        name: 'skin_2015000',
        city_skill_id: 603,
        city_skill_exclude: 1,
        pic_new: 'image/2015000',
      },
    },
    cfgs: {
      601: {
        id: 601,
        name: 'name_601',
        city_skill_desc: 'desc_601',
        skill_type: 1,
        object_type: 1,
        times_perday: 0,
        cd_time: 0,
      },
      602: {
        id: 602,
        name: 'name_602',
        city_skill_desc: 'desc_602',
        skill_type: 1,
        object_type: 1,
        times_perday: 0,
        cd_time: 0,
      },
      603: {
        id: 603,
        name: 'name_603',
        city_skill_desc: 'desc_603',
        skill_type: 1,
        object_type: 1,
        times_perday: 0,
        cd_time: 0,
      },
    },
    texts: {
      name_601: '旧技能',
      desc_601: '旧效果',
      name_602: '能量矩阵',
      desc_602: '攻击 +20%',
      name_603: '强化能量矩阵',
      desc_603: '攻击 +30%',
    },
  };

  stubSkillWorld({ ...base, faces: [1853000] });
  let ctl = createCitySkill({});
  let list = ctl.candidates();
  assert.equal(list.length, 1);
  assert.equal(list[0].ref, 1853000);
  assert.equal(list[0].name, '能量矩阵');
  assert.equal(list[0].iconPath, 'image/1853000');
  assert.equal(list[0].meta, '可释放');
  assert.equal(ctl.projectSlot({ ref: 1853000 }).effect, '攻击 +20%');

  // 同组多行均拥有：无论表顺序，skill_table_group_rank 更小者当选
  stubSkillWorld({ ...base, faces: [2015000, 1853000] });
  ctl = createCitySkill({});
  assert.equal(ctl.candidates()[0].ref, 1853000);

  // 已拥有行不会被后续未拥有行（即使 rank 更小）抢占
  stubSkillWorld({ ...base, rows: [base.rows[2], base.rows[0]], faces: [2015000] });
  ctl = createCitySkill({});
  list = ctl.candidates();
  assert.equal(list.length, 1);
  assert.equal(list[0].ref, 2015000);
});

test('城皮技能候选：function_id_list 取最后一个已拥有别名皮，并按别名皮 cfg 展示', () => {
  const base = {
    rows: [{ type: 1, function_id: 1958000, function_id_list: '1958000,1959000,1960000' }],
    skins: {
      1958000: { id: 1958000, name: 'skin_1958000', city_skill_id: 701, pic_new: 'image/1958000' },
      1959000: { id: 1959000, name: 'skin_1959000', city_skill_id: 702, pic_new: 'image/1959000' },
      1960000: { id: 1960000, name: 'skin_1960000', city_skill_id: 703, pic_new: 'image/1960000' },
    },
    cfgs: {
      701: {
        id: 701,
        name: 'name_701',
        city_skill_desc: 'desc_701',
        skill_type: 1,
        object_type: 1,
        times_perday: 0,
        cd_time: 0,
      },
      702: {
        id: 702,
        name: 'name_702',
        city_skill_desc: 'desc_702',
        skill_type: 1,
        object_type: 1,
        times_perday: 0,
        cd_time: 0,
      },
      703: {
        id: 703,
        name: 'name_703',
        city_skill_desc: 'desc_703',
        skill_type: 1,
        object_type: 1,
        times_perday: 0,
        cd_time: 0,
      },
    },
    texts: {
      name_701: '基础技能',
      desc_701: '基础效果',
      name_702: '别名技能一',
      desc_702: '别名效果一',
      name_703: '别名技能二',
      desc_703: '别名效果二',
    },
  };

  stubSkillWorld({ ...base, faces: [1958000, 1959000, 1960000] });
  let ctl = createCitySkill({});
  let list = ctl.candidates();
  assert.equal(list.length, 1);
  assert.equal(list[0].ref, 1960000);
  assert.equal(list[0].name, '别名技能二');
  assert.equal(list[0].iconPath, 'image/1960000');

  // 基础皮未拥有、仅拥有别名皮：仍进入候选，名称/图标/效果都跟别名皮 cfg
  stubSkillWorld({ ...base, faces: [1959000] });
  ctl = createCitySkill({});
  list = ctl.candidates();
  assert.equal(list.length, 1);
  assert.equal(list[0].ref, 1959000);
  assert.equal(list[0].name, '别名技能一');
  assert.equal(list[0].iconPath, 'image/1959000');
  const m = ctl.projectSlot({ ref: 1959000 });
  assert.equal(m.name, '别名技能一');
  assert.equal(m.effect, '别名效果一');
  assert.equal(m.owned, true);

  // 一个皮都不拥有：不进入候选
  stubSkillWorld({ ...base, faces: [] });
  assert.deepEqual(createCitySkill({}).candidates(), []);
});

test('城皮技能候选：冷却中的浴火重生（1773000）仍进入选择器', () => {
  stubSkillWorld({
    rows: [{ type: 1, type_2: 2, function_id: 1773000 }],
    skins: {
      1773000: {
        id: 1773000,
        name: 'skin_name_1773000',
        city_skill_id: 2101284,
        city_skill_exclude: 0,
        pic_new: 'image/castle_face_1773000',
      },
    },
    cfgs: {
      2101284: {
        id: 2101284,
        name: 'city_skill_name_007',
        city_skill_desc: 'city_skill_desc_2101284',
        skill_type: 1,
        object_type: 1,
        times_perday: 0,
        cd_time: 82800,
      },
    },
    texts: {
      city_skill_name_007: '浴火重生',
      city_skill_desc_2101284: '获得烈焰之心：1',
      skin_name_1773000: '炽天飞城',
    },
    faces: [1773000],
    state: (id) => (id === 1773000 ? { cdTime: 81000, count: 0 } : null),
  });
  const ctl = createCitySkill({});
  const list = ctl.candidates();
  assert.equal(list.length, 1);
  assert.equal(list[0].ref, 1773000);
  assert.equal(list[0].name, '浴火重生');
  assert.equal(list[0].meta, '冷却中');
  assert.equal(list[0].iconPath, 'image/castle_face_1773000');

  const m = ctl.projectSlot({ ref: 1773000 });
  assert.equal(m.name, '浴火重生');
  assert.equal(m.effect, '获得烈焰之心：1');
  assert.equal(m.usable, false);
  assert.equal(m.remainSec, 80000);
  assert.equal(m.durationSec, 82800);
});

test('城皮技能候选：skill_type=8（星环力场 1809000）走默认 1753，进入候选且可释放', async () => {
  stubSkillWorld({
    rows: [
      { type: 1, type_2: 1, function_id: 1778000 },
      { type: 1, type_2: 1, function_id: 1809000 },
    ],
    skins: {
      1778000: {
        id: 1778000,
        name: 'skin_name_1778000',
        city_skill_id: 2101289,
        city_skill_exclude: 0,
        pic_new: 'image/1778000',
      },
      1809000: {
        id: 1809000,
        name: 'skin_name_1809000',
        city_skill_id: 2101295,
        city_skill_exclude: 0,
        pic_new: 'image/1809000',
      },
    },
    cfgs: {
      2101289: {
        id: 2101289,
        name: 'city_skill_name_012',
        city_skill_desc: '',
        skill_type: 0,
        object_type: 1,
        times_perday: 1,
        cd_time: 0,
        buff_time: 1800,
      },
      2101295: {
        id: 2101295,
        name: 'city_skill_name_018',
        city_skill_desc: 'city_skill_desc_2101295',
        skill_type: 8,
        object_type: 1,
        times_perday: 1,
        cd_time: 0,
        buff_time: 300,
      },
    },
    texts: {
      city_skill_name_012: '集结战吼',
      city_skill_name_018: '星环力场',
      city_skill_desc_2101295: '释放技能后，在自身城市周围形成星环力场。',
    },
    faces: [1778000, 1809000],
  });
  const sent = [];
  const ctx = {
    net: {
      sendGuarded: (cmd, data) => {
        sent.push({ cmd, data });
        return Promise.resolve({ ok: true, data: { skinId: 1809000, endTime: 1300, dailyCnt: 1 } });
      },
    },
  };
  const ctl = createCitySkill({});
  ctl.setCtx(ctx);
  const list = ctl.candidates();
  assert.deepEqual(
    list.map((x) => [x.ref, x.name]),
    [
      [1778000, '集结战吼'],
      [1809000, '星环力场'],
    ],
  );
  const m = ctl.projectSlot({ ref: 1809000 });
  assert.equal(m.usable, true);
  assert.equal(m.effect, '释放技能后，在自身城市周围形成星环力场。');
  const ret = await ctl.use(m);
  assert.deepEqual(ret, { ok: true, msg: '' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].cmd, CMD_USE_CITY_SKILL_SELF);
  assert.deepEqual(sent[0].data, { skinId: 1809000 });
});

test('城皮技能候选：排除非自身主动技能类型与交互他人城市技能（按最终皮 cfg）', () => {
  const excluded = [
    { skill_type: 6 },
    { skill_type: 7 },
    { skill_type: 9 },
    { object_type: 2 },
    { object_type: 3 },
  ];
  for (const over of excluded) {
    stubSkillWorld({
      rows: [{ type: 1, function_id: 9001 }],
      skins: {
        9001: {
          id: 9001,
          name: 'skin_9001',
          city_skill_id: 501,
          city_skill_exclude: 0,
          pic_new: 'image/9001',
        },
      },
      cfgs: {
        501: {
          id: 501,
          name: 'name_501',
          skill_type: 1,
          object_type: 1,
          times_perday: 0,
          cd_time: 0,
          ...over,
        },
      },
      faces: [9001],
    });
    assert.deepEqual(createCitySkill({}).candidates(), [], JSON.stringify(over));
  }

  // 别名皮指向被排除的 City_Skill：按别名皮 cfg 过滤掉
  stubSkillWorld({
    rows: [{ type: 1, function_id: 1958000, function_id_list: '1958000,1959000' }],
    skins: {
      1958000: { id: 1958000, name: 'skin_base', city_skill_id: 701, city_skill_exclude: 0 },
      1959000: { id: 1959000, name: 'skin_alias', city_skill_id: 702, city_skill_exclude: 0 },
    },
    cfgs: {
      701: { id: 701, name: 'n701', skill_type: 1, object_type: 1, times_perday: 0, cd_time: 0 },
      702: { id: 702, name: 'n702', skill_type: 7, object_type: 1, times_perday: 0, cd_time: 0 },
    },
    faces: [1959000],
  });
  assert.deepEqual(createCitySkill({}).candidates(), []);
});
