/**
 * 异能秘境 · 组队协议（TES/V1 94xx）录制对拍 Manifest。
 *
 * 运行：node scripts/replay/run.mjs --manifest secret-realm-team [录制...] [--verbose]
 *
 * 协议号来源：运行时由 `api.js teamProtocols()` 经 `getV1RequestReplaceId` 从
 *   NRequestIdV2/NResponseIdV2 逻辑名解析（constants.js 无静态常量），此处按录制实证值
 *   固定；逻辑名映射见 api.js teamProtocols()（建队/队信息/列表/申请/申请列表/审批/
 *   PAB_TEAM_MARCH 主通道 + 21512/21513/21511 三类队伍推送）。
 *
 * 校验维度（只读录制，不跑 feat）：
 *   建队链   9474 空载荷且成功应答，建队者=本人，之后 9479 的 teamId 与权威 team.id 一致
 *   审批     9480 载荷恰 {uid,op}，Int64 三形态，op∈{1,2}；接受(1)的 uid 必须在同拍前
 *            最近的 9479 apply[] 快照里（真值回查，不空集即通过）
 *   派兵     9487 走主通道 req:send，marchList 1~3 槽，槽字段投影与 team.js
 *            teamMarchPayload 一致（8 键、armyList 元素 {pos,armyId,armyNum}）
 *   踢人     9481 载荷 {uid}，uid 须在发包时刻前的成员快照（21512 全量/21513 变更）
 *   节奏观察 9479 轮询间隔与推送覆盖（真人操作节奏，OBSERVATION 不判负）
 *
 * 分级：HARD 违例进退码；样本缺失（如队员模式无 9478）记 skip 不判负。
 */
import path from 'node:path';
import { scanNDJSON, snapshotAt } from '../replay/reader.mjs';
import { toNum, isInt64Obj } from '../replay/int64.mjs';

// 组队协议实证值（运行时解析口径见 api.js teamProtocols 的 NRequestIdV2/NResponseIdV2 映射）
const CMD = {
  CREATE: 9474,
  INFO: 9475,
  APPLY_LIST: 9479,
  APPROVE: 9480,
  KICK: 9481,
  MARCH: 9487,
};
const PUSH = {
  APPLY_CHANGE: 21511,
  TEAM_CHANGE: 21512,
  MEMBER_CHANGE: 21513,
};
const WRITE_CMDS = new Set(Object.values(CMD));

/** 9487 单槽键集（team.js teamMarchPayload 投影的线上字段） */
const MARCH_KEYS = [
  'armyList',
  'armyListNew',
  'extraArmy',
  'formation',
  'formationV2',
  'heroList',
  'marchType',
  'trapList',
];
const ARMY_KEYS = ['armyId', 'armyNum', 'pos'];
const MARCH_TYPE = 172;

const keySet = (o) =>
  Object.keys(o || {})
    .sort()
    .join(',');

