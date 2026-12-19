/**
 * 战备坞「阿米的药剂」内容：涂纹三件套（固定三瓶，功能各异）。
 *
 * 玩家口径（真机核对 2026-12-15）：阿米的药剂 = 涂纹三件套，30 分钟时长，效果同名声望属性：
 *   狂热涂纹 5101101 全军攻击 +20% / 自然涂纹 5101102 陆军生命 +20% / 坚韧涂纹 5101103 受到伤害 -10%。
 * 生效态走 BuffPool（buffStateEndTime，stateId 70040/70041/70042；990117/990118/990121 是 effectId，
 * 不能作为 stateId 查询——报文实证 dashcam 20261217 10460：{itemId:5101101,effectId:990117,stateId:70040}）；
 * 时长可续（再次使用叠加时长，
 * 属性不叠加——由游戏侧裁决，本坞只负责「持有量 + 生效到点 + 手动使用」）。
 * 使用 = ITEM_USE(815) {itemid, amount:1}（ItemUtils.useItem 同款裸物品体）。
 *
 * 不自动使用（用户定稿：只做手动确认）。
 */
import { createLog } from '../../../../core/log.js';
import { gameData, l10n, mecha } from '../../../../core/game-api.js';
import { fmtRemain } from '../dock/format.js';
import { CMD_ITEM_USE } from '../constants.js';

const log = createLog('MECHA_DOCK');

/** @type {number} 涂纹时长（秒）：用户真机口径 30 分钟；环比例的分母 */
const POTION_DURATION_SEC = 1800;

/** 固定三件套（顺序即配置页顺序） */
const POTIONS = [
  { itemId: 5101101, label: '狂热涂纹', effect: '全军攻击 +20%，持续 30 分钟', stateIds: [70040] },
  { itemId: 5101102, label: '自然涂纹', effect: '陆军生命 +20%，持续 30 分钟', stateIds: [70041] },
  { itemId: 5101103, label: '坚韧涂纹', effect: '受到伤害 -10%，持续 30 分钟', stateIds: [70042] },
];

/**
 * @param {{refresh:function, toast:function}} options 上层刷新/提示
 */
export function createPotion(options) {
  var host = options || {};
  var ctxRef = null;

  function defOf(itemId) {
    for (var i = 0; i < POTIONS.length; i++) {
      if (POTIONS[i].itemId === itemId) return POTIONS[i];
    }
    return null;
  }

  function rowOf(itemId) {
    return l10n.tableRow('ITEM', itemId);
  }

  function nameOf(itemId, def) {
    var row = rowOf(itemId);
    var key = row && row.name;
    if (key) {
      var t = l10n.text(String(key));
      if (t && t !== String(key)) return t;
    }
    return def ? def.label : '道具 ' + itemId;
  }

  /** 生效结束时刻（多 state 取最大；读不到回 0）。 */
  function activeEndOf(def) {
    if (!def) return 0;
    var end = 0;
    for (var i = 0; i < def.stateIds.length; i++) {
      end = Math.max(end, gameData.buffStateEndTime(def.stateIds[i]));
    }
    return end;
  }

  /**
   * 单槽投影。
   * @param {object} slot 槽位（ref=itemId）
   * @returns {object}
   */
  function projectSlot(slot) {
    var itemId = Number(slot.ref) | 0;
    var def = defOf(itemId);
    var now = mecha.serverNow() | 0;
    var stock = gameData.itemAmount(itemId);
    var activeEnd = activeEndOf(def);
    var active = activeEnd > now;
    var row = rowOf(itemId);
    return {
      kind: 'potion',
      key: 'p' + itemId,
      itemId: itemId,
      name: nameOf(itemId, def),
      iconPath: (row && typeof row.icon === 'string' && row.icon) || '',
      stock: stock,
      usable: stock > 0,
      active: active,
      activeEnd: active ? activeEnd : 0,
      remainSec: active ? activeEnd - now : 0,
      durationSec: POTION_DURATION_SEC,
      effect: def ? def.effect : '消耗品',
      note: stock > 0 ? '' : '背包暂无该药剂，生产/活动获得后可在此使用。',
      actionLabel: active ? '续时' : '使用',
    };
  }

  /** 配置页候选（三件套固定；持有量/生效态作 meta）。 */
  function candidates() {
    var now = mecha.serverNow() | 0;
    var out = [];
    for (var i = 0; i < POTIONS.length; i++) {
      var def = POTIONS[i];
      var row = rowOf(def.itemId);
      var stock = gameData.itemAmount(def.itemId);
      var activeEnd = activeEndOf(def);
      var meta = '持有 ×' + stock;
      if (activeEnd > now) meta += ' · 生效 ' + fmtRemain(activeEnd - now);
      out.push({
        kind: 'potion',
        ref: def.itemId,
        name: nameOf(def.itemId, def),
        iconPath: (row && typeof row.icon === 'string' && row.icon) || '',
        level: 0,
        meta: meta,
      });
    }
    return out;
  }

  function metaOf(slot) {
    var m = projectSlot(slot);
    return m.active ? '生效中 · 剩余 ' + fmtRemain(m.remainSec) : '持有 ×' + m.stock;
  }

  function ringOf(slot) {
    var m = projectSlot(slot);
    if (m.active) return { cur: m.remainSec, goal: Math.max(1, m.durationSec), tone: 'ok' };
    return m.usable ? { cur: 1, goal: 1, tone: 'ok' } : { cur: 0, goal: 1, tone: 'off' };
  }

  /**
   * 手动使用（815 {itemid, amount:1}）。裸物品体与游戏 ItemUtils.useItem 一致。
   * @param {object} m 投影
   * @returns {Promise<{ok:boolean, msg?:string}>}
   */
  function use(m) {
    var ctx = ctxRef;
    var net = ctx && ctx.net;
    if (!net || !net.sendGuarded) return Promise.resolve({ ok: false, msg: '网络未就绪' });
    var itemId = Number(m.itemId) | 0;
    if (!(gameData.itemAmount(itemId) > 0)) {
      return Promise.resolve({ ok: false, msg: '背包暂无该药剂' });
    }
    return net
      .sendGuarded(
        CMD_ITEM_USE,
        { itemid: itemId, amount: 1 },
        {
          onError: function (err) {
            log.warn('potion use failed. item=%s;err=%s', itemId, err && err.message);
          },
        },
      )
      .then(function (ret) {
        if (ret && ret.ok) log.info('potion used. item=%s', itemId);
        else log.info('potion rejected. item=%s;code=%s', itemId, ret && ret.code);
        if (host.refresh) host.refresh();
        return {
          ok: !!(ret && ret.ok),
          msg: ret && ret.ok ? '' : '使用被拒（' + ((ret && ret.code) || '-') + '）',
        };
      });
  }

  function reset() {
    ctxRef = null;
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
    use: use,
  };
}
