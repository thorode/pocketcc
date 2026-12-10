/**
 * 邮件自动已读（reactor 说明书形态，日常任务，单链）
 *
 * 玩法：邮件面板有 7 个展示分组（联盟/活动/系统/战报/采集/战役/收藏），未读或未领奖的分组
 *   会被定时「整组已读」——复刻游戏原生「全部已读」按钮：读掉该组全部邮件，并顺带领取
 *   该组可领奖励（用户已确认此口径；服务端在 936 应答里一并结算 rewardResult）。
 *
 * 协议锚点（游戏源码 + 录制实证，feat 不直发任何请求）：
 *   - 写：NMailModel.markReadedAllShowType(group, cb[, subGroups]) → 936 {group:1..7}；
 *     应答回调里先逐封标记本地缓存，再自动调 loadUnreadMailCountByServer 补发 938，
 *     最后 cb(936 应答)。故发包后本地缓存即被刷新，复读快照就能判「有没有真读掉」。
 *   - 读：NMailModel.loadUnreadMailCountByServer(cb) → 938 {}；应答回写 mailGroupMap 七组
 *     {serverAllMallCount, unreadCount, unRewardCount, maxCount} 并刷新游戏红点。
 *   录制证据：dashcam/store/rec/14179309129759/dashcam-rec-20261028T211606-查看邮件.ndjson
 *     （936 {group:5} → 应答 → 同毫秒 938）；dashcam/store/rec/11981629951662/
 *     dashcam-rec-20261107T005129-印石-我的日常.ndjson（逐组 936 后必有 938；组 2/3 的
 *     936 rewardResult 分别带 honor 2600 / gold 100，即整组已读顺带领奖）。
 *
 * 触发判据（复刻原生 NMailListPanel.ReadAll/_readAll 双重闸）：
 *   1) unreadCount>0 或 unRewardCount>0 才发；2) 该组 serverAllMallCount>0 才发。
 *   0/0 组一律不发——录制实证原生手点存在「前置 938 已归零仍再发一笔 936」的冗余写，
 *   本 feat 以每轮 938 权威复核为前提，行为更克制。
 *
 * 调度（A 族 createCycle，单一收敛态）：
 *   - 唤醒：push 10264（单封新邮件到达）只当「有新邮件」信号，不解析载荷；8s 尾随节流合并洪峰，
 *     到点 cycle.kick()（在飞则置 pending，本轮结束立即补扫）。
 *   - 每轮先做一次 938 探测（成败都零风险：只读服务器权威态）→ 选出需处理的组（升序）→
 *     逐组调原生全部已读，组间 SEND_GAP_MS 间隔；
 *   - 每笔后复读本地快照判进展：该组已无未读/未领 → 清冷却；计数变化（新邮件到达/他处删信）
 *     → 清冷却留待下轮；计数不变但仍需处理 → 打 STUCK_MS 冷却（专治 DataConfig 6000147
 *     的功能提醒类邮件：原生 readAllSetOneMailReaded 会跳过它，服务端保留未读属预期，
 *     紧循环重试没有意义）。
 *   - 无进展冷却窗内且计数未变才跳过；窗过期或计数变化即重试。
 *   - 静默期 SCAN_MS 兜底扫描；探测失败/mailManager 未就绪 RETRY_MS 重试（manager 随
 *     SubpackMain 晚加载，软依赖 + 逐轮自愈重探，面板仍可开关）。
 *
 * 合规：只读游戏数据 + 调原生「全部已读」动作，不 Update/Delete 本地数据、不 OpenUI、
 *   不行军不参战，offInCombat:false（战斗/秘境中照常生效，pabExempt 豁免秘境门控）。
 *   生命周期由 reactor 托管：pause 后 alive()=false，在飞流程自行退出。
 */
import { bus, EVT } from '../../../core/bus.js';
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { safeParse, sleep } from '../../../core/util.js';

