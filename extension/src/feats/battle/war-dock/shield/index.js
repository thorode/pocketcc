/**
 * 战备坞「护盾」内容：和平护盾道具（910）与秘密武器能量罩（4170 type 3）。
 *
 * 玩家口径（真机核对 2026-12-15）：一个护盾槽只做「状态 + 手动开盾/替换」，不自动续盾。
 * 状态三阶段（玩家视角）：未开盾时看可用次数；开盾后看护盾持续时长倒计时；护盾到点后（秘密武器）看冷却 CD。
 *
 * 道具盾（src='item'）：
 *   - 背包候选 = ITEM 表 type==11（HuDun）；时长 = para2 秒；持有量 = gameData.itemAmount（= 可用次数）。
 *   - 生效态 = UserData.ShieldTime（10172 推送经 UpdateShieldTime 刷新；缺失回落 buffStateEndTime(50001)），
 *     见 gameData.shieldTime()。道具盾与技能盾共用一个城盾时间。
 *   - 来源归属：能量罩生效时会写同一个城盾时间；若城盾结束与该能量罩效果结束（start+60*time）对齐，
 *     视为能量罩提供的护盾——道具槽保持「未开启 ×N」，不按道具时长画环，避免两槽同时显示生效且分母不符。
 *   - 开盾 = PeaceShieldHandler(910) {itemId, amount:1, isPurchase:0}（自动防御真机实证）；
 *     游戏侧允许在生效中替换（CityBuffPanel/NWorldCityPopup 同款确认），故「替换护盾」不额外拦。
 *   - 前置闸 = gameData.canShield()（checkShieldEnable(false)）：false 明确禁（战争狂热/危险区）；
 *     null=符号缺失，不预判、直接发，以 910 拒绝为最终裁决。
 *
 * 能量罩（src='skill'）：
 *   - 配置 = cd_skill 表 type==3；图标 = 'image/SecretWeapon/' + row.icon（SecretWeaponSkillTipsItem 同款）；
 *     效果时长 = time 分钟（SecretWeaponSkillResultPopup 按 time/60 显示“X 小时后消失”；
 *     valid_time 是 type 1 立即训练技能的时长，不能混用）；解锁 = UserData.FunctionOn('secret_weapon_newbie')。
 *   - 次数/冷却 = CD_SKILL_INFO(4169, sendPB {header:{}}) → cdSkillInfo.skills[]={id,start,end,cnt}
 *     （start/end 为 protobuf Long 毫秒）；可用 = 无记录或 end/1000 < ServerTime（PlayerSkillController 同口径）。
 *   - 阶段口径：护盾效果结束 = start+60*time（开盾结果弹窗同源），
 *     PlayerSkillController.getSkillCdTime 用 end 作可再次释放时刻——end 晚于效果结束的部分即护盾冷却 CD。
 *     故生效中环走效果时长倒计时，效果结束后环走「end-效果结束」冷却倒计时。
 *   - 使用 = CD_SKILL_USE(4170, sendPB {header:{},cdSkillUse:{id,param:[]}}) → cdSkillUse.skill。
 *
 * 不自动开盾（用户定稿：只做手动确认）。
 */
import { createLog } from '../../../../core/log.js';
import { bits, gameData, l10n, mecha } from '../../../../core/game-api.js';
import { fmtRemain } from '../dock/format.js';
import { CMD_CD_SKILL_INFO, CMD_CD_SKILL_USE, CMD_OPEN_SHIELD_ITEM } from '../constants.js';

const log = createLog('MECHA_DOCK');

/** @type {number} 4169 拉取最小间隔（毫秒）：冷却逐秒走本地时钟，跨槽共享一次拉取 */
const PULL_TTL_MS = 30000;

/** @type {number} 城盾时间与能量罩效果结束的对齐容差（秒）：服务器把城盾结束设为效果结束时允许的取整误差 */
const SHIELD_SOURCE_TOL_SEC = 5;

/** @type {number} ITEM.type（HuDun 护盾道具） */
const ITEM_TYPE_SHIELD = 11;

