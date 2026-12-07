/**
 * 次元矿洞 · ② 盗窃与封存引擎（StealEngine）
 *
 * 职责：只在「裂隙矿场」(7415) 里——偷取(7419) / 封存(7420) / 加速帮忙(7418)。
 *   - 检测(读池 refresh:0)与刷新(换矿 refresh:1)解耦：
 *       刷新按冷热权重把每日预算(≈30)均铺到 20:00；检测按事件(刷新点/矿就绪/兜底 5min)驱动。
 *   - 偷/封/加速都依「已勾选规则」过滤目标；无规则则不换矿（不白耗每日预算），仍可免费读池观测。
 * 有自己的队列/drain/定时器/刷新预算，与 ① 挖矿完全独立。
 * 注：盟友矿「帮忙封存」已按需求取消，封存只发生在裂隙矿场，故 packLeft 名额专属于本引擎。
 * 面板状态：panelStatus() 只读快照（偷/封日额），经 env.pokePanel 推 UI_REFRESH 就地重算。
 */
import { CODE_NOT_SENT, todayStr } from '../../../core/util.js';
import { netApi } from '../../../core/net.js';
import { createLog } from '../../../core/log.js';
import { createDrain } from '../../../core/drain.js';
import { gameData } from '../../../core/game-api.js';
import { storage } from '../../../core/storage.js';
import { idKey, int64ToNum, rejectText } from './util.js';
import { activeRules, matchSpec, specStar } from './match.js';

import { CMD_WORLD_INFO, CMD_STEAL, CMD_HELP_PACK, CMD_HELP } from './constants.js';

const log = createLog('MINE-CAVE/STEAL');

/**
 * 把纪元毫秒换成补零的本地墙上时刻串（yyyy-MM-dd HH:mm:ss）；仅用于日志。
 * @param {number} ts 纪元毫秒
 * @returns {string}
 */
function fmtAtTs(ts) {
  var d = new Date(ts);
  function p(n) {
    return (n < 10 ? '0' : '') + n;
  }
  return (
    d.getFullYear() +
    '-' +
    p(d.getMonth() + 1) +
    '-' +
    p(d.getDate()) +
    ' ' +
    p(d.getHours()) +
    ':' +
    p(d.getMinutes()) +
    ':' +
    p(d.getSeconds())
  );
}

/** @type {string} 当日「偷取线已处理矿」拉黑持久数据键（storage.data blob 内逻辑名，按自然日落盘）*/
const STEAL_BLOCKED_NAME = 'mineCave.stealBlocked';

const ACTION_GAP_MS = 1200; // drain 相邻两次动作的最小间隔（本引擎发送节奏，与 ① 各自独立）

// ── ② 专属调度阈值 ──
const WORLD_HOURS_END = 20; // 每日刷新须在 20:00 前用完
const WORLD_REFRESH_QUIET_MS = 30 * 60e3; // 自动刷新时刻前后静默期：前=马上免费整批换，后=新池全是
//   采集中的矿（换也白换），前后各此时间内不花预算
const WORLD_REFRESH_MIN_GAP_MS = 15 * 60e3; // 两次主动换矿的最小间隔：池子连续无收益时也防预算瞬烧
const WORLD_REFRESH_BORED_MS = 90 * 60e3; // 等收获的空窗容忍上限：规则矿最早也要更久才完成 → 不再干等，花一次
//   刷新换现货（把每日 ≈30 次刷新当加速器：等 90min 拿不到的收益，宁可赌下一个池）
const WORLD_CHECK_MAX_MS = 300_000; // 无待办事件时，检测最迟每 5min 一次（兜底捕捉矿池变化）
const WORLD_TARGET_JITTER_MS = 15_000; // 矿就绪时刻后延迟一点再检测，避免边界未刷新
const WORLD_READ_MIN_GAP_MS = 60_000; // 世界池最小读取间隔
const WORLD_FULL_PROBE_GAP_MS = 3_600_000; // 偷/封双满后，0–6 点窗口内的日界续探间隔
const WORLD_FULL_PROBE_END_HOUR = 6; // 日界续探窗口截止小时：日界尚未实证，0–6 点内按小时探，过后长睡到次日 0 点
const WORLD_FULL_WAKE_JITTER_MS = 180_000; // 双满睡到次日 0 点的唤醒抖动上限，错开整点且不与日切风暴同秒
const STEAL_BLOCKED_LOAD_RETRY_MS = 4_000; // 偷取拉黑读盘看门狗：刷新间隙 bridge 未注入会让 get 永不 settle，
//   超此时间放开闸门重开一笔读（player-like/alliance-rally 同款）
const STEAL_GATE_RETRY_MS = 1_500; // 拉黑集未读回时，不出偷取任务后的快速重试间隔（远小于常规扫描节奏）
const STEAL_BLOCKED_LOAD_GRACE_MS = 20_000; // fail-open 宽限：读盘持续失败超此时间照常出偷取任务，宁重撞 code=3 也不让功能哑火

