(() => {
  /*
   * 采集编队「类型图标」保存协议取证探针 v9（只读：toString/dump，不发包、不改游戏状态）。
   * 背景：v8 挂钩后 src 打印的是包装函数自身；原方法在 __pccOrig 上。本轮补抓：
   *   ① requestSavePreMarchIcon 原方法源码（从 __pccOrig 取；若未挂钩则直接取）；
   *   ② PresetMarchItemTagSelNode 的 onTagClick/onIconUpdate/updateNode 源码（点击链路与参数）。
   * 用法：v8 已运行的页面直接粘贴本脚本；输出自动复制。
   */
  var out = { src: {}, tag: {}, log: [] };
  var req = typeof window.__require === 'function' ? window.__require : null;
  var cc = window.cc;
  var safe = function (tag, fn) {
    try {
      return fn();
    } catch (e) {
      return 'ERR:' + e;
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
    console.log('PM 不可用');
    return;
  }

  var f = pm.requestSavePreMarchIcon;
  var orig = (f && f.__pccOrig) || f;
  out.src.isWrapped = !!(f && f.__pccIconProbe);
  out.src.original = typeof orig === 'function' ? String(orig).slice(0, 3500) : { t: typeof orig };

  // v8 钩子记录（若已点击过图标）
  out.log = window.__pccIconLog || [];

  // tagCmp 源码
  var clsName = function (comp) {
    try {
      return (cc.js && cc.js.getClassName && cc.js.getClassName(comp)) || comp.__classname__ || '?';
    } catch (e) {
      return '?';
    }
  };
  var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
  var tagCmp = null;
  if (scene) {
    var stack = [scene];
    while (stack.length && !tagCmp) {
      var n = stack.pop();
      if (!n) continue;
      var cs = n.components || n._components || [];
      for (var i = 0; i < cs.length; i++) {
        if (clsName(cs[i]) === 'PresetMarchItem') {
          tagCmp = cs[i].tagCmp;
          if (tagCmp) break;
        }
      }
      var kids = n.children || [];
      for (var k = 0; k < kids.length; k++) stack.push(kids[k]);
    }
  }
  var proto = tagCmp
    ? Object.getPrototypeOf(tagCmp)
    : safe('getClassByName', function () {
        var C = cc.js && cc.js.getClassByName ? cc.js.getClassByName('PresetMarchItemTagSelNode') : null;
        return C && C.prototype;
      });
  if (proto) {
    ['onTagClick', 'onIconUpdate', 'updateTags', 'onOpenClick'].forEach(function (m) {
      var fn = proto[m];
      out.tag[m] = typeof fn === 'function' ? String(fn).slice(0, 3000) : { t: typeof fn };
    });
  } else {
    out.tag.missing = '类不可得';
  }

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log('[probe9] 已复制，贴回会话即可。');
  } catch (e) {
    /* ignore */
  }
})();
