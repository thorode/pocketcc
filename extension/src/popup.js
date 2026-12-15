// 扩展弹出页（工具栏 action popup）——多账号的唯一管理入口：账号库、捕获、打开、删除、重命名、导入导出。
// 为什么放 popup：菜单面板要主城就绪 mountUI 后可见（boot.js 时序），而「导入凭证 / 换账号」恰恰发生在
// 尚未登录时（换机/清缓存/新浏览器），popup 入口不受登录态约束，随时可点。
//
// 分工（远程体零感知）：
//   账号库 chrome.storage.local（CRED_KEY）由本页增删改（登录成功回写由 auto-login 只刷新 token）；
//   page-boot 在 document_start 按 URL ?uid= 预置 token；远程体的 auto-login 照旧无条件重放 localStorage，
//   不知道多账号存在。
//   本页经 chrome.scripting 注函数到游戏 tab 的 MAIN world 读 token / 探测 UID（注入函数自包含、不 import 本包符号）。
//
// 合规红线：凭证 = 账号登录权限，只做本地读写与剪贴板，零网络外发；token 原文不进日志/状态文案。
import { CRED_KEY, CRED_SCHEMA, GAME_HOME, LOGIN_PARAM, STARTUP_KEY } from './core/constants.js';
import {
  normalizeStartupDelaySec,
  STARTUP_DELAY_DEFAULT_SEC,
  startupPrefsOf,
} from './core/startup-plan.js';
import {
  accountFileName,
  dbFileName,
  defaultName,
  formatLastLogin,
  listAccounts,
  mergeRecords,
  NAME_MAX,
  normalizeDoc,
  normalizeRecord,
  parseImport,
  parseToken,
  sanitizeName,
  serializeAccount,
} from './core/accounts-io.js';

/** @type {string} 游戏页匹配模式（与 manifest content_scripts 同源；仅作 chrome.tabs.query 的 URL 过滤兜底） */
const GAME_URL_PATTERN = 'https://warh5.rivergame.net/*';

/** 登录模式 URL：带 pcc_login=1 让 auto-login 跳过 token 回放、停在游戏自身扫码登录界面 */
const GAME_LOGIN = GAME_HOME + '?' + LOGIN_PARAM + '=1';

/**
 * 注入入口（MAIN world 执行）：读取当前登录凭证与 DataCenter UID（自包含，不引用本包闭包）。
 * token 优先取 loginFlowArgs.serverInfoToken（角色级），退回 app_serverToken，再扫同形别名键。
 * @returns {{token: string|null, liveUid: string|null, source: string}}
 */
function captureMain() {
  var out = { token: null, liveUid: null, source: '' };
  var read = function (key) {
    var v = localStorage.getItem('topwar_' + key);
    if (v == null) return null;
    try {
      var inner = JSON.parse(v);
      return typeof inner === 'string' ? inner : inner;
    } catch (e) {
      return v;
    }
  };
  var flow = read('app_loginFlowArgs');
  if (
    flow &&
    typeof flow === 'object' &&
    typeof flow.serverInfoToken === 'string' &&
    flow.serverInfoToken
  ) {
    out.token = flow.serverInfoToken;
    out.source = 'loginFlowArgs';
  }
  if (!out.token) {
    var t = read('app_serverToken');
    if (typeof t === 'string' && t) {
      out.token = t;
      out.source = 'serverToken';
    }
  }
  if (!out.token) {
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (!k || k === 'topwar_app_serverToken' || !/^topwar_.+serverToken$/i.test(k)) continue;
      var raw = localStorage.getItem(k);
      if (!raw) continue;
      var tv = raw;
      try {
        var inner2 = JSON.parse(raw);
        if (typeof inner2 === 'string') tv = inner2;
      } catch (e) {
        // 非 JSON 落盘：原样使用
      }
      if (typeof tv === 'string' && tv) {
        out.token = tv;
        out.source = k;
        break;
      }
    }
  }
  try {
    if (typeof __require === 'function') {
      var dc = __require('DataCenter');
      var u = dc && dc.DATA && dc.DATA.UserData && dc.DATA.UserData.UID;
      if (u) out.liveUid = String(u);
    }
  } catch (e) {
    // 游戏模块未就绪：liveUid 留空，token 自述仍可用
  }
  return out;
}

/**
 * 注入入口（MAIN world 执行）：把本标签的账号归属写进会话记忆，
 * 供刷新后 page-boot 预置 token（游戏登录后可能已把 URL 上的 ?uid= 清掉）。
 * @param {string} uid 账号 uid
 * @returns {void}
 */
function rememberUidMain(uid) {
  try {
    sessionStorage.setItem('pocketcc.tabUid', uid);
  } catch (e) {
    // 存储被禁用时忽略
  }
}

/**
 * 注入入口（MAIN world 执行）：读取本标签的账号归属（URL uid + 会话记忆），
 * 供列表判断该账号是否已有打开的标签页。
 * @returns {{url: string, mem: string}}
 */
