/**
 * 全局地图只读详情补全（630 玩家联盟名、7571 飞船名单、7578 成员行军详情）。
 * 仅发送查询协议；所有结果先入内存缓存，再由 global-map 统一刷新表格，避免 UI 直接耦合网络。
 * 7578 仅用 type=1（成员列表，与游戏队伍详情面板同款），且不得与 7571 同毫秒并发。
 */
import { bits } from '../../../core/game-api.js';
import { int64String } from './ship-model.js';

const PLAYER_INFO_CMD = 630;
const SHIP_INFO_CMD = 7571;
const SHIP_MARCHES_CMD = 7578;
/** 7571 应答后隔多久再发 7578：两协议同毫秒并发会触发服务器断连。 */
const SHIP_MARCH_DELAY_MS = 800;
const PLAYER_TTL_MS = 10 * 60 * 1000;
const SHIP_TTL_MS = 45 * 1000;
const PLAYER_QUEUE_CAP = 60;
const SHIP_QUEUE_CAP = 30;
/** 7571 业务拒绝：该夺宝点已不存在（字典 cs_treasure394）；收到即视为该船权威消亡。 */
const REJ_SHIP_GONE = 'cs_treasure394';
/** 多个 630/7571/7578 同时回包时合并 UI 通知，避免每个应答重建整张表。 */
const CHANGE_NOTIFY_MS = 120;

/** @param {number} ms @returns {Promise<void>} */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePlayerInfo(value) {
  if (!value) return {};
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) || {};
  } catch (_) {
    return {};
  }
}

export class MapIntel {
  /** @param {{sendGuarded:Function,onChange:Function,onShipGone?:Function,log?:object}} host */
  constructor(host) {
    this._host = host;
    this._players = new Map();
    this._ships = new Map();
    /** @type {Set<string>} 服务器权威宣告不存在的飞船 id（本次生命周期内不再查询） */
    this._gone = new Set();
    this._playerPending = new Set();
    this._shipPending = new Set();
    /** @type {Map<string,number>} 详情查询失败后的最早重试时刻 */
    this._playerRetryAt = new Map();
    this._shipRetryAt = new Map();
    this._playerQueue = [];
    this._shipQueue = [];
    this._playerActive = 0;
    this._shipActive = 0;
    this._generation = 0;
    /** @type {ReturnType<typeof setTimeout>|null} 合并详情变更通知。 */
    this._changeTimer = null;
  }

  reset() {
    // 令 pause 前仍在飞的查询失效：迟到应答不得回填新生命周期或触发刷新。
    this._generation++;
    if (this._changeTimer) clearTimeout(this._changeTimer);
    this._changeTimer = null;
    this._players.clear();
    this._ships.clear();
    this._gone.clear();
    this._playerPending.clear();
    this._shipPending.clear();
    this._playerRetryAt.clear();
    this._shipRetryAt.clear();
    this._playerQueue = [];
    this._shipQueue = [];
    this._playerActive = 0;
    this._shipActive = 0;
  }

  player(uid) {
    return this._players.get(String(uid)) || null;
  }

  ship(id) {
    return this._ships.get(String(id)) || null;
  }

  /** @param {string} id @returns {boolean} 本次生命周期内是否已被服务器判定不存在 */
  isGone(id) {
    return this._gone.has(String(id));
  }

  /** 只补全当前列表前若干玩家，避免一次扫描发起数百个 630。 */
  ensurePlayers(rows) {
    const now = Date.now();
    for (const row of rows.slice(0, PLAYER_QUEUE_CAP)) {
      const uid = String(row.id || '');
      if (!uid || row.aid == null) continue;
      const old = this._players.get(uid);
      if (old && now - old.ts < PLAYER_TTL_MS) continue;
      if (now < (this._playerRetryAt.get(uid) || 0)) continue;
      if (this._playerPending.has(uid) || this._playerQueue.length >= PLAYER_QUEUE_CAP) continue;
      this._playerPending.add(uid);
      this._playerQueue.push(uid);
    }
    this._pumpPlayers();
  }

  ensureShips(rows, selfSid) {
    const now = Date.now();
    for (const row of rows.slice(0, SHIP_QUEUE_CAP)) {
      const id = String(row.id || '');
      if (!id) continue;
      if (this._gone.has(id)) continue;
      const old = this._ships.get(id);
      if (old && now - old.ts < SHIP_TTL_MS && old.detail && old.marches) continue;
      if (now < (this._shipRetryAt.get(id) || 0)) continue;
      if (this._shipPending.has(id) || this._shipQueue.length >= SHIP_QUEUE_CAP) continue;
      this._shipPending.add(id);
      this._shipQueue.push({ id, sid: Number(selfSid) || 0 });
    }
    this._pumpShips();
  }

  _pumpPlayers() {
    while (this._playerActive < 2 && this._playerQueue.length) {
      const uid = this._playerQueue.shift();
      const generation = this._generation;
      this._playerActive++;
      this._loadPlayer(uid, generation).finally(() => {
        if (generation !== this._generation) return;
        this._playerActive--;
        this._playerPending.delete(uid);
        this._pumpPlayers();
      });
    }
  }

