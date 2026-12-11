/**
 * 超值活动快照的纯状态投影；不访问游戏符号、不发包、不持久化。
 *
 * 积分档判据逐项对齐公开客户端 DoubleBpModel.getBpRewardRedNum：
 *   type 0：普通积分 extra.sc 达到 pt，且 pt 不在 extra.rp；
 *   type 1：adv>0（仅领取已解锁档），且 pt 不在 extra.rap；
 *   type 2/6：super_adv>0（仅领取已解锁档），且 pt 不在 extra.receive_super_adv_point。
 * 客户端把 type 6 归一为 type 2；其余类型不是 1777 的通用积分档，保守跳过。
 * 1777 请求体没有 adv 参数，高级档筛选只能由发包方完成，绝不能为了领免费档发送解锁请求。
 * ActivityAllianceBP 的积分/任务入口在明确退盟时跳过；未知联盟态沿用 ACL 三态放行惯例。
 * 其他分支活动的 task[]/atarget[].state=1 任务统一走公开客户端 ActivityController.getActivityReward
 * 的 842 {aid,tid}；联盟 BP 仍优先使用其任务页专用的 3140 批量请求。请求中的任务 ID 保留线路
 * 原始类型：公开客户端直接推送快照里的 id，数字 ID 不得先转字符串，否则服务端会按参数错误拒绝。
 *
 * 时间、分数、计数与字符串配置均做严格类型校验；null/布尔/数组/负数计数不按客户端默认值兜底。
 * 8768 的循环项对齐公开客户端 updateMonsterRewardProgeress：需在盟、伤害达标、仍有轮次，
 * 且 a_reward_num < act_paras.bullet_boss_reward_limit[2]；配置缺失时 fail-closed。
 */

import {
  ALLIANCE_BP_UI_TYPE,
  CMD_LION_FIGHT_GET_ALL_LOOP_REWARD,
  CMD_MAKESHIFTBAG_RECEIVE_ALL,
  CMD_PIN_BALL_GET_ALL_LOOP_REWARD,
  CMD_RICH_MAN_GET_ALL_LOOP_REWARD,
  CMD_TEAM_EXPEDITION_GET_ALL_LOOP_REWARD,
  DOUBLE_CLAIM_DAILY_UI_TYPES,
  DOUBLE_REWARD_DONE,
  DOUBLE_REWARD_PENDING,
  LION_FIGHT_UI_TYPE,
  MAKESHIFT_BAG_UI_TYPE,
  PIN_BALL_UI_TYPE,
  RICH_MAN_UI_TYPE,
  TASK_STATE_CLAIMED,
  TASK_STATE_FINISHED,
  TEAM_EXPEDITION_UI_TYPE,
} from './constants.js';

/**
 * 活动/任务 ID 的线路形态；保留原始类型，但拒绝布尔、对象、负数与已溢出 Number。
 * @param {*} value 原始 ID
 * @returns {boolean}
 */
