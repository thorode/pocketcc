// activity/bargain-shop 纯判据层单测：砍价分享卡解析（llm/信封形态）、去重键、活动窗口。
// 不触游戏态/浏览器全局，直接 import model.js 即可。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseBargainShare,
  inWindow,
  activityWindowOpen,
  parseShopActivity,
  shareLinkPayload,
  pickShareItem,
  shareCounts,
  shareWaitMs,
  toServerMs,
  parseItemPair,
  pickExchangeTarget,
  readExchangeTarget,
  parseNeedList,
  maxAffordable,
  exchangePlan,
  exchangeLatchAction,
  EXCHANGE_DONE_FULL,
  EXCHANGE_DONE_REJECT,
  channelSendOpts,
} from '../../extension/src/feats/activity/bargain-shop/model.js';

const LINK = (extra) => JSON.stringify({ t: 3, ...extra });

test('parseBargainShare：llm 字符串 + 频道信封 f.uid → 取 aid/itemId/sharerUid/key', () => {
  const msg = {
    c: 2,
    f: { uid: '111' },
    llm: LINK({ bargain_aid: 7001, bargain_item_id: 88, bargain_reward: { id: 9, num: 1 } }),
  };
  const r = parseBargainShare(msg);
  assert.equal(r.aid, 7001);
  assert.equal(r.itemId, 88);
  assert.equal(r.sharerUid, '111');
  assert.equal(r.key, '111|7001|88');
});

test('parseBargainShare：llm 已对象化 + 顶层 fu 串信封', () => {
  const msg = { fu: '222', llm: { t: 3, bargain_aid: '7002', bargain_item_id: '89' } };
  const r = parseBargainShare(msg);
  assert.equal(r.sharerUid, '222');
  assert.equal(r.key, '222|7002|89');
});

test('parseBargainShare：私聊 pm 信封 fu.uid 对象也能取分享者', () => {
  const msg = { fu: { uid: '333', n: 'x' }, llm: { bargain_aid: 1, bargain_item_id: 2 } };
  assert.equal(parseBargainShare(msg).sharerUid, '333');
});

test('parseBargainShare：无 t 但带 bargain_aid 也算砍价卡；linkMsg 嵌套优先顶替', () => {
  const msg = {
    uid: '444',
    llm: { linkMsg: JSON.stringify({ bargain_aid: 5, bargain_item_id: 6 }) },
  };
  const r = parseBargainShare(msg);
  assert.equal(r.aid, 5);
  assert.equal(r.itemId, 6);
});

test('parseBargainShare：缺 item_id / 非砍价卡 / 无 llm / 无发件人 → null', () => {
  assert.equal(parseBargainShare({ uid: '1', llm: { t: 3, bargain_aid: 7 } }), null); // 缺 item_id
  assert.equal(parseBargainShare({ uid: '1', llm: { t: 56, extra: { uuidStr: 'x' } } }), null); // 红包卡 t=56
  assert.equal(parseBargainShare({ uid: '1', llm: { t: 2, emotionId: 3 } }), null); // 表情
  assert.equal(parseBargainShare({ llm: { t: 3, bargain_aid: 1, bargain_item_id: 2 } }), null); // 无 uid
  assert.equal(parseBargainShare({ uid: '1' }), null); // 无 llm
  assert.equal(parseBargainShare(null), null);
});

test('inWindow：期内 true；期外 false；时间不可判/不设界放行', () => {
  assert.equal(inWindow(2000, 1000, 3000), true);
  assert.equal(inWindow(999, 1000, 3000), false);
  assert.equal(inWindow(3001, 1000, 3000), false);
  assert.equal(inWindow(1000, 1000, 3000), true); // 边界含
  assert.equal(inWindow(3000, 1000, 3000), true);
  assert.equal(inWindow(0, 1000, 3000), true); // 服务器时间不可判：放行
  assert.equal(inWindow(500, 0, 0), true); // 不设界
});

test('activityWindowOpen：按 begintime/endtime 判定，时间不可判/缺界放行', () => {
  const a = { begintime: 1796832000, endtime: 1797523199 }; // 录制实证 83200004
  assert.equal(activityWindowOpen(a, 1797000000), true);
  assert.equal(activityWindowOpen(a, 1796831999), false);
  assert.equal(activityWindowOpen(a, 1797523200), false);
  assert.equal(activityWindowOpen({}, 1797000000), true); // 不设界
  assert.equal(activityWindowOpen(null, 1797000000), false);
  assert.equal(activityWindowOpen(a, 0), true); // 服务器时间不可判：放行
});

