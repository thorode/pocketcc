# PocketCC 后门/供应链安全审查报告

> 审查时间：2026-12-02 11:10:20 +08:00  
> 审查范围：`F:\project\pocketcc` 当前工作区源码、配置、发布脚本与可见构建产物（不含 `node_modules` 内部逐包源码审计）  
> 结论：**未发现传统意义上的“直接偷账号/偷偷外传”硬编码后门；但审查时发现一组可被利用的高危架构性后门通道，足以让游戏页或 OSS/发布方在用户刷新后执行任意代码，并能诱导扩展向攻击者可控地址发送本机数据。以上通道已按方案 A 修复：当前版本主程序固定随包发布，远程只下发受限 JSON 配置，不再执行远程 JS。** 因此不能判定为“绝对无后门”：以“可被远程控制”为后门定义，历史版本存在重大风险，当前版本已把风险边界收敛到已声明字段。

## 0. 修复状态（2026-12-02）

- **SEC-001 已修复**：`bridge.js` 拒绝经通用 storage 代理写入 `pccupd:*` 升级三键；`background.js` 读取缓存时重新做 SHA-256 + ECDSA P-256 验签，无 `sig` 或验签失败即删除缓存并退回包内默认配置。
- **SEC-002 已修复（2026-12-15 合并后加固）**：配置与消息只携带 loopback 端口，`background.js` 把目标固定拼成 `http://127.0.0.1:<port>/ingest|log`；旧 URL 仅提取 loopback 端口，非法主机回落默认 7391，并在落盘前做 token 脱敏、体积限制与超时控制。
- **SEC-003 已修复（方案 A）**：删除 `shell.js` 与 `new Function`/`eval` 执行链；`manifest.content_scripts` 直接注入固定主程序，OSS 只下发受限 JSON 配置。
- **SEC-004 已修复**：改为 ECDSA P-256 非对称验签，客户端只内置公钥，不再包含共享 HMAC 密钥。
- **SEC-005 属产品行为**：自动登录仍在本地读写游戏 token，应保持透明提示。

## 1. 执行摘要

| 风险等级 | 数量 | 结论                                                                                                                        |
| -------- | ---: | --------------------------------------------------------------------------------------------------------------------------- |
| 严重     |    1 | 历史版本可通过 `postMessage` 篡改升级缓存，下一次刷新由扩展壳以 `new Function` 执行；该链路已删除，现为内存配置白名单补丁。 |
| 高危     |    1 | 报文/日志上送地址来自页面侧消息，background 直接 `fetch(msg.url, ...)`，可被改向为扩展有权限访问的地址。                    |
| 高危     |    1 | 历史设计存在固定 OSS 远程更新 + HMAC 验签 + 动态执行；现已改为固定主程序 + JSON 配置，发布方不能替换运行时 JS。             |
| 中危     |    2 | 扩展内 HMAC 密钥对浏览器端可见；“自动登录”就地接管游戏登录逻辑，需用户明确知情。                                            |

说明：报告里的“后门”按安全审计口径判断——**不是看作者主观意图，而是看代码是否留下可被利用的隐蔽控制通道**。当前证据不能证明作者已经投毒，但能证明这些通道客观存在。

## 2. 关键问题

### SEC-001（严重）：游戏页可污染扩展升级缓存，刷新后执行任意代码

- **位置**
  - `extension/src/core/constants.js:20`
  - `extension/src/bridge.js:90`
  - `extension/src/bridge.js:157`
  - `extension/src/bridge.js:163`
  - `extension/src/core/update.js:26`
  - `extension/src/core/update.js:361`
  - `extension/src/background.js:273`
  - `extension/src/shell.js:120`
