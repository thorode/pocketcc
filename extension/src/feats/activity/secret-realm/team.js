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
 *
 * 报文实证 dashcam-rec-20261129T192914-夺宝.ndjson 等：
 *   9475 {}=>{} 或 {team}；9476 {}=>{team:[{id,uid,members,maxMembers,applied}]}；
 *   9478 {teamId,op:1}=>{ok:1,joinTeam:false}；9487 主通道 {marchList:[...]}；
 *   21511 入队申请推送；21512/21513 队伍/成员推送。
 * 审批 9479/9480 与申请推送 21511 由游戏源码确认（录制未覆盖），仍按同一 ACL/协议解析路径接入。
 *
 * 节拍：
 *   - 队员：一轮 9476 找不到可加入的白名单队伍即主动退避 5s→10s→…→60s（±10% 抖动）；
 *     早醒（推送/切图）不清零，配置或窗口变化、申请成功才归零。开战前 5min 停写。
 *   - 队长：审批/成员对账以 21511/21512/21513 推送唤醒为主，60s 定时轮询兜底。
 *
 * 安全约束：
 *   - 只在非秘境战场跑（teamActive 闸）：进图后队伍已定型、派兵已完成，建队/审批/派兵均无意义。
 *   - Int64 只用 String 比较，请求透传原对象；绝不 Number 化。
 *   - 队长只审批勾选白名单；队员只申请勾选白名单队长的可加入队伍。
 *   - 不自动退队、不准备、不开始战斗；只派兵。
 *   - 9487 成功后按 teamId+openTime 记账，不因 sendTroops 暂留 false 立即重发。
 *   - 写请求超时后不盲重试：建队先查权威队伍信息，审批/派兵等下一轮推送或快照对账。
 */
import { Battle } from '../../../core/battle.js';
import { createCycle } from '../../../core/cycle.js';

/** 无队伍时建队/列表扫描间隔；队伍内对账间隔 */
const TEAM_SCAN_MS = 2000;
const TEAM_SETTLED_MS = 4000;
/** 建队结果不明后的对账宽限；期间即使读到旧快照也不重复建队 */
const CREATE_UNCERTAIN_MS = 10000;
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
/** 队长兜底轮询；入队申请/成员变化推送（21511/21512/21513）会主动唤醒 */
const CAPTAIN_POLL_MS = 60 * 1000;
/** 队员一轮 9476 无可加入队伍后的退避曲线，±10% 抖动防多端同相位 */
const MEMBER_BACKOFF_MS = [5000, 10000, 15000, 20000, 25000, 30000, 40000, 50000, 60000];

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
  /** 成功派兵闩必须跨 pause/resume 的引擎重建；页面刷新自然清空。 */
  static #deployed = new Set();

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
      uids: Array.isArray(c.uids) ? c.uids : [],
      autoMarch: c.autoMarch === true,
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
    const stale = !snap || !(snap.endMs > now) || (snap.stageEndMs > 0 && now >= snap.stageEndMs);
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

  /** 队员退避键 = 白名单 + 当前窗口；变化即归零（换窗口/改名单重新从 5s 起）。 */
  #syncBackoffKey(c, snap) {
    const key =
      c.uids.map((r) => r.uid).join(',') + '|' + (snap ? snap.stageEndMs || snap.fightMs : 0);
    if (key === this.#backoffKey) return;
    this.#backoffKey = key;
    this.#backoffIdx = 0;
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

  async #tick() {
    if (!this.#live()) return OFFSCENE_MS;
    if (!this.#env.teamActive()) return OFFSCENE_MS;
    const c = this.#cfg();
    if (!c.uids.length) return TEAM_SCAN_MS;
    const allowed = new Set(c.uids.map((r) => r.uid));
    const p = this.#env.secret.teamProtocols();
    let tc = this.#env.secret.teamContext();
    let snap = this.#snapshot();
    if (p.infoGet) {
      await this.#refreshActivity(p, tc.selfUid);
      if (!this.#live()) return OFFSCENE_MS;
      snap = this.#snapshot();
      tc = this.#env.secret.teamContext(); // 9470 落地后重取：阶段换挡即时生效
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
        this.#env.log.warn('team: protocol symbols incomplete; idle until reprobe succeeds.');
        this.#warnedProtocols = true;
      }
      return TEAM_SCAN_MS;
    }
    this.#warnedProtocols = false;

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

    // 队员：一轮 9476 找不到可加入的白名单队伍即升档退避（5s→60s，±10% 抖动）。
    this.#syncBackoffKey(c, snap);
    const list = await this.#secret('sendPBV2', p.teams, {});
    if (!this.#live()) return OFFSCENE_MS;
    if (!isOk(list)) {
      this.#reject('team-list', list);
      return this.#memberDelay();
    }
    const teams = list.data && Array.isArray(list.data.team) ? list.data.team : [];
    // 9476 列表是权威快照：上一轮超时的申请闩到此对账，若目标仍未 applied 则下一拍可重试。
    this.#unknownApply.clear();
    const present = new Set();
    let target = null;
    for (const t of teams) {
      if (!t) continue;
      const tid0 = uidText(t.id);
      if (!tid0) continue;
      present.add(tid0);
      const leaderUid = uidText(t.uid);
      if (!allowed.has(leaderUid) || leaderUid === tc.selfUid) continue;
      if (t.applied) {
        this.#applied.add(tid0);
        continue;
      }
      if (Number(t.members) >= Number(t.maxMembers)) continue;
      target = t;
      break;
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
    if (team) this.#env.log.info('team: created team %s.', uidText(team.id));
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
            this.#env.log.info('team: approve %s not accepted (ok=%s).', uid, r.data && r.data.ok);
            return;
          }
          this.#approved.add(key);
          this.#env.log.info('team: approved member %s.', uid);
          break; // 一拍一个审批，下一轮按新成员快照继续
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
    if (TeamEngine.#deployed.size > DEPLOY_KEEP) {
      TeamEngine.#deployed.delete(TeamEngine.#deployed.values().next().value);
    }
    this.#env.log.info('team: deployed %d queues to team %s.', marchList.length, tid);
  }

  #reject(action, r) {
    const code = r ? r.code : -1;
    const reason = r && r.reason;
    if (code === -1)
      this.#env.log.warn('team: %s was not sent or timed out; awaiting reconciliation.', action);
    else this.#env.log.info('team: %s rejected (code=%s, reason=%s).', action, code, reason || '-');
  }
}
