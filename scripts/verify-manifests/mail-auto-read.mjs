/**
 * 邮件自动已读 feat · 录制仿真对拍 Manifest。
 *
 * 与 secret-realm.mjs / radar-task.mjs 同层：只声明本 feat 的协议号与判据，读录制、二分回溯、
 * 三态报告、退出码全交给 scripts/replay/。协议号一律 import feat 的 constants.js（单一真相源），
 * 不手抄字面量。
 *
 * 运行：node scripts/replay/run.mjs --manifest mail-auto-read [录制...] [--verbose]
 *
 * 录制实证（feat 只调原生方法，线上报文由 NMailModel 发出）：
 *   - 14179309129759/dashcam-rec-20261028T211606-查看邮件.ndjson：
 *       936 {group:5} → 应答 {rewardResult:{}, mailIds:"[]"} → 同毫秒 938 {}；
 *       938 应答含 1..7 总量、1_unread..7_unread、all_unread（组 6 仍余 14，人工只点了组 5）。
 *   - 11981629951662/dashcam-rec-20261107T005129-印石-我的日常.ndjson：
 *       逐组 936 {group:1/2/3/6}，每笔后 1ms 内必有 938；组 2/3 的 rewardResult 分别带
 *       honor 2600 / gold 100（整组已读顺带领奖）；组 3 第二次 936 的前置 938 已是 0/0，
 *       属原生手点的冗余写 —— 故「来源闸」只作 SOFT/观察，不判负。
 *
 * 校验维度：
 *   D1 HARD  936 载荷形态：req 键 ⊆ {group, subGroups}，group ∈ 1..7 整数
 *   D2 HARD  936 通道恒 req:send（原生 V1 send，无 PB）
 *   D3 HARD  每笔有应答的 936 之后 2s 内出现 938 请求（NMailModel 内部刷新链；feat 依赖
 *            「写后本地缓存自动刷新」，这条塌了 feat 的进展判定就失效）
 *   D4 SOFT  936 前最近 938 的该组 unread/unreward>0（来源闸；原生有 0/0 冗余手点，只报不判负）
 *   D5 观察  末次 936 后最近 938 的 all_unread 是否归零（人工常只点部分组）
 *   另附 10264 推送样本量（唤醒源观察，载荷不解析）。
 *
 * dir 实测（写判据前已核对，避免不可达分支）：936/938 恒 dir='req:send' + 'resp'；
 *   10264 恒 'push'。应答配对按内核 respByReqTs（resp.rt === req.ts）；本族老 send 通道
 *   码在 raw.s（0=受理），故 D3 另行自持 resp936 视图，不依赖 header。
 */
import path from 'node:path';

import { scanNDJSON, snapshotAt } from '../replay/reader.mjs';
import {
  CMD_MAIL_READ_ALL,
  CMD_MAIL_UNREAD_COUNT,
  PUSH_SINGLE_MAIL,
} from '../../extension/src/feats/player/mail-auto-read/constants.js';

// ── 最小桩化浏览器全局（engineMods 动态 import feat 本体时需要；判据函数体不触碰）────
globalThis.window = globalThis.window || {
  addEventListener() {},
  removeEventListener() {},
  location: { href: '' },
  document: {},
};
globalThis.document = globalThis.document || {
  createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
  head: { appendChild() {} },
  body: { appendChild() {} },
  addEventListener() {},
  querySelector: () => null,
};
globalThis.chrome = globalThis.chrome || {
  runtime: { id: 'test', sendMessage() {}, getURL: (s) => s, onMessage: { addListener() {} } },
};
// core 链里的 session 等模块在 import 期挂常驻 interval：只对测试 harness 的定时器 unref
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => {
  const h = realSetInterval(fn, ms, ...rest);
  if (h && typeof h.unref === 'function') h.unref();
  return h;
};

/** @type {number} 936 应答后 938 刷新链的容忍窗（毫秒）：实测同毫秒~1ms 内发出 */
const REFRESH_WINDOW_MS = 2000;