- **证据**
  - 协议命名空间为固定字符串：`NS = pocketcc${CHAN_SUFFIX}`，正式通道后缀为空，即 `pocketcc`。
  - `bridge.js` 接收 `window` 消息时只检查 `event.source === window` 与 `msg.__ns === NS`、`msg.dir === 'main->bridge'`；`event.origin` 不可用且未做其他来源认证。
  - 通用存储代理直接接受 `{op:'set', key, value}`，调用 `chrome.storage.local.set({ [key]: value })`。
  - 升级缓存键为固定 `pccupd${CHAN_SUFFIX}:bundle`，正式通道即 `pccupd:bundle`。
  - `chooseReady()` 只要缓存项有 `text` 且与包内基线比较版本不低于基线，就选择缓存；代码中未发现执行前对缓存文本重新计算 SHA-256/HMAC。
  - `shell.js` 对取到的文本执行 `new Function(text)()`。
- **攻击链**
  1. 已注入到游戏页 MAIN world 的任意脚本（页面自身漏洞、第三方脚本、其他扩展、开发者控制台）发送 `window.postMessage({__ns:'pocketcc', dir:'main->bridge', id:'x', op:'set', key:'pccupd:bundle', value:{ver:'999.0.0', text:'恶意JS', sha256:'...', ts:Date.now()}}, '*')`。
  2. `bridge.js` 把它写入 `chrome.storage.local`。
  3. 用户刷新游戏页，`shell.js` 向 background 请求 `update-bundle`，`serveBundle()` 返回“已就绪”的缓存文本。
  4. `shell.js` 执行 `new Function(恶意JS)`，恶意代码在页面 MAIN world 运行。
- **影响**：可读取游戏页登录态与报文、代替用户发出游戏请求、劫持面板行为；属于实际可用的持久化代码执行通道。
- **修复建议**：禁止页面侧直接写升级缓存键；对 `op:'set'` 做 key 白名单；执行前对缓存正文重新做 SHA-256 + HMAC 校验，且校验密钥不能放在可被页面读取的环境；只允许 `update-bundle` 返回校验通过的已知条目。

### SEC-002（高危）：录制/日志上送 URL 来自页面消息，background 无白名单直接请求

- **位置**
  - `extension/src/bridge.js:96`
  - `extension/src/bridge.js:126`
  - `extension/src/background.js:527`
  - `extension/src/background.js:564`
  - `extension/src/background.js:565`
- **证据**
  - `bridge.js` 把页面消息中的 `url` 原样转发给 background。
  - `background.js` 以 `fetch(msg.url, { method:'POST', headers:..., body:... })` 发送，未检查 URL 协议、host 或端口。
  - 默认地址是 `http://127.0.0.1:7391/ingest` 与 `/log`，但配置值来自页面侧存储代理。
- **影响**：任何能发合法 `postMessage` 的页面脚本可诱导扩展向本机端口或其他有权限域名 POST 数据；请把“能改 URL”理解为 SSRF/CSRF 能力。是否泄漏游戏凭证取决于当前录制的报文是否包含敏感字段。
- **修复建议**：background 侧硬编码或白名单校验目标 URL，只允许 `http://127.0.0.1:7391/ingest|log` 等配置允许值；对 `msg.url` 用 `new URL()` 后精确匹配 origin + pathname。

### SEC-003（高危）：远程更新体系本身是“可接受的供应链后门”，安全边界完全依赖发布方与 OSS

- **位置**
  - `extension/src/core/update.js:80`
  - `extension/src/core/update.js:223`
  - `extension/src/background.js:342`
  - `extension/src/background.js:383`
  - `extension/src/shell.js:120`
  - `extension/manifest.json:14`
- **证据**
  - 发布包把固定 OSS 域名写入 `host_permissions`，后台每 4 小时检查 `latest.json`。
  - 下载正文经过 `sha256` 与 `hmac` 双验后才写缓存。
  - 验签通过后用户刷新页面，`shell.js` 用 `new Function` 执行新正文。
  - HMAC 密钥由构建期内联进客户端（见 `esbuild.config.mjs` 的 `__UPDATE_KEY__`），因此浏览器端可提取；它主要防的是 OSS 文件被篡改，不防发布方自身。
