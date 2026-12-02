// 远程配置补丁（方案 A）：OSS 只下发 JSON，不在页面里执行任何远程 JS。
// 安全边界：规则只允许改“已在 descriptor 里声明过”的开关与字段；字段类型限 number/string/checkbox/select；
// select 必须命中 descriptor 声明的 option，string 有长度上限；任何未知键、复杂结构、越界值整条丢弃。
// 补丁不落盘到用户配置：本次页面加载时覆盖内存 configs，刷新后即回到用户自己的设置。
import { createLog } from './core/log.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=REMOTE-CFG） */
const log = createLog('REMOTE-CFG');

/** @type {Set<string>} 允许被远程补丁改写的字段类型（复杂容器一律拒绝） */
const SCALAR_TYPES = new Set(['number', 'string', 'checkbox', 'select']);
/** @type {number} 远程字符串字段的最大长度：防止把配置 blob 撑爆 */
const MAX_STRING_LEN = 256;
/** @type {number} 单个补丁最多改多少个功能，防止一份配置把整个面板悄悄改完 */
const MAX_FEATURES = 40;

/**
 * 解析远程配置正文。只认带 kind/schema 的 JSON 信封，未知字段一律丢弃。
 * @param {string} text 下载到的正文
 * @returns {{version:string, settings:Record<string,object>}|null} 解析失败回 null
 */
export function parseRemoteConfig(text) {
  let raw;
  try {
    raw = JSON.parse(String(text || ''));
  } catch (e) {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.kind !== 'pocketcc.remote-config' || raw.schema !== 1) return null;
  const version = String(raw.version || '').trim();
  const settings = raw.settings;
  if (!version || !settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  return { version, settings };
}

/**
 * 归一化单个字段值：只接受 descriptor 明确声明过的标量字段。
 * @param {object} fd 字段描述符
 * @param {*} value 远程值
 * @returns {{ok:true, value:*}|{ok:false}}
 */
function normalizeField(fd, value) {
  const type = fd && typeof fd.type === 'string' ? fd.type : 'number';
  if (!SCALAR_TYPES.has(type)) return { ok: false };
  if (type === 'number') {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return { ok: false };
    const min = typeof fd.min === 'number' ? fd.min : 0;
    if (n < min) return { ok: false };
    return { ok: true, value: n };
  }
  if (type === 'string') {
    if (typeof value !== 'string' || value.length > MAX_STRING_LEN) return { ok: false };
    return { ok: true, value: value.trim() };
  }
  if (type === 'checkbox') {
    if (typeof value !== 'boolean') return { ok: false };
    return { ok: true, value };
  }
  const opts = typeof fd.options === 'function' ? [] : fd.options || [];
  if (!Array.isArray(opts)) return { ok: false };
  const hit = opts.find((o) => o && String(o.value) === String(value));
  if (!hit) return { ok: false };
  return { ok: true, value: hit.value };
}

/**
 * 把远程设置按 descriptor 净化成「功能 id → 字段补丁」。
 * @param {object} settings 信封里的 settings
 * @param {Array<{id:string, fields?:object[], defaults?:object}>} descriptors 已注册功能说明书
 * @returns {{patches:Record<string,object>, rejected:string[]}}
 */
export function validateRemoteSettings(settings, descriptors) {
  /** @type {Record<string,object>} */
  const patches = {};
  /** @type {string[]} */
  const rejected = [];
  const byId = new Map((Array.isArray(descriptors) ? descriptors : []).map((f) => [f.id, f]));
  const ids = Object.keys(settings || {});
  for (const id of ids.slice(0, MAX_FEATURES)) {
    const patch = settings[id];
    const f = byId.get(id);
    if (!f || !patch || typeof patch !== 'object' || Array.isArray(patch)) {
      rejected.push(id);
      continue;
    }
    const fields = Array.isArray(f.fields) ? f.fields : [];
    const fieldsById = new Map(fields.map((fd) => [fd.key, fd]).filter(([k]) => !!k));
    /** @type {object} */
    const accepted = {};
    for (const key of Object.keys(patch)) {
      if (key === 'enabled') {
        if (typeof patch.enabled === 'boolean') accepted.enabled = patch.enabled;
        else rejected.push(`${id}.enabled`);
        continue;
      }
      const fd = fieldsById.get(key);
      if (!fd) {
        rejected.push(`${id}.${key}`);
        continue;
      }
      const v = normalizeField(fd, patch[key]);
      if (!v.ok) {
        rejected.push(`${id}.${key}`);
        continue;
      }
      accepted[key] = v.value;
    }
    if (Object.keys(accepted).length) patches[id] = accepted;
  }
  for (const id of ids.slice(MAX_FEATURES)) rejected.push(id);
  return { patches, rejected };
}

/**
 * 把已验证补丁应用到内存配置（不落盘）。只碰当前 configs 已存在的对象，保持 identity 不变。
 * @param {Record<string,object>} patches 已验证补丁
 * @param {Record<string,object>} configs registry 的内存配置
 * @returns {number} 实际改写的字段数
 */
export function applyRemotePatches(patches, configs) {
  let applied = 0;
  for (const id of Object.keys(patches || {})) {
    const cfg = configs && configs[id];
    if (!cfg) continue;
    for (const key of Object.keys(patches[id])) {
      cfg[key] = patches[id][key];
      applied++;
    }
  }
  return applied;
}

/**
 * 远程配置是否可用：正文、descriptor、配置对象任一缺失都不改内存。
 * @param {{text?:string|Promise<string|null>, descriptors?:object[], configs?:object}} p 入参
 * @returns {{ok:boolean, applied:number, rejected:string[], version:string}}
 */
export async function installRemoteConfig({ text, descriptors, configs } = {}) {
  let raw = text;
  if (raw && typeof raw.then === 'function') {
    try {
      raw = await raw;
    } catch (e) {
      raw = null;
    }
  }
  const parsed = parseRemoteConfig(raw);
  if (!parsed) return { ok: false, applied: 0, rejected: [], version: '' };
  const v = validateRemoteSettings(parsed.settings, descriptors);
  const applied = applyRemotePatches(v.patches, configs);
  if (v.rejected.length)
    log.warn(
      'remote config rejected %d field(s): %s',
      v.rejected.length,
      v.rejected.slice(0, 8).join(', '),
    );
  log.info('remote config v%s applied %d field(s)', parsed.version, applied);
  return { ok: true, applied, rejected: v.rejected, version: parsed.version };
}
