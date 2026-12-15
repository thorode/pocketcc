(() => {
  /*
   * 战争大厅「采集编队」门控取证探针 v2（只读：只 require/get/dump/toString，不调用任何写方法或发包）。
   *
   * 用法：与 v1 相同（DevTools Console 粘贴回车，或 Sources→Snippets 运行）。
   * 前置：先打开「战争大厅」→「编队」页签保持面板开着，再运行。
   *
   * 取证目标（v1 已确认 PresetMarchController 上有采集编队门控方法）：
   *   ① 门控方法的运行值：gatherPresetOpenVipLv / gatherPresetMarchOpen / gatherPresetMarchBattleOpen /
   *      gahterSwtichOpen / getPresetMarchCount / _gatherPresetMarchCount；
   *   ② 门控方法的源码文本（toString）：看清它们到底比较什么（配置表字段 / VipLevel / 硬编码）；
   *   ③ _gatherConfig 与 _gatherPresetMarchData 的实际内容（配置长什么样、采集数据为何为空）；
   *   ④ requestSavePresetMarchData 的源码：保存编队走哪条协议、是否带 type 参数（决定解锁后能否保存）；
   *   ⑤ 面板组件：tabGather 节点及其祖先链上的 Cocos 组件真实类名、方法和字段（找页签显隐的控制点）。
   *
   * 判读口径：src.<方法> 里出现 VipLevel / open_vip_lv / 数字常量即门控真相；
   *   panel[].comps[].methods 里含 tab/gather 字样的方法是页签控制在面板侧的落点。
   */
  var out = { gates: {}, src: {}, cfg: {}, lists: {}, panel: [], err: [] };
  var req = typeof window.__require === 'function' ? window.__require : null;
  var cc = window.cc;
  var R = function (n) {
    try {
      return req ? req(n) : null;
    } catch (e) {
      out.err.push('require ' + n + ' -> ' + e);
      return null;
    }
  };
  var safe = function (tag, fn) {
    try {
      return fn();
    } catch (e) {
      out.err.push(tag + ' -> ' + e);
      return undefined;
    }
  };
  var dump = function (v, cap) {
    cap = cap || 2500;
    if (v === undefined) return { t: 'undefined' };
    if (v === null) return null;
    var t = typeof v;
    if (t === 'function') return { t: 'function', src: String(v).slice(0, cap) };
    if (t === 'number' || t === 'boolean' || t === 'string') return v;
    try {
      return { t: t, keys: Object.keys(v).slice(0, 40), json: JSON.stringify(v).slice(0, cap) };
    } catch (e) {
      return { t: t, jsonErr: String(e) };
    }
  };

  // ── 0) PresetMarchController 实例 ─────────────────────────────
  var PM = R('PresetMarchController');
  var pmInst =
    PM &&
    ((PM.default && PM.default.instance) ||
      PM.instance ||
      (PM.PresetMarchController && PM.PresetMarchController.instance));
  out.hasInstance = !!pmInst;

  if (pmInst) {
    // ── 1) 门控方法运行值 ───────────────────────────────────────
    ['gatherPresetOpenVipLv', 'gatherPresetMarchOpen', 'gatherPresetMarchBattleOpen', 'gahterSwtichOpen'].forEach(
      function (m) {
        out.gates[m] = safe(m, function () {
          return dump(typeof pmInst[m] === 'function' ? pmInst[m]() : pmInst[m], 300);
        });
      },
    );
    out.gates.getPresetMarchCount_0 = safe('getPresetMarchCount(0)', function () {
      return dump(pmInst.getPresetMarchCount(0), 300);
    });
    out.gates.getPresetMarchCount_1 = safe('getPresetMarchCount(1)', function () {
      return dump(pmInst.getPresetMarchCount(1), 300);
    });
    out.gates._gatherPresetMarchCount = safe('_gatherPresetMarchCount()', function () {
      return dump(pmInst._gatherPresetMarchCount(), 300);
    });
    out.gates.useGatherMarch = safe('useGatherMarch', function () {
      return dump(pmInst.useGatherMarch, 300);
    });

    // ── 2) 门控方法源码（看清比较对象）─────────────────────────
    [
      'gatherPresetOpenVipLv',
      'gatherPresetMarchOpen',
      'gatherPresetMarchBattleOpen',
      'gahterSwtichOpen',
      '_gatherPresetMarchCount',
      'getPresetMarchCount',
      'getPreMarchByIndex',
      'getPreMarchDataByType',
      'getPresetMarchListByType',
      'gatherPresetMarchData',
      'updatePresetMarchData',
      'requestSavePresetMarchData',
      'requesetUseGatherMarch',
      'getCommonDataMap',
      'requestCommonData',
    ].forEach(function (m) {
      out.src[m] = safe('src.' + m, function () {
        var f = pmInst[m];
        return typeof f === 'function' ? String(f).slice(0, 2500) : { t: typeof f };
      });
    });

    // ── 3) 配置与数据内容 ───────────────────────────────────────
    out.cfg._gatherConfig = safe('cfg._gatherConfig', function () {
      return dump(pmInst._gatherConfig, 2500);
    });
    out.cfg._gatherPresetMarchData = safe('cfg._gatherPresetMarchData', function () {
      return dump(pmInst._gatherPresetMarchData, 2500);
    });
    out.cfg._commonDataMapKeys = safe('cfg._commonDataMap', function () {
      return pmInst._commonDataMap ? Object.keys(pmInst._commonDataMap).slice(0, 40) : pmInst._commonDataMap;
    });

    // ── 4) 列表读取对照（0 战斗 / 1 采集）───────────────────────
    var summarize = function (v) {
      var d = dump(v, 1200);
      if (d && d !== null && typeof d === 'object' && !Array.isArray(d) && d.t === 'object') {
        if (Array.isArray(v)) d.len = v.length;
      }
      return d;
    };
    out.lists.listByType0 = safe('listByType0', function () {
      return summarize(pmInst.getPresetMarchListByType(0));
    });
    out.lists.listByType1 = safe('listByType1', function () {
      return summarize(pmInst.getPresetMarchListByType(1));
    });
    out.lists.dataByType0 = safe('dataByType0', function () {
      return summarize(pmInst.getPreMarchDataByType(0));
    });
    out.lists.dataByType1 = safe('dataByType1', function () {
      return summarize(pmInst.getPreMarchDataByType(1));
    });
  }

  // ── 5) 面板组件取证：tabGather 节点 + 祖先链 ───────────────────
  var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
  out.scene = scene ? scene.name : null;
  var RE = /^(tabGather|tabBattle|tabNode|tabBar|presetMarchContent|PresetMarchItem|nPresetListItem)$/;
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
  var compInfo = function (comp) {
    var pr = Object.getPrototypeOf(comp);
    var ms = pr
      ? Object.getOwnPropertyNames(pr).filter(function (m) {
          return m !== 'constructor';
        })
      : [];
    return {
      cls: clsName(comp),
      methods: ms
        .filter(function (m) {
          return /tab|gather|open|unlock|vip|level|refresh|update|show|hide|init|select|click|preset|battle/i.test(m);
        })
        .slice(0, 80),
      fields: Object.keys(comp)
        .filter(function (k) {
          return /tab|gather|preset|open|vip|level/i.test(k);
        })
        .slice(0, 50)
        .map(function (k) {
          var v;
          try {
            v = comp[k];
          } catch (e) {
            return k + '=ERR';
          }
          var t = typeof v;
          if (v == null || t === 'number' || t === 'string' || t === 'boolean')
            return k + '=' + String(v).slice(0, 80);
          if (t === 'function') return k + '=fn';
          return k + ':<' + t + '>';
        }),
    };
  };
  var pathOf = function (node) {
    var parts = [];
    var p = node;
    for (var i = 0; i < 9 && p; i++) {
      parts.unshift(String(p.name || '?'));
      p = p.parent;
    }
    return parts.join('/');
  };
  var seen = 0;
  var walk = function (node, depth) {
    if (!node || depth > 14 || seen >= 120) return;
    var name = String(node.name || '');
    if (RE.test(name)) {
      seen++;
      var cs = node.components || node._components || [];
      var entry = {
        path: pathOf(node),
        name: name,
        active: !!node.active,
        comps: [],
      };
      for (var i = 0; i < cs.length; i++) entry.comps.push(compInfo(cs[i]));
      if (name === 'tabGather') {
        entry.ancestors = [];
        var p = node.parent;
        for (var a = 0; a < 6 && p; a++) {
          var pcs = p.components || p._components || [];
          entry.ancestors.push({
            n: String(p.name || ''),
            act: !!p.active,
            comps: pcs.map ? pcs.map(clsName) : [],
          });
          p = p.parent;
        }
      }
      out.panel.push(entry);
    }
    var kids = node.children || [];
    for (var k = 0; k < kids.length; k++) walk(kids[k], depth + 1);
  };
  if (scene) walk(scene, 0);

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log('[probe2] 输出已复制到剪贴板，直接贴回会话即可');
  } catch (e) {
    /* 手动复制 */
  }
})();
