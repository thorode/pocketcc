/**
 * 战备坞容器（feats/battle/war-dock/dock/view.js）——世界地图底部中央（原生快捷入口行上方）的内联坞槽排。
 *
 * 形态（用户定稿）：
 *   - 只显示启用中的坞槽（白名单由 index 投影层按 slots 过滤，槽内可放机甲/兵种/城皮技能/阿米药剂/护盾）；
 *     56px 圆形图标 + 4px 外环；
 *   - 环语义：机甲 损坏=维修剩余时间比例（橙红）、出征=当前血量比例（蓝，无血量数据按满环且 title 标注未知）、
 *     可战=满环绿、不可战=空灰环；兵种 按保有量目标充盈度（可战/目标，≥100% 满环绿；未设目标空灰环）；
 *     道具类槽 可释放/可用=满绿、冷却=橙、生效中=蓝、未拥有/未持有=灰；
 *   - 图标右上角标：机甲 出征=蓝箭头 / 损坏可修=金扳手 / 损坏无手段=灰扳手；
 *     兵种 未设目标=灰点 / 目标缺口≥10%=红字「缺N」；
 *   - 点击机甲损坏弹确认气泡：默认按面板配置的手段顺序自动择优（默认可再生优先：城防 → 道具 →
 *     圣杯 → 修理技能；面板可勾选参与项并拖拽排序），「确认维修」即发，被拒由上层自动换下一种；
 *     「手动选择」展开原四手段列表；点击其他状态只 toast 状态；点击兵种 toast 保有量缺口（补员发包待接入）；
 *   - 可拖拽：按住坞内任意位置拖动（>4px 才算拖拽，不与图标点击冲突），位置以三带吸附模型保存——
 *     水平分「贴左 / 居中 / 贴右」三带（左带存坞左缘距屏幕左边距、右带存右缘距右边距、中间带贴中线并向右微偏），
 *     跨带拖动时按落点所在 1/3 带归类，resize 时贴边保持贴边、居中保持居中；竖直存中心距底部比例；
 *     坞整体按实际尺寸贴边（左缘=视口左缘即 leftGap=0，不再留固定 80px 边距）；
 *     拖拽结束经 onGeomChange 交上层落盘。
 *
 * 隔离：ShadowDOM + all:initial 固定层（z-index 2147483000，低于 quick-attack 的 2147483644），
 *   不污染游戏样式、不被游戏 DOM 覆盖；每帧只改 SVG dashoffset 与徽标，不重建 DOM。
 * 依赖：core/acl/hero-icon 的 load(path, cb, {retry}) 取 bundle 图标（dataURL）；失败露名字首字并在 tick 退避补试（资源包晚就绪自愈）。
 */
import { heroIcon } from '../../../../core/acl/hero-icon.js';
import { createLog } from '../../../../core/log.js';
import { esc, fmtRemain } from './format.js';
import { placePop, POP_WIDTH } from './place.js';
import * as mechaView from '../mecha/view.js';
import * as troopView from '../troop/view.js';
import * as presetView from '../preset/view.js';
import * as gearView from '../gear/view.js';

/** @type {ReturnType<createLog>} 视图日志器（图标加载失败诊断，tag 与 index 一致） */
const log = createLog('MECHA_DOCK');

/** @type {number} 圆环半径（viewBox 56，环宽 4 → r=26 外沿恰好在 56 内） */
const RING_R = 26;
/** @type {number} 圆环周长（dasharray 基准） */
const RING_C = 2 * Math.PI * RING_R;

/** @type {number} 图标失败补试间隔（毫秒）：bundle 晚就绪（未进过机库）时首载会失败，tick 退避补试 */
const ICON_RETRY_MS = 5000;

/** @type {number} 图标最大尝试次数：约 10 分钟窗口，之后保留名字首字占位（资源确实不可用） */
const ICON_MAX_TRIES = 120;

/** @type {number} 坞默认锚点：中心距底部比例（视口高）。0.42 → 中心在 58% 高处 ≈ 底边 60.5%，
 * 紧贴原生快捷入口行「机甲/签到/修理」上沿，不遮挡按钮；拖拽后改存用户位置。 */
const DOCK_BOTTOM_RATIO = 0.42;

/** @type {number} 拖拽判定阈值（px）：指针位移超过才算拖拽，否则保留图标点击 */
const DRAG_THRESHOLD = 4;

/** @type {number} 吸附带边界（归一化）：坞中心落在 [0,1/3) 归左带、[1/3,2/3] 归中带、(2/3,1] 归右带 */
const BAND_SPLIT = 1 / 3;

/** @type {number} 图标直径上限（px，桌面/平板；与 CSS --ms 缺省值同步） */
const MECHA_SIZE_MAX = 56;

/** @type {number} 图标直径下限（px，最小屏手机，防止缩到看不清） */
const MECHA_SIZE_MIN = 40;

/** @type {number} 图标直径随视口宽的系数：0.105×411≈43px，与小屏原生侧栏按钮同量级 */
const MECHA_SIZE_RATIO = 0.105;

/** @type {number} 居中带向右视觉偏移（px）：严格贴中线时坞左缘紧贴小地图右上角，
 * 右偏少许让小屏两侧留白均衡（用户定稿「向右稍微偏一点，视觉上好看点」） */
const CENTER_OFFSET_PX = 16;

/** @type {number} 折行宽度最大滑动速度（px/秒）：快速甩到边缘时宽度以恒速滑过
 * 4→3+1→2+2→1×N 各阈值（相邻折行间隔 ~117ms，整段 ~450ms 收敛），而非瞬间重排；
 * 按时间积分（不按帧），高刷屏同样手感 */
const WIDTH_ANIM_SPEED = 540;

/** @type {number} 折行宽度逼近系数（1/秒）：差值按指数衰减（60fps 约每帧消 28%），
 * 负责滑动末段的缓出收尾 */
const WIDTH_ANIM_K = 20;

/** @type {string} 样式（ShadowDOM 内生效；配色对齐预览定稿） */
const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; margin: 0; padding: 0; }
.dock {
  position: fixed; display: flex; flex-direction: column; align-items: stretch; gap: 6px;
  /* width:max-content 必须有：fixed 元素只设 left 时按 shrink-to-fit 布局，可用宽度=视口宽-left，
     贴右（left 大）会被挤窄多折行、贴左不折行；显式宽度让折行只由 max-width 决定 */
  width: max-content; max-width: 46vw;
  font: 12px/1.4 "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  cursor: grab; touch-action: none; user-select: none;
}
/* 一组一行：行内保持原有 10px 间距并按 max-width 折行；行间 6px 送出分组感 */
.drow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
/* 贴边柔性折行：折行宽度由 placeDock 的 inline max-width 驱动（拖得越靠边每行图标越少），
   不在此处固定居中时 inline 清空回落 46vw */
