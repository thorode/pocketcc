/**
 * 英雄招募（heroRecruit）feat · 录制仿真对拍 Manifest。
 *
 * 与 quick-repair / radar-task 同层：只声明本 feat 的协议号、现场态与闸门规则；
 * 读录制、应答配对、报告打印、退出码全交给 scripts/replay/ 内核。
 *
 * 运行：node scripts/replay/run.mjs --manifest hero-recruit [录制...] [--verbose]
 *      npm run verify:hero-recruit
 *
 * 校验维度（真人录制对齐 feat 同一份协议字典）：
 *   D1 写请求载荷逐键形态（HARD）：862 req = {extractId,num:1,useDiamond:false,isFree:true,useHaveNum:false}
 *      且 extractId ∈ 支持池 {1,2,4}；逐键核对录制，杜绝误发钻石/连抽/非支持池。
 *   D2 发送通道（HARD）：861/862 req 的 dir 恒 = 'req:send'（V1 旧 JSON 链路，对齐 feat net.send 直发）
 *   D3 861 免费态可读（HARD）：861 应答体直含 hero1FreeTodayNum / hero2FreeEndTime / heroSkillFreeEndTime
 *      三键（feat 判据的输入源）；缺全部即判负。
 *   D4 862 应答 rewards（观察）：每笔 862 应答体含 rewards 数组即「服务器已受理并回报奖励」，
 *      否则视作业务拒绝（如「今日无可领」）；录制里 3 笔全部成功→ rewards×3。（V1 应答无 header.s，不据此判负）
 *   D5 池覆盖（观察）：本录制实领到的 extractId 集，验证普通(1)/高级(2)/技能研究(4) 三池均被覆盖（用户诉求）。
 *   D6 领取时机复核（观察·SOFT）：对 extractId∈{1,2}，回溯「该笔之前最近一次 861 快照」，
 *      用与 feat 同构的可领判据（now≈请求 ts/1000）复核是否确有免费；技能(4) 的每日上限来自 DATACONFIG(20009)、
 *      录制不含→无法判定。只报量级不判负（客户端 ms 与服务端秒有漂移，且真人可能在同快照上多点一次）。
 *
 * 判据分级纪律（对齐 replay-conformance 技能）：退出码只对 HARD 严格；时机/应答/覆盖是 feat 策略或采样局限，
 *   真人未必逐笔对齐，降为观察（fail 恒 0、走 skip/samples），避免以「真人手动节奏」冒充 HARD 违例。
 *
 * 协议字典来源：CMD_/EXTRACT_ 协议号就近收编 feat 的 constants.js（纯常量模块，可直 import），
 *   判据不另起炉灶；本 manifest 内的可领判据是 feat index.js 规则的对拍镜像（含 now=ts/1000 近似，已注明）。
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanNDJSON } from '../replay/reader.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// 协议字典：与 feat 共用同一份 constants.js（纯常量模块可直 import）
const C = await import(
  pathToFileURL(path.join(ROOT, 'extension/src/feats/player/hero-recruit/constants.js')).href
);
const CMD_HERO_GET_DATA = C.CMD_HERO_GET_DATA; // 861
const CMD_HERO_RECRUIT = C.CMD_HERO_RECRUIT; // 862
const EXTRACT_NORMAL = C.EXTRACT_NORMAL; // 1
const EXTRACT_ADVANCED = C.EXTRACT_ADVANCED; // 2
const EXTRACT_SKILL = C.EXTRACT_SKILL; // 4
const SUPPORTED_EXTRACTS = new Set(C.SUPPORTED_EXTRACTS); // {1,2,4}

/** 862 req 期望键集（排序） */
const EXPECT_KEYS = ['extractId', 'isFree', 'num', 'useDiamond', 'useHaveNum'];

/** V1 旧 JSON 链路：feat 直走 net.send，故 861/862 的 req 线上 dir 恒为 'req:send' */
const reqDirCensus = (dir) => dir === 'req:send';

/** 载荷键集（排序） */
function keysOf(o) {
  return Object.keys(o || {}).sort();
}

/**
 * 可领判据镜像（与 feat index.js 同源，now=客户端秒近似）：
 *   普通=剩余次数>0 且免费时刻已过；高级=hero2FreeEndTime 落在过去（epoch 秒，>0）；技能=已用<上限（上限不可得→交调用方判无法判定）。
 * @param {number} extractId 池号
 * @param {object} snap 861 应答体
 * @param {number} nowSec 秒
 * @returns {boolean|null} null=不可判定（技能缺上限）
 */
