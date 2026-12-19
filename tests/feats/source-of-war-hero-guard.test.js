import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
};

const { AttackFlow, isPresetHeroBusy } =
  await import('../../extension/src/feats/player/source-of-war/attack.js');
const { march } = await import('../../extension/src/core/march.js');

const HEROES = [169, 174, 170];

test('行军携带的预设英雄未到家即判占用（含 heroStateInfo.heroIds）', () => {
  const marches = [{ state: 20, raw: { heroStateInfo: { heroIds: [169, 174, 170] } } }];
  assert.equal(isPresetHeroBusy(marches, HEROES), true);
});

test('无 heroStateInfo 时回落 heroInfoList[].id 判定', () => {
  const marches = [{ state: march.State.GATHERING, raw: { heroInfoList: [{ id: 170 }] } }];
  assert.equal(isPresetHeroBusy(marches, HEROES), true);
});

test('返程中仍算占用，到家(ARRIVED_HOME)才释放', () => {
  const raw = { heroStateInfo: { heroIds: [169] } };
  assert.equal(isPresetHeroBusy([{ state: march.State.RETURNING, raw }], HEROES), true);
  assert.equal(isPresetHeroBusy([{ state: march.State.ARRIVED_HOME, raw }], HEROES), false);
});

test('英雄不重叠或入参为空时不判占用', () => {
  const marches = [{ state: 20, raw: { heroStateInfo: { heroIds: [121, 101] } } }];
  assert.equal(isPresetHeroBusy(marches, HEROES), false);
  assert.equal(isPresetHeroBusy(marches, []), false);
  assert.equal(isPresetHeroBusy([], HEROES), false);
  assert.equal(isPresetHeroBusy(null, HEROES), false);
  assert.equal(isPresetHeroBusy([null, { state: 20 }], HEROES), false);
});

test('识别 hero_mutually_exclusive_tip 拒绝（裸键/带参数尾缀均可）', () => {
  const flow = new AttackFlow({});
  assert.equal(flow.isHeroBusy({ code: 3, data: 'hero_mutually_exclusive_tip' }), true);
  assert.equal(flow.isHeroBusy({ code: 3, data: 'hero_mutually_exclusive_tip,169' }), true);
  assert.equal(flow.isHeroBusy({ code: 3, data: 'army_123560' }), false);
  assert.equal(flow.isHeroBusy({ code: 3, data: null }), false);
  assert.equal(flow.isHeroBusy(null), false);
});
