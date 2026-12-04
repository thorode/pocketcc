// 移动端 UI 缩放：模拟器/平板是大视口 + 高 DPR 的 WebView，pocketcc 面板沿用桌面固定 px
// （520 宽 / 13px 字 / 44px 图标）会显得比 PC 大一截。这里按「与 PC Chrome 同屏占率」整体缩放后再收紧一档（SHRINK）：
// 视口每窄 1px 就等比缩 1/1712（1712 是 PC 端典型视口，面板 520 宽约占 30.4%），
// 再乘 SHRINK（大屏安卓上 30% 屏占率仍显大，整体再小约 22%）；
// 视口 >=1712 时同屏占率系数封顶 1 —— 即「不放大」的极限是 PC 尺寸×SHRINK。
// 面板用 transform: scale 整体等比（内部布局/字号/行高与 PC 完全一致，只是变小），
// transform-origin: top right 让视觉右缘仍贴图标右缘（placePanel 按布局宽定位）。
// 图标是 panel 外的独立 fixed 元素，用宿主变量 --pc-icon-size 单独缩；这个变量任何档位都不能删
// （core/ui 已按视口短边写好手机尺寸，删掉会回退桌面 44px，真机反馈过大、误触频发）。
// 只看宽度：<900（竖屏手机/平板）不注入，交面板自带响应式（原生 1x，与竖屏下巴的游戏 UI 同尺度）；
// 大屏横屏（≥900）才按 PC 屏占率·SHRINK 缩。
// 原生 <select> 弹窗是 Android 系统控件：字体/字号/配色/缩放都不受页面 CSS 控制，与面板格格不入；
// 这里在 shadowRoot 上拦截默认弹窗，改为面板同款自绘下拉（字体栈、字号随 scale、配色圆角对齐 .pc-panel）。
// 临时调档：chrome://inspect 控制台里 localStorage['pocketcc.mobile.uiScale'] = 0.7（0.4~1.6）或 'off'，刷新生效。
(() => {
  const HOST_ID = 'pocketcc-host';
  const STYLE_FLAG = 'data-pcc-mobile-scale';
  const SCALE_KEY = 'pocketcc.mobile.uiScale';
  /** @type {number} PC Chrome 典型视口宽（对齐基准） */
  const PC_VIEWPORT = 1712;
  /** @type {number} 大屏安卓再收紧系数：PC 同屏占率（~30%）在该类设备上仍偏大，整体再乘此值 */
  const SHRINK = 0.78;
  /** @type {{icon:number}} 桌面设计基准（与 core/ui/consts.js 同口径） */
  const BASE = { icon: 44 };
  /**
   * 字号补偿：布局随 scale 缩了 SHRINK，但基准字号要抬回「未乘 SHRINK 的同屏占率档」，
   * 否则字会跟着同比变小（269px 面板里 6.7px 视觉字不可读）。
   * 视觉字号 = 本值 × scale = 原 clamp(12,8+1vw,13) × (视口/1712)，与旧的同屏占率档一致。
   * @type {string} 可直接嵌入 CSS 的 font-size 表达式
   */
  const FS_BOOST = `clamp(${(12 / SHRINK).toFixed(1)}px, calc((8px + 1vw) * ${(1 / SHRINK).toFixed(3)}), ${(13 / SHRINK).toFixed(1)}px)`;

  /**
   * 读用户覆盖系数。
   * @returns {number|null|undefined} 数字=强制档；'off'=null 关闭；未设置=undefined 走自动档
   */
  function override() {
    try {
      const raw = localStorage.getItem(SCALE_KEY);
      if (!raw) return undefined;
      if (raw === 'off') return null;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0.4 && n < 1.6 ? n : undefined;
    } catch (e) {
      return undefined;
    }
  }

  /**
   * 自动档：窄视口（宽度 <900，含竖屏手机/平板）不缩，交给面板自带的响应式——
   * 竖屏下游戏本体 UI 本身就大，面板再按横屏的 1712 长边占率缩到 0.52 会显得图标/文字都很小；
   * 且原生 1x 不走 transform，文字在高 DPR 下不发虚。大视口按 PC 屏占率等比缩、再乘 SHRINK，封顶 1 不再放大。
   * @param {number} w 视口 CSS 宽
   * @returns {number} 缩放系数
   */
  function autoScale(w) {
    if (w < 900) return 1;
    return Math.min(1, w / PC_VIEWPORT) * SHRINK;
  }

  /**
   * 图标直径：手机（短边 <550）比 core 的短边 8% 再收紧一档（360→24、430→29），
   * 真机反馈 44px 在游戏 HUD 上过大、误触频发；平板/桌面沿用 core 口径（26~44）。
   * @returns {number} 图标直径（px，整数）
   */
  function iconPx() {
    const short = Math.min(window.innerWidth, window.innerHeight);
    const phone = short < 550;
    const base = Math.round(short * (phone ? 0.068 : 0.08));
    return Math.max(phone ? 24 : 26, Math.min(BASE.icon, base));
  }

  /**
   * 应用一档缩放（幂等）。
   * @param {HTMLElement} host #pocketcc-host
   * @returns {void}
   */
  function apply(host) {
    const root = host.shadowRoot;
    if (!root) return;
    interceptSelects(root);
    const forced = override();
    const scale =
      forced === null ? 1 : forced === undefined ? autoScale(window.innerWidth) : forced;
    uiScale = scale;
    const style = root.querySelector(`style[${STYLE_FLAG}]`);
    if (scale >= 0.999) {
      if (style) style.remove();
      // 1x 档不能 removeProperty：core/ui 写入的是按短边收敛的手机尺寸（29~34px），
      // 删掉后 CSS 回退桌面 44px（真机「图标过大、易误触」的根因）。这里显式收紧并加 important，
      // 同时压住 core 在 resize 时重写的非 important 值。
      host.style.setProperty('--pc-icon-size', `${iconPx()}px`, 'important');
      return;
    }
    let el = style;
    if (!el) {
      el = document.createElement('style');
      el.setAttribute(STYLE_FLAG, '1');
      root.appendChild(el);
    }
    const icon = Math.max(20, Math.round(BASE.icon * scale));
    const s = scale.toFixed(3);
    // 面板布局/图标随 scale 缩小，基准字号用 --pc-fs 覆盖抬回同屏占率档（修字体随缩变小）。
    // max-height 也要除回 scale：否则 100vh/56vh 会被 transform 连带缩掉（640 屏上内容区只剩 186px）。
    // 目标（对齐 PC 端）：面板与内容区都随内容自适应高度，不固定撑满；上限为可视区—
    // 面板≤视口-16，内容区再扣掉头部/内边距（视觉约 116px），避免底部留白也避免超出屏幕。
    el.textContent =
      `.pc-panel{transform:scale(${s});transform-origin:top right;--pc-fs:${FS_BOOST};` +
      `max-height:calc((100vh - 16px) / ${s});}` +
      `.pc-pane{max-height:calc((100vh - 116px) / ${s});}`;
    host.style.setProperty('--pc-icon-size', `${icon}px`, 'important');
  }

  // ── 原生 select → 面板同款下拉 ──────────────────────────────────────────
  // Android WebView 的 <select> 弹窗是系统控件：字体、字号、配色、缩放都不受页面控制。
  // 大视口下 .pc-panel 整体缩到 ~0.5，系统弹窗仍是 16sp 系统字，与面板判若两套界面。
  // 这里在 shadowRoot 捕获 select 的触摸/按下事件、阻止默认弹窗，改为自绘列表：
  // 字体栈、字号（乘当前面板 scale）、配色、圆角全部沿用 .pc-panel 同一套值。
  /** 弹层根节点属性（选择器前缀与幂等标记） */
  const MENU_FLAG = 'data-pcc-select-menu';
  /** 当前面板缩放系数；弹层挂在 body 拿不到 .pc-panel 的 transform，按它逐项等比 */
  let uiScale = 1;
  /** 打开中的下拉 @type {{el:HTMLDivElement, sel:HTMLSelectElement}|null} */
  let menuCtx = null;

  /**
   * 注入一次弹层样式到 select 所在的根（shadowRoot 内样式不穿透，必须进同一棵树）；
   * --u 由每个菜单元素自带（打开时的 uiScale）。
   * @param {Node} scope shadowRoot 或 document
   * @returns {void}
   */
  function ensureMenuCss(scope) {
    if (scope.querySelector(`style[${MENU_FLAG}-css]`)) return;
    const st = document.createElement('style');
    st.setAttribute(`${MENU_FLAG}-css`, '1');
    // 字号公式与 .pc-panel 的 --pc-fs 同源（clamp(12px, 8px + 1vw, 13px)），但面板在 1x（竖屏/手机原生档）
    // 时不覆盖 --pc-fs、在缩放档才换成 FS_BOOST，故布局字号由 --fs-fl 逐弹层传入（buildMenu 按 uiScale 算），
    // 视觉字号 = 布局字号 × --u（即面板内的同档视觉字）。
    st.textContent = `
      [${MENU_FLAG}]{position:fixed;z-index:2147483647;box-sizing:border-box;max-width:calc(100vw - 16px);
        max-height:60vh;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;
        padding:calc(4px * var(--u,1));border-radius:calc(12px * var(--u,1));
        background:rgba(18,22,30,.97);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
        border:1px solid rgba(255,255,255,.16);box-shadow:0 10px 36px rgba(0,0,0,.55);
        color:#e8eef7;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif;
        font-size:calc(var(--fs-fl, ${FS_BOOST}) * var(--u,1));line-height:1.6;
        -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
        -webkit-tap-highlight-color:transparent;user-select:none;}
      [${MENU_FLAG}] .pcc-mgroup{padding:calc(6px * var(--u,1)) calc(10px * var(--u,1)) calc(2px * var(--u,1));
        color:#9db3cc;font-size:calc(var(--fs-fl, ${FS_BOOST}) * var(--u,1) * .85);letter-spacing:.5px;}
      [${MENU_FLAG}] .pcc-mitem{padding:calc(7px * var(--u,1)) calc(10px * var(--u,1));border-radius:calc(8px * var(--u,1));
        white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;}
      [${MENU_FLAG}] .pcc-mitem + .pcc-mitem,[${MENU_FLAG}] .pcc-mgroup + .pcc-mitem{margin-top:calc(2px * var(--u,1));}
      [${MENU_FLAG}] .pcc-mitem[data-on="1"]{background:rgba(90,160,255,.24);color:#cfe8ff;}
      [${MENU_FLAG}] .pcc-mitem:active{background:rgba(120,180,255,.18);}
      [${MENU_FLAG}] .pcc-mitem[aria-disabled="1"]{opacity:.4;pointer-events:none;}`;
    (scope === document ? document.head : scope).appendChild(st);
  }

  /**
   * 按 select 的 option/optgroup 生成菜单项（结构与原生弹窗一致，但样式走面板 token）。
   * @param {HTMLSelectElement} sel 被点击的下拉
   * @returns {HTMLDivElement} 未定位的弹层
   */
  function buildMenu(sel) {
    ensureMenuCss(sel.getRootNode());
    const menu = document.createElement('div');
    menu.setAttribute(MENU_FLAG, '1');
    menu.style.setProperty('--u', uiScale.toFixed(3));
    // 1x 档面板不覆盖 --pc-fs（原生 clamp），缩放档才是 FS_BOOST；菜单字号需与面板内文字同档
    menu.style.setProperty(
      '--fs-fl',
      uiScale >= 0.999 ? 'clamp(12px, calc(8px + 1vw), 13px)' : FS_BOOST,
    );
    const addItem = (opt) => {
      const item = document.createElement('div');
      item.className = 'pcc-mitem';
      item.textContent = (opt.textContent || '').trim();
      if (opt.value === sel.value) item.setAttribute('data-on', '1');
      if (opt.disabled) {
        item.setAttribute('aria-disabled', '1');
      } else {
        item.addEventListener('click', () => pickOption(sel, opt.value));
      }
      menu.appendChild(item);
    };
    for (const child of Array.from(sel.children)) {
      if (child.tagName === 'OPTGROUP') {
        const title = document.createElement('div');
        title.className = 'pcc-mgroup';
        title.textContent = (child.label || '').trim();
        menu.appendChild(title);
        for (const opt of Array.from(child.children)) addItem(opt);
      } else if (child.tagName === 'OPTION') {
        addItem(child);
      }
    }
    return menu;
  }

  /**
   * 以 select 的视口矩形为锚定位弹层：优先向下展开，下方放不下翻到上方，左右夹在视口内。
   * 先隐藏挂载再测量，避免首帧闪跳。
   * @param {HTMLDivElement} menu 弹层
   * @param {HTMLSelectElement} sel 锚点下拉
   * @param {Node} mount 挂载点：select 所在 shadowRoot（不能挂 host 的 light DOM——没有 slot 不会渲染）
   */
  function placeMenu(menu, sel, mount) {
    const r = sel.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    menu.style.visibility = 'hidden';
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.style.minWidth = `${Math.min(Math.max(Math.round(r.width), Math.round(160 * uiScale)), vw - 16)}px`;
    mount.appendChild(menu);
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    const left = Math.min(Math.max(8, r.left), Math.max(8, vw - mw - 8));
    let top = r.bottom + 4;
    if (top + mh > vh - 8) {
      const up = r.top - mh - 4;
      top = up >= 8 ? up : Math.max(8, vh - mh - 8);
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.visibility = '';
    const cur = menu.querySelector('.pcc-mitem[data-on="1"]');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  /** 关闭并移除弹层（幂等） */
  function closeMenu() {
    if (!menuCtx) return;
    menuCtx.el.remove();
    menuCtx = null;
  }

  /**
   * 选中一项：写值 + 冒泡 change（面板在 .pc-panel 上委托，按 option 原类型回写并热更）。
   * 与原生意图一致：值未变化不派发。
   * @param {HTMLSelectElement} sel 下拉
   * @param {string} value 选项值
   */
  function pickOption(sel, value) {
    closeMenu();
    if (sel.value === value) return;
    sel.value = value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /**
   * 开/关弹层；同一 select 再点一次收起（默认弹窗已被 interceptSelects 拦掉）。
   * 菜单挂 select 所在 shadowRoot 的顶层（不在 .pc-panel 内，故 fixed 不随面板 transform）：
   * 一是 shadow 内事件在 document 上 target 被重定向为 host，壳的「点外部关面板」会放行；
   * 二是 host 的 light DOM 没有 slot，挂那里不渲染。
   * @param {HTMLSelectElement} sel 下拉
   */
  function toggleMenu(sel) {
    if (menuCtx && menuCtx.sel === sel) {
      closeMenu();
      return;
    }
    closeMenu();
    const rootNode = sel.getRootNode();
    const mount = rootNode && rootNode.host ? rootNode : document;
    const menu = buildMenu(sel);
    placeMenu(menu, sel, mount);
    menuCtx = { el: menu, sel };
  }

  /** shadowRoot 只绑一次：拦 select 的 touchstart/mousedown，阻止系统弹窗并改开自绘列表 */
  const boundRoots = new WeakSet();
  function interceptSelects(root) {
    if (boundRoots.has(root)) return;
    boundRoots.add(root);
    const onDown = (e) => {
      const t = e.target;
      const sel = t && t.closest ? t.closest('select') : null;
      if (!sel || sel.disabled || sel.multiple || sel.options.length === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleMenu(sel);
    };
    root.addEventListener('touchstart', onDown, { capture: true, passive: false });
    root.addEventListener('mousedown', onDown, true);
    // shadow 内的 scroll 事件不 composed、不冒泡，document 级监听收不到；
    // 这里补一条兜底，保证鼠标滚轮等无触摸的滚动路径也能收起菜单。
    root.addEventListener(
      'scroll',
      (e) => {
        if (menuCtx && !menuCtx.el.contains(e.target)) closeMenu();
      },
      true,
    );
  }

  /** 全局收起条件：点外部（含点回原 select，交给 toggle 处理）、任意容器滚动、窗口尺寸变化 */
  function watchMenuDismiss() {
    /**
     * 取事件的真实目标：shadow DOM 事件在 document 上被重定向为 host，必须用 composedPath。
     * @param {Event} e 事件
     * @returns {EventTarget} 真实目标
     */
    const realTarget = (e) => (e.composedPath && e.composedPath()[0]) || e.target;
    /**
     * 任意按下/触摸：目标不在菜单内且不是原 select 就收起。
     * @param {Event} e pointerdown / mousedown / touchstart
     * @returns {void}
     */
    const onDown = (e) => {
      if (!menuCtx) return;
      const t = realTarget(e);
      if (menuCtx.el.contains(t) || t === menuCtx.sel) return;
      closeMenu();
    };
    // 三通道都收：MuMu 等模拟器注入的输入不一定派发 pointerdown——
    // 鼠标可能只有 mousedown、触摸只有 touchstart，只挂 pointerdown 会出现「点空白不收起」。
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('touchstart', onDown, { capture: true, passive: true });
    // 菜单打开期间的 Esc 只用于收起菜单，不再下发给游戏（游戏界面的 Esc 行为保持不变）。
    document.addEventListener(
      'keydown',
      (e) => {
        if (!menuCtx || e.key !== 'Escape') return;
        e.stopPropagation();
        closeMenu();
      },
      true,
    );
    document.addEventListener(
      'scroll',
      (e) => {
        if (menuCtx && !menuCtx.el.contains(realTarget(e))) closeMenu();
      },
      true,
    );
    window.addEventListener('resize', closeMenu);
  }

  // ── 返回键 → 关窗/回退（对齐 PC 端 Esc） ──────────────────────────
  // 宿主在 onBackPressed 里同步调 window.__pccMobileBack()：true=已收掉一层窗口（本次返回键
  // 消费掉）；false=没有可收的窗口，交宿主走「再按一次退出」兜底。
  // 游戏弹窗复用远程体的 ui.closeTop（core/acl/ui.js，与 PC 端 Esc 同一实现），
  // 不在壳里再抄一份关窗链路：面板语义漂移时只修一处，邮件等回退型面板也能走组件 close。

  /**
   * 设置浮层（#pocketcc-host 内 .pc-panel）当前是否展开。
   * @returns {boolean} true=面板可见
   */
  function panelOpen() {
    const host = document.getElementById(HOST_ID);
    const panel = host && host.shadowRoot && host.shadowRoot.querySelector('.pc-panel');
    return !!(panel && !panel.hidden);
  }

  /**
   * 收起设置浮层：优先走远程体的 panel.close 总线（同步 aria-expanded、清宝石轮询定时器）；
   * 远程体未就绪/接口漂移时退化为直接置 hidden。
   * @returns {void}
   */
  function closeShellPanel() {
    const bus = window.pocketcc && window.pocketcc.bus;
    try {
      if (bus && typeof bus.emit === 'function') bus.emit('panel.close');
    } catch (e) {
      /* 远程体未就绪：走下面的直接收起 */
    }
    if (!panelOpen()) return;
    const host = document.getElementById(HOST_ID);
    const panel = host && host.shadowRoot && host.shadowRoot.querySelector('.pc-panel');
    if (panel) panel.hidden = true;
  }

  /**
   * 返回键入口（宿主经 evaluateJavascript 调用）：
   * 依次收自绘下拉 → 设置浮层 → 游戏原生弹窗/面板回退，收掉一层即返回 true。
   * @returns {boolean} true=本次返回键已消费；false=没有可收的窗口
   */
  function mobileBack() {
    // 1) 自绘下拉：盖在最上层，最先收
    if (menuCtx) {
      closeMenu();
      return true;
    }
    // 2) 设置浮层
    if (panelOpen()) {
      closeShellPanel();
      return true;
    }
    // 3) 游戏原生弹窗：与 PC 端 Esc 同一实现（closeTop 内还有「<」回退链）
    const api = window.pocketcc && window.pocketcc.gameApi;
    const ui = api && api.ui;
    if (!ui || typeof ui.closeTop !== 'function') return false;
    // 与 PC 端 Esc 同场景门控：基地/大世界里的面板都是弹窗；
    // 登录场景放行是为了让手机号登录层能被返回键收掉。
    // 战斗场景的 CurrentUIDataInfo 可能是 NBattleMain（战斗主 HUD，游戏自身的
    // KEY.back 处理里可见），误收等于把战斗界面关掉；转场/球体同理不碰。
    const sc = sceneName();
    if (sc !== 'Home' && sc !== 'NWorldMap' && sc !== 'Login') return false;
    try {
      return !!ui.closeTop().ok;
    } catch (e) {
      return false;
    }
  }

  // ── 长按浮层图标 → 原生动作菜单 ──────────────────────────────────────
  // 纯血鸿蒙 + 卓易通没有 Android 桌面，res/xml/shortcuts.xml 的静态快捷方式（凭证/
  // 清除登录/导出排障/检查更新）不会出现在任何 launcher 里；用游戏内浮层图标的长按手势
  // 给同一组动作补入口（桥方法 openAppMenu，旧壳没这个方法就静默不接管）。
  /** 长按判定时长（ms）：略长于 Android 默认 500ms，避免与点按开合抖动打架 */
  const LONG_PRESS_MS = 550;
  /** 长按期间允许的位移（px）：超过就当成拖图标，取消长按 */
  const LONG_PRESS_SLOP = 8;
  /** 已挂过长按的宿主（host 可能在渲染进程重建后换新，故按元素记而不是全局一次性） */
  const lpWired = new WeakSet();

  /**
   * 给浮层图标挂长按（幂等）。监听放在 shadowRoot 捕获阶段，先于 core/ui 图标上的
   * pointerup（它负责开合面板）：长按已弹菜单时吞掉这次抬起/点击，避免面板跟着开。
   * @param {HTMLElement} host #pocketcc-host
   * @returns {void}
   */
  function wireIconLongPress(host) {
    const root = host.shadowRoot;
    if (!root || lpWired.has(host)) return;
    lpWired.add(host);
    let timer = 0;
    let sx = 0;
    let sy = 0;
    /** 本次按压已触发长按（抬起时要吞掉 core 的开合） */
    let fired = false;
    /** 长按触发后继续吞点击的截止时刻 */
    let swallowUntil = 0;
    /** 事件目标是否落在浮层图标内（shadow 内部元素有 svg 子节点，用 closest 兜住） */
    const onIcon = (e) => e.target instanceof Element && !!e.target.closest('.pc-icon');
    const stop = () => {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
    };
    root.addEventListener(
      'pointerdown',
      (e) => {
        if (!onIcon(e)) return;
        fired = false;
        sx = e.clientX;
        sy = e.clientY;
        stop();
        timer = setTimeout(() => {
          timer = 0;
          const native = window.__pccNative;
          if (!native || typeof native.openAppMenu !== 'function') return; // 旧壳：不接管
          fired = true;
          swallowUntil = Date.now() + 600;
          native.openAppMenu();
        }, LONG_PRESS_MS);
      },
      true,
    );
    root.addEventListener(
      'pointermove',
      (e) => {
        if (!timer) return;
        if (Math.hypot(e.clientX - sx, e.clientY - sy) > LONG_PRESS_SLOP) stop();
      },
      true,
    );
    root.addEventListener(
      'pointerup',
      (e) => {
        stop();
        if (!fired) return;
        fired = false;
        e.stopPropagation(); // 不让 core 的 pointerup 再 toggle 面板
      },
      true,
    );
    root.addEventListener(
      'pointercancel',
      () => {
        stop();
        fired = false;
      },
      true,
    );
    root.addEventListener(
      'click',
      (e) => {
        if (Date.now() >= swallowUntil || !onIcon(e)) return;
        e.stopPropagation();
        e.preventDefault();
      },
      true,
    );
  }

  // ── 浮层就绪上报 ───────────────────────────────────────────────
  // 宿主的「长按屏幕任意处」兜底只在登录页/加载中生效（那时还没有浮层图标，
  // 用户拿不到凭证入口）：浮层挂上后上报 true 让宿主关掉这个手势，避免与游戏内长按打架。
  /** 上一次上报的状态；初值 null 保证首次 bind 必过桥（页面重载后宿主可能还留着旧 true） */
  let uiReadySent = null;

  /**
   * 向宿主上报浮层是否已挂载（幂等；旧壳没这个方法就静默跳过）。
   * @param {boolean} ready 是否已挂载 #pocketcc-host
   * @returns {void}
   */
  function reportUiReady(ready) {
    if (uiReadySent === ready) return;
    uiReadySent = ready;
    const native = window.__pccNative;
    if (!native || typeof native.notifyUiReady !== 'function') return;
    try {
      native.notifyUiReady(ready);
    } catch (e) {
      /* 页面卸载中桥可能抛异常，不影响 UI */
    }
  }

  // ── 登录页探针 ───────────────────────────────────────────────
  // 浮层只在主城挂载，登录页里用户没有图标可点；长按手势太隐蔽，
  // 宿主需要在屏幕中央放一个显式入口。cocos 场景切换不发 DOM 事件，
  // 这里 1.5s 轮询一次（只读字段，开销可忽略），变化时上报。
  // 启动加载页是 Launch 场景（Logo + 进度条，没有登录按钮），不能出按钮（真机反馈）。
  // 登录首页的「手机/QQ/微信登录」按钮来自 PlatformWebgame 加载的 LoginWebAccountPanel
  // 预制体（加载完成后直接 addChild 到当前场景根节点），用该节点作按钮同源信号；
  // 手机号/微信登录是在登录场景内再开弹层，弹层打开后按钮应收起，关掉后随下一轮轮询回来。
  /** 登录首页账号面板的节点/组件名（PlatformWebgame 在登录流程里挂到场景根节点，换主城随场景销毁） */
  const LOGIN_PANEL = 'LoginWebAccountPanel';
  /** 手机号登录面板的 UI 名（UIManager.DataPool 的键；打开后场景仍是登录场景） */
  const PHONE_LOGIN_PANEL = 'webPhoneLoginPanel';
  /** 上一次上报的登录页状态；初值 null 保证首次必过桥（页面重载后宿主要重新判断） */
  let loginPageSent = null;

  /**
   * 当前 cocos 场景名。
   * @returns {string} 场景名；引擎未就绪为空串
   */
  function sceneName() {
    const sc = window.cc && window.cc.director && window.cc.director.getScene();
    return (sc && sc.name) || '';
  }

  /**
   * 登录首页是否已经出现：账号面板（手机/QQ/微信登录按钮）由游戏在登录流程里
   * 加载 prefab 后挂到场景根节点；启动加载页阶段没有该节点。
   * @returns {boolean} true=登录按钮已就绪
   */
  function loginPanelReady() {
    const sc = window.cc && window.cc.director && window.cc.director.getScene();
    const kids = (sc && sc.children) || [];
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i];
      // activeInHierarchy：游戏收起登录页时若只是把节点置灰，按钮不可见，入口也要一起收
      if (!n || n.activeInHierarchy === false) continue;
      if (n.name === LOGIN_PANEL) return true;
      try {
        // 游戏自己也是按类名字符串取组件；类名未注册等异常按未就绪处理
        if (typeof n.getComponent === 'function' && n.getComponent(LOGIN_PANEL)) return true;
      } catch (e) {
        /* 按未就绪处理 */
      }
    }
    return false;
  }

  /**
   * 游戏 UIManager 实例（面板开关与弹窗栈的唯一入口）。
   * @returns {*} UIManager 实例；游戏未加载/模块名漂移时为 null
   */
  function uiManager() {
    try {
      const um = typeof __require === 'function' ? __require('UIManager') : null;
      return um && um.default && typeof um.default.Instance === 'function'
        ? um.default.Instance()
        : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 登录弹层是否已打开：手机号登录（cocos 面板 webPhoneLoginPanel）与微信登录（#wxLoginDiv 二维码）。
   * QQ 登录走外部窗口，由宿主的触摸兜底收起按钮。
   * @returns {boolean} true=已进入登录流程，中央按钮应收起
   */
  function loginOverlayOpen() {
    try {
      // 微信登录：游戏把二维码 iframe 塞进这个 div；index.html 里它常驻为空
      const wx = document.getElementById('wxLoginDiv');
      if (wx && String(wx.innerHTML || '').trim() !== '') return true;
    } catch (e) {
      /* DOM 异常按未打开处理 */
    }
    try {
      // DataPool 只存已 OpenUI 的节点，Close 后置 null；模块名/接口漂移时按未打开处理
      const inst = uiManager();
      const ui =
        inst && typeof inst.getUIByName === 'function' ? inst.getUIByName(PHONE_LOGIN_PANEL) : null;
      return !!(ui && ui.activeInHierarchy !== false);
    } catch (e) {
      return false;
    }
  }

  /**
   * 向宿主上报是否在登录页（幂等；旧壳没这个方法就静默跳过）。
   * @param {boolean} onLogin 是否在登录页（账号面板已就绪且登录弹层未打开）
   * @returns {void}
   */
  function reportLoginPage(onLogin) {
    if (loginPageSent === onLogin) return;
    loginPageSent = onLogin;
    const native = window.__pccNative;
    if (!native || typeof native.notifyLoginPage !== 'function') return;
    try {
      native.notifyLoginPage(onLogin);
    } catch (e) {
      /* 页面卸载中桥可能抛异常，不影响 UI */
    }
  }

  /** 登录页探针：引擎未就绪时场景名为空串，不上报（等下一轮轮询）。 */
  function probeLoginPage() {
    if (!sceneName()) return;
    reportLoginPage(loginPanelReady() && !loginOverlayOpen());
  }

  /** 宿主由远程体动态挂到 body：找到就应用并上报就绪，未挂上则等 MutationObserver */
  function bind() {
    const host = document.getElementById(HOST_ID);
    reportUiReady(!!host);
    if (host) {
      apply(host);
      wireIconLongPress(host);
    }
  }

  /** document_start 时 body 可能未解析：先等 body 出现，再只观察它的直接子节点（避开游戏 DOM 高频变动） */
  function watch() {
    if (!document.body) {
      const mo = new MutationObserver(() => {
        if (document.body) {
          mo.disconnect();
          watch();
        }
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
      return;
    }
    new MutationObserver(bind).observe(document.body, { childList: true });
    window.addEventListener('resize', bind);
    bind();
  }

  // 宿主返回键入口（MainActivity.requestPageBack）：旧壳不调，纯附加
  window.__pccMobileBack = mobileBack;
  watchMenuDismiss();
  watch();
  setInterval(probeLoginPage, 1500);
  probeLoginPage();
})();
