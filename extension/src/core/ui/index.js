// mountUI 编排：浮动图标 + 半透明面板（Shadow DOM 与游戏样式双向隔离）的挂载入口。
// 从 core/ui.js 迁出。CSS 见 panel-css，坐标原语见 icon-pos，面板骨架见 panel，事件绑定见 wire。
// 卡片来自 core/menu.js：组卡片（主闸门 + 展开子项 checkbox）/ 功能卡片（启用 checkbox + 可展开详细字段）。
// 换号（UID 变化）由 player.js 走整页 reload，无需 in-place 刷新；仅登录卡死降级补载时监听 player.configs-reloaded 回写控件。
import { storage } from '../storage.js';
import { bus, EVT } from '../bus.js';
import { getUid } from '../player.js';
import { configs, findFeature, applyFeature } from '../registry.js';
import { gameData } from '../game-api.js';
import { shouldBadge } from '../update.js';
import { fetchSnapshot, runSource, updateSnapshot } from '../update-client.js';
import { iconSVG } from './icon-svg.js';
import { isCombat, setCombatMode } from '../mode.js';
import { iconSize, POS_KEY } from './consts.js';
import { PANEL_CSS } from './panel-css.js';
import { clampPos, rescuePos, readIconPos } from './icon-pos.js';
import {
  buildPanelHTML,
  buildUpdateBanner,
  refreshFieldVisibility,
  refreshTabGates,
  refreshFeatureAvailability,
  refreshTexts,
  rerenderFeatureCard,
  rerenderUpdateSys,
  syncControls,
  buildWorldStatus,
  buildDiamondStatus,
} from './panel.js';
import { wirePanel, wireControls } from './wire.js';
import { worldState } from '../world/state.js';

/**
 * 挂载浮动图标与面板（Shadow DOM 隔离）。幂等：已挂载则直接返回。
 * @returns {Promise<void>}
 */
