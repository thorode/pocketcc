# feat · 战备坞机甲部分（feat id `warDock`；原「机甲坞」）

> 代码：[`src/feats/battle/war-dock/mecha/`](../src/feats/battle/war-dock/mecha/)（`index.js` 机甲内容控制器；`view.js` ShadowDOM 内联 HUD；协议号见同目录 [`../constants.js`](../src/feats/battle/war-dock/constants.js)）· ACL 只读面：[`src/core/acl/mecha.js`](../src/core/acl/mecha.js)、兵种面 [`src/core/acl/army.js`](../src/core/acl/army.js) · 面板：战斗设置 → **战备坞** · 形态：世界地图底部中央（原生快捷入口行上方）**内联坞槽排**（槽位配置驱动；开关即启用）。feat id（菜单 ID）为 `warDock`，配置存储键保留历史 `pocketcc.feat.mechaDock`；兵种内容与通用坞槽见 [feat-war-dock.md](feat-war-dock.md)。
> 报文实证：dashcam 录制（账号 14179309129759，母舰机体维修链路：5501 全量 / 20032 单机甲变更 / 20059 技能次数 / 5531 修理 req↔resp；出征链路：856 全量 / 10019 行军推送——armyInfoList 含机甲部队 504401×33）+ 游戏源码 `subpack2/RealMechaController` 逐行对拍。

---

## 0. 用法说明（先看这节）

**它做什么**：在世界地图（含天梯/盟决/征服者/无双各族战场）底部中央（游戏原生快捷入口行「机甲/签到/修理」上方）常驻一排**已拥有机甲**的圆形图标：

- **环语义**（用户定稿，环本身表达、不加数字）：损坏 → 维修**剩余时间比例**（橙红环随倒计时退行）；出征 → 当前**血量比例**（蓝环；口径 = 机甲部队 `armyNum / 出发数量`，用户实证「机甲数量即血量」；坞刚开/错过出发推送时按满环兜底）；可战 → 满环绿；不可战/未开放 → 灰环。
- **角标**（右上 20px）：出征蓝箭头 / 损坏可修金扳手 / 损坏无手段灰扳手；无可标内容时角标整体隐藏（`:empty` 不占位，不露空圈）。
- **图标**：`heroIcon.load(..., {retry:true})` 取 bundle 机甲贴图（SpriteFrame → dataURL **三级回退**：① DOM 源 → ② GL 帧缓冲直读（桌面 Chrome 的 PNG/RGBA 纹 理可用）→ ③ 引擎离屏渲染回读（移动端 ASTC/PKM 压缩纹理不能绑 FBO 直读，必须让 GPU 解码渲染进 RGBA RenderTexture 再 readPixels；根因与实证见文末变更记录 2026-12-08）。三条路径产物都过内容校验：全透明/整帧纯背景一律按失败回 ''，view 侧再由游离 `Image` 解码验证通过才把首字占位换成 `<img>`——坏图绝不顶掉文字。资源包晚就绪（未进过机库）时首载失败先露名字首字，tick 5s 退避补试（上限 120 次 ≈10 分钟，仍失败则保留首字占位）。
- **尺寸自适应**：图标直径 `--ms` 随视口宽收缩（`max(40, min(56, 视口宽×0.105))` px，CSS 的 disc 内缩/字号/角标尺寸全部按 `--ms` 比例派生）——小屏手机（414px 宽 → 43px、360px → 40px）不再用桌面档 56px 顶满，MuMu/平板 640px+ 维持 56px。
- **点击**：损坏机甲弹确认气泡——默认「自动择优」（只显示「将使用：X」，按面板配置的顺序（默认 城防 → 道具 → 圣杯 → 修理技能）取第一个可用项；用户拍板全自动，一次确认即发，被服务器明确拒绝时**自动降一级**换下一种，仅一次）；「手动选择」可展开四手段列表自行挑选（选定即契约，被拒不换）；**出征中**（state=4，含驻防/采集）→ 镜头定位双保险：①先 `nav.flyTo` 飞到按行军时刻**线性插值**出的队列当前格（任何图都生效，返程中也能跟随；驻防/采集/到达等状态取目标点 = 驻防点）；②新图再 `nav.flyMarch({marchId,marchType,forcus:true})` 原生聚焦（游戏自身聊天火车卡同款姿势）。旧图 `WorldMapTodoControllerReal` 的 todo switch **无 JUMP_TO_MARCH_CLICK 分支**（源码实证，调用被静默丢弃不抛错），故 `flyMarch` 严格判定新图系统、旧图直接回 `unavailable` 走插值兜底；其他状态只 toast 状态。
- **拖拽与三带吸附**：按住坞内任意位置拖动（位移 >4px 才算拖拽，不与图标点击冲突）；松手按坞中心落点归三带——左 1/3 吸附**贴左**（可贴死屏幕边）、右 1/3 吸附**贴右**、中间带贴**屏幕中线并向右微偏 16px**（避开小地图右上角，小屏两侧留白更均衡）；**贴边柔性折行**：折行宽度上限 edgeW = 坞中心到最近屏幕边距离×2 − 半个图标直径（提前量：坞离边还有半图标就开始收窄，不再拖到底才折；视口基准用 `documentElement.clientWidth` 不含滚动条，左右触发边距一致），每行图标连续递减（4 图标 3+1 → 2+2 → 1×N，拖拽中实时生效，**宽度走限速滑动**：max 540px/s 恒速 + 指数缓出，按 dt 积分；目标低于内容自然宽时直贴自然宽跳过不可见段——相邻折行间隔 ~117ms、整段 ~450ms 滑动收敛，位置仍即时跟指针；折行后坞缘恒定离边 14px），居中清空限制（46vw 横排）；位置以 `{anchor,leftGap,rightGap,bottomRatio,edgeW}` 保存（`leftGap`/`rightGap` = 坞边缘距屏幕边的像素，`bottomRatio` = 中心距底部比例），窗口缩放时**贴边的保持贴边、居中的保持居中**（按坞实际尺寸重算，整坞可见不裁剪），落盘键 `pocketcc.mechaDock.geom`，旧 `{dx}`/`{xRatio}` 存档自动归类迁移、缺 `edgeW` 默认单列。
- **原生浮层让位（遮挡自动隐藏）**：地图上打开任何游戏原生面板（邮件列表/活动/系统确认框等）时，堆整坞隐藏让位（气泡一并收起），面板关完自动恢复——战备坞是 ShadowDOM 固定层（z-index 2147483000），canvas 内面板天然压不住它。判据只看「有没有浮层在场」（`UIManager.DataPool` 非空 ∪ 加载中面板 ∪ fws 系统模态），与具体面板名无关；隐藏/恢复由游戏 UI 开闭事件即时驱动，1s tick 兜底重扫。
- **可配置**：面板「坞槽」清单（`slots`，同日可放机甲或兵种；类型优先添加、带图标选择器、行拖拽调序、每槽可启停/更换/移出）；旧「显示的机甲」白名单 `showIds` 已一次性迁移为机甲槽，空列表=用户显式配 0 槽（整坞隐藏）；最多 6 槽仅拦新增，读盘不截断存量。改完即时生效，无需重载。兵种槽语义见 [feat-war-dock.md](feat-war-dock.md)。
- **无双额外机甲**：游戏口径 `checkLegendTeamMechaExpired`（mechaId>=1e4 的主题机甲仅无双服展示）——无双小队给的额外机甲在无双服自动出现在坞与面板选项中，普通服不列。

