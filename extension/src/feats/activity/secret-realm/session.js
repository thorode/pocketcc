/**
 * 异能秘境场次闸（纯函数，不触游戏符号）：每周两场、一个号一个活动周期只能参加一场。
 *
 * 规则来源（游戏源码 + 服务端文案）：
 *   - `info.battleTimeMsList` 是本周期两场的开战时间（parseActivityInfo 已排序）。实证 dashcam
 *     10-10/10-11 两场：第一场=周六 21:00、第二场=周日 20:00（北京时间，相隔 23h）；
 *   - `info.fightTime` 是**本人报名**的场次（9473 TES_SELECT_BATTLEFIELD_TIME 选定；未报名为 0）。
 *     PabTeamBtn 的入队按钮条件是 `fightTime > 0 && state < 4`——未报名连按钮都不出；
 *     组队窗口/开战倒计时/出发全部按 fightTime 走（PabTeamPanel 的 enigma_realm190）；
 *   - `getCreateOrJoinTeamTips`（RealPabController）对 type=1 在 state 1/2/3 均**不拦**建队/加入，
 *     组队不限于 prepare 窗口——报名周日场的号可以提前在周六窗口组队；
 *   - 硬规则：所选时间的战场结束后不可再组队（FAQ10）；小队已进入战场则本周期后续场次均不可参与
 *     （FAQ23）。即 fightMs 一旦过期，本周期不能再发任何组队写包。
 *
 * 因此写包闸只有两条：**配置场次 == 报名场次，且该场尚未开战**。
 *   面板侧 sunLocked 用同一口径给「周日」选项置灰：周六场开战后，除非服务端已把 fightTime
 *   顺延到周日（FAQ20 无队指挥官顺延），否则周日视为不可选。
 *
 * 场次按**列表序号**判定（0=周六、1=周日），不按本地 Date.getDay()：两场都来自服务端绝对毫秒，
 *   序号口径不受浏览器时区/夏令时影响；面板 label 里的周六/周日就是游戏规则的固定顺序
 *   （同一天打开面板也能看到两场各自的真实开战时刻，不会被时区算成相邻两天）。
 */

/** 场次键 → battleTimeMsList 下标（0=周六=第一场，1=周日=第二场）；非法值回 -1。 */
export function dayIndex(day) {
  if (day === 'sat') return 0;
  if (day === 'sun') return 1;
  return -1;
}

/**
 * 取配置场次的开战毫秒。
 * @param {object|null} snap activitySnapshot（battlesMs 为已排序毫秒数组）
 * @param {string} day 'sat'|'sun'
 * @returns {number} 快照缺失/场次不存在回 0
 */
export function daySessionMs(snap, day) {
  const idx = dayIndex(day);
  if (idx < 0 || !snap || !Array.isArray(snap.battlesMs)) return 0;
  return Number(snap.battlesMs[idx]) || 0;
}

/**
 * 写包闸：配置场次 == 本人报名场次，且该场未开战才放行。
 * @param {object|null} snap activitySnapshot
 * @param {string} day 配置场次 'sat'|'sun'；空/未知=不设闸（旧装配兼容，退回原行为）
 * @param {number} nowMs 当前毫秒（Date.now()）
 * @returns {{ok:boolean, reason:string}}
 *   ok=true 的 reason：'ok' / 'no-snapshot' / 'no-day'；
 *   拦截的 reason：'no-session'（本周期无该场）/ 'session-passed'（该场已开战或结束）/
 *   'not-signed'（未报名，游戏内连组队按钮都不出）/
 *   'sign-mismatch'（报名场次与配置不符，服务端会按「所选战场时间不一致」拒）。
 */
export function sessionGate(snap, day, nowMs) {
  if (dayIndex(day) < 0) return { ok: true, reason: 'no-day' };
  if (!snap) return { ok: true, reason: 'no-snapshot' };
  const wantMs = daySessionMs(snap, day);
  if (!(wantMs > 0)) return { ok: false, reason: 'no-session' };
  if (nowMs >= wantMs) return { ok: false, reason: 'session-passed' };
  const fightMs = Number(snap.fightMs) || 0;
  if (!(fightMs > 0)) return { ok: false, reason: 'not-signed' };
  if (fightMs !== wantMs) return { ok: false, reason: 'sign-mismatch' };
  return { ok: true, reason: 'ok' };
}

/**
 * 面板「周日」选项是否置灰：周六场已开战、且服务端没有把报名顺延到未来周日场。
 *   已参加过周六的号服务端不会顺延（FAQ23），fightMs 仍是已过的周六场或 0 → 锁；
 *   未参赛且无队的号战场结束时报名顺延下一场（FAQ20），fightMs 指向周日场 → 不锁。
 *   周六场开战前两场都可自由选择，不锁。
 * @param {object|null} snap activitySnapshot
 * @param {number} nowMs 当前毫秒
 * @returns {boolean}
 */
export function sunLocked(snap, nowMs) {
  if (!snap) return false;
  const satMs = daySessionMs(snap, 'sat');
  const sunMs = daySessionMs(snap, 'sun');
  if (!(satMs > 0) || !(sunMs > 0)) return false;
  if (nowMs < satMs) return false;
  return (Number(snap.fightMs) || 0) !== sunMs;
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

/** 场次时刻文案：MM-DD HH:mm（本地时区展示真实开战时刻），已过场次补「(已过)」。 */
function clockText(ms, nowMs) {
  if (!(ms > 0)) return '—';
  const d = new Date(ms);
  const s =
    d.getMonth() +
    1 +
    '-' +
    pad2(d.getDate()) +
    ' ' +
    pad2(d.getHours()) +
    ':' +
    pad2(d.getMinutes());
  return ms <= nowMs ? s + '(已过)' : s;
}

/**
 * 面板只读状态行：本周期两场时刻 + 本人报名场次。
 *   报名场次按 fightMs 精确匹配两场（与 sessionGate 同口径），匹配不上只报时刻，不猜。
 * @param {object|null} snap activitySnapshot
 * @param {number} nowMs 当前毫秒
 * @returns {string} 无快照回 '—'
 */
export function sessionStatusText(snap, nowMs) {
  if (!snap) return '—';
  const satMs = daySessionMs(snap, 'sat');
  const sunMs = daySessionMs(snap, 'sun');
  const fightMs = Number(snap.fightMs) || 0;
  let sign = '未报名';
  if (fightMs > 0) {
    if (fightMs === satMs) sign = '已报名周六';
    else if (fightMs === sunMs) sign = '已报名周日';
    else sign = '报名 ' + clockText(fightMs, nowMs);
  }
  return '周六 ' + clockText(satMs, nowMs) + ' · 周日 ' + clockText(sunMs, nowMs) + ' · ' + sign;
}
