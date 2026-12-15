/**
 * 自动防御（reactor 说明书形态，属「战斗设置」）
 *
 * 收到服务器 push 10167 PUSH_ATTACK_ARMIES「你被攻击了」→ 用一份共享「条件快照」驱动四条可独立开关、
 *   顺序可调的防御策略，按序尝试、首个「闸门过且执行成功」即停，否则顺延下一条：
 *     · 策略 1 自动开盾（910）：背包取最短时长盾档、恒 isPurchase:0；可选战力闸门（我战力≥敌则跳过开盾但顺延），
 *       敌战力取不到按「无限高·最悲观」照常开盾；拒因 war_fever_003/kingdom_077 以 910 status=3 为最终裁决。
 *     · 策略 2 绕后攻击：迁城到敌主城 8 单位内最近合法可落点（911），迁城落地确认后以预设部队 902 打敌主城。
 *       不做行军加速——贴近即压缩行军；8 单位内无落点则放弃顺延。
 *     · 策略 3 迁城逃避：以我方主城为锚、背向敌取离敌更远的合法落点（911）迁走；本地 ±20 带内无落点则按 3×3 大扇区轮换到远处重试（离敌最远扇区优先，≤5 轮，借鉴竞品B）；迁成后镜头跟随到新落地点。
 *     · 策略 4 原地反击：不迁城，直接以预设部队 902 从当前主城攻打敌主城（需有空闲队列；不要求全部部队回城，
 *       但预设必须满编——英雄/机甲/军阵还在途（含返程）时 adjust 会剔成纯兵残阵，宁可不反击也不送死）。
 *
 * 坐标/战力来源（报文实证）：敌主城坐标与战力一次 630 PLAYER_INFO 按 uid 直查（应答顶层 x/y=主城、power/level），
 *   与视口/场景无关——Home 城内也能查。（曾试过 10007 MARCH_INFO push：它是视口绑定推送，视野在 Home 时不下发；
 *   又试过 909 GET_PLAYER_POINT：它是取点护盾信息、targetId 对应本地 UserData、返回的是自己，均非「按 uid 查陌生玩家」。）
 *   敌城「当前所在图」另用来袭行军反查：10167 的 marchId ↔ 10007 push 的 begin.bk（该行军起点图）；
 *   盟决（adp_war）跨服实证：7631 登录把 ServerId 改成战场服、敌城被迁进我方图，而 630 回的 serverId 仍是敌老家服，
 *   拿它比对当前图会误判「不同区」漏防——起点图才是同区判定首选，10007 缺位时才退回 630 口径。
 *   我方坐标走本地 UserData.WorldCoord（gameData.myWorldPos）、战力走本地 UserData.Power（gameData.myPower）。
 *   去重/终止：同 marchId 去重；attackState=0 视为已结束不再触发；attackState=1 才触发。
 *   夺宝奇兵（CSHunt）攻击不响应：星歼者 PVE、对手玩家拦截/击败夺宝飞船都推 uid=0 的 10167（marchId 恒为夺宝
 *   treasureId、无 level/arrivalTime），非主城被攻，onAttack 以「无真实攻击者 uid」闸门直接跳过。
 *
 * 决策日志（硬性要求）：每条策略评估后必落一行 `[autoDefense] marchId=… decision=… result=… reason=…`，
 *   result∈{hit|skip|fail|not-selected}；战力场景同时打印 me.power/enemy.power，未知显式记 power=unknown→assume-max。
 *   全部未命中 → 不向游戏侧告警（不聊天、不弹窗），只本地日志照记。
 *
 * 合规：只读游戏数据 + 发包（910/911/902/630）+ 只读订阅（10167/10007 推送），不调任何游戏 Update/Delete 改写本地数据。
 *   场景 ['Home','NWorldMap']；不声明 offInCombat——战斗模式下照常防御（与快捷战斗/奉旨出征同侧）。
 *   世界态门（B 档，见可行性报告 §7.3）：kinds ['homeland','wushuang','kvk','adp_war']——战场里城照样被打破，
 *   所以整档不停；只有秘境/征服者（副本世界体系与球体场景，不是「你的世界城被攻打」）让本 feat 整体 pause。
 *   ① 开盾这一条策略另按 kind/crossMap 降级（峡谷内护盾根本不生效、跨服战场区域内无法开盾且会清剩余时间），
 *   ②③④（迁城/攻击）在跨服图照常跑。详见 strategyShield 头部注释。
 *   高影响（自动耗盾/迁城卡、自动迁走主城）：面板默认关闭 + 逐条策略开关。
 */
import { createLog } from '../../../core/log.js';
import { safeParse, sleep } from '../../../core/util.js';
import { game } from '../../../core/game.js';
import { gameData, l10n, march as marchApi, nav, worldMap } from '../../../core/game-api.js';
import { reactor } from '../../../core/reactor.js';
import { Battle } from '../../../core/battle.js';
import { march } from '../../../core/march.js';
import { defense } from '../../../core/defense.js';
import { worldState } from '../../../core/world/state.js';

