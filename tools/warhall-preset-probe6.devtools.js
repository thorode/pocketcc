(() => {
  /*
   * 采集编队槽位解锁取证探针 v6（只读 + 一个可逆的内存钩子；不发包、不改游戏数据）。
   *
   * 背景（v5 已证）：UpdateItem 锁定判据 = `Level < openLevel(e) && type===DEFEAULT || e >= list.length`。
   *   采集(type=1)不看等级，只看 list.length；当前 _MarchList=[] → 全锁。等级文案是假象。
   *   解锁路径 = 在本地给 _gatherPresetMarchData 注入合法条目（让 list 非空），UI 即出「设置」按钮，
   *   后续保存走游戏自己的 SaveGatherPreMarch 协议（验证服务端是否放行）。
   *
   * 本轮取证：
   *   ① PM 原型上采集相关 getter 的**源码**（Object.getOwnPropertyDescriptor().get.toString()）——
   *      正式补丁按此写；v2 只拿到了值，这次要 accessor 本体；
   *   ② 数据模型类：UpdateData / PresetMarchList / getPreMarchByIndex 源码 + 原型字段描述符
   *      （决定注入时该传什么形状）；
   *   ③ 临时挂 updatePresetMarchData 钩子，记录服务器推送形态到 window.__pccUpdLog
   *      （之后随便进一次战斗/切场景/刷新前的操作，回来读它，确认服务器对低军级是否推过 userExtendPreMarch）；
   *   ④ 尝试直接 require 常见网络枚举模块名，取 SaveGatherPreMarch 数值（取不到不影响后续）。
   *
   * 用法：v4 补丁状态下打开「采集」页签，Console 粘贴运行，输出贴回。
   */
  var out = { getters: {}, model: {}, enums: {}, acted: [], err: [] };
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
  var proto = Object.getPrototypeOf(pm);

  // ── 1) 原型 getter 源码 ─────────────────────────────────────
  ['gatherPresetMarchOpen', 'gatherPresetMarchBattleOpen', 'gatherPresetOpenVipLv', 'gahterSwtichOpen', '_gatherPresetMarchCount', 'gatherPresetMarchData', '_gatherConfig'].forEach(
    function (k) {
      var d = Object.getOwnPropertyDescriptor(proto, k);
      if (!d) {
        out.getters[k] = 'no-descriptor';
        return;
      }
      out.getters[k] = {
        get: d.get ? String(d.get).slice(0, 1200) : null,
        set: d.set ? String(d.set).slice(0, 400) : null,
      };
    },
  );

  // ── 2) 数据模型 ─────────────────────────────────────────────
  var gd = pm._gatherPresetMarchData;
  var gdProto = gd ? Object.getPrototypeOf(gd) : null;
  out.model.ctorName = safe('ctorName', function () {
    try {
      return cc.js.getClassName(gd);
    } catch (e) {
      return gd.constructor.name;
    }
  });
  out.model.ownKeys = gd ? Object.keys(gd) : null;
  if (gdProto) {
    var names = Object.getOwnPropertyNames(gdProto).filter(function (m) {
      return m !== 'constructor';
    });
    out.model.protoNames = names;
    // 关键方法源码
    ['UpdateData', 'getPreMarchByIndex', 'PresetMarchList', 'MarchList'].forEach(function (m) {
      var d = Object.getOwnPropertyDescriptor(gdProto, m);
      var f = gdProto[m];
      out.model['src_' + m] = d
        ? {
            isAccessor: !!d.get,
            get: d.get ? String(d.get).slice(0, 1500) : undefined,
            set: d.set ? String(d.set).slice(0, 800) : undefined,
            fn: !d.get && typeof f === 'function' ? String(f).slice(0, 1500) : undefined,
          }
        : typeof f === 'function'
          ? { fn: String(f).slice(0, 1500) }
          : { t: typeof f };
    });
  }

  // ── 3) 临时钩子：记录 updatePresetMarchData 的推送形态 ─────────
  if (!pm.updatePresetMarchData.__pccHooked) {
    var orig = pm.updatePresetMarchData;
    var hook = function (e) {
      try {
        if (!window.__pccUpdLog) window.__pccUpdLog = [];
        if (window.__pccUpdLog.length < 10) {
          var keys = e ? Object.keys(e) : [];
          var rec = { t: Date.now(), keys: keys };
          if (e && e.userExtendPreMarch) rec.userExtendPreMarch = JSON.stringify(e.userExtendPreMarch).slice(0, 800);
          if (e && e.useExtendMarch !== undefined) rec.useExtendMarch = e.useExtendMarch;
          window.__pccUpdLog.push(rec);
        }
      } catch (err) {
        /* 记录失败不影响原逻辑 */
      }
      return orig.apply(this, arguments);
    };
    hook.__pccHooked = true;
    hook.__pccOrig = orig;
    pm.updatePresetMarchData = hook;
    out.acted.push('updatePresetMarchData hooked -> window.__pccUpdLog');
  } else {
    out.acted.push('updatePresetMarchData already hooked');
  }

  // ── 4) 尝试直接 require 常见枚举模块取协议号 ─────────────────
  var enumProbe = function (modName) {
    var m = safe('require ' + modName, function () {
      return req ? req(modName) : null;
    });
    if (!m) return null;
    var cands = [m, m.RequestId, m.default, m.default && m.default.RequestId];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (c && c.SaveGatherPreMarch !== undefined) {
        return {
          module: modName,
          SaveGatherPreMarch: c.SaveGatherPreMarch,
          SavePreMarch: c.SavePreMarch,
          PREMARCH_COMMON_SAVE: c.PREMARCH_COMMON_SAVE,
          PREMARCH_COMMON_GET: c.PREMARCH_COMMON_GET,
        };
      }
    }
    return null;
  };
  var found = null;
  ['RequestId', 'NetMsg', 'NetConsts', 'Protocol', 'MsgId', 'NetDefine', 'NetDefines'].forEach(function (n) {
    if (found) return;
    var r = enumProbe(n);
    if (r) found = r;
  });
  out.enums.requestId = found;
  // 附：NET 实例上是否有请求号缓存表痕迹（只读属性名）
  out.enums.netModuleNames = safe('NET module keys', function () {
    var NM = req && req('NetMgr');
    return NM ? Object.keys(NM).slice(0, 20) : null;
  });

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json);
    console.log('[probe6] 已复制。钩子已挂：之后正常玩几分钟/切场景，再运行 __pccUpdLog 看服务器是否推过采集预设数据。');
  } catch (e) {
    /* 手动复制 */
  }
})();
