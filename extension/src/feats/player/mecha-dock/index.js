/**
 * 机甲坞（feats/player/mecha-dock，reactor 说明书形态）——世界地图底部中央（原生快捷入口行上方）的内联坞。
 *
 * 玩法链路：
 *   - 数据面：core/acl/mecha 只读投影（MechaController 原生优先、UserData.MechaList 本地兜底）；
 *     列表按游戏口径过滤（母舰 1008 不展示；主题机甲 mechaId>=1e4 仅无双服展示——
 *     checkLegendTeamMechaExpired 同款，无双小队给的额外机甲在无双服自动出现）；
 *     面板白名单 showIds：不勾选=全部显示，勾选后只显示所选机甲（按勾选顺序）；
 *   - 出征血量（用户口径：armyNum 即机甲数量=血量）：10019 全状态推送 + 856 全量对账喂 marchHp 账本，
 *     分母=同一 marchId 首见 armyNum（出发推送最先到）；机甲 state=4 时环显示 cur/full，无账本按满环；
 *   - 点击：损坏机甲→四手段确认气泡；出征中机甲→镜头定位（先 flyTo 到插值出的队列当前格，
 *     新图再 flyMarch 原生聚焦——旧图 todo switch 无 JUMP_TO_MARCH_CLICK 分支会静默丢弃，
 *     驻防/采集/到达态取目标点=驻防点）；其他状态只 toast；
 *   - 推送：20032（单机甲变更）/20033（部件变更）/20059（特殊技能次数）到达即全量刷新；
 *     5501（全量）应答同刷；30s 兜底对账（推送缺失时环不会停住）；
 *   - 维修（用户拍板四种手段全做 + 全自动择优；点击损坏机甲弹确认气泡——默认只显示「将使用：X」，
 *     「确认维修」即发，被服务器明确拒绝时自动降一级换下一种（仅一次）；
 *     「手动选择」展开四手段自行挑选，手动选定即契约，被拒不自动换）：
 *       ① 修理技能 5531（PBV2）：走原生 MechaController.useMechaRepairSkill(skillId,targetMechaId,cb)，
 *          保证游戏实例 specialSkillInfo 同步（成功回调回写 useCount）；应答由 ctx.on.resp(5531) 兜底刷新，
 *          4s 无应答按「已发送」收口（原生回调仅成功时触发）；
 *       ② 城防技能 1753（V1 JSON）：net.sendGuarded {skinId:DataConfig6000086, mechaId}；
 *       ③ 圣杯修复 7585（PBV1）：net.sendGuarded {header:{},crossTreasureGrailCureMecha:{mechaSpecId}}；
 *       ④ 维修道具 815（V1 JSON）：net.sendGuarded {itemid,amount:1,param:String(mechaId)}（ItemUtils.useItem 同款）。
 *   报文证据：dashcam 录制（账号 14179309129759，母舰机体维修链路）与游戏源码 MechaMainPanel.repairBtnClick；
 *   城防/圣杯/道具三手段录制无样本，按源码组装（用户已知）。
 *
 * 闸门：world 门控 kinds=['homeland','cross']（含天梯/盟决/征服者/无双各族）× places=['world'] ——
 *   秘境（kind=pab）由 world 门控的秘境隔离统一拦；战斗演出/大本营不显示。
 * 遮挡：地图上打开游戏原生浮层（邮件/活动/系统确认框…）时整坞隐藏让位——DOM 固定层压不住
 *   canvas 内面板；判据 = UIManager.DataPool/LoadingPanel + MsgBox 模态（ACL ui.covered()），
 *   OpenUIEvent/CloseUIEvent 即时隐藏/恢复 + 1s tick 全量重扫兑底。
 * 位置：坞可拖拽，几何 {anchor,leftGap,rightGap,bottomRatio,edgeW} 保存——水平三带吸附
 *   （贴左/居中/贴右：左带存坞左缘距屏幕左边距、右带存右缘距右边距、中间带贴中线；
 *   坞按实际尺寸贴边，resize 时贴边保持贴边、居中保持居中），竖直存中心距底部比例；
 *   贴边形态另存折行宽度 edgeW（=拖拽落点中心到最近屏幕边距离×2，越靠边越窄：
 *   4 图标 3+1 → 2+2 → 1×N 连续折行）；拖拽中 width 随指针实时渐变；
 *   落盘键 pocketcc.mechaDock.geom（UID 命名空间内）。
 * 生命周期：run 建视图 + 订阅 + 首拉 + 1s tick；pause 销毁视图（rev/推送订阅由 reactor 自动摘除）。
 */
import { createLog } from '../../../core/log.js';
import { reactor } from '../../../core/reactor.js';
import { mecha, nav, ui } from '../../../core/game-api.js';
import { storage } from '../../../core/storage.js';
import { createView } from './view.js';
import {
  CMD_MECHA_GET_ALL,
  PUSH_MECHA_ONE_CHANGE,
  PUSH_MECHA_PART_CHANGE,
  PUSH_MECHA_SKILL_INFOS,
  CMD_MECHA_USE_SPECIAL_SKILL,
  CMD_USE_CITY_SKILL,
  CMD_CROSS_TREASURE_GRAIL_CURE_MECHA,
  CMD_ITEM_USE,
  CMD_GET_ALL_MY_MARCH_INFO,
  PUSH_USER_MARCH_INFO,
} from './constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=MECHA_DOCK） */
const log = createLog('MECHA_DOCK');

/** @type {number} 兜底全量对账间隔（毫秒）：错过 20032/10019 推送时环会停住，30s 重读一次 */
const REFRESH_EVERY_MS = 30000;

/** @type {string[]} 自动维修手段默认顺序（面板 autoOrder 的默认值/补尾来源：可再生优先，
 * 圣杯期额度次之，齐套一次性修理技能兜底） */