- **影响**：发布账号、OSS bucket 或发布流程一旦被控制，可向所有安装用户静默下发任意代码；这与 README 中“永不静默下发未经审阅的行为”的承诺存在张力。
- **修复建议**：若坚持该架构，至少做到：远程包只作为数据/配置而非代码；关键行为改动需用户在扩展弹窗明确确认；使用非对称签名并让公钥固定；增加可审计的版本 diff 与本地回滚。最稳妥是取消远程代码更新，改为重新发布扩展包。

### SEC-004（中危）：HMAC 密钥构建期内联，前端可提取

- **位置**
  - `esbuild.config.mjs:54`
  - `extension/src/core/update.js:16`
  - `extension/src/core/update.js:559`
- **证据**：`UPDATE_KEY` 经 `__UPDATE_KEY__` define 注入浏览器 bundle；`hmacHex()` 在客户端用该密钥复算签名。
- **影响**：拿到扩展包的人可提取长期 HMAC key，进而伪造能通过客户端验签的清单与正文；不过仍需能控制 OSS/升级通道。
- **修复建议**：改用公钥验签（私钥只在发布环境保存），或对远程包使用浏览器内置签名机制；不要把长期共享密钥放进客户端。

### SEC-005（中危）：自动登录功能直接接管游戏登录参数

- **位置**
  - `extension/src/core/auto-login.js:63`
  - `extension/src/core/auto-login.js:76`
  - `extension/src/core/auto-login.js:102`
  - `extension/src/popup.js:99`
- **证据**：扩展 hook `PlatformCore.saveServerToken`、`setServerListParam`、`setLoginParam`，并在 popup 中通过 `chrome.scripting.executeScript` 读取/写入 `topwar_*_serverToken` 到游戏页 localStorage。
- **影响**：这是产品声明的功能，不是隐藏后门；但它确实接触账号登录凭证，任何 XSS/供应链问题都会放大封号与凭证泄露风险。
- **修复建议**：在 README 与首次启动提示中明确写明“会在本机读取/保存游戏 token，并通过扩展注入登录参数”；确保 token 永不出本机，且导入导出文件不自动上传。

## 3. 未发现的问题

- 源码中**未发现**硬编码的真实服务器密码、AccessKey、Webhook 地址或明显的数据外传域名。
- 正常出网域名与 README 声明一致：本地 `127.0.0.1:7391`、`localhost`、OSS `pocketcc.oss-cn-beijing.aliyuncs.com`、游戏域名 `warh5.rivergame.net`。
- dashboard `dashcam/server.js` 绑定 `127.0.0.1`，只监听本地回环地址；对 `uid/session/note` 做了文件名净化。
- `warroom/config.example.json` 的 `apiKey` 是 `${WARROOM_LLM_AK}` 环境变量占位符，不是明文密钥。
- 当前工作区 `extension/dist` 不存在；未在本机发现已安装的可疑构建产物。由于权限限制，未能直接遍历 Edge/Chrome 的 User Data 目录。
- OSS 的 `latest.json` 在本次环境中因 TLS/凭据错误未能拉取，无法核验远端当前实际内容。

## 4. 最终判断

如果按“有没有偷偷把账号密码发到作者服务器”来判断：**当前源码看不到这种直接后门**。  
如果按“有没有可被远端或页面利用来控制用户浏览器/账号”来判断：**有，且风险严重**。

处置结果：

1. **SEC-001 已修复**：`postMessage` 通用存储代理禁止写升级三键，缓存读取时二次验签。
2. **SEC-002 已修复**：上送目标由 background 固定为 `127.0.0.1:<port>/ingest|log`，页面只能选合法的 loopback 端口。
3. **SEC-003 已修复**：远程执行 JS 的链路已删除，改为方案 A（只发配置/规则）。
4. `README.md` 已同步当前安全状态；如后续要恢复远程代码更新，必须先做非对称签名与用户确认。

## 4.1 远程更新方案建议

### 当前机制的风险本质

审查时的链路是“后台固定间隔拉取 `latest.json` → 下载正文 → 客户端 HMAC 验签 → 写缓存 → 刷新后 `new Function(text)()`”。它把“完整性校验”误当成“用户授权”：只要签名正确，发布方/OSS 控制者就能在用户无感的情况下替换整个运行时逻辑。客户端内嵌的 HMAC 密钥只能证明“包来自持钥者”，不能证明“这次变更经过用户同意”，也不能防持钥者作恶。**该链路已废弃；当前实现仅下发 JSON 配置，不执行远程 JS。**

