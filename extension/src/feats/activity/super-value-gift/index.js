/**
 * 超值活动一键领取（默认关闭，活动设置 → 基础设置）。
 *
 * 源码实证（公开 H5 客户端 subpack.2b335.js / subpack2.5c3c4.js；未做账号登录抓包）：
 *   842 GET_ACTIVITY_REWARD，V1 send，{aid,tid}；ActivityController.getActivityReward 的通用任务领取。
 *     覆盖超值活动各分支 task[]/atarget[].state=1 的已完成任务；保留快照原始 ID 类型，联盟 BP 走 3140。
 *   3119 HALLOWEEN_DAY_TASK_DOUBLE_RECEIVE，V1 send，{aId,tId}；日任务双倍权益，只领取玩家
 *     付费后已到账的复付费权益（buyTimes>0 且 tIdRewardTimes.rewardTimes=1），永不发起购买/兑换。
 *   1777 ACTIVITY_GET_ALL_SCORE_REWARD，V1 send，{id}；截图“异能兽征程”和“蛋糕等级奖励”
 *     的绿色一键领取都走该协议。请求体没有 adv，故只在本模块确认可领档后发包。
 *   3140 ACTIVITY_GET_ALL_TASK_REWARD，V1 send，{activityId,targetIds}；仅联盟 BP 任务页使用。
 *   3135 MAKESHIFTBAG_RECEIVE，V1 send，{rewardCenterAid,rewardAid:-1}；应急背包全部待领奖励。
 *   4790 PIN_BALL_ACTIVITY_GET_SCORE_REWARD，V1 PB，嵌套 activityId/index:-1；弹珠循环奖励。
 *   8768/8795/8833，V2 PB，{activityId,index:-1}；大富翁/联盟远征/舞狮循环奖励。
 *   8768 额外要求在盟且未达 bullet_boss_reward_limit[2] 的领取上限。
 *
 * 安全边界：只领 task[]/atarget[].state=1 的已完成任务、普通积分档、已解锁高级免费档，
 * 以及活动快照自带状态可证明的专用免费奖励；联盟 BP 与大富翁在明确退盟时跳过；
 * 未知联盟态沿用 ACL 三态放行惯例。
 * 不调用 1674 解锁高级奖励，不翻牌、不开箱、不兑换、不购买、不消耗道具。需要独立状态查询、
 * 本地配置表或账号道具余额的专用按钮未接入，不能仅凭按钮文案猜测可领状态。
 *
 * 感知：全部走 core/activity-hub（841 快照 + 10904/10912 合并 + 3103 重查）；本文件不再订阅推送、
 * 不再发 841/3103。attach 声明 30s 周期档，连续 IDLE_ROUNDS 轮无待领后把档位放宽到 IDLE_SCAN_MS
 * （3min）并在出现可领项时立即恢复；watch 命中任意活动变化即 cycle.kick（推送唤醒不受睡眠影响，
 * 可领判据本身就按 showUiType/分支白名单收敛在 model.js，订阅侧不做二次过滤）。
 * 领取：全部走 core/claim-runner（在途闸门/业务拒绝 15 分钟/无进展 20s–5min 指数退避）；
 * 本文件只提供可领判据（model.js）、协议载荷与阶段顺序。
 * 联盟 BP（3140）额外纪律：发写请求前用 3103 单活动复核最新任务态（841 周期快照可能滞后，
 * 终态活动的 task.state 可能长期停在 1）；被拒文案键命中 ALLIANCE_BP_TERMINAL_REASONS
 * （activity_30003_37「本联盟活动已完成」，dashcam-rec-20261203T204803 实证）时按活动级
 * 终态抑制到活动结束，不再走 15 分钟业务退避反复重试。抑制表落盘在 UID 隔离的数据 blob，
 * 每次登录回读（跨日实证 12-03 首拒后 12-04 全天仍拒，按日解禁只会每天再弹一次服务器提示）。
 * 回读后的清表只认「hub 已完成至少一次全量 841」：首扫未回时快照为空，若把「快照里没有」
 * 当成「活动已结束」就会把刚恢复的表清掉并写盘，紧随 841 到达立刻重发必败的 3140
 * （dashcam 12-04 04:39 实证：restored count=1 后 195ms 又发，两会话每次刷新都弹）。
 *
 * 闭环与防重：hub 快照 → 按 model.js 判据领取 → hub.refresh(aid, {force:true}) 权威确认。
 * 通用任务批量前一次 3103、842 回执 state=2 直接确认单任务，回执缺失才退回 3103；
 * 受理但未推进先 3s/6s 短重查，未确认只退避该任务、继续同活动其它任务。
 * 日任务双倍（3119）在普通任务之后处理：快照有到账候选才 force 3103 复核并发送，
 * 发后 3103 确认 rewardTimes=2；聚合/专用奖励每类每轮最多尝试一次，
 * 重查仍有可领项则下轮再试，不把 ok 回执当成“已全部领完”。
 * CODE_NOT_SENT 短重试且停止本轮后续写请求；业务拒绝按任务/活动退避后继续其它可领项。
 * 所有 await 后校验本轮 signal，pause/resume 或跨活动结束后的旧回执不会继续发包。
 */
import { createLog } from '../../../core/log.js';
import { gameData } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { activityHub } from '../../../core/activity-hub.js';
import { createClaimRunner } from '../../../core/claim-runner.js';
import { bus, EVT } from '../../../core/bus.js';
import { storage } from '../../../core/storage.js';
import { sleep } from '../../../core/util.js';
import {
  ALLIANCE_BP_TERMINAL_REASONS,
  CMD_DAY_TASK_DOUBLE_RECEIVE,
  CMD_GET_ACTIVITY_REWARD,
  CMD_GET_ALL_SCORE_REWARD,
  CMD_GET_ALL_TASK_REWARD,
  CMD_LION_FIGHT_GET_ALL_LOOP_REWARD,
  CMD_MAKESHIFTBAG_RECEIVE_ALL,
  CMD_PIN_BALL_GET_ALL_LOOP_REWARD,
  CMD_RICH_MAN_GET_ALL_LOOP_REWARD,
  CMD_TEAM_EXPEDITION_GET_ALL_LOOP_REWARD,
} from './constants.js';
import {
  claimableAllianceTaskIds,
  claimableAllianceTaskTargets,
  claimableDoubleTaskTargets,
  claimableGenericTaskIds,
  claimableGenericTaskTargets,
  claimableLoopBoxCount,
  claimableScoreTiers,
  claimableSpecialRewards,
  isActivityOpen,
  isDoubleTaskClaimed,
  isTaskClaimedAck,
} from './model.js';