**怎么开**：扩展面板 → 左 TAB「战斗设置」→ 「战备坞」开关。开关后**留在世界地图即生效**，无需重载。

**灰度建议**：先在基地世界图确认图标排出现、状态环正确（对照游戏机库）；再手动损坏一台低阶机甲试 5531 修理技能线；城防/圣杯/道具三线各自小额验证一次（三线按源码组装、录制无样本，见 §7）。

---

## 1. 协议清单

| cmd   | 名称                              | 方向 / 形态                       | req 形态                                                | resp / push 关键载荷                                                        | 本 feat           |
| ----- | --------------------------------- | --------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------- |
| 5501  | `MECHA_GET_ALL`                   | C2S · V1 JSON                     | `{}`                                                    | `{mechas[]}` 全量                                                           | 首拉 + 30s 对账   |
| 856   | `GET_ALL_MY_MARCH_INFO`           | C2S · V1 JSON                     | `{}`                                                    | `{marches:[{marchInfo,armyInfoList:[{armyId,armyNum,...}]}]}`               | 出征血量播种/对账 |
| 10019 | push `USER_MARCH_INFO`            | S2C 推送                          | —                                                       | 同 856 单条 `{marchInfo,armyInfoList,...}`（全状态推：出发/到达/返程/到家） | 血量账本实时更新  |
| 20032 | push `PUSH_ONE_MECHA_CHANGE`      | S2C 推送                          | —                                                       | `{data:{mechaId,cureCd,marching,level,skinId,armyType,exp},isDelete}`       | 到达即全量刷新    |
| 20033 | push `PUSH_ONE_MECHA_PART_CHANGE` | S2C 推送                          | —                                                       | 载荷不解析                                                                  | 到达即全量刷新    |
| 20059 | push `MECHA_SPECIAL_SKILL_INFOS`  | S2C 推送                          | —                                                       | `{skills:[{skillId,useCount}]}`                                             | 到达即全量刷新    |
| 5531  | `MECHA_USE_SPECIAL_SKILL`         | C2S · PBV2                        | `{skillId,targetMechaId}`                               | `{skill:{skillId,useCount}}`（Real 收到后回写 `specialSkillInfo`）          | 修理技能（手段①） |
| 1753  | `USE_CITY_SKILL`                  | C2S · V1 JSON                     | `{skinId,mechaId}`（skinId=`DataConfig 6000086`）       | 成功后游戏把 `resp.d` 交 `UserData.updateCitySkillData`                     | 城防维修（手段②） |
| 7585  | `CROSS_TREASURE_GRAIL_CURE_MECHA` | C2S · PBV1（`protocol:'sendPB'`） | `{header:{},crossTreasureGrailCureMecha:{mechaSpecId}}` | 成功判 `pbAck.header.s===0`                                                 | 圣杯修复（手段③） |
| 815   | `ITEM_USE`                        | C2S · V1 JSON                     | `{itemid,amount:1,param:String(mechaId)}`               | `{itemId,amount}`=使用后剩余持有                                            | 维修道具（手段④） |

源码锚点：`subpack2/RealMechaController`（getMyMechaList / getMechaStateByMecha / getMechaRepairSkillList / getMechaRepairItemCfgList / getFullPathByMechaIdAndType / useMechaRepairSkill / getGrailSkillFixMechaNum）、`subpack2/MechaMainPanel.repairBtnClick`（四手段组装）、`Script/ItemUtils.useItem`（815 param 语义）、`Script/MechaController`（门面类 + MechaState/MechaResType 枚举）、`Script/RequestId`/`NRequestId`/`NRequestIdV2`（号段）、`Script/GameDefine.ItemType`（维修道具枚举）。

**通道差异**：5531 走原生 `useMechaRepairSkill(skillId, targetMechaId, cb)`（内部 `sendPBV2`）——不直发协议，保证游戏实例 `specialSkillInfo` 同步；其余三条走 `net.sendGuarded`。`sendGuarded` 永不 reject（发不出去返回哨兵码）。

---

## 2. 判据（只读，ACL `core/acl/mecha.js`）

