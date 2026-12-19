/**
 * 历史 rec 维修材料/时长审计（离线一次性工具，不参与构建）。
 *
 * 用法：
 *   node tools/repair-rec-audit.mjs <storeDir> [--config <decoded config_optim2.txt>] [--out <file.tsv>]
 *
 * 统计口径（全部来自报文，不猜游戏态）：
 *   - 队列归属：LOGIN push(armys[]) / 10205 updateArmys(id→armyId) 建账号级映射；
 *     10120/6310/1426 提供队列 id→army uuid，220 直接读 orderId；
 *   - 时长：10120/220/6310 族/LOGIN orderQueues 的 durationTime（同队列同值去重）；
 *   - 材料：220/1427/6311/6357/8404/9056 写命令前后最近一次 10001 资源快照的
 *     oila/thor_elements/oil 差值；只有整批 id 归到同一 armyId 才折算“每队列材料”；
 *   - 零扣减不记材料（免费额度/完成时结算的场景会被区分出来，不硬算）。
 *
 * --config 传解码后的配置表文本（config_optim2_*.txt 每 6 字节异或 0xff 后得到），
 * 用于合并 ARMY.repair_time / repair_cost 做对照；不传则只出 rec 实测列。
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const WRITE_CMDS = new Set([220, 1427, 6311, 6357, 8404, 9056]);
const ASK_CMDS = new Set([6310, 6356, 8403, 9055]);
const TYPE_LABEL = { 101: '陆', 201: '海', 301: '空' };

const args = process.argv.slice(2);
const storeDir = args[0];
if (!storeDir) {
  console.error('usage: node tools/repair-rec-audit.mjs <storeDir> [--config <txt>] [--out <tsv>]');
  process.exit(2);
}
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const configPath = opt('--config');
const outPath = opt('--out');
const batchLog = args.includes('--batch-log');

/** @type {Map<number, {obs:Map<string,{dur:number,cmd:number,type:number,item:number}>, free:number, paid:number, batches:{n:number,oil:number,thor:number,oilRaw:number}[], items:Set<number>, types:Set<number>}>} */
const agg = new Map();
const armyCfg = new Map();
let batchTotal = 0;
let batchCosted = 0;
let batchMixed = 0;
let batchNoDrop = 0;
let unmappedQ = 0;
let files = 0;
const unmappedByCmd = new Map();

const bucket = (id) => {
  let b = agg.get(id);
  if (!b) {
    b = {
      obs: new Map(),
      free: 0,
      paid: 0,
      batches: [],
      items: new Set(),
      types: new Set(),
    };
    agg.set(id, b);
  }
  return b;
};

/** 解析解码后的 ARMY 表（表名区分小写 army） */
function loadConfig(file) {
  const text = fs.readFileSync(file, 'utf8');
  const chunk = text.split('@|@').find((p) => p.startsWith('army^@^'));
  if (!chunk) throw new Error('army table chunk not found');
  const parts = chunk.split('^@^');
  const body = parts[1];
  const dup = parts[2] || '';
  const dupMap = new Map();
  for (const line of dup.split('^|')) {
    const i = line.indexOf('`');
    if (i > 0) dupMap.set(line.slice(0, i), line.slice(i + 1));
  }
  const resolve = (v) =>
    v && v.startsWith('^#') && dupMap.has(v.slice(2)) ? dupMap.get(v.slice(2)) : v;
  const rows = body.split('^|');
  const header = rows[0].split('`');
  const at = (n) => header.indexOf(n);
  for (let i = 2; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const c = r.split('`');
    const id = Number(c[0]) || 0;
    if (!(id > 0)) continue;
    armyCfg.set(id, {
      name: resolve(c[at('name')]),
      type: Number(c[at('type')]) || 0,
      level: Number(c[at('level')]) || 0,
      maxLevel: Number(c[at('max_level')]) || 0,
      repairTime: Number(c[at('repair_time')]) || 0,
      repairCost: resolve(c[at('repair_cost')]) || '',
    });
  }
}

if (configPath) loadConfig(configPath);

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function iterate(file) {
  return readline.createInterface({
    input: fs.createReadStream(file),
    crlfDelay: Infinity,
  });
}