const AUTO_KIND_DEFAULT_ORDER = ['castle', 'item', 'grail', 'skill'];

/** @type {Object<string, string>} 手段 kind → 面板行名（sortlist resolve 用） */
const AUTO_KIND_LABELS = {
  castle: '城防技能',
  item: '维修道具',
  grail: '圣杯修复',
  skill: '修理技能',
};

/** @type {number} 自动维修被拒后的降级次数上限（用户拍板「降级一次」：只换一级，避免连环消耗） */
const AUTO_FAILOVER_MAX = 1;

/** @type {number} 损坏总时长首见兜底（秒）：未观察到「非损坏→损坏」转变时按 10 分钟画环 */
const RING_TOTAL_FALLBACK_SEC = 600;

/** @type {number} 5531 应答兜底超时（毫秒）：原生回调仅成功时触发，超时按「已发送」收口 */
const SKILL_ACK_TIMEOUT_MS = 4000;

/** @type {number} 成功后的补刷时点（毫秒）：推送可能晚于应答，2s/6s 各补一次 */
const ACK_REFRESH_DELAYS = [2000, 6000];

/** @type {string} 坞几何持久化键（UID 命名空间内；{anchor,leftGap,rightGap,bottomRatio,edgeW} 三带吸附 + 贴边折行宽） */
const GEOM_KEY = 'pocketcc.mechaDock.geom';

/** @type {object|null} 视图实例（pause 置空） */
var view = null;
/** @type {object|null} reactor 上下文（run 注入，pause 置空） */
var ctxRef = null;
/** @type {object[]} 最近一次投影（含 ringTotal/iconPath/repairOptions） */
var mechas = [];
/** @type {object|null} 最近一次维修资源快照 */
var repairers = null;
/** @type {Object<number, number>} mechaId → 上一拍状态（检测转入损坏以学习总时长） */
var prevStates = Object.create(null);
/** @type {Object<number, number>} mechaId → 损坏总时长（秒，学习值；跨 pause 保留，损坏周期不因停启而变） */
var cureTotals = Object.create(null);
/** @type {Object<string, boolean>} 四手段发送单飞（skill/castle/grail/item） */
var sending = Object.create(null);
/** @type {number} 上次全量刷新墙钟（毫秒） */
var lastRefreshMs = 0;
/** @type {number} 圣杯本地扣减（服务端数据未到时先降次数；控制器读数变化即清零） */
var grailSpent = 0;
/** @type {number} 上次 ACL 圣杯读数（判定服务端数据是否已更新） */
var grailBase = -1;
/** @type {Object<string, Object<number, number>>} marchId → (机甲 id → 出发数量=满血分母) */
var marchFull = Object.create(null);
/** @type {Object<number, {marchId:string, marchType:number, tx:number, ty:number, bx:number, by:number, st:number, startAt:number, arriveAt:number, retStart:number, retArrive:number, cur:number, full:number}>}
 * 机甲 id → 出征信息（armyNum 口径血量 + 所在地行军的类型/目标点/起点/时刻，供点击定位插值；
 * march 到家即摘除） */
var marchHp = Object.create(null);
/** @type {number[]} 面板白名单 showIds（空=全部显示；非空=只显所选，按勾选顺序） */
var showIds = [];
/** @type {string[]} 自动维修手段顺序（面板 autoOrder 归一，顺序即优先级） */
var autoOrder = AUTO_KIND_DEFAULT_ORDER.slice();
/** @type {Object<string, boolean>} 不参与自动的手段 kind 集合（面板 autoOff） */
var autoOff = Object.create(null);
/** @type {boolean} 原生浮层遮挡态（邮件/活动/系统确认框打开时整坞隐藏让位，关完恢复） */
var covered = false;

/**
 * 状态 → 中文（toast 用，与 view 内部文案一致）。
 * @param {number} state MechaState 值
 * @returns {string}
 */
function stateText(state) {
  if (state === 3) return '可战';
  if (state === 4) return '出征中';
  if (state === 5) return '损坏';
  if (state === 2) return '不可战';
  return '未开放';
}

/**
 * 维修资源里是否至少有一种可用（损坏角标金/灰判据）。
 * @param {object|null} rep repairers 快照
 * @returns {boolean}
 */
function hasAnyRepair(rep) {
  if (!rep) return false;
  if (rep.castle && rep.castle.active) return true;
  if (rep.grail && rep.grail.times > 0) return true;
  if (
    Array.isArray(rep.skills) &&
    rep.skills.some(function (s) {
      return s.times > 0;
    })
  ) {
    return true;
  }
  if (
    Array.isArray(rep.items) &&
    rep.items.some(function (it) {
      return it.amount > 0;
    })
  ) {
    return true;
  }
  return false;
}

/**
 * 拉一次 5501 全量（只读、幂等）：应答落地由游戏自己的接收器处理，这里仅保底触发刷新。
 * 登录包已给 MechaList，这里补的是「页内错过推送」的窗口。
 */
function pullAll() {
  var ctx = ctxRef;
  var net = ctx && ctx.net;
  if (!net || !net.sendGuarded) return;
  net
    .sendGuarded(
      CMD_MECHA_GET_ALL,
      {},
      {
        gate: false,
        onError: function (err, cmd) {
          log.warn('mecha pull send failed. cmd=%d;err=%s', cmd, err && err.message);
        },
      },
    )
    .then(function (ret) {
      if (ret && ret.code !== 0) log.info('mecha pull rejected. code=%s', ret.code);
    });
}

/**
 * 拉一次 856 全量行军（只读、幂等）：出征血量账本的权威播种与 30s 对账。
 * 应答经 ctx.on.resp(856) 落 ingestMarchSnapshot；此处只保底发出。
 */
