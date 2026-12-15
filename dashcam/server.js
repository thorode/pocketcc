/**
 * dashcam 接收器 —— pocketcc 「行车记录仪」落盘端：双记录能力
 *
 * 纯 node:http，无三方依赖。接收扩展 background service worker 代发的 NDJSON，两类流两个端点：
 *
 * 1. POST /ingest —— 网络报文（会话制）：面板开→关为一次会话，带业务标签 note，按下方命名定稿。
 *   命名规范（一次会话 ≥ 一个文件；跨本地日自动分段；文件名统一带 dashcam-rec- 前缀）：
 *     store/rec/<uid>/dashcam-rec-<segStartLocal>[-<note>][-<slug>].ndjson
 *       <segStartLocal> 该段首条报文的本地紧凑时间 YYYYMMDDTHHMMSS（文件名日期 = 内容所属日）
 *       <note>        面板「本次标签」预填（可空，优先作主题词；保留原大小写/中文，仅净化路径字符）
 *       <slug>        自动派生：本段 cmd 统计去掉噪声与 GET_ 等前缀后的 top 请求名（无 note 时作主题）
 *     同目录另有 dashcam-rec-index.ndjson（每段一行）作为「行程表」，行内附 logRef 指向同时段日志段。
 *   落盘时序：进行中写 dashcam-rec-*.part（只 append）；x-done 或空闲超时后定稿——算 slug、改名、写索引。
 *   跨天分段：报文行内 ts 落入新的本地日时，先定稿当前段，再以该行 ts 开新段（同一会话 seg+1）；
 *     索引段 0 沿用原 sessionId，其后用 sessionId#N，分析侧按 index 把多段还原成一次会话。
 *   刷新续录：扩展刷新会带着原 sessionId/x-start 回来，命中活动会话即续写；若会话已定稿（空闲兜底已触发）
 *     或 server 重启过，则在 RESUME_WINDOW_MS 内重开最后一段文件继续 append（名字不变，索引覆盖同一行）。
 *
 * 2. POST /log —— 扩展日志（长期常开，无业务语义）：不分会话、不定稿、不建索引，
 *   按**天轮转直写**最终文件名（传统 logrotate 形态，崩溃不丢已写内容；文件名带 dashcam-log- 前缀）：
 *     store/log/<uid>/dashcam-log-<YYYYMMDD>[-NN].ndjson   行格式 {ts,lvl,mod,msg,n}（n=折叠重复计数）
 *   按行内 ts 归段；单段超 DASHCAM_LOG_MAXSEG 字节则滚到下一序号段（防失控刷屏把磁盘写满）。
 *   与报文会话的配对是**查询时软引用**（index 行 logRef 给目录+时间窗），不耦合生命周期。
 *
 * 启动：node server.js
 *   环境变量 DASHCAM_PORT 监听端口（默认 7391）· DASHCAM_OUT 落盘根目录（默认 <工程>/store）
 *   DASHCAM_LOG_MAXSEG 日志单段字节上限（默认 32MB）
 * 路由：GET / 健康检查 · POST /ingest（x-session/x-uid/x-start/x-note/x-done 头 + NDJSON body）
 *       POST /log（x-uid/x-run 头 + NDJSON body）
 * 安全：仅绑 127.0.0.1；uid/session/note 做文件名净化并强制剥离 .. 防目录穿越。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactJsonText } from '../extension/src/core/redact.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.DASHCAM_PORT) || 7391;
const HOST = '127.0.0.1';
const OUT = process.env.DASHCAM_OUT || path.join(__dirname, 'store');

const IDLE_FINALIZE_MS = 3 * 60 * 1000; // 空闲超此值即定稿（done 批丢失时的兜底）
const SWEEP_INTERVAL_MS = 30 * 1000;
const MAX_BODY = 32 * 1024 * 1024; // 单批 body 上限 32MB
const LOG_MAX_SEG = Number(process.env.DASHCAM_LOG_MAXSEG) || 32 * 1024 * 1024; // 日志单段字节保险丝
// 已定稿会话仍接受同 sessionId 续写的窗口（扩展刷新/短暂断流会带原会话身份回来）。
// 超窗即视为新录制：绝不能把隔夜的两段拼进同一文件。
const RESUME_WINDOW_MS = 10 * 60 * 1000;

// 存储分层与前缀（新规范）：报文 → store/rec/<uid>/dashcam-rec-*.ndjson；日志 → store/log/<uid>/dashcam-log-*.ndjson。
// 目录归类 + 文件名前缀双保险，任一侧 glob 都不会误吞另一侧；rec 侧机器索引固定名 dashcam-rec-index.ndjson。
const REC_SUB = 'rec';
const LOG_SUB = 'log';
const REC_PREFIX = 'dashcam-rec-';
const LOG_PREFIX = 'dashcam-log-';
const INDEX_NAME = 'dashcam-rec-index.ndjson';

// ── 自动 slug 启发式 ──────────────────────────────────────────────
// 噪声：高频纯轮询/心跳类命令名，派生主题时跳过（可按真机反馈增补）
const NOISE_NAMES = new Set([
  'HEART',
  'NO_QUEUE_HEART',
  'PING',
  'GET_WORLD_INFO',
  'GET_MIX_TERRITORY_INFO',
  'GET_TERRITORY_INFO',
  'GET_MARCH_TIME',
  'GET_BEHEMOTH_WORLD_INFO',
  'GET_PLAYER_POINT',
]);
// 名字前缀：作主题词时剥掉，更短更可读
const NAME_PREFIX_RE = /^(GET|REQ|CMD|C2S|SEND)_/;

fs.mkdirSync(OUT, { recursive: true });

/** @type {Map<string,object>} sessionId -> 活动会话状态（含当前段 .part 路径、段统计与索引键） */
const active = new Map();
/** @type {Map<string,Map<string,object>}> uid -> (sessionId -> 索引条目) */
const indexes = new Map();

