/**
 * 采集编队解锁（战争大厅 → 编队 → 采集页签，本地托管版）。
 *
 * 背景与边界（真机探针 chain 2026-12-13，probe v1~v7 实录）：
 *   游戏把「采集编队」按军级 10 开放（PresetMarchController 原型 getter gatherPresetMarchOpen，
 *   数值口径 = UserData.VipLevel >= _gatherConfig[0]，实测配置 ["10","8","1"]）。军 10 以下：
 *     ① 采集页签被 PresetMarchNode.UpdateView 隐藏（判据只读该 getter）；
 *     ② 采集槽位按 PresetMarchItem.UpdateItem 判据 `e >= list.length` 全部显示锁定
 *        （列表为空所致；「指挥官等级XX级解锁」文案借自战斗口径，是假象）；
 *     ③ 保存走 RequestId.SaveGatherPreMarch，**服务器硬校验军级，军10 以下返回「等级不足」**——
 *        客户端无法绕过（实测 v7：UI 全通、保存被拒）。
 *
 * 本 feat 的方案（本地托管）：
 *   - 启用后对 PresetMarchController 原型 getter 打补丁 → 页签出现（F5 后由本 feat 自动重打）；
 *   - 采集 _MarchList 补空槽位 → 槽位出「设置」按钮，游戏原生出征面板照常配置编队；
 *   - 拦截 requestSavePresetMarchData(type=GATHER)：**不发服务器**（发必被拒），把请求体存进
 *     本机扩展存储（UID 命名空间），再复刻游戏保存成功的 UI 表现（tips + 关面板 + 成功事件）；
 *     与原生同口径：一个兵都没选时只 tips march_queue_presets_007，不存不关；
 *   - 启动/装填时把本地托管数据（含 formation/formationV2 与补位形状）写回 _gatherPresetMarchData，
 *     面板、auto-farm（预设号 9~16）与 battle.js 阵型校准读到的就是你的编队；
 *     服务器推送重置列表后，巡检按数据指纹检测漂移并自动重放。
 *
 * 数据边界（明确告知，不做隐瞒）：这些编队只存在于本设备的扩展存储，不是服务器真实编队；
 *   换设备/清扩展数据即丢失。采集出征本身（902 body）不依赖服务器预设系统，派兵能力不受影响。
 *
 * 红线合规：不改游戏数据写接口（只读 + 本地内存注入 + 保存协议旁路），不发任何伪造协议。
 */
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { storage } from '../../../core/storage.js';
import { bus, EVT } from '../../../core/bus.js';
import { gatherPreset, l10n, ui } from '../../../core/game-api.js';

/** @type {ReturnType<createLog>} 模块日志器 */
const log = createLog('GATHER-PRESET');
/** @type {string} 本地托管数据键（UID 命名空间内） */
const STORE_KEY = 'gatherPreset.local';
/** @type {number} 巡检周期（毫秒）：补丁自愈 + 面板指纹变化时刷新（模块重载后 getter 复原靠它重打） */
const SCAN_INTERVAL_MS = 5000;
/** @type {number} 面板类名（cocos 组件真实类名，cc.js.getClassName 口径，探针 v2/v3 实证） */
const PANEL_COMP_CLS = 'PresetMarchNode';

/** @type {object|null} reactor 上下文 */
var ctxRef = null;
/** @type {boolean} 当前是否已打页签补丁 */
var gatePatched = false;
/** @type {function():void|null} 页签补丁还原函数 */
var gateRestore = null;
/** @type {function():void|null} 保存拦截还原函数 */
var saveRestore = null;
/** @type {function():void|null} 「采集队列出征时开启」开关拦截还原函数 */
var useRestore = null;
/** @type {function():void|null} 编队类型图标保存拦截还原函数 */
var iconRestore = null;
/** @type {object|null} 本地托管数据（{slots: Array, savedAt: number} 形状） */
var localData = null;
/** @type {Promise<void>|null} 本地数据首读 */
var loadPromise = null;
/** @type {string} 上次面板指纹（槽位数+页签态；变化才 UpdateView，防刷 BI 打点） */
var lastPanelFp = '';
/** @type {object|null} 最近一次抓到的面板组件（保留引用跨轮复用） */
var panelComp = null;
/** @type {string} 上次回放后的游戏数据指纹（tick 漂移检测基准） */
var lastAppliedSig = '';