/**
 * ② 盗窃与封存引擎：只在裂隙矿场(7415) 偷取/封存/加速帮忙。
 * 拥有独立的队列 / drain / 定时器 / 世界刷新预算，与 ① 挖矿解耦。
 * （盟友矿“帮忙封存”已按需求取消，封存只发生在裂隙，故 packLeft 名额专属本引擎。）
 */
export class StealEngine {
  #env;

  #queue = [];
  #scanning = false;
  #consuming = false;
  #scanPending = false;
  #scanTimer = null;

  #lastWorldTs = 0;
  #worldBudgetTotal = 0;
  #worldCanRefreshLeft = 0; // 服务器剩余可刷新次数（权威硬停）
  #nextWorldRefreshAt = 0; // 下次「换矿刷新」时刻（双时间驱动：#planWorldRefresh 按段边界/池子收益排定）
  #nextWorldCheckAt = 0; // 下次「检测读池」时刻（综合刷新点/矿就绪/兜底）
  #worldEndTs = 0; // 下次自动刷新时刻（服务器 endTime；到点整批免费换矿，不占预算）
  #worldSegStartTs = 0; // 当前段开始时刻（读到新 endTime 时记录，供自动刷新后静默期）
  #lastRefreshTs = 0; // 上次实际换矿时刻（最小间隔硬闸）
  #lastWorldHadCand = false; // 上轮读池是否有规则匹配的可偷/可封候选（有=不值得换矿）
  #lastWorldSoonNum = 0; // 上轮读池中规则匹配且将在本段内完成的矿数（最早完成在容忍窗内才等收获）
  #lastWorldSoonEarliestTs = 0; // 上述 soon 矿的最早完成时刻（0=无；空窗容忍判定的基准）
  #stealDoneNum = 0;
  #stealMaxNum = 0;
  #packDoneNum = 0;
  #packMaxNum = 0;
  #packLeft = 0;
  #stealBlockedToday = new Set(); // 当日拉黑按动作维度分离：偷取线独占，避免 pack 误伤同矿的 steal（反之亦然）
  #packBlockedToday = new Set(); // 封存线独占
  //   偷取线拉黑按自然日持久化到 storage.data：7415 列表的 stealNum/canSteal 是换矿前快照、不反映
  //   「别人实时偷光」，同一批陈旧可偷死矿会在每次 reload 后被重复排队、重复撞 code=3(mine_cave72)。
  //   落盘后跨 reload 不再重试；refresh:1 换矿后矿 id 变、旧 key 自然失效，不会误伤新矿。
  #stealBlockedLoaded = false; // 盘上拉黑是否已读回（未读回前不落盘，避免拿内存空集覆写真值）
  #stealBlockedDay = ''; // 内存拉黑集归属的自然日（todayStr 口径，跨日清空重载）
  #stealBlockedLoading = false; // 读盘是否在飞（配合看门狗避免每轮扫描叠加 pending）
  #stealBlockedLoadAt = 0; // 本笔读盘发起时刻（超 RETRY_MS 未 settle 则视为丢回执、重开）
  #stealBlockedFirstLoadAt = 0; // 首次发起读盘的时刻（fail-open 宽限计时起点）
  #stealGateWait = false; // 本轮因拉黑集未读回而暂不出偷取任务→下轮用短间隔快速重试
  #writeWatch = []; // 全端 7419/7420 写请求订阅的退订函数（含游戏本体手动操作，供当日拉黑同步）
  #drain;