function isValidId(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0;
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * 发往服务端的活动 ID 形态。服务端按 JSON 参数类型校验，不是只比数值相等：
 * 3135 传字符串必被 common_159995（param error）拒——全仓 72 次 3135 中字符串 69 次全拒、
 * 数字 3 次全成；同会话同活动 9 分钟内直接对照（dashcam 12-06T205738，账号 14179309129759）：
 * seq 79277 发 "973000" 得 s=3，seq 88715 发 973000 得 s=0 并领到 gold:10。
 * 841/3103 快照的 id 恒为 number（1590/1590），故安全整数内一律下发 number；
 * 超出 2^53 的 string id 转 Number 会丢精度，保持原值（无实证场景，优先不猜错 ID）。
 * @param {*} value 快照原始 ID
 * @returns {number|string}
 */
function wireActivityId(value) {
  if (typeof value === 'number') return value;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : value;
}

/**
 * 活动是否处于客户端使用的严格开放窗口。
 * @param {object} activity 841/3103 原始活动对象
 * @param {number} now 服务器时间（秒）
 * @returns {boolean}
 */
export function isActivityOpen(activity, now) {
  if (!activity || !isValidId(activity.id)) return false;
  const begin = finiteNumber(activity.begintime);
  const end = finiteNumber(activity.endtime);
  const current = finiteNumber(now);
  return Number.isFinite(begin) && Number.isFinite(end) && current > begin && current < end;
}

/**
 * 列表成员按字符串归一，兼容 Int64 的数值/字符串两种线路形态。
 * 缺失列表按客户端默认空列表处理；已存在但不是合法数组时 fail-closed。
 * @param {*} value 原始列表
 * @returns {Set<string>|null}
 */
function stringSet(value) {
  if (value == null) return new Set();
  if (!Array.isArray(value)) return null;
  const out = new Set();
  for (const item of value) {
    const num = finiteCount(item);
    if (!Number.isFinite(num)) return null;
    out.add(String(num));
  }
  return out;
}

/**
 * 当前可由 1777 安全领取的积分档分数；只返回分数，不在请求体里额外添加客户端没有的字段。
 * @param {object} activity 活动快照
 * @param {boolean|null} [inAlliance] 联盟状态；联盟 BP 在明确退盟时跳过，null 表示 ACL 无从判定
 * @returns {number[]} 已达成且未领取的 pt，按配置顺序
 */
export function claimableScoreTiers(activity, inAlliance = null) {
  if (inAlliance === false && activity && activity.showUiType === ALLIANCE_BP_UI_TYPE) return [];
  if (!activity || !Array.isArray(activity.point)) return [];
  const extra = activity.extra;
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return [];
  const score = finiteNumber(extra.sc);
  if (!Number.isFinite(score) || score < 0) return [];
  const normalReceived = stringSet(extra.rp);
  const advancedReceived = stringSet(extra.rap);
  const superReceived = stringSet(extra.receive_super_adv_point);
  if (!normalReceived || !advancedReceived || !superReceived) return [];
  const advancedUnlocked = finiteCount(activity.adv) > 0;
  const superUnlocked = finiteCount(activity.super_adv) > 0;
  const out = [];
  const seen = new Set();
  for (const tier of activity.point) {
    if (!tier || tier.pt == null || tier.type == null) continue;
    const pt = finiteNumber(tier.pt);
    const type = finiteNumber(tier.type);
    if (!Number.isFinite(pt) || pt < 0 || !Number.isFinite(type)) continue;
    const key = String(pt);
    if (seen.has(key)) continue;
    seen.add(key);
    const claimable =
      score >= pt &&
      ((type === 0 && !normalReceived.has(key)) ||
        (type === 1 && advancedUnlocked && !advancedReceived.has(key)) ||
        ((type === 2 || type === 6) && superUnlocked && !superReceived.has(key)));
    if (claimable) out.push(pt);
  }
  return out;
}

/**
 * 客户端 DoubleBpModel.getLoopBoxRedNum 的循环盒可领数。DoubleBp 系活动（双倍 BP / BP merge）
 * 除积分档外还有一套循环盒红点：box_score 每 baseScore 分可领 1 盒，封顶
 * act_paras.infinite_reward 第三段（实测 500|542949|300 = 500 分/盒、奖励 id、上限 300）。
 * 该红点与积分档红点并列参与 getBPRedNum，UI 的 1777 一键领取会把循环盒一并领掉：
 * 报文实证 dashcam-rec-20261206T141124，38015416 的 rp/rap/rsa 全部领满时，手动 1777
 * 仍把 box_score 800 → 300、revice_box_num 8 → 9 并返回盒内奖励；feat 只看积分档导致漏领。
 * 配置缺失或状态非法时 fail-closed 返回 0，与客户端「无红点」等价。
 * @param {object} activity 活动快照
 * @returns {number} 可领盒数（0 表示无）
 */
export function claimableLoopBoxCount(activity) {
  if (!activity) return 0;
  const paras = activity.act_paras;
  if (!paras || typeof paras !== 'object' || Array.isArray(paras)) return 0;
  const cfg = typeof paras.infinite_reward === 'string' ? paras.infinite_reward.split('|') : [];
  const base = finiteNumber(cfg[0]);
  const max = finiteCount(cfg[2]);
  if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(max) || max < 0) return 0;
  const extra = extraObject(activity);
  const boxScore = finiteCount(extra.box_score);
  const received = finiteCount(extra.revice_box_num);
  if (!Number.isFinite(boxScore) || !Number.isFinite(received)) return 0;
  return Math.max(0, Math.min(Math.floor(boxScore / base), max - received));
}

