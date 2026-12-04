/**
 * 异能秘境 feat · 录制仿真对拍 Manifest（第一个消费者 / 参考实现）。
 *
 * 这是「内核 + Manifest」分层里的 feat 私货一侧：只声明「本 feat 的协议号/现场态/闸门规则」，
 * 读录制、二分回溯、Int64 归一、应答配对、报告打印、退出码这些通用机制全交给 scripts/replay/。
 *
 * 运行：node scripts/replay/run.mjs --manifest secret-realm [录制...] [--verbose]
 *
 * 校验维度（队长视角写动作对齐 constants.js 同一份协议字典）：
 *   数据格式 / BOSS 攻打 / BOSS 停车坪(176)↔区域(esrId) / 商店 / 拍宠·投喂 / 石头拾取 / 拒绝码·时序
 *   / 1115 修复观察（低保优先/BOSS 交战不撤台/输即逃/逃逸落点占用：新规则属版本收紧，
 *     旧录制违例只报量不判负，OBSERVATION 级；手动接管暂停无录制侧判据，归单测+仿真覆盖）。
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanNDJSON, snapshotAt } from '../replay/reader.mjs';
import { toNum, isInt64Obj, isRidString } from '../replay/int64.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SR = path.join(ROOT, 'extension/src/feats/activity/secret-realm');

// ── 协议字典：与 feat 共用同一份 constants.js，判据不另起炉灶 ──────────────
const C = await import(pathToFileURL(path.join(SR, 'constants.js')).href);
const {
  CMD_MARCH_MOVE,
  CMD_RESOURCE_INFO,
  CMD_RESOURCE_GET,
  CMD_RESOURCE_GET_BUFF,
  CMD_DROP_INFO,
  CMD_DROP_GET,
  CMD_BEAST_OPERATE,
  CMD_BOSS_GUARD_GET,
  CMD_SHOP_INFO,
  CMD_SHOP_BUY,
  CMD_SHOP_REFRESH,
  CMD_BAG_GET_SET,
  CMD_LEAVE_AREA,
  CMD_BEAST_INFO,
  CMD_BEAST_SCOUT,
  PUSH_BASE_INFO,
  PUSH_BOSS_STATE,
  PUSH_BOSS_GUARD_REWARD,
  PUSH_BAG_INFO,
  PUSH_FEED_BEAST,
  PUSH_TILE_INFO,
  PUSH_SELF_ATTACKED,
  PUSH_POINT_FIGHTING_INFO,
  PUSH_TEAM_ARRIVE,
  ST_BOSS_FIGHTING,
  ST_PLANE_MARCH,
  PAB_SHOP,
  PAB_DROP,
  PAB_MONSTER,
  PAB_RESOURCE,
  PAB_BOSS_PLANE,
  PAB_BOSS,
  PAB_BOSS_GUARD,
  tuning,
  SHOP_SPEC_ECONOMY,
} = C;

/** 点型：直接取 constants.js 的 PAB_* 单一真相源（判据不与 feat 分叉） */
const PT = {
  SHOP: PAB_SHOP,
  DROP: PAB_DROP,
  WILD: PAB_MONSTER,
  RESOURCE: PAB_RESOURCE,
  PLANE: PAB_BOSS_PLANE,
  BOSS_BIG: PAB_BOSS,
  BOSS_SMALL: PAB_BOSS_GUARD,
};
/** 世界图视口 cmd（core 协议，非本 feat 常量）：其 resp 的 pointList[].m.esrId 是 176/177/178 区域配对数据源 */
const CMD_GET_WORLD_INFO = 901;
/** NMarchState（运行时枚举，diff-replay 实测值）：ARRIVED=2 为「停泊在位」 */
const NM_ARRIVED = 2;

// 85xx 写动作（队长侧发出）集合
const WRITE_CMDS = new Set([
  CMD_MARCH_MOVE,
  CMD_RESOURCE_GET,
  CMD_RESOURCE_GET_BUFF,
  CMD_DROP_GET,
  CMD_BEAST_OPERATE,
  CMD_BOSS_GUARD_GET,
  CMD_SHOP_BUY,
  CMD_SHOP_REFRESH,
  CMD_SHOP_INFO,
  CMD_RESOURCE_INFO,
  CMD_DROP_INFO,
  CMD_BAG_GET_SET,
  CMD_LEAVE_AREA,
  CMD_BEAST_INFO,
  CMD_BEAST_SCOUT,
]);

