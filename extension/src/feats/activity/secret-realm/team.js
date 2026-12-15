/**
 * 异能秘境组队引擎：队长建队/审批、队员申请、入队后三队列派兵。
 *
 * 时间窗口（游戏源码 + 录制实证）：
 *   - 活动期与阶段全部由服务端 info 驱动（`baseActivityInfo.state`，EnumPabActivityStatus）：
 *     1=休赛（stageEnd=下一组队窗口开始）、3=组队窗口（stageEnd=开战）、4=战斗中（stageEnd=本场结束）、
 *     5=本场结束（stageEnd=0）、2=匹配中（type=1 未观测，与其余阶段一样不放行）。
 *   - 组队窗口 = battleTimeMsList[i] - prepareTimeSec；客户端不存周历表，游戏 PabActivityTimeBar 也是在
 *     currStageEndTimeMs 到点补拉 ENIGMA_SECRET_ACTIVITY_INFO_GET(8591→V1 9470)。本引擎同范式：
 *     快照缺失/过期/刚跨过边界才补拉 9470（body {uid}），其余时间睡到边界（封顶 6h），绝不 2s 空转。
 *   - 只有 state 3 且未过 stageEnd 才发写包（建队/申请/审批/派兵）；进秘境战场后 teamActive()=false 长睡。
 *   - 场次闸（session.js）：每周两场（周六/周日）、一号一个周期只能打一场，写包还要求「配置场次 ==
 *     本人报名场次(fightTime) 且该场未开战」——已参加/已错过周六的号在周日窗口不再发包（否则服务端按
 *     FAQ10「所选时间的战场结束」/FAQ23「已进战场不可参与后续场次」拒绝，2s 重试即高频刷屏）；
 *     未报名(fightTime=0)游戏内连组队按钮都不出（PabTeamBtn），同样停写等玩家在游戏内选场次。
 *     报名周日场的号允许提前在周六窗口组队（游戏 getCreateOrJoinTeamTips 对 type=1 在 state 1/2/3 均不拦）。
 *
 * 报文实证 dashcam-rec-20261129T192914-夺宝.ndjson 等：
 *   9475 {}=>{} 或 {team}；9476 {}=>{team:[{id,uid,members,maxMembers,applied}]}；
 *   9478 {teamId,op:1}=>{ok:1,joinTeam:false}；9487 主通道 {marchList:[...]}；
 *   21511 入队申请推送；21512/21513 队伍/成员推送。
 * 审批 9479/9480 与申请推送 21511 由游戏源码确认（录制未覆盖），仍按同一 ACL/协议解析路径接入。
 *
 * 节拍：
 *   - 队员：一轮 9476 找不到可加入的白名单队伍即主动退避 10s→60s（±10% 抖动）；
 *     早醒（推送/切图）不清零，配置或窗口变化、申请成功才归零。开战前 5min 停写。
 *     9476 默认带 sid（白名单队长的区，630 解析并缓存；应答 leaderSid 校正），
 *     无缓存/解析失败回全服列表；多队长分拍轮换分区，按区连续无果自动重查。
 *   - 队长：审批/成员对账以 21511/21512/21513 推送唤醒为主，60s 定时轮询兜底。
 *
 * 安全约束：
 *   - 只在非秘境战场跑（teamActive 闸）：进图后队伍已定型、派兵已完成，建队/审批/派兵均无意义。
 *   - Int64 只用 String 比较，请求透传原对象；绝不 Number 化。
 *   - 队长只审批勾选白名单；队员只申请勾选白名单队长的可加入队伍。
 *   - 不自动退队、不准备；默认只派兵，勾选自动出发后由队长在战斗中（activity state=4）发 9486 全队进战场，
 *     未到延迟点/未全员派兵不发。
 *   - 9487 成功后按 teamId+openTime 记账，不因 sendTroops 暂留 false 立即重发。
 *   - 写请求超时后不盲重试：建队先查权威队伍信息，审批/派兵等下一轮推送或快照对账。
 *     例外是 9486 出发：整场一次、错过即白丢，瞬态拒绝（public907/超时）按 10s→60s 退避重试
 *     （≤8 次，约 6 分钟），明确业务拒绝或用尽即停，面板「出发状态」提示手动出发。
 */
import { Battle } from '../../../core/battle.js';
import { createCycle } from '../../../core/cycle.js';
import { sessionGate, effectiveDay } from './session.js';

/** 无队伍时建队/列表扫描间隔；队伍内对账间隔（12-05 问题1：检查频率限制在 10s） */
const TEAM_SCAN_MS = 10000;
const TEAM_SETTLED_MS = 10000;
/** 队长审批名单（9479 applyList）拉取最小间隔：推送风暴下也最多每 10s 一次（12-05 问题1） */
const APPLY_LIST_MIN_MS = 10 * 1000;
/** 建队结果不明后的对账宽限：覆盖一拍扫描（10s）+余量，超时后至少完整对账一拍才重建，防读到旧快照重复建队 */
const CREATE_UNCERTAIN_MS = TEAM_SCAN_MS + 5000;
/** 已成功派兵记账上限（页面会话内有效，防长会话无界增长） */
const DEPLOY_KEEP = 256;
/** 活动期外/本场结束/未知阶段的低频探活（9470 是轻量读，推送 21538 仍会即时唤醒） */
const IDLE_POLL_MS = 10 * 60 * 1000;
/** 场景外（已在秘境战场内）休眠：进图后队伍已定型，等切图/推送唤醒 */
const OFFSCENE_MS = 60 * 1000;
/** 9470 补拉节流；阶段边界到点后服务端通常瞬时换挡，2 分钟不推进即退避为低频探活 */
const INFO_GET_MIN_MS = 3000;
const BOUNDARY_RETRY_MS = 3000;
const BOUNDARY_RETRY_MAX = 40;
/** 长睡硬顶：防 setTimeout 溢出，也保证 6h 至少复核一次快照 */
const MAX_SLEEP_MS = 6 * 3600 * 1000;
/** 开战前停止建队/申请：审批与派兵来不及走完，且游戏入口随 state 进 4 关闭 */
const APPLY_CUTOFF_MS = 5 * 60 * 1000;
/** 未报名/场次不符时的重判间隔：玩家在游戏内改选场次后，本地面板/推送未必即时，60s 内跟上；期间不发包 */
const SIGN_POLL_MS = 60 * 1000;
/** 参与连续拒绝熔断的写动作：读包拒绝只退避，不熔断（请求本身会随下拍重拉） */
const WRITE_ACTIONS = new Set([
  'team-create',
  'team-apply',
  'team-approve',
  'team-march',
  'team-go',
]);
/**
 * 终态类拒绝键（服务端 s≠0 时 header.d 的文案键，即 `Ret.reason`）：场次/报名冻结、战场封闭，
 * 窗口内不会自愈，首次即熔断；其余业务拒绝连续 2 次才熔断。字典表 references/字典表.txt。
 */