.dock.dragging { cursor: grabbing; }
.dock.dragging .mecha:hover { transform: none; }
.mecha {
  position: relative; width: var(--ms, 56px); height: var(--ms, 56px); border: 0; padding: 0;
  background: transparent; cursor: pointer; transition: transform .12s ease;
}
.mecha:focus-visible { outline: 2px solid #ffd166; outline-offset: 2px; border-radius: 50%; }
.mecha:hover { transform: translateY(-2px); }
.mecha:active { transform: translateY(0); }
.ring { position: absolute; inset: 0; transform: rotate(-90deg); pointer-events: none; }
.ring circle { fill: none; }
.ring .bg { stroke: rgba(6, 16, 26, .62); stroke-width: 4; }
.ring .fill { stroke-width: 4; stroke-linecap: round; transition: stroke-dashoffset .45s linear, stroke .2s linear; }
.disc {
  position: absolute; inset: calc(var(--ms, 56px) * .107); border-radius: 50%; overflow: hidden;
  background: radial-gradient(circle at 35% 30%, #2c4c6e, #0e2238 72%);
  border: 1px solid rgba(255, 255, 255, .14);
  display: grid; place-items: center; color: rgba(232, 244, 255, .85);
  font-size: calc(var(--ms, 56px) * .32); font-weight: 600;
}
/* 图标统一 contain 内缩留边：立绘/单位图比例各异，满铺会贴边溢进圆环 */
.disc img { width: 80%; height: 80%; object-fit: contain; display: block; }
.mecha.damaged .disc { filter: grayscale(.85) brightness(.72); }
.badge {
  position: absolute; right: calc(var(--ms, 56px) * -.054); top: calc(var(--ms, 56px) * -.054);
  width: calc(var(--ms, 56px) * .357); height: calc(var(--ms, 56px) * .357);
  border-radius: 50%; display: grid; place-items: center;
  border: 1.5px solid rgba(8, 18, 30, .85); box-shadow: 0 1px 4px rgba(0, 0, 0, .5);
}
.badge svg { width: calc(var(--ms, 56px) * .214); height: calc(var(--ms, 56px) * .214); }
.badge:empty { display: none; }
.badge.march { background: #2f7fd6; color: #eaf5ff; }
/* 战斗预设多队列扇形角标：分布在图标右上扇区，溢出用文本胶囊 +N */
.mfan { position: absolute; inset: 0; pointer-events: none; }
.mfan .badge { pointer-events: auto; cursor: pointer; }
.mfan .badge.march.fan { right: calc(var(--ms, 56px) * -.054); top: calc(var(--ms, 56px) * -.054); }
.mfan .badge.march.f1 { right: calc(var(--ms, 56px) * .26); top: calc(var(--ms, 56px) * -.14); }
.mfan .badge.march.f2 { right: calc(var(--ms, 56px) * -.18); top: calc(var(--ms, 56px) * .2); }
.mfan .badge.march.more {
  right: calc(var(--ms, 56px) * -.22); top: calc(var(--ms, 56px) * -.12);
  width: auto; min-width: calc(var(--ms, 56px) * .357); height: calc(var(--ms, 56px) * .28);
  padding: 0 calc(var(--ms, 56px) * .06); border-radius: calc(var(--ms, 56px) * .14);
  font-size: calc(var(--ms, 56px) * .19); font-weight: 600; line-height: 1; white-space: nowrap;
}
.mecha.preset .disc { font-size: calc(var(--ms, 56px) * .3); }
/* 战斗预设编号：橙色圆底徽章 + 深棕数字，叠加在头像/「战」占位中心；
   暖金底与绿/黄/红进度环、深色头像底形成对比，深棕字在亮橙底上比橙字更醒目 */
.mecha.preset .pnum {
  position: absolute; left: 50%; top: auto; bottom: calc(var(--ms, 56px) * .16);
  transform: translateX(-50%);
  width: calc(var(--ms, 56px) * .3); height: calc(var(--ms, 56px) * .3);
  display: grid; place-items: center; border-radius: 50%; pointer-events: none; z-index: 1;
  font-size: calc(var(--ms, 56px) * .19); font-weight: 800; line-height: 1;
  color: #3a1a00; font-variant-numeric: tabular-nums;
  background: radial-gradient(circle at 36% 28%, #ffe08a 0%, #ffb23f 45%, #e88212 100%);
  border: 1px solid rgba(28, 13, 0, .92);
  box-shadow: inset 0 1px 1px rgba(255, 255, 255, .55), inset 0 -1px 2px rgba(120, 45, 0, .35),
    0 1px 3px rgba(0, 0, 0, .65), 0 0 0 1px rgba(255, 180, 60, .28);
}
.mecha.preset .pnum.long {
  width: auto; min-width: calc(var(--ms, 56px) * .3); padding: 0 calc(var(--ms, 56px) * .04);
  border-radius: calc(var(--ms, 56px) * .15); font-size: calc(var(--ms, 56px) * .15);
}
/* 无英雄预设（战字占位）：编号沿用同一枚下置圆章，把「战」字上移避让 */
.mecha.preset.nohero .disc {
  align-items: start; padding-top: calc(var(--ms, 56px) * .04);
}
/* 战斗预设缺口胶囊角标与右上扇形行军队列角标避让：缺口胶囊挪到右下（只挪缺口胶囊，别把其他文本角标也 stretch 到底部） */
.mecha.preset.marching > .badge.gap { right: calc(var(--ms, 56px) * -.08); top: auto; bottom: calc(var(--ms, 56px) * -.04); }
/* 英雄不齐：头像去色压暗 + 环由 ringView 改中性灰（不占角标位；原因见悬停标题，点击提示并开补员计划） */
.mecha.preset.hero-miss .disc { filter: grayscale(1) brightness(.62); }
.badge.fix { background: linear-gradient(180deg, #ffe08a, #e8a93c); color: #3a2403; }
.badge.fix.off { background: linear-gradient(180deg, #8c949c, #5d666e); color: #d9dee3; }
/* 兵种缺口角标（文本胶囊，如「缺98」）：图标角标是圆点，文本改成自动宽小胶囊 */
.badge.txt {
  width: auto; min-width: calc(var(--ms, 56px) * .357); height: calc(var(--ms, 56px) * .31);
  padding: 0 calc(var(--ms, 56px) * .07); border-radius: calc(var(--ms, 56px) * .16);
  font-size: calc(var(--ms, 56px) * .2); font-weight: 600; line-height: 1; white-space: nowrap;
}
.badge.txt.gap { background: #c8503f; color: #fff; }
/* 道具类槽文本角标（可/×N/CD/盾/缺/锁/禁）配色与环一致 */
.badge.txt.ok { background: linear-gradient(180deg, #a5e06a, #6fae3a); color: #17310a; }
.badge.txt.warn { background: linear-gradient(180deg, #ffd166, #d99a2b); color: #3a2403; }
.badge.txt.info { background: linear-gradient(180deg, #79c1ff, #2f7fd6); color: #062238; }
.badge.txt.off { background: linear-gradient(180deg, #8c949c, #5d666e); color: #d9dee3; }
/* 快捷键角标（左上，配置页缩写口径：C_F/A_1/S_F5；空则不占位） */
.hkey {
  position: absolute; left: calc(var(--ms, 56px) * -.08); top: calc(var(--ms, 56px) * -.1);
  max-width: calc(var(--ms, 56px) * .72); padding: 0 calc(var(--ms, 56px) * .05);
  border-radius: calc(var(--ms, 56px) * .1); border: 1px solid rgba(8, 18, 30, .85);
  background: #0c1a26; color: #9ecbff; font-size: calc(var(--ms, 56px) * .18);
  font-weight: 600; height: calc(var(--ms, 56px) * .27); line-height: calc(var(--ms, 56px) * .27);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none;
}
.hkey:empty { display: none; }
/* 战备坞统一弹层标准：300×430 固定窗（小屏四向放不下改底部抽屉，上限 68vh）。
   所有槽气泡共用同一骨架：固定头部 + 唯一可滚动正文 .bd + 固定底栏 .acts；
   状态切换只换正文，外框/标题/底栏位置不动 */
.pop {
  position: fixed; z-index: 1; width: 300px; height: 430px; max-height: calc(100vh - 16px);
  display: flex; flex-direction: column; overflow: hidden;
  background: rgba(10, 24, 40, .95); color: #eaf2fb;
  border: 1px solid rgba(255, 255, 255, .16); border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, .5); padding: 10px 12px 12px;
}
.pop[hidden] { display: none; }
/* 小屏四向都放不下：改底部抽屉，不再跟随图标 */
.pop.sheet { left: 8px; right: 8px; bottom: 8px; top: auto; width: auto; max-height: 68vh; }
.pop .hd, .pop .sub, .pop .cntline, .pop .herowarn, .pop .prog, .pop .progtxt, .pop .acts { flex: none; }
.pop .bd { flex: 1 1 auto; min-height: 0; overflow: auto; }
.pop-arrow {
  position: fixed; z-index: 0; width: 10px; height: 10px; pointer-events: none;
  background: rgba(10, 24, 40, .95);
  border: 1px solid rgba(255, 255, 255, .16); transform: rotate(45deg);
}
.pop-arrow[hidden] { display: none; }
.pop .tt { font-size: 13px; font-weight: 600; margin-bottom: 2px; }
.pop .sub { color: #8fa8c0; font-size: 11px; margin-bottom: 8px; }
.pop .auto { position: relative; font-size: 12px; color: #d8e7f7; background: rgba(255, 255, 255, .06);
  border: 1px solid rgba(255, 255, 255, .12); border-radius: 7px; padding: 8px 10px; margin-bottom: 2px; line-height: 1.5; }
.pop .auto b { color: #ffd166; font-weight: 600; }
/* 效果描述限高：默认 2 行，超出浮现「…展开」，点击后卡片向上长高再显示全文 */
.pop .auto .txt { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.pop .auto .more { display: none; position: absolute; right: 4px; bottom: 2px; padding: 0 4px; border: 0;
  cursor: pointer; font: inherit; font-size: 11px; line-height: 16px; color: #9cd2ff;
  background: linear-gradient(90deg, rgba(19, 36, 56, 0), rgba(19, 36, 56, .96) 38%); }
.pop .auto.clamped { padding-right: 30px; }
.pop .auto.clamped .more { display: block; }
.pop .auto.expanded { padding-right: 10px; }
.pop .auto.expanded .txt { display: block; -webkit-line-clamp: unset; overflow: visible; }
.pop .auto.expanded .more { position: static; display: block; margin: 4px 0 0 auto; padding: 0; background: none; }
.pop.expanded { height: calc(430px + var(--extra, 0px)); max-height: calc(100vh - 16px); }
.pop.sheet.expanded { height: calc(430px + var(--extra, 0px)); max-height: calc(100vh - 16px); }
/* 统计块 / 统一行 / 分节 / 英雄头像 / 参数胶囊 / 状态块 */
.pop .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin-bottom: 8px; }
/* 四格统计（战斗预设行军态 / 机甲出征态）：统一字号、居中；第四格允许只有值（无标签） */
.pop .stats.four { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.pop .stats.four .stat { display: flex; flex-direction: column; align-items: center; justify-content: center;
  text-align: center; padding: 6px 4px; }
.pop .stats.four .stat .k { font-size: 10px; }
.pop .stats.four .stat .v { font-size: 13px; white-space: nowrap; overflow-wrap: normal; }
.pop .stat { background: rgba(255, 255, 255, .05); border: 1px solid rgba(255, 255, 255, .1); border-radius: 7px; padding: 6px 8px; min-width: 0; }
.pop .stat .k { font-size: 10px; color: #8fa8c0; line-height: 1.3; }
.pop .stat .v { font-size: 14px; font-weight: 700; color: #eaf2fb; line-height: 1.35; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pop .stat .v.ok { color: #a5e06a; }
.pop .stat .v.warn { color: #ffd166; }
.pop .stat .v.bad { color: #ff8f7e; }
.pop .stat .v.info { color: #79c1ff; }
.pop .rows { display: grid; gap: 2px; margin: 2px 0 4px; }
.pop .rowline { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; font-size: 11px; padding: 4px 0; border-bottom: 1px dashed rgba(255, 255, 255, .08); }
.pop .rowline:last-child { border-bottom: 0; }
.pop .rowline .rk { color: #8fa8c0; flex: none; }
.pop .rowline .rv { color: #e0ecf8; text-align: right; overflow-wrap: anywhere; }
.pop .rowline .rv.ok { color: #a5e06a; }
.pop .rowline .rv.warn { color: #ffd166; }
.pop .rowline .rv.bad { color: #ff8f7e; }
.pop .rowline .rv.info { color: #79c1ff; }
.pop .section { margin-bottom: 8px; }
.pop .section:last-child { margin-bottom: 0; }
.pop .bd > .section:last-child { margin-bottom: 0; }
.pop .blocktitle { font-size: 10px; color: #7fb8e6; font-weight: 600; letter-spacing: .4px; margin: 0 0 4px; }
.pop .blocktitle .r { float: right; color: #8fa8c0; font-weight: 400; }
.pop .blocktitle.shead { display: flex; align-items: center; gap: 5px; font-size: 12px; margin-bottom: 10px; }
.pop .blocktitle.shead .sp { flex: 1; }
.pop .blocktitle.shead .rnum { color: #a9bfd5; font-weight: 400; font-size: 12px; }
.pop .units { display: grid; gap: 4px; }
.pop .unit { display: flex; justify-content: space-between; align-items: baseline; gap: 8px;
  background: rgba(255, 255, 255, .05); border: 1px solid rgba(255, 255, 255, .09); border-radius: 7px;
  padding: 4px 8px; font-size: 11px; color: #dce9f7; }
.pop .unit .un { min-width: 0; overflow-wrap: anywhere; }
.pop .unit .uv { color: #9fb9d2; white-space: nowrap; }
.pop .unit .uv b { color: #eaf2fb; }
/* 军阵/计划标题行内嵌的迷你英雄头像（30px，缺失置灰打点；统一头顶裁切） */
.pop .heroes { display: flex; align-items: center; gap: 4px; flex-wrap: nowrap; }
.pop .hero { position: relative; width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center;
  overflow: hidden; background: #12283f; border: 1px solid rgba(255, 255, 255, .32); flex: 0 0 auto; }
.pop .hero img { width: 100%; height: 100%; object-fit: cover; object-position: 50% 4%; transform: scale(1.14); border-radius: 50%; display: block; }
.pop .hero.miss { background: #3a434c; border-color: rgba(255, 255, 255, .2); }
.pop .hero.miss img { filter: grayscale(.9) brightness(.6); }
.pop .hero .hb { position: absolute; right: -4px; top: -4px; background: #c8503f; color: #fff; border-radius: 999px;
  font-size: 9px; line-height: 1; padding: 1px 4px; border: 1px solid rgba(8, 18, 30, .85); }
.pop .chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 7px 0 2px; }
.pop .chip { font-size: 10px; color: #cfe0f0; background: rgba(255, 255, 255, .06); border: 1px solid rgba(255, 255, 255, .12);
  border-radius: 999px; padding: 2px 8px; white-space: nowrap; }
.pop .chip b { color: #ffd166; font-weight: 600; }
.pop .statebox { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; border-radius: 7px;
  padding: 8px 9px; margin: 0 0 6px; border: 1px solid; line-height: 1.45; }
.pop .statebox .si { flex: none; font-size: 13px; line-height: 1.3; }
.pop .statebox .sb { min-width: 0; }
.pop .statebox .sb b { display: block; font-weight: 600; color: #eaf2fb; }
.pop .statebox .sb span { font-size: 11px; opacity: .86; }
.pop .statebox.ok { color: #d9f5c4; background: rgba(143, 209, 79, .12); border-color: rgba(143, 209, 79, .32); }
.pop .statebox.warn { color: #ffe9bd; background: rgba(255, 209, 102, .1); border-color: rgba(255, 209, 102, .3); }
.pop .statebox.muted { color: #c4d4e3; background: rgba(255, 255, 255, .05); border-color: rgba(255, 255, 255, .12); }
/* 主视觉带：兵种/药剂/护盾 92px，机甲 176px，城皮 168px 完整缩放（底衬同图虚化）。
   媒体区修饰类不得复用坞槽图标类名（.mecha 带 56px 宽/高与 hover 位移，会把媒体带压扁）。 */
.pop .visual { position: relative; height: 92px; border-radius: 8px; overflow: hidden;
  border: 1px solid rgba(255, 255, 255, .13); margin: 0 0 8px; background: #0f1d2b; box-shadow: inset 0 0 26px rgba(0, 0, 0, .35); }
.pop .visual.dim { filter: saturate(.5) brightness(.74); }
.pop .visual.mecha-stage { height: 140px; margin-bottom: 6px; }
.pop .visual.mecha-stage.sm { height: 128px; }
.pop .visual img.va { position: absolute; display: block; pointer-events: none; user-select: none; }
.pop .visual .va-fill { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.pop .visual .va-scrim { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(8, 18, 32, .16), rgba(8, 18, 32, .52)); }
.pop .visual .va-scrim.dark { background: linear-gradient(180deg, rgba(7, 15, 28, .4), rgba(7, 15, 28, .74)); }
.pop .visual .va-mecha { left: 50%; top: 52%; height: 116px; width: auto; transform: translate(-50%, -50%);
  filter: drop-shadow(0 6px 10px rgba(0, 0, 0, .55)); }
.pop .visual .va-mecha.sm { height: 104px; }
.pop .visual .va-troop { left: 57%; top: 50%; height: 90px; width: auto; transform: translate(-50%, -50%);
  filter: drop-shadow(0 5px 9px rgba(0, 0, 0, .55)); }
.pop .visual .va-ph { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  font-size: 28px; font-weight: 700; color: rgba(255, 255, 255, .3); }
.pop .visual.city { height: 204px; margin-bottom: 6px; }
/* 药剂/护盾复用技能媒体带：同图虚化底衬 + 居中大图标（不再用 92px 小图带） */
.pop .visual.city.item .va-gear { position: absolute; left: 50%; top: 50%; height: 138px; width: auto;
  transform: translate(-50%, -50%); filter: drop-shadow(0 10px 16px rgba(0, 0, 0, .55)); }
.pop .visual .va-city-back { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block;
  filter: blur(16px) saturate(.75) brightness(.4); transform: scale(1.22); }
.pop .visual .va-city { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; display: block;
  object-view-box: inset(1% 2% 26% 2%); filter: drop-shadow(0 10px 16px rgba(0, 0, 0, .5)); }
.pop .visual .va-city-scrim { position: absolute; inset: 0; background: linear-gradient(180deg,
  rgba(8, 16, 28, .04) 0, rgba(8, 16, 28, 0) 58%, rgba(8, 16, 28, .5) 100%); }
.pop .visual .va-ph.city { font-size: 40px; }
/* 机甲 TAB + 芯片组弧形摆放（核心居中，左右各三枚沿弧线错位并轻微扇形旋转） */
.pop .tabs { display: flex; gap: 6px; margin-bottom: 6px; }
.pop .tabs .tab { flex: 1 1 0; display: flex; align-items: center; justify-content: center; gap: 5px;
  font: inherit; font-size: 11px; color: #a9bfd5; background: rgba(255, 255, 255, .05);
  border: 1px solid rgba(255, 255, 255, .12); border-radius: 7px; padding: 5px 4px; cursor: pointer; white-space: nowrap; }
.pop .tabs .tab:hover { background: rgba(255, 255, 255, .1); }
.pop .tabs .tab.on { color: #ffe6b0; border-color: rgba(255, 209, 102, .55); background: rgba(255, 209, 102, .14); font-weight: 600; }
.pop .tabs .tab .tk { display: inline-block; min-width: 16px; padding: 0 3px; border-radius: 4px;
  border: 1px solid currentColor; font-size: 9px; line-height: 13px; font-weight: 400; opacity: .7; }
.pop .visual.mecha-stage.chips { height: 176px; margin-bottom: 6px; }
.pop .chipboard.arc { position: absolute; inset: 7px; display: block; }
.pop .chipcell { position: relative; display: grid; place-items: center; border-radius: 10px;
  background: rgba(9, 20, 34, .55); border: 1px solid rgba(255, 255, 255, .07); }
.pop .chipcell.core { background: rgba(26, 14, 32, .55); border-color: rgba(255, 209, 102, .32); box-shadow: inset 0 0 18px rgba(255, 110, 220, .15); }
.pop .chipboard.arc .chipcell { position: absolute; width: 44px; height: 44px;
  transform: translate(-50%, -50%) rotate(var(--rot, 0deg)); }
.pop .chipboard.arc .chipcell.core { width: 64px; height: 64px; left: 50%; top: 50%; }
.pop .chipboard.arc .l1 { left: 28%; top: 18%; }
.pop .chipboard.arc .l2 { left: 22%; top: 50%; }
.pop .chipboard.arc .l3 { left: 28%; top: 82%; }
.pop .chipboard.arc .r1 { left: 72%; top: 18%; }
.pop .chipboard.arc .r2 { left: 78%; top: 50%; }
.pop .chipboard.arc .r3 { left: 72%; top: 82%; }
.pop .chipboard.arc.rot .l1 { --rot: -6deg; }
.pop .chipboard.arc.rot .l2 { --rot: -2deg; }
.pop .chipboard.arc.rot .l3 { --rot: 6deg; }
.pop .chipboard.arc.rot .r1 { --rot: 6deg; }
.pop .chipboard.arc.rot .r2 { --rot: 2deg; }
.pop .chipboard.arc.rot .r3 { --rot: -6deg; }
.pop .chipbtn { display: grid; place-items: center; width: 100%; height: 100%; padding: 0; border: 0;
  background: transparent; border-radius: 8px; cursor: pointer; font: inherit; }
.pop .chipbtn:hover { background: rgba(255, 255, 255, .07); }
.pop .chipbtn .cwrap { position: relative; display: block; width: 42px; height: 42px; }
.pop .chipbtn.core .cwrap { width: 48px; height: 48px; }
.pop .chipboard.arc .chipbtn .cwrap { width: 38px; height: 38px; }
.pop .chipboard.arc .chipbtn.core .cwrap { width: 56px; height: 56px; }
.pop .chipbtn .cwrap img { width: 100%; height: 100%; display: block; filter: drop-shadow(0 3px 8px rgba(0, 0, 0, .55)); }
.pop .chipbtn.core .cwrap img { filter: drop-shadow(0 0 10px rgba(255, 110, 220, .6)) drop-shadow(0 3px 8px rgba(0, 0, 0, .55)); }
.pop .chipbtn .clv { position: absolute; right: -7px; bottom: -4px; font-size: 8px; line-height: 12px; padding: 0 4px;
  border-radius: 999px; color: #ffd166; background: rgba(8, 18, 30, .94); border: 1px solid rgba(255, 209, 102, .5); font-weight: 600; }
/* 芯片详情浮层：点芯片格打开，覆盖整卡（含头尾），点任意处关闭 */
.pop .chiplayer { position: absolute; inset: 0; z-index: 4; display: grid; place-items: center; padding: 8px;
  background: rgba(4, 10, 18, .58); border-radius: 10px; }
.pop .chiplayer[hidden] { display: none; }
.pop .chipdetail { width: 272px; max-width: 100%; max-height: 100%; display: flex; flex-direction: column;
  overflow: hidden; padding: 10px 12px 12px; background: rgba(10, 24, 40, .99); color: #eaf2fb;
  border: 1px solid rgba(255, 255, 255, .18); border-radius: 10px; box-shadow: 0 12px 28px rgba(0, 0, 0, .6); }
.pop .chipdetail[hidden] { display: none; }
.pop .chipintro { display: flex; align-items: center; gap: 10px; background: rgba(255, 255, 255, .05);
  border: 1px solid rgba(255, 255, 255, .1); border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; }
.pop .chipintro img { width: 52px; height: 52px; object-fit: contain; display: none;
  filter: drop-shadow(0 3px 8px rgba(0, 0, 0, .55)); }
.pop .chipintro.hasicon img { display: block; }
.pop .chipintro .cin { font-size: 13px; font-weight: 700; color: #eaf2fb; }
.pop .chipintro .cis { font-size: 10px; color: #8fa8c0; margin-top: 2px; }
.pop .chipdetail .blocktitle { margin-top: 8px; }
/* 套装属性：2/4/6 件阈值，已激活高亮、未达显示进度 */
.pop .setlist { display: grid; gap: 3px; }
.pop .setrow { display: flex; align-items: center; gap: 7px; font-size: 10px; color: #a9bfd5;
  background: rgba(255, 255, 255, .04); border: 1px solid rgba(255, 255, 255, .09); border-radius: 7px; padding: 3px 8px; }
.pop .setrow.on { color: #e6f2ff; background: rgba(143, 209, 79, .08); border-color: rgba(143, 209, 79, .35); }
.pop .setrow .slv { flex: none; width: 34px; font-size: 10px; color: #9fb9d2; }
.pop .setrow .sname { flex: 1; min-width: 0; line-height: 1.4; }
.pop .setrow .sbadge { flex: none; font-size: 9px; color: #8fa8c0; }
.pop .setrow.on .sbadge { color: #8fd14f; }
.pop .setrow.lock { opacity: .62; }
/* 军阵图标（战鹰/毒蝎/狂鲨）：图标即身份，军阵名只进 title/aria；未配置不出图标 */
.pop .fmicon { flex: none; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 6px;
  overflow: hidden; background: rgba(88, 176, 255, .12); border: 1px solid rgba(121, 193, 255, .3); }
.pop .fmicon img { width: 100%; height: 100%; display: none; object-fit: contain; }
.pop .fmicon.hasicon img { display: block; }
.pop .fmicon.hasicon .uph { display: none; }
.pop .fmicon .uph { font-size: 11px; line-height: 1; font-weight: 700; color: #9fd0ff; }
/* 军阵九宫格（方案A）：46px 大图标 + 右下角数量胶囊，等级/名称只进 title */
.pop .fgrid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.pop .fcell { position: relative; height: 60px; display: grid; place-items: center; min-width: 0;
  background: rgba(255, 255, 255, .055); border: 1px solid rgba(255, 255, 255, .11); border-radius: 8px; }
.pop .fcell.empty { background: rgba(255, 255, 255, .02); border-style: dashed;
  border-color: rgba(255, 255, 255, .1); color: #66798c; font-size: 9px; }
.pop .fcell .uico { position: relative; display: grid; place-items: center; width: 100%; height: 100%; }
.pop .fcell .uico img { width: 46px; height: 46px; display: none; object-fit: contain;
  filter: drop-shadow(0 3px 6px rgba(0, 0, 0, .5)); }
.pop .fcell .uico.hasicon img { display: block; }
.pop .fcell .uico.hasicon .uph { display: none; }
/* 兵种图标未就绪：格内首字占位（图加载成功后 hasicon 隐藏占位） */
.pop .fcell .uico .uph { font-size: 18px; line-height: 1; font-weight: 700; color: #9fd0ff; }
.pop .fcell .uico.tank .uph { color: #ffd166; }
.pop .fcell .cnum { position: absolute; right: 4px; bottom: 4px; font-size: 10px; font-weight: 600;
  color: #ffd166; background: rgba(8, 18, 30, .88); border: 1px solid rgba(255, 209, 102, .38);
  border-radius: 999px; padding: 0 5px; line-height: 14px; font-variant-numeric: tabular-nums; }
.pop .bar { height: 6px; border-radius: 3px; background: rgba(255, 255, 255, .1); overflow: hidden; margin: 2px 0 8px; }
.pop .bar i { display: block; height: 100%; border-radius: 3px; background: linear-gradient(90deg, #58b0ff, #79c1ff); }
.pop .bar.good i { background: linear-gradient(90deg, #6fae3a, #a5e06a); }
.pop .pill.info { color: #9cd2ff; background: rgba(88, 176, 255, .16); border-color: rgba(88, 176, 255, .4); }
.pop .pill.off { color: #c3d0dc; background: rgba(255, 255, 255, .08); border-color: rgba(255, 255, 255, .18); }
.pop .opts { display: grid; gap: 6px; }
/* 补员计划（P4）：计数行 + 执行进度 + 渠道行 + 未采用折叠 + 汇总 */
.pop .cntline { font-size: 11px; color: #9fb9d2; margin-bottom: 6px; }
/* 补员计划的英雄闸提示行：琥珀色，与计数行并列（兵员齐但英雄未归队时唯一动作提示） */
.pop .herowarn {
  display: flex; flex-wrap: wrap; align-items: center; gap: 5px 7px;
  font-size: 11px; color: #3a2403; background: rgba(255, 209, 102, .9);
  border-radius: 6px; padding: 5px 8px; margin: 0 0 6px; line-height: 1.35;
}
.pop .herowarn .hw-txt { flex: 1 1 120px; min-width: 0; }
/* 执行中进度条：宽度=估算完成比；流动条纹表示仍在推进（等待推送时不显停滞） */
.pop .prog {
  height: 6px; border-radius: 3px; overflow: hidden;
  background: rgba(255, 255, 255, .1); margin-bottom: 4px;
}
.pop .prog i {
  display: block; height: 100%; width: 0; border-radius: 3px;
  background: repeating-linear-gradient(45deg, #ffd166 0 8px, #e8a93c 8px 16px);
  background-size: 200% 100%; animation: pc-flow 1.1s linear infinite;
  transition: width .35s ease;
}
.pop .progtxt { font-size: 10px; color: #9fb9d2; margin-bottom: 6px; }
@keyframes pc-flow { from { background-position: 0 0; } to { background-position: 32px 0; } }
@media (prefers-reduced-motion: reduce) { .pop .prog i { animation: none; } }
.pop .prog.done i { animation: none; background: linear-gradient(90deg, #e8a93c, #ffd166); }
.pop .prog.done.aborted i { background: linear-gradient(90deg, #c76a53, #ffb08f); }
.pop .chs { display: grid; gap: 4px; }
.pop .ch {
  display: flex; flex-wrap: wrap; align-items: flex-start; gap: 2px 8px;
  background: rgba(255, 255, 255, .06); border: 1px solid rgba(255, 255, 255, .1);
  border-radius: 7px; padding: 4px 8px;
}
.pop .ch .nm { display: flex; align-items: flex-start; gap: 4px; flex: 1 1 auto; min-width: 0; font-size: 12px; color: #dce9f7; }
.pop .ch .nm .ic { flex: none; width: 1em; text-align: center; line-height: 1.45; font-size: 11px; color: #9fc0e0; }
.pop .ch.cur .nm .ic { color: #ffd166; }
.pop .ch.next .nm .ic { color: #7f95aa; }
.pop .ch .nm .lb { min-width: 0; line-height: 1.45; overflow-wrap: anywhere; }
.pop .ch .take { flex: 0 0 auto; margin-left: auto; font-size: 12px; font-weight: 600; color: #ffd166; white-space: nowrap; text-align: right; line-height: 1.45; }
/* 原因文本放宽到 12em（约 12 个汉字），一整句常见原因单行显示；仍放不下时由 flex-wrap 整块换到次行，不挤压渠道名 */
.pop .ch .take.done { flex: 0 1 auto; font-weight: 400; color: #9fb9d2; white-space: normal; max-width: 12em; overflow-wrap: anywhere; }
.pop .ch .subx { flex: 1 1 100%; padding-left: calc(1em + 4px); font-size: 10px; color: #8fa8c0; line-height: 1.4; overflow-wrap: anywhere; }
.pop .ch .cost { flex: 1 1 100%; font-size: 10px; color: #8fa8c0; }
.pop .fold { margin-top: 7px; font-size: 11px; color: #9fb3c8; }
.pop .fold summary { cursor: pointer; color: #7fb8e6; }
.pop .miss { margin-top: 4px; display: grid; gap: 3px; }
.pop .miss .m { display: flex; justify-content: space-between; gap: 8px; }
.pop .miss .m .r { color: #8399ad; text-align: right; }
.pop .sum { margin-top: 8px; padding-top: 7px; border-top: 1px solid rgba(255, 255, 255, .12); font-size: 11px; color: #cfe0f0; }
.pop .sum b { color: #ffd166; }
.pop .note { margin-top: 5px; font-size: 10px; color: #8399ad; line-height: 1.45; }
/* 多队列选择列表 */
.pop .mlist { display: grid; gap: 5px; }
.pop .mrow {
  display: flex; align-items: baseline; justify-content: space-between; gap: 8px;
  background: rgba(255, 255, 255, .06); color: #dce9f7; border: 1px solid rgba(255, 255, 255, .12);
  border-radius: 7px; padding: 7px 9px; font: inherit; text-align: left; cursor: pointer;
}
.pop .mrow:hover { background: rgba(255, 255, 255, .12); }
.pop .mrow .mt { font-size: 12px; }
.pop .mrow .ms { font-size: 10px; color: #9fb9d2; white-space: nowrap; }
/* 计划页预留进度槽：.prog/.progtxt 未执行时也占位（空轨道 + 等高文案行），执行中填充后行位置不变 */
.pop .progtxt { line-height: 14px; min-height: 14px; }
.pop .notes { display: grid; gap: 3px; margin-top: 4px; font-size: 10px; color: #8399ad; line-height: 1.45; }
/* 补员报告：渠道去留默认展示，「查看消耗」正文切材料汇总页；正文 flex 列内列表独立滚动 */
.pop.report .bd { display: flex; flex-direction: column; overflow: hidden; }
.pop.report .warnline, .pop.report .auto { flex: none; }
.pop.report .chs { flex: 1 1 auto; min-height: 0; overflow: auto; align-content: start; }
/* 查看消耗页：只按材料汇总（名称+数量），不列渠道归属；列表起点与渠道页一致 */
.pop .costview { flex: 0 1 auto; min-height: 0; display: flex; flex-direction: column; }
.pop .costview .note { flex: none; margin-top: 6px; }
.pop .ch.costm .nm .ic { width: 14px; }
.pop .ch.costm .nm .ic img.ci { width: 13px; height: 13px; object-fit: contain; border-radius: 2px; vertical-align: -2px; }
.pop .ch.costm .take { color: #ffd166; }
.pop .hd { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; }
.pop .hd .tt { margin-bottom: 0; }
.pop .pill {
  font-size: 9px; line-height: 1; padding: 3px 6px; border-radius: 999px;
  border: 1px solid transparent; white-space: nowrap; font-weight: 600;
}
.pop .pill.ok { color: #a5e06a; background: rgba(143, 209, 79, .16); border-color: rgba(143, 209, 79, .4); }
.pop .pill.warn { color: #ffb08f; background: rgba(200, 80, 63, .2); border-color: rgba(255, 160, 140, .4); }
.pop .warnline { margin-top: 6px; font-size: 10px; color: #e39a7b; line-height: 1.4; }
.pop .acts .close { background: rgba(255, 255, 255, .08); color: #e8f2ff; }
.opt {
  display: flex; justify-content: space-between; gap: 8px; align-items: center;
  background: rgba(255, 255, 255, .06); color: #dce9f7;
  border: 1px solid rgba(255, 255, 255, .12); border-radius: 7px;
  padding: 7px 9px; font: inherit; text-align: left; cursor: pointer;
}
.opt:hover { background: rgba(255, 255, 255, .12); }
.opt[aria-checked="true"] { border-color: #ffd166; background: rgba(255, 209, 102, .14); }
.opt:disabled { opacity: .45; cursor: default; }
.opt .nm { font-size: 12px; }
.opt .cnt { font-size: 11px; color: #9fc0e0; white-space: nowrap; }
.acts { display: flex; gap: 8px; justify-content: flex-end; margin-top: 10px; }
.acts .link {
  font: inherit; font-size: 12px; border: 0; background: transparent; color: #7fb8e6;
  cursor: pointer; padding: 6px 2px; margin-right: auto; white-space: nowrap;
}
.acts .link:hover { color: #a9d1f2; }
.acts button {
  font: inherit; font-size: 12px; border-radius: 7px; padding: 6px 12px; cursor: pointer;
  border: 1px solid rgba(255, 255, 255, .18); background: rgba(255, 255, 255, .08); color: #e8f2ff;
  white-space: nowrap;
}
.acts .ok { background: linear-gradient(180deg, #ffe08a, #e8a93c); color: #3a2403; border-color: rgba(58, 36, 3, .4); font-weight: 600; }
.acts .ok:disabled { opacity: .45; cursor: default; }
/* 执行中「中断」：醒目但不求和确认，点即停发新包 */
.acts .stop { background: rgba(200, 80, 63, .88); color: #fff; border-color: rgba(255, 160, 140, .45); font-weight: 600; }
.acts .stop:disabled { opacity: .5; cursor: default; }
.toast {
  position: fixed; z-index: 2; left: 50%; transform: translateX(-50%);
  background: rgba(10, 24, 40, .92); color: #eaf2fb;
  border: 1px solid rgba(255, 255, 255, .16); border-radius: 8px;
  padding: 7px 14px; font-size: 12px; pointer-events: none;
  opacity: 0; transition: opacity .18s ease;
}
.toast.on { opacity: 1; }
.toast.err { border-color: rgba(255, 143, 77, .7); }
`;

/**
 * 创建战备坞视图。
 * @param {object} opts 回调
 * @param {(mecha:object)=>void} opts.onRepairClick 点击损坏机甲的图标（上层决定是否弹确认）
 * @param {(mecha:object, option:object, mode:'auto'|'manual')=>void} opts.onSubmit 确认气泡中提交一项维修手段
 *   （mode=auto 时上层被拒可自动降一级；manual 为手动选定，即契约不换手段）
 * @param {(mecha:object)=>void} [opts.onMechaMarch] 机甲信息卡点击「定位队列」（地图聚焦该机甲行军）
 * @param {(troop:object)=>void} [opts.onTroopClick] 点击兵种槽图标（P2 只提示状态；补员确认在 P4 接入）
 * @param {(preset:object)=>void} [opts.onPresetClick] 点击战斗预设槽图标（有缺口/英雄不齐时打开补员计划）
 * @param {(preset:object, marchId:string)=>void} [opts.onPresetMarch] 点击战斗预设行军队列角标/选择项（地图定位）
 * @param {(plan:object)=>void} [opts.onPlanExec] 补员计划气泡点击「执行补员」
 * @param {(plan:object)=>void} [opts.onPlanStop] 执行中点击「中断」（停发新包、唤醒等待，不回滚已发包）
 * @param {(m:object)=>Promise<{ok:boolean,msg?:string}>} [opts.onGearUse] 道具类槽（城皮技能/药剂/护盾）气泡确认使用
 * @param {(geom:{anchor:string,leftGap:number,rightGap:number,bottomRatio:number,edgeW:number})=>void} [opts.onGeomChange] 拖拽落点变化（上层持久化）
 * @returns {{show:function, destroy:function, update:function, tick:function, toast:function, setGeom:function, setCovered:function, fireSlot:function}}
 */
export function createView(opts) {
  var onRepairClick = opts.onRepairClick;
  var onSubmit = opts.onSubmit;
  var onMechaMarch = opts.onMechaMarch || function () {};
  var onTroopClick = opts.onTroopClick || function () {};
  var onPresetClick = opts.onPresetClick || function () {};
  var onPresetMarch = opts.onPresetMarch || function () {};
  var onGeomChange = opts.onGeomChange || function () {};
  var onPlanExec = opts.onPlanExec || function () {};
  var onPlanStop = opts.onPlanStop || function () {};
  var onGearUse =
    opts.onGearUse ||
    function () {
      return Promise.resolve({ ok: false, msg: '未接入' });
    };
  /** @type {number} 最近一次服务器秒（气泡按钮/状态文案用） */
  var lastNowSec = 0;

  /** @type {HTMLDivElement|null} 固定层宿主 */
  var host = null;
  /** @type {ShadowRoot|null} */
  var root = null;
  /** @type {HTMLElement|null} */
  var dockEl = null;
  /** @type {HTMLElement|null} */
  var popEl = null;
  /** @type {HTMLElement|null} 气泡箭头（指向被点图标；抽屉态隐藏） */
  var popArrowEl = null;
  /** @type {HTMLElement|null} 最近一次打开气泡的入口图标（定位/箭头锚点） */
  var popAnchor = null;
  /** @type {{anchor:HTMLElement|null, side:string, top:number|null, sheet:boolean}|null}
   * 气泡已展示的落点：计划→进度→报告高度变化时保持不动，避免看似换了页面/位置 */
  var popKeep = null;
  /** @type {HTMLElement|null} 气泡剩余时间行（tick 复用，免每拍 querySelector） */
  var popSubEl = null;
  /** @type {HTMLElement|null} */
  var toastEl = null;

  /** @type {object[]} 最近一次 update 的坞内投影（机甲/兵种混合，按槽位顺序；含 ringTotal） */
  var items = [];
  /** @type {HTMLElement[]} 当前分组行容器（一组一行；空组不建） */
  var rowEls = [];
  /** @type {string} 上一次行成员签名（未变化不重排 DOM，避免每秒搬节点） */
  var lastRowsSig = '';
  /** @type {object|null} 最近一次 update 的维修资源 */
  var repairers = null;
  /** @type {Object<string, {el:HTMLElement, fill:SVGCircleElement, disc:HTMLElement, hk:HTMLElement, hkText:string, badge:HTMLElement, iconPath:string, img:HTMLImageElement|null, imgPath:string, off:string, color:string, badgeClass:string, badgeText:string, badgeTitle:string|null, damaged:boolean}>} 槽元素缓存（按投影 key=`kind+ref`；imgPath=已成功解码挂载的图标路径；其余=脏检查缓存，值未变不写 DOM） */
  var nodes = Object.create(null);
  /** @type {Object<string, number>} key → 图标下一拍可重试时刻（毫秒） */
  var iconRetryAt = Object.create(null);
  /** @type {Object<string, number>} key → 图标已尝试次数（有上限，防无限刷 LoadManager） */
  var iconTries = Object.create(null);
  /** @type {Object<string, boolean>} key → 是否已记录首败日志（补试失败不刷屏） */
  var iconWarned = Object.create(null);
  /** @type {{mecha:object, options:object[], selected:object|null}|null} 维修确认气泡状态 */
  var confirm = null;
  /** @type {{plan:object, fold:boolean}|null} 补员计划气泡状态（P4 只试算；与 confirm 互斥） */
  var planPop = null;
  /** @type {{m:object}|null} 战斗预设多队列选择气泡状态（与 confirm/planPop/gearPop/marchPop 互斥） */
  var marchPop = null;
  /** @type {{m:object}|null} 战斗预设信息卡（兵员已齐/行军中；与计划/确认等互斥） */
  var presetInfoPop = null;
  /** @type {{m:object, tab:'mecha'|'chips'}|null} 机甲信息卡（非损坏态；TAB 切换机甲/芯片组） */
  var mechaInfoPop = null;
  /** @type {{m:object, pending:boolean}|null} 道具类槽气泡状态（城皮技能/药剂/护盾；与 confirm/planPop 互斥） */
  var gearPop = null;
  /** @type {number} toast 定时器 */
  var toastTimer = 0;
  /** @type {{left:number, top:number, mw:string}|null} 上次 dock 锚点（防每拍重排） */
  var lastAnchor = null;
  /** @type {{w:number, h:number}} 上次重摆时的视口尺寸（tick 视口变化闸） */
  var lastVp = { w: 0, h: 0 };
  /** @type {number} resize 合帧句柄（0=无；缩放事件合并到单 rAF） */
  var resizeRaf = 0;
  /** @type {number} 折行宽度动画当前值（px；-1=未初始化，首帧直接取目标） */
  var animW = -1;
  /** @type {number} 折行宽度动画目标值（px） */
  var animTarget = -1;
  /** @type {number} 内容自然宽缓存（update 时刷新；目标低于它时 animW 直接贴到它，
   * 只让肉眼可见的收窄段走限速滑动） */
  var naturalW = 0;
  /** @type {number} 上一动画帧时间戳（performance.now()，算 dt 用） */
  var animLast = 0;
  /** @type {number} 在飞动画帧句柄（0=无） */
  var animRaf = 0;
  /** @type {{anchor:string, leftGap:number, rightGap:number, bottomRatio:number, edgeW:number}} 坞几何：
   * 水平三带吸附（anchor=left 存 leftGap=坞左缘距屏幕左边距；right 存 rightGap；center 贴中线）
   * + 中心距底部比例（竖直相对底部固定）+ 贴边折行宽度上限 edgeW（越靠边越窄，0=不限） */
  var geom = {
    anchor: 'center',
    leftGap: 0,
    rightGap: 0,
    bottomRatio: DOCK_BOTTOM_RATIO,
    edgeW: 0,
  };
  /** @type {{sx:number, sy:number, cxStart:number, cx:number, gb:number, moved:boolean, pid:number}|null} 在飞拖拽状态（cx=当前坞中心 x） */
  var drag = null;
  /** @type {boolean} 拖拽刚结束：吃掉紧随其后的合成 click（防拖完误触图标） */
  var suppressClick = false;
  /** @type {number} suppressClick 自动清除定时器 */
  var suppressTimer = 0;
  /** @type {boolean} 原生浮层在场：整坞隐藏让位（DOM 层压不住 canvas 内面板，只能主动让位；
   * 隐藏期间不测量自然宽、不重摆——display:none 下 getBoundingClientRect 恒 0 会污染缓存） */
  var coveredState = false;
  /** @type {boolean} 无启用槽位（0 内容可显）：独立于遮挡的第二道隐藏闸，二者取或决定整坞显隐 */
  var emptyState = false;

  /**
   * 同步整坞显隐：遮挡与空槽位两道闸任一为真即隐藏（host display:none）；都为假才恢复显示。
   * 恢复显示时重测自然宽（隐藏期间 DOM 不可测）并清锚点重摆。
   */
  function syncHostVisible() {
    if (!host) return;
    var hide = coveredState || emptyState;
    if (hide) {
      host.style.display = 'none';
      return;
    }
    host.style.display = '';
    naturalWidth();
    lastAnchor = null;
    placeDock();
  }

  /**
   * 坞实际尺寸（贴边 clamp 与三带归类都按它算，保证整坞在视口内且能贴死边）。
   * @returns {{w:number, h:number}}
   */
  function dockSize() {
    var r = dockEl && dockEl.getBoundingClientRect();
    return { w: (r && r.width) || 0, h: (r && r.height) || 0 };
  }

  /** @type {number} 上一次写入的图标直径（px；-1=未写），避免每秒重摆时重复写样式 */
  var mechaPx = -1;

  /**
   * 当前视口下的图标直径（px）：小屏手机按视口宽收缩（40~56），桌面/平板封顶 56。
   * 贴边折行下限与 CSS --ms 共用同一口径，避免尺寸与折行换算脱节。
   * @param {number} [vw] 视口宽（缺省现取）
   * @returns {number}
   */
  function mechaSize(vw) {
    var w = vw || viewport().w;
    var n = Math.round(w * MECHA_SIZE_RATIO);
    return Math.max(MECHA_SIZE_MIN, Math.min(MECHA_SIZE_MAX, n));
  }

  /** 应用图标直径到 CSS 变量 --ms（窄屏收缩；只写变化值） */
  function applyMechaSize() {
    var px = mechaSize();
    if (px === mechaPx) return;
    mechaPx = px;
    if (dockEl) dockEl.style.setProperty('--ms', px + 'px');
  }

  /**
   * 贴边折行宽度 clamp：下限一个图标宽（单列），上限 46vw；缺省按当前图标尺寸（旧存档无 edgeW 时单列）。
   * @param {number} v 折行宽度候选
   * @param {number} vw 视口宽
   * @returns {number}
   */
  function clampEdgeW(v, vw) {
    var size = mechaSize(vw);
    var n = Number(v);
    if (!isFinite(n) || n <= 0) n = size;
    return Math.round(Math.max(size, Math.min(n, (vw || 1) * 0.46)));
  }

  /**
   * 视口可用宽高：left/top 的布局基准是 layout viewport（不含滚动条），
   * 用 documentElement.clientWidth/Height；极端环境回落 innerWidth/Height。
   * （innerWidth 含滚动条宽度，会让右侧距离被多算 → 右侧比左侧提前折行）
   * @returns {{w:number, h:number}}
   */
  function viewport() {
    var d = document.documentElement;
    return {
      w: (d && d.clientWidth) || window.innerWidth || 1,
      h: (d && d.clientHeight) || window.innerHeight || 1,
    };
  }

  /**
   * 实时折行宽度 = 坞中心到最近屏幕边的距离×2 − 提前量。
   * 提前量让坞离边还有半图标宽时就开始收窄（两侧同公式，触发边距左右一致）；
   * 拖拽中实时应用，与停靠后 classifyGeom 存下的 edgeW 同源，按下瞬间无跳变。
   * @param {number} cx 坞中心 x
   * @param {number} vw 视口宽
   * @returns {number}
   */
  function dragEdgeW(cx, vw) {
    return clampEdgeW(Math.round(Math.min(cx, vw - cx) * 2) - mechaSize(vw) / 2, vw);
  }

  /**
   * 坞内容不受 max-width 限制时的自然宽度（折行换算与间距修正的基准）。
   * 临时清空 maxWidth 实测再恢复——拖拽松手归类时调用（顺手刷新 naturalW 缓存）。
   * @returns {number}
   */
  function naturalWidth() {
    if (!dockEl) return 0;
    var prev = dockEl.style.maxWidth;
    dockEl.style.maxWidth = 'none';
    var w = dockEl.getBoundingClientRect().width || 0;
    dockEl.style.maxWidth = prev;
    naturalW = w;
    return w;
  }

  /**
   * 归一几何：合法 anchor 直接用；非法/缺省（含旧存档 {dx}/{xRatio}）按坞中心当前所在位置
   * 归类到三带。bottomRatio 缺省/非法时回默认，按 80px 边距 clamp。
   * @param {object} g {anchor,leftGap,rightGap,bottomRatio,edgeW}（兼容旧 {dx}/{xRatio}/{缺 edgeW}）
   * @returns {{anchor:string, leftGap:number, rightGap:number, bottomRatio:number, edgeW:number}}
   */
  function clampGeom(g) {
    var vp = viewport();
    var vw = vp.w;
    var vh = vp.h;
    var b = Number(g && g.bottomRatio);
    if (!(b > 0 && b < 1)) b = DOCK_BOTTOM_RATIO;
    b = Math.max(80 / vh, Math.min(1 - 80 / vh, b));
    var w = dockSize().w;
    var maxGap = Math.max(0, vw - w);
    var anchor = g && g.anchor;
    if (anchor === 'left') {
      return {
        anchor: 'left',
        leftGap: Math.max(0, Math.min(maxGap, Number(g.leftGap) || 0)),
        rightGap: 0,
        bottomRatio: b,
        edgeW: clampEdgeW(g.edgeW, vw),
      };
    }
    if (anchor === 'right') {
      return {
        anchor: 'right',
        leftGap: 0,
        rightGap: Math.max(0, Math.min(maxGap, Number(g.rightGap) || 0)),
        bottomRatio: b,
        edgeW: clampEdgeW(g.edgeW, vw),
      };
    }
    if (anchor === 'center')
      return { anchor: 'center', leftGap: 0, rightGap: 0, bottomRatio: b, edgeW: 0 };
    // 旧存档迁移：{dx}=中轴像素差、{xRatio}=左边比例 → 换出中心 x 再按三带归类
    var cx = NaN;
    if (g && typeof g.dx === 'number' && isFinite(g.dx)) cx = vw / 2 + g.dx;
    else {
      var r = Number(g && g.xRatio);
      if (r > 0 && r < 1) cx = r * vw;
    }
    if (cx >= 0) return classifyGeom(cx, b);
    return { anchor: 'center', leftGap: 0, rightGap: 0, bottomRatio: b, edgeW: 0 };
  }

  /**
   * 按坞中心 x 归类到三带（拖拽结束 / 旧存档迁移共用）：
   * 落点中心在左 1/3 → 左带（存坞左缘距屏幕左边距）；右 1/3 → 右带；中间带 → 贴中线。
   * 贴边形态同时定折行宽度 edgeW = 坞中心到最近屏幕边的距离×2（越靠边越窄，
   * 4 图标 3+1 → 2+2 → 1×4 连续折行）。
   * @param {number} cx 坞中心 x（视口坐标）
   * @param {number} [b] bottomRatio（缺省沿用当前 geom）
   * @returns {{anchor:string, leftGap:number, rightGap:number, bottomRatio:number, edgeW:number}}
   */
  function classifyGeom(cx, b) {
    var vw = viewport().w;
    var bottomRatio = b != null ? b : geom.bottomRatio;
    var n = cx / vw;
    if (!(n < BAND_SPLIT) && !(n > 1 - BAND_SPLIT))
      return { anchor: 'center', leftGap: 0, rightGap: 0, bottomRatio: bottomRatio, edgeW: 0 };
    var edgeW = dragEdgeW(cx, vw);
    // 坞宽 = min(折行宽度, 内容自然宽)：间距按实际落脚中心换算（左缘/右缘距屏幕边）
    var w = Math.min(edgeW, naturalWidth() || edgeW);
    var gap = Math.max(0, Math.min(vw - w, Math.min(cx, vw - cx) - w / 2));
    if (n < BAND_SPLIT) {
      return {
        anchor: 'left',
        leftGap: gap,
        rightGap: 0,
        bottomRatio: bottomRatio,
        edgeW: edgeW,
      };
    }
    return {
      anchor: 'right',
      leftGap: 0,
      rightGap: gap,
      bottomRatio: bottomRatio,
      edgeW: edgeW,
    };
  }

  /**
   * 按当前几何计算坞中心 x：贴左/贴右按存档的边距与坞实际宽度换算（贴边时坞边=视口边，
   * 整坞可见），中带贴中线+右微偏（避开小地图右上角）；resize 时按新视口重算——
   * 贴边的保持贴边、居中的保持居中。视口宽与坞宽由调用方实测后传入，避免重复布局读。
   * @param {number} vw 视口宽
   * @param {number} w 坞实际宽
   * @returns {number}
   */
  function anchorLeft(vw, w) {
    var half = w / 2;
    var maxGap = Math.max(0, vw - w);
    var left;
    if (geom.anchor === 'left') {
      left = Math.max(0, Math.min(maxGap, geom.leftGap)) + half;
    } else if (geom.anchor === 'right') {
      left = vw - Math.max(0, Math.min(maxGap, geom.rightGap)) - half;
    } else {
      left = vw / 2 + CENTER_OFFSET_PX;
    }
    return Math.max(half, Math.min(left, vw - half));
  }

  /**
   * 计算并应用 dock 锚点：水平按三带锚点（拖拽中直接跟指针），竖直按中心距底部 bottomRatio。
   * 形态由折行宽度驱动：拖拽中随指针实时收窄→折行（3+1→2+2→1×N 柔性折行）；
   * 停靠后贴边用存档 edgeW、居中回 46vw。
   * 拖拽与 snap 直接写宽度（跟手，缓动会让折行滞后于手指、显得发飘）；仅停靠后的
   * 自动变化走 rAF 缓动（kickWidthAnim）——折行收窄像滑动过渡而非瞬跳。位置始终即时。
   * snap=true 时不播动画直接贴合（resize 用：缩放手势期间宽度滑动是纯开销）。
   * 默认位置依据用户截图核对：坞底边紧贴原生快捷入口行「机甲/签到/修理」上沿，不遮挡按钮。
   */
  function placeDock(snap) {
    if (!dockEl || coveredState) return;
    applyMechaSize(); // 先定尺寸再算折行/居中（小屏收缩后自然宽同步变化）
    var vp = viewport();
    lastVp = { w: vp.w, h: vp.h };
    var vw = vp.w;
    // 折行宽度目标：拖拽中随指针、停靠后贴边用存档 edgeW、居中回 46vw（像素值与 CSS 一致）
    var target = Math.round(vw * 0.46);
    if (drag) target = dragEdgeW(drag.cx, vw);
    else if (geom.anchor !== 'center') target = clampEdgeW(geom.edgeW, vw);
    if (snap || drag) {
      if (animRaf) {
        cancelAnimationFrame(animRaf);
        animRaf = 0;
      }
      animW = target;
      animTarget = target;
      applyDockW();
    } else {
      kickWidthAnim(target);
    }
    applyDockPos(vp);
  }

  /**
   * 宽度目标驱动：目标变化时确保追随动画在飞（不重起——速度连续，停靠后的自动变化
   * 如槽位增删也只是改终点）。首帧（animW 未初始化）直接取目标不播动画。
   * @param {number} target 目标折行宽度（px）
   */
  function kickWidthAnim(target) {
    if (animW < 0) {
      animW = target;
      animTarget = target;
      applyDockW();
      return;
    }
    if (target === animTarget) return;
    animTarget = target;
    if (!animRaf) {
      animLast = performance.now();
      animRaf = requestAnimationFrame(stepWidthAnim);
    }
  }

  /**
   * 一帧宽度追随：指数逼近（缓出收尾）+ 恒速上限（滑动主体），按 dt 积分不按帧。
   * 每次目标变化不重置进度，拖拽中宽度持续限速跟随指针——级联折行被拉成滑动而非瞬跳。
   * @param {number} ts rAF 时间戳（performance.now() 同基准）
   */
  function stepWidthAnim(ts) {
    animRaf = 0;
    var now = typeof ts === 'number' ? ts : performance.now();
    var dt = Math.min(0.05, Math.max(0.001, (now - animLast) / 1000));
    animLast = now;
    if (naturalW > 0 && animTarget < naturalW && animW > naturalW) {
      // 目标低于内容自然宽：animW 从大于自然宽的一侧直接贴到自然宽——该段 maxWidth
      // 不改变渲染色（被内容宽盖住），否则限速滑动会先在不可见段白跑、延迟可感知的收窄
      animW = naturalW;
    } else if (naturalW > 0 && animTarget > naturalW && animW >= naturalW) {
      // 对称：目标与当前值都在自然宽之上（渲染都是自然宽），直接贴齐目标，不空转不可见帧
      animW = animTarget;
    }
    var diff = animTarget - animW;
    var step = diff * (1 - Math.exp(-WIDTH_ANIM_K * dt));
    var maxStep = WIDTH_ANIM_SPEED * dt;
    if (step > maxStep) step = maxStep;
    else if (step < -maxStep) step = -maxStep;
    animW += step;
    if (Math.abs(animTarget - animW) < 0.5) animW = animTarget;
    else animRaf = requestAnimationFrame(stepWidthAnim);
    applyDockW();
    applyDockPos();
  }

  /** 应用折行宽度到 maxWidth（只写变化值） */
  function applyDockW() {
    if (!dockEl) return;
    var mw = Math.round(animW) + 'px';
    if (dockEl.style.maxWidth !== mw) dockEl.style.maxWidth = mw;
  }

  /** 按当前实测尺寸定位坞（拖拽跟指针、停靠跟锚点；竖直 clamp 用实际半高防出屏）。
   * vp 由调用方传入（同一拍只读一次视口），坞尺寸在此单次实测后复用给 anchorLeft。 */
  function applyDockPos(vp) {
    if (!dockEl) return;
    vp = vp || viewport();
    var vw = vp.w;
    var vh = vp.h;
    var size = dockSize();
    var half = size.w / 2;
    var halfH = size.h / 2;
    var left = drag ? drag.cx : anchorLeft(vw, size.w);
    var top = vh - vh * geom.bottomRatio;
    left = Math.max(half, Math.min(left, vw - half));
    top = Math.max(halfH + 8, Math.min(top, vh - halfH - 8));
    var mw = Math.round(animW) + 'px';
    if (
      lastAnchor &&
      lastAnchor.mw === mw &&
      Math.abs(lastAnchor.left - left) < 1 &&
      Math.abs(lastAnchor.top - top) < 1
    ) {
      return;
    }
    lastAnchor = { left: left, top: top, mw: mw };
    dockEl.style.left = Math.round(left) + 'px';
    dockEl.style.top = Math.round(top) + 'px';
    dockEl.style.transform = 'translate(-50%, -50%)';
    if (confirm || planPop || gearPop || marchPop || presetInfoPop || mechaInfoPop) positionPop();
  }

  /**
   * 拖拽开始：记录起点与起始几何。
   * 刻意不 setPointerCapture：捕获会把 pointerup 目标重定向到坞自身，随后合成 click 的目标
   * 变成坞（而非图标 button），图标 click 监听不触发（点击全部失效，无任何日志）。
   * 拖拽期间由 window 级 move/up 监听兜住（见 show()）；未拖拽时行为等同普通点击。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragDown(ev) {
    if (!dockEl) return;
    if (drag) return; // 已有一根手指在拖：忽略后续指针
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    var r = dockEl.getBoundingClientRect();
    var cx = r.left + r.width / 2;
    drag = {
      sx: ev.clientX,
      sy: ev.clientY,
      cxStart: cx,
      cx: cx,
      gb: geom.bottomRatio,
      moved: false,
      pid: ev.pointerId,
    };
  }

  /**
   * 拖拽移动：位移超阈值才算拖拽；水平跟指针像素（placeDock 读 drag.cx），
   * 竖直换算成「距底部比例」。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragMove(ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    var dx = ev.clientX - drag.sx;
    var dy = ev.clientY - drag.sy;
    if (!drag.moved) {
      if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return;
      drag.moved = true;
      dockEl.classList.add('dragging');
    }
    var vh = viewport().h;
    drag.cx = drag.cxStart + dx;
    geom.bottomRatio = drag.gb - dy / vh;
    placeDock();
  }

  /**
   * 拖拽结束：按落点中心归入三带（左/中/右吸附）、clamp、吃掉随后合成的 click、
   * 交上层持久化（拖拽本身不算点击）。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragUp(ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    var moved = drag.moved;
    var cx = drag.cx;
    drag = null;
    if (dockEl) dockEl.classList.remove('dragging');
    if (!moved) return;
    suppressClick = true;
    if (suppressTimer) clearTimeout(suppressTimer);
    suppressTimer = setTimeout(function () {
      suppressTimer = 0;
      suppressClick = false;
    }, 150);
    geom = clampGeom(classifyGeom(cx));
    lastAnchor = null;
    placeDock();
    onGeomChange({
      anchor: geom.anchor,
      leftGap: geom.leftGap,
      rightGap: geom.rightGap,
      bottomRatio: geom.bottomRatio,
      edgeW: geom.edgeW,
    });
  }

  /**
   * 拖拽被系统取消（触控被接管/指针丢失）：竖直回退到拖拽前（水平丢弃 drag.cx 即回锚点位），不落盘。
   * @param {PointerEvent} ev 指针事件
   */
  function onDragCancel(ev) {
    if (!drag || ev.pointerId !== drag.pid) return;
    geom.bottomRatio = drag.gb;
    drag = null;
    if (dockEl) dockEl.classList.remove('dragging');
    lastAnchor = null;
    placeDock();
  }

  /**
   * 气泡定位：锚到被点图标，按坞的 右→左→上→下 空侧取第一个完整放得下的位置；
   * 全放不下时小屏改底部抽屉。贴边夹取会把气泡压回坞身，故不再用 clamp 硬塞。
   */
  function positionPop() {
    if (
      !popEl ||
      popEl.hidden ||
      (!confirm && !planPop && !gearPop && !marchPop && !presetInfoPop && !mechaInfoPop) ||
      !dockEl
    )
      return;
    var vp = viewport();
    var dr = dockEl.getBoundingClientRect();
    var ar = popAnchor && popAnchor.isConnected ? popAnchor.getBoundingClientRect() : dr;
    // 先清掉上一气泡留下的内联宽度，让 offsetWidth 回到当前类的 CSS 宽（300 / sheet auto）
    popEl.style.width = '';
    var pw = popEl.offsetWidth || POP_WIDTH;
    var ph = popEl.offsetHeight;
    var keep = popKeep && popKeep.anchor === popAnchor ? popKeep : null;
    var res = placePop(vp.w, vp.h, ar, dr, pw, ph, keep);
    popKeep = {
      anchor: popAnchor,
      side: res.side,
      top: res.sheet ? null : res.top,
      sheet: res.sheet,
    };
    if (res.sheet) {
      popEl.classList.add('sheet');
      popEl.style.left = '8px';
      popEl.style.right = '8px';
      popEl.style.bottom = '8px';
      popEl.style.top = 'auto';
      popEl.style.width = 'auto';
      hidePopArrow();
      return;
    }
    popEl.classList.remove('sheet');
    popEl.style.right = 'auto';
    popEl.style.bottom = 'auto';
    popEl.style.width = pw + 'px';
    popEl.style.left = Math.round(res.left) + 'px';
    popEl.style.top = Math.round(res.top) + 'px';
    placePopArrow(res, ar, pw, ph);
  }

  /** 箭头贴气泡朝向坞的一边，另一轴对齐被点图标中心（限位防出圆角） */
  function placePopArrow(res, ar, pw, ph) {
    if (!popArrowEl) return;
    var ax = (ar.left + ar.right) / 2;
    var ay = (ar.top + ar.bottom) / 2;
    var x;
    var y;
    if (res.side === 'right') {
      x = res.left - 5;
      y = Math.max(res.top + 14, Math.min(ay, res.top + ph - 14));
    } else if (res.side === 'left') {
      x = res.left + pw - 5;
      y = Math.max(res.top + 14, Math.min(ay, res.top + ph - 14));
    } else if (res.side === 'top') {
      y = res.top + ph - 5;
      x = Math.max(res.left + 14, Math.min(ax, res.left + pw - 14));
    } else {
      y = res.top - 5;
      x = Math.max(res.left + 14, Math.min(ax, res.left + pw - 14));
    }
    popArrowEl.hidden = false;
    popArrowEl.style.left = Math.round(x) + 'px';
    popArrowEl.style.top = Math.round(y) + 'px';
  }

  /** 收起箭头（气泡关闭或抽屉态） */
  function hidePopArrow() {
    if (popArrowEl) popArrowEl.hidden = true;
  }

  /** 单槽的渲染数据（内容差异在 mecha/troop/gear/preset 各自 view 内，容器只负责套用） */
  function ringView(m, nowSec) {
    if (m.kind === 'troop') return troopView.ringView(m);
    if (m.kind === 'presetQueue') return presetView.ringView(m);
    if (m.kind === 'mecha') return mechaView.ringView(m, nowSec);
    return gearView.ringView(m, nowSec);
  }

  /** 战斗预设图标多英雄路径：按顺序列出非空路径 */
  function iconPathsOf(m) {
    if (m.kind === 'presetQueue') {
      var list = Array.isArray(m.iconPaths) ? m.iconPaths : [];
      var out = [];
      for (var i = 0; i < list.length; i++) {
        if (list[i]) out.push(list[i]);
      }
      if (!out.length && m.iconPath) out.push(m.iconPath);
      return out;
    }
    return m.iconPath ? [m.iconPath] : [];
  }

  /** 图标路径签名（预设为多路径顺序拼接；路径实质变化才重载） */
  function iconKeyOf(m) {
    return iconPathsOf(m).join('|');
  }

  /** 无图标时的占位文字（战斗预设用「战」，其余取名字首字） */
  function fallbackTextOf(m) {
    if (m.kind === 'presetQueue') return m.fallbackText || '战';
    return m.name ? m.name.charAt(0) || '?' : '?';
  }

  /** 多队列扇形角标签名（队列 id/状态/目标点变化才重绘） */
  function marchSigOf(m) {
    var list = Array.isArray(m.marches) ? m.marches : [];
    var parts = [];
    for (var i = 0; i < list.length; i++) {
      var mm = list[i];
      parts.push(
        mm.id +
          ':' +
          (Number(mm.st) || 0) +
          ':' +
          Math.round(Number(mm.tx) || 0) +
          ',' +
          Math.round(Number(mm.ty) || 0),
      );
    }
    return parts.join('|');
  }

  /** 应用环与角标（tick 每拍调用；脏检查后只写在变的值） */
  function applyRing(m, nowSec) {
    var n = nodes[m.key];
    if (!n) return;
    if (m.kind === 'presetQueue') {
      var msig = marchSigOf(m);
      if (msig !== n.marchSig && n.mfan) {
        n.marchSig = msig;
        n.mfan.innerHTML = presetView.marchBadgesHtml(m);
        n.mfan.hidden = !msig;
      }
      var marching = !!(m.marches && m.marches.length);
      if (marching !== n.marching) {
        n.marching = marching;
        n.el.classList.toggle('marching', marching);
      }
      var heroMiss = !marching && Number(m.heroMissing) > 0;
      if (heroMiss !== n.heroMiss) {
        n.heroMiss = heroMiss;
        n.el.classList.toggle('hero-miss', heroMiss);
      }
    }
    var rv = ringView(m, nowSec);
    var off = (RING_C * (1 - Math.max(0, Math.min(1, rv.ratio)))).toFixed(1);
    if (off !== n.off) {
      n.off = off;
      n.fill.setAttribute('stroke-dashoffset', off);
    }
    if (rv.color !== n.color) {
      n.color = rv.color;
      n.fill.setAttribute('stroke', rv.color);
    }
    if (rv.damaged !== n.damaged) {
      n.damaged = rv.damaged;
      n.el.classList.toggle('damaged', rv.damaged);
    }
    var isTxt = rv.badgeClass.indexOf('txt') >= 0;
    if (rv.badgeClass !== n.badgeClass) {
      n.badgeClass = rv.badgeClass;
      n.badge.className = rv.badgeClass;
      n.badgeText = isTxt ? rv.badgeText : '';
      if (isTxt) n.badge.textContent = rv.badgeText;
      else n.badge.innerHTML = rv.badgeHtml || '';
      n.badgeTitle = null;
    } else if (isTxt && rv.badgeText !== n.badgeText) {
      n.badgeText = rv.badgeText;
      n.badge.textContent = rv.badgeText;
    }
    if (rv.title !== n.badgeTitle) {
      n.badgeTitle = rv.title;
      n.badge.title = rv.title;
      n.el.title = rv.title;
    }
  }

  /**
   * 载入图标（dataURL；失败露名字首字/编队N，tick 退避补试；retry 路径不落 heroIcon 失败缓存）。
   * 战斗预设按 iconPaths 顺序逐路径尝试（首个英雄图标无效/解码失败顺延下一个英雄）。
   * dataURL 先由游离 Image 解码验证，成功后才把 disc 的文字占位换成 <img>——引擎产物偶发
   * 解码失败/空帧时，坏图绝不顶掉文字占位（真机曾出现空图覆盖文字的「黑圆」实证 20261208）。
   */
  function loadIcon(m, disc) {
    var paths = iconPathsOf(m);
    if (!paths.length) return;
    var key = m.key;
    var currentKey = iconKeyOf(m);
    iconTries[key] = (iconTries[key] || 0) + 1;
    function failAll() {
      iconRetryAt[key] = Date.now() + ICON_RETRY_MS; // 失败退避，tick 补试
      if (!iconWarned[key]) {
        iconWarned[key] = true;
        log.warn('dock icon load failed. key=%s;path=%s', key, paths.join('|'));
      }
    }
    function tryPath(i) {
      if (i >= paths.length) {
        failAll();
        return;
      }
      var path = paths[i];
      heroIcon.load(
        path,
        function (url) {
          if (!url) {
            tryPath(i + 1);
            return;
          }
          var probe = new Image(); // dataURL 解码验证（同一 URL 浏览器缓存命中，代价可忽略）
          probe.onload = function () {
            var cur = nodes[key];
            if (!cur || cur.disc !== disc || !disc.isConnected) return;
            if (cur.iconPath !== currentKey) return; // 路径已更新，旧结果作废
            var img = cur.img;
            if (!img) {
              img = document.createElement('img');
              img.alt = '';
              img.draggable = false;
              cur.img = img;
            }
            if (!img.parentNode) {
              disc.innerHTML = ''; // 解码通过才替换文字占位
              disc.appendChild(img);
            }
            img.src = url;
            iconRetryAt[key] = 0;
            cur.imgPath = currentKey; // 记成功签名：retryIcon 据此停试（路径变更后仍会补试）
          };
          probe.onerror = function () {
            tryPath(i + 1);
          };
          probe.src = url;
        },
        { retry: true },
      );
    }
    tryPath(0);
  }

  /**
   * 图标失败补试：资源包晚就绪（未进过机库）时首载失败，tick 每 5s 补试至上限；
   * 成功后替换占位（已成功/已到上限则 no-op）。
   * @param {object} m 槽投影
   */
  function retryIcon(m) {
    var n = nodes[m.key];
    if (!n) return;
    if (n.img && n.imgPath === iconKeyOf(m)) return; // 当前路径已成功挂载
    if ((iconTries[m.key] || 0) >= ICON_MAX_TRIES) return;
    if (Date.now() < (iconRetryAt[m.key] || 0)) return;
    loadIcon(m, n.disc);
  }

  /** 战斗预设编号文本（投影优先 presetIndex，缺省回退 ref） */
  function presetNoOf(m) {
    var n = m && m.presetIndex != null ? m.presetIndex : m ? m.ref : '';
    return String(n == null ? '' : n);
  }

  function presetNoElHtml(m) {
    var no = presetNoOf(m);
    return (
      '<span class="pnum' +
      (no.length > 1 ? ' long' : '') +
      '" aria-hidden="true">' +
      esc(no) +
      '</span>'
    );
  }

  /** 新建一个槽节点（只建一次，后续只改属性）；机甲/兵种共用壳，点击按 kind 分发 */
  function buildItemEl(m) {
    var el = document.createElement('button');
    el.type = 'button';
    el.className =
      'mecha' +
      (m.kind === 'troop'
        ? ' troop'
        : m.kind === 'presetQueue'
          ? ' preset' + (iconPathsOf(m).length ? '' : ' nohero')
          : '');
    el.dataset.id = m.key;
    el.setAttribute('aria-label', itemAria(m));
    el.innerHTML =
      '<svg class="ring" viewBox="0 0 56 56" aria-hidden="true">' +
      '<circle class="bg" cx="28" cy="28" r="' +
      RING_R +
      '"></circle>' +
      '<circle class="fill" cx="28" cy="28" r="' +
      RING_R +
      '" ' +
      'stroke-dasharray="' +
      RING_C.toFixed(2) +
      '" stroke-dashoffset="0"></circle></svg>' +
      '<span class="disc">' +
      esc(fallbackTextOf(m)) +
      '</span>' +
      (m.kind === 'presetQueue' ? presetNoElHtml(m) : '') +
      '<span class="hkey" aria-hidden="true"></span>' +
      '<span class="badge" aria-hidden="true"></span>' +
      '<span class="mfan" aria-hidden="true" hidden></span>';
    var disc = el.querySelector('.disc');
    var hkEl = el.querySelector('.hkey');
    hkEl.textContent = m.hk || '';
    el.addEventListener('click', function (ev) {
      if (suppressClick) return; // 刚拖拽完的合成 click 不触发图标
      var cur = findItem(m.key);
      if (!cur) return;
      if (cur.kind === 'presetQueue') {
        var hit = ev.target && ev.target.closest ? ev.target.closest('.mfan .badge') : null;
        if (hit) {
          ev.stopPropagation();
          var mid = hit.getAttribute('data-march-id');
          if (mid) {
            onPresetMarch(cur, mid);
            return;
          }
          if (hit.getAttribute('data-march-more')) {
            openMarchChoice(cur, el);
            return;
          }
          return;
        }
      }
      activateItem(cur, el);
    });
    nodes[m.key] = {
      el: el,
      fill: el.querySelector('.fill'),
      disc: disc,
      hk: hkEl,
      hkText: m.hk || '',
      pnum: el.querySelector('.pnum'),
      pnumText: m.kind === 'presetQueue' ? presetNoOf(m) : '',
      badge: el.querySelector('.badge'),
      mfan: el.querySelector('.mfan'),
      marchSig: '',
      marching: false,
      iconPath: iconKeyOf(m),
      img: null,
      imgPath: '',
      off: '',
      color: '',
      badgeClass: '',
      badgeText: '',
      badgeTitle: null,
      heroMiss: false,
      damaged: false,
    };
    loadIcon(m, disc);
    return el;
  }

  /**
   * 激活一个槽：图标点击与槽位快捷键共用同一入口（只开/收气泡，绝不直接发协议）。
   * @param {object} cur 槽投影
   * @param {HTMLElement} el 入口图标（气泡定位/箭头锚点）
   */
  function activateItem(cur, el) {
    popAnchor = el;
    if (cur.kind === 'troop') {
      // 同一兵种再点一下 = 收起试算气泡（执行中不收起，保证「中断」可达）；其他兵种交给上层切换计划
      if (planPop && Number(planPop.plan.ref) === Number(cur.armyId)) {
        if (planPop.exec && planPop.exec.pending) return;
        closePop();
        return;
      }
      onTroopClick(cur);
      return;
    }
    if (cur.kind === 'presetQueue') {
      if (presetInfoPop && presetInfoPop.m.key === cur.key) {
        closePop();
        return;
      }
      if (marchPop && marchPop.m.key === cur.key) {
        closePop();
        return;
      }
      if (
        planPop &&
        planPop.plan &&
        planPop.plan.kind === 'presetQueue' &&
        Number(planPop.plan.presetIndex) === Number(cur.presetIndex)
      ) {
        if (planPop.exec && planPop.exec.pending) return;
        closePop();
        return;
      }
      var ms = Array.isArray(cur.marches) ? cur.marches : [];
      if (ms.length > 1) {
        openMarchChoice(cur, el);
        return;
      }
      // 行军中 → 信息卡（卡内定位队列）；有缺口/英雄不齐 → 补员计划；其余弹战斗预设信息卡
      if (ms.length === 1 || (!(Number(cur.gap) > 0) && !(Number(cur.heroMissing) > 0))) {
        openPresetInfo(cur, el);
        return;
      }
      onPresetClick(cur);
      return;
    }
    if (cur.kind !== 'mecha') {
      // 道具类槽（城皮技能/药剂/护盾）：同一个槽再点一下收起气泡
      if (gearPop && gearPop.m.key === cur.key) {
        if (gearPop.pending) return;
        closePop();
        return;
      }
      openGear(cur);
      return;
    }
    if (mechaInfoPop && mechaInfoPop.m.key === cur.key) {
      closePop();
      return;
    }
    if (cur.state === 5) onRepairClick(cur);
    else openMechaInfo(cur);
  }

  /**
   * 同步分组行容器（一组一行）并把槽节点按行归位；行成员签名未变时不重建容器，避免每秒搬 DOM。
   * @param {string[][]|undefined} rows 每行成员（投影 key 数组，按分组顺序；缺省=单行全量）
   */
  function syncRows(rows) {
    if (!dockEl) return;
    var keys =
      Array.isArray(rows) && rows.length
        ? rows
        : [
            items.map(function (m) {
              return m.key;
            }),
          ];
    var sig = JSON.stringify(keys);
    if (sig !== lastRowsSig) {
      lastRowsSig = sig;
      rowEls.forEach(function (r) {
        if (r.parentNode) r.parentNode.removeChild(r);
      });
      rowEls = keys.map(function () {
        var row = document.createElement('div');
        row.className = 'drow';
        dockEl.appendChild(row);
        return row;
      });
    }
    for (var i = 0; i < keys.length; i++) {
      var row = rowEls[i];
      if (!row) continue;
      for (var j = 0; j < keys[i].length; j++) {
        var n = nodes[keys[i][j]];
        if (!n) continue;
        var ref = row.childNodes[j] || null;
        if (ref !== n.el) row.insertBefore(n.el, ref);
      }
    }
  }

  /**
   * pocketcc 控制面板是否展开（面板内操作/打字时槽位快捷键让位，避免误触坞气泡）。
   * @returns {boolean}
   */
  function panelVisible() {
    var h = document.getElementById('pocketcc-host');
    var p = h && h.shadowRoot && h.shadowRoot.getElementById('pc-panel');
    return !!(p && !p.hidden);
  }

  /**
   * 槽位快捷键触发：等价点击该槽图标（兵种开/收试算气泡、道具类开/收使用气泡、机甲按损坏态分流）。
   * 整坞隐藏 / 面板展开 / 目标槽不在场时返回 false，让按键透传给游戏。
   * @param {string} key 投影 key
   * @returns {boolean} true=已触发并消费按键
   */
  function fireSlot(key) {
    if (!host || coveredState || emptyState || host.style.display === 'none') return false;
    if (panelVisible()) return false;
    var cur = findItem(key);
    var n = nodes[key];
    if (!cur || !n) return false;
    activateItem(cur, n.el);
    return true;
  }

  /** 当前槽投影（按稳定 key 查） @param {string} key @returns {object|undefined} */
  function findItem(key) {
    for (var i = 0; i < items.length; i++) {
      if (items[i].key === key) return items[i];
    }
    return undefined;
  }

  /** 槽 aria/悬停描述（内容差异在 mecha/troop/gear/preset 各自 view 内） */
  function itemAria(m) {
    if (m.kind === 'troop') return troopView.itemAria(m);
    if (m.kind === 'presetQueue') return presetView.itemAria(m);
    if (m.kind === 'mecha') return mechaView.itemAria(m);
    return gearView.itemAria(m);
  }

  /** @type {string[]} 自动修复手段默认顺序（面板 autoOrder 未同步时的兜底） */
  var AUTO_KIND_ORDER = ['castle', 'item', 'grail', 'skill'];

  /** @type {string[]} 运行时自动手段顺序（index 经 update 同步面板配置，顺序即优先级） */
  var autoKindOrder = AUTO_KIND_ORDER.slice();
  /** @type {Object<string, boolean>} 不参与自动的手段 kind 集合（面板 autoOff） */
  var autoKindOff = Object.create(null);

  /**
   * 渲染确认气泡：auto 模式只显示「将使用」摘要（手动列表折叠，点「手动选择」展开）；
   * manual 模式显示原四手段列表自行挑选。打开时与选中变化时重绘。
   * @param {number} nowSec 服务器秒
   */
  function renderPop(nowSec) {
    if (!popEl || !confirm) return;
    popEl.classList.remove('report');
    popEl.setAttribute('aria-label', '维修确认');
    popEl.innerHTML = mechaView.renderConfirmHtml(confirm, nowSec);
    popSubEl = popEl.querySelector('.sub');
    popEl.querySelectorAll('.opt').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var key = btn.dataset.key;
        for (var i = 0; i < confirm.options.length; i++) {
          if (confirm.options[i].key === key && !confirm.options[i].disabled) {
            confirm.selected = confirm.options[i];
            break;
          }
        }
        renderPop(nowSec);
      });
    });
    var link = popEl.querySelector('.link');
    if (link) {
      link.addEventListener('click', function () {
        confirm.manual = !confirm.manual;
        renderPop(nowSec);
      });
    }
    var cancel = popEl.querySelector('.close');
    if (cancel) cancel.addEventListener('click', closePop);
    var ok = popEl.querySelector('.ok');
    if (ok) {
      ok.addEventListener('click', function () {
        if (!confirm || !confirm.selected) return;
        var mechaArg = confirm.mecha;
        var option = confirm.selected;
        var mode = confirm.manual ? 'manual' : 'auto';
        closePop();
        onSubmit(mechaArg, option, mode);
      });
    }
    positionPop();
  }

  /**
   * 气泡里的游戏图标：troop/view 只输出带 data-ipath 的占位 img（含稀有资源/道具/钻石图标，
   * 路径取自 ITEM 表与 LocalUtils），这里经 heroIcon.load 换成 dataURL 后显示；
   * 加载失败保留文字徽标（img 不解除 hidden），静态快照环境无 __require 时同样静默。
   */
  function hydrateIcons() {
    if (!popEl) return;
    var imgs = popEl.querySelectorAll('img[data-ipath]');
    for (var i = 0; i < imgs.length; i++) {
      (function (img) {
        var path = img.getAttribute('data-ipath');
        img.removeAttribute('data-ipath');
        if (!path) return;
        heroIcon.load(
          path,
          function (url) {
            if (!url || !img.parentNode) return;
            img.src = url;
            img.hidden = false;
            if (img.parentNode.classList) img.parentNode.classList.add('hasicon');
          },
          { retry: true },
        );
      })(imgs[i]);
    }
  }

  /** 渲染补员计划/报告气泡（内容在 troop/preset/view，容器只装配关闭/执行/中断事件） */
  function renderPlan() {
    if (!popEl || !planPop) return;
    var report = planPop.exec && planPop.exec.report;
    popEl.classList.toggle('report', !!report);
    popEl.setAttribute('aria-label', report ? '补员报告' : '补员计划');
    var kind = planPop.plan && planPop.plan.kind;
    popEl.innerHTML = report
      ? troopView.renderReportHtml(planPop)
      : kind === 'presetQueue'
        ? presetView.renderPlanHtml(planPop)
        : troopView.renderPlanHtml(planPop);
    popSubEl = null;
    hydrateIcons();
    var close = popEl.querySelector('.close');
    if (close) close.addEventListener('click', closePop);
    var run = popEl.querySelector('[data-exec]');
    if (run)
      run.addEventListener('click', function () {
        if (!planPop || !planPop.exec || planPop.exec.pending) return;
        planPop.exec.pending = true;
        renderPlan();
        onPlanExec(planPop.plan);
      });
    var stop = popEl.querySelector('[data-stop]');
    if (stop)
      stop.addEventListener('click', function () {
        if (!planPop || !planPop.exec || !planPop.exec.pending) return;
        // 先置灰防连点；执行侧中断后由其 setPlanExec(false)/showPlanReport 收尾
        stop.disabled = true;
        stop.textContent = '中断中…';
        onPlanStop(planPop.plan);
      });
    var reportBtn = popEl.querySelector('[data-report]');
    if (reportBtn)
      reportBtn.addEventListener('click', function () {
        if (!planPop || !planPop.exec) return;
        planPop.exec.showReport = !planPop.exec.showReport;
        renderPlan();
      });
    positionPop();
  }

  /**
   * 打开补员计划气泡（与维修确认互斥）。P5a 起可带执行状态：
   * exec={canExec:boolean,pending:boolean,progress?:object,report?:object}；无执行能力的计划仍只有「关闭」。
   * 对账期（已提交、尚未观测到落地）重开槽位时带 report：直接展示已执行报告，不再显示「执行中/99%/中断」。
   * showReport 为「查看消耗」材料汇总页的展开态（默认显示渠道去重，展开后正文换成按材料汇总的数量清单），
   * 由气泡内「查看消耗/收起消耗」切换。
   * @param {object} planObj buildPlan 产物
   * @param {{canExec:boolean,pending:boolean,progress?:object,report?:object}} [exec] 执行能力/在途状态/已提交回执
   */
  function openPlan(planObj, exec) {
    if (!planObj) return;
    closePop();
    planPop = {
      plan: planObj,
      exec: {
        canExec: !!(exec && exec.canExec),
        pending: !!(exec && exec.pending),
        progress: (exec && exec.progress) || null,
        report: (exec && exec.report) || null,
        showReport: false,
      },
    };
    popEl.hidden = false;
    renderPlan();
    positionPop();
  }

  /**
   * 更新当前计划气泡的执行状态。
   * 在途/非在途切换整体重绘（按钮在「执行补员/中断」间切换）；持续在途时只原位更新进度，
   * 不重建 DOM（避免正在点的「中断」按钮被替换导致点击丢失）。
   * @param {boolean} pending 是否在途
   * @param {{need:number,done:number,round:number,stage:string}} [progress] 估算进度
   */
  function setPlanExec(pending, progress) {
    if (!planPop || !planPop.exec) return;
    var was = planPop.exec.pending;
    planPop.exec.pending = !!pending;
    if (progress) planPop.exec.progress = progress;
    if (was !== planPop.exec.pending) renderPlan();
    else if (planPop.exec.pending) updatePlanProgress(planPop.exec.progress);
  }

  /** 原位刷新进度条/文案（通道状态变化时才整块重绘通道行，避免逐帧重建中断按钮） */
  function updatePlanProgress(progress) {
    if (!popEl || !planPop || !planPop.exec.pending) return;
    var bar = popEl.querySelector('.prog');
    var txt = popEl.querySelector('.progtxt');
    var chs = progress && progress.channels;
    var sig = chs ? troopView.laneSig(chs) : '';
    if (chs && sig !== planPop.exec.laneSig) {
      planPop.exec.laneSig = sig;
      renderPlan();
      return;
    }
    if (!bar && !txt) {
      renderPlan();
      return;
    }
    var pv = troopView.progView(progress, true);
    if (bar) {
      bar.setAttribute('aria-valuenow', String(pv.pct));
      var fill = bar.querySelector('i');
      if (fill) fill.style.width = pv.pct + '%';
    }
    if (txt) txt.textContent = pv.line;
  }

  /**
   * 把当前计划气泡切换为消耗报告（执行完成/中断后原地展示，不自动关闭）。
   * ref 用于防止执行期间用户已切到其它兵种时把报告贴到错误的气泡上；kind 防止预设/兵种同号串台。
   * @param {object} report {lines,totals,cost,stop,aborted,settled}
   * @param {number} [ref] 目标（plan.ref：兵种 armyId 或预设编号）
   * @param {string} [kind] 计划类型（presetQueue；缺省不校验）
   */
  function showPlanReport(report, ref, kind) {
    if (!planPop || !report) return;
    if (kind && planPop.plan && planPop.plan.kind !== kind) return;
    if (ref != null && Number(planPop.plan && planPop.plan.ref) !== Number(ref)) return;
    planPop.exec.report = report;
    planPop.exec.showReport = false;
    renderPlan();
    positionPop();
  }

  /**
   * 更新报告的对账结论（气泡已被手动关闭/已切换兵种时静默）。
   * @param {boolean} changed 是否观测到修复/计数落地
   * @param {number} [ref] 目标（plan.ref）
   * @param {number} [landed] 实际落地增量（可战上升数；落地时用于覆盖回执估算）
   * @param {string} [kind] 计划类型（presetQueue；缺省不校验）
   */
  function settlePlanReport(changed, ref, landed, kind) {
    if (!planPop || !planPop.exec || !planPop.exec.report) return;
    if (kind && planPop.plan && planPop.plan.kind !== kind) return;
    if (ref != null && Number(planPop.plan && planPop.plan.ref) !== Number(ref)) return;
    planPop.exec.report.settled = changed ? 'landed' : 'unconfirmed';
    if (changed && landed != null) {
      planPop.exec.report.landed = Math.max(0, Number(landed) || 0);
    }
    renderPlan();
    positionPop();
  }

  /**
   * 打开确认气泡。
   * @param {object} mechaArg 目标机甲（update 投影）
   * @param {number} nowSec 服务器秒
   */
  function openPop(mechaArg, nowSec) {
    closePop();
    var options = mechaView.buildOptions(repairers);
    if (!options.length) {
      toast('暂无可用维修手段');
      return;
    }
    var auto = mechaView.pickAutoOption(options, autoKindOrder, autoKindOff);
    // 默认自动模式直接选中首选；四种手段全不可用时退手动列表（置灰项可见，确认按钮禁用）
    confirm = { mecha: mechaArg, options: options, selected: auto, manual: !auto };
    popEl.hidden = false;
    renderPop(nowSec);
    positionPop();
  }

  /**
   * 效果描述限高：默认 2 行，量出被裁掉的高度后按需挂「…展开」；
   * 用户已展开（gearPop.expanded）时按同一差值把卡片抬高，重绘/30s 刷新不丢展开态。
   */
  function setupGearExpanded() {
    var box = popEl && popEl.querySelector('.auto');
    var txt = box && box.querySelector('.txt');
    if (!box || !txt) return;
    var full = txt.scrollHeight;
    var clamped = txt.clientHeight;
    if (!(full > clamped + 1)) return;
    box.classList.add('clamped');
    var more = box.querySelector('.more');
    if (!gearPop || !gearPop.expanded) return;
    var extra = Math.max(0, full - clamped);
    box.classList.add('expanded');
    popEl.classList.add('expanded');
    popEl.style.setProperty('--extra', extra + 'px');
    if (more) more.textContent = '收起';
  }

  /**
   * 渲染道具类槽气泡（城皮技能/药剂/护盾；内容在 gear/view，容器只装配关闭/使用事件）。
   * @param {number} nowSec 服务器秒
   */
  function renderGear(nowSec) {
    if (!popEl || !gearPop) return;
    popEl.classList.remove('report');
    popEl.classList.remove('expanded');
    popEl.style.removeProperty('--extra');
    popEl.setAttribute('aria-label', '道具使用确认');
    popEl.innerHTML = gearView.renderGearHtml(gearPop.m, nowSec, gearPop.pending);
    popSubEl = popEl.querySelector('.sub');
    hydrateIcons();
    setupGearExpanded();
    var cancel = popEl.querySelector('.close');
    if (cancel) cancel.addEventListener('click', closePop);
    var more = popEl.querySelector('[data-gear-more]');
    if (more)
      more.addEventListener('click', function () {
        var box = popEl.querySelector('.auto');
        var txt = box && box.querySelector('.txt');
        if (!box || !txt) return;
        var open = !box.classList.contains('expanded');
        var extra = open ? Math.max(0, txt.scrollHeight - txt.clientHeight) : 0;
        box.classList.toggle('expanded', open);
        popEl.classList.toggle('expanded', open);
        if (open) popEl.style.setProperty('--extra', extra + 'px');
        else popEl.style.removeProperty('--extra');
        more.textContent = open ? '收起' : '…展开';
        gearPop.expanded = open;
        positionPop();
      });
    var useBtn = popEl.querySelector('[data-gear-use]');
    if (useBtn)
      useBtn.addEventListener('click', function () {
        if (!gearPop || gearPop.pending) return;
        var target = gearPop.m;
        var popRef = gearPop;
        gearPop.pending = true;
        renderGear(lastNowSec);
        Promise.resolve(onGearUse(target))
          .then(function (res) {
            if (gearPop !== popRef) return;
            gearPop.pending = false;
            if (res && res.ok) {
              closePop();
              return;
            }
            toast((res && res.msg) || '操作失败', true);
            renderGear(lastNowSec);
          })
          .catch(function (err) {
            if (gearPop !== popRef) return;
            gearPop.pending = false;
            toast('操作失败', true);
            log.warn('gear use threw. key=%s;err=%s', target.key, err && err.message);
            renderGear(lastNowSec);
          });
      });
    positionPop();
  }

  /**
   * 打开道具类槽气泡（与维修确认/补员计划互斥）。
   * @param {object} m 槽投影
   */
  function openGear(m) {
    closePop();
    gearPop = { m: m, pending: false, expanded: false };
    popEl.hidden = false;
    renderGear(lastNowSec);
    positionPop();
  }

  /** 渲染战斗预设多队列选择气泡（点击项跳转对应队列） */
  function renderMarchChoice() {
    if (!popEl || !marchPop) return;
    popEl.classList.remove('report');
    popEl.setAttribute('aria-label', '选择出行队列');
    popEl.innerHTML = presetView.renderMarchChoiceHtml(marchPop.m);
    popSubEl = null;
    popEl.querySelectorAll('.mrow').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-march-id');
        var cur = marchPop && marchPop.m;
        closePop();
        if (cur && id) onPresetMarch(cur, id);
      });
    });
    var close = popEl.querySelector('.close');
    if (close) close.addEventListener('click', closePop);
    positionPop();
  }

  /**
   * 打开战斗预设多队列选择气泡（与维修确认/补员计划/道具气泡互斥）。
   * @param {object} m 槽投影
   * @param {HTMLElement} el 入口图标（定位/箭头锚点）
   */
  function openMarchChoice(m, el) {
    closePop();
    popAnchor = el;
    marchPop = { m: m };
    popEl.hidden = false;
    renderMarchChoice();
    positionPop();
  }

  /** 渲染战斗预设信息卡（兵员已齐/行军中；内容在 preset/view） */
  function renderPresetInfo() {
    if (!popEl || !presetInfoPop) return;
    popEl.classList.remove('report');
    popEl.setAttribute('aria-label', '战斗预设信息');
    popEl.innerHTML = presetView.renderInfoHtml(presetInfoPop.m);
    popSubEl = null;
    hydrateIcons();
    var close = popEl.querySelector('.close');
    if (close) close.addEventListener('click', closePop);
    var locate = popEl.querySelector('[data-preset-locate]');
    if (locate)
      locate.addEventListener('click', function () {
        var cur = presetInfoPop && presetInfoPop.m;
        if (!cur || !(cur.marches && cur.marches.length)) return;
        var mid = cur.marches[0].id;
        closePop();
        onPresetMarch(cur, mid);
      });
    positionPop();
  }

  /**
   * 打开战斗预设信息卡（与计划/确认/道具气泡互斥）。
   * @param {object} m 槽投影
   * @param {HTMLElement} el 入口图标（定位/箭头锚点）
   */
  function openPresetInfo(m, el) {
    closePop();
    popAnchor = el;
    presetInfoPop = { m: m };
    popEl.hidden = false;
    renderPresetInfo();
    positionPop();
  }

  /** 渲染机甲信息卡（机甲/芯片组 TAB；内容在 mecha/view） */
  function renderMechaInfo() {
    if (!popEl || !mechaInfoPop) return;
    popEl.classList.remove('report');
    popEl.setAttribute('aria-label', '机甲信息');
    popEl.innerHTML = mechaView.renderInfoHtml(mechaInfoPop.m, mechaInfoPop.tab);
    popSubEl = null;
    hydrateIcons();
    var close = popEl.querySelector('.close');
    if (close) close.addEventListener('click', closePop);
    popEl.querySelectorAll('[data-mecha-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!mechaInfoPop) return;
        var tab = btn.getAttribute('data-mecha-tab');
        if (tab !== 'mecha' && tab !== 'chips') return;
        if (mechaInfoPop.tab === tab) return;
        mechaInfoPop.tab = tab;
        renderMechaInfo();
        positionPop();
      });
    });
    // 芯片格点开详情浮层（每枚芯片一份，命中 data-detail）；点浮层任意处回到芯片组
    popEl.querySelectorAll('[data-chip]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pos = btn.getAttribute('data-chip');
        var layer = popEl.querySelector('.chiplayer');
        if (!layer) return;
        layer.querySelectorAll('.chipdetail').forEach(function (d) {
          d.hidden = d.getAttribute('data-detail') !== pos;
        });
        layer.hidden = false;
      });
    });
    var chiplayer = popEl.querySelector('.chiplayer');
    if (chiplayer)
      chiplayer.addEventListener('click', function () {
        chiplayer.hidden = true;
      });
    var locate = popEl.querySelector('[data-mecha-locate]');
    if (locate)
      locate.addEventListener('click', function () {
        var cur = mechaInfoPop && mechaInfoPop.m;
        closePop();
        if (cur) onMechaMarch(cur);
      });
    positionPop();
  }

  /**
   * 打开机甲信息卡（非损坏态；损坏仍走维修确认）。
   * @param {object} m 槽投影
   */
  function openMechaInfo(m) {
    closePop();
    mechaInfoPop = { m: m, tab: 'mecha' };
    popEl.hidden = false;
    renderMechaInfo();
    positionPop();
  }

  /** 关闭确认气泡 */
  function closePop() {
    confirm = null;
    planPop = null;
    gearPop = null;
    marchPop = null;
    presetInfoPop = null;
    mechaInfoPop = null;
    popSubEl = null;
    popKeep = null;
    hidePopArrow();
    if (popEl) {
      popEl.hidden = true;
      popEl.innerHTML = '';
      popEl.classList.remove('sheet', 'report', 'expanded');
      popEl.style.removeProperty('--extra');
    }
  }

  /**
   * Esc 等外部关闭入口：气泡在场才关并返回 true（供热键注册表决定是否消费按键，
   * 不在场返回 false 让 Esc 继续透传给游戏原生弹窗关闭）。
   * @returns {boolean}
   */
  function closePopByKey() {
    var open = !!(popEl && !popEl.hidden);
    closePop();
    return open;
  }

  /**
   * 空格 / Enter 主操作入口：气泡在场时触发该气泡的主按钮，走与点击按钮完全相同的监听路径。
   * 主按钮口径：维修确认=确认维修、补员计划=执行补员/中断、道具=使用；
   * 没有可用主操作且只剩「关闭」时，关闭即主按钮（报告态、无执行渠道的计划、不可用道具）。
   * 主操作在途置灰（发送中/中断中）时按键无动作但消费，避免中途误关或落到游戏里；
   * 气泡不在场返回 false 让按键透传。
   * @returns {boolean}
   */
  function popPrimaryByKey() {
    if (!popEl || popEl.hidden) return false;
    var btn;
    if (marchPop) {
      btn = popEl.querySelector('.close');
    } else if (presetInfoPop) {
      btn = popEl.querySelector('[data-preset-locate]') || popEl.querySelector('.close');
    } else if (mechaInfoPop) {
      btn = popEl.querySelector('[data-mecha-locate]') || popEl.querySelector('.close');
    } else if (gearPop) {
      var useBtn = popEl.querySelector('[data-gear-use]');
      // 在途置灰的「发送中」仍占主键（不误关）；压根没有使用键（不可用态）才回落关闭
      btn = useBtn ? (useBtn.disabled ? null : useBtn) : popEl.querySelector('.close');
    } else if (planPop) {
      if (planPop.exec && planPop.exec.pending) {
        var stop = popEl.querySelector('[data-stop]');
        btn = stop && !stop.disabled ? stop : null;
      } else {
        var run = popEl.querySelector('[data-exec]');
        // 无执行键即只剩关闭（报告态/未设目标/无可执行渠道）
        btn = run ? (run.disabled ? null : run) : popEl.querySelector('.close');
      }
    } else if (confirm) {
      var ok = popEl.querySelector('.ok');
      btn = ok && !ok.disabled && confirm.selected ? ok : null;
    }
    if (btn) btn.click();
    return true;
  }

  /**
   * 气泡外点击关闭：shadow DOM 用 composedPath 判归属；兵种图标的点击留给其 click
   * 自行切换/收起，避免先关再开的闪烁。执行中不关闭（保证「中断」按钮可达）。
   * @param {PointerEvent} ev
   */
  function onOutsideDown(ev) {
    if (!popEl || popEl.hidden) return;
    if (planPop && planPop.exec && planPop.exec.pending) return;
    var path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    for (var i = 0; i < path.length; i++) {
      var t = path[i];
      if (t === popEl) return;
      if (
        t &&
        t.classList &&
        t.classList.contains('mecha') &&
        (t.classList.contains('troop') || t.classList.contains('preset'))
      )
        return;
    }
    closePop();
  }

  /** 惰性建 DOM：host + shadow + dock/pop/toast，一次绑好 resize */
  function build() {
    host = document.createElement('div');
    host.id = 'pocketcc-war-dock-host';
    host.style.cssText =
      'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<style>' +
      STYLE +
      '</style>' +
      '<div class="dock" role="toolbar" aria-label="战备坞"></div>' +
      '<div class="pop-arrow" hidden></div>' +
      '<div class="pop" role="dialog" aria-label="战备坞操作" hidden></div>' +
      '<div class="toast" role="status" aria-live="polite"></div>';
    dockEl = root.querySelector('.dock');
    popEl = root.querySelector('.pop');
    popArrowEl = root.querySelector('.pop-arrow');
    toastEl = root.querySelector('.toast');
    // 拖拽（整个坞可拖，>4px 才算）：down 在坞内感知，move/up/cancel 走 window 级——
    // 不 setPointerCapture（捕获会把 pointerup 目标重定向到坞，图标 click 全部失效，见 onDragDown）
    dockEl.addEventListener('pointerdown', onDragDown);
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', onDragUp);
    window.addEventListener('pointercancel', onDragCancel);
    // 气泡外点击关闭（捕获阶段只观察，不拦截游戏自身的点击）
    window.addEventListener('pointerdown', onOutsideDown, true);
    // 拖拽结束后的第一次 click 在捕获阶段吃掉（防拖完误触图标）
    dockEl.addEventListener(
      'click',
      function (ev) {
        if (!suppressClick) return;
        ev.stopPropagation();
        ev.preventDefault();
      },
      true,
    );
    // Escape 关闭确认气泡（焦点在气泡内时生效，不打扰游戏全局快捷键）
    popEl.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        closePop();
      }
    });
    document.body.appendChild(host);
    window.addEventListener('resize', onViewportChange);
    syncHostVisible();
  }

  /** 视口变化：合并到单 rAF（缩放/拖窗口会连发事件），视口没变直接跳过；重摆时不播折行滑动 */
  function onViewportChange() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(function () {
      resizeRaf = 0;
      if (!dockEl || coveredState) return;
      var vp = viewport();
      if (vp.w === lastVp.w && vp.h === lastVp.h) return;
      lastAnchor = null;
      placeDock(true);
    });
  }

  /**
   * 全量刷新数据（重建差异节点）。
   * @param {object} state {items, rows, repairers, now, autoOrder?, autoOff?}
   */
  function update(state) {
    if (!host) return;
    // 0 启用槽位（或槽位内容均不在数据里）→ 无内容可显 → 整坞隐藏（槽位为显示唯一真相，不渲染空位占位）。
    // 走 syncHostVisible 统一通道：与遮挡态取或，互不覆盖 display。
    var nowEmpty = !(state.items || []).length;
    if (nowEmpty !== emptyState) {
      emptyState = nowEmpty;
      if (nowEmpty) closePop();
      syncHostVisible();
    }
    // 自动手段顺序/参与集（面板配置，index 每次 refresh 同步）：顺序即自动首选优先级
    if (Array.isArray(state.autoOrder) && state.autoOrder.length) {
      autoKindOrder = state.autoOrder.slice();
    }
    autoKindOff = Object.create(null);
    if (Array.isArray(state.autoOff)) {
      state.autoOff.forEach(function (k) {
        autoKindOff[k] = 1;
      });
    }
    var prevByKey = Object.create(null);
    var i;
    for (i = 0; i < items.length; i++) prevByKey[items[i].key] = items[i];
    items = (state.items || []).map(function (m) {
      var merged = Object.assign({}, m);
      var prev = prevByKey[m.key];
      merged.repairOptions = m.repairOptions || (prev ? prev.repairOptions : null) || [];
      return merged;
    });
    repairers = state.repairers || null;
    var nowSec = Number(state.now) || 0;
    lastNowSec = nowSec;

    // 同步节点：新增/删除（顺序按投影顺序）
    var seen = Object.create(null);
    items.forEach(function (m) {
      seen[m.key] = 1;
      var n = nodes[m.key];
      if (!n) {
        buildItemEl(m);
      } else {
        var el = n.el;
        el.setAttribute('aria-label', itemAria(m));
        // 图标只在路径实质变化（如皮肤更换/更换内容/预设换英雄）时重载；损坏态不切图（靠 grayscale 滤镜）
        var ikey = iconKeyOf(m);
        if (ikey !== n.iconPath) {
          n.iconPath = ikey;
          if (m.kind === 'presetQueue') {
            n.img = null;
            n.imgPath = '';
            n.disc.textContent = fallbackTextOf(m);
          }
          if (ikey) loadIcon(m, n.disc);
        }
        if (m.name && !n.img) {
          n.disc.textContent = fallbackTextOf(m);
        }
        if ((m.hk || '') !== n.hkText) {
          n.hkText = m.hk || '';
          n.hk.textContent = n.hkText;
        }
        if (n.pnum) {
          var pno = presetNoOf(m);
          n.el.classList.toggle('nohero', !iconPathsOf(m).length);
          if (pno !== n.pnumText) {
            n.pnumText = pno;
            n.pnum.textContent = pno;
            n.pnum.className = 'pnum' + (pno.length > 1 ? ' long' : '');
          }
        }
      }
    });
    Object.keys(nodes).forEach(function (key) {
      if (!seen[key]) {
        var n = nodes[key];
        if (n.el.parentNode) n.el.parentNode.removeChild(n.el);
        delete nodes[key];
        delete iconRetryAt[key];
        delete iconTries[key];
        delete iconWarned[key];
      }
    });
    syncRows(state.rows);
    // 隐藏期间不实测自然宽（display:none 下测到 0 会污染缓存；恢复时 setCovered 补测）
    if (!coveredState) naturalWidth(); // 刷新内容自然宽缓存（图标数变化后 stepWidthAnim 穿透用）

    // 环/角标
    items.forEach(function (m) {
      applyRing(m, nowSec);
    });
    // 气泡目标状态更新（机甲列表可能已变）
    if (confirm) {
      var cur = findItem(confirm.mecha.key);
      if (!cur || cur.kind !== 'mecha' || cur.state !== 5) closePop();
      else {
        confirm.mecha = cur;
        // 资源快照可能已变（推送/上一发维修）：重建选项，保留仍可用的原选择，否则回落自动首选
        var prevKey = confirm.selected && confirm.selected.key;
        confirm.options = mechaView.buildOptions(repairers);
        confirm.selected = null;
        for (var oi = 0; oi < confirm.options.length; oi++) {
          var o = confirm.options[oi];
          if (o.key === prevKey && !o.disabled) {
            confirm.selected = o;
            break;
          }
        }
        if (!confirm.selected && !confirm.manual)
          confirm.selected = mechaView.pickAutoOption(confirm.options, autoKindOrder, autoKindOff);
        renderPop(nowSec);
      }
    }
    // 计划气泡：目标槽消失/目标值变更即关闭（快照已过期，避免展示与环不一致的旧计划）
    if (planPop) {
      if (planPop.plan && planPop.plan.kind === 'presetQueue') {
        var qcur = findItem('q' + planPop.plan.presetIndex);
        if (
          !qcur ||
          qcur.kind !== 'presetQueue' ||
          Number(qcur.target) !== Number(planPop.plan.target)
        )
          closePop();
      } else {
        var pcur = findItem('t' + planPop.plan.ref);
        if (!pcur || pcur.kind !== 'troop' || Number(pcur.target) !== Number(planPop.plan.target))
          closePop();
      }
    }
    // 多队列选择气泡：槽消失/不在行军中即关闭；队列集合变化原位重绘
    if (marchPop) {
      var mcur = findItem(marchPop.m.key);
      if (!mcur || mcur.kind !== 'presetQueue') {
        closePop();
      } else {
        var msig = marchSigOf(marchPop.m);
        marchPop.m = mcur;
        var msNow = Array.isArray(mcur.marches) ? mcur.marches : [];
        if (!msNow.length) closePop();
        else if (marchSigOf(mcur) !== msig) renderMarchChoice();
      }
    }
    // 预设信息卡：槽消失即关闭，其余原位刷新（行军/缺口/英雄随推送变化）
    if (presetInfoPop) {
      var qinfo = findItem(presetInfoPop.m.key);
      if (!qinfo || qinfo.kind !== 'presetQueue') closePop();
      else {
        presetInfoPop.m = qinfo;
        renderPresetInfo();
      }
    }
    // 机甲信息卡：槽消失或转为损坏（改走维修确认）即关闭，其余原位刷新并保留当前 TAB
    if (mechaInfoPop) {
      var minfo = findItem(mechaInfoPop.m.key);
      if (!minfo || minfo.kind !== 'mecha' || minfo.state === 5) closePop();
      else {
        mechaInfoPop.m = minfo;
        renderMechaInfo();
      }
    }
    // 道具类气泡：槽消失即关闭；其余原位刷新投影（持有量/冷却/生效态随推送变化）
    if (gearPop) {
      var gcur = findItem(gearPop.m.key);
      if (!gcur || gcur.kind === 'mecha' || gcur.kind === 'troop' || gcur.kind === 'presetQueue')
        closePop();
      else {
        gearPop.m = gcur;
        if (!gearPop.pending) renderGear(nowSec);
      }
    }
    if (!coveredState) placeDock();
  }

  /**
   * 每秒 tick：只刷新环比例与气泡剩余时间（不重建 DOM）。
   * @param {number} nowSec 服务器秒
   */
  function tick(nowSec) {
    if (!host) return;
    lastNowSec = Number(nowSec) || 0;
    items.forEach(function (m) {
      applyRing(m, nowSec);
      retryIcon(m);
    });
    if (confirm) {
      var target = confirm.mecha;
      var remain = Math.max(0, (target.cureCd || 0) - nowSec);
      if (popSubEl && popSubEl.isConnected)
        popSubEl.textContent =
          '剩余 ' +
          fmtRemain(remain) +
          ' · ' +
          (confirm.manual ? '手动选择，不自动换手段' : '自动择优，被拒自动换下一种');
    }
    if (gearPop) {
      var g = findItem(gearPop.m.key);
      if (!g) closePop();
      else if (popSubEl && popSubEl.isConnected)
        popSubEl.textContent = gearView.statusLine(g, nowSec);
    }
    // 视口未变不重摆：地图滚轮缩放等高频渲染期每秒省一次布局读
    if (!coveredState) {
      var vp = viewport();
      if (vp.w !== lastVp.w || vp.h !== lastVp.h) placeDock();
    }
  }

  /**
   * 轻提示（2.4s 自动消失）。
   * @param {string} msg 文案
   * @param {boolean} [isErr] 异常态（橙边）
   */
  function toast(msg, isErr) {
    if (!toastEl) return;
    toastEl.textContent = String(msg == null ? '' : msg);
    toastEl.classList.toggle('err', !!isErr);
    toastEl.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = 0;
      if (toastEl) toastEl.classList.remove('on');
    }, 2400);
  }

  /** 显示（幂等） */
  function show() {
    if (!host) build();
    placeDock();
  }

  /**
   * 原生浮层在场时整坞隐藏/恢复（邮件/活动/系统确认框等面板打开时让位）。
   * 隐藏：关掉维修确认气泡 + host display:none（整坞含气泡/toast 一起消失）；
   * 恢复：清除隐藏、重测自然宽（隐藏期间 DOM 不可测，缓存会停在 0）、清锚点缓存后重摆。
   * @param {boolean} hide true=隐藏（有原生浮层盖在画布上）
   */
  function setCovered(hide) {
    var v = !!hide;
    if (v === coveredState) return;
    coveredState = v;
    if (v) closePop();
    syncHostVisible();
  }

  /**
   * 应用外部几何（run 时从存储恢复）：非法/缺省值由 clampGeom 归一（旧 {dx}/{xRatio} 存档自动归类迁移）。
   * @param {object} g {anchor,leftGap,rightGap,bottomRatio}
   */
  function setGeom(g) {
    geom = clampGeom(g);
    lastAnchor = null;
    placeDock();
  }

  /** 销毁：摘 host、清监听与缓存（pause 调用） */
  function destroy() {
    closePop();
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = 0;
    }
    if (suppressTimer) {
      clearTimeout(suppressTimer);
      suppressTimer = 0;
    }
    if (resizeRaf) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    drag = null;
    suppressClick = false;
    if (animRaf) {
      cancelAnimationFrame(animRaf);
      animRaf = 0;
    }
    animW = -1;
    animTarget = -1;
    animLast = 0;
    naturalW = 0;
    mechaPx = -1;
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('pointermove', onDragMove);
    window.removeEventListener('pointerup', onDragUp);
    window.removeEventListener('pointercancel', onDragCancel);
    window.removeEventListener('pointerdown', onOutsideDown, true);
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    root = null;
    dockEl = null;
    popEl = null;
    popArrowEl = null;
    popAnchor = null;
    popKeep = null;
    toastEl = null;
    nodes = Object.create(null);
    iconRetryAt = Object.create(null);
    iconTries = Object.create(null);
    iconWarned = Object.create(null);
    items = [];
    rowEls = [];
    lastRowsSig = '';
    repairers = null;
    lastAnchor = null;
    coveredState = false;
  }

  /**
   * 打开维修确认（供上层在点击损坏机甲时调用）。
   * @param {object} m 目标机甲
   * @param {number} nowSec 服务器秒
   */
  function requestConfirm(m, nowSec) {
    openPop(m, nowSec);
  }

  return {
    show: show,
    destroy: destroy,
    update: update,
    tick: tick,
    toast: toast,
    setGeom: setGeom,
    setCovered: setCovered,
    requestConfirm: requestConfirm,
    showPlan: openPlan,
    setPlanExec: setPlanExec,
    showPlanReport: showPlanReport,
    settlePlanReport: settlePlanReport,
    closeConfirm: closePop,
    closePopByKey: closePopByKey,
    popPrimaryByKey: popPrimaryByKey,
    fireSlot: fireSlot,
  };
}
