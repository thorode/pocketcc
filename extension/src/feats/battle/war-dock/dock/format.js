/** 坞气泡共享的文本格式化（机甲确认与兵种计划共用，避免两边各写一份）。 */

/**
 * 秒 → mm:ss（超过 1 小时用 h:mm）。
 * @param {number} sec 剩余秒
 * @returns {string}
 */
export function fmtRemain(sec) {
  var s = Math.max(0, Math.floor(sec));
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  var mm = (m < 10 ? '0' : '') + m;
  var ss = (r < 10 ? '0' : '') + r;
  return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

/**
 * 秒 → 时长短语（天/小时/分钟/秒，取最大的两级；游戏 getShortTimeShow 的口径精简版）。
 * @param {number} sec 时长秒
 * @returns {string}
 */
export function fmtSpan(sec) {
  var s = Math.max(0, Math.ceil(Number(sec) || 0));
  var d = Math.floor(s / 86400);
  var h = Math.floor((s % 86400) / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  if (d > 0) return d + ' 天' + (h > 0 ? ' ' + h + ' 小时' : '');
  if (h > 0) return h + ' 小时' + (m > 0 ? ' ' + m + ' 分钟' : '');
  if (m > 0) return m + ' 分钟' + (r > 0 ? ' ' + r + ' 秒' : '');
  return r + ' 秒';
}

/**
 * 转义文本节点（名字/文案进 innerHTML 前兜底）。
 * @param {any} s 原文
 * @returns {string}
 */
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