import {
  CMD_PUSH_ATTACK_ARMIES,
  CMD_PLAYER_INFO,
  CMD_PEACE_SHIELD,
  CMD_MOVE_CITY_POSITION,
  CMD_MARCH_WORLD_POINT,
  CMD_MARCH_INFO,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=AUTO_DEFENSE） */
const log = createLog('AUTO_DEFENSE');

/** @type {number} 预设部队号上限（与快捷战斗/奉旨出征 1..8 对齐） */
const PRESET_MAX = 8;

/** @type {{attackPlayer:number, tm:number, master:number, ava:number, teamLegend:number}} marchType 兜底数值表（同 imperial-decree，跨服漂移换算用） */
const MARCH_FALLBACK = { attackPlayer: 13, tm: 150, master: 170, ava: 110, teamLegend: 181 };

/** @type {number} 攻玩家城的基础 marchType（本服口径；经 marchApi.resolve 做跨服漂移换算） */
const MARCH_TYPE_ATTACK_PLAYER = 13;

/**
 * 四条策略的 id ↔ 中文名（multiopts 的 option.value 为数字，order 亦存数字，两处交叉引用同一套 id）。
 * @type {{shield:number, attack:number, relocate:number, counter:number}}
 */
const SID = { shield: 1, attack: 2, relocate: 3, counter: 4 };
/** @type {Object<number,string>} 数字 id → 中文标签（面板 sortlist resolve + 决策日志 decision 名） */
const STRATEGY_LABEL = { 1: '自动开盾', 2: '绕后攻击', 3: '迁城逃避', 4: '原地反击' };
/** 全量策略 id（order 规整时的补全基准） */
const ALL_SIDS = [SID.shield, SID.attack, SID.relocate, SID.counter];

/** @type {number} 已触发防御的 marchId 内存上限（FIFO 淘汰，防长会话无界增长） */
const SEEN_MAX = 200;

/** @type {number} marchId → 行军起点图缓存上限（FIFO 淘汰） */
const MARCH_BEGIN_MAX = 200;

/** @type {number} 等 10007 行军信息补位的轮询间隔/上限（ms）：录制实证 10007 早于 10167 约 2s，仅兜晚到/乱序 */
const MARCH_BEGIN_POLL_MS = 50;
const MARCH_BEGIN_WAIT_MS = 250;

/** @type {number} 迁城回执后等待 myWorldPos 落地刷新的轮询间隔/上限（ms）：防「迁城未落地即攻击打空」 */
const LAND_POLL_MS = 250;
const LAND_TIMEOUT_MS = 2000;

/** @type {object|null} 网络底座（install 时取） */
var net;
/** @type {object|null} reactor 上下文；alive() 反映运行态 */
var ctxRef = null;
/** @type {boolean} install 幂等守卫 */
var installed = false;
/** @type {boolean} 单飞闸门：一条 10167 防御流程在飞，新推送合并/忽略 */
var busy = false;
/** @type {Set<string>} 已触发防御的 marchId（去重） */
var seenMarch = new Set();
/** @type {string[]} seenMarch 的插入序镜像（FIFO 淘汰用） */
var seenQueue = [];
/** @type {Map<string, number>} marchId → 行军起点图（10007 begin.bk；判敌城当前是否在本图） */
var marchBeginMap = new Map();
/** @type {string[]} marchBeginMap 的插入序镜像（FIFO 淘汰用） */
var marchBeginQueue = [];
/** @type {{strategies:number[], order:number[], preset:number, skipPowerCheck:boolean}} 面板配置（configure 推入） */
var cfg = {
  strategies: ALL_SIDS.slice(),
  order: ALL_SIDS.slice(),
  preset: 1,
  skipPowerCheck: false,
};

/**
 * 功能是否仍在运行（在飞流程 await 回来后的存活判定）。
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

// safeParse 已收口至 core/util.js（见顶部 import）

/** 数值 or null（'' / null / 非数 → null，区别于合法的 0） */
function numOrNull(v) {
  if (v == null || v === '') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}

/**
 * 本人当前服号（911/901 body、findRelocatableSpot、flyTo z 用）：走 game-api 实时 ACL
 * （`worldMap.serverId()` → `userData().ServerId`），跨区迁城进别区战场图后随实时 UserData 更新。
 * 不在本模块缓存 `DataCenter.DATA` 引用——那是与刚修的 probe 缓存同源的、可被整体替换的对象，
 * 会把登录/老家态的 ServerId 钉死整场，导致 findRelocatableSpot/flyTo 查错区而乱跳。取不到回 0，游戏侧自认本服。
 * @returns {number}
 */
function serverId() {
  return worldMap.serverId() | 0;
}

/**
 * 同区攻击前提校验（游戏铁律：攻击只能在同一个区内发生——敌我双方基地都须在当前战场区，才互相打得到）。
 * 首选证据：来袭行军实际起点图（10007 begin.bk，经 10167 marchId 关联）——起点图即敌城对我开拔时所在图；
 *   与本人当前图不等 → 敌城不在本图、跨图打不到 → 返回该图号供调用方跳过顺延。
 *   盟决（adp_war）实证：跨服登录后我方图=战场服 4402、敌城被迁入本图，而 630 serverId 仍回敌老家服 4405，
 *   旧口径拿 4405 比对 4402 会把所有可打的绕后/反击误判成「跨区」漏掉；起点图 4402 才对。
 * 退路（10007 缺位，如视野在 Home 未下发）：沿用 630 serverId 比对（有值且 ≠ 本人当前服号 → 视为不在本区）。
 * 本人服号未知或两路证据皆空 → 返回 null(放行)：宁可尝试被服务器拒，也不误杀可打的敌。
 * @param {object} snap 共享快照
 * @returns {number|null} 不在本区时返回敌所在图，可在本区攻击时返回 null
 */
function enemyOffZone(snap) {
  var mine = serverId();
  if (!mine) return null; // 本人当前图未知：无从比对，放行
  var cur = snap && snap.enemyMap;
  if (cur) return cur !== mine ? cur : null;
  var z = snap && snap.enemy && snap.enemy.serverId;
  return z && z !== mine ? z : null;
}

/**
 * marchId 去重：已见过回 true；否则登记并按 FIFO 淘汰到 SEEN_MAX。
 * @param {string} id marchId
 * @returns {boolean} 是否已见过
 */
function alreadySeen(id) {
  if (seenMarch.has(id)) return true;
  seenMarch.add(id);
  seenQueue.push(id);
  while (seenQueue.length > SEEN_MAX) seenMarch.delete(seenQueue.shift());
  return false;
}

/**
 * 决策日志（硬性要求）：单条策略评估后必落一行。result 分级遵 core/log.js 铁律——
 *   hit/fail（关键动作/业务拒）走 info；not-selected/skip 走 info 或 debug（这里 skip 记 info、not-selected 记 debug）；
 *   真异常不在此（走各调用点 warn）。
 * @param {string} marchId
 * @param {string} name 策略名（STRATEGY_LABEL 或 feat 级标记）
 * @param {string} result hit|skip|fail|not-selected
 * @param {string} reason 可读原因（含战力、拒因译文）
 * @param {'info'|'debug'} [level='info']
 */
function decision(marchId, name, result, reason, level) {
  var line = '[autoDefense] marchId=%s decision=%s result=%s reason=%s';
  if (level === 'debug') log.debug(line, marchId, name, result, reason);
  else log.info(line, marchId, name, result, reason);
}

/**
 * 630 PLAYER_INFO 按 uid 查玩家基础信息：解析主城坐标 x/y + 战力 + 等级 + 基地服号 serverId（字段缺失记 null，永不抛）。
 * 应答顶层即含 x/y/power/level/allianceName/serverId（真机实证，同 chat-window 630 飞图口径）；
 * 与视口/场景无关，Home 城内也能查——绕后攻击据此取敌主城坐标，不依赖 10007 行军推送。
 * @param {string|number} uid 目标玩家 uid（push.uid 是 JS number，须转字符串上线，防 Int64 反序列化拒绝）
 * @returns {Promise<{x:(number|null), y:(number|null), power:(number|null), level:number, serverId:(number|null)}|null>} 请求失败/无载荷返回 null
 */
async function getPlayerInfoByUid(uid) {
  if (uid == null || uid === '') return null;
  var threw = false;
  var ret = await net.sendGuarded(
    CMD_PLAYER_INFO,
    { uid: String(uid) },
    {
      gate: false,
      onError: function (err) {
        log.warn('630 send error. uid=%s', uid, err);
        threw = true;
      },
    },
  );
  if (threw) return null;
  if (!ret || !ret.ok) {
    log.info('630 not ok. uid=%s;code=%s;data=%s', uid, ret && ret.code, rejectText(ret) || '-');
    return null;
  }
  var d = safeParse(ret.data) || {};
  var x = numOrNull(d.x),
    y = numOrNull(d.y);
  var power = numOrNull(d.power);
  var level = Number(d.level) || 0;
  // 敌 630 serverId = 其注册/老家服（chat-window 飞图口径），**不是**城当前所在图：
  //   盟决跨服时敌城已迁入战场服，这里仍是老家服——同区判定别以它为准（见 enemyOffZone）。
  var serverId = numOrNull(d.serverId);
  if (x == null && y == null && power == null) return null; // 啥都没解析出来 → 视为查无
  return { x: x, y: y, power: power, level: level, serverId: serverId };
}

/**
 * 10007 MARCH_INFO 推送登记：记 marchId → 行军起点图 begin.bk，供「敌城是否在当前图」判定。
 * 视口绑定推送（视野在 Home 时不下发），故只作首选证据；缺位时 enemyOffZone 退回 630 口径。
 * @param {object} ev net 推送事件 {data}
 */
function onMarchInfo(ev) {
  if (!aliveFn()) return;
  var d = ev && typeof ev.data === 'object' ? ev.data : safeParse(ev && ev.data);
  if (!d || typeof d !== 'object') return;
  var mid = d.marchId != null ? String(d.marchId) : '';
  var bk = d.begin ? numOrNull(d.begin.bk) : null;
  if (!mid || bk == null) return;
  if (!marchBeginMap.has(mid)) {
    marchBeginQueue.push(mid);
    while (marchBeginQueue.length > MARCH_BEGIN_MAX) marchBeginMap.delete(marchBeginQueue.shift());
  }
  marchBeginMap.set(mid, bk);
}

/**
 * 取来袭行军实际起点图（10167 的 marchId 关联 10007 begin.bk）。
 * 10007 通常早于 10167 到达（录制实证 ~2s，21/21 命中），直接读缓存；晚到/乱序时短轮询补位（≤250ms，pause 早醒）。
 * @param {string} marchId
 * @returns {Promise<number|null>} 起点图；缺位（视口未下发）返回 null，调用方退回 630 口径
 */
async function resolveEnemyMap(marchId) {
  if (!marchId) return null;
  var deadline = Date.now() + MARCH_BEGIN_WAIT_MS;
  for (;;) {
    var bk = marchBeginMap.get(marchId);
    if (bk != null) return bk;
    if (!aliveFn() || Date.now() >= deadline) return null;
    await sleep(MARCH_BEGIN_POLL_MS, ctxRef && ctxRef.signal);
  }
}

/**
 * 单条 10167 算一份共享快照，三策略复用。
 * 敌主城坐标+战力：一次 630 PLAYER_INFO 按 uid 直查（应答顶层 x/y=主城、power/level），与视口/场景无关，Home 亦可。
 * 敌城当前图 enemyMap：10167 marchId 反查 10007 begin.bk（起点图），同区判定首选；缺位为 null。
 * @param {object} pushData 10167 载荷 {uid,level,marchId,...}
 * @returns {Promise<object>} snapshot
 */
async function buildSnapshot(pushData) {
  var uid = pushData.uid;
  // 1) 我方坐标/战力本地读
  var mePos = gameData.myWorldPos();
  var me = { x: mePos ? mePos.x : null, y: mePos ? mePos.y : null, power: gameData.myPower() };
  // 2) 敌主城坐标+战力：630 按 uid 直查（城点固定，行军不影响）
  var info = await getPlayerInfoByUid(uid);
  if (!aliveFn()) return null;
  // 3) 敌城当前所在图：优先用来袭行军起点图（10007 begin.bk），缺位为 null（enemyOffZone 退回 630 口径）
  var enemyMap = await resolveEnemyMap(pushData.marchId != null ? String(pushData.marchId) : '');
  if (!aliveFn()) return null;
  var enemy = info
    ? {
        x: info.x,
        y: info.y,
        power: info.power,
        level: info.level,
        serverId: info.serverId,
        src: '630',
      }
    : { x: null, y: null, power: null, level: 0, serverId: null, src: 'none' };
  // 4) 在外部队数
  var marchesOut = 0;
  var ms = await march.list();
  for (var i = 0; i < ms.length; i++) {
    if (march.isOccupying(ms[i])) marchesOut++;
  }
  return {
    marchId: pushData.marchId != null ? String(pushData.marchId) : '',
    enemy: enemy,
    enemyMap: enemyMap,
    me: me,
    shieldItem: defense.pickShieldItem(),
    shieldActive: gameData.shieldActive(),
    warFever: gameData.warFever(),
    canShieldByGame: gameData.canShield(),
    marchesOut: marchesOut,
    freeSlots: march.freeSlots(),
  };
}

/**
 * 发 911 迁城到 (x,y)。永不抛；返回 {ok, why}。
 * @param {number} x
 * @param {number} y
 * @returns {Promise<{ok:boolean, why:string}>}
 */
async function moveCity(x, y) {
  if (net.isSending(CMD_MOVE_CITY_POSITION)) return { ok: false, why: '911 in-flight' };
  var hasItem = gameData.itemAmount(defense.ITEM_MOVE_CITY) > 0;
  var body = hasItem
    ? { itemId: defense.ITEM_MOVE_CITY, amount: 1, isPurchase: 0, x: x, y: y }
    : { itemId: defense.ITEM_MOVE_CITY, amount: 0, isPurchase: 1, vipShopBuy: 1, x: x, y: y };
  if (!hasItem) log.info('911 move-city card short, fall back to diamond move-city isPurchase=1');
  var threw = false;
  var ret = await net.sendGuarded(CMD_MOVE_CITY_POSITION, body, {
    gate: false,
    onError: function (err) {
      log.warn('911 send error. x=%d;y=%d', x, y, err);
      threw = true;
    },
  });
  if (threw) return { ok: false, why: 'move-city send threw' };
  if (!ret) return { ok: false, why: 'move-city no response' };
  if (ret.ok) return { ok: true, why: '' };
  return { ok: false, why: 'move-city rejected ' + rejectText(ret) };
}

/**
 * 迁城回执成功后等待主城坐标刷新到目标点（plan §九.2：myWorldPos 更新佐证后再发 902，防打空）。
 * @param {number} x 目标 x
 * @param {number} y 目标 y
 * @returns {Promise<boolean>} 是否在超时前落地
 */
async function waitLanded(x, y) {
  var deadline = Date.now() + LAND_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!aliveFn()) return false;
    var p = gameData.myWorldPos();
    if (p && (p.x | 0) === (x | 0) && (p.y | 0) === (y | 0)) return true;
    await sleep(LAND_POLL_MS, ctxRef && ctxRef.signal); // pause 早醒，循环头 aliveFn 闸门回 false
  }
  // 末次再判一次（覆盖睡眠期间的更新）
  var pf = gameData.myWorldPos();
  return !!(pf && (pf.x | 0) === (x | 0) && (pf.y | 0) === (y | 0));
}