/** @type {ReturnType<createLog>} 模块日志器 */
const log = createLog('SUPER-VALUE-GIFT');
/** @type {string} hub 订阅标识（attach/watch/tune 共用的引用标签） */
const TAG = 'super-value-gift';
/** @type {number} 活跃态的周期 841 档位与休息拍（毫秒） */
const SCAN_TICK_MS = 1000 * 30;
/** @type {number} 连续无待领达到该轮次后放宽周期 841 档位（空闲退避） */
const IDLE_ROUNDS = 3;
/** @type {number} 空闲期周期 841 档位（毫秒）；推送唤醒不受影响 */
const IDLE_SCAN_MS = 1000 * 60 * 3;
/** @type {number} 未发出、拒绝或重查无进展后的短重试（毫秒） */
const RETRY_TICK_MS = 1000 * 20;
/** @type {number} 服务器时钟不可用时的巡检间隔（毫秒） */
const IDLE_TICK_MS = 1000 * 60 * 15;
/** @type {number} 确认领取后的快速复扫间隔（毫秒） */
const RESCAN_MS = 1000;
/** @type {number} 两次领取的最小间隔；runner 统一节奏，防服务端写频控 */
const CLAIM_GAP_MS = 1500;
/** @type {number} 确定性业务拒绝的会话退避（毫秒），与 runner 默认值显式对齐 */
const BUSINESS_RETRY_MS = 1000 * 60 * 15;
/** @type {number} 成功回执但权威重查无进展的基础退避（毫秒） */
const NO_PROGRESS_BASE_MS = 1000 * 20;
/** @type {number} 重查无进展退避上限（毫秒），避免活动结束前永久不再尝试 */
const NO_PROGRESS_MAX_MS = 1000 * 60 * 5;
/** @type {number} 842/3119 已受理但权威状态未推进时的短重查档位（毫秒），失败后才进入 20s 指数退避 */
const TASK_RECHECK_DELAYS_MS = [1000 * 3, 1000 * 6];
/** @type {number[]} 运行期短重查档位；单测注入零等待，生产用 TASK_RECHECK_DELAYS_MS */
var taskRecheckDelaysMs = TASK_RECHECK_DELAYS_MS.slice();
/** @type {string} UID 隔离运行数据中的联盟 BP 终态抑制键（aid → 解禁服务器秒） */
const TERMINAL_KEY = 'superValueGift.terminal';

/** @type {object|null} reactor 上下文 */
var ctxRef = null;
/** @type {function():void|null} hub attach 的 detach */
var detachHub = null;
/** @type {function():void|null} hub watch 的退订 */
var unwatchHub = null;
/** @type {object|null} 领取执行器（install 时创建；测试可注入时钟与节奏） */
var runner = null;
/** @type {number} 本轮已由权威重查确认推进的领取批次数 */
var lastClaimed = 0;
/** @type {boolean} 最近一轮是否存在需要重试的瞬态/拒绝/无进展 */
var lastRetry = false;
/** @type {number} 最近一次扫描发现的待领活动数 */
var pendingCount = 0;
/** @type {number} 连续无待领轮次（达到 IDLE_ROUNDS 后放宽 841 档位） */
var idleStreak = 0;
/** @type {number} 当前向 hub 声明的周期 841 档位（毫秒） */
var scanTierMs = SCAN_TICK_MS;
/** @type {string} 上次 UI_REFRESH 时的面板状态签名（去抖：状态未变不重复通知） */
var lastUiState = '';
/** @type {Map<string,number>} 联盟 BP 终态抑制表：aid → 解禁服务器秒（活动结束） */
var terminalUntil = new Map();
/** @type {Promise<void>|null} 在途的终态抑制表回读（同一时刻只飞一次） */
var terminalLoad = null;
/** @type {boolean} 终态抑制表是否已成功回读（失败留待下一轮重试） */
var terminalLoaded = false;

/**
 * 领取退避键；活动 ID 始终按字符串拼接，避免 Int64 精度碰撞。
 * 与迁移前 `cmd:activityId[:targetId]` 完全一致，prune 解析口径不变。
 * 通用任务 842 使用 targetId 后缀，避免单个任务拒绝冻结同活动其它任务。
 * @param {number} cmd 协议号
 * @param {string|number} aid 活动 ID
 * @param {string|number|null} [targetId] 可选任务 ID
 * @returns {string}
 */
function cooldownKey(cmd, aid, targetId) {
  const base = cmd + ':' + String(aid);
  return targetId == null ? base : base + ':' + String(targetId);
}

/**
 * 创建领取执行器并注册全部协议 handler（每进程一次）。
 * @param {object} [opt] runner 覆盖项（单测注入 actionGapMs=0 与假时钟）
 */
function ensureRunner(opt) {
  if (runner) return;
  runner = createClaimRunner(
    Object.assign(
      {
        log: log,
        actionGapMs: CLAIM_GAP_MS,
        businessBackoffMs: BUSINESS_RETRY_MS,
        noProgressBaseMs: NO_PROGRESS_BASE_MS,
        noProgressMaxMs: NO_PROGRESS_MAX_MS,
      },
      opt || {},
    ),
  );
  if (opt && Array.isArray(opt.taskRecheckDelaysMs)) {
    taskRecheckDelaysMs = opt.taskRecheckDelaysMs
      .map(function (ms) {
        return Number(ms);
      })
      .filter(function (ms) {
        return Number.isFinite(ms) && ms >= 0;
      });
  }
  runner.register(CMD_GET_ALL_SCORE_REWARD, {
    label: 'score-rewards',
    protocol: 'send',
    body: function (item) {
      return { id: item.aid };
    },
    key: function (item) {
      return cooldownKey(CMD_GET_ALL_SCORE_REWARD, item.aid);
    },
  });
  runner.register(CMD_GET_ALL_TASK_REWARD, {
    label: 'alliance-tasks',
    protocol: 'send',
    body: function (item) {
      return { activityId: item.aid, targetIds: item.targetIds };
    },
    key: function (item) {
      return cooldownKey(CMD_GET_ALL_TASK_REWARD, item.aid);
    },
  });
  runner.register(CMD_GET_ACTIVITY_REWARD, {
    label: 'task',
    protocol: 'send',
    body: function (item) {
      return { aid: item.aid, tid: item.tid };
    },
    key: function (item) {
      return cooldownKey(CMD_GET_ACTIVITY_REWARD, item.aid, item.targetId);
    },
  });
  runner.register(CMD_DAY_TASK_DOUBLE_RECEIVE, {
    label: 'double-receive',
    protocol: 'send',
    body: function (item) {
      return { aId: item.aid, tId: item.tid };
    },
    key: function (item) {
      return cooldownKey(CMD_DAY_TASK_DOUBLE_RECEIVE, item.aid, item.targetId);
    },
  });
  const specials = [
    { cmd: CMD_MAKESHIFTBAG_RECEIVE_ALL, label: 'makeshift-bag', protocol: 'send' },
    { cmd: CMD_PIN_BALL_GET_ALL_LOOP_REWARD, label: 'pin-ball', protocol: 'sendPB' },
    { cmd: CMD_RICH_MAN_GET_ALL_LOOP_REWARD, label: 'rich-man', protocol: 'sendPBV2' },
    {
      cmd: CMD_TEAM_EXPEDITION_GET_ALL_LOOP_REWARD,
      label: 'team-expedition',
      protocol: 'sendPBV2',
    },
    { cmd: CMD_LION_FIGHT_GET_ALL_LOOP_REWARD, label: 'lion-fight', protocol: 'sendPBV2' },
  ];
  for (const special of specials) {
    runner.register(special.cmd, {
      label: special.label,
      protocol: special.protocol,
      body: function (item) {
        return item.body || {};
      },
      key: function (item) {
        return cooldownKey(special.cmd, item.aid);
      },
    });
  }
}