const REJECT_TERMINAL = new Set([
  'enigma_team_006', // 您未报名本次活动
  'enigma_team_030', // 所选战场时间不一致
  'enigma_team_031', // 已截止报名
  'enigma_team_032', // 该战场已截止报名，请选择其他时间
  'enigma_team_038', // 已进入战备阶段，无法修改报名时间
  'enigma_realm17', // 战场即将封闭（收场期）
]);

/**
 * 自动出发（9486）失败重试曲线：public907 类瞬时错误历史上 3~4s 内重试即成功
 *   （10-11 20:00:03→20:00:07、11-14 21:00:16→21:00:19 录制），但延迟 10 分钟出发时
 *   连撞两次就会被全局两连拒熔断白丢一整场（12-12 案例），故 team-go 脱离全局熔断、
 *   按本曲线独立退避；明确业务拒绝或用尽次数即停并提示手动出发。
 */
const GO_RETRY_BACKOFF_MS = [10000, 20000, 30000, 60000];
/** 出发重试次数上限：曲线合计约 6 分钟，覆盖瞬态窗口，也不对确定性拒绝长时间空刷 */
const GO_RETRY_MAX = 8;

/** 从 `键,参数` 形态的拒绝文案中取键部（参数按逗号分隔，判定只用键全等）。 */
function rejectKey(reason) {
  const s = String(reason == null ? '' : reason);
  const i = s.indexOf(',');
  return (i < 0 ? s : s.slice(0, i)).trim();
}

/** 面板公告用时刻：HH:mm:ss（本地时区）。 */
function hhmmss(ms) {
  const d = new Date(ms);
  const p2 = (n) => (n < 10 ? '0' + n : String(n));
  return p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
}
/** 队长兜底轮询；入队申请/成员变化推送（21511/21512/21513）会主动唤醒 */
const CAPTAIN_POLL_MS = 60 * 1000;
/** 队员一轮 9476 无可加入队伍后的退避曲线，±10% 抖动防多端同相位；起点 10s（12-05 问题1） */
const MEMBER_BACKOFF_MS = [10000, 15000, 20000, 25000, 30000, 40000, 50000, 60000];
/** 630 PLAYER_INFO：按 uid 查玩家资料（应答顶层 serverId=对方基地所在区；读包，失败只降级不阻断） */
const CMD_PLAYER_INFO = 630;
/** 队长区初始化阶段的重拍间隔：白名单 UID 尚未全部试过时只解析、不发 9476，尽快试完一圈 */
const ZONE_PROBE_MS = 2000;
/** 按区查询连续未见到该队长的容忍拍数：达到后清区重解析（迁服/换区自愈） */
const ZONE_MISS_MAX = 3;

/** 面板 UID 清单归一：保留精确字符串、按 UID 去重、排除取消勾选项。 */
export function sanitizeTeamUids(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const row of raw) {
    if (!row || row.on === false) continue;
    const uid = row.uid == null ? '' : String(row.uid);
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    out.push({ uid: uid, name: String(row.name || ''), on: true });
  }
  return out;
}

/** 三槽预设：1~8 为游戏战斗预设，0=空槽；保留重复预设。 */
export function sanitizeTeamPresets(raw) {
  const out = [0, 0, 0];
  if (Array.isArray(raw)) {
    for (let i = 0; i < 3; i++) {
      const n = Math.floor(Number(raw[i]) || 0);
      out[i] = n >= 1 && n <= 8 ? n : 0;
    }
  }
  return out;
}

function isOk(r) {
  return !!r && (r.ok === undefined ? Number(r.code) === 0 : !!r.ok);
}

/** 结果未知（未发出/超时，code=-1 或无结果）：需等权威快照对账后才允许重试；业务拒绝可立即按新快照重判。 */
function isUncertain(r) {
  return !r || Number(r.code) === -1;
}

function uidText(v) {
  if (v == null) return '';
  try {
    return String(v);
  } catch (e) {
    return '';
  }
}

/** 9487 只投影线上六类字段；Battle 内部 heroCap/skinId/preset* 不得泄漏。 */
export function teamMarchPayload(data) {
  return {
    marchType: 172,
    armyList: (data.armyListNew || data.armyList || []).map((a) => ({
      pos: a.pos,
      armyId: a.armyId,
      armyNum: a.armyNum,
    })),
    armyListNew: (data.armyListNew || data.armyList || []).map((a) => ({
      pos: a.pos,
      armyId: a.armyId,
      armyNum: a.armyNum,
    })),
    heroList: (data.heroList || []).slice(),
    trapList: [],
    formation: data.formation | 0,
    formationV2: data.formationV2 | 0,
    extraArmy:
      data.extraArmy && data.extraArmy.armyId
        ? { armyId: data.extraArmy.armyId, armyNum: data.extraArmy.armyNum | 0 }
        : null,
  };
}

