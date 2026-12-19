/**
 * 维修能力注册位（core/repair-capability.js）
 *
 * 维修发包权只有一份实现：core/repair/index.js（引擎）。战备坞需要读取医院队列/免费额度/道具
 * 与金币覆盖、按需补跑一拍时，不能反向 import feat，也不能自己复制选队逻辑——引擎在模块
 * 加载期向本模块注册中性句柄，战备坞经本模块取用。注册与 quickRepair 的启用开关无关：
 * 关闭自动循环只停循环与 push 订阅，不影响战备坞按需执行复用同一在途令牌表。
 *
 * 契约（注册方实现）：
 *   { ready(): boolean, read(): Promise<object|null>, execute?(intent?): Promise<{ok:boolean,reason?:string}> }
 *   - ready=false：游戏态未就绪（net/DataCenter/GameTools 缺失），调用方按「修复渠道整体不可用」降级；
 *   - read()：只读协议 + 本地快照，绝不发写包；载荷形态由引擎与消费方约定
 *     （当前含 quotas/speedItem/gold/goldRaw/hospByArmy 等只读投影）。
 *   - execute(intent)：在飞拍之后补跑一拍（恒存活，不受 feat 启用/门控影响）。
 *     intent={armyId, speed, speedMax, healMax} 时只修/加速该 ARMY 规格的医院队列（开修 + 可选道具/钻石加速），
 *     healMax/speedMax 与计划展示的 take 对齐（多场地共享同一开修额度），
 *     绕过 quickRepair 维修矩阵与钻石日上限，也不记入 quickRepair 日账；缺省则与自动循环同口径。
 *     回执 report={heal,repaired,gold,items,itemNames}：heal=新开修队列数，repaired=本轮修复台数
 *     （开修队列 ∪ 加速完成队列，按队列 id 去重），战备坞按 repaired 计覆盖。
 *     调用方不得据此假设「一定会发包」；未注册 execute 时按只读降级。
 *
 * 生命周期：注册在 core/repair 模块加载时发生一次，feature 起停不再影响注册；pause 只让 feat
 * 自己的循环停摆。未注册（引擎模块未被引入）= 消费方降级，不视为异常。
 */

/** @type {{ready:function():boolean, read:function():Promise<object|null>}|null} 当前注册句柄 */
let slot = null;

/**
 * 注册只读维修能力句柄（同 id 后注册覆盖旧句柄，便于热重载/重复 install 幂等）。
 * @param {{ready:function():boolean, read:function():Promise<object|null>}} capability 能力句柄
 * @returns {object} 原样返回，便于注册方持有引用
 */
export function registerRepairCapability(capability) {
  slot = capability || null;
  return capability;
}

/**
 * 取当前维修能力句柄；未注册返回 null（战备坞据此把修复渠道整体标为未启用）。
 * @returns {{ready:function():boolean, read:function():Promise<object|null>}|null}
 */
export function getRepairCapability() {
  return slot;
}
