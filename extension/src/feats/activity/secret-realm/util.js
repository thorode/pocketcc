/**
 * secret-realm 簇内共享纯函数叶子（零 import）：网格键 tileKey、欧氏距离 dist、小BOSS 攻打闸 bossPosAllowed/soloPickOk/leftFirstOk。
 *
 * 本簇共用一把尺子：dist 为欧氏格距，任一坐标转不出有限数回 Infinity（「不可达」哨兵）；
 * tileKey 默认不校验正负，需要「≤0 视为无效」的调用方（pilot 的出口/集结点判据）传 requirePositive。
 */

/**
 * 网格坐标 → "x,y" 键（Number 归一 + Math.floor 取整）；任一转不出有限数回空串。
 * @param {number|string} x
 * @param {number|string} y
 * @param {boolean} [requirePositive] true 时任一坐标 ≤0 亦回空串（pilot 出口/集结点判据要求正坐标）
 * @returns {string}
 */
export function tileKey(x, y, requirePositive) {
  const nx = Number(x);
  const ny = Number(y);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return '';
  if (requirePositive && (nx <= 0 || ny <= 0)) return '';
  return Math.floor(nx) + ',' + Math.floor(ny);
}

/**
 * 两点欧氏距离；任一坐标转不出有限数回 Infinity（作「不可达」哨兵）。
 * @param {number|string} ax
 * @param {number|string} ay
 * @param {number|string} bx
 * @param {number|string} by
 * @returns {number}
 */
export function dist(ax, ay, bx, by) {
  const dx = Number(ax) - Number(bx);
  const dy = Number(ay) - Number(by);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return Infinity;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * 小BOSS 攻打闸（面板 smallBossMode 的单一判据，boss.js #pickTarget 与 pilot #bossWindow 共用）：
 *   `mode`：0=不打小BOSS / 1=只打一只（就近）/ 2=两只都打——mode 0 拦下所有小BOSS（大BOSS 不受限）。
 *   位置由本体坐标归属（constants.pabSmallBossPick），与每场轮换的 bossId 无关；
 *   「哪一只/先后」再分别由 soloPickOk（mode 1 锁定就近一只）与 leftFirstOk（mode 2 左上先 1 刀）筛选。
 *   两条豁免维持「大BOSS/缺证不误拦」：
 *     ① 表行 `region===conquerorRegion`（征服者=大BOSS）恒打——大BOSS 是必选环节，不受小BOSS 档位约束；
 *     ② 表行缺失（表未就绪/新 bossId 未上线）fail-open 照打，宁可多打一局也不因缺证漏打。
 * @param {number} mode 面板「小BOSS 攻打」档（0/1/2）
 * @param {number} pick 候选的位置代号（constants.pabSmallBossPick 产物，0=非小BOSS 锚点）
 * @param {object|null|undefined} row enigma_realm_boss 行（取 .region）
 * @param {number} conquerorRegion region 的征服者代号（constants.BOSS_REGION_CONQUEROR）
 * @returns {boolean} true=本目标可用
 */
export function bossPosAllowed(mode, pick, row, conquerorRegion) {
  if (!row) return true;
  if (Number(row.region) === Number(conquerorRegion)) return true;
  return Number(mode) > 0 && Number(pick) > 0;
}

/**
 * 「只打一只」的锁定闸（面板 smallBossMode=1 + boss.progress.soloPick）：锁定后只放行该位置的小BOSS；
 *   未锁定（0）时两只都放行，由引擎按就近原则写入锁定值（boss.js #pickTarget，一局只锁一次）。
 *   其余档位、大BOSS/未知位置（pick 非 1/2）不受本闸约束。
 * @param {number} mode 面板「小BOSS 攻打」档
 * @param {number} soloPick 锁定的位置代号（0=未锁定）
 * @param {number} pick 候选位置代号
 * @returns {boolean} true=本候选可用
 */
export function soloPickOk(mode, soloPick, pick) {
  if (Number(mode) !== 1) return true;
  const pos = Number(pick);
  if (pos !== 1 && pos !== 2) return true;
  const lock = Number(soloPick) || 0;
  if (lock !== 1 && lock !== 2) return true;
  return pos === lock;
}

/**
 * 两只都打时的先后闸（smallBossMode=2 + boss.progress.leftHits 的单一判据，boss.js/pilot.js 共用）：
 *   左上未满 1 刀 → 只放行左上（1）；左上满 1 刀或已不可打（死亡/账本满，`leftOpen===false`）→ 只放行右下（2）
 *   ——「先左上 1 下、随即转右下打到底」。其余档位、大BOSS/未知位置（pick 非 1/2）不受本闸约束。
 * @param {number} mode 面板「小BOSS 攻打」档
 * @param {number} pick 候选的位置代号
 * @param {number} leftHits 左上已成行刀数（boss.progress.leftHits）
 * @param {boolean} [leftOpen] 左上当前是否仍可打（缺省 true；false=已死/账本满→右下接力）
 * @returns {boolean} true=本候选在当前阶段可用
 */
export function leftFirstOk(mode, pick, leftHits, leftOpen) {
  const pos = Number(pick);
  if (pos !== 1 && pos !== 2) return true;
  if (Number(mode) !== 2) return true;
  if (Number(leftHits) >= 1) return pos === 2;
  if (leftOpen === false) return pos === 2; // 左上已死/账本满 → 右下接力（不整场卡死）
  return pos === 1;
}
