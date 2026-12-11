// 面板渲染可达性回归（bargainShop 事故）：功能声明了 checkbox 等独立参数，就必须以平级 feature 卡片
// （showFields:true）渲染——组内子项的 inlineStatus 分支提前 return，只出开关行 + 首个 text 字段，
// 其余字段永远不会出现在 HTML 里；且未进 FIELD_VISIBLE 的功能详细参数不落盘（registry.persistable）。
// 锁三层：菜单树形（bargainShop 平级 + showFields）、FIELD_VISIBLE 收纳、真实渲染 HTML 含两个 checkbox。
import { test } from 'node:test';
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
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};

// 同 registry.test.js：import 链里若起常驻定时器，只 unref 不拖住测试进程
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

const { MENU, fieldVisibleFeatureIds } = await import('../../../extension/src/core/menu.js');
await import('../../../extension/src/feats/activity/bargain-shop/index.js');
const { buildPanelHTML } = await import('../../../extension/src/core/ui/panel.js');
const { configs, features } = await import('../../../extension/src/core/registry.js');

/** 在菜单树里找节点及其父组（父组 = 直接父级的 kind==='group' 节点） */
function findNode(nodes, id, parent) {
  for (const n of nodes) {
    if (n.id === id) return { node: n, parent };
    if (n.children) {
      const hit = findNode(n.children, id, n.kind === 'group' ? n : parent);
      if (hit) return hit;
    }
  }
  return null;
}

test('bargainShop 是平级 feature 卡片（showFields），不再挂在基础设置组内', () => {
  const hit = findNode(MENU, 'bargainShop');
  assert.ok(hit, '菜单树里应有 bargainShop');
  assert.equal(hit.node.kind, 'feature');
  assert.equal(hit.node.showFields, true, '带独立参数的功能必须声明 showFields 才会渲染字段块');
  assert.ok(!hit.parent, '组内子项不渲染详细参数，故不能挂在 group 里');
});

test('bargainShop 进 FIELD_VISIBLE（详细参数才会落盘/读回）', () => {
  assert.ok(fieldVisibleFeatureIds().has('bargainShop'));
});

test('面板 HTML 渲染出 bargainShop 的砍价分享下拉、兑换开关与进度行', () => {
  // 面板渲染会读各功能配置；只注册了 bargain-shop 的 descriptor，其余菜单项无 descriptor 时降级为纯开关行不崩
  for (const f of features()) configs[f.id] = Object.assign({}, f.defaults, { enabled: false });
  const html = buildPanelHTML();
  assert.match(html, /data-fid="bargainShop"/);
  assert.match(html, /data-key="shareChannel"/);
  assert.match(html, /<label class="pc-row"><span>砍价分享<\/span><select class="pc-fsel"/);
  assert.match(html, /data-key="autoExchange"/);
  assert.match(html, /data-fkey="_bargainInfo"/);
});