/**
 * 每轮全量快照后清理已结束或已无可领项的退避，换活动/换日不残留。
 * @param {object[]} open 当前开放活动
 * @param {boolean|null} inAlliance 当前联盟状态
 */
function pruneClaimCooldowns(open, inAlliance) {
  if (!runner) return;
  // 快照未就绪（首扫 841 在飞/失败）时 open 为空或只有推送合并的零星活动，不能把
  // 「没看到」当成「已结束/无可领」：否则每轮登录首轮就清空退避，快照到达后立刻重发。
  if (!activityHub.stats().lastScanOkAt) return;
  runner.prune(function (key) {
    const parts = key.split(':');
    const cmd = Number(parts[0]);
    const aid = parts[1];
    const targetId = parts.length > 2 ? parts.slice(2).join(':') : null;
    const activity = open.find(function (item) {
      return String(item.id) === aid;
    });
    let pending = 0;
    if (activity) {
      if (cmd === CMD_GET_ALL_SCORE_REWARD) {
        pending = claimableScoreTiers(activity, inAlliance).length;
      } else if (cmd === CMD_GET_ALL_TASK_REWARD) {
        pending = claimableAllianceTaskIds(activity, inAlliance).length;
      } else if (cmd === CMD_GET_ACTIVITY_REWARD) {
        pending = targetId != null && claimableGenericTaskIds(activity).includes(targetId) ? 1 : 0;
      } else if (cmd === CMD_DAY_TASK_DOUBLE_RECEIVE) {
        pending =
          targetId != null &&
          claimableDoubleTaskTargets(activity).some(function (id) {
            return String(id) === targetId;
          })
            ? 1
            : 0;
      } else {
        pending = claimableSpecialRewards(activity, inAlliance).filter(function (plan) {
          return plan.key === cmd;
        }).length;
      }
    }
    return pending > 0;
  });
}

/**
 * 该活动是否处于联盟 BP「本联盟活动已完成」终态抑制中；结束后自动解禁。
 * @param {string|number} aid 活动 ID
 * @param {number} nowSec 当前服务器秒
 * @returns {boolean}
 */
function isTerminalBlocked(aid, nowSec) {
  const key = String(aid);
  const until = terminalUntil.get(key);
  if (until == null) return false;
  if (nowSec < until) return true;
  terminalUntil.delete(key);
  persistTerminal();
  return false;
}

/**
 * 终态解禁时刻：命中 activity_30003_37 时联盟 BP 积分已封顶，任务奖励领取在整个剩余活动期
 * 都不会恢复（dashcam 实证 12-03 首拒后 12-04 全天每个会话仍拒），故抑制到活动结束 + 1s；
 * 结束时间不可得时退回旧口径（下一个游戏日），最少抑制到次日。
 * @param {object} activity 活动快照
 * @param {number} nowSec 当前服务器秒
 * @returns {number}
 */
function terminalResumeTs(activity, nowSec) {
  const end = Number(activity && activity.endtime);
  if (Number.isFinite(end) && end > nowSec) return end + 1;
  return gameData.nextDailyResetTs(nowSec) || nowSec + 86400;
}

/**
 * 把终态抑制表整体落盘（已过期条目丢弃，空表即删键）；跨登录/跨会话保留。
 */
function persistTerminal() {
  const now = gameData.serverTime();
  const out = {};
  for (const [aid, until] of terminalUntil) {
    if (now && until <= now) continue;
    out[aid] = until;
  }
  const op = Object.keys(out).length
    ? storage.data.set(TERMINAL_KEY, out)
    : storage.data.remove(TERMINAL_KEY);
  op.catch(function (err) {
    log.warn('terminal table persist failed: %s', err && err.message);
  });
}

/**
 * 确保本会话已回读落盘的终态抑制表；成功一次后不再读，失败（UID/桥未就绪等）留待下一轮重试。
 * 不回读会在每次登录后重发必败的 3140，游戏每会话弹一次「本联盟活动已完成」。
 * @returns {Promise<void>}
 */
function ensureTerminalLoaded() {
  if (terminalLoaded) return Promise.resolve();
  if (terminalLoad) return terminalLoad;
  terminalLoad = storage.data
    .get(TERMINAL_KEY)
    .then(function (v) {
      terminalLoaded = true;
      if (!v || typeof v !== 'object' || Array.isArray(v)) return;
      const now = gameData.serverTime();
      let restored = 0;
      for (const aid of Object.keys(v)) {
        const until = Number(v[aid]) || 0;
        if (!until || (now && until <= now)) continue;
        // 同会话内读失败重试时，内存里的新抑制值优先于盘上旧值。
        if (terminalUntil.has(aid)) continue;
        terminalUntil.set(aid, until);
        restored++;
      }
      if (restored) log.info('restored alliance terminal blocks. count=%d', restored);
    })
    .catch(function (err) {
      terminalLoad = null;
      log.warn('terminal table load failed: %s', err && err.message);
    });
  return terminalLoad;
}

/**
 * 标记联盟 BP 活动为终态：抑制到活动结束（积分封顶后任务奖励不再可领）。
 * @param {object} activity 活动快照（含 endtime）
 * @param {number} nowSec 当前服务器秒
 * @param {string} reason 服务器拒绝文案键
 */
