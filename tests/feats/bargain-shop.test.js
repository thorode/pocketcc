// activity/bargain-shop 纯判据层单测：砍价分享卡解析（llm/信封形态）、去重键、活动窗口。
// 不触游戏态/浏览器全局，直接 import model.js 即可。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseBargainShare, inWindow } from '../../extension/src/feats/activity/bargain-shop/model.js';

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
  const msg = { uid: '444', llm: { linkMsg: JSON.stringify({ bargain_aid: 5, bargain_item_id: 6 }) } };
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
