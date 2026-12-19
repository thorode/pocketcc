/**
 * 快速修理 · 面板与自动循环（feat 层）。
 *
 * 维修引擎（快照/决策/发包/在途去重/幻影回灌）在 core/repair/index.js，与 feat 启用态解耦：
 * 战备坞补员经 core/repair-capability 中性句柄随时可读/可执行，本 feat 只负责「什么时候自动跑」。
 * 协议字典、去重不变式与合规说明见 core/repair/index.js 头部。
 *
 * 本模块：
 *   - 面板 descriptor（三场地维修矩阵 + 钻石日上限 + 今日已用）；
 *   - push 唤醒（10120 / 13006 / 无双四模式队列变化）+ 慢心跳兜底；
 *   - pass 串行化由引擎负责：本 feat 的 pass 与战备坞 execute 排队共用同一在途令牌表，不会第二枪。
 *   - 配置经 configure() 灌入引擎；reactor 对未启用功能的重推也会经 toModuleCfg 同步，
 *     面板里配好的矩阵/加速方式在关闭自动循环后仍被战备坞按需执行沿用。
 */
import { reactor } from '../../../core/reactor.js';
import { createCycle } from '../../../core/cycle.js';
import { createLog } from '../../../core/log.js';
import {
  IDLE_TICK_MS,
  configure as configureService,
  defaultConfig,
  goldLedger,
  migrateConfig,
  nextDelayMs,
  normalize,
  pass,
  ready,
  rejectStreakNow,
  venueMatrixSelectField,
} from '../../../core/repair/index.js';
import {
  PUSH_AVA_HOSPITAL_CHANGE,
  PUSH_CROSS_QUEUE_ADD,
  PUSH_LEGEND_HOSPITAL_CHANGE,
  PUSH_MASTER_HOSPITAL_CHANGE,
  PUSH_ORDER_QUEUES,
  PUSH_TM_HOSPITAL_CHANGE,
} from '../../../core/repair/constants.js';

/** @type {ReturnType<createLog>} 模块日志器（tag=QUICK-REPAIR） */
const log = createLog('QUICK-REPAIR');

/** @type {object} 面板配置（configure 灌入 toModuleCfg 产物） */
var MCFG = normalize({});

/** @type {object|null} reactor 上下文；alive() 反映运行态，pause 后在飞流程自然退出 */
var ctxRef = null;

/**
 * 功能是否仍在运行（cycle 与在飞流程的存活判定）
 * @returns {boolean}
 */
function aliveFn() {
  return ctxRef ? ctxRef.alive() : false;
}

/**
 * cycle 单轮：跑一拍，再返下拍慢心跳（去勤扫：节拍只靠 push 边沿 kick + 心跳兜底）。
 * 在飞期间攒下的触发是权威信号：读 cycle.pending 立即补一拍取确认读、缩小在途窗。
 * @returns {Promise<number>} 下一拍间隔（毫秒）
 */
async function cycleRun() {
  var wrote = await pass({
    alive: aliveFn,
    signal: function () {
      return ctxRef && ctxRef.signal;
    },
  });
  if (!aliveFn()) return 0;
  // 本拍有写动作落地：立即补一拍取确认读（缩小在途窗）；在飞期间攒下的触发同理
  if (wrote || cycle.pending) return 0;
  return nextDelayMs(null, MCFG, rejectStreakNow());
}

const cycle = createCycle({ log: log, alive: aliveFn, run: cycleRun, fallback: IDLE_TICK_MS });

/**
 * push 唤醒：队列变化 push 只当「醒一拍去重读」的提示，载荷不入状态（丢推由兜底轮询自愈）。
 */
function kick() {
  cycle.kick();
}

/**
 * 安装：游戏依赖（net/DataCenter/GameTools）由引擎惰性解析，此处只确认可用。
 * @param {object} ctx reactor 上下文
 * @returns {boolean}
 */
function install(ctx) {
  ctxRef = ctx;
  return ready();
}

/**
 * 运行：挂 push 唤醒（本地/跨服/无双四模式队列变化）→ 预热日账 → 点火。
 * @param {object} ctx reactor 上下文
 */
function run(ctx) {
  ctxRef = ctx;
  ctx.on.push(PUSH_ORDER_QUEUES, kick);
  ctx.on.push(PUSH_CROSS_QUEUE_ADD, kick);
  // 无双四模式队列变化 push 全订（仅唤醒提示、载荷不入状态，非本场模式的号不会到达，多订无副作用）：
  // 否则 TM/Master/Legend 战场只能等轮询兜底，伤兵入队最长近一分钟才开始修。
  ctx.on.push(PUSH_AVA_HOSPITAL_CHANGE, kick);
  ctx.on.push(PUSH_TM_HOSPITAL_CHANGE, kick);
  ctx.on.push(PUSH_MASTER_HOSPITAL_CHANGE, kick);
  ctx.on.push(PUSH_LEGEND_HOSPITAL_CHANGE, kick);
  goldLedger.ensureLoaded(); // 预热日账，首拍即可按「钻石日上限」扣减（未读回前钻石分支静默一拍，安全优先）
  configureService(MCFG);
  log.info(
    'started. base=%s;csb=%s;ava=%s;speed=%s/%s/%s/%s/%s;goldCap=%d;poll=%ds',
    JSON.stringify(MCFG.repairBase),
    JSON.stringify(MCFG.repairCsb),
    JSON.stringify(MCFG.repairAva),
    MCFG.speedBaseNormal,
    MCFG.speedBaseThor,
    MCFG.speedCsb,
    MCFG.speedAvaNormal,
    MCFG.speedAvaThor,
    MCFG.goldDailyCap,
    MCFG.pollIntervalSec,
  );
  cycle.kick();
}