function markTerminal(activity, nowSec, reason) {
  const aid = String(activity.id);
  const until = terminalResumeTs(activity, nowSec);
  terminalUntil.set(aid, until);
  persistTerminal();
  log.info('cmd 3140 terminal. activityId=%s;reason=%s;resumeAt=%d', aid, reason, until);
}

/**
 * 清理终态抑制表：活动已不在开放列表（结束/换活动）即移除。
 * @param {object[]} open 当前开放活动
 */
function pruneTerminal(open) {
  if (!terminalUntil.size) return;
  // 只在全量 841 成功替换过快照后才允许清表：首扫未回时 open 为空，若据此清表会连盘上
  // 记录一起删掉（persistTerminal 空表即 remove），下一个会话回读不到，3140 又发又弹。
  if (!activityHub.stats().lastScanOkAt) return;
  const ids = new Set();
  for (const activity of open) ids.add(String(activity && activity.id));
  let changed = false;
  for (const aid of terminalUntil.keys()) {
    if (!ids.has(aid)) {
      terminalUntil.delete(aid);
      changed = true;
    }
  }
  if (changed) persistTerminal();
}

/** @returns {boolean} 当前 reactor 功能是否存活 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 切换向 hub 声明的周期 841 档位（实际周期仍取全订阅者最小非零值）。
 * 只在档位变化时调 hub.tune：空闲期把全量 841 从 30s 放宽到 3min，减少大包空转。
 * @param {number} ms 目标档位（毫秒）
 */
function applyScanTier(ms) {
  if (scanTierMs === ms) return;
  scanTierMs = ms;
  const hit = activityHub.tune(TAG, ms);
  log.info('periodic scan tier -> %d sec. hubRefs=%d', ms / 1000, hit);
}

/**
 * 面板状态去抖：文案三要素（最近领取/等待重试/待领数）未变时不重复 emit。
 * 空闲期每轮都 emit 会触发面板 refreshTexts / 闸门重算等 DOM 刷新（实测约 180 次/小时）。
 */
function emitUiIfChanged() {
  const state = lastClaimed + '|' + (lastRetry ? 1 : 0) + '|' + pendingCount;
  if (state === lastUiState) return;
  lastUiState = state;
  bus.emit(EVT.UI_REFRESH);
}

/**
 * 本轮是否仍属于当前激活代次；旧 signal 不随 resume 复活。
 * @param {AbortSignal|null} signal 本轮取消信号
 * @returns {boolean}
 */
function roundAlive(signal) {
  return aliveFn() && !(signal && signal.aborted);
}

/**
 * 领取受理后的权威确认：3103 单查走 hub（force 跳过 3s 节流，单飞不动）。
 * fresh=false 表示没拿到可信的权威应答（未发出/被拒/畸形/节流），调用方按验证失败处理：
 * 仅下轮重试，不记无进展退避；fresh=true 才按权威剩余可领项判定「确认领取」或「无进展」。
 * @param {string|number} aid 活动 ID
 * @returns {Promise<{ok:boolean,activity:object|null}>}
 */
async function refreshActivity(aid) {
  const result = await activityHub.refreshEx(aid, { force: true });
  if (!result.fresh) log.warn('cmd 3103 verification unavailable. requestedId=%s', aid);
  return { ok: result.fresh, activity: result.activity };
}

/**
 * 842 无回执确认时的短重查：立即 3103 一次，仍未推进再按 taskRecheckDelaysMs（生产 3s/6s）。
 * 命中「目标任务已不在可领列表」即视为确认。ok=false 表示任一环节拿不到权威应答，
 * 调用方按验证失败处理并升级退避；aborted=true 表示本轮已被取消。
 * @param {string|number} aid 活动 ID
 * @param {string} tidKey 目标任务字符串键
 * @param {AbortSignal|null} signal 本轮取消信号
 * @returns {Promise<{ok:boolean,aborted:boolean,confirmed:boolean,activity:object|null}>}
 */
async function recheckGenericClaim(aid, tidKey, signal) {
  const delays = [0].concat(taskRecheckDelaysMs);
  let last = null;
  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) {
      await sleep(delays[i], signal || null);
      if (signal && signal.aborted)
        return { ok: false, aborted: true, confirmed: false, activity: null };
    }
    const result = await activityHub.refreshEx(aid, { force: true });
    if (!result.fresh) {
      return { ok: false, aborted: false, confirmed: false, activity: result.activity };
    }
    last = result.activity;
    if (!claimableGenericTaskIds(result.activity).includes(tidKey)) {
      return { ok: true, aborted: false, confirmed: true, activity: result.activity };
    }
  }
  return { ok: true, aborted: false, confirmed: false, activity: last };
}

/**
 * 3119 受理后的短重查：按 taskRecheckDelaysMs（生产 3s/6s）依次 force 3103，
 * 命中 rewardTimes===2 即确认。返回口径同 recheckGenericClaim。
 * @param {string|number} aid 活动 ID
 * @param {string|number} tid 任务 ID
 * @param {AbortSignal|null} signal 本轮取消信号
 * @returns {Promise<{ok:boolean,aborted:boolean,confirmed:boolean,activity:object|null}>}
 */
async function recheckDoubleClaim(aid, tid, signal) {
  let last = null;
  for (let i = 0; i < taskRecheckDelaysMs.length; i++) {
    const delay = taskRecheckDelaysMs[i];
    if (delay > 0) {
      await sleep(delay, signal || null);
      if (signal && signal.aborted)
        return { ok: false, aborted: true, confirmed: false, activity: null };
    }
    const result = await activityHub.refreshEx(aid, { force: true });
    if (!result.fresh) {
      return { ok: false, aborted: false, confirmed: false, activity: result.activity };
    }
    last = result.activity;
    if (isDoubleTaskClaimed(result.activity, tid)) {
      return { ok: true, aborted: false, confirmed: true, activity: result.activity };
    }
  }
  return { ok: true, aborted: false, confirmed: false, activity: last };
}

/**
 * 已购日任务双倍权益（3119）：只领取玩家付费后已到账的权益，绝不发起购买/兑换。
 * 快照无到账证据时直接跳过，不白查 3103；有候选时先 force 3103 复核再逐任务发送，
 * 发后立即 3103 确认，未推进则走 3s/6s 短重查，仍失败才交给 runner 指数退避。
 * 单个任务确认失败不中断同活动其它任务（3119 按任务键退避）。
 * @param {object} current 最新活动快照
 * @param {AbortSignal|null} signal 本轮取消信号
 * @param {object} result processActivity 结果累加器
 * @returns {Promise<object>} 最新活动快照（可能被 3103 更新）
 */