### 推荐方案 A：远程只下发数据，代码固定（首选）

1. 远程包不再是可执行 JS，改成 JSON 配置：`schemaVersion`、`minShellVersion`、`features`、`rules`、`protocolPatches`、`checksum`。
2. 扩展内置固定的解释器/规则引擎；新玩法用声明式规则或受限表达式表达，禁止任意 JS 执行。
3. 后台只负责下载与签名校验，不写任何可执行缓存；配置进入只读缓存供下次启动加载。
4. 解释器对危险原语零暴露：无 `eval`/`Function`/`fetch`/`chrome.*`/`localStorage`。
5. 好处：即便 OSS 被攻破，最多改玩法参数，不能把扩展变成任意代码执行器。

### 折中方案 B：远程代码 + 强制用户确认 + 非对称签名

若短期必须保留远程 JS，至少补齐三道闸：

1. **非对称签名**：发布侧用 Ed25519/ECDSA 私钥签名，扩展只内置公钥；私钥不进任何客户端 bundle。
2. **用户确认**：下载验签后只进入“待确认”，扩展弹窗展示版本、摘要、变更说明与 diff 链接；用户点击“应用并刷新”才写执行缓存。
3. **执行前二次校验**：缓存正文每次启动重新验签；版本/摘要不在允许清单中不执行；执行失败自动回到基线并记录原因。

### 过渡方案 C：取消远程更新

把 `OSS_BASE` 留空，所有用户运行包内 `dist/remote.js`；新版本通过扩展商店或手动重新加载发布。它最安全，但失去“季度壳 + 日常远程体”的迭代速度。

### 已落地：方案 A（远程只发配置/规则）

- 主程序 JS（`dist/remote.js`）固定随扩展包发布，由 `manifest.content_scripts` 直接注入；`shell.js` 与所有 `new Function`/`eval` 执行链已删除。
- OSS 远程通道只发布 `pocketcc-remote-config.json`；后台仍做 SHA-256 + HMAC 双验，读取缓存时二次验签，缺 `hmac` 或验签失败即清缓存。
- 配置信封固定为 `{kind:'pocketcc.remote-config', schema:1, version, settings}`；只接受已注册 feature id、已声明字段与 `enabled`，`select` 必须命中 descriptor 的选项，`string` 限长 256，复杂字段一律拒绝。
- 补丁只改内存 `configs`，不落盘到用户配置；下次刷新回到用户自己的本地设置，避免远程配置长期劫持。
- 新增 `tests/core/remote-config.test.js` 守住合法/非法配置边界；`tests/core/security-postmessage.test.js` 守住存储代理与 URL 白名单；`tests/core/channel-isolation.test.js` 守住通道隔离。

### 后续建议

1. 已完成：SEC-001/SEC-002/SEC-003 的代码修复与单测。
2. 如需更高安全等级，可把 HMAC 换成非对称签名，进一步降低共享密钥泄露带来的伪造风险。
3. 不要重新引入远程 JS 执行；新增玩法与逻辑修复应通过扩展包更新发布。

## 5. 本次审查方法

- 阅读根目录 `README.md`、`extension/README.md`、`dashcam/README.md`、`warroom/README.md` 与 ADR 文档。
- 检查 `manifest.json`、构建配置、发布脚本、通道密钥与所有 npm 脚本。
- 全文检索 URL、`fetch`、`WebSocket`、`sendBeacon`、`postMessage`、`eval`、`new Function`、`chrome.storage`、`child_process`、长 Base64 等风险模式。
- 重点阅读升级链路：`shell.js` → `bridge.js` → `background.js` → `core/update.js`。
- 检查工作区未跟踪/忽略文件、`package-lock.json` 差异与本机构建产物。

## 6. 上游合并复审（2026-12-04）