/** @returns {boolean} 当前激活代次是否存活 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 读本地托管数据。
 * @returns {Promise<void>}
 */
function loadLocal() {
  return storage.data
    .get(STORE_KEY)
    .then(function (v) {
      localData = v && Array.isArray(v.slots) ? v : { slots: [], savedAt: 0 };
      log.debug('local gather presets loaded: %d slots.', localData.slots.length);
    })
    .catch(function (err) {
      localData = { slots: [], savedAt: 0 };
      log.warn('local gather presets load failed: %s', err && err.message);
    });
}

/**
 * 落盘本地托管数据。
 * @param {Array<object>} slots 槽位数组（服务器保存口径：{icon,armyInfo,heroIds,formation,formationV2} 等）
 */
function saveLocal(slots) {
  // 合并写：slots 之外的首选项（useGather 等）必须保留，不能因保存编队被清掉
  localData = Object.assign({}, localData || {}, { slots: slots, savedAt: Date.now() });
  storage.data.set(STORE_KEY, localData).catch(function (err) {
    log.warn('local gather presets persist failed: %s', err && err.message);
  });
  bus.emit(EVT.UI_REFRESH);
}

/**
 * 请求体 → 槽位存储形态（游戏保存请求是 {index, armyInfo, heroIds, formation, formationV2, battleName…}）。
 * 直接存请求体本身（字段名与游戏一致），回放时反转成 UI 读的 Armys/HeroIds 形态。
 * @param {object} body requestSavePresetMarchData 的第二参
 * @returns {object|null} 归一后的存储对象；非法返回 null
 */
function normalizeSaveBody(body) {
  if (!body || typeof body !== 'object') return null;
  var index = Number(body.index);
  if (!(index >= 0)) return null;
  return JSON.parse(JSON.stringify(body));
}

/**
 * @param {object} item 归一后的保存体
 * @returns {boolean} 是否至少有一个 armyId>0 的兵（原生 requestSavePresetMarchData 同判据）
 */
function hasAnyArmy(item) {
  var info = Array.isArray(item.armyInfo) ? item.armyInfo : [];
  for (var i = 0; i < info.length; i++) {
    var a = info[i] || {};
    if (Number(a.armyId || a.ArmyId) > 0) return true;
  }
  return false;
}

/**
 * 本地托管数据 → _gatherPresetMarchData 回放（登录/装填/面板打开时）。
 * 槽位形状与补位数组转换交给 ACL（slotFromStored），阵型随槽位一起写回两张 formation 表；
 * 同时回放「采集队列出征时开启」本地开关值（useGather 存在时）。
 * @returns {number} 回放的槽位数（-1=数据对象不可用）
 */
function applyLocalToGame() {
  if (localData && localData.useGather != null) {
    gatherPreset.setUseGather(localData.useGather);
  }
  var injected = gatherPreset.inject();
  if (!localData || !localData.slots.length) {
    // 无本地数据也补空槽（保证全槽位可编辑），有已存数据则按已存数据重建
    return injected.ok ? 0 : -1;
  }
  var d = gatherPreset.data();
  if (!d) return -1;
  var list = [];
  for (var i = 0; i < localData.slots.length; i++) {
    var st = localData.slots[i];
    if (!st) {
      list.push(null);
      continue;
    }
    list.push(gatherPreset.slotFromStored(st));
    if (st.formation != null || st.formationV2 != null) {
      gatherPreset.setFormation(i, st.formation, st.formationV2);
    }
  }
  if (!gatherPreset.applyLocal(list)) return -1;
  gatherPreset.inject(); // 槽位不足时补齐（含 formation 两表）
  log.debug('local gather presets applied to game: %d slots.', list.length);
  return list.length;
}

/**
 * 游戏侧采集数据指纹（槽位内容 + 阵型表）：服务器推送/面板重建会整体替换列表，
 * 用指纹检测漂移后重放本地托管数据。
 * @returns {string}
 */
