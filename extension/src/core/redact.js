// 敏感字段脱敏：token 等凭证出现在报文/日志里时，落盘与控制台都只留 `***`。
// 两套口径共用一份键名表：
//   - 结构化：对象键命中即整值替换（用于快照/日志尾参的深拷贝）；
//   - 文本：对已序列化的 JSON 再扫一遍，覆盖 raw.d 里「JSON 套字符串」的转义形态，
//     以及 msg 里被 printf 拼进来的片段（dashcam 历史清洗也复用它）。
// 键名按「去掉 _ - 空格后小写」比对，故 server_info_token / serverInfoToken 同判；
// 另按后缀兜底任意前缀的 token/secret 类键（如 watchToken、csrf_token），避免漏掉新玩法字段。
const KEYS = [
  'serverInfoToken',
  'serverToken',
  'accessToken',
  'refreshToken',
  'loginToken',
  'clueToken',
  'sessionToken',
  'token',
  'password',
  'passwd',
  'pwd',
  'secret',
  'sessionKey',
  'cookie',
  'authorization',
];

const KEY_SET = new Set(KEYS.map((k) => k.replace(/[_\-\s]/g, '').toLowerCase()));
/** 后缀命中即视为敏感：只认键尾，避免把 tokenExpire 这类普通字段也当凭证。 */
const KEY_SUFFIX_RE = /(?:token|secret|password|passwd|pwd|cookie|authorization|sessionkey)$/;
/** 文本正则里的键片段（JSON 键可带任意前缀，但必须以敏感后缀收尾）。 */
const KEY_TAIL = '(?:token|secret|password|passwd|pwd|cookie|authorization|sessionkey)';

/** @type {RegExp} 序列化文本里的 plain JSON：`"serverInfoToken":"..."` */
const PLAIN_RE = new RegExp(`("[^"]*${KEY_TAIL}"\\s*:\\s*")(?:\\\\.|[^"\\\\])*("?)`, 'gi');

/** @type {RegExp} 转义 JSON（raw.d 这类字符串里）：`\"serverInfoToken\":\"...\"` */
const ESCAPED_RE = new RegExp(
  `(\\\\"[^"\\\\]*${KEY_TAIL}\\\\"\\s*:\\s*\\\\")(?:\\\\\\\\.|[^"\\\\])*(\\\\"?)`,
  'gi',
);

/** @type {RegExp} 非 JSON 的 `token=...` / `token: ...` 形态（printf 拼进 msg 的片段） */
const BARE_RE = new RegExp(
  `((?:[A-Za-z0-9_.-]*${KEY_TAIL})\\b\\s*[=:]\\s*)([A-Za-z0-9+/=_-]{16,})(?![A-Za-z0-9+/=_-])`,
  'gi',
);

/** @type {RegExp} 裸日志里的 Bearer 凭证（Authorization 头被 printf 拼进 msg 时） */
const BEARER_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})(?![A-Za-z0-9._~+/=-])/gi;

const MARKER_RE = /token|secret|password|cookie|authorization|bearer/i;

/**
 * 键名是否敏感（忽略大小写、下划线/横线/空白；敏感后缀兜底）
 * @param {string} key 对象键名
 * @returns {boolean}
 */
export function isSensitiveKey(key) {
  const k = String(key == null ? '' : key)
    .replace(/[_\-\s]/g, '')
    .toLowerCase();
  return KEY_SET.has(k) || KEY_SUFFIX_RE.test(k);
}

/**
 * 对一段已序列化 JSON 文本做值替换；保留键名与引号形态，值统一成 `***`。
 * 先处理普通 JSON，再处理转义形态（后者只在 raw.d 这类 JSON-in-string 中出现）。
 * @param {string} text 可能含敏感键值对的文本
 * @returns {string}
 */
export function redactJsonText(text) {
  const s = String(text == null ? '' : text);
  if (!MARKER_RE.test(s)) return s;
  return s
    .replace(PLAIN_RE, '$1***$2')
    .replace(ESCAPED_RE, '$1***$2')
    .replace(BARE_RE, '$1***')
    .replace(BEARER_RE, '$1***');
}

/**
 * 字符串值的兜底脱敏：只有疑似含敏感字段时才跑正则，避免给每条日志都上扫描。
 * @param {string} s 原文
 * @returns {string}
 */
export function redactString(s) {
  return typeof s === 'string' && MARKER_RE.test(s) ? redactJsonText(s) : s;
}

/**
 * 深拷贝并替换敏感键值；JSON 往返失败（循环引用/不可序列化）时退化为结构遍历。
 * 用于控制台尾参与报文快照：返回的对象可直接 stringify，也可直接展开查看。
 * @param {*} v 原始值
 * @returns {*} 脱敏后的深拷贝
 */
export function redactForLog(v) {
  try {
    const text = JSON.stringify(v, (k, val) => (isSensitiveKey(k) ? '***' : val));
    return JSON.parse(redactJsonText(text));
  } catch (e) {
    try {
      return redactDeep(v);
    } catch (err) {
      return '[unserializable]';
    }
  }
}

/**
 * 循环安全的深拷贝，键命中即替换为 `***`；字符串值再过一遍文本扫描。
 * @param {*} v 原始值
 * @param {number} [depth] 递归深度
 * @param {WeakSet<object>} [seen] 已访问对象
 * @returns {*}
 */
function redactDeep(v, depth, seen) {
  const d = depth || 0;
  if (typeof v === 'string') return redactString(v);
  if (!v || typeof v !== 'object') return v;
  if (d >= 12) return '[truncated]';
  const visited = seen || new WeakSet();
  if (visited.has(v)) return '[circular]';
  visited.add(v);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, d + 1, visited));
  const out = {};
  for (const k of Object.keys(v)) {
    out[k] = isSensitiveKey(k) ? '***' : redactDeep(v[k], d + 1, visited);
  }
  return out;
}