- 合并来源：`oldmanpushcart/pocketcc` 的 `main`，审查时 HEAD 为 `bd4d0c6`。接入其新增玩法、全局地图、快捷战斗、移动端和触屏适配，未接受上游恢复远程 JS 执行的部分。
- **上游同类风险已移除**：上游 `extension/src/shell.js` 仍含 `new Function(text)()`，已从合并结果删除；Android 的 `shell.js` 取包执行链也改为固定注入 `remote.js`。当前桌面与移动端均只接收 JSON 配置。
- **配置缓存升级为非对称验签**：采用上游 ECDSA P-256 验签实现，但只签 JSON 配置；缓存读取同样复验，发布端不再生成 HMAC 兼容字段。
- **URL 白名单保持有效**：桌面 dashcam 仍只认本机 `127.0.0.1` / `localhost` 的 `/ingest`、`/log`；更新文件只认固定配置名或 `pocketcc-remote-config-<版本>[-<摘要>].json`，基址不可由清单改写。Android 的 OSS HTTPS 白名单仅用于获取清单、JSON 配置与 APK 安装包。
- **移动端同步封堵**：`bridge-mobile.js` 仅处理 `remote-config` / `update-cmd`，通用存储代理禁止写 `pccupd:*`，缓存应用前重新验签。
- **Edge 功能加载**：保留上游本地脚本兼容注入，把兜底目标从已删除的 `shell.js` 改成包内 `remote.js`，避免 Edge 上因入口缺失而整片功能不启动。

复审后仍需保持的边界：不能把静态审计说成“数学上绝对无后门”；本次没有发现新增的硬编码凭证外传地址或混淆执行器，但新增玩法会按用户启用情况操作游戏协议。后续合并仍应重点检查动态执行、通用网络代理、凭证导出与更新缓存写入。

## 7. 上游合并复审（2026-12-07）

- 合并来源：`oldmanpushcart/pocketcc` 的 `main`，本次 HEAD 为 `16a4bf8`（PR #4 `dev-20261203`，共 55 个提交），合并基点为 `bd4d0c6`。合并提交 `862070d` 的两个父提交分别是本地加固线 `ac18899` 与上游 `16a4bf8`。
- **引入的上游新特性**：`token-shim.js`（MAIN 世界本地固定脚本）、页面看门狗（`bridge.js` 每 30s 心跳 + `pcc-watchdog` 150s 停摆阈值、`webglcontextlost` 90s 新鲜窗）、hero-recruit 面板等玩法；README 同步到 1.0.1 下载链接与安卓章节。
- **上游再次带回后门**：上游 `extension/src/shell.js` 含 `new Function(text)()`，`esbuild.config.mjs` 带 `shellGroup` 产出 `dist/shell.js`，`manifest.json` 的 `web_accessible_resources` 与 `background.js` 的 `BOOT_READ_ALLOW` 也都引用 `dist/shell.js`。本次合并全部拒绝，未回流。
- **四处冲突处置**：`BOOT_READ_ALLOW` 收敛为 `token-shim.js` / `anti-throttle.js` / `remote.js` 三份，去掉 `dist/shell.js`；`web_accessible_resources` 同步去掉 `dist/shell.js`；`page-boot.js` 保留上游新增的 `CRED_KEY` 导入（后续逻辑在用，删除会报未使用或漏功能）；README 取上游新版。
- **复扫结果**：`extension/src`、`mobile/js`、`mobile/android`、`scripts`、`tools` 共 418 个文件，`eval`、`new Function`、`importScripts`、`execScript` 命中 0；`extension/src/shell.js` 不存在，构建产物中也没有 `dist/shell.js`。
- **验证**：安全与更新相关测试 10 个文件全部通过；ESLint 对改动文件 0 错误 0 警告；`node esbuild.config.mjs` 七个入口（token-shim / anti-throttle / page-boot / bridge / background / popup / remote）全部构建成功。
- **仍保留的边界说明**：`shell.json` 只作为壳安装包提醒清单（纯 JSON 元数据）保留；整包 zip 的下载链接由用户手动点击触发，不构成远程执行。

