// 协议注册表 · player 域 —— 机械抽取 + 人工标注（dir/note/src/fields 重跑保留，usages 重跑重建）。
// 生成：node scripts/protocol/extract.mjs；闸门：tests/protocol-registry.test.js（npm test）。
// 条目键 = 协议号；名字是 feat 局部别名（同名异号是局部命名，非漂移）。src 为人工标注的出处说明，渐进补充。
export default [
  {
    cmd: 1,
    dir: 'S2C',
    note: 'push LOGIN：UserData 全量重同步（含 timeReward/choose_hero_daily_reward 日切重置态，0 点后可迟到几十分钟）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_LOGIN',
        feat: 'daily-deal',
        file: 'feats/player/daily-deal/constants.js',
      },
      {
        name: 'PUSH_LOGIN',
        feat: 'daily-supply',
        file: 'feats/player/daily-supply/constants.js',
      },
      {
        name: 'PUSH_LOGIN',
        feat: 'limited-time-offer',
        file: 'feats/player/limited-time-offer/constants.js',
      },
    ],
  },
  {
    cmd: 102,
    dir: 'C2S',
    note: '收取主城建筑产出（V1 send，{id:建筑实例id}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_ORDER',
        feat: 'auto-coin-collect',
        file: 'feats/player/auto-coin-collect/constants.js',
      },
    ],
  },
  {
    cmd: 124,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_ORDER_QUEUE_SPEED_UP',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 151,
    dir: 'C2S',
    note: '钻石加速本地全部在修队列',
    src: '',
    fields: 'req {} 全部在修 | {id} 单条（V1 send）',
    usages: [
      {
        name: 'CMD_ORDER_QUEUE_ING_DONE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 220,
    dir: 'C2S',
    note: '本地批量修理（服务器自动优先扣免费额度）',
    src: '',
    fields: 'req {ids:非空字符串数组}（V1 send；服务器自动优先扣免费额度）',
    usages: [
      {
        name: 'CMD_ARMY_HEAL_LIST',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 304,
    dir: 'C2S',
    note: '领取单个每日任务进度宝箱（V1 send；dailytask_one_click 未开启时游戏 UI 走此链路）',
    src: 'game-source Script bundle: QuestController.requestGetDailyQuestBoxRewawrd',
    fields: 'req {boxId:number}；resp d=JSON 串，含 boxId/status/reward',
    usages: [
      {
        name: 'CMD_GET_DAILY_QUEST_BOX_REWARD',
        feat: 'bounty-quest',
        file: 'feats/player/bounty-quest/constants.js',
      },
    ],
  },
  {
    cmd: 315,
    dir: 'C2S',
    note: '一键领取全部已完成每日任务奖励（V1 send；源码枚举名 GET_DAILY_QUEST_REWAR_ALL）',
    src: 'game-source Script bundle: QuestController.requestGetDailyQuestRewardAll',
    fields:
      'req {}；resp d=JSON 串，含 dailyQuestDelIds/newDailyQuests/dailyQuestFinishCount/box1..box4/reward',
    usages: [
      {
        name: 'CMD_GET_DAILY_QUEST_REWARD_ALL',
        feat: 'bounty-quest',
        file: 'feats/player/bounty-quest/constants.js',
      },
    ],
  },
  {
    cmd: 316,
    dir: 'C2S',
    note: '一键领取全部可领每日任务宝箱（sendPBV2；dailytask_one_click 开启时游戏 UI 走此链路）',
    src: 'game-source Script bundle: QuestController.requestGetDailyQuestBoxRewawrd',
    fields: 'req {}；resp data.rewardInfos=[{boxId,boxStatus}]、rewardResult',
    usages: [
      {
        name: 'CMD_GET_ALL_DAILY_QUEST_BOX_REWARD',
        feat: 'bounty-quest',
        file: 'feats/player/bounty-quest/constants.js',
      },
    ],
  },
  {
    cmd: 741,
    dir: 'C2S',
    note: '查询特惠礼包进度档位领取态（每周重置玩法的 9 档买后领取记录）',
    src: 'game-source subpack/LimitedTimeOfferScoreCellComponent（init/progress 刷新拉取）；实录 dashcam 20261115T171032：req {} → resp exchangeList 9 档 giftId 10..18 全 buyTimes=0',
    fields: 'req {}；resp d=JSON 串 {exchangeList:[{giftId,buyTimes}]}（buyTimes>0=该档已领）',
    usages: [
      {
        name: 'CMD_OFFER_INFO',
        feat: 'limited-time-offer',
        file: 'feats/player/limited-time-offer/constants.js',
      },
    ],
  },
  {
    cmd: 742,
    dir: 'C2S',
    note: '领取特惠礼包每日免费奖励（每日 1 次，赠 1 点进度值）',
    src: 'game-source subpack/LimitedTimeOfferScoreCellComponent.onClickGetFreeGift；实录 dashcam：成功伴 push 10053 {limitedTimeOfferScoreFreeReward:"1"}+{limitedTimeOfferScore:"N"} 与 10401 到账；服务器每日 0 点推 10053 {limitedTimeOfferScoreFreeReward:"0"} 重置（20261117 00:00:02）',
    fields: 'req {}；resp d=JSON 串 {ret:1,reward{items:[{itemId,itemCount}]}}',
    usages: [
      {
        name: 'CMD_FREE_REWARD',
        feat: 'limited-time-offer',
        file: 'feats/player/limited-time-offer/constants.js',
      },
    ],
  },
  {
    cmd: 743,
    dir: 'C2S',
    note: '领取特惠礼包指定进度档位奖励（gift_points 表主键 giftId）',
    src: 'game-source subpack/LimitedTimeOfferScoreCellComponent.onClickProgressCell；实录 dashcam 20261115T171032：req {giftId:10} → resp {ret:1} → 741 重查 buyTimes 0→1',
    fields: 'req {giftId:number}；resp d=JSON 串 {ret:1,reward{items:[{itemId,itemCount}]}}',
    usages: [
      {
        name: 'CMD_CLAIM_REWARD',
        feat: 'limited-time-offer',
        file: 'feats/player/limited-time-offer/constants.js',
      },
    ],
  },
  {
    cmd: 750,
    dir: 'C2S',
    note: '领取当前至尊月卡当日礼包（V1 send；公开客户端 PrefabMonthlyCardNewCell 源码）',
    src: '公开 H5 源码 subpack2.5c3c4.js：PrefabMonthlyCardNewCell.monthlyCardGetRewardBtnClick；Script bundle：MONTHLYCARD_SHIT_ID_NEW=5003',
    fields: 'req {cardId:number}（当前至尊月卡 5003）；resp d=JSON 串（游戏回调 JSON_PARSE）',
    usages: [
      {
        name: 'CMD_GET_TIMECARD_REWARD',
        feat: 'monthly-card',
        file: 'feats/player/monthly-card/constants.js',
      },
    ],
  },
  {
    cmd: 825,
    dir: 'C2S',
    note: '领取每日补给免费计时奖励（V1 send）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_TIME_REWARD',
        feat: 'daily-supply',
        file: 'feats/player/daily-supply/constants.js',
      },
    ],
  },
  {
    cmd: 861,
    dir: 'C2S',
    note: '英雄招募免费态权威读（HERO_GET_DATA，V1 send）',
    src: '',
    fields:
      'req {}（V1 send）→ resp d.{hero1FreeTodayNum,hero1FreeEndTime,hero2FreeEndTime,heroSkillFreeTodayNum,heroSkillFreeEndTime,…}（扁平对象，无 header）',
    usages: [
      {
        name: 'CMD_HERO_GET_DATA',
        feat: 'hero-recruit',
        file: 'feats/player/hero-recruit/constants.js',
      },
    ],
  },
  {
    cmd: 862,
    dir: 'C2S',
    note: '英雄招募免费单抽（HERO_RECRUIT，V1 send）',
    src: '',
    fields:
      'req {extractId,num:1,useDiamond:false,isFree:true,useHaveNum:false}（extractId 1=普通/2=高级/4=技能研究）→ resp d.{rewards:[…]}',
    usages: [
      {
        name: 'CMD_HERO_RECRUIT',
        feat: 'hero-recruit',
        file: 'feats/player/hero-recruit/constants.js',
      },
    ],
  },
  {
    cmd: 897,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_STUDY_HERO_SKILL',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 898,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_FORGET_HERO_SKILL',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 927,
    dir: 'C2S',
    note: '按 reportId 拉战报（旧 send 链路，reportStr 解析后含 battle.defender）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_REPORT',
        feat: 'truck-intercept',
        file: 'feats/player/truck-intercept/constants.js',
      },
    ],
  },
  {
    cmd: 936,
    dir: 'C2S',
    note: 'Mail_nReadedAllMails：整组「全部已读」{group:1..7[, subGroups]}；应答 {rewardResult, mailIds} 顺带领奖励。feat 只调原生 NMailModel.markReadedAllShowType，不直发',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MAIL_READ_ALL',
        feat: 'mail-auto-read',
        file: 'feats/player/mail-auto-read/constants.js',
      },
    ],
  },
  {
    cmd: 938,
    dir: 'C2S',
    note: 'MAIL_nUnreadCount_Now：全组未读/未领奖/总量权威快照（req {} → resp 7 组计数 + all_unread），回写 mailGroupMap 并刷新游戏红点。feat 只调原生 loadUnreadMailCountByServer',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MAIL_UNREAD_COUNT',
        feat: 'mail-auto-read',
        file: 'feats/player/mail-auto-read/constants.js',
      },
    ],
  },
  {
    cmd: 999,
    dir: 'C2S',
    note: '查询一支编队实际战力（旧 send 链路，ret.data 字符串需 parse）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_POWER',
        feat: 'truck-intercept',
        file: 'feats/player/truck-intercept/constants.js',
      },
    ],
  },
  {
    cmd: 1026,
    dir: 'C2S',
    note: '查惧星当日计数（应答 d 含 thorSearchNum=今日已搜次数）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_JION_ALL_RCTIME',
        feat: 'fear-star-rally',
        file: 'feats/player/fear-star-rally/constants.js',
      },
    ],
  },
  {
    cmd: 1029,
    dir: 'C2S',
    note: '查战锤集结可搜最高等级（req {}，应答 d 为 JSON {level,rallyMixBossMaxLevel,aprilLevel,rsMinLevel}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_SEARCH_HAMMER_MAXLEVEL',
        feat: 'auto-hunt',
        file: 'feats/player/auto-hunt/constants.js',
      },
    ],
  },
  {
    cmd: 1031,
    dir: 'C2S',
    note: '本人机械设施权威列表（{list:[塔对象]}，pid=自己 UID 字符串）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_TOWER_LIST',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 1032,
    dir: 'C2S',
    note: '销毁塔（{id:塔实例id 字符串}）——引擎只用它取消在建 st=2 的塔',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_TOWER_REMOVE',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 1033,
    dir: 'C2S',
    note: '建塔行军（V1 net.send 非 PB）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MARCH_WORLD_BUILD',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 1034,
    dir: 'C2S',
    note: '单塔详情（{id:塔实例id 字符串} 防 Int64 截断；army_size=当前驻军）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_TOWERINFO',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 1193,
    dir: 'C2S',
    note: '全量拉联盟记录（含机械田建造事件，视口无关）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_ALLIANCE_RECORD_DATA',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 1201,
    dir: 'C2S',
    note: '创建联盟集结（ALLIANCE_Assembly_Create；机甲/惧星/战锤 feat 直发）',
    src: '',
    fields:
      'req {marchType:8,x,y,time:集结秒,armyList,armyListNew,heroList,trapList,formation,formationV2[,extraArmy]}（JSON send）',
    usages: [
      {
        name: 'CMD_CREATE_RALLY',
        feat: 'auto-hunt',
        file: 'feats/player/auto-hunt/constants.js',
      },
      {
        name: 'CMD_CREATE_RALLY',
        feat: 'fear-star-rally',
        file: 'feats/player/fear-star-rally/constants.js',
      },
      {
        name: 'CMD_CREATE_RALLY',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 1345,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_CHANGE_HERO_SKILLS_INDEX',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 1387,
    dir: 'C2S',
    note: '制药队列唯一权威读（getStrengthenMakingData，恒含 {making,unlock}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_INFO',
        feat: 'potion-craft',
        file: 'feats/player/potion-craft/constants.js',
      },
    ],
  },
  {
    cmd: 1388,
    dir: 'C2S',
    note: '排一条配方进制药队列（MAKE_FORMULA，{id}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MAKE',
        feat: 'potion-craft',
        file: 'feats/player/potion-craft/constants.js',
      },
    ],
  },
  {
    cmd: 1397,
    dir: 'C2S',
    note: '领取已完成产物（ProductionReward，{type}，制药 lane 恒 1）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_CLAIM',
        feat: 'potion-craft',
        file: 'feats/player/potion-craft/constants.js',
      },
    ],
  },
  {
    cmd: 1426,
    dir: 'C2S',
    note: '跨服战场医院队列权威读',
    src: '',
    fields: 'req {}（V1 send）→ resp {queues:[{id,st}]} st 0=待修',
    usages: [
      {
        name: 'CMD_GET_CROSS_HOSPITAL_QUEUES',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 1427,
    dir: 'C2S',
    note: '跨服/雷神修理（消耗材料）',
    src: '',
    fields: 'req {ids:非空字符串数组}（V1 send，消耗材料）',
    usages: [
      {
        name: 'CMD_ARMY_CROSS_HEAL',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 1428,
    dir: 'C2S',
    note: '钻石加速跨服医院队列（SPEEDUP_CROSS_HOSPITAL_QUEUE_BY_GOLD）',
    src: '',
    fields: 'req {} 全部 | {id} 单条（V1 send）',
    usages: [
      {
        name: 'CMD_SPEEDUP_CROSS_GOLD',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 1570,
    dir: 'C2S',
    note: '异能兽池全量（ENIGMA_BEAST_GET_INFO，req {} → infos[]）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_INFO',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1579,
    dir: 'C2S',
    note: '设我家主宠（ENIGMA_BEAST_BREEDING_MAIN_SET）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MAIN_SET',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1580,
    dir: 'C2S',
    note: '申请把我的兽放到 uid 家 / apply:false 撤回（{uid,id:Int64,apply}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OTHER_APPLY',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1581,
    dir: 'C2S',
    note: '处理别人对我家的培育申请（{uid,id:Int64,agree}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OTHER_APPLY_OP',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1582,
    dir: 'C2S',
    note: '待我处理的培育申请列表（req {} → apply[]）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OTHER_APPLY_LIST',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1583,
    dir: 'C2S',
    note: '与我相关的培育家列表（req {} → info[]）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MAIN_LIST',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1584,
    dir: 'C2S',
    note: '领取该家培育产出（{uid}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_BREEDING_BORN',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1585,
    dir: 'C2S',
    note: '可拜访培育家全量列表（req {} → visit[]）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_VISIT_LIST',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1587,
    dir: 'C2S',
    note: '帮盟友加速培育（{uid}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_BREEDING_HELP',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1599,
    dir: 'C2S',
    note: '领取「帮助培育」累计奖励（req {}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_HELP_BORN_REWARD',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 1643,
    dir: 'C2S',
    note: '军火库排一条材料进生产队列',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PRODUCE',
        feat: 'armory-material',
        file: 'feats/player/armory-material/constants.js',
      },
    ],
  },
  {
    cmd: 1645,
    dir: 'C2S',
    note: '军火库收割已到期产物（恒返回权威队列 {st,wait}，启动须先读再产）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PRODUCE_GET',
        feat: 'armory-material',
        file: 'feats/player/armory-material/constants.js',
      },
    ],
  },
  {
    cmd: 1646,
    dir: 'C2S',
    note: '军火库材料合成（4 低级→1 高级，免费；ARMYEQUIP_NEW_MATERIAL_COMPOSE，V1 JSON）',
    src: '公开 H5 客户端 game-subpack.js _onCompose（NET.send {itemId,num}，num=合成次数；应答 JSON 非空即受理）',
    fields: 'req {itemId:材料id, num:合成次数} → resp 受理后队列/背包由刷新读取',
    usages: [
      {
        name: 'CMD_COMPOSE',
        feat: 'armory-material',
        file: 'feats/player/armory-material/constants.js',
      },
    ],
  },
  {
    cmd: 1660,
    dir: 'C2S',
    note: '沙盘演习旧版普通挑战；扩展按 FunctionOn(pve_arena_function_new_server)=false 静默组装发送',
    src: '公开 H5 源码 subpack2.5c3c4.js：RealNBattleModel.start_ARENA_PVE_BATTLE',
    fields: 'armyListNew,heroList,type,challenge,formation,formationV2,extraArmy?',
    usages: [
      {
        name: 'CMD_SANDBOX_FIGHT',
        feat: 'sandbox-drill',
        file: 'feats/player/sandbox-drill/constants.js',
      },
    ],
  },
  {
    cmd: 1661,
    dir: 'C2S',
    note: '沙盘演习剩余次数查询；响应 time 为服务器权威剩余次数（rankArray 为排行）',
    src: '公开 H5 源码 script.f8db6.js/subpack.2b335.js：ARENA_PVE_MAIN_REQUEST',
    fields: '{} → {rankArray,time}',
    usages: [
      {
        name: 'CMD_SANDBOX_INFO',
        feat: 'sandbox-drill',
        file: 'feats/player/sandbox-drill/constants.js',
      },
    ],
  },
  {
    cmd: 1752,
    dir: 'C2S',
    note: '拉城市皮肤技能冷却数据（{} → d.skinSkills[]）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_CITY_SKILL_DATA',
        feat: 'city-skill',
        file: 'feats/player/city-skill/constants.js',
      },
    ],
  },
  {
    cmd: 1753,
    dir: 'C2S',
    note: '使用/赠送城市皮肤技能（{skinId,targetUid}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_USE_CITY_SKILL',
        feat: 'city-skill',
        file: 'feats/player/city-skill/constants.js',
      },
      {
        name: 'CMD_USE_CITY_SKILL',
        feat: 'mecha-dock',
        file: 'feats/player/mecha-dock/constants.js',
      },
    ],
  },
  {
    cmd: 1785,
    dir: 'C2S',
    note: '快速修理额度权威读（GET_QUICK_REPARE_INFO，V1 send）',
    src: '',
    fields: 'req {}（V1 send）→ resp d.{common_max,common_use,thor_max,thor_use}',
    usages: [
      {
        name: 'CMD_GET_QUICK_REPARE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 1801,
    dir: 'C2S',
    note: '金币收割机次数信息查询（MONEY_TREE_INFO_V1，JSON send {}）',
    src: '游戏源码 UserData.getCollectionMachineInfo / RequestId.MONEY_TREE_INFO_V1=1801',
    fields:
      'req {} → resp {mTUFTV1:今日已用免费次数, mTUBTV1:已用钻石次数, nowBaseCoin:本次到账金币}（字段名为混淆名，游戏 updateCollectionMachineInfo 同读法）',
    usages: [
      {
        name: 'CMD_MONEY_TREE_INFO',
        feat: 'auto-coin-collect',
        file: 'feats/player/auto-coin-collect/constants.js',
      },
    ],
  },
  {
    cmd: 1802,
    dir: 'C2S',
    note: '金币收割机「立即收取」（MONEY_TREE_CLICK_V1，JSON send {}）：免费次数内 0 钻石，用尽后按 5088 档扣钻',
    src: '游戏源码 CollectionMachineImmediately.onTouchBuyHandler / RequestId.MONEY_TREE_CLICK_V1=1802',
    fields: 'req {} → resp 形态同 1801（mTUFTV1/mTUBTV1/nowBaseCoin）',
    usages: [
      {
        name: 'CMD_MONEY_TREE_CLICK',
        feat: 'auto-coin-collect',
        file: 'feats/player/auto-coin-collect/constants.js',
      },
    ],
  },
  {
    cmd: 2002,
    dir: 'C2S',
    note: '领取军级宝箱（当前军级/VIP 每日免费礼包，日界刷新）',
    src: '公开 H5 源码：GET_VIP_DAY_REWARD → UserData.updateVipRewardCdTime/CommonRewardPanel；实录 dashcam-rec-20261127T005909-军级宝箱领取：req:send {} → d={reward,freeFlag}',
    fields: '{} → {freeFlag,reward.items[{itemId,itemCount}]}（V1 字符串 d）',
    usages: [
      {
        name: 'CMD_VIP_DAY_REWARD',
        feat: 'vip-daily-gift',
        file: 'feats/player/vip-daily-gift/constants.js',
      },
    ],
  },
  {
    cmd: 3223,
    dir: 'C2S',
    note: '沙盘演习新版普通挑战；扩展按 FunctionOn(pve_arena_function_new_server)=true 静默组装发送',
    src: '公开 H5 源码 subpack2.5c3c4.js：NBATTLE_ARENA_PVE_NEW',
    fields: 'armyListNew,heroList,type,challenge,formation,formationV2,extraArmy?',
    usages: [
      {
        name: 'CMD_SANDBOX_FIGHT_NEW',
        feat: 'sandbox-drill',
        file: 'feats/player/sandbox-drill/constants.js',
      },
    ],
  },
  {
    cmd: 3504,
    dir: 'C2S',
    note: '雷达主数据全量（RadarGetInfo，{clearFinishNotify:1} 真机实证）',
    src: '',
    fields:
      'req {clearFinishNotify:1} → resp 事件三形态：day_group_events 两层嵌套 / group_events / events 扁平（事件含 id+taskId）',
    usages: [
      {
        name: 'CMD_GET_INFO',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 3505,
    dir: 'C2S',
    note: '雷达认领任务（RadarStartTask，{id}，state 0→1）',
    src: '',
    fields: 'req {id:数值}（非 Int64 对象/字符串；认领时 state 必 0）→ state 0→1',
    usages: [
      {
        name: 'CMD_START_TASK',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 3508,
    dir: 'C2S',
    note: '雷达领奖（RadarGetReward，{id}，state=4 可用）',
    src: '',
    fields: 'req {id}（领奖时 state 必 4）',
    usages: [
      {
        name: 'CMD_GET_REWARD',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 3515,
    dir: 'C2S',
    note: '一键击退雷达干扰攻击（RadarDefend，req 恒空体 → {sign}）',
    src: '',
    fields: 'req 恒空体 → resp {sign}',
    usages: [
      {
        name: 'CMD_DEFEND',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 3565,
    dir: 'C2S',
    note: '给寿星送祝福（BIRTHDAY_BLESS，纯社交计数无奖励，不占领取额度）',
    src: '',
    fields: 'req {year,uid:Int64} → resp {uid,year,blessingCount}（第 N 位祝福）',
    usages: [
      {
        name: 'CMD_BLESS',
        feat: 'birthday-bless',
        file: 'feats/player/birthday-bless/constants.js',
      },
    ],
  },
  {
    cmd: 3567,
    dir: 'C2S',
    note: '开生日红包（BIRTHDAY_RED_PACKET_INFO_OPEN，首次可领时打开即领）',
    src: '',
    fields:
      'req {id:Int64} → resp {redPacketInfo:{id,year,specId,totalAmount,totalCount,uid,playerInfo,grabRecordList,timeExpire:Int64毫秒,bless},grabCountDaily,grabCountMaxDaily,rewardResult?}',
    usages: [
      {
        name: 'CMD_INFO_OPEN',
        feat: 'birthday-bless',
        file: 'feats/player/birthday-bless/constants.js',
      },
    ],
  },
  {
    cmd: 3821,
    dir: 'C2S',
    note: '给某玩家点赞（LIKE_OTHER，{uid,type,instanceIdStr}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_LIKE_OTHER',
        feat: 'player-like',
        file: 'feats/player/player-like/constants.js',
      },
    ],
  },
  {
    cmd: 3963,
    dir: 'C2S',
    note: '套装金币商城信息查询；读取 canGetFreeNum 免费额度',
    src: '公开 H5 源码：DECORATION_CONTENT_SHOP_GET_INFO',
    fields:
      '{header:{},decorationContentShopGetInfo:{reqType:1}} → decorationContentShopGetInfo.canGetFreeNum',
    usages: [
      {
        name: 'CMD_DECORATION_SHOP_INFO',
        feat: 'decoration-free-gift',
        file: 'feats/player/decoration-free-gift/constants.js',
      },
    ],
  },
  {
    cmd: 3965,
    dir: 'C2S',
    note: '领取套装金币商城每周免费额度；不处理付费商品',
    src: '公开 H5 源码：DECORATION_CONTENT_SHOP_FREE_GET',
    fields: '{header:{}}',
    usages: [
      {
        name: 'CMD_DECORATION_SHOP_FREE_GET',
        feat: 'decoration-free-gift',
        file: 'feats/player/decoration-free-gift/constants.js',
      },
    ],
  },
  {
    cmd: 4168,
    dir: 'C2S',
    note: '收取空投建筑奖励（Get_Home_Air_Drop_Reward，旧 JSON V1，{targetId}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_COLLECT',
        feat: 'secret-weapon-drop',
        file: 'feats/player/secret-weapon-drop/constants.js',
      },
    ],
  },
  {
    cmd: 4169,
    dir: 'C2S',
    note: '查秘密武器特技次数/冷却（CD_SKILL_INFO，PB V1；发 4170 前的权威闸门）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_SKILL_INFO',
        feat: 'secret-weapon-drop',
        file: 'feats/player/secret-weapon-drop/constants.js',
      },
    ],
  },
  {
    cmd: 4170,
    dir: 'C2S',
    note: '使用秘密武器特技（CD_SKILL_USE，PB V1，{header,cdSkillUse:{id,param:[x,y]}}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_USE_SKILL',
        feat: 'secret-weapon-drop',
        file: 'feats/player/secret-weapon-drop/constants.js',
      },
    ],
  },
  {
    cmd: 4203,
    dir: 'C2S',
    note: '金融中心购物车一键兑换；productId 按 Int64 字符串传递',
    src: '公开 H5 源码：金融中心 ShoppingCarBuy 请求',
    fields: '{header:{},shoppingCarBuy:{shopData:[{shopType,productData:[{productId,buyNum}]}]}}',
    usages: [
      {
        name: 'CMD_SHOPPING_CAR_BUY',
        feat: 'shopping-cart',
        file: 'feats/player/shopping-cart/constants.js',
      },
    ],
  },
  {
    cmd: 4204,
    dir: 'C2S',
    note: '金融中心购物车信息查询；空 singleShopData 是可确认空车',
    src: '公开 H5 源码：金融中心 ShoppingCarInfo 请求',
    fields: '{header:{}} → singleShopData',
    usages: [
      {
        name: 'CMD_SHOPPING_CAR_INFO',
        feat: 'shopping-cart',
        file: 'feats/player/shopping-cart/constants.js',
      },
    ],
  },
  {
    cmd: 5501,
    dir: 'C2S',
    note: '拉取全部机甲（{} → mechas[] 全量；机甲坞首拉与 30s 对账）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MECHA_GET_ALL',
        feat: 'mecha-dock',
        file: 'feats/player/mecha-dock/constants.js',
      },
    ],
  },
  {
    cmd: 5531,
    dir: 'C2S',
    note: '机甲特殊（修理）技能（PBV2 {skillId,targetMechaId} → {skill:{skillId,useCount}}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MECHA_USE_SPECIAL_SKILL',
        feat: 'mecha-dock',
        file: 'feats/player/mecha-dock/constants.js',
      },
    ],
  },
  {
    cmd: 5684,
    dir: 'C2S',
    note: '集中领取态查询（TASK_RELAX_ONE_CLICK_GET_INFO，sendPBV2）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_INFO',
        feat: 'one-click-claim',
        file: 'feats/player/one-click-claim/constants.js',
      },
    ],
  },
  {
    cmd: 5685,
    dir: 'C2S',
    note: '一键领取全部可用行（TASK_RELAX_ONE_CLICK_GET_REWARD，sendPBV2）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_REWARD',
        feat: 'one-click-claim',
        file: 'feats/player/one-click-claim/constants.js',
      },
    ],
  },
  {
    cmd: 6310,
    dir: 'C2S',
    note: '普通无双医院权威读（AVA_ASK_HOSPITAL_DATA，请求体恒 null）',
    src: '',
    fields:
      "req 体恒 null（V1 send）→ resp {list:[{id,orderId,state}]} state 0=待修 1=在修，orderId='0' 无效行",
    usages: [
      {
        name: 'CMD_AVA_ASK',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 6311,
    dir: 'C2S',
    note: '无双批量修待修（AVA_CURE_ALL_ARMYS_DATA，{ids}）',
    src: '',
    fields: 'req {ids:非空字符串数组}（目标 ∈ state0 集）',
    usages: [
      {
        name: 'CMD_AVA_CURE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 6312,
    dir: 'C2S',
    note: '无双加速在修（AVA_SPEED_CURE，钻石/道具同一命令两种 body）',
    src: '',
    fields: 'req {ids,useGold:0|1} 钻石 | {ids,itemId,num,useGold} 道具（目标 ∈ state0∪state1）',
    usages: [
      {
        name: 'CMD_AVA_SPEED',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 6356,
    dir: 'C2S',
    note: 'TM 战场医院权威读（TEAM_MATCH_ASK_HOSPITAL_DATA）',
    src: '',
    fields: 'req 体恒 null（V1 send）→ resp {list:[{id,orderId,state}]}（TM 同 6310 族）',
    usages: [
      {
        name: 'CMD_TM_ASK',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 6357,
    dir: 'C2S',
    note: 'TM 批量修待修（TEAM_MATCH_CURE_ALL_ARMYS_DATA）',
    src: '',
    fields: 'req {ids:非空字符串数组}（TM 同 6311 族）',
    usages: [
      {
        name: 'CMD_TM_CURE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 6358,
    dir: 'C2S',
    note: 'TM 加速在修（TEAM_MATCH_SPEED_CURE）',
    src: '',
    fields: 'req {ids,useGold:0|1} | {ids,itemId,num,useGold}（TM 同 6312 族）',
    usages: [
      {
        name: 'CMD_TM_SPEED',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 6473,
    dir: 'C2S',
    note: '打开可拦截车队列表（ESCORT_TRUCK_LOOT_TRUCK_VIEW_OPEN）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OPEN',
        feat: 'truck-intercept',
        file: 'feats/player/truck-intercept/constants.js',
      },
    ],
  },
  {
    cmd: 6474,
    dir: 'C2S',
    note: '刷新（重随机）可拦截列表（ESCORT_TRUCK_LOOT_TRUCK_VIEW_RELOAD）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_RELOAD',
        feat: 'truck-intercept',
        file: 'feats/player/truck-intercept/constants.js',
      },
    ],
  },
  {
    cmd: 6476,
    dir: 'C2S',
    note: '对某车队发起拦截掠夺（ESCORT_TRUCK_LOOT，核心战斗请求）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_LOOT',
        feat: 'truck-intercept',
        file: 'feats/player/truck-intercept/constants.js',
      },
    ],
  },
  {
    cmd: 6486,
    dir: 'C2S',
    note: '拉卡车拦截每日次数与刷新时间点（ESCORT_TRUCK_GET_REFRESH_INFO）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_REFRESH',
        feat: 'truck-intercept',
        file: 'feats/player/truck-intercept/constants.js',
      },
    ],
  },
  {
    cmd: 7414,
    dir: 'C2S',
    note: '盟矿列表·控制器版（OTHER_MINE_CAVE_INFO，{uid} → data.infos 完整矿条目）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OTHER_INFO',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7415,
    dir: 'C2S',
    note: '世界矿（WORLD_MINE_CAVE_INFO，{refresh}：0 进入拉取/1 刷新）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_WORLD_INFO',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7416,
    dir: 'C2S',
    note: '能量裂隙探测刷新全部自矿（MINE_CAVE_REFRESH，{isAll:1} → {isOk,todayRefreshNum}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_REFRESH',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7417,
    dir: 'C2S',
    note: '派英雄占领矿（MINE_CAVE_OCCUPY，{id,uid,heroIds}，先过 getIsHaveOccupyNum）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OCCUPY',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7418,
    dir: 'C2S',
    note: '帮助盟友采集（MINE_CAVE_HELP，{id,uid}，针对 canHelp=1 的 GATHERING 矿）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_HELP',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7419,
    dir: 'C2S',
    note: '偷取世界矿（MINE_CAVE_STEAL，{id,uid,serverId}；stealNum≥上限拒 mine_cave72）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_STEAL',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7420,
    dir: 'C2S',
    note: '帮盟友打包（MINE_CAVE_HELP_PACK，{id,uid} → packNum/packAllNum，目标矿 state=4）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_HELP_PACK',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7421,
    dir: 'C2S',
    note: '单矿详情（MINE_CAVE_SINGLE_INFO，{id,uid} → allGatherNum/gatherTime/usedHeroIds 等）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_SINGLE_INFO',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7422,
    dir: 'C2S',
    note: '领取采集完成奖励（MINE_CAVE_REWARD，{id} → reward）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_REWARD',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7424,
    dir: 'C2S',
    note: '领「他人来采」我方矿分成（MINE_CAVE_GET_OTHER_GATHER_REWARD，{pos}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OTHER_GATHER_REWARD',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7425,
    dir: 'C2S',
    note: '盟友矿洞面板版（OTHER_MINE_CAVE_INFO2，{} → infos[] 含 uid/playerInfo/list[5槽]）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_OTHER_INFO2',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7427,
    dir: 'C2S',
    note: '采集前校验（MINE_CAVE_CHECK_SHARE_GATHER，{uid,id}，isOk=1 才开面板）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_CHECK_SHARE',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7428,
    dir: 'C2S',
    note: '自矿聚合（SELF_MINE_CAVE_INFO2，{openPanel} → selfMineInfo）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_SELF_INFO2',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7429,
    dir: 'C2S',
    note: '领取联盟矿洞奖励（MINE_CAVE_GET_ALLIANCE_REWARD）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_ALLIANCE_REWARD',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 7585,
    dir: 'C2S',
    note: '圣杯修复机甲（PBV1 {header:{},crossTreasureGrailCureMecha:{mechaSpecId}}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_CROSS_TREASURE_GRAIL_CURE_MECHA',
        feat: 'mecha-dock',
        file: 'feats/player/mecha-dock/constants.js',
      },
    ],
  },
  {
    cmd: 8000,
    dir: 'S2C',
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_DEBOUNCE_MS',
        feat: 'mail-auto-read',
        file: 'feats/player/mail-auto-read/index.js',
      },
    ],
  },
  {
    cmd: 8403,
    dir: 'C2S',
    note: 'Master 战场医院权威读（MASTER_MATCH_ASK_HOSPITAL_DATA）',
    src: '',
    fields: 'req 体恒 null（V1 send）→ resp {list:[{id,orderId,state}]}（Master 同 6310 族）',
    usages: [
      {
        name: 'CMD_MASTER_ASK',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 8404,
    dir: 'C2S',
    note: 'Master 批量修待修（MASTER_MATCH_CURE_ALL_ARMYS_DATA）',
    src: '',
    fields: 'req {ids:非空字符串数组}（Master 同 6311 族）',
    usages: [
      {
        name: 'CMD_MASTER_CURE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 8405,
    dir: 'C2S',
    note: 'Master 加速在修（MASTER_MATCH_SPEED_CURE）',
    src: '',
    fields: 'req {ids,useGold:0|1} | {ids,itemId,num,useGold}（Master 同 6312 族）',
    usages: [
      {
        name: 'CMD_MASTER_SPEED',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 9055,
    dir: 'C2S',
    note: 'Legend 战场医院权威读（TEAM_LEGEND_ASK_HOSPITAL_DATA）',
    src: '',
    fields: 'req 体恒 null（V1 send）→ resp {list:[{id,orderId,state}]}（Legend 同 6310 族）',
    usages: [
      {
        name: 'CMD_LEGEND_ASK',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 9056,
    dir: 'C2S',
    note: 'Legend 批量修待修（TEAM_LEGEND_CURE_ALL_ARMYS_DATA）',
    src: '',
    fields: 'req {ids:非空字符串数组}（Legend 同 6311 族）',
    usages: [
      {
        name: 'CMD_LEGEND_CURE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 9057,
    dir: 'C2S',
    note: 'Legend 加速在修（TEAM_LEGEND_SPEED_CURE）',
    src: '',
    fields: 'req {ids,useGold:0|1} | {ids,itemId,num,useGold}（Legend 同 6312 族）',
    usages: [
      {
        name: 'CMD_LEGEND_SPEED',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 9706,
    dir: 'C2S',
    note: '查广告月卡各槽位当日已领态（sendPBV2）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_WATCH_INFO',
        feat: 'ad-diamond',
        file: 'feats/player/ad-diamond/constants.js',
      },
      {
        name: 'CMD_GET_AD_MONTH_CARD_WATCH_INFO',
        feat: 'monthly-card',
        file: 'feats/player/monthly-card/constants.js',
      },
    ],
  },
  {
    cmd: 9707,
    dir: 'C2S',
    note: '领广告月卡指定槽位一次看广告奖励（sendPBV2）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_WATCH_REWARD',
        feat: 'ad-diamond',
        file: 'feats/player/ad-diamond/constants.js',
      },
    ],
  },
  {
    cmd: 9708,
    dir: 'C2S',
    note: '一次领取广告月卡当前全部 ready x2 奖励（sendPBV2；公开客户端源码）',
    src: 'game-source Script bundle: MonthCardController.getAdRewardAll',
    fields: 'req {}；resp data {adMonthCardWatchInfos,reward}',
    usages: [
      {
        name: 'CMD_GET_ALL_AD_MONTH_CARD_REWARD',
        feat: 'monthly-card',
        file: 'feats/player/monthly-card/constants.js',
      },
    ],
  },
  {
    cmd: 9884,
    dir: 'C2S',
    note: '领取每日特惠免费奖励（HERO_DAILY_EXCHANGE_GET_FREE_REWARD，空载荷）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_FREE_REWARD',
        feat: 'daily-deal',
        file: 'feats/player/daily-deal/constants.js',
      },
    ],
  },
  {
    cmd: 9952,
    dir: 'C2S',
    note: '战争之源攻击次数奖励领取（{attackCount:门槛}，1/3/5 三档真机实证）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_CLAIM_ATTACK_REWARD',
        feat: 'source-of-war',
        file: 'feats/player/source-of-war/constants.js',
      },
    ],
  },
  {
    cmd: 9956,
    dir: 'C2S',
    note: '查询当前战争之源 BOSS（旧 JSON send → {bossId,id,x,y,reason}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_BOSS_INFO_V2',
        feat: 'source-of-war',
        file: 'feats/player/source-of-war/constants.js',
      },
    ],
  },
  {
    cmd: 10120,
    dir: 'S2C',
    note: 'push 本地伤兵队列入队/改态（ORDER_QUEUES_BATCH_INFO）',
    src: '',
    fields:
      "push {orderQueues:[{id,orderId,type,state}]}（只取 type=治疗且 orderId≠'0'；state 0=待修）",
    usages: [
      {
        name: 'PUSH_ORDER_QUEUES',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 10130,
    dir: 'S2C',
    note: 'push 兽池单条变更（ENIGMA_BEAST_CHANGE，仅作唤醒）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_BEAST_CHANGE',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 10132,
    dir: 'S2C',
    note: 'push 整包 breedData（唤醒 + 培育每日配额唯一来源）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_BREEDING_CHANGE',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 10133,
    dir: 'S2C',
    note: 'push 别人家培育变更（仅作唤醒）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_OTHER_BREEDING',
        feat: 'beast-breed',
        file: 'feats/player/beast-breed/constants.js',
      },
    ],
  },
  {
    cmd: 10182,
    dir: 'S2C',
    note: 'push 本人塔对象整份（派建即 st=2，入塔转 st=3）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PUSH_TOWER',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 10452,
    dir: 'S2C',
    note: 'push 联盟记录增量（建塔/毁塔事件；1031 重拉 kick 源 + 新机械田即时并入活表）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PUSH_ALLIANCE_RECORD',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
      {
        name: 'PUSH_ALLIANCE_RECORD',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 10704,
    dir: 'S2C',
    note: 'push 每日任务全量（PUSH_DAILY_QUEST_ALL_INFO；登录/换日），只当唤醒，进度读 game-data 投影不解析载荷',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PUSH_DAILY_ALL',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 10720,
    dir: 'S2C',
    note: 'push 每日任务进度增量（PUSH_UPDATA_DAILY_REQUEST；实测多随采集行军到家），只当唤醒，进度读 game-data 投影',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PUSH_DAILY_UPDATE',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 10722,
    dir: 'S2C',
    note: 'push 制药完成（FORMULA_MAKE_COMPLETE，只当唤醒不解析载荷）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_MAKE',
        feat: 'potion-craft',
        file: 'feats/player/potion-craft/constants.js',
      },
    ],
  },
  {
    cmd: 10802,
    dir: 'S2C',
    note: 'push 难民营坐标（用求救信开营后回推 {x,y}，落点唯一来源非 906 搜索）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_FIND_REFUGEECAMP',
        feat: 'auto-hunt',
        file: 'feats/player/auto-hunt/constants.js',
      },
    ],
  },
  {
    cmd: 10906,
    dir: 'S2C',
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_HERO_INFO',
        feat: 'auto-farm',
        file: 'feats/player/auto-farm/constants.js',
      },
    ],
  },
  {
    cmd: 13006,
    dir: 'S2C',
    note: 'push 跨服战场医院队列入队（CSB_HOSPITAL_QUEUE_ADD）',
    src: '',
    fields: 'push {queues:[{id,st}]}（st 0=待修入队）',
    usages: [
      {
        name: 'PUSH_CROSS_QUEUE_ADD',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 20011,
    dir: 'S2C',
    note: '军级/VIP 每日免费礼包状态更新推送；仅用于刷新面板',
    src: '公开 H5 源码：VIP_FREE_REWARD_UPDATE',
    fields: '',
    usages: [
      {
        name: 'PUSH_VIP_FREE_REWARD_UPDATE',
        feat: 'vip-daily-gift',
        file: 'feats/player/vip-daily-gift/constants.js',
      },
    ],
  },
  {
    cmd: 20013,
    dir: 'S2C',
    note: 'push 雷达单任务状态变化（载荷即事件对象）',
    src: '',
    fields: 'push 载荷即单事件对象（含 id+taskId，isTaskEvent 判据）',
    usages: [
      {
        name: 'PUSH_STATUS_CHANGE',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 20015,
    dir: 'S2C',
    note: 'push 雷达任务池新增（{optionType,events:[]}）',
    src: '',
    fields: 'push {optionType,events:[]}',
    usages: [
      {
        name: 'PUSH_ADD_ONE_TASK',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 20016,
    dir: 'S2C',
    note: 'push 雷达标量数据变化（taskPoolSurplusNum 等）',
    src: '',
    fields: 'push 标量数据（taskPoolSurplusNum 等）',
    usages: [
      {
        name: 'PUSH_OTHER_DATA',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 20021,
    dir: 'S2C',
    note: 'push 雷达信号功率与干扰攻击标记（{sign,deBeginTime}；防御闸触发源之一）',
    src: '',
    fields: 'push {sign,deBeginTime}（防御闸触发源之一）',
    usages: [
      {
        name: 'PUSH_SIGN',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 20025,
    dir: 'S2C',
    note: 'push 雷达环上任务状态变化（载荷即事件对象）',
    src: '',
    fields: 'push 载荷即单事件对象（环上任务，同 20013）',
    usages: [
      {
        name: 'PUSH_RING_CHANGE',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 20026,
    dir: 'S2C',
    note: 'push 雷达每日链推进（{optionType,events:[]}）',
    src: '',
    fields: 'push {optionType,events:[]}（每日链推进）',
    usages: [
      {
        name: 'PUSH_DAYGROUP_CHANGE',
        feat: 'radar-task',
        file: 'feats/player/radar-task/constants.js',
      },
    ],
  },
  {
    cmd: 20032,
    dir: 'S2C',
    note: '单台机甲变更推送（{data:{mechaId,cureCd,marching,level,skinId,armyType,exp},isDelete}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_MECHA_ONE_CHANGE',
        feat: 'mecha-dock',
        file: 'feats/player/mecha-dock/constants.js',
      },
    ],
  },
  {
    cmd: 20033,
    dir: 'S2C',
    note: '单台机甲部件变更推送（载荷不解析，收到即全量刷新）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_MECHA_PART_CHANGE',
        feat: 'mecha-dock',
        file: 'feats/player/mecha-dock/constants.js',
      },
    ],
  },
  {
    cmd: 20059,
    dir: 'S2C',
    note: '机甲特殊技能次数推送（{skills:[{skillId,useCount}]}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_MECHA_SKILL_INFOS',
        feat: 'mecha-dock',
        file: 'feats/player/mecha-dock/constants.js',
      },
    ],
  },
  {
    cmd: 21203,
    dir: 'S2C',
    note: 'push 无双医院队列变化（只当唤醒，载荷不入状态）',
    src: '',
    fields: 'push 只当唤醒，载荷不入状态（无双医院队列变化）',
    usages: [
      {
        name: 'PUSH_AVA_HOSPITAL_CHANGE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 21211,
    dir: 'S2C',
    note: 'push TM 战场医院队列变化',
    src: '',
    fields: 'push 只当唤醒，载荷不入状态（TM 医院队列变化）',
    usages: [
      {
        name: 'PUSH_TM_HOSPITAL_CHANGE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 21351,
    dir: 'S2C',
    note: 'push 矿洞单矿变更全量快照（7416/7417/7419/7418/7420 后推对应单矿）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_MINE_CAVE_CHANGE',
        feat: 'mine-cave',
        file: 'feats/player/mine-cave/constants.js',
      },
    ],
  },
  {
    cmd: 21465,
    dir: 'S2C',
    note: 'push Master 战场医院队列变化',
    src: '',
    fields: 'push 只当唤醒，载荷不入状态（Master 医院队列变化）',
    usages: [
      {
        name: 'PUSH_MASTER_HOSPITAL_CHANGE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 21551,
    dir: 'S2C',
    note: 'push 卡车拦截次数/刷新变化（结构同 6486）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_REFRESH_PUSH',
        feat: 'truck-intercept',
        file: 'feats/player/truck-intercept/constants.js',
      },
    ],
  },
  {
    cmd: 21562,
    dir: 'S2C',
    note: 'push Legend 战场医院队列变化（成员名无 CAB 段但指向同族 handler）',
    src: '',
    fields: 'push 只当唤醒，载荷不入状态（Legend 医院队列变化）',
    usages: [
      {
        name: 'PUSH_LEGEND_HOSPITAL_CHANGE',
        feat: 'quick-repair',
        file: 'feats/player/quick-repair/constants.js',
      },
    ],
  },
  {
    cmd: 21923,
    dir: 'S2C',
    note: 'push 战争之源今日攻打次数更新（只 updateAttackBossCnt，不带已领列表）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_SOW_ATTACK_COUNT_UPDATE',
        feat: 'source-of-war',
        file: 'feats/player/source-of-war/constants.js',
      },
    ],
  },
  {
    cmd: 21924,
    dir: 'S2C',
    note: 'push 战争之源每日重置/登录全量（覆写 attackCount + claimedAttackCountRewardList）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_SOW_DAY_RESET',
        feat: 'source-of-war',
        file: 'feats/player/source-of-war/constants.js',
      },
    ],
  },
];
