/**
 * 快速修理「雷神修不动」取证探针 v1（只读：不发包、不写游戏数据）。
 *
 * 症状：面板 修理矩阵 雷神·陆=道具维修，基地修理厂仍有 N 个 103 级机甲雷神「空闲中」；
 *   dashcam 日志 220 每 60/120s 被拒：cmd 220 rejected (heal-local, streak #k).
 *   code=25;data=resource_123001,<持有>,<需要>。
 *
 * 目的（一次跑完四项）：
 *   ① resource_123001 是哪个资源——服务器文案键译文 / 语言键原文 / RESOURCE 表行；
 *   ② 这批待修单位的逐条 repair_cost（`resId|amount,…`）与 repair_time / level / thor_group；
 *   ③ 引擎侧「雷神」判据复核（thor_group>0 || glorious_science_group>0）与军种分布（101/201/301）；
 *   ④ 需求 vs 持有：按 resId 汇总 repair_cost 总需求，对照 UserData.Resource 各字段（含 Thor=雷神元素）。
 *
 * 用法：游戏页 DevTools Console（上下文 top、面板能打开）整段粘贴运行；
 *   输出同时挂到 window.__qrProbe，可 `copy(JSON.stringify(__qrProbe, null, 2))` 回贴。
 *
 * 只读边界：不调用 net.sendPBV2 / sendPB 等发包接口；只读 UserData、配置表与 l10n。
 * 判读口径：
 * - 若 reject.net 显示「<某资源>不足」且 summary.needByResId 的某个 resId 与 resource_123001 的
 *   123001 是同一资源 → 缺料结论成立，差额 = need - held；
 * - 若 units[].repair_cost 为空串（雷神应有料）→ 部队对象没取到（orderId 对不上 uuid），看 hasArmy=false 的占比；
 * - 若 waitThor 远小于 waitTotal → 分类与面板勾选对不上，问题在 classify/entries 而非材料。
 */
