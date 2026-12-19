// 协议注册表 · battle 域 —— 机械抽取 + 人工标注（dir/note/src/fields 重跑保留，usages 重跑重建）。
// 生成：node scripts/protocol/extract.mjs；闸门：tests/protocol-registry.test.js（npm test）。
// 条目键 = 协议号；名字是 feat 局部别名（同名异号是局部命名，非漂移）。src 为人工标注的出处说明，渐进补充。
export default [
  {
    cmd: 101,
    dir: null,
    note: '训练单兵下单（{id,x,y} → {building}；curProductNum=0 即免费额度即时完成）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_BUILD_ORDER',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 137,
    dir: 'C2S',
    note: '单座驻兵仓容量 {buildId} → {latticeNum, addLatticeNum, …}（latticeNum=总格，占用按 UserData.Armys 的 WarehouseId 计数）',
    src: '逆向源码 subpack2/BagBatchPutArmy.batchPutDownArmys 放置前逐仓查询；WareHouseNPanel 容量展示同源',
    fields: 'req {buildId} → resp {latticeNum, addLatticeNum}',
    usages: [
      {
        name: 'CMD_GET_WAREHOUSE_INFO',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 163,
    dir: null,
    note: '按营地整批训练加速：道具 {buildingIds,items:[{itemId,itemCount}]} / 金币 {buildingIds,isUseGold:1}',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_TRAIN_SPEED_BY_BUILDS',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 205,
    dir: null,
    note: '同规格批量合兵 {armyIds}（单批 ≤50，服务器两两配对，无目标字段）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_ARMY_BATCH_MERGE',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 207,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_ARMY_CANCEL_PRODUCE',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 218,
    dir: 'C2S',
    note: '仓库内同规格逐对合兵（WarehouseId 下 delId 被消耗、targetId 升阶保留；资格 CanBattle=State0 且 March0，与仓库内外无关）。批量版另有 219 按仓库 / 224 按兵种全合',
    src: '逆向源码 WareHouseNPanelCell.onFMessage_MVC_WareHouseCell_Move → SUBPACK_WARE_HOUSE{name:"ARMY_WAREHOUSE_MERGE",args:[WarehouseId,Id,targetId]}；WareHouseController.ARMY_WAREHOUSE_MERGE',
    fields: 'req {buildId,delId,targetId} → resp {res:"suc",armyId,targetId}',
    usages: [
      {
        name: 'CMD_ARMY_WAREHOUSE_MERGE',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 222,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_ASSISTANCE_DATA',
        feat: 'quick-attack',
        file: 'feats/battle/quick-attack/constants.js',
      },
    ],
  },
  {
    cmd: 232,
    dir: 'C2S',
    note: '兵卡批量放置 {armyId,num,posList}：num=总数，posList 仅地图锚点；仓库优先下 num≤空位时 posList 为空、全部入库',
    src: '逆向源码 subpack2/BagBatchPutArmy.dealHaveWareHousePut/getFreePosForMilitaryUnit + dashcam 20261212（232/137/10203/10205）',
    fields: 'req {armyId,num,posList} → resp {armies:[…]}（实际落库实例；缺/空=未落成）',
    usages: [
      {
        name: 'CMD_BAG_ARMY_BATCH_PUT',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 244,
    dir: 'C2S',
    note: '一键治疗重伤（降级合成）：按军种全量，把该军种全部 State=1 重伤各降 1 级；无 ids/数量参数，客户端弹窗计数也只用于提示。必须走 sendPBV2，V1 send 会被服务器当坏包断链（dashcam 20261213）',
    src: '逆向源码 HospitalComponentNew.onClickDownBtn → NET.sendPBV2(NRequestIdV2.AUTO_DOWN_ALL_ARMY,{armyType})；可用闸 updateOneClickDownActive（DataConfig 45001004/45001005 等级与区服白名单 + FunctionOn(quick_downgrade_synthesis)）；回执字段对照 dashcam 20261207',
    fields:
      'req {armyType}（101/201/301，0=全部）→ resp {downInfos:[…]}（降级明细；HospitalComponentNew 忽略，世界地图回调只判 header.s）',
    usages: [
      {
        name: 'CMD_AUTO_DOWN_ALL_ARMY',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 855,
    dir: 'C2S',
    note: '切换本人城外观（USE_CASTLE_FACE，sendPBV2 {skinId,special}；special=UseSpecialCastleFace?1:0，普通穿戴传 0）。应答 {ret:0}，RT 49-128ms（7 样本中位 61）；同毫秒伴随 10905/10056 推送回写 UsingCastleFace 与联盟 buff',
    src: '报文实证 dashcam 20261126T011550-城皮切换；游侧调用方 CastleSkinChangeView（另有 DataConfig 133310 客户端换皮 CD）',
    fields: 'req {skinId,special} → resp {ret}',
    usages: [
      {
        name: 'CMD_USE_CASTLE_FACE',
        feat: 'quick-attack',
        file: 'feats/battle/quick-attack/skin-swap.js',
      },
    ],
  },
  {
    cmd: 910,
    dir: 'C2S',
    note: '开护盾（背包道具 isPurchase:0；拒 status=3+war_fever_003/kingdom_077）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PEACE_SHIELD',
        feat: 'auto-defense',
        file: 'feats/battle/auto-defense/constants.js',
      },
      {
        name: 'CMD_OPEN_SHIELD_ITEM',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 911,
    dir: 'C2S',
    note: '迁城到指定坐标（背包迁城卡，{itemId,amount:1,isPurchase:0,x,y}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_MOVE_CITY_POSITION',
        feat: 'auto-defense',
        file: 'feats/battle/auto-defense/constants.js',
      },
    ],
  },
  {
    cmd: 916,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_GET_MYWORLDCITY_SHIELD',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 1156,
    dir: null,
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_ALLIANCE_GET_A_BUILDING_INFO',
        feat: 'quick-attack',
        file: 'feats/battle/quick-attack/constants.js',
      },
    ],
  },
  {
    cmd: 4184,
    dir: 'C2S',
    note: '雷神特训开训（免费即时次数由服务端自动扣减；次数不足余量转慢队列）',
    src: 'subpack2/ThorArmyProductionController.productionArmy',
    fields: 'startGloriousWorldTraining{id,num}',
    usages: [
      {
        name: 'CMD_START_GLORIOUS_WORLD_TRAINING',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 4186,
    dir: 'C2S',
    note: '雷神特训钻石即时完成一批（有队列时服务端拒）',
    src: 'subpack2/ThorArmyProductionController.immediatelyProductionArmy',
    fields: 'immediatelyGloriousWorldTraining{id,num}',
    usages: [
      {
        name: 'CMD_IMMEDIATELY_GLORIOUS_WORLD_TRAINING',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 4187,
    dir: 'C2S',
    note: '雷神特训队列全量（含 changeInfo）',
    src: 'subpack2/ThorArmyProductionController.askThorArmyProductInfo',
    fields: 'getGloriousWorldTraining{list[],changeInfo[]}',
    usages: [
      {
        name: 'CMD_GET_GLORIOUS_WORLD_TRAINING',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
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
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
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
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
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
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 10167,
    dir: 'S2C',
    note: 'push 被攻击军队（来袭预警：{uid,attackState 1来袭/0结束,level,arrivalTime,marchId}）',
    src: '',
    fields: '',
    usages: [
      {
        name: 'CMD_PUSH_ATTACK_ARMIES',
        feat: 'auto-defense',
        file: 'feats/battle/auto-defense/constants.js',
      },
    ],
  },
  {
    cmd: 10172,
    dir: 'S2C',
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_USER_SHIELD',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 10460,
    dir: 'S2C',
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_STATE',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 11016,
    dir: 'S2C',
    note: '',
    src: '',
    fields: '',
    usages: [
      {
        name: 'PUSH_PRESET_MARCH_DATA',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
  {
    cmd: 11041,
    dir: 'S2C',
    note: '英雄技能次数（灵巧手臂 heroId=123 的免费即时次数观测源）',
    src: '推送',
    fields: 'all,use,heroId,type',
    usages: [
      {
        name: 'PUSH_HERO_SKILL_TIPS',
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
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
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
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
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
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
        feat: 'war-dock',
        file: 'feats/battle/war-dock/constants.js',
      },
    ],
  },
];
