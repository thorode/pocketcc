(() => {
  /*
   * 战争大厅「采集编队」槽位级门控取证探针 v5（只读：toString/dump/读配置，不调用写方法）。
   *
   * 背景：v4 解锁页签后，「采集」页签的 8 个槽位显示「指挥官等级XX级解锁」且无「设置」按钮
   *   ——槽位级门控在 PresetMarchItem 组件（UpdateItem/UpdateBtnState）里。
   *
   * 用法：先运行 v4（打完原型补丁，页签可见），打开「采集」页签，再粘贴运行本脚本。
   * 取证：
   *   ① PresetMarchItem.UpdateItem/UpdateBtnState/onSettingClick 源码：锁定判据在哪（等级来源/配置 id）；
   *   ② 各槽位的锁定状态实值（遍历 8 个 item 实例，读等级门槛与当前等级）；
   *   ③ 等级门槛配置来源：DataConfig 相关 id 的实值（从源码里提取数字再读）。
   *
   * 判读：src.UpdateBtnState 里出现 getDataConfigData(<id>) 即门槛配置；occurrences 数组给出
   *   每个槽位 {idx, locked, needLv} 实况。
   */
  var out = { src: {}, config: {}, items: [], err: [] };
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
  var walkFind = function (node, depth, cls, hits) {
    if (!node || depth > 18) return;
    var cs = node.components || node._components || [];
    for (var i = 0; i < cs.length; i++) {
      if (clsName(cs[i]) === cls) hits.push({ comp: cs[i], node: node });
    }
    var kids = node.children || [];
    for (var k = 0; k < kids.length; k++) walkFind(kids[k], depth + 1, cls, hits);
  };
  var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();

  // ── 1) PresetMarchItem：源码取证（类原型，不必等实例）───────────
  var ItemCls = safe('getClassByName', function () {
    return cc && cc.js && cc.js.getClassByName ? cc.js.getClassByName('PresetMarchItem') : null;
  });
  var itemHits = [];
  if (scene) walkFind(scene, 0, 'PresetMarchItem', itemHits);
  var proto = itemHits.length
    ? Object.getPrototypeOf(itemHits[0].comp)
    : ItemCls && ItemCls.prototype;
  out.itemClassFrom = itemHits.length ? 'scene' : ItemCls ? 'getClassByName' : 'none';
  if (proto) {
    ['UpdateItem', 'UpdateBtnState', 'InitHeroAndArmys', 'onSettingClick', 'onSaveClick', 'onReplaceClick'].forEach(
      function (m) {
        out.src[m] = safe('src.' + m, function () {
          var f = proto[m];
          return typeof f === 'function' ? String(f).slice(0, 4000) : { t: typeof f };
        });
      },
    );
    // 字段名清单（找 lock/level 相关字段）
    out.itemFields = Object.keys(itemHits.length ? itemHits[0].comp : {}).filter(function (k) {
      return /lock|level|open|vip|need|tip|set|btn/i.test(k);
    });
  } else {
    out.err.push('PresetMarchItem 类不可得');
  }

  // ── 2) 各槽位实况（需页签已切到「采集」并可见）────────────────
  itemHits.forEach(function (h, i) {
    var c = h.comp;
    var e = { i: i, node: String(h.node.name || ''), active: !!h.node.active };
    ['_presetType', '_index', '_lockNode', '_needLv', '_isLock', '_setBtn'].forEach(function (k) {
      e[k] = safe('item.' + k, function () {
        var v = c[k];
        var t = typeof v;
        if (v == null || t === 'number' || t === 'string' || t === 'boolean') return v;
        if (t === 'function') return 'fn';
        return '<' + t + '>';
      });
    });
    // 子节点名清单（找 lock tip / setting btn 节点）
    e.children = (h.node.children || []).map(function (n) {
      return String(n.name || '') + (n.active ? '' : '(off)');
    });
    out.items.push(e);
  });

  // ── 3) 从源码提取 DataConfig id 并读取实值 ──────────────────────
  var TU = safe('require TableUtils', function () {
    return req ? req('TableUtils') : null;
  });
  var tu = null;
  safe('resolve TableUtils', function () {
    var cands = [TU, TU && TU.default, TU && TU.TableUtils, TU && TU.default && TU.default.TableUtils];
    for (var i = 0; i < cands.length; i++) {
      if (cands[i] && typeof cands[i].getDataConfigData === 'function') {
        tu = cands[i];
        return;
      }
    }
  });
  out.hasTableUtils = !!tu;

  // 从 UpdateItem/UpdateBtnState 源码里抓数字 id
  var ids = [];
  Object.keys(out.src).forEach(function (k) {
    var s = out.src[k];
    if (typeof s !== 'string') return;
    var re = /getDataConfigData\(\s*(\d+)/g;
    var m;
    while ((m = re.exec(s))) {
      if (ids.indexOf(+m[1]) < 0) ids.push(+m[1]);
    }
  });
  out.configIds = ids;
  if (tu) {
    ids.forEach(function (id) {
      out.config[id] = safe('getDataConfigData(' + id + ')', function () {
        return String(tu.getDataConfigData(id) || '').slice(0, 300);
      });
    });
  }

  // ── 4) 当前指挥官等级（UserData 侧两种口径）────────────────────
  var DC = safe('require DataCenter', function () {
    return req ? req('DataCenter') : null;
  });
  var U = DC && DC.DATA && DC.DATA.UserData;
  out.commander = {
    level: U && U._level,
    levelPub: U && U.level,
    vipLevel: U && U._vipLevel,
  };

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log('[probe5] 已复制，贴回会话即可。');
  } catch (e) {
    /* 手动复制 */
  }
})();