本轮仍未改变的结论：静态复扫只能证明「没有可执行的远程代码入口」，不能把结论说成数学上绝对无后门。后续每次合并上游，都应优先复查 `shell.js`、`shellGroup`、`new Function` 与 `BOOT_READ_ALLOW` 这四处。

### 7.1 上游合并复审（2026-12-10）

- 合并来源：`oldmanpushcart/pocketcc` 的 `main`，本次 HEAD 为 `02fc435`（PR #11 `dev-20261203`，51 个提交），合并基点为 `16a4bf8`，本地加固线为 `e46ad00`。
- **上游第三次带回后门**：同一份 `extension/src/shell.js` 仍在（第 137 行 `new Function(text)()`），`esbuild.config.mjs` 仍带 `shellGroup`，`manifest.json` 的 `web_accessible_resources` 与 `background.js` 的 `BOOT_READ_ALLOW` 仍写 `dist/shell.js`。三处全部拒绝，`extension/src/shell.js` 不存在于合并结果，产物里也没有 `dist/shell.js`。
- **九处冲突处置**：`BOOT_READ_ALLOW` 再次收敛为 `token-shim.js` / `anti-throttle.js` / `remote.js` 三份；`page-boot.js` 取上游新增的 `LOGIN_MODE_KEY` / `LOGIN_PARAM_RE` 导入（后续逻辑在用）；`panel.js` 取本地单行「版本」口径，拒绝上游「壳版本 / 远程体版本」双行（后者暗示远程可换主程序，与安全边界相反）；`update-display.test.js`、`update-host.test.js` 的两处上游断言随之改回本地渲染文案；`extension/README.md` 与两份 UI 快照 fixture 取本地；`docs/README.md` 取上游新增的两条 feat 索引、ADR 表取本地（`0002` superseded + `0004-remote-config-only` accepted）。
- **复扫结果**：`extension/src`、`mobile/js`、`mobile/android`、`scripts`、`tools` 共 433 个文件，`eval`、`new Function`、`importScripts`、`execScript` 命中 0；`extension/manifest.json` 中 `shell.js` 出现 0 次。
- **验证**：安全与更新相关测试 10/10 通过；`esbuild.config.mjs` 七个入口全部构建成功；`arch-size-guard.mjs` 与 `check-slice-fns.mjs` 通过；ESLint 以 `--format json` 跑（本机 Node 18.6.0 下 stylish 报告器依赖 `util.styleText` 不可用）得 0 错误 1 警告。
- **未跑通的部分**：`dependency-cruiser` 与 115 个测试文件中的 38 个在本机失败，根因是 Node 18.6.0 的 `node:test` 没有 `mock` 导出（28 个模块级 `does not provide an export named 'mock'`，80 处 `reading 'timers'` 为同一根因），与本次合并无关；需 Node 20.6+ 才能跑。

### 7.2 上游合并复审（2026-12-11）

- 合并来源：`oldmanpushcart/pocketcc` 的 `main`，本次 HEAD 为 `ef7d8ac`（相对 `02fc435` 新增 12 个提交），主题为账号行开机自启、砍价商店分享/兑换、超值礼双倍权益与 dev 壳身份。
- **上游第四次带回后门**：`extension/src/shell.js` 仍在（第 137 行 `new Function(text)()`），但本次未被带进合并结果——本地早已删除该文件，删除侧胜出；`esbuild.config.mjs` 无 `shellGroup`，`extension/manifest.json` 与 `BOOT_READ_ALLOW` 中 `shell.js` 出现 0 次。
- **两处冲突处置**：`background.js` 的头部注释取本地「配置更新状态机」口径，并接入上游新增的第三条职责「开机自启」（判定见 `core/startup-plan.js`）；`BOOT_READ_ALLOW` 保留本地三份 `token-shim.js` / `anti-throttle.js` / `remote.js`，删除上游那份含 `dist/shell.js` 的白名单；上游新增的 `uidFromUrl`、`probeTabUid`、`scheduleStartupOpen` 等开机自启函数照常合入。`core/ui/panel.js` 取本地单行「版本」口径，拒绝上游 `shellTitle` / `runTitle` / `readyTitle` 三个变量——它们通篇讲「远程体」，且在合并结果里没有引用点。
- **复扫结果**：`extension/src`、`mobile/js`、`mobile/android`、`scripts`、`tools` 共 419 个文件，`eval`、`new Function`、`importScripts`、`execScript` 命中 0；`git grep` 全树无 `dist/shell.js` 或 `src/shell.js` 引用。
- **验证**：安全与更新相关 10 项测试全部通过（`update-integrity` 需加 `--experimental-global-webcrypto`，Node 18.6.0 未默认暴露 `crypto.subtle`）；上游新增的 4 项测试 3 过 1 败，失败项是 `node:test` 无 `afterEach` 导出（同一环境根因）；ESLint 覆盖 11 个改动文件得 0 错误 0 警告；prettier 对 7 个改动文件 `--check` 全合规；`ui-snapshot.mjs --check` 40 个基线文件全部一致；`esbuild.config.mjs` 七个入口构建成功，壳身份摘要 `7a03eb4b`。
- **未跑通的部分**：`dependency-cruiser` 仍受 Node 18.6.0 限制（`node:util` 无 `styleText`），与合并无关；需 Node 20.6+。