function tabOwnerMain() {
  var out = { url: '', mem: '' };
  try {
    out.url = new URL(location.href).searchParams.get('uid') || '';
  } catch (e) {
    // URL 不可解析时按无 uid
  }
  try {
    out.mem = sessionStorage.getItem('pocketcc.tabUid') || '';
  } catch (e) {
    // 存储被禁用时按无记忆
  }
  return out;
}

/**
 * 判断一个 URL 是否游戏页
 * @param {string|undefined} url tab URL（host 权限下可读）
 * @returns {boolean}
 */
function isGameUrl(url) {
  return !!url && url.startsWith('https://warh5.rivergame.net/');
}

/**
 * 是否真正的游戏页：同 host 不够，还须在 /webgame/ 路径下（站点根不是游戏页）
 * @param {string|undefined} url tab URL
 * @returns {boolean}
 */
function isGamePageUrl(url) {
  return !!url && url.startsWith('https://warh5.rivergame.net/webgame/');
}

/**
 * 从 URL 取 uid 参数（解析失败返回空串）
 * @param {string|undefined} url tab URL
 * @returns {string}
 */
function getUidFromUrl(url) {
  try {
    return new URL(url || '').searchParams.get('uid') || '';
  } catch (e) {
    return '';
  }
}

/**
 * 当前窗口的活动 tab
 * @returns {Promise<chrome.Tabs.Tab|null>}
 */
async function getActiveTab() {
  try {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    return t || null;
  } catch (e) {
    return null;
  }
}

/**
 * 全部游戏 tab（host 权限覆盖 warh5，可跨窗口查询）
 * @returns {Promise<chrome.Tabs.Tab[]>}
 */
async function listGameTabs() {
  try {
    return await chrome.tabs.query({ url: GAME_URL_PATTERN });
  } catch (e) {
    return [];
  }
}

/**
 * 找可操作的游戏 tab：当前窗口活动游戏页优先，否则任一已加载完成的游戏页。
 * @returns {Promise<chrome.Tabs.Tab|null>}
 */
async function findGameTab() {
  const active = await getActiveTab();
  if (active && isGameUrl(active.url || active.pendingUrl)) return active;
  const tabs = await listGameTabs();
  return tabs.find((t) => t.status === 'complete') || tabs[0] || null;
}

/**
 * 在游戏 tab 的 MAIN world 注入执行一个自包含函数
 * @param {number} tabId 目标 tab
 * @param {Function} func 注入函数（不得引用本包闭包符号）
 * @param {unknown[]} [args] 注入参数（可序列化值）
 * @returns {Promise<unknown>} 函数返回值
 */
async function inject(tabId, func, args) {
  const [r] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func,
    args: args || [],
  });
  return r && r.result;
}

/* ===== 库读写与界面状态 ===== */

/** @type {{v: number, entries: Record<string, object>}} 内存中的账号库（popup 是唯一写者） */
let doc = normalizeDoc(null);

/** @type {chrome.Tabs.Tab|null} 本次探测选中的游戏 tab（打开账号时复用其 origin/pathname） */
let activeGameTab = null;

/** @type {string} 当前活动/捕获账号 uid（列表「当前」徽标） */
let currentUid = '';

/** @type {Map<string, number>} uid → 已打开该账号的游戏标签 id（决定行按钮是「打开标签页」还是「打开新标签」） */
let tabsByUid = new Map();

/** @type {string} 正在行内重命名的 uid */
let editingUid = '';

/** @type {string} 等待二次确认删除的 uid */
let pendingDeleteUid = '';

/** @type {number} 二次确认自动回退定时器 */
let deleteTimer = 0;

/** @type {Set<string>} 开机自动打开的账号 UID 集合（STARTUP_KEY.uids，UI 勾选状态的内存镜像） */
let startupUids = new Set();

/** @type {number} 启动后等待秒数（STARTUP_KEY.delaySec） */
let startupDelaySec = STARTUP_DELAY_DEFAULT_SEC;

/** @type {boolean} 自启标签是否固定（STARTUP_KEY.pinned；true=只占图标位、后台保活） */
let startupPinned = true;

/** @type {number} 「已保存」提示的回退定时器 */
let startupFlashTimer = 0;

/**
 * 从 chrome.storage.local 读账号库（读失败返回空库，不阻塞界面）
 * @returns {Promise<{v: number, entries: Record<string, object>}>}
 */
async function loadDoc() {
  try {
    const got = await chrome.storage.local.get(CRED_KEY);
    return normalizeDoc(got[CRED_KEY]);
  } catch (e) {
    return normalizeDoc(null);
  }
}

/**
 * 写账号库（popup 的整库写入口；登录成功回写走 auto-login 的单记录更新）
 * @param {{v: number, entries: Record<string, object>}} next 新库
 * @returns {Promise<void>}
 */
async function saveDoc(next) {
  await chrome.storage.local.set({ [CRED_KEY]: next });
}

