/**
 * 异能兽培育 feat · 录制仿真对拍 Manifest（同意申请 / 19999 红点唤醒 / 一槽一单首次建基线）。
 *
 * 与 secret-realm / mail-auto-read 同层：只声明本 feat 的协议号、现场态与闸门规则，
 * 读录制、二分回溯、三态报告、退出码全交给 scripts/replay/。协议号一律 import feat 的
 * constants.js（单一真相源），不手抄字面量。
 *
 * 运行：node scripts/replay/run.mjs --manifest beast-breed [录制...] [--verbose]
 *
 * 校验维度（真人录制对齐 feat 同一份协议字典）：
 *   1581/1582 载荷与来源（HARD）：1581 req 恒 {uid,id,agree=true} 走 sendPBV2、uid/id 必须来自
 *     前序最近 1582 待处理申请行；1582 req 走 sendPBV2 且体为空；1582 apply 行含 uid/id/allianceTag。
 *   1581 应答回写（HARD）：成功应答 info 必闭合（ownerUid=我 / breedingStatus=1 / main 有 id /
 *     other.uid,id == 申请 uid,id）——这正是 feat applyHomeInfo(ret.data.info) 的消费面。
 *   WAIT 闸门与一槽一单（HARD）：同意前自家最后已知状态必为 WAIT（BREEDING/REWARD 不得再发 1581）；
 *     同场多次同意时，两次成功之间必先观察到自家回到 WAIT（一槽多轮承接）。
 *   入站同意与每日配额（HARD）：成功同意前后 breedingTodayCnt 不变（入站不计每日次数）。
 *   19999 红点推送与唤醒源（HARD/观察）：载荷 {redPointList:[{key,num}]}；每次同意前最近一次
 *     key=10 红点 num>0（入站申请信号存在）；成功同意后 key=10 归零；旧版录制信号→同意间隔仅观察。
 *   10132 快照与 1584 领取（HARD）：10132 breedData 字段齐全（snapshotBreedData 消费面）；
 *     1584 领取请求体 {uid} 且走 sendPBV2。
 *
 * 实测口径（写判据前已探针核对，避免不可达分支）：
 *   - 本族 resp 录制行的 data 是扁平业务体 {uid,id,agree,info}（无 data.header），状态码在
 *     raw.pbAckV2.header.s（raw.s 同值），故本 manifest 自取 rawStatus 并自建 req↔resp 配对
 *     （resp.rt 偶有 1ms 偏差，精确配对失败时回退到同 cmd 最近前序请求 ≤10s）。
 *   - 10132/19999 push 的 data 即业务体（{info,...,breedingTodayCnt} / {redPointList}），dir='push'。
 *   - 自家状态时间线 = 10132 info（ownerUid=我）∪ 1581 成功应答 info；首段录制若起始时无
 *     10132 快照，则 WAIT 闸门/配额判据记 skip（无法判定），绝不空集冒充通过。
 */
import path from 'node:path';
import { scanNDJSON, snapshotAt } from '../replay/reader.mjs';
import { toNum, isInt64Obj, isRidString } from '../replay/int64.mjs';
import {
  CMD_MAIN_SET,
  CMD_OTHER_APPLY,
  CMD_OTHER_APPLY_OP,
  CMD_OTHER_APPLY_LIST,
  CMD_BREEDING_BORN,
  CMD_BREEDING_HELP,
  CMD_HELP_BORN_REWARD,
  PUSH_BREEDING_CHANGE,
  PUSH_RED_POINT_CHANGE,
} from '../../extension/src/feats/player/beast-breed/constants.js';

/** BeastBreedType（运行时枚举，feat index.js 同值）：WAIT=0 / BREEDING=1 / REWARD=2 */
const BREED_WAIT = 0;
const BREED_BREEDING = 1;
/** PBEnumRedPointKey_ENIGMA_BEAST_APPLY（协议红点 key，feat index.js 同值）：别人对我家的待处理申请 */
const RED_POINT_KEY_APPLY = 10;
/** feat 会发出的写/读协议动作（用于写动作分布统计） */
const WRITE_CMDS = new Set([
  CMD_MAIN_SET,
  CMD_OTHER_APPLY,
  CMD_OTHER_APPLY_OP,
  CMD_BREEDING_BORN,
  CMD_BREEDING_HELP,
  CMD_HELP_BORN_REWARD,
]);

