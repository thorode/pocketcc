(() => {
  /*
   * 战争大厅「采集编队」门控取证探针 v1（只读：只 require/get/dump，不发任何协议、不调用写方法）。
   *
   * 用法（任选其一）：
   *   A. DevTools Console：复制本文件全部内容 → 游戏页 F12 → Console → 粘贴 → 回车。
   *      若被拦「Don't paste code」，先在 Console 手打 allow pasting 回车，再粘贴。
   *   B. DevTools Snippets（大脚本更稳）：F12 → Sources → 左侧 Snippets → New snippet →
   *      粘贴 → Ctrl+Enter 运行。
   *
   * 前置：游戏里打开「战争大厅」→「编队」页签，保持面板开着再运行。
   * 取证目标：
   *   ① 战争大厅面板类名 + 采集子页签节点/组件（为 hook 面板 onShow 强制显示采集页签定位挂点）；
   *   ② 门控判断点所在的方法名/字段（采集页签为何在军10 以下不可见）；
   *   ③ PresetMarchController 对 type=1（采集）预设的当前读取结果与槽位（与 type=0 对照）；
   *   ④ UserData 军级现状（VipLevel=军级口径）与行军名额；
   *   ⑤ 保存编队可能走的方法名（供下一步 dashcam 录一次「设置→保存」对拍协议号）。
   *
   * 判读口径：sceneHits 命中 collect/gather/采集 的节点即采集页签本体；openPanels 里 cls 为战争大厅
   * 面板的条目，其 gateLike 方法名列表就是门控候选；preset.reads[1].filled 非空 = 客户端拿得到采集预设数据。
   */
  var out = {
    env: {},
    wire: {},
    sceneHits: [],
    sceneTop: [],
    ui: {},
    preset: {},
    userData: {},
    tables: [],
    err: [],
  };
  var req = typeof window.__require === 'function' ? window.__require : null;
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
  var kk = function (o, re, max) {
    if (!o) return [];
    var ks = Object.keys(o);
    if (re)
      ks = ks.filter(function (k) {
        return re.test(k);
      });
    return ks.slice(0, max || 80);
  };

  // ── 0) 环境 ────────────────────────────────────────────────
  out.env.require = !!req;
  out.env.requireProps = req ? Object.getOwnPropertyNames(req).slice(0, 20) : [];
  out.env.cc = typeof window.cc;
  var cc = window.cc;
  var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
  out.env.scene = scene ? scene.name : null;

  // ── 1) 命名模块表嗅探（'PresetMarchController' 这种字符串可 require，说明存在 name→module 表）──
  var KRE = /hall|war|defen|formation|preset|premarch|march|gather|collect|vip|tab/i;
  ['cache', 'c', 'm', 'modules'].forEach(function (k) {
    var tbl = req && req[k];
    if (tbl && typeof tbl === 'object') {
      var hits = kk(tbl, KRE, 120);
      out.wire[k] = hits;
      if (!hits.length) out.wire[k + '_total'] = Object.keys(tbl).length;
    }
  });

  // ── 2) 场景节点树：先按关键词打点，未命中则 dump 前 3 层帮助定位 ──────────────
  var SRE = /hall|war|defen|formation|preset|march|gather|collect|tab|战斗|采集|编队|城防/i;
  var comps = function (node) {
    var cs = node.components || node._components || [];
    var names = [];
    for (var i = 0; i < cs.length && names.length < 6; i++) {
      var c = cs[i];
      var n = c && c.constructor && c.constructor.name;
      if (n && n.indexOf('cc_') !== 0) names.push(n);
    }
    return names;
  };
  var walkHit = function (node, depth) {
    if (!node || depth > 12 || out.sceneHits.length >= 400) return;
    var name = String(node.name || '');
    if (SRE.test(name)) {
      out.sceneHits.push({
        d: depth,
        n: name,
        a: !!node.active,
        ah: typeof node.activeInHierarchy === 'boolean' ? node.activeInHierarchy : undefined,
        c: comps(node),
      });
    }
    var kids = node.children || [];
    for (var i = 0; i < kids.length; i++) walkHit(kids[i], depth + 1);
  };
  if (scene) walkHit(scene, 0);
  if (!out.sceneHits.length && scene) {
    var pick = function (node, depth) {
      if (!node || depth > 3 || out.sceneTop.length > 200) return;
      out.sceneTop.push({ d: depth, n: node.name, a: !!node.active, c: comps(node) });
      var kids = node.children || [];
      for (var i = 0; i < kids.length; i++) pick(kids[i], depth + 1);
    };
    var roots = scene.children || [];
    for (var r = 0; r < roots.length; r++) pick(roots[r], 0);
  }

  // ── 3) UIManager / UIDataInfo：打开中的面板实例 → 类名 + 原型方法 + 门控候选 ─────────────
  var UDI = R('UIDataInfo');
  out.ui.uidataNames = kk(UDI, /hall|war|defen|formation|preset|march|gather|collect|vip|tab/i, 80);
  var UM = R('UIManager');
  var UMC = UM && (UM.default || UM.UIManager || UM);
  var umInst = safe('UIManager.Instance', function () {
    return UMC && typeof UMC.Instance === 'function' ? UMC.Instance() : UMC && UMC.instance;
  });
  out.ui.hasManager = !!umInst;
  out.ui.managerKeys = kk(umInst, null, 40);
  var pool = umInst && (umInst.DataPool || umInst.dataPool || umInst._dataPool);
  out.ui.openPoolNames = kk(pool, null, 120);
  out.ui.openPanels = [];
  if (pool) {
    Object.keys(pool)
      .slice(0, 80)
      .forEach(function (key) {
        var inst = pool[key];
        var ctor = inst && inst.constructor && inst.constructor.name;
        if (!ctor) return;
        var proto = Object.getPrototypeOf(inst);
        var methods = proto
          ? Object.getOwnPropertyNames(proto).filter(function (m) {
              return m !== 'constructor';
            })
          : [];
        out.ui.openPanels.push({
          key: key,
          cls: ctor,
          gateLike: methods.filter(function (m) {
            return /open|unlock|vip|level|limit|tab|gather|collect|save|set|update/i.test(m);
          }),
          methods: methods.slice(0, 60),
        });
      });
  }

  // ── 4) PresetMarchController：实例成员 + type=0/1 预设读取对照（只调只读 getter）────────
  var PM = R('PresetMarchController');
  out.preset.hasModule = !!PM;
  var pmInst =
    PM && ((PM.default && PM.default.instance) || PM.instance || (PM.PresetMarchController && PM.PresetMarchController.instance));
  out.preset.hasInstance = !!pmInst;
  if (pmInst) {
    var pproto = Object.getPrototypeOf(pmInst);
    var pms = pproto
      ? Object.getOwnPropertyNames(pproto).filter(function (m) {
          return m !== 'constructor';
        })
      : [];
    out.preset.methods = pms;
    out.preset.gateLike = pms.filter(function (m) {
      return /open|unlock|vip|level|limit|type|gather|collect|count|num|save|set/i.test(m);
    });
    out.preset.members = kk(pmInst, null, 60);
    out.preset.reads = [0, 1].map(function (t) {
      var read = { type: t, filled: [], sample: null };
      for (var i = 0; i < 16; i++) {
        (function (idx) {
          var p = safe('getPreMarchByIndex(' + idx + ',' + t + ')', function () {
            return pmInst.getPreMarchByIndex(idx, t);
          });
          if (!p) return;
          var armys = p.Armys || p._Armys;
          var heroes = p.HeroIds || p._HeroIds;
          var n = Array.isArray(armys)
            ? armys.filter(function (a) {
                return a && Number(a.ArmyId || a.armyId) > 0;
              }).length
            : 0;
          var hn = Array.isArray(heroes) ? heroes.length : 0;
          if (n || hn) read.filled.push(idx);
          if (!read.sample && (n || hn)) {
            read.sample = { idx: idx, armys: n, heroes: hn, keys: Object.keys(p).slice(0, 20) };
          }
        })(i);
      }
      return read;
    });
  }

  // ── 5) UserData：军级（VipLevel 即军级口径）与行军名额 ─────────────────────────
  var DC = R('DataCenter');
  var U = DC && DC.DATA && DC.DATA.UserData;
  out.userData.hasUserData = !!U;
  if (U) {
    out.userData.vipLevel = U.VipLevel;
    out.userData.marchNum = U.myMarchNum;
    out.userData.marchNumMAX = U.myMarchNumMAX;
    out.userData.related = kk(U, /preset|premarch|march|vip|defen|gather/i, 60);
  }

  // ── 6) 表名候选（vip 特权表可能带「采集预设开放军级」一行）──────────────────────
  var TN = R('TableName');
  if (TN) {
    out.tables = Object.keys(TN)
      .filter(function (k) {
        return /vip|preset|premarch|march|formation|defen|gather/i.test(k);
      })
      .slice(0, 60)
      .map(function (k) {
        return { key: k, name: TN[k] };
      });
  }

  var json = JSON.stringify(out, null, 1);
  console.log(json);
  try {
    copy(json); // DevTools 内置命令：结果直接进剪贴板
    console.log('[probe] 输出已复制到剪贴板，直接贴回会话即可');
  } catch (e) {
    // 非 DevTools 环境没有 copy()，手动选中上面的输出复制
  }
})();
