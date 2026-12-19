/**
 * 城市技能-皮肤技能自动释放（reactor 说明书形态）
 *
 * 四个城市皮肤技能，冷却到点后自动放（USE_CITY_SKILL 1753），按载荷分两种形态：
 *   - 送礼（skill_type 7）{skinId,targetUid}：玫花幽香(1771000) / 芳心萌动(1772000)，
 *     各自独立开关，可向用户输入的指定 UID 赠送；
 *   - 自身施放（默认分支）{skinId}：贪婪之触(1768000) / 浴火重生(1773000)，
 *     各自独立开关，无 UID（报文实证 dashcam 20261216T170630：两次 1753 均只带 skinId）。
 *
 * 网络一律走 reactor 注入的 ctx.net（promise 封装）：send(cmd, data) → Promise<Ret{code,data,ok}>，isSending(cmd) 查在途。
 *   三条协议铁律（target=null、ensureServerResponse=false、无 clickInfo）由 net 封装内部固定，这里不再关心。
 *   注意：net.send 的 ret.data 是原始 JSON 字符串 d（Ret 不再自动 parse），需自行 JSON.parse。
 *
 * 判据（口径同游戏 PlayerSkillCastleItem）：
 *   读 DataCenter.DATA：
 *     - DATA.ServerTime：服务器时钟，单位「秒」。
 *     - DATA.UserData.MyCastleFace[skinId]：皮肤是否拥有且生效——d && (d.endTime > ServerTime || d.endTime === -1)。
 *     - getCitySkillDataById(skinId) / GET_CITY_SKILL_DATA(1752) 应答：{skinId, endTime(冷却到,秒), dailyCnt(仅统计，不门控)}。
 *   就绪 = 已拥有 && endTime <= ServerTime。
 *     这四个技能按「只有冷却、无每日次数」处理（1752 实测 dailyCnt 恒 0；送礼两项原文即如此口径）。
 *     若某个自身施放技能其实带 times_perday，被拒会走退避阶梯，不会空转打爆限额。
 *
 * 释放（见 PlayerSkillCastleItem：送礼分支 skill_type=7，其余走默认分支）：
 *   req send USE_CITY_SKILL(1753)：送礼 {skinId,targetUid:"<字符串>"} / 自身施放 {skinId}
 *   → 应答 d={skinId,startTime,endTime,dailyCnt,reward?}（自身形态实证同字段，reward 未观测）。
 *   各技能一个开关，独立判定、独立发送；纯协议发包，绝不改写本地游戏数据（feat 只读+发包铁律）。
 *   自身施放形态不做「战损/采集」类条件判定——策略就是冷却到期即放（与送礼两项一致，用户拍板）。
 *
 * 触发模型（轮询为主，无可靠专用推送）：
 *   1) 每轮先 1752 拉最新冷却（读请求，幂等）；
 *   2) 就绪即放；未就绪按冷却到期点(endTime)精确排下一次复查（无每日次数概念，不看次日重置）；
 *   3) 未拥有 / 送礼项 UID 未填 → 本轮跳过，降 idleInterval 兜底复查（皮肤随时可能购买）；
 *   4) 本轮真放出去 → busy 短间隔续跑（另一技能可能也待放）。
 *
 * 调度由 core/cycle.js 提供单飞闸门与异常 fallback（tick 内部 1752/1753 均已自内堆异常，cycle 仅作为防御兼停摆护栏）；
 *   pause 后 alive()=false，cycle 自然停摆，resume 时 run 重新 kick。
 *
 * 生命周期由 reactor 托管：install/configure/run 三个钩子，places 门控限定 base/world（Home/NWorldMap），战斗态暂停。
 */
import { sleep } from '../../../core/util.js';
import { createLog } from '../../../core/log.js';
import { game } from '../../../core/game.js';
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';

import { CMD_USE_CITY_SKILL, CMD_GET_CITY_SKILL_DATA } from './constants.js';
import { normSkill, needsUid, useBody } from './rules.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=CITY_SKILL） */
const log = createLog('CITY_SKILL');

