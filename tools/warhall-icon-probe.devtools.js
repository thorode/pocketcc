(() => {
  /*
   * 采集编队「类型图标」保存协议取证探针 v8（⚠️ 会挂临时内存钩子：仅当前页面会话有效，F5 即恢复）。
   * 目的：点击编队类型图标（编队行上那排小图标）时游戏调 requestSavePreMarchIcon，
   *       低军级服务器回 param error。本探针不发任何协议，只记录该调用的参数形态并 dump 源码，
   *       确认签名后据此写正式旁路（不发服务器、本地生效）。
   *
   * 用法：
   *   1) 打开战争大厅 → 编队 → 采集页签；
   *   2) 粘贴运行本脚本（应输出 hooked 标记）；
   *   3) 在游戏里点一下某个编队的「类型图标」（之前会弹 param error 的那个操作）；
   *   4) 回 Console 运行 __pccIconLog 查看记录（会自动复制），贴回输出。
   *      若点击后游戏 UI 没有立即变化属预期（本探针阻断了发包），重开面板即可。
   */
  var out = { src: {}, tagCmp: {}, hook: {} };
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
    console.log('PresetMarchController 不可用，游戏未就绪？');
    return;
  }

  // ── 1) dump 保存图标方法源码 ─────────────────────────────────
  out.src.requestSavePreMarchIcon = safe('src', function () {
    var f = pm.requestSavePreMarchIcon;
    return typeof f === 'function' ? String(f).slice(0, 3000) : { t: typeof f };
  });

  // ── 2) 场景树找 PresetMarchItem 的 tagCmp 组件（图标行组件）──────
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
  if (tagCmp) {
    out.tagCmp.cls = clsName(tagCmp);
    out.tagCmp.methods = safe('tag methods', function () {
      return Object.getOwnPropertyNames(Object.getPrototypeOf(tagCmp))
        .filter(function (m) {
          return m !== 'constructor';
        })
        .filter(function (m) {
          return /icon|click|select|update|save|tag/i.test(m);
        });
    });
    ['onIconClick', 'onSelect', 'onClickItem', 'updateNode', 'saveIcon'].forEach(function (m) {
      var f = tagCmp[m];
      if (typeof f === 'function') {
        out.tagCmp['src_' + m] = String(f).slice(0, 2500);
      }
    });
  } else {
    out.tagCmp.missing = 'tagCmp 未找到（面板未打开？）';
  }

  // ── 3) 挂钩子：记录参数形态、阻断发包、调最后一个函数参数当回调 ──
  window.__pccIconLog = window.__pccIconLog || [];
  var cur = pm.requestSavePreMarchIcon;
  if (cur && !cur.__pccIconProbe) {
    var orig = cur;
    var wrapper = function () {
      var args = Array.prototype.slice.call(arguments);
      var rec = {
        ts: Date.now(),
        argc: args.length,
        args: args.map(function (a) {
          var t = typeof a;
          if (t === 'function') return 'fn';
          if (a === null) return null;
          if (t === 'object') return safe('json', function () {
            return JSON.stringify(a).slice(0, 400);
          });
          return String(a).slice(0, 200);
        }),
      };
      window.__pccIconLog.push(rec);
      console.log('[probe8] requestSavePreMarchIcon intercepted:', JSON.stringify(rec));
      // 调最后一个函数参数（成功回调），让游戏 UI 尽量走完流程
      for (var i = args.length - 1; i >= 0; i--) {
        if (typeof args[i] === 'function') {
          try {
            args[i]();
          } catch (e) {
            /* ignore */
          }
          break;
        }
      }
    };
    wrapper.__pccIconProbe = true;
    wrapper.__pccOrig = orig;
    pm.requestSavePreMarchIcon = wrapper;
    out.hook = { hooked: true, note: '已阻断发包；F5 刷新页面即完全恢复' };
  } else {
    out.hook = { hooked: 'already' };
  }

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log('[probe8] 现在去游戏里点一下编队类型图标（不会报 param error），然后运行 __pccIconLog 并贴回。');
  } catch (e) {
    /* ignore */
  }
})();