/**
 * 提取指定任务列表中已完成的原始任务 ID；保留数字/字符串线路类型，不做 Number/String 转换。
 * 公开客户端 842/3140 都直接发送快照中的 id；数字 ID 转字符串会触发服务端参数校验。
 * @param {object} activity 841/3103 活动快照
 * @param {'task'|'atarget'} field 客户端任务列表字段
 * @returns {Array<string|number>} 已完成任务 ID，按配置顺序并以字符串键去重
 */
export function claimableTaskTargets(activity, field) {
  if (!activity || (field !== 'task' && field !== 'atarget')) return [];
  const tasks = activity[field];
  if (!Array.isArray(tasks)) return [];
  const out = [];
  const seen = new Set();
  for (const task of tasks) {
    if (!task || !isValidId(task.id) || finiteCount(task.state) !== TASK_STATE_FINISHED) continue;
    const key = String(task.id);
    if (!key.trim() || seen.has(key)) continue;
    seen.add(key);
    out.push(task.id);
  }
  return out;
}

/**
 * 通用已完成任务的规范化键；退避/去重按字符串比较，发包仍使用 claimableTaskTargets 的原始 ID。
 * @param {object} activity 841/3103 活动快照
 * @returns {string[]} 已完成 task 任务 ID 的字符串键
 */
export function claimableTaskIds(activity) {
  return claimableTaskTargets(activity, 'task').map(String);
}

/**
 * 联盟 BP 任务页“全部领取”对应的原始任务 ID。
 * @param {object} activity 活动快照
 * @param {boolean|null} [inAlliance] 联盟状态；false 明确不在盟时跳过，null 表示 ACL 无从判定
 * @returns {Array<string|number>} 按配置顺序且去重后的 targetIds
 */
export function claimableAllianceTaskTargets(activity, inAlliance = null) {
  if (inAlliance === false || !activity || activity.showUiType !== ALLIANCE_BP_UI_TYPE) {
    return [];
  }
  return claimableTaskTargets(activity, 'task');
}

/**
 * 联盟 BP 任务页“全部领取”对应的规范化任务键。
 * @param {object} activity 活动快照
 * @param {boolean|null} [inAlliance] 联盟状态；false 明确不在盟时跳过，null 表示 ACL 无从判定
 * @returns {string[]} 按配置顺序且去重后的任务键
 */
export function claimableAllianceTaskIds(activity, inAlliance = null) {
  return claimableAllianceTaskTargets(activity, inAlliance).map(String);
}

/**
 * 除联盟 BP 专用批量入口外，所有分支活动的原始通用任务 ID。
 * 旧版分支使用 atarget，新版任务页使用 task；两者都是 842 的真实按钮数据源，合并后按字符串键去重。
 * 联盟 BP 不落入 842，避免与其任务页 3140 的语义和退避键重复。
 * @param {object} activity 活动快照
 * @returns {Array<string|number>} 按 task → atarget 配置顺序且去重后的任务 ID
 */
export function claimableGenericTaskTargets(activity) {
  if (!activity || activity.showUiType === ALLIANCE_BP_UI_TYPE) return [];
  const targets = claimableTaskTargets(activity, 'task');
  const seen = new Set(targets.map(String));
  for (const id of claimableTaskTargets(activity, 'atarget')) {
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(id);
  }
  return targets;
}

/**
 * 所有分支通用已完成任务的规范化键，用于计数、比较和退避。
 * @param {object} activity 活动快照
 * @returns {string[]} 按 task → atarget 配置顺序且去重后的任务键
 */
export function claimableGenericTaskIds(activity) {
  return claimableGenericTaskTargets(activity).map(String);
}