function readyAt(extractId, snap, nowSec) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  if (!snap) return null;
  if (extractId === EXTRACT_NORMAL)
    return n(snap.hero1FreeTodayNum) > 0 && n(snap.hero1FreeEndTime) < nowSec;
  if (extractId === EXTRACT_ADVANCED) {
    const v = n(snap.hero2FreeEndTime);
    return v > 0 && v < nowSec;
  }
  if (extractId === EXTRACT_SKILL) return null; // 上限来自 DATACONFIG(20009)，录制不含→无法判定
  return null;
}

export default {
  id: 'hero-recruit',
  defaultRecs: [
    // 真人三池各领一次（技能→高级→普通），全部 861 现读 + 862 免费单抽成功
    'dashcam/store/rec/11819197501063/dashcam-rec-20261204T181949-英雄招募.ndjson',
  ],

  // ── 现场态重建：单遍扫录制 ──────────────────────────────────────────────
  async buildScan(recPath) {
    /** 861 应答快照时间线：{ts, snap}（snap=data 本体） */
    const reads861 = [];
    /** 862 写视图：req 笔 {t,cmd,reqKeys,extractId,num,useDiamond,isFree,useHaveNum} */
    const claims = [];
    /** 862 应答笔：{t, hasRewards} */
    const resps862 = [];
    /** dir 普查（cmd|dir -> n），供通道判据 */
    const dirCensus = new Map();

    const { writes, respByReqTs, total, parseErr, minTs, maxTs, dirCounts } = await scanNDJSON(
      recPath,
      {
        isWrite: (e) => e.cmd === CMD_HERO_RECRUIT && String(e.dir).startsWith('req'),
        onEntry: (e) => {
          const cmd = e.cmd;
          const b = e.body;
          if (cmd === CMD_HERO_GET_DATA || cmd === CMD_HERO_RECRUIT) {
            const dk = cmd + '|' + e.dir;
            dirCensus.set(dk, (dirCensus.get(dk) || 0) + 1);
          }
          if (cmd === CMD_HERO_GET_DATA && e.dir === 'resp') {
            reads861.push({ ts: e.ts, snap: b && typeof b === 'object' ? b : null });
            return;
          }
          if (cmd === CMD_HERO_RECRUIT && String(e.dir).startsWith('req')) {
            const d = b && typeof b === 'object' ? b : {};
            claims.push({
              t: e.ts,
              cmd,
              reqKeys: keysOf(d),
              extractId: d.extractId != null ? Number(d.extractId) : null,
              num: d.num != null ? Number(d.num) : null,
              useDiamond: d.useDiamond,
              isFree: d.isFree,
              useHaveNum: d.useHaveNum,
            });
            return;
          }
          if (cmd === CMD_HERO_RECRUIT && e.dir === 'resp') {
            resps862.push({
              t: e.ts,
              hasRewards: !!(b && typeof b === 'object' && Array.isArray(b.rewards)),
            });
          }
        },
      },
    );

    reads861.sort((a, b) => a.ts - b.ts);
    claims.sort((a, b) => a.t - b.t);
    return {
      writes,
      respByReqTs,
      total,
      parseErr,
      minTs,
      maxTs,
      dirCounts,
      pairedResp: resps862.length,
      reads861,
      claims,
      resps862,
      dirCensus,
    };
  },

  // ── 判据 ──────────────────────────────────────────────────────────────
  runVerify(S, rep) {
    const D1 = '写请求载荷逐键形态';
    const D2 = '发送通道';
    const D3 = '861 免费态可读';
    const D4 = '862 应答 rewards（观察）';
    const D5 = '池覆盖（观察）';
    const D6 = '领取时机复核（观察·SOFT）';

    // D1 862 写请求逐键形态（HARD）
    {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const w of S.claims) {
        const keyOk =
          w.reqKeys.length === EXPECT_KEYS.length &&
          w.reqKeys.every((k, i) => k === EXPECT_KEYS[i]);
        if (!keyOk) {
          fail++;
          samples.push(`ts=${w.t} req={${w.reqKeys.join(',')}} 期望={${EXPECT_KEYS.join(',')}}`);
          continue;
        }
        if (!SUPPORTED_EXTRACTS.has(w.extractId)) {
          fail++;
          samples.push(
            `ts=${w.t} extractId=${w.extractId} 不在支持池 {${[...SUPPORTED_EXTRACTS].join(',')}}`,
          );
          continue;
        }
        if (w.num !== 1 || w.useDiamond !== false || w.isFree !== true || w.useHaveNum !== false) {
          fail++;
          samples.push(
            `ts=${w.t} extractId=${w.extractId} 非「免费单抽」形态 num=${w.num} useDiamond=${w.useDiamond} isFree=${w.isFree} useHaveNum=${w.useHaveNum}`,
          );
          continue;
        }
        pass++;
      }
      if (!S.claims.length) rep.check('本场无 862 写样本，不判定载荷形态', D1, 0, 0, 1, []);
      else
        rep.check(
          '862 req={extractId,num:1,useDiamond:false,isFree:true,useHaveNum:false} 且 extractId∈{1,2,4}',
          D1,
          pass,
          fail,
          0,
          samples,
        );
    }

    // D2 861/862 req 通道恒为 req:send（V1）
    {
      let pass = 0;
      let fail = 0;
      const samples = [];
      for (const [dk, n] of S.dirCensus) {
        const i = dk.indexOf('|');
        const cmd = Number(dk.slice(0, i));
        const dir = dk.slice(i + 1);
        if (!dir.startsWith('req:')) continue;
        if (cmd !== CMD_HERO_GET_DATA && cmd !== CMD_HERO_RECRUIT) continue;
        if (reqDirCensus(dir)) pass += n;
        else {
          fail += n;
          samples.push(`cmd=${cmd} dir=${dir} ≠ req:send（feat net.send 直发，通道漂移需查）`);
        }
      }
      if (pass + fail === 0) rep.check('无 861/862 req 样本，不判定通道', D2, 0, 0, 1, []);
      else rep.check('本族 req 通道恒为 req:send（V1 旧 JSON）', D2, pass, fail, 0, samples);
    }

    // D3 861 应答免费态键齐全（HARD）
    {
      if (!S.reads861.length) {
        rep.check('本场无 861 读样本，免费态不可判定', D3, 0, 1, 0, [
          '未捕获任何 861 应答：feat 无从判免费（录制窗口可能未含 861，或改版换号）',
        ]);
      } else {
        const last = S.reads861[S.reads861.length - 1].snap || {};
        const need = ['hero1FreeTodayNum', 'hero2FreeEndTime', 'heroSkillFreeEndTime'];
        const missing = need.filter((k) => !(k in last));
        const ok = missing.length === 0;
        rep.check(
          `861 应答含判据三键${ok ? '' : '，缺：' + missing.join(',')}（末次读：剩余普通 ${last.hero1FreeTodayNum}｜高级到点 ${last.hero2FreeEndTime}｜技能已用 ${last.heroSkillFreeTodayNum}）`,
          D3,
          ok ? 1 : 0,
          ok ? 0 : 1,
          0,
          [],
        );
      }
    }

    // D4 862 应答 rewards（观察）
    {
      const withRewards = S.resps862.filter((x) => x.hasRewards).length;
      const rejected = S.resps862.length - withRewards;
      rep.check(
        `862 应答 ${S.resps862.length} 笔，回报 rewards ${withRewards}、业务拒绝/畸形 ${rejected}`,
        D4,
        withRewards,
        0,
        rejected,
        [
          'V1 应答无 header.s，rewards 数组存在即视为服务器受理；拒绝形态多为今日无可领的 lang key 串',
        ],
      );
    }

    // D5 池覆盖（观察）
    {
      const seen = new Set(S.claims.map((w) => w.extractId));
      const miss = [...SUPPORTED_EXTRACTS].filter((x) => !seen.has(x));
      rep.check(
        `实领 extractId 集=[${[...seen].sort((a, b) => a - b).join(',')}]${miss.length ? '，未覆盖 ' + miss.join(',') : '，三池全覆盖'}`,
        D5,
        seen.size,
        0,
        miss.length,
        [
          '1=普通 2=高级 4=技能研究；v1 仅这三池，PK/优先池（9/200/…）不在范围，缺覆盖属手动未点或当日无免费，不判负',
        ],
      );
    }

    // D6 领取时机复核（观察·SOFT）
    {
      let judged = 0;
      let mismatch = 0;
      let unknown = 0;
      const samples = [];
      for (const w of S.claims) {
        if (w.extractId === EXTRACT_SKILL) {
          unknown++;
          continue;
        }
        const nowSec = Math.floor(w.t / 1000);
        const snap = [...S.reads861].reverse().find((r) => r.ts <= w.t);
        const ready = snap ? readyAt(w.extractId, snap.snap, nowSec) : null;
        if (ready == null) {
          unknown++;
          continue;
        }
        judged++;
        if (!ready) {
          mismatch++;
          samples.push(
            `ts=${w.t} extractId=${w.extractId} 在最近 861 快照上判不可领（客户端秒${nowSec}，可能手动重复点/时序漂移，不判负）`,
          );
        }
      }
      if (!judged && !unknown) {
        rep.check('无可判时机的 862 写样本', D6, 0, 0, 1, []);
      } else {
        rep.check(
          `可复核时机 ${judged} 笔，时机不符 ${mismatch}、无法判定(技能缺上限/无前置 861) ${unknown}`,
          D6,
          0,
          0,
          judged + unknown,
          samples.length ? samples : ['now 取请求 ts/1000 近似；与服务端秒存在漂移，仅作量级参考'],
        );
      }
    }
  },
};
