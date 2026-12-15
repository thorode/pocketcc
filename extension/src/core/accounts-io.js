// 多账号凭证库的纯判据层：token 解析、记录归一、三种导入格式识别、合并、导出序列化。
// 只做数据变换，不碰 chrome.storage / DOM / 网络——popup 与单测共用同一套口径。
//
// 为什么以 token 自描述为准：游戏的 app_serverToken 是角色级 token，base64 后是逗号字段，
// 字段 [0]=区服 serverId、[1]=platform、[10]=UID（真机两枚样本实证）。同一账号下多个角色
// 各有自己的 token，因此「记录 uid」必须从 token 里解出，而不是依赖调用方传入的 UID——
// 捕获瞬间换号时，外部 UID 与 token 可能不同源，只有 token 自身可信。
import { CRED_SCHEMA } from './constants.js';

/** @type {number} 备注名最大长度（popup 行内输入框 maxlength 同值） */
export const NAME_MAX = 20;

/** @type {number} 秒级时间戳与毫秒级的分界（1e12 ≈ 2001-09，游戏毫秒时间戳恒为 13 位） */
const MS_THRESHOLD = 1e12;

/**
 * 把 token 的字节串按 UTF-8 解出来（与 popup 旧 inspectToken、auto-login 的 CryptoJS 口径一致）。
 * token 在 localStorage 里可能是 URL-safe base64，需要换回 +/ 并补 padding。
 * @param {string} token 裸 token
 * @returns {string} 解码后的逗号字段串
 * @throws {Error} 不是合法 base64 / UTF-8 时
 */
