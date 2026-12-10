/**
 * 邮件自动已读 · 原生邮件模型桥（feat 域 ACL）。
 *
 * 只读 + 调原生动作：不手发 936、不手改本地态（readAllSetOneMailReaded 属游戏内部回调，由原生方法自己调）。
 *   写通道：NMailModel.markReadedAllShowType(group, cb[, subGroups]) —— 内部发 936，
 *           应答回调里逐封标记本地缓存 → 自动补发一次 938 刷新 mailGroupMap/红点 → 最后 cb(936 应答)。
 *   读通道：NMailModel.loadUnreadMailCountByServer(cb) —— 发 938，把 7 组权威计数写回 mailGroupMap 后 cb()。
 *
 * 公开客户端源码锚点（references/游戏逆向/extracted/subpack/NMailModel__NMailModel.js）：
 *   markReadedAllShowType：`NET.send(Mail_nReadedAllMails, {group[,subGroups]}, …)`；cb 收到解析后的
 *     {rewardResult, mailIds}。应答解析失败（null）时**整条回调链不触发**，必须靠超时兜底。
 *   loadUnreadMailCountByServer：`NET.send(MAIL_nUnreadCount_Now, {})`；应答非空才回写缓存并 cb()，
 *     同样可能永不触发。
 *   readAllSetOneMailReaded 跳过 DataConfig 6000147 的功能提醒类邮件 —— 服务端保留这类未读属预期，
 *     不能紧循环重试（调用方用无进展冷却兜底）。
 *
 * 缓存口径：MailData.mailGroupMap[g] = {showType, mails, unreadCount, unRewardCount,
 *   serverAllMallCount, maxCount?, isSupportFilter?, subGroupDatas?}；getMailGroupList() 按 groupkeyList
 *   返回 7 组，每组的 showType 即 936 的 group 参数。mailManager 随 SubpackMain 晚加载：
 *   probe 失败不缓存、逐轮自愈重探；本模块全部 fail-safe（不抛异常、不 reject）。
 */
import { game } from '../../../core/game.js';
import { createAcl } from '../../../core/acl-engine.js';
import { CMD_MAIL_READ_ALL, CMD_MAIL_UNREAD_COUNT, MAIL_GROUPS } from './constants.js';

const { log, probe, SYM, registerCaps } = createAcl('MAILREAD');

/** @type {string[]} mailManager 必须具备的方法面（缺一即视为未就绪，等下一轮重探） */
const MANAGER_METHODS = [
  'getMailGroupList',
  'getUnreadByGroup',
  'getUnRewardByGroup',
  'loadUnreadMailCountByServer',
  'markReadedAllShowType',
];

/** @type {number} 调用方未给超时时使用的默认等待（毫秒）：与 index 的 READ_TIMEOUT_MS 同量级 */
const DEFAULT_TIMEOUT_MS = 15 * 1000;

/**
 * 数值归一：任何非有限值一律回 0（服务器缺字段/形态漂移时不把 NaN 带进闸门比较）。
 * @param {*} v
 * @returns {number}
 */
function toInt(v) {
  var n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 邮件管理器（MailData.mailManager = NMailModel 实例）。由 SubpackMain 载入时挂上，
 * 早于它探测会拿不到——probe 成功才缓存，失败逐轮自愈重探。
 * @returns {object|null}
 */
function mailManager() {
  return probe('mailAutoRead.manager', function () {
    var m = game.get(SYM.modules.mailData);
    var mm = m && m.mailManager;
    if (!mm) return null;
    for (var i = 0; i < MANAGER_METHODS.length; i++) {
      if (typeof mm[MANAGER_METHODS[i]] !== 'function') return null;
    }
    return mm;
  });
}

/**
 * 读某组计数（兜底路径用 getUnreadByGroup 等 getter；取不到按 0）。
 * @param {object} mm mailManager
 * @param {string} method getter 名
 * @param {number} group 展示分组值
 * @returns {number}
 */
function readNum(mm, method, group) {
  if (typeof mm[method] !== 'function') return 0;
  try {
    return toInt(mm[method](group));
  } catch (e) {
    return 0;
  }
}

/**
 * 读全部分组的本地缓存计数（纯读，零发包）。
 * 主路径走 getMailGroupList()：组数/组号以游戏运行时为准（7 组是当前实证，不写死语义）；
 * 列表为空或形态漂移时退回 MAIL_GROUPS 常量 + 单组 getter（此时 total 可能读不到，
 * 与原生「serverAllMallCount>0 才发」口径一致地保守跳过）。
 * @param {object} mm mailManager
 * @returns {Array<{group:number, unread:number, unreward:number, total:number}>} 按 group 升序
 */
function readGroups(mm) {
  var out = [];
  var list;
  try {
    list = mm.getMailGroupList();
  } catch (e) {
    list = null;
  }
  if (Array.isArray(list)) {
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      var g = toInt(it && it.showType);
      if (!(g > 0)) continue;
      out.push({
        group: g,
        unread: toInt(it.unreadCount),
        unreward: toInt(it.unRewardCount),
        total: toInt(it.serverAllMallCount),
      });
    }
  }
  if (!out.length) {
    for (var j = 0; j < MAIL_GROUPS.length; j++) {
      var gj = MAIL_GROUPS[j];
      out.push({
        group: gj,
        unread: readNum(mm, 'getUnreadByGroup', gj),
        unreward: readNum(mm, 'getUnRewardByGroup', gj),
        total: readNum(mm, 'getAllMailCountByGroup', gj),
      });
    }
  }
  out.sort(function (a, b) {
    return a.group - b.group;
  });
  return out;
}