import { CMD_MAIL_READ_ALL, CMD_MAIL_UNREAD_COUNT, PUSH_SINGLE_MAIL } from './constants.js';
import { mailBridge } from './api.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=MAIL-AUTO-READ） */
const log = createLog('MAIL-AUTO-READ');

/** @type {number} 静默期兜底扫描间隔（毫秒）：推送漏收时的最长滞后 */
const SCAN_MS = 15 * 60 * 1000;

/** @type {number} 探测失败/mailManager 未就绪的重试间隔（毫秒） */
const RETRY_MS = 60 * 1000;

/** @type {number} 无进展组的冷却时长（毫秒）：窗内计数未变不再重发 */
const STUCK_MS = 30 * 60 * 1000;

/** @type {number} 新邮件推送的尾随节流窗口（毫秒）：洪峰合并为一次扫描（不从头发条，防持续推送饿死） */
const PUSH_DEBOUNCE_MS = 8000;

/** @type {number} 组间发送间隔（毫秒）：给原生回调链路留出回写/刷新时间 */
const SEND_GAP_MS = 400;

/** @type {number} 单笔 936 / 938 的等待超时（毫秒）：原生解析失败时回调永不触发，必须自带收口 */
const READ_TIMEOUT_MS = 15000;

/** @type {object|null} reactor 上下文（alive 反映运行态） */
var ctxRef = null;

/** @type {number|null} 托管推送节流定时器句柄 */
var pushTimer = null;

/** @type {Map<number,{total:number, until:number}>} 无进展组冷却：组 → 冷却截止与当时的组总量 */
var stuck = new Map();

/** @type {number|null} 上次写入面板文本的未读总数（null=manager 未就绪，显示 —） */
var lastAll = null;

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 清掉待触发的推送节流定时器（pause / 重激活时用）。
 * ctx.clearTimeout 对未知句柄安全（已 fire / 已被 reactor 清）。
 */
function clearPushTimer() {
  if (pushTimer != null && ctxRef && typeof ctxRef.clearTimeout === 'function') {
    ctxRef.clearTimeout(pushTimer);
  }
  pushTimer = null;
}

/**
 * 推送夹带的邮件类型（仅日志用；载荷不参与任何判定）。
 * @param {object} ev bus 事件（data 为 JSON 串或已解析对象）
 * @returns {string}
 */
function pushMailType(ev) {
  var d = safeParse(ev && ev.data);
  var t = d && d.mailType;
  return t == null ? '?' : String(t);
}

/**
 * 单轮选组：需处理（unread>0 或 unreward>0）且组总量>0，并跳过「冷却窗内且计数未变」的组。
 * 冷却语义：窗内仍要看计数——计数变了（新邮件到达 / 他处已读删信）说明现场态已变，
 * 立即重试；只有「窗内且同计数」才跳过。
 * @param {Object<number,{unread:number,unreward:number,total:number}>} groups 938 探测结果
 * @param {Map<number,{total:number, until:number}>} blocked 冷却表
 * @param {number} now 当前时刻（Date.now() 基准，测试可注入）
 * @returns {number[]} 待处理组（升序）
 */
function planGroups(groups, blocked, now) {
  var out = [];
  if (!groups) return out;
  var keys = Object.keys(groups);
  for (var i = 0; i < keys.length; i++) {
    var g = Number(keys[i]);
    var e = groups[keys[i]] || {};
    var unread = Number(e.unread) || 0;
    var unreward = Number(e.unreward) || 0;
    var total = Number(e.total) || 0;
    if (!(total > 0)) continue;
    if (unread <= 0 && unreward <= 0) continue;
    var b = blocked && typeof blocked.get === 'function' ? blocked.get(g) : null;
    if (b && now < b.until && Number(b.total) === total) continue;
    out.push(g);
  }
  out.sort(function (a, b) {
    return a - b;
  });
  return out;
}

/**
 * 单笔 936 应答里的奖励摘要（仅日志用）。
 * @param {object|null} reward 936 应答 rewardResult
 * @returns {string}
 */