/** @type {number} 玫花幽香 skinId（用户提供，与抓包报文一致） */
const SKILL_ROSE = 1771000;

/** @type {number} 芳心萌动 skinId（用户提供） */
const SKILL_HEART = 1772000;

/** @type {number} 贪婪之触 skinId（自身施放；用户提供，报文实证 dashcam 20261216T170630 首次 1753） */
const SKILL_GREED = 1768000;

/** @type {number} 浴火重生 skinId（自身施放；用户提供，报文实证 dashcam 20261216T170630 第二次 1753） */
const SKILL_REBIRTH = 1773000;

/** @type {number} 冷却/重置到点后的复查余量（毫秒），避免贴着边界秒被服务器判未到期 */
const CD_BUFFER_MS = 1000 * 3;

/** @type {number} 技能连发之间的间隔，规避 1753 过快被服务器限流 */
const CAST_GAP_MS = 1000 * 2;

/**
 * 释放失败退避阶梯（毫秒）：连续失败按此递增，末项封顶（=idleInterval，最慢也就 10 分钟一轮）。
 * 用途：UID 填错 / 被服务器拒绝等失败不再无限狂发；改配置（configure）即清零复活。
 * @type {number[]}
 */
const BACKOFF_MS = [1000 * 30, 1000 * 60, 1000 * 180, 1000 * 60 * 10];

/** @type {number} 排程唤醒的最小间隔（毫秒），防 0 延迟忙循环 */
const MIN_WAKE_MS = 1000 * 5;

/**
 * 内置调优常量（面板仅出启用开关与 UID 输入，不暴露这些项）
 * @type {object}
 */
const cfg = {
  /** 本轮真放出去后的勤扫间隔（另一技能可能也待放） */
  busyInterval: 1000 * 15,

  /** 无可放（未拥有/UID 未填/都在冷却但取不到精确点）时的兜底复查间隔 */
  idleInterval: 1000 * 60 * 10,
};

/**
 * 待办技能项（由 toModuleCfg 从面板配置产出并经 rules.normSkill 归一）：{skinId, enabled, mode, uid}
 * mode='gift' 送礼（需 uid）/ 'self' 自身施放（不需要 uid）。
 * @type {Array<{skinId:number, enabled:boolean, mode:'gift'|'self', uid:string}>}
 */
var skills = [];

/** @type {object|null} DataCenter.DATA */
var data;
/** @type {object|null} 网络底座（promise 封装 pocketcc.net） */
var net;

/** @type {object|null} reactor 注入的上下文；alive() 反映运行态，pause 后置否让在飞检查自然退出 */
var ctxRef = null;

/** @type {boolean} install 幂等守卫 */
var installed = false;

/** @type {Object<number, {count:number, notBeforeMs:number}>} 各技能失败退避态：连续失败次数 + 下次可重试的墙上时刻(毫秒) */
var failState = Object.create(null);

/**
 * 功能是否仍在运行（定时器与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * 注入模块配置（来自 toModuleCfg）：技能列表 {skinId, enabled, mode, uid}。运行中改动即热更（下一轮 tick 生效）。
 * 任何配置变更都清空失败退避：用户把 UID 改对/开关一翻，下一轮立即重试，不必干等退避窗口。
 * @param {object} partial {skills:Array<{skinId:number, enabled:boolean, mode?:string, uid?:string}>}
 * @returns {object} 当前 {skills}
 */
function configure(partial) {
  if (partial && Array.isArray(partial.skills)) {
    skills = partial.skills.map(normSkill);
  }
  failState = Object.create(null);
  return { skills: skills };
}

// ─────────────────────────── 数据读取 ───────────────────────────

/**
 * 某皮肤是否拥有且生效（口径同 PlayerSkillCastleItem._skillOpen）
 * @param {number} skinId 皮肤 id
 * @param {number} serverTime DATA.ServerTime（秒）
 * @returns {boolean}
 */
function ownsSkin(skinId, serverTime) {
  var ud = data && data.UserData;
  var face = ud && ud.MyCastleFace && ud.MyCastleFace[skinId];
  return !!(face && (face.endTime > serverTime || face.endTime === -1));
}