### 7.3 上游合并复审（2026-12-15）

- 合并来源：`oldmanpushcart/pocketcc` 的 `main`，本次 HEAD 为 `1c60d93`（相对 `ef7d8ac` 新增 51 个提交），本地加固线为 `827bae6`，合并基点 `ef7d8ac`。
- **上游第五次带回后门，仍未回流**：`extension/src/shell.js` 在上游 `1c60d93` 中依然存在（`new Function(text)()`），`extension/manifest.json` 仍把 `dist/shell.js` 列入 `content_scripts`（MAIN world，document_idle）与 `web_accessible_resources`。本次合并未接受上游侧的该文件，合并结果里 `extension/src/shell.js` 不存在，manifest 只注入 `dist/remote.js`、`esbuild.config.mjs` 只有 `remote.entry.js` 一个支撑入口，`dist/shell.js` 全树引用为 0。
- **本轮三处冲突处置**：
  1. `extension/src/bridge.js`：import 行两侧并存，保留本地的 `CACHE_KEY/PREF_KEY/STATE_KEY` 与上游新增的 `isAllowedStorageKey`，桥接对 `storage.local.set` 同时过 `isAllowedStorageKey`（读）与 `canWriteStorageKey`（写），凭证库与升级键继续隔离。
  2. `extension/src/background.js` 的缓存读取：采用上游的 `verifyCachedBundle(rec)` 路线（`CACHE_SCHEMA=2`，正文/摘要/签名三者绑定重验，旧版无签名缓存一律丢弃并清键），删除本地较弱的 `verifyCached(rec)`；下载落盘改为 `sig: String(tags.sig)`，保证应用前可复验。
  3. `extension/src/background.js` 的 dashcam 上送：删除本地 `postDashcam(url, headers, ndjson, kind)` + `assertDashcamUrl(url, kind)` 的"消息自带 URL"路径，改用上游 `dashcamPortOf(msg)` + 单一 `ingest(msg)`——目标由 background 固定拼成 `http://127.0.0.1:<port>/ingest|log`，消息里的 URL 只允许提取 loopback 端口，非法主机回落默认 7391；另加 token 脱敏、16MB 体积上限与 10s 超时。