/** 第一遍：账号级 army uuid → armyId（LOGIN push armys + 10205 updateArmys） */
async function scanArmyMap(file, armyOf) {
  for await (const line of iterate(file)) {
    if (line.indexOf('"cmd":1,') < 0 && line.indexOf('"cmd":10205,') < 0) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const d = e.data;
    if (!d) continue;
    if (e.cmd === 1 && e.dir === 'push') {
      const armys = d.armys;
      if (Array.isArray(armys)) {
        for (const a of armys) {
          if (a && a.id && a.armyId) armyOf.set(String(a.id), Number(a.armyId) || 0);
        }
      }
    } else if (e.cmd === 10205) {
      const ua = d.updateArmys;
      if (Array.isArray(ua)) {
        for (const a of ua) {
          if (a && a.id && a.armyId) armyOf.set(String(a.id), Number(a.armyId) || 0);
        }
      }
    }
  }
}

/** 第二遍：单文件观测与材料对账 */
async function scanFile(file, armyOf) {
  const qArmy = new Map(); // queue id -> army uuid
  const res = []; // [ts, oila, thor, oil]
  const reqs = []; // {ts, cmd, ids}
  const resps = []; // {rt, cmd, free}
  const obs = []; // {qid, orderId, army, dur, type, item, state, cmd}
  for await (const line of iterate(file)) {
    if (line.indexOf('"cmd":') < 0) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const cmd = e.cmd;
    const d = e.data;
    if (cmd === 1 && e.dir === 'push' && d) {
      const qs = d.orderQueues;
      if (Array.isArray(qs)) {
        for (const q of qs) {
          if (!q || !q.id) continue;
          const qid = String(q.id);
          const o = String(q.orderId == null ? '' : q.orderId);
          if (o && o !== '0' && !qArmy.has(qid)) qArmy.set(qid, o);
          obs.push({
            qid,
            orderId: o,
            army: '',
            dur: num(q.durationTime),
            type: num(q.type),
            item: num(q.itemId),
            state: num(q.state),
            cmd: 10120,
          });
        }
      }
    } else if (cmd === 10001 && e.dir === 'push' && d) {
      res.push([e.ts, num(d.oila), num(d.thor_elements), num(d.oil)]);
    } else if (cmd === 10120 && d) {
      const qs = d.orderQueues;
      if (Array.isArray(qs)) {
        for (const q of qs) {
          if (!q || !q.id) continue;
          const qid = String(q.id);
          const o = String(q.orderId == null ? '' : q.orderId);
          if (o && o !== '0' && !qArmy.has(qid)) qArmy.set(qid, o);
          obs.push({
            qid,
            orderId: o,
            army: '',
            dur: num(q.durationTime),
            type: num(q.type),
            item: num(q.itemId),
            state: num(q.state),
            cmd,
          });
        }
      }
    } else if (cmd === 220 && e.dir === 'resp' && d) {
      const qs = d.queues;
      if (Array.isArray(qs)) {
        for (const q of qs) {
          if (!q || !q.id) continue;
          obs.push({
            qid: String(q.id),
            orderId: '',
            army: '',
            dur: num(q.durationTime),
            type: num(q.type),
            item: num(q.itemId),
            state: num(q.state),
            cmd,
          });
        }
      }
    } else if (ASK_CMDS.has(cmd) && d) {
      const list = d.list;
      if (Array.isArray(list)) {
        for (const q of list) {
          if (!q || !q.id) continue;
          obs.push({
            qid: String(q.id),
            orderId: String(q.orderId == null ? '' : q.orderId),
            army: '',
            dur: num(q.durationTime),
            type: num(q.type),
            item: num(q.itemId),
            state: num(q.state),
            cmd,
          });
        }
      }
    } else if (cmd === 1426 && e.dir === 'resp' && d) {
      const qs = d.queues;
      if (Array.isArray(qs)) {
        for (const q of qs) {
          if (!q || !q.id) continue;
          const qid = String(q.id);
          const a = String(q.army == null ? '' : q.army);
          if (a) qArmy.set(qid, a);
          obs.push({ qid, orderId: '', army: a, dur: 0, type: 0, item: 0, state: num(q.st), cmd });
        }
      }
    } else if (WRITE_CMDS.has(cmd) && e.dir === 'req:send' && d) {
      const ids = d.ids;
      if (Array.isArray(ids)) reqs.push({ ts: e.ts, cmd, ids: ids.map(String) });
    } else if (WRITE_CMDS.has(cmd) && e.dir === 'resp') {
      resps.push({
        rt: e.rt,
        cmd,
        free: d ? num(d.free_common_repair_num) + num(d.free_thor_repair_num) : 0,
      });
    }
  }

  // 队列时长观测：只认 >0 的权威时长，同队列同值去重
  for (const o of obs) {
    if (!(o.dur > 0)) continue;
    const uuid = o.orderId && o.orderId !== '0' ? o.orderId : qArmy.get(o.qid) || o.army;
    const armyId = uuid ? armyOf.get(uuid) : 0;
    if (!(armyId > 0)) {
      unmappedQ++;
      unmappedByCmd.set(o.cmd, (unmappedByCmd.get(o.cmd) || 0) + 1);
      continue;
    }
    const b = bucket(armyId);
    b.obs.set(o.qid + '@' + o.dur, { dur: o.dur, cmd: o.cmd, type: o.type, item: o.item });
  }
  // 免费/付费队列计数（220 resp 的 state 口径：0=免费即时，1=开修）
  for (const o of obs) {
    if (o.cmd !== 220) continue;
    const uuid = qArmy.get(o.qid) || o.orderId;
    const armyId = uuid ? armyOf.get(uuid) : 0;
    if (!(armyId > 0)) continue;
    const b = bucket(armyId);
    if (o.state === 1) b.paid++;
    else if (o.state === 0 && !(o.dur > 0)) b.free++;
    if (o.item) b.items.add(o.item);
    if (o.type) b.types.add(o.type);
  }

  // 写命令材料对账：请求前最后余额 → 应答后首个余额
  for (const rq of reqs) {
    batchTotal++;
    const rp = resps.find((x) => x.cmd === rq.cmd && x.rt === rq.ts) || null;
    let b0 = null;
    for (const r of res) {
      if (r[0] <= rq.ts) b0 = r;
      else break;
    }
    let b1 = null;
    if (b0) {
      const from = rp ? Math.max(rp.ts || 0, rq.ts) : rq.ts;
      for (const r of res) {
        if (r[0] < from) continue;
        if (r[0] > rq.ts + 30000) break;
        b1 = r;
        break;
      }
    }
    if (!b0 || !b1) continue;
    const dOil = b1[1] - b0[1];
    const dThor = b1[2] - b0[2];
    const dOilRaw = b1[3] - b0[3];
    let armyId = 0;
    let mixed = false;
    let resolved = 0;
    for (const id of rq.ids) {
      const uuid = qArmy.get(id) || id;
      const aid = armyOf.get(uuid) || 0;
      if (!(aid > 0)) continue;
      resolved++;
      if (!armyId) armyId = aid;
      else if (armyId !== aid) mixed = true;
    }
    if (batchLog) {
      console.error(
        '[batch] ' +
          JSON.stringify({
            file: path.basename(file),
            ts: rq.ts,
            cmd: rq.cmd,
            n: rq.ids.length,
            dOil,
            dThor,
            dOilRaw,
            free: rp ? rp.free : null,
            b0: b0[0],
            b1: b1[0],
            gapMs: Math.round(b1[0] - b0[0]),
            army: armyId,
            mixed,
            resolved,
          }),
      );
    }
    if (!(dOil < 0 || dThor < 0 || dOilRaw < 0)) {
      batchNoDrop++;
      continue;
    }
    if (!armyId || mixed || resolved !== rq.ids.length) {
      batchMixed++;
      continue;
    }
    batchCosted++;
    bucket(armyId).batches.push({
      n: rq.ids.length,
      oil: -dOil,
      thor: -dThor,
      oilRaw: -dOilRaw,
    });
  }
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (name.endsWith('.ndjson') && name.includes('dashcam-rec-') && !name.includes('index'))
      out.push(p);
  }
  return out;
}

