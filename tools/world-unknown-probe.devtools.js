/**
 * 世界态「未知场景」取证探针 v1（控制台整段粘贴；只读：不发包、不写游戏数据）。
 *
 * 症状：面板头部胶囊显示「未知场景 · 大地图」（kind=unknown）。
 * 用途：按 core/world/state.js 的 kindOf 判定链逐门复核，并补采游戏侧 KVK/跨服登录/CSB 天梯信号，
 *   区分四种成因：① 跨服登录态有 crossType 未登记；② mapType 新枚举未入表；③ 信号未就绪/读取抛错；
 *   ④ CSB 跨服天梯（服对服积分赛）被当成本服图（登录包 crossFightZoneInfo 分配战斗区，见第 ④.5 门）。
 *
 * 用法：扩展已加载并登录游戏（Console 上下文 = top；面板能打开即 remote world 已注入）→ 整段粘贴。
 *   输出 out 同时挂到 window.__worldUnknownProbe，可 copy(JSON.stringify(out, null, 2)) 回贴。
 *   面板胶囊的 title 属性也有 Kind/Place/scene/reason 四元组，可与 out.snapshot 对照。
 *
 * 判读顺序：
 * - out.verdict：人话结论（先看这里）；
 * - out.gates：kindOf 第 ①-⑧ 门逐一命中情况（与 state.js 同序，hit=true 即落档依据）；
 * - out.drift：NWorldMapType 枚举与插件 KIND_OF_MAPTYPE 映射表的差异（多出的枚举=版本漂移）；
 * - out.gameSide：CrossUtils 静态位与谓词、NEightCountry 控制器、SeasonMatch 赛季信息、
 *   WorldMapCrossServerModel 战斗区（CSB）、UserData 候选字段。
 *
 * 只读边界：不调用发包 API；NEightCountryController.instance / SeasonMatchController.getInstance 的
 * 惰性初始化由游戏自身 getter 完成（游戏内部正常路径），探针只读它们的值。
 */
