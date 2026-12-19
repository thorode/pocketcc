/**
 * 雷神特训免费即时次数缓存（灵巧手臂，heroId 123）。
 *
 * 只剩 11041 PUSH_HERO_SKILL_TIPS 这一条可观测量：{all,use,heroId,type}，
 * 开训（4184）时服务端自动扣免费次数，客户端无查询协议、也不在登录数据里。
 * 因此按「游戏日」落盘最近一次观测；跨日一律当未知（新一天可能已在别的端用过，
 * 不能拿昨天的 all 当满额），未知时计划只走钻石即时，绝不拿未知次数去下 4184
 * （免费次数不够的部分会转成 ~82 分钟慢队列，比少用几次免费更糟）。
 */
import { storage } from '../../../../../core/storage.js';
import { gameData } from '../../../../../core/game-api.js';
import { createLog } from '../../../../../core/log.js';

const log = createLog('MECHA_DOCK');
const STORE_KEY = 'pocketcc.daily.thorFreeQuota';
const HERO_THOR_FREE = 123;

/** @type {{day:number, all:number, use:number, known:boolean}} 最近一次同日观测 */
var state = { day: 0, all: 0, use: 0, known: false };
var loaded = false;
var loading = false;
/** @type {object[]} 读回前收到的推送（读回后按序补算，防被盘上旧值盖掉） */
var pending = [];

/** 游戏日界（毫秒时间戳）；服务器时间未就绪返回 0（未知日，不入账）。 */
function dayKey() {
  var ms = Number(gameData.serverDayStartMs());
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** 推送载荷 → 是否可采纳（只认灵巧手臂的 hero 形态，all/use 必须有限）。 */
function acceptable(p) {
  if (!p || typeof p !== 'object') return false;
  if (String(p.type || '') !== 'hero') return false;
  if (Number(p.heroId) !== HERO_THOR_FREE) return false;
  return Number.isFinite(Number(p.all)) && Number.isFinite(Number(p.use));
}

function apply(p, day) {
  if (!day) return;
  var all = Math.max(0, Math.floor(Number(p.all) || 0));
  var use = Math.max(0, Math.floor(Number(p.use) || 0));
  if (state.known && state.day === day) {
    // 推送是绝对值；同日内乱序到达时取「更晚使用量」，避免旧推送把 use 回退
    if (use < state.use) return;
    state.all = all;
    state.use = use;
    return;
  }
  state = { day: day, all: all, use: use, known: true };
}

function persist() {
  if (!loaded || !state.known) return;
  Promise.resolve(
    storage.data.set(STORE_KEY, { day: state.day, all: state.all, use: state.use }),
  ).catch(function (err) {
    log.warn('thor free quota save failed. %s', err && err.message);
  });
}

/** 踢一次懒加载（读失败保持 unknown，下次重试）。 */
export function ensureLoaded() {
  if (loaded || loading) return;
  loading = true;
  Promise.resolve(storage.data.get(STORE_KEY))
    .then(function (saved) {
      loaded = true;
      loading = false;
      var day = dayKey();
      if (day && saved && Number(saved.day) === day) {
        state = {
          day: day,
          all: Math.max(0, Math.floor(Number(saved.all) || 0)),
          use: Math.max(0, Math.floor(Number(saved.use) || 0)),
          known: true,
        };
      }
      for (var i = 0; i < pending.length; i++) apply(pending[i], dayKey());
      pending = [];
    })
    .catch(function (err) {
      loading = false;
      log.warn('thor free quota load failed. %s', err && err.message);
    });
}

/**
 * 吸纳 11041 推送（只读标量，无副作用）。
 * @param {object} p 推送载荷 {all,use,heroId,type}
 * @returns {boolean} true=已采纳
 */
export function ingest(p) {
  if (!acceptable(p)) return false;
  ensureLoaded();
  if (!loaded) {
    pending.push({ all: p.all, use: p.use });
    return true;
  }
  apply(p, dayKey());
  if (state.known) persist();
  return true;
}

/**
 * 今日剩余免费即时次数；null=未知（未观测/跨日未再观测/服务器时间未就绪）。
 * @returns {number|null}
 */
export function freeLeft() {
  ensureLoaded();
  var day = dayKey();
  if (!day || !state.known || state.day !== day) return null;
  return Math.max(0, state.all - state.use);
}