  /** @param {import('./mining.js').MineEngineEnv} env 共享运行环境 */
  constructor(env) {
    this.#env = env;
    this.#drain = createDrain({
      log: log,
      queue: { get: () => this.#queue },
      alive: () => this.#env.alive(),
      process: (t) => this.#execTask(t),
      interval: () => ACTION_GAP_MS,
    });
  }

  // ─────────── 生命周期 ───────────
  /**
   * 启动引擎：重置状态并触发首轮扫描（世界刷新靠自身预算定时器，不订阅推送）。
   * @param {*} _ctx reactor 运行上下文（本引擎不消费）
   */
  start(_ctx) {
    this.#reset();
    log.info('steal-pack started.');
    this.#loadStealBlocked(); // 异步读回当日已处理矿拉黑（读回前用内存集照常运行，短窗口可接受）
    this.#watchWriteReqs(); // 订阅全端偷/封写请求：手动操作过的矿当日不再重试
    this.#triggerScan();
  }

  #reset() {
    if (this.#scanTimer) {
      clearTimeout(this.#scanTimer);
      this.#scanTimer = null;
    }
    this.#scanning = false;
    this.#consuming = false;
    this.#scanPending = false;
    this.#queue = [];
    this.#stealBlockedToday.clear();
    this.#packBlockedToday.clear();
    this.#stealBlockedLoaded = false;
    this.#stealBlockedDay = ''; // 重启需重新读盘（start 会调 #loadStealBlocked 重填）
    this.#stealBlockedLoading = false;
    this.#stealBlockedLoadAt = 0;
    this.#stealBlockedFirstLoadAt = 0;
    this.#stealGateWait = false;
    this.#lastWorldTs = 0;
    this.#worldBudgetTotal = 0;
    this.#worldCanRefreshLeft = 0;
    this.#nextWorldRefreshAt = 0;
    this.#nextWorldCheckAt = 0; // 归零→启动先 refresh:0 读 canRefreshNum 重建计划
    this.#worldEndTs = 0;
    this.#worldSegStartTs = 0;
    this.#lastRefreshTs = 0;
    this.#lastWorldHadCand = false;
    this.#lastWorldSoonNum = 0;
    this.#lastWorldSoonEarliestTs = 0;
    this.#stealDoneNum = 0;
    this.#stealMaxNum = 0;
    this.#packDoneNum = 0;
    this.#packMaxNum = 0;
    this.#packLeft = 0;
  }

  kick() {
    if (this.#env.alive()) this.#triggerScan();
  }

  /**
   * 面板只读状态快照（零发包：纯读最近一次 7415 应答权威额度）。
   * hasSnap=false 即尚未读回世界池。
   * @returns {{running:boolean,hasSnap:boolean,stealDone:number,stealMax:number,packDone:number,
   *   packMax:number,refreshLeft:number,refreshMax:number}}
   */
  panelStatus() {
    return {
      running: this.#scanning || this.#consuming,
      hasSnap: this.#lastWorldTs > 0,
      stealDone: this.#stealDoneNum,
      stealMax: this.#stealMaxNum,
      packDone: this.#packDoneNum,
      packMax: this.#packMaxNum,
      refreshLeft: this.#worldCanRefreshLeft,
      refreshMax: this.#worldBudgetTotal,
    };
  }

  // ─────────── 规则匹配包装 ───────────
  #match(specId) {
    return matchSpec(specId, this.#env.getRules());
  }
  #activeRuleCount() {
    return activeRules(this.#env.getRules()).length;
  }

  // ─────────── 当日偷取拉黑持久化（按自然日，跨 reload 不再重试同一批死矿） ───────────
  /**
   * 异步读回当日已处理偷取矿拉黑（单飞）。读失败不置 loaded：
   *   storage.data.get 在 UID 前缀未设时是 reject，保留下次重载机会；未 loaded 前 #persistStealBlocked 不写盘，
   *   避免拿尚不齐的内存集覆掉盘上真值。日期不符今日则丢弃旧集（自然日已换）。
   * @returns {void}
   */
  #loadStealBlocked() {
    if (this.#stealBlockedLoaded) return;
    // 在飞且未超时：不叠加；超时未 settle（丢回执）：放开闸门重开一笔。合并是 Set 幂等，
    //   多个回执迟到先后落地只会并集、不会互斥，故无需世代号。
    if (
      this.#stealBlockedLoading &&
      Date.now() - this.#stealBlockedLoadAt < STEAL_BLOCKED_LOAD_RETRY_MS
    )
      return;
    var today = todayStr();
    this.#stealBlockedDay = today;
    this.#stealBlockedLoading = true;
    this.#stealBlockedLoadAt = Date.now();
    if (!this.#stealBlockedFirstLoadAt) this.#stealBlockedFirstLoadAt = Date.now();
    Promise.resolve(storage.data.get(STEAL_BLOCKED_NAME))
      .then((saved) => {
        this.#stealBlockedLoading = false;
        this.#stealBlockedLoaded = true;
        if (
          saved &&
          typeof saved === 'object' &&
          saved.date === today &&
          Array.isArray(saved.keys)
        ) {
          for (var i = 0; i < saved.keys.length; i++) this.#stealBlockedToday.add(saved.keys[i]);
        }
        // 读回前若已有 add（首轮竞态）则内存集⊇盘：补落一次，否则这批 key 会随 reload 丢失
        this.#persistStealBlocked();
      })
      .catch(() => {
        this.#stealBlockedLoading = false; /* UID 未就绪等：不置 loaded，下次扫描重试 */
      });
  }

  /**
   * 将当前偷取拉黑集落盘（fire-and-forget，写失败不阻断主流程）。
   * 仅 loaded 后才写（否则可能拿不完整内存集覆盘）；跨日收敛由 #rollStealDay 在扫描开头统一做。
   * @returns {void}
   */
  #persistStealBlocked() {
    if (!this.#stealBlockedLoaded) return;
    Promise.resolve(
      storage.data.set(STEAL_BLOCKED_NAME, {
        date: this.#stealBlockedDay,
        keys: Array.from(this.#stealBlockedToday),
      }),
    ).catch((err) => {
      log.warn('steal blocked persist failed.', err);
    });
  }

  /**
   * 自然日跨日收敛：引擎跨过午夜长驻时，旧一天的拉黑 key 无意义且会撞新一天合法偷取——
   * 一旦 todayStr 变了就清内存集、置 loaded=false 并重读盘（新一天盘上为空则自然得到空集）。
   * 放在 #worldTasks 开头、任何 add 之前调用，避免误清刚加入的 key。
   * @returns {void}
   */
  #rollStealDay() {
    var today = todayStr();
    if (this.#stealBlockedDay && this.#stealBlockedDay !== today) {
      this.#stealBlockedToday.clear();
      this.#stealBlockedLoaded = false;
      this.#stealBlockedDay = today;
      this.#loadStealBlocked();
    }
  }

  // ─────────── 世界刷新/检测调度（双时间驱动：自动刷新 endTime + 矿完成 gatherEndTime） ───────────
  #todayHourTs(ts, h) {
    var d = new Date(ts);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, 0, 0, 0).getTime();
  }
  // 下次换矿时刻：由「自动刷新倒计时 + 池子收益状态」决定，取代原冷热加权定时铺开。
  //   预算的意义 = 本段池子里已无可收获或近期将收获的矿时，花一次找有收益的池子。
  //   不刷（Infinity）的情形：双满 / 无预算 / 过 20:00 / 段边界未知（endTime 过期或被自动刷新追平，
  //   刚免费换过池）/ 自动刷新前后静默期（前=马上免费换，后=新池全在采集中）/ 池子有可偷可封候选 /
  //   池内规则矿的最早完成时刻在 WORLD_REFRESH_BORED_MS 容忍窗内（等得还算快，等收获）。
  //   否则尽快刷，两次刷新硬间隔 WORLD_REFRESH_MIN_GAP_MS。
  #planWorldRefresh(now) {
    var end = this.#todayHourTs(now, WORLD_HOURS_END);
    if (
      end <= now ||
      this.#worldCanRefreshLeft <= 0 ||
      !this.#worldRefreshBenefit() ||
      this.#worldEndTs <= now ||
      this.#worldEndTs - now < WORLD_REFRESH_QUIET_MS ||
      now - this.#worldSegStartTs < WORLD_REFRESH_QUIET_MS ||
      this.#lastWorldHadCand ||
      // 等收获只等「容忍窗内」的：规则矿最早完成时刻离现在 ≤ WORLD_REFRESH_BORED_MS 才值得等；
      //   更久就花一次刷新换现货（30 次预算当加速器，不干等 2h 后的期货）。
      (this.#lastWorldSoonNum > 0 &&
        this.#lastWorldSoonEarliestTs > 0 &&
        this.#lastWorldSoonEarliestTs - now <= WORLD_REFRESH_BORED_MS)
    ) {
      this.#nextWorldRefreshAt = Infinity;
      return;
    }
    this.#nextWorldRefreshAt = Math.max(now, this.#lastRefreshTs + WORLD_REFRESH_MIN_GAP_MS);
  }
  // 下次检测时刻：取「下次刷新 / 最近的矿就绪时刻+抖动 / 兜底上限」三者最早。
  //   偷/封双满时换矿已无收益（refresh:1 由 #worldRefreshBenefit 停），转入长睡：
  //   睡到次日 0 点后首探额度是否重置；0–6 点窗口内仍双满（日界未到）则每小时续探。
  #planWorldCheck(now, world) {
    if (!this.#worldRefreshBenefit()) {
      this.#planFullSleep(now);
      return;
    }
    var next = Math.min(this.#nextWorldRefreshAt, now + WORLD_CHECK_MAX_MS);
    if (world && world.infos) {
      for (var i = 0; i < world.infos.length; i++) {
        var si = (world.infos[i] || {}).simpleInfo || {};
        var ge = int64ToNum(si.gatherEndTime);
        if (ge > now && ge + WORLD_TARGET_JITTER_MS < next) next = ge + WORLD_TARGET_JITTER_MS;
      }
    }
    this.#nextWorldCheckAt = next;
  }
  // 双满休眠：日界时刻未实证（实测段切换不重置偷/封额度，仅自然日口径），
  //   白天/前夜 → 睡到次日 0 点 + 抖动；凌晨续探窗口内仍双满 → 按小时续探。
  #planFullSleep(now) {
    var d = new Date(now);
    var next;
    if (d.getHours() < WORLD_FULL_PROBE_END_HOUR) {
      next = now + WORLD_FULL_PROBE_GAP_MS;
    } else {
      next =
        new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime() +
        Math.floor(Math.random() * WORLD_FULL_WAKE_JITTER_MS);
    }
    this.#nextWorldCheckAt = next;
    log.info(
      'quota full (steal %d/%d, pack %d/%d), next world check at [%s].',
      this.#stealDoneNum,
      this.#stealMaxNum,
      this.#packDoneNum,
      this.#packMaxNum,
      fmtAtTs(next),
    );
  }
  // 偷/封双满 → 换矿已无收益，停止刷新的依据。
  #worldRefreshBenefit() {
    return !(
      this.#stealMaxNum > 0 &&
      this.#stealDoneNum >= this.#stealMaxNum &&
      this.#packMaxNum > 0 &&
      this.#packDoneNum >= this.#packMaxNum
    );
  }

  // ─────────── 调度器（仅世界：检测点 + 最小读间隔，无盟友/自矿） ───────────
  #nextWakeDelay() {
    var now = Date.now();
    var worldWake = Math.max(this.#nextWorldCheckAt, this.#lastWorldTs + WORLD_READ_MIN_GAP_MS);
    var min = worldWake <= now ? 1000 : worldWake - now;
    // 有收益时保留段末观测与 5min 兜底；偷/封双满时按 #planFullSleep 的长睡计划执行
    if (this.#worldRefreshBenefit()) {
      if (this.#worldEndTs > 0 && this.#worldEndTs > now)
        min = Math.min(min, this.#worldEndTs - now);
      min = Math.min(min, WORLD_CHECK_MAX_MS);
    }
    return Math.max(5000, min);
  }
  #scheduleScan(delay) {
    if (!this.#env.alive()) return;
    if (this.#scanTimer) clearTimeout(this.#scanTimer);
    var d = Math.max(0, delay);
    if (this.#worldEndTs > 0) {
      var toEnd = this.#worldEndTs - Date.now();
      if (toEnd > 0 && toEnd < d) d = Math.max(15000, toEnd);
    }
    this.#scanTimer = setTimeout(() => {
      this.#scanTimer = null;
      if (this.#env.alive()) this.#triggerScan();
    }, d);
  }
  #triggerScan() {
    if (!this.#env.alive()) return;
    if (this.#scanning || this.#consuming) {
      this.#scanPending = true;
      return;
    }
    this.#doScan().catch((err) => {
      log.warn('scan threw.', err);
      this.#afterRound();
    });
  }
  #afterRound() {
    if (!this.#env.alive()) return;
    if (this.#scanPending) {
      this.#scanPending = false;
      this.#triggerScan();
      return;
    }
    if (this.#stealGateWait) {
      this.#stealGateWait = false;
      // 清读池节流戳，保证短间隔重试这一轮能真正重读 7415 补上偷取任务（而非等下次检测点、最坏 5min）
      this.#lastWorldTs = 0;
      this.#nextWorldCheckAt = 0;
      this.#scheduleScan(STEAL_GATE_RETRY_MS);
      return;
    }
    this.#scheduleScan(this.#nextWakeDelay());
  }

  // ─────────── 主扫描 ───────────
  async #doScan() {
    this.#scanning = true;
    if (this.#env.pokePanel) this.#env.pokePanel();
    this.#queue = [];
    try {
      if (this.#env.getData() && this.#env.inAlliance()) {
        // 每轮扫描都驱一次读盘（未 loaded 且非在飞/已超看门狗才会真正重开）：修刷新间隙 bridge 未就绪致
        //   首次读永不 settle、loaded 永久卡 false → 整局不落盘的死角。
        if (!this.#stealBlockedLoaded) this.#loadStealBlocked();
        var now = Date.now();
        var tasks = [];
        if (now >= this.#nextWorldCheckAt && now - this.#lastWorldTs >= WORLD_READ_MIN_GAP_MS) {
          // 无已勾选规则=不采，不发换矿刷新(refresh:1 耗每日预算)；仍走 refresh:0 免费读维持 canRefreshNum 观测
          var doRefresh =
            this.#activeRuleCount() > 0 &&
            this.#worldCanRefreshLeft > 0 &&
            now >= this.#nextWorldRefreshAt &&
            this.#worldRefreshBenefit();
          var world = await this.#fetchWorldInfo(doRefresh);
          if (world && this.#env.alive()) {
            this.#lastWorldTs = Date.now();
            if (doRefresh) this.#lastRefreshTs = this.#lastWorldTs; // 供最小间隔硬闸
            this.#worldTasks(world, tasks);
            var n2 = Date.now();
            this.#planWorldRefresh(n2); // 依服务器回传 canRefreshNum 重排下次刷新
            this.#planWorldCheck(n2, world); // 综合刷新点/矿就绪/兜底重排下次检测
          }
        }
        this.#queue = tasks;
      }
    } catch (err) {
      log.warn('scan error.', err);
      this.#queue = [];
    } finally {
      this.#scanning = false;
    }

    if (!this.#env.alive()) return;
    this.#consuming = true;
    this.#drain.consume().then(
      () => {
        this.#consuming = false;
        this.#afterRound();
      },
      (err) => {
        this.#consuming = false;
        log.warn('consume threw.', err);
        this.#afterRound();
      },
    );
  }

  // ─────────── 数据拉取 ───────────
  async #fetchWorldInfo(refresh) {
    var ret = await this.#env.ask(
      CMD_WORLD_INFO,
      { refresh: refresh ? 1 : 0 },
      refresh ? 'world-refresh' : 'world-info',
    );
    if (ret.ok && ret.data) {
      this.#updateWorldSnap(ret.data);
      return ret.data;
    }
    return null;
  }

  // 依服务器回传复位偷/封/刷新日额与当日结束点（每次读池权威刷新）。
  #updateWorldSnap(world) {
    this.#stealDoneNum = Number(world.stealNum) || 0;
    this.#stealMaxNum = Number(world.stealAllNum) || 0;
    this.#packDoneNum = Number(world.packNum) || 0;
    this.#packMaxNum = Number(world.packAllNum) || 0;
    this.#worldBudgetTotal = this.#env.cfgSeg(1062, 0); // 每日总预算（常量口径）
    this.#worldCanRefreshLeft =
      world.canRefreshNum != null && !isNaN(Number(world.canRefreshNum))
        ? Math.max(0, Number(world.canRefreshNum))
        : this.#worldBudgetTotal;
    this.#packLeft = this.#packMaxNum > 0 ? Math.max(0, this.#packMaxNum - this.#packDoneNum) : 0;
    // 段切换以 endTime「数值变化」为准：段结束后服务器会持续回传同一个过期 endTime，
    //   若按 now>endTime 判定换段并重置 nextWorldRefreshAt，每个 5min 检测轮都会被升级成
    //   refresh:1，把每日刷新预算烧光（检测与刷新解耦失效）。过期但值不变时保持原计划，
    //   由 #planWorldRefresh 依 canRefreshNum 正常铺开。
    //   pack 拉黑非持久、随新段清空；steal 拉黑按自然日收敛（#rollStealDay），不在此清。
    var endMs = int64ToNum(world.endTime);
    var endTs = endMs > 1e11 ? endMs : endMs * 1000;
    if (endTs > 0 && this.#worldEndTs > 0 && endTs !== this.#worldEndTs) {
      this.#packBlockedToday.clear();
      this.#worldSegStartTs = Date.now(); // 新段开始（读到新 endTime 的时刻近似），供自动刷新后静默期
    }
    this.#worldEndTs = endTs;
    if (this.#env.pokePanel) this.#env.pokePanel();
  }

  // ─────────── 任务生成 ───────────
  /**
   * 订阅全端 7419/7420 写请求（含游戏本体手动操作）：请求真上线的矿即当日拉黑，
   *   避免引擎不知道手动偷/封过而降重试，被服务器拒（mine_cave100/mine_cave72）并触发游戏 toast。
   *   口径同 #execSteal：发过即当日不再碰；未上线（门禁/在途挡下）不派发、不拉黑。
   * @returns {void}
   */
  #watchWriteReqs() {
    if (this.#writeWatch.length || !netApi || typeof netApi.onReq !== 'function') return;
    var self = this;
    this.#writeWatch = [
      netApi.onReq(CMD_STEAL, function (ev) {
        self.#markTouched(CMD_STEAL, ev && ev.data);
      }),
      netApi.onReq(CMD_HELP_PACK, function (ev) {
        self.#markTouched(CMD_HELP_PACK, ev && ev.data);
      }),
    ];
  }

  /**
   * 把一笔已上线的偷/封请求目标记入对应拉黑集（引擎自己发的重复 add 幂等）。
   * @param {number} cmd 7419=偷、7420=封
   * @param {{id:*,uid:*}} d 请求载荷
   * @returns {void}
   */
  #markTouched(cmd, d) {
    if (!d || d.id == null || d.uid == null) return;
    var key = idKey(d.id) + '|' + d.uid;
    if (cmd === CMD_STEAL) {
      if (this.#stealBlockedToday.has(key)) return;
      this.#stealBlockedToday.add(key);
      this.#persistStealBlocked();
    } else {
      this.#packBlockedToday.add(key);
    }
  }

  #minePerStealCap() {
    var row = gameData.mineInteraction(3);
    var v = row ? Number(row.help_accept) : 0;
    return v > 0 ? v : Infinity;
  }

  #worldTasks(world, tasks) {
    this.#rollStealDay(); // 自然日跨日收敛（任何 add/过滤前），避免拿旧一天拉黑误拦新一天合法偷取
    var infos = world.infos || [];
    var stealMax = Number(world.stealAllNum) || 0;
    var stealDone = Number(world.stealNum) || 0;
    var perMineCap = this.#minePerStealCap();
    // 本轮收益快照（供 #planWorldRefresh 判断池子是否值得保留）：
    //   hadCand = 规则匹配且实际入队的偷/封候选；soonNum/soonEarliest = 规则匹配且将在本段内
    //   完成的矿数及其最早完成时刻（容忍窗内才等收获）。
    var snapNow = Date.now();
    var snapEnd = this.#worldEndTs;
    this.#lastWorldHadCand = false;
    this.#lastWorldSoonNum = 0;
    this.#lastWorldSoonEarliestTs = 0;
    var stealLine = [];
    var packLine = [];
    var helpLine = [];
    for (var i = 0; i < infos.length; i++) {
      var e = infos[i],
        si = e.simpleInfo || {};
      if (si.id == null) continue;
      var uid = e.ownerUid != null ? e.ownerUid : e.uid != null ? e.uid : 0;
      var specOk = this.#match(si.specId);
      var key = idKey(si.id) + '|' + uid;
      var eStealNum = Number(e.stealNum) || 0;
      // 单矿已被偷次数：表可用时直接过滤已偷满的矿；表取不到(Infinity)时保留候选，靠下面的排序让空矿沉底被名额截断
      var notFull = eStealNum < perMineCap;
      // 异战区闸门按动作分口径：inOtherWorld=1 是服务器镜像的「矿主与我不同战区」标志。
      //   · 封存/帮助打向盟友矿（sameAlliance=1）：异战区盟友必被 mine_cave105「您与该盟友不在相同战区」
      //     s=3 拒 → 游戏 NetMgr.onMessage(3==s) 无条件弹 toast（扩展吞 Ret 拦不住）→ 整段拦截；
      //   · 偷取打向其他盟的矿（canSteal=1 即非盟友目标）：12-04 手动样本实证 inOtherWorld=1 且
      //     sameAlliance=0 的雷神矿 7419 偷取成功、stealNum 正常递增 → 只拦「异战区盟友」。
      //   零额外发包：读的就是本轮 7415 应答 infos[] 自带字段。
      var offZone = Number(e.inOtherWorld) === 1;
      var offAlly = offZone && Number(e.sameAlliance) === 1;
      // 段边界未知（过期）时任何未来完成都算「还在等」，避免拿旧边界误判全段无望
      if (!offAlly && specOk) {
        var snapGe = int64ToNum(si.gatherEndTime);
        if (snapGe > snapNow && (snapEnd <= snapNow || snapGe < snapEnd)) {
          this.#lastWorldSoonNum++;
          if (!this.#lastWorldSoonEarliestTs || snapGe < this.#lastWorldSoonEarliestTs) {
            this.#lastWorldSoonEarliestTs = snapGe;
          }
        }
      }
      if (
        !offAlly &&
        specOk &&
        Number(si.canSteal) === 1 &&
        notFull &&
        !this.#stealBlockedToday.has(key)
      ) {
        stealLine.push({
          k: 'steal',
          id: si.id,
          uid: uid,
          serverId: e.serverId,
          specId: si.specId,
          stealNum: eStealNum,
        });
      }
      if (
        !offZone &&
        specOk &&
        Number(si.canPack) === 1 &&
        notFull &&
        !this.#packBlockedToday.has(key)
      ) {
        packLine.push({ k: 'pack', id: si.id, uid: uid, specId: si.specId });
      }
      if (!offZone && Number(si.canHelp) === 1) helpLine.push({ k: 'help', id: si.id, uid: uid });
    }
    // 封存日额仅个位数，先按星级降序取前 packLeft 个（同星级维持服务器顺序；星级取不到统一 0，
    //   退化为原顺序）。help 不占额度、与规则无关，紧随 pack 后统一入队。
    packLine.sort(function (a, b) {
      return specStar(b.specId) - specStar(a.specId);
    });
    var packTake = Math.min(packLine.length, this.#packLeft);
    for (var p = 0; p < packTake; p++) tasks.push(packLine[p]);
    this.#packLeft -= packTake;
    if (packTake > 0) this.#lastWorldHadCand = true;
    for (var h = 0; h < helpLine.length; h++) tasks.push(helpLine[h]);
    // 剩余容量大者优先（stealNum 升序）再高星：已偷光的矿自然沉底被当日名额截断，不再吃光名额饿死可偷矿
    // 拉黑集未知（读盘未回且未过 fail-open 宽限）：本轮不出偷取任务、置快速重试标记，
    //   避免 reload 首轮赶在读盘前把已知死矿重排、再撞一次 code=3（pack/help 已在上面入队，不受影响）。
    var blockedKnown =
      this.#stealBlockedLoaded ||
      (this.#stealBlockedFirstLoadAt &&
        Date.now() - this.#stealBlockedFirstLoadAt > STEAL_BLOCKED_LOAD_GRACE_MS);
    if (!blockedKnown) {
      if (stealLine.length) {
        this.#stealGateWait = true;
        this.#lastWorldHadCand = true; // 拉黑未知：候选可能可用，保守不换矿
      }
      return;
    }
    stealLine.sort(function (a, b) {
      return a.stealNum - b.stealNum || specStar(b.specId) - specStar(a.specId);
    });
    for (var s = 0; s < stealLine.length && stealDone < stealMax; s++) {
      tasks.push(stealLine[s]);
      stealDone++;
      this.#lastWorldHadCand = true;
    }
  }

  // ─────────── 执行器 ───────────
  async #execTask(task) {
    switch (task.k) {
      case 'steal':
        await this.#execSteal(task);
        break;
      case 'pack':
        await this.#execPack(task);
        break;
      case 'help':
        await this.#execHelp(task);
        break;
    }
  }

  async #execSteal(task) {
    var ret = await this.#env.ask(
      CMD_STEAL,
      { id: task.id, uid: task.uid, serverId: task.serverId },
      'steal',
    );
    // 未真正发出（同号在途/发送异常 CODE_NOT_SENT）不拉黑：矿没被碰过，下轮重试。
    if (ret.code === CODE_NOT_SENT) {
      log.debug('steal not sent (in-flight), retry next round. id=%s', idKey(task.id));
      return;
    }
    // 业务规则：每个裂隙矿自己只能偷 1 次（下次刷新可能再遇到），无论成败当日都拉黑不再偷（只拉黑偷取线）。
    //   成功（已捣一份）与 code=3（mine_cave72：已被别人偷光/已偷过）同样归“今日不该再碰”，
    //   故两者都拉黑并落盘，跨 reload 不再重试同一批死矿。
    this.#stealBlockedToday.add(idKey(task.id) + '|' + task.uid);
    this.#persistStealBlocked();
    if (ret.ok) {
      log.info('steal ok. id=%s', idKey(task.id));
    }
    // 被拒多为良性（今日已偷/被偷满→mine_cave72）。不透传真实文案键则各类拒绝在日志里同形、无法归因，
    //   故带上 ret.reason（PBV2 header.d，net 在 s≠0 时写入）供 dashcam 单轨区分。异战区盟友矿已被上面闸门滤掉。
    else {
      log.debug(
        'steal rejected code=%d reason=%s. id=%s',
        ret.code,
        ret.reason || '-',
        idKey(task.id),
      );
    }
  }
  async #execPack(task) {
    var ret = await this.#env.ask(CMD_HELP_PACK, { id: task.id, uid: task.uid }, 'pack');
    if (ret.ok) {
      log.debug('pack ok. id=%s', idKey(task.id));
    } else {
      this.#packBlockedToday.add(idKey(task.id) + '|' + task.uid);
      log.info(
        'pack rejected. code=%d reason=%s msg=%s',
        ret.code,
        ret.reason || '-',
        rejectText(ret.data),
      );
    }
  }
  async #execHelp(task) {
    var ret = await this.#env.ask(CMD_HELP, { id: task.id, uid: task.uid }, 'help');
    log.debug(
      ret.ok ? 'help ok.' : 'help rejected. code=%d reason=%s data=%s',
      ret.code,
      ret.reason || '-',
      rejectText(ret.data),
    );
  }
}