export default {
  id: 'mail-auto-read',
  featDir: 'extension/src/feats/player/mail-auto-read',
  defaultRecs: [
    'dashcam/store/rec/14179309129759/dashcam-rec-20261028T211606-查看邮件.ndjson',
    'dashcam/store/rec/11981629951662/dashcam-rec-20261107T005129-印石-我的日常.ndjson',
  ],
  engineMods: {
    // 协议字典 / 原生桥 / 选组纯函数与单测导出面在册
    'constants.js': [
      'CMD_MAIL_READ_ALL',
      'CMD_MAIL_UNREAD_COUNT',
      'PUSH_SINGLE_MAIL',
      'MAIL_GROUPS',
    ],
    'api.js': ['mailBridge'],
    'index.js': ['planGroups', 'scanOnce', 'installForTest', 'resetForTest'],
  },

  // ── 单遍扫录制：抽 936 写、936/938 应答、938 请求时刻、10264 推送 ──────────────
  async buildScan(recPath) {
    /** @type {Array<{t:number, cmd:number, dir:string, body:object}>} 936 写动作（自带写视图） */
    const readAllWrites = [];
    /** @type {Map<number,{ts:number, s:number|null, data:object|null}>} 936 应答（reqTs → 应答） */
    const resp936 = new Map();
    /** @type {Array<{ts:number}>} 938 请求发出时刻（D3 时序判据用） */
    const unreadReqs = [];
    /** @type {Array<{ts:number, d:object}>} 938 应答（权威计数快照，D4/D5 回溯用） */
    const unreadResp = [];
    /** @type {Array<{ts:number, mailType:number}>} 10264 新邮件推送（只记类型，不解析语义） */
    const pushes = [];

    const { writes, respByReqTs, total, parseErr, minTs, maxTs, dirCounts } = await scanNDJSON(
      recPath,
      {
        isWrite: (e) => e.cmd === CMD_MAIL_READ_ALL,
        onEntry: (e) => {
          if (e.cmd === CMD_MAIL_READ_ALL) {
            if (e.dir.startsWith('req')) {
              // 自带写视图：老 send 通道体即 entry.body（不取内核 w.req 的 raw.data 优先序）
              readAllWrites.push({ t: e.ts, cmd: e.cmd, dir: e.dir, body: e.body || {} });
            } else if (e.dir === 'resp' && e.rt) {
              const s = e.raw && e.raw.s != null ? Number(e.raw.s) : null;
              resp936.set(e.rt, { ts: e.ts, s: s, data: e.body || null });
            }
            return;
          }
          if (e.cmd === CMD_MAIL_UNREAD_COUNT) {
            if (e.dir.startsWith('req')) unreadReqs.push({ ts: e.ts });
            else if (e.dir === 'resp') unreadResp.push({ ts: e.ts, d: e.body || {} });
            return;
          }
          if (e.dir === 'push' && e.cmd === PUSH_SINGLE_MAIL) {
            const d = e.body || {};
            pushes.push({ ts: e.ts, mailType: Number(d.mailType) || 0 });
          }
        },
      },
    );

    const byTs = (a, b) => a.ts - b.ts;
    readAllWrites.sort((a, b) => a.t - b.t);
    unreadReqs.sort(byTs);
    unreadResp.sort(byTs);
    pushes.sort(byTs);

    let pairedResp = 0;
    for (const w of readAllWrites) if (resp936.has(w.t) || respByReqTs.has(w.t)) pairedResp++;

    return {
      recPath,
      total,
      parseErr,
      minTs,
      maxTs,
      dirCounts,
      writes,
      readAllWrites,
      resp936,
      unreadReqs,
      unreadResp,
      pushes,
      pairedResp,
      uid: path.basename(path.dirname(recPath)),
    };
  },

  // ── 一致性体检 ────────────────────────────────────────────────────────
  runVerify(S, rep) {
    const { readAllWrites, resp936, unreadReqs, unreadResp, pushes } = S;

    // ── D1 HARD：936 载荷形态（键集 ⊆ {group,subGroups}，group ∈ 1..7 整数）──────────
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const fails = [];
      const notes = [];
      let subGroupWrites = 0;
      for (const w of readAllWrites) {
        const body = w.body || {};
        const keys = Object.keys(body).sort();
        const extra = keys.filter((k) => k !== 'group' && k !== 'subGroups');
        const g = Number(body.group);
        if (body.subGroups != null) subGroupWrites++;
        if (extra.length === 0 && Number.isInteger(g) && g >= 1 && g <= 7) pass++;
        else {
          fail++;
          if (fails.length < 3)
            fails.push(
              '936 req 体非法: keys=' + keys.join(',') + ' group=' + JSON.stringify(body.group),
            );
        }
      }
      // 本 feat 不传 subGroups（= 整组，含筛选子组）；原生筛选读才会带——只作观察，不判负
      if (subGroupWrites) {
        skip += subGroupWrites;
        notes.push(subGroupWrites + ' 笔带 subGroups（原生筛选口径；feat 恒整组，不判负）');
      }
      notes.push('本 feat 走原生 markReadedAllShowType(group, cb)，恒不带 subGroups');
      rep.check(
        '936 载荷 {group:1..7}（键集 ⊆ {group,subGroups}）',
        '数据格式',
        pass,
        fail,
        skip,
        fails.concat(notes),
      );
    }

    // ── D2 HARD：936 恒走 req:send 通道（原生 V1 send，无 PB）────────────────────
    {
      let pass = 0;
      let fail = 0;
      const fails = [];
      for (const w of readAllWrites) {
        if (w.dir === 'req:send') pass++;
        else {
          fail++;
          if (fails.length < 3) fails.push('936 走了非 send 通道: ' + w.dir);
        }
      }
      rep.check('936 通道恒 req:send', '数据格式', pass, fail, 0, fails);
    }

    // ── D3 HARD：每笔有应答的 936 后 2s 内必有 938 请求（原生写后刷新链）──────────
    // feat 依此「936 回调返回时本地 mailGroupMap 已被 938 回写」，才敢零额外发包复读判进展。
    // 无应答的 936（超时/频控）记无法判定，不判负。
    {
      let pass = 0;
      let fail = 0;
      let skip = 0;
      const fails = [];
      for (const w of readAllWrites) {
        if (!resp936.has(w.t)) {
          skip++;
          if (fails.length < 3) fails.push('936 group=' + w.body.group + ' 无应答（采样局限）');
          continue;
        }
        const hit = unreadReqs.some((r) => r.ts >= w.t && r.ts <= w.t + REFRESH_WINDOW_MS);
        if (hit) pass++;
        else {
          fail++;
          if (fails.length < 3)
            fails.push(
              '936 group=' +
                w.body.group +
                ' @' +
                w.t +
                ' 之后 ' +
                REFRESH_WINDOW_MS +
                'ms 内无 938',
            );
        }
      }
      rep.check(
        '936 应答后 2s 内必有 938（写后本地缓存自动刷新）',
        '时序契约',
        pass,
        fail,
        skip,
        fails,
      );
    }

    // ── D4 SOFT：来源闸（936 前最近 938 的该组 unread/unreward>0）────────────────
    // 原生手点存在 0/0 冗余写（rec2 组 3 二次），故只报样本量，不判负。
    {
      let pass = 0;
      let soft = 0;
      const notes = [];
      for (const w of readAllWrites) {
        const snap = snapshotAt(unreadResp, w.t);
        if (!snap) {
          soft++;
          if (notes.length < 3)
            notes.push('936 group=' + w.body.group + ' 前无 938 快照（录制起点前）');
          continue;
        }
        const g = w.body.group;
        const unread = Number((snap.d || {})[g + '_unread']) || 0;
        const unreward = Number((snap.d || {})[g + '_unreward']) || 0;
        if (unread > 0 || unreward > 0) pass++;
        else {
          soft++;
          if (notes.length < 3)
            notes.push(
              '936 group=' + g + ' 前最近 938 已是 ' + unread + '/' + unreward + '（原生冗余手点）',
            );
        }
      }
      notes.push(
        '来源闸样本 ' +
          pass +
          ' 命中 / ' +
          soft +
          ' 未命中（SOFT：原生允许 0/0 手点，feat 自身 0/0 不发）',
      );
      rep.check('936 前最近 938 该组 unread/unreward>0', '来源闸（软）', pass, 0, soft, notes);
    }

    // ── D5 观察：末次 936 后最近 938 的 all_unread 是否归零（人工常只点部分组）──────
    {
      const last = readAllWrites.length ? readAllWrites[readAllWrites.length - 1] : null;
      let tail = null;
      if (last) for (const r of unreadResp) if (r.ts >= last.t) tail = r;
      if (!last || !tail) {
        rep.check('末次 936 后 all_unread 归零', '前向完备（观察）', 0, 0, 1, [
          last ? '末次 936 后无 938 应答（采样局限）' : '本场无 936 写动作',
        ]);
      } else {
        const all = Number((tail.d || {}).all_unread) || 0;
        rep.check(
          '末次 936 后 all_unread 归零',
          '前向完备（观察）',
          all === 0 ? 1 : 0,
          0,
          all === 0 ? 0 : 1,
          [
            '末次 936（group=' +
              last.body.group +
              '）后最近 938 的 all_unread=' +
              all +
              (all === 0 ? '（全组已清）' : '（人工只点了部分组，观察不判负）'),
          ],
        );
      }
    }

    // ── 观察：10264 推送样本量（唤醒源；feat 不解析载荷）────────────────────────
    {
      const types = new Map();
      for (const p of pushes) types.set(p.mailType, (types.get(p.mailType) || 0) + 1);
      rep.check(
        '10264 新邮件推送样本量',
        '唤醒源（观察）',
        pushes.length ? 1 : 0,
        0,
        pushes.length ? 0 : 1,
        [
          '10264 共 ' +
            pushes.length +
            ' 条' +
            (pushes.length
              ? '；mailType 分布 ' +
                [...types.entries()]
                  .sort((a, b) => a[0] - b[0])
                  .map(([k, v]) => k + '×' + v)
                  .join(' ')
              : '（本场无新邮件到达）'),
        ],
      );
    }

    // ── 观察：936 应答配对率（老 send 通道按 raw.s 配对；脱机采样局限）──────────────
    {
      const paired = S.pairedResp;
      const totalW = readAllWrites.length;
      rep.check('936 写动作应答配对率', '时序观察', paired, 0, totalW - paired, [
        '配对 ' + paired + '/' + totalW + '（本族老 send 通道，脱机采样局限，不判负）',
      ]);
    }
  },
};
