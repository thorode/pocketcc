/**
 * 侦察囤情报引擎（异能秘境：花 41001 全地形勘察车把野怪点（172）的异能兽品质探明并就地囤积）。
 *
 * 定位：**只侦察囤情报、不派兵**——本 feat 不会主动开车去野怪点（猎宠发车归 pilot.js 打野档），
 *   只把「哪个野怪点是哪只兽、什么品质」这份情报攒进内存缓存（供面板展示与打野档品质闸复用）。
 *   **无面板开关（二轮收口）**：派生闸＝自动驾驶开启且抓宠等级>0（drive.enabled && drive.petLevel>0）——
 *   本缓存是打野档品质闸（pilot.js 打野档窄筛 pickBeast 的 qualityFor）的唯一料源，选抓宠即默认先侦察确认星级；
 *   关掉后未知品质恒按 2 处理、被 minQ 筛光的问题由派生闸天然避免。
 *   候选双源：10018 视口 push（路过点）+ **主动 901 扫图**（无 push 候选时以当前位置为中心拉一刀，
 *   只收单跳车程内的野生点——扫描半径与打野派车同一把尺子，用户拍板：不为打四星改变最长车程限制）。
 *
 * 侦察链路（只取侦察、不接派兵择点）：
 *   • 链路 = 先 8536 BEAST_INFO **免费预检**（req `{x,y}`），应答带 `beastId` 即「已侦察」→ 直接囤结果、**不花道具**
 *     （8536 在侦察前回 `{beastType,pveId}` 无 beastId、侦察后回 `{…,beastId:39}`）；
 *     应答无 `beastId` 才 8537 BEAST_SCOUT（req `{x,y}`，扣 1 个 41001，回 `{beastType,pveId,beastId}`）；
 *   • 品质 = `enigma_beast[beastId].quality`（与 pickup.js 同一张表同一读法，读不到行则 quality 存 null、仍囤 beastId）；
 *   • 不用 esrId 轮次时间闸（enigma_secret_realm_timer.start）：172 的 esrId 实为按区域分档（实录 2/12~19），
 *     侦察不区分回合——未开放区域 8536 查无兽自然落重查冷却，无需引入轮次闸；
 *     改用「state=0 空闲 + 无驻军 + 未被别队号召」的点位态判据。
 *
 * 消耗护栏（41001 勘察车产量巨大且不值钱——用户实证纠偏，不设余量预算，只留物理/频控闸）：
 *   • **先 8536 后 8537**：能白嫖已侦察结果就绝不动道具（免费预检四星占比实测 ≈56%，是天然四星雷达）；
 *   • 花道具前查 `getItemNumById(41001) > 0`（库存闸：没道具当然不能花）+ 距上次花道具 ≥ `scoutGapMs`（速率闸）；
 *   • 只探**单跳车程内**（距当前停泊点 ≤ hopMaxSec×driveMapUPS，与 pilot 打野/资源档同尺）且未在本缓存的野生点，
 *     一场缓存去重、不重复烧道具；主动扫图受 `scoutViewGapMs` 间隔闸；
 *   • 候选快照受 `scoutTileFreshMs` 新鲜度闸（10018 只覆盖视口、车走后不刷新，陈旧点可能已被拍掉）；
 *     8537 撞 enigma_realm159（点不存在）→ 删快照 + 本场拉黑不再进候选（问题18，防同点反复拒）；
 *   • 8536 全局间隔 `scoutInfoGapMs` 防撞次通道频控，查到未侦察的点 `scoutReQueryMs` 后才重查（兼顾新生野怪）。
 *
 * 红线与频控：只走 ACL sendSecret 发 8536/8537，不碰游戏 Update/Delete、不调游戏侧 spyon 方法；侦察用的是**本人私有背包**
 *   的勘察车（getItemNumById 读 roomBagInfo），**非队级动作**→ 不要求队长（与 8521/8548 那族「驱动全队」的写请求不同）；
 *   非秘境 / 未激活 / 关闭档一律长睡。Int64（fightEndTime/fightBeginTime/teamId）以 toNum 读。
 */
