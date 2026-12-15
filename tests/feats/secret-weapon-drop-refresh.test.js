// 秘密武器特技状态刷新（refreshSkillState）离线回归：原生 requestSkillData 调用与缺失降级。
import test from 'node:test';
import assert from 'node:assert/strict';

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
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

const { game } = await import('../../extension/src/core/game.js');
const { airDropDomain } = await import('../../extension/src/feats/player/secret-weapon-drop/api.js');

/** 模拟 __require 的模块信封（__esModule+default 才会被 ns 解包） */
function moduleOf(ctrl) {
  return { __esModule: true, default: ctrl };
}

test('refreshSkillState：调原生 requestSkillData 并透传回调', () => {
  const calls = [];
  const ctrl = {
    requestSkillData(cb) {
      calls.push(cb);
    },
  };
  test.mock.method(game, 'get', (name) =>
    name === 'PlayerSkillController'
      ? moduleOf({ getInstance: () => ctrl })
      : null,
  );
  const cb = () => {};
  assert.equal(airDropDomain.refreshSkillState(cb), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0], cb);
});

test('refreshSkillState：符号缺失静默返回 false', () => {
  test.mock.method(game, 'get', () => null);
  assert.equal(airDropDomain.refreshSkillState(), false);
});

test('refreshSkillState：实例缺少 requestSkillData 返回 false', () => {
  test.mock.method(game, 'get', (name) =>
    name === 'PlayerSkillController' ? moduleOf({ getInstance: () => ({}) }) : null,
  );
  assert.equal(airDropDomain.refreshSkillState(), false);
});

test('refreshSkillState：取实例抛错不外抛', () => {
  test.mock.method(game, 'get', (name) =>
    name === 'PlayerSkillController'
      ? moduleOf({
          getInstance() {
            throw new Error('boom');
          },
        })
      : null,
  );
  assert.equal(airDropDomain.refreshSkillState(), false);
});