function pullMarches() {
  var ctx = ctxRef;
  var net = ctx && ctx.net;
  if (!net || !net.sendGuarded) return;
  net
    .sendGuarded(
      CMD_GET_ALL_MY_MARCH_INFO,
      {},
      {
        gate: false,
        onError: function (err, cmd) {
          log.warn('march pull send failed. cmd=%d;err=%s', cmd, err && err.message);
        },
      },
    )
    .then(function (ret) {
      if (ret && ret.code !== 0) log.debug('march pull rejected. code=%s', ret.code);
    });
}

/**
 * 结束一条行军：摘除它名下的机甲血量（返程到家 / 856 快照已不含的幽灵项）。
 * @param {string} marchId 行军 id
 */
function endMarch(marchId) {
  var rec = marchFull[marchId];
  if (!rec) return;
  for (var mechaId in rec) {
    var hp = marchHp[mechaId];
    if (hp && hp.marchId === marchId) delete marchHp[mechaId];
  }
  delete marchFull[marchId];
}

/**
 * 行军条目 → 机甲血量账本（用户口径：armyNum 即机甲数量=血量，出发数量为满血分母）。
 * 机甲在 armyInfoList 中是 ARMY 表 mecha_id 非空的专属行（如 504401）；同 armyId 可能拆多队
 * （armyDbIds），按同 march 同机甲求和。分母 = 同一 marchId 首见数量（坞错过出发推送时首见值
 * 当满，与损坏环首见策略一致）。state=4（到家）即结束该 march 的账。
 * @param {object} entry 856 条目 / 10019 载荷 {marchInfo,armyInfoList}
 */
function ingestMarch(entry) {
  var mi = entry && entry.marchInfo;
  if (!mi) return;
  // 10019 的 state=3/4 推送把字段拼作 marcchId（三个 c，报文实证），兼容两种拼写
  var rawId = mi.marchId != null ? mi.marchId : mi.marcchId;
  var id = rawId != null ? String(rawId) : '';
  if (!id) return;
  var uid = mi.uid != null ? String(mi.uid) : '';
  var self = mecha.selfUid();
  if (uid && self && uid !== self) return; // 他人行军回显不采
  if ((mi.state != null ? Number(mi.state) | 0 : 0) === 4) {
    endMarch(id);
    return;
  }
  var list = Array.isArray(entry.armyInfoList) ? entry.armyInfoList : [];
  // 行军类型/目标点/起点/时刻：856/10019 的 marchInfo 同构（WorldMarchData 逐键实证），
  // 点击定位用——原生 flyMarch 要 marchId+marchType；坐标插值要 begin/target 与三组时刻
  var tgt = mi.target || null;
  var beg = mi.begin || null;
  var marchType = Number(mi.marchType) | 0;
  var tx = tgt && tgt.tx != null ? Number(tgt.tx) | 0 : 0;
  var ty = tgt && tgt.ty != null ? Number(tgt.ty) | 0 : 0;
  var bx = beg && beg.bx != null ? Number(beg.bx) | 0 : 0;
  var by = beg && beg.by != null ? Number(beg.by) | 0 : 0;
  var st = Number(mi.state) | 0;
  var startAt = Number(mi.marchStartTime) | 0;
  var arriveAt = Number(mi.marchArrive) | 0;
  var retStart = Number(mi.returnStartTime) | 0;
  // 10019 部分行拼写为 returnArrriveTime（三个 r，报文实证），兼容两种
  var retArrive =
    Number(mi.returnArriveTime != null ? mi.returnArriveTime : mi.returnArrriveTime) | 0;
  var sums = Object.create(null);
  for (var i = 0; i < list.length; i++) {
    var a = list[i];
    if (!a) continue;
    var mechaId = mecha.armyMechaId(a.armyId);
    if (!(mechaId > 0)) continue;
    sums[mechaId] = (sums[mechaId] || 0) + (Number(a.armyNum) | 0);
  }
  var rec = marchFull[id];
  if (!rec) rec = marchFull[id] = Object.create(null);
  for (var key in sums) {
    if (!(rec[key] > 0)) rec[key] = sums[key];
    if (!(rec[key] > 0)) continue; // 首见即 0（坞后开且已全损）：无分母，不采
    marchHp[key] = {
      marchId: id,
      marchType: marchType,
      tx: tx,
      ty: ty,
      bx: bx,
      by: by,
      st: st,
      startAt: startAt,
      arriveAt: arriveAt,
      retStart: retStart,
      retArrive: retArrive,
      cur: Math.min(sums[key], rec[key]),
      full: rec[key],
    };
  }
  // 本 march 曾带机甲、本次未出现 → 全损（cur=0），环归零而不是消失
  for (var prevId in rec) {
    if (prevId in sums) continue;
    marchHp[prevId] = {
      marchId: id,
      marchType: marchType,
      tx: tx,
      ty: ty,
      bx: bx,
      by: by,
      st: st,
      startAt: startAt,
      arriveAt: arriveAt,
      retStart: retStart,
      retArrive: retArrive,
      cur: 0,
      full: rec[prevId],
    };
  }
}

/**
 * 856 全量应答：逐条 ingest 后清快照已不含的 march（10019 到家推送丢失时的权威兜底）。
 * 读不到（无 marches 数组）时保留账本，绝不把「读不到」当空表。
 * @param {object} data 应答业务数据 {marches:[...]}
 */
function ingestMarchSnapshot(data) {
  var arr = data && Array.isArray(data.marches) ? data.marches : null;
  if (!arr) return;
  var seen = Object.create(null);
  for (var i = 0; i < arr.length; i++) {
    var e = arr[i];
    var mi = e && e.marchInfo;
    if (!mi || mi.marchId == null) continue;
    seen[String(mi.marchId)] = true;
    ingestMarch(e);
  }
  for (var id in marchFull) {
    if (!seen[id]) endMarch(id);
  }
}