/** 910/911/902 拒因 → 可读串：裸语言键走 l10n.net 译中，其余带 code 兜底 */
function rejectText(ret) {
  var raw = String(ret && ret.data == null ? '' : ret.data).trim();
  var zh = raw ? l10n.net(raw) : '';
  if (zh && zh !== raw) return zh;
  return '(code=' + (ret && ret.code) + (raw ? ';raw=' + raw : '') + ')';
}

/** 902 攻击拒因 → 可读串（含未发出哨兵） */
function attackFailText(ret) {
  if (ret && ret.code === march.NOT_SENT) return 'send timeout or not emitted';
  return rejectText(ret);
}

/**
 * 满编闸：拿「满编快照」（不 adjust，走 projectRaw，纯本地零发包）与 adjust 后的「实际可派」live 逐项比对，
 *   任一不足返回偏差描述，满编返回 null。adjust() 会排除在途单位（**含返程行军**）：主力刚打完在回家路上时
 *   （哪怕距到家 1s），英雄/机甲/军阵仍被剔除，live 静默退化成纯兵残阵——反击宁可不发也不送死
 *   （天梯录制实证：残阵 144 兵全灭、敌 371 兵零损）。绕后攻击同闸。
 *   逐 pos 只比「在不在 + 数量」不比 armyId：机甲条目的 armyId 会被游戏按当前 armyType 换算，两条路径可能不同值。
 * @param {number} presetIdx 预设部队号 1..8
 * @param {object} live adjust().build() 后的 MarchData
 * @returns {string|null} 偏差描述；null=满编可发
 */