/**
 * 拉取最新冷却数据，建 skinId → {endTime, dailyCnt} 映射。永不 reject：失败返回空表（调用方回落 getCitySkillDataById）
 * @returns {Promise<Object<number, {endTime:number, dailyCnt:number}>>}
 */
async function refreshSkillData() {
  var map = Object.create(null);
  // 原 try 同时罩 send 与 JSON.parse：sendGuarded 只收闸门/自愈（本点无闸门，gate 关），解析异常仍由同一 catch 兜
  try {
    var ret = await net.sendGuarded(CMD_GET_CITY_SKILL_DATA, {}, { gate: false });
    var d = ret.ok && typeof ret.data === 'string' ? JSON.parse(ret.data) : ret.data || null;
    var list = d && d.skinSkills;
    if (Array.isArray(list)) {
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (it && it.skinId != null) {
          map[it.skinId] = { endTime: Number(it.endTime) || 0, dailyCnt: Number(it.dailyCnt) || 0 };
        }
      }
    }
  } catch (err) {
    log.warn('refresh city skill data error, fallback to cached.', err);
  }
  return map;
}

/**
 * 取某技能当前冷却/次数（1752 表优先，缺失回落内存 getCitySkillDataById）。无数据视为从未用过（endTime=0,count=0）
 * @param {number} skinId 皮肤 id
 * @param {Object<number, object>} map 1752 拉回的映射
 * @returns {{endTime:number, dailyCnt:number}}
 */
function skillState(skinId, map) {
  var hit = map[skinId];
  if (hit) return hit;
  var ud = data && data.UserData;
  var obj = ud && ud.getCitySkillDataById ? ud.getCitySkillDataById(skinId) : null;
  if (obj) return { endTime: Number(obj.CDTime) || 0, dailyCnt: Number(obj.Count) || 0 };
  return { endTime: 0, dailyCnt: 0 };
}

// ─────────────────────────── 调度（已交给 cycle） ───────────────────────────

// ─────────────────────────── 检查 + 赠送 ───────────────────────────

/**
 * cycle 单轮：1752 拉冷却 → 逐个启用的技能判拥有/就绪 → 就绪则赠 → 返回下拍 delay（毫秒），交给 cycle arm。
 * 排程统一到「墙上毫秒」口径（wakes 数组）：冷却用 (endTime-serverTime)*1000 + now 换算，退避直接取 notBeforeMs。
 * 本函数内 refreshSkillData / castSkill 都自内堆异常（永不 reject）；cycle 另兜一层 fallback 作为防御护栏。
 * @returns {Promise<number>} 下拍 delay（毫秒）；0 = 立即再跑（alive=false 或 pending 补扫）。
 */
