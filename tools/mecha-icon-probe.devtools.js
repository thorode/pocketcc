/* pocketcc 真机探针：机甲坞图标链诊断（位置 + 资源清单 + 逐台加载）。
 * 用法：游戏页面（世界地图，坞已显示）DevTools Console 整段粘贴回车，
 * 等输出 `PCC_MECHA_PROBE {...}` 后整块复制贴回会话。只读：只 loadSpriteFrame 不发包、不改游戏状态。
 *
 * 为什么要跑：
 *   ① dock 现状（rect/style/img 数/占位文字）→ 确认页面加载的是哪版坞代码、位置渲染在哪里；
 *   ② cc.resources.getDirWithPath('image/mecha') → 确认 _icon_small_fix 等贴图是否真在
 *      主 resources bundle（游戏 UI 自身用 _icon_big，small 系列在提取代码里无调用方）；
 *   ③ ACL 同款逐台加载（Mecha.model_name + Mecha_skin.skin_model_name 覆盖）→ 路径正确性；
 *      small 失败时对照 _icon_big，区分「资源缺失」与「路径拼错」。
 *
 * 源码依据：RealMechaController.getFullPathByMechaIdAndType（image/mecha/<model>_icon_small_fix|unfix|_icon_big）
 *           + LoadManager.loadSpriteFrame → cc.resources.load（主 bundle，err-first 双参回调）。
 */
(async () => {
  const out = {
    env: {},
    dock: null,
    viewport: null,
    assetDir: null,
    mechas: [],
    loads: [],
    err: [],
  };
  const R = (n) => {
    try {
      return window.__require(n);
    } catch (e) {
      out.err.push('require ' + n + ': ' + e);
      return null;
    }
  };

  // 0. 视口与 dock 现状（判定版本/位置/图标渲染结果的直接证据）
  out.viewport = {
    w: window.innerWidth,
    h: window.innerHeight,
    dpr: window.devicePixelRatio,
  };
  try {
    const host = document.getElementById('pocketcc-mecha-dock-host');
    if (host && host.shadowRoot) {
      const d = host.shadowRoot.querySelector('.dock');
      const r = d ? d.getBoundingClientRect() : null;
      out.dock = {
        cssLeft: d && d.style.left,
        cssTop: d && d.style.top,
        cssTransform: d && d.style.transform,
        rect: r && {
          left: Math.round(r.left),
          top: Math.round(r.top),
          w: Math.round(r.width),
          h: Math.round(r.height),
        },
        centerRatio: r
          ? {
              x: +((r.left + r.width / 2) / window.innerWidth).toFixed(4),
              y: +((r.top + r.height / 2) / window.innerHeight).toFixed(4),
            }
          : null,
        imgCount: host.shadowRoot.querySelectorAll('.dock img').length,
        badgeCount: host.shadowRoot.querySelectorAll('.dock .badge').length,
        placeholders: Array.from(host.shadowRoot.querySelectorAll('.disc'))
          .map((x) => (x.querySelector('img') ? '[img]' : (x.textContent || '').trim()))
          .join('|'),
      };
    } else {
      out.dock = host ? 'host-no-shadow' : 'not-mounted';
    }
  } catch (e) {
    out.err.push('dock: ' + e);
  }

  // 1. 主 bundle 里 image/mecha 的资源清单（getDirWithPath 是 Bundle 自带索引，最权威）
  try {
    if (window.cc && cc.resources && typeof cc.resources.getDirWithPath === 'function') {
      const dirs = cc.resources.getDirWithPath('image/mecha') || [];
      out.assetDir = {
        total: dirs.length,
        iconSmall: dirs
          .map((x) => x.path)
          .filter((p) => /_icon_small/.test(p))
          .slice(0, 20),
        iconBig: dirs
          .map((x) => x.path)
          .filter((p) => /_icon_big/.test(p))
          .slice(0, 10),
        sample: dirs.map((x) => x.path).slice(0, 15),
      };
    } else {
      out.assetDir = 'cc.resources.getDirWithPath unavailable';
    }
  } catch (e) {
    out.err.push('assetDir: ' + e);
  }

  // 2. ACL 同款逐台取数（Mecha 表 model_name + 皮肤覆盖），拼 small/big 两条路径
  const DC = R('DataCenter'),
    TB = R('TableManager');
  const LMr = R('LoadManager'),
    GD = R('GlobalData');
  const pickLM = (x) => (x && typeof x.loadSpriteFrame === 'function' ? x : null);
  const LM =
    LMr &&
    (pickLM(LMr) ||
      pickLM(LMr.default) ||
      pickLM(LMr.LoadManager) ||
      (LMr.default && pickLM(LMr.default.LoadManager)));
  out.env.hasDC = !!(DC && DC.DATA);
  out.env.hasTB = !!(TB && TB.TABLE);
  out.env.hasLM = !!LM;
  try {
    const g = GD && GD.GLOBAL;
    out.env.ResourceUrl = g && (g.ResourceUrl || '').slice(0, 90);
  } catch (e) {
    out.err.push('GLOBAL: ' + e);
  }

  const plan = [];
  try {
    const list = (DC && DC.DATA && DC.DATA.UserData && DC.DATA.UserData.MechaList) || [];
    for (const m of list.slice(0, 8)) {
      if (!m || !m.mechaId) continue;
      const row = TB.TABLE.getTableDataById(
        (TB.TableName && TB.TableName.Mecha) || 'Mecha',
        String(m.mechaId),
      );
      let model = row && row.model_name != null ? String(row.model_name).trim() : '';
      if (!model) model = 'mecha_1001';
      let skinModel = '';
      if (m.skinId) {
        const skin = TB.TABLE.getTableDataById(
          (TB.TableName && TB.TableName.Mecha_skin) || 'Mecha_skin',
          String(m.skinId),
        );
        skinModel = skin && skin.skin_model_name != null ? String(skin.skin_model_name).trim() : '';
        if (skinModel) model = skinModel;
      }
      out.mechas.push({ mechaId: m.mechaId, skinId: m.skinId || 0, model, skinModel });
      plan.push('image/mecha/' + model + '_icon_small_fix');
      plan.push('image/mecha/' + model + '_icon_big');
    }
  } catch (e) {
    out.err.push('mechas: ' + e);
  }

  // 3. 逐条真实加载（限 12 条，错开不并发打爆加载队列）
  const loadOne = (path) =>
    new Promise((resolve) => {
      const t = setTimeout(() => resolve({ path, ok: false, err: 'timeout(8s)' }), 8000);
      try {
        LM.loadSpriteFrame(path, (err, sf) => {
          clearTimeout(t);
          const frame =
            sf && typeof sf.getRect === 'function'
              ? sf
              : err && typeof err.getRect === 'function'
                ? err
                : null;
          const rect = frame ? frame.getRect() : null;
          resolve({
            path,
            ok: !!frame,
            err: frame ? undefined : err && (err.message || String(err)),
            rect: rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null,
          });
        });
      } catch (e) {
        clearTimeout(t);
        resolve({ path, ok: false, err: 'threw: ' + e });
      }
    });
  if (LM) {
    for (const p of plan.slice(0, 12)) out.loads.push(await loadOne(p));
  }

  console.log('PCC_MECHA_PROBE ' + JSON.stringify(out));
})();