/**
 * 全量刷新：重读 ACL 投影与维修资源，学习损坏总时长，推给视图。
 */
function refresh() {
  if (!ctxRef || !ctxRef.alive()) return;
  var now = mecha.serverNow();
  var list = mecha.list();
  // 面板白名单：勾选后只投影所选机甲（按勾选顺序）；空 = 未配置，全部显示
  if (showIds.length) {
    var picked = [];
    for (var k = 0; k < showIds.length; k++) {
      for (var j = 0; j < list.length; j++) {
        if (list[j].mechaId === showIds[k]) {
          picked.push(list[j]);
          break;
        }
      }
    }
    list = picked;
  }
  var rep = mecha.repairers();

  // 圣杯本地扣减：控制器读数未变时先按本地消耗降次数；读数变化（服务端数据到）即清覆盖
  if (rep.grail) {
    if (rep.grail.times !== grailBase) {
      grailBase = rep.grail.times;
      grailSpent = 0;
    } else if (grailSpent > 0) {
      rep.grail.times = Math.max(0, rep.grail.times - grailSpent);
    }
  }

  var canRepair = hasAnyRepair(rep);
  var next = [];
  for (var i = 0; i < list.length; i++) {
    var m = list[i];
    var prev = prevStates[m.mechaId];
    if (m.state === 5) {
      if (prev !== 5) {
        // 刚转入损坏：cureCd-now 即本次维修总时长（cureCd 是服务器落定的到点时刻）
        var total = m.cureCd - now;
        cureTotals[m.mechaId] = total > 5 ? total : RING_TOTAL_FALLBACK_SEC;
      } else if (!(cureTotals[m.mechaId] > 0)) {
        // 首见即已损坏：剩余当总（环从当前比例开始走），不假装满环
        cureTotals[m.mechaId] = Math.max(60, m.cureCd - now);
      }
    } else {
      delete cureTotals[m.mechaId];
    }
    prevStates[m.mechaId] = m.state;
    var hp = marchHp[m.mechaId];
    next.push({
      mechaId: m.mechaId,
      name: m.name,
      level: m.level,
      skinId: m.skinId,
      armyType: m.armyType,
      state: m.state,
      marching: m.marching,
      cureCd: m.cureCd,
      ringTotal: cureTotals[m.mechaId] || 0,
      hpRatio: hp && hp.full > 0 ? Math.max(0, Math.min(1, hp.cur / hp.full)) : -1,
      iconPath: mecha.iconPath(m.mechaId, m.skinId),
      repairOptions: m.state === 5 && canRepair ? [1] : [],
    });
  }
  mechas = next;
  repairers = rep;
  lastRefreshMs = Date.now();
  if (view) {
    view.update({
      mechas: mechas,
      repairers: repairers,
      now: now,
      autoOrder: autoOrder,
      autoOff: normAutoOff(Object.keys(autoOff)),
    });
  }
}

/**
 * 成功后补刷（推送迟到的兜底）。
 */
function scheduleAckRefresh() {
  if (!ctxRef || !ctxRef.alive()) return;
  for (var i = 0; i < ACK_REFRESH_DELAYS.length; i++) {
    ctxRef.setTimeout(refresh, ACK_REFRESH_DELAYS[i]);
  }
}

/**
 * 发送前权威复核：重读一次该机甲状态，已不再损坏则不发（防环过期误发）。
 * @param {number} mechaId 机甲 id
 * @returns {object|null} 最新投影；列表里已消失回 null
 */
function reread(mechaId) {
  var list = mecha.list();
  for (var i = 0; i < list.length; i++) {
    if (list[i].mechaId === mechaId) return list[i];
  }
  return null;
}

/**
 * 行军当前所在格（线性插值）：返程（state=3）从 target 回插 begin；去程（state=1）从 begin
 * 插向 target；到达/驻留/采集等其余状态取 target（驻防点即行军实体位置）。
 * 行军路径为直线，插值坐标与队列实际位置一致；时刻字段缺失时退回 target。
 * @param {{tx:number, ty:number, bx:number, by:number, st:number, startAt:number, arriveAt:number, retStart:number, retArrive:number}} hp 账本条目
 * @param {number} now 服务器秒
 * @returns {{x:number, y:number}}
 */