async function processDoubleClaims(current, signal, result) {
  const aid = current.id;
  const candidates = claimableDoubleTaskTargets(current);
  if (!candidates.length) return current;
  // 候选全在退避中时不必白查 3103；仍有可发任务时才做领前复核。
  const pending = candidates.filter(function (tid) {
    return !runner.isSuppressed({
      cmd: CMD_DAY_TASK_DOUBLE_RECEIVE,
      aid: aid,
      targetId: String(tid),
      tid: tid,
    });
  });
  if (!pending.length) {
    result.retry = true;
    return current;
  }
  const pre = await refreshActivity(aid);
  if (!roundAlive(signal)) {
    result.stop = true;
    return current;
  }
  if (!pre.ok) {
    log.debug('cmd 3119 skipped: pre-claim 3103 unavailable. activityId=%s', aid);
    result.retry = true;
    return current;
  }
  current = pre.activity;
  let actionNow = gameData.serverTime();
  if (!actionNow) {
    result.stop = true;
    return current;
  }
  if (!isActivityOpen(current, actionNow)) {
    log.debug('cmd 3119 skipped: activity closed after pre-claim refresh. activityId=%s', aid);
    return current;
  }
  const targets = claimableDoubleTaskTargets(current);
  for (const tid of targets) {
    const tidKey = String(tid);
    actionNow = gameData.serverTime();
    if (!roundAlive(signal)) {
      result.stop = true;
      return current;
    }
    if (!actionNow) {
      result.stop = true;
      return current;
    }
    // 多枚双倍任务逐项发送，间隔中可能到点关活动；关闭后必被拒且会弹服务器提示。
    if (!isActivityOpen(current, actionNow)) {
      log.debug('cmd 3119 skipped: activity closed. activityId=%s', aid);
      return current;
    }
    // 一次 3119 可能同时确认多个任务的 rewardTimes；每项发送前按最新快照重新过滤。
    const stillPending = claimableDoubleTaskTargets(current).some(function (id) {
      return String(id) === tidKey;
    });
    if (!stillPending) continue;
    const item = { cmd: CMD_DAY_TASK_DOUBLE_RECEIVE, aid: aid, targetId: tidKey, tid: tid };
    log.debug('cmd 3119 double receive claimable. activityId=%s;targetId=%s', aid, tidKey);
    const ret = await runner.claim(Object.assign({}, item, { signal: signal }));
    if (!roundAlive(signal)) {
      result.stop = true;
      return current;
    }
    if (ret.status === 'suppressed') {
      result.retry = true;
      continue;
    }
    if (ret.status === 'rejected') {
      result.retry = true;
      runner.suppress(item);
      continue;
    }
    if (ret.status !== 'ok') {
      result.retry = true;
      result.stop = true;
      return current;
    }
    const after = await refreshActivity(aid);
    if (!roundAlive(signal)) {
      result.stop = true;
      return current;
    }
    if (after.ok) current = after.activity;
    if (after.ok && isDoubleTaskClaimed(current, tid)) {
      result.claimed++;
      runner.confirm(item);
      log.info('cmd 3119 double receive confirmed. activityId=%s;targetId=%s', aid, tidKey);
      continue;
    }
    const recheck = await recheckDoubleClaim(aid, tid, signal);
    if (!roundAlive(signal) || recheck.aborted) {
      result.stop = true;
      return current;
    }
    if (recheck.ok && recheck.confirmed) {
      current = recheck.activity;
      result.claimed++;
      runner.confirm(item);
      log.info(
        'cmd 3119 double receive confirmed on recheck. activityId=%s;targetId=%s',
        aid,
        tidKey,
      );
      continue;
    }
    runner.noProgress(item);
    if (recheck.ok) {
      if (recheck.activity) current = recheck.activity;
      log.debug(
        'cmd 3119 accepted but double claim not confirmed. activityId=%s;targetId=%s',
        aid,
        tidKey,
      );
      result.retry = true;
      continue;
    }
    log.warn('cmd 3103 post-3119 verification unavailable. activityId=%s;targetId=%s', aid, tidKey);
    result.retry = true;
    return current;
  }
  return current;
}

/**
 * 处理一个活动：积分档 1777、联盟 BP 3140、通用任务 842、专用全部/循环全部领取逐项执行。
 * 每个写请求前重读服务器时间与联盟态；每次成功后用 hub.refresh 权威重查，不以回执认定全部领完。
 * 通用任务按权威剩余列表逐个领取；聚合奖励同一活动同一轮不重复，重查仍有待领项时下轮再试。
 * @param {object} activity hub 快照中的活动
 * @param {AbortSignal|null} signal 本轮取消信号
 * @returns {Promise<{claimed:number,retry:boolean,stop:boolean}>}
 */
