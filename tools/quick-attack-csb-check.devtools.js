/**
 * 天梯（CSB）遗迹快捷键「按 1-8 不增援」全链路自检 v1（控制台整段粘贴；只读：不发包、不写游戏数据）。
 *
 * 症状：跨服天梯里打开己盟遗迹面板（王者遗迹-守卫 X），按 1-8 没有任何反应；本服同样操作正常。
 * 用途：一次粘贴把快捷键从「代码版本 → 世界态档位 → reactor 活跃 → 面板登记 → 按键监听」逐环核对，
 *   并直接查 cc 场景树里的遗迹面板实例（_siteData 坐标、onShow 是否走包装）与前置闸预判，
 *   直接指出断在哪一环，避免在日志里猜。
 *
 * 用法（顺序很重要）：
 *   1) 游戏里点开那个己盟遗迹面板（面板保持打开）；
 *   2) Console 上下文 = top，整段粘贴；
 *   3) 输出同时挂 window.__qaCheck，可 copy(JSON.stringify(__qaCheck, null, 2)) 回贴。
 *
 * 判读：先看 out.verdict（人话结论），再看 out.runtime / world / reactor / panel / keydown 各段。
 * 只读边界：不调用发包 API；getEventListeners 仅 DevTools console 可用，缺失时该项为 unavailable。
 */