- **列表来源两级**：优先 `MechaController.getInstance().getMyMechaList(-1, false)`（不做主题段过滤，由本层按游戏口径处理）；subpack2 **Real 未接管时 `getInstance()` 恒 null**（门面类在 Script 核心包、实例由 subpack2 载入后接管，没进过机库的页面生命周期内可能一直 null）→ 用 `UserData.MechaList`/`MechaPartList` + `Mecha`/`Mecha_part` 表**本地复刻**同一判定。两级都过滤母舰 1008。
- **主题机甲（>=1e4，含无双小队额外机甲）——游戏口径 `checkLegendTeamMechaExpired`**（LegendTeamController 源码实证）：`!(mechaId<1e4 || CrossUtils.isTeamLegendServer())`，即 mechaId>=1e4 的机甲**仅无双服（tmServerType===8）展示**，普通服即使数据存在也跳过（城市军队/预编队/防守列表同款过滤）。ACL `themeExpired()` 逐字复刻，CrossUtils 缺失/抛错时保守回 false（按普通服处理）；无双服开启后额外机甲自动进坞与面板选项。
- **面板白名单**：`showIds` 多选（选项为 ACL 当前列表，与坞内同源）；空 = 全部显示，非空 = 只投影所选、按勾选顺序排列；`configure()` 即时生效。
- **自动维修手段配置**：`autoOrder`（sortlist，行=城防/道具/圣杯/修理技能，勾选参与 + 拖拽/↑↓ 排序，`all` 补新手段）+ `autoOff`（不参与自动的 kind 集合）；`configure()` 归一后同时驱动自动首选（view）与降级候选链（index）。
- **六态判定**（复刻 `getMechaStateByMecha`，逐行对拍）：`mechaId<1e4` 时校验安装部件——已安装且 `isBad===0` 的位置集合需满足数量 ≥ `Mecha.min_num` 且覆盖 `need_pos` 全部位置，否则 `CannotFight(2)`；`1008` 母舰恒 `CannotFight`；`marching` → `Marching(4)`；`cureCd > ServerTime` → `Damage(5)`；否则 `CanFight(3)`。原生实例可用时**以原生判定为准**（本地只作兜底）。
- **部件归组**：`UserData.MechaPartList` 按 `Mecha_part.set_id===mechaId` 归组到 `position`，同 position 去重、已安装优先进 Map（同 getMyMechaList 的 installPartList 构建语义）。
- **图标路径**：`image/mecha/<model>_icon_big`（getFullPathByMechaIdAndType 的 BigIcon 分支；`Mecha.model_name`，`Mecha_skin.skin_model_name` 有值时覆盖）。**不用 `_icon_small_fix|unfix`**——2026-12-07 真机探针实证：主 bundle `image/mecha/` 227 项无该系列（游戏代码亦无调用方），`_icon_big` 全部可载（126×136～130×158 立绘，圆形 disc `object-fit:cover` 裁切）；损坏态靠灰度滤镜区分不切图。经 `heroIcon.load(path, cb, {retry:true})` 取 bundle dataURL（失败不落 heroIcon 失败缓存），失败保留名字首字占位并由 tick 退避补试（5s/次，上限 120 次，每台首败 warn 日志带 path）。
- **损伤总时长（环分母）学习**：观察到「非损坏 → 损坏」转变时 `ringTotal = cureCd - now`（cureCd 是服务器落定的到点时刻，差值即本次维修总长，>5s 才采信）；首见即已损坏用剩余当总（不假装满环）；无观察兜底 600s。学习值**跨 pause 保留**（损坏周期不因停启而变）。
- **出征血量账本**（用户口径：机甲数量即血量）：机甲随军出征时在行军 `armyInfoList` 里就是一个 `armyId` 条目——ARMY 表 `mecha_id` 非空即机甲部队（如 504401，`RealMarchStorageController` 同源判定）；`armyNum` = 机甲数量 = **血量**。分母 = 同一 `marchId` 首次观察到的 `armyNum`（10019 出发推送最先到；坞后开则首见值当满，与损坏环首见策略一致），分子 = 最新 `armyNum`（同 march 同机甲多条目按 `armyDbIds` 求和）。账本 `marchHp[mechaId] = {marchId,marchType,tx,ty,bx,by,st,startAt,arriveAt,retStart,retArrive,cur,full}`（取自 marchInfo：`marchType` 供 `flyMarch`；`target.tx,ty`/`begin.bx,by` 与 `state`/`marchStartTime`/`marchArrive`/`returnStartTime`/`returnArriveTime` 供点击定位插值——10019 部分行拼写为 `returnArrriveTime`（三个 r，报文实证）已兼容），机甲 `state===4` 时环画 `cur/full`；856 快照已不含该 march 或 10019 到家（state=4）即摘除。
- **维修资源面**（`repairers()`，口径同 MechaMainPanel 组装 UseObjectPanel 的四组数据）：
  - 修理技能 = `getMechaRepairSkillList()`：`Mecha_skill` 表 `effect_buff_type==='4' && effect==='1'`，`times = max(0, para - useCount)`；**依赖 Real 实例，缺失降级为空**（技能归属部件的 buff/芯片，无法本地复刻）。
  - 城防 = `DataConfig 6000086` 的 skinId + `UserData.MyCastleFace[skinId]` 存在且 `endTime===-1 || endTime>ServerTime`。
  - 圣杯 = `CSHuntController.getInstance().getGrailSkillFixMechaNum()`（cross_treasure_grail 表 skill_type===3 时 `max(0, skill_para - skillUseNum)`；子包未加载恒 0）。
  - 道具 = `getMechaRepairItemCfgList()`（源码七来源 concat 且**无 try/catch**，控制器栈不齐会抛）→ 抛错或无结果时按 `ITEM.type ∈ {4014,199,188,4020,165}` 宽列兜底，只返回持有量 >0。

---

## 3. 维修四手段（自动择优确认气泡 → 发送前权威复核）

用户拍板「全自动」：点击损坏机甲弹确认气泡，默认只显示「将使用：X」（X = 优先级链里第一个可用手段），一次「确认维修」即发；「手动选择」展开四手段列表（不可用置灰保留可见，让用户知道路径存在但当前缺资源）。

**顺序与参与项可在面板配置**（`sortlist` 字段 `autoOrder` + `autoOff`，用户拍板「修复技能得在配置留个菜单，让玩家可以选择和排序」）：

- 面板「自动维修手段（越靠上越优先）」逐行 = 四手段，勾选 = 允许自动使用（不勾选手动列表仍可选），拖手柄或 ↑↓ 调优先级；
- 存储：`autoOrder` = 顺序数组（含全部 kind，`all` 补齐新手段）、`autoOff` = 不参与自动的 kind 集合；`normAutoOrder/normAutoOff` 归一脏数据；
- 运行时：`configure` 归一存模块态，`autoCandidates` 与 view 的 `pickAutoOption` 同序消费——所有手段都不勾选时自动气泡退手动列表。