// ── 工具函数 ──────────────────────────────────────────────────────
/**
 * 净化字符串作文件名/目录名：剥离除 [\w.\-] 外的所有字符（含 / \ 空字节），并强制去掉 ..。
 * @param {string} raw
 * @param {number} max 截断长度
 * @returns {string}
 */
function sanitize(raw, max) {
  const s = String(raw == null ? '' : raw)
    .replace(/\.\./g, '_')
    .replace(/[^\w.-]+/g, (m) => (m.includes(' ') || m === '_' ? '_' : ''))
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  return (s || '').slice(0, max || 120);
}

/**
 * 本地紧凑时间戳 YYYYMMDDTHHMMSS（用服务器本地时区，与浏览器录制机同时区）。
 * @param {number} ts 毫秒
 * @returns {string}
 */
function fmtLocal(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * fmtLocal 的逆运算：本地紧凑时间 → 毫秒（解析失败回 0）。
 * @param {string} s YYYYMMDDTHHMMSS
 * @returns {number}
 */
function parseLocal(s) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(String(s || ''));
  if (!m) return 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

/**
 * 本地日键 YYYYMMDD（与日志归天同口径）——跨天分段与日志配对都用它。
 * @param {number} ts 毫秒
 * @returns {string}
 */
function dayKey(ts) {
  return fmtLocal(ts).slice(0, 8);
}

/**
 * ts 合理区间闸门（2001–2100）：0/NaN/秒当毫秒都归 0（按当前段处理，不据此切日）。
 * @param {*} raw 行内 ts
 * @returns {number} 合法毫秒或 0
 */
function validTs(raw) {
  const t = Number(raw);
  return t > 978307200000 && t < 4102444800000 ? t : 0;
}

/**
 * 从一个命令名派生 slug 片段：剥噪声以外命令的前缀、转小写连字符。
 * @param {string} name
 * @returns {string}
 */
function slugPiece(name) {
  const stripped = name.replace(NAME_PREFIX_RE, '');
  return sanitize(stripped.toLowerCase(), 24).replace(/_/g, '-');
}

/**
 * 据 cmd 统计算自动主题词：取非噪声、按计数降序的 top 请求名，最多两段。
 * @param {Map<string,number>} nameCounts
 * @returns {string} '' 表示无合适主题
 */
function deriveSlug(nameCounts) {
  const ranked = [...nameCounts.entries()]
    .filter(([name]) => name && !NOISE_NAMES.has(name))
    .sort((a, b) => b[1] - a[1]);
  const pieces = [];
  for (const [name] of ranked) {
    const piece = slugPiece(name);
    if (piece && !pieces.includes(piece)) pieces.push(piece);
    if (pieces.length >= 2) break;
  }
  return pieces.join('+').slice(0, 48);
}

/**
 * 解析唯一最终文件名：base 冲突则追加 -NN。
 * @param {string} dir 目录
 * @param {string} startLocal 时间前缀
 * @param {string} note 已净化 note（可空）
 * @param {string} slug 已算 slug（可空）
 * @returns {{name:string, file:string}} name 仅文件名，file 绝对路径
 */
function resolveName(dir, startLocal, note, slug) {
  const base = REC_PREFIX + [startLocal, note, slug].filter(Boolean).join('-');
  let name = base + '.ndjson';
  if (!fs.existsSync(path.join(dir, name))) return { name, file: path.join(dir, name) };
  for (let i = 1; i < 1000; i++) {
    name = `${base}-${String(i).padStart(2, '0')}.ndjson`;
    if (!fs.existsSync(path.join(dir, name))) return { name, file: path.join(dir, name) };
  }
  name = `${base}-${Date.now()}.ndjson`;
  return { name, file: path.join(dir, name) };
}

/**
 * 读取并索引某 uid 目录已有的 index.ndjson（启动时或首次用到时）。
 * @param {string} uid
 * @param {string} dir
 * @returns {Map<string,object>} sessionId -> 条目
 */
function loadIndex(uid, dir) {
  if (indexes.has(uid)) return indexes.get(uid);
  const m = new Map();
  try {
    const p = path.join(dir, INDEX_NAME);
    if (fs.existsSync(p)) {
      for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line);
          if (e && e.sessionId) m.set(e.sessionId, e);
        } catch (_) {
          /* 跳过坏行 */
        }
      }
    }
  } catch (e) {
    console.error('[dashcam] load index fail', uid, e.message);
  }
  indexes.set(uid, m);
  return m;
}