/**
 * 日任务当前可消费的双倍权益任务 ID（3119）。
 * 只认客户端同族展示状态，任一字段缺失/畸形即 fail-closed：
 *   showUiType 命中 DOUBLE_CLAIM_DAILY_UI_TYPES；
 *   type_para1 存在（客户端用它定位付费兑换配置，双倍权益由该付费项解锁）；
 *   buyTimes 为合法非负整数且 >0（已获权益；负数/缺省表示未解锁或待 3103 刷新）；
 *   atarget 中该任务 state=2（普通奖励已领）；
 *   extra.tIdRewardTimes 中同 tId 的 rewardTimes=1（未双倍；2 表示已领）。
 * 这里只消费已到账权益，不生成任何购买/兑换请求。
 * @param {object} activity 841/3103 活动快照
 * @returns {Array<string|number>} 可双倍领取的原始任务 ID，按 atarget 顺序去重
 */
export function claimableDoubleTaskTargets(activity) {
  if (!activity || !DOUBLE_CLAIM_DAILY_UI_TYPES.has(activity.showUiType)) return [];
  if (!isValidId(activity.id)) return [];
  const payCfg = activity.type_para1;
  if (typeof payCfg === 'number') {
    if (!Number.isSafeInteger(payCfg) || payCfg <= 0) return [];
  } else if (typeof payCfg !== 'string' || payCfg.trim() === '') {
    return [];
  }
  const buyTimes = finiteCount(activity.buyTimes);
  if (!Number.isFinite(buyTimes) || buyTimes <= 0) return [];
  const rewardTimes = extraObject(activity).tIdRewardTimes;
  if (!Array.isArray(rewardTimes)) return [];
  const tasks = activity.atarget;
  if (!Array.isArray(tasks)) return [];
  const out = [];
  const seen = new Set();
  for (const task of tasks) {
    if (!task || !isValidId(task.id)) continue;
    const key = String(task.id);
    if (seen.has(key)) continue;
    seen.add(key);
    if (finiteCount(task.state) !== TASK_STATE_CLAIMED) continue;
    const entry = rewardTimes.find(function (item) {
      return item && typeof item === 'object' && !Array.isArray(item) && String(item.tId) === key;
    });
    if (!entry || finiteCount(entry.rewardTimes) !== DOUBLE_REWARD_PENDING) continue;
    out.push(task.id);
  }
  return out;
}

/**
 * 3119 成功后，该任务的双倍状态是否已由权威快照确认。
 * 客户端以 rewardTimes===2 隐藏双倍按钮，这里沿用同一终态。
 * @param {object} activity 841/3103 活动快照
 * @param {string|number} tid 任务 ID
 * @returns {boolean}
 */
export function isDoubleTaskClaimed(activity, tid) {
  const key = String(tid);
  const rewardTimes = extraObject(activity).tIdRewardTimes;
  if (!Array.isArray(rewardTimes)) return false;
  const entry = rewardTimes.find(function (item) {
    return item && typeof item === 'object' && !Array.isArray(item) && String(item.tId) === key;
  });
  return !!entry && finiteCount(entry.rewardTimes) === DOUBLE_REWARD_DONE;
}

/**
 * 842 回执是否已确认目标任务领完。公开客户端回执含 {aid,tid,state}：
 * aid/tid 与请求一致且 state=2 即可作为单任务权威确认，省掉逐任务 3103。
 * 字段类型不符或 id 不匹配时返回 false，调用方退回 3103 复核。
 * @param {*} data 842 回执 data
 * @param {string|number} aid 活动 ID
 * @param {string|number} tid 任务 ID
 * @returns {boolean}
 */
export function isTaskClaimedAck(data, aid, tid) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (!isValidId(data.aid) || !isValidId(data.tid)) return false;
  if (String(data.aid) !== String(aid) || String(data.tid) !== String(tid)) return false;
  return finiteCount(data.state) === TASK_STATE_CLAIMED;
}