/**
 * 配置灌入：整体接收 toModuleCfg 产物。运行中改动即热更（引擎清掉旧在途指纹，新开关下一拍生效）。
 * @param {object} partial normalize 产物
 * @returns {object} MCFG
 */
function configure(partial) {
  if (partial) MCFG = partial;
  configureService(MCFG);
  if (aliveFn()) cycle.kick();
  return MCFG;
}

/** @type {object} descriptor 默认配置（全场地所有加速默认不加速；基地/无双默认修普通兵） */
const DEFAULT_CFG = defaultConfig();

/**
 * 向 reactor 注册本功能说明书：战斗设置类，跟随战斗设置生效（不声明 offInCombat，战斗模式下照常修）。
 * kinds 覆盖本服 + 无双峡谷（AVA/TM/大师赛/传奇小队）+ 天梯三国 + 征服者 + 盟决，跨服战场图内持续自动修理；
 * 秘境（pab）由 world 门控隔离，不放行。places 限 base/world（医院 UI 所在场景）。
 * 面板按场地分三段：基地修理厂 / 战场抢修车间 / 无双修理厂——每段「维修矩阵（每格 select: 不维修/普通/道具/钻石）」；
 * 「加速预算」段为钻石日上限（0=不限）+ 「今日已用」只读行（当日钻石加速估算和）。
 * 存档版本 5：migrate 把 v4 数组+速度键合并为每格 mode 对象。
 */
reactor.register({
  id: 'quickRepair',
  label: '快速修理',
  storageKey: 'pocketcc.feat.quickRepair',
  symbols: ['dataCenter', 'gameTools', 'tableManager'],
  places: ['base', 'world'],
  // csb：跨服天梯（CSB）敌区医院修理，venue 已按 CSB 医院（13006/13007）适配，门控一并放行。
  kinds: ['homeland', 'wushuang', 'kvk', 'sphere', 'adp_war', 'csb'],
  offInCombat: false,
  version: 5,
  migrate: migrateConfig,
  defaults: Object.assign({ enabled: false }, DEFAULT_CFG),
  fields: [
    {
      key: 'repairBase',
      label: '维修矩阵',
      section: '基地修理厂',
      type: 'matrixselect',
      codes: venueMatrixSelectField('base').codes,
      matrix: venueMatrixSelectField('base').matrix,
      hint: '每格选「不维修/普通维修/道具维修/钻石维修」。普通兵优先扣免费额度、超出扣材料；雷神兵直接扣材料。',
    },
    {
      key: 'repairCsb',
      label: '维修矩阵（仅雷神）',
      section: '战场抢修车间',
      type: 'matrixselect',
      codes: venueMatrixSelectField('csb').codes,
      matrix: venueMatrixSelectField('csb').matrix,
      hint: '跨服天梯赛战场医院，只收雷神。加速协议为全量，取各格最高档。',
    },
    {
      key: 'repairAva',
      label: '维修矩阵',
      section: '无双修理厂',
      type: 'matrixselect',
      codes: venueMatrixSelectField('ava').codes,
      matrix: venueMatrixSelectField('ava').matrix,
      hint: '无双四模式（AVA/TM/大师赛/传奇小队）。修理免费、不耗材料，只按档位排队。',
    },
    {
      key: 'goldDailyCap',
      label: '钻石日上限',
      section: '加速预算',
      type: 'number',
      min: 0,
      step: 100,
      zeroUnlimited: true,
      placeholder: '不限',
      hint: '所有场地钻石加速共享的当日花销上限；留空或 0 = 不限。按服务器日界每日归零。',
    },
    {
      key: 'goldUsedToday',
      label: '今日已用',
      section: '加速预算',
      type: 'text',
      get: function (c) {
        // 日账未读回前显 '—'（不谎报 0）；有上限时按「已用/上限」夹紧展示，不限时只显已用
        if (!goldLedger.loaded()) return '—';
        var spent = Math.max(0, Math.ceil(goldLedger.get('goldSpent') || 0));
        var cap = Number(c && c.goldDailyCap) || 0;
        return cap > 0 ? Math.min(spent, cap) + '/' + cap : String(spent);
      },
    },
  ],
  // 未启用时 reactor 不会调 configure，但 registry 的「全量重推」每次都经 toModuleCfg：
  // 在此同步给引擎，关闭自动循环后战备坞按需执行仍沿用面板矩阵/加速方式。
  toModuleCfg: function (c) {
    var m = normalize(c);
    configureService(m);
    return m;
  },
  install: install,
  configure: configure,
  run: run,
});