**默认自动优先级**（`AUTO_KIND_DEFAULT_ORDER`，可再生优先，view/index 两文件同序；面板可改）：

1. `castle` 城防技能（每日限次 + CD，可再生）；
2. `item` 维修道具（可囤积）；
3. `grail` 圣杯修复（跨服夺宝期额度：`cross_treasure_grail` 表 `skill_type=3` 的圣杯 `skill_para=5`，每只 5 次，**不按天恢复**）；
4. `skill` 修理技能（`Mecha_skill` 修理类全游戏仅 106006/107001 两条，各 1 次，齐套一次性，兜底）。

**被拒处理（用户拍板「降级一次」）**：

- 仅当服务器**明确拒绝**（resp `code>0`，如 CD 中/今日次数满）时降一级换下一可用手段重发，最多一次（`AUTO_FAILOVER_MAX=1`）；
- `code<=0`（未发出/超时/在途，`sendGuarded` 哨兵）**不降级**——请求可能已生效，换手段有重复消耗风险，只 toast「请求未确认」；
- 降级前先 `reread(mechaId)` 复核目标仍损坏（已修好/已消失则停）；
- 手动选择（`mode='manual'`）即契约：被拒不自动换手段。

发送前统一复核与单飞：

1. `sending[kind]` 单飞（同手段在途不重发，toast 提示）；
2. **发送前 `reread(mechaId)` 权威复核**：重读投影，已不损坏/已消失则不发（防气泡停留期间状态已变、误烧珍贵资源）；
3. 按 kind 分派发送（各 send 函数返回 `Promise<{ok,code,reason?}>`，不再各自 toast）；成功 → toast「X已使用」+ `refresh()` + 2s/6s 补刷（推送可能晚于应答）；被拒 → 日志带 code/reason。

| 手段 | kind     | 发送路径                                                                      | 收口                                                                                                  |
| ---- | -------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 技能 | `skill`  | 原生 `useMechaRepairSkill(skillId, mechaId, cb)`（内部 5531 PBV2）            | 原生回调**仅成功时触发**；4s 超时按「已发送」收口（不确定态不降级）；`ctx.on.resp(5531)` 清单飞并刷新 |
| 城防 | `castle` | `sendGuarded(1753, {skinId, mechaId})`                                        | resp code===0 → ok；拒 → 返 `{ok:false,code}` 由上层决定是否降级                                      |
| 圣杯 | `grail`  | `sendGuarded(7585, {header,crossTreasureGrailCureMecha}) + protocol:'sendPB'` | 成功即本地扣减 1 次（控制器读数未到前先降）；读数变化清零覆盖                                         |
| 道具 | `item`   | `sendGuarded(815, {itemid, amount:1, param:String(mechaId)})`                 | `amount` 固定 1（同 ItemUtils.useItem 单件使用语义）；返 `{ok,code}`                                  |

**圣杯本地扣减**：`grailSpent`/`grailBase` 一对——控制器读数未变则按本地已用次数降显示；读数一变（服务端数据到）即清覆盖。防「刚用完还显示旧次数、重复点」。

---

## 4. 调度

- **原生浮层让位（遮挡同步）**：`OpenUIEvent` 到达即隐藏坞（事件先于 ShowUI 派发，不等面板加载完；此时 DataPool 尚未落位，直接按「即将遮挡」处理），`CloseUIEvent`（LastCloseUI 拆除面板、DataPool 已清后派发）重扫决定恢复；1s tick 每拍全量重扫兜底（预制体加载失败删除 LoadingPanel 不派事件、丢事件、系统模态自愈）。判据 ACL `ui.covered()`：`UIManager.DataPool` 任一非空（全屏弹窗把底下面板压成 opacity=0 时仍算在场；世界主 UI 是 `WorldMainUINode` 组件直接赋值、不在 DataPool，故不会误判常驻）∪ `LoadingPanel` 加载中（提前让位防闪露）∪ `MsgBox.isMsgBoxShowing()`（fws 系统模态，不入 DataPool，UIManagerImpl.currUIHasUpperUI 同款判据）。隐藏期间跳过自然宽实测与重摆（display:none 下实测恒 0 会污染缓存），恢复时补测自然宽 + 清锚点缓存后重摆。
- **推送即事实**：20032/20033/20059 到达 → `refresh()` 全量重读（载荷不解析——单条 patch 与全量重读成本同量级，全量读更不易与本地复刻判定分叉）。
- **30s 兜底对账**：1s `ctx.setInterval(tick)` 每拍重画环比例/角标/气泡剩余；`Date.now() - lastRefreshMs >= 30000` 时先 `pullMarches()`（856）再全量刷新（丢推时两个环都不会停住）。`tick` 只改 SVG `stroke-dashoffset` 与角标，不重建 DOM（环/角标/标题均脏检查，值未变不写；视口未变不重摆）。
- **首拉** `pullAll()`：`5501` `gate:false` 裸发一次（登录包已给 MechaList，这里补「页内错过推送」窗口；应答落地由游戏自己的接收器处理，feat 仅借 `ctx.on.resp(5501)` 触发刷新）；`pullMarches()` 同理裸发 856，应答经 `ctx.on.resp(856)` 落 `ingestMarchSnapshot`（快照已不含的 march 摘账）。
- **锚点（三带吸附 + 贴边柔性折行）**：dock 几何 = `{anchor,leftGap,rightGap,bottomRatio,edgeW}`——水平按坞中心落点归三带：左 1/3 → `anchor:'left'`（`leftGap` = 坞左缘距屏幕左边距，可 0 贴死边）、右 1/3 → `anchor:'right'`（`rightGap` 同理）、中间带贴屏幕中线 + 右微偏（`CENTER_OFFSET_PX`=16px，避开小地图右上角）；`bottomRatio` = 中心距底部比例（默认 42% ≈ 垂直 58%——坞底边约在 60.5% 处，紧贴原生快捷入口行「机甲/签到/修理」上沿，不遮挡游戏自带按钮）。**一律按坞实际尺寸（`getBoundingClientRect`）换算偏移**：贴边即坞缘=视口边（不再留固定 80px 空边），整坞始终可见；resize 重摆时贴边的保持贴边、居中的保持居中、竖直保持距底部比例（`lastAnchor` 防每拍重排）；resize 事件合并到单 rAF、视口未变直接跳过，重摆**直接贴合目标宽不播折行滑动**（滑动只保留拖拽与停靠收尾）。**贴边柔性折行**：`edgeW` = 落点中心到最近屏幕边的距离×2 − 半图标直径（`mechaSize/2` 提前量，clamp 单图标宽～46vw），`placeDock` 用它作 inline `max-width`——拖拽中按 `drag.cx` 实时重算（拖得越靠边每行越少），**宽度变化经限速滑动**（`kickWidthAnim`/`stepWidthAnim`：恒速上限 540px/s + 指数缓出 K=20/s、按 dt 积分不按帧；目标低于内容自然宽时 `animW` 直贴自然宽跳过不可见段，差<0.5px 贴齐停帧；destroy 时 cancelAnimationFrame）——级联折行相邻间隔 ~117ms、整段 ~450ms 滑到目标，不再瞬跳；停靠后贴边用存档 `edgeW`、居中回 46vw；视口基准统一 `viewport()`（`documentElement.clientWidth/Height` 不含滚动条——`innerWidth` 含滚动条宽度会被右侧多算导致左右触发边距不一致）；`classifyGeom` 用 `naturalWidth()`（临时清 maxWidth 实测）修正 `leftGap/rightGap` 使落脚点不跳。**可拖拽**（>4px 阈值区分点击，move/up 挂 window 级、**不 setPointerCapture**——捕获会把 pointerup 目标重定向到坞、吞掉图标 click）：拖拽中水平跟指针、松手归类吸附并落盘 `pocketcc.mechaDock.geom`；旧 `{dx}`/`{xRatio}` 存档在 `clampGeom` 自动归类迁移（缺 `edgeW` 默认单列，宽度=当前图标直径）；气泡锚在 dock 右侧并 clamp 进视口。
- **暂停**：`pause` 销毁视图、清发送单飞与投影缓存；损坏总时长学习值/上拍状态保留（resume 后环不跳变）。