function presetDeviates(presetIdx, live) {
  var full = new Battle().plan().preset(presetIdx).build();
  if (!full.armyListNew.length) return null; // 预设本就空：上游非空闸已拦，不重复判
  if (live.heroList.length < full.heroList.length)
    return 'heroes ' + live.heroList.length + '/' + full.heroList.length;
  if (full.formationV2 && live.formationV2 !== full.formationV2)
    return 'formation ' + full.formationV2 + ' dropped';
  if (live.armyListNew.length < full.armyListNew.length)
    return 'cells ' + live.armyListNew.length + '/' + full.armyListNew.length;
  var byPos = {};
  for (var i = 0; i < live.armyListNew.length; i++)
    byPos[live.armyListNew[i].pos] = live.armyListNew[i];
  for (var j = 0; j < full.armyListNew.length; j++) {
    var f = full.armyListNew[j];
    var l = byPos[f.pos];
    if (!l) return 'cell pos=' + f.pos + ' missing'; // 机甲格被整格剔除即落这里
    if ((l.armyNum | 0) < (f.armyNum | 0))
      return 'cell pos=' + f.pos + ' troops ' + (l.armyNum | 0) + '/' + (f.armyNum | 0);
  }
  var fe = (full.extraArmy && full.extraArmy.armyNum) | 0;
  var le = (live.extraArmy && live.extraArmy.armyNum) | 0;
  if (fe > 0 && le < fe) return 'extraArmy ' + le + '/' + fe;
  return null;
}