function gameDataSig() {
  var d = gatherPreset.data();
  if (!d) return '';
  var list = d._MarchList || [];
  var parts = [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i] || {};
    var armys = it.Armys || it._Armys || [];
    var ids = [];
    for (var j = 0; j < armys.length; j++) {
      ids.push(Number(armys[j] && (armys[j].ArmyId || armys[j].armyId)) || 0);
    }
    var heroes = it.HeroIds || it._HeroIds || [];
    parts.push(ids.join('.') + ':' + heroes.join('.') + ':' + (Number(it.icon) || 0));
  }
  var forms = gatherPreset.formations().map(function (f) {
    return f[0] + '/' + f[1];
  });
  return parts.join('|') + '#' + forms.join(',');
}

/**
 * 回放并记录指纹：自身回放会改变游戏数据，须同步刷新指纹，避免 tick 误判漂移反复回放。
 * @returns {number} 回放的槽位数（同 applyLocalToGame）
 */
function applyAndTrack() {
  var n = applyLocalToGame();
  lastAppliedSig = gameDataSig();
  return n;
}

/**
 * 复刻游戏保存成功后的 UI 表现（onSaveClick 回调链）：提示 + 关面板（游戏原回调 c 会 CloseUI）。
 * 文案 march_queue_presets_012 与源码 ShowTips 同键。
 * @param {function} [closeCb] 游戏保存成功回调（拦截前原方法的第 4 参，通常执行 CloseUI 面板）
 */
function emulateSaveSuccess(closeCb) {
  var tip = l10n.text('march_queue_presets_012');
  if (!ui.toast(tip || '编队已保存（本地）')) {
    log.debug('native toast unavailable, save-success tip skipped.');
  }
  if (typeof closeCb === 'function') {
    try {
      closeCb.call(null);
    } catch (e) {
      log.debug('save-success close callback threw: %s', e && e.message);
    }
  }
}

/**
 * 刷新面板组件（UpdateView 重读列表与门控）。
 * @param {object} comp PresetMarchNode 组件
 */
function refreshPanel(comp) {
  if (!comp || typeof comp.UpdateView !== 'function') return;
  try {
    gatherPreset.inject();
    comp.UpdateView();
    lastPanelFp = panelFingerprint(comp);
  } catch (e) {
    log.debug('panel UpdateView failed: %s', e && e.message);
  }
}

/**
 * 场景树找 PresetMarchNode 组件（Home 场景，战争大厅面板打开时存在）。
 * @returns {object|null}
 */
function findPanelComp() {
  try {
    var cc = window.cc;
    var scene = cc && cc.director && cc.director.getScene && cc.director.getScene();
    if (!scene) return null;
    var found = null;
    var stack = [scene];
    while (stack.length && !found) {
      var n = stack.pop();
      if (!n) continue;
      var cs = n.components || n._components || [];
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i];
        var name = null;
        try {
          name = cc.js && cc.js.getClassName ? cc.js.getClassName(c) : null;
        } catch (e) {
          name = null;
        }
        if ((name || (c && c.__classname__)) === PANEL_COMP_CLS) {
          found = c;
          break;
        }
      }
      var kids = n.children || [];
      for (var k = 0; k < kids.length; k++) stack.push(kids[k]);
    }
    return found;
  } catch (e) {
    log.debug('panel scan failed: %s', e && e.message);
    return null;
  }
}

/**
 * 确保页签补丁在位（幂等；游戏重载后 getter 复原时自愈重打）。
 * @returns {boolean} 当前是否已解锁
 */
function ensureGate() {
  // isOpen 为真也可能来自上一代补丁（热重载）或原生高军级；没有 restore 时仍走 open() 接住还原句柄
  if (gatherPreset.isOpen() && gateRestore) {
    gatePatched = true;
    return true;
  }
  var r = gatherPreset.open();
  if (r.ok) {
    if (r.patched.length > 0 || !gateRestore) {
      gateRestore = r.restore;
      if (!gatePatched) {
        gatePatched = true;
        log.info('gather preset gate opened (panel tabs unlocked).');
        lastPanelFp = '';
      }
    }
    return true;
  }
  // controller 未就绪（场景/加载时序）：不告警，等下一轮
  log.debug('gather gate ensure deferred: %s', r.reason);
  return false;
}