---

## 5. 生命周期与合规

- reactor spec：`kinds:['homeland','cross']`（组名展开覆盖全部跨服战场：kvk/sphere/cross 各族含无双/天梯/盟决）、`places:['world']`——**秘境（kind=pab）由 world 门控的秘境隔离统一拦**（kinds 不含字面量 `pab` 即不进）；战斗演出/大本营不显示。
- `symbols:['dataCenter','tableManager','localManager','mechaController']`；`mechaController` 为宽松探测（README 语义：类存在即可），实例缺失走本地兜底不整页下线。
- **红线**：全部只读 + 发包。唯一「写」是借用原生 `useMechaRepairSkill` 发包（游戏自身回调回写 `specialSkillInfo`，不碰其他本地数据）；不调 `OpenUI`/`Delete`/`Update*`。
- 视图隔离：ShadowDOM + `all:initial` 固定层（z-index 2147483000，低于快捷攻击 2147483644），不污染游戏样式；`host` 挂在 `document.body`，`destroy` 整棵移除。原生浮层在场时 `host` 整坞 `display:none` 让位（`ui.covered()` 只读查询 + 游戏 UI 开闭事件，不改游戏任何状态）。

---

## 6. 日志

`createLog('MECHA_DOCK')`，全程英文 message：

- `info` = 生命周期（started/paused）+ 维修成功/业务拒绝（带 code/reason）；
- `warn` = 真异常（发送失败、skill 不可用需先开机库）；
- `debug` = 复核拦截（mecha not damaged anymore）等循环态跳过。

---

## 7. 验证与未实证项（诚实边界）

**已验证**：

- `npm run build`（esbuild 六入口）/ `npm run lint`（0 error，新增文件零告警）/ `npm run arch`（depcruise 356 模块 + 体积 + slice-fns）/ `npm run test`（1502/1502，含协议注册表收录本 feat 8 个常量）全绿。
- 协议注册表：`scripts/protocol/extract.mjs` 增量合并（5501/5531/7585/20032/20033/20059 新条目 + 1753/815 新 usage），dir/note 已人工标注。

**未实证（按源码组装，实录无样本，用户已知）**：

1. **出征血量账本已有数据源（2026-12-07 增补）**：口径 = `armyNum` 比值（用户实证「机甲数量即血量」），10019 全状态推送 + 856 全量对账。**仍缺「被攻击后 armyNum 下降」的真人样本**（现有录制里 state=14 战斗样本未损兵）——环算法已就位，待一次真实战损录制对拍确认下降沿与分母稳定。
2. **城防/圣杯/道具三手段**：报文按 `MechaMainPanel.repairBtnClick` 逐键组装（皮肤 id 走 DataConfig、圣杯走 pbAck.header.s、道具同 ItemUtils.useItem），但无真人成功样本；首用若被拒，日志带 code 可定位。
3. **底部锚点校准**：坞默认按视口比例（居中/底部距 42%）锚定，依据用户截图（紧贴原生快捷入口行上沿）核对；若某类跨服图底部 UI 布局不同，可能要微调比例或手动拖拽，未逐图实机校准。
4. **Real 未接管场景**：本地兜底复刻虽逐行对拍，未与原生路径做同屏差分（进机库前后各看一次即可对照）。
5. **无双额外机甲（>=1e4）**：口径已按 `checkLegendTeamMechaExpired` 复刻（仅无双服展示），但**当前无无双小队实例，未实机验证**；无双开启后留意：额外机甲是否带 Mecha 表行（名字/图标路径）、状态判定、维修手段可用性，需一次无双服实机对拍（坞与机库同屏对照即可）。
6. **出征机甲点击定位（2026-12-08 重做，原版有缺陷）**：录制实证（uid 15596140531952，`dashcam-rec-20261208T003630`）点击后**零条 955（GET_MARCH_INFO_FOR_JUMP）请求**；源码实证旧图 `WorldMapTodoControllerReal.WorldMapEnterTodo` 的 switch 只有 POWER_RANK/MONSTER_SEARCH/WORLD_BUILD_BUILDING/MOVE_TO/WORLD_MAP_UI_HIDE/JUMP_TO_TILE_CLICK，**无 JUMP_TO_MARCH_CLICK(9) 分支且静默丢弃**——原版「flyMarch 成功即完事」在旧图等于没跳。新方案=插值 `flyTo` 先动镜头（任何图必动）+ 新图 `flyMarch` 原生聚焦（带游戏同款 `forcus:true`；新图判定与实例获取同源：`mapTodo()` 的 `src==='new'` 即子包 `NWorldMapTodoController.instance` 存在，拿到即处理者）。**待实机确认**：真实新图下 955 请求如期出现、镜头落到队列格；驻防/采集 march 类型覆盖未逐类实证。另注：机甲探索（MECHA_EXPLORE_* 基地建筑玩法）中的机甲可能 `marching=true` 但不在 856/10019 账本里，此时提示「行军信息未同步」属预期。

