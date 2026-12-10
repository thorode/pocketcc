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
 *   面板侧 sunLocked 只在「本周期已用掉」（报名指向已过的周六场）时给「周日」置灰；
 *   fightTime=0 是「还没报名、等服务端在该场战备开始自动登记」，不是锁死——周日场战备
 *   （20:00-prepareTimeSec=19:30）一到服务端就把有资格号的 fightTime 登记为当日场（录制实证，
 *   全程无 9473），此前一律置灰会让周日整天选不了场。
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
 * 面板「周日」选项是否置灰：本周期已用掉（报名指向已过的场次）或周日场已开战。
 *   fightMs=0 = 还没报名：服务端在周日战备开始（sunMs-prepareSec，实机 19:30）自动把有资格号
 *     登记为当日场，此前不能当成锁死（否则周六场一过到周日 19:30 之间整段选不了周日）；
 *   fightMs=已过场次（含已参加/已错过周六）= 本周期已用掉，服务端不再顺延（FAQ23）→ 锁；
 *   fightMs=未来周日场 = 已报名/已顺延 → 不锁；周六场开战前两场都可自由选择，不锁。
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
  if (nowMs >= sunMs) return true; // 周日场已开战：本周期已无可参赛场次
  const fightMs = Number(snap.fightMs) || 0;
  if (fightMs === sunMs) return false;
  if (fightMs === 0) return false; // 待服务端自动登记，不锁
  return fightMs <= nowMs;
}

/**
 * 实际参赛场次：配置场次已开战、另一场尚未开战，且本号报名没有指向已过场次时跟随另一场。
 *   周日场景：旧档默认 sat，周六场已过、周日场未到（19:30 前 fightMs=0、之后由服务端自动登记），
 *   引擎应打当日场而不是整场停在已过场次空转；报过周六（fightMs=已过场次）本周期已用掉，不跟。
 *   面板配置值不改写（用户显式选择仍保留），跟随只作用于写包闸；是否放行仍由 sessionGate 复核。
 * @param {string} day 配置场次 'sat'|'sun'
 * @param {object|null} snap activitySnapshot
 * @param {number} nowMs 当前毫秒
 * @returns {string} 实际场次键（无可跟随时原样返回配置值）
 */
export function effectiveDay(day, snap, nowMs) {
  if (dayIndex(day) < 0 || !snap) return day;
  const wantMs = daySessionMs(snap, day);
  if (!(wantMs > 0) || nowMs < wantMs) return day;
  const other = day === 'sat' ? 'sun' : 'sat';
  const otherMs = daySessionMs(snap, other);
  if (!(otherMs > nowMs)) return day;
  const fightMs = Number(snap.fightMs) || 0;
  if (fightMs === 0 || fightMs === otherMs) return other;
  return day;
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
 * 面板只读状态行：本人报名场次 + 本周期两场时刻。
 *   报名状态放最前：窄面板截断时先保住「本号打哪场」这个关键信息（两场时刻在后被截掉也不影响判断）。
 *   报名场次按 fightMs 精确匹配两场（与 sessionGate 同口径），匹配不上只报时刻，不猜。
 *   未报名且周六已过、周日未开打时补一句自动登记/截止提示（战备开始 = sunMs-prepareSec）。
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
  } else if (satMs > 0 && nowMs >= satMs && sunMs > nowMs) {
    const cutMs = sunMs - Math.max(0, Number(snap.prepareSec) || 0) * 1000;
    sign =
      cutMs > nowMs
        ? '未报名（' + clockText(cutMs, nowMs) + ' 自动登记周日）'
        : '未报名（报名已截止）';
  }
  return sign + ' · 周六 ' + clockText(satMs, nowMs) + ' · 周日 ' + clockText(sunMs, nowMs);
}