export class TeamEngine {
  #env;
  #cycle = null;
  #active = false;
  #applied = new Set();
  #approved = new Set();
  #unknownApply = new Set();
  #unknownApprove = new Set();
  #unknownMarch = new Set();
  #createPending = false;
  #createUncertainUntil = 0;
  /** @type {number} 最近一次 9479 审批名单拉取时刻（毫秒；APPLY_LIST_MIN_MS 节流基准） */
  #lastApplyListAt = 0;
  /** 协议符号缺失告警闩：只在进入缺失态时打一行，恢复时再打一行（含缺失键名与解析值） */
  #warnedProtocols = false;
  /** 9470 最近一次拉取时刻（节流） */
  #infoGetAt = 0;
  /** 阶段边界已过但服务端快照未推进的连续补拉次数：超过 2 分钟退避为低频探活 */
  #boundaryMisses = 0;
  /** 队员退避档位与「配置+窗口」键：早醒不清零，配置/窗口变化或申请成功才归零 */
  #backoffIdx = 0;
  #backoffKey = '';
  /** 最近一次窗口闸日志的状态值（同状态不重复打，防 2s 拍刷屏） */
  #gateLogged = null;
  /** 场次闸最近一次拦截原因（同原因不重复打，防 2s/60s 拍刷屏） */
  #sessionLogged = null;
  /** 各写动作连续业务拒绝计数：同动作连续 2 次拒绝即熔断到阶段边界，成功即清零 */
  #rejectStreak = new Map();
  /** 熔断截止时刻：到期前整拍睡，不发任何组队包（跨窗口自然过期） */
  #rejectLockUntil = 0;
  /** 业务拒绝后置位：下一拍强制补拉 9470，纠正本地陈旧的场次/阶段快照 */
  #forceInfo = false;
  /** 成功派兵闩必须跨 pause/resume 的引擎重建；页面刷新自然清空。 */
  static #deployed = new Set();
  /** 自动出发（9486）记账：键 = teamId+开战时刻，跨 pause/resume 不重发；页面刷新自然清空。 */
  static #goSent = new Set();
  /** 自动出发放弃闩：键 = teamId+开战时刻；明确业务拒绝或重试用尽后本场不再发。 */
  static #goHalted = new Set();
  /** 出发结果公告（面板只读展示）：最近一次成功/重试/放弃的文案。 */
  static #goNote = '';
  /** 战斗阶段锚点（state=4 首次观测的 fightMs/now）：延迟出发从开战时刻起算，快照缺 fightMs 时固定不回退。 */
  #goAnchorAt = 0;
  /** 自动出发等待日志闩：延迟等待/等派兵各只打一行，防每拍刷屏。 */
  #goWaitKey = '';
  /** 本次出发的记账键：换场次（键变）重置重试计数与下次重试时刻。 */
  #goKey = '';
  /** 本场出发失败累计次数（成功/换场次归零）。 */
  #goAttempts = 0;
  /** 下次允许重试的时刻（毫秒；0=无等待）。 */
  #goNextAt = 0;
  /** @type {Map<string,number>} 队长 uid → 所在区（630 serverId；仅本场次有效，换场次清空重查） */
  #leaderZone = new Map();
  /** @type {Map<string,number>} 队长 uid → 按区查询连续未见到该队长的拍数（到 ZONE_MISS_MAX 清区重查） */
  #zoneMiss = new Map();
  /** @type {Set<string>} 本场次已尝试解析过区的队长 uid（成功或失败；全部试过一圈后才开始发 9476） */
  #zoneTried = new Set();
  /** 区解析轮转游标：多个队长分摊到不同拍，不在一拍里连打 630 */
  #zoneLearnCursor = 0;
  /** 已缓存区的轮转游标：9476 的 sid 是单值，多队长分拍轮换分区查询 */
  #zoneCursor = 0;
  /** 区初始化窗口键 = 白名单 + 场次；变化即清空 UID→区表，本场次从头解析 */
  #zoneWindowKey = '';

  constructor(env) {
    this.#env = env;
  }

  start(ctx) {
    if (this.#active) return;
    this.#active = true;
    const p = this.#env.secret.teamProtocols();
    for (const key of ['pushTeam', 'pushMember', 'pushApply']) {
      if (p[key] > 0) ctx.on.push(p[key], () => this.#reconcile());
    }
    this.#cycle = createCycle({
      alive: () => this.#active && this.#env.alive(),
      fallback: TEAM_SCAN_MS,
      label: 'team',
      log: this.#env.log,
      run: () => this.#tick(),
    });
    this.#cycle.kick();
  }

  stop() {
    this.#active = false;
    if (this.#cycle) this.#cycle.dispose();
    this.#cycle = null;
  }

  kick() {
    if (this.#active && this.#cycle) this.#cycle.kick();
  }

  /**
   * 队伍类推送即一次权威对账：解锁“结果未知”的申请/审批/派兵闩，由下一拍按新快照重判。
   * 业务拒绝从不上闩，因此这里的清空不会误放一个仍在退避的写请求。
   */
  #reconcile() {
    this.#unknownApply.clear();
    this.#unknownApprove.clear();
    this.#unknownMarch.clear();
    this.kick();
  }

  /** 当前有效的用户配置；每次现读，开关/模式变化经 reactor configure 即时生效。 */
  #cfg() {
    const c = this.#env.cfg().team || {};
    return {
      mode: c.mode === 'member' ? 'member' : 'leader',
      // 参赛场次：空串=不设闸（旧装配兼容，退回原行为）；index.js 归一后恒为 sat/sun
      day: c.day === 'sun' ? 'sun' : c.day === 'sat' ? 'sat' : '',
      uids: Array.isArray(c.uids) ? c.uids : [],
      autoMarch: c.autoMarch === true,
      autoGo: c.autoGo === true,
      goDelayMin: Math.max(0, Math.min(60, Math.floor(Number(c.goDelayMin) || 0))),
      presets: sanitizeTeamPresets(c.presets),
    };
  }

