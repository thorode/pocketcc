/**
 * player/hero-recruit · 协议号常量（就近收编，纯常量模块，feat 与 replay manifest 共用同一份）。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号与池号；调参/面板项留在 index.js。
 *
 * 报文实证：dashcam rec/11819197501063/dashcam-rec-20261204T181949-英雄招募.ndjson
 *   861 req:send 体={} → resp 携全部免费态字段（hero1FreeTodayNum / hero2FreeEndTime / heroSkillFreeEndTime …）
 *   862 req:send 体={extractId,num,useDiamond,isFree,useHaveNum} → resp={rewards:[…]}（三池各领一次，全 isFree:true）
 */

/** @type {number} HERO_GET_DATA：V1 send（dir=req:send），请求体恒 {}，拉回招募面板的免费态。 */
export const CMD_HERO_GET_DATA = 861;
/** @type {number} HERO_RECRUIT：V1 send（dir=req:send），领取一次招募；免费领 isFree=true。 */
export const CMD_HERO_RECRUIT = 862;

/**
 * @typedef {object} PoolDef 招募池
 * @property {number} extractId 服务端 extractId（= EXTRACT 表主键，doRecruit 第一参）
 * @property {string} label 面板中文名
 */

/** @type {number} 普通招募池 extractId（免费按当日次数 hero1FreeTodayNum 计） */
export const EXTRACT_NORMAL = 1;
/** @type {number} 高级招募池 extractId（免费按冷却时刻 hero2FreeEndTime 计） */
export const EXTRACT_ADVANCED = 2;
/** @type {number} 技能研究池 extractId（免费按当日次数 heroSkillFreeTodayNum 对 DATACONFIG 20009 上限计） */
export const EXTRACT_SKILL = 4;

/**
 * @type {number} DATACONFIG 表项：技能研究「每日免费次数」上限（游戏 doRecruit 里
 *   `DATACONFIG['20009'].value - _skillRecruitLeastTimes > 0` 判免费可用，_skillRecruitLeastTimes
 *   即应答字段 heroSkillFreeTodayNum=今日已用）。取不到即视为不可判定（宁可不领，绝不误花付费次数）。
 */
export const CONFIG_SKILL_FREE_CAP = 20009;

/** @type {number[]} 本 feat v1 覆盖的池（其余池 3/5/6/7/9/200/202 含 PK/优先池，不领） */
export const SUPPORTED_EXTRACTS = [EXTRACT_NORMAL, EXTRACT_ADVANCED, EXTRACT_SKILL];
