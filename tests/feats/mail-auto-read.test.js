// mail-auto-read（邮件自动已读）离线单测：选组闸门 / 无进展冷却 / 938 探测失败降级 / pause。
// 桩化 globalThis.__require 的 MailData 假 manager（不连游戏、不发网络包）；
// 时间用 node:test mock timers 驱动（原生 936/938 的等待与组间 sleep 都不走真实时钟）。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

// core 链里的 session 等模块在 import 期就挂常驻 setInterval——只对测试 harness 的定时器
// unref（否则 node --test 进程永不退出），不参与被测逻辑。
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

/** @type {object|null} 当前用例的 MailData 模块桩（null=模块缺失，模拟 SubpackMain 未加载） */
let mailDataModule = null;
globalThis.__require = (name) => {
  if (name === 'MailData') return mailDataModule || {};
  throw new Error('unexpected module: ' + name);
};

const { planGroups, scanOnce, installForTest, resetForTest } =
  await import('../../extension/src/feats/player/mail-auto-read/index.js');
const { mailBridge } = await import('../../extension/src/feats/player/mail-auto-read/api.js');
const { reactor } = await import('../../extension/src/core/reactor.js');
const { reprobe } = await import('../../extension/src/core/acl-engine.js');

/** 300/400/600 与实现同源（SCAN_MS / SEND_GAP_MS / RETRY_MS），测试只断言选出哪组与择时量级 */
const SCAN_MS = 15 * 60 * 1000;
const RETRY_MS = 60 * 1000;

/**
 * 假 NMailModel：组计数放内存，936/938 同步回包（等价原生回调链的即时回写）。
 * @param {Object<number,{unread:number,unreward:number,total:number}>} init 初始七组计数
 * @param {{failUnread?:boolean, failRead?:boolean, keepUnread?:boolean}} [opt]
 *   failUnread=938 永不回包（模拟解析失败/丢应答）；failRead=936 永不回包；
 *   keepUnread=整组已读后未读仍在（模拟 DataConfig 6000147 功能提醒类邮件被跳过）
 */
function makeManager(init, opt) {
  const o = opt || {};
  const state = {};
  for (const k of Object.keys(init)) state[k] = { ...init[k] };
  const calls = { unread: 0, read: [] };
  const mm = {
    getMailGroupList() {
      return Object.keys(state).map((k) => ({
        showType: Number(k),
        unreadCount: state[k].unread,
        unRewardCount: state[k].unreward,
        serverAllMallCount: state[k].total,
        mails: [],
      }));
    },
    getUnreadByGroup(g) {
      return (state[g] || {}).unread || 0;
    },
    getUnRewardByGroup(g) {
      return (state[g] || {}).unreward || 0;
    },
    loadUnreadMailCountByServer(cb) {
      calls.unread++;
      if (o.failUnread) return; // 不回包：走 938 等待超时
      cb();
    },
    markReadedAllShowType(g, cb) {
      calls.read.push(g);
      if (o.failRead) return; // 不回包：走 936 等待超时
      if (!o.keepUnread && state[g]) {
        state[g].unread = 0;
        state[g].unreward = 0;
      }
      cb({ rewardResult: { resource: { gold: g } }, mailIds: '[]' });
    },
  };
  return { mm, state, calls };
}

/** 假 reactor ctx：只提供本 feat 用到的存活/托管定时器/订阅面 */
function fakeCtx(alive) {
  return {
    alive: () => (alive === undefined ? true : alive),
    signal: null,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    on: { push() {} },
  };
}

/**
 * 装配一个用例：挂 manager 桩 → 清探针缓存 → 复位 feat 在飞态 → 注入 ctx。
 * @param {object|null} manager 假 manager（null 模拟 mailManager 尚未挂上）
 * @param {boolean} [alive]
 */
function setup(manager, alive) {
  mailDataModule = manager ? { mailManager: manager } : {};
  reprobe('mailAutoRead.manager');
  resetForTest();
  installForTest(fakeCtx(alive));
}

/**
 * 驱动一轮 scanOnce 到落定：mock timers 下用 setImmediate 做微任务屏障，tick 推进 sleep/超时。
 * @param {Promise<number>} p
 * @returns {Promise<number>}
 */
async function settle(p) {
  let done = false;
  p.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  for (let i = 0; i < 40 && !done; i++) {
    await new Promise((r) => setImmediate(r));
    mock.timers.tick(20000);
    await new Promise((r) => setImmediate(r));
  }
  return p;
}

/** 七组齐全的空态（未读/未领/总量全 0），用例按需覆盖个别组 */
function emptyGroups() {
  const g = {};
  for (let i = 1; i <= 7; i++) g[i] = { unread: 0, unreward: 0, total: 300 };
  return g;
}