export async function mountUI() {
  if (document.getElementById('pocketcc-host')) return;

  const host = document.createElement('div');
  host.id = 'pocketcc-host';
  host.style.cssText = 'all:initial;';
  // 图标直径随视口短边收敛（手机约 29~34px，桌面 44px）；CSS 变量交给 .pc-icon，SVG 用 100% 跟随。
  // 旋转/分屏后短边可能变，resize 分支里重算（见下方）。
  let iconPx = iconSize();
  host.style.setProperty('--pc-icon-size', `${iconPx}px`);
  const root = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = PANEL_CSS;
  root.appendChild(style);

  // 浮动图标做成真实 button：键盘可聚焦、Enter/Space 可开合面板（2.1.1 指针路径皆需键盘等价）。
  // aria-expanded/controls 把「图标↔面板」的展开关系告诉读屏（disclosure 模式）。
  const icon = document.createElement('button');
  icon.type = 'button';
  icon.className = 'pc-icon';
  icon.title = '口袋控制中心';
  icon.setAttribute('aria-label', '口袋控制中心');
  icon.setAttribute('aria-expanded', 'false');
  icon.setAttribute('aria-controls', 'pc-panel');

  /** 图标右上角小圆点：有已下载待刷新的另一份正文即点亮（不看「稍后」，那只是关掉横幅） */
  function hasBadge() {
    const s = updateSnapshot();
    if (!s) return false;
    return shouldBadge({
      state: s.state,
      pendingId: s.pendingId,
    });
  }

  /** 图标随战斗态切换：换 SVG（冷/热）+ 切 .combat 类（光晕节奏/配色、外发光跟随）。 */
  function renderIcon() {
    icon.classList.toggle('combat', isCombat());
    icon.innerHTML =
      '<span class="pc-halo"></span>' +
      iconSVG(isCombat(), iconPx) +
      (hasBadge() ? '<span class="pc-badge" title="新版本已就绪"></span>' : '');
  }
  renderIcon();
  bus.on(EVT.MODE_CHANGE, renderIcon);

  const panel = document.createElement('div');
  panel.id = 'pc-panel';
  panel.className = 'pc-panel';
  panel.hidden = true;
  panel.innerHTML = buildPanelHTML();

  root.appendChild(icon);
  root.appendChild(panel);
  document.body.appendChild(host);

  wirePanel(panel);

  /** @type {number} placePanel 之后抑制 ResizeObserver 重锚的截止时刻（hidden 切换会二次触发观察） */
  let roSuppressUntil = 0;

  // 面板内容高度变化（切页签/展开卡片/动态字段）后需重新锚定，否则底边可能越出视口——
  // 壳里 .pc-pane 上限放宽到近视口高，长页签可把面板撑到越过底部。placePanel 自身的
  // hidden 切换会二次触发观察，用 roSuppressUntil 抑制窗口防「重锚→观察→重锚」死循环。
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      if (panel.hidden || Date.now() < roSuppressUntil) return;
      placePanel();
    }).observe(panel);
  }

  // 窄屏 TAB 条是单行横滑：两端淡蓝小箭头提示哪边还有未露出的类别（纯视觉，不拦截触摸）。
  // 面板 hidden 时布局为零量不到溢出，故除 scroll 事件外，开面板/resize 后还要主动重算一次。
  const tabScroll = panel.querySelector('.pc-tabscroll');
  const tabbar = panel.querySelector('.pc-tabbar');
  /** 按横滑位置切换两端箭头：哪边还有内容就亮哪边（桌面纵向 TAB 无横向溢出，永不亮） */
  function syncTabMore() {
    if (!tabScroll || !tabbar) return;
    const max = tabbar.scrollWidth - tabbar.clientWidth;
    const x = tabbar.scrollLeft;
    tabScroll.classList.toggle('pc-more-l', max > 1 && x > 1);
    tabScroll.classList.toggle('pc-more-r', max > 1 && x < max - 1);
  }
  if (tabbar) tabbar.addEventListener('scroll', syncTabMore, { passive: true });

  refreshFieldVisibility(panel); // 条件字段（fd.showIf）初始态：按当前配置把不该出现的行收起
  refreshTabGates(panel); // 活动型 TAB（CQ26印石）初始可点态；游戏符号未就绪时下面开面板还会再核一次
  refreshFeatureAvailability(panel); // 功能卡片/子项的可用性（场景/战斗模式/活动闸）初始置灰态

  // 战斗模式复选框随模式广播同步（含下面的 F8 热键切换，避免图标翻了但面板未跟着变）
  bus.on(EVT.MODE_CHANGE, () => {
    const cb = panel.querySelector('#pc-combat');
    if (cb) cb.checked = isCombat();
    if (!panel.hidden) refreshFeatureAvailability(panel); // 战斗态翻转会暂停 offInCombat 功能，卡片跟着置灰
  });

  // 世界态胶囊：展示当前 Kind(场景)·Place(地图)。world.change 只在四维翻转才广播（常驻 2s 兜底轮询本就在跑，
  // 不新增轮询），故订阅它刷新即可；面板未展开时元素仍在 DOM，更新照常生效。
  function renderWorldStatus() {
    const el = panel.querySelector('#pc-world');
    if (!el) return;
    const s = buildWorldStatus(worldState.current());
    el.innerHTML = s.inner;
    el.classList.toggle('warn', s.warn);
    el.title = s.title;
  }
  renderWorldStatus();
  bus.on(EVT.WORLD_CHANGE, renderWorldStatus);
  // 世界态翻转同时改变 feat 的可用性（场景/地图不匹配即被 world 门控暂停），面板开着就地重算置灰态
  bus.on(EVT.WORLD_CHANGE, () => {
    if (!panel.hidden) refreshFeatureAvailability(panel);
  });

  // 钻石胶囊：纯本地读（余额 + 背包钻石道具货值），零网络请求。数值变化无广播源，
  // 故展开期间 2s 轻刷（与世界态兜底轮询同频），收起零轮询；展开/世界态翻转时立即现读兜底。
  let gemTimer = null;
  function renderDiamonds() {
    const el = panel.querySelector('#pc-gem');
    if (!el) return;
    const s = buildDiamondStatus(gameData.diamondTotal());
    el.textContent = s.text;
    el.title = s.title;
  }
  renderDiamonds();
  bus.on(EVT.WORLD_CHANGE, renderDiamonds);

  // 升级提示三层（面板横幅 / 图标角标 / 系统 tab 只读行）：状态单一来源是后台快照，
  // 经 bridge 广播 → update-client 镜像 → EVT.UPDATE_STATE。本函数只把最新快照翻译成 DOM，
  // 自身不取网络也不发命令（故重复调用幂等，命令的回执广播也走同一条路）。
  function renderUpdateUI() {
    const slot = panel.querySelector('#pc-upd-banner');
    const src = runSource();
    // 「本次跑了哪份、是不是降级跑的基线」只有壳知道（后台只知道本地最优），故这一维从交接信息补口径
    const note = src.degraded && src.ver ? `；本次已回退到本地版本 v${src.ver}` : '';
    if (slot) slot.innerHTML = buildUpdateBanner(updateSnapshot(), { note });
    rerenderUpdateSys(panel);
    renderIcon();
  }
  renderUpdateUI();
  bus.on(EVT.UPDATE_STATE, renderUpdateUI);

  // F8 热键：战斗 / 日常 切换（setCombatMode 广播 mode.change → 图标/复选框/reactor 门控重算自动跟进）。
  // 必须用 window 捕获阶段（capture:true）：游戏自己也会处理 keydown 并在冒泡阶段 stopPropagation，
  // 导致面板收起（焦点在画布）时挂 document 冒泡监听收不到；捕获阶段先于游戏处理且不受焦点/stopPropagation 影响。
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'F8') {
        e.preventDefault();
        setCombatMode(!isCombat());
      }
    },
    true,
  );

  // 功能侧主动推面板刷新（如联盟集结今日计数 +1）；emit 同步，open 时才扫 DOM。
  // payload.rebuild=<fid>：该功能的**行集**变了（目录新增/删少行），只刷只读格不会改 DOM 结构，须重建那张卡。
  /**
   * @type {Set<string>} 待重建的功能卡 fid。
   * 面板 HTML 只在本函数开头 buildPanelHTML() 建一次，openPanel/closePanel 只翻 hidden —— 所以行集变化若恰好在
   *   面板关着（或用户正在格子里输入）时被播报，不能一丢了之：记账下来，开面板时补渲染。
   */
  const pendingRebuild = new Set();

  /**
   * 重建某张卡，并把它的新控件重新装配一遍。
   * body 是整块 innerHTML 换掉的，每个控件的监听器也一起没了：不传 wireControls 就得到一堆「照常可点、
   *   值却不落盘」的行（联盟集结的行级开关就是这样被默默吞掉过），故重建必与重绑同途。
   * 重推配置与重建 DOM 同源同途：行的出现即运行时的目标表也要重算（见下方 UI_REFRESH 注释）。
   * @param {string} fid 功能卡 id
   * @returns {boolean} 是否真的重建了
   */
  const rebuildCard = (fid) => rerenderFeatureCard(panel, fid, wireControls);

  /** 开面板时补渲染积压的行集变化（每个 fid 只试一次，失败也不重试，免得不存在的卡反复排队）。 */
  function flushRebuild() {
    if (!pendingRebuild.size) return;
    for (const fid of [...pendingRebuild]) {
      pendingRebuild.delete(fid);
      rebuildCard(fid);
    }
  }

  bus.on(EVT.UI_REFRESH, function (payload) {
    const fid = payload && payload.rebuild;
    if (fid) {
      // 行集变化必把配置重推一次，只重建 DOM 不够：面板读的是扁平键 configs[fid]（读盘即恢复），
      //   而 feat 运行时那份「目标表」是 toModuleCfg 在推送那一刻的目录行集上算出的快照。目录行常常晚于
      //   配置灌入才出现（联盟集结的自学习目标要等异步读盘或首条 12003 推送才进 catalogRows），于是那行
      //   在面板上是勾着的、在引擎里却是 syncTargets 补出来的 enabled:false 占位 —— 「我明明勾了」的分裂态。
      //   故这里重走一次 applyFeature：toModuleCfg 用当前行集重算，configure 幂等合并，多推一次无副作用。
      //   且必须放在 panel.hidden 闸门之前 —— 引擎的正确性不能取决于面板开没开。
      const f = findFeature(fid);
      if (f && configs[f.id]) applyFeature(f);
      // 面板关着 / 焦点在卡内（rerenderFeatureCard 的保守闸门跳过）：两种情形都记账待开面板时补，不能把行集变化丢掉
      if (panel.hidden || !rebuildCard(fid)) pendingRebuild.add(fid);
    }
    if (panel.hidden) return;
    refreshTexts(panel);
    refreshTabGates(panel); // 功能侧推面板时顺带核一次活动闸门（cq26 家族任何一拍 pokePanel 都能把 TAB 灰/亮带回实时态）
    refreshFeatureAvailability(panel); // 活动开/关也常由功能侧 pokePanel 播报，卡片置灰态同拍跟上
  });

  let pos = await readIconPos();
  applyPos(pos);

  // 视口变化（窗口缩放/F11 全屏等）：右上锚定——保持与视口上/右两边的距离，
  // 宽度变化时按旧右距重算 x（图标跟着右缘走），y 不变；完全出屏时 rescuePos 兜底
  let resizeTimer = null;
  let lastVW = window.innerWidth;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      const nvw = window.innerWidth;
      const rightGap = lastVW - (pos.x + iconPx); // 图标右缘到旧视口右边距（拖拽 clampPos 保证 ≥0）
      // 短边变化（竖→横/分屏/窗口缩放）会改图标直径：先换尺寸并重出 SVG，右缘仍贴原右距
      const nextPx = iconSize();
      if (nextPx !== iconPx) {
        iconPx = nextPx;
        host.style.setProperty('--pc-icon-size', `${nextPx}px`);
        renderIcon();
      }
      pos = clampPos({ x: nvw - rightGap - iconPx, y: pos.y }); // 新视口过窄时贴左/右缘兜底
      lastVW = nvw;
      applyPos(rescuePos(pos));
      if (!panel.hidden) {
        placePanel();
        syncTabMore(); // 视口宽变→TAB 条溢出状态/箭头跟着变
      }
      storage.set(POS_KEY, pos); // x 语义已随视口平移，同步存档
    }, 120);
  });

  // 控件回写只在降级补载后发生（player.configs-reloaded，见 registry）；换号已改为整页 reload，无需 in-place 回写。
  bus.on(EVT.PLAYER_CONFIGS_RELOADED, (e) => {
    if (e && e.uid && getUid() && e.uid !== getUid()) return; // UID 已变，丢弃过期的补载
    syncControls(panel);
  });

  /**
   * 写图标坐标
   * @param {{x:number, y:number}} p 位置
   */
  function applyPos(p) {
    icon.style.left = `${p.x}px`;
    icon.style.top = `${p.y}px`;
  }

  /**
   * 把面板摆到图标上方（放不下则往下），右缘对齐图标右缘，先量高再定位。
   * 移动壳会给面板加 transform:scale（transform-origin:top right），此时 getBoundingClientRect
   * 与图标 rect 都是视觉坐标，而 style.left/top 是布局坐标：按矩阵 a 分量还原视觉尺寸，
   * 算完再换回布局坐标（origin 为 top right 时视觉右缘/顶边与布局一致）。zoom=1 时与旧逻辑等价。
   */
  function placePanel() {
    const rect = icon.getBoundingClientRect();
    // 面板打开时也可能重锚（切页签/拖图标）：量尺寸要临时显示，量完必须恢复原 hidden 状态
    const wasHidden = panel.hidden;
    const prevVis = panel.style.visibility;
    roSuppressUntil = Date.now() + 150;
    panel.style.visibility = 'hidden';
    panel.hidden = false;
    const ph = panel.offsetHeight; // 布局高（缩放前）
    const pw = panel.offsetWidth; // 布局宽（缩放前）
    // 必须在显示状态下读 transform：[hidden]（display:none）时 computed transform 回落 none，
    // 会把缩放系数误判为 1（壳里面板高按未缩尺寸算，导致上方/下方两分支全错、面板被钉到 top:8）
    const m = /^matrix\(([-\d.]+)/.exec(getComputedStyle(panel).transform);
    panel.hidden = wasHidden;
    panel.style.visibility = prevVis;
    const zoom = m ? Math.abs(parseFloat(m[1])) || 1 : 1;
    const vw = pw * zoom; // 视觉宽
    const vh = ph * zoom; // 视觉高
    // 水平：面板视觉右缘对齐图标右缘，夹在屏内
    const vLeft = Math.max(8, Math.min(rect.right - vw, window.innerWidth - vw - 8));
    // 垂直：优先图标上方 12px，放不下改下方 12px；上/下都放不下时钉回可见区（宁可与图标轻微重叠也要整块可见）
    let vTop = rect.top - vh - 12;
    if (vTop < 8) vTop = rect.bottom + 12;
    vTop = Math.max(8, Math.min(vTop, window.innerHeight - vh - 8));
    panel.style.left = `${vLeft + vw - pw}px`;
    panel.style.top = `${vTop}px`;
  }

  /** 展开面板并刷一次只读字段 */
  function openPanel() {
    placePanel();
    panel.hidden = false;
    icon.setAttribute('aria-expanded', 'true');
    flushRebuild(); // 收起期间播报过的行集变化，此时才真能重渲染（展开本身不动 DOM 结构）
    refreshTexts(panel);
    refreshTabGates(panel); // 活动开/退常在面板收起期间发生，展开时按实时判据回算左 TAB 可点态
    refreshFeatureAvailability(panel); // 同上：收起期间场景/战斗态/活动闸可能已翻，展开时补核卡片置灰态
    renderWorldStatus(); // 展开时再核一次世界态（订阅已常驻，此处兜住极早期 world.change 先于挂订阅的窗口）
    renderDiamonds();
    // 升级读数向后台现要一次（4h 一轮的 alarms 之间面板可能已开着）；回执经镜像广播 → renderUpdateUI 自动跟上
    fetchSnapshot();
    if (gemTimer == null) gemTimer = setInterval(renderDiamonds, 2000);
    // 焦点移入面板首个可见可聚焦控件（键盘用户不必从图标一路 Tab 进来）；
    // 漫游 tabindex 的 inactive TAB（-1）与隐藏 pane 里的控件都跳过，preventScroll 免得带动游戏页滚动。
    for (const el of panel.querySelectorAll('button, input, select, textarea, [tabindex]')) {
      if (el.disabled || el.tabIndex < 0 || el.hidden || el.closest('[hidden]')) continue;
      el.focus({ preventScroll: true });
      break;
    }
    syncTabMore(); // 面板由 hidden 转可见后才有布局宽度，此时才能判断 TAB 条是否溢出
  }
  /** 收起面板 */
  function closePanel() {
    panel.hidden = true;
    icon.setAttribute('aria-expanded', 'false');
    if (gemTimer != null) {
      clearInterval(gemTimer);
      gemTimer = null;
    }
  }
  // feat 行内「唤出」按钮（聊天/地图/跳转）经 bus 请求收面板（core/ui 不对外导出——ui-only-boot-and-self 红线）
  bus.on(EVT.PANEL_CLOSE, closePanel);

  // Esc 收起面板：监听在 shadow root（图标/面板内的事件都冒到这里）。
  // 下田规则浮层展开时让浏览器先收它（auto popover 的 Esc 是 UA 默认动作，事件仍会冒上来），
  // 再按一次 Esc 才收面板，避免一键连收两层。
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || panel.hidden) return;
    let popOpen = false;
    try {
      popOpen = !!panel.querySelector('.pc-frkpop:popover-open');
    } catch {
      /* 老 Chrome 不识 :popover-open：降级档 farmrules 自收浮层并 stopPropagation，不会走到这 */
    }
    if (popOpen) return;
    closePanel();
    icon.focus({ preventScroll: true }); // 焦点回到触发器，不留给已隐藏的面板
  });

  let dragging = false;
  let moved = false;
  /** @type {number} 抑制随后 click 的截止时刻。不能用布尔：点击路径可能因游戏 preventDefault 吞掉 click 而无人清除，残留下去就会吞掉用户下一次点图标 */
  let suppressClickUntil = 0;
  /** @type {number} 拖拽判定阈值（px）：触摸屏点按抖动常超 5px，太小会把「轻点」误判成拖拽导致点不开面板 */
  const DRAG_THRESHOLD = 8;
  let startX = 0;
  let startY = 0;
  let originX = 0;
  let originY = 0;

  icon.addEventListener('pointerdown', (e) => {
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    originX = pos.x;
    originY = pos.y;
    icon.setPointerCapture(e.pointerId);
  });

  icon.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    moved = true;
    pos = clampPos({ x: originX + dx, y: originY + dy });
    applyPos(pos);
    if (!panel.hidden) placePanel();
  });

  icon.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    icon.releasePointerCapture(e.pointerId);
    suppressClickUntil = Date.now() + 350; // 吞掉收尾的 click（拖拽与开合都会跟一次），免得双重开关
    if (moved) {
      storage.set(POS_KEY, pos);
      return;
    }
    // 未拖动的点按直接开合：真实触摸下 click 是否产生不受控（游戏常 preventDefault 吞掉），
    // 不能只依赖 click；click 保留给键盘 Enter/Space（无 pointer 序列）
    panel.hidden ? openPanel() : closePanel();
  });

  icon.addEventListener('pointercancel', () => {
    dragging = false; // 系统手势接管的半途结束：不 toggle，避免误开/误关
  });

  // click 只处理键盘 Enter/Space 与未经过 pointer 序列的合成点击；
  // pointerup 已开合过的情况由 suppressClickUntil 时间窗吞掉（过期自动失效，不会残留）
  icon.addEventListener('click', () => {
    if (Date.now() < suppressClickUntil) return;
    panel.hidden ? openPanel() : closePanel();
  });

  // 点击外部收起：shadow DOM 内事件在 document 上 target 被重定向为 host（图标/面板/自绘
  // 下拉菜单都挂在 host 里，点它们不会误触）。移动壳里游戏常在 touchstart 阶段 preventDefault
  // 吞掉后续 click，PC 的 click 路径在触摸下会失效，故同一判据同时挂 pointerdown/mousedown/
  // touchstart（模拟器注入的输入不一定有 pointerdown，与 mobile-ui 菜单的收场通道保持一致）。
  const closeIfOutside = (e) => {
    if (panel.hidden) return;
    if (e.target === host || host.contains(e.target)) return;
    closePanel();
  };
  document.addEventListener('pointerdown', closeIfOutside, true);
  document.addEventListener('mousedown', closeIfOutside, true);
  document.addEventListener('touchstart', closeIfOutside, { capture: true, passive: true });
  document.addEventListener('click', closeIfOutside, true);
}
