/**
 * 花车空投 · 坐标派遣守卫（纯函数，无游戏/浏览器依赖，便于单测）。
 *
 * 背景：坐标不是箱的身份——花车沿固定路线循环投放，后段箱会落回前段用过的坐标。
 * 旧实现把 `已派出坐标` 当永久去重集合，复用点的新箱被误判成"自己的行军影子"整段跳过
 * （dashcam 实证：10 箱车 period 9/10 命中 period 1/2 坐标 → 每趟漏 2 箱，11-26 甚至漏 6 箱）。
 *
 * 判定口径：命中一个"派过"的坐标时，只有以下四种情况仍视为**同一箱**（跳过派遣）：
 *   1. 该坐标在退避中（上次 902 被拒，箱保留，等退避到点）；
 *   2. 该坐标仍有按住待派的 pending 项（还没真正派出过）；
 *   3. 距上次派出不足保护窗（902 已受理，但到账推送 / 行军快照尚未收尾）；
 *   4. 我方同类型行军仍在该坐标（出发/返程未归）。
 * 四者皆否且 8852 仍返回该坐标 = 复用点上的新箱，必须重新派遣。
 */

/** @type {number} 同坐标影子保护窗：覆盖 902 受理→到账推送→行军快照收尾的保守时长（= 一个箱周期） */
export const COORD_SHADOW_GUARD_MS = 1000 * 30;

/**
 * 命中坐标是否仍应视为"同一箱"而跳过派遣。
 * @param {object} opt 判定输入
 * @param {number|undefined|null} opt.since 上次在该坐标派出 902 的本地时刻（没派过传 undefined/null）
 * @param {number} opt.now 当前本地时刻 ms
 * @param {number} opt.guardMs 影子保护窗 ms
 * @param {boolean} opt.pending 该坐标是否有本流程按住待派的项
 * @param {boolean} opt.inBackoff 该坐标是否在拒绝退避中
 * @param {boolean} opt.inTransit 我方同类型行军是否仍在该坐标
 * @returns {string|null} 非 null 即跳过原因：'backoff' | 'pending' | 'recent' | 'in-transit'；null = 可派遣
 */
export function coordShadowReason(opt) {
  if (opt.inBackoff) return 'backoff';
  if (opt.pending) return 'pending';
  var since = opt.since;
  if (since != null && opt.now - since < opt.guardMs) return 'recent';
  if (opt.inTransit) return 'in-transit';
  return null;
}