/**
 * 确保保存拦截在位（幂等）。
 */
function ensureSaveIntercept() {
  if (saveRestore) return;
  var r = gatherPreset.interceptSave(onGatherSaveRequest);
  if (r.ok) {
    saveRestore = r.restore;
    log.info('gather preset save intercept installed (local storage).');
  } else if (r.reason !== 'save-method-missing') {
    log.warn('gather save intercept failed: %s', r.reason);
  }
}

/**
 * 确保「采集队列出征时开启」开关拦截在位（幂等）。该开关原实现发 USE_EXTEND_PRE_MARCH pbv2，
 * 低军级服务器回「数据错误」（实测），故旁路为本地生效 + 持久化。
 */
function ensureUseIntercept() {
  if (useRestore) return;
  var r = gatherPreset.interceptUseGather(onUseGatherLocal);
  if (r.ok) {
    useRestore = r.restore;
    log.info('gather use-toggle intercept installed (server protocol suppressed).');
  } else if (r.reason !== 'use-gather-method-missing') {
    log.warn('gather use-toggle intercept failed: %s', r.reason);
  }
}

/**
 * 开关本地生效回调：写入本地数据（持久化），不触发面板刷新（开关由游戏自身的
 * InitView 读 useGatherMarch，当前面板已由点击自身翻转）。
 * @param {number} v 0/1
 */
function onUseGatherLocal(v) {
  if (!aliveFn()) return;
  localData = localData || { slots: [], savedAt: 0 };
  localData.useGather = Number(v) ? 1 : 0;
  localData.savedAt = Date.now();
  storage.data.set(STORE_KEY, localData).catch(function (err) {
    log.warn('gather use-toggle persist failed: %s', err && err.message);
  });
  log.info('gather use-toggle persisted: %d.', localData.useGather);
}

/**
 * 确保「编队类型图标」保存拦截在位（幂等）。签名实证：requestSavePreMarchIcon(type,index,icon)
 * 三个字符串实参；采集（"1"）本地生效，战斗原样透传。
 */
function ensureIconIntercept() {
  if (iconRestore) return;
  var r = gatherPreset.interceptIcon(onIconLocal);
  if (r.ok) {
    iconRestore = r.restore;
    log.info('gather preset icon intercept installed (type="1" goes local).');
  } else if (r.reason !== 'icon-method-missing') {
    log.warn('gather icon intercept failed: %s', r.reason);
  }
}

/**
 * 图标本地生效回调：写入本地存储 + 游戏数据对象。
 * @param {number} index 槽位索引
 * @param {number} icon 图标 id
 */
function onIconLocal(index, icon) {
  if (!aliveFn()) return;
  localData = localData || { slots: [], savedAt: 0 };
  var slots = localData.slots || [];
  while (slots.length <= index) slots.push(null);
  if (slots[index]) {
    slots[index] = Object.assign({}, slots[index], { icon: icon });
    localData.slots = slots;
    localData.savedAt = Date.now();
    storage.data.set(STORE_KEY, localData).catch(function (err) {
      log.warn('gather icon persist failed: %s', err && err.message);
    });
  }
  gatherPreset.setSlotIcon(index, icon);
  // 图标是本地写的，刷新指纹避免下一轮巡检把它当漂移又回放掉
  lastAppliedSig = gameDataSig();
  // 图标变化后刷新面板（tagCmp 由 UpdateItem 重读 slot.icon）
  var comp = panelComp || findPanelComp();
  if (comp) refreshPanel(comp);
  log.info('gather preset icon saved locally: index=%d icon=%d.', index, icon);
}

/**
 * 采集保存旁路回调：请求体落本地存储 + 回放 UI + 成功表现。
 * @param {number} type 预设类型（1=采集）
 * @param {object} body 保存请求体 {index, armyInfo, heroIds, formation, formationV2…}
 * @param {object} [panelItem] 保存发起方（PresetMarchItem 组件）
 * @param {function} [closeCb] 游戏原成功回调（关面板）
 */
