/**
 * 城市技能（feats/player/city-skill）纯规则函数：技能项归一化与 1753 载荷构造。
 * 无浏览器/游戏全局依赖，供 index.js 与单测（tests/feats/city-skill.test.js）共用。
 *
 * 两种 1753 形态：
 *   - gift（送礼，skill_type 7）：载荷 {skinId, targetUid}，需要填目标 UID；
 *   - self（自身施放，默认分支）：载荷 {skinId}，不需要 UID。
 */

/**
 * 归一化单个技能项配置：mode 缺省 gift（兼容无 mode 的存量配置）。
 * @param {{skinId:number, enabled?:boolean, mode?:string, uid?:string}} s 面板配置项
 * @returns {{skinId:number, enabled:boolean, mode:'gift'|'self', uid:string}}
 */
export function normSkill(s) {
  return {
    skinId: s && s.skinId ? s.skinId | 0 : 0,
    enabled: !!(s && s.enabled),
    mode: s && s.mode === 'self' ? 'self' : 'gift',
    uid: s && s.uid != null ? String(s.uid).trim() : '',
  };
}

/**
 * 是否需要填目标 UID：仅送礼形态需要；自身施放不需要。
 * @param {{mode:string}} s 归一化后的技能项
 * @returns {boolean}
 */
export function needsUid(s) {
  return s.mode !== 'self';
}

/**
 * 1753 USE_CITY_SKILL 载荷：送礼带 targetUid，自身施放只带 skinId。
 * @param {{skinId:number, mode:string, uid:string}} s 归一化后的技能项
 * @returns {{skinId:number, targetUid?:string}}
 */
export function useBody(s) {
  if (s.mode === 'self') return { skinId: s.skinId };
  return { skinId: s.skinId, targetUid: String(s.uid) };
}