/**
 * 按键名升序拼串（逐键一致的判据表达成字符串相等，样本可直接肉眼比对）。
 * @param {object} o 载荷
 * @returns {string}
 */
function keysOf(o) {
  return o && typeof o === 'object' ? Object.keys(o).sort().join('|') : '';
}

/**
 * 本族 resp 状态码在 raw.pbAckV2.header.s（备用 raw.s / entry.header.s）。
 * @param {object} e reader entry
 * @returns {number|null}
 */
function rawStatus(e) {
  const h = e.raw && e.raw.pbAckV2 && e.raw.pbAckV2.header;
  if (h && h.s != null) return Number(h.s);
  if (e.raw && e.raw.s != null) return Number(e.raw.s);
  if (e.header && e.header.s != null) return Number(e.header.s);
  return null;
}

/** 兽 id 是否可转数值（Int64 三形态之一） */
function idLike(v) {
  return (isInt64Obj(v) || isRidString(v) || typeof v === 'number') && Number.isFinite(toNum(v));
}

/** 兽 id 同值比较：Int64 对象按位比，其余走 toNum */
function sameId(a, b) {
  if (isInt64Obj(a) && isInt64Obj(b)) {
    return String(a._low) === String(b._low) && String(a._high) === String(b._high);
  }
  const na = toNum(a);
  const nb = toNum(b);
  return Number.isFinite(na) && Number.isFinite(nb) && na === nb;
}

