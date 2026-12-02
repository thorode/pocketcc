import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyRemotePatches,
  installRemoteConfig,
  parseRemoteConfig,
  validateRemoteSettings,
} from '../../extension/src/remote-config.js';

const descriptors = [
  {
    id: 'demo',
    fields: [
      { key: 'interval', type: 'number', min: 1, max: 10 },
      { key: 'label', type: 'string' },
      { key: 'enabledFlag', type: 'checkbox' },
      { key: 'mode', type: 'select', options: [{ value: 'a' }, { value: 'b' }] },
      { key: 'ranges', type: 'ranges' },
      { key: 'list', type: 'multiopts' },
    ],
  },
];

function configText(settings) {
  return JSON.stringify({ kind: 'pocketcc.remote-config', schema: 1, version: '1.0.1', settings });
}

test('parseRemoteConfig 只认指定的 kind/schema/version/settings', () => {
  assert.deepEqual(parseRemoteConfig(configText({ demo: { interval: 2 } })), {
    version: '1.0.1',
    settings: { demo: { interval: 2 } },
  });
  assert.equal(parseRemoteConfig('{bad json'), null);
  assert.equal(
    parseRemoteConfig(JSON.stringify({ kind: 'other', schema: 1, version: '1', settings: {} })),
    null,
  );
  assert.equal(
    parseRemoteConfig(
      JSON.stringify({ kind: 'pocketcc.remote-config', schema: 2, version: '1', settings: {} }),
    ),
    null,
  );
  assert.equal(
    parseRemoteConfig(
      JSON.stringify({ kind: 'pocketcc.remote-config', schema: 1, version: '', settings: {} }),
    ),
    null,
  );
});

test('validateRemoteSettings 只接受已声明的标量字段与 enabled', () => {
  const result = validateRemoteSettings(
    {
      demo: {
        enabled: true,
        interval: '4',
        label: '  hello  ',
        enabledFlag: false,
        mode: 'b',
      },
      unknown: { enabled: true },
    },
    descriptors,
  );
  assert.deepEqual(result.patches, {
    demo: { enabled: true, interval: 4, label: 'hello', enabledFlag: false, mode: 'b' },
  });
  assert.deepEqual(result.rejected, ['unknown']);
});

test('validateRemoteSettings 拒绝越界、非法选项、超长字符串和复杂结构', () => {
  const result = validateRemoteSettings(
    {
      demo: {
        enabled: 'yes',
        interval: 0,
        label: 'x'.repeat(257),
        mode: 'c',
        ranges: [{ from: 1, to: 2 }],
        list: ['a'],
        secret: ' anything ',
      },
    },
    descriptors,
  );
  assert.deepEqual(result.patches, {});
  assert.deepEqual(result.rejected, [
    'demo.enabled',
    'demo.interval',
    'demo.label',
    'demo.mode',
    'demo.ranges',
    'demo.list',
    'demo.secret',
  ]);
});

test('applyRemotePatches 只改内存 configs，不新增对象', () => {
  const configs = { demo: { enabled: false, interval: 3 } };
  const applied = applyRemotePatches(
    { demo: { enabled: true }, ghost: { enabled: true } },
    configs,
  );
  assert.equal(applied, 1);
  assert.deepEqual(configs, { demo: { enabled: true, interval: 3 } });
});

test('installRemoteConfig 端到端只应用合法补丁', async () => {
  const configs = { demo: { enabled: false, interval: 3, label: 'local' } };
  const result = await installRemoteConfig({
    text: Promise.resolve(configText({ demo: { enabled: true, interval: 5, mode: 'a' } })),
    descriptors,
    configs,
  });
  assert.equal(result.ok, true);
  assert.equal(result.version, '1.0.1');
  assert.equal(result.applied, 3);
  assert.deepEqual(configs, { demo: { enabled: true, interval: 5, label: 'local', mode: 'a' } });
});

test('installRemoteConfig 解析失败时静默保留本地配置', async () => {
  const configs = { demo: { enabled: false } };
  const result = await installRemoteConfig({
    text: Promise.reject(new Error('offline')),
    descriptors,
    configs,
  });
  assert.equal(result.ok, false);
  assert.equal(result.applied, 0);
  assert.deepEqual(configs, { demo: { enabled: false } });
});
