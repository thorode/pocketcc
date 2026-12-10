// closeTop 回退链路契约（真机事故回归）：出征编队 NBattleMain 由非常规入口显示时
// CurrentUIDataInfo 为 null、DataPool 根节点组件是 NBattleMainComponent（无 close），
// 游戏返回键由子树 BattleEmPanel.onKeyDown(KEY.back) → Back() 接管——closeTop 必须能走通这条链，
// 否则 Esc「完全没反应」（2026-12-08 dashcam 实证：no popup to close. 连击 ×3）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const state = { mgr: null };

const msgbox = {
  showing: false,
  cleared: 0,
  isMsgBoxShowing() {
    return msgbox.showing;
  },
  clear() {
    msgbox.cleared += 1;
    msgbox.showing = false;
  },
};

// 先挂桩再动态 import：ui.js 的符号解析全走 game.get → __require（Node 下天然可替换）
const uiReg = { BattleMainPanel: { name: 'NBattleMain' } };
globalThis.__require = (name) => {
  if (name === 'UIManager') return { default: { Instance: () => state.mgr } };
  if (name === 'UIDataInfo') return { UIDataInfo: uiReg };
  if (name === 'MsgBox') return msgbox;
  throw new Error('unexpected module: ' + name);
};

const { ui } = await import('../../../extension/src/core/acl/ui.js');

/**
 * 造 cc.Node 桩（closeTop 只读 name/active/_components/children/getSiblingIndex）
 * @param {string} name 节点名
 * @param {{active?:boolean, components?:Array, children?:Array, sib?:number}} [opts]
 * @returns {object} 节点桩
 */
function node(name, opts) {
  opts = opts || {};
  return {
    name: name,
    active: opts.active !== false,
    _components: opts.components || [],
    children: opts.children || [],
    getSiblingIndex: () => (opts.sib == null ? 0 : opts.sib),
  };
}

/**
 * 造 UIManager 桩；默认 CloseUI 成功关窗（从 DataPool 摘除），onCloseUI 可改写行为
 * @param {{cur?:object|null, pool?:object, onCloseUI?:Function}} opts
 * @returns {object} mgr 桩
 */
function mgr(opts) {
  return {
    CurrentUIDataInfo: opts.cur || null,
    DataPool: opts.pool || {},
    CloseUI(info) {
      if (opts.onCloseUI) {
        opts.onCloseUI(info);
        return;
      }
      delete this.DataPool[info && info.name];
    },
  };
}

/** 重置跨用例共享状态 */
function reset() {
  state.mgr = null;
  msgbox.showing = false;
  msgbox.cleared = 0;
}

test('主路径：CurrentUIDataInfo 命中，CloseUI 关窗即 ok', () => {
  reset();
  const pool = { BagPanel: node('BagPanel') };
  state.mgr = mgr({ cur: { name: 'BagPanel' }, pool: pool });
  const r = ui.closeTop();
  assert.deepEqual(r, { ok: true, name: 'BagPanel' });
  assert.equal(pool.BagPanel, undefined);
});

test('兜底：栈顶面板根组件有 close → 调 close + closeBtnClick（邮件类回退链）', () => {
  reset();
  const called = [];
  const comp = {
    close() {
      called.push('close');
    },
    closeBtnClick() {
      called.push('btn');
    },
  };
  state.mgr = mgr({ pool: { NMailListPanel: node('NMailListPanel', { components: [comp] }) } });
  const r = ui.closeTop();
  assert.deepEqual(r, { ok: true, name: 'NMailListPanel' });
  assert.deepEqual(called, ['close', 'btn']);
});

test('兜底：栈顶是 NBattleMain（根组件无 close）→ 直关通道 CloseUI 跳过确认框，不调 Back', () => {
  reset();
  let backs = 0;
  const closed = [];
  const battleEmPanel = {
    onKeyDown() {},
    Back() {
      backs += 1;
    },
  };
  const battlePanel = node('BattlePanel', { components: [battleEmPanel] });
  const uiLayer = node('ui', { children: [battlePanel] });
  const root = node('NBattleMain', {
    components: [{ cpnLoad() {} }], // NBattleMainComponent：无 close / closeBtnClick
    children: [uiLayer],
  });
  const pool = { NBattleMain: root };
  state.mgr = mgr({
    pool: pool,
    onCloseUI: (info) => {
      closed.push(info && info.name);
      delete pool[info && info.name];
    },
  });
  const r = ui.closeTop();
  assert.deepEqual(r, { ok: true, name: 'NBattleMain' });
  assert.deepEqual(closed, ['NBattleMain']); // 走的是确认框「确定」按钮的同源调用
  assert.equal(backs, 0); // 不弹游戏确认框
});

test('直关通道 fallback：注册表缺 descriptor → 退化 Back（仍能关，但有确认框）', () => {
  reset();
  let backs = 0;
  const battleEmPanel = {
    onKeyDown() {},
    Back() {
      backs += 1;
    },
  };
  const root = node('NBattleMain', {
    components: [{ cpnLoad() {} }],
    children: [node('ui', { children: [node('BattlePanel', { components: [battleEmPanel] })] })],
  });
  state.mgr = mgr({ pool: { NBattleMain: root } });
  const saved = uiReg.BattleMainPanel;
  delete uiReg.BattleMainPanel;
  try {
    const r = ui.closeTop();
    assert.deepEqual(r, { ok: true, name: 'NBattleMain' });
    assert.equal(backs, 1);
  } finally {
    uiReg.BattleMainPanel = saved;
  }
});

test('最上层：MsgBox 确认框在场时先 clear，且不再碰游戏面板', () => {
  reset();
  let closeUICalls = 0;
  msgbox.showing = true;
  state.mgr = mgr({
    cur: { name: 'BagPanel' },
    pool: { BagPanel: node('BagPanel') },
    onCloseUI: () => {
      closeUICalls += 1;
    },
  });
  const r = ui.closeTop();
  assert.deepEqual(r, { ok: true, name: 'MsgBox' });
  assert.equal(msgbox.cleared, 1);
  assert.equal(closeUICalls, 0);
});

test('主路径：CloseUI 后面板仍在场且无 close / Back → 诚实报 failed（不再谎报成功）', () => {
  reset();
  state.mgr = mgr({
    cur: { name: 'MysteryPanel' },
    pool: { MysteryPanel: node('MysteryPanel') },
    onCloseUI: () => {}, // 空操作：模拟 CloseUI 不生效
  });
  const r = ui.closeTop();
  assert.deepEqual(r, { ok: false, err: 'failed', name: 'MysteryPanel' });
});

test('游标为空且无在场面板 → nothing', () => {
  reset();
  state.mgr = mgr({ pool: { ClosedA: null, ClosedB: null } });
  const r = ui.closeTop();
  assert.deepEqual(r, { ok: false, err: 'nothing' });
});