// ── 自动分享（841 快照解析 / 选品 / 节流） ─────────────────────────────
const SHOP_ACT = {
  id: 5015825,
  showUiType: 'ActivityDiscountShopPanel',
  type_para1: '1709',
  extra: {
    bargainShopCd: 0,
    shopInfo: {
      2902: { order: 2, bargainPlayerInfo: [] },
      2901: { order: 1, bargainPlayerInfo: [{ uid: '1' }, { uid: '2' }] },
      2903: { order: 3, bargainPlayerInfo: [{}, {}, {}] },
    },
  },
};

test('parseShopActivity：按 order 排序取 9 个商品，满刀数计数与 reward 透传', () => {
  const shop = parseShopActivity(SHOP_ACT);
  assert.equal(shop.aid, '5015825');
  assert.equal(shop.reward, '1709');
  assert.deepEqual(
    shop.items.map((it) => [it.id, it.order, it.cutCount]),
    [
      ['2901', 1, 2],
      ['2902', 2, 0],
      ['2903', 3, 3],
    ],
  );
  assert.equal(shop.lastShareRaw, 0);
});

test('parseShopActivity：非本活动 / 缺 shopInfo → null', () => {
  assert.equal(parseShopActivity(null), null);
  assert.equal(parseShopActivity({ id: 1, showUiType: 'Other', extra: { shopInfo: {} } }), null);
  assert.equal(parseShopActivity({ id: 1, showUiType: 'ActivityDiscountShopPanel' }), null);
});

test('shareLinkPayload：与游戏 onClickShare 同构（t=3，aid/item 串，reward 原样）', () => {
  assert.deepEqual(shareLinkPayload({ aid: '5015825', reward: '1709' }, 2901), {
    t: 3,
    bargain_aid: '5015825',
    bargain_item_id: '2901',
    bargain_reward: '1709',
  });
});

test('pickShareItem：跳过已分享与已满 3 刀，按 order 取下一个；全部处理完回 null', () => {
  const items = parseShopActivity(SHOP_ACT).items;
  assert.equal(pickShareItem(items, []).id, '2901');
  assert.equal(pickShareItem(items, ['2901']).id, '2902'); // 2903 满 3 刀跳过
  assert.equal(pickShareItem(items, ['2901', '2902']), null);
});

test('shareCounts：shared/full/remaining 计数', () => {
  const items = parseShopActivity(SHOP_ACT).items;
  assert.deepEqual(shareCounts(items, ['2901']), { total: 3, shared: 1, full: 1, remaining: 1 });
});

test('shareWaitMs：本地 60s 间隔与服务端冷却取较大值', () => {
  const now = 1_000_000;
  // 本地 40s 前刚发过：还要等 20s
  assert.equal(shareWaitMs(now, now - 40_000, 0, 60, 60_000), 20_000);
  // 本地已过 60s，但服务端 910s 分享 + 60s 冷却 → 970s 才可发
  assert.equal(shareWaitMs(940_000, 900_000, 910, 60, 60_000), 30_000);
  // 两道闸都过了 → 0
  assert.equal(shareWaitMs(now, now - 61_000, 900, 60, 60_000), 0);
});

test('toServerMs：秒→毫秒；已是毫秒/非法值不重复放大', () => {
  assert.equal(toServerMs(910), 910_000);
  assert.equal(toServerMs(970_000), 970_000_000); // 秒口径（<1e11）
  assert.equal(toServerMs(1_796_833_960_558), 1_796_833_960_558); // 毫秒口径原样
  assert.equal(toServerMs(0), 0);
  assert.equal(toServerMs('x'), 0);
});

// ── 限时兑换（atarget 行 → 860 打折券） ────────────────────────────────
const EXCHANGE_ACT = {
  id: 83200004,
  showUiType: 'ActivityExchange',
  atarget: [
    { id: 10405, num: 0, state: 0, rewardXml: { item: '510002', num: '1' } },
    { id: 83000001, num: 2, state: 0, rewardXml: { item: '3953010', num: '1' } },
    { id: 83000002, num: 99, state: 0, rewardXml: { item: '3953010', num: '1' } },
  ],
};

test('parseItemPair：拆分「道具|数量」，非法回 null', () => {
  assert.deepEqual(parseItemPair('3953010|1'), { id: '3953010', count: 1 });
  assert.deepEqual(parseItemPair(' 1700092 | 2 '), { id: '1700092', count: 2 });
  assert.equal(parseItemPair('3953010'), null);
  assert.equal(parseItemPair('0|1'), null);
  assert.equal(parseItemPair('3953010|0'), null);
  assert.equal(parseItemPair(null), null);
});