function decodeToken(token) {
  const raw = String(token).trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = raw + '='.repeat((4 - (raw.length % 4)) % 4);
  return decodeURIComponent(
    Array.from(atob(padded), (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
  );
}

/**
 * 解析角色级 token 的自描述字段。
 * 判据只认两个硬字段：platform（[1] 非空）与 uid（[10] 纯数字）；其余字段缺失按 null 返回。
 * @param {string} token 裸 token（带引号的包壳值会被 atob 解成乱码，自然判失败）
 * @returns {{ok: boolean, uid: string|null, serverId: number|null, platform: string|null,
 *   accountKey: string|null, issuedAt: number|null}}
 */
export function parseToken(token) {
  try {
    const fields = decodeToken(token).split(',');
    const platform = fields[1] || null;
    const uid = /^\d+$/.test(fields[10] || '') ? fields[10] : null;
    const serverId = /^\d+$/.test(fields[0] || '') ? Number(fields[0]) : null;
    const accountKey = fields[2] || fields[7] || null;
    const issuedAt = /^\d{13}$/.test(fields[4] || '') ? Number(fields[4]) : null;
    return { ok: !!(uid && platform), uid, serverId, platform, accountKey, issuedAt };
  } catch (e) {
    return {
      ok: false,
      uid: null,
      serverId: null,
      platform: null,
      accountKey: null,
      issuedAt: null,
    };
  }
}

/**
 * 兜底备注名：账号后 6 位（uid 是账号身份，不是角色名；用户可随时改名）。
 * @param {string} uid 账号 UID
 * @returns {string}
 */
export function defaultName(uid) {
  const s = String(uid || '').trim();
  if (!s) return '未命名账号';
  return `账号 ${s.slice(-6)}`;
}

/**
 * 备注名清洗：去首尾空格、截 20 字符、空值回退兜底名。
 * @param {unknown} name 原始名（旧脚本里叫 username）
 * @param {string} uid 账号 UID
 * @returns {string}
 */
export function sanitizeName(name, uid) {
  const s = String(name == null ? '' : name)
    .trim()
    .slice(0, NAME_MAX);
  return s || defaultName(uid);
}

/**
 * 时间归一：秒级自动乘 1000；非数字/非正数返回 0（由调用方决定兜底）。
 * @param {unknown} v 时间戳（秒或毫秒）
 * @returns {number} 毫秒时间戳或 0
 */
function toMs(v) {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < MS_THRESHOLD ? Math.round(n * 1000) : Math.round(n);
}

/**
 * 把「v2 记录 / 旧脚本记录」归一成库内记录；无法识别返回 null。
 * uid 优先级：token 自述 > 记录自带 uid > 传入的键名兜底。
 * @param {unknown} raw 原始记录
 * @param {{now?: number, fallbackUid?: string}} [opts] now 用于缺失时间兜底
 * @returns {{uid: string, name: string, serverId: number, serverInfoToken: string,
 *   platform: string, savedAt: number, lastLoginTime: number}|null}
 */
export function normalizeRecord(raw, opts) {
  if (!raw || typeof raw !== 'object') return null;
  const o = opts || {};
  const token = String(raw.serverInfoToken || raw.token || '').trim();
  if (!token) return null;
  const p = parseToken(token);
  const claimed = raw.uid != null ? raw.uid : raw.Uid != null ? raw.Uid : o.fallbackUid;
  const uid = p.ok ? p.uid : claimed == null ? '' : String(claimed).trim();
  if (!uid || !/^\d+$/.test(uid)) return null;
  const now = o.now || Date.now();
  const savedAt = toMs(raw.savedAt) || now;
  return {
    uid,
    name: sanitizeName(raw.name != null ? raw.name : raw.username, uid),
    serverId: p.serverId != null ? p.serverId : Number(raw.serverId) || 0,
    serverInfoToken: token,
    platform: p.platform || String(raw.platform || ''),
    savedAt,
    lastLoginTime: toMs(raw.lastLoginTime) || savedAt,
  };
}

/**
 * 把任意来源的库文档归一为当前结构（容错旧结构：直接是 entries 映射）。
 * @param {unknown} raw chrome.storage 里读到的值
 * @returns {{v: number, entries: Record<string, object>}}
 */
export function normalizeDoc(raw) {
  const doc = { v: CRED_SCHEMA, entries: {} };
  const entries = raw && typeof raw === 'object' ? raw.entries || raw : null;
  if (!entries || typeof entries !== 'object') return doc;
  for (const [key, val] of Object.entries(entries)) {
    const rec = normalizeRecord(val, { fallbackUid: key });
    if (rec) doc.entries[rec.uid] = rec;
  }
  return doc;
}

/**
 * 按上次登录时间倒序取记录列表（库的唯一读取口，渲染与导出共用）。
 * @param {{entries: Record<string, object>}} doc 库文档
 * @returns {object[]}
 */
export function listAccounts(doc) {
  return Object.values(doc.entries).sort((a, b) => b.lastLoginTime - a.lastLoginTime);
}

/**
 * 从一组原始记录构造导入结果；uid 与 token 不一致时以 token 为准并记入 corrected。
 * @param {object[]} rows 原始记录（可带 __key 表示 v2 的 entries 键）
 * @param {'v2'|'records'} kind 来源类型
 * @returns {{kind: string, records: object[], flat: Record<string, string>,
 *   corrected: string[], bad: number}}
 */
function fromRecords(rows, kind) {
  const records = [];
  const corrected = [];
  let bad = 0;
  for (const row of rows) {
    const rec = normalizeRecord(row, { fallbackUid: row && row.__key });
    if (!rec) {
      bad += 1;
      continue;
    }
    const claimed = row && (row.uid != null ? row.uid : row.Uid != null ? row.Uid : row.__key);
    if (claimed != null && String(claimed) !== rec.uid) corrected.push(`${claimed}→${rec.uid}`);
    records.push(rec);
  }
  return { kind, records, flat: {}, corrected, bad };
}

/**
 * 识别并解析一份导入文本。
 * 顺序：v2 聚合 → 旧脚本单对象 → 旧脚本数组 / {accounts:[…]} 信封 → 旧扁平 token JSON。
 * 扁平 JSON 的值本身就是角色级 token：能自述 uid 就转成库记录（kind='records'）；
 * 一个都解不出时保留 kind='flat'，由调用方提示，不再写回游戏页。
 * @param {string} text 文件/粘贴内容
 * @returns {{kind: 'v2'|'records'|'flat', records: object[], flat: Record<string, string>,
 *   corrected: string[], bad: number}}
 * @throws {Error} 非 JSON 或完全无法识别时
 */
export function parseImport(text) {
  const raw = String(text == null ? '' : text)
    .replace(/^\uFEFF/, '')
    .trim();
  if (!raw) throw new Error('内容为空。');
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    throw new Error('不是合法 JSON：' + String((e && e.message) || e), { cause: e });
  }
  if (Array.isArray(obj)) return fromRecords(obj, 'records');
  if (obj && typeof obj === 'object') {
    if (obj.v === CRED_SCHEMA && obj.entries && typeof obj.entries === 'object') {
      const rows = Object.entries(obj.entries).map(([key, val]) => ({
        ...(val && typeof val === 'object' ? val : {}),
        __key: key,
      }));
      return fromRecords(rows, 'v2');
    }
    if (Array.isArray(obj.accounts)) return fromRecords(obj.accounts, 'records');
    if (obj.Uid != null || obj.uid != null || obj.serverInfoToken || obj.token) {
      return fromRecords([obj], 'records');
    }
    const allKeys = Object.keys(obj);
    const tokenKeys = allKeys.filter(
      (k) => typeof obj[k] === 'string' && /(?:^|_)serverToken$/i.test(k),
    );
    if (tokenKeys.length && tokenKeys.length === allKeys.length) {
      // 能解出 uid 就直接入库（同 uid 去重）；解不出的保留 flat 交给调用方提示。
      // 旧实现一律走 bootstrap 写回游戏页再刷新，用户看到的是「导入后标签页被刷新」。
      const byUid = new Map();
      let bad = 0;
      for (const k of tokenKeys) {
        const rec = normalizeRecord({ serverInfoToken: String(obj[k]).trim() });
        if (rec) byUid.set(rec.uid, rec);
        else bad += 1;
      }
      if (byUid.size) {
        return { kind: 'records', records: [...byUid.values()], flat: {}, corrected: [], bad };
      }
      const flat = {};
      for (const k of tokenKeys) flat[k] = String(obj[k]).trim();
      return { kind: 'flat', records: [], flat, corrected: [], bad };
    }
  }
  throw new Error('无法识别格式：应为 v2 聚合 JSON、旧脚本账号记录或扁平 token JSON。');
}

/**
 * 合并导入记录：同 uid 以新凭证为准；导入名是兜底名而旧记录有自定义名时保留旧名。
 * @param {{entries: Record<string, object>}} doc 现有库
 * @param {object[]} records 导入记录
 * @param {number} [now] 覆盖时的保存时刻
 * @returns {{doc: object, added: number, updated: number}}
 */
export function mergeRecords(doc, records, now) {
  const at = now || Date.now();
  let added = 0;
  let updated = 0;
  for (const rec of records) {
    if (!rec || !doc.entries[rec.uid]) {
      if (rec) {
        doc.entries[rec.uid] = { ...rec, savedAt: at };
        added += 1;
      }
      continue;
    }
    const old = doc.entries[rec.uid];
    const keepOldName =
      rec.name === defaultName(rec.uid) && old.name && old.name !== defaultName(old.uid);
    doc.entries[rec.uid] = { ...rec, name: keepOldName ? old.name : rec.name, savedAt: at };
    updated += 1;
  }
  return { doc, added, updated };
}

/**
 * 登录成功回写：把最新角色级 token 并入库文档。
 * 只更新库中已存在的记录（扫码新账号由 popup 捕获入库，这里不自动新增）；
 * 备注名与 lastLoginTime 保持原值（后者是列表排序口径，不因每次登录抖动），
 * 仅刷新 token / platform / serverId / savedAt，记录上的未知字段原样保留。
 * @param {unknown} raw chrome.storage 里的库值（v2 文档或旧扁平映射）
 * @param {string} token 登录链路刚签发并镜像的 token
 * @param {number} [now] 覆盖 savedAt 的时刻
 * @returns {{doc: object|null, changed: boolean, uid: string, serverId: number}} doc 仅在 changed 时非空
 */
export function updateTokenInDoc(raw, token, now) {
  if (!raw || typeof raw !== 'object') return { doc: null, changed: false, uid: '', serverId: 0 };
  const p = parseToken(token);
  if (!p.ok) return { doc: null, changed: false, uid: '', serverId: 0 };
  const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : raw;
  const rec = entries[p.uid];
  if (!rec || typeof rec !== 'object') {
    return { doc: null, changed: false, uid: p.uid, serverId: p.serverId || 0 };
  }
  const prev = String(rec.serverInfoToken || rec.token || '').trim();
  if (prev === token) {
    return { doc: null, changed: false, uid: p.uid, serverId: p.serverId || 0 };
  }
  const next = { ...rec, serverInfoToken: token, savedAt: now || Date.now() };
  if (p.platform) next.platform = p.platform;
  if (p.serverId != null) next.serverId = p.serverId;
  if (Object.prototype.hasOwnProperty.call(rec, 'token')) next.token = token;
  entries[p.uid] = next;
  return { doc: raw, changed: true, uid: p.uid, serverId: p.serverId || 0 };
}

/**
 * 单账号导出（旧脚本 .txt 字段与顺序）：Uid 在安全整数内转数字，lastLoginTime 回秒。
 * 不再写冗余的 `token` 别名（与 `serverInfoToken` 同值）：pocketcc 导入侧早已认 serverInfoToken，
 * 旧脚本格式的文件仍需导入兼容，但导出不再面向旧外部工具。
 * @param {object} rec 库记录
 * @param {number} [now] updateTime 兜底
 * @returns {object}
 */
export function serializeAccount(rec, now) {
  const uidNum =
    /^\d+$/.test(rec.uid) && Number.isSafeInteger(Number(rec.uid)) ? Number(rec.uid) : rec.uid;
  return {
    serverInfoToken: rec.serverInfoToken,
    serverId: Number(rec.serverId) || 0,
    platform: rec.platform || '',
    username: rec.name || defaultName(rec.uid),
    Uid: uidNum,
    lastLoginTime: Math.floor((rec.lastLoginTime || now || Date.now()) / 1000),
    updateTime: now || Date.now(),
  };
}

/**
 * 文件名安全化：去掉路径/控制字符，截 40 字符，空值回落 account。
 * @param {string} name 备注名
 * @returns {string}
 */
function safeFileBase(name) {
  const s = String(name == null ? '' : name)
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .trim()
    .slice(0, 40);
  return s || 'account';
}

/**
 * 本地日期串 YYYY-MM-DD。
 * @param {Date} at 时刻
 * @returns {string}
 */
function ymd(at) {
  const p = (n) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}`;
}

/**
 * 单账号导出文件名：{备注名}_{YYYY-MM-DD}.txt（与旧脚本一致）。
 * @param {string} name 备注名
 * @param {Date} [at] 导出时刻
 * @returns {string}
 */
export function accountFileName(name, at) {
  return `${safeFileBase(name)}_${ymd(at || new Date())}.txt`;
}

/**
 * 全部账号导出文件名：pocketcc-accounts-{YYYY-MM-DD}.json。
 * @param {Date} [at] 导出时刻
 * @returns {string}
 */
export function dbFileName(at) {
  return `pocketcc-accounts-${ymd(at || new Date())}.json`;
}

/**
 * 列表副标题时间：MM-DD HH:mm（本地时区；无效值返回空串）。
 * @param {number} ms 毫秒时间戳
 * @returns {string}
 */
export function formatLastLogin(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
