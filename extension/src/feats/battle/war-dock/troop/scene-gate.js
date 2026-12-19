/**
 * 无双场景补员渠道闸（纯函数）。
 *
 * 无双峡谷（AVA / TM / 大师 / 传奇）进不去主城，建不了兵营队列也合不了兵，补员只剩维修类渠道。
 * worldState 已把四代统一归为 KIND.wushuang，这里只按场景裁剪路由：不读游戏符号、不落盘，
 * 离开无双后的下一拍快照自然恢复全部渠道。
 */
import { KIND } from '../../../../core/world/contracts.js';

/** @type {string[]} 无双关闭的补员路由（键与 troop/index.js 的 UNIT_ROUTE_DEFAULT_ORDER 同源） */
export const WUSHUANG_OFF = ['armyCard', 'trainItem', 'trainCoin', 'merge', 'thor', 'healWounded'];

/** @type {string} 计划气泡提示（场景关闭的渠道不逐条重复同一原因） */
export const WUSHUANG_NOTE = '无双场景仅支持维修：修复（免费额度 / 道具加速 / 钻石加速）';

/**
 * @param {{kind?:string, gen?:string, reason?:string}|null} st worldState 快照（只读 kind）
 * @returns {{wushuang:boolean, sceneOff:Object<string,boolean>|null, note:string, kind:string, gen:string, reason:string}}
 */
export function sceneGate(st) {
  var kind = st && st.kind ? String(st.kind) : '';
  var gen = st && st.gen ? String(st.gen) : '';
  var reason = st && st.reason ? String(st.reason) : '';
  if (!st || st.kind !== KIND.wushuang) {
    return { wushuang: false, sceneOff: null, note: '', kind: kind, gen: gen, reason: reason };
  }
  var sceneOff = Object.create(null);
  for (var i = 0; i < WUSHUANG_OFF.length; i++) sceneOff[WUSHUANG_OFF[i]] = true;
  return {
    wushuang: true,
    sceneOff: sceneOff,
    note: WUSHUANG_NOTE,
    kind: kind,
    gen: gen,
    reason: reason,
  };
}
