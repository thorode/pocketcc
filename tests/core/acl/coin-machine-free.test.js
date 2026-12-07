// 金币收割机·每日免费「立即收取」（1801→1802）判定原语的离线单测：
//   ① gameData.coinMachineFreeMax：DATACONFIG 5085 + BuffType.CoinMachineAddFreeTimes 加成
//      （CollectionMachine.cpnEnable 同式）；任一环读不到必须回 -1（fail-closed，调用方据此绝不发 1802，
//      防把「判不了免费档」误点成钻石档）。
//   ② coinDomain.machineInfo：1801/1802 应答字段混淆名（mTUFTV1/mTUBTV1/nowBaseCoin）→ 领域标量。
// 符号桩法同 tests/core/world-cross-login.test.js：__require 桩 + reprobe() 前后清探针缓存。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 浏览器全局最小桩（模块加载期需要，函数体不触碰）─────────────────────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '', reload() {} },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { gameData } = await import('../../../extension/src/core/game-api.js');
const { coinDomain } = await import('../../../extension/src/feats/player/auto-coin-collect/api.js');
const { reprobe } = await import('../../../extension/src/core/acl-engine.js');

/**
 * 挂 __require 桩跑一次 coinMachineFreeMax，前后清探针缓存。
 * @param {{freeCfg?:string|number|null, buffBonus?:number|null, throwBuff?:boolean, noBuffType?:boolean, noBuff?:boolean}} opt 可变信号
 * @returns {number} coinMachineFreeMax 读数
 */
function withStub(opt) {
  const user = opt.noBuff
    ? {}
    : {
        Buff: {
          getBuffAddValue() {
            if (opt.throwBuff) throw new Error('boom');
            return opt.buffBonus == null ? 0 : opt.buffBonus;
          },
        },
      };
  const modules = {
    DataCenter: { DATA: { ServerTime: 1763000000, UserData: user } },
    TableUtils: {
      __esModule: true,
      default: {
        getDataConfigData: (id) => {
          if (Number(id) !== 5085) return '';
          return opt.freeCfg == null ? '' : opt.freeCfg;
        },
      },
    },
    GameDefine: {
      BuffType: opt.noBuffType ? {} : { CoinMachineAddFreeTimes: 123 },
    },
  };
  reprobe();
  globalThis.__require = (name) => modules[name] || null;
  try {
    return gameData.coinMachineFreeMax();
  } finally {
    delete globalThis.__require;
    reprobe();
  }
}

test('免费上限：5085 基础值 + Buff 加成', () => {
  assert.equal(withStub({ freeCfg: '1', buffBonus: 0 }), 1);
  assert.equal(withStub({ freeCfg: '1', buffBonus: 1 }), 2);
  assert.equal(withStub({ freeCfg: 2 }), 2);
});

test('免费上限：5085 读不到（探测降级返回空串）→ -1 fail-closed', () => {
  assert.equal(withStub({ freeCfg: null }), -1);
});

test('免费上限：BuffType 枚举缺 CoinMachineAddFreeTimes → -1', () => {
  assert.equal(withStub({ freeCfg: '1', noBuffType: true }), -1);
});

test('免费上限：Buff 门面缺失/getBuffAddValue 缺失 → -1', () => {
  assert.equal(withStub({ freeCfg: '1', noBuff: true }), -1);
});

test('免费上限：getBuffAddValue 抛错 → -1（不冒泡）', () => {
  assert.equal(withStub({ freeCfg: '1', throwBuff: true }), -1);
});

test('1801/1802 应答归一：JSON 串与已解析对象同口径', () => {
  const want = { freeUsed: 1, chargeUsed: 0, nowBaseCoin: 0 };
  assert.deepEqual(coinDomain.machineInfo('{"mTUBTV1":0,"mTUFTV1":1,"nowBaseCoin":0}'), want);
  assert.deepEqual(coinDomain.machineInfo({ mTUBTV1: 0, mTUFTV1: 1, nowBaseCoin: 0 }), want);
  assert.equal(coinDomain.machineInfo({ mTUFTV1: 0, nowBaseCoin: 4.05e33 }).nowBaseCoin, 4.05e33);
});

test('1801/1802 应答归一：三字段全缺/非 JSON → null（不冒充可用）', () => {
  assert.equal(coinDomain.machineInfo('{"foo":1}'), null);
  assert.equal(coinDomain.machineInfo('not-json'), null);
  assert.equal(coinDomain.machineInfo(null), null);
});

test('源码闸：免费档在 102 之前执行，且 freePass 的 1802 前有 freeMax fail-closed 分支', () => {
  const src = readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../extension/src/feats/player/auto-coin-collect/index.js',
    ),
    'utf8',
  );
  const runBody = src.match(/async function cycleRun\(\) \{[\s\S]*?\n\}/);
  assert.ok(runBody, 'cycleRun 实现缺失');
  const freeAt = runBody[0].indexOf('freePass()');
  const collectAt = runBody[0].indexOf('collectPass()');
  assert.ok(freeAt >= 0 && collectAt > freeAt, '免费档必须先于 102 收取判定');
  const passBody = src.match(/async function freePass\(\) \{[\s\S]*?\n\}/);
  assert.ok(passBody, 'freePass 实现缺失');
  const guardAt = passBody[0].indexOf('if (!(freeMax >= 0))');
  const clickAt = passBody[0].indexOf('CMD_MONEY_TREE_CLICK');
  assert.ok(
    guardAt >= 0 && clickAt > guardAt,
    '免费上限不可信时必须 fail-closed，1802 发送只能在闸门之后',
  );
});

test('源码闸：免费口径合并在首个 text 字段（基础设置组 inlineStatus 只内联首个 text，拆两行会不可见）', () => {
  const src = readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../extension/src/feats/player/auto-coin-collect/index.js',
    ),
    'utf8',
  );
  const fieldsAt = src.indexOf('fields: [');
  assert.ok(fieldsAt >= 0, 'fields 声明缺失');
  const tail = src.slice(fieldsAt);
  const textCount = (tail.match(/type: 'text'/g) || []).length;
  assert.equal(textCount, 1, '只允许一个 text 字段：组内子项只渲染首个 text 字段');
  assert.ok(tail.includes("免费 '"), 'inline 文案必须包含免费档进度');
  assert.ok(tail.includes("提现 '"), 'inline 文案必须保留 102 提现次数');
});
