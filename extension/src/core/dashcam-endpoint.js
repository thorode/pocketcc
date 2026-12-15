// dashcam 上送端点的唯一收口：配置里只留端口，主机/路径由 background 拼死为 127.0.0.1。
// 旧配置可能是完整 URL；只接受 loopback 主机并取其端口，其它一律回落默认 7391。
// 这样即使面板配置被写脏、或远程体伪造消息，也不可能让扩展向任意网络端点发 POST。
/** @type {number} dashcam 默认端口 */
export const DASHCAM_PORT = 7391;
/** @type {number} 最小/最大合法端口 */
const MIN_PORT = 1;
const MAX_PORT = 65535;

/**
 * 端口归一：数字或纯数字字符串，越界/非法回落默认值。
 * @param {unknown} v 原始值
 * @returns {number}
 */
export function normalizePort(v) {
  const n = typeof v === 'number' ? v : Number(String(v == null ? '' : v).trim());
  return Number.isInteger(n) && n >= MIN_PORT && n <= MAX_PORT ? n : DASHCAM_PORT;
}

/**
 * 由端口拼出固定的 loopback 端点（主机与协议不可由配置覆盖）。
 * @param {unknown} port 端口
 * @param {'ingest'|'log'} path 端点路径
 * @returns {string}
 */
export function loopbackUrl(port, path) {
  return `http://127.0.0.1:${normalizePort(port)}/${path === 'log' ? 'log' : 'ingest'}`;
}

/**
 * 从旧 URL 提取 loopback 端口；非 loopback / 非法 URL 返回 null。
 * @param {unknown} raw 旧 ingestUrl/logUrl
 * @returns {number|null}
 */
export function portFromUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const u = new URL(raw);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
      return normalizePort(u.port || DASHCAM_PORT);
    }
  } catch (e) {
    // 非法 URL：交给调用方回落
  }
  return null;
}

/**
 * 从配置对象取端口：优先 `port`，其次解析旧字段（ingestUrl/logUrl）的 loopback 端口。
 * 非 loopback 或无法解析时回落默认端口（绝不把原 URL 带出去）。
 * @param {object|null|undefined} config 功能配置
 * @param {string} legacyKey 旧 URL 字段名
 * @returns {number}
 */
export function portFromConfig(config, legacyKey) {
  if (config && config.port != null) return normalizePort(config.port);
  const p = portFromUrl(config && legacyKey ? config[legacyKey] : null);
  return p == null ? DASHCAM_PORT : p;
}