/** @type {number} cd_skill.type（能量罩护盾） */
const SKILL_TYPE_SHIELD = 3;

/** @type {string} 秘密武器技能图标前缀（子包内 SpriteFrame 路径） */
const SKILL_ICON_PREFIX = 'image/SecretWeapon/';

/**
 * @param {{refresh:function, toast:function}} options 上层刷新/提示
 */
export function createShield(options) {
  var host = options || {};
  var ctxRef = null;
  /** @type {Object<number, object>|null} ITEM type==11 行缓存（表就绪后一次扫描） */
  var itemDefs = null;
  /** @type {Object<number, {startMs:number, endMs:number, cnt:number}>} 4169 应答（skillId → 冷却/次数） */
  var skills = Object.create(null);
  var pulledAt = 0;
  var pulling = false;

  /** 护盾类型：只有显式 'skill' 才走能量罩，其余一律按道具盾。 */
  function srcOf(slot) {
    return slot && slot.src === 'skill' ? 'skill' : 'item';
  }

  /** ITEM type==11 行（id → row）；表未就绪返回空并下次重试。 */
  function itemDefMap() {
    if (itemDefs) return itemDefs;
    var rows = l10n.tableRows('ITEM');
    var map = Object.create(null);
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r) continue;
      if ((Number(r.type) | 0) !== ITEM_TYPE_SHIELD) continue;
      var id = Number(r.id) | 0;
      if (!(id > 0)) continue;
      if (!(Number(r.para2) > 0)) continue;
      map[id] = r;
    }
    if (rows.length) itemDefs = map;
    return map;
  }

  /** cd_skill type==3 行（数组，按 id 升序） */
  function skillDefs() {
    var rows = l10n.tableRows('cd_skill');
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || (Number(r.type) | 0) !== SKILL_TYPE_SHIELD) continue;
      if (!(Number(r.id) > 0)) continue;
      out.push(r);
    }
    out.sort(function (a, b) {
      return Number(a.id) - Number(b.id);
    });
    return out;
  }

  function textOf(key, fb) {
    if (key) {
      var t = l10n.text(String(key));
      if (t && t !== String(key)) return t;
    }
    return fb;
  }

  function itemName(id, row) {
    return textOf(row && row.name, '和平护盾 ' + id);
  }

  function skillName(row) {
    return textOf(row && row.name, '能量罩 ' + ((row && row.id) || ''));
  }

  function hoursOf(row) {
    var sec = Number(row && row.para2) || 0;
    var h = sec / 3600;
    return h >= 1 ? String(Math.round(h)) + ' 小时' : String(Math.round(sec / 60)) + ' 分钟';
  }

  /** 能量罩解锁：FunctionOn 三态，null（符号缺失）按放行处理，交 4170 裁决。 */
  function skillUnlocked() {
    return gameData.functionOnValue('secret_weapon_newbie') !== false;
  }

  /** 技能当前冷却结束（秒）：无记录=从未用过。 */
  function skillCdEnd(id) {
    var st = skills[id];
    if (!st) return 0;
    return Math.floor((Number(st.endMs) || 0) / 1000);
  }

  /** 能量罩效果时长（秒）：type 3 取 time 分钟；valid_time 仅 type 1 立即训练用，未知时兜底 */
  function skillDurationSec(row) {
    var mins = Math.max(0, Number(row && row.time) || 0);
    if (!(mins > 0)) mins = Math.max(0, Number(row && row.valid_time) || 0);
    return mins * 60;
  }

  /** 当前生效中的能量罩效果结束时刻（秒）：用于把共用的城盾时间归属给能量罩槽。 */
  function activeSkillShieldEnd(now) {
    var ids = Object.keys(skills);
    var best = 0;
    for (var i = 0; i < ids.length; i++) {
      var st = skills[ids[i]];
      if (!st) continue;
      var dur = skillDurationSec(l10n.tableRow('cd_skill', Number(ids[i]) | 0));
      if (!(dur > 0)) continue;
      var end = Math.floor((Number(st.startMs) || 0) / 1000) + dur;
      if (end > now && end > best) best = end;
    }
    return best;
  }

  /**
   * 道具盾投影。
   * @param {object} slot {src:'item', ref:itemId}
   * @returns {object}
   */
  function projectItem(slot) {
    var itemId = Number(slot.ref) | 0;
    var row = itemDefMap()[itemId] || null;
    var now = mecha.serverNow() | 0;
    var stock = gameData.itemAmount(itemId);
    var end = gameData.shieldTime();
    // 城盾由能量罩提供时，道具槽保持「未开启 ×N」，不按道具时长画环
    var skillEnd = activeSkillShieldEnd(now);
    var fromSkill = skillEnd > 0 && Math.abs(end - skillEnd) <= SHIELD_SOURCE_TOL_SEC;
    var active = end > now && !fromSkill;
    var gate = gameData.canShield();
    var blocked = gate === false;
    var note = '';
    if (!(stock > 0)) note = '背包暂无该护盾，活动/商店获得后可在此开启。';
    else if (blocked) note = '当前不可开盾（战争狂热/危险区），结束后再试。';
    return {
      kind: 'shield',
      src: 'item',
      key: 'sh' + itemId,
      ref: itemId,
      name: itemName(itemId, row),
      iconPath: (row && typeof row.icon === 'string' && row.icon) || '',
      stock: stock,
      count: stock, // 未开盾时角标显示可用次数（背包持有量）
      usable: stock > 0 && !blocked,
      locked: false,
      gate: gate,
      active: active,
      activeEnd: active ? end : 0,
      remainSec: active ? end - now : 0,
      durationSec: Math.max(0, Number(row && row.para2) || 0),
      cdEnd: 0,
      cdSec: 0,
      effect: row ? '和平护盾：生效期间免战保护，时长 ' + hoursOf(row) : '和平护盾',
      note: note,
      actionLabel: active ? '替换护盾' : '开启护盾',
    };
  }

  /**
   * 能量罩投影。
   * @param {object} slot {src:'skill', ref:cd_skill id}
   * @returns {object}
   */
  function projectSkill(slot) {
    var id = Number(slot.ref) | 0;
    var row = l10n.tableRow('cd_skill', id);
    var now = mecha.serverNow() | 0;
    var unlocked = skillUnlocked();
    var cdEnd = skillCdEnd(id);
    var validSec = skillDurationSec(row);
    var mins = validSec > 0 ? Math.round(validSec / 60) : 0;
    // 效果结束 = start+60*time；end（4169）是冷却结束。
    var st = skills[id];
    var startSec = st ? Math.floor((Number(st.startMs) || 0) / 1000) : 0;
    var effectEnd = 0;
    if (st) {
      effectEnd = validSec > 0 ? startSec + validSec : 0;
      if (!(effectEnd > 0)) effectEnd = Math.max(startSec, cdEnd);
    }
    var active = effectEnd > now;
    var usable = unlocked && !active && cdEnd <= now;
    var cdRemain = Math.max(0, cdEnd - now);
    var cdSec = Math.max(0, cdEnd - effectEnd);
    var durationSec = effectEnd > startSec ? effectEnd - startSec : validSec;
    var note = '';
    if (!unlocked) note = '秘密武器未解锁（需建成秘密武器楼）。';
    else if (!active && !usable) note = '护盾结束后进入冷却，冷却到点可再次释放。';
    return {
      kind: 'shield',
      src: 'skill',
      key: 'sk' + id,
      ref: id,
      name: skillName(row),
      iconPath: row && row.icon ? SKILL_ICON_PREFIX + row.icon : '',
      stock: 0,
      count: usable ? 1 : 0, // 未开盾时角标显示可用次数（PlayerSkillController.getSkillUseEnableNum 同口径：0/1）
      usable: usable,
      locked: !unlocked,
      gate: null,
      active: active,
      activeEnd: active ? effectEnd : 0,
      remainSec: active ? effectEnd - now : cdRemain,
      durationSec: durationSec,
      cdEnd: cdEnd, // 冷却结束绝对时刻（生效期由视图按 activeEnd 分阶段，冷却到点可逐秒点亮）
      cdSec: cdSec,
      effect:
        mins > 0
          ? '能量罩：为城市开启护盾保护，持续 ' + mins + ' 分钟'
          : '能量罩：为城市开启护盾保护',
      note: note,
      actionLabel: active ? '替换护盾' : '开启护盾',
    };
  }

  /**
   * 单槽投影。
   * @param {object} slot 槽位（src='item'|'skill'）
   * @returns {object}
   */
  function projectSlot(slot) {
    return srcOf(slot) === 'skill' ? projectSkill(slot) : projectItem(slot);
  }

  /** 配置页候选（道具盾全档 + 能量罩；未持有/未解锁照列，便于先摆槽）。 */
  function candidates() {
    var out = [];
    var map = itemDefMap();
    var ids = Object.keys(map).map(Number);
    ids.sort(function (a, b) {
      return (Number(map[a].para2) || 0) - (Number(map[b].para2) || 0);
    });
    for (var i = 0; i < ids.length; i++) {
      var row = map[ids[i]];
      var stock = gameData.itemAmount(ids[i]);
      out.push({
        kind: 'shield',
        src: 'item',
        ref: ids[i],
        name: itemName(ids[i], row),
        iconPath: (row && typeof row.icon === 'string' && row.icon) || '',
        level: 0,
        meta: stock > 0 ? hoursOf(row) + ' · 持有 ×' + stock : hoursOf(row) + ' · 未持有',
      });
    }
    var defs = skillDefs();
    for (var j = 0; j < defs.length; j++) {
      var d = defs[j];
      var m = projectSkill({ ref: Number(d.id) });
      var meta = m.locked
        ? '未解锁'
        : m.active
          ? '护盾生效 · 剩余 ' + fmtRemain(m.remainSec)
          : m.usable
            ? '可释放'
            : '冷却中 · ' + fmtRemain(m.remainSec);
      out.push({
        kind: 'shield',
        src: 'skill',
        ref: Number(d.id),
        name: skillName(d),
        iconPath: d.icon ? SKILL_ICON_PREFIX + d.icon : '',
        level: 0,
        meta: meta,
      });
    }
    return out;
  }

  function metaOf(slot) {
    var m = projectSlot(slot);
    if (m.locked) return '未解锁';
    if (m.active) return '护盾生效 · 剩余 ' + fmtRemain(m.remainSec);
    if (m.usable) return m.src === 'item' ? '可开启 · 持有 ×' + m.count : '可释放';
    if (m.remainSec > 0) return '冷却中 · ' + fmtRemain(m.remainSec);
    return m.src === 'item' ? '未持有' : '不可用';
  }

  function ringOf(slot) {
    var m = projectSlot(slot);
    if (m.locked) return { cur: 0, goal: 1, tone: 'off' };
    if (m.active) return { cur: 1, goal: 1, tone: 'ok' };
    if (m.usable) return { cur: 1, goal: 1, tone: 'ok' };
    if (m.remainSec > 0) return { cur: 1, goal: 2, tone: 'warn' };
    return { cur: 0, goal: 1, tone: 'off' };
  }

  /**
   * 4169 拉取（TTL 30s；active=false 时不发）。
   * @param {boolean} active 当前是否有启用中的能量罩槽
   */
  function pullIfDue(active) {
    if (!active || !ctxRef || !ctxRef.alive()) return;
    if (pulling || Date.now() - pulledAt < PULL_TTL_MS) return;
    pull();
  }

  function pull() {
    var ctx = ctxRef;
    var net = ctx && ctx.net;
    if (!net || !net.sendGuarded) return;
    pulling = true;
    pulledAt = Date.now();
    net
      .sendGuarded(
        CMD_CD_SKILL_INFO,
        { header: {} },
        {
          protocol: 'sendPB',
          gate: false,
          onError: function (err) {
            pulling = false;
            log.warn('shield skill pull failed. err=%s', err && err.message);
          },
        },
      )
      .then(function (ret) {
        pulling = false;
        if (!ret || !ret.ok) return;
        // PB V1 业务数据在 pbAck.cdSkillInfo（sendPB 整体回 pbAck，无 .data 包装）
        var info = ret.data && ret.data.cdSkillInfo;
        var list = info && info.skills;
        if (!Array.isArray(list)) return;
        var next = Object.create(null);
        for (var i = 0; i < list.length; i++) {
          var it = list[i];
          if (it && it.id != null) next[it.id] = skillStateOf(it);
        }
        skills = next;
        if (host.refresh) host.refresh();
      });
  }

  function skillStateOf(it) {
    return {
      startMs: bits.int64ToNum(it.start),
      endMs: bits.int64ToNum(it.end),
      cnt: Number(it.cnt) || 0,
    };
  }

  /**
   * 手动开盾/释放（发前按当前状态复核，不发明知会被拒的包）。
   * @param {object} m 投影
   * @returns {Promise<{ok:boolean, msg?:string}>}
   */
  function use(m) {
    var ctx = ctxRef;
    var net = ctx && ctx.net;
    if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, msg: '网络未就绪' });
    var cur = projectSlot({ src: m.src, ref: m.ref });
    if (cur.locked) return Promise.resolve({ ok: false, msg: '秘密武器未解锁' });
    if (cur.src === 'item' && !(cur.stock > 0))
      return Promise.resolve({ ok: false, msg: '背包暂无该护盾' });
    if (cur.gate === false)
      return Promise.resolve({ ok: false, msg: '当前不可开盾（战争狂热/危险区）' });
    if (!cur.usable) {
      if (cur.active)
        return Promise.resolve({ ok: false, msg: '护盾生效中，剩余 ' + fmtRemain(cur.remainSec) });
      return Promise.resolve({
        ok: false,
        msg: cur.remainSec > 0 ? '冷却中，剩余 ' + fmtRemain(cur.remainSec) : '当前不可用',
      });
    }
    if (cur.src === 'item') return useItem(net, cur);
    return useSkill(net, cur);
  }

  function useItem(net, cur) {
    var itemId = cur.ref | 0;
    return net
      .sendGuarded(
        CMD_OPEN_SHIELD_ITEM,
        { itemId: itemId, amount: 1, isPurchase: 0 },
        {
          onError: function (err) {
            log.warn('shield item use failed. item=%s;err=%s', itemId, err && err.message);
          },
        },
      )
      .then(function (ret) {
        if (ret && ret.ok) log.info('shield item used. item=%s', itemId);
        else log.info('shield item rejected. item=%s;code=%s', itemId, ret && ret.code);
        if (host.refresh) host.refresh();
        return {
          ok: !!(ret && ret.ok),
          msg: ret && ret.ok ? '' : '开盾被拒（' + ((ret && ret.code) || '-') + '）',
        };
      });
  }

  function useSkill(net, cur) {
    var id = cur.ref | 0;
    return net
      .sendGuarded(
        CMD_CD_SKILL_USE,
        { header: {}, cdSkillUse: { id: id, param: [] } },
        {
          protocol: 'sendPB',
          onError: function (err) {
            log.warn('shield skill use failed. id=%s;err=%s', id, err && err.message);
          },
        },
      )
      .then(function (ret) {
        if (ret && ret.ok) {
          var sk = ret.data && ret.data.cdSkillUse && ret.data.cdSkillUse.skill;
          if (sk && sk.id != null) skills[sk.id] = skillStateOf(sk);
          log.info('shield skill used. id=%s', id);
        } else {
          log.info('shield skill rejected. id=%s;code=%s', id, ret && ret.code);
        }
        if (host.refresh) host.refresh();
        return {
          ok: !!(ret && ret.ok),
          msg: ret && ret.ok ? '' : '释放被拒（' + ((ret && ret.code) || '-') + '）',
        };
      });
  }

  function reset() {
    ctxRef = null;
    skills = Object.create(null);
    pulledAt = 0;
    pulling = false;
  }

  return {
    setCtx: function (ctx) {
      ctxRef = ctx || null;
    },
    reset: reset,
    projectSlot: projectSlot,
    candidates: candidates,
    metaOf: metaOf,
    ringOf: ringOf,
    pullIfDue: pullIfDue,
    pullNow: pull,
    use: use,
  };
}
