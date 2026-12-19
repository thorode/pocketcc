// chipsOf 名称口径：配置列是 chip_name（MechaChipDetailPanel.onShow: LOCAL.getText(cfg.chip_name)），
// 不是 name —— 读错列会让所有芯片显示「未命名芯片」（2026-12-17 真机截图回归）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

const equipMap = new Map();

globalThis.__require = (name) => {
  if (name === 'DataCenter') {
    return {
      DATA: {
        UserData: { getMechaEquipMapById: () => equipMap },
      },
    };
  }
  throw new Error('unexpected module: ' + name);
};

const { mecha } = await import('../../../extension/src/core/acl/mecha.js');
const { l10n } = await import('../../../extension/src/core/acl/l10n.js');

const realText = l10n.text;

after(() => {
  l10n.text = realText;
  delete globalThis.__require;
});

function chip(position, cfgOver) {
  return {
    chipId: 9000 + position,
    level: 25,
    rndAttrs: '',
    cfg: Object.assign(
      {
        position,
        chip_name: 'chip_name_' + (9000 + position),
        icon: 'image/chip/' + position,
        color: 4,
        set_id: 7,
        set_group_id: 7,
        max_lv: 30,
      },
      cfgOver || {},
    ),
  };
}

test('芯片名称按 chip_name 本地化，且按位号升序', () => {
  equipMap.clear();
  equipMap.set(4, chip(4));
  equipMap.set(0, chip(0));
  l10n.text = (k) => {
    const m = /^chip_name_(\d+)$/.exec(k);
    return m ? '芯片 ' + m[1] : k;
  };
  const out = mecha.chips(1001);
  assert.deepEqual(
    out.map((c) => c.position),
    [0, 4],
  );
  assert.equal(out[0].name, '芯片 9000');
  assert.equal(out[1].name, '芯片 9004');
  assert.equal(out[0].icon, 'image/chip/0');
  assert.equal(out[0].setGroup, 7);
  assert.equal(out[0].maxLevel, 30);
});

test('缺 chip_name 时名称为空串（不回落错误的 name 列）', () => {
  equipMap.clear();
  equipMap.set(1, chip(1, { chip_name: undefined, name: 'wrong_name' }));
  l10n.text = (k) => String(k);
  const out = mecha.chips(1001);
  assert.equal(out.length, 1);
  assert.equal(out[0].name, '');
});

test('无装备记录/非法机甲 id 回空数组', () => {
  equipMap.clear();
  assert.deepEqual(mecha.chips(1001), []);
  assert.deepEqual(mecha.chips(0), []);
});