/**
 * 读「开机自启」设置：勾选集合 + 启动等待 + 固定标签；缺省/脏值回默认。
 * @returns {Promise<{uids:Set<string>, delaySec:number, pinned:boolean}>}
 */
async function loadStartupPrefs() {
  try {
    const got = await chrome.storage.local.get(STARTUP_KEY);
    return startupPrefsOf(got && got[STARTUP_KEY]);
  } catch (e) {
    return startupPrefsOf(null);
  }
}

/** 写「开机自启」设置（background 在 chrome.runtime.onStartup 后读取） */
async function saveStartupPrefs() {
  await chrome.storage.local.set({
    [STARTUP_KEY]: {
      uids: Array.from(startupUids),
      delaySec: startupDelaySec,
      pinned: startupPinned,
    },
  });
}

/** 秒数 → 展示文案（30 秒 / 1 分钟） */
function startupDelayLabel(sec) {
  return sec < 60 ? sec + ' 秒' : Math.round(sec / 60) + ' 分钟';
}

/** 按当前状态刷新设置条：已选计数 + 默认摘要 */
function renderStartupSummary() {
  const count = document.getElementById('startup-count');
  const save = document.getElementById('startup-save');
  if (!count || !save) return;
  const n = startupUids.size;
  count.textContent = n ? '已选 ' + n + ' 个' : '未选择账号';
  save.textContent = n
    ? '下次浏览器启动生效 · 启动后 ' + startupDelayLabel(startupDelaySec) + ' 打开 ' + n + ' 个账号'
    : '下次浏览器启动生效 · 当前未选择一个账号';
}

/** 固定标签的 hover 提示：按当前开关解释保活差异 */
function renderStartupPinHint() {
  const label = document.getElementById('startup-pin-label');
  if (!label) return;
  label.title = startupPinned
    ? '固定标签：只显示图标、常驻最左，避免后台被冻结或丢弃'
    : '普通标签：显示标题，后台可能被冻结或丢弃导致掉线';
}

/** 闪现「已保存」后回到默认摘要 */
function flashStartupSaved(msg) {
  const save = document.getElementById('startup-save');
  if (!save) return;
  clearTimeout(startupFlashTimer);
  save.textContent = '已保存：' + msg;
  save.classList.add('ok');
  startupFlashTimer = setTimeout(() => {
    save.classList.remove('ok');
    renderStartupSummary();
  }, 1600);
}

/** 把内存中的自启设置同步到设置条（初始化后调用；存储里的非预设值补一个选项避免空选） */
function syncStartupControls() {
  const sel = document.getElementById('startup-delay');
  if (sel) {
    if (!Array.prototype.some.call(sel.options, (o) => o.value === String(startupDelaySec))) {
      const opt = document.createElement('option');
      opt.value = String(startupDelaySec);
      opt.textContent = startupDelayLabel(startupDelaySec);
      sel.appendChild(opt);
    }
    sel.value = String(startupDelaySec);
  }
  const pin = document.getElementById('startup-pinned');
  if (pin) pin.checked = startupPinned;
  renderStartupPinHint();
  renderStartupSummary();
}

/** 自启设置变更后统一落盘 + 反馈 */
function saveStartupPrefsWithFlash(msg) {
  saveStartupPrefs()
    .then(() => flashStartupSaved(msg))
    .catch((e) => setStatus('自启设置保存失败：' + String((e && e.message) || e), true));
}

/**
 * 勾选/取消某账号的开机自动打开，并即时落盘
 * @param {string} uid 账号 UID
 * @param {boolean} on 是否勾选
 * @returns {void}
 */
function toggleStartupUid(uid, on) {
  if (on) startupUids.add(uid);
  else startupUids.delete(uid);
  renderStartupSummary();
  saveStartupPrefsWithFlash('已选 ' + startupUids.size + ' 个账号');
}

/**
 * 创建元素并附类名
 * @param {string} tag 标签名
 * @param {string} [cls] 类名
 * @returns {HTMLElement}
 */
function el(tag, cls) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  return n;
}

/**
 * 主屏状态行（纯文本，warn=异常色）
 * @param {string} msg 文案
 * @param {boolean} [warn] 是否警示态
 * @returns {void}
 */
function setStatus(msg, warn) {
  const e = document.getElementById('status');
  e.textContent = msg;
  e.className = 'status' + (warn ? ' warn' : '');
}

/**
 * 主屏状态行（已登录态：名字高亮）
 * @param {string} prefix 前缀（当前页/后台标签）
 * @param {string} name 备注名
 * @param {string} [note] 追加说明
 * @returns {void}
 */
function setStatusLoggedIn(prefix, name, note) {
  const e = document.getElementById('status');
  e.textContent = prefix;
  const s = el('span', 'ok');
  s.textContent = name;
  e.appendChild(s);
  e.appendChild(document.createTextNode(' · 已登录' + (note || '')));
  e.className = 'status';
}

/**
 * 导入屏结果行
 * @param {string} msg 文案（空串隐藏）
 * @param {boolean} ok 成功态着色
 * @returns {void}
 */