/**
 * 条目数组 → 面板/闸门用的 {group: {unread, unreward, total}} 映射 + 未读总和。
 * @param {Array<{group:number, unread:number, unreward:number, total:number}>} entries
 * @returns {{groups:Object<number,{unread:number,unreward:number,total:number}>, all:number}}
 */
function toMap(entries) {
  var groups = {};
  var all = 0;
  for (var i = 0; i < entries.length; i++) {
    var e = entries[i];
    groups[e.group] = { unread: e.unread, unreward: e.unreward, total: e.total };
    all += e.unread;
  }
  return { groups: groups, all: all };
}

/**
 * 超时归一：非有限/非正数回默认值。
 * @param {number} ms
 * @returns {number}
 */
function normTimeout(ms) {
  var n = Number(ms);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

/**
 * 统一等待器：把「原生回调」与「超时」收敛成一次性 resolve（原生解析失败时回调永不触发）。
 * @param {number} timeoutMs 超时毫秒
 * @param {object} timeoutRes 超时返回的结果对象
 * @param {function(function(*):void):void} start 启动原生调用，入参为完成回调
 * @param {function(*):object} onDone 完成回调载荷 → 结果对象
 * @param {function(*):object} onThrew 同步抛错 → 结果对象（调用方在此记日志）
 * @returns {Promise<object>} 结果对象
 */
function waitNative(timeoutMs, timeoutRes, start, onDone, onThrew) {
  return new Promise(function (resolve) {
    var done = false;
    var timer = null;
    function finish(res) {
      if (done) return;
      done = true;
      if (timer != null) clearTimeout(timer);
      resolve(res);
    }
    timer = setTimeout(function () {
      finish(timeoutRes);
    }, normTimeout(timeoutMs));
    try {
      start(function (v) {
        finish(onDone(v));
      });
    } catch (e) {
      finish(onThrew(e));
    }
  });
}

registerCaps({
  mailAutoRead: function () {
    return !!mailManager();
  },
});

export const mailBridge = {
  /** @returns {boolean} mailManager 是否已就绪（软依赖，晚加载属预期） */
  ready() {
    return !!mailManager();
  },

  /**
   * 当前本地缓存的分组计数（纯读，零发包）。
   * @returns {Array<{group:number, unread:number, unreward:number, total:number}>}
   */
  groups() {
    var mm = mailManager();
    return mm ? readGroups(mm) : [];
  },

  /**
   * 938 权威探测：调原生 loadUnreadMailCountByServer，回调后读已被回写的本地缓存。
   * 永不 reject：manager 缺失 / 超时 / 抛错一律回 {ok:false, reason}（调用方据此降级重试）。
   * @param {number} [timeoutMs] 等待回调的超时（毫秒）
   * @returns {Promise<{ok:boolean, groups:Object, all:number, reason?:string}>}
   */
  unread(timeoutMs) {
    var mm = mailManager();
    if (!mm) return Promise.resolve({ ok: false, groups: {}, all: 0, reason: 'no-manager' });
    return waitNative(
      timeoutMs,
      { ok: false, groups: {}, all: 0, reason: 'timeout' },
      function (done) {
        mm.loadUnreadMailCountByServer(function () {
          done();
        });
      },
      function () {
        var map = toMap(readGroups(mm));
        return { ok: true, groups: map.groups, all: map.all };
      },
      function (e) {
        log.warn('cmd %d unread probe threw: %s', CMD_MAIL_UNREAD_COUNT, e && e.message);
        return { ok: false, groups: {}, all: 0, reason: 'threw' };
      },
    );
  },

  /**
   * 整组已读：调原生 markReadedAllShowType（复刻游戏「全部已读」按钮，含本地回写 + 938 刷新）。
   * 不传 subGroups = 整组（含筛选子组的邮件）；奖励由服务端在 936 应答里一并结算。
   * 永不 reject：manager 缺失 / 超时 / 抛错回 {ok:false, reason}。
   * @param {number} group 展示分组值（1..7）
   * @param {number} [timeoutMs] 等待 936 应答 + 内部 938 刷新的总超时（毫秒）
   * @returns {Promise<{ok:boolean, reward?:object|null, mailIds?:*, reason?:string}>}
   */
  readGroup(group, timeoutMs) {
    var g = toInt(group);
    var mm = mailManager();
    if (!mm || !(g > 0)) return Promise.resolve({ ok: false, reason: 'no-manager' });
    return waitNative(
      timeoutMs,
      { ok: false, reason: 'timeout' },
      function (done) {
        mm.markReadedAllShowType(g, function (r) {
          done(r);
        });
      },
      function (r) {
        return {
          ok: true,
          reward: (r && r.rewardResult) || null,
          mailIds: (r && r.mailIds) || null,
        };
      },
      function (e) {
        log.warn('cmd %d read-all group %d threw: %s', CMD_MAIL_READ_ALL, g, e && e.message);
        return { ok: false, reason: 'threw' };
      },
    );
  },

  /**
   * 当前本地缓存的快照（纯读，零发包）：供冷却判定与面板文本。
   * @returns {{ok:boolean, groups:Object, all:number}} ok=false 表示 manager 尚未就绪（面板显示 —）
   */
  snapshot() {
    var mm = mailManager();
    if (!mm) return { ok: false, groups: {}, all: 0 };
    var map = toMap(readGroups(mm));
    return { ok: true, groups: map.groups, all: map.all };
  },
};
