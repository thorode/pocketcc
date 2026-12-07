/**
 * 英雄招募每日免费领取（普通招募 / 高级招募 / 技能研究，reactor 说明书形态，直发不碰 UI）
 *
 * 玩法：每个游戏日内，普通招募按「当日剩余免费次数」、高级招募按「免费冷却到点」、技能研究按
 *   「当日已用次数 < 每日上限」判定有免费即发一次免费单抽，循环排空到当日无可领；不花钻石/招募券，
 *   不碰付费档（useDiamond 恒 false、isFree 恒 true、num 恒 1）。
 *
 * 协议（报文实证 dashcam rec/11819197501063/dashcam-rec-20261204T181949-英雄招募.ndjson）：
 *   861 HERO_GET_DATA，V1 send（dir=req:send），请求体恒 {} → 应答（JSON）携全部免费态字段；
 *   862 HERO_RECRUIT，V1 send，请求体 {extractId,num:1,useDiamond:false,isFree:true,useHaveNum:false}
 *     → 应答 {rewards:[…]}；录制里 extractId=4(技能)/2(高级)/1(普通) 各领一次全部成功。
 *   池号 extractId：普通=1、高级=2、技能研究=4（doRecruit 第一参，即 EXTRACT 表主键）。
 *
 * 可领判据（逐字复刻游戏 HeroController.doRecruit 的 r=免费可用 分支，num=1 口径）：
 *   普通(1/200)：hero1FreeTodayNum>0 && hero1FreeEndTime<ServerTime；
 *   高级(2)：hero2FreeEndTime<ServerTime；
 *   技能(4)：DATACONFIG["20009"].value - heroSkillFreeTodayNum>0 && heroSkillFreeEndTime<ServerTime。
 *   三个 EndTime 均为 epoch 秒（客户端 `_heroSkillFreeEndTime=getProperty(e,…)` 直接与 ServerTime 比较，
 *   无 ×1000）。录制实证（rec/11981629951662，11-11 连领）：每领一次该池服务器把 EndTime 推到
 *   now+300s（普通/技能 5 分钟冷却）、now+86400s（高级）；无冷却时为哨兵 300（远小于 epoch，恒判已过点）。
 *
 * 「关闭领取界面」：本 feat 经 pocketcc.net 直发，target=null、不带游戏 per-request 回调，
 *   游戏不会打开招募面板 / 结果弹窗（弹窗由打开面板那次请求的回调触发，我们没走那条路），
 *   因此无需额外关窗；这是最干净的合规路径（只读 + 发包，不 OpenUI、不改写游戏本地数据）。
 *
 * 调度（A 族 createCycle，全本地可重放读 + 每拍先查 861 再领）：
 *   - 每轮先 861 现读权威免费态（服务端为准，手动领/冷却回写都自然反映），据此排空；
 *     现读后即 pokePanel，把含冷却态的快照刷进面板，不因「无领可排」的轮次停在旧快照；
 *   - 本轮领到/被拒 → CLAIM_GAP_MS 短间隔再读续领（旧快照可能已过时，以新 861 认冷却）；
 *     领取成功后先再现读一次 861 取「领后权威态」刷新状态行，再排下一拍；
 *   - 无可领 → 睡到「三池冷却到点」与「本地日界」最早者：普通/技能每次领取后 5 分钟冷却，
 *     余量未用完时按各自 EndTime 逐拍唤醒（当日 5 次 / 上限内逐次领完），高级 24h，日界兜底；
 *     某池仍有额度却读不到未来冷却点（epoch 缺失/漂移）→ IDLE 巡检兜底，绝不睡成整天空转；
 *   - 861 读不到（数据未就绪 / 被拒）→ IDLE 巡检；连续被拒 3 次 → 退 IDLE×2；
 *     861 在途（含玩家手点开招募面板时游戏自发）→ BUSY_RETRY_MS 短重试，不与读取失败同待遇。
 *   不行军不参战，offInCombat:false（领免费是商店侧动作，战斗语义无需下线）。
 *
 * 已知边界：技能研究每日上限取 DATACONFIG["20009"]；若该配置缺读（cap=0）则技能池判「不可判定」不自动领
 *   （宁可不领，绝不误发），其余两池不受影响。v1 只覆盖普通/高级/技能研究三池，PK 池/优先池（extractId 9/200/…）不领。
 *   当日累计「已领 N」为内存态、跨 reload 清零，仅作面板反馈；真正是否还有免费以每轮 861 服务端权威为准。
 */