// 按账号分桶：army uuid→armyId 是账号级稳定映射，缺登录报文的会话也能复用
const entries = fs.readdirSync(storeDir, { withFileTypes: true });
const accounts = entries.some((d) => d.isFile())
  ? [storeDir]
  : entries.filter((d) => d.isDirectory()).map((d) => path.join(storeDir, d.name));
const allFiles = [];
for (const acc of accounts) {
  const list = walk(acc, []);
  list.sort();
  allFiles.push(...list);
  console.error(`[account] ${path.basename(acc)} files=${list.length}`);
}

// 第一遍：建映射（同账号先扫映射，再扫观测）
const mapByAccount = new Map();
for (const acc of accounts) {
  const filesOfAcc = allFiles.filter((f) => f.startsWith(acc + path.sep));
  const armyOf = new Map();
  // 先只扫含映射报文的文件，避免无谓解析；没有该报文的文件直接跳过
  for (const f of filesOfAcc) await scanArmyMap(f, armyOf);
  mapByAccount.set(acc, armyOf);
  console.error(`[map] ${path.basename(acc)} armies=${armyOf.size}`);
}

for (const f of allFiles) {
  const acc = accounts.find((a) => f.startsWith(a + path.sep));
  const armyOf = mapByAccount.get(acc) || new Map();
  try {
    await scanFile(f, armyOf);
  } catch (e) {
    console.error(`[skip] ${f}: ${e.message}`);
  }
  files++;
  if (files % 20 === 0) console.error(`[progress] ${files}/${allFiles.length} files`);
}