/**
 * 原子重写某 uid 的 index.ndjson（按 start 升序，每行一条 JSON）。
 * @param {string} uid
 * @param {string} dir
 */
function writeIndex(uid, dir) {
  const m = indexes.get(uid);
  if (!m) return;
  const rows = [...m.values()].sort((a, b) => (a.start || 0) - (b.start || 0));
  const text = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  const tmp = path.join(dir, INDEX_NAME + '.tmp');
  const out = path.join(dir, INDEX_NAME);
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, out);
  } catch (e) {
    console.error('[dashcam] write index fail', uid, e.message);
  }
}

/**
 * 段的索引键：段 0 沿用原 sessionId（旧工具/旧 index 口径不变），其后用 sessionId#N。
 * @param {string} sessionId
 * @param {number} seg
 * @returns {string}
 */
function segKey(sessionId, seg) {
  return seg === 0 ? sessionId : sessionId + '#' + seg;
}

/**
 * 新建活动会话状态（段初值由 resetSegment 填）。
 * @param {string} sessionId
 * @param {string} uid
 * @param {string} uidSeg
 * @param {string} dir
 * @param {number} start 会话启动时刻（x-start）
 * @returns {object}
 */
function newSession(sessionId, uid, uidSeg, dir, start) {
  return {
    sessionId,
    uid,
    uidSeg,
    dir,
    start,
    note: '',
    lastSeen: Date.now(),
    seg: 0,
    entryKey: sessionId,
    segStart: start,
    segStartLocal: fmtLocal(start),
    segDay: dayKey(start),
    segName: null,
    partFile: '',
    segLines: 0,
    segCounts: new Map(),
    segSlug: '',
    segLastSeen: Date.now(),
  };
}