// ─────────────────────── 四条策略（各返回 {result, reason, stop}；stop=true 即命中收手） ───────────────────────

/**
 * 策略 1：自动开盾（910）。闸门：世界态降级（峡谷恒跳 / 跨服图按 crossMap）→ 背包有盾 & 未生效 & 非狂热 & 游戏未判不可开；可选战力闸门。
 * @param {object} snap 共享快照
 * @returns {Promise<{result:string, reason:string, stop:boolean}>}
 */
async function strategyShield(snap) {
  // 分策略降级（可行性报告 §7.3）：只有开盾这一条要按世界态收，②③④ 在跨服图照跑。
  //   · 无双峡谷（含 AVA/TM/大师/传奇四代，同族同规则）恒不开盾：ava_tips_064=在无双峡谷中保护罩无法生效…、
  //     cab_help_info_048=因磁场混乱，所以城市护盾无法生效 —— 是「盾根本不生效」，不是「城不在场」，照发纯浪费道具。
  //   · 其余跨服图（跨战区天梯 kvk_* / 盟决 adp_war）只判「此刻真在战场图上」：cross_server_info_042=在战场区域时，
  //     无法开启护盾保护、csb_tips_001=战区内无法开启护盾、shield_012=进入跨战区天梯赛战场（作为护盾消失原因）。
  //     这里必须读 crossMap 而不是 kind：kind=kvk_* 是整季形态位，你随时可能回了原战区老家（mapType 折回本服图），
  //     那时护盾照常可用，按 kind 一刀切会把赛季里的常态防御一起废掉。
  var st = worldState.current();
  if (st.kind === worldState.KIND.wushuang)
    return {
      result: 'skip',
      reason: 'shield has no effect in wushuang canyon, skip shield (gen=' + st.gen + ')',
      stop: false,
    };
  if (st.crossMap)
    return {
      result: 'skip',
      reason:
        'currently on cross-server battlefield (kind=' +
        st.kind +
        '), cannot shield in battle zone',
      stop: false,
    };
  if (snap.shieldItem == null)
    return { result: 'fail', reason: 'no usable shield item in bag', stop: false };
  if (snap.warFever) return { result: 'fail', reason: 'war fever forbids shielding', stop: false };
  if (snap.canShieldByGame === false)
    return {
      result: 'fail',
      reason: 'game judges shield unavailable (danger zone / cross-server)',
      stop: false,
    };
  // 战力闸门（面板勾选「跳过战力判断」则不判；定案 2/3：跳过≠放弃，仍顺延后续策略）
  var powerNote;
  if (cfg.skipPowerCheck) {
    powerNote =
      ';me.power=' + snap.me.power + ',enemy.power=' + snap.enemy.power + ';skip-power-check';
  } else {
    var ep = snap.enemy.power,
      mp = snap.me.power;
    if (ep == null) {
      powerNote =
        ';power=unknown\u2192assume-max(pessimistic);me.power=' + mp + ',enemy.power=null'; // 敌战力取不到按无限高，照常开盾
    } else {
      powerNote = ';me.power=' + mp + ',enemy.power=' + ep;
      if (mp != null && ep <= mp)
        return {
          result: 'skip',
          reason: 'my power higher, no need to shield' + powerNote,
          stop: false,
        };
    }
  }
  var threw = false;
  var ret = await net.sendGuarded(
    CMD_PEACE_SHIELD,
    { itemId: snap.shieldItem, amount: 1, isPurchase: 0 },
    {
      gate: false,
      onError: function (err) {
        log.warn('910 send error. itemId=%d', snap.shieldItem, err);
        threw = true;
      },
    },
  );
  if (threw) return { result: 'fail', reason: 'shield send threw' + powerNote, stop: false };
  if (!aliveFn()) return { result: 'fail', reason: 'flow paused' + powerNote, stop: false };
  if (ret && ret.ok)
    return { result: 'hit', reason: 'shield ok itemId=' + snap.shieldItem + powerNote, stop: true };
  return { result: 'fail', reason: 'shield rejected ' + rejectText(ret) + powerNote, stop: false };
}

/**
 * 策略 2：绕后攻击（迁城 911 到敌 8 单位内最近可落点 + 902 打敌主城）。无行军加速。
 * @param {object} snap 共享快照
 * @returns {Promise<{result:string, reason:string, stop:boolean}>}
 */