const median = (a) => {
  if (!a.length) return 0;
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const fmtDur = (s) => {
  if (!(s > 0)) return '';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return (d ? d + 'd' : '') + (h ? h + 'h' : '') + (m ? m + 'm' : '') || Math.round(s) + 's';
};

const ids = new Set(agg.keys());
for (const id of armyCfg.keys()) if (agg.has(id)) ids.add(id);
const rows = [];
for (const id of ids) {
  const b = agg.get(id);
  const cfg = armyCfg.get(id) || null;
  const durs = [...b.obs.values()].map((o) => o.dur);
  let units = 0;
  let oilSum = 0;
  let thorSum = 0;
  let oilRawSum = 0;
  const perOil = [];
  const perThor = [];
  for (const bt of b.batches) {
    units += bt.n;
    oilSum += bt.oil;
    thorSum += bt.thor;
    oilRawSum += bt.oilRaw;
    perOil.push(bt.oil / bt.n);
    perThor.push(bt.thor / bt.n);
  }
  rows.push({
    id,
    type: cfg ? cfg.type : b.types.size ? [...b.types][0] : 0,
    level: cfg ? cfg.level : 0,
    cfgTime: cfg ? cfg.repairTime : 0,
    cfgCost: cfg ? cfg.repairCost : '',
    durN: durs.length,
    durMin: durs.length ? Math.min(...durs) : 0,
    durMed: median(durs),
    durMax: durs.length ? Math.max(...durs) : 0,
    free: b.free,
    paid: b.paid,
    batches: b.batches.length,
    units,
    oilPer: units ? oilSum / units : 0,
    thorPer: units ? thorSum / units : 0,
    oilPerMin: perOil.length ? Math.min(...perOil) : 0,
    oilPerMax: perOil.length ? Math.max(...perOil) : 0,
    thorPerMin: perThor.length ? Math.min(...perThor) : 0,
    thorPerMax: perThor.length ? Math.max(...perThor) : 0,
    oilTotal: oilSum,
    thorTotal: thorSum,
    oilRawTotal: oilRawSum,
    items: [...b.items].join('/'),
  });
}
rows.sort((a, b) => a.type - b.type || a.level - b.level || a.id - b.id);

const head = [
  'armyId',
  '军种',
  '等级',
  '配置维修时长s',
  '配置材料(资源|数量)',
  '时长样本',
  '时长min',
  '时长med',
  '时长max',
  '免费队列',
  '付费队列',
  '材料批次',
  '队列数',
  '油/队列',
  '雷神元素/队列',
  '油/队列范围',
  '雷神/队列范围',
];
const lines = [head.join('\t')];
for (const r of rows) {
  lines.push(
    [
      r.id,
      TYPE_LABEL[r.type] || r.type,
      r.level,
      r.cfgTime || '',
      r.cfgCost,
      r.durN,
      fmtDur(r.durMin),
      fmtDur(r.durMed),
      fmtDur(r.durMax),
      r.free,
      r.paid,
      r.batches,
      r.units,
      r.oilPer ? Math.round(r.oilPer) : '',
      r.thorPer ? Math.round(r.thorPer) : '',
      r.oilPerMin ? `${Math.round(r.oilPerMin)}~${Math.round(r.oilPerMax)}` : '',
      r.thorPerMin ? `${Math.round(r.thorPerMin)}~${Math.round(r.thorPerMax)}` : '',
    ].join('\t'),
  );
}
const text = lines.join('\n');
console.log(text);
if (outPath) {
  fs.writeFileSync(outPath, text + '\n');
  console.error(`[out] ${outPath}`);
}
const cmdDiag = [...unmappedByCmd.entries()].map(([c, n]) => `${c}:${n}`).join(' ');
console.error(
  `\n[summary] files=${files} armies=${agg.size} batches=${batchTotal} costed=${batchCosted} mixed=${batchMixed} noDrop=${batchNoDrop} unmappedQueueObs=${unmappedQ} (${cmdDiag})`,
);
