// heroRecruit（英雄招募每日免费）纯函数单测：配置归一 + 免费单抽请求体逐键对齐 + 三池可领判据 + 排空计划 + 三池冷却择时 + 额度文案。
// 判据字段值取自真人录制 861 应答（rec/11819197501063/dashcam-rec-20261204T181949-英雄招募.ndjson），不臆造。
// 断言的是「可领判定、计划与择时唤醒」；发包形态由 replay 对拍覆盖。重点回归：普通领后 5 分钟冷却须被精确排程（旧版只盯高级→漏领）。
// feat 模块 import 链会触到浏览器全局（reactor/storage/bus），故先最小桩化 window/document/chrome，再动态 import 取导出纯函数。
import { test } from 'node:test';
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

const mod = await import('../../extension/src/feats/player/hero-recruit/index.js');
const {
  normalize,
  recruitBody,
  normalReady,
  advancedReady,
  skillReady,
  planPools,
  poolCooldownMs,
  idleDelay,
  claimQuota,
} = mod;

// 录制里 861 应答 ts=1796379594368ms → 服务器秒口径
const NOW = 1796379594;
// 录制原样字段快照（首轮三池全部可领）
const REC = {
  hero1FreeEndTime: 300,
  hero1FreeTodayNum: 5,
  hero2FreeEndTime: 1796020734,
  heroSkillFreeEndTime: 300,
  heroSkillFreeTodayNum: 0,
};

test('normalize：三池默认开，仅显式 false 才关；enabled 等非范围键忽略', () => {
  assert.deepEqual(normalize(undefined), { normal: true, advanced: true, skill: true });
  assert.deepEqual(normalize({}), { normal: true, advanced: true, skill: true });
  assert.deepEqual(normalize({ normal: false, skill: false }), {
    normal: false,
    advanced: true,
    skill: false,
  });
  assert.deepEqual(normalize({ enabled: true }), { normal: true, advanced: true, skill: true });
});

test('recruitBody：逐键对齐录制（键序 extractId,num,useDiamond,isFree,useHaveNum；isFree 恒 true、num 恒 1、钻石/背包恒 false）', () => {
  assert.deepEqual(Object.keys(recruitBody(4)), [
    'extractId',
    'num',
    'useDiamond',
    'isFree',
    'useHaveNum',
  ]);
  assert.deepEqual(recruitBody(1), {
    extractId: 1,
    num: 1,
    useDiamond: false,
    isFree: true,
    useHaveNum: false,
  });
});

test('normalReady：录制态 hero1FreeTodayNum=5>0 且 EndTime(300)<ServerTime → 可领；剩余归 0 → 不可领', () => {
  assert.equal(normalReady(REC, NOW), true);
  assert.equal(normalReady({ ...REC, hero1FreeTodayNum: 0 }, NOW), false);
  assert.equal(normalReady({}, NOW), false);
});

test('advancedReady：hero2FreeEndTime 为过去 epoch 秒 → 可领；未来时刻 → 不可领；0/缺字段不可判定不领', () => {
  assert.equal(advancedReady(REC, NOW), true); // 1796020734 < NOW
  assert.equal(advancedReady({ hero2FreeEndTime: NOW + 3600 }, NOW), false);
  assert.equal(advancedReady({ hero2FreeEndTime: 0 }, NOW), false);
  assert.equal(advancedReady({}, NOW), false);
});

test('skillReady：cap>0 且 今日已用<cap 且 免费时刻已过 → 可领；cap<=0 判不可判定一律不领', () => {
  assert.equal(skillReady(REC, NOW, 1), true); // 0<1 且 300<NOW
  assert.equal(skillReady({ ...REC, heroSkillFreeTodayNum: 1 }, NOW, 1), false); // 已领满
  assert.equal(skillReady(REC, NOW, 0), false); // 上限缺读 → 宁可不领
  assert.equal(skillReady(REC, NOW + 1, 1), true);
});