/**
 * 重置会话的「当前段」状态并确定写入路径。
 * finalName 非空 = 重开已定稿文件（名字不再变，定稿时只刷新索引）。
 * @param {object} s
 * @param {number} seg 段号
 * @param {number} ts 段起始时刻
 * @param {string|null} finalName 已定稿文件名（null 表示新段，先写 .part）
 */
function resetSegment(s, seg, ts, finalName) {
  s.seg = seg;
  s.entryKey = segKey(s.sessionId, seg);
  s.segStart = ts;
  s.segStartLocal = fmtLocal(ts);
  s.segDay = dayKey(ts);
  s.segName = finalName || null;
  s.segLines = 0;
  s.segCounts = new Map();
  s.segSlug = '';
  s.segLastSeen = Date.now();
  s.partFile = finalName
    ? path.join(s.dir, finalName)
    : path.join(s.dir, `${REC_PREFIX}${s.segStartLocal}-${s.sessionId}.part.ndjson`);
}

// .part 已写部分统计恢复上限：超过此体积不再全扫（避免 server 重启时同步读大文件阻塞事件循环；
// 此时索引 lines 少算历史，权威行数以实际文件为准——与 README 的口径一致）。
const PART_SCAN_MAX = 16 * 1024 * 1024;

/**
 * 从已存在的 .part 恢复段统计（server 重启后续写时，之前进程写入的段尚未来得及进索引）。
 * @param {string} partFile
 * @returns {{lines:number, counts:Map<string,number>}|null} 超限/读失败回 null
 */
