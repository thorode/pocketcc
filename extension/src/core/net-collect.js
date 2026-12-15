/**
 * pocketcc.netCollect — 报文黑匣子录制器（可挂载，默认关）
 *
 * 职责：把「流式采集 + 定时落盘」从 net.js 剥离到此处。net.js 只保留原语（net.stream），
 * 本模块驱动 net.stream 逐条收 entry，序列化成 NDJSON 缓冲，按 flushSec 定时经
 * window.postMessage 转给 bridge(ISOLATED) → background service worker → POST 到本地 dashcam 接收器。
 *
 * 挂载性：面板「报文录制」勾选 → registry apply 调 start(cfg)；取消 → stop()。
 *   关时不注册任何 stream、net 的发送/入站 hook 不挂（wantSendHooks 判 streams/collectors/log 均假），
 *   hot path 零开销；开时仅 tap 缓冲 + 定时批量 POST，派发路径不受影响。
 * 失败纪律：无接收器 / 序列化异常一律 try/catch 吞掉 + 限频告警，绝不阻断游戏真实收发。
 */
import { createLog } from './log.js';
import { NS } from './constants.js';
import { getUid } from './player.js';
import { netApi } from './net.js';
import { loopbackUrl, portFromConfig } from './dashcam-endpoint.js';
import { redactJsonText } from './redact.js';

/**
 * 录制器接口面具名导出（供 registry 走 ESM import，替代 window.pocketcc.netCollect 全局摸取）。
 * IIFE 内在 api 构造完成后回赋值，命名口径同 net.js 的 netApi / event.js 的 eventApi。
 * @type {object|null}
 */
export let netCollectApi = null;