test('① planGroups：只选 unread/unreward>0 且 total>0 的组，升序；冷却窗内同计数跳过、计数变化或窗过期重试', () => {
  const now = 1000;
  const groups = {
    1: { unread: 0, unreward: 0, total: 300 },
    2: { unread: 3, unreward: 0, total: 10 },
    5: { unread: 0, unreward: 2, total: 9 },
    6: { unread: 4, unreward: 0, total: 0 }, // total=0：原生 _readAll 也不发
    7: { unread: 1, unreward: 0, total: 5 },
  };
  const blocked = new Map();
  assert.deepEqual(
    planGroups(groups, blocked, now),
    [2, 5, 7],
    '需处理组升序，0/0 与 total=0 不计',
  );

  blocked.set(2, { total: 10, until: now + 1000 });
  assert.deepEqual(planGroups(groups, blocked, now), [5, 7], '窗内同计数跳过');

  blocked.set(5, { total: 9, until: now + 1000 });
  groups[5].total = 10; // 新邮件到达 → 组总量变化
  assert.deepEqual(planGroups(groups, blocked, now), [5, 7], '计数变化立即重试');

  assert.deepEqual(planGroups(groups, blocked, now + 1001), [2, 5, 7], '窗过期重试');
  assert.deepEqual(planGroups(null, blocked, now), [], '无探测结果不选组');
});

test('② 成功轮：只对需处理组发 936，状态文本刷新，返回静默期扫描间隔', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => mock.timers.reset());
  const init = emptyGroups();
  init[2] = { unread: 3, unreward: 0, total: 10 };
  init[5] = { unread: 2, unreward: 0, total: 9 };
  const { mm, calls, state } = makeManager(init);
  setup(mm);

  const delay = await settle(scanOnce());

  assert.deepEqual(calls.read, [2, 5], '只对未读组发 936，且升序');
  assert.equal(calls.unread, 1, '每轮只做一次 938 探测');
  assert.equal(state[2].unread, 0);
  assert.equal(state[5].unread, 0);
  assert.equal(delay, SCAN_MS, '无新触发即进静默期兜底');
  // 面板文本走同一份本地缓存（纯读）
  assert.equal(mailBridge.snapshot().all, 0);
});

test('③ 938 无回调（探测失败）：零 936 请求，返回重试间隔', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => mock.timers.reset());
  const init = emptyGroups();
  init[3] = { unread: 4, unreward: 0, total: 20 };
  const { mm, calls } = makeManager(init, { failUnread: true });
  setup(mm);

  const delay = await settle(scanOnce());

  assert.equal(calls.unread, 1);
  assert.deepEqual(calls.read, [], '权威探测失败时不得盲发 936');
  assert.equal(delay, RETRY_MS, '探测失败 60s 后重试');
});

test('④ 无进展：936 后组计数不变 → 打冷却，下一轮不发；计数 +1 → 立即重试', async (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  t.after(() => mock.timers.reset());
  const init = emptyGroups();
  init[3] = { unread: 5, unreward: 0, total: 20 };
  const { mm, calls, state } = makeManager(init, { keepUnread: true });
  setup(mm);

  await settle(scanOnce());
  assert.deepEqual(calls.read, [3], '首轮发一笔');

  // 第二轮：938 仍是 5/20，无进展冷却窗内且计数未变 → 跳过
  await settle(scanOnce());
  assert.deepEqual(calls.read, [3], '冷却窗内同计数不重发（6000147 残留未读）');

  // 新邮件到达：组总量 20 → 21（未读 5 → 6）→ 冷却立即失效
  state[3].total = 21;
  state[3].unread = 6;
  await settle(scanOnce());
  assert.deepEqual(calls.read, [3, 3], '计数变化（新邮件）立即重试');
});

test('⑤ pause（alive=false）：零探测零发包', async () => {
  const { mm, calls } = makeManager(emptyGroups());
  setup(mm, false);
  const delay = await scanOnce();
  assert.equal(delay, 0);
  assert.equal(calls.unread, 0, '非激活态不做 938 探测');
  assert.deepEqual(calls.read, [], '非激活态不发 936');
});

test('⑥ spec 契约：id/label/storageKey/defaults/软依赖符号/pabExempt/offInCombat', () => {
  const spec = reactor.list().find((s) => s.id === 'mailAutoRead');
  assert.ok(spec, 'feat 已向 reactor 注册');
  assert.equal(spec.label, '邮件自动已读');
  assert.equal(spec.storageKey, 'pocketcc.feat.mailAutoRead');
  assert.deepEqual(spec.defaults, { enabled: false });
  assert.ok(spec.symbols.includes('mailAutoRead?'), 'mailManager 晚加载：软依赖不阻断安装');
  assert.equal(spec.pabExempt, true, '秘境门控显式豁免');
  assert.equal(spec.offInCombat, false, '不行军不参战：战斗不停');
  assert.equal(spec.places, undefined, '不限定地图');
  assert.equal(spec.kinds, undefined, '不限定场景');
  assert.deepEqual(spec.toModuleCfg({ enabled: true }), { enabled: true });
  // 组卡片 inlineStatus 取第一条 type:'text'：未就绪显示 —，就绪显示「未读 N」
  assert.equal(spec.fields.length, 1);
  assert.equal(spec.fields[0].type, 'text');
  assert.equal(spec.fields[0].key, '_mailStatus');

  setup(null);
  assert.equal(spec.fields[0].get(), '—', 'manager 未挂上时面板显示 —');

  const init = emptyGroups();
  init[1] = { unread: 2, unreward: 0, total: 300 };
  init[6] = { unread: 14, unreward: 0, total: 1607 };
  const { mm } = makeManager(init);
  setup(mm);
  assert.equal(spec.fields[0].get(), '未读 16', '7 组 unread 之和');
});