function recoverPartStats(partFile) {
  try {
    const st = fs.statSync(partFile);
    if (!st.size || st.size > PART_SCAN_MAX) return null;
    const counts = new Map();
    let lines = 0;
    for (const line of fs.readFileSync(partFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      lines += 1;
      try {
        const e = JSON.parse(line);
        const nm = e ? e.name || e.dir + ':' + e.cmd : '';
        if (nm) counts.set(nm, (counts.get(nm) || 0) + 1);
      } catch (_) {
        /* 坏行计入行数，不参与 cmd 统计 */
      }
    }
    return { lines, counts };
  } catch (_) {
    return null;
  }
}

/**
 * 续录探测：同 sessionId 在磁盘上还有未定稿 .part（server 重启/短暂失联），
 * 或 index 里已定稿的最后一段仍在新鲜窗内（页面刷新跨过空闲定稿）→ 重开继续 append。
 * 超窗不续：把隔夜的两段拼进同一文件比切成两个会话更糟。
 * @param {string} sessionId
 * @param {string} uid
 * @param {string} uidSeg
 * @param {string} dir
 * @param {number} segTs 段起始候选（本批首条有效 ts，缺省 x-start）
 * @returns {object|null}
 */
function resumeSession(sessionId, uid, uidSeg, dir, segTs) {
  // 1) 同名 .part 仍在盘上（按 sessionId 后缀扫：覆盖跨天滚动后的当前段，以及 server 重启时
  //    本批首条 ts 已不是该段起点的情况）——直接续写
  let partFile = path.join(dir, `${REC_PREFIX}${fmtLocal(segTs)}-${sessionId}.part.ndjson`);
  if (!fs.existsSync(partFile)) {
    const suffix = '-' + sessionId + '.part.ndjson';
    let best = '';
    let bestAt = 0;
    try {
      for (const n of fs.readdirSync(dir)) {
        if (!n.startsWith(REC_PREFIX) || !n.endsWith(suffix)) continue;
        const at = fs.statSync(path.join(dir, n)).mtimeMs;
        if (at > bestAt) {
          bestAt = at;
          best = n;
        }
      }
    } catch (_) {
      /* 目录读失败按无 .part 处理 */
    }
    if (best) partFile = path.join(dir, best);
  }
  if (fs.existsSync(partFile)) {
    // 续写必须沿用该 .part 名字里的段起点（定稿时据此命名，不得因本批到达时刻而漂移）
    const m = /^dashcam-rec-(\d{8}T\d{6})-/.exec(path.basename(partFile));
    const segStart = (m && parseLocal(m[1])) || segTs;
    // 段号不能无脑归 0：跨天滚动后的当前段可能是 seg1/2…，重开时若覆盖 seg0 的索引行会丢一段行程。
    // 用 index 里同会话已定稿的最大段号推断：起点能对上就沿用那段号，对不上则为「下一段」。
    const idx0 = loadIndex(uid, dir);
    const local = m ? m[1] : fmtLocal(segStart);
    let seg = -1;
    let maxSeg = -1;
    for (const e of idx0.values()) {
      const sid = e.session || String(e.sessionId || '').split('#')[0];
      if (sid !== sessionId) continue;
      const es = Number(e.seg) || 0;
      maxSeg = Math.max(maxSeg, es);
      if (e.start && fmtLocal(Number(e.start)) === local) seg = es;
    }
    if (seg < 0) seg = maxSeg + 1;
    const s = newSession(sessionId, uid, uidSeg, dir, segStart);
    resetSegment(s, seg, segStart, null);
    s.partFile = partFile;
    // 重启前写入的段还没进索引：从 .part 恢复行数/cmd 统计，避免定稿时 lines 少算、slug 失真
    const prev = recoverPartStats(partFile);
    if (prev) {
      s.segLines = prev.lines;
      s.segCounts = prev.counts;
    }
    active.set(sessionId, s);
    console.log('[dashcam] resume .part session=%s seg=%d', sessionId, seg);
    return s;
  }
  // 2) index 里已定稿：窗口内重开最后一段（文件名不变，索引覆盖同一行）
  const idx = loadIndex(uid, dir);
  let last = null;
  for (const e of idx.values()) {
    if (!e || !e.sessionId) continue;
    const sid = e.session || String(e.sessionId).split('#')[0];
    if (sid !== sessionId) continue;
    if (!last || (Number(e.seg) || 0) >= (Number(last.seg) || 0)) last = e;
  }
  if (!last) return null;
  const end = Number(last.end) || 0;
  if (!end || Date.now() - end > RESUME_WINDOW_MS) return null;
  const rel = String(last.file || '')
    .split('/')
    .join(path.sep);
  const abs = path.isAbsolute(rel) ? rel : path.join(OUT, rel);
  if (!last.file || !fs.existsSync(abs)) return null;
  const s = newSession(sessionId, uid, path.basename(path.dirname(abs)), path.dirname(abs), segTs);
  resetSegment(s, Number(last.seg) || 0, Number(last.start) || segTs, path.basename(abs));
  s.segLines = Number(last.lines) || 0; // 续写在该段原有行数上累加
  s.segCounts = new Map(Array.isArray(last.top) ? last.top : []);
  s.segSlug = String(last.slug || '');
  s.note = String(last.note || '');
  active.set(sessionId, s);
  console.log('[dashcam] resume finalized session=%s seg=%d -> %s', sessionId, s.seg, s.segName);
  return s;
}

/**
 * 定稿当前段：算 slug → .part 重命名为最终名 → 写索引（段 0 键=sessionId，其后 sessionId#N）。
 * 重开已定稿段（segName 非空）只刷新索引行，不改名。
 * @param {object} s 活动会话状态
 * @returns {boolean} 是否定稿成功（失败保留 .part，交给下次 sweep 重试）
 */
function finalizeSegment(s) {
  const dir = s.dir;
  if (!s.segName) {
    s.segSlug = s.note ? '' : deriveSlug(s.segCounts); // 有 note 时 note 即主题，不再叠 auto slug
    const { file } = resolveName(dir, s.segStartLocal, s.note, s.segSlug);
    try {
      if (fs.existsSync(s.partFile)) fs.renameSync(s.partFile, file);
      else {
        console.warn('[dashcam] finalize: part missing', s.partFile);
      }
      s.segName = path.basename(file);
    } catch (e) {
      console.error('[dashcam] finalize rename fail', s.sessionId, e.message);
      return false;
    }
  }
  const end = s.segLastSeen || s.lastSeen;
  const top = [...s.segCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map((x) => [x[0], x[1]]);
  const finalRel = path.join(REC_SUB, s.uidSeg, s.segName);
  const entry = {
    file: finalRel.split(path.sep).join('/'),
    uid: s.uid,
    sessionId: s.entryKey,
    session: s.sessionId,
    seg: s.seg,
    start: s.segStart,
    end,
    durMs: Math.max(0, end - s.segStart),
    lines: s.segLines,
    slug: s.segSlug,
    note: s.note,
    finalized: true,
    top,
    // 同时段日志软引用（查询时配对，不耦合生命周期）：日志按天轮转，窗内可能跨多个段文件
    logRef: s.uidSeg ? { dir: LOG_SUB + '/' + s.uidSeg, from: s.segStart, to: end } : null,
  };
  const idx = loadIndex(s.uid, s.dir);
  idx.set(s.entryKey, entry);
  writeIndex(s.uid, s.dir);
  console.log(
    '[dashcam] finalized session=%s seg=%d -> %s (%d lines)',
    s.sessionId,
    s.seg,
    entry.file,
    s.segLines,
  );
  return true;
}

/**
 * 关闭会话：定稿当前段并出表；定稿失败则保留在活动表等下一轮 sweep 重试。
 * @param {string} sessionId
 * @param {object} s
 */
function closeSession(sessionId, s) {
  if (finalizeSegment(s)) active.delete(sessionId);
}

/**
 * 跨天滚段：先定稿当前段，再用新日首条 ts 开下一段（同一会话 seg+1）。
 * 定稿失败时不滚（数据继续写原段，下一批再试），避免旧段成孤儿。
 * @param {object} s
 * @param {number} ts 新段首条报文 ts
 * @returns {boolean}
 */
function rollSegment(s, ts) {
  if (!finalizeSegment(s)) return false;
  const seg = s.seg + 1;
  resetSegment(s, seg, ts, null);
  try {
    fs.appendFileSync(s.partFile, ''); // touch 新段空文件
  } catch (e) {
    console.error('[dashcam] roll touch fail', s.partFile, e.message);
  }
  console.log('[dashcam] rolled session=%s -> seg=%d (%s)', s.sessionId, seg, s.segStartLocal);
  return true;
}

// ── 报文摄入 ──────────────────────────────────────────────────────
/**
 * 处理一批 NDJSON：按行内 ts 归段（跨本地日自动切段）后追加，更新段统计；done 立即定稿。
 * @param {{session?:string, uid?:string, start?:string, note?:string, done?:string}} headers
 * @param {string} ndjson
 */
function ingest(headers, ndjson) {
  // Node req.headers 键一律小写带连字符（x-session/x-uid/...），非驼峰。
  const sessionId = sanitize(headers['x-session'], 120) || 'anon-' + Date.now();
  const uid = headers['x-uid'] || '';
  const noteRaw = decodeNote(headers['x-note']); // background 侧 encodeURIComponent，含中文
  const startHdr = Number(headers['x-start']);
  const start = Number.isFinite(startHdr) && startHdr > 0 ? startHdr : Date.now();

  // 落盘前统一脱敏：兼容尚未升级、自身不带脱敏的旧扩展版本。
  const text = redactJsonText(String(ndjson || '')).trim();
  const parsed = [];
  let firstTs = 0;
  for (const line of text ? text.split('\n') : []) {
    if (!line.trim()) continue;
    let e = null;
    try {
      e = JSON.parse(line);
    } catch (_) {
      /* 坏行照样落盘，只是不参与统计/归段 */
    }
    const ts = validTs(e && e.ts);
    const nm = e ? e.name || e.dir + ':' + e.cmd : '';
    parsed.push({ line, ts, nm });
    if (!firstTs && ts) firstTs = ts;
  }

  let s = active.get(sessionId);
  if (!s) {
    const uidSeg = sanitize(uid, 60) || 'anon';
    const dir = path.join(OUT, REC_SUB, uidSeg);
    fs.mkdirSync(dir, { recursive: true });
    // 段起点：同日沿用 x-start（与扩展侧续录凭据一致，重启后可按名命中 .part）；
    // 首批已跨日时改用首条报文 ts，避免给前一天造一个空段
    const segTs = firstTs && dayKey(firstTs) !== dayKey(start) ? firstTs : start;
    s = resumeSession(sessionId, uid, uidSeg, dir, segTs);
    if (!s) {
      s = newSession(sessionId, uid, uidSeg, dir, start);
      resetSegment(s, 0, segTs, null);
      active.set(sessionId, s);
      fs.appendFileSync(s.partFile, ''); // touch 空文件，后续 append 续写
    }
  }
  if (noteRaw) s.note = sanitizeNote(noteRaw); // 允许录制中改标签，取最后一次

  let buf = [];
  const flushBuf = () => {
    if (!buf.length) return;
    const body = buf.join('\n') + '\n';
    try {
      fs.appendFileSync(s.partFile, body); // 同步 append：与 sweep 的重命名串行安全
    } catch (e) {
      console.error('[dashcam] ingest append fail', s.partFile, e.message);
    }
    buf = [];
  };
  for (const p of parsed) {
    if (p.ts && dayKey(p.ts) !== s.segDay) {
      flushBuf();
      rollSegment(s, p.ts); // 失败则继续写当前段，下一批再试
    }
    buf.push(p.line);
    s.segLines += 1;
    if (p.nm) s.segCounts.set(p.nm, (s.segCounts.get(p.nm) || 0) + 1);
  }
  flushBuf();
  s.lastSeen = s.segLastSeen = Date.now();

  if (headers['x-done'] === '1') closeSession(sessionId, s);
}

/**
 * 解码 note 头（background 侧 encodeURIComponent）；非法编码回落原值。
 * @param {string|undefined} raw
 * @returns {string}
 */
function decodeNote(raw) {
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    return String(raw);
  }
}

/**
 * note 净化：保留中文与常见可打印字符，仅去路径分隔/控制字符与首尾空白，截断。
 * @param {string} raw
 * @returns {string}
 */
function sanitizeNote(raw) {
  const s = String(raw || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\.\./g, '_')
    .trim();
  return s.slice(0, 40);
}

/**
 * 日志批落盘：按行内 ts 归天段直写最终文件（无 .part、无定稿、无索引——日志无业务语义，
 * rename 机制那套是为报文会话定稿服务的，这里纯属多余）。
 * 目录 store/log/<uid>/；文件名带 dashcam-log- 前缀；单段超 LOG_MAX_SEG 滚下一序号段（-01/-02…）；坏行静默跳过。
 * @param {{uid?:string, run?:string}} headers
 * @param {string} ndjson
 */
function ingestLog(headers, ndjson) {
  const uid = sanitize(headers['x-uid'], 60) || 'anon';
  const dir = path.join(OUT, LOG_SUB, uid);
  const text = redactJsonText(String(ndjson || '')).trim();
  if (!text) return;
  fs.mkdirSync(dir, { recursive: true }); // 有有效批才建目录，空 POST 不留空壳
  // 先按天键分组再写：归段必须按行内 ts 而非到达时刻，
  // 否则扩展侧缓冲攒着的旧日志会被错归到后一段里。
  /** @type {Map<string, string[]>} dayKey -> 行 */
  const groups = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let dayKey;
    try {
      const e = JSON.parse(line);
      // ts 合理区间闸门（2001–2100）：外部误喂报文/秒当毫秒时，不致造出远古段文件污染目录
      const t = Number(e.ts);
      const ts = t > 978307200000 && t < 4102444800000 ? t : Date.now();
      dayKey = fmtLocal(ts).slice(0, 8); // YYYYMMDD（8 位日期）
    } catch (_) {
      continue; // 非单行 JSON：丢弃不阻断（与 /ingest 容错同轨）
    }
    const arr = groups.get(dayKey) || [];
    arr.push(line);
    groups.set(dayKey, arr);
  }
  for (const [dayKey, lines] of groups) {
    const body = lines.join('\n') + '\n';
    // 序号段保险丝：只看该天已存在的「最大序号段」是否超限，超限则新开 maxSeq+1。
    // 不能从前段往后逐个 stat：基准段一旦被人为截小/调大上限后会「回开」，新行插进旧时间段。
    let file = path.join(dir, LOG_PREFIX + dayKey + '.ndjson');
    try {
      // 只看已存在的最大序号段；基准段（无 -NN）最早写入、序号段从 -01 起。
      // 无序号段时：基准超限 → 新开 -01；有序号段时：只往最大序号段追加，最大也超限 → max+1；
      // 绝不回头追加基准段（人为截小后会新行插进旧时间段），也不产 -00。
      let maxSeg = -1;
      for (const n of fs.readdirSync(dir)) {
        const m = new RegExp('^' + LOG_PREFIX + dayKey + '-(\\d{2})\\.ndjson$').exec(n);
        if (m) maxSeg = Math.max(maxSeg, Number(m[1]));
      }
      if (maxSeg < 0) {
        if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX_SEG) {
          file = path.join(dir, `${LOG_PREFIX}${dayKey}-01.ndjson`);
        }
      } else {
        const top = path.join(
          dir,
          `${LOG_PREFIX}${dayKey}-${String(maxSeg).padStart(2, '0')}.ndjson`,
        );
        file =
          fs.existsSync(top) && fs.statSync(top).size > LOG_MAX_SEG && maxSeg < 99
            ? path.join(dir, `${LOG_PREFIX}${dayKey}-${String(maxSeg + 1).padStart(2, '0')}.ndjson`)
            : top;
      }
    } catch (_) {
      /* 扫目录/stat 失败不阻断，落首选文件 */
    }
    try {
      fs.appendFileSync(file, body);
    } catch (e) {
      console.error('[dashcam] log append fail', file, e.message);
    }
  }
}