function marchPos(hp, now) {
  var x = hp.tx;
  var y = hp.ty;
  var p;
  if (hp.st === 3 && hp.retStart > 0 && hp.retArrive > hp.retStart) {
    p = Math.max(0, Math.min(1, (now - hp.retStart) / (hp.retArrive - hp.retStart)));
    x = hp.tx + (hp.bx - hp.tx) * p;
    y = hp.ty + (hp.by - hp.ty) * p;
  } else if (hp.st === 1 && hp.startAt > 0 && hp.arriveAt > hp.startAt) {
    p = Math.max(0, Math.min(1, (now - hp.startAt) / (hp.arriveAt - hp.startAt)));
    x = hp.bx + (hp.tx - hp.bx) * p;
    y = hp.by + (hp.ty - hp.by) * p;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * 出征机甲定位：点坞内图标把镜头跳到机甲所在位置（行军队列当前位置；驻防即驻防点）。
 * 两条腿：① flyTo 到插值出的队列当前格（任何图都生效，保证镜头必动）；
 * ② 新图系统下再 flyMarch 原生聚焦（游戏会锁镜头/弹行军信息，旧图无该 action 处理分支）。
 * 点击时先权威复核状态（已回城且无账本不再跳）；账本缺失（坞后开错过出发推送）顺手补拉 856。
 * @param {object} m 机甲投影
 */
function focusMarch(m) {
  if (!ctxRef || !ctxRef.alive()) return;
  var hp = marchHp[m.mechaId];
  var cur = reread(m.mechaId);
  var marching = !!cur && cur.state === 4;
  if (!marching && !hp) {
    log.info('march focus skipped: mecha not marching. mecha=%s', m.mechaId);
    if (view) view.toast('该机甲当前未出征');
    refresh();
    return;
  }
  if (!hp) {
    log.info('march focus skipped: march ledger missing. mecha=%s', m.mechaId);
    if (view) view.toast('行军信息未同步，稍后重试');
    pullMarches();
    return;
  }
  var pos = marchPos(hp, mecha.serverNow());
  var r1 = nav.flyTo({ x: pos.x, y: pos.y, z: null, subMap: null, click: false });
  var r2 = nav.flyMarch({ marchId: hp.marchId, marchType: hp.marchType });
  if (r1.ok || r2.ok) {
    log.info(
      'march focus ok. mecha=%s;march=%s;xy=(%s,%s);st=%s;flyMarch=%s',
      m.mechaId,
      hp.marchId,
      pos.x,
      pos.y,
      hp.st,
      r2.ok,
    );
    return;
  }
  log.warn(
    'march focus failed. mecha=%s;march=%s;type=%s;err=%s/%s',
    m.mechaId,
    hp.marchId,
    hp.marchType,
    r1.err,
    r2.err,
  );
  if (view) view.toast('定位失败，请在世界地图内重试', true);
}

/**
 * 修理技能（5531）：走原生 useMechaRepairSkill 保证游戏实例 specialSkillInfo 同步。
 * 原生回调仅成功时触发，4s 无应答按「已发送」收口（不确定态，外层不降级以免重复消耗）。
 * @param {object} m 机甲投影
 * @param {object} opt 选项 {skillId}
 * @returns {Promise<{ok:boolean, code:number, reason?:string}>}
 */
function sendSkill(m, opt) {
  var inst = mecha.native();
  if (!inst || typeof inst.useMechaRepairSkill !== 'function') {
    log.warn(
      'skill repair unavailable: MechaController instance missing (open hangar once). mecha=%s;skill=%s',
      m.mechaId,
      opt.skillId,
    );
    return Promise.resolve({ ok: false, code: -1, reason: 'native-missing' });
  }
  sending.skill = true;
  var settled = false;
  return new Promise(function (resolve) {
    var settle = function (res) {
      if (settled) return;
      settled = true;
      sending.skill = false;
      if (ctxRef && ctxRef.alive()) refresh();
      resolve(res);
    };
    try {
      inst.useMechaRepairSkill(opt.skillId, m.mechaId, function () {
        log.info('skill repair ack. mecha=%s;skill=%s', m.mechaId, opt.skillId);
        settle({ ok: true, code: 0 });
      });
    } catch (e) {
      log.warn(
        'skill repair send threw. mecha=%s;skill=%s;err=%s',
        m.mechaId,
        opt.skillId,
        e && e.message,
      );
      settle({ ok: false, code: -1 });
      return;
    }
    if (ctxRef) {
      ctxRef.setTimeout(function () {
        settle({ ok: true, code: 0, uncertain: true });
      }, SKILL_ACK_TIMEOUT_MS);
    }
  });
}

/**
 * 城防技能（1753）：req {skinId,mechaId}（MechaMainPanel.repairBtnClick 同款组装）。
 * @param {object} m 机甲投影
 * @param {object} opt 选项 {skinId}
 * @returns {Promise<{ok:boolean, code:number}>}
 */
function sendCastle(m, opt) {
  var net = ctxRef && ctxRef.net;
  if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, code: -1 });
  sending.castle = true;
  return net
    .sendGuarded(
      CMD_USE_CITY_SKILL,
      { skinId: opt.skinId, mechaId: m.mechaId },
      {
        onError: function (err, cmd) {
          log.warn('castle repair send failed. cmd=%d;err=%s', cmd, err && err.message);
        },
      },
    )
    .then(function (ret) {
      sending.castle = false;
      var code = ret ? ret.code : -1;
      if (!ctxRef || !ctxRef.alive()) return { ok: code === 0, code: code };
      if (code === 0) {
        log.info('castle repair ok. mecha=%s;skin=%s', m.mechaId, opt.skinId);
      } else {
        log.info('castle repair rejected. code=%s;reason=%s', code, (ret && ret.reason) || '-');
      }
      refresh();
      return { ok: code === 0, code: code };
    });
}

/**
 * 圣杯修复（7585）：req {header:{},crossTreasureGrailCureMecha:{mechaSpecId}}（PBV1）。
 * @param {object} m 机甲投影
 * @returns {Promise<{ok:boolean, code:number}>}
 */
function sendGrail(m) {
  var net = ctxRef && ctxRef.net;
  if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, code: -1 });
  sending.grail = true;
  return net
    .sendGuarded(
      CMD_CROSS_TREASURE_GRAIL_CURE_MECHA,
      { header: {}, crossTreasureGrailCureMecha: { mechaSpecId: m.mechaId } },
      {
        protocol: 'sendPB',
        onError: function (err, cmd) {
          log.warn('grail repair send failed. cmd=%d;err=%s', cmd, err && err.message);
        },
      },
    )
    .then(function (ret) {
      sending.grail = false;
      var code = ret ? ret.code : -1;
      if (!ctxRef || !ctxRef.alive()) return { ok: code === 0, code: code };
      if (code === 0) {
        grailSpent += 1; // 控制器读数未刷新前先本地扣减
        log.info('grail repair ok. mecha=%s', m.mechaId);
      } else {
        log.info('grail repair rejected. code=%s;reason=%s', code, (ret && ret.reason) || '-');
      }
      refresh();
      return { ok: code === 0, code: code };
    });
}

/**
 * 维修道具（815）：req {itemid,amount:1,param:String(mechaId)}（ItemUtils.useItem 同款）。
 * @param {object} m 机甲投影
 * @param {object} opt 选项 {itemId}
 * @returns {Promise<{ok:boolean, code:number}>}
 */