import { CODE_NOT_SENT, rejectText, safeParse, todayStr } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { gameData, gameConf } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { bus, EVT } from '../../../core/bus.js';
import {
  CMD_HERO_GET_DATA,
  CMD_HERO_RECRUIT,
  EXTRACT_NORMAL,
  EXTRACT_ADVANCED,
  EXTRACT_SKILL,
  CONFIG_SKILL_FREE_CAP,
  SUPPORTED_EXTRACTS,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=HERO-RECRUIT） */
const log = createLog('HERO-RECRUIT');

/** @type {number} 本轮领到后的续领短间隔（毫秒）：留给服务端回写今日剩余，再现读排空 */
const CLAIM_GAP_MS = 1000 * 5;

/** @type {number} 数据未就绪 / 无可领兜底时的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 15;

/** @type {number} 861 在途时的短重试间隔（毫秒）：等在手请求收尾，不当作数据未就绪大睡 */
const BUSY_RETRY_MS = 1000 * 30;

/** @type {number} 池冷却到点后额外缓冲（毫秒），避开服务器结算时序 */
const COOLDOWN_BUFFER_MS = 1000 * 20;

/** @type {number} 日切唤醒缓冲（毫秒），对齐矿洞/每日补给的日界留白口径 */
const DAY_ROLL_BUFFER_MS = 1000 * 60 * 5;

/** @type {number} 普通招募每日免费总次数（hero1FreeTodayNum 满值口径；竞品 doRecruit 以 M==5 判满，实证 5 次/日） */
const NORMAL_FREE_DAILY = 5;

/** @type {number} 单睡上界（毫秒）：长冷却/长日界切成多拍，每拍只做一次 861 权威复核（读接口、零写操作），防超长定时器漂移 */
const WAIT_CAP_MS = IDLE_TICK_MS * 8;

/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net = null;

/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;

/** @type {{normal:boolean,advanced:boolean,skill:boolean}} 运行态模块配置（configure 灌入 toModuleCfg 产物） */
var mcfg = { normal: true, advanced: true, skill: true };

/** @type {number} 连续被服务器拒绝次数，达阈值后退巡检；任一成功即清零 */
var rejectStreak = 0;

/** @type {Object<number,number>} 各池连续被服务器拒绝次数（key=extractId），仅用于日志降噪；任一成功即清该池计数 */
var rejectByPool = {};

/** @type {number} 单池连拒超过此数后，被拒日志降为 debug（不再 info 刷屏；排程不靠它，冷却 epoch 已精确唤醒） */
const REJECT_LOG_ESCALATE = 3;

/** @type {{day:string,n:number}} 本游戏日累计成功领取数（内存态，仅面板反馈，跨 reload 清零） */
var claimed = { day: '', n: 0 };

/** @type {object|null} 最近一次 861 应答解析结果（供面板只读行现算，零额外发包） */
var lastInfo = null;

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/** 面板只读行就地重算（不带 rebuild；面板关着时早退，零开销，口径同 mine-cave pokePanel） */
function pokePanel() {
  bus.emit(EVT.UI_REFRESH);
}

// ── 纯判据（无副作用，可单测；now=服务器秒、cap=技能每日上限）─────────────
/**
 * 数值安全取（缺字段/NaN → 0）。
 * @param {*} v 原值
 * @returns {number}
 */
function num(v) {
  var n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 向下取整并夹进 [lo, hi]（NaN 按 lo 处理）。
 * @param {*} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
function clampInt(v, lo, hi) {
  var n = Math.floor(num(v));
  return n < lo ? lo : n > hi ? hi : n;
}

/**
 * 面板原始配置 → 归一化运行时配置（toModuleCfg 产出；configure 只整体赋值、绝不二次归一）。
 * 三池默认开（缺键/非法回落 true，与 defaults 一致）；enabled 由 registry 追加、此处不读。
 * @param {object} [raw] 面板 cfg
 * @returns {{normal:boolean,advanced:boolean,skill:boolean}}
 */
function normalize(raw) {
  var c = raw || {};
  return {
    normal: c.normal !== false,
    advanced: c.advanced !== false,
    skill: c.skill !== false,
  };
}

/**
 * 组装一次免费单抽请求体——逐键对齐录制（键序 extractId,num,useDiamond,isFree,useHaveNum；isFree 恒 true）。
 * @param {number} extractId 池号
 * @returns {{extractId:number,num:number,useDiamond:boolean,isFree:boolean,useHaveNum:boolean}}
 */
function recruitBody(extractId) {
  return {
    extractId: extractId,
    num: 1,
    useDiamond: false,
    isFree: true,
    useHaveNum: false,
  };
}

/**
 * 普通招募有免费：当日剩余次数>0 且（复刻游戏）免费时刻已过。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @returns {boolean}
 */
function normalReady(d, now) {
  return num(d.hero1FreeTodayNum) > 0 && num(d.hero1FreeEndTime) < now;
}

/**
 * 高级招募有免费：hero2FreeEndTime（epoch 秒）落在过去 → 冷却已过。
 * 要求 >0：缺字段/0 视作不可判定，宁可不领。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @returns {boolean}
 */
function advancedReady(d, now) {
  var v = num(d.hero2FreeEndTime);
  return v > 0 && v < now;
}

/**
 * 技能研究有免费：cap>0 且 今日已用 < 上限 且（复刻游戏）免费时刻已过。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap DATACONFIG 20009 每日上限
 * @returns {boolean}
 */
function skillReady(d, now, cap) {
  return cap > 0 && num(d.heroSkillFreeTodayNum) < cap && num(d.heroSkillFreeEndTime) < now;
}

/**
 * 池行为表：extractId → 面板开关键/标签/可领判据。遍历顺序走 constants 的 SUPPORTED_EXTRACTS，
 * 单点维护池覆盖集，避免「加池只补常量忘加判据」或两处顺序漂移。
 * @type {Object<number, {key:string, label:string, ready:function(object, number, number):boolean}>}
 */
const POOL_BEHAVIOR = {
  [EXTRACT_NORMAL]: { key: 'normal', label: '普通', ready: normalReady },
  [EXTRACT_ADVANCED]: { key: 'advanced', label: '高级', ready: advancedReady },
  [EXTRACT_SKILL]: { key: 'skill', label: '技能研究', ready: skillReady },
};

/**
 * 明日 0 点 epoch 秒（服务器时钟按本地日历取整）；高级「今日已领」判据的日界锚。
 * @returns {number}
 */
function nextDayStartSec() {
  var d = new Date(gameData.serverTime() * 1000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime() / 1000;
}

/**
 * 今日「已领/应领」额度文案（纯函数，单测直驱）。
 *   应领 = 普通 NORMAL_FREE_DAILY + 技能 cap + 高级 1（冷却制一天至多一次）；只计启用中的池。
 *   已领 = 普通 (满值-剩余) + 技能已用 + 高级（下次免费时刻落在明日 0 点后 ⇒ 今日的 1 次已用掉）。
 *   快照未到 / 技能上限缺读 → '—'（不拿 0 冒充进度）。
 * @param {object} d 861 应答
 * @param {number} cap 技能每日上限（DATACONFIG 20009）
 * @param {number} nextDaySec 明日 0 点 epoch 秒
 * @param {{normal:boolean, advanced:boolean, skill:boolean}} enabled 启用中的池
 * @returns {string}
 */
export function claimQuota(d, cap, nextDaySec, enabled) {
  if (!d) return '—';
  if (enabled.skill && cap <= 0) return '—'; // 技能上限读不到：分母不可信，整行不出数
  var total = 0;
  var done = 0;
  if (enabled.normal) {
    total += NORMAL_FREE_DAILY;
    done += clampInt(NORMAL_FREE_DAILY - num(d.hero1FreeTodayNum), 0, NORMAL_FREE_DAILY);
  }
  if (enabled.skill) {
    total += cap;
    done += clampInt(num(d.heroSkillFreeTodayNum), 0, cap);
  }
  if (enabled.advanced) {
    total += 1;
    var end = num(d.hero2FreeEndTime);
    if (end > 0 && end >= nextDaySec) done += 1; // 冷却推到明日的免费：今日的 1 次已用
  }
  return '已领 ' + done + '/' + total;
}

/**
 * 据模块配置 + 权威免费态，按 SUPPORTED_EXTRACTS 顺序列出本轮该领的池（已开且判可领）。
 * @param {{normal:boolean, advanced:boolean, skill:boolean}} cfg 模块配置
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap 技能每日上限
 * @returns {Array<{extractId:number,label:string}>}
 */
function planPools(cfg, d, now, cap) {
  var out = [];
  if (!d) return out;
  SUPPORTED_EXTRACTS.forEach(function (id) {
    var def = POOL_BEHAVIOR[id];
    if (def && cfg[def.key] && def.ready(d, now, cap))
      out.push({ extractId: id, label: def.label });
  });
  return out;
}

/**
 * 指定池的冷却剩余毫秒（供择时；无冷却/不可判定/余量已领完 → 0 不参与）。
 *   录制实证：每次领取后服务器把该池 EndTime 推到 now+300s（普通/技能）或 now+86400s（高级）。
 *   normal 还要求当日剩余次数>0、skill 要求已用<上限——余量领完只等日界，不再空醒。
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap 技能每日上限
 * @param {'normal'|'advanced'|'skill'} key 池键
 * @returns {number} 毫秒
 */
function poolCooldownMs(d, now, cap, key) {
  var v;
  if (key === 'normal') {
    if (num(d && d.hero1FreeTodayNum) <= 0) return 0;
    v = num(d.hero1FreeEndTime);
  } else if (key === 'skill') {
    if (cap <= 0 || num(d && d.heroSkillFreeTodayNum) >= cap) return 0;
    v = num(d.heroSkillFreeEndTime);
  } else {
    v = num(d && d.hero2FreeEndTime);
  }
  return v > now ? (v - now) * 1000 + COOLDOWN_BUFFER_MS : 0;
}

/**
 * 是否「已开池仍有今日额度，却读不到未来冷却点」（epoch 缺失/0/漂移）→ 须 IDLE 巡检兜底而非长睡。
 * 高级不在此列：到点即领、无次数列，缺数据交由日界重读自然反映。
 * 仅在 idleDelay 无任何冷却候选时调用：此时仍有额度 ⇒ 该池 epoch 必不在未来，属缺读。
 * @param {{normal:boolean,advanced:boolean,skill:boolean}} cfg 模块配置
 * @param {object} d 861 应答
 * @param {number} cap 技能每日上限
 * @returns {boolean}
 */
function hasQuotaButNoEpoch(cfg, d, cap) {
  if (!d) return false;
  if (cfg.normal && num(d.hero1FreeTodayNum) > 0) return true;
  if (cfg.skill && cap > 0 && num(d.heroSkillFreeTodayNum) < cap) return true;
  return false;
}

/**
 * 睡到下一个日界 + 缓冲（普通/技能的日切重置点）；封顶 26h 防时钟异常超睡。
 *   与 claimed.day（todayStr(serverTime)）、nextDayStartSec 同锚：服务器时钟按本地日历取整，
 *   不读本地墙钟——本机时钟偏差时三者不会错位。
 * @returns {number} 毫秒
 */
function dayRollDelay() {
  var now = gameData.serverTime() * 1000;
  var d = new Date(now);
  var next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0);
  var ms = next.getTime() - now + DAY_ROLL_BUFFER_MS;
  return Math.min(Math.max(ms, IDLE_TICK_MS), 1000 * 60 * 60 * 26);
}

/**
 * 无可领时的择时：取「三池冷却到点」与「本地日界」最早者，封顶 WAIT_CAP_MS（纯本地读零发包）。
 *   普通/技能余量未用完时按各自 EndTime 唤醒（≈5min/次逐拍领完），高级按 24h 冷却，日界兜底重置；
 *   读不到任何未来冷却点但仍有额度的池（epoch 缺失/漂移）→ IDLE 巡检兜底，不睡成整天空转。
 * @param {{normal:boolean,advanced:boolean,skill:boolean}} cfg 模块配置
 * @param {object} d 861 应答
 * @param {number} now 服务器秒
 * @param {number} cap 技能每日上限
 * @returns {number} 毫秒
 */
function idleDelay(cfg, d, now, cap) {
  var cands = [];
  ['normal', 'advanced', 'skill'].forEach(function (key) {
    if (!cfg[key]) return;
    var cd = poolCooldownMs(d, now, cap, key);
    if (cd > 0) cands.push(cd);
  });
  if (cands.length) {
    cands.push(dayRollDelay());
    return Math.min(Math.min.apply(null, cands), WAIT_CAP_MS);
  }
  var probe = hasQuotaButNoEpoch(cfg, d, cap) ? IDLE_TICK_MS : dayRollDelay();
  return Math.min(probe, WAIT_CAP_MS);
}

// ── 配置读 ────────────────────────────────────────────────────────────
/**
 * 读技能研究每日免费上限（DATACONFIG["20009"]，兼容 "N"/"N|…" 串）；缺读返 0（判不可判定，不领）。
 * @returns {number}
 */
function readSkillCap() {
  var raw;
  try {
    raw = gameConf.dataConfig(CONFIG_SKILL_FREE_CAP);
  } catch (e) {
    return 0;
  }
  var s = String(raw == null ? '' : raw)
    .split(/[|,]/)[0]
    .trim();
  var n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// ── 发包 ──────────────────────────────────────────────────────────────
/**
 * 现读一次 861 权威免费态。V1 send 应答 data 可能是 JSON 串，自行解析；不可得返 null。
 *   861 在途（含玩家手点开招募面板时游戏自发）→ 返回 {__busy:true}：这是「等对方收尾」而非
 *   「数据未就绪」，cycleRun 短重试，不得与读取失败一起走 15 分钟巡检。
 * @returns {Promise<object|null>} 业务应答；{__busy:true} 表示在途；null 读不到
 */
async function fetchFreeInfo() {
  if (net.isSending(CMD_HERO_GET_DATA)) return { __busy: true };
  var ret;
  try {
    ret = await net.send(CMD_HERO_GET_DATA, {});
  } catch (e) {
    log.warn('cmd 861 send threw: %s', e && e.message);
    return null;
  }
  if (!ret || !ret.ok) {
    if (ret) log.debug('861 not ok code=%s reason=%s', ret.code, rejectText(ret) || '-');
    return null;
  }
  var d = typeof ret.data === 'string' ? safeParse(ret.data) : ret.data;
  return d && typeof d === 'object' ? d : null;
}

/**
 * 发一次免费单抽（862）。永不 reject；ret.ok 即服务器接受本次免费领。
 * @param {number} extractId 池号
 * @returns {Promise<{claimed:boolean, code:number, reason?:string}>}
 */
async function claimOnce(extractId) {
  var ret;
  try {
    ret = await net.send(CMD_HERO_RECRUIT, recruitBody(extractId));
  } catch (e) {
    log.warn('cmd 862 send threw (extractId=%d): %s', extractId, e && e.message);
    return { claimed: false, code: CODE_NOT_SENT };
  }
  if (!ret) return { claimed: false, code: CODE_NOT_SENT };
  var d = typeof ret.data === 'string' ? safeParse(ret.data) : ret.data;
  var ok = !!ret.ok && !!d;
  return { claimed: ok, code: ret.code, reason: ret.reason };
}

// ── 主流程 ────────────────────────────────────────────────────────────
/** cycle 单轮：现读 861 → 排空本轮所有判可领的池（每池一次）→ 按新态/冷却排下拍。 */
async function cycleRun() {
  if (!aliveFn()) return 0;
  var now = gameData.serverTime();
  var day = todayStr(now);
  if (day !== claimed.day) {
    claimed.day = day;
    claimed.n = 0;
    rejectByPool = {};
  }
  var cap = readSkillCap();
  var d = await fetchFreeInfo();
  if (!aliveFn()) return 0;
  if (d && d.__busy) {
    log.debug('861 in flight, retry in %ds.', BUSY_RETRY_MS / 1000);
    return BUSY_RETRY_MS;
  }
  if (!d) {
    lastInfo = null;
    return rejectStreak >= 3 ? IDLE_TICK_MS * 2 : IDLE_TICK_MS;
  }
  lastInfo = d;
  pokePanel(); // 每轮现读后即把权威免费态（含各池冷却 epoch）刷进面板，避免「无领可排」的轮次里状态停在旧快照

  var pools = planPools(mcfg, d, now, cap);
  if (!pools.length) return idleDelay(mcfg, d, now, cap);

  var claimedAny = false;
  for (var i = 0; i < pools.length; i++) {
    var p = pools[i];
    var r = await claimOnce(p.extractId);
    if (!aliveFn()) return 0;
    if (r.claimed) {
      claimedAny = true;
      delete rejectByPool[p.extractId];
      rejectStreak = 0;
      claimed.n++;
      log.info(
        'hero-recruit 领取 %s(extractId=%d) 成功，今日累计 %d。',
        p.label,
        p.extractId,
        claimed.n,
      );
    } else {
      rejectStreak++;
      var rk = (rejectByPool[p.extractId] = (rejectByPool[p.extractId] || 0) + 1);
      var rejectMsg = 'hero-recruit %s(extractId=%d) 免费被拒(本池连拒 #%d). code=%s;reason=%s';
      if (rk >= REJECT_LOG_ESCALATE)
        log.debug(rejectMsg, p.label, p.extractId, rk, r.code, rejectText(r) || '-');
      else log.info(rejectMsg, p.label, p.extractId, rk, r.code, rejectText(r) || '-');
    }
  }

  // 领取后即时刷新：再现读一次 861 取「领后权威态」（剩余次数已减、*FreeEndTime 已推到未来冷却点），
  //   让状态行从「领前快照」当场翻成领后口径，不必等下一拍。读不到（在飞/结算时序）保留旧快照，
  //   由下方 CLAIM_GAP 续拍再读纠偏。
  if (claimedAny) {
    var fresh = await fetchFreeInfo();
    if (!aliveFn()) return 0;
    if (fresh && !fresh.__busy) lastInfo = fresh;
    pokePanel();
    return CLAIM_GAP_MS;
  }
  // 本轮无成功、有池被拒（旧快照可能已过时）→ 短间隔再读 861 认冷却；
  // 连续被拒 3 次视为口径不明，退 30min 巡检。
  if (rejectStreak < 3) return CLAIM_GAP_MS;
  return IDLE_TICK_MS * 2;
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: IDLE_TICK_MS });

/**
 * 安装：取网络底座。缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  net = ctx.net;
  if (!net || !net.install()) {
    log.warn('install failed: pocketcc.net unavailable');
    net = null;
    return false;
  }
  log.info('installed.');
  return true;
}

/**
 * 配置灌入：整体接收 toModuleCfg 归一化产物（绝不二次归一）；运行中即时唤醒一轮重判范围。
 * @param {object} cfg 模块配置
 */
function configure(cfg) {
  mcfg = normalize(cfg);
  log.debug('configured: normal=%s advanced=%s skill=%s', mcfg.normal, mcfg.advanced, mcfg.skill);
  if (ctxRef && ctxRef.alive()) cycle.kick();
}

/**
 * 运行：复位在飞态 → 立即判一拍。日切/手动领取均靠每轮现读 861 反映，无需订阅推送。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  rejectStreak = 0;
  rejectByPool = {};
  lastInfo = null;
  log.info('started.');
  cycle.kick();
}

/** 暂停：清在飞只读快照（下轮 run 重新现读），无托管定时器/弹窗需额外收。 */
function pause() {
  lastInfo = null;
}

/**
 * 向 reactor 注册本功能说明书：地图限定 base/world；领免费属商店动作不参战故不设战斗门控；
 * 面板形态 = 玩家「基础设置」组内子项（menu.js inlineStatus）：行内开关 + 一个只读 text
 * （今日已领 x/应领 y，纯读最近一次 861 快照现算，零额外发包）。
 */
reactor.register({
  id: 'heroRecruit',
  label: '英雄招募',
  storageKey: 'pocketcc.feat.heroRecruit',
  symbols: ['dataCenter', 'tableManager', 'tableUtils'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: false,
  // 三池开关保留在配置形态里（旧存档兼容/将来可恢复面板），组内子项不展示 fields，恒按全开领取
  defaults: { enabled: false, normal: true, advanced: true, skill: true },
  fields: [
    {
      key: 'quota',
      label: '今日已领',
      type: 'text',
      get: function () {
        return claimQuota(lastInfo, readSkillCap(), nextDayStartSec(), mcfg);
      },
    },
  ],
  toModuleCfg: normalize,
  install: install,
  configure: configure,
  run: run,
  pause: pause,
});

// 单测导出（仅供 tests/feats/hero-recruit.test.js 断言判据；运行期无消费方）
export {
  normalize,
  recruitBody,
  normalReady,
  advancedReady,
  skillReady,
  planPools,
  poolCooldownMs,
  idleDelay,
};