// ── HTTP ──────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'content-type, x-session, x-uid, x-start, x-note, x-done, x-run',
  );

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = (req.url || '').split('?')[0];

  if (req.method === 'GET' && (url === '/' || url === '/health')) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({ service: 'dashcam', out: OUT, port: PORT, activeSessions: active.size }),
    );
    return;
  }

  if (req.method === 'POST' && url === '/ingest') {
    try {
      const ndjson = await readBody(req);
      ingest(req.headers, ndjson);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":1}');
    } catch (e) {
      console.error('[dashcam] ingest error:', e.message);
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: 0, error: e.message }));
    }
    return;
  }

  if (req.method === 'POST' && url === '/log') {
    try {
      const ndjson = await readBody(req);
      ingestLog(req.headers, ndjson);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":1}');
    } catch (e) {
      console.error('[dashcam] log error:', e.message);
      // 只有限体超限才判 413，落盘异常（ENOSPC/EACCES 等）归 500，不误导端上排障
      const tooLarge = e.message === 'payload too large';
      res.writeHead(tooLarge ? 413 : 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: 0, error: e.message }));
    }
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"error":"not found"}');
});

// 空闲定稿兜底：done 批若丢失，超时无新批的会话在此收尾（定稿当前段并出表）
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [id, s] of [...active]) {
    if (now - s.lastSeen > IDLE_FINALIZE_MS) closeSession(id, s);
  }
}, SWEEP_INTERVAL_MS);

function shutdown() {
  console.log('\n[dashcam] shutting down, finalizing %d active session(s)', active.size);
  for (const [id, s] of [...active]) closeSession(id, s);
  clearInterval(sweeper);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, HOST, () => {
  console.log('[dashcam] listening http://' + HOST + ':' + PORT + '  ->  ' + OUT);
  console.log(
    '[dashcam] POST /ingest(报文会话，跨天自动分段) · POST /log(日志天轮转) · GET / · 命名 store/rec/<uid>/dashcam-rec-<segStartLocal>[-<note>][-<slug>].ndjson · dashcam-rec-index.ndjson 侧车',
  );
});