function sendItem(m, opt) {
  var net = ctxRef && ctxRef.net;
  if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, code: -1 });
  sending.item = true;
  return net
    .sendGuarded(
      CMD_ITEM_USE,
      { itemid: opt.itemId, amount: 1, param: String(m.mechaId) },
      {
        onError: function (err, cmd) {
          log.warn('item repair send failed. cmd=%d;err=%s', cmd, err && err.message);
        },
      },
    )
    .then(function (ret) {
      sending.item = false;
      var code = ret ? ret.code : -1;
      if (!ctxRef || !ctxRef.alive()) return { ok: code === 0, code: code };
      if (code === 0) {
        log.info('item repair ok. mecha=%s;item=%s', m.mechaId, opt.itemId);
      } else {
        log.info(
          'item repair rejected. code=%s;reason=%s;item=%s',
          code,
          (ret && ret.reason) || '-',
          opt.itemId,
        );
      }
      refresh();
      return { ok: code === 0, code: code };
    });
}

/**
 * 归一自动维修手段顺序：只收已知 kind、去重；缺失项按默认序补尾（老存档/脏数据自愈）。
 * @param {any} v 面板配置里的 autoOrder
 * @returns {string[]}
 */
function normAutoOrder(v) {
  var seen = Object.create(null);
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (AUTO_KIND_DEFAULT_ORDER.indexOf(k) < 0 || seen[k]) continue;
    seen[k] = 1;
    out.push(k);
  }
  for (var j = 0; j < AUTO_KIND_DEFAULT_ORDER.length; j++) {
    var d = AUTO_KIND_DEFAULT_ORDER[j];
    if (!seen[d]) out.push(d);
  }
  return out;
}

/**
 * 归一「不参与自动」集合：只收已知 kind、去重。
 * @param {any} v 面板配置里的 autoOff
 * @returns {string[]}
 */
function normAutoOff(v) {
  var out = [];
  var arr = Array.isArray(v) ? v : [];
  for (var i = 0; i < arr.length; i++) {
    var k = String(arr[i] || '');
    if (AUTO_KIND_DEFAULT_ORDER.indexOf(k) >= 0 && out.indexOf(k) < 0) out.push(k);
  }
  return out;
}

/**
 * 自动维修候选链（顺序 = 面板 autoOrder，可勾选排除；同 kind 内沿用 repairers 快照顺序）：
 * 默认 城防（每日限次+CD，可再生）→ 维修道具（可囤）→ 圣杯（夺宝期额度）→ 修理技能（齐套一次性）。
 * @param {object|null} rep repairers 快照
 * @returns {object[]} {key,kind,label,skillId?,skinId?,itemId?}[]
 */
function autoCandidates(rep) {
  var byKind = { castle: [], item: [], grail: [], skill: [] };
  var out = [];
  if (!rep) return out;
  if (rep.castle && rep.castle.active) {
    byKind.castle.push({
      key: 'castle',
      kind: 'castle',
      skinId: rep.castle.skinId || 0,
      label: '城防技能',
    });
  }
  (rep.items || []).forEach(function (it) {
    if (it.amount > 0) {
      byKind.item.push({
        key: 'item:' + it.itemId,
        kind: 'item',
        itemId: it.itemId,
        label: it.name || '道具 ' + it.itemId,
      });
    }
  });
  if (rep.grail && rep.grail.times > 0) {
    byKind.grail.push({ key: 'grail', kind: 'grail', label: '圣杯修复' });
  }
  (rep.skills || []).forEach(function (s) {
    if (s.times > 0) {
      byKind.skill.push({
        key: 'skill:' + s.skillId,
        kind: 'skill',
        skillId: s.skillId,
        label: s.name || '修理技能 ' + s.skillId,
      });
    }
  });
  autoOrder.forEach(function (k) {
    if (autoOff[k]) return;
    out = out.concat(byKind[k]);
  });
  return out;
}

/**
 * 降级候选：候选链里跳过已试过的手段与正在发送中的通道。
 * @param {Object<string, boolean>} tried 已尝试手段 key 集合
 * @returns {object|null}
 */
function nextCandidate(tried) {
  var list = autoCandidates(repairers);
  for (var i = 0; i < list.length; i++) {
    if (!tried[list[i].key] && !sending[list[i].kind]) return list[i];
  }
  return null;
}

/**
 * 按选项分派到四个发送函数。
 * @param {object} m 机甲投影（已复核）
 * @param {object} opt 手段选项
 * @returns {Promise<{ok:boolean, code:number, reason?:string}>}
 */
function dispatch(m, opt) {
  if (opt.kind === 'skill') return sendSkill(m, opt);
  if (opt.kind === 'castle') return sendCastle(m, opt);
  if (opt.kind === 'grail') return sendGrail(m);
  if (opt.kind === 'item') return sendItem(m, opt);
  return Promise.resolve({ ok: false, code: -1 });
}

/**
 * 失败文案：原生不可用单独提示，服务器拒绝带码，未发出/超时按「未确认」。
 * @param {{ok:boolean, code:number, reason?:string}} res 发送结果
 * @param {object} opt 手段选项
 * @returns {string}
 */
function failText(res, opt) {
  if (res.reason === 'native-missing') return '修理技能不可用（需先打开机库加载）';
  if (res.code > 0) return opt.label + '被拒（' + res.code + '）';
  return '请求未确认，请稍后查看';
}

/**
 * 自动维修：首选被服务器明确拒绝（code>0）时降一级换下一可用手段，最多 AUTO_FAILOVER_MAX 次；
 * code<=0（未发出/超时/在途）可能已生效，不换手段（避免重复消耗）。
 * @param {object} m 机甲投影（已复核）
 * @param {object} first 首选手段（view 的自动选择）
 */