test('poolCooldownMs：普通/技能/高级冷却在未来→(v-now)*1000+缓冲；余量领完/哨兵 300/已过/缺→0', () => {
  // 高级：录制态已可领 → 0；未来 1h → 约 1h+缓冲
  assert.equal(poolCooldownMs(REC, NOW, 5, 'advanced'), 0);
  const adv = poolCooldownMs({ hero2FreeEndTime: NOW + 3600 }, NOW, 5, 'advanced');
  assert.ok(adv >= 3600000 && adv <= 3600000 + 60000, '约 1 小时后到点，含缓冲');
  assert.equal(poolCooldownMs({}, NOW, 5, 'advanced'), 0);
  // 普通：录制态哨兵 300（已过点）→ 0；领一次后 now+300s 冷却 → 约 5min+缓冲
  assert.equal(poolCooldownMs(REC, NOW, 5, 'normal'), 0);
  const nrm = poolCooldownMs(
    { hero1FreeTodayNum: 4, hero1FreeEndTime: NOW + 300 },
    NOW,
    5,
    'normal',
  );
  assert.equal(nrm, 300000 + 20000);
  // 剩余次数归 0：冷却未过也不再空醒（等日界）
  assert.equal(
    poolCooldownMs({ hero1FreeTodayNum: 0, hero1FreeEndTime: NOW + 300 }, NOW, 5, 'normal'),
    0,
  );
  // 技能：已用<上限且 now+300s 冷却 → 约 5min+缓冲；已用=上限/上限缺读 → 0
  assert.equal(poolCooldownMs(REC, NOW, 5, 'skill'), 0);
  const sk = poolCooldownMs(
    { heroSkillFreeTodayNum: 1, heroSkillFreeEndTime: NOW + 300 },
    NOW,
    5,
    'skill',
  );
  assert.equal(sk, 300000 + 20000);
  assert.equal(
    poolCooldownMs({ heroSkillFreeTodayNum: 5, heroSkillFreeEndTime: NOW + 300 }, NOW, 5, 'skill'),
    0,
  );
  assert.equal(
    poolCooldownMs({ heroSkillFreeTodayNum: 0, heroSkillFreeEndTime: NOW + 300 }, NOW, 0, 'skill'),
    0,
  );
});

test('回归·普通领后 5 分钟冷却须精确唤醒：planPools 空但 idleDelay 落在约 5min，不睡成日界', () => {
  const all = { normal: true, advanced: true, skill: true };
  const postNormal = {
    hero1FreeEndTime: NOW + 300, // 普通领一次 → 5 分钟冷却到点
    hero1FreeTodayNum: 4, // 剩 4 次
    hero2FreeEndTime: NOW + 50000, // 高级已领，冷却很久后
    heroSkillFreeEndTime: NOW + 600, // 技能已领 1，10 分钟后到点
    heroSkillFreeTodayNum: 1,
  };
  assert.deepEqual(planPools(all, postNormal, NOW, 5), []); // 当前无可领
  const dl = idleDelay(all, postNormal, NOW, 5);
  assert.ok(dl > 300000 && dl <= 320000, '最早到点池=普通 ~5min（含缓冲），不再睡成日界');
});

test('idleDelay：取「三池冷却到点」与「日界」最早者；下限 15min、封顶 2h（纯本地读零发包）', () => {
  const low = 15 * 60 * 1000; // IDLE_TICK_MS（dayRollDelay 下限）
  const cap = 2 * 60 * 60 * 1000; // WAIT_CAP_MS = IDLE_TICK_MS * 8
  // 冷却在未来：结果 ≤ 冷却+缓冲（若本地已近午夜，日界更早则取日界），且不低于 15min 下限
  const cd = idleDelay(
    { normal: true, advanced: true, skill: true },
    { hero2FreeEndTime: NOW + 3600 },
    NOW,
    5,
  );
  assert.ok(cd >= low && cd <= 3600000 + 20000, '冷却在 1h 后：取冷却+缓冲与日界的较早者');
  // 三池全关或无冷却：只剩日界项，仍在 [15min, 2h] 封顶区间内
  const roll = idleDelay({ normal: false, advanced: false, skill: false }, {}, NOW, 5);
  assert.ok(roll >= low && roll <= cap, '仅日界：≥下限、≤2h 封顶');
  // 领完一轮后的真实冷却态（录制实证：普通/技能 now+300s，高级 now+86400s）→ 最早唤醒=普通 5min+缓冲，
  // 逐拍唤醒把当日余量领完，而不是睡到 2h 日界封顶
  const afterClaim = idleDelay(
    { normal: true, advanced: true, skill: true },
    {
      hero1FreeTodayNum: 4,
      hero1FreeEndTime: NOW + 300,
      hero2FreeEndTime: NOW + 86400,
      heroSkillFreeTodayNum: 1,
      heroSkillFreeEndTime: NOW + 305,
    },
    NOW,
    5,
  );
  assert.equal(afterClaim, 300000 + 20000);
  // 普通池关闭 → 普通冷却不参与，取技能冷却
  const skillOnly = idleDelay(
    { normal: false, advanced: false, skill: true },
    {
      hero1FreeTodayNum: 4,
      hero1FreeEndTime: NOW + 300,
      heroSkillFreeTodayNum: 1,
      heroSkillFreeEndTime: NOW + 305,
    },
    NOW,
    5,
  );
  assert.equal(skillOnly, 305000 + 20000);
});