async function processActivity(activity, signal) {
  const aid = activity.id;
  const result = { claimed: 0, retry: false, stop: false };
  if (!roundAlive(signal)) {
    result.stop = true;
    return result;
  }
  let current = activity;
  let actionNow = gameData.serverTime();
  if (!actionNow) {
    log.debug('activity claim idle: server time unavailable. activityId=%s', aid);
    result.stop = true;
    return result;
  }
  if (!isActivityOpen(current, actionNow)) {
    log.debug('activity claim skipped: closed before send. activityId=%s', aid);
    return result;
  }

  const scores = claimableScoreTiers(current, gameData.inAlliance());
  const loopBox = claimableLoopBoxCount(current);
  if (scores.length || loopBox > 0) {
    const item = { cmd: CMD_GET_ALL_SCORE_REWARD, aid: aid };
    log.debug(
      'cmd 1777 claimable score tiers. activityId=%s;tiers=%s;loopBox=%d',
      aid,
      scores.join(','),
      loopBox,
    );
    const ret = await runner.claim(Object.assign({}, item, { signal: signal }));
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (ret.status === 'suppressed') {
      result.retry = true;
    } else if (ret.status !== 'ok') {
      result.retry = true;
      if (ret.status === 'rejected') {
        runner.suppress(item);
      } else {
        result.stop = true;
      }
      return result;
    } else {
      const after = await refreshActivity(aid);
      if (!roundAlive(signal)) {
        result.stop = true;
        return result;
      }
      if (!after.ok) {
        result.retry = true;
        return result;
      }
      current = after.activity;
      actionNow = gameData.serverTime();
      if (!actionNow) {
        result.stop = true;
        return result;
      }
      if (!isActivityOpen(current, actionNow)) {
        log.debug('cmd 1777 accepted; activity closed before verification. activityId=%s', aid);
        return result;
      }
      const remaining = claimableScoreTiers(current, gameData.inAlliance()).length;
      const boxRemaining = claimableLoopBoxCount(current);
      if (remaining === 0 && boxRemaining === 0) {
        result.claimed++;
        runner.confirm(item);
        log.info('cmd 1777 score rewards confirmed. activityId=%s', aid);
      } else {
        runner.noProgress(item);
        log.debug(
          'cmd 1777 accepted but score tiers remain=%d; loopBox=%d; re-scan before retry. activityId=%s',
          remaining,
          boxRemaining,
          aid,
        );
        result.retry = true;
      }
    }
  }

  actionNow = gameData.serverTime();
  if (!actionNow || !isActivityOpen(current, actionNow)) {
    if (!actionNow) result.stop = true;
    else log.debug('activity claim skipped: closed before next request. activityId=%s', aid);
    return result;
  }
  let taskTargets = claimableAllianceTaskTargets(current, gameData.inAlliance());
  if (taskTargets.length) {
    if (isTerminalBlocked(aid, actionNow)) {
      log.debug('cmd 3140 skipped: alliance activity terminal. activityId=%s', aid);
      return result;
    }
    const item = { cmd: CMD_GET_ALL_TASK_REWARD, aid: aid, targetIds: taskTargets };
    // 退避中的轮次先挡掉领前复核，避免白查一次 3103（runner.claim 内部同样会挡）。
    if (runner.isSuppressed(item)) {
      result.retry = true;
      return result;
    }
    // 领前权威复核：841 周期快照可能滞后（空闲档 3min），且终态活动的 task.state 可能长期
    // 停在 1；发写请求前用 3103 单活动刷新，按最新快照重新判定，避免对已领/已结束活动发 3140。
    const pre = await activityHub.refreshEx(aid, { force: true });
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (!pre.fresh) {
      log.debug('cmd 3140 skipped: pre-claim 3103 unavailable. activityId=%s', aid);
      result.retry = true;
      return result;
    }
    current = pre.activity;
    actionNow = gameData.serverTime();
    if (!actionNow) {
      result.stop = true;
      return result;
    }
    if (!isActivityOpen(current, actionNow)) {
      log.debug('cmd 3140 skipped: activity closed after pre-claim refresh. activityId=%s', aid);
      return result;
    }
    taskTargets = claimableAllianceTaskTargets(current, gameData.inAlliance());
    if (!taskTargets.length) {
      log.debug('cmd 3140 skipped: no claimable tasks after pre-claim refresh. activityId=%s', aid);
      return result;
    }
    item.targetIds = taskTargets;
    log.debug('cmd 3140 claimable tasks. activityId=%s;count=%d', aid, taskTargets.length);
    const ret = await runner.claim(Object.assign({}, item, { signal: signal }));
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (ret.status === 'suppressed') {
      result.retry = true;
    } else if (ret.status === 'rejected') {
      const reason = ret.ret && ret.ret.reason ? String(ret.ret.reason) : '';
      if (ALLIANCE_BP_TERMINAL_REASONS.has(reason)) {
        markTerminal(current, gameData.serverTime() || actionNow, reason);
      } else {
        runner.suppress(item);
        result.retry = true;
      }
      return result;
    } else if (ret.status !== 'ok') {
      result.retry = true;
      result.stop = true;
      return result;
    } else {
      const after = await refreshActivity(aid);
      if (!roundAlive(signal)) {
        result.stop = true;
        return result;
      }
      if (!after.ok) {
        result.retry = true;
        return result;
      }
      current = after.activity;
      actionNow = gameData.serverTime();
      if (!actionNow) {
        result.stop = true;
        return result;
      }
      if (!isActivityOpen(current, actionNow)) {
        log.debug('cmd 3140 accepted; activity closed before verification. activityId=%s', aid);
        return result;
      }
      const remaining = claimableAllianceTaskIds(current, gameData.inAlliance()).length;
      if (remaining === 0) {
        result.claimed++;
        runner.confirm(item);
        log.info(
          'cmd 3140 alliance BP tasks confirmed. activityId=%s;tasks=%d',
          aid,
          taskTargets.length,
        );
      } else {
        runner.noProgress(item);
        log.debug(
          'cmd 3140 accepted but tasks remain=%d; re-scan before retry. activityId=%s',
          remaining,
          aid,
        );
        result.retry = true;
      }
    }
  }

  const skippedTaskKeys = new Set();
  const genericCandidates = claimableGenericTaskTargets(current);
  // 全部候选都在退避中时不必白查 3103；仍有可发任务时才做领前复核。
  let genericTaskTargets = genericCandidates.filter(function (id) {
    return !runner.isSuppressed({
      cmd: CMD_GET_ACTIVITY_REWARD,
      aid: aid,
      targetId: String(id),
      tid: id,
    });
  });
  if (genericCandidates.length && !genericTaskTargets.length) result.retry = true;
  if (genericTaskTargets.length) {
    // 领前一次 3103：841 周期快照可能滞后，批量发包前用权威单查重新筛任务；
    // 拿不到可信应答就整批跳过，绝不按旧快照盲发。
    const pre = await refreshActivity(aid);
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (!pre.ok) {
      log.debug('cmd 842 skipped: pre-claim 3103 unavailable. activityId=%s', aid);
      result.retry = true;
      return result;
    }
    current = pre.activity;
    actionNow = gameData.serverTime();
    if (!actionNow) {
      result.stop = true;
      return result;
    }
    if (!isActivityOpen(current, actionNow)) {
      log.debug('cmd 842 skipped: activity closed after pre-claim refresh. activityId=%s', aid);
      return result;
    }
    genericTaskTargets = claimableGenericTaskTargets(current);
  }
  let claimedInBatch = false;
  // 仅回执确认会让 current 过期（任务态未写回快照）；3103 复核成功时 current 已是权威值。
  let batchSyncNeeded = false;
  while (genericTaskTargets.length) {
    actionNow = gameData.serverTime();
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (!actionNow || !isActivityOpen(current, actionNow)) {
      if (!actionNow) result.stop = true;
      else log.debug('cmd 842 skipped: activity closed. activityId=%s', aid);
      return result;
    }
    const tid = genericTaskTargets[0];
    const tidKey = String(tid);
    if (skippedTaskKeys.has(tidKey)) {
      genericTaskTargets = genericTaskTargets.filter((id) => String(id) !== tidKey);
      continue;
    }
    const item = { cmd: CMD_GET_ACTIVITY_REWARD, aid: aid, targetId: tidKey, tid: tid };
    log.debug('cmd 842 claimable generic task. activityId=%s;targetId=%s', aid, tid);
    const ret = await runner.claim(Object.assign({}, item, { signal: signal }));
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (ret.status === 'suppressed') {
      skippedTaskKeys.add(tidKey);
      genericTaskTargets = genericTaskTargets.filter((id) => String(id) !== tidKey);
      result.retry = true;
      continue;
    }
    if (ret.status === 'rejected') {
      result.retry = true;
      runner.suppress(item);
      skippedTaskKeys.add(tidKey);
      genericTaskTargets = genericTaskTargets.filter((id) => String(id) !== tidKey);
      continue;
    }
    if (ret.status !== 'ok') {
      result.retry = true;
      result.stop = true;
      return result;
    }
    // 842 回执自带 {aid,tid,state:2}：命中即单任务权威确认，省掉逐任务 3103。
    if (isTaskClaimedAck(ret.ret && ret.ret.data, aid, tid)) {
      result.claimed++;
      claimedInBatch = true;
      batchSyncNeeded = true;
      runner.confirm(item);
      skippedTaskKeys.add(tidKey);
      genericTaskTargets = genericTaskTargets.filter((id) => String(id) !== tidKey);
      log.debug('cmd 842 task claim acked. activityId=%s;targetId=%s', aid, tid);
      continue;
    }
    // 回执缺失/畸形时退回 3103；前两次短重查（3s/6s）避免过早进入 20s 指数退避。
    const recheck = await recheckGenericClaim(aid, tidKey, signal);
    if (!roundAlive(signal) || recheck.aborted) {
      result.stop = true;
      return result;
    }
    if (!recheck.ok) {
      // 842 是逐个任务领取：确认失败时只退避该任务，避免下轮对同一任务连发。
      runner.noProgress(item);
      log.warn('cmd 3103 post-842 verification unavailable. activityId=%s;targetId=%s', aid, tid);
      result.retry = true;
      return result;
    }
    current = recheck.activity;
    actionNow = gameData.serverTime();
    if (!actionNow) {
      result.stop = true;
      return result;
    }
    if (!isActivityOpen(current, actionNow)) {
      log.debug('cmd 842 accepted; activity closed before verification. activityId=%s', aid);
      return result;
    }
    const remainingTaskIds = claimableGenericTaskIds(current);
    if (recheck.confirmed) {
      result.claimed++;
      claimedInBatch = true;
      batchSyncNeeded = false;
      runner.confirm(item);
      skippedTaskKeys.add(tidKey);
      genericTaskTargets = claimableGenericTaskTargets(current).filter(function (id) {
        return !skippedTaskKeys.has(String(id));
      });
      if (!remainingTaskIds.length) {
        log.info('cmd 842 activity tasks confirmed. activityId=%s;targetId=%s', aid, tid);
      } else {
        log.debug(
          'cmd 842 task claim confirmed; remaining=%d. activityId=%s;targetId=%s',
          remainingTaskIds.length,
          aid,
          tid,
        );
      }
      continue;
    }
    // 未确认只退避该任务并继续同活动其它任务，不再 break 掉整批；
    // 同时按刚拿到的权威快照重建列表，避免对已在服务端消失的任务继续发包。
    runner.noProgress(item);
    skippedTaskKeys.add(tidKey);
    genericTaskTargets = claimableGenericTaskTargets(current).filter(function (id) {
      return !skippedTaskKeys.has(String(id));
    });
    log.debug(
      'cmd 842 accepted but requested task claim not confirmed. activityId=%s;targetId=%s;remaining=%d',
      aid,
      tid,
      remainingTaskIds.length,
    );
    result.retry = true;
  }
  if (claimedInBatch && batchSyncNeeded) {
    // 回执确认后快照仍是旧任务态；3103 一次同步整活动，供后续专用/双倍阶段使用。
    const sync = await refreshActivity(aid);
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (sync.ok) current = sync.activity;
  }

  const specialPlans = claimableSpecialRewards(current, gameData.inAlliance());
  for (const plan of specialPlans) {
    actionNow = gameData.serverTime();
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (!actionNow || !isActivityOpen(current, actionNow)) {
      if (!actionNow) result.stop = true;
      else log.debug('cmd %d skipped: activity closed. activityId=%s', plan.cmd, aid);
      return result;
    }
    const item = { cmd: plan.cmd, aid: aid, body: plan.body };
    log.debug('cmd %d special rewards claimable. activityId=%s', plan.cmd, aid);
    const ret = await runner.claim(Object.assign({}, item, { signal: signal }));
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (ret.status === 'suppressed') {
      result.retry = true;
      continue;
    }
    if (ret.status !== 'ok') {
      result.retry = true;
      if (ret.status === 'rejected') {
        runner.suppress(item);
      } else {
        result.stop = true;
      }
      return result;
    }
    const afterSpecial = await refreshActivity(aid);
    if (!roundAlive(signal)) {
      result.stop = true;
      return result;
    }
    if (!afterSpecial.ok) {
      log.warn('cmd 3103 post-%d verification unavailable. activityId=%s', plan.cmd, aid);
      result.retry = true;
      return result;
    }
    current = afterSpecial.activity;
    actionNow = gameData.serverTime();
    if (!actionNow) {
      result.stop = true;
      return result;
    }
    if (!isActivityOpen(current, actionNow)) {
      log.debug(
        'cmd %d accepted; activity closed before verification. activityId=%s',
        plan.cmd,
        aid,
      );
      return result;
    }
    const remaining = claimableSpecialRewards(current, gameData.inAlliance()).some(
      function (entry) {
        return entry.key === plan.key;
      },
    );
    if (!remaining) {
      result.claimed++;
      runner.confirm(item);
      log.info('cmd %d special rewards confirmed. activityId=%s', plan.cmd, aid);
    } else {
      runner.noProgress(item);
      log.debug(
        'cmd %d accepted but rewards remain; re-scan before retry. activityId=%s',
        plan.cmd,
        aid,
      );
      result.retry = true;
    }
  }
  await processDoubleClaims(current, signal, result);
  return result;
}

