(() => {
  /*
   * 战争大厅「采集编队」解锁实验 v3（⚠️ 含写操作：会改写 PresetMarchController 实例门控属性并刷新面板 UI，
   * 仅影响本地客户端运行时，不发任何协议、不保存任何数据。刷新页面即恢复原状）。
   *
   * 用法：
   *   1) 游戏里先打开「战争大厅」→「编队」页签，保持面板开着；
   *   2) DevTools Console 粘贴运行（允许粘贴：先手打 allow pasting）；
   *   3) 观察游戏画面：「战斗/采集」页签是否出现/可点，然后点「采集」页签试试能否切换；
   *   4) 把输出 JSON 贴回（会自动复制到剪贴板）。
   *
   * 本轮目的：
   *   A. 静态取证：PresetMarchNode 的 InitView/UpdateView/onClickTab/onClickGatherToggle 源码
   *      （看 UI 如何读 gatherPresetMarchOpen，确认 shadow 属性是否足以解锁）；
   *   B. 动态实验：把 gatherPresetMarchOpen / gatherPresetMarchBattleOpen 强制为 true →
   *      调 UpdateView 刷新面板 → 报告 tabNode/gatherTab 的实际 UI 状态变化；
   *   C. 属性描述符：确认两个开关是实例属性还是原型 getter（决定正式补丁的写法）。
   */
  var out = { desc: {}, acted: [], src: {}, uiBefore: {}, uiAfter: {}, err: [] };
  var req = typeof window.__require === 'function' ? window.__require : null;
  var cc = window.cc;
  var safe = function (tag, fn) {
    try {
      return fn();
    } catch (e) {
      out.err.push(tag + ' -> ' + e);
      return undefined;
    }
  };

  // ── 0) PresetMarchController 实例 ────────────────────────────
  var PM = safe('require PM', function () {
    return req ? req('PresetMarchController') : null;
  });
  var pm =
    PM &&
    ((PM.default && PM.default.instance) ||
      PM.instance ||
      (PM.PresetMarchController && PM.PresetMarchController.instance));
  if (!pm) {
    console.log('PresetMarchController 实例不可用（游戏还没加载完？）');
    return;
  }

  // ── 1) 属性描述符取证（实例自身 vs 原型）────────────────────
  ['gatherPresetOpenVipLv', 'gatherPresetMarchOpen', 'gatherPresetMarchBattleOpen', 'gahterSwtichOpen'].forEach(
    function (k) {
      var d = Object.getOwnPropertyDescriptor(pm, k);
      var dp = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(pm), k);
      var fmt = function (dd) {
        if (!dd) return null;
        return {
          get: typeof dd.get === 'function',
          set: typeof dd.set === 'function',
          writable: dd.writable,
          value: dd.value !== undefined ? dd.value : undefined,
        };
      };
      out.desc[k] = { own: fmt(d), proto: fmt(dp) };
    },
  );

  // ── 2) 找场景里的 PresetMarchNode 组件（面板需已打开）────────
  var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
  var nodeComp = null;
  var nodeCompOwner = null; // eslint-disable-line no-unused-vars
  var clsName = function (comp) {
    try {
      if (cc && cc.js && typeof cc.js.getClassName === 'function') {
        var n = cc.js.getClassName(comp);
        if (n) return n;
      }
    } catch (e) {
      /* ignore */
    }
    return (comp && comp.__classname__) || (comp.constructor && comp.constructor.name) || '?';
  };
  var walk = function (node, depth) {
    if (!node || depth > 16 || nodeComp) return;
    var cs = node.components || node._components || [];
    for (var i = 0; i < cs.length; i++) {
      if (clsName(cs[i]) === 'PresetMarchNode') {
        nodeComp = cs[i];
        nodeCompOwner = node;
        return;
      }
    }
    var kids = node.children || [];
    for (var k = 0; k < kids.length; k++) walk(kids[k], depth + 1);
  };
  if (scene) walk(scene, 0);
  out.panelFound = !!nodeComp;

  // 类可兜底：cc.js.getClassByName
  var NodeCls = null;
  if (!nodeComp) {
    NodeCls = safe('getClassByName', function () {
      return cc && cc.js && cc.js.getClassByName ? cc.js.getClassByName('PresetMarchNode') : null;
    });
    out.clsByName = !!NodeCls;
  }

  // ── 3) 静态取证：PresetMarchNode 原型方法源码 ───────────────
  var proto = nodeComp
    ? Object.getPrototypeOf(nodeComp)
    : NodeCls && NodeCls.prototype
      ? NodeCls.prototype
      : null;
  if (proto) {
    ['InitView', 'UpdateView', 'onClickTab', 'onClickGatherToggle', 'PresetMarchUpdate', 'onInfoClick'].forEach(
      function (m) {
        out.src[m] = safe('src.' + m, function () {
          var f = proto[m];
          return typeof f === 'function' ? String(f).slice(0, 3000) : { t: typeof f };
        });
      },
    );
  } else {
    out.err.push('PresetMarchNode 类不可得（面板未打开且 getClassByName 失败）');
  }

  // ── 4) 记录解锁前 UI 状态 ────────────────────────────────────
  var uiSnap = function (tag) {
    var o = {};
    if (!nodeComp) {
      o.noComp = true;
      return o;
    }
    var tabNode = safe('nodeComp.tabNode', function () {
      return nodeComp.tabNode;
    });
    var gatherTab = safe('nodeComp.gatherTab', function () {
      return nodeComp.gatherTab;
    });
    var normalTab = safe('nodeComp.normalTab', function () {
      return nodeComp.normalTab;
    });
    var gatherToggle = safe('nodeComp.gatherToggle', function () {
      return nodeComp.gatherToggle;
    });
    var nodeAct = function (n) {
      if (!n) return null;
      var node = n.node || n;
      return {
        name: String(node.name || ''),
        active: !!node.active,
        ah: typeof node.activeInHierarchy === 'boolean' ? node.activeInHierarchy : undefined,
      };
    };
    o.tabNode = nodeAct(tabNode);
    o.gatherTab = nodeAct(gatherTab);
    o.normalTab = nodeAct(normalTab);
    if (gatherTab) {
      o.gatherTabToggle = safe(tag + ' toggle state', function () {
        return {
          isChecked: gatherTab.isChecked,
          interactable: gatherTab.interactable,
        };
      });
    }
    o.gatherToggleNode = nodeAct(gatherToggle);
    o._presetType = safe(tag + ' presetType', function () {
      return nodeComp._presetType;
    });
    return o;
  };
  out.uiBefore = uiSnap('before');

  // ── 5) 动态实验：shadow 解锁 → 刷新面板 ─────────────────────
  var forceTrue = function (key) {
    try {
      Object.defineProperty(pm, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: true,
      });
      out.acted.push(key + ' = true (shadow)');
    } catch (e) {
      out.acted.push(key + ' ERR: ' + e);
    }
  };
  forceTrue('gatherPresetMarchOpen');
  forceTrue('gatherPresetMarchBattleOpen');

  // 解锁后再探一次读取值（确认 shadow 生效）
  out.gatesAfter = {
    gatherPresetMarchOpen: safe('read gate1', function () {
      return pm.gatherPresetMarchOpen;
    }),
    gatherPresetMarchBattleOpen: safe('read gate2', function () {
      return pm.gatherPresetMarchBattleOpen;
    }),
  };

  if (nodeComp && typeof nodeComp.UpdateView === 'function') {
    safe('UpdateView', function () {
      nodeComp.UpdateView();
      out.acted.push('UpdateView() called');
    });
  } else if (nodeComp && typeof nodeComp.InitView === 'function') {
    safe('InitView', function () {
      nodeComp.InitView();
      out.acted.push('InitView() called');
    });
  } else {
    out.acted.push('面板组件不在场：请先打开「战争大厅→编队」再运行');
  }

  // ── 6) 解锁后 UI 状态 ───────────────────────────────────────
  out.uiAfter = uiSnap('after');

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log('[probe3] 输出已复制到剪贴板。现在看游戏画面：采集页签出现了吗？请贴回 JSON 并描述画面变化。');
  } catch (e) {
    /* 手动复制 */
  }
})();
