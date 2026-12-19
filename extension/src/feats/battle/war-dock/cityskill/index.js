/**
 * 战备坞「城皮技能」内容：技能清单投影、1752 冷却缓存与自身释放（1753 {skinId}）。
 *
 * 口径全部对齐游戏（PlayerSkillPanel / PlayerSkillCastleItem / CommonTools.checkCitySkillCdAndTimesEnable）：
 *   - 技能清单 = skill_table 行 type==1；SKIN 行经 city_skill_id 指向 City_Skill（name/skill_type/times_perday/object_type）。
 *   - 候选选行：只收已拥有皮（冷却不参与过滤）；互斥组 SKIN.city_skill_exclude 按游戏 PlayerSkillPanel.addSkillData
 *     选行（已拥有优先，其次 skill_table_group_rank 更小）；多皮按 PlayerSkillCastleItem 取 function_id_list
 *     最后一个已拥有别名皮，并用该皮 city_skill_id 解析 City_Skill。
 *   - 拥有 = UserData.MyCastleFace[skinId]（endTime===-1 或 >ServerTime）。
 *   - 可用 = 已拥有 && CDTime<=ServerTime && !(times_perday>0 && Count>=times_perday)。
 *   - 状态呈现三阶段（玩家视角）：效果生效中（BuffPool 城皮状态未到期）→ 效果持续倒计时；
 *     冷却中 → 冷却倒计时，每日次数用尽时游戏把冷却抬到次日 0 点（SystemZeroTime+86400）→ 倒计时到 0 点；否则可释放。
 *   - 自身释放 = 游戏默认分支 USE_CITY_SKILL(1753) 只发 {skinId}；skill_type 7 送礼、9 兑换有独立分支，
 *     6 无城按钮，object_type 2/3 是交互他人城市——都排除在本坞之外（只收自身主动技能）。
 *     skill_type 8（星环力场等）走默认 1753 分支，仅客户端额外发联盟聊天链接；本坞保留释放但不发聊天链接。
 *   - 冷却/次数优先 1752 拉取（TTL 30s），缺失回落内存 UserData.getCitySkillDataById（游戏同款语义：无记录=从未用过）。
 *
 * 不自动释放（用户定稿：只做手动确认）。
 */
import { createLog } from '../../../../core/log.js';
import { gameData, l10n, mecha } from '../../../../core/game-api.js';
import { fmtRemain } from '../dock/format.js';
import { CMD_GET_CITY_SKILL_DATA, CMD_USE_CITY_SKILL_SELF } from '../constants.js';

const log = createLog('MECHA_DOCK');

/** @type {number} 1752 拉取最小间隔（毫秒）：冷却逐秒走本地时钟，跨槽共享一次拉取 */
const PULL_TTL_MS = 30000;

/** @type {Object<number, boolean>} 不走默认 1753 自身释放分支的 skill_type（6 无城按钮 / 7 送礼 / 9 兑换） */
const EXCLUDED_SKILL_TYPES = { 6: 1, 7: 1, 9: 1 };

/**
 * @param {{refresh:function, toast:function}} options 上层刷新/提示
 */