(function () {
  'use strict';

  /** @type {ReturnType<createLog>} 模块日志器（tag=REC）；quiet：自身日志不进日志上送 sink，防自录回声 */
  const log = createLog('REC', { quiet: true });

  /** @type {boolean} 是否正在录制 */
  var recording = false;
  /** @type {Function|null} net.stream().start() 返回的 unstream */
  var unstream = null;
  /** @type {Function|null} 定时 flush 的 setInterval id */
  var timer = null;
  /** @type {string} 会话标识（uid + 启动时间戳），随每批发出供 dashcam 分会话 */
  var sessionId = '';
  /** @type {string} 当前玩家 uid（未登录为 anon），供 dashcam 分目录 */
  var uid = 'anon';
  /** @type {number} 本次录制启动时刻（毫秒），供 dashcam 生成可读文件名 */
  var startTs = 0;
  /** @type {object} 当前生效配置 { port, flushSec, note } */
  var cfg = {};
  /** @type {string[]} 待落盘的 NDJSON 行缓冲 */
  var pending = [];
  /** @type {number} 缓冲累计字节数（近似），超软上限提前 flush */
  var pendingBytes = 0;
  /** @type {number} 单次 flush 触发的字节软上限 */
  var FLUSH_BYTES = 256 * 1024;
  /** @type {number} 缓冲行条数硬上限；溢出丢最新并告警，绝不无界增长 */
  var MAX_LINES = 20000;
  /** @type {boolean} 溢出是否已告警（防刷屏，落一次盘后复位） */
  var overflowWarned = false;
  /** @type {string} 续录凭据键：sessionStorage 刷新保留、关标签即清，天然按标签隔离 */
  var RESUME_KEY = 'pocketcc.netRecord.resume';
  /** @type {number} 续录窗口：最后一批落盘到此之内才复用原会话，超窗视为新录制 */
  var RESUME_WINDOW_MS = 10 * 60 * 1000;

  /**
   * 取 net 底座（懒取；面板 apply 触发时通常已 install）
   * @returns {object|null}
   */
  function netBase() {
    return netApi;
  }

  /**
   * 读刷新前的续录凭据（sessionStorage；不可用/损坏一律当没有）。
   * @returns {{sessionId:string, startTs:number, uid:string, last:number}|null}
   */
  function readResume() {
    try {
      var raw = window.sessionStorage.getItem(RESUME_KEY);
      if (!raw) return null;
      var r = JSON.parse(raw);
      if (!r || typeof r.sessionId !== 'string' || !(r.startTs > 0) || !(r.last > 0)) return null;
      return r;
    } catch (e) {
      return null;
    }
  }

  /**
   * 记下当前会话凭据：刷新后 start() 据此续到同一会话、同一 .part 文件。
   * 写失败（隐私模式/存储满）只影响续录能力，绝不影响录制。
   */
  function writeResume() {
    try {
      window.sessionStorage.setItem(
        RESUME_KEY,
        JSON.stringify({ sessionId: sessionId, startTs: startTs, uid: uid, last: Date.now() }),
      );
    } catch (e) {}
  }

  /** 清掉续录凭据（主动停止录制后不得再续）。 */
  function clearResume() {
    try {
      window.sessionStorage.removeItem(RESUME_KEY);
    } catch (e) {}
  }

  /**
   * net.stream 的 tap 回调：把一条 entry 序列化成一行 JSON 推入缓冲。
   * entry 由 net.js 构造（含 data/raw 快照，池化对象已拷贝），此处只读不改。
   * @param {object} e 采集条目 {dir,cmd,name,data,raw,ts,seq,rt}
   */
  function onEntry(e) {
    var line;
    try {
      line = redactJsonText(JSON.stringify(e));
    } catch (err) {
      return;
    } // 循环引用等极端载荷：丢弃该条，不阻断
    if (pending.length >= MAX_LINES) {
      if (!overflowWarned) {
        overflowWarned = true;
        log.warn('record buffer overflow (%d lines), dropping newest until flush.', MAX_LINES);
      }
      return;
    }
    pending.push(line);
    pendingBytes += line.length + 1;
    if (pendingBytes >= FLUSH_BYTES) scheduleSoon();
  }

  /**
   * 缓冲达软上限时，把定时器提前到下一次宏任务触发 flush（避免同步路径里做网络 post）。
   */
  function scheduleSoon() {
    setTimeout(function () {
      flush(false);
    }, 0);
  }

  /**
   * 把缓冲拼成 NDJSON 发往 bridge（fire-and-forget），随后清空缓冲。
   * 携带会话元数据（uid/startTs/note）；done=true 为 stop 时的终止信号，dashcam 据此定稿命名与写索引。
   * 无 bridge / 异常一律吞掉：真机若收不到只是本地不落盘，不影响游戏。
   * @param {boolean} done 是否为本次录制的最后一批
   */
  function flush(done) {
    if (!pending.length && !done) return;
    var ndjson = pending.join('\n');
    var n = pending.length;
    pending = [];
    pendingBytes = 0;
    overflowWarned = false;
    try {
      window.postMessage(
        {
          __ns: NS,
          dir: 'main->bridge',
          op: 'dashcam-flush',
          port: cfg.port,
          // 兼容老壳：老 bridge/background 只认 url，新壳只认 port（后台最终只取 loopback 端口）
          url: loopbackUrl(cfg.port, 'ingest'),
          session: sessionId,
          ndjson: ndjson,
          uid: uid,
          startTs: startTs,
          note: cfg.note || '',
          done: !!done,
        },
        '*',
      );
      log.debug('flush %d lines%s -> 127.0.0.1:%d', n, done ? ' [done]' : '', cfg.port);
    } catch (err) {
      log.warn('flush postMessage failed, dropped %d lines.', n, err);
    }
    if (recording) writeResume(); // 刷新后续录的依据：最后一批送达时刻
  }

  /**
   * 开始录制。幂等：已在录制则按新配置刷新转发地址/间隔/note。
   * @param {object} config { enabled, port, flushSec, note, ... }
   * @returns {boolean} 是否已进入录制态
   */
  function start(config) {
    if (recording) {
      applyConfig(config);
      return true;
    }
    var net = netBase();
    if (!net) {
      log.warn('start: pocketcc.net unavailable.');
      return false;
    }
    if (!net.install()) {
      log.warn('start: net.install failed.');
      return false;
    }
    applyConfig(config);
    uid = getUid() || 'anon';
    var resume = readResume();
    if (resume && resume.uid === uid && Date.now() - resume.last <= RESUME_WINDOW_MS) {
      // 刷新/页面重载：沿用原会话身份，dashcam 侧据此续写同一个 .part（跨天仍由服务端自动分段）
      sessionId = resume.sessionId;
      startTs = resume.startTs;
    } else {
      startTs = Date.now();
      sessionId = uid + '-' + startTs;
    }
    writeResume();
    // 全量常开：filter 恒真（心跳已在 net.recordInbound/recordSend 首行滤除）
    unstream = net
      .stream()
      .filter(function () {
        return true;
      })
      .tap(onEntry)
      .start();
    if (!net.isStreaming()) {
      log.warn('start: stream not active (net not installed?).');
      unstream = null;
      return false;
    }
    recording = true;
    restartTimer();
    log.info(
      'recording started. session=%s port=%d flushSec=%d note=%s',
      sessionId,
      cfg.port,
      cfg.flushSec,
      cfg.note || '-',
    );
    return true;
  }

  /**
   * 刷新转发端口、落盘间隔与预填标签 note；重开定时器（flushSec 可能变了）。
   * 仅在 recording=true 时被 start 的幂等分支或面板热更调用。
   * @param {object} config
   */
  function applyConfig(config) {
    cfg = {
      port: portFromConfig(config, 'ingestUrl'),
      flushSec:
        config && typeof config.flushSec === 'number' && config.flushSec > 0 ? config.flushSec : 2,
      note: config && typeof config.note === 'string' ? config.note.trim() : '',
    };
    restartTimer();
  }

  /** 按当前 cfg.flushSec 重置落盘定时器。 */
  function restartTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (recording && cfg.flushSec > 0)
      timer = setInterval(function () {
        flush(false);
      }, cfg.flushSec * 1000);
  }

  /**
   * 停止录制：解除流式订阅、清空定时器、落完余量并发 done 终止信号。幂等。
   * @returns {boolean} 停止前是否处于录制态
   */
  function stop() {
    if (!recording) return false;
    recording = false;
    clearResume(); // 主动停止 = 本次录音结束，刷新后绝不自作主张续上
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (unstream) {
      try {
        unstream();
      } catch (e) {}
      unstream = null;
    }
    try {
      flush(true);
    } catch (e) {} // 余量 + done：即便此批丢失，dashcam 空闲超时仍会定稿
    log.info('recording stopped. session=%s', sessionId);
    return true;
  }

  /**
   * 当前是否正在录制
   * @returns {boolean}
   */
  function isRecording() {
    return recording;
  }

  /**
   * 页面卸载（刷新/跳转/壳重载）前抢救最后一批缓冲：
   * postMessage→bridge→background 链路不依赖页面继续存活，尽力把 ≤flushSec 的尾巴送出；
   * 刷新后 start() 凭 sessionStorage 凭据续写同一会话，旧 .part 不再等 3 分钟空闲定稿。
   */
  window.addEventListener('pagehide', function () {
    if (!recording) return;
    writeResume();
    flush(false);
  });

  /** 对外接口面，挂到 window.pocketcc.netCollect */
  var api = {
    start: start,
    stop: stop,
    flush: function () {
      flush(false);
    },
    isRecording: isRecording,
    session: function () {
      return sessionId;
    },
  };

  window.pocketcc = window.pocketcc || {};
  window.pocketcc.netCollect = api;
  netCollectApi = api; // 具名导出：与 window 同源，供 import { netCollectApi } 使用
  // 不自启：由 registry 的 netRecord internal 功能经面板开关驱动 start/stop
})();