import { createCycle } from '../../../core/cycle.js';
import { bits } from '../../../core/game-api.js';
import { tileKey as utilTileKey, dist as utilDist } from './util.js';
import {
  CMD_BEAST_INFO,
  CMD_BEAST_SCOUT,
  PUSH_TILE_INFO,
  PAB_MONSTER,
  TABLE_BEAST,
  ITEM_SCOUT_TOOL,
  CODE_NOT_SENT,
  REJ_POINT_NOT_EXIST,
  tuning,
} from './constants.js';
import { GateStateLog } from './gate-log.js';

/**
 * 点位键（与 warn.js/pilot.js 同口径的本地小工具；非法坐标回 ''）。
 * @param {number} x 横号
 * @param {number} y 纵号
 * @returns {string}
 */
function tileKey(x, y) {
  return utilTileKey(x, y);
}

/**
 * 两瓦片欧氏格距（任一非法回 Infinity，排序落最后、不进「就近」；与 warn.js/boss.js 同一把尺子）。
 * @param {number} ax 甲横
 * @param {number} ay 甲纵
 * @param {number} bx 乙横
 * @param {number} by 乙纵
 * @returns {number}
 */
function dist(ax, ay, bx, by) {
  return utilDist(ax, ay, bx, by);
}

/**
 * protobuf Long / {_low,_high} / number / 字符串 → 数值（取不到回 0）。与 boss.js/pickup.js 同口径。
 * @param {*} v 数值字段原值
 * @returns {number}
 */
function toNum(v) {
  return bits.int64ToNum(v);
}

/**
 * 侦察囤情报引擎：push 10018 建 172 野生点快照（不 kick）+ createCycle 电平兜底（冷却/重扫到点重评）。
 */
export class ScoutEngine {
  #env;
  /** @type {boolean} 存活位（stop 置 false 后旧 cycle 定时器到点即终止） */
  #active = false;
  /** @type {{kick:Function,dispose:Function}|null} 电平循环句柄（start 即 kick 首拍，与 heal/shop 同范式；stop 摘哨兵） */
  #cycle = null;
  /**
   * @type {Map<string,{x:number,y:number,teams:number,callTId:number,at:number}>}
   * 172 野生点快照（只留 state=0 空闲且未在本缓存的点；LRU 上限 tuning.tileExtMax；push 10018 写、不 kick）
   */
  #tiles = new Map();
  /**
   * @type {Set<string>} 本场 8537 撞 159（点不存在）的点位键：服务器确认已移除，后续 10018 push 也不再进候选
   *   （问题18：旧实现只记冷却不删快照，陈旧 push 会把同点重新喂进择优序反复拒）；换场/停机清空。
   */
  #gone = new Set();
  /**
   * @type {Map<string,{beastId:number,quality:number|null,scouted:boolean,paidPending:boolean,at:number}>}
   * 侦察情报缓存：点位键 → 结果。scouted=true 表示已拿到 beastId（不再重探）；false 表示查过但场上无兽（冷却后重查）；
   *   paidPending=true 表示免费预检确认有兽但未侦察（8536 回 {beastType,pveId} 无 beastId），等花道具闸开时 8537 补探。
   */
  #scout = new Map();
  /** @type {number} 当前场 fightBeginTime（毫秒）；变化即视为换场、清侦察缓存。 */
  #matchBegin = 0;
  /** @type {number} 上次花道具 8537 的时刻（Date.now 毫秒；scoutGapMs 速率闸基准） */
  #lastScoutAt = 0;
  /** @type {number} 上次发 8536 的时刻（Date.now 毫秒；scoutInfoGapMs 全局间隔基准） */
  #lastInfoAt = 0;
  /** @type {boolean} 是否有一条 8536 在途（异步链防并发） */
  #infoInFlight = false;
  /** @type {boolean} 是否有一条 8537 在途（异步链防并发） */
  #scoutInFlight = false;
  /** @type {boolean} 是否有一条主动 901 扫图在途（异步链防并发） */
  #viewInFlight = false;
  /** @type {number} 上次主动 901 扫图的时刻（Date.now 毫秒；scoutViewGapMs 速率闸基准） */
  #lastViewAt = 0;
  /** @type {GateStateLog} 侦察护栏/冷却出口的边沿日志（不参与判定） */
  #gates;
  /** @type {number} 本会话发起的 8537 花道具侦察次数（stop 收场小结用） */
  #paidScouts = 0;