test('idleDelay：已开池仍有额度却读不到未来冷却点（epoch 不前进）→ IDLE 15min 巡检兜底，不睡到日界', () => {
  // EndTime==now：判据 <now 为 false（暂不可领），冷却也排不出未来点 → 15min 后再读权威态
  const dl = idleDelay(
    { normal: true, advanced: false, skill: false },
    { hero1FreeTodayNum: 4, hero1FreeEndTime: NOW },
    NOW,
    5,
  );
  assert.equal(dl, 15 * 60 * 1000);
});

test('claimQuota：x/y = 已领/应领（普通 5 + 技能 cap + 高级 1）；缺快照/技能上限缺读 → —', () => {
  const all = { normal: true, advanced: true, skill: true };
  const NEXT = NOW + 86400; // 明日 0 点（相对化）
  // 录制态：普通未领（剩 5）、技能未用、高级可领 → 0/11
  assert.equal(claimQuota(REC, 5, NEXT, all), '已领 0/11');
  // 用户截图态：普通剩 4（已领 1）+ 技能已用 1 + 高级冷却推到明日（已领 1）= 3/11
  assert.equal(
    claimQuota(
      { hero1FreeTodayNum: 4, hero2FreeEndTime: NOW + 1440 * 60, heroSkillFreeTodayNum: 1 },
      5,
      NEXT,
      all,
    ),
    '已领 3/11',
  );
  // 高级冷却今天内到点：今天 1 次可领未领 → 分子不 +1（应领仍含）
  assert.equal(
    claimQuota(
      { hero1FreeTodayNum: 5, hero2FreeEndTime: NOW - 1, heroSkillFreeTodayNum: 0 },
      5,
      NEXT,
      all,
    ),
    '已领 0/11',
  );
  // 关闭的池不进分母/分子；快照未到、技能上限缺读整行 —；分子夹紧不超分母
  assert.equal(
    claimQuota(REC, 5, NEXT, { normal: true, advanced: false, skill: true }),
    '已领 0/10',
  );
  assert.equal(claimQuota(REC, 0, NEXT, all), '—');
  assert.equal(claimQuota(null, 5, NEXT, all), '—');
  assert.equal(
    claimQuota(
      { hero1FreeTodayNum: -3, hero2FreeEndTime: 0, heroSkillFreeTodayNum: 99 },
      5,
      NEXT,
      all,
    ),
    '已领 10/11',
  );
});

test('planPools：全开且三池都可领→[普通,高级,技能研究]；逐池关闭或不可领→剔除；cap=0 技能不入选', () => {
  const all = { normal: true, advanced: true, skill: true };
  assert.deepEqual(
    planPools(all, REC, NOW, 1).map((p) => p.extractId),
    [1, 2, 4],
  );
  assert.deepEqual(
    planPools({ normal: false, advanced: true, skill: true }, REC, NOW, 1).map((p) => p.extractId),
    [2, 4],
  );
  // 普通已耗尽（剩余 0）→ 仅高级+技能
  assert.deepEqual(
    planPools(all, { ...REC, hero1FreeTodayNum: 0 }, NOW, 1).map((p) => p.extractId),
    [2, 4],
  );
  // 技能上限读不到 → 技能剔除，普通/高级不受影响
  assert.deepEqual(
    planPools(all, REC, NOW, 0).map((p) => p.extractId),
    [1, 2],
  );
  assert.deepEqual(planPools(all, null, NOW, 1), []);
});
