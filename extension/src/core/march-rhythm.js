/**
 * core/march-rhythm.js —— 「服务器行军节奏窗」跨 feat 单一时钟
 *
 * 服务器把 855 USE_CASTLE_FACE（换城皮）计入 902 MARCH_WORLD_POINT 的同一条全局节奏：
 * 间隔不足的 902 回 "march_time_control_info001"（“操作过快”），与目标无关、与哪个 feat 发包无关。
 * 阈值实证（dashcam 20261126 四场 + 20261129T134607）：
 *   - 855→902 ≤1863ms 全拒（58/62/1062/1373/1569/1570/1820/1863）、≥2012ms 全过（2012/2541/2555/2557/2579/2583）
 *     ⇒ 阈值落在 (1.863, 2.012]，档位取上界内侧的 2000；
 *   - 20261129T134607：quick-attack 相位 C 于 19.56s 发 855（ret=0），auto-hunt 于 20.84s 发打野 902
 *     （间距 1.28s，它自己不感知 855）→ 被拒，白退避 15s。
 * 因此 855 上线瞬间必须记墙钟（markSkinSent），**每一发 902 上线前**过 waitMarchRhythm：
 * 首发、限流退避重发、以及别的 feat 发起的行军，一律按「距最后一发 855 还差多少」补足。
 *
 * 边界：只覆盖已实证的 855→902 方向。902→902 / 902→855 / 1205(增援) / 1201(集结) 未实证共窗，
 *  902 之间的节流仍由各 feat 自持（auto-farm / auto-hunt 的 marchInterval、quick-attack 的三连间隔）。
 */
import { sleep } from './util.js';

/**
 * 发 902 前必须凑满的「距上一发真上线的 855」间隔（毫秒）。
 * 五场录制 15 个可用样本按结果完美分隔：≤1863ms 全拒、≥2012ms 全过 ⇒ 阈值 ∈ (1.863, 2.012]，取 2000。
 * （1800 曾作探测档上过真机，dashcam 20261126T035440 三发 902 全以 since855=1373/1820/1863 撞限流，当场否掉。）
 * @type {number}
 */
export const SKIN_MARCH_GAP_MS = 2000;

/** @type {number} 最后一发真上线的 855 墙钟时刻（ms）；0 = 本场从未发过 */
var lastSkinSendAt = 0;

/**
 * 记账：855 真上线瞬间调用（A/C/D/revert 四个出口共用，不区分相位）。
 * 记账放在发包前而非回包后：发包那一刻就占了服务器时钟，回包前若有人抢发 902 同样会被拒。
 * @param {number} [at] 墙钟（毫秒，测试注入）；缺省 Date.now()
 * @returns {void}
 */
export function markSkinSent(at) {
  lastSkinSendAt = at == null ? Date.now() : at;
}

/**
 * 距「最后一发真上线的 855」过了多少毫秒。从未发过返回 Infinity ——
 * 调用方据此零等待（未启用切皮的场次一个 855 都不发，也就一拍都不等）。
 * @param {number} [now] 墙钟（毫秒，测试注入）；缺省 Date.now()
 * @returns {number} 毫秒或 Infinity
 */
export function msSinceLastSkinSend(now) {
  if (!lastSkinSendAt) return Infinity;
  return (now == null ? Date.now() : now) - lastSkinSendAt;
}

/**
 * 902 节奏闸：距「最后一发真上线的 855」不足 gapMs 就补足差值再放行。
 * @param {number} [gapMs] 间隔档位（缺省 SKIN_MARCH_GAP_MS）；单测可传小值
 * @param {AbortSignal} [signal] 休眠期被停用则提前醒（醒来后由调用方自判 alive）
 * @returns {Promise<number>} 实际等待毫秒（0 = 无需等待）
 */
export async function waitMarchRhythm(gapMs, signal) {
  var gap = gapMs == null ? SKIN_MARCH_GAP_MS : gapMs;
  var wait = gap - msSinceLastSkinSend();
  if (wait <= 0) return 0;
  await sleep(wait, signal);
  return wait;
}

/**
 * 复位节奏时钟（测试用；运行期无需调用）。
 * @returns {void}
 */
export function resetMarchRhythm() {
  lastSkinSendAt = 0;
}