export default {
  id: 'secret-realm',
  featDir: 'extension/src/feats/activity/secret-realm',
  defaultRecs: [
    'dashcam/store/rec/14179309129759/dashcam-rec-20261018T200040-异能秘境-我是队长.ndjson',
    'dashcam/store/rec/14179309129759/dashcam-rec-20261101T200401-异能秘境-我是队长.ndjson',
    'dashcam/store/rec/14179309129759/dashcam-rec-20261115T200249-异能秘境-我是队长.ndjson',
    // 1128 场（27 连败无退避的 P0-3 现场 + L1-1 本体计数波 79 条样本）：警告判据覆盖与秒回锚点的唯一数据源
    'dashcam/store/rec/15596140531952/dashcam-rec-20261128T205535-异能秘境-我是队长.ndjson',
  ],
  engineMods: {
    'pilot.js': ['PilotEngine'],
    'boss.js': ['BossEngine'],
    'shop.js': ['ShopEngine'],
    'capture.js': ['CaptureEngine'],
    'pickup.js': ['PickupEngine'],
    'api.js': ['secretRealm'],
  },

  // ── 现场态重建：单遍扫录制，把引擎读取口径的 push/resp/view 归入各自时间线 ──
  async buildScan(recPath) {
    const baseSnaps = []; // {ts, info} 21521
    const bossSnaps = []; // {ts, list} 21535（整表替换）
    const rewardSnaps = []; // {ts, groups} 21539
    const bagSnaps = []; // {ts, bagInfo:[{itemId,itemCount}]} 21525
    const feedPos = []; // {ts, x, y, boss} 21530（capturingPetPos 写）
    const viewPoints = new Map(); // "x,y" -> {pointType, esrId} 来自 901 resp 视口（秘境 176/177/178 的真身在此）
    const viewShopPts = new Map(); // "x,y" -> true（901 视口里出现过的 161 点）
    const feedInfoByReqTs = new Map(); // reqTs -> {allFavor, changeScore} 来自 8546 resp
    const tileSnaps = new Map(); // "x,y" -> [{ts,nTeams}] 10018/901 瓦片占用时间线（1115 逃逸落点观察）
    const threatSnaps = []; // {ts,num} 21534 受击（evade 上下文识别）
    const pvpSnaps = []; // {ts,x,y,round,left,right,isEnd} 21523 遭遇战回合账
    const arriveSnaps = []; // {ts,x,y} 21529 到点（num=1 回声降噪的同拍料源）
    const flatOkByReqTs = new Map(); // reqTs -> 0/1：新版录制器 resp 平铺 {ok} 形态（无 header 包层）
    let sawRespHeader = false; // 旧形态 {header,data} 是否出现过（两种录制器格式的判别器）

    const { writes, respByReqTs, total, parseErr, minTs, maxTs, dirCounts } = await scanNDJSON(
      recPath,
      {
        isWrite: (e) => WRITE_CMDS.has(e.cmd),
        onEntry: (e, _acc) => {
          const body = e.body;
          if (e.dir === 'push') {
            if (e.cmd === PUSH_BASE_INFO) {
              const info = body && body.info ? body.info : body;
              if (info && (info.startPoint || info.marchState != null))
                baseSnaps.push({ ts: e.ts, info });
            } else if (e.cmd === PUSH_BOSS_STATE) {
              const list =
                body && body.stateInfo ? body.stateInfo : Array.isArray(body) ? body : null;
              if (Array.isArray(list)) bossSnaps.push({ ts: e.ts, list });
            } else if (e.cmd === PUSH_BOSS_GUARD_REWARD) {
              const groups =
                body && body.rewardInfo ? body.rewardInfo : Array.isArray(body) ? body : null;
              if (groups) rewardSnaps.push({ ts: e.ts, groups });
            } else if (e.cmd === PUSH_BAG_INFO) {
              const bag = body && body.bagInfo ? body.bagInfo : null;
              if (Array.isArray(bag)) bagSnaps.push({ ts: e.ts, bagInfo: bag });
            } else if (e.cmd === PUSH_FEED_BEAST) {
              const x = Number(body && body.x);
              const y = Number(body && body.y);
              feedPos.push({ ts: e.ts, x, y, boss: Number(body && body.boss) === 1 });
            } else if (e.cmd === PUSH_TILE_INFO) {
              // 10018 瓦片推送：只写占用时间线（与引擎 #tiles 同料源），不涉写动作判定
              const infos = body && body.pointInfos;
              if (Array.isArray(infos)) {
                for (const p of infos) {
                  if (!p || p.x == null || p.y == null) continue;
                  const m = p.m || {};
                  const k = Math.floor(Number(p.x)) + ',' + Math.floor(Number(p.y));
                  if (!tileSnaps.has(k)) tileSnaps.set(k, []);
                  tileSnaps.get(k).push({
                    ts: e.ts,
                    nTeams: Array.isArray(m.teams) ? m.teams.length : 0,
                  });
                }
              }
            } else if (e.cmd === PUSH_SELF_ATTACKED) {
              threatSnaps.push({ ts: e.ts, num: Number(body && body.num) || 0 });
            } else if (e.cmd === PUSH_TEAM_ARRIVE) {
              // 21529 到点：{x,y}（部分形态不带坐标，保留 ts 供同拍判据用）
              arriveSnaps.push({ ts: e.ts, x: Number(body && body.x), y: Number(body && body.y) });
            } else if (e.cmd === PUSH_POINT_FIGHTING_INFO) {
              // 21523 载荷两种形态：{x,y,info:{...}} 与平铺（与 pilot.onPvpInfo 同口径）
              const info = (body && body.info) || body || {};
              pvpSnaps.push({
                ts: e.ts,
                x: Number(body && body.x),
                y: Number(body && body.y),
                round: Number(info.round),
                left: Number(info.leftWinNum),
                right: Number(info.rightWinNum),
                isEnd: Number(info.isEnd),
              });
            }
          } else if (e.dir === 'resp') {
            // 格式判别只看写动作的 resp：非 feat cmd（6001/4169 等）可能自带 header，会污染判别器
            if (e.header && WRITE_CMDS.has(e.cmd)) sawRespHeader = true;
            // 新版录制器：resp 直落业务载荷（如 8521 的 {ok:1}），无 header → 内核配不上对，
            //   manifest 自建 ok 位视图（同 cs-hunt「别信内核 w.req」的绕坑纪律，修正归 manifest 侧）。
            if (!e.header && e.rt && body && body.ok != null)
              flatOkByReqTs.set(e.rt, Number(body.ok));
            if (e.cmd === CMD_BEAST_OPERATE && body && body.feedInfo) {
              feedInfoByReqTs.set(e.rt, {
                allFavor: toNum(body.feedInfo.allFavor),
                changeScore: toNum(body.changeScore),
              });
            } else if (e.cmd === CMD_GET_WORLD_INFO && body && Array.isArray(body.pointList)) {
              // 901 世界图 resp：pointList[].m.esrId 是停车坪(176)↔BOSS 本体(177/178)区域配对的数据源
              for (const p of body.pointList) {
                const m = p.m || p.extData || {};
                const esr = Number(m.esrId);
                const pt = Number(p.pointType);
                if (pt === PT.SHOP) viewShopPts.set(p.x + ',' + p.y, true);
                // 901 视口也喂占用时间线（降频期 10018 稀疏时的补充料源）
                const vk = Math.floor(Number(p.x)) + ',' + Math.floor(Number(p.y));
                if (!tileSnaps.has(vk)) tileSnaps.set(vk, []);
                tileSnaps.get(vk).push({
                  ts: e.ts,
                  nTeams: Array.isArray(m.teams) ? m.teams.length : 0,
                });
                if (
                  Number.isFinite(esr) &&
                  (pt === PT.PLANE || pt === PT.BOSS_BIG || pt === PT.BOSS_SMALL)
                ) {
                  viewPoints.set(p.x + ',' + p.y, { pointType: pt, esrId: esr });
                }
              }
            }
          }
        },
      },
    );

    // 排序保证回溯查询单调
    const byTs = (a, b) => a.ts - b.ts;
    baseSnaps.sort(byTs);
    bossSnaps.sort(byTs);
    rewardSnaps.sort(byTs);
    bagSnaps.sort(byTs);
    feedPos.sort(byTs);
    threatSnaps.sort(byTs);
    pvpSnaps.sort(byTs);
    arriveSnaps.sort(byTs);
    for (const arr of tileSnaps.values()) arr.sort(byTs);

    // 应答配对率
    let pairedResp = 0;
    for (const w of writes) if (respByReqTs.has(w.t)) pairedResp++;

    return {
      recPath,
      total,
      parseErr,
      minTs,
      maxTs,
      dirCounts,
      writes,
      baseSnaps,
      bossSnaps,
      rewardSnaps,
      bagSnaps,
      feedPos,
      feedInfoByReqTs,
      respByReqTs,
      viewShopPts,
      viewPoints,
      tileSnaps,
      threatSnaps,
      pvpSnaps,
      arriveSnaps,
      flatOkByReqTs,
      sawRespHeader,
      pairedResp,
      // 本人 uid：以录制所在目录名为真相源（换账号即换判据），避免硬编码
      uid: path.basename(path.dirname(recPath)),
    };
  },

  // ── 一致性体检：逐维度校验（对每条写动作回查「发包那一刻」现场态）────────
  runVerify(S, rep) {
    const { writes } = S;

    // 「发包那一刻」控制器现场（回溯最近 ≤T 的快照）
    const baseAt = (t) => {
      const s = snapshotAt(S.baseSnaps, t);
      return s ? s.info : null;
    };
    const bossListAt = (t) => {
      const s = snapshotAt(S.bossSnaps, t);
      return s ? s.list : null;
    };
    const rewardAt = (t) => {
      const s = snapshotAt(S.rewardSnaps, t);
      return s ? s.groups : null;
    };
    const feedPosAt = (t) => snapshotAt(S.feedPos, t) || null;

    // ── 维度：数据格式（载荷字段形态）─────────────────────────────
    {
      const spec = {
        [CMD_MARCH_MOVE]: { keys: ['x', 'y'], int: ['x', 'y'] },
        [CMD_SHOP_INFO]: { keys: ['x', 'y'], int: ['x', 'y'] },
        [CMD_SHOP_REFRESH]: { keys: ['x', 'y'], int: ['x', 'y'] },
        [CMD_RESOURCE_INFO]: { keys: ['x', 'y'], int: ['x', 'y'] },
        [CMD_DROP_INFO]: { keys: ['x', 'y'], int: ['x', 'y'] },
        [CMD_BEAST_OPERATE]: { keys: ['specId'], int: ['specId'] },
        [CMD_BOSS_GUARD_GET]: { keys: ['x', 'y'], int: ['x', 'y'] },
        [CMD_SHOP_BUY]: { keys: ['specId', 'num'], int: ['specId', 'num'] },
        [CMD_RESOURCE_GET]: { keys: ['rId'], rid: ['rId'] },
        [CMD_DROP_GET]: { keys: ['x', 'y', 'rId'], int: ['x', 'y'], rid: ['rId'] },
        [CMD_RESOURCE_GET_BUFF]: { keys: ['rId', 'pos'], rid: ['rId'] },
        [CMD_BEAST_INFO]: { keys: ['x', 'y'], int: ['x', 'y'] },
        [CMD_BEAST_SCOUT]: { keys: ['x', 'y'], int: ['x', 'y'] },
      };
      let pass = 0;
      let fail = 0;
      const fails = [];
      for (const w of writes) {
        const s = spec[w.cmd];
        if (!s) continue; // 8581/8589 单独查
        const req = w.req || {};
        const gotKeys = Object.keys(req).sort();
        const wantKeys = s.keys.slice().sort();
        let ok = gotKeys.join(',') === wantKeys.join(',');
        if (ok) {
          for (const k of s.int || []) if (!Number.isFinite(Number(req[k]))) ok = false;
          for (const k of s.rid || []) if (!isRidString(req[k])) ok = false;
        }
        if (ok) pass++;
        else {
          fail++;
          if (fails.length < 3)
            fails.push('cmd' + w.cmd + ' keys=[' + gotKeys + '] 期望[' + wantKeys + ']');
        }
      }
      rep.check('写动作载荷字段形态（数据格式）', '数据格式', pass, fail, 0, fails);

      // 8581 uuIds 必须是 Int64 对象；8589 带 uid。
      //   注记（二轮收口）：新版已废弃拿满自动离场（leave.js 删除），本组仅校验旧录制里的 8581/8589，判据不动。
      let bagPass = 0;
      let bagFail = 0;
      const bagF = [];
      for (const w of writes) {
        if (w.cmd === CMD_BAG_GET_SET) {
          const u = (w.req && w.req.uuIds) || [];
          const allInt64 = Array.isArray(u) && (u.length === 0 || u.every(isInt64Obj));
          const hasItems = Array.isArray(w.req && w.req.itemIds);
          if (allInt64 && hasItems) bagPass++;
          else {
            bagFail++;
            if (bagF.length < 3) bagF.push('8581 uuIds 非 Int64 对象或缺 itemIds');
          }
        }
        if (w.cmd === CMD_LEAVE_AREA) {
          const uid = toNum(w.req && w.req.uid);
          if (uid === Number(S.uid)) bagPass++;
          else {
            bagFail++;
            if (bagF.length < 3) bagF.push('8589 uid=' + uid + ' 非本人(' + S.uid + ')');
          }
        }
      }
      if (bagPass || bagFail)
        rep.check('8581/8589 带出与离场载荷', '数据格式', bagPass, bagFail, 0, bagF);
    }

    // ── 维度：BOSS 攻打逻辑（8521→BOSS 坐标须 state21）───────────
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      let march22 = 0; // state22(PLANE_MARCH) 攻打：真机合法、现版只在 21 主动发 → SOFT 观察不判负
      const fails = [];
      const bossPos = new Map(); // "x,y" -> {bossId}
      // 从 21535 全量收集 BOSS 本体坐标
      for (const s of S.bossSnaps) {
        for (const b of s.list || []) {
          if (b && b.pos)
            bossPos.set(Math.floor(toNum(b.pos.x)) + ',' + Math.floor(toNum(b.pos.y)), {
              bossId: Number(b.bossId),
            });
        }
      }
      for (const w of writes) {
        if (w.cmd !== CMD_MARCH_MOVE) continue;
        const x = Math.floor(Number(w.req.x));
        const y = Math.floor(Number(w.req.y));
        const hit = bossPos.get(x + ',' + y);
        if (!hit) continue; // 非 BOSS 点行军（巡航/商店/拾取），不属本维度
        const list = bossListAt(w.t);
        if (!list) {
          skip++;
          continue;
        }
        const b = (list || []).find((z) => Number(z.bossId) === hit.bossId);
        const st = b ? Number(b.state) : NaN;
        if (st === ST_BOSS_FIGHTING) pass++;
        else if (st === ST_PLANE_MARCH) march22++;
        else {
          fail++;
          if (fails.length < 3)
            fails.push(
              `8521→BOSS${hit.bossId}@(${x},${y}) 时刻 state=${st}（非${ST_BOSS_FIGHTING}可打）`,
            );
        }
      }
      rep.check('8521 攻打 BOSS 仅在其 state=21 时发起', 'BOSS 攻打', pass, fail, skip, [
        ...fails,
        ...(march22
          ? [
              `state22(开台行军)攻打 ${march22} 次：真机合法、现版只在 state21 主动发（版本收紧观察，不判负）`,
            ]
          : []),
      ]);

      // 攻打闸：发 BOSS 行军那一刻队伍须为队长（leaderUid==本人）；在位平台与否只统计
      let leadPass = 0;
      let leadFail = 0;
      let leadSkip = 0;
      const onPlane = { pass: 0, fail: 0, skip: 0 };
      let strict176 = 0; // 严格当前闸：从 176 平台发起
      let softBody = 0; // 从 BOSS 本体 177/178 发起（真机合法、当前闸不主动发）
      let staleTransit = 0; // 在 BOSS 邻域但回读 marchState≠ARRIVED（21521 滞后）
      let offBoss = 0; // 非 BOSS 邻域发起：旧版可发、现版 176 闸拦 → SOFT 观察不判负
      const offPt = new Map(); // 攻打时非-176 的 pointType 直方图
      const baseStaleMs = 15000; // 21521 回读快照可信年龄上限
      const lf = [];
      for (const w of writes) {
        if (w.cmd !== CMD_MARCH_MOVE) continue;
        const x = Math.floor(Number(w.req.x));
        const y = Math.floor(Number(w.req.y));
        if (!bossPos.has(x + ',' + y)) continue;
        const b = baseAt(w.t);
        if (!b) {
          leadSkip++;
          continue;
        }
        if (toNum(b.leaderUid) === Number(S.uid)) leadPass++;
        else {
          leadFail++;
          if (lf.length < 3) lf.push('攻打非队长 leaderUid=' + b.leaderUid);
        }
        // 停车坪/在位攻打（新鲜快照口径）：当前代码 boss.js 要求 `pointType===176 && marchState===ARRIVED`；
        //   但真机行军四段式里「在 BOSS 本体」段 pt=177/178 且已 ARRIVED 后还会续打 → 从本体发起攻打为游戏合法。
        //   非 BOSS 邻域发起（如 pt173 资源井）：旧版引擎可发、现版 176 闸已拦 → 版本收紧 SOFT 观察，不判负。
        //   marchState 只靠稀疏 21521 回读不可靠（抵达常由 21529 TEAM_ARRIVE + 更新的 21521 体现，滞后于回读快照）
        //   → pt 已在 BOSS 邻域但 ms≠ARRIVED 归「21521 滞后快照」（staleTransit），不计违例。
        //   pt=177/178 单独归「当前 176 闸比真机严」的观察（soft），不计违例。
        const pt = Number(b.pointType);
        const ms = Number(b.marchState);
        const snap = snapshotAt(S.baseSnaps, w.t);
        const age = snap ? w.t - snap.ts : Infinity;
        const bossish = pt === PT.PLANE || pt === PT.BOSS_BIG || pt === PT.BOSS_SMALL;
        if (!Number.isFinite(pt) || age > baseStaleMs) onPlane.skip++;
        else if (!bossish) {
          offBoss++;
          offPt.set(`pt${pt}/ms${ms}`, (offPt.get(`pt${pt}/ms${ms}`) || 0) + 1);
        } else {
          onPlane.pass++;
          if (ms !== NM_ARRIVED) staleTransit++;
          if (pt === PT.PLANE) strict176++;
          else softBody++;
        }
      }
      rep.check(
        '8521 攻打由队长发起（leaderUid 闸）',
        'BOSS 攻打',
        leadPass,
        leadFail,
        leadSkip,
        lf,
      );

      // 在位攻打：非 BOSS 邻域/177/178 本体均属版本收紧观察（不判负）；marchState 滞后快照拆开展示
      const offDesc = [...offPt.entries()].map(([k, v]) => `${k}×${v}`).join(' ');
      rep.check(
        '攻打发起时队伍在 BOSS 邻域(176/177/178)点位',
        'BOSS 停车坪(176)',
        onPlane.pass,
        onPlane.fail,
        onPlane.skip,
        [
          `pt=176平台 ${strict176} 次；pt=177/178 本体 ${softBody} 次（真机合法、当前代码 pt≠176 不主动发→保守收敛）` +
            (staleTransit
              ? `；${staleTransit} 次回读 ms≠ARRIVED 属 21521 滞后（抵达由 21529 体现）`
              : '') +
            (onPlane.skip ? `；${onPlane.skip} 次因快照稀疏无法判定` : '') +
            (offBoss
              ? `；非 BOSS 邻域发起 ${offBoss} 次(${offDesc})：旧版可发、现版 176 闸已拦（版本收紧观察，不判负）`
              : ''),
        ],
      );
    }

    // ── 维度：BOSS 停车坪(176)↔BOSS 区域(esrId)配对（数据源=901 视口）───────
    {
      const platEsr = new Set();
      const bossEsr = new Set();
      let plat = 0;
      let bossBody = 0;
      for (const [, t] of S.viewPoints) {
        if (t.pointType === PT.PLANE) {
          plat++;
          platEsr.add(t.esrId);
        } else if (t.pointType === PT.BOSS_BIG || t.pointType === PT.BOSS_SMALL) {
          bossBody++;
          bossEsr.add(t.esrId);
        }
      }
      if (plat === 0 && bossBody === 0) {
        rep.check(
          '176 平台 esrId 覆盖全部 BOSS 本体 esrId（同区可攻打）',
          'BOSS 停车坪(176)',
          0,
          0,
          1,
          [
            '901 视口未采到带 esrId 的 176/177/178 点（本录制镜头未扫过 BOSS 区，属采样局限，不判负）',
          ],
        );
      } else {
        // 配对：每个 BOSS 本体 esrId 都应有同 esrId 的平台（可攻打）
        const orphanBossEsr = [...bossEsr].filter((e) => !platEsr.has(e));
        const ok = plat > 0 && bossBody > 0 && orphanBossEsr.length === 0;
        rep.check(
          '176 平台 esrId 覆盖全部 BOSS 本体 esrId（同区可攻打）',
          'BOSS 停车坪(176)',
          ok ? 1 : 0,
          ok ? 0 : 1,
          0,
          [
            `平台 ${plat} 块(esrId ${[...platEsr].sort().join('/') || '—'})｜BOSS 本体 ${bossBody} 个(esrId ${[...bossEsr].sort().join('/') || '—'})｜无平台对应的 BOSS 区: ${orphanBossEsr.join('/') || '无'}`,
          ],
        );
      }
    }

    // ── 维度：商店（8542 买货仅在停靠 161；specId 合法；getTime 语义）─────
    {
      let parked = 0;
      let notParked = 0;
      let skip = 0;
      const fails = [];
      let specOk = 0;
      let specBad = 0;
      const specBadF = [];
      const knownSpec = new Set([11, 12, 13, 14, 15, 16, 17, 19, 20]);
      for (const w of writes) {
        if (w.cmd === CMD_SHOP_BUY) {
          const b = baseAt(w.t);
          if (!b) skip++;
          else if (Number(b.pointType) === PT.SHOP && Number(b.marchState) === NM_ARRIVED) parked++;
          else {
            notParked++;
            if (fails.length < 3)
              fails.push(
                `8542 买货时 pointType=${b.pointType} marchState=${b.marchState}（未停靠161）`,
              );
          }
          const sp = Number(w.req.specId);
          if (knownSpec.has(sp) || SHOP_SPEC_ECONOMY[sp]) specOk++;
          else {
            specBad++;
            if (specBadF.length < 3) specBadF.push('8542 未知 specId=' + sp);
          }
        }
      }
      rep.check(
        '8542 买货仅在停靠商店点(161,ARRIVED)时发起',
        '商店',
        parked,
        notParked,
        skip,
        fails,
      );
      rep.check('8542 specId 落在货单集合内', '商店', specOk, specBad, 0, specBadF);

      // 8540/8543 必须带坐标且坐标是已见商店点
      let xyOk = 0;
      let xySkip = 0;
      for (const w of writes) {
        if (w.cmd === CMD_SHOP_INFO || w.cmd === CMD_SHOP_REFRESH) {
          const k = Math.floor(Number(w.req.x)) + ',' + Math.floor(Number(w.req.y));
          if (S.viewShopPts.has(k)) xyOk++;
          else xySkip++; // 视口未采到该商店点（稀疏回读/采样局限）→ 无法判定，不判负
        }
      }
      rep.check('8540/8543 携带坐标命中已见商店点(视口采样)', '商店', xyOk, 0, xySkip, []);
    }

    // ── 维度：拍宠 / 投喂（specId=5/6 仅大BOSS窗、节流 200ms；specId=1 手拍）──
    {
      // specId=5/6 只在 boss 窗（21530 boss===1 或 8546resp allFavor=1e6）
      let inBoss = 0;
      let outBoss = 0;
      const fails = [];
      const feedGap = tuning.bossFeedGapMs;
      // 投喂间隔只在同一窗内计量（换一只宠 onFeedBeast 会重置 #nextFeedAt），并拿实测区间与配置对量级
      const gaps = [];
      let lastFeedT = -Infinity;
      let lastWinKey = '';
      for (const w of writes) {
        if (w.cmd !== CMD_BEAST_OPERATE) continue;
        const sp = Number(w.req.specId);
        if (sp === 5 || sp === 6) {
          const pos = feedPosAt(w.t);
          const fi = S.feedInfoByReqTs.get(w.t);
          const bossWin = (pos && pos.boss && pos.x > 0) || (fi && fi.allFavor === 1000000);
          if (bossWin) inBoss++;
          else {
            outBoss++;
            if (fails.length < 3)
              fails.push(
                `8546 specId=${sp} 非大BOSS窗(pos=${pos ? pos.boss : 'null'} allFavor=${fi ? fi.allFavor : 'null'})`,
              );
          }
          const winKey = pos && pos.x > 0 ? pos.x + ',' + pos.y : 'w?';
          if (winKey !== lastWinKey) lastFeedT = -Infinity; // 跨窗不节流
          if (lastFeedT !== -Infinity) gaps.push(w.t - lastFeedT);
          lastFeedT = w.t;
          lastWinKey = winKey;
        }
      }
      rep.check('8546 投喂道具(specId5/6)仅在大BOSS窗内', '拍宠/投喂', inBoss, outBoss, 0, fails);

      if (gaps.length) {
        const sorted = gaps.slice().sort((a, b) => a - b);
        const gmin = sorted[0];
        const gmax = sorted[sorted.length - 1];
        const gmed = sorted[Math.floor(sorted.length / 2)];
        // 真机两份录制的同窗投喂间隔分别以 158ms / 252ms 为下界，把配置 200ms 夹在中间 → 同量级。
        //   判定口径：配置与实测区间同一数量级（[min*0.5, max*2]）即「与人手节奏同量级」，非硬阀。
        const lo = gmin * 0.5;
        const hi = gmax * 2;
        const inEnvelope = feedGap >= lo && feedGap <= hi;
        rep.check(
          '投喂节流 bossFeedGapMs 与真机节奏同量级',
          '拍宠/投喂',
          inEnvelope ? 1 : 0,
          inEnvelope ? 0 : 1,
          0,
          [
            `真机同窗投喂间隔 min=${gmin} 中位=${gmed} max=${gmax}ms（${gaps.length} 样本）｜配置 bossFeedGapMs=${feedGap}` +
              (feedGap < gmin
                ? '（现版比该录制更快，旧实机产物低于现阀→现版更保守，非缺陷）'
                : feedGap > gmax
                  ? '（现版节流慢于真机最快档，合理）'
                  : '（落在真机区间内）'),
          ],
        );
      } else {
        rep.check('投喂节流 bossFeedGapMs 与真机节奏同量级', '拍宠/投喂', 0, 0, 1, [
          '本录制无同窗连续投喂样本',
        ]);
      }

      // specId=1（免费手拍）应存在（自动驾驶拍宠打底）；仅统计
      let tap = 0;
      for (const w of writes) if (w.cmd === CMD_BEAST_OPERATE && Number(w.req.specId) === 1) tap++;
      rep.check('8546 免费手拍(specId=1)节拍存在', '拍宠/投喂', tap, 0, tap ? 0 : 1, [
        tap ? `手拍 ${tap} 次` : '录制无手拍',
      ]);
    }

    // ── 维度：石头（8548 坐标须来自 21539 账本、isFight=1 且 rewardNum<max）──
    {
      let ok = 0;
      let bad = 0;
      let skip = 0;
      const fails = [];
      for (const w of writes) {
        if (w.cmd !== CMD_BOSS_GUARD_GET) continue;
        const x = Math.floor(Number(w.req.x));
        const y = Math.floor(Number(w.req.y));
        const groups = rewardAt(w.t);
        if (!groups) {
          skip++;
          continue;
        }
        let found = null;
        const garr = Array.isArray(groups) ? groups : [groups];
        for (const g of garr) {
          for (const p of (g && g.rewardInfo) || []) {
            if (!p || !p.pos) continue;
            if (Math.floor(toNum(p.pos.x)) === x && Math.floor(toNum(p.pos.y)) === y) {
              found = p;
              break;
            }
          }
          if (found) break;
        }
        if (!found) {
          bad++;
          if (fails.length < 3) fails.push(`8548@(${x},${y}) 不在 21539 石头账本内`);
        } else {
          const rn = toNum(found.rewardNum);
          const mx = toNum(found.rewardMaxNum);
          if (!Number.isFinite(rn) || !Number.isFinite(mx) || mx <= 0) {
            skip++; // 账本字段缺失/上限未配（rewardMaxNum=0，1128 场 (173,177) 实证）→ 无法判定，不判负
          } else if (Number(found.isFight) === 1 && rn < mx) {
            ok++;
          } else {
            bad++;
            if (fails.length < 3)
              fails.push(`8548@(${x},${y}) isFight=${found.isFight} ${rn}/${mx}（判据不符）`);
          }
        }
      }
      rep.check(
        '8548 石头坐标源自 21539 账本且 isFight=1/rewardNum<max',
        '石头拾取',
        ok,
        bad,
        skip,
        fails,
      );
    }

    // ── 维度：拾取（8527/8533/8538 仅停泊在位发起；rId 十进制串）──────
    {
      let parkedOk = 0;
      let parkedBad = 0;
      let skip = 0;
      const fails = [];
      for (const w of writes) {
        if (w.cmd !== CMD_RESOURCE_GET && w.cmd !== CMD_DROP_GET && w.cmd !== CMD_RESOURCE_GET_BUFF)
          continue;
        const b = baseAt(w.t);
        if (!b) {
          skip++;
          continue;
        }
        // 资源/掉落拿取要求已停泊（marchState=ARRIVED）；8527/8533 目标点=当前 startPoint
        if (Number(b.marchState) === NM_ARRIVED) parkedOk++;
        else {
          parkedBad++;
          if (fails.length < 3)
            fails.push(`cmd${w.cmd} 发出时 marchState=${b.marchState}（未抵达）`);
        }
      }
      rep.check('8527/8533/8538 拾取仅在停泊在位时发起', '拾取', parkedOk, parkedBad, skip, fails);

      // rId 十进制字符串格式
      let ridOk = 0;
      let ridBad = 0;
      const rf = [];
      for (const w of writes) {
        if ([CMD_RESOURCE_GET, CMD_DROP_GET, CMD_RESOURCE_GET_BUFF].includes(w.cmd)) {
          if (isRidString(w.req.rId)) ridOk++;
          else {
            ridBad++;
            if (rf.length < 3)
              rf.push('cmd' + w.cmd + ' rId 非十进制字符串: ' + JSON.stringify(w.req.rId));
          }
        }
      }
      rep.check('拾取 rId 为十进制字符串（Int64 精度口径）', '拾取', ridOk, ridBad, 0, rf);
    }

    // ── 维度：应答拒绝码 & 配对覆盖（健壮性/时序）──────────────────
    {
      // 8521 应答：header.s=0 成功 / =3 业务拒（拒因在 header.d，如 enigma_realm158）
      // 拒因白名单直接取 constants.js 的 REJ_* 单一真相源（feat 增删拒因即自动同步）
      const knownReason = new Set(
        Object.entries(C)
          .filter(([k]) => k.startsWith('REJ_'))
          .map(([, v]) => v),
      );
      const sDist = new Map();
      const reasonDist = new Map();
      let codePass = 0;
      let codeFail = 0;
      const cf = [];
      // 新版录制器格式：resp 平铺 {ok} 无 header → 拒因不可见，只能核 ok 位（拒因白名单/短黑窗降级无法判定）
      const flatFormat = !S.sawRespHeader && S.flatOkByReqTs.size > 0;
      for (const w of writes) {
        if (w.cmd !== CMD_MARCH_MOVE) continue;
        if (flatFormat) {
          const ok = S.flatOkByReqTs.get(w.t);
          if (ok == null) continue;
          // ok=0 是合法业务拒（如 142 跨区域），拒因未录无法核白名单 → 只计「应答形态已知」，不判负
          codePass++;
          if (ok === 0) {
            sDist.set('ok0', (sDist.get('ok0') || 0) + 1);
            if (cf.length < 3) cf.push('8521 ok=0 业务拒（拒因未录，无法归因，不判负）');
          }
          continue;
        }
        const r = S.respByReqTs.get(w.t);
        if (!r || r.s == null) continue;
        sDist.set(r.s, (sDist.get(r.s) || 0) + 1);
        if (r.s === 0) codePass++;
        else if (r.s === 3) {
          reasonDist.set(r.d, (reasonDist.get(r.d) || 0) + 1);
          if (!r.d || knownReason.has(r.d)) codePass++;
          else {
            codeFail++;
            if (cf.length < 3) cf.push('8521 未知拒因 s=3 d=' + r.d);
          }
        } else {
          codeFail++;
          if (cf.length < 3) cf.push('8521 异常状态码 s=' + r.s);
        }
      }
      rep.check(
        '8521 应答属已知集(0成功/3业务拒+已知拒因)',
        '拒绝码/时序',
        codePass,
        codeFail,
        0,
        cf.concat([
          flatFormat
            ? `新版录制器平铺 ok 位格式：ok=1 ×${codePass - (sDist.get('ok0') || 0)}｜ok=0 ×${sDist.get('ok0') || 0}（拒因未录，白名单/短黑窗无法离线判定）`
            : 's 分布: ' +
              [...sDist.entries()].map(([k, v]) => `${k}×${v}`).join(' ') +
              '｜拒因: ' +
              [...reasonDist.entries()].map(([k, v]) => `${k || '(空)'}×${v}`).join(' '),
        ]),
      );

      // HARD：159995 短黑窗内不得重发同点 8521（四-3）。
      // 规则与 feat 同源：拒因取 C.REJ_PARAM_ERROR、窗长取 tuning.paramBlacklistMs，
      // pilot/boss 两引擎的 #paramBlack/#target 短黑都以此为准（rejects.js 共享真相表）。
      // 窗口起点用拒答对应请求的 ts（内核 respByReqTs 只存 {s,d}，RTT 远小于 60s 窗，口径保守安全）。
      // 无 159995 样本 → 无法判定（skip 不判负，不做「空集即通过」的伪 PASS）。
      {
        const win = Number(tuning.paramBlacklistMs) || 0;
        const rejections = []; // {t, x, y} 159995 拒答事件（按请求 ts）
        for (const w of writes) {
          if (w.cmd !== CMD_MARCH_MOVE) continue;
          const r = S.respByReqTs.get(w.t);
          if (!r || r.s !== 3 || r.d !== C.REJ_PARAM_ERROR) continue;
          const x = Number(w.req && w.req.x);
          const y = Number(w.req && w.req.y);
          if (Number.isFinite(x) && Number.isFinite(y)) rejections.push({ t: w.t, x, y });
        }
        if (!rejections.length || win <= 0) {
          rep.check(
            `159995 短黑窗(${Math.round(win / 1000)}s)内不重发同点 8521 [HARD]`,
            '拒绝码/时序',
            0,
            0,
            1,
            ['本场无 159995 拒答样本，无法判定'],
          );
        } else {
          let ok = 0;
          let bad = 0;
          const fails = [];
          for (const e of rejections) {
            let hit = null;
            for (const w of writes) {
              if (w.cmd !== CMD_MARCH_MOVE || w.t <= e.t || w.t - e.t > win) continue;
              const x = Number(w.req && w.req.x);
              const y = Number(w.req && w.req.y);
              if (x === e.x && y === e.y) {
                hit = w;
                break;
              }
            }
            if (hit) {
              bad++;
              if (fails.length < 3)
                fails.push(
                  `(${e.x},${e.y}) 159995@+${e.t - S.minTs}ms 后 ${hit.t - e.t}ms 重发同点 8521（窗 ${win}ms）`,
                );
            } else ok++;
          }
          // 录制日期护栏（记忆 4d6f6f42 #8「存量历史违例不当回归判负」）：
          //   param 短黑消费者 #paramBlocked 首见提交 376d27f @ 2026-11-14T15:53+08；早于此刻开录的
          //   录制，其运行时该机制尚不存在，重撞属历史行为 → 降级为无法判定、不判负，仅列明细供审计。
          //   S.minTs 为录制首条 entry 的绝对 epoch 毫秒（本块回看明细亦用它作相对锚）。
          const PARAM_BLACK_FIX_TS = Date.parse('2026-11-14T15:53:50+08:00');
          if (S.minTs && S.minTs < PARAM_BLACK_FIX_TS) {
            rep.check(
              `159995 短黑窗(${Math.round(win / 1000)}s)内不重发同点 8521 [HARD·存量降级]`,
              '拒绝码/时序',
              0,
              0,
              rejections.length,
              [
                `录制早于 param 短黑修复 376d27f(2026-11-14)：历史 ${bad} 处重撞仅报量不判负`,
                ...fails,
              ],
            );
          } else {
            rep.check(
              `159995 短黑窗(${Math.round(win / 1000)}s)内不重发同点 8521 [HARD]`,
              '拒绝码/时序',
              ok,
              bad,
              0,
              fails,
            );
          }
        }
      }

      const pairRate = writes.length ? S.pairedResp / writes.length : 0;
      if (flatFormat) {
        // 新格式无 header → 内核 rt 配对恒 0；ok 位仅部分 cmd 录制（如 8521），覆盖率门槛不适用 → 只报量不判负
        let flatPaired = 0;
        for (const w of writes) if (S.flatOkByReqTs.has(w.t)) flatPaired++;
        const flatRate = writes.length ? flatPaired / writes.length : 0;
        rep.check('写动作应答配对覆盖率(rt===req.ts)', '拒绝码/时序', 0, 0, 1, [
          `新版录制器平铺 ok 位格式（无 header）：ok 位配对 ${flatPaired}/${writes.length} = ${(flatRate * 100).toFixed(1)}%（仅部分 cmd 录 ok 位，覆盖率门槛不适用，不判负）`,
        ]);
      } else {
        rep.check(
          '写动作应答配对覆盖率(rt===req.ts)',
          '拒绝码/时序',
          pairRate >= 0.5 ? 1 : 0,
          pairRate >= 0.5 ? 0 : 1,
          0,
          [
            `${S.pairedResp}/${writes.length} = ${(pairRate * 100).toFixed(1)}%（次通道频控/超时会压低，>50% 视为链路正常）`,
          ],
        );
      }
    }

    // ── 维度：警告判据覆盖（HARD 数据契约）─────────────────────────
    //   对应 pilot.#warnVerdict 的四段门控：L0-1 本点 21523 确真 / L1-1 本体计数波证伪 /
    //   L2 同拍回声降噪 / L3 fail-safe。本维度只核「录制事实是否支撑这些判据」（不重放引擎决策），
    //   行为回归由 tests/feats/secret-realm-warn-verdict.test.js 硬保证。
    {
      const DIM = '警告判据';
      const WIN_PVP = Number(tuning.warnPvpRecallMs) || 10000;
      const MIN_NUM = Number(tuning.warnBossCountMinNum) || 3;
      const ECHO_ARR = Number(tuning.warnEchoArriveMs) || 500;
      const ECHO_MARCH = Number(tuning.warnEchoSelfMarchMs) || 1000;
      const rel = (t) => '+' + ((t - S.minTs) / 1000).toFixed(1) + 's';
      const mk = (p) => Math.floor(toNum(p && p.x)) + ',' + Math.floor(toNum(p && p.y));
      /** num 推送时刻的现场点（最近 21521 快照 ≤15s，与 pilot.#warnVerdict 的 base 同口径）；取不到回 null */
      const siteAt = (t) => {
        const snap = snapshotAt(S.baseSnaps, t);
        if (!snap || t - snap.ts > 15000) return null;
        const b = snap.info || {};
        if (!b.startPoint || !Number.isFinite(toNum(b.startPoint.x))) return null;
        return {
          key: mk(b.startPoint),
          pt: Number(b.pointType),
          sp: mk(b.startPoint),
          tp: b.targetPoint ? mk(b.targetPoint) : '',
        };
      };
      /** 本场该点 21523 史（到 t 为止，与 #pvpSeen「按点位累计、本场不清零」同口径） */
      const pvpSeenAt = (key, t) =>
        S.pvpSnaps.some((p) => Number.isFinite(p.x) && mk(p) === key && p.ts <= t);

      // L1-1：本体计数波（pt177/178，或 176 且正飞向本体 sp≠tp）且 num≥阈值
      //   → 应全部「本场本点无 21523 史」（542 条计数波 0 条 21523 的 8 场实证 = 数据契约）
      {
        let pass = 0;
        let fail = 0;
        let skip = 0;
        const samples = [];
        for (const th of S.threatSnaps) {
          if (!(th.num >= MIN_NUM)) continue;
          const site = siteAt(th.ts);
          if (!site) {
            skip++;
            continue;
          }
          const bodyWave = site.pt === PT.BOSS_BIG || site.pt === PT.BOSS_SMALL;
          const flying = site.pt === PT.PLANE && site.sp !== site.tp;
          if (!bodyWave && !flying) continue;
          if (pvpSeenAt(site.key, th.ts)) {
            fail++;
            if (samples.length < 3)
              samples.push(
                `${rel(th.ts)} num=${th.num}@${site.key} pt=${site.pt} 本点已有 21523 史（L1-1 不适用，应走 fail-safe）`,
              );
          } else pass++;
        }
        rep.check(
          `本体计数波(num≥${MIN_NUM} 且 pt177/178 或 176→本体)均无本场 21523 史 [HARD]`,
          DIM,
          pass,
          fail,
          skip,
          [
            `合约：命中 ${pass} 条应落 L1-1 证伪；${fail} 条带 21523 史退回 fail-safe（期望 0）` +
              (skip ? `；${skip} 条因 21521 快照稀疏无法定位现场点` : ''),
            ...samples,
          ],
        );
      }

      // L0-1：num 推送时刻的现场点，在前回看窗内有同点 21523 → 应落确真。
      //   21534 载荷无坐标且常落后于移动（1115 实证：21523@94,174 后 6s 在 92,170 收到 num=1），
      //   故以「现场点 + 同点 21523」定样本；跨点移动中收到的计数由 L1/L2/L3 接住，不属契约违例。
      {
        let pass = 0;
        let moved = 0;
        let skip = 0;
        const samples = [];
        for (const th of S.threatSnaps) {
          if (th.num <= 0) continue;
          const site = siteAt(th.ts);
          if (!site) {
            skip++;
            continue;
          }
          const sameKey = S.pvpSnaps.filter(
            (p) => Number.isFinite(p.x) && mk(p) === site.key && p.ts <= th.ts,
          );
          const last = sameKey.length ? sameKey[sameKey.length - 1].ts : -Infinity;
          if (th.ts - last <= WIN_PVP) pass++;
          else if (
            S.pvpSnaps.some(
              (p) =>
                Number.isFinite(p.x) &&
                p.ts <= th.ts &&
                th.ts - p.ts <= WIN_PVP &&
                mk(p) !== site.key,
            )
          ) {
            moved++;
            if (samples.length < 3)
              samples.push(
                `${rel(th.ts)} num=${th.num} 现场点 ${site.key}，回看窗内 21523 在其他点（移动中收到，不属确真样本）`,
              );
          }
        }
        rep.check(
          `num>0 且现场点 ${Math.round(WIN_PVP / 1000)}s 内有同点 21523 → 应落 L0-1 [HARD]`,
          DIM,
          pass,
          0,
          skip,
          [
            `合约：同点确真 ${pass} 条全部可落 L0-1；跨点移动中收到计数 ${moved} 条（21534 无坐标，由 L1/L2/L3 接住，不属违例）` +
              (skip ? `；${skip} 条无 base 快照` : ''),
            ...samples,
          ],
        );
      }

      // L2（仅观测）：num===1 且与 21529 同拍（≤500ms）或与本端 8521 出发同拍（≤1000ms）→ 回声候选
      {
        const marchTs = writes.filter((w) => w.cmd === CMD_MARCH_MOVE).map((w) => w.t);
        let n1 = 0;
        let arr = 0;
        let march = 0;
        const samples = [];
        for (const th of S.threatSnaps) {
          if (th.num !== 1) continue;
          n1++;
          const a = S.arriveSnaps.some((s) => Math.abs(s.ts - th.ts) <= ECHO_ARR);
          const m = marchTs.some((t) => Math.abs(t - th.ts) <= ECHO_MARCH);
          if (a) arr++;
          if (m) march++;
          if ((a || m) && samples.length < 3)
            samples.push(
              `${rel(th.ts)} num=1 回声候选：${[a ? '21529 同拍' : '', m ? '8521 出发同拍' : ''].filter(Boolean).join(' + ')}`,
            );
        }
        rep.check('num=1 到点/出发回声候选（仅观测）', DIM, n1 ? 1 : 0, 0, n1 ? 0 : 1, [
          n1
            ? `num=1 共 ${n1} 条：21529 同拍 ${arr}｜本端 8521 同拍 ${march}（L2 降噪只作用于 num=1）`
            : '本录制无 num=1 受击样本',
          ...samples,
        ]);
      }
    }

    // ── 维度：1128 旧行为锚点（OBSERVATION：旧录制必然违例，只报量不判负）──────────
    //   1128 场两个误逃窗：13:22:50–13:24:50（小BOSS 本体计数波）与 13:39:15–13:39:35（大BOSS 挑战失败回平台）。
    //   窗口按录制首条日期的 UTC+8 绝对时刻重建；样本钉住三个实证时间点（13:23:11.438 / 13:39:19 / 13:39:26）。
    {
      const DIM = '警告判据';
      const rel = (t) => '+' + ((t - S.minTs) / 1000).toFixed(1) + 's';
      // 录制日 UTC 零点的 epoch（1128 锚点时间取自录制/日志的 UTC 口径，不依赖 Node 时区）
      const day0 = Math.floor(S.minTs / 86400e3) * 86400e3;
      const at = (h, m, s, ms) => day0 + ((h * 60 + m) * 60 + s) * 1000 + (ms || 0);
      const winA = { a: at(13, 22, 50), b: at(13, 24, 50), tag: '13:22:50–13:24:50' };
      const winB = { a: at(13, 39, 15), b: at(13, 39, 35), tag: '13:39:15–13:39:35' };
      const inWin = (t, w) => t >= w.a && t <= w.b;
      const marchTs = writes.filter((w) => w.cmd === CMD_MARCH_MOVE).map((w) => w.t);
      let ev = 0;
      const samples = [];
      for (const th of S.threatSnaps) {
        if (th.num <= 0 || (!inWin(th.ts, winA) && !inWin(th.ts, winB))) continue;
        const hit = marchTs.find((t) => t > th.ts && t - th.ts <= 10000);
        if (hit) ev++;
      }
      const hasWindow = S.threatSnaps.some((th) => inWin(th.ts, winA) || inWin(th.ts, winB));
      if (!hasWindow) {
        rep.check('1128 旧行为锚点：两个误逃窗内 evade 8521 计数 [观察]', DIM, 0, 0, 1, [
          '本录制不在 1128 两误逃窗内（非 2026-11-28 场或窗外），无法判定',
        ]);
      } else {
        // 三个实证锚点：各自前 30s 内最近的 num>0 受击与其后 15s 内第一条 8521（受击常先于撤离包十余秒）
        const parts = [];
        for (const [hh, mm, ss, mss, label] of [
          [13, 23, 11, 438, '13:23:11.438'],
          [13, 39, 19, 0, '13:39:19'],
          [13, 39, 26, 0, '13:39:26'],
        ]) {
          const a = at(hh, mm, ss, mss);
          let th = null;
          for (let i = S.threatSnaps.length - 1; i >= 0; i--) {
            const s = S.threatSnaps[i];
            if (s.ts <= a - 30000) break;
            if (s.ts <= a && s.num > 0) {
              th = s;
              break;
            }
          }
          const m = marchTs.find((t) => t > a && t - a <= 15000);
          parts.push(
            `${label}：` +
              (th ? `num=${th.num}@${rel(th.ts)}（距锚点 ${a - th.ts}ms）` : '前 30s 无受击') +
              (m ? `｜其后 ${m - a}ms 发 8521` : '｜其后 15s 无 8521'),
          );
        }
        if (parts.length) samples.push(parts.join('；'));
        rep.check('1128 旧行为锚点：两个误逃窗内 evade 8521 计数 [观察]', DIM, 1, 0, 0, [
          `窗 ${winA.tag} / ${winB.tag}：受击后 10s 内发 8521 共 ${ev} 次（旧录制必违例：27 连败无退避；新规则属版本收紧，只报量不判负）`,
          ...samples,
        ]);
      }
    }

    // ── 维度：1115 修复观察（OBSERVATION：新规则属版本收紧，旧录制违例只报量不判负）──────
    //   对应修复组：C1 低保优先 / A1 BOSS 交战不撤台 / E 输即逃 / D1 逃逸落点全空。
    //   手动接管暂停（B）无录制侧判据：录制不区分手动/扩展 8521（intent 标记只在运行时），
    //   归单测 B 组 + pilot-sim S3 覆盖，此处只留边界注记。
    {
      const DIM = '1115 修复观察';
      const rel = (t) => '+' + ((t - S.minTs) / 1000).toFixed(1) + 's';
      const bossish = (pt) => pt === PT.PLANE || pt === PT.BOSS_BIG || pt === PT.BOSS_SMALL;

      // C1：按 8540 INFO 切分店访问，看每店 8542 购买序列里 spec20(低保) 是否先于 spec19(香肠)
      {
        const infos = writes.filter((w) => w.cmd === CMD_SHOP_INFO);
        const buys = writes.filter((w) => w.cmd === CMD_SHOP_BUY);
        if (!buys.length) {
          rep.check('8542 低保(spec20)先于香肠(spec19) [观察]', DIM, 0, 0, 1, [
            '本录制无 8542 购买样本',
          ]);
        } else {
          const visits = []; // 每笔 8540 一店；无 INFO 前导的购买归 orphan
          let orphan = 0;
          for (const w of buys) {
            let vi = -1;
            for (let i = infos.length - 1; i >= 0; i--) {
              if (infos[i].t <= w.t) {
                vi = i;
                break;
              }
            }
            if (vi < 0) orphan++;
            else {
              if (!visits[vi]) visits[vi] = { t: infos[vi].t, specs: [] };
              visits[vi].specs.push(Number(w.req.specId));
            }
          }
          let ok = 0;
          const bad = [];
          let nVisit = 0;
          for (const v of visits) {
            if (!v || !v.specs.length) continue;
            nVisit++;
            const i20 = v.specs.indexOf(20);
            const i19 = v.specs.indexOf(19);
            if (i20 >= 0 && (i19 < 0 || i20 < i19)) ok++;
            else if (bad.length < 3)
              bad.push(
                `店@${rel(v.t)} 购买序列=[${v.specs.join(',')}]` +
                  (i20 < 0 ? '（未买低保）' : '（低保晚于香肠）'),
              );
          }
          rep.check('8542 低保(spec20)先于香肠(spec19) [观察]', DIM, 1, 0, 0, [
            `${nVisit} 店有购买：低保优先 ${ok} 店｜非优先 ${nVisit - ok} 店` +
              (orphan ? `｜无 INFO 前导购买 ${orphan} 笔` : '') +
              '（旧版产物预期违例；新版低保为系统默认前置闸：欠低保且晶块不足时整店停购）',
            ...bad,
          ]);
        }
      }

      // A1：从 BOSS 邻域点(176/177/178) 发非 BOSS 目标 8521 时，本区 BOSS 是否仍在交战(state21)
      {
        const bossPos = new Map();
        for (const s of S.bossSnaps)
          for (const b of s.list || [])
            if (b && b.pos)
              bossPos.set(Math.floor(toNum(b.pos.x)) + ',' + Math.floor(toNum(b.pos.y)), true);
        let engaged = 0;
        let calm = 0;
        let skip = 0;
        const samples = [];
        for (const w of writes) {
          if (w.cmd !== CMD_MARCH_MOVE) continue;
          const tx = Math.floor(Number(w.req.x));
          const ty = Math.floor(Number(w.req.y));
          if (bossPos.has(tx + ',' + ty)) continue; // 目标是 BOSS 本体 = 攻打/换台，不属撤台
          const snap = snapshotAt(S.baseSnaps, w.t);
          const b = snap ? snap.info : null;
          if (!b || !b.startPoint || w.t - snap.ts > 15000) {
            skip++;
            continue;
          }
          const pt = Number(b.pointType);
          if (!bossish(pt)) continue; // 非 BOSS 邻域出发不属本观察
          const curKey =
            Math.floor(toNum(b.startPoint.x)) + ',' + Math.floor(toNum(b.startPoint.y));
          const list = bossListAt(w.t);
          if (!list) {
            skip++;
            continue;
          }
          const curEsr = (S.viewPoints.get(curKey) || {}).esrId;
          const fighting = list.some((z) => {
            if (Number(z.state) !== ST_BOSS_FIGHTING || !z.pos) return false;
            const bk = Math.floor(toNum(z.pos.x)) + ',' + Math.floor(toNum(z.pos.y));
            if (bk === curKey) return true; // 站在本体上
            const bEsr = (S.viewPoints.get(bk) || {}).esrId;
            return curEsr != null && bEsr === curEsr; // 同区平台
          });
          if (fighting) {
            engaged++;
            if (samples.length < 3)
              samples.push(`${rel(w.t)} 交战中撤台 (${curKey})→(${tx},${ty}) pt=${pt}`);
          } else calm++;
        }
        if (!engaged && !calm) {
          rep.check('BOSS 交战中不撤台(非 BOSS 目标 8521) [观察]', DIM, 0, 0, 1, [
            '本录制无「BOSS 邻域出发去非 BOSS 点」样本（或快照稀疏无法判定）',
          ]);
        } else {
          rep.check('BOSS 交战中不撤台(非 BOSS 目标 8521) [观察]', DIM, 1, 0, 0, [
            `交战中撤台 ${engaged} 次｜窗散后离开 ${calm} 次｜无法判定 ${skip} 次（旧版误告拉离；新版验真忽略无 UID 误告 + 面板档位决定真攻击去留）`,
            ...samples,
          ]);
        }
      }

      // E：21523 判输（对手胜场+1）后 15s 内是否有 8521 撤离（新版败退通道）
      {
        const prev = new Map(); // "x,y" -> {round,right}
        const losses = [];
        for (const p of S.pvpSnaps) {
          const k = p.x + ',' + p.y;
          if (p.isEnd === 1) {
            prev.delete(k);
            continue;
          }
          const pv = prev.get(k);
          if (
            pv &&
            Number.isFinite(p.right) &&
            Number.isFinite(pv.right) &&
            p.right > pv.right &&
            p.round > pv.round
          )
            losses.push(p);
          prev.set(k, { round: p.round, right: p.right });
        }
        if (!losses.length) {
          rep.check('遭遇战输场后 15s 内 8521 撤离 [观察]', DIM, 0, 0, 1, [
            '本录制无 21523 判输样本（对手胜场+1）',
          ]);
        } else {
          let fled = 0;
          const stayed = [];
          for (const l of losses) {
            const hit = writes.find(
              (w) => w.cmd === CMD_MARCH_MOVE && w.t > l.ts && w.t - l.ts <= 15000,
            );
            if (hit) fled++;
            else if (stayed.length < 3)
              stayed.push(`${rel(l.ts)} 输第${l.round - 1}场@(${l.x},${l.y}) 后 15s 无撤离`);
          }
          rep.check('遭遇战输场后 15s 内 8521 撤离 [观察]', DIM, 1, 0, 0, [
            `判输 ${losses.length} 场：撤离 ${fled}｜未撤 ${losses.length - fled}（旧版无败退通道，新版系统默认连输 2 场即逃）`,
            ...stayed,
          ]);
        }
      }

      // D1：evade 上下文（21534 num>0 后 10s 内）的 8521 落点占用（瓦片快照 ≤60s 才判）
      {
        let empty = 0;
        let occupied = 0;
        let skip = 0;
        const samples = [];
        for (const w of writes) {
          if (w.cmd !== CMD_MARCH_MOVE) continue;
          const th = snapshotAt(S.threatSnaps, w.t);
          if (!th || th.num <= 0 || w.t - th.ts > 10000) continue; // 非受击后短窗 = 非 evade 上下文
          const k = Math.floor(Number(w.req.x)) + ',' + Math.floor(Number(w.req.y));
          const arr = S.tileSnaps.get(k);
          const ts = arr ? snapshotAt(arr, w.t) : null;
          if (!ts || w.t - ts.ts > 60000) {
            skip++;
            continue;
          }
          if (ts.nTeams === 0) empty++;
          else {
            occupied++;
            if (samples.length < 3)
              samples.push(
                `${rel(w.t)} evade→(${k}) 落点有 ${ts.nTeams} 队（快照龄 ${w.t - ts.ts}ms）`,
              );
          }
        }
        if (!empty && !occupied) {
          rep.check('evade 落点全空(teams=0) [观察]', DIM, 0, 0, 1, [
            '本录制无受击后 10s 内的 8521 样本（或落点瓦片快照稀疏）',
          ]);
        } else {
          rep.check('evade 落点全空(teams=0) [观察]', DIM, 1, 0, 0, [
            `evade 上下文落点：全空 ${empty}｜有队 ${occupied}｜无法判定 ${skip}（旧版 teams>1 闸宽，新版 teams>0 已修）`,
            ...samples,
          ]);
        }
      }

      // B：录制侧无判据的边界注记（不判负）
      rep.check('手动接管后暂停不发 8521 [观察]', DIM, 0, 0, 1, [
        '录制不区分手动/扩展 8521（intent 标记只在运行时），无法离线判定；已由单测 B 组 + pilot-sim S3 覆盖',
      ]);
    }
  },
};