  async _loadPlayer(uid, generation) {
    try {
      const ret = await this._host.sendGuarded(PLAYER_INFO_CMD, { uid: String(uid) });
      if (generation !== this._generation) return;
      if (!ret || !ret.ok || !ret.data) {
        this._defer(this._playerRetryAt, uid);
        return;
      }
      // 630 走旧 JSON 通道，真实应答 data 可能是 JSON 字符串；sendPB 应答才是对象。
      const d = parsePlayerInfo(ret.data);
      if (!d || typeof d !== 'object' || Array.isArray(d)) return;
      const old = this._players.get(uid);
      this._players.set(uid, {
        allianceName: d.allianceName ? String(d.allianceName) : old ? old.allianceName : '',
        allianceTag: d.allianceTag ? String(d.allianceTag) : old ? old.allianceTag : '',
        ts: Date.now(),
      });
      this._playerRetryAt.delete(uid);
      this._changed();
    } catch (_) {
      // 查询失败保持降级展示（联盟 tag/aid），指数退避后再试。
      this._defer(this._playerRetryAt, uid);
    }
  }

  _pumpShips() {
    while (this._shipActive < 2 && this._shipQueue.length) {
      const job = this._shipQueue.shift();
      const generation = this._generation;
      this._shipActive++;
      this._loadShip(job, generation).finally(() => {
        if (generation !== this._generation) return;
        this._shipActive--;
        this._shipPending.delete(job.id);
        this._pumpShips();
      });
    }
  }

  async _loadShip(job, generation) {
    const id = String(job.id);
    const old = this._ships.get(id);
    const base = {
      detail: old ? old.detail : null,
      marches: old ? old.marches : null,
      ts: Date.now(),
    };
    // 先取 7571 名单；7578 需等 800ms 再用游戏同款结构单独发（同毫秒并发会断连）。
    const infoRet = await this._host.sendGuarded(
      SHIP_INFO_CMD,
      {
        header: {},
        crossTreasurePointInfo: { treasureId: bits.int64(id), sid: job.sid },
      },
      { protocol: 'sendPB' },
    );
    if (generation !== this._generation) return;
    // 业务拒绝不再追问 7578：cs_treasure394=该夺宝点已不存在，是服务器权威终局，
    //   立即停查并通知列表层清除本地残留（否则 45s TTL 会一轮轮重撞同一艘死船）。
    if (!(infoRet && infoRet.ok && infoRet.data)) {
      const reason =
        (infoRet && infoRet.reason) ||
        (infoRet && infoRet.data && infoRet.data.header && infoRet.data.header.d) ||
        '';
      if (reason === REJ_SHIP_GONE) {
        this._gone.add(id);
        this._ships.delete(id);
        this._shipRetryAt.delete(id);
        if (typeof this._host.onShipGone === 'function') {
          try {
            this._host.onShipGone(id);
          } catch (_) {}
        }
        return;
      }
      this._defer(this._shipRetryAt, id);
      return;
    }
    try {
      if (infoRet && infoRet.ok && infoRet.data) {
        const d = infoRet.data.crossTreasurePointInfo || infoRet.data;
        const infos = Array.isArray(d.infos) ? d.infos : [];
        const players = infos.map((it) => {
          const pi = parsePlayerInfo(it && it.playerInfo);
          return {
            id: int64String(it && it.uid),
            name: String((pi && (pi.username || pi.nickname)) || ''),
          };
        });
        const main =
          players.find((p) => p.id && p.id === int64String(d.mainUid)) || players[0] || null;
        base.detail = {
          mainUid: int64String(d.mainUid),
          mainName: main ? main.name : '',
          players,
          teamSid: Number(d.teamSid) || 0,
          pointSid: Number(d.pointSid) || 0,
          marchSize: Number(d.marchSize) || 0,
          // 外来船 marchSize 实测常为 0，真实人数以 infos 名单长度为准，并兼容服务端非零值。
          memberCount: Math.max(players.length, Number(d.marchSize) || 0),
        };
      }
      // 7571 应答立即入缓存：7578 慢/失败不影响人数与船名。
      this._ships.set(id, base);
      this._shipRetryAt.delete(id);
      this._changed();
      await delay(SHIP_MARCH_DELAY_MS);
      if (generation !== this._generation) return;
      const marchRet = await this._host.sendGuarded(
        SHIP_MARCHES_CMD,
        {
          header: {},
          crossTreasureGetMarchInfos: { treasureId: bits.int64(id), type: 1 },
        },
        { protocol: 'sendPB' },
      );
      if (generation !== this._generation) return;
      if (marchRet && marchRet.ok && marchRet.data) {
        const d = marchRet.data.crossTreasureGetMarchInfos || marchRet.data;
        const infos = Array.isArray(d.marchInfos) ? d.marchInfos : [];
        base.marches = infos.map((it) => {
          const pi = parsePlayerInfo(it && it.playerInfo);
          return {
            id: int64String(it && it.uid),
            name: String((pi && (pi.username || pi.nickname)) || ''),
            power: Number(it && it.power) || 0,
            // 游戏队伍详情面板的“兵力”取 maxArmyPower。
            troops: Number(it && it.maxArmyPower) || 0,
            level: Number(it && it.level) || 0,
          };
        });
        this._ships.set(id, base);
        this._changed();
      }
    } catch (_) {
      // 与 630 相同：详情缺失不阻断基础雪花推算。
      this._defer(this._shipRetryAt, id);
    }
  }

  /** 查询失败指数退避，避免每个扫描刷新都重试同一批 630/7571。 */
  _defer(retryMap, id) {
    const previous = retryMap.get(id) || 0;
    const wait = previous ? Math.min(60000, Math.max(1000, previous - Date.now()) * 2) : 1000;
    retryMap.set(id, Date.now() + wait);
  }

  _changed() {
    if (this._changeTimer) return;
    const generation = this._generation;
    this._changeTimer = setTimeout(() => {
      this._changeTimer = null;
      if (generation !== this._generation) return;
      try {
        this._host.onChange();
      } catch (_) {}
    }, CHANGE_NOTIFY_MS);
  }
}
