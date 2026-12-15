(() => {
  /*
   * 采集编队槽位解锁实验 v7（⚠️ 本地内存注入：仅改客户端 _gatherPresetMarchData._MarchList，
   * 不发包、不落盘；F5 刷新完全恢复。保存动作由你手动在游戏 UI 点「设置→保存」触发，走游戏原生协议）。
   *
   * 原理（v5 UpdateItem 源码实证）：
   *   锁定判据 = `Level < openLevel(e) && type===DEFEAULT || e >= list.length`
   *   → 采集槽位显示锁定的真实原因 = 列表为空（e >= 0 恒真），与等级无关。
   *   注入 8 个空槽位对象（Armys/Heros 皆空、icon=0）→ UI 走非锁定分支 → 渲染「设置」按钮。
   *
   * 实验步骤：
   *   1) 保证 v4 已运行（战斗|采集 两页签可见）；本脚本可重复运行（幂等）。
   *   2) 运行本脚本 → 打开「采集」页签 → 8 个槽位应显示「点击"设置"按钮进行编队」+ 设置按钮。
   *   3) 选第 1 个槽位点「设置」→ 在出征面板上阵英雄/部队 → 保存。
   *   4) 观察游戏提示：出现 march_queue_presets_012 文案（保存成功）还是报错？
   *      —— 报错请记下原文。
   *   5) 回 Console 运行 __pccGatherCheck()（v4 已注册，若刷新过需重跑 v4）与 __pccUpdLog（若 v6 钩子在）。
   *      若保存成功且 __pccUpdLog 收到 userExtendPreMarch 推送 → 服务端放行，方案确认。
   *   6) 最后 F5 刷新（不打补丁），重新打开战争大厅→编队：若采集页签直接可见/采集槽位有数据 → 服务端已持久化。
   */
  var out = { act: {}, list: {}, items: [], err: [] };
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

  var PM = safe('require PM', function () {
    return req ? req('PresetMarchController') : null;
  });
  var pm =
    PM &&
    ((PM.default && PM.default.instance) ||
      PM.instance ||
      (PM.PresetMarchController && PM.PresetMarchController.instance));
  if (!pm) {
    console.log('PM 实例不可用');
    return;
  }
  var gd = pm._gatherPresetMarchData;
  if (!gd) {
    console.log('_gatherPresetMarchData 不存在');
    return;
  }

  // ── 1) 构造空槽位对象（plain object：同时给 getter 名 Armys/HeroIds 与下划线名）──
  var emptySlot = function () {
    var s = {
      icon: 0,
      _Armys: [],
      _extraArmy: [],
      _HeroIds: [],
    };
    Object.defineProperty(s, 'Armys', {
      enumerable: false,
      get: function () {
        return s._Armys;
      },
    });
    Object.defineProperty(s, 'HeroIds', {
      enumerable: false,
      get: function () {
        return s._HeroIds;
      },
    });
    Object.defineProperty(s, 'extraArmy', {
      enumerable: false,
      get: function () {
        return s._extraArmy;
      },
    });
    return s;
  };

  // ── 2) 注入 8 个空槽位（补齐到 8，不动已有数据）───────────────
  var ml = safe('read _MarchList', function () {
    return gd._MarchList;
  });
  if (!Array.isArray(ml)) {
    out.err.push('_MarchList 不是数组（形态变了）: ' + typeof ml);
  } else {
    while (ml.length < 8) ml.push(emptySlot());
    out.list._MarchListLen = ml.length;
  }
  // formation 列表同样补齐到 8（防止保存路径按索引取 formation 越界）
  ['_formationList', '_formationV2List'].forEach(function (k) {
    var arr = safe('read ' + k, function () {
      return gd[k];
    });
    if (Array.isArray(arr)) {
      while (arr.length < 8) arr.push(0);
      out.list[k + 'Len'] = arr.length;
    }
  });

  // ── 3) 验证 getPresetMarchListByType(1) 现在非空 ──────────────
  out.list.listByType1Len = safe('listByType1', function () {
    return (pm.getPresetMarchListByType(1) || []).length;
  });
  if (!out.list.listByType1Len) {
    // 列表 getter 不读 _MarchList → shadow 实例 getter 兜底（极少见）
    var desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(gd), 'PresetMarchList');
    out.list.presetMarchListDesc = desc ? { get: !!desc.get, set: !!desc.set } : null;
    out.err.push('注入后列表仍为空：PresetMarchList getter 源不是 _MarchList，需看 v6 的源码输出');
  }

  // ── 4) 刷新面板 + 逐槽位状态回报 ─────────────────────────────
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
  var walk = function (node, depth) {
    if (!node || depth > 16 || nodeComp) return;
    var cs = node.components || node._components || [];
    for (var i = 0; i < cs.length; i++) {
      if (clsName(cs[i]) === 'PresetMarchNode') {
        nodeComp = cs[i];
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
      out.act.refresh = 'UpdateView() called';
    });
    // 切到采集页签（_presetType=1 再刷新），保证渲染的是采集列表
    safe('switch to gather', function () {
      if (nodeComp._presetType !== 1 && typeof nodeComp.onClickTab === 'function') {
        nodeComp.onClickTab(null, 1);
        out.act.tabSwitched = 'onClickTab(1)';
      }
    });
  } else {
    out.act.refresh = '面板不在场：打开战争大厅→编队 后再看（数据已注入，打开即生效）';
  }

  // 逐槽位回报（渲染后）
  var itemComps = [];
  if (scene) {
    var walk2 = function (node, depth) {
      if (!node || depth > 18) return;
      var cs = node.components || node._components || [];
      for (var i = 0; i < cs.length; i++) {
        if (clsName(cs[i]) === 'PresetMarchItem') itemComps.push(cs[i]);
      }
      var kids = node.children || [];
      for (var k = 0; k < kids.length; k++) walk2(kids[k], depth + 1);
    };
    walk2(scene, 0);
  }
  itemComps.forEach(function (c, i) {
    out.items.push({
      i: i,
      type: c._presetType,
      idx: c._Index,
      settingBtn: safe('BtnSetting', function () {
        return c.BtnSetting ? !!c.BtnSetting.active : null;
      }),
      openBg: safe('BgOpen', function () {
        return c.BgOpen ? !!c.BgOpen.active : null;
      }),
      tips: safe('LabTips', function () {
        return c.LabTips && c.LabTips.node && c.LabTips.node.active ? String(c.LabTips.string || '') : '';
      }),
    });
  });

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log(
      '[exp7] 已复制。现在：打开采集页签 → 检查是否出现「设置」按钮 → 选一个槽位设置并保存 → 观察提示文字，然后运行 __pccGatherCheck() 并贴回。',
    );
  } catch (e) {
    /* 手动复制 */
  }
})();