export default {
  id: 'secret-realm-team',
  featDir: 'extension/src/feats/activity/secret-realm',
  defaultRecs: [
    // 最完整：建队 1 + 审批 6 接受/3 拒绝 + 三槽派兵 1 + 21511/21512/21513 推送
    'dashcam/store/rec/14179309129759/dashcam-rec-20261004T193038-异能秘境-我是队长-组队.ndjson',
    // 短链路对照：建队 1 + 审批 1 + 三槽派兵 1 + 踢人(9481) 1
    'dashcam/store/rec/14179309129759/dashcam-rec-20261011T193958-异能秘境-队长组队.ndjson',
  ],
  engineMods: {
    'team.js': ['TeamEngine'],
    'api.js': ['secretRealm'],
  },

  async buildScan(recPath) {
    const selfUid = path.basename(path.dirname(recPath));
    const applySnaps = []; // {ts, list:[{uid,...}]} 9479 resp
    const teamSnaps = []; // {ts, team} 9474/9475 resp 与 21512 push
    const memberSnaps = []; // {ts, uids:number[]} 21512 全量 / 21513 单变更
    const createResps = []; // {ts, s, team} 9474 resp 原体（按序取 req 之后第一条）
    const writeViews = []; // {t, dir, cmd, body} req 侧组队写视图（通道方向判据用）
    const pushCounts = new Map();

    const S = await scanNDJSON(recPath, {
      isWrite: (e) => e.dir.startsWith('req') && WRITE_CMDS.has(e.cmd),
      onEntry(e, _acc) {
        if (e.dir.startsWith('req') && WRITE_CMDS.has(e.cmd)) {
          writeViews.push({ t: e.ts, dir: e.dir, cmd: e.cmd, body: e.body || {} });
        }
        if (e.dir === 'resp' && e.cmd === CMD.APPLY_LIST) {
          const list = (e.body && e.body.apply) || [];
          applySnaps.push({ ts: e.ts, list });
        }
        if (e.dir === 'resp' && (e.cmd === CMD.INFO || e.cmd === CMD.CREATE)) {
          const team = e.body && e.body.team;
          if (team) teamSnaps.push({ ts: e.ts, team });
          if (e.cmd === CMD.CREATE) {
            createResps.push({
              ts: e.ts,
              s: e.header ? Number(e.header.s) : null,
              team: team || null,
            });
          }
        }
        if (e.dir === 'push') {
          pushCounts.set(e.cmd, (pushCounts.get(e.cmd) || 0) + 1);
          if (e.cmd === PUSH.TEAM_CHANGE) {
            const team = e.body && e.body.team;
            if (team) teamSnaps.push({ ts: e.ts, team });
            const members = (team && team.member) || [];
            memberSnaps.push({ ts: e.ts, uids: members.map((m) => toNum(m && m.uid)) });
          }
          if (e.cmd === PUSH.MEMBER_CHANGE) {
            const m = e.body && e.body.member;
            if (m) memberSnaps.push({ ts: e.ts, uids: [toNum(m.uid)] });
          }
        }
      },
    });

    const byTs = (a, b) => a.ts - b.ts;
    applySnaps.sort(byTs);
    teamSnaps.sort(byTs);
    memberSnaps.sort(byTs);
    createResps.sort(byTs);
    writeViews.sort((a, b) => a.t - b.t);
    let pairedResp = 0;
    for (const w of S.writes) if (S.respByReqTs.has(w.t)) pairedResp++;

    return {
      ...S,
      pairedResp,
      selfUid,
      applySnaps,
      teamSnaps,
      memberSnaps,
      createResps,
      writeViews,
      pushCounts,
      respOf: (t) => S.respByReqTs.get(t) || null,
    };
  },

  runVerify(S, rep) {
    const pick = (cmd) => S.writeViews.filter((w) => w.cmd === cmd);
    const snapTeam = (t) => snapshotAt(S.teamSnaps, t);

    // ── 建队链：9474 空载荷 + 成功应答 + 建队者=本人 + 9479.teamId 与权威 team.id 一致 ──
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const fails = [];
      for (const w of pick(CMD.CREATE)) {
        const r = S.respOf(w.t);
        const cr = S.createResps.find((x) => x.ts >= w.t) || null;
        const team = (cr && cr.team) || null;
        if (!r || !cr) {
          skip++;
          continue;
        }
        let ok = keySet(w.body) === '' && r.s === 0 && cr.s === 0 && !!team;
        if (ok && toNum(team.uid) !== Number(S.selfUid)) ok = false;
        if (ok) pass++;
        else {
          fail++;
          if (fails.length < 3)
            fails.push(
              `t=${w.t} keys=[${keySet(w.body)}] s=${r.s} team=${team ? '有' : '无'}` +
                (team ? ` leader=${toNum(team.uid)}` : ''),
            );
        }
      }
      // 建队后的查询必须落在同一权威 teamId 上（重建队伍换 id 时以最近快照为准）
      let linkPass = 0;
      let linkFail = 0;
      let linkSkip = 0;
      const linkFails = [];
      for (const w of pick(CMD.APPLY_LIST)) {
        const idOk = keySet(w.body) === 'teamId' && isInt64Obj(w.body.teamId);
        const snap = snapTeam(w.t);
        if (!idOk) {
          linkFail++;
          if (linkFails.length < 3) linkFails.push(`t=${w.t} keys=[${keySet(w.body)}]`);
          continue;
        }
        if (!snap) {
          linkSkip++;
          continue;
        }
        if (toNum(w.body.teamId) === toNum(snap.team.id)) linkPass++;
        else {
          linkFail++;
          if (linkFails.length < 3)
            linkFails.push(`t=${w.t} teamId=${toNum(w.body.teamId)} 权威=${toNum(snap.team.id)}`);
        }
      }
      if (pass || fail)
        rep.check('9474 建队：空载荷+成功应答+建队者本人', '建队链', pass, fail, skip, fails);
      rep.check(
        '9479 查询 teamId 与权威 team.id 一致',
        '建队链',
        linkPass,
        linkFail,
        linkSkip,
        linkFails,
      );
    }

    // ── 队信息：9475 空载荷 ──
    {
      let pass = 0;
      let fail = 0;
      const fails = [];
      for (const w of pick(CMD.INFO)) {
        if (keySet(w.body) === '') pass++;
        else {
          fail++;
          if (fails.length < 3) fails.push(`t=${w.t} keys=[${keySet(w.body)}]`);
        }
      }
      if (pass || fail) rep.check('9475 队信息：空载荷', '队信息', pass, fail, 0, fails);
    }

    // ── 审批：9480 载荷 {uid,op}；接受的 uid 须在同拍前最近 apply[] 真值里 ──
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const fails = [];
      for (const w of pick(CMD.APPROVE)) {
        const body = w.body || {};
        const shapeOk =
          keySet(body) === 'op,uid' && isInt64Obj(body.uid) && [1, 2].includes(Number(body.op));
        if (!shapeOk) {
          fail++;
          if (fails.length < 3) fails.push(`t=${w.t} keys=[${keySet(body)}] op=${body.op}`);
          continue;
        }
        if (Number(body.op) !== 1) {
          // 拒绝也须有形状，但其 uid 可能已被同拍内移除，不强制回查
          pass++;
          continue;
        }
        const snap = snapshotAt(S.applySnaps, w.t);
        const list = (snap && snap.list) || [];
        if (!list.length) {
          skip++; // 发包前没有非空申请快照（录制稀疏），无法判定
          continue;
        }
        if (list.some((a) => a && toNum(a.uid) === toNum(body.uid))) pass++;
        else {
          fail++;
          if (fails.length < 3) fails.push(`t=${w.t} 接受 uid=${toNum(body.uid)} 不在最近 apply[]`);
        }
      }
      if (pass || fail)
        rep.check('9480 审批：载荷形状 + 接受对象在申请列表', '审批', pass, fail, skip, fails);
    }

    // ── 派兵：9487 主通道 + marchList 槽投影 ──
    {
      let pass = 0;
      let fail = 0;
      const fails = [];
      for (const w of pick(CMD.MARCH)) {
        const list = w.body && w.body.marchList;
        const dirOk = w.dir === 'req:send';
        const listOk = Array.isArray(list) && list.length >= 1 && list.length <= 3;
        let ok = dirOk && listOk && keySet(w.body) === 'marchList';
        if (ok) {
          for (const m of list) {
            if (keySet(m) !== MARCH_KEYS.join(',')) {
              ok = false;
              break;
            }
            if (Number(m.marchType) !== MARCH_TYPE) {
              ok = false;
              break;
            }
            const armies = [...(m.armyList || []), ...(m.armyListNew || [])];
            if (!armies.length || armies.some((a) => keySet(a) !== ARMY_KEYS.join(','))) {
              ok = false;
              break;
            }
            if (!Array.isArray(m.heroList) || !Array.isArray(m.trapList)) {
              ok = false;
              break;
            }
            if (
              m.extraArmy != null &&
              !(
                Number.isFinite(Number(m.extraArmy.armyId)) &&
                Number.isFinite(Number(m.extraArmy.armyNum))
              )
            ) {
              ok = false;
              break;
            }
          }
        }
        const r = S.respOf(w.t);
        if (ok && r && r.s !== 0) ok = false;
        if (ok) pass++;
        else {
          fail++;
          if (fails.length < 3)
            fails.push(
              `t=${w.t} dir=${w.dir} slots=${list ? list.length : 'n/a'} keys=[${keySet(w.body)}]`,
            );
        }
      }
      if (pass || fail) rep.check('9487 派兵：主通道 + 三槽投影字段', '派兵', pass, fail, 0, fails);
    }

    // ── 踢人：9481 {uid}，uid 须在发包前成员快照 ──
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const fails = [];
      for (const w of pick(CMD.KICK)) {
        const body = w.body || {};
        if (keySet(body) !== 'uid' || !isInt64Obj(body.uid)) {
          fail++;
          if (fails.length < 3) fails.push(`t=${w.t} keys=[${keySet(body)}]`);
          continue;
        }
        const snap = snapshotAt(S.memberSnaps, w.t);
        if (!snap) {
          skip++;
          continue;
        }
        if (snap.uids.some((u) => u === toNum(body.uid))) pass++;
        else {
          fail++;
          if (fails.length < 3) fails.push(`t=${w.t} 踢 uid=${toNum(body.uid)} 不在成员快照`);
        }
      }
      if (pass || fail)
        rep.check('9481 踢人：载荷 {uid} + 成员真值', '踢人', pass, fail, skip, fails);
    }

    // ── 节奏观察：9479 轮询间隔（真人操作节奏，仅观察不判负） ──
    {
      const ts = pick(CMD.APPLY_LIST)
        .map((w) => w.t)
        .sort((a, b) => a - b);
      const gaps = [];
      for (let i = 1; i < ts.length; i++) gaps.push((ts[i] - ts[i - 1]) / 1000);
      if (gaps.length) {
        const med = gaps.slice().sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
        rep.check('9479 轮询间隔（真人操作，仅观察）', '节奏观察', gaps.length, 0, 0, [
          `中位 ${med.toFixed(1)}s`,
          `最短 ${Math.min(...gaps).toFixed(1)}s`,
          `最长 ${Math.max(...gaps).toFixed(1)}s`,
        ]);
      }
    }

    // ── 推送覆盖（缺失只观察，不判负） ──
    {
      const wants = [PUSH.APPLY_CHANGE, PUSH.TEAM_CHANGE, PUSH.MEMBER_CHANGE];
      const got = wants.filter((c) => (S.pushCounts.get(c) || 0) > 0);
      rep.check(
        '队伍推送覆盖 21511/21512/21513',
        '推送观察',
        got.length,
        0,
        wants.length - got.length,
        wants.map((c) => `${c}×${S.pushCounts.get(c) || 0}`),
      );
    }
  },
};