function runAuto(m, first) {
  var tried = Object.create(null);
  tried[first.key] = true;
  var failovers = 0;

  function attempt(cur, opt) {
    dispatch(cur, opt).then(function (res) {
      if (!ctxRef || !ctxRef.alive()) return;
      if (res.ok) {
        if (view) view.toast(opt.label + '已使用');
        scheduleAckRefresh();
        return;
      }
      if (res.code <= 0) {
        log.info(
          'auto repair uncertain. mecha=%s;opt=%s;code=%s;reason=%s',
          m.mechaId,
          opt.key,
          res.code,
          res.reason || '-',
        );
        if (view) view.toast(failText(res, opt));
        return;
      }
      var now = reread(m.mechaId);
      if (!now || now.state !== 5) {
        if (view) view.toast('该机甲已不再损坏');
        return;
      }
      if (failovers >= AUTO_FAILOVER_MAX) {
        log.info(
          'auto repair aborted: failover exhausted. mecha=%s;opt=%s;code=%s',
          m.mechaId,
          opt.key,
          res.code,
        );
        if (view) view.toast(failText(res, opt), true);
        return;
      }
      var next = nextCandidate(tried);
      if (!next) {
        log.info('auto repair aborted: no candidate left. mecha=%s;code=%s', m.mechaId, res.code);
        if (view) view.toast(failText(res, opt), true);
        return;
      }
      failovers++;
      tried[next.key] = true;
      log.info(
        'auto repair failover. mecha=%s;from=%s;to=%s;code=%s',
        m.mechaId,
        opt.key,
        next.key,
        res.code,
      );
      if (view) view.toast(opt.label + '被拒（' + res.code + '），改用' + next.label);
      attempt(now, next);
    });
  }

  attempt(m, first);
}

/**
 * 确认气泡提交入口：发送前权威复核一次（已不损坏/已消失则不动作）。
 * 自动模式（默认）被拒降一级；手动选择即契约，被拒不换手段。
 * @param {object} m 机甲投影
 * @param {object} opt 手段选项 {key,kind,label,skillId?,skinId?,itemId?}
 * @param {'auto'|'manual'} [mode] 选择方式（view 传入；缺省按手动处理，不降级）
 */
function onRepairSubmit(m, opt, mode) {
  if (!ctxRef || !ctxRef.alive()) return;
  if (!opt) return;
  if (sending[opt.kind]) {
    if (view) view.toast('请求发送中，请稍候');
    return;
  }
  var cur = reread(m.mechaId);
  if (!cur || cur.state !== 5) {
    log.debug('repair skipped: mecha not damaged anymore. mecha=%s', m.mechaId);
    if (view) view.toast('该机甲已不再损坏');
    refresh();
    return;
  }
  if (mode === 'auto') {
    runAuto(cur, opt);
    return;
  }
  dispatch(cur, opt).then(function (res) {
    if (!ctxRef || !ctxRef.alive()) return;
    if (res.ok) {
      if (view) view.toast(opt.label + '已使用');
      scheduleAckRefresh();
      return;
    }
    if (view) view.toast(failText(res, opt), res.code > 0);
  });
}

/**
 * 原生浮层让位同步：世界地图上任何游戏原生面板（邮件/活动/系统确认框…）打开时，DOM 层机甲坞
 * 无法被 canvas 内 UI 自然压住，只能整坞隐藏让位；面板关完再恢复。
 * 事件驱动为主（Open 事件先于 ShowUI 派发，不必等面板真身出现；此时 DataPool 尚未落位，
 * 故 forceHide 直接隐藏；Close 事件在 LastCloseUI 拆除后派发，重扫即准确），
 * 1s tick 每拍重扫兜底（预制体加载失败/丢事件/系统模态等无事件路径可自愈）。
 * 只在遮挡态翻转发日志，不随笔画刷屏。
 * @param {boolean} [forceHide] true=强制按“即将遮挡”处理（OpenUIEvent 路径）
 */
function syncCover(forceHide) {
  if (!view) return;
  var now = !!forceHide;
  var names = [];
  if (!now) {
    var ret = ui.covered();
    now = !!(ret && ret.covered);
    names = (ret && ret.names) || [];
  }
  if (now === covered) return;
  covered = now;
  view.setCovered(now);
  if (now) log.debug('dock hidden by native ui. panels=%s', names.join(',') || '-');
  else log.debug('dock restored: no native ui panel open.');
}

/** 每秒 tick：刷新环比例 + 兜底对账 */
function tick() {
  if (!ctxRef || !ctxRef.alive() || !view) return;
  syncCover();
  var now = mecha.serverNow();
  view.tick(now);
  if (Date.now() - lastRefreshMs >= REFRESH_EVERY_MS) {
    pullMarches();
    refresh();
  }
}

/**
 * 面板配置变更（reactor setConfig 调用）：白名单/自动手段顺序即时生效（运行中重投影一次）。
 * @param {object} cfg 面板配置（已由 toModuleCfg 归一）
 */
function configure(cfg) {
  showIds = [];
  var ids = cfg && Array.isArray(cfg.showIds) ? cfg.showIds : [];
  for (var i = 0; i < ids.length; i++) {
    var id = Number(ids[i]) || 0;
    if (id > 0) showIds.push(id);
  }
  autoOrder = normAutoOrder(cfg && cfg.autoOrder);
  autoOff = Object.create(null);
  var off = normAutoOff(cfg && cfg.autoOff);
  for (var j = 0; j < off.length; j++) autoOff[off[j]] = 1;
  if (ctxRef && ctxRef.alive()) refresh();
}

