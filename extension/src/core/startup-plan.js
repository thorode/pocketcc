// 开机自启开标签的判定（纯函数，可离线单测）。
// 目标：只开「勾选 ∩ 库内 ∩ 未被现有标签占用」的账号；只要存在归属未知的游戏标签，就整体不开——
// 重复打开同一账号 = 两个标签用同一 token 并发登录 = 互踢，所以这里宁可本次不自动开。
// 标签归属探测与 tabs.create 等 I/O 全在 background.js，本文件只留判据。

/** @type {number} 启动等待下限（秒）：Chrome 允许 30s，但留给「继续上次会话」恢复标签 boot 太紧 */
export const STARTUP_DELAY_MIN_SEC = 60;
/** @type {number} 启动等待上限（秒）：够覆盖慢机器/会话恢复，又不至于等到忘了 */
export const STARTUP_DELAY_MAX_SEC = 1800;
/** @type {number} 缺省启动等待（秒）：兼顾会话恢复标签落地与「尽快打开」 */
export const STARTUP_DELAY_DEFAULT_SEC = 60;

/**
 * 归一启动等待秒数：非数字回默认，clamp 到 [60,1800] 并取整。
 * @param {unknown} v STARTUP_KEY.delaySec 原值
 * @returns {number}
 */
export function normalizeStartupDelaySec(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return STARTUP_DELAY_DEFAULT_SEC;
  return Math.min(STARTUP_DELAY_MAX_SEC, Math.max(STARTUP_DELAY_MIN_SEC, Math.round(n)));
}

/**
 * 从 STARTUP_KEY 的存储值取全部自启设置：勾选集合 + 启动等待 + 是否固定标签。
 * 旧值只有 `uids` 时按默认 60 秒、固定标签（历史行为）读；脏值按默认。
 * @param {unknown} sp chrome.storage.local 里 STARTUP_KEY 的值，形如 { uids:string[], delaySec?:number, pinned?:boolean }
 * @returns {{uids:Set<string>, delaySec:number, pinned:boolean}}
 */
export function startupPrefsOf(sp) {
  return {
    uids: wantedUidsOf(sp),
    delaySec: normalizeStartupDelaySec(sp && sp.delaySec),
    pinned: !(sp && sp.pinned === false),
  };
}

/**
 * 从 STARTUP_KEY 的存储值取勾选的 uid 集合（非法项直接丢弃）
 * @param {unknown} sp chrome.storage.local 里 STARTUP_KEY 的值，形如 { uids:string[] }
 * @returns {Set<string>}
 */
export function wantedUidsOf(sp) {
  const list = sp && Array.isArray(sp.uids) ? sp.uids : [];
  return new Set(list.map(String).filter((u) => /^\d+$/.test(u)));
}

/**
 * 计算本次要打开的账号
 * @param {object} p 判定输入
 * @param {Set<string>} p.wanted 勾选的 uid 集合
 * @param {Record<string, {lastLoginTime?: unknown}>} p.entries 账号库
 * @param {Set<string>} p.openUids 已被现有标签确认占用的 uid
 * @param {number} p.unknownTabs 归属未知的游戏标签数量
 * @returns {{open: string[], blocked: boolean}} open 按 lastLoginTime 从新到旧排序；blocked=因存在未知归属标签而整体不开
 */
export function planStartupOpen({ wanted, entries, openUids, unknownTabs }) {
  if (!wanted || !wanted.size) return { open: [], blocked: false };
  const candidates = [...wanted].filter((uid) => entries && entries[uid]);
  if (!candidates.length) return { open: [], blocked: false };
  if (unknownTabs > 0) return { open: [], blocked: true };
  const open = candidates
    .filter((uid) => !openUids.has(uid))
    .sort(
      (a, b) =>
        Number((entries[b] && entries[b].lastLoginTime) || 0) -
        Number((entries[a] && entries[a].lastLoginTime) || 0),
    );
  return { open, blocked: false };
}
