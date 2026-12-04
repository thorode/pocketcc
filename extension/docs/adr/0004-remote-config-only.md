---
status: accepted
---

# 远程只发配置/规则（固定主程序，不执行远程 JS）

ADR-0002 的远程 JS 执行链已废弃。用户确认按推荐方案 A：主程序 JS 固定随扩展包发布，由 `manifest.content_scripts` 直接注入；OSS 远程通道只下发 JSON 配置。这样即使 OSS 写权限失守，攻击者也只能影响已声明的配置字段，不能替换运行时代码。

## 决策

- `dist/remote.js` 只随扩展包分发，不再上传 OSS；`extension/src/shell.js` 与 `new Function`/`eval` 执行链删除。
- 远程配置文件固定为 `pocketcc-remote-config.json`，信封为 `{kind:'pocketcc.remote-config', schema:1, version, settings}`。
- `background.js` 仍经 `latest.json` 拉取、SHA-256 + ECDSA P-256 验签后写缓存；`serveRemoteConfig()` 读取缓存时用版本号、摘要和 `sig` 二次验签，无签名或验签失败即清缓存。对称 HMAC 密钥不进入客户端，避免拆包后伪造更新。
- `bridge.js` 只允许 `remote-config` / `update-cmd` 两类升级消息，并禁止通用 `storage` 代理写入 `CACHE_KEY` / `STATE_KEY` / `PREF_KEY` / `pccupd:*`。
- `remote-config.js` 只接受已注册 feature id、已声明字段与 `enabled`；字段类型限 `number` / `string` / `checkbox` / `select`，`select` 必须命中 descriptor 的 option，`string` 限长 256，复杂字段一律拒绝。
- 补丁在 `loadAllConfigs()` 之后、`startFeatures()` / `mountUI()` 之前应用，只改内存 `configs`，不落盘；刷新页面即回到用户自己的本地设置。

## 结果

- 远程更新能力保留：日常可快速下发开关、阈值、选项与文案类配置，刷新一次缓存、再刷新一次应用。
- 风险边界明确：远程包不再携带可执行 JS；最多改变已声明字段，且不会越权写入用户配置或升级缓存。
- 代价：新增玩法、修复逻辑、改 UI 必须重发扩展包，不能靠 OSS 热更新。