function showResult(msg, ok) {
  const e = document.getElementById('result');
  e.textContent = msg;
  e.className = 'result' + (ok ? '' : ' err');
}

/**
 * 两屏切换（push 式，不做平级 TAB）
 * @param {'screen-list'|'screen-import'} id 目标屏
 * @returns {void}
 */
function showScreen(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === id));
}

/* ===== 渲染 ===== */

/** 重绘列表、空态与工具条可用态 */
function render() {
  const list = document.getElementById('list');
  list.textContent = '';
  const accounts = listAccounts(doc);
  // 当前账号置顶（只影响展示顺序，不改库存序）；sort 稳定，其余仍按上次登录时间倒序
  accounts.sort((a, b) => Number(a.uid !== currentUid) - Number(b.uid !== currentUid));
  if (accounts.length) {
    for (const rec of accounts) list.appendChild(buildRow(rec));
  } else {
    list.appendChild(buildEmpty());
  }
  document.getElementById('btn-export-all').disabled = !accounts.length;
}

/**
 * 空态卡片：还没有任何账号
 * @returns {HTMLElement}
 */
function buildEmpty() {
  const box = el('div', 'empty');
  const ico = el('div', 'empty-ico');
  ico.textContent = '+';
  const title = el('div', 'empty-t');
  title.textContent = '还没有任何账号';
  const sub = el('div', 'empty-s');
  sub.textContent =
    '点击上方「打开游戏页登录」打开游戏，登录后回到本窗口会自动记录；也可以从下方「导入账号…」恢复旧凭证。';
  box.append(ico, title, sub);
  return box;
}

/**
 * 单条账号行：状态点 / 可编辑名称 / 上次时间 / 当前徽标 / 行内操作
 * @param {object} rec 库记录
 * @returns {HTMLElement}
 */
function buildRow(rec) {
  const isCurrent = rec.uid === currentUid;
  const isOnline = !isCurrent && tabsByUid.has(rec.uid);
  let cls = 'acct';
  if (isCurrent) cls += ' cur';
  else if (isOnline) cls += ' on';
  const row = el('div', cls);
  const top = el('div', 'acct-top');
  const dot = el('span', 'dot');
  const who = el('div', 'who' + (editingUid === rec.uid ? ' editing' : ''));
  const name = el('div', 'name');
  name.textContent = rec.name;
  const pen = el('span', 'pen');
  pen.textContent = '✎';
  name.appendChild(pen);
  const meta = el('div', 'meta');
  const last = formatLastLogin(rec.lastLoginTime);
  meta.textContent = last ? '上次 ' + last : '暂未记录登录时间';

  // 行内重命名：Enter/✓ 保存，Esc/✕ 取消，失焦保存
  const editRow = el('div', 'edit-row');
  const input = el('input');
  input.type = 'text';
  input.maxLength = NAME_MAX;
  input.value = rec.name;
  const okBtn = el('button', 'primary');
  okBtn.textContent = '✓';
  const cancelBtn = el('button', 'ghost');
  cancelBtn.textContent = '✕';
  editRow.append(input, okBtn, cancelBtn);
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    commitEdit(rec.uid, input.value);
  };
  const cancel = () => {
    if (done) return;
    done = true;
    editingUid = '';
    render();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') cancel();
  });
  input.addEventListener('blur', () => {
    if (!done) commit();
  });
  okBtn.addEventListener('mousedown', (e) => e.preventDefault());
  okBtn.addEventListener('click', commit);
  cancelBtn.addEventListener('mousedown', (e) => e.preventDefault());
  cancelBtn.addEventListener('click', cancel);

  who.append(name, meta, editRow);
  who.addEventListener('click', (e) => {
    // ✓/✕ 的 click 会先 commit/cancel 并 render（editingUid 已清空），这次点击还会冒泡到旧节点；
    // 不拦住就会在保存后再建一次编辑态，表现为「点了 ✓ 但界面没反应」
    if (e.target instanceof Element && e.target.closest('.edit-row')) return;
    if (editingUid === rec.uid) return;
    editingUid = rec.uid;
    render();
    const i = document.querySelector('.who.editing input');
    if (i) {
      i.focus();
      i.select();
    }
  });

  top.append(dot, who);
  if (isCurrent) {
    const badge = el('span', 'badge');
    badge.textContent = '当前';
    top.appendChild(badge);
  } else if (isOnline) {
    // 在线 = 已有打开的游戏标签（归属可识别），判据与行按钮「打开标签页」同源；
    // 标签停在登录页也算「占用中」，正是提醒用户不要重复打开的信号。
    // 徽标与「当前」同一套样式，仅文字不同
    const badge = el('span', 'badge');
    badge.textContent = '在线';
    top.appendChild(badge);
  }

  // 开机自启勾选：每个账号独立。勾上的号在下次浏览器启动时由 background 自动开标签；
  // 勾选即时落盘（不需要点保存），账号被删除时同步从集合里移除。
  const startup = el('label', 'startup');
  startup.title = '开机自动打开此账号';
  const startupCb = el('input');
  startupCb.type = 'checkbox';
  startupCb.checked = startupUids.has(rec.uid);
  startupCb.addEventListener('change', () => toggleStartupUid(rec.uid, startupCb.checked));
  const startupTxt = el('span');
  startupTxt.textContent = '自动启动';
  startup.append(startupCb, startupTxt);
  top.appendChild(startup);

  const acts = el('div', 'acts');
  const openTabId = tabsByUid.get(rec.uid);
  const openBtn = el('button', isCurrent ? 'primary refresh' : 'primary');
  let label = '打开新标签';
  if (isCurrent) label = '刷新当前标签';
  else if (openTabId != null) label = '打开标签页';
  openBtn.textContent = label;
  openBtn.addEventListener('click', () => {
    let run;
    if (isCurrent) run = refreshCurrentAccount(rec.uid);
    else if (openTabId != null) run = focusTab(openTabId);
    else run = openAccount(rec.uid);
    run.catch((e) => setStatus('操作失败：' + String((e && e.message) || e), true));
  });
  const exportBtn = el('button', 'ghost');
  exportBtn.textContent = '导出';
  exportBtn.addEventListener('click', () => {
    doExportAccount(rec).catch((e) =>
      setStatus('导出失败：' + String((e && e.message) || e), true),
    );
  });
  const delBtn = el('button', 'danger');
  delBtn.textContent = pendingDeleteUid === rec.uid ? '确认删除？' : '删除';
  delBtn.addEventListener('click', () => onDelete(rec));
  acts.append(openBtn, exportBtn, delBtn);

  row.append(top, acts);
  return row;
}