export default {
  id: 'beast-breed',
  featDir: 'extension/src/feats/player/beast-breed',
  defaultRecs: [
    // 12-06：19999 key=10=1 远早于旧版轮询取到 1582 申请（信号存在性的主样本）+ 单次同意
    'dashcam/store/rec/11981629951662/dashcam-rec-20261206T005053-我的日常.ndjson',
    // 12-07：小样本单次同意，录制开始时已存在待处理申请（19999 信号不在本段 → 记 skip 的边界样本）
    'dashcam/store/rec/11981629951662/dashcam-rec-20261207T215943-我的日常.ndjson',
    // 12-08：10132 自家 REWARD→1584→WAIT→19999 key=10=1→1582 申请→1581 同意 完整链路
    'dashcam/store/rec/11981629951662/dashcam-rec-20261208T032956-我的日常.ndjson',
    // 12-09：同场两次入站同意（中间经历 BREEDING→REWARD→领奖→WAIT 复位），一槽多轮承接主样本
    'dashcam/store/rec/11981629951662/dashcam-rec-20261209T051436-我的日常.ndjson',
  ],
  engineMods: {
    'constants.js': [
      'CMD_OTHER_APPLY_OP',
      'CMD_OTHER_APPLY_LIST',
      'CMD_BREEDING_BORN',
      'PUSH_BREEDING_CHANGE',
      'PUSH_RED_POINT_CHANGE',
    ],
  },

  // ── 现场态重建：单遍扫录制，收集 1581/1582/1584 写读、10132 状态时间线、19999 红点 ──
  async buildScan(recPath) {
    const uid = path.basename(path.dirname(recPath));
    /** 10132 自家/全场 breedData 快照时间线：{ts, mine, dataKeys, infoKeys, status, btc, …} */
    const home10132 = [];
    /** 自家状态时间线（排序后供 snapshotAt）：{ts, source, status}，来源=10132(ownerUid=我) / 1581 成功 info */
    const homeTimeline = [];
    /** 19999 红点推送：{ts, dir, items:[{key,num}], k10:[num…]} */
    const redPoints = [];
    /** 19999 形态异常记录（ts + 原因） */
    const redPointBad = [];
    /** 1582 请求：{ts, dir, bodyKeys} */
    const applyListReqs = [];
    /** 1582 应答快照：{ts, count, applyOk, rows:[{uid, keys, idLike, idRaw}]} */
    const applyListSnaps = [];
    /** 1581 请求（应答合并进同一条）：{ts, dir, bodyKeys, uid, idRaw, agree, resp} */
    const applyReqs = [];
    /** 1584 请求（应答合并进同一条）：{ts, dir, bodyKeys, uid, resp} */
    const claimReqs = [];
    /** 尚未配到应答的请求队列：cmd -> rec[]（按到达顺序） */
    const pending = new Map();
    let paired = 0;

    const track = (cmd, rec) => {
      if (!pending.has(cmd)) pending.set(cmd, []);
      pending.get(cmd).push(rec);
    };
    const attach = (cmd, e) => {
      const arr = pending.get(cmd) || [];
      let idx = -1;
      if (e.rt) idx = arr.findIndex((r) => r.ts === e.rt);
      if (idx < 0) {
        // 实测 12-07 的 1581 应答 rt 比 req.ts 晚 1ms：精确配对失败时回退最近前序请求（≤10s）
        for (let i = arr.length - 1; i >= 0; i--) {
          if (arr[i].ts <= e.ts && e.ts - arr[i].ts <= 10000) {
            idx = i;
            break;
          }
        }
      }
      if (idx < 0) return null;
      paired++;
      return arr.splice(idx, 1)[0];
    };

    const { writes, total, parseErr, minTs, maxTs, dirCounts } = await scanNDJSON(recPath, {
      isWrite: (e) => e.dir.startsWith('req') && WRITE_CMDS.has(e.cmd),
      respPairs: false,
      onEntry: (e) => {
        if (e.cmd === CMD_OTHER_APPLY_OP) {
          if (e.dir.startsWith('req')) {
            const b = e.body || {};
            const rec = {
              ts: e.ts,
              dir: e.dir,
              bodyKeys: keysOf(b),
              uid: String(b.uid || ''),
              idRaw: b.id,
              agree: b.agree,
              resp: null,
            };
            applyReqs.push(rec);
            track(CMD_OTHER_APPLY_OP, rec);
          } else if (e.dir === 'resp') {
            const status = rawStatus(e);
            const body = e.body || {};
            const rec = attach(CMD_OTHER_APPLY_OP, e);
            if (rec) rec.resp = { ts: e.ts, status, body };
            // 1581 成功应答 info 即 feat applyHomeInfo 的回写源：进入自家状态时间线
            if (status === 0 && body.info && typeof body.info === 'object') {
              const owner = String(body.info.ownerUid || '');
              if (!owner || owner === uid) {
                homeTimeline.push({
                  ts: e.ts,
                  source: '1581resp',
                  status: body.info.breedingStatus | 0,
                });
              }
            }
          }
          return;
        }
        if (e.cmd === CMD_OTHER_APPLY_LIST) {
          if (e.dir.startsWith('req')) {
            const rec = { ts: e.ts, dir: e.dir, bodyKeys: keysOf(e.body || {}) };
            applyListReqs.push(rec);
            track(CMD_OTHER_APPLY_LIST, rec);
          } else if (e.dir === 'resp') {
            const body = e.body || {};
            const applyOk = Array.isArray(body.apply);
            const rows = applyOk ? body.apply : [];
            applyListSnaps.push({
              ts: e.ts,
              applyOk,
              rows: rows.map((a) => ({
                uid: String((a && a.uid) || ''),
                keys: keysOf(a),
                idLike: idLike(a && a.id),
                idRaw: a && a.id,
              })),
            });
            const rec = attach(CMD_OTHER_APPLY_LIST, e);
            if (rec) rec.resp = { ts: e.ts, status: rawStatus(e) };
          }
          return;
        }
        if (e.cmd === PUSH_BREEDING_CHANGE) {
          const d = e.body || {};
          const inf = d.info && typeof d.info === 'object' ? d.info : null;
          const rec = {
            ts: e.ts,
            dir: e.dir,
            dataKeys: keysOf(d),
            infoKeys: inf ? keysOf(inf) : '',
            ownerUid: inf ? String(inf.ownerUid || '') : '',
            status: inf ? inf.breedingStatus | 0 : null,
            endTimeSec: inf ? inf.breedingEndTimeSec : undefined,
            btc: Number(d.breedingTodayCnt),
            buyMax: Number(d.breedingBuyMaxCnt),
            helpCnt: Number(d.breedingTodayHelpCnt),
            helpBornRewardCnt: Number(d.helpBornRewardCnt),
          };
          rec.mine = !!inf && (!rec.ownerUid || rec.ownerUid === uid);
          home10132.push(rec);
          if (rec.mine) {
            homeTimeline.push({ ts: e.ts, source: '10132', status: rec.status, btc: rec.btc });
          }
          return;
        }
        if (e.cmd === PUSH_RED_POINT_CHANGE) {
          const d = e.body || {};
          if (!Array.isArray(d.redPointList)) {
            redPointBad.push('ts=' + e.ts + ' 缺 redPointList 数组');
            return;
          }
          const items = [];
          for (const p of d.redPointList) {
            if (
              !p ||
              typeof p !== 'object' ||
              !Number.isFinite(Number(p.key)) ||
              !Number.isFinite(Number(p.num))
            ) {
              redPointBad.push('ts=' + e.ts + ' redPointList 行形态异常=' + JSON.stringify(p));
            } else {
              items.push({ key: Number(p.key), num: Number(p.num) });
            }
          }
          redPoints.push({
            ts: e.ts,
            dir: e.dir,
            items,
            k10: items.filter((p) => p.key === RED_POINT_KEY_APPLY).map((p) => p.num),
          });
          return;
        }
        if (e.cmd === CMD_BREEDING_BORN) {
          if (e.dir.startsWith('req')) {
            const b = e.body || {};
            const rec = {
              ts: e.ts,
              dir: e.dir,
              bodyKeys: keysOf(b),
              uid: String(b.uid || ''),
              resp: null,
            };
            claimReqs.push(rec);
            track(CMD_BREEDING_BORN, rec);
          } else if (e.dir === 'resp') {
            const rec = attach(CMD_BREEDING_BORN, e);
            if (rec) rec.resp = { ts: e.ts, status: rawStatus(e) };
          }
        }
      },
    });

    home10132.sort((a, b) => a.ts - b.ts);
    homeTimeline.sort((a, b) => a.ts - b.ts);
    redPoints.sort((a, b) => a.ts - b.ts);
    applyListReqs.sort((a, b) => a.ts - b.ts);
    applyListSnaps.sort((a, b) => a.ts - b.ts);
    applyReqs.sort((a, b) => a.ts - b.ts);
    claimReqs.sort((a, b) => a.ts - b.ts);

    return {
      writes,
      total,
      parseErr,
      minTs,
      maxTs,
      dirCounts,
      pairedResp: paired,
      uid,
      home10132,
      homeTimeline,
      redPoints,
      redPointBad,
      applyListReqs,
      applyListSnaps,
      applyReqs,
      claimReqs,
    };
  },

  // ── 判据 ──────────────────────────────────────────────────────────────
  runVerify(S, rep) {
    const D1 = '1581/1582 载荷与来源（HARD）';
    const D2 = '1581 应答回写（HARD）';
    const D3 = 'WAIT 闸门与一槽一单（HARD）';
    const D4 = '入站同意与每日配额（HARD）';
    const D5 = '19999 红点推送与唤醒源';
    const D6 = '10132 快照与 1584 领取（HARD）';

    const reqs = S.applyReqs;
    const successes = reqs.filter((r) => r.resp && r.resp.status === 0);

    // D1a 1581 请求体逐键形态
    if (!reqs.length) {
      rep.check('本场无 1581 同意请求，不判定', D1, 0, 0, 1, []);
    } else {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const r of reqs) {
        const bad = [];
        if (r.dir !== 'req:sendPBV2') bad.push('通道=' + r.dir);
        if (r.bodyKeys !== 'agree|id|uid') bad.push('body 键=' + r.bodyKeys);
        if (!r.uid) bad.push('uid 空');
        if (r.agree !== true) bad.push('agree=' + r.agree);
        if (!idLike(r.idRaw)) bad.push('id 形态异常=' + JSON.stringify(r.idRaw));
        if (bad.length) {
          fail++;
          if (samples.length < 6) samples.push('ts=' + r.ts + ' ' + [...new Set(bad)].join('；'));
        } else pass++;
      }
      rep.check(
        '1581 请求体 {uid,id,agree=true} 逐键形态且走 sendPBV2',
        D1,
        pass,
        fail,
        0,
        samples,
      );
    }

    // D1b 1581 同意的对象必来自前序最近一份 1582 待处理申请列表
    if (!reqs.length) {
      rep.check('本场无 1581 同意请求，不判定', D1, 0, 0, 1, []);
    } else {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const samples = [];
      for (const r of reqs) {
        const snap = snapshotAt(S.applyListSnaps, r.ts);
        if (!snap) {
          skip++; // 本场首份 1582 快照在同意之后（录制起始边界）：无从判定
          continue;
        }
        const hit = snap.rows.some((row) => row.uid === r.uid && sameId(row.idRaw, r.idRaw));
        if (hit) pass++;
        else {
          fail++;
          if (samples.length < 6) {
            samples.push(
              'ts=' +
                r.ts +
                ' uid=' +
                r.uid +
                ' 不在前序 1582 申请行（' +
                snap.rows.length +
                ' 行）',
            );
          }
        }
      }
      rep.check(
        '1581 同意的 uid/id 必来自前序最近 1582 待处理申请列表',
        D1,
        pass,
        fail,
        skip,
        samples,
      );
    }

    // D1c 1582 请求通道与空体
    if (!S.applyListReqs.length) {
      rep.check('本场无 1582 读请求，不判定', D1, 0, 0, 1, []);
    } else {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const r of S.applyListReqs) {
        const bad = [];
        if (r.dir !== 'req:sendPBV2') bad.push('通道=' + r.dir);
        if (r.bodyKeys !== '') bad.push('body 键=' + r.bodyKeys);
        if (bad.length) {
          fail++;
          if (samples.length < 6) samples.push('ts=' + r.ts + ' ' + [...new Set(bad)].join('；'));
        } else pass++;
      }
      rep.check('1582 请求恒走 sendPBV2 且体为空对象', D1, pass, fail, 0, samples);
    }

    // D1d 1582 应答 apply 行形态（feat agreeApplies 只消费 uid/id/allianceTag）
    {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const snap of S.applyListSnaps) {
        if (!snap.applyOk) {
          fail++;
          if (samples.length < 6) samples.push('ts=' + snap.ts + ' 缺 apply 数组');
          continue;
        }
        for (const row of snap.rows) {
          const bad = [];
          if (!row.uid) bad.push('uid 空');
          const keys = String(row.keys || '').split('|');
          for (const k of ['uid', 'id', 'allianceTag']) if (!keys.includes(k)) bad.push('缺 ' + k);
          if (!row.idLike) bad.push('id 不可转 Int64=' + JSON.stringify(row.idRaw));
          if (bad.length) {
            fail++;
            if (samples.length < 6)
              samples.push('ts=' + snap.ts + ' ' + [...new Set(bad)].join('；'));
          } else pass++;
        }
      }
      if (pass + fail === 0) {
        rep.check('1582 应答 apply 行含 uid/id/allianceTag（无待处理申请行样本）', D1, 0, 0, 1, []);
      } else {
        rep.check(
          '1582 应答 apply 行含 uid/id/allianceTag 且 id 可转 Int64',
          D1,
          pass,
          fail,
          0,
          samples,
        );
      }
    }

    // D2 1581 成功应答 info 闭合（applyHomeInfo 消费面）
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const samples = [];
      for (const r of reqs) {
        if (!r.resp) {
          skip++; // 无应答（超时/录制截断）：无从判定
          continue;
        }
        if (r.resp.status !== 0) {
          skip++; // 非成功应答不触发 applyHomeInfo（拒绝交由服务器/下一拍）
          continue;
        }
        const body = r.resp.body || {};
        const info = body.info && typeof body.info === 'object' ? body.info : null;
        const bad = [];
        if (body.agree !== true) bad.push('agree=' + body.agree);
        if (String(body.uid || '') !== r.uid) bad.push('resp.uid=' + body.uid);
        if (!sameId(body.id, r.idRaw)) bad.push('resp.id 与申请 id 不一致');
        if (!info) bad.push('缺 info');
        else {
          if (String(info.ownerUid || '') !== S.uid) bad.push('info.ownerUid=' + info.ownerUid);
          if ((info.breedingStatus | 0) !== BREED_BREEDING) {
            bad.push('info.breedingStatus=' + info.breedingStatus);
          }
          if (!(Number(info.breedingEndTimeSec) > 0)) {
            bad.push('breedingEndTimeSec=' + info.breedingEndTimeSec);
          }
          if (!info.main || !info.main.id) bad.push('缺 info.main.id');
          if (!info.other) bad.push('缺 info.other');
          else {
            if (String(info.other.uid || '') !== r.uid) bad.push('other.uid=' + info.other.uid);
            if (!sameId(info.other.id, r.idRaw)) bad.push('other.id 与申请 id 不一致');
          }
        }
        if (bad.length) {
          fail++;
          if (samples.length < 6) samples.push('ts=' + r.ts + ' ' + [...new Set(bad)].join('；'));
        } else pass++;
      }
      if (pass + fail === 0 && skip > 0) {
        rep.check('本场无 1581 成功应答样本，回写不判定', D2, 0, 0, skip, []);
      } else {
        rep.check(
          '1581 成功应答 info 闭合（ownerUid=我 / BREEDING / main+other 对应申请 uid,id）',
          D2,
          pass,
          fail,
          skip,
          samples,
        );
      }
    }

    // D3a WAIT 闸门：同意前自家最后已知状态必为 WAIT
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const samples = [];
      for (const r of reqs) {
        const snap = snapshotAt(S.homeTimeline, r.ts);
        if (!snap) {
          skip++; // 录制起始于自家状态未知（此前无 10132/1581 回写）：无从判定
          continue;
        }
        if (snap.status === BREED_WAIT) pass++;
        else {
          fail++;
          if (samples.length < 6) {
            samples.push(
              'ts=' + r.ts + ' 同意前最后状态=' + snap.status + '（source=' + snap.source + '）',
            );
          }
        }
      }
      rep.check(
        '同意前自家最后已知状态必为 WAIT（10132/1581 回写时间线；BREEDING/REWARD 不得发 1581）',
        D3,
        pass,
        fail,
        skip,
        samples,
      );
    }

    // D3b 一槽一单：同场多次同意之间必先观察到自家回到 WAIT
    {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (let i = 1; i < successes.length; i++) {
        const prev = successes[i - 1];
        const cur = successes[i];
        const reset = S.homeTimeline.some(
          (ev) => ev.ts >= prev.resp.ts && ev.ts <= cur.ts && ev.status === BREED_WAIT,
        );
        if (reset) pass++;
        else {
          fail++;
          if (samples.length < 6) {
            samples.push('ts=' + prev.ts + '→' + cur.ts + ' 两次同意之间未见自家回到 WAIT');
          }
        }
      }
      if (pass + fail === 0) {
        rep.check('同一录制多次同意：两次成功之间必先观察 WAIT 复位（一槽多轮）', D3, 0, 0, 1, [
          '本场成功同意 ' + successes.length + ' 次，无二次承接样本',
        ]);
      } else {
        rep.check(
          '同一录制多次同意：两次成功之间必先观察 WAIT 复位（一槽多轮）',
          D3,
          pass,
          fail,
          0,
          samples,
        );
      }
    }

    // D4 入站同意不增加 breedingTodayCnt（入站无每日次数配额：breedingTodayCnt 只计我方出站被同意）
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const samples = [];
      const mine10132 = S.home10132.filter((h) => h.mine);
      for (const r of successes) {
        let before = null;
        for (const h of mine10132) {
          if (h.ts <= r.ts) before = h;
          else break;
        }
        let after = null;
        for (const h of mine10132) {
          if (h.ts >= r.ts && h.ts <= r.resp.ts + 5000) {
            after = h;
            break;
          }
        }
        if (!before || !after) {
          skip++; // 同意前后缺 10132 配额快照（边界）：无从判定
          continue;
        }
        if (before.btc === after.btc) pass++;
        else {
          fail++;
          if (samples.length < 6) {
            samples.push('ts=' + r.ts + ' breedingTodayCnt ' + before.btc + '→' + after.btc);
          }
        }
      }
      if (pass + fail === 0 && skip === 0) {
        rep.check('本场无 1581 成功同意样本，配额不判定', D4, 0, 0, 1, []);
      } else {
        rep.check(
          '成功同意前后 breedingTodayCnt 不变（入站同意不计每日次数）',
          D4,
          pass,
          fail,
          skip,
          samples,
        );
      }
    }

    // D5a 19999 推送载荷形态
    {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const p of S.redPoints) {
        if (p.dir !== 'push') {
          fail++;
          if (samples.length < 6) samples.push('ts=' + p.ts + ' dir=' + p.dir);
        } else pass++;
      }
      fail += S.redPointBad.length;
      for (const s of S.redPointBad) if (samples.length < 6) samples.push(s);
      if (pass + fail === 0) {
        rep.check('本场无 19999 推送样本，不判定', D5, 0, 0, 1, []);
      } else {
        rep.check('19999 推送载荷 {redPointList:[{key,num}]} 形态', D5, pass, fail, 0, samples);
      }
    }

    // D5b 每次同意前最近一次 key=10 红点 num>0（唤醒信号存在）；并观察旧版信号→同意间隔
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const samples = [];
      const gaps = [];
      for (const r of reqs) {
        const before = S.redPoints.filter((p) => p.ts < r.ts && p.k10.length > 0);
        if (!before.length) {
          skip++; // 录制开始前已存在申请（本段未见 key=10 推送）：边界样本记无法判定
          continue;
        }
        const last = before[before.length - 1];
        const lastVal = last.k10[last.k10.length - 1];
        if (lastVal > 0) {
          pass++;
          // 取最近一次归零后的首个 >0 推送作为信号起点，量级仅作观察
          let lastZeroIdx = -1;
          for (let i = 0; i < S.redPoints.length; i++) {
            const p = S.redPoints[i];
            if (p.ts >= r.ts) break;
            if (p.k10.some((v) => v === 0)) lastZeroIdx = i;
          }
          let signalTs = null;
          for (let i = lastZeroIdx + 1; i < S.redPoints.length; i++) {
            const p = S.redPoints[i];
            if (p.ts >= r.ts) break;
            if (p.k10.some((v) => v > 0)) {
              signalTs = p.ts;
              break;
            }
          }
          if (signalTs != null) gaps.push((r.ts - signalTs) / 1000);
        } else if (before.some((p) => p.k10.some((v) => v > 0))) {
          fail++;
          if (samples.length < 6) {
            samples.push(
              'ts=' + r.ts + ' 同意前最近一次 key=10 已为 0（更早曾 >0，疑丢推/时序异常）',
            );
          }
        } else skip++;
      }
      rep.check(
        '同意前最近一次 key=10 红点 num>0（入站申请唤醒信号存在）',
        D5,
        pass,
        fail,
        skip,
        samples,
      );
      if (!gaps.length) {
        rep.check('key=10>0 → 1581 同意间隔（旧版录制观察，不判负）', D5, 0, 0, 1, [
          '本场无可用信号样本',
        ]);
      } else {
        rep.check(
          'key=10>0 → 1581 同意间隔（旧版录制观察，不判负）',
          D5,
          gaps.length,
          0,
          0,
          gaps.map((s, i) => '样本' + (i + 1) + '=' + s.toFixed(1) + 's（旧版按拍轮询等待）'),
        );
      }
    }

    // D5c 成功同意后 key=10 归零（观察）
    {
      if (!successes.length) {
        rep.check('本场无 1581 成功同意样本，红点归零不判定', D5, 0, 0, 1, []);
      } else {
        let pass = 0;
        let skip = 0;
        const samples = [];
        for (const r of successes) {
          const reset = S.redPoints.find(
            (p) => p.ts >= r.ts && p.ts <= r.resp.ts + 5000 && p.k10.some((v) => v === 0),
          );
          if (reset) pass++;
          else {
            skip++;
            if (samples.length < 6)
              samples.push('ts=' + r.ts + ' 成功后 5s 内未见 key=10 归零推送');
          }
        }
        rep.check('同意成功后 key=10 红点归零推送（观察）', D5, pass, 0, skip, samples);
      }
    }

    // D6a 10132 breedData 字段齐全（snapshotBreedData 消费面）
    {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const h of S.home10132) {
        const bad = [];
        const keys = String(h.dataKeys || '').split('|');
        for (const k of [
          'info',
          'breedingTodayCnt',
          'breedingBuyMaxCnt',
          'breedingTodayHelpCnt',
          'helpBornRewardCnt',
        ]) {
          if (!keys.includes(k)) bad.push('缺 ' + k);
        }
        if (!h.infoKeys) bad.push('缺 info 对象');
        else {
          const ik = String(h.infoKeys).split('|');
          // 实测：WAIT 时 proto 省略 other 字段（snapshotBreedData 按无兽处理），BREEDING/REWARD 必带 other
          const needInfo = ['ownerUid', 'breedingStatus', 'breedingEndTimeSec', 'main', 'helpUid'];
          if (h.status !== BREED_WAIT) needInfo.push('other');
          for (const k of needInfo) {
            if (!ik.includes(k)) bad.push('info 缺 ' + k);
          }
        }
        if (!Number.isFinite(h.btc)) bad.push('breedingTodayCnt 非数');
        if (!Number.isFinite(h.buyMax)) bad.push('breedingBuyMaxCnt 非数');
        if (!Number.isFinite(h.helpCnt)) bad.push('breedingTodayHelpCnt 非数');
        if (!Number.isFinite(h.helpBornRewardCnt)) bad.push('helpBornRewardCnt 非数');
        if (!Number.isFinite(h.status)) bad.push('breedingStatus 非数');
        if (!(Number(h.endTimeSec) >= 0)) bad.push('breedingEndTimeSec=' + h.endTimeSec);
        if (bad.length) {
          fail++;
          if (samples.length < 6) samples.push('ts=' + h.ts + ' ' + [...new Set(bad)].join('；'));
        } else pass++;
      }
      if (!S.home10132.length) {
        rep.check('本场无 10132 推送样本，不判定', D6, 0, 0, 1, []);
      } else {
        rep.check(
          '10132 breedData 字段齐全（info+四配额；snapshotBreedData 消费面）',
          D6,
          pass,
          fail,
          0,
          samples,
        );
      }
    }

    // D6b 1584 领取请求体 {uid} 且走 sendPBV2
    if (!S.claimReqs.length) {
      rep.check('本场无 1584 领取请求，不判定', D6, 0, 0, 1, []);
    } else {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const r of S.claimReqs) {
        const bad = [];
        if (r.dir !== 'req:sendPBV2') bad.push('通道=' + r.dir);
        if (r.bodyKeys !== 'uid') bad.push('body 键=' + r.bodyKeys);
        if (!r.uid) bad.push('uid 空');
        if (bad.length) {
          fail++;
          if (samples.length < 6) samples.push('ts=' + r.ts + ' ' + [...new Set(bad)].join('；'));
        } else pass++;
      }
      rep.check('1584 领取请求体 {uid} 且走 sendPBV2', D6, pass, fail, 0, samples);
    }
  },
};