/**
 * cycle 单轮：读 hub 快照 → 逐活动领取 → hub.refresh 权威确认 → 动态择时。
 * 全量 841 不再由本文件发出：hub attach(30s) 周期扫描 + 10904/10912 推送合并共同维护快照。
 * @returns {Promise<number>} 下次唤醒毫秒
 */
async function cycleRun() {
  const signal = ctxRef ? ctxRef.signal : null;
  await ensureTerminalLoaded();
  const now = gameData.serverTime();
  if (!now) {
    log.debug('claim idle: server time unavailable.');
    return IDLE_TICK_MS;
  }
  lastClaimed = 0;
  lastRetry = false;
  const snapshotNow = gameData.serverTime();
  if (!snapshotNow) {
    log.debug('claim idle: server time unavailable after snapshot.');
    return IDLE_TICK_MS;
  }
  const allianceState = gameData.inAlliance();
  const open = activityHub.list().filter(function (activity) {
    return isActivityOpen(activity, snapshotNow);
  });
  pruneClaimCooldowns(open, allianceState);
  pruneTerminal(open);
  // 终态活动不进待领统计与处理循环：其 task.state 可能长期停在 1，若不过滤会让 pendingCount
  // 永不为 0、空闲退避永不生效，并每轮空转。
  const claimableOpen = open.filter(function (activity) {
    return !isTerminalBlocked(activity.id, snapshotNow);
  });
  pendingCount = claimableOpen.filter(function (activity) {
    return (
      claimableScoreTiers(activity, allianceState).length ||
      claimableLoopBoxCount(activity) > 0 ||
      claimableAllianceTaskIds(activity, allianceState).length ||
      claimableGenericTaskIds(activity).length ||
      claimableDoubleTaskTargets(activity).length ||
      claimableSpecialRewards(activity, allianceState).length
    );
  }).length;
  if (!pendingCount) {
    idleStreak++;
    if (idleStreak >= IDLE_ROUNDS) applyScanTier(IDLE_SCAN_MS);
    log.debug(
      'claim scan skipped: no claimable reward in open activities. open=%d;idleStreak=%d',
      open.length,
      idleStreak,
    );
    emitUiIfChanged();
    return cycle.pending ? RESCAN_MS : scanTierMs;
  }
  idleStreak = 0;
  applyScanTier(SCAN_TICK_MS);
  let stop = false;
  for (const activity of claimableOpen) {
    if (!roundAlive(signal)) return 0;
    const itemAlliance = gameData.inAlliance();
    if (
      !claimableScoreTiers(activity, itemAlliance).length &&
      claimableLoopBoxCount(activity) <= 0 &&
      !claimableAllianceTaskIds(activity, itemAlliance).length &&
      !claimableGenericTaskIds(activity).length &&
      !claimableDoubleTaskTargets(activity).length &&
      !claimableSpecialRewards(activity, itemAlliance).length
    ) {
      continue;
    }
    const result = await processActivity(activity, signal);
    lastClaimed += result.claimed;
    lastRetry = lastRetry || result.retry;
    if (result.stop) {
      stop = true;
      break;
    }
  }
  if (!roundAlive(signal)) return 0;
  if (stop) return cycle.pending ? RESCAN_MS : RETRY_TICK_MS;
  if (lastClaimed) {
    log.info('super-value rewards confirmed. batches=%d', lastClaimed);
    emitUiIfChanged();
    return RESCAN_MS;
  }
  emitUiIfChanged();
  if (cycle.pending) return RESCAN_MS;
  return lastRetry ? RETRY_TICK_MS : SCAN_TICK_MS;
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: RETRY_TICK_MS });