/**
 * 读取有限数值；仅接受 JSON 数值或非空数字串，拒绝 null、布尔、数组和对象。
 * @param {*} value 原始字段
 * @returns {number} 有限数值，非法时 NaN
 */
function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string' || value.trim() === '') return NaN;
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
}

/**
 * 读取非负安全整数；计数与轮次不得出现负数、小数或溢出。
 * @param {*} value 原始字段
 * @returns {number} 合法计数，非法时 NaN
 */
function finiteCount(value) {
  const num = finiteNumber(value);
  return Number.isSafeInteger(num) && num >= 0 ? num : NaN;
}

/**
 * 拆分客户端字符串配置；数组、布尔和对象不得通过 String() 伪装成合法配置。
 * @param {*} value 原始配置
 * @param {string} separator 分隔符
 * @returns {string[]}
 */
function configParts(value, separator) {
  return typeof value === 'string' ? value.split(separator) : [];
}

/**
 * 活动 extra 对象；数组和标量不是有效状态投影。
 * @param {object} activity 活动快照
 * @returns {object}
 */
function extraObject(activity) {
  const extra = activity && activity.extra;
  return extra && typeof extra === 'object' && !Array.isArray(extra) ? extra : {};
}

/**
 * 3135 的未领状态必须显式存在；缺失字段不能按 falsy 误判为待领。
 * @param {*} rewarded 原始领取标记
 * @returns {boolean}
 */
function isUnrewarded(rewarded) {
  return rewarded === false || rewarded === 0 || rewarded === '0';
}

/**
 * 专用“全部/循环全部”领取计划；请求形态与协议通道均来自公开 H5 客户端真实按钮。
 * 仅使用 841/3103 自带状态，不读账号道具、不调本地配置表、不发送解锁/消耗请求。
 * 每个 showUiType 至多产生一个计划；配置缺失或状态非法时 fail-closed。
 * @param {object} activity 活动快照
 * @param {boolean|null} [inAlliance] 联盟状态；false 时跳过有联盟入口门控的弹珠活动
 * @returns {Array<{key:number,cmd:number,protocol:string,body:object}>}
 */
