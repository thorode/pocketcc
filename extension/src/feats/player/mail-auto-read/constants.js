/**
 * player/mail-auto-read · 协议号常量（对拍 manifest 与注释锚点引用；feat 自身不直发请求）。
 * 口径纪律：只收「服务器 ↔ 客户端契约」cmd 号；调参与面板项留在实现文件。
 * 注册表：scripts/protocol/（开发期单一真相）；改动后须重跑 npm run protocol:extract。
 */

/**
 * @type {number} Mail_nReadedAllMails（936）：整组「全部已读」。
 * 实际发送方是游戏原生 NMailModel.markReadedAllShowType(group, cb, subGroups?)：
 *   req {group:1..7[, subGroups]}；resp {rewardResult, mailIds}——顺带领取该组可领奖励。
 * 本 feat 只调原生方法（保留其本地回写与 938 刷新链），不自行发包；此常量供对拍 manifest 与注释引用。
 */
export const CMD_MAIL_READ_ALL = 936;

/**
 * @type {number} MAIL_nUnreadCount_Now（938）：全组「总量 / 未读数 / 未领奖数」权威快照。
 * 实际发送方是 NMailModel.loadUnreadMailCountByServer(cb)：req {}，
 *   resp {1..7, 1_unread..7_unread, 1_unreward..7_unreward, 1_max..7_max, all_unread, …}，
 *   回写 mailGroupMap（serverAllMallCount/unreadCount/unRewardCount/maxCount）并刷新游戏红点。
 * 936 的原生回调内部必然补发一次 938（报文实证见 manifest 的 D3），故 feat 读态不另发。
 */
export const CMD_MAIL_UNREAD_COUNT = 938;

/**
 * @type {number} push 单封新邮件到达（载荷是邮件本体 mailType/title/sendTime…）。
 * 只当「有新邮件」唤醒信号，不解析载荷语义；漏推由 15min 兜底扫描补上。
 */
export const PUSH_SINGLE_MAIL = 10264;

/**
 * @type {number[]} 7 个展示分组的兜底枚举值（MailShowGroupType：t_alliance/t_active/t_system/
 *   t_battle/t_collect/t_battle_pve/t_store = 1..7）。
 * 运行时优先用 NMailModel.getMailGroupList() 动态取组（组数/组号以服务器下发为准）；此常量仅在取不到时兜底。
 */
export const MAIL_GROUPS = [1, 2, 3, 4, 5, 6, 7];