(() => {
  const P = window.pocketcc;
  if (!P || !P.worldState || !P.worldSignals || !P.game) {
    console.log(
      '[world-probe] window.pocketcc 未就绪：确认 Console 上下文选 top、扩展 remote world 已注入（面板能打开即满足）、已登录',
    );
    return;
  }

  /** 执行可能抛错的读取，异常不冒泡（worldSignals 内部会吞异常，这里直接调用游戏侧才能拿到原因）。 */
  const safe = (fn, tag) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: (tag ? tag + ': ' : '') + (e && e.message ? e.message : String(e)) };
    }
  };
  const val = (r, dflt) => (r && r.ok ? r.v : dflt);
  const fmt = (r) => (r && r.ok ? String(r.v) : 'THREW(' + ((r && r.err) || '?') + ')');

  /** 对象值压成可读短串，避免把 UserData 大对象整包抖出来。 */
  const brief = (v) => {
    if (v == null) return v;
    const t = typeof v;
    if (t === 'string') return v.length > 120 ? v.slice(0, 120) + '…' : v;
    if (t === 'number' || t === 'boolean') return v;
    if (t === 'object') {
      try {
        const s = JSON.stringify(v);
        return s.length > 240 ? s.slice(0, 240) + '…' : s;
      } catch (e) {
        return '[object]';
      }
    }
    return '[' + t + ']';
  };

  const getMod = (name) => {
    try {
      return P.game.get(name);
    } catch (e) {
      return null;
    }
  };
  const unwrap = (mod, keys) => {
    if (!mod) return null;
    for (const k of keys) if (mod[k]) return mod[k];
    return mod.default || mod;
  };
  const readInstance = (Cls) => {
    if (!Cls) return { inst: null, err: 'class-missing' };
    const cached = safe(() => Cls._instance);
    if (cached.ok && cached.v) return { inst: cached.v, err: '' };
    const live = safe(
      () => (typeof Cls.getInstance === 'function' ? Cls.getInstance() : Cls.instance),
      'instance',
    );
    return live.ok ? { inst: live.v || null, err: '' } : { inst: null, err: live.err };
  };

  // ── 1) 快照 + worldSignals 原始值 ───────────────────────────────────────────
  const snapshotRes = safe(() => P.worldState.refresh());
  const snap = val(snapshotRes, null);
  const S = P.worldSignals;
  const signalNames = [
    'ready',
    'mapType',
    'mapTypeName',
    'watchingType',
    'watchingTypeName',
    'pabBattleMap',
    'serverState',
    'serverStateName',
    'serverId',
    'originServerId',
    'crossLogin',
    'crossType',
    'crossFightZone',
    'fightServerId',
    'crossBattle',
    'tmServerType',
    'eightServerType',
    'sceneName',
    'sceneSemantic',
  ];
  const signals = {};
  for (const n of signalNames) signals[n] = safe(() => S[n]());
  const crossNames = [
    'anyServer',
    'cabMap',
    'tm',
    'master',
    'teamLegend',
    'newCab',
    'eni',
    'cq25',
    'c4',
    'c8',
    'c8s2',
  ];
  signals.cross = {};
  for (const n of crossNames) signals.cross[n] = safe(() => S.cross[n]());

  // ── 2) 游戏侧直读：CrossUtils / 枚举 / KVK 控制器 / 赛季信息 / UserData ──────
  // 2.1 CrossUtils 静态位与谓词：直接调用可拿到 worldSignals 吞掉的异常
  const cuMod = getMod('CrossUtils');
  const CU = unwrap(cuMod, ['CrossUtils']);
  const crossUtils = {
    found: !!CU,
    crossType: safe(() => CU.crossType),
    CrossTargetId: safe(() => CU.CrossTargetId),
    isCrossLogin: safe(() => CU.isCrossLogin),
    _tmServerType: safe(() => CU._tmServerType),
  };
  const cuPredicates = {};
  const cuMethodNames = [
    'isInAnyServer',
    'getIsCabMap',
    'isTMServer',
    'isMasterMatch',
    'isTeamLegendServer',
    'isNewCAB',
    'isEniNeutralMatch',
    'isCQ25NeutralMatch',
    'isC4',
    'isC8',
    'isC8S2',
    'isKVK',
    'isEightCountry',
    'isC4Open',
    'isC8Open',
    'isC8S2Open',
    'isPABServer',
    'isPabFighting',
  ];
  for (const n of cuMethodNames) {
    cuPredicates[n] =
      CU && typeof CU[n] === 'function'
        ? safe(() => CU[n]())
        : { ok: false, err: 'method-missing' };
  }
  const judgeKVK = {};
  for (const n of [2, 4, 6, 8, 12]) {
    judgeKVK[n] =
      CU && typeof CU.judgeKVK === 'function'
        ? safe(() => CU.judgeKVK(n))
        : { ok: false, err: 'method-missing' };
  }
  // 源码公式复算：judgeKVK(n) = (1 | UserData.eightServerType) - 1 === n
  const est = Number(val(signals.eightServerType, 0)) || 0;
  const judgeCalc = {};
  for (const n of [2, 4, 6, 8, 12]) judgeCalc[n] = (1 | est) - 1 === n;

  // 2.2 NWorldMapCoreBiz 原值与枚举（enum 挂在原始 namespace 上）
  const bizMod = getMod('NWorldMapCoreBiz');
  const biz = unwrap(bizMod, ['NWorldMapCoreBiz']);
  const mapBiz = {
    found: !!biz,
    mapType: safe(() => biz && biz.mapType),
    currentMapType: safe(() => biz && biz._currentMapType),
    watchingType: safe(() => biz && biz.watchingType),
  };
  const enumTable = (e) => {
    const byNum = {};
    const byName = {};
    let numeric = 0;
    if (!e) return { byNum, byName, shape: 'missing' };
    for (const k of Object.keys(e)) {
      const v = e[k];
      if (typeof v === 'string' && /^-?\d+$/.test(k)) {
        byNum[Number(k)] = v;
        numeric++;
      } else if (typeof v === 'number') {
        byName[k] = v;
      }
    }
    return { byNum, byName, shape: numeric ? 'numeric' : 'other' };
  };
  const mapTypeEnum = enumTable(bizMod && bizMod.NWorldMapType);
  const watchingEnum = enumTable(bizMod && bizMod.WatchingBattleType);

  // 2.3 插件映射表（与 core/world/state.js KIND_OF_MAPTYPE 同源手抄；仅用于漂移判定）
  const KIND_OF_MAPTYPE = {
    world: 'homeland',
    world_withBoder: 'homeland',
    world_NTerrain: 'homeland',
    world_NTerrain_border: 'homeland',
    sq_2026: 'homeland',
    sq_nomal: 'homeland',
    cnc_26: 'cnc25',
    cnc_high_26: 'cnc25',
    pab: 'pab',
    cab: 'wushuang',
    new_cab: 'wushuang',
    master: 'wushuang',
    c4: 'kvk_c4',
    kvk: 'kvk_c8',
    kvk_s2: 'kvk_c8s2',
    cnc: 'cnc',
    cnc_high: 'cnc',
    cnc_25: 'cnc25',
    cnc_high_25: 'cnc25',
    adp_war: 'adp_war',
  };
  const drift = {
    newMapTypeEnumNames: Object.keys(mapTypeEnum.byName).filter((n) => !(n in KIND_OF_MAPTYPE)),
    missingKnownNames: Object.keys(KIND_OF_MAPTYPE).filter((n) => !(n in mapTypeEnum.byName)),
  };

  // 2.4 NEightCountryController（KVK 真机服务器形态位宿主）
  const necMod = getMod('NEightCountryController');
  const NEC = unwrap(necMod, ['NEightCountryController']);
  const necRead = readInstance(NEC);
  const necInst = necRead.inst;
  const neightCountry = {
    classFound: !!NEC,
    hasRealFactory: !!(NEC && NEC.realEightCountryController),
    instance: !!necInst,
    instanceErr: necRead.err,
    serverType: necInst ? safe(() => necInst.serverType) : { ok: false, err: 'no-instance' },
    nowOpenType: necInst ? safe(() => necInst.nowOpenType) : { ok: false, err: 'no-instance' },
    openStaus: necInst ? safe(() => necInst.openStaus) : { ok: false, err: 'no-instance' },
    kvkInfo: necInst
      ? safe(() => {
          const K = necInst.KvkData;
          if (!K) return null;
          return {
            infoId: K.info && K.info.id,
            season: K.info && K.info.season,
            cur: K.info && K.info.cur,
            sid: K.c_info && K.c_info.sid,
            stage: K.c_info && K.c_info.stage,
          };
        })
      : { ok: false, err: 'no-instance' },
  };

  // 2.5 SeasonMatchController（登录包 seasonInfo.mapId：1=八国 / 2=四国 / 3=八国S2）
  const smMod = getMod('SeasonMatchController');
  const SM = unwrap(smMod, ['SeasonMatchController']);
  const smRead = readInstance(SM);
  const smInst = smRead.inst;
  const seasonMatch = {
    classFound: !!SM,
    hasRealFactory: !!(SM && SM.realSeasonMatchController),
    instance: !!smInst,
    instanceErr: smRead.err,
    seasonData: smInst
      ? safe(() => {
          const d = smInst.seasonData;
          return d
            ? { mapId: d.mapId, startTimeSec: d.startTimeSec, endTimeSec: d.endTimeSec }
            : null;
        })
      : { ok: false, err: 'no-instance' },
    isMarching: smInst ? safe(() => smInst.isMarching()) : { ok: false, err: 'no-instance' },
    isC4Marching: smInst ? safe(() => smInst.isC4Marching()) : { ok: false, err: 'no-instance' },
    isC8Marching: smInst ? safe(() => smInst.isC8Marching()) : { ok: false, err: 'no-instance' },
    isC8S2Marching: smInst
      ? safe(() => smInst.isC8S2Marching())
      : { ok: false, err: 'no-instance' },
  };

  // 2.6 GameTools.isKVK（游戏自身形态位总闸）
  const gtMod = getMod('GameTools');
  const GT = unwrap(gtMod, ['GameTools']);
  const gameTools = {
    found: !!GT,
    isKVK:
      GT && typeof GT.isKVK === 'function'
        ? safe(() => GT.isKVK())
        : { ok: false, err: 'method-missing' },
  };

  // 2.7 WorldMapCrossServerModel（CSB 跨服天梯单例：登录包 crossFightZoneInfo/crossServer 落地）
  const csmMod = getMod('WorldMapCrossServerModel');
  const CSM = unwrap(csmMod, ['WorldMapCrossServerModel']);
  const csmRead = readInstance(CSM);
  const crossServerModel = {
    classFound: !!CSM,
    instance: !!csmRead.inst,
    instanceErr: csmRead.err,
    SelfFightZone: csmRead.inst
      ? safe(() => csmRead.inst.SelfFightZone)
      : { ok: false, err: 'no-instance' },
    DstFightZone: csmRead.inst
      ? safe(() => csmRead.inst.DstFightZone)
      : { ok: false, err: 'no-instance' },
  };

  // 2.8 UserData / GLOBAL 候选字段（只列标量与短对象）
  const dcMod = getMod('DataCenter');
  const DC = dcMod && (dcMod.DataCenter || dcMod.default || dcMod);
  const UD = DC && DC.DATA && DC.DATA.UserData;
  const userData = { found: !!UD, picked: {}, scanned: {} };
  if (UD) {
    for (const k of [
      'ServerId',
      'OriginServerId',
      'ServerState',
      'eightServerType',
      'crossType',
      'FightServerId',
      'csbServerId',
      'JumpServer',
      'kvk',
      'seasonInfo',
    ]) {
      userData.picked[k] = safe(() => brief(UD[k]));
    }
    let n = 0;
    for (const k of Object.keys(UD)) {
      if (n >= 60) break;
      if (!/server|cross|kvk|csb|season|eight|battle/i.test(k)) continue;
      userData.scanned[k] = safe(() => brief(UD[k]));
      n++;
    }
  }
  const globalData = DC && DC.DATA && DC.DATA.GLOBAL;
  const globals = {};
  if (globalData) {
    for (const k of Object.keys(globalData)) {
      if (!/cross|jump|server/i.test(k)) continue;
      globals[k] = safe(() => brief(globalData[k]));
    }
  }

  // ── 3) kindOf 逐门复算（与 core/world/state.js 同序） ───────────────────────
  const flag = (n) => {
    const r = signals.cross[n];
    return r && r.ok ? r.v : undefined;
  };
  const gates = [];
  const gate = (id, hit, input, note) =>
    gates.push({
      id: id,
      hit: !!hit,
      input: input === undefined ? 'undefined' : input,
      note: note || '',
    });
  const genOfCanyon = () => {
    if (flag('newCab') === true) return 'ava';
    if (flag('tm') === true) return 'tm';
    if (flag('master') === true) return 'master';
    if (flag('teamLegend') === true) return 'legend';
    if (val(signals.mapTypeName) === 'cab') return 'thunder';
    return 'none';
  };
  let replayRes;
  if (val(signals.ready) !== true) {
    gate('0-ready', true, val(signals.ready), 'NWorldMapCoreBiz 不在场 → homeland/biz-not-ready');
    replayRes = { kind: 'homeland', gen: 'none', reason: 'biz-not-ready' };
  } else {
    gate('0-ready', false, val(signals.ready));
    if (val(signals.pabBattleMap) === true) {
      gate('1-pab', true, true, 'watchingType=PAB 或秘境适配器为真');
      replayRes = { kind: 'pab', gen: 'none', reason: 'watching-pab' };
    } else {
      gate('1-pab', false, val(signals.pabBattleMap));
      const canyon = {
        newCab: flag('newCab'),
        tm: flag('tm'),
        master: flag('master'),
        teamLegend: flag('teamLegend'),
      };
      if (Object.keys(canyon).some((k) => canyon[k] === true)) {
        gate('2-canyon', true, canyon, '任一峡谷谓词为真');
        replayRes = { kind: 'wushuang', gen: genOfCanyon(), reason: 'cross-predicate' };
      } else {
        gate('2-canyon', false, canyon);
        if (flag('eni') === true) {
          gate('3-eni', true, true);
          replayRes = { kind: 'cnc', gen: 'none', reason: 'cross-eni' };
        } else if (flag('cq25') === true) {
          gate('3-cq25', true, true);
          replayRes = { kind: 'cnc25', gen: 'none', reason: 'cross-cq25' };
        } else {
          gate('3-eni/cq25', false, { eni: flag('eni'), cq25: flag('cq25') });
          if (flag('c4') === true) {
            gate('4-c4', true, true);
            replayRes = { kind: 'kvk_c4', gen: 'none', reason: 'cross-c4' };
          } else if (flag('c8') === true) {
            gate('4-c8', true, true);
            replayRes = { kind: 'kvk_c8', gen: 'none', reason: 'cross-c8' };
          } else if (flag('c8s2') === true) {
            gate('4-c8s2', true, true);
            replayRes = { kind: 'kvk_c8s2', gen: 'none', reason: 'cross-c8s2' };
          } else {
            gate('4-kvk', false, { c4: flag('c4'), c8: flag('c8'), c8s2: flag('c8s2') });
            // ④.5 跨服天梯（CSB）：登录包 crossFightZoneInfo 分配战斗区（self/dst>0）；
            // 兜底：跨服登录 + ServerState=Fight + FightServerId>0（符号漂移时 zone 取不到）。
            const zone = val(signals.crossFightZone) || { self: 0, dst: 0 };
            const fightSid = Number(val(signals.fightServerId, 0)) || 0;
            const inFightState =
              val(signals.serverStateName) === 'Fight' || val(signals.serverState) === 3;
            const crossBattle =
              (zone.self > 0 && zone.dst > 0) ||
              (val(signals.crossLogin) === true && inFightState && fightSid > 0);
            gate(
              '4.5-csb',
              crossBattle,
              {
                zone: zone,
                crossLogin: val(signals.crossLogin),
                serverState: val(signals.serverStateName),
                fightServerId: fightSid,
              },
              crossBattle ? '跨服天梯（CSB）战斗区已分配' : '',
            );
            if (crossBattle) {
              replayRes = { kind: 'csb', gen: 'none', reason: 'cross-battle' };
            } else if (flag('cabMap') === true) {
              gate('5-cabmap', true, true, '单项谓词都拿不到，但峡谷总闸为真');
              replayRes = { kind: 'wushuang', gen: genOfCanyon(), reason: 'cross-cabmap' };
            } else {
              gate('5-cabmap', false, flag('cabMap'));
              const crossLogin = val(signals.crossLogin) === true;
              const crossType = val(signals.crossType);
              if (crossLogin && crossType === 7) {
                gate('6-crossLogin', true, { crossLogin: true, crossType: 7 }, 'crossType=7 盟决');
                replayRes = { kind: 'adp_war', gen: 'none', reason: 'cross-login-adp' };
              } else if (crossLogin) {
                gate(
                  '6-crossLogin',
                  true,
                  { crossLogin: true, crossType: crossType },
                  '跨服登录成立但 crossType 未登记 → unknown',
                );
                replayRes = {
                  kind: 'unknown',
                  gen: 'none',
                  reason: 'cross-login-type-' + crossType,
                };
              } else {
                gate('6-crossLogin', false, { crossLogin: crossLogin, crossType: crossType });
                const mt = val(signals.mapTypeName, '');
                const mapped = KIND_OF_MAPTYPE[mt];
                if (mapped) {
                  gate(
                    '7-maptype',
                    true,
                    { mapType: val(signals.mapType), mapTypeName: mt },
                    mapped,
                  );
                  replayRes = {
                    kind: mapped,
                    gen: mapped === 'wushuang' ? genOfCanyon() : 'none',
                    reason: 'maptype-' + mt,
                  };
                } else if (mt) {
                  gate('8-fallback', true, { mapTypeName: mt, mapped: null }, '有枚举名但未入表');
                  replayRes = { kind: 'unknown', gen: 'none', reason: 'maptype-' + mt };
                } else {
                  gate('8-fallback', true, { mapTypeName: mt }, '无 mapType 名 → no-signal');
                  replayRes = { kind: 'unknown', gen: 'none', reason: 'no-signal' };
                }
              }
            }
          }
        }
      }
    }
  }

  // ── 4) 结论（人话） ────────────────────────────────────────────────────────
  const reason = snap ? String(snap.reason || '') : '';
  const verdictParts = [];
  if (!snap) {
    verdictParts.push('快照采集异常：' + snapshotRes.err);
  } else {
    verdictParts.push(
      '面板显示 kind=' +
        snap.kind +
        ' place=' +
        snap.place +
        ' phase=' +
        snap.phase +
        ' reason=' +
        (snap.reason || '-'),
    );
  }
  const sid = val(signals.serverId);
  const oid = val(signals.originServerId);
  if (/^biz-not-ready$/.test(reason)) {
    verdictParts.push(
      '信号未就绪：NWorldMapCoreBiz 不在场（引擎早期/未登录），按 homeland 放行，不是漂移。',
    );
  } else if (reason === 'cross-battle') {
    const z = val(signals.crossFightZone) || { self: 0, dst: 0 };
    verdictParts.push(
      '落档依据：跨服天梯（CSB）战斗区已分配（crossFightZone self=' +
        z.self +
        ' / dst=' +
        z.dst +
        '，FightServerId=' +
        val(signals.fightServerId) +
        '），面板应显示「跨服天梯」，不是 unknown。',
    );
  } else if (/^cross-login-type-/.test(reason)) {
    const n = reason.slice('cross-login-type-'.length);
    verdictParts.push(
      '直接原因：kindOf 第⑥步「跨服登录态」只给 crossType=7（盟决）留了档，当前 crossType=' +
        n +
        '，其余形态一律 unknown（保守暂停）。',
    );
    verdictParts.push(
      '跨服登录成立：ServerId=' + sid + '，OriginServerId=' + oid + '（连接服≠原籍服）。',
    );
    const z = val(signals.crossFightZone) || { self: 0, dst: 0 };
    if (z.self > 0 && z.dst > 0) {
      verdictParts.push(
        '这是跨服天梯（CSB 服对服积分赛）：crossFightZoneInfo self=' +
          z.self +
          ' / dst=' +
          z.dst +
          '，FightServerId=' +
          val(signals.fightServerId) +
          '；crossType=' +
          n +
          ' 是 CSB 换服登录的常态值，不是 KVK。' +
          '新版 kindOf 第 ④.5 门按 crossBattle() 落 csb；仍显示本段说明扩展未更新到该版本。',
      );
    }
    const cuCrossType = val(crossUtils.crossType);
    if (cuCrossType !== undefined && String(cuCrossType) !== String(n)) {
      verdictParts.push(
        '注意：worldSignals.crossType 读到 ' +
          n +
          '，而 CrossUtils.crossType 原值为 ' +
          cuCrossType +
          '（模块未就绪时 worldSignals 会把异常兜底成 0，需以原值为准）。',
      );
    }
    const evidence = [];
    if (val(signals.serverStateName) === 'Fight' || val(signals.serverState) === 3) {
      evidence.push('ServerState=Fight（天梯战斗阶段）');
    }
    const md = val(seasonMatch.seasonData);
    if (md && md.mapId != null) {
      evidence.push('SeasonMatch.seasonData.mapId=' + md.mapId + '（1=八国 / 2=四国 / 3=八国S2）');
    }
    const necSt = val(neightCountry.serverType);
    if (typeof necSt === 'number' && necSt) {
      evidence.push('EightCountry.serverType=' + necSt + '（位 8=四国 / 位 4=八国）');
    }
    evidence.push(
      'CrossUtils: isC4=' +
        fmt(cuPredicates.isC4) +
        ' isC8=' +
        fmt(cuPredicates.isC8) +
        ' isC8S2=' +
        fmt(cuPredicates.isC8S2) +
        ' isKVK=' +
        fmt(cuPredicates.isKVK),
    );
    if (val(gameTools.isKVK) === true) evidence.push('GameTools.isKVK()=true');
    verdictParts.push('KVK 证据：' + evidence.join('；'));
    if (z.self > 0 && z.dst > 0) {
      verdictParts.push(
        '结论：crossType 未登记是直接原因；本次已采到 CSB 战斗区信号（见上），按第 ④.5 门落 csb 即可，无需 KVK 折算。',
      );
    } else if ((md && md.mapId != null) || (typeof necSt === 'number' && (necSt & 12) !== 0)) {
      verdictParts.push(
        '结论：游戏实际在跨服天梯（KVK）战场，插件缺少「换服重连后按赛季/服务器形态位补档」的判据，故落 unknown 并把声明了 kinds 的 feat 保守 pause。' +
          '修复方向：crossLogin 分支里用 seasonData.mapId 或 EightCountry.serverType 位折算 kvk_c4/kvk_c8/kvk_c8s2。',
      );
    } else {
      verdictParts.push(
        '结论：crossType 未登记是直接原因；本次未采到确定的 KVK 形态信号，需看 gameSide.seasonMatch / neightCountry / crossUtils 的空值与异常再定。',
      );
    }
  } else if (/^maptype-/.test(reason)) {
    const name = reason.slice('maptype-'.length);
    if (!name) {
      verdictParts.push(
        '直接原因：mapType 原值=' +
          val(signals.mapType) +
          '，但 NWorldMapType 取不到枚举名（mapBiz/enum 符号漂移或模块未就绪）→ 第⑧步 no-signal。',
      );
    } else if (!(name in KIND_OF_MAPTYPE)) {
      verdictParts.push(
        '直接原因：游戏新增了 mapType=' +
          name +
          '（数值 ' +
          val(signals.mapType) +
          '），插件 KIND_OF_MAPTYPE 未收录 → 第⑧步 unknown。属版本漂移，按枚举语义补表即可。',
      );
    } else {
      verdictParts.push(
        'mapType 反查命中 ' + name + '，但快照仍 unknown，复核 snapshot 与 replay 是否不一致。',
      );
    }
  } else if (reason === 'no-signal') {
    verdictParts.push(
      '直接原因：信号就绪但 mapType 取不到枚举名（mapType=' +
        val(signals.mapType) +
        '），落第⑧步 no-signal；看 drift 与 mapBiz 是否为空。',
    );
  } else if (reason) {
    verdictParts.push(
      '快照已落档 ' + reason + '，不是 unknown 判据链；若面板仍显示未知场景，可能是旧帧。',
    );
  }
  if (snap && replayRes && (snap.kind !== replayRes.kind || snap.reason !== replayRes.reason)) {
    verdictParts.push(
      '注意：快照与本次实时复算不一致（快照 ' +
        snap.kind +
        '/' +
        snap.reason +
        '，复算 ' +
        replayRes.kind +
        '/' +
        replayRes.reason +
        '），面板可能停在旧帧或刚刚切场景。',
    );
  }
  if (drift.newMapTypeEnumNames.length) {
    verdictParts.push(
      '漂移提示：游戏 NWorldMapType 多出插件未收录的枚举 ' +
        drift.newMapTypeEnumNames.join(',') +
        '。',
    );
  }

  // ── 5) 输出 ────────────────────────────────────────────────────────────────
  const out = {
    at: new Date().toISOString(),
    snapshot: snap,
    replay: replayRes,
    gates: gates,
    drift: drift,
    signals: signals,
    gameSide: {
      crossUtils: Object.assign({}, crossUtils, {
        predicates: cuPredicates,
        judgeKVK: judgeKVK,
        judgeCalc: judgeCalc,
      }),
      mapBiz: mapBiz,
      enums: { mapType: mapTypeEnum, watching: watchingEnum },
      neightCountry: neightCountry,
      seasonMatch: seasonMatch,
      gameTools: gameTools,
      crossServerModel: crossServerModel,
      userData: userData,
      globals: globals,
    },
    notes: [
      'CrossUtils.isCrossLogin 只由 CSB 换服路径（CommonTools.sureCrossServer）置 true；KVK 路径（eightCountryEnterCrossServer→GS_TO_KVK）不走它，故 false 不代表非跨服登录。',
      'KVK 换服登录后 mapType 仍可能折回 world_NTerrain_border(202)（setMapTmxData 只认 judgeKVK，而 eightServerType 未必更新），不能靠 mapType 反查。',
      'SeasonMatch.seasonData.mapId：1=八国(C8) / 2=四国(C4) / 3=八国S2(C8S2)，来自登录包 seasonInfo。',
      'CSB 跨服天梯判据：登录包 crossFightZoneInfo={self_fight_zone,dst_fight_zone,server_id}（战斗中 self/dst>0，Reward 阶段回 0/0）；crossServer[0].k 落 UserData.FightServerId（敌区登录时=原籍服）；crossType=0、server_type=2 均为常态值，不能当判据。',
    ],
    verdict: verdictParts.join(' '),
  };
  window.__worldUnknownProbe = out;
  console.log('[world-probe] ' + out.verdict);
  console.log(out);
  return out;
})();