export function claimableSpecialRewards(activity, inAlliance = null) {
  if (!activity || !isValidId(activity.id)) return [];
  const aid = wireActivityId(activity.id);
  const extra = extraObject(activity);
  const type = activity.showUiType;

  if (type === MAKESHIFT_BAG_UI_TYPE) {
    let pending = false;
    for (const key of Object.keys(extra)) {
      if (!/^\d+$/.test(key)) continue;
      const entry = extra[key];
      if (
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        isUnrewarded(entry.rewarded)
      ) {
        pending = true;
        break;
      }
    }
    return pending
      ? [
          {
            key: CMD_MAKESHIFTBAG_RECEIVE_ALL,
            cmd: CMD_MAKESHIFTBAG_RECEIVE_ALL,
            protocol: 'send',
            body: { rewardCenterAid: aid, rewardAid: -1 },
          },
        ]
      : [];
  }

  if (type === PIN_BALL_UI_TYPE) {
    if (inAlliance === false) return [];
    const cfg = configParts(activity.type_para9, '|');
    const needScore = finiteNumber(cfg[0]);
    const step = finiteNumber(cfg[1]);
    const max = finiteCount(cfg[3]);
    const tasks = Array.isArray(extra.task_info) ? extra.task_info : [];
    const last = tasks[tasks.length - 1];
    const lastTarget = last ? finiteNumber(last.t_a_score) : NaN;
    const score = finiteNumber(extra.score);
    const allianceScore = finiteNumber(extra.a_score);
    const received = finiteCount(extra.has_receive_loop_num);
    const claimable =
      step > 0 &&
      Number.isFinite(max) &&
      Number.isFinite(needScore) &&
      needScore >= 0 &&
      Number.isFinite(lastTarget) &&
      lastTarget >= 0 &&
      Number.isFinite(score) &&
      score >= 0 &&
      Number.isFinite(allianceScore) &&
      allianceScore >= 0 &&
      Number.isFinite(received) &&
      score >= needScore &&
      allianceScore >= lastTarget &&
      received < max &&
      Math.floor((allianceScore - lastTarget) / step) - received > 0;
    return claimable
      ? [
          {
            key: CMD_PIN_BALL_GET_ALL_LOOP_REWARD,
            cmd: CMD_PIN_BALL_GET_ALL_LOOP_REWARD,
            protocol: 'sendPB',
            body: {
              header: {},
              pinBallActivityGetScoreReward: { activityId: aid, index: -1 },
            },
          },
        ]
      : [];
  }

  if (type === RICH_MAN_UI_TYPE) {
    if (inAlliance === false) return [];
    const needDamage = finiteNumber(activity.type_para9);
    const weakTimes = finiteCount(extra.a_boss_weak_times);
    const received = finiteCount(extra.a_reward_num);
    const damage = finiteNumber(extra.a_boss_damage);
    const actParas = activity.act_paras;
    const limits =
      actParas && typeof actParas === 'object' && !Array.isArray(actParas)
        ? configParts(actParas.bullet_boss_reward_limit, '|')
        : [];
    const max = finiteCount(limits[2]);
    const claimable =
      Number.isFinite(needDamage) &&
      needDamage >= 0 &&
      Number.isFinite(weakTimes) &&
      Number.isFinite(received) &&
      Number.isFinite(damage) &&
      damage >= 0 &&
      Number.isFinite(max) &&
      received < max &&
      weakTimes - received - 1 > 0 &&
      damage >= needDamage;
    return claimable
      ? [
          {
            key: CMD_RICH_MAN_GET_ALL_LOOP_REWARD,
            cmd: CMD_RICH_MAN_GET_ALL_LOOP_REWARD,
            protocol: 'sendPBV2',
            body: { activityId: aid, index: -1 },
          },
        ]
      : [];
  }

  if (type === TEAM_EXPEDITION_UI_TYPE) {
    const targets = configParts(activity.para6, '|');
    const loop = configParts(activity.type_para10, '|');
    const lastTarget = finiteNumber(targets[targets.length - 1]);
    const step = finiteNumber(loop[0]);
    const teamScore = finiteNumber(extra.teamScore);
    const received = finiteCount(extra.overRewardNum);
    const claimable =
      extra.haveTeam === true &&
      step > 0 &&
      Number.isFinite(lastTarget) &&
      lastTarget >= 0 &&
      Number.isFinite(teamScore) &&
      teamScore >= 0 &&
      Number.isFinite(received) &&
      teamScore > lastTarget &&
      Math.floor((teamScore - lastTarget) / step) - received > 0;
    return claimable
      ? [
          {
            key: CMD_TEAM_EXPEDITION_GET_ALL_LOOP_REWARD,
            cmd: CMD_TEAM_EXPEDITION_GET_ALL_LOOP_REWARD,
            protocol: 'sendPBV2',
            body: { activityId: aid, index: -1 },
          },
        ]
      : [];
  }

  if (type === LION_FIGHT_UI_TYPE) {
    const tiers = configParts(activity.type_para9, '|');
    const last = finiteNumber(configParts(tiers[tiers.length - 1], ',')[0]);
    const loop = configParts(activity.type_para10, ',');
    const step = finiteNumber(loop[0]);
    const max = finiteCount(loop[2]);
    const fireScore = finiteNumber(extra.fireScore);
    const received = finiteCount(extra.fireOverNum);
    const claimable =
      step > 0 &&
      Number.isFinite(last) &&
      last >= 0 &&
      Number.isFinite(max) &&
      Number.isFinite(fireScore) &&
      fireScore >= 0 &&
      Number.isFinite(received) &&
      fireScore >= last &&
      fireScore - last >= step * (received + 1) &&
      received < max;
    return claimable
      ? [
          {
            key: CMD_LION_FIGHT_GET_ALL_LOOP_REWARD,
            cmd: CMD_LION_FIGHT_GET_ALL_LOOP_REWARD,
            protocol: 'sendPBV2',
            body: { activityId: aid, index: -1 },
          },
        ]
      : [];
  }

  return [];
}