/**
 * 保存重命名（只改 name；uid/token/serverId/platform 只读）
 * @param {string} uid 账号 uid
 * @param {string} value 输入值
 * @returns {void}
 */
function commitEdit(uid, value) {
  const rec = doc.entries[uid];
  editingUid = '';
  if (rec) {
    rec.name = sanitizeName(value, uid);
    saveDoc(doc).catch(() => setStatus('保存名称失败，请重试。', true));
  }
  render();
}

/**
 * 删除（行内二次确认，3 秒回退；只删库条目，不动 tab 与 localStorage）
 * @param {object} rec 库记录
 * @returns {void}
 */
function onDelete(rec) {
  if (pendingDeleteUid === rec.uid) {
    pendingDeleteUid = '';
    clearTimeout(deleteTimer);
    delete doc.entries[rec.uid];
    // 账号库先落盘，成功后再清自启集合：反过来会在 saveDoc 失败时留下「账号还在、自启已删」的不一致。
    // 两步失败的文案分开：自启集合没清掉不影响账号已删除的事实，不能报「删除失败」误导用户重试。
    saveDoc(doc)
      .then(() => {
        if (!startupUids.delete(rec.uid)) return;
        renderStartupSummary();
        saveStartupPrefs().catch(() => setStatus('自启设置保存失败，请重试。', true));
      })
      .catch(() => setStatus('删除失败，请重试。', true));
    setStatus(`已删除「${rec.name}」。`);
    render();
    return;
  }
  pendingDeleteUid = rec.uid;
  clearTimeout(deleteTimer);
  deleteTimer = setTimeout(() => {
    pendingDeleteUid = '';
    render();
  }, 3000);
  render();
}

/* ===== 打开 / 导出 ===== */

/**
 * 从 tab URL 取「游戏入口基址」：只认游戏页路径（/webgame/...）；
 * 根路径或其它路径一律回退 GAME_HOME——否则会拼出 https://host/?uid=...，
 * 打到站点根而不是游戏页，游戏根本加载不了。
 * @param {string|undefined} url tab URL
 * @returns {string} origin+pathname
 */
function gameBase(url) {
  try {
    const u = new URL(url || GAME_HOME);
    if (!u.pathname.includes('/webgame/')) return GAME_HOME;
    return u.origin + u.pathname;
  } catch (e) {
    return GAME_HOME;
  }
}

/**
 * 打开账号：新标签带 ?uid=，token 由 page-boot 在加载期预置（不写 localStorage，零竞态）
 * @param {string} uid 账号 uid
 * @returns {Promise<void>}
 */
async function openAccount(uid) {
  const tab = activeGameTab || (await findGameTab());
  const base = gameBase(tab && (tab.url || tab.pendingUrl));
  const url = base + (base.includes('?') ? '&' : '?') + 'uid=' + encodeURIComponent(uid);
  await chrome.tabs.create({ url, active: true });
  window.close();
}

/**
 * 刷新当前账号所在的标签：同账号不能同时在线，再开新标签等于自己踢自己；
 * 刷新前先写入标签归属记忆，保证刷新后仍按本账号预置 token（游戏可能已清掉 URL query）。
 * @param {string} uid 账号 uid
 * @returns {Promise<void>}
 */