  #secret(protocol, cmd, body) {
    return this.#env.net.sendGuarded(cmd, body || {}, { protocol: protocol });
  }

  #live() {
    return this.#active && this.#env.alive();
  }

  /** 活动快照（只读）；旧装配/测试桩未提供 activitySnapshot 时回 null（退回旧节拍）。 */
  #snapshot() {
    const secret = this.#env.secret;
    return typeof secret.activitySnapshot === 'function' ? secret.activitySnapshot() : null;
  }

  /**
   * 拉一次活动快照（9470，body {uid}）。仅在快照缺失/活动已关/刚跨过阶段边界时补拉；
   *   与游戏 PabActivityTimeBar.refreshData 同范式——客户端不存周历表，阶段推进只信服务端 info。
   * @param {object} p teamProtocols 快照
   * @param {string} selfUid 本人 UID
   */
  async #refreshActivity(p, selfUid) {
    const secret = this.#env.secret;
    if (!p.infoGet || typeof secret.noteActivityInfo !== 'function') return;
    const snap = this.#snapshot();
    const now = Date.now();
    // 业务拒绝后强制补拉一次（仍受 3s 节流）：场次/阶段可能已在服务端变化，
    // 先用权威 info 纠偏，再让下一拍闸按新快照重判。
    const force = this.#forceInfo;
    const stale =
      force || !snap || !(snap.endMs > now) || (snap.stageEndMs > 0 && now >= snap.stageEndMs);
    if (!stale) {
      this.#boundaryMisses = 0;
      return;
    }
    if (this.#infoGetAt && now - this.#infoGetAt < INFO_GET_MIN_MS) return;
    this.#infoGetAt = now;
    const r = await this.#secret('sendPBV2', p.infoGet, selfUid ? { uid: selfUid } : {});
    if (!this.#live()) return;
    if (!isOk(r)) {
      // 读通道失败不影响旧快照继续用；按探活节拍下一轮再试（不 warn，防整夜刷）
      this.#env.log.debug('team: activity info pull failed (code=%s).', r ? r.code : -1);
      return;
    }
    const data = r.data || {};
    this.#forceInfo = false;
    secret.noteActivityInfo(data.info || data);
  }

  /**
   * 下一拍睡多久（毫秒；0 = 无快照知识，调用方维持旧节拍）：
   *   - 活动已关：10min 低频探活；
   *   - 休赛/战斗/本场结束（state 1/4/5）：睡到 currStageEndTimeMs；state 5 的 stageEnd=0 时按
   *     battleTimeMsList-prepareTimeSec 预算下一窗口（跨周历也不会漏）；封顶 6h；
   *   - 边界刚过但服务端快照尚未换挡：3s 补拉，连续 2 分钟无推进即退避。
   * @param {object|null} snap activitySnapshot
   * @returns {number} 毫秒
   */
  #sleepDelay(snap) {
    const now = Date.now();
    if (!snap) return 0;
    if (snap.endMs > 0 && snap.endMs <= now) return IDLE_POLL_MS;
    let wake = 0;
    if (snap.state === 5 || snap.state === 0) {
      if (snap.startMs > now) {
        wake = snap.startMs;
      } else {
        const prepMs = Math.max(0, snap.prepareSec) * 1000;
        for (const t of snap.battlesMs || []) {
          if (t > now) {
            wake = Math.max(prepMs > 0 ? t - prepMs : t, now);
            break;
          }
        }
        if (!wake && snap.endMs > now) wake = snap.endMs;
        if (!wake) return IDLE_POLL_MS;
      }
    } else if (snap.stageEndMs > now) {
      this.#boundaryMisses = 0;
      wake = snap.stageEndMs;
    } else if (snap.stageEndMs > 0) {
      if (this.#boundaryMisses < BOUNDARY_RETRY_MAX) {
        this.#boundaryMisses += 1;
        return BOUNDARY_RETRY_MS;
      }
      return IDLE_POLL_MS;
    } else {
      return IDLE_POLL_MS;
    }
    const d = wake - now;
    if (d <= 0) return BOUNDARY_RETRY_MS;
    return Math.min(Math.max(d, BOUNDARY_RETRY_MS), MAX_SLEEP_MS);
  }

  /** 场次闸日志：只在拦截原因变化时打一行（改配置/报名后原因翻转即重打）。 */
  #logSession(reason, day) {
    if (this.#sessionLogged === reason) return;
    this.#sessionLogged = reason;
    this.#env.log.info(
      'team: session gate closed (day=%s, reason=%s); no team write until it resolves.',
      day || '-',
      reason,
    );
  }

  /** 窗口闸日志：只在 state 变化时打一行，避免每秒一次的 `idle` 刷屏。 */
  #logGate(snap) {
    if (!snap || this.#gateLogged === snap.state) return;
    this.#gateLogged = snap.state;
    const until = snap.stageEndMs || snap.fightMs || 0;
    this.#env.log.info(
      'team: idle (state=%d, next boundary in %ds).',
      snap.state,
      until > Date.now() ? Math.round((until - Date.now()) / 1000) : 0,
    );
  }

  /** 队伍内是否为队长模式下的队长本人（决定 60s 兜底轮询还是 4s 快照对账）。 */
  #captain(tc, c) {
    const self = tc && tc.selfUid;
    return c.mode === 'leader' && !!self && self === uidText(tc.team && tc.team.uid);
  }

  /** 队员退避键 = 白名单 + 当前窗口；变化即归零（换窗口/改名单重新从 10s 起）。 */
  #syncBackoffKey(c, snap) {
    const key =
      c.uids.map((r) => r.uid).join(',') + '|' + (snap ? snap.stageEndMs || snap.fightMs : 0);
    if (key === this.#backoffKey) return;
    this.#backoffKey = key;
    this.#backoffIdx = 0;
  }

  /**
   * 区初始化窗口：白名单或场次变化时清空 UID→区表，本场次从头解析。
   *   区不跨场次缓存（630 一次读包即可重建），避免迁服/换区后沿用陈旧分区。
   * @param {object} c #cfg() 产物
   * @param {object|null} snap activitySnapshot
   */
  #syncZoneWindow(c, snap) {
    const key =
      c.uids.map((r) => r.uid).join(',') + '|' + (snap ? snap.fightMs || snap.stageEndMs : 0);
    if (key === this.#zoneWindowKey) return;
    this.#zoneWindowKey = key;
    this.#leaderZone.clear();
    this.#zoneMiss.clear();
    this.#zoneTried.clear();
    this.#zoneLearnCursor = 0;
    this.#zoneCursor = 0;
  }

  #resetBackoff() {
    this.#backoffIdx = 0;
    this.#backoffKey = '';
  }

  /** 队员一轮 9476 无果后的下一拍间隔：5s→10s→…→60s，±10% 抖动；早醒不重置档位。 */
  #memberDelay() {
    const idx = Math.min(this.#backoffIdx, MEMBER_BACKOFF_MS.length - 1);
    if (this.#backoffIdx < MEMBER_BACKOFF_MS.length - 1) this.#backoffIdx += 1;
    return Math.round(MEMBER_BACKOFF_MS[idx] * (0.9 + Math.random() * 0.2));
  }

  /**
   * 队员模式：逐拍解析白名单队长的所在区（630 PLAYER_INFO → data.serverId）。
   *   待解析名单 = 本场次还没试过的 uid（游标轮转，一拍最多查一个）；
   *   全部试过一圈后，失败的 uid 留在重试队列，每拍补查一个，直到解析成功或场次结束。
   *   查不到不写区表，只记失败（下拍继续）；只读包失败不影响找队主流程。
   * @param {object} c #cfg() 产物
   */
  async #learnLeaderZone(c) {
    const all = c.uids.map((row) => uidText(row && row.uid)).filter(Boolean);
    if (!all.length) return;
    const fresh = all.filter((uid) => !this.#zoneTried.has(uid));
    const retry = all.filter((uid) => this.#zoneTried.has(uid) && !this.#leaderZone.has(uid));
    const pool = fresh.length ? fresh : retry;
    if (!pool.length) return;
    const uid = pool[this.#zoneLearnCursor % pool.length];
    this.#zoneLearnCursor += 1;
    this.#zoneTried.add(uid);
    const r = await this.#env.net.sendGuarded(CMD_PLAYER_INFO, { uid: uid }, { gate: false });
    if (!this.#live()) return;
    let d = isOk(r) ? r.data : null;
    // 应答 data 可能是 JSON 文本（报文实证），解析后取顶层 serverId
    if (typeof d === 'string') {
      try {
        d = JSON.parse(d);
      } catch (e) {
        d = null;
      }
    }
    const sid = d && Number(d.serverId) > 0 ? Math.floor(Number(d.serverId)) : 0;
    if (!sid) return;
    this.#leaderZone.set(uid, sid);
    this.#zoneMiss.delete(uid);
    this.#env.log.info('team: leader zone resolved (uid=%s, sid=%s).', uid, sid);
  }

  /**
   * 本拍 9476 用哪个 sid：已解析区的队长按游标轮换；无区回 0（全服列表兜底）。
   * @param {object} c #cfg() 产物
   * @returns {number} 区号（0=全服）
   */
  #pickZone(c) {
    const zones = [];
    for (const row of c.uids) {
      const uid = uidText(row && row.uid);
      const sid = uid ? this.#leaderZone.get(uid) : 0;
      if (sid && zones.indexOf(sid) < 0) zones.push(sid);
    }
    if (!zones.length) return 0;
    const sid = zones[this.#zoneCursor % zones.length];
    this.#zoneCursor += 1;
    return sid;
  }

  async #tick() {
    if (!this.#live()) return OFFSCENE_MS;
    if (!this.#env.teamActive()) return OFFSCENE_MS;
    const c = this.#cfg();
    if (!c.uids.length) return TEAM_SCAN_MS;
    const allowed = new Set(c.uids.map((r) => r.uid));
    const p = this.#env.secret.teamProtocols();
    let tc = this.#env.secret.teamContext();
    // 连续业务拒绝熔断：到点前整拍睡，不发任何组队包；到期自然恢复并按最新快照重判。
    if (this.#rejectLockUntil > Date.now()) return this.#rejectLockUntil - Date.now();
    this.#rejectLockUntil = 0;
    let snap = this.#snapshot();
    if (p.infoGet) {
      await this.#refreshActivity(p, tc.selfUid);
      if (!this.#live()) return OFFSCENE_MS;
      snap = this.#snapshot();
      tc = this.#env.secret.teamContext(); // 9470 落地后重取：阶段换挡即时生效
    }
    // 自动出发（12-05 问题2）：放在 !tc.ok 与场次闸之前——开战后（state=4）组队写包已全关，
    //   但 9486 出发正要在此时由队长发（21512 status 0→1→2，全队进战场）。
    if (c.autoGo && snap && Number(snap.state) === 4 && tc.team) {
      const goSleep = await this.#autoGoStep(p, tc, snap, c);
      if (goSleep > 0) return goSleep;
    }
    if (!tc.ok) {
      this.#logGate(snap);
      const delay = this.#sleepDelay(snap);
      return delay > 0 ? delay : TEAM_SCAN_MS;
    }
    this.#gateLogged = null;
    const needed = ['info'];
    if (c.mode === 'leader') needed.push('create', 'applyList', 'approve');
    else needed.push('teams', 'apply');
    if (c.autoMarch) needed.push('march');
    if (needed.some((key) => !p[key])) {
      if (!this.#warnedProtocols) {
        const missing = needed.filter((key) => !p[key]);
        this.#env.log.warn(
          'team: protocol symbols incomplete (missing=%s, resolved=%s); idle until reprobe succeeds.',
          missing.join(','),
          needed.map((key) => key + '=' + (Number(p[key]) || 0)).join(','),
        );
        this.#warnedProtocols = true;
      }
      return TEAM_SCAN_MS;
    }
    if (this.#warnedProtocols) {
      this.#env.log.info('team: protocol symbols recovered; team writes resumed.');
      this.#warnedProtocols = false;
    }

    // 场次闸（session.js）：报名场次必须等于参赛场次且尚未开战，否则服务端按 FAQ10/FAQ23 拒绝；
    // 未报名(fightTime=0)游戏内连组队按钮都不出（PabTeamBtn），同样停写等服务端自动登记/玩家选场次。
    // 参赛场次取 effectiveDay：配置场次已过、另一场未开战且本号报名未指向已过场次时跟随当日场
    //   （旧档默认 sat，周日不跟随就会整场停在已过的周六场空转）；是否放行仍由 sessionGate 复核。
    const day = effectiveDay(c.day, snap, Date.now());
    const gate = sessionGate(snap, day, Date.now());
    if (!gate.ok) {
      this.#logSession(gate.reason, day);
      // 未报名/报名场次还在未来：玩家可能刚在游戏内改选，60s 重判一次；
      // 报名场次已过（周六已参加/已错过且配置周日）：报名自战备阶段起冻结（FAQ4/17/19），
      // 本窗口内不会再变，直接睡到阶段边界，窗口内不空转、不发包。
      const cap = this.#sleepDelay(snap);
      const fightMs = Number(snap && snap.fightMs) || 0;
      const pollable =
        gate.reason === 'not-signed' || (gate.reason === 'sign-mismatch' && fightMs > Date.now());
      const want = pollable ? SIGN_POLL_MS : cap;
      const delay = cap > 0 ? Math.min(want, cap) : want;
      return delay > 0 ? delay : TEAM_SCAN_MS;
    }
    this.#sessionLogged = null;

    // 窗口内但已到开战前止损窗：建队/申请都来不及走完审批与派兵，停写等开战
    if (snap && snap.fightMs > 0 && Date.now() >= snap.fightMs - APPLY_CUTOFF_MS && !tc.team) {
      const delay = this.#sleepDelay(snap);
      return delay > 0 ? delay : TEAM_SCAN_MS;
    }

    // 已有队伍时不发 9475：以游戏 Handler 已更新的 myTeam + 推送为准。
    if (tc.team) {
      this.#resetBackoff();
      await this.#inTeam(tc, p, c, allowed);
      return this.#captain(tc, c) ? CAPTAIN_POLL_MS : TEAM_SETTLED_MS;
    }

    const info = await this.#secret('sendPBV2', p.info, {});
    if (!this.#live()) return OFFSCENE_MS;
    if (!isOk(info)) {
      this.#reject('team-info', info);
      return TEAM_SCAN_MS;
    }
    const team = info.data && info.data.team;
    if (team) {
      this.#resetBackoff();
      const ctx = { team: team, selfUid: tc.selfUid };
      await this.#inTeam(ctx, p, c, allowed);
      return this.#captain(ctx, c) ? CAPTAIN_POLL_MS : TEAM_SETTLED_MS;
    }

    if (c.mode === 'leader') {
      if (!this.#createPending && Date.now() >= this.#createUncertainUntil) {
        await this.#create(p);
        return TEAM_SCAN_MS;
      }
      return TEAM_SCAN_MS;
    }

    // 队员：一轮 9476 找不到可加入的白名单队伍即升档退避（10s→60s，±10% 抖动）。
    this.#syncZoneWindow(c, snap);
    this.#syncBackoffKey(c, snap);
    // 先解析白名单队长 uid→区：本场次尚未全部试过时不发 9476（初始化优先，尽快试完一圈）；
    //   全部试过一圈后有区的按 sid 轮转查询，全失败的退回全服列表兜底；
    //   失败的 uid 每拍补查一个（游标重试），直到解析成功或场次结束。
    await this.#learnLeaderZone(c);
    if (!this.#live()) return OFFSCENE_MS;
    const probing = c.uids.some((row) => {
      const uid = uidText(row && row.uid);
      return !!uid && !this.#zoneTried.has(uid);
    });
    if (probing) return ZONE_PROBE_MS;
    const zone = this.#pickZone(c);
    const zoneUids =
      zone > 0
        ? c.uids
            .map((row) => uidText(row && row.uid))
            .filter((uid) => this.#leaderZone.get(uid) === zone)
        : [];
    const list = await this.#secret('sendPBV2', p.teams, zone > 0 ? { sid: zone } : {});
    if (!this.#live()) return OFFSCENE_MS;
    if (!isOk(list)) {
      this.#reject('team-list', list);
      return this.#memberDelay();
    }
    const teams = list.data && Array.isArray(list.data.team) ? list.data.team : [];
    // 9476 列表是权威快照：上一轮超时的申请闩到此对账，若目标仍未 applied 则下一拍可重试。
    this.#unknownApply.clear();
    const present = new Set();
    const seenLeaders = new Set();
    let target = null;
    for (const t of teams) {
      if (!t) continue;
      const tid0 = uidText(t.id);
      if (!tid0) continue;
      present.add(tid0);
      const leaderUid = uidText(t.uid);
      if (leaderUid) seenLeaders.add(leaderUid);
      // 应答 leaderSid 是队伍分区权威：白名单队长的缓存区与之不符时以服务端为准
      const lsid = Math.floor(Number(t.leaderSid) || 0);
      const known = allowed.has(leaderUid) ? this.#leaderZone.get(leaderUid) : 0;
      if (lsid > 0 && allowed.has(leaderUid) && known !== lsid) {
        this.#leaderZone.set(leaderUid, lsid);
        this.#zoneMiss.delete(leaderUid);
        if (known) {
          this.#env.log.info('team: leader zone corrected (uid=%s, sid=%s).', leaderUid, lsid);
        }
      }
      if (!allowed.has(leaderUid) || leaderUid === tc.selfUid) continue;
      if (t.applied) {
        this.#applied.add(tid0);
        continue;
      }
      if (Number(t.members) >= Number(t.maxMembers)) continue;
      target = t;
      break;
    }
    // 按区查询未见到该队长：连续 ZONE_MISS_MAX 拍视为缓存区过期（迁服/换区），清缓存重查 630；
    //   列表里出现过（哪怕满员/已申请）即视为区正确。
    for (const uid of zoneUids) {
      if (seenLeaders.has(uid)) continue;
      const misses = (this.#zoneMiss.get(uid) || 0) + 1;
      if (misses >= ZONE_MISS_MAX) {
        this.#leaderZone.delete(uid);
        this.#zoneMiss.delete(uid);
        this.#env.log.info('team: leader zone stale (uid=%s); re-resolving.', uid);
      } else {
        this.#zoneMiss.set(uid, misses);
      }
    }
    // 已消失的队伍释放记账，避免跨窗口闩死
    for (const key of this.#applied) {
      if (!present.has(key)) this.#applied.delete(key);
    }
    if (!target) return this.#memberDelay();
    const tid = uidText(target.id);
    if (!tid || this.#applied.has(tid) || this.#unknownApply.has(tid)) return this.#memberDelay();
    const r = await this.#secret('sendPBV2', p.apply, { teamId: target.id, op: 1 });
    if (!this.#live()) return OFFSCENE_MS;
    if (!isOk(r)) {
      if (isUncertain(r)) this.#unknownApply.add(tid); // 仅未发出/超时上闩，业务拒绝按快照重判
      this.#reject('team-apply', r);
      return this.#memberDelay();
    }
    if (!r.data || Number(r.data.ok) !== 1) {
      this.#env.log.info('team: apply not accepted (ok=%s).', r.data && r.data.ok);
      return this.#memberDelay();
    }
    this.#resetBackoff();
    this.#applied.add(tid);
    this.#zoneMiss.delete(uidText(target.uid));
    this.#rejectStreak.delete('team-apply');
    this.#env.log.info('team: applied to leader %s.', uidText(target.uid));
    return 1200;
  }

  async #create(p) {
    this.#createPending = true;
    const r = await this.#secret('sendPBV2', p.create, {});
    this.#createPending = false;
    if (!this.#live()) return;
    if (!isOk(r)) {
      // 未发出/超时：必须先经 9475 权威对账，宽限期内不得重复建队。
      this.#createUncertainUntil = Date.now() + CREATE_UNCERTAIN_MS;
      this.#reject('team-create', r);
      return;
    }
    const team = r.data && r.data.team;
    this.#createUncertainUntil = Date.now() + CREATE_UNCERTAIN_MS;
    if (team) {
      this.#rejectStreak.delete('team-create');
      this.#env.log.info('team: created team %s.', uidText(team.id));
    }
  }

  async #inTeam(tc, p, c, allowed) {
    const team = tc.team;
    const tid = uidText(team && team.id);
    if (!tid) return;
    const self = tc.selfUid;
    const leader = uidText(team.uid);
    const members = Array.isArray(team.member) ? team.member : [];
    const mine = self ? members.find((m) => m && uidText(m.uid) === self) : null;
    const isLeader = !!self && self === leader;

    if (c.mode === 'leader') {
      // 已加入别人的队伍时只做派兵，不越权审批；切回队长模式也不会把它当自己的队。
      if (isLeader) {
        // 审批名单拉取限频（12-05 问题1）：推送风暴下每拍都敲 9479 会高频刷请求，
        //   10s 内只拉一次；成员对账与派兵不受影响。
        const now0 = Date.now();
        if (!this.#lastApplyListAt || now0 - this.#lastApplyListAt >= APPLY_LIST_MIN_MS) {
          this.#lastApplyListAt = now0;
          const list = await this.#secret('sendPBV2', p.applyList, { teamId: team.id });
          if (!this.#live()) return;
          if (!isOk(list)) {
            this.#reject('team-apply-list', list);
            return;
          }
          const apply = list.data && Array.isArray(list.data.apply) ? list.data.apply : [];
          // 审批成功只代表那一拍已处理；名单/成员均已不含该 UID 时允许离队后重新申请再审批。
          // 仍出现在成员或待审批名单里的键继续保留，避免推送先后顺序造成重复审批。
          const present = new Set([
            ...apply.map((row) => uidText(row && row.uid)),
            ...members.map((m) => uidText(m && m.uid)),
          ]);
          for (const key of this.#approved) {
            const sep = key.indexOf(':');
            if (key.slice(0, sep) === tid && !present.has(key.slice(sep + 1)))
              this.#approved.delete(key);
          }
          // applyList 是权威快照：本轮到达即结束“审批结果未知”窗口，下一拍按新快照重判，
          // 避免一次超时把该 UID 永久卡死；业务拒绝从未入闩，不受影响。
          for (const key of this.#unknownApprove) {
            const sep = key.indexOf(':');
            if (key.slice(0, sep) === tid) this.#unknownApprove.delete(key);
          }
          for (const row of apply) {
            const uid = uidText(row && row.uid);
            if (!uid || uid === self || !allowed.has(uid)) continue;
            if (members.some((m) => m && uidText(m.uid) === uid)) continue;
            const key = tid + ':' + uid;
            if (this.#approved.has(key) || this.#unknownApprove.has(key)) continue;
            const r = await this.#secret('sendPBV2', p.approve, { uid: row.uid, op: 1 });
            if (!this.#live()) return;
            if (!isOk(r)) {
              if (isUncertain(r)) this.#unknownApprove.add(key); // 仅未发出/超时上闩
              this.#reject('team-approve', r);
              return;
            }
            if (!r.data || Number(r.data.ok) !== 1) {
              this.#env.log.info(
                'team: approve %s not accepted (ok=%s).',
                uid,
                r.data && r.data.ok,
              );
              return;
            }
            this.#approved.add(key);
            this.#rejectStreak.delete('team-approve');
            this.#env.log.info('team: approved member %s.', uid);
            break; // 一拍一个审批，下一轮按新成员快照继续
          }
        }
      }
    } else if (!mine && leader && allowed.has(leader)) {
      // 队员模式看到自己已进白名单队长的队伍，但快照短暂缺本人时不申请、不重复派兵。
      return;
    }

    if (c.autoMarch) await this.#march(team, mine, p, c);
  }

  async #march(team, mine, p, c) {
    if (!mine) return;
    const tid = uidText(team.id);
    const round = uidText(team.openTimeMill || '0');
    const key = tid + ':' + round;
    // 游戏用 sendTroops 表示本人是否已派兵：true=已派，false=可派。
    // 派兵成功后的 21512 会把本人更新为 true；未知结果先闩住等推送，不立即重发。
    if (mine.sendTroops) {
      this.#unknownMarch.delete(key);
      return;
    }
    if (!tid || TeamEngine.#deployed.has(key) || this.#unknownMarch.has(key)) return;
    if (p.march <= 0) return;

    const indexes = c.presets.filter((n) => n > 0);
    if (!indexes.length) {
      this.#env.log.debug('team: auto march enabled but all three presets are empty.');
      return;
    }
    const plans = new Battle().plan().presets(indexes).buildMany();
    if (plans.length !== indexes.length) {
      this.#env.log.warn(
        'team: multi-preset build unavailable or a preset failed; no troops sent.',
      );
      return;
    }
    // 原游戏 heroList>0 且 armyList=0 会整单提示并中止；这里整单不发，避免浪费已重算的英雄额度。
    const heroOnly = plans.some((d) => !d.armyListNew.length && d.heroList.length);
    if (heroOnly) {
      this.#env.log.warn(
        'team: hero-only preset slot; add troops to each selected preset before auto march.',
      );
      return;
    }
    const marchList = plans.filter((d) => d.armyListNew.length).map(teamMarchPayload);
    if (!marchList.length) {
      this.#env.log.debug('team: selected presets contain no deployable armies.');
      return;
    }
    const r = await this.#env.net.sendGuarded(
      p.march,
      { marchList: marchList },
      { protocol: 'send' },
    );
    if (!this.#live()) return;
    if (!isOk(r)) {
      // 超时/未发出不立刻重发：等队伍推送对账，避免重复占用三队兵力；业务拒绝按新快照重试。
      if (isUncertain(r)) this.#unknownMarch.add(key);
      this.#reject('team-march', r);
      return;
    }
    TeamEngine.#deployed.add(key);
    this.#rejectStreak.delete('team-march');
    if (TeamEngine.#deployed.size > DEPLOY_KEEP) {
      TeamEngine.#deployed.delete(TeamEngine.#deployed.values().next().value);
    }
    this.#env.log.info('team: deployed %d queues to team %s.', marchList.length, tid);
  }

  /**
   * 自动出发（9486 TES_GO，12-05 问题2）：战斗中(state=4)由队长在「开战后延迟 X 分钟」按出发。
   * 游戏口径：仅队长可按（PabTeamPanel.sendHuntMarchStart 发 {teamId}），成功后 21512 status 0→1→2、
   *   换跨服 ws 进战场；status 非 0 说明已手动/已出发，本场不再发。
   * 判据：本场未发过（static 闩，键=teamId+战斗锚点）、全员 sendTroops=true（未派兵的人会被落下）。
   *   未到延迟点睡到点；未就绪 10s 复查（派兵/成员推送会主动唤醒）。
   * @param {object} p teamProtocols
   * @param {object} tc teamContext
   * @param {object} snap activitySnapshot
   * @param {object} c #cfg() 产物
   * @returns {Promise<number>} 0=不适用（继续原流程）；>0=本拍睡多久
   */
  async #autoGoStep(p, tc, snap, c) {
    if (!p.go) return 0;
    const team = tc.team;
    if (!team) return 0;
    const isLeader = !!tc.selfUid && tc.selfUid === tc.leaderUid;
    if (!isLeader) return 0;
    const tid = uidText(team.id);
    if (!tid) return 0;
    // status 已推进（手动出发/已进战场）：本场不再发，等服务端换阶段后随新场次重判
    if (Number(team.status || 0) !== 0) return 0;
    const fightMs = Number(snap && snap.fightMs) || 0;
    // 锚点优先取当前场次开战时刻（逐场变化）；快照缺 fightMs 时固定首次观测值，防“永远差 X 分钟”。
    //   0 是未置位哨兵，兜底值避开 0（极端 mock 时钟下 Date.now() 可能为 0）。
    if (fightMs > 0) this.#goAnchorAt = fightMs;
    else if (!this.#goAnchorAt) this.#goAnchorAt = Date.now() || 1;
    const key = tid + ':' + this.#goAnchorAt;
    if (TeamEngine.#goSent.has(key)) return 0;
    if (this.#goKey !== key) {
      this.#goKey = key;
      this.#goAttempts = 0;
      this.#goNextAt = 0;
    }
    const goAt = this.#goAnchorAt + c.goDelayMin * 60000;
    const now = Date.now();
    if (now < goAt) {
      if (this.#goWaitKey !== 'd' + key) {
        this.#goWaitKey = 'd' + key;
        this.#env.log.info(
          'team: go scheduled in %ds (fight+%dmin, team %s).',
          Math.round((goAt - now) / 1000),
          c.goDelayMin,
          tid,
        );
      }
      return Math.min(goAt - now, IDLE_POLL_MS);
    }
    // 已放弃本场（明确业务拒绝/重试用尽）：睡到阶段边界，让 #reject 熔断在下一场自然重置
    if (TeamEngine.#goHalted.has(key)) return this.#sleepDelay(snap);
    // 退避未到：早醒（推送/切图 kick）按剩余时长继续睡，不提前再发
    if (this.#goNextAt > now) return Math.min(this.#goNextAt - now, IDLE_POLL_MS);
    const members = Array.isArray(team.member) ? team.member : [];
    const deployed = members.filter((m) => m && m.sendTroops).length;
    if (!members.length || deployed < members.length) {
      if (this.#goWaitKey !== 'w' + key) {
        this.#goWaitKey = 'w' + key;
        this.#env.log.info(
          'team: go waits for all members deployed (%d/%d, team %s).',
          deployed,
          members.length,
          tid,
        );
      }
      return TEAM_SCAN_MS;
    }
    const r = await this.#secret('sendPBV2', p.go, { teamId: team.id });
    if (!this.#live()) return OFFSCENE_MS;
    if (!isOk(r)) {
      this.#reject('team-go', r);
      return this.#goRetry(tid, key, r, snap);
    }
    TeamEngine.#goSent.add(key);
    if (TeamEngine.#goSent.size > DEPLOY_KEEP) {
      TeamEngine.#goSent.delete(TeamEngine.#goSent.values().next().value);
    }
    this.#goWaitKey = '';
    TeamEngine.#goNote = '已出发（' + hhmmss(Date.now()) + '）';
    this.#env.log.info('team: hunt march started (9486 go) for team %s.', tid);
    return OFFSCENE_MS;
  }

  /**
   * 出发失败处置（9486 专用，不进全局两连拒熔断）：
   *   - 终态文案键（REJECT_TERMINAL：场次/报名冻结、战场封闭）→ 本场立即放弃；
   *   - 其余（public907、超时未发出、其他业务拒绝）→ 按 GO_RETRY_BACKOFF_MS 退避重试，
   *     期间队伍状态推送（21512/21513）会让本拍提前以 status≠0 退出，不会对已出发的队空刷；
   *   - 重试次数用尽 → 本场放弃。
   *   放弃时 warn 并写面板「出发状态」公告：玩家没进场时也能看到服务端拒绝原因、改手动出发。
   * @param {string} tid teamId 文本
   * @param {string} key teamId+开战锚点记账键
   * @param {object|null} r sendGuarded 结果
   * @param {object} snap 活动快照
   * @returns {number} 本拍睡多久
   */
  #goRetry(tid, key, r, snap) {
    const code = r ? r.code : -1;
    const reason = rejectKey(r && r.reason);
    const terminal = REJECT_TERMINAL.has(reason);
    this.#goAttempts += 1;
    const at = Date.now();
    if (terminal || this.#goAttempts >= GO_RETRY_MAX) {
      TeamEngine.#goHalted.add(key);
      if (TeamEngine.#goHalted.size > DEPLOY_KEEP) {
        TeamEngine.#goHalted.delete(TeamEngine.#goHalted.values().next().value);
      }
      TeamEngine.#goNote =
        '出发被拒(' + (reason || '未发出') + ')，已停止重试，请手动出发（' + hhmmss(at) + '）';
      this.#env.log.warn(
        'team: go gave up for team %s (code=%s, reason=%s, attempt %d); depart manually.',
        tid,
        code,
        reason || '-',
        this.#goAttempts,
      );
      return this.#sleepDelay(snap);
    }
    const wait = GO_RETRY_BACKOFF_MS[Math.min(this.#goAttempts - 1, GO_RETRY_BACKOFF_MS.length - 1)];
    this.#goNextAt = at + wait;
    TeamEngine.#goNote =
      '出发被拒(' +
      (reason || '未发出') +
      ')，' +
      hhmmss(at + wait) +
      ' 重试 ' +
      this.#goAttempts +
      '/' +
      GO_RETRY_MAX;
    this.#env.log.info(
      'team: go retry in %ds (attempt %d/%d, code=%s, reason=%s).',
      Math.round(wait / 1000),
      this.#goAttempts,
      GO_RETRY_MAX,
      code,
      reason || '-',
    );
    return wait;
  }

  #reject(action, r) {
    const code = r ? r.code : -1;
    const reason = r && r.reason;
    if (code === -1) {
      this.#env.log.warn('team: %s was not sent or timed out; awaiting reconciliation.', action);
      return;
    }
    this.#env.log.info('team: %s rejected (code=%s, reason=%s).', action, code, reason || '-');
    if (!WRITE_ACTIONS.has(action)) return;
    // 出发是整场一次的时效动作：public907 历史上重试 3~4s 即恢复，失败处置交给 #goRetry 的
    //   独立退避（用尽/明确业务拒绝才放弃并提示手动出发），不得计入全局两连拒熔断。
    if (action === 'team-go') return;
    // 业务拒绝：置位强制补拉，下一拍先用 9470 纠偏再按新快照重判；
    // 终态文案键（场次/报名冻结、战场封闭）首次即熔断，纠偏顺延到熔断到期后的第一拍；
    // 其余拒绝连续两次才熔断，避免固定节拍撞同一堵墙（建队 10s、审批/派兵 4s+）。
    this.#forceInfo = true;
    const key = rejectKey(reason);
    const terminal = REJECT_TERMINAL.has(key);
    const n = (this.#rejectStreak.get(action) || 0) + 1;
    this.#rejectStreak.set(action, n);
    if (!terminal && n < 2) return;
    const cap = this.#sleepDelay(this.#snapshot());
    this.#rejectLockUntil = Date.now() + (cap > 0 ? cap : MAX_SLEEP_MS);
    this.#rejectStreak.clear();
    this.#env.log.warn(
      terminal
        ? 'team: %s rejected (code=%s, reason=%s); terminal reject, team writes paused until next boundary.'
        : 'team: %s rejected twice (code=%s, reason=%s); team writes paused until next boundary.',
      action,
      code,
      key || '-',
    );
  }

  /**
   * 面板「出发状态」只读公告：最近一次自动出发的结果（成功/重试中/已放弃请手动出发）。
   *   public907 等瞬态拒绝若重试用尽，这里会留下服务端原因与时刻，玩家不必翻日志。
   * @returns {string} 无记录回 '—'
   */
  static goStatusText() {
    return TeamEngine.#goNote || '—';
  }
}
