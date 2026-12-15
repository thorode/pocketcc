(() => {
  /*
   * 战争大厅「采集编队」解锁实验 v4（原型 getter 补丁，刷新页面即恢复原状）。
   *
   * 与 v3 的差异：
   *   - 改为补 PresetMarchController 原型上的 getter（gatherPresetMarchOpen / gatherPresetMarchBattleOpen），
   *     不再 shadow 实例属性——面板重开、面板重建都会走补丁后的 getter；
   *   - 内置 window.__pccGatherCheck() 检查助手：保存编队后运行它，可判断服务端是否接受了
   *     SaveGatherPreMarch（本地 _gatherPresetMarchData._MarchList 是否回填）。
   *
   * ⚠️ 实验性质：只改本地客户端门控（不发包、不保存），F5 刷新页面完全恢复。
   *
   * 实验步骤：
   *   1) 刷新游戏页面（清掉 v3 的临时 shadow），重新登录，打开「战争大厅」→「编队」；
   *   2) 粘贴运行本脚本 → 应看到「战斗 | 采集」两页签；
   *   3) 点「采集」页签 → 应看到 8 个空槽位（点击"设置"按钮进行编队）；
   *   4) 任选一个槽位点「设置」→ 上阵英雄/部队 → 点保存；
   *   5) 看游戏里的提示：保存成功？还是报错（记下完整提示文字）？
   *   6) 回到 Console 运行 __pccGatherCheck() → 贴回输出。
   */
  var out = { patch: {}, panel: {}, acted: [], check: null, err: [] };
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

  // ── 0) PresetMarchController 实例与原型 ──────────────────────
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
  var proto = Object.getPrototypeOf(pm);

  // 清掉 v3 可能留下的实例 shadow（如果有）
  ['gatherPresetMarchOpen', 'gatherPresetMarchBattleOpen'].forEach(function (k) {
    var d = Object.getOwnPropertyDescriptor(pm, k);
    if (d) {
      delete pm[k];
      out.acted.push('removed instance shadow: ' + k);
    }
  });

  // ── 1) 原型 getter 补丁（可重复运行，幂等）──────────────────
  var PATCH_KEY = '__pccGatherOrigGetters';
  if (!proto[PATCH_KEY]) {
    Object.defineProperty(proto, PATCH_KEY, { value: {}, enumerable: false });
  }
  var patchGetter = function (name) {
    var d = Object.getOwnPropertyDescriptor(proto, name);
    if (!d || typeof d.get !== 'function') {
      out.patch[name] = 'no-getter';
      return;
    }
    if (d.get.__pccPatched) {
      out.patch[name] = 'already-patched';
      return;
    }
    var orig = proto[PATCH_KEY][name] || d;
    proto[PATCH_KEY][name] = orig;
    var patched = function () {
      return true;
    };
    patched.__pccPatched = true;
    Object.defineProperty(proto, name, {
      configurable: true,
      enumerable: d.enumerable,
      get: patched,
    });
    out.patch[name] = 'patched (orig kept)';
  };
  patchGetter('gatherPresetMarchOpen');
  patchGetter('gatherPresetMarchBattleOpen');

  out.gatesAfter = {
    gatherPresetMarchOpen: safe('gate1', function () {
      return pm.gatherPresetMarchOpen;
    }),
    gatherPresetMarchBattleOpen: safe('gate2', function () {
      return pm.gatherPresetMarchBattleOpen;
    }),
  };

  // ── 2) 面板在场则立即刷新 ────────────────────────────────────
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
  var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
  var nodeComp = null;
  var ownerNode = null; // eslint-disable-line no-unused-vars
  var walk = function (node, depth) {
    if (!node || depth > 16 || nodeComp) return;
    var cs = node.components || node._components || [];
    for (var i = 0; i < cs.length; i++) {
      if (clsName(cs[i]) === 'PresetMarchNode') {
        nodeComp = cs[i];
        ownerNode = node;
        return;
      }
    }
    var kids = node.children || [];
    for (var k = 0; k < kids.length; k++) walk(kids[k], depth + 1);
  };
  if (scene) walk(scene, 0);
  if (nodeComp && typeof nodeComp.UpdateView === 'function') {
    safe('UpdateView', function () {
      nodeComp.UpdateView();
      out.acted.push('UpdateView() called');
    });
  } else {
    out.acted.push('面板不在场：打开战争大厅→编队后会自动生效（getter 已补丁）');
  }
  if (nodeComp) {
    out.panel = {
      found: true,
      tabNodeActive: safe('tabNode', function () {
        return nodeComp.tabNode ? !!nodeComp.tabNode.active : null;
      }),
      presetType: safe('presetType', function () {
        return nodeComp._presetType;
      }),
    };
  } else {
    out.panel = { found: false };
  }

  // ── 3) 保存结果检查助手（保存编队后运行）────────────────────
  window.__pccGatherCheck = function () {
    var pmx = pm;
    var d = safe('read gather data', function () {
      return pmx.getPreMarchDataByType(1);
    });
    var list = (d && d._MarchList) || [];
    var summary = list.map(function (it, i) {
      var armys = (it && it._Armys) || [];
      var heroes = (it && it._HeroIds) || [];
      return {
        idx: i,
        armys: armys.filter(function (a) {
          return a && Number(a.ArmyId) > 0;
        }).length,
        heroes: heroes.length,
        extra: ((it && it._extraArmy) || []).length,
      };
    });
    var r = {
      marchListLen: list.length,
      slots: summary,
      useGatherMarch: safe('useGatherMarch', function () {
        return pmx.useGatherMarch;
      }),
      formationList: (d && d._formationList) || null,
      formationV2List: (d && d._formationV2List) || null,
    };
    var j = JSON.stringify(r, null, 1);
    console.log('[__pccGatherCheck] ' + j);
    try {
      copy(j);
    } catch (e) {
      /* ignore */
    }
    return j;
  };

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log(
      '[probe4] 已复制。现在点「采集」页签 → 选一个槽位「设置」→ 上阵英雄部队 → 保存 → 运行 __pccGatherCheck()。',
    );
  } catch (e) {
    /* 手动复制 */
  }
})();