/**
 * hub 订阅回调：任意活动变化（841 首扫/周期扫描、10904/10912 推送、3103 重查）只负责唤醒；
 * 可领状态仍以 cycleRun 里对 hub 快照的 model 判定为准。
 * @param {object} activity 变化的活动
 * @param {string} reason 变化来源
 */
function onActivityChange(activity, reason) {
  if (!aliveFn()) return;
  // 841 首扫/周期扫描会把快照里每个活动各回调一次（30+ 条/轮），watch 首挂同理：
  // 二者都不逐条打点，只对真正的推送/重查留痕；kick 在飞时只置 pending，本就无需逐活动记录。
  if (reason !== 'scan' && reason !== 'watch') {
    log.debug(
      'activity push woke scan. activityId=%s;reason=%s',
      activity && activity.id != null ? activity.id : '-',
      reason || '-',
    );
  }
  cycle.kick();
}

/**
 * 安装网络底座并创建领取执行器（协议注册只需一次）。
 * @param {object} ctx reactor 上下文
 * @param {object} [opt] runner 覆盖项（单测专用：注入时钟与零节奏）
 * @returns {boolean}
 */
function install(ctx, opt) {
  ctxRef = ctx;
  const net = ctx.net;
  if (!net || !net.install()) {
    log.warn('install failed: pocketcc.net unavailable.');
    return false;
  }
  ensureRunner(opt);
  log.info('installed.');
  return true;
}

/**
 * 每次激活复位展示状态、attach hub（30s 兜底档）+ watch 全活动，立即扫描；
 * pause 后旧轮由 signal 拦截。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  lastClaimed = 0;
  lastRetry = false;
  pendingCount = 0;
  idleStreak = 0;
  scanTierMs = SCAN_TICK_MS;
  lastUiState = '';
  // 每次激活清空会话退避与节奏时间戳（重新开启不应被旧拉黑压制）；
  // 终态抑制表跨会话保留，首次 cycleRun 从 UID 隔离的数据 blob 回读。
  if (runner) runner.reset();
  if (detachHub) detachHub();
  if (unwatchHub) unwatchHub();
  detachHub = activityHub.attach({ label: TAG, scanIntervalMs: SCAN_TICK_MS });
  unwatchHub = activityHub.watch(
    function () {
      return true; // 分支白名单在 model.js，订阅侧不做二次过滤
    },
    onActivityChange,
    { label: TAG },
  );
  log.info('started; scan all open activities every %d sec.', SCAN_TICK_MS / 1000);
  cycle.kick();
}

/**
 * 暂停：释放 hub 引用与订阅；cycle 在 alive 检查处自然停摆。
 */
function pause() {
  if (unwatchHub) {
    unwatchHub();
    unwatchHub = null;
  }
  if (detachHub) {
    detachHub();
    detachHub = null;
  }
  log.info('paused.');
}

reactor.register({
  id: 'superValueGift',
  label: '超值活动领取',
  storageKey: 'pocketcc.feat.superValueGift',
  symbols: ['dataCenter'],
  offInCombat: false,
  defaults: { enabled: false },
  fields: [
    {
      key: '_superValueGiftInfo',
      type: 'text',
      label: '状态',
      get: function () {
        if (lastClaimed > 0) return '最近领取 ' + lastClaimed + ' 组奖励';
        if (lastRetry) return '等待重试';
        if (pendingCount > 0) return '待领 ' + pendingCount + ' 个活动';
        return '暂无待领';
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

export { cycleRun, install as installForTest };
/** 单测专用：复位展示状态并清空会话退避，不启动 cycle。 */
export function resetForTest() {
  lastClaimed = 0;
  lastRetry = false;
  pendingCount = 0;
  idleStreak = 0;
  scanTierMs = SCAN_TICK_MS;
  lastUiState = '';
  terminalUntil.clear();
  terminalLoaded = false;
  terminalLoad = null;
  if (runner) runner.reset();
}