function onGatherSaveRequest(type, body, panelItem, closeCb) {
  var item = normalizeSaveBody(body);
  if (!item) {
    log.warn('gather save body malformed, dropped.');
    return;
  }
  if (!aliveFn()) {
    // 暂停时拦截随 pause() 一起还原，此路径仅防御性兜底（正常不可达）
    log.debug('gather save received while paused, dropped.');
    return;
  }
  // 与游戏原生同口径：一个兵都没选时 tips march_queue_presets_007，不存也不关面板
  if (!hasAnyArmy(item)) {
    var tip = l10n.text('march_queue_presets_007');
    if (!ui.toast(tip || '请至少选择一名士兵')) {
      log.debug('native toast unavailable, empty-save tip skipped.');
    }
    log.info('gather save rejected locally: no army selected.');
    return;
  }
  // 先并入本地数据（以 index 定位），再落盘
  var slots = (localData && localData.slots ? localData.slots : []).slice();
  while (slots.length <= item.index) slots.push(null);
  slots[item.index] = item;
  saveLocal(slots);
  // 回放当前保存项到游戏数据对象（同槽位替换），让面板与 auto-farm 立即可读
  var fresh = applyAndTrack();
  log.info(
    'gather preset saved locally: index=%d armys=%d heroes=%d (slots total=%d, applied=%d).',
    item.index,
    (item.armyInfo || []).length,
    (item.heroIds || []).length,
    slots.length,
    fresh,
  );
  // 保存后立即刷新面板（内容已变化，不必等下一轮巡检）
  var comp = panelComp || findPanelComp();
  if (comp) refreshPanel(comp);
  emulateSaveSuccess(closeCb);
}

/**
 * 面板指纹（槽位数 + 每槽兵/英雄摘要 + 页签态）：内容变化才触发 UpdateView，
 * 避免每轮刷新刷游戏 BI 打点；保存后槽位内容变化即被捕获（修复「保存后面板不刷新」）。
 * @param {object} comp PresetMarchNode 组件
 * @returns {string}
 */
function panelFingerprint(comp) {
  try {
    var snap = gatherPreset.snapshot();
    var sig = snap
      .map(function (s) {
        return s.armys + '.' + s.heroes;
      })
      .join(',');
    return (
      snap.length +
      '|' +
      sig +
      '|' +
      (comp.tabNode && comp.tabNode.active ? 1 : 0) +
      '|' +
      (comp._presetType | 0)
    );
  } catch (e) {
    return '?';
  }
}

/**
 * 周期巡检：补丁自愈 + 槽位补齐 + 面板状态变化时刷新。
 * @returns {number} 下次间隔毫秒
 */
function tick() {
  if (!aliveFn()) return 0;
  ensureGate();
  ensureSaveIntercept();
  ensureUseIntercept();
  ensureIconIntercept();
  // 服务器推送（PushPresetMarchData → updatePresetMarchData 整体重置列表）或面板重建后，
  // 游戏数据指纹会变；检测到漂移即重放本地托管数据与开关值。
  if (gatherPreset.data() && gameDataSig() !== lastAppliedSig) {
    log.info('gather preset data drift detected, replaying local presets.');
    applyAndTrack();
    lastPanelFp = '';
  }
  var comp = findPanelComp();
  panelComp = comp;
  if (comp) {
    gatherPreset.inject();
    var fp = panelFingerprint(comp);
    if (fp !== lastPanelFp) {
      lastPanelFp = fp;
      refreshPanel(comp);
    }
  } else {
    lastPanelFp = '';
  }
  return SCAN_INTERVAL_MS;
}