test('pickExchangeTarget/readExchangeTarget：atarget 按 rewardXml.item 匹配打折券，读 num/state', () => {
  const row = pickExchangeTarget(EXCHANGE_ACT, 3953010);
  assert.equal(row.id, 83000001); // atarget 顺序第一个折扣券行
  const t = readExchangeTarget(row);
  assert.deepEqual(t, { tid: 83000001, num: 2, rewardNum: 1, state: 0 });
  assert.equal(pickExchangeTarget(EXCHANGE_ACT, 9999), null);
  assert.equal(pickExchangeTarget({ atarget: [] }, 3953010), null);
  assert.equal(readExchangeTarget(null), null);
});

test('parseNeedList：支持逗号分隔的多组消耗', () => {
  assert.deepEqual(parseNeedList('1700092|1,1700094|2'), [
    { id: '1700092', count: 1 },
    { id: '1700094', count: 2 },
  ]);
  assert.deepEqual(parseNeedList(''), []);
});

test('maxAffordable：多组消耗取最小可负担次数', () => {
  const need = parseNeedList('1700092|1,1700094|2');
  assert.equal(maxAffordable(need, { 1700092: 9, 1700094: 4 }), 2); // min(9, 2)
  assert.equal(maxAffordable(need, { 1700092: 9, 1700094: 11 }), 5); // min(9, 5)
  assert.equal(maxAffordable(need, {}), 0);
  assert.equal(maxAffordable([], { 1: 99 }), 0);
});

test('exchangePlan：剩余=limit-已兑换，num=min(剩余,可负担)', () => {
  const need = parseNeedList('1700092|1');
  const p1 = exchangePlan(30, 0, need, { 1700092: 50 });
  assert.deepEqual(p1, { limit: 30, exchanged: 0, remaining: 30, affordable: 50, num: 30 });
  const p2 = exchangePlan(30, 0, need, { 1700092: 7 });
  assert.equal(p2.num, 7);
  const p3 = exchangePlan(10, 8, need, { 1700092: 50 });
  assert.equal(p3.remaining, 2);
  assert.equal(p3.num, 2);
  const p4 = exchangePlan(10, 10, need, { 1700092: 50 });
  assert.equal(p4.remaining, 0);
  assert.equal(p4.num, 0);
  const p5 = exchangePlan(0, 0, need, { 1700092: 50 });
  assert.equal(p5.remaining, 0); // limit 非正：不可兑换
});

test('exchangeLatchAction：昨日 num=上限 的滞后快照误打今日日戳，新快照 num=0 时撤销并继续兑换', () => {
  const limit = 30;
  // 23:59:57：日界前最后一轮读到昨日 num=30，plan.remaining=0 → 日戳落到「今天」（竞态误锁）
  assert.equal(exchangeLatchAction(true, EXCHANGE_DONE_FULL, 30, limit), 'sleep');
  // 次日 00:00 后 841 刷新 num=0：不是真兑满，撤销日戳
  assert.equal(exchangeLatchAction(true, EXCHANGE_DONE_FULL, 0, limit), 'revoke');
  // 撤销后本轮计划照常兑换，不再空睡一整天
  const plan = exchangePlan(limit, 0, parseNeedList('1700092|1'), { 1700092: 222 });
  assert.deepEqual(plan, { limit: 30, exchanged: 0, remaining: 30, affordable: 222, num: 30 });
});

test('exchangeLatchAction：拒绝日戳当日不撤销；无日戳/旧版无原因按兑满处理', () => {
  assert.equal(exchangeLatchAction(true, EXCHANGE_DONE_REJECT, 0, 30), 'sleep');
  assert.equal(exchangeLatchAction(false, EXCHANGE_DONE_FULL, 0, 30), 'none');
  assert.equal(exchangeLatchAction(true, '', 0, 30), 'revoke'); // 旧版 {day} 视为 full
  assert.equal(exchangeLatchAction(true, undefined, 30, 30), 'sleep');
});

test('channelSendOpts：固定频道直透、动态房映射 c/group、非法回 null', () => {
  assert.deepEqual(channelSendOpts('alliance'), { channel: 'alliance' });
  assert.deepEqual(channelSendOpts('world'), { channel: 'world' });
  assert.deepEqual(channelSendOpts('c3:room'), { c: 3 });
  assert.deepEqual(channelSendOpts('c5:12345'), { c: 5, group: '12345' });
  assert.equal(channelSendOpts(''), null);
  assert.equal(channelSendOpts(null), null);
  assert.equal(channelSendOpts('bogus'), null);
});