function rewardText(reward) {
  if (!reward) return '-';
  var parts = [];
  var res = reward.resource || {};
  for (var k in res) {
    var v = Number(res[k]) || 0;
    if (v) parts.push(k + '=' + v);
  }
  if (Array.isArray(reward.chips) && reward.chips.length)
    parts.push('chips=' + reward.chips.length);
  return parts.length ? parts.join(',') : '-';
}

/**
 * 面板/日志用的未读文案：manager 未就绪回 —，否则「未读 N」（7 组 unread 之和）。
 * @returns {string}
 */
function statusText() {
  var s = mailBridge.snapshot();
  return s.ok ? '未读 ' + s.all : '—';
}

/**
 * 把当前未读总数同步进面板：值有变化才 emit UI_REFRESH（面板可见时 refreshTexts 重读 get）。
 */
function syncStatus() {
  var s = mailBridge.snapshot();
  var all = s.ok ? s.all : null;
  if (all === lastAll) return;
  lastAll = all;
  bus.emit(EVT.UI_REFRESH);
}

/**
 * 一笔「全部已读」后的进展判定（读原生回调刷新过的本地缓存，零发包）。
 * @param {Map<number,{total:number, until:number}>} blocked 冷却表（原地更新）
 * @param {number} group 组值
 * @param {{total:number}} before 发包前的组计数
 * @param {{ok:boolean, groups:Object}} snap 发包后的本地快照
 * @param {number} now 当前时刻
 * @returns {void}
 */
function judgeProgress(blocked, group, before, snap, now) {
  var after = snap && snap.ok && snap.groups ? snap.groups[group] : null;
  if (!after) return; // 缓存读不到：不记冷却也不解除，等下一轮 938 再判
  var needs = after.unread > 0 || after.unreward > 0;
  if (!needs) {
    blocked.delete(group);
    return;
  }
  if (Number(after.total) !== Number(before.total)) {
    // 计数变化（新邮件到达 / 他处读/删）：现场态已变，立即重试由下一轮 938 决定
    blocked.delete(group);
    return;
  }
  blocked.set(group, { total: Number(after.total) || 0, until: now + STUCK_MS });
  log.info(
    'group %d still has %d unread / %d unreward after read-all (total %d unchanged, e.g. 6000147 reminder mail); cooldown %d min.',
    group,
    after.unread,
    after.unreward,
    after.total,
    Math.round(STUCK_MS / 60000),
  );
}

/**
 * 本轮结束的择时：在飞期间有新推送就立即补扫（cycle.pending），否则睡到静默期兜底。
 * @returns {number} 毫秒
 */
function nextDelay() {
  return cycle.pending ? 0 : SCAN_MS;
}

/** cycle 单轮：938 探测 → 选组 → 逐组整组已读 → 复读判进展 → 择时。next-check 日志由驱动器统一输出。 */
async function cycleRun() {
  if (!aliveFn()) return 0;
  var probe = await mailBridge.unread(READ_TIMEOUT_MS);
  if (!aliveFn()) return 0;
  if (!probe.ok) {
    if (probe.reason === 'no-manager') {
      // mailManager 随 SubpackMain 晚加载：属预期时序，不是异常（面板仍可开关）
      log.debug('mail manager not ready; retry in %d sec.', Math.round(RETRY_MS / 1000));
    } else {
      log.warn(
        'cmd %d unread probe failed (%s); retry in %d sec.',
        CMD_MAIL_UNREAD_COUNT,
        probe.reason || 'unknown',
        Math.round(RETRY_MS / 1000),
      );
    }
    syncStatus();
    return RETRY_MS;
  }
  var groups = probe.groups || {};
  var plan = planGroups(groups, stuck, Date.now());
  if (!plan.length) {
    log.debug('no group needs read-all (unread=%d).', probe.all);
    syncStatus();
    return nextDelay();
  }
  log.info(
    'scan: %d group(s) need read-all (%s), unread=%d.',
    plan.length,
    plan.join('/'),
    probe.all,
  );
  for (var i = 0; i < plan.length; i++) {
    if (!aliveFn()) return 0;
    var g = plan[i];
    var before = groups[g] || { unread: 0, unreward: 0, total: 0 };
    var res = await mailBridge.readGroup(g, READ_TIMEOUT_MS);
    if (!aliveFn()) return 0;
    if (res.ok) {
      log.info('read-all group %d ok; reward=%s.', g, rewardText(res.reward));
      judgeProgress(stuck, g, before, mailBridge.snapshot(), Date.now());
    } else {
      log.warn(
        'cmd %d read-all group %d failed (%s).',
        CMD_MAIL_READ_ALL,
        g,
        res.reason || 'unknown',
      );
    }
    syncStatus();
    if (i + 1 < plan.length) await sleep(SEND_GAP_MS, ctxRef ? ctxRef.signal : null);
  }
  syncStatus();
  return nextDelay();
}