/**
 * 安装：网络底座非必需（本 feat 不发包），但 storage 与 ACL 必须可用。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (!gatherPreset.controller()) {
    log.warn('install failed: PresetMarchController unavailable.');
    return false;
  }
  ensureGate();
  ensureSaveIntercept();
  ensureUseIntercept();
  ensureIconIntercept();
  loadPromise = loadLocal();
  log.info('installed.');
  return true;
}

/**
 * 激活：回放本地数据 + 起巡检。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  lastPanelFp = '';
  panelComp = null;
  var start = function () {
    if (!aliveFn()) return;
    applyAndTrack();
    ensureGate();
    ensureSaveIntercept();
    ensureUseIntercept();
    ensureIconIntercept();
    var comp = findPanelComp();
    if (comp) refreshPanel(comp);
    scanTimer = ctx.setInterval(tick, SCAN_INTERVAL_MS);
  };
  var wait = loadPromise || loadLocal();
  loadPromise = wait;
  wait.then(start).catch(function (err) {
    log.warn('run init failed: %s', err && err.message);
  });
  log.info('started (gather presets locally hosted).');
}

/**
 * 暂停：还原原型补丁与保存拦截，面板恢复游戏原生表现。
 */
function pause() {
  if (scanTimer >= 0 && ctxRef) {
    ctxRef.clearInterval(scanTimer);
  }
  scanTimer = -1;
  if (gateRestore) {
    try {
      gateRestore();
    } catch (e) {
      log.debug('gate restore failed: %s', e && e.message);
    }
    gateRestore = null;
  }
  gatePatched = false;
  if (saveRestore) {
    try {
      saveRestore();
    } catch (e) {
      log.debug('save intercept restore failed: %s', e && e.message);
    }
    saveRestore = null;
  }
  if (useRestore) {
    try {
      useRestore();
    } catch (e) {
      log.debug('use-toggle intercept restore failed: %s', e && e.message);
    }
    useRestore = null;
  }
  if (iconRestore) {
    try {
      iconRestore();
    } catch (e) {
      log.debug('icon intercept restore failed: %s', e && e.message);
    }
    iconRestore = null;
  }
  // 尽力刷新仍开着的面板，让页签回到门控态（原生需要重开面板才完全复原，属预期）
  if (panelComp) refreshPanel(panelComp);
  panelComp = null;
  log.info('paused.');
}

/** @type {number} 巡检定时器句柄（ctx 托管） */
var scanTimer = -1;

reactor.register({
  id: 'gatherPreset',
  label: '采集编队解锁',
  storageKey: 'pocketcc.feat.gatherPreset',
  symbols: ['gatherPreset'],
  // 世界地图也能开战争大厅（实测 2026-12-13：世界中保存编队面板无采集页签，根因是只声明了 base）。
  // 纯 UI/本地数据能力（不发任何协议），不声明 kinds = 各图通用（含跨服图）；秘境（pab）由框架隔离规则自动拦下。
  places: ['base', 'world'],
  // 战斗模式下同样没有理由下线——否则切战斗态时页签凭空消失
  offInCombat: false,
  // 默认启用、面板无入口（core/menu.js 不再登记）：采集编队解锁对所有账号一视同仁，
  // 不需要用户选择；旧档被关掉的由 migrate 拉起（面板已无开关，留 false 等于永久失效）。
  version: 2,
  migrate: function (c) {
    var out = Object.assign({}, c);
    out.enabled = true;
    return out;
  },
  defaults: { enabled: true },
  toModuleCfg: function (c) {
    return { enabled: !!(c && c.enabled) };
  },
  install: install,
  run: run,
  pause: pause,
});

export { tick as tickForTest, onGatherSaveRequest as onGatherSaveForTest, ensureGate as ensureGateForTest, pause as pauseForTest };
/** 单测专用：发起本地数据回读。 */
export function loadLocalForTest() {
  loadPromise = loadLocal();
  return loadPromise;
}
/** 单测专用：模拟激活态（aliveFn 读 ctx.alive()）。 */
export function setAliveForTest(alive) {
  ctxRef = { alive: function () { return !!alive; }, setInterval: function () { return -1; }, clearInterval: function () {} };
}
/** 单测专用：复位内存态。 */
export function resetForTest() {
  gatePatched = false;
  gateRestore = null;
  saveRestore = null;
  useRestore = null;
  iconRestore = null;
  localData = null;
  loadPromise = null;
  lastPanelFp = '';
  lastAppliedSig = '';
  panelComp = null;
  scanTimer = -1;
}