async function strategyAttack(snap) {
  if (snap.marchesOut !== 0)
    return {
      result: 'skip',
      reason: 'have ' + snap.marchesOut + ' marches out, all must return home',
      stop: false,
    };
  if (snap.freeSlots < 1) return { result: 'fail', reason: 'no free march queue', stop: false };
  var ex = snap.enemy.x,
    ey = snap.enemy.y;
  if (ex == null || ey == null)
    return { result: 'fail', reason: 'enemy home coords unknown (630 returned none)', stop: false };
  var offz = enemyOffZone(snap);
  if (offz)
    return {
      result: 'skip',
      reason:
        'enemy base in zone ' + offz + ', not current zone, cross-zone unreachable, defer flank',
      stop: false,
    };
  var marchData = new Battle().plan().preset(cfg.preset).adjust().build();
  if (!marchData.armyListNew.length)
    return {
      result: 'fail',
      reason: 'preset #' + cfg.preset + ' has no troops to send',
      stop: false,
    };
  var devA = presetDeviates(cfg.preset, marchData);
  if (devA)
    return {
      result: 'fail',
      reason: 'preset #' + cfg.preset + ' not full (' + devA + '), refuse ragged attack',
      stop: false,
    };
  var spot = await defense.findRelocatableSpot(
    { x: ex, y: ey },
    {
      mode: 'near',
      radius: defense.NEAR_RADIUS,
      exclude: { x: snap.me.x, y: snap.me.y },
      ctx: { net: net, serverId: serverId() }, // 迁城落脚点必在我当前区(同区攻击铁律)：敌既被我打到就在本区；勿用 enemy.serverId 飞向他区
    },
  );
  if (!aliveFn())
    return { result: 'fail', reason: 'flow paused enemy=(' + ex + ',' + ey + ')', stop: false };
  if (!spot)
    return {
      result: 'fail',
      reason:
        'no relocatable spot within ' +
        defense.NEAR_RADIUS +
        ' units of enemy, enemy=(' +
        ex +
        ',' +
        ey +
        ')',
      stop: false,
    };
  try {
    nav.flyTo({ x: spot.x, y: spot.y, z: serverId() || null, subMap: null, click: false });
  } catch (e) {}
  var mv = await moveCity(spot.x, spot.y);
  if (!aliveFn()) return { result: 'fail', reason: 'flow paused after move-city', stop: false };
  if (!mv.ok)
    return {
      result: 'fail',
      reason: 'move-city to (' + spot.x + ',' + spot.y + ') failed ' + mv.why,
      stop: false,
    };
  if (!(await waitLanded(spot.x, spot.y)))
    return {
      result: 'fail',
      reason: 'move-city ack ok but coords not landed yet, skip attack to avoid hitting air',
      stop: false,
    };
  var marchType = marchApi.resolve(MARCH_TYPE_ATTACK_PLAYER, MARCH_FALLBACK);
  if (net.isSending(CMD_MARCH_WORLD_POINT))
    return { result: 'fail', reason: '902 in-flight, retry later', stop: false };
  var ret = await march.attack({ marchType: marchType, target: { x: ex, y: ey }, data: marchData });
  if (!aliveFn()) return { result: 'fail', reason: 'flow paused after attack send', stop: false };
  if (ret.ok)
    return {
      result: 'hit',
      reason:
        'flank attack sent: enemy(' +
        ex +
        ',' +
        ey +
        ') from (' +
        spot.x +
        ',' +
        spot.y +
        ') marchType=' +
        marchType,
      stop: true,
    };
  return { result: 'fail', reason: 'attack rejected ' + attackFailText(ret), stop: false };
}

/**
 * 策略 3：迁城逃避（911 迁到背向敌、离敌更远的可落点；本地带无落点则扇区轮换重试，见 defense.relocateAway）。
 * @param {object} snap 共享快照
 * @returns {Promise<{result:string, reason:string, stop:boolean}>}
 */
async function strategyRelocate(snap) {
  if (snap.marchesOut !== 0)
    return {
      result: 'skip',
      reason: 'have ' + snap.marchesOut + ' marches out, all must return home',
      stop: false,
    };
  if (snap.me.x == null || snap.me.y == null)
    return { result: 'fail', reason: 'my home coords unknown', stop: false };
  var ex = snap.enemy.x,
    ey = snap.enemy.y;
  var threat = ex != null && ey != null ? { x: ex, y: ey } : null;
  var spot = await defense.findRelocatableSpot(
    { x: snap.me.x, y: snap.me.y },
    {
      mode: 'away',
      radius: defense.AWAY_RADIUS,
      threat: threat,
      ctx: { net: net, serverId: serverId() },
      alive: aliveFn, // 扇区轮换逐轮前检查：上层暂停/卸载即中断，不带着旧快照继续飞图发包
    },
  );
  if (!aliveFn()) return { result: 'fail', reason: 'flow paused', stop: false };
  if (!spot) return { result: 'fail', reason: 'no relocatable spot away from enemy', stop: false };
  var mv = await moveCity(spot.x, spot.y);
  if (!aliveFn()) return { result: 'fail', reason: 'flow paused after move-city', stop: false };
  if (mv.ok) {
    try {
      nav.flyTo({ x: spot.x, y: spot.y, z: serverId() || null, subMap: null, click: false });
    } catch (e) {} // 迁成后镜头跟随到新落地点
    return {
      result: 'hit',
      reason: 'relocate-away to (' + spot.x + ',' + spot.y + ')',
      stop: true,
    };
  }
  return {
    result: 'fail',
    reason: 'move-city to (' + spot.x + ',' + spot.y + ') failed ' + mv.why,
    stop: false,
  };
}

/**
 * 策略 4：原地反击（不迁城，直接以预设部队 902 从当前主城攻打敌主城）。
 * 闸门：有空闲队列 + 敌坐标已知 + 预设非空——**不要求全部部队回城**。
 * 与绕后/迁城逃避的区别：那两条发 911 迁城，在外部队会随城迁移丢回旧址或被服务器拒，故必须清场；
 * 原地反击只发 902 不动城，无此约束。且它是被动挨打(10167)时的应急反打，若死等在外部队全部回城，
 * 那波攻击早已落到头上——反击及时性被摧毁。预设里正在外出的兵由 Battle().adjust() 自动剔除，
 * 凑不凑得出兵由下面 freeSlots 与 armyListNew.length 两道闸兜住，无需 marchesOut===0 这道过严硬闸。
 * 但「能派出兵」≠「预设满编」：英雄/机甲/军阵还在返程行军上时 adjust 同样剔除，只剩纯兵残阵，
 * 故再过一道 presetDeviates 满编闸——残缺即弃发（fail），绝不拿残阵去送死。
 * @param {object} snap 共享快照
 * @returns {Promise<{result:string, reason:string, stop:boolean}>}
 */