async function refreshCurrentAccount(uid) {
  const tab = activeGameTab || (await findGameTab());
  if (!tab || tab.id == null) {
    await openAccount(uid);
    return;
  }
  try {
    await inject(tab.id, rememberUidMain, [uid]);
  } catch (e) {
    // 注入失败不阻断刷新：URL 上的 uid 或已有记忆仍可能生效
  }
  await chrome.tabs.reload(tab.id);
  await chrome.tabs.update(tab.id, { active: true });
  window.close();
}

/**
 * 激活已打开该账号的标签并切到前台（同账号不能同时在线，不能再开新标签）
 * @param {number} tabId 目标标签
 * @returns {Promise<void>}
 */
async function focusTab(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab && tab.windowId != null) {
    try {
      await chrome.windows.update(tab.windowId, { focused: true });
    } catch (e) {
      // 窗口已关闭等：激活成功已足够
    }
  }
  window.close();
}

/**
 * 打开游戏页（空态按钮）：当前已是游戏页 → 关 popup；有游戏 tab → 激活；否则新开裸 URL
 * @returns {Promise<void>}
 */
async function openGamePage() {
  const active = await getActiveTab();
  if (active && isGamePageUrl(active.url || active.pendingUrl)) {
    window.close();
    return;
  }
  const tabs = await listGameTabs();
  const page = tabs.find((t) => isGamePageUrl(t.url || t.pendingUrl));
  if (page) {
    await chrome.tabs.update(page.id, { active: true });
    window.close();
    return;
  }
  if (active && isGameUrl(active.url || active.pendingUrl)) {
    // 停在站点根的 tab：直接导航到游戏入口，不再重复开标签
    await chrome.tabs.update(active.id, { url: GAME_HOME });
    window.close();
    return;
  }
  await chrome.tabs.create({ url: GAME_HOME, active: true });
  window.close();
}

/**
 * 打开「新账号扫码登录」：新开标签到 GAME_LOGIN（带 pcc_login=1，跳过自动登录），让游戏停在自身扫码界面。
 * 不复用已登录的游戏标签（那是现有账号），确保能扫新号；入口固定用 GAME_HOME 而非活动标签的
 * gameBase——扫新号不应继承现有账号所在的路由。
 * @returns {Promise<void>}
 */
async function openLoginTab() {
  await chrome.tabs.create({ url: GAME_LOGIN, active: true });
  window.close();
}

/**
 * 保存文本：页面内下载 → 剪贴板 → 导入框手动复制（三级退化）。
 * 第一落点刻意不用 showSaveFilePicker：原生保存对话框会抢焦点，popup 这类失焦即销毁的上下文里
 * await 链会当场死亡——文件在用户确认时已被创建为 0 字节，createWritable/write/close 永远执行不到
 * （导入侧因此改用拖放，见 bindEvents 的 drop 段注释）。blob + <a download> 在点击栈内同步触发下载，
 * 之后由浏览器下载管理器接管，与 popup 生命周期无关；直落浏览器下载目录、文件名可预期
 * （取舍口径同面板设置备份 core/ui/wire.js 的 saveTextFile）。
 * @param {string} text 文件内容
 * @param {{name: string, mime?: string}} opts 保存参数
 * @returns {Promise<'file'|'clipboard'|'textarea'>} 实际落点
 */