/**
 * 运行：建视图 + 订阅推送/应答 + 首拉 + 1s tick。
 * reactor pause 会自动摘除 ctx.on.* 触发器与托管定时器；视图在 pause 钩子里自收。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  view = createView({
    onRepairClick: function (m) {
      if (view) view.requestConfirm(m, mecha.serverNow());
    },
    onSubmit: onRepairSubmit,
    onIdleClick: function (m) {
      // 出征中（含驻防/采集等带出门状态）：点图标把镜头定位到行军所在位置；
      // 账本有行军轨迹即跳（驻防态 ACL 未判 4 时也生效），否则只 toast 状态
      if (m.state === 4 || marchHp[m.mechaId]) {
        focusMarch(m);
        return;
      }
      if (view) view.toast(m.name + '：' + stateText(m.state));
      // 点击非出征机甲（state!=4 且账本无）：只提示状态——此处是 dashcam 核对的观测点
      log.info(
        'mecha click idle. mecha=%s;state=%s;marching=%s;hasLedger=%s',
        m.mechaId,
        m.state,
        !!m.marching,
        !!marchHp[m.mechaId],
      );
    },
    onGeomChange: function (g) {
      // 拖拽落点持久化（竖直相对底部）；写盘失败静默，下次拖拽再试
      try {
        Promise.resolve(storage.set(GEOM_KEY, g)).catch(function () {});
      } catch (e) {}
    },
  });
  view.show();
  // 原生浮层让位：面板打开即藏（事件载荷是面板名，不能透传给 syncCover，否则 close 载荷
  // 会被当成 forceHide 误隐藏），关闭后重扫恢复；启动时先同步一次（坞运行前已开面板）
  ctx.on.event(ui.events.open, function () {
    syncCover(true);
  });
  ctx.on.event(ui.events.close, function () {
    syncCover();
  });
  syncCover();
  // 几何存档：读盘失败（命名空间未设等）静默用默认位置
  storage
    .get(GEOM_KEY)
    .then(function (g) {
      if (g && view) view.setGeom(g);
    })
    .catch(function () {});
  ctx.on.push(PUSH_MECHA_ONE_CHANGE, refresh);
  ctx.on.push(PUSH_MECHA_PART_CHANGE, refresh);
  ctx.on.push(PUSH_MECHA_SKILL_INFOS, refresh);
  ctx.on.push(PUSH_USER_MARCH_INFO, function (ev) {
    ingestMarch(ev && ev.data);
    refresh();
  });
  ctx.on.resp(CMD_MECHA_GET_ALL, refresh);
  ctx.on.resp(CMD_GET_ALL_MY_MARCH_INFO, function (ev) {
    ingestMarchSnapshot(ev && ev.data);
    refresh();
  });
  ctx.on.resp(CMD_MECHA_USE_SPECIAL_SKILL, function () {
    sending.skill = false;
    refresh();
  });
  pullAll();
  pullMarches();
  refresh();
  ctx.setInterval(tick, 1000);
  log.info('started.');
}

/**
 * 暂停：销毁视图并清运行态（rev/推送订阅由 reactor 统一摘除；损坏总时长与血量账本保留，
 * 分母不复学——幽灵 march 由下次 856 快照对账清）。
 */
function pause() {
  if (view) {
    view.destroy();
    view = null;
  }
  ctxRef = null;
  mechas = [];
  repairers = null;
  sending = Object.create(null);
  lastRefreshMs = 0;
  covered = false;
  log.info('paused.');
}

reactor.register({
  id: 'mechaDock',
  label: '机甲坞',
  storageKey: 'pocketcc.feat.mechaDock',
  symbols: ['dataCenter', 'tableManager', 'localManager', 'mechaController'],
  // 世界地图全部战场形态（天梯/盟决/征服者/无双各族）都显示；秘境由 world 门控隔离统一拦
  kinds: ['homeland', 'cross'],
  places: ['world'],
  defaults: { enabled: false, showIds: [], autoOrder: AUTO_KIND_DEFAULT_ORDER.slice(), autoOff: [] },
  fields: [
    {
      key: 'showIds',
      label: '显示的机甲',
      type: 'multiopts',
      // 机甲名较长（4~6 字）：列宽抬到 96px 尽量单行，超宽时由 .pc-mopt 换行兜底
      gridMin: 96,
      // 选项 = 当前列表（ACL 同口径：无无双服时不含主题机甲；面板每次打开重新求值）；
      // 数据面异常时返回空选项，不让面板渲染报错（列表由坞自身兜底）
      options: function () {
        try {
          var list = mecha.list();
          var out = [];
          for (var i = 0; i < list.length; i++) {
            out.push({ value: list[i].mechaId, label: list[i].name });
          }
          return out;
        } catch (e) {
          return [];
        }
      },
      hint: '不勾选 = 全部显示；勾选后只显示所选机甲（按勾选顺序排列）。列表与坞内数据同源。',
    },
    {
      key: 'autoOrder',
      type: 'sortlist',
      checkable: true,
      offKey: 'autoOff',
      label: '自动维修手段（越靠上越优先）',
      // 全量源：新版本新增手段时，老存档自动补到末尾（sortlist all 追加语义）
      all: function () {
        return AUTO_KIND_DEFAULT_ORDER.slice();
      },
      resolve: function (kind) {
        return [{ id: kind, name: AUTO_KIND_LABELS[kind] || String(kind) }];
      },
      hint: '勾选 = 允许自动使用；拖手柄或按 ↑↓ 调整优先级。未勾选的手段仍可在手动列表里选。',
    },
  ],
  toModuleCfg: function (c) {
    var ids = c && Array.isArray(c.showIds) ? c.showIds : [];
    var picked = [];
    for (var i = 0; i < ids.length; i++) {
      var id = Number(ids[i]) || 0;
      if (id > 0) picked.push(id);
    }
    return {
      enabled: !!(c && c.enabled),
      showIds: picked,
      autoOrder: normAutoOrder(c && c.autoOrder),
      autoOff: normAutoOff(c && c.autoOff),
    };
  },
  configure: configure,
  run: run,
  pause: pause,
});