---

## 8. 变更记录

- **2026-12-09 地图缩放卡顿优化（用户反馈）**：用户报「加了机甲坞后页面在缩放时有点卡顿」，确认缩放指**游戏地图滚轮缩放**（相机级，不触发 `resize`）——该手势里坞内常态开销只有 1s tick 与环过渡：①`applyRing` 每拍无条件重写 `stroke-dashoffset`/`stroke`/class、对行军中/损坏机甲每拍重写 `badge.innerHTML`（重建 SVG）与 title，且每拍 `querySelector`——改节点缓存 badge 引用 + 脏检查（off/color/角标种类/标题），值未变不写；②tick 无条件 `placeDock`（每秒布局读）——加视口尺寸闸（`lastVp`）；③气泡剩余时间行改缓存引用（`popSubEl`）。同时收口 resize 路径：事件合并单 rAF + 视口未变跳过，重摆直接贴合折行目标宽（缩放手势期间不再跑限速滑动动画），`placeDock/applyDockPos/anchorLeft` 改为视口与坞尺寸各实测一次、复用传参，去掉一次 `dockSize` 重复读；destroy 取消 resize rAF。行为变化仅「窗口缩放时折行宽度瞬时贴合」（拖拽手感不变）。门禁 build 全绿；地图滚轮缩放手感待真机复验。
- **2026-12-08 自动维修手段面板可配置：选择 + 排序（用户拍板）**：用户提出「修复技能得在配置留个菜单，让玩家可以选择和排序」——面板新增 `sortlist` 字段 `autoOrder`（行 = 城防/道具/圣杯/修理技能；`checkable`+`offKey='autoOff'`：勾选 = 允许自动使用，拖手柄或 ↑↓ 调优先级；`all` 补齐新手段，defaults 默认全勾 + 默认序）。运行时消费：`configure` 经 `normAutoOrder/normAutoOff` 归一存模块态；`autoCandidates`（被拒降级链）与 `pickAutoOption`（自动首选）均按面板顺序、跳过未勾选项；view 由 `update({autoOrder,autoOff})` 每次 refresh 同步。全不勾选时自动气泡退手动列表（手动列表始终四手段可选）。门禁 build/lint/test/ui-snapshot 全绿。
- **2026-12-08 维修交互简化：自动择优 + 被拒降一级（用户拍板）**：用户提出「不想花精力选手段，只要选择是否修复」——确认气泡默认只显示「将使用：X」（按 城防→道具→圣杯→修理技能 取第一个可用），「确认维修」即发；「手动选择」展开原四手段列表（想细看时用，选定即契约不降级）。服务器明确拒绝（code>0）时自动降一级换下一可用手段重发，最多一次；code<=0（未发出/超时/在途）不降级，避免请求已生效时重复消耗。四手段实证补充：`cross_treasure_grail` 表 `skill_type=3` 的圣杯 `skill_para=5`（每只 5 次，非每日恢复）；修理技能全游戏仅 106006/107001 两条（各 1 次，齐套一次性）。
- **2026-12-08 居中带向右微偏（用户反馈）**：坞严格贴视口中线时，小屏上坞左缘紧贴小地图右上角（拖到顶部时尤其明显）。居中带定位改 `left = 视口宽/2 + CENTER_OFFSET_PX`（16px 右偏，三带归类与存档语义不变，`anchorLeft` 末尾仍 clamp 整坞在视口内）；左右贴边带不受影响。
- **2026-12-08 Android 图标黑圆根因修复 + 空图不顶文字 + 图标尺寸自适应（用户两报）**：用户报「小屏手机图标过大」+「图标不显示，且文字短暂出现后被黑色内容顶掉；PC 正常、仅 Android 黑」。①**根因**（引擎源码 + MuMu 实机取证）：`cc.macro.SUPPORT_TEXTURE_FORMATS` 含 `.astc/.pkm/.pvr`，`Texture2D._parseExt` 按平台选变体——MuMu 的 Adreno 640（GLES 3.2）走 ASTC 压缩纹理，PC Chrome 不支持 ASTC 走 PNG/RGBA；压缩纹理不能直接绑 FBO 回读（glCheckFramebuffer 通过但 readPixels 得全透明/全黑）⇒ 原 GL 直读路径在 Android 产出空 dataURL；又因 `trimCanvasToDataURL` 对「全透明/整帧纯背景」回整帧有效空图 ⇒ view `disc.innerHTML=''` 后挂空图 = 黑圆 + 文字消失。②**修复**：hero-icon 新增第三路径 `renderFrameToDataURL`——临时 Sprite 挂进场景 → `cc.Camera` 渲染进 1:1 RGBA RenderTexture（`initWithSize(w,h)`、透明清屏 `ClearFlags.COLOR`+`backgroundColor(0,0,0,0)`、`zoomRatio=visibleRect.height/h` 使 ortho 高度恰为 h（已取证 `_onAlignWithScreen`：有 targetTexture 时 t=visibleRect.height、orthoHeight=t/2/zoomRatio）、`rt.readPixels` 后行翻转 + 预乘 alpha 还原 + `renderer.device.setFrameBuffer(null)` 还回默认帧缓冲、finally 销毁临时节点/相机/RT）——与游戏自身 `ChangeColorUtil.captrueNode` 同款引擎用法；`frameToDataURL` 改为 DOM→GL→RT 三级回退（PC 不会踩到 RT）。`trimCanvasToDataURL` 扫不到内容像素（`maxX<0`）一律回 ''；view 侧 `loadIcon` 改「游离 `Image` 解码验证通过才替换首字占位」（nodes 存 `img/imgPath`，`retryIcon`/`update` 改引用判据；路径变更后仍会补试）。顺手修正 flipY 权威字段：读 `Texture2D._flipY`（引擎上传参数实证），`_image.flipY`（ImageBitmap 属性）仅作兜底。③**尺寸自适应**：`MECHA_SIZE_MAX=56 / MIN=40 / RATIO=0.105`，`mechaSize(vw)=max(40,min(56,vw×0.105))`，CSS 全改 `var(--ms,56px)` 派生（disc 内缩 10.7%、字号 32%、badge 35.7%）；`clipEdgeW`/`dragEdgeW` 提前量同步改半图标直径。④**实测**（MuMu Adreno 640/WebView 110，临时开 WebView 调试 + CDP 取证）：5 台机甲全部挂上真实立绘（像素取证：覆盖 51%~70%、72~120 种量化色、平均色各不相同），无黑圆；`--ms=56px`（640px 视口）。门禁 build/lint/test 全绿。
- **2026-12-08 原生浮层让位（邮件等面板打开时整坞隐藏）**：用户要求「只在地图展示；地图上打开其他浮层（如邮件列表）时机甲坞应被遮挡」。地图门控已由 `kinds:['homeland','cross'] × places:['world']` 天然满足（秘境由 pab 隔离拦）；本次补 DOM 层的主动让位——ShadowDOM 固定层无法被 canvas 内面板压住。判据来自逆向源码实证：`UIManagerImpl` 的 `DataPool[name]` 非空=面板已 ShowUI 未 Close（全屏弹窗把底下面板压成 opacity=0 仍算在场）；`LoadingPanel[name]` 真值=预制体加载中（即将盖上来）；`MsgBox.isMsgBoxShowing()`=fws 系统模态栈非空（不入 DataPool，`currUIHasUpperUI` 同款判据）；世界主 UI 是 `WorldMainUINode` 组件直接赋值、不在 DataPool（邮件链路 `btnMail.onClick → OpenUI(UIDataInfo.NMailGroupPanel)` 必过 DataPool）。实现：ACL `ui.covered()` 三源只读查询 + `SYM.uiEvents`（`OpenUIEvent`/`CloseUIEvent`，EventId 实证）事件驱动即时隐藏/恢复，1s tick 兜底重扫；`view.setCovered()` 隐藏时关气泡 + host `display:none`，恢复时补测自然宽（隐藏期间实测为 0 会污染缓存）并清锚点重摆。
- **2026-12-08 折行宽度滑动过渡（用户反馈两轮）**：折行宽度变化是瞬跳的，用户希望「滑动过去」的观感。第一版指数逼近（每帧消 30% 差值）前快后慢——可视收窄段仍挤在 ~150ms 内连跳，用户预演后反馈「效果不明显」。终版改**限速追随模型**：宽度目标与生效值分离，`stepWidthAnim` 按 dt 积分（不按帧，高刷屏同手感），指数逼近（K=20/s）负责缓出收尾、恒速上限 540px/s 负责滑动主体——可视收窄段匀速滑过 4→3+1→2+2→1×N 各阈值，相邻折行间隔 ~117ms、整段 ~450ms；另加**自然宽穿透**：目标低于内容自然宽时 `animW` 直接从大侧贴到自然宽（该段 maxWidth 被内容宽盖住、渲染不变），避免限速先在不可见段白跑造成松手后延迟 ~900ms 才起滑的缺陷。拖拽位置仍即时跟指针（只有宽度滑动）；`destroy` 时 cancelAnimationFrame 防泄漏。验证：`.reviewtmp/dock-anim` 独立预览页（桩掉 hero-icon/log，复用真实 view.js）+ 浏览器脚本化拖拽逐帧采样，60fps 轨迹仿真收窄 3+1@17ms / 2+2@150ms / 1×4@283ms / 收敛@450ms。
- **2026-12-08 贴边折行左右不对称修复（用户反馈）**：用户实测「左边贴边才折行、右边有距离就折行，右边手感更好」。两个偏差源：①视口基准 `window.innerWidth` 含滚动条宽度，右侧距离被多算→右侧提前折行；统一改 `viewport()`（`documentElement.clientWidth/Height`，即 left/top 的布局基准）。②公式无提前量，两侧都要拖到坞贴边才折；`dragEdgeW` 改为 `2×距离 − 28px`（`EDGE_BIAS`=半图标），折行在坞缘距边 ~14px 时就开始，左右同公式。
- **2026-12-08 图标点击失效根因修复（pointer capture 吞 click）+ 行军账本补强**：①坞内所有图标点击（维修气泡/出征定位）在拖拽功能加入后全部失效——根因 `pointerdown` 无条件 `setPointerCapture(dockEl)`，捕获把 `pointerup` 目标重定向到坞自身，随后合成 `click` 的目标变为坞（而非图标 button），图标 click 监听不触发且零日志；修复=去掉 pointerdown 捕获，拖拽期间 `pointermove/pointerup/pointercancel` 改挂 window 级（移出坞外也不丢），未拖拽时行为等同普通点击、`mousedown→click` 原样派发图标；②`marcchId`（三个 c）拼写兼容——10019 的 state=3/4 推送用该拼写，此前整条被丢弃（返程位置不更新、到家摘账延迟最长 30s）；③点击非出征机甲补 `mecha click idle` info 日志（带 state/marching/账本，消除「点了无记录」盲区）。证据：01:09/01:18 两场录制点击后坞日志零 march focus 记录 + 坞出征视觉与点击判定同源（`state===4`），证明 click 未到达任何分支。
- **2026-12-08 贴边折行修复 + 点击定位重做（用户两点）**：①左贴边不折行——根因 `position:fixed` 只设 `left` 时按 shrink-to-fit 布局，可用宽度=视口宽−left（transform 不参与布局），贴右被挤窄多折行、贴左不折行；`.dock` 加 `width:max-content`，折行只由 `max-width:46vw` 决定，左右一致；②点击出征机甲不跳转——录制实证零条 955 + 源码实证旧图 todo switch 无 JUMP_TO_MARCH_CLICK 分支（静默丢弃、原版误判成功不兜底）；修复=账本扩记 `bx/by/st/startAt/arriveAt/retStart/retArrive`（含 `returnArrriveTime` 三 r 兼容）+ `marchPos` 线性插值（去程 begin→target、返程 target→begin、其余取 target）+ focusMarch 双保险（先插值 `flyTo` 必动、新图再 `flyMarch` 带 `forcus:true`）+ `flyMarch` 新图判定与实例获取同源（`mapTodo()` 的 `src` 标记：子包新图类实例才发 9，旧图实例直接回 `unavailable`）+ 跳过/结果日志升 info 便于 dashcam 核对。
- **2026-12-07 贴边修复 + 出征机甲点击定位 + 三带吸附（用户三点）**：①坞水平吸附改**三带模型**——原固定 80px 边距 clamp 不感知坞宽（宽坞左缘出屏、窄坞留大缝，且贴不了边）；改为按坞实际尺寸计算，落左/右 1/3 带贴死屏幕边、中间带贴中线，resize 时贴边保持贴边、居中保持居中，旧 `{dx}`/`{xRatio}` 存档自动归类迁移；②点击出征机甲（state=4）镜头定位：`nav.flyMarch({marchId,marchType})` 跳行军线/驻防点，失败退回 `nav.flyTo(target.tx,ty)` 目标点，账本扩记 `marchType/tx/ty`（marchInfo 字段 WorldMarchData 逐键实证），点击前 `reread` 权威复核状态（已回城不跳）；③非出征点击仍 toast 状态。
- **2026-12-07 水平锚点改「相对屏幕中轴线」（用户反馈）**：宽度在缩放时未解决——原 `xRatio` 是相对左侧的比例，窗口变宽时坞相对中线偏移；改为 `dx` = 坞中心相对屏幕中轴线的**像素差**，resize 时中轴线重算、坞保持与中轴线的像素距离（用户建议的方案）；旧 `{xRatio}` 存档在 `clampGeom` 自动换算迁移，无需手工清除。
- **2026-12-07 拖拽 + 白名单 + 无双额外机甲（用户三点）**：①坞可拖拽（>4px 阈值与点击区分、pointer capture），几何改 `{xRatio,bottomRatio}` 保存——竖直钉底部比例，resize 后相对底部不动，落盘 `pocketcc.mechaDock.geom`；②面板加「显示的机甲」多选 `showIds`（选项=ACL 当前列表），不勾选全显、勾选后只显所选（按勾选顺序），`configure()` 即时生效；③ACL 列表改 `getMyMechaList(-1,false)` + `themeExpired()` 逐字复刻游戏 `checkLegendTeamMechaExpired`——mechaId>=1e4 的主题机甲（无双小队额外机甲）仅无双服（`isTeamLegendServer()`=tmServerType 8）展示，普通服过滤（本地兜底同口径）；无双服实例未开，待实机对拍。
- **2026-12-07 图标路径改 `_icon_big`（真机探针定案）**：主 bundle `image/mecha/` 227 项实测无 `_icon_small_*`（游戏代码亦无调用方，原路径必然永久失败）——ACL `iconPath` 改拼 `_icon_big`（BigIcon 分支，探针逐台加载全成功），损坏态改灰滤镜不切图；坞实测 `centerRatio.y≈0.58` 锚点生效、位置紧贴原生快捷入口行上沿。
- **2026-12-07 用户四点修正**：①面板分组 玩家设置 → **战斗设置**（menu.js）；②位置核对——坞从左侧行军队列旁（canvas 比例锚点）改为**视口居中 58%**（坞底边紧贴原生快捷入口行上沿，不遮挡游戏按钮）；③图标修复——`heroIcon.load` 加 `{retry}` 第三参（失败不落终态缓存，其余调用方默认行为不变），view 加 5s 退避补试（上限 120 次）+ 每台首败 `warn` 日志（带 path），不再长期回退文字缩写；④角标空态 `.badge:empty{display:none}`（没有内容的空圈不显示）。
- **2026-12-07 出征血量（用户口径：机甲数量即血量）**：新增 856/10019 协议（constants + `ctx.on.resp/push`），feat 内 `marchFull`/`marchHp` 账本（分母=同一 marchId 首见 `armyNum`；逐条 `armyInfoList` 按 ARMY 表 `mecha_id` 认机甲、同机甲拆队求和、到家/快照缺失摘账），出征环改为 `cur/full`（无账本按满环），角标 title 与点击 toast 显示血量百分比；ACL 增 `armyMechaId`/`selfUid`。
- **2026-12-07 初版落地**（用户拍板 5 点：全部世界图展示 / 点击确认 / 四手段全做 / 只显示已拥有机甲+圆环语义 / 环不配数字）：
  - ACL 新切片 `core/acl/mecha.js`：列表两级来源（原生优先、Real 未接管本地复刻）、六态判定逐行对拍、维修四资源面、图标路径；`acl-engine.js` 补 `SYM.modules.mechaCtrl` 与 `CAPS.mechaController` 引用。
  - feat 三文件：`constants.js` 协议台账、`view.js`（56px 圆+4px 环、角标、确认气泡、ShadowDOM 隔离、canvas 比例锚点）、`index.js`（推送/30s 对账/四手段发送/发送前复核/损坏总时长学习/圣杯本地扣减）。
  - 挂载：`core/menu.js` 玩家组 + `remote.entry.js` import。
  - 门禁：build/lint/arch/test 全绿（test 1502 含协议注册表新条目）；实测发现并修复两处缺陷——本地兜底分支漏滤母舰 1008、状态切换（损坏↔完好）时图标贴图不换（unfix/fix 两套 bundle 路径）。