export function createCitySkill(options) {
  var host = options || {};
  var ctxRef = null;
  /** @type {Object<number, {endTime:number, dailyCnt:number}>} 1752 应答（skinId → 冷却/当日已用） */
  var map = Object.create(null);
  /** @type {Object<number, number>} 本端施放时刻（skinId → 服务器秒）：仅用于每日次数型冷却环的起点，重载后缺失回落满圈 */
  var castAt = Object.create(null);
  var pulledAt = 0;
  var pulling = false;

  /** 当前有效城外观集合（skinId → true）。 */
  function ownedSet() {
    var out = Object.create(null);
    var faces = gameData.castleFaces() || [];
    for (var i = 0; i < faces.length; i++) {
      if (faces[i] && faces[i].skinId > 0) out[faces[i].skinId] = true;
    }
    return out;
  }

  /**
   * 同技能多皮：对齐游戏 PlayerSkillCastleItem.refreshItem——遍历 function_id_list，取最后一个已拥有别名皮
   * （别名即基础皮时保持基础皮）。
   * @returns {number}
   */
  function pickOwnedSkin(row, baseSkinId, owned) {
    var list = row.function_id_list ? String(row.function_id_list).split(',') : [];
    var picked = 0;
    for (var i = 0; i < list.length; i++) {
      var id = Number(list[i]) || 0;
      if (id > 0 && owned[id]) picked = id;
    }
    return picked > 0 && picked !== baseSkinId ? picked : baseSkinId;
  }

  /**
   * 技能定义（type==1；只收已拥有皮对应的技能，冷却中仍保留）。
   *
   * 同互斥组（SKIN.city_skill_exclude）按游戏 PlayerSkillPanel.addSkillData 选行：已拥有优先，
   * 其次 skill_table_group_rank 更小者替换；展示/使用皮按 PlayerSkillCastleItem 取最后一个已拥有别名皮，
   * 并用该皮 city_skill_id 解析 City_Skill（名称/图标/类型过滤/冷却都跟最终皮走）。
   * @returns {Array<{baseSkinId:number, skinId:number, skin:object, cfg:object}>}
   */
  function skillDefs() {
    var rows = l10n.tableRows('skill_table');
    var owned = ownedSet();
    var groups = Object.create(null);
    var keys = [];
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      if (!row) continue;
      if (Number(row.type) !== 1) continue;
      var baseSkinId = Number(row.function_id) || 0;
      if (!(baseSkinId > 0)) continue;
      var baseSkin = l10n.tableRow('SKIN', baseSkinId);
      if (!baseSkin) continue;
      var skinId = pickOwnedSkin(row, baseSkinId, owned);
      if (!owned[skinId]) continue; // 只收已拥有皮；冷却仅影响 meta，不参与过滤
      var skin = l10n.tableRow('SKIN', skinId) || baseSkin;
      var cfg =
        l10n.tableRow('City_Skill', Number(skin.city_skill_id) || 0) ||
        l10n.tableRow('City_Skill', Number(baseSkin.city_skill_id) || 0);
      if (!cfg) continue;
      if (EXCLUDED_SKILL_TYPES[Number(cfg.skill_type) | 0]) continue;
      var ot = Number(cfg.object_type) | 0;
      if (ot === 2 || ot === 3) continue; // 交互他人城市：本坞只收自身技能
      var key = String(baseSkin.city_skill_exclude || baseSkinId);
      var baseOwned = !!owned[baseSkinId];
      var rank = Number(row.skill_table_group_rank) || 0;
      var cur = groups[key];
      if (!cur) {
        keys.push(key);
        groups[key] = {
          baseSkinId: baseSkinId,
          skinId: skinId,
          skin: skin,
          cfg: cfg,
          ownedBase: baseOwned,
          rank: rank,
        };
        continue;
      }
      var wins = cur.ownedBase ? baseOwned && rank < cur.rank : baseOwned || rank < cur.rank;
      if (wins) {
        groups[key] = {
          baseSkinId: baseSkinId,
          skinId: skinId,
          skin: skin,
          cfg: cfg,
          ownedBase: baseOwned,
          rank: rank,
        };
      }
    }
    var out = [];
    for (var k = 0; k < keys.length; k++) {
      var d = groups[keys[k]];
      out.push({ baseSkinId: d.baseSkinId, skinId: d.skinId, skin: d.skin, cfg: d.cfg });
    }
    return out;
  }

  /** 城皮技能显示名（City_Skill.name 译文优先，回落城皮名）。 */
  function skillName(skinId, cfg) {
    var key = cfg && cfg.name;
    if (key) {
      var t = l10n.text(String(key));
      if (t && t !== String(key)) return t;
    }
    var skin = l10n.tableRow('SKIN', skinId);
    var nk = skin && skin.name;
    if (nk) {
      var n = l10n.text(String(nk));
      if (n && n !== String(nk)) return n;
    }
    return '城皮技能 ' + skinId;
  }

  /**
   * 技能图标：游戏 TimeLimitBuffNode.getCitySkillIcon 同口径——changePic(SKIN) 里 pic_new 优先、pic 兜底。
   * 新版本城皮只填 pic_new，只读 pic 会让整组图标回落到首字占位。
   * @param {object|null} skin SKIN 行
   * @returns {string}
   */
  function skinIconPath(skin) {
    if (!skin) return '';
    if (typeof skin.pic_new === 'string' && skin.pic_new) return skin.pic_new;
    return typeof skin.pic === 'string' ? skin.pic : '';
  }

  /** 技能效果短句（游戏 SkinSkillDetailNode 同源：city_skill_desc + skill_desc_para 模板参数）。 */
  function skillEffect(cfg) {
    var parts = skillEffectParts(cfg);
    if (!parts) return '城市主动技能';
    return parts.text || parts.name + (parts.value ? ' ' + parts.value : '');
  }

  /**
   * 效果分解（SkinSkillDetailNode.initNode 同款回落链）：
   *   ① city_skill_desc 存在 → 模板文案；② 否则 status_id>0（或 city_skill_sub_id）→
   *   STATUS.row.buffid → EFFECTBUFF.string 增益名 + GameTools.getBuffValueShow(buff_param, value_type) 数值；
   *   ③ 再回落 desc 文案。数值与名称分开返回供卡片加粗增益名。
   * @param {object|null} cfg City_Skill 行
   * @returns {{text?:string,name?:string,value?:string}|null}
   */
  function skillEffectParts(cfg) {
    if (!cfg) return null;
    var key = cfg.city_skill_desc;
    if (key) {
      var paras = cfg.skill_desc_para ? String(cfg.skill_desc_para).split('|') : [];
      var t = l10n.text.apply(l10n, [String(key)].concat(paras));
      if (t && t !== String(key)) return { text: t };
    }
    if (Number(cfg.status_id) > 0 || Number(cfg.city_skill_sub_id) > 0) {
      var st = l10n.tableRow('STATUS', Number(cfg.status_id) || 0);
      var buff = st ? l10n.tableRow('EFFECTBUFF', Number(st.buffid) || 0) : null;
      if (buff) {
        var name = l10n.text(String(buff.string || ''));
        if (name && name !== String(buff.string)) {
          return { name: name, value: buffValueShow(cfg.buff_param, buff.value_type) };
        }
      }
    }
    key = cfg.desc;
    if (key) {
      var fb = l10n.text(String(key));
      if (fb && fb !== String(key)) return { text: fb };
    }
    return null;
  }

  /** 数值展示（GameTools.getBuffValueShow 同口径）：value_type 10000 视为万分比，否则按绝对值。 */
  function buffValueShow(param, valueType) {
    var v = Number(param) || 0;
    var sign = v < 0 ? '-' : '';
    if (v < 0) v = -v;
    if (Number(valueType) === 10000) {
      if (!(v > 0)) return '0%';
      return sign + (v / 100).toFixed(1) + '%';
    }
    return sign + String(Math.floor(v));
  }

  /**
   * 某皮肤技能当前冷却/次数：1752 表优先，缺失回落内存（无记录=从未用过，与游戏一致）。
   * @returns {{endTime:number, dailyCnt:number}}
   */
  function stateOf(skinId) {
    var hit = map[skinId];
    if (hit) return hit;
    var mem = gameData.citySkillState(skinId);
    if (mem) return { endTime: mem.cdTime, dailyCnt: mem.count };
    return { endTime: 0, dailyCnt: 0 };
  }

  /**
   * 单槽投影（数据不足也返回对象：坞里灰环 + 「未拥有/冷却」提示，买了皮/冷却到点后自动点亮）。
   *
   * 阶段口径对齐游戏（PlayerSkillCastleItem / TimeLimitBuffNode）：
   *   - 效果生效中：BuffPool 里 SourceType=CitySkill、SourceId=skinId 的状态未到期 → 环走「效果持续」倒计时；
   *   - 冷却中：CDTime>now → 环走「冷却」倒计时；每日次数用尽时游戏把冷却目标改到次日 0 点
   *     （SystemZeroTime+86400），这里用 nextDailyResetTs 同口径；
   *   - 可释放：已拥有且 CD 到期、当日次数未用尽（生效中若 CD/次数仍允许，游戏也允许再次施放刷新/叠加）。
   * @param {object} slot 槽位（ref=skinId）
   * @returns {object}
   */
  function projectSlot(slot) {
    var skinId = Number(slot.ref) | 0;
    var now = mecha.serverNow() | 0;
    var skin = l10n.tableRow('SKIN', skinId);
    var cfg = skin ? l10n.tableRow('City_Skill', Number(skin.city_skill_id) || 0) : null;
    var owned = !!ownedSet()[skinId];
    var st = stateOf(skinId);
    var per = cfg ? Number(cfg.times_perday) || 0 : 0;
    var usable = owned && st.endTime <= now && !(per > 0 && st.dailyCnt >= per);
    var dailyLock = per > 0 && st.dailyCnt >= per;
    var nextZero = dailyLock ? gameData.nextDailyResetTs(now) : 0;
    var cdEnd = dailyLock ? Math.max(st.endTime, nextZero) : st.endTime;
    // 每日锁的恢复点是次日 0 点：环总长按「今日 0 点 → 恢复点」整段算——刷新后施放时刻丢失时，
    // 仍能表达当天剩余时长（否则总长为 0，环永远满格、看不出 CD 流逝）。
    // 恢复点被自身 CD 顶到 0 点之后时按同一锚点顺延；仅时钟缺失（nextZero=0）才退回施放时刻，都取不到留 0（满圈 + 副标题倒计时）。
    var cdSec = Math.max(0, Number(cfg && cfg.cd_time) || 0);
    var cdStart = castAt[skinId] > 0 ? castAt[skinId] : 0;
    if (!cdStart && cdSec > 0 && st.endTime > now) {
      var guess = st.endTime - cdSec;
      if (guess <= now) cdStart = guess;
    }
    var total = cdSec;
    if (dailyLock) {
      total =
        nextZero > 0
          ? cdEnd - (nextZero - 86400)
          : cdStart > 0 && cdStart < cdEnd
            ? cdEnd - cdStart
            : 0;
    } else if (!(total > 0) && cdStart > 0 && cdStart < cdEnd) total = cdEnd - cdStart;

    var buff = owned ? gameData.citySkillBuff(skinId) : null;
    var effectEnd = buff ? Number(buff.endTime) || 0 : 0;
    var effectActive = !!buff && (effectEnd === -1 || effectEnd > now);
    var effectSec = 0;
    if (effectActive) {
      var effectStart = Number(buff.startTime) || 0;
      effectSec =
        effectEnd > effectStart && effectStart > 0
          ? effectEnd - effectStart
          : Math.max(0, Number(cfg && cfg.buff_time) || 0);
    }

    var parts = cfg ? skillEffectParts(cfg) : null;
    var m = {
      kind: 'citySkill',
      key: 'c' + skinId,
      skinId: skinId,
      name: skillName(skinId, cfg),
      iconPath: skinIconPath(skin),
      artPath: skinIconPath(skin),
      owned: owned,
      usable: usable,
      remainSec: usable ? 0 : Math.max(0, cdEnd - now),
      cdEnd: cdEnd,
      durationSec: total,
      buffSec: Math.max(0, Number(cfg && cfg.buff_time) || 0),
      cdTimeSec: Math.max(0, Number(cfg && cfg.cd_time) || 0),
      dailyLock: dailyLock,
      effectActive: effectActive,
      effectEnd: effectEnd,
      effectRemainSec: effectActive && effectEnd !== -1 ? Math.max(0, effectEnd - now) : 0,
      effectSec: effectSec,
      count: st.dailyCnt,
      timesPerDay: per,
      effect: cfg ? skillEffect(cfg) : '城皮技能',
      effectName: parts && parts.name ? parts.name : '',
      effectValue: parts && parts.value ? parts.value : '',
      actionLabel: '释放',
    };
    m.note = skillNote(m);
    return m;
  }

  function skillNote(m) {
    if (!m.owned) return '尚未拥有对应城皮外观；获得后此槽自动点亮。';
    var left = m.timesPerDay > 0 ? Math.max(0, m.timesPerDay - m.count) : -1;
    if (m.effectActive) {
      return left > 0
        ? '效果生效中，今日还可释放 ' + left + ' 次。'
        : '效果生效中，结束后进入冷却。';
    }
    if (m.usable)
      return m.timesPerDay > 0 ? '每日 ' + m.timesPerDay + ' 次，今日剩余 ' + left + ' 次。' : '';
    if (m.dailyLock) return '今日次数已用完，次日 0 点恢复。';
    return '冷却结束后可再次释放。';
  }

  /**
   * 配置页候选：只收已拥有城皮对应的技能，未拥有不进入选择器。
   * @returns {object[]}
   */
  function candidates() {
    var now = mecha.serverNow() | 0;
    var owned = ownedSet();
    var defs = skillDefs();
    var out = [];
    for (var i = 0; i < defs.length; i++) {
      var d = defs[i];
      if (!owned[d.skinId]) continue;
      var st = stateOf(d.skinId);
      var per = Number(d.cfg.times_perday) || 0;
      var usable = st.endTime <= now && !(per > 0 && st.dailyCnt >= per);
      var meta = usable
        ? '可释放' + (per > 0 ? ' · 今日剩余 ' + Math.max(0, per - st.dailyCnt) : '')
        : per > 0 && st.dailyCnt >= per
          ? '今日已用完'
          : '冷却中';
      out.push({
        kind: 'citySkill',
        ref: d.skinId,
        name: skillName(d.skinId, d.cfg),
        iconPath: skinIconPath(d.skin),
        level: 0,
        meta: meta,
      });
    }
    return out;
  }

  /** 配置页详情状态摘要 */
  function metaOf(slot) {
    var m = projectSlot(slot);
    if (!m.owned) return '未拥有';
    if (m.effectActive) return '生效中';
    if (m.usable) return '可释放';
    return m.dailyLock ? '今日已用完' : '冷却中';
  }

  /** 配置页进度环（就绪/生效=满绿；冷却=橙；未拥有=灰） */
  function ringOf(slot) {
    var m = projectSlot(slot);
    if (!m.owned) return { cur: 0, goal: 1, tone: 'off' };
    return {
      cur: m.usable || m.effectActive ? 1 : 0,
      goal: 1,
      tone: m.usable || m.effectActive ? 'ok' : 'warn',
    };
  }

  /**
   * 1752 拉取（TTL 30s；active=false 时不发）。
   * @param {boolean} active 当前是否有启用中的城皮技能槽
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
        CMD_GET_CITY_SKILL_DATA,
        {},
        {
          gate: false,
          onError: function (err) {
            pulling = false;
            log.warn('city skill pull failed. err=%s', err && err.message);
          },
        },
      )
      .then(function (ret) {
        pulling = false;
        if (!ret || !ret.ok) return;
        try {
          var d = typeof ret.data === 'string' ? JSON.parse(ret.data) : ret.data;
          if (d && Array.isArray(d.skinSkills)) {
            var next = Object.create(null);
            for (var i = 0; i < d.skinSkills.length; i++) {
              var it = d.skinSkills[i];
              if (it && it.skinId != null) {
                next[it.skinId] = {
                  endTime: Number(it.endTime) || 0,
                  dailyCnt: Number(it.dailyCnt) || 0,
                };
              }
            }
            map = next;
            if (host.refresh) host.refresh();
          }
        } catch (e) {
          log.warn('city skill pull parse failed. err=%s', e && e.message);
        }
      });
  }

  /**
   * 手动释放（1753 只发 {skinId}）。发包前按当前冷却/拥有态复核，不发明知会被拒的包。
   * @param {object} m 投影
   * @returns {Promise<{ok:boolean, msg?:string}>}
   */
  function use(m) {
    var ctx = ctxRef;
    var net = ctx && ctx.net;
    if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, msg: '网络未就绪' });
    var cur = projectSlot({ ref: m.skinId });
    if (!cur.owned) return Promise.resolve({ ok: false, msg: '尚未拥有该城皮外观' });
    if (!cur.usable) {
      if (cur.dailyLock)
        return Promise.resolve({ ok: false, msg: '今日次数已用完，次日 0 点恢复' });
      return Promise.resolve({
        ok: false,
        msg: cur.remainSec > 0 ? '技能冷却中，剩余 ' + fmtRemain(cur.remainSec) : '当前不可释放',
      });
    }
    return net
      .sendGuarded(
        CMD_USE_CITY_SKILL_SELF,
        { skinId: cur.skinId },
        {
          onError: function (err) {
            log.warn('city skill use failed. skin=%s;err=%s', cur.skinId, err && err.message);
          },
        },
      )
      .then(function (ret) {
        if (ret && ret.ok) {
          castAt[cur.skinId] = mecha.serverNow() | 0;
          try {
            var d = typeof ret.data === 'string' ? JSON.parse(ret.data) : ret.data;
            if (d && d.skinId != null) {
              map[d.skinId] = {
                endTime: Number(d.endTime) || 0,
                dailyCnt: Number(d.dailyCnt) || 0,
              };
            }
          } catch (e) {}
          log.info('city skill used. skin=%s', cur.skinId);
        } else {
          log.info('city skill rejected. skin=%s;code=%s', cur.skinId, ret && ret.code);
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
    map = Object.create(null);
    castAt = Object.create(null);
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