async function saveText(text, opts) {
  const o = opts || {};
  try {
    const url = URL.createObjectURL(new Blob([text], { type: o.mime || 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = o.name || 'pocketcc-export.txt';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 立刻 revoke 会让部分浏览器来不及取走文件，留一拍再回收（同 wire.js 口径）
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return 'file';
  } catch (e) {
    // blob 下载触发失败（极端环境）：继续退化到剪贴板
  }
  try {
    await navigator.clipboard.writeText(text);
    return 'clipboard';
  } catch (e) {
    showScreen('screen-import');
    document.getElementById('paste').value = text;
    showResult('文件与剪贴板都不可用：内容已放入导入框，请手动复制保存。', false);
    return 'textarea';
  }
}

/**
 * 导出全部账号（v2 聚合 JSON）
 * @returns {Promise<void>}
 */
async function doExportAll() {
  const accounts = listAccounts(doc);
  if (!accounts.length) {
    setStatus('还没有账号可导出。', true);
    return;
  }
  const text = JSON.stringify({ v: CRED_SCHEMA, entries: doc.entries }, null, 2);
  try {
    const where = await saveText(text, { name: dbFileName(), mime: 'application/json' });
    if (where !== 'textarea') {
      setStatus(
        `已导出 ${accounts.length} 个账号（${where === 'file' ? '浏览器下载目录' : '剪贴板'}）。`,
      );
    }
  } catch (e) {
    setStatus('导出失败：' + String((e && e.message) || e), true);
  }
}

/**
 * 导出单个账号（旧脚本 .txt 字段布局；不再写冗余 token 别名，旧外部工具不再可用）
 * @param {object} rec 库记录
 * @returns {Promise<void>}
 */
async function doExportAccount(rec) {
  const text = JSON.stringify(serializeAccount(rec), null, 2);
  const where = await saveText(text, { name: accountFileName(rec.name), mime: 'text/plain' });
  if (where !== 'textarea') {
    setStatus(`已导出「${rec.name}」（${where === 'file' ? '浏览器下载目录' : '剪贴板'}）。`);
  }
}

/* ===== 探测与捕获 ===== */

/**
 * 打开 popup 时探测：活动/后台游戏 tab 的登录凭证 → 入库（token 自述 uid 为准）→ 状态行 → 列表。
 * @returns {Promise<void>}
 */
async function probe() {
  const tabs = await listGameTabs();
  const active = await getActiveTab();
  const activeIsGame = !!active && isGameUrl(active.url || active.pendingUrl);
  activeGameTab = activeIsGame
    ? active
    : tabs.find((t) => t.status === 'complete') || tabs[0] || null;
  currentUid = '';
  let newNote = '';

  if (activeGameTab) {
    let captured = null;
    try {
      captured = await inject(activeGameTab.id, captureMain, []);
    } catch (e) {
      // 注入失败（页面加载中/扩展刚更新）：本轮不捕获，状态行按未登录处理
    }
    if (captured && captured.token) {
      const p = parseToken(captured.token);
      if (!p.ok) {
        // 形态不合法（别家 token / 旧格式）：不猜 uid，等用户手动登录后再捕获
      } else if (captured.liveUid && captured.liveUid !== p.uid) {
        // 捕获瞬间换号：token 与页面 UID 不同源，宁可丢弃也不把 B 的 token 记到 A 名下
        console.warn(
          '[pocketcc popup] 捕获丢弃：token uid=%s 与 DataCenter uid=%s 不一致',
          p.uid,
          captured.liveUid,
        );
      } else {
        const isNew = !doc.entries[p.uid];
        const now = Date.now();
        // lastLoginTime 取 token 签发时刻（[4] 字段，真机实证）：无论何时捕获都稳定，
        // 不会因为「打开 popup 看一眼」把排序刷成当前时刻。
        const rec = normalizeRecord({
          uid: p.uid,
          serverInfoToken: captured.token,
          lastLoginTime: p.issuedAt || now,
          savedAt: now,
        });
        if (rec) {
          const old = doc.entries[rec.uid];
          if (old && old.name !== defaultName(old.uid)) rec.name = old.name;
          doc.entries[rec.uid] = rec;
          currentUid = rec.uid;
          try {
            await saveDoc(doc);
          } catch (e) {
            setStatus('账号库写入失败，请重试。', true);
          }
          // 无 URL uid 的标签（扫码登录入口/裸游戏页）补记归属：否则列表判不出「已开标签」，
          // 再点开就会开第二个同账号标签自踢
          if (!getUidFromUrl(activeGameTab.url || activeGameTab.pendingUrl)) {
            try {
              await inject(activeGameTab.id, rememberUidMain, [rec.uid]);
            } catch (e) {
              // 注入失败（页面加载中/扩展刚更新）：归属留待下次捕获补记
            }
          }
          if (isNew) newNote = '（新账号已加入列表）';
        }
      }
    }
    if (!currentUid) {
      const urlUid = getUidFromUrl(activeGameTab.url || activeGameTab.pendingUrl);
      if (urlUid && doc.entries[urlUid]) currentUid = urlUid;
    }
  }

  // 各游戏标签的账号归属（URL uid 优先、会话记忆兜底）：决定行按钮走「打开标签页」还是「打开新标签」
  tabsByUid = new Map();
  await Promise.all(
    tabs.map(async (t) => {
      if (t.id == null) return;
      let owner = null;
      try {
        owner = await inject(t.id, tabOwnerMain, []);
      } catch (e) {
        // 页面加载中/不可注入：用 URL 上的 uid 兜底
      }
      let uid = '';
      if (owner && /^\d+$/.test(owner.url)) uid = owner.url;
      else if (owner && /^\d+$/.test(owner.mem)) uid = owner.mem;
      if (!uid) {
        const fromUrl = getUidFromUrl(t.url || t.pendingUrl);
        if (/^\d+$/.test(fromUrl)) uid = fromUrl;
      }
      if (uid) tabsByUid.set(uid, t.id);
    }),
  );

  if (currentUid && doc.entries[currentUid]) {
    setStatusLoggedIn(
      activeIsGame ? '当前页：游戏页 · ' : '后台游戏标签 · ',
      doc.entries[currentUid].name,
      newNote,
    );
  } else if (activeIsGame) {
    setStatus('当前页：游戏页 · 未登录（登录后回到本窗口自动记录）', true);
  } else if (tabs.length) {
    setStatus(`当前页不是游戏页 · 已发现 ${tabs.length} 个游戏标签`, false);
  } else {
    setStatus('当前页不是游戏页 · 打开游戏页登录后自动记录', true);
  }
  render();
}

/* ===== 导入 ===== */

/**
 * 导入主流程：识别格式 → 合并入库（v2/旧脚本/扁平 token）
 * @param {string} text 文件/粘贴内容
 * @returns {Promise<void>}
 */
async function doImport(text) {
  showResult('', true);
  let r;
  try {
    r = parseImport(text);
  } catch (e) {
    showResult(String((e && e.message) || e), false);
    return;
  }
  if (!r.records.length) {
    showResult(
      r.kind === 'flat'
        ? '扁平 JSON 里的值解不出 UID（不是标准角色 token），无法入库。'
        : '没有可导入的账号记录。',
      false,
    );
    return;
  }
  const m = mergeRecords(doc, r.records);
  doc = m.doc;
  try {
    await saveDoc(doc);
  } catch (e) {
    showResult('写入账号库失败：' + String((e && e.message) || e), false);
    return;
  }
  let msg = `已导入 ${r.records.length} 条（新增 ${m.added} / 覆盖 ${m.updated}`;
  if (r.bad) msg += `，忽略 ${r.bad} 条非法记录`;
  msg += '）';
  if (r.corrected.length) msg += `；UID 已按 token 修正：${r.corrected.join('、')}`;
  showResult(msg + '。', true);
  render();
}

/* ===== 事件绑定与启动 ===== */

/**
 * 绑定全部事件：先绑定再探测，任何一步抛错都不能让按钮变成哑巴。
 * @returns {void}
 */
function bindEvents() {
  document
    .getElementById('btn-import')
    .addEventListener('click', () => showScreen('screen-import'));
  document.getElementById('btn-back').addEventListener('click', () => {
    showScreen('screen-list');
    probe().catch(() => {});
  });
  document.getElementById('btn-export-all').addEventListener('click', () => {
    doExportAll().catch((e) => setStatus('导出异常：' + String((e && e.message) || e), true));
  });
  document.getElementById('btn-import-paste').addEventListener('click', () => {
    const text = document.getElementById('paste').value;
    if (!text.trim()) {
      showResult('粘贴框为空。', false);
      return;
    }
    doImport(text).catch((e) => showResult('导入异常：' + String((e && e.message) || e), false));
  });
  document.getElementById('btn-open-game').addEventListener('click', () => {
    openGamePage().catch((e) =>
      showResult('打开游戏页失败：' + String((e && e.message) || e), false),
    );
  });
  // 常驻「打开游戏页登录」（列表上方，有/无账号都显示）→ 直达扫码登录界面
  document.getElementById('btn-login').addEventListener('click', () => {
    openLoginTab().catch((e) =>
      setStatus('打开登录页失败：' + String((e && e.message) || e), true),
    );
  });

  // 开机自启设置条：等待时长 / 固定标签，改完即落盘（下次浏览器启动生效）
  document.getElementById('startup-delay').addEventListener('change', (e) => {
    startupDelaySec = normalizeStartupDelaySec(e.target.value);
    renderStartupSummary();
    saveStartupPrefsWithFlash('启动后等待 ' + startupDelayLabel(startupDelaySec));
  });
  document.getElementById('startup-pinned').addEventListener('change', (e) => {
    startupPinned = e.target.checked;
    renderStartupPinHint();
    saveStartupPrefsWithFlash(startupPinned ? '打开后固定标签' : '打开后使用普通标签');
  });

  // 拖放导入：原生文件对话框会抢焦点导致 popup 被销毁，拖拽不弹任何原生窗，popup 全程存活。
  const dropEl = document.getElementById('drop');
  const pasteEl = document.getElementById('paste');
  const hiDrop = (on) => dropEl.classList.toggle('over', on);
  dropEl.addEventListener('dragenter', (e) => {
    e.preventDefault();
    hiDrop(true);
  });
  dropEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    hiDrop(true);
  });
  dropEl.addEventListener('dragleave', (e) => {
    e.preventDefault();
    hiDrop(false);
  });
  dropEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    hiDrop(false);
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) {
      showResult('没拖到文件。', false);
      return;
    }
    if (f.size > 1024 * 1024) {
      showResult('文件过大（>1MB），请确认是账号库导出文件。', false);
      return;
    }
    let text;
    try {
      text = await f.text();
    } catch (err) {
      showResult('读取文件失败：' + String((err && err.message) || err), false);
      return;
    }
    pasteEl.value = text;
    showResult('已把文件「' + f.name + '」载入粘贴框，点「导入粘贴内容」完成。', true);
  });
}

/** 初始化：页脚版本 → 事件 → 读库渲染 → 探测捕获 */
async function init() {
  document.getElementById('foot').textContent =
    `pocketcc v${chrome.runtime.getManifest().version} · 凭证仅本地保存，零外发 · 文件即凭证，请妥善保管`;
  bindEvents();
  const prefs = await loadStartupPrefs();
  startupUids = prefs.uids;
  startupDelaySec = prefs.delaySec;
  startupPinned = prefs.pinned;
  syncStartupControls();
  doc = await loadDoc();
  render();
  await probe();
}

init().catch((e) => {
  setStatus('初始化失败：' + String((e && e.message) || e), true);
});