async function tick() {
  var now = Date.now();
  var serverTime = (data && data.ServerTime) || 0;
  var wakes = []; // 各技能下次应复查的绝对墙上时刻(毫秒)
  var didGift = false;
  var map = await refreshSkillData();
  if (!aliveFn()) return 0;

  for (var i = 0; i < skills.length; i++) {
    var s = skills[i];
    // 未启用 / （送礼形态）未填 UID → 本轮跳过（降 idle）。这两行是静默分支，补日志便于定位「配置没填上」。
    if (!s.enabled) {
      log.debug('skip skin %d: disabled.', s.skinId);
      continue;
    }
    if (needsUid(s) && !s.uid) {
      log.debug('skip skin %d: uid empty.', s.skinId);
      continue;
    }

    // 退避闸门：上次赠送失败后未到重试点，本轮不碰，只把重试点纳入排程
    var fs = failState[s.skinId];
    if (fs && now < fs.notBeforeMs) {
      wakes.push(fs.notBeforeMs);
      continue;
    }

    if (!ownsSkin(s.skinId, serverTime)) {
      log.debug('skip skin %d: not owned.', s.skinId);
      continue;
    }

    var st = skillState(s.skinId, map);
    var cdOver = st.endTime <= serverTime;

    // 就绪只看冷却：无每日次数限制，同日可用多次（dailyCnt 不参与门控）
    if (cdOver) {
      var r = await castSkill(s, map);
      now = Date.now();
      if (r === 'ok') {
        didGift = true;
        await sleep(CAST_GAP_MS, ctxRef && ctxRef.signal);
        if (!aliveFn()) return 0;
        now = Date.now();
        serverTime = (data && data.ServerTime) || serverTime;
        continue;
      }
      if (r === 'inflight') {
        wakes.push(now + CAST_GAP_MS);
        continue;
      }
      // rejected / error：castSkill() 已按阶梯 bumpFail，把退避重试点纳入排程（不再无限狂发）
      var fs2 = failState[s.skinId];
      if (fs2) wakes.push(fs2.notBeforeMs);
      continue;
    }

    // 未就绪：仅冷却未到，按 endTime 精确排下次复查。server 秒差换算成墙上毫秒
    log.debug(
      'skin %d owned but cooling down: endTime=%d > serverTime=%d (in %ds).',
      s.skinId,
      st.endTime,
      serverTime,
      Math.max(0, st.endTime - serverTime),
    );
    wakes.push(now + Math.max(0, st.endTime - serverTime) * 1000 + CD_BUFFER_MS);
  }

  if (!aliveFn()) return 0;
  if (cycle.pending) return 0; // 本轮在飞时又触发 configure→立即补扫
  now = Date.now();

  if (didGift) return cfg.busyInterval;
  if (wakes.length) {
    var minWake = Math.min.apply(null, wakes);
    var delay = minWake - now;
    // 夹在 [MIN_WAKE_MS, 24h]：1752 应答 endTime(CDTime) 为游戏显式冷却结束时刻，直接睡到该点（+CD_BUFFER_MS），
    // 仅以 24h 硬顶兜住时钟漂移/异常超长值；退避重试点 notBeforeMs 本就远小于此顶，不受影响。
    return Math.min(Math.max(delay, MIN_WAKE_MS), 24 * 3600 * 1000);
  }
  return cfg.idleInterval;
}

const cycle = createCycle({ log: log, alive: aliveFn, run: tick, fallback: cfg.idleInterval });

/**
 * 释放一个技能（1753）：送礼形态带 targetUid，自身施放形态只带 skinId（见 rules.useBody）。
 * 永不 reject；返回结果状态，供 tick 决定是否退避。
 * isSending 去重闸门：1753 在途时返回 'inflight'（瞬态，不计失败退避）。
 * 成功清退避并用应答回读 endTime/dailyCnt 更新本轮 map；被拒/异常按阶梯 bumpFail（不写游戏本地数据）。
 * @param {{skinId:number, mode:'gift'|'self', uid:string}} s 归一化技能项
 * @param {Object<number, object>} map 本轮冷却映射（成功时就地刷新）
 * @returns {Promise<'ok'|'rejected'|'error'|'inflight'>} 释放结果状态
 */
async function castSkill(s, map) {
  var skinId = s.skinId;
  var who = s.mode === 'self' ? 'self' : s.uid;
  if (net.isSending(CMD_USE_CITY_SKILL)) {
    log.debug('skip cast: 1753 in flight. skinId=%d', skinId);
    return 'inflight';
  }
  var threw = false;
  var ret = await net.sendGuarded(CMD_USE_CITY_SKILL, useBody(s), {
    gate: false,
    onError: function () {
      threw = true;
    },
  });
  if (threw) {
    bumpFail(skinId);
    log.warn('cast city skin error, backoff. skinId=%d;mode=%s;target=%s', skinId, s.mode, who);
    return 'error';
  }
  try {
    if (ret.ok) {
      var d = typeof ret.data === 'string' ? JSON.parse(ret.data) : ret.data || null;
      if (d && d.skinId != null) {
        map[d.skinId] = { endTime: Number(d.endTime) || 0, dailyCnt: Number(d.dailyCnt) || 0 };
      }
      delete failState[skinId];
      log.info('cast city skin ok. skinId=%d;mode=%s;target=%s', skinId, s.mode, who);
      return 'ok';
    }
    bumpFail(skinId);
    log.info(
      'cast city skin rejected, backoff. skinId=%d;mode=%s;target=%s;code=%d',
      skinId,
      s.mode,
      who,
      ret.code,
    );
    return 'rejected';
  } catch (err) {
    bumpFail(skinId);
    log.warn(
      'cast city skin error, backoff. skinId=%d;mode=%s;target=%s',
      skinId,
      s.mode,
      who,
      err,
    );
    return 'error';
  }
}