async function strategyCounter(snap) {
  if (snap.freeSlots < 1) return { result: 'fail', reason: 'no free march queue', stop: false };
  var ex = snap.enemy.x,
    ey = snap.enemy.y;
  if (ex == null || ey == null)
    return { result: 'fail', reason: 'enemy home coords unknown (630 returned none)', stop: false };
  var offz = enemyOffZone(snap);
  if (offz)
    return {
      result: 'skip',
      reason:
        'enemy base in zone ' + offz + ', not current zone, cross-zone unreachable, defer counter',
      stop: false,
    };
  var marchData = new Battle().plan().preset(cfg.preset).adjust().build();
  if (!marchData.armyListNew.length)
    return {
      result: 'fail',
      reason: 'preset #' + cfg.preset + ' has no troops to send',
      stop: false,
    };
  var devC = presetDeviates(cfg.preset, marchData);
  if (devC)
    return {
      result: 'fail',
      reason: 'preset #' + cfg.preset + ' not full (' + devC + '), refuse ragged counter',
      stop: false,
    };
  var marchType = marchApi.resolve(MARCH_TYPE_ATTACK_PLAYER, MARCH_FALLBACK);
  if (net.isSending(CMD_MARCH_WORLD_POINT))
    return { result: 'fail', reason: '902 in-flight, retry later', stop: false };
  var ret = await march.attack({ marchType: marchType, target: { x: ex, y: ey }, data: marchData });
  if (!aliveFn()) return { result: 'fail', reason: 'flow paused after attack send', stop: false };
  if (ret.ok)
    return {
      result: 'hit',
      reason:
        'in-place counter sent: from (' +
        snap.me.x +
        ',' +
        snap.me.y +
        ')\u2192enemy(' +
        ex +
        ',' +
        ey +
        ') marchType=' +
        marchType,
      stop: true,
    };
  return { result: 'fail', reason: 'attack rejected ' + attackFailText(ret), stop: false };
}

/** 按 sid 分派到具体策略 */
function runStrategy(sid, snap) {
  if (sid === SID.shield) return strategyShield(snap);
  if (sid === SID.attack) return strategyAttack(snap);
  if (sid === SID.relocate) return strategyRelocate(snap);
  if (sid === SID.counter) return strategyCounter(snap);
  return Promise.resolve({ result: 'fail', reason: 'unknown strategy id=' + sid, stop: false });
}

/**
 * 规整生效顺序：以 cfg.order 为准，补进缺失的策略 id、剔除非法 id（面板未拖拽时也保证 1..4 全覆盖）。
 * @returns {number[]} 去重后的完整顺序
 */
function normalizeOrder() {
  var out = [];
  var src = Array.isArray(cfg.order) ? cfg.order : [];
  for (var i = 0; i < src.length; i++) {
    var v = src[i] | 0;
    if (ALL_SIDS.indexOf(v) >= 0 && out.indexOf(v) < 0) out.push(v);
  }
  for (var j = 0; j < ALL_SIDS.length; j++) {
    if (out.indexOf(ALL_SIDS[j]) < 0) out.push(ALL_SIDS[j]);
  }
  return out;
}

/**
 * 单条来袭的防御流程（永不 reject）：建快照 → 已开盾则整 feat 收手 → 按序遍历策略（跳过未勾选，首个成功即停）。
 * @param {object} pushData 10167 载荷
 */
async function runFlow(pushData) {
  busy = true;
  try {
    var snap = await buildSnapshot(pushData);
    if (!snap || !aliveFn()) return;
    log.info(
      'snapshot ready. enemy=(%s,%s) src=%s map=%s power=%s; me=(%s,%s) power=%s',
      snap.enemy.x,
      snap.enemy.y,
      snap.enemy.src,
      snap.enemyMap != null ? snap.enemyMap : '-',
      snap.enemy.power,
      snap.me.x,
      snap.me.y,
      snap.me.power,
    );
    if (snap.shieldActive) {
      decision(
        snap.marchId,
        'autoDefense',
        'skip',
        'shield already active, no defense needed this round',
      );
      return;
    }
    var order = normalizeOrder();
    var selected = new Set(Array.isArray(cfg.strategies) ? cfg.strategies : []);
    for (var k = 0; k < order.length; k++) {
      if (!aliveFn()) return; // 暂停即自然收手
      var sid = order[k];
      if (!selected.has(sid)) {
        decision(
          snap.marchId,
          STRATEGY_LABEL[sid] || '#' + sid,
          'not-selected',
          'strategy not selected in panel',
          'debug',
        );
        continue;
      }
      var r = await runStrategy(sid, snap);
      if (!aliveFn()) return;
      decision(
        snap.marchId,
        STRATEGY_LABEL[sid] || '#' + sid,
        r.result,
        r.reason,
        r.result === 'skip' ? 'debug' : 'info',
      );
      if (r.stop) return; // 首个 hit 命中即停
    }
    // 全部策略未命中：不向游戏侧告警（定案 4），逐条决策已落日志
  } catch (err) {
    log.warn('defense flow threw!', err);
  } finally {
    busy = false;
  }
}

/**
 * 10167 推送处理：解析来袭态 → 去重/终止 → 单飞闸门 → 触发防御。
 * @param {object} ev net 推送事件 {data}
 */
function onAttack(ev) {
  if (!aliveFn()) return;
  var d = ev && typeof ev.data === 'object' ? ev.data : safeParse(ev && ev.data);
  if (!d || typeof d !== 'object') {
    log.debug('10167 payload not object; skip');
    return;
  }
  var attackState = Number(d.attackState);
  var marchId = d.marchId != null ? String(d.marchId) : '';
  if (attackState === 0) {
    log.debug('attack ended. marchId=%s', marchId);
    return;
  } // 结束态：不再触发
  if (attackState !== 1) {
    log.debug('attackState not 1(%s); skip', attackState);
    return;
  }
  // 夺宝奇兵（CSHunt）攻击闸门：星歼者 PVE、对手玩家拦截/击败我的夺宝飞船，服务器都以
  //   uid=0（且缺 level/arrivalTime、marchId 恒等于夺宝 treasureId）的形态推 10167，
  //   那是「争抢的宝箱/飞船被攻打」，不是「你的世界主城被攻打」，无需开盾/迁城/反击。
  //   真主城被攻必带非 0 攻击者 uid（报文实证：uid=14913381732485/level/arrivalTime 齐全）；
  //   夺宝日志全量核验：10167 的 uid 恒为 0，无一例外。故 uid 缺失或为 0 → 非主城被攻，直接跳过。
  if (!Number(d.uid)) {
    log.debug(
      '10167 no real attacker uid(%s); treasure-hunt/non-city attack, skip. marchId=%s',
      d.uid,
      marchId,
    );
    return;
  }
  if (alreadySeen(marchId)) return; // 同 marchId 只处理一次
  if (busy) {
    log.debug('busy, ignore concurrent attack push. marchId=%s', marchId);
    return;
  } // 单飞：在飞期新推送合并/忽略
  log.info('incoming attack, defending. uid=%s;marchId=%s;level=%s', d.uid, marchId, d.level);
  runFlow(d).catch(function (err) {
    log.warn('defense runFlow threw!', err);
  });
}