/* global __PCC_VERSION__, getEventListeners */
(() => {
  const P = window.pocketcc;
  if (!P || !P.worldState || !P.worldSignals || !P.reactor || !P.game) {
    console.log(
      '[qa-check] window.pocketcc 未就绪：确认 Console 上下文选 top、扩展 remote world 已注入（面板能打开即满足）、已登录',
    );
    return;
  }

  const safe = (fn, tag) => {
    try {
      return { ok: true, v: fn() };
    } catch (e) {
      return { ok: false, err: (tag ? tag + ': ' : '') + (e && e.message ? e.message : String(e)) };
    }
  };
  const val = (r, dflt) => (r && r.ok ? r.v : dflt);

  const out = {
    at: new Date().toISOString(),
    href: location.href,
    runtime: null,
    world: null,
    signals: null,
    reactor: null,
    panel: null,
    keydown: null,
    config: null,
    verdict: [],
  };

  // ── 1) 运行时版本：跑的到底是不是「kinds 已放行 csb」的新代码 ─────────────────
  const specs = val(
    safe(() => P.reactor.list(), 'reactor.list'),
    [],
  );
  const qa = (specs || []).find((s) => s && s.id === 'quickAttack') || null;
  out.runtime = {
    quickAttackRegistered: !!qa,
    kinds: qa && Array.isArray(qa.kinds) ? qa.kinds.slice() : null,
    kindsHasCsb: !!(qa && Array.isArray(qa.kinds) && qa.kinds.indexOf('csb') !== -1),
    places: qa && Array.isArray(qa.places) ? qa.places.slice() : null,
    version: typeof __PCC_VERSION__ !== 'undefined' ? __PCC_VERSION__ : null,
  };

  // ── 2) 世界态：kindOf 是否落 csb ─────────────────────────────────────────────
  const snap = val(
    safe(() => P.worldState.refresh(), 'worldState.refresh'),
    null,
  );
  out.world = snap
    ? {
        kind: snap.kind,
        place: snap.place,
        phase: snap.phase,
        gen: snap.gen,
        reason: snap.reason,
        crossMap: snap.crossMap,
        watching: snap.watching,
        ready: snap.ready,
      }
    : { error: 'refresh failed' };

  const S = P.worldSignals;
  const sigNames = [
    'crossLogin',
    'serverId',
    'originServerId',
    'serverState',
    'serverStateName',
    'fightServerId',
    'crossFightZone',
    'crossBattle',
    'mapType',
    'mapTypeName',
    'sceneName',
    'sceneSemantic',
  ];
  out.signals = {};
  for (const n of sigNames) {
    const r = safe(() => S[n](), n);
    out.signals[n] = r.ok ? r.v : 'THREW(' + r.err + ')';
  }

  // ── 3) reactor 活跃：quickAttack 是否 running（pause 时面板不登记、按键全静默）────
  out.reactor = {};
  for (const id of ['quickAttack', 'autoDefense', 'quickRepair', 'imperialDecree']) {
    const r = safe(() => P.reactor.isRunning(id), 'isRunning(' + id + ')');
    out.reactor[id] = r.ok ? r.v : 'THREW(' + r.err + ')';
  }

  // ── 4) 面板类解析 + onShow 包装痕迹（启发式，仅辅助）─────────────────────────
  const mod = val(
    safe(() => P.game.get('WorldSitePanelV4'), 'game.get(WorldSitePanelV4)'),
    null,
  );
  // quick-attack 的 hookSpec 只认 mod.default（游戏模块为 ES 命名空间导出）；这里同步核对形状，避免「类在但取不到」
  const modKeys = mod && typeof mod === 'object' ? Object.keys(mod).slice(0, 12) : null;
  const Klass = (mod && mod.default) || null;
  let onShowSrc = '';
  if (Klass && Klass.prototype && typeof Klass.prototype.onShow === 'function') {
    onShowSrc = String(Klass.prototype.onShow);
  }
  out.panel = {
    moduleKeys: modKeys,
    defaultFound: !!Klass,
    // wrapper 由 wrapProto 生成，压缩后仍保留显式 apply(this, arguments) 调用
    onShowWrappedHint: /apply\(this,\s*arguments\)/.test(onShowSrc),
    onShowSourceHead: onShowSrc ? onShowSrc.slice(0, 120) : null,
  };

  // ── 5) 按键监听：监听在 feat 运行期常驻（window 捕获，run 挂 / pause 摘）；老版本曾挂 document，两处都收
  // 识别特征：onKeyDown 源码里独有的日志字面量（压缩后字符串保留）。
  const keyMark = 'attack blocked by panel gate';
  const kd = { available: false, listeners: [] };
  try {
    if (typeof getEventListeners === 'function') {
      kd.available = true;
      const collect = (target, name) => {
        const ls = getEventListeners(target).keydown || [];
        return ls.map((l) => {
          const src = String(l.listener || '');
          return {
            target: name,
            capture: !!l.useCapture,
            quickAttack: src.indexOf(keyMark) !== -1,
            head: src.slice(0, 80),
          };
        });
      };
      kd.listeners = collect(window, 'window').concat(collect(document, 'document'));
    }
  } catch (e) {
    kd.error = '' + e;
  }
  kd.quickAttackAttached = kd.listeners.some((l) => l.quickAttack);
  out.keydown = kd;

  // ── 6) 面板实例检测（cc 场景树，只读）：面板是否在场、_siteData 是否有坐标、onShow 是否走包装
  // 组件引用只留 IIFE 局部变量（cc 组件带循环引用，绝不能进 JSON 输出）。
  const stage = { sceneName: null, panels: [], activeSite: null, err: '' };
  let stageComp = null;
  let stageSite = null;
  try {
    const scene = cc && cc.director && cc.director.getScene ? cc.director.getScene() : null;
    stage.sceneName = scene ? scene.name : null;
    const stack = scene ? [scene] : [];
    while (stack.length) {
      const n = stack.pop();
      const comps =
        n._components || (typeof n.getComponents === 'function' ? n.getComponents() : []);
      for (let i = 0; i < comps.length; i++) {
        const c = comps[i];
        if (!c) continue;
        const sd = c._siteData || c.SiteData;
        if (!sd) continue;
        const rec = {
          node: n.name,
          active: !!n.activeInHierarchy,
          viewType: c._ViewType != null ? c._ViewType : null,
          x: sd.X != null ? sd.X : null,
          y: sd.Y != null ? sd.Y : null,
          pointId: sd.PointId != null ? sd.PointId : null,
          state: sd.State,
          csbopt: sd.Csbopt,
          ownerAid: sd.Owner ? sd.Owner.Aid : null,
          initParams: c._initParams
            ? { siteId: c._initParams.siteId, serverId: c._initParams.serverId }
            : null,
          onShowIsProtoWrapped: !!(Klass && c.onShow === Klass.prototype.onShow),
        };
        if (stage.panels.length < 8) stage.panels.push(rec);
        if (!stage.activeSite && rec.active && rec.viewType == null) {
          stage.activeSite = rec;
          stageComp = c;
          stageSite = sd;
        }
      }
      const ch = n.children || [];
      for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
    }
  } catch (e) {
    stage.err = '' + e;
  }
  out.stage = stage;

  // ── 6.2) 前置闸预判：用面板块直接复算 siteGate（等价于按键那一刻的拦截面）──────
  const gateSim = {
    inAlliance: null,
    allianceAid: null,
    battleOfRelics: null,
    mine: null,
    block: null,
  };
  try {
    if (stageSite && stageComp) {
      const dc = P.game.get('DataCenter');
      const ud = dc && dc.DATA ? dc.DATA.UserData : null;
      const al = ud && ud.Alliance;
      if (ud) {
        try {
          gateSim.inAlliance =
            al && typeof al.isInAlliance === 'function' ? !!al.isInAlliance() : null;
        } catch (e) {
          gateSim.inAlliance = 'THREW';
        }
        gateSim.allianceAid = al ? al.Aid : null;
        try {
          gateSim.battleOfRelics = P.gameApi.gameData.functionOnValue('Battle_of_relics');
        } catch (e) {
          gateSim.battleOfRelics = 'THREW';
        }
        const mine =
          gateSim.inAlliance === true &&
          stageSite.Owner &&
          String(stageSite.Owner.Aid) === String(al.Aid);
        gateSim.mine = !!mine;
        if (gateSim.inAlliance === false) gateSim.block = 'not-in-alliance';
        else if (mine && gateSim.battleOfRelics === false && stageSite.State !== 1)
          gateSim.block = 'relics-off-not-fight';
        else if (
          !mine &&
          stageSite.State === 2 &&
          stageSite.Owner &&
          String(stageSite.Owner.Aid) !== String(al.Aid)
        )
          gateSim.block = 'peace-not-ours';
      }
    }
  } catch (e) {
    gateSim.error = '' + e;
  }
  out.gateSim = gateSim;

  // ── 7) 配置：功能开关（defaults.enabled=false，用户需在面板里打开）──────────────
  const finish = () => {
    // ── 结论：按链路顺序给唯一断点结论 ──────────────────────────────────────
    const v = out.verdict;
    if (!out.runtime.kindsHasCsb) {
      v.push('① 运行的是旧代码（quickAttack.kinds 不含 csb）→ 重载扩展 + 刷新游戏页，两者缺一不可');
    }
    if (out.world.kind !== 'csb') {
      v.push(
        '② 世界态未落 csb（kind=' +
          out.world.kind +
          ', reason=' +
          out.world.reason +
          '）→ 回贴 out.signals 与 out.world；crossBattle/crossFightZone 是主判据',
      );
    }
    if (out.reactor.quickAttack !== true) {
      v.push('③ quickAttack 未运行（reactor 门控 pause 或功能开关未开）→ 看面板开关与 world 日志');
    }
    if (
      out.reactor.quickAttack === true &&
      out.keydown.available &&
      !out.keydown.quickAttackAttached
    ) {
      v.push(
        '④ 遗迹面板未登记且无按键监听（window/document 都没有 quick-attack 监听）→ 要么 feat 未运行（reactor 坑），要么跑的本脚本时面板没开；新版本按键时还有懒登记兜底，正常应能自愈',
      );
    }
    const sp = out.stage && out.stage.activeSite;
    if (!sp && out.keydown.available && !out.keydown.quickAttackAttached) {
      v.push('⑥ cc 场景树里没有已激活的遗迹面板实例（面板没开或已关）→ 先点开面板再跑本脚本');
    }
    if (sp) {
      if (sp.x == null || sp.y == null) {
        v.push(
          '⑥ 面板在，但 _siteData 缺 X/Y（x=' +
            sp.x +
            ', y=' +
            sp.y +
            '）→ readSiteTarget 返回 null，必然不登记',
        );
      }
      if (sp.onShowIsProtoWrapped === false) {
        v.push('⑥ 面板实例的 onShow 不是插件的包装（被实例属性遮蔽）→ 钩子失效，需要换挂法');
      }
      if (
        sp.x != null &&
        sp.y != null &&
        out.keydown.available &&
        !out.keydown.quickAttackAttached
      ) {
        v.push(
          '⑥ 面板在且有坐标，但没挂按键监听 → 看 onPanelShow 出口：新 build 日志 "panel active." / "panel shown while paused" / "panel shown without tile coords"',
        );
      }
      if (out.gateSim && out.gateSim.block) {
        v.push(
          '⑦ 预案：就算登记成功，按键也会被前置闸拦（reason=' +
            out.gateSim.block +
            '）→ gateSim 全量见输出（mine/battleOfRelics/state）',
        );
      }
    }
    if (
      out.runtime.kindsHasCsb &&
      out.world.kind === 'csb' &&
      out.reactor.quickAttack === true &&
      (!out.keydown.available || out.keydown.quickAttackAttached)
    ) {
      v.push(
        '⑤ 链路已就绪 → 现在按 1-8，日志应出现上述任一：attack ok / attack rejected / attack blocked by panel gate / no free march slot',
      );
    }
    if (!v.length) v.push('链路各环未见异常，回贴完整 JSON 与操作后的日志再判');

    console.log('[qa-check] ' + JSON.stringify(out, null, 2));
    console.log('[qa-check] 结论：\n- ' + out.verdict.join('\n- '));
    window.__qaCheck = out;
  };

  safe(() => {
    P.storage
      .get('pocketcc.feat.quickAttack')
      .then((c) => {
        out.config = c
          ? { enabled: c.enabled === true, skinSwapEnabled: c.skinSwapEnabled === true }
          : null;
      })
      .catch((e) => {
        out.config = { error: '' + e };
      })
      .then(finish);
    return null;
  }, 'storage.get');
})();
