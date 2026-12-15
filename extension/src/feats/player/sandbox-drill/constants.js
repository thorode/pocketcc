/**
 * sandbox-drill · 协议号常量（B6 就近收编）。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/** @type {number} ARENA_PVE_MAIN_REQUEST：查询沙盘演习剩余次数（V1 JSON） */
export const CMD_SANDBOX_INFO = 1661;

/** @type {number} NBATTLE_ARENA_PVE：旧版沙盘挑战（新服开关关闭时静默发送） */
export const CMD_SANDBOX_FIGHT = 1660;

/** @type {number} NBATTLE_ARENA_PVE_NEW：新版沙盘挑战（新服开关开启时静默发送） */
export const CMD_SANDBOX_FIGHT_NEW = 3223;

/** @type {number} 每日挑战上限兜底值（服务器上限以 DataConfig 930004 为准） */
export const DAILY_CHALLENGE_LIMIT = 5;