/**
 * 注入面板配置。
 * @param {object} partial {enabled, strategies, order, preset, skipPowerCheck}
 * @returns {object} 当前 cfg
 */
function configure(partial) {
  if (!partial) return cfg;
  cfg.strategies = Array.isArray(partial.strategies) ? partial.strategies.slice() : [];
  cfg.order = Array.isArray(partial.order) ? partial.order.slice() : ALL_SIDS.slice();
  cfg.preset = partial.preset | 0 || 1;
  cfg.skipPowerCheck = !!partial.skipPowerCheck;
  return cfg;
}

/**
 * 安装：取网络底座 + 数据中心。任一缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (installed) return true;
  var missing = [];
  net = ctx.net;
  if (!net || !net.install()) {
    missing.push('pocketcc.net');
    net = null;
  }
  var dc = game.get('DataCenter');
  if (!dc) missing.push('DataCenter');
  if (missing.length) {
    net = null;
    log.warn('install failed. missing=%s', missing.join(';'));
    return false;
  }
  installed = true;
  log.info('installed.');
  return true;
}

/**
 * 激活：订阅被攻击推送与行军信息推送（pause 由 ctx.on.push 统一摘除）。
 * 10007 只登记 marchId→起点图，不触发任何动作；10167 到来时据此判敌城是否在本图。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  busy = false;
  ctx.on.push(CMD_PUSH_ATTACK_ARMIES, onAttack);
  ctx.on.push(CMD_MARCH_INFO, onMarchInfo);
  log.info(
    'started, strategies=%s;order=%s;preset=%d;skipPowerCheck=%s',
    JSON.stringify(cfg.strategies),
    JSON.stringify(cfg.order),
    cfg.preset,
    cfg.skipPowerCheck,
  );
}

/** multiopts / sortlist 的策略选项（数值 id ↔ 中文名） */
const STRATEGY_OPTIONS = ALL_SIDS.map(function (id) {
  return { value: id, label: STRATEGY_LABEL[id] };
});
/** 绕后攻击 / 原地反击 预设部队下拉（1..8） */
const PRESET_OPTIONS = [];
for (var pi = 1; pi <= PRESET_MAX; pi++) PRESET_OPTIONS.push({ value: pi, label: '预设 ' + pi });
/** sortlist 行标签解析：id → [{id,name}] */
function strategyResolve(id) {
  var n = Number(id);
  return [{ id: n, name: STRATEGY_LABEL[n] || String(id) }];
}

/**
 * 向 reactor 注册本功能说明书：场景 Home/NWorldMap + 世界态 B 档；战斗设置类，不声明 offInCombat（战斗模式下照常防御）。
 * 停摆档刻意排除 pab/cnc/cnc25（秘境是副本接管世界图、征服者是球体场景，都不是「你的世界城被攻打」）；
 * adp_war 保守放行——盟决战场无静态信号确认城在场，但停防御的代价（被打不反应）大于空跑代价（最多废一张迁城卡）。
 */
reactor.register({
  id: 'autoDefense',
  label: '自动防御',
  storageKey: 'pocketcc.feat.autoDefense',
  symbols: [
    'dataCenter',
    'marchType',
    'worldUtils',
    'tableManager',
    'localManager',
    'presetMarch',
    'heroController',
    'mechaController',
    'formationAdv',
    'marchStorage',
    'buff?',
    'commonTools',
  ],
  places: ['base', 'world'],
  // B 档：跨服战场图内仍需防御（城照样被打破），开盾这一条在 strategyShield 内按 kind/crossMap 降级；
  // 跨服天梯（CSB 服对服积分赛，登录包 crossFightZoneInfo 分配战斗区）与 KVK 三形态同属战场图，一并放行。
  kinds: ['homeland', 'wushuang', 'kvk', 'adp_war', 'csb'],
  defaults: {
    enabled: false,
    strategies: ALL_SIDS.slice(),
    order: ALL_SIDS.slice(),
    preset: 1,
    skipPowerCheck: false,
  },
  fields: [
    {
      key: 'strategies',
      type: 'multiopts',
      label: '启用策略',
      options: STRATEGY_OPTIONS,
      hint: '勾选被攻击时要自动执行的防御策略（可多选）；与总开关叠加',
    },
    {
      key: 'order',
      type: 'sortlist',
      label: '生效顺序',
      resolve: strategyResolve,
      all: function () {
        return ALL_SIDS.slice();
      },
      hint: '拖动调整策略尝试顺序；执行按此序依次尝试，首个成功即停（仅对已勾选策略生效）',
    },
    {
      key: 'skipPowerCheck',
      type: 'checkbox',
      label: '跳过战力判断',
      hint: '仅影响开盾：勾选=无论敌我战力一律尝试开盾；不勾选=我战力≥敌战力则跳过开盾（顺延下一条）',
    },
    {
      key: 'preset',
      type: 'select',
      label: '攻击部队预设',
      options: PRESET_OPTIONS,
      hint: '绕后攻击 / 原地反击 使用的预设部队号',
    },
  ],
  // 面板值经 toModuleCfg 透传给 configure（漏传则运行时恒空）
  toModuleCfg: function (c) {
    return {
      strategies: Array.isArray(c.strategies) ? c.strategies.slice() : [],
      order: Array.isArray(c.order) ? c.order.slice() : ALL_SIDS.slice(),
      preset: c.preset | 0 || 1,
      skipPowerCheck: !!c.skipPowerCheck,
    };
  },
  install: install,
  configure: configure,
  run: run,
});