(() => {
  const P = window.pocketcc;
  if (!P || !P.game || !P.gameApi || !P.gameApi.l10n) {
    console.log(
      '[qr-probe] window.pocketcc 未就绪：Console 上下文选 top，扩展 remote 已注入（面板能打开即满足）',
    );
    return;
  }
  const L = P.gameApi.l10n;
  const safe = (fn) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: String((e && e.message) || e) };
    }
  };
  const v = (r) => (r && r.ok ? r.v : null);

  // ── 1) 服务器拒绝串 → 译文 / 键原文 / RESOURCE 表行 ────────────────────────
  const REJECT = 'resource_123001,49201.0,9297946.0';
  const reject = {
    raw: REJECT,
    net: v(safe(() => L.net(REJECT))),
    keyText: v(safe(() => L.text('resource_123001'))),
    tableRow: v(safe(() => L.tableRow('RESOURCE', '123001'))),
    tableRowByKey: v(safe(() => L.tableRowByKey('RESOURCE', 'id', 123001))),
  };
  if (!reject.tableRow) {
    const rows = v(safe(() => L.tableRows('RESOURCE'))) || [];
    reject.tableScan = rows
      .filter((r) => r && (String(r.id) === '123001' || String(r.eid) === '123001'))
      .slice(0, 3);
    reject.tableRowsLen = rows.length;
  }

  // ── 2) UserData / 本地修理队列（type=1，与引擎同口径） ─────────────────────
  const DC = v(safe(() => P.game.get('DataCenter')));
  const UD = DC && DC.DATA && DC.DATA.UserData;
  if (!UD) {
    console.log('[qr-probe] UserData 取不到（未登录/DataCenter 符号漂移），只带回 reject=', reject);
    return;
  }
  const qs =
    v(safe(() => UD.getOrderQueuesByType(1))) ||
    (Array.isArray(UD.OrderQueues) ? UD.OrderQueues : []);
  const heal = qs.filter((q) => q && Number(q.type) === 1 && String(q.orderId || '0') !== '0');
  const wait = heal.filter((q) => Number(q.state) === 0);
  const repairing = heal.filter((q) => Number(q.state) === 1);

  /** `resId|amount,resId|amount` → [{resId,amount}]（与 core/repair-math.js parseRepairCost 同口径） */
  const parseCost = (s) => {
    const out = [];
    if (typeof s !== 'string' || !s) return out;
    for (const part of s.split(',')) {
      const kv = part.split('|');
      if (kv.length < 2) continue;
      const resId = Math.floor(Number(kv[0]));
      const amount = Math.floor(Number(kv[1]));
      if (resId > 0 && amount > 0) out.push({ resId, amount });
    }
    return out;
  };

  const units = wait.map((q) => {
    const a = v(safe(() => UD.getArmyByArmyUuid(String(q.orderId))));
    const d = a && a.Data;
    const costs = parseCost(d && d.repair_cost);
    const keys = d
      ? Object.keys(d).filter((k) => /cost|time|level|type|thor|group|^id$/i.test(k))
      : [];
    return {
      id: String(q.id),
      orderId: String(q.orderId),
      endTime: q.endTime,
      hasArmy: !!d,
      type: d ? d.type : null,
      thor_group: d ? d.thor_group : null,
      glorious_science_group: d ? d.glorious_science_group : null,
      level: d ? d.level : null,
      repair_time: d ? d.repair_time : null,
      repair_cost: (d && d.repair_cost) || '',
      costs: costs,
      armyDataKeys: keys.length ? keys : null,
    };
  });

  // ── 3) 需求 / 持有 ─────────────────────────────────────────────────────────
  const need = {};
  for (const u of units) for (const c of u.costs) need[c.resId] = (need[c.resId] || 0) + c.amount;

  const R = UD.Resource;
  const resourceFields = {};
  if (R) {
    for (const k of Object.keys(R)) {
      const val = R[k];
      if (typeof val === 'number' || typeof val === 'string') resourceFields[k] = val;
    }
  }
  const RT = v(safe(() => P.game.get('GameDefine').ResourceType));
  const heldByResId = {};
  for (const rid of Object.keys(need)) {
    heldByResId[rid] = {
      enumName: (RT && Object.keys(RT).find((k) => Number(RT[k]) === Number(rid))) || null,
      held: v(safe(() => UD.Resource.getResource(Number(rid)))),
      need: need[rid],
    };
  }

  // ── 4) 分类复核 ────────────────────────────────────────────────────────────
  const thorCount = units.filter(
    (u) => Number(u.thor_group) > 0 || Number(u.glorious_science_group) > 0,
  ).length;
  const byType = {};
  for (const u of units) byType[String(u.type)] = (byType[String(u.type)] || 0) + 1;

  // ── 5) 输出 ────────────────────────────────────────────────────────────────
  const out = {
    at: new Date().toISOString(),
    reject: reject,
    queues: { healTotal: heal.length, wait: wait.length, repairing: repairing.length },
    summary: {
      waitByType: byType,
      waitThor: thorCount,
      waitNormal: units.length - thorCount,
      noArmy: units.filter((u) => !u.hasArmy).length,
      emptyCost: units.filter((u) => !u.costs.length).length,
      needByResId: need,
      heldByResId: heldByResId,
    },
    units: units,
    resourceFields: resourceFields,
    resourceTypeEnum: RT,
    notes: [
      'needByResId = 当前全部 state0 待修单位 repair_cost 之和（日志里那批是 49 个，若当前数变了以本行为准）。',
      'heldByResId 的 held 走 UserData.Resource.getResource(枚举)；enumName=null 说明该 resId 不是 ResourceType 枚举（可能是配置资源/材料 id），持有量看 resourceFields 或背包。',
      'resourceFields 里 Thor 即雷神元素（ResourceType.ThorElements=20）；若其数值≈日志里的持有量，则 resource_123001 就是该资源。',
    ],
    verdict: '',
  };
  const parts = [];
  parts.push(
    '待修 ' +
      units.length +
      ' 个（在修 ' +
      repairing.length +
      '）；雷神 ' +
      thorCount +
      ' / 普通 ' +
      (units.length - thorCount),
  );
  if (reject.net) parts.push('拒绝串译文：' + reject.net);
  const needIds = Object.keys(need);
  if (needIds.length === 1) {
    const rid = needIds[0];
    parts.push('材料 resId=' + rid + ' 需求 ' + need[rid] + '，持有 ' + heldByResId[rid].held);
  }
  out.verdict = parts.join('；');
  window.__qrProbe = out;
  console.log('[qr-probe] ' + out.verdict);
  console.log(out);
  return out;
})();
