/**
 * 沙盘演习领域 ACL（静默挑战载荷）：只读战斗预设 + 游戏重算器，组装 1660/3223 正文。
 *
 * 静默模式：不打开任何游戏面板、不读写 CurBattleData，挑战正文由扩展自己组：
 *   armyListNew / heroList / formationV2 / extraArmy 走 core/battle.js 的预设装载与重算
 *   （每格兵数由游戏 MarchStorageController 实时校准），
 *   type 为用户配置的霸主军类别（101 陆 / 201 海 / 301 空），challenge 恒 0（普通挑战）。
 * 口径：arena PVE 是快照战斗，出征队列**不排除已外派单位**——原生面板取兵走
 *   getAttackerMyArmys(!1,!1)（Normal 即收，不看 March），英雄选择器因 ARENA_PVE_BATTLE 属
 *   enableAllHeroBattleTypes 取 getHeroAll（含行军中）；重算对应 checkMarch=false。
 *   故必须 adjust({ignoreMarched:true})：否则全员在外时每格被剔光 → 被判 empty-army/empty-heroes 而不打。
 *   报文逐键对齐真实录制（dashcam 20261130T153313 seq=18280）：
 *   {armyListNew,heroList,type,challenge,formation,formationV2[,extraArmy]}。
 *
 * 新旧协议选择：与游戏一致读 FunctionOn(pve_arena_function_new_server)，
 *   开启 → 3223（新版）；关闭 → 1660（旧版）。符号读不到时按当前服务器实测默认新版。
 */
import { gameData } from '../../../core/game-api.js';
import { createLog } from '../../../core/log.js';
import { Battle } from '../../../core/battle.js';
import { CMD_SANDBOX_FIGHT, CMD_SANDBOX_FIGHT_NEW } from './constants.js';

const log = createLog('SANDBOXDOM');

/**
 * 选择挑战协议号（口径同 RealNBattleModel.start_ARENA_PVE_BATTLE）。
 * FunctionKey.pve_arena_function_new_server 的成员名与值串同名，可用 functionOnValue 三态查询；
 * 读不到开关时按当前服务器实测默认新版。
 * @returns {number} 3223 新版 / 1660 旧版
 */
function pickChallengeCmd() {
  return gameData.functionOnValue('pve_arena_function_new_server') === false
    ? CMD_SANDBOX_FIGHT
    : CMD_SANDBOX_FIGHT_NEW;
}

export const sandboxArena = {
  /**
   * 组装一次沙盘挑战的正文（不发包、不改游戏数据）。
   * @param {{presetIndex:number, enemyType:number}} c 面板配置
   * @returns {{ok:boolean, cmd?:number, body?:object, reason?:string}}
   */
  buildChallenge(c) {
    var preset = (c && Number(c.presetIndex)) || 1;
    var enemyType = (c && Number(c.enemyType)) || 101;
    var data;
    try {
      data = new Battle().plan().preset(preset).adjust({ ignoreMarched: true }).build();
    } catch (e) {
      log.warn('sandbox build threw: %s', e && e.message);
      return { ok: false, reason: 'build-threw' };
    }
    var armies = (data && data.armyListNew) || [];
    if (!armies.length) return { ok: false, reason: 'empty-army' };
    var heroes = (data && data.heroList) || [];
    if (!heroes.length) return { ok: false, reason: 'empty-heroes' };
    var body = {
      armyListNew: armies,
      heroList: heroes,
      type: enemyType,
      challenge: 0,
      formation: 0,
      formationV2: data.formationV2 | 0,
    };
    var extra = data.extraArmy;
    if (extra && extra.armyId && (extra.armyNum | 0) > 0) body.extraArmy = extra;
    return { ok: true, cmd: pickChallengeCmd(), body: body };
  },
};
