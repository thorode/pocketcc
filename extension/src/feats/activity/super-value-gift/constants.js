/**
 * 超值活动通用一键领取协议常量。
 * 源码实证：公开 H5 客户端 subpack.2b335.js / subpack2.5c3c4.js 的 RequestId 与 NET.send 调用。
 * 仅包含查询、领取；不含高级奖励解锁、翻牌、开箱、兑换或消耗道具协议。
 */

/** @type {number} GET_ACTIVITY_REWARD：V1 send，{aid,tid} → 单个已完成任务奖励与更新后的任务；ID 保留快照原始类型 */
export const CMD_GET_ACTIVITY_REWARD = 842;
/** @type {number} ACTIVITY_GET_ALL_SCORE_REWARD：V1 send，{id}，聚合本活动已达成的积分档 */
export const CMD_GET_ALL_SCORE_REWARD = 1777;
/**
 * @type {number} HALLOWEEN_DAY_TASK_DOUBLE_RECEIVE：V1 send，{aId,tId}，领取玩家已付费获得的日任务双倍权益。
 * 源码实证 CommonDailyTask/CommonDailyTask2/DoubleDailyTask 共用 onDoubleReceiveClick；
 * 报文实证 dashcam-rec-20261211T000000（账号 14179309129759）：aId=38015425,tId=260513001 → 回包含双倍奖励。
 * 该协议只消费已到账权益，不发起任何购买/兑换；购买类 790/732 永不注册。
 */
export const CMD_DAY_TASK_DOUBLE_RECEIVE = 3119;
/** @type {number} ACTIVITY_GET_ALL_TASK_REWARD：V1 send，{activityId,targetIds}，联盟 BP 已完成任务；targetIds 保留原始类型 */
export const CMD_GET_ALL_TASK_REWARD = 3140;
/**
 * @type {ReadonlySet<string>} 联盟 BP「全部领取」的终态业务拒绝文案键。
 * 报文实证 dashcam-rec-20261203T204803（3140 activityId=79100187 → resp s=3,d=activity_30003_37；
 * 字典表 9728 = 「本联盟活动已完成」）：联盟 BP 积分档已全部领完/活动进度终态时，
 * 「全部领取」重试必败，且每次被拒游戏都会弹一次服务器提示，故命中后按活动级终态抑制到下一游戏日。
 */
export const ALLIANCE_BP_TERMINAL_REASONS = new Set(['activity_30003_37']);
/** @type {number} MAKESHIFTBAG_RECEIVE：V1 send，{rewardCenterAid,rewardAid:-1}，应急背包全部待领奖励 */
export const CMD_MAKESHIFTBAG_RECEIVE_ALL = 3135;
/** @type {number} PIN_BALL_ACTIVITY_GET_SCORE_REWARD：V1 PB，嵌套 activityId/index:-1，弹珠循环积分奖励 */
export const CMD_PIN_BALL_GET_ALL_LOOP_REWARD = 4790;
/** @type {number} RICH_MAN_GET_ALLIANCE_BOSS_PROGRESS_REWARD：V2 PB，{activityId,index:-1}，大富翁循环伤害奖励 */
export const CMD_RICH_MAN_GET_ALL_LOOP_REWARD = 8768;
/** @type {number} LKM_BP_GET_PROGRESS_REWARD：V2 PB，{activityId,index:-1}，联盟远征循环积分奖励 */
export const CMD_TEAM_EXPEDITION_GET_ALL_LOOP_REWARD = 8795;
/** @type {number} LION_FIGHT_GET_FIRE_REWARD：V2 PB，{activityId,index:-1}，新春舞狮循环火力奖励 */
export const CMD_LION_FIGHT_GET_ALL_LOOP_REWARD = 8833;

/** @type {number} ActivityTargetState.FINISHED：任务已完成、奖励可领 */
export const TASK_STATE_FINISHED = 1;
/** @type {number} ActivityTargetState.CLAIMED：任务已完成且普通奖励已领，双倍权益可在此时领取 */
export const TASK_STATE_CLAIMED = 2;
/** @type {number} extra.tIdRewardTimes.rewardTimes=1：双倍权益已到账、尚未领取 */
export const DOUBLE_REWARD_PENDING = 1;
/** @type {number} extra.tIdRewardTimes.rewardTimes=2：双倍权益已领，客户端隐藏双倍按钮 */
export const DOUBLE_REWARD_DONE = 2;
/**
 * @type {ReadonlySet<string>} 客户端日任务双倍领取（3119）覆盖的 showUiType。
 * 源码实证：CommonDailyTask / CommonDailyTask2 / DoubleDailyTask 共用同一 onDoubleReceiveClick；
 * RealActivityController 与 DoubleBpAndDoubleTaskScore 的双倍红点同族还包括 BP 父活动（type_para6 指向子活动），
 * 子活动本身仍落在下列日任务类型内。BP 父活动不单独处理，子活动在 841 快照中自有 buyTimes/tIdRewardTimes。
 * 首个有 3119 实录的类型是 Activity_general_daily_merge（觉醒之路 38015425）；其余为同族客户端视图，
 * 仍以 buyTimes>0 + tIdRewardTimes.rewardTimes===1 的严格判据逐项放行，不凭 UI 文案猜测。
 */
export const DOUBLE_CLAIM_DAILY_UI_TYPES = new Set([
  'Activity_general_daily_merge',
  'Activity_general_daily_merge2',
  'Activity_general_daily_merge3',
  'CommonDT',
  'ActivityRamadanDayTask',
  'ActivityEVADayTask',
  'Activity_general_daily_task_double',
]);
/** @type {string} 联盟 BP 视图类型；源码中只有该视图的“全部领取”走 3140 */
export const ALLIANCE_BP_UI_TYPE = 'ActivityAllianceBP';
/** @type {string} 应急背包视图；全部领取走 3135 */
export const MAKESHIFT_BAG_UI_TYPE = 'activity_center_UI';
/** @type {string} 元旦弹珠视图；循环奖励一键领取走 4790 */
export const PIN_BALL_UI_TYPE = 'ActivityPinballGame_NY';
/** @type {string} 大富翁视图；联盟首领循环奖励一键领取走 8768 */
export const RICH_MAN_UI_TYPE = 'adventure_richman_UI';
/** @type {string} 联盟远征视图；循环积分奖励一键领取走 8795 */
export const TEAM_EXPEDITION_UI_TYPE = 'teamExpedition';
/** @type {string} 新春舞狮视图；循环火力奖励一键领取走 8833 */
export const LION_FIGHT_UI_TYPE = 'ActivityNewYear_WS';