/** 单链驱动器：run 末尾由 cycleRun 读 cycle.pending 决定立即补扫还是进静默期。 */
const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: RETRY_MS });

/**
 * push 10264（单封新邮件到达）：不解析载荷，只当「有新邮件」信号；8s 尾随节流后 kick。
 * 窗口内后到的推送不重置计时（持续来信也不会把扫描饿死）。
 * @param {object} ev bus 事件
 */
function onPush(ev) {
  if (!aliveFn()) return;
  log.debug('push %d new mail (type=%s).', PUSH_SINGLE_MAIL, pushMailType(ev));
  if (pushTimer != null) return;
  var ctx = ctxRef;
  if (!ctx || typeof ctx.setTimeout !== 'function') return;
  var id = ctx.setTimeout(function () {
    pushTimer = null;
    if (!aliveFn()) return;
    cycle.kick();
  }, PUSH_DEBOUNCE_MS);
  if (typeof id === 'number' && id >= 0) pushTimer = id;
}

/**
 * 安装：feat 不直发协议（写/读都调原生模型方法），故只保留上下文引用；
 * mailManager 缺失属晚加载时序（软依赖），不阻断安装。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  log.info('installed.');
  return true;
}

/**
 * 运行：复位在飞态与冷却 → 订阅新邮件推送 → 立即扫一拍。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  clearPushTimer();
  stuck.clear();
  lastAll = null;
  ctx.on.push(PUSH_SINGLE_MAIL, onPush);
  log.info('started.');
  cycle.kick();
}

/** 暂停：取消尚未触发的推送节流定时器（在飞流程由 alive()=false 自行退出）。 */
function pause() {
  clearPushTimer();
}

/**
 * 向 reactor 注册本功能说明书：面板出启用开关 + 一行只读未读数（组卡片 inlineStatus 取
 * 第一个 type:'text' 的 get()）。不限定 kinds/places（全场景生效，含秘境/战斗），
 * 秘境门控由 pabExempt 显式豁免；不行军不参战，offInCombat:false。
 */
reactor.register({
  id: 'mailAutoRead',
  label: '邮件自动已读',
  storageKey: 'pocketcc.feat.mailAutoRead',
  symbols: ['mailAutoRead?'],
  pabExempt: true,
  offInCombat: false,
  defaults: { enabled: false },
  fields: [
    {
      key: '_mailStatus',
      type: 'text',
      label: '未读',
      get: function () {
        return statusText();
      },
    },
  ],
  toModuleCfg: function (c) {
    return { enabled: !!(c && c.enabled) };
  },
  install: install,
  run: run,
  pause: pause,
});

// 单测导出（仅供 tests/feats/mail-auto-read.test.js 断言判据，运行期无消费方）
export { planGroups, cycleRun as scanOnce, install as installForTest };

/** 单测专用：复位在飞态（等价 run() 的复位段，不 kick 循环） */
export function resetForTest() {
  clearPushTimer();
  ctxRef = null;
  stuck.clear();
  lastAll = null;
}
