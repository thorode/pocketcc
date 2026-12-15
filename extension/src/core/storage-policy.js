// bridge 存储代理的键白名单：MAIN 只能读写「本扩展自己该碰」的键。
// 威胁面：游戏页脚本与远程体同处 MAIN world，postMessage 协议只靠 __ns/dir 约定，
// 任何页面脚本都能伪造 main->bridge 读走 chrome.storage.local 里的全局凭证库。
// 故按「UID 命名空间 + 明确列出的全局键」放行，其余一律拒绝；新增全局键须在此登记。
import { STORAGE_ROOT } from './constants.js';

/** @type {string} UID 命名空间前缀（`pocketcc.u{uid}.`，含通道后缀） */
const UID_PREFIX = `${STORAGE_ROOT}.u`;

/** @type {Set<string>} 允许 MAIN 直接读写的全局 UI 偏好键 */
const RAW_UI_KEYS = new Set([`${STORAGE_ROOT}.ui.iconPos`, `${STORAGE_ROOT}.ui.welcomeHidden`]);

/**
 * @type {Set<string>} 允许 MAIN 直接读写的全局配置键（旧版无前缀迁移与面板导出用）。
 * 通道后缀只加在 UI 键上；这些历史键名正式/开发通道同字面，保持原样。
 */
const RAW_CONFIG_KEYS = new Set([
  'pocketcc.reconnect.config',
  'pocketcc.keepAlive.config',
  'pocketcc.netLog.config',
  'pocketcc.eventLog.config',
  'pocketcc.netRecord.config',
  'pocketcc.logRecord.config',
]);

/** @type {RegExp} 无前缀时代的玩法配置键（字面键，不随通道加后缀）：仅用于迁入 UID 命名空间，不含凭证。 */
const RAW_FEAT_KEY_RE = /^pocketcc\.feat\.[A-Za-z0-9_]+$/;

/** @type {RegExp} UID 命名空间：`pocketcc.u123.` 且后随至少一个字符 */
const UID_RE = new RegExp(`^${escapeRe(UID_PREFIX)}\\d+\\..+$`);

/**
 * 转义正则元字符（STORAGE_ROOT 含 `.` 与可能的通道后缀点）
 * @param {string} s 原文
 * @returns {string}
 */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * MAIN 是否可访问该 chrome.storage.local 键。
 * 明确拒绝：多账号凭证库、开机自启账号表、升级缓存（及其任何同前缀变体）。
 * @param {unknown} key 完整字面键
 * @returns {boolean}
 */
export function isAllowedStorageKey(key) {
  if (typeof key !== 'string' || !key) return false;
  if (key.startsWith('pccupd')) return false;
  if (key === `${STORAGE_ROOT}.credentials` || key === `${STORAGE_ROOT}.startup`) return false;
  if (UID_RE.test(key)) return true;
  return RAW_UI_KEYS.has(key) || RAW_CONFIG_KEYS.has(key) || RAW_FEAT_KEY_RE.test(key);
}