- **上游本轮带进来的安全加固**（与拒绝项并存，全部保留）：`b96c168` 远程体缓存冷启动重验签、`08dc6ce` bridge 存储白名单隔离凭证库、`076f540` 登录成功只回写已存在记录的 token、`4ed4b83` dashcam 端点收口与落盘脱敏（新增 `core/redact.js`、`core/storage-policy.js`、`core/dashcam-endpoint.js`）。
- **复扫结果**：`extension/src`、`mobile/js`、`mobile/android`、`scripts`、`tools` 共 474 个文件，`eval`、`new Function`、`importScripts`、`execScript` 命中 0；`git ls-files extension/src/shell.js` 为空。
- **验证**：`npm test` 1717 项全过；`npm run verify`（lint / arch×3 / test / ui-snapshot / build）PASS 7 / FAIL 0；`npm run lint` 0 错误 1 警告（`src/bridge.js` 的 `sonarjs/no-duplicate-string`）；本地安全单测 `tests/core/security-postmessage.test.js` 已按新实现改写为「目标由 background 固定 loopback + 缓存走 `verifyCachedBundle` 重验」。
- **未跑通/需注意**：`npm run ci:fast`（只查暂存文件）因上游带入的 17 个文件既有 prettier 格式差异失败，均为上游原样文件而非本次改动；`npm run format:check` 全仓 27 个文件同理。

### 7.4 上游合并复审（2026-12-19）

- 合并来源：`oldmanpushcart/pocketcc` 的 `main`，本次 HEAD 为 `e623e3fe41`（相对基点 `1c60d93` 新增 49 个提交），本地加固线为 `7a13ba6`。
- **上游第六次仍带 `shell.js`，未回流**：上游 `extension/src/shell.js` 仍含 `new Function(text)()`（本次 49 个提交未改动它，自 `1c60d93` 延续），`extension/manifest.json` 仍把 `dist/shell.js` 列入 `content_scripts`（MAIN world）与 `web_accessible_resources`。合并按本地删除胜出：合并结果里 `extension/src/shell.js` 不存在，`esbuild.config.mjs` 无 shell 入口，`dist/` 产物无 `shell.js`；manifest 只注入 `dist/remote.js`，`BOOT_READ_ALLOW` 只含 `dist/token-shim.js` / `dist/anti-throttle.js` / `dist/remote.js`，`page-boot.js` 兜底同样指向 `dist/remote.js`。
- **引入的上游新特性**：战备坞（`feats/battle/war-dock`，原 `mecha-dock` 迁移并更名、feat id `mechaDock` → `warDock`）、维修引擎下沉 `core/repair/`（新增 `csb` 维修点与 `repair/model`）、`core/acl` 只读投影（army/camp/mecha/preset-march/hero-icon）、组合键精确匹配与 `core/keycodes.js`、全局地图浮层改版、beast-breed 红点唤醒、city-skill 贪婪之触/浴火重生自施、战争之源英雄占用闸门、夺宝排班生成器、`verify:beast-breed` 回放清单等。
- **冲突与自动合并处置**：唯一内容冲突为 `.gitignore`（本地 `.idea/*` 规则 + 上游 `.DS_Store`，两者并存）。其余自动合并：`extension/src/remote.entry.js` 加入上游 `core/repair/index.js` 依赖并把 `mecha-dock` 改为 `war-dock`；`MainActivity.kt` 保留本地 `readAsset("pcc/remote.js")` 固定注入并叠加上游沉浸式全屏；`mobile/scripts/build-apk.mjs` 合入上游 gradle offline 参数；`package.json` 增加 `verify:beast-breed`。`manifest.json`、`bridge.js`、`background.js`、`core/update.js`、`core/update-client.js`、`boot.js`、`page-boot.js`、`remote-config.js`、`scripts/package-release.mjs`、`scripts/publish-oss.mjs`、`esbuild.config.mjs`、`mobile/js/bridge-mobile.js` 均保持本地加固版（上游 49 个提交未改这些文件）。
- **复扫结果**：`extension/src` 418、`mobile/js` 2、`mobile/android` 37、`scripts` 41、`tools` 22、`dashcam` 9，共 529 个受控文件；`new Function` / `eval(` / `importScripts` / `execScript` / `Function(` 命中 0；全树外联地址仅 `warh5.rivergame.net`、`127.0.0.1` 回环与游戏内 `chat-api-v5-cn-ali-inner.rivergame.net`；新增 feats（war-dock、repair、acl）无网络调用；`shell.json` / `shell-id.json` 只是壳版本更新提醒，不执行远程 JS。
- **验证**：`npm test` 2064 项全过；`npm run verify`（lint / arch×3 / test / ui-snapshot / build）PASS 7 / FAIL 0。