/**
 * 记一次释放失败并推后退避：连续失败次数 +1，按 BACKOFF_MS 阶梯取下次可重试的墙上时刻（末项封顶）。
 * @param {number} skinId 皮肤 id
 * @returns {void}
 */
function bumpFail(skinId) {
  var fs = failState[skinId] || (failState[skinId] = { count: 0, notBeforeMs: 0 });
  fs.count++;
  var idx = Math.min(fs.count - 1, BACKOFF_MS.length - 1);
  fs.notBeforeMs = Date.now() + BACKOFF_MS[idx];
}

// ─────────────────────────── 生命周期 ───────────────────────────

/**
 * 安装：取网络底座 + 数据中心（必需）。技能无每日次数限制，就绪只看冷却，不再需要 GameTools。
 * 必需依赖缺失即失败（reactor 不会激活）。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  if (installed) {
    return true;
  }

  var missing = [];

  net = ctx.net;
  if (!net.install()) {
    missing.push('pocketcc.net');
    net = null;
  }

  var mods = game.requireAll(['DataCenter']);

  data = (mods.DataCenter && mods.DataCenter.DATA) || missing.push('DataCenter');

  if (missing.length) {
    net = null;
    data = null;
    log.warn('install failed. missing=%s', missing.join(';'));
    return false;
  }

  installed = true;
  log.info('installed.');

  return true;
}

/**
 * 运行：复位闸门，立即跑一轮（之后由冷却/次数到期点驱动）。
 * reactor pause 会自动摘除此处登记的触发器并置 alive=false，定时器自然停摆；resume 重新点火。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  log.info('started, %d skill(s).', skills.length);
  // 启动即查一次；本轮结束后 tick 末尾按到期点 / idle 返给 cycle arm
  cycle.kick();
}

/**
 * 向 reactor 注册本功能说明书：places 限定 base/world（Home/NWorldMap），战斗态暂停（offInCombat）。
 */
reactor.register({
  id: 'citySkill',
  label: '城市技能',
  storageKey: 'pocketcc.feat.citySkill',
  symbols: ['dataCenter'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  offInCombat: true,
  defaults: {
    enabled: false,
    roseEnabled: false,
    roseUid: '',
    roseName: '',
    heartEnabled: false,
    heartUid: '',
    heartName: '',
    greedEnabled: false,
    rebirthEnabled: false,
  },
  fields: [
    {
      key: 'roseUid',
      nameKey: 'roseName',
      enableKey: 'roseEnabled',
      label: '玫花幽香',
      hint: '赠送给',
      type: 'uid',
      placeholder: '请输入玩家UID',
    },
    {
      key: 'heartUid',
      nameKey: 'heartName',
      enableKey: 'heartEnabled',
      label: '芳心萌动',
      hint: '赠送给',
      type: 'uid',
      placeholder: '请输入玩家UID',
    },
    {
      key: 'greedEnabled',
      label: '贪婪之触',
      hint: '冷却到点自动释放',
      type: 'checkbox',
    },
    {
      key: 'rebirthEnabled',
      label: '浴火重生',
      hint: '冷却到点自动释放',
      type: 'checkbox',
    },
  ],
  toModuleCfg: function (c) {
    return {
      skills: [
        { skinId: SKILL_ROSE, mode: 'gift', enabled: c.roseEnabled, uid: c.roseUid },
        { skinId: SKILL_HEART, mode: 'gift', enabled: c.heartEnabled, uid: c.heartUid },
        { skinId: SKILL_GREED, mode: 'self', enabled: c.greedEnabled },
        { skinId: SKILL_REBIRTH, mode: 'self', enabled: c.rebirthEnabled },
      ],
    };
  },
  install: install,
  configure: configure,
  run: run,
});