  /** @param {object} env 注入底座 {alive, realmActive, cfg, secret, gameData, l10n, log} */
  constructor(env) {
    this.#env = env;
    this.#gates = new GateStateLog(env.log, 'scout');
  }

  /**
   * push 10018 落地：只收 172 野怪点里「空闲无驻军」的野生候选（state≠0 的正在被拍/交战的点、以及已在本缓存的点都不进快照）。
   *   **不 kick**——10018 是视口增量、3 条/秒，kick 会把兜底拍打成 3Hz（与 warn.js/pilot.js 同手法）。
   * @param {object} ev bus `net.10018` 事件（`ev.data = {pointInfos:[{x,y,pointType,m}]}`，平铺）
   */
  onTilePush(ev) {
    const d = ev && ev.data;
    if (!d || typeof d !== 'object') return;
    const list = Array.isArray(d.pointInfos) ? d.pointInfos : null;
    if (!list) return;
    const now = Date.now();
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p) continue;
      if ((Number(p.pointType) || 0) !== PAB_MONSTER) continue;
      const m = p.m && typeof p.m === 'object' ? p.m : {};
      if ((Number(m.state) || 0) !== 0) continue; // 非空闲（在拍/交战/已清场）→ 不是可侦察的野生候选
      this.#putCandidate(p, now);
    }
  }

  /**
   * 写单个 172 野生候选进快照（push/主动扫图共用）：本场 159 拉黑/已囤情报去重 + LRU 上限 tileExtMax。
   * @param {object} p 瓦片 {x,y,m}（10018 与 901 同构）
   * @param {number} now 毫秒
   */
  #putCandidate(p, now) {
    const m = p.m && typeof p.m === 'object' ? p.m : {};
    const k = tileKey(p.x, p.y);
    if (!k) return;
    if (this.#gone.has(k)) return; // 本场 159 确认已移除的点不再进候选（防陈旧 push 复活）
    if (this.#scout.has(k)) return; // 已囤过情报的点不再进候选（缓存去重，防重复烧道具）
    if (this.#tiles.size >= tuning.tileExtMax && !this.#tiles.has(k)) {
      const first = this.#tiles.keys().next();
      if (!first.done) this.#tiles.delete(first.value);
    }
    this.#tiles.set(k, {
      x: Math.floor(Number(p.x)),
      y: Math.floor(Number(p.y)),
      teams: Array.isArray(m.teams) ? m.teams.length : 0,
      callTId: toNum(m.callTId),
      at: now,
    });
  }

  /**
   * 一拍：总闸开 + 秘境在场 → 就近取一个野生候选，先 8536 免费预检、无 beastId 且道具/冷却允许才 8537 花道具侦察。
   * 永不 reject；任一护栏不满足即按对应冷却或 scoutScanMs 长睡（保守：读不到现场 / 道具不足 / 冷却未到都不花道具）。
   * @returns {number} 下拍睡眠（毫秒）
   */
  #tick() {
    const env = this.#env;
    const g = this.#gates;
    if (!env.alive()) return 0;
    if (g.edge('realm-off', !env.realmActive(), 'not in pab realm')) return tuning.realmOffMs;
    // 派生闸（二轮收口，无面板开关）：选抓宠（petLevel>0）且自动驾驶开启才侦察——
    //   遇野宠先免费预检确认星级喂品质闸；不抓宠/drive 关时情报无消费者且省勘察车。
    const dv = env.cfg().drive || {};
    if (g.edge('cfg-off', !(dv.enabled && Number(dv.petLevel) > 0), 'drive off or petLevel=0'))
      return tuning.scoutScanMs;
    if (
      g.edge(
        'in-flight',
        this.#infoInFlight || this.#scoutInFlight || this.#viewInFlight,
        '8536/8537/901 async chain busy',
      )
    )
      return 500; // 有一条异步链在途 → 极短退避等其落地
    const base = env.secret.getRoomBaseInfo();
    if (g.edge('no-base', !base || !base.startPoint, 'no roomBaseInfo/startPoint'))
      return tuning.scoutScanMs; // 读不到停泊现场 → 无就近参照，不凭空探
    // 换场复位：fightBeginTime 变化 = 新一场秘境 → 清缓存（坐标可同位不同场，旧情报不作数、也允许重烧道具铺）
    const fb = toNum(base.fightBeginTime);
    if (fb > 1e11 && fb !== this.#matchBegin) {
      this.#matchBegin = fb;
      this.#scout = new Map();
      this.#gone = new Set(); // 换场：坐标可同位不同场，159 拉黑不作数
      g.reset(); // 换场清了缓存，边沿状态一并复位
    }

    const S = env.secret.getNMarchState();
    const arrived = S && S.ARRIVED != null ? Number(S.ARRIVED) : 2;
    if (g.edge('not-arrived', Number(base.marchState) !== arrived, 'marchState=' + base.marchState))
      return tuning.scoutScanMs; // 在途行军、视野/坐标在动 → 不打扰

    const teamId = toNum(base.teamId);
    const now = Date.now();
    // 花道具闸（每拍评一次）：速率闸 scoutGapMs + 库存闸（不设余量预算）；
    //   「待花道具补探」点只在两闸全开时进候选序，否则让位给新点免费预检。
    const canSpend = now - this.#lastScoutAt >= tuning.scoutGapMs && this.#haveScoutTool();
    // 就近候选序：距当前停泊点欧氏升序；剔除已被别队号召（callTId 非 0 且非本队）、有驻军、本场已缓存（含冷却未到）的点
    const cands = [];
    for (const t of this.#tiles.values()) {
      // 新鲜度闸（问题18）：快照由 push/扫图写，车走后不刷新；陈旧点可能已被拍掉，发 8537 必撞 159
      if (now - t.at > tuning.scoutTileFreshMs) continue;
      if (t.teams > 0) continue;
      if (t.callTId && t.callTId !== teamId) continue;
      const rec = this.#scout.get(tileKey(t.x, t.y));
      if (rec) {
        if (rec.scouted) continue; // 已拿到 beastId = 终态，不再重探
        if (rec.paidPending) {
          if (!canSpend) continue; // 待花道具补探：速率/库存未许则本拍让位
        } else if (now - rec.at < tuning.scoutReQueryMs) continue; // 查过无兽，重查冷却中
      }
      cands.push({
        k: tileKey(t.x, t.y),
        x: t.x,
        y: t.y,
        d: dist(t.x, t.y, base.startPoint.x, base.startPoint.y),
      });
    }
    cands.sort(function (a, b) {
      return a.d - b.d;
    });
    if (
      g.edge('no-candidate', !cands.length, 'no fresh 172 candidate (cooled/visited/none in view)')
    ) {
      // 无 push 候选 → 主动扫图（单跳圈）：以当前位置为中心拉一刀 901 补候选，下拍重评。
      //   viewLevel=1 实测足迹 x±60/y±40（20261206 录制），单刀即盖住单跳圈（缺省 ≈28 格），无需环形多中心。
      if (typeof env.secret.queryWorldView !== 'function') return tuning.scoutScanMs;
      const viewLeft = tuning.scoutViewGapMs - (now - this.#lastViewAt);
      if (viewLeft > 0) return Math.min(viewLeft, tuning.scoutScanMs);
      this.#lastViewAt = now;
      this.#doView(base.startPoint);
      return 0;
    }
    const target = cands[0];
    const rec = this.#scout.get(target.k);
    // 真「先 8536 后 8537」链：新点恒先免费预检；预检无 beastId 才记 paidPending，
    //   速率闸开时下一拍 8537 补探（免费雷达：已侦察点四星占比实测 ≈56%，能白嫖的绝不烧道具）。
    if (rec && rec.paidPending) {
      this.#lastScoutAt = now;
      this.#paidScouts++;
      this.#doScout(target);
      return 0;
    }
    // 免费预检受 8536 全局间隔约束（次通道 cdTime 频控）
    const infoLeft = tuning.scoutInfoGapMs - (now - this.#lastInfoAt);
    if (g.edge('info-gap', infoLeft > 0, '8536 global gap left=' + Math.max(0, infoLeft) + 'ms')) {
      return Math.min(infoLeft, tuning.scoutScanMs);
    }
    this.#lastInfoAt = now;
    this.#doInfo(target);
    return 0;
  }

  /**
   * 41001 库存闸：`getItemNumById(ITEM_SCOUT_TOOL) > 0` 才可花道具侦察。
   *   勘察车产量巨大且不值钱（用户实证），不设余量预算；库存读不到（回 0）按「不足」处理（闭开：不确定就不烧道具）。
   * @returns {boolean} true=可花道具侦察
   */
  #haveScoutTool() {
    const env = this.#env;
    const have = env.secret.getItemNumById(ITEM_SCOUT_TOOL);
    const blocked = !(have > 0);
    this.#gates.edge(
      'tool-stock',
      blocked,
      'stock=' + have + ' -> fall back to 8536 free pre-check',
    );
    return !blocked;
  }

  /**
   * 单跳车程上限（格）：与 pilot 资源档/打野档同一把尺子——面板 cfg.drive.hopMaxSec（秒）回落
   *   tuning.driveHopMaxSec，乘 driveMapUPS（格/秒）。扫描半径与猎宠派车共用本闸（用户拍板：不为四星改最长车程）。
   * @returns {number}
   */
  #hopMaxDist() {
    const d = this.#env.cfg().drive || {};
    const sec = Number.isFinite(d.hopMaxSec) ? d.hopMaxSec : Number(tuning.driveHopMaxSec) || 10;
    return sec * (Number(tuning.driveMapUPS) || 2.8);
  }

  /**
   * 主动扫图：以 cur 为中心拉一刀 901（与 pilot 同参：width 20/height 30/viewLevel 1），
   *   只收**单跳车程内**的 172/state=0 野生点进候选快照（圈外不探——不为打四星扩圈）。
   *   永不 reject；失败/未就绪只等下个间隔闸重试。
   * @param {{x:number,y:number}} cur 当前停泊坐标
   */
  #doView(cur) {
    const env = this.#env;
    const self = this;
    this.#viewInFlight = true;
    const maxD = this.#hopMaxDist();
    env.secret
      .queryWorldView(cur.x, cur.y, { width: 20, height: 30, viewLevel: 1 })
      .then(function (v) {
        if (!env.alive() || !env.realmActive()) return;
        const pts = v && Array.isArray(v.points) ? v.points : [];
        const now = Date.now();
        let n = 0;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (!p || (Number(p.pointType) || 0) !== PAB_MONSTER) continue;
          const m = p.m && typeof p.m === 'object' ? p.m : {};
          if ((Number(m.state) || 0) !== 0) continue;
          if (dist(p.x, p.y, cur.x, cur.y) > maxD) continue; // 单跳圈闸：圈外野生点不探
          self.#putCandidate(p, now);
          n++;
        }
        if (n > 0) {
          env.log.info(
            'scout: active 901 scan around (%d,%d) fed %d wild candidates within hop range %d tiles.',
            cur.x,
            cur.y,
            n,
            Math.round(maxD),
          );
        }
      })
      .catch(function (e) {
        env.log.warn('scout: active 901 scan threw.', e);
      })
      .then(function () {
        self.#viewInFlight = false;
      });
  }

  /**
   * 发 8536 免费预检：应答带 beastId → 直接囤「已侦察」情报（**不花道具**）；有兽无 beastId → 记 paidPending
   *   等花道具闸开时 8537 补探；空应答（场上无兽）→ 记「查过」，scoutReQueryMs 冷却后重查。永不 reject。
   * @param {{k:string,x:number,y:number}} target 候选点
   */
  #doInfo(target) {
    const env = this.#env;
    const self = this;
    this.#infoInFlight = true;
    env.secret
      .sendSecret(CMD_BEAST_INFO, { x: target.x, y: target.y })
      .then(function (r) {
        if (!env.alive() || !env.realmActive()) return;
        const code = r && r.code;
        if (code === CODE_NOT_SENT || code == null) return; // 未上线（频控/超时）→ 不记账，冷却到点自然重评
        const d = (r && r.data) || {};
        const beastId = Number(d.beastId) || 0;
        if (beastId > 0) {
          self.#record(target.k, beastId, true);
          env.log.info(
            'scout: 8536 %s already scouted -> beastId=%d (quality=%s, no item consumed).',
            target.k,
            beastId,
            String(self.#quality(beastId)),
          );
        } else if (Number(d.pveId) > 0 || Number(d.beastType) > 0) {
          // 有兽但未侦察（8536 回 {beastType,pveId} 无 beastId，报文实证 20261206 队长场）→ 记 paidPending，
          //   下一拍花道具闸（速率+库存）开时由 #doScout 8537 补探；闸未开则让位给新点免费预检
          self.#record(target.k, 0, false, true);
        } else {
          self.#record(target.k, 0, false); // 场上无兽（空应答）→ 记「查过」，scoutReQueryMs 后重查（兼顾新生野怪）
        }
      })
      .catch(function (e) {
        env.log.warn('scout: 8536 pre-check threw.', e);
      })
      .then(function () {
        self.#infoInFlight = false;
      });
  }

  /**
   * 发 8537 花道具侦察（扣 1 个 41001）：应答带 beastId → 囤「已侦察」情报。未上线/被拒只降级不重试同点（下一拍重选候选）。
   *   永不 reject。
   * @param {{k:string,x:number,y:number}} target 候选点
   */
  #doScout(target) {
    const env = this.#env;
    const self = this;
    this.#scoutInFlight = true;
    env.secret
      .sendSecret(CMD_BEAST_SCOUT, { x: target.x, y: target.y })
      .then(function (r) {
        if (!env.alive() || !env.realmActive()) return;
        const code = r && r.code;
        if (code === CODE_NOT_SENT || code == null) {
          env.log.debug(
            'scout: 8537 not actually sent (rate-limited/timeout, code=%s), discard this tick.',
            String(code),
          );
          return;
        }
        if (Number(code) !== 0) {
          const reason = String((r && r.reason) || '');
          if (reason === REJ_POINT_NOT_EXIST) {
            // 159 点不存在（问题18）：服务器确认该点已移除 → 删快照 + 本场拉黑，后续 push 也不复活；
            //   旧实现只记冷却不删点，同点 41s 内两拒（报文实证 20261114 队长场）
            self.#tiles.delete(target.k);
            self.#gone.add(target.k);
            env.log.info(
              'scout: 8537 %s point not exist (159), dropped from candidates for this match.',
              target.k,
            );
            return;
          }
          // 其余明确拒（非「未上线」）：该点当前不可侦察 → 记「查过」进 scoutReQueryMs 长冷却，不逐拍重烧道具撞同一堵
          self.#record(target.k, 0, false);
          env.log.info(
            'scout: 8537 %s scout rejected (%s), re-evaluate this point after cooldown.',
            target.k,
            reason || 'code ' + code,
          );
          return;
        }
        const d = (r && r.data) || {};
        const beastId = Number(d.beastId) || 0;
        if (beastId > 0) {
          self.#record(target.k, beastId, true);
          env.log.info(
            'scout: 8537 %s scout succeeded -> beastId=%d (quality=%s, consumed 1 scout-tool).',
            target.k,
            beastId,
            String(self.#quality(beastId)),
          );
        } else {
          self.#record(target.k, 0, false); // 侦察了但场上无兽 → 记「查过」，冷却后重查
        }
      })
      .catch(function (e) {
        env.log.warn('scout: 8537 scout threw.', e);
      })
      .then(function () {
        self.#scoutInFlight = false;
      });
  }

  /**
   * beastId → enigma_beast 行 quality（与 pickup.js 同表同读法）；行/字段读不到回 null（仍囤 beastId，不把未知当低品质）。
   * @param {number} beastId enigma_beast 主键
   * @returns {number|null} 品质（null=读不到）
   */
  #quality(beastId) {
    if (!beastId) return null;
    const row = this.#env.l10n.tableRow(TABLE_BEAST, beastId);
    const q = row ? Number(row.quality) : NaN;
    return Number.isFinite(q) ? q : null;
  }

  /**
   * 对外只读口：某个 172 点位的**已侦察宠物品质**（供 pilot 的打野档按品质择目标，
   *   口径即 `EnigmaBeastController.getScoutInfo(x,y).beastId → enigma_beast.quality`）。
   *   没囤过情报/未侦察成功 → 回 null（调用方按「未知 = 不去」处置）。
   * @param {number} x 横号
   * @param {number} y 纵号
   * @returns {number|null} 品质
   */
  qualityAt(x, y) {
    const k = tileKey(x, y);
    if (!k) return null;
    const rec = this.#scout.get(k);
    if (!rec || !rec.scouted) return null;
    return Number.isFinite(rec.quality) ? rec.quality : null;
  }

  /**
   * 写情报缓存（LRU 上限 tileExtMax，溢出丢最早一项）。scouted=true 是终态（拿到 beastId、不再重探）；
   *   false 记「查过但场上无兽」，靠 at + scoutReQueryMs 冷却后重查；paidPending=true 记「有兽未侦察」，
   *   不受重查冷却约束、只等花道具闸（#doScout 成功/明确拒后整条覆写，标记自然销账）。
   * @param {string} k 点位键
   * @param {number} beastId enigma_beast 主键（0=无兽/未知）
   * @param {boolean} scouted 是否已侦察到具体兽
   * @param {boolean} [paidPending] 免费预检确认有兽但未侦察，待 8537 花道具补探
   */
  #record(k, beastId, scouted, paidPending) {
    if (this.#scout.size >= tuning.tileExtMax && !this.#scout.has(k)) {
      const first = this.#scout.keys().next();
      if (!first.done) this.#scout.delete(first.value);
    }
    this.#scout.set(k, {
      beastId: beastId,
      quality: this.#quality(beastId),
      scouted: scouted,
      paidPending: !!paidPending,
      at: Date.now(),
    });
  }

  /**
   * 启动：订阅 10018（退订由 reactor 托管）+ 建兜底循环 + 复位一场态。
   * @param {object} ctx reactor 上下文
   */
  start(ctx) {
    const env = this.#env;
    const self = this;
    this.#active = true;
    this.#tiles = new Map();
    this.#scout = new Map();
    this.#gone = new Set();
    this.#matchBegin = 0;
    this.#lastScoutAt = 0;
    this.#lastInfoAt = 0;
    this.#lastViewAt = 0;
    this.#infoInFlight = false;
    this.#scoutInFlight = false;
    this.#viewInFlight = false;
    this.#paidScouts = 0;
    this.#gates.reset();
    if (ctx && ctx.on && typeof ctx.on.push === 'function') {
      ctx.on.push(PUSH_TILE_INFO, function (ev) {
        if (self.#active && env.realmActive()) self.onTilePush(ev);
      });
    } else {
      // error 级：无 10018 推送 ⇒ 情报永远攒不到，整场不会自愈（core/log.js 第 1) 条）。
      env.log.error('scout: ctx.on.push unavailable, cannot subscribe 10018 (engine idle).');
    }
    this.#cycle = createCycle({
      log: env.log,
      label: 'scout',
      alive: function () {
        return self.#active && env.alive();
      },
      run: function () {
        return self.#tick();
      },
      fallback: tuning.scoutScanMs,
    });
    this.#cycle.kick(); // 启动即首拍（旧实现不 kick，首拍要等 60s 看门狗孤儿补扫才起链）
    env.log.info(
      'scout engine started (hoard beast quality via 8536/8537; derived gate: drive on + petLevel>0).',
    );
  }

  /** 停止：置死 #active、收快照与在途位（cycle 靠 #active 到点自终；事件退订由 reactor 统一摘）。 */
  stop() {
    this.#env.log.info(
      'scout: cached=%d points, paid scouts=%d.',
      this.#scout.size,
      this.#paidScouts,
    );
    this.#gates.reset();
    this.#active = false;
    if (this.#cycle) this.#cycle.dispose();
    this.#cycle = null;
    this.#tiles = new Map();
    this.#gone = new Set();
    this.#infoInFlight = false;
    this.#scoutInFlight = false;
    this.#viewInFlight = false;
  }
}
