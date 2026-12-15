# mobile — 口袋控制中心 手机壳（Android，内部工程）

把 [extension](../extension/) 的固定主程序注入游戏页（`warh5.rivergame.net`）的 WebView 宿主，产出**自用 APK**。本工程是**内部工程**：不上架应用商店、不随扩展分发，仓库内仅作为 `extension/` 的移动端宿主存在。

- 上级索引：[根 README](../README.md)
- 协议主体：[extension/README.md](../extension/README.md)
- 报文录制参考：[dashcam/README.md](../dashcam/README.md)

## 目录

- [定位](#定位)
- [架构与注入时序](#架构与注入时序)
- [游戏资源缓存](#游戏资源缓存)
- [目录结构](#目录结构)
- [构建与运行](#构建与运行)
- [长按桌面图标（App Shortcuts）](#长按桌面图标app-shortcuts)
- [JS ↔ 原生契约](#js--原生契约)
- [已知边界](#已知边界)
- [许可证](#许可证)

## 定位

路线选择见根 README 的工程构成。简单说：Android 没有「支持任意扩展的官方 Chromium WebView」，而《口袋奇兵》本身就是 H5 页游，所以本工程**不 fork 浏览器内核**，而是自己当宿主：

- 复用扩展的两份本地产物：`anti-throttle.js`（反节流）与 `remote.js`（主程序）；远程通道只下发 JSON 配置，所有通道都能离线运行；
- 唯一新增的 JS 是 `bridge-mobile.js`——`extension/src/bridge.js` 的移动端对端实现，**`postMessage` 协议（`__ns` / `dir` / `id` / `op`）与桌面版逐字段一致**，因此主程序在 App 内原样运行，不需要移动端分支；
- 宿主只补三件事：WebView 容器、原生桥（asset 读取 / dashcam 落盘 / HTTPS 下载）、前台保活。
- **主程序固定随包（硬约束）**：`snapshot`/`release` 与 `dev` 都带同一份本地主程序，OSS 只下发 JSON 配置，且写入缓存前必过 SHA-256 比对 + ECDSA P-256 验签，验不过就不应用。

## 架构与注入时序

```
MainActivity（WebView）
  ├─ document_start：pcc/anti-throttle.js     —— 游戏脚本之前挂节流补丁
  ├─ document_start：pcc/bridge-mobile.js     —— 替代 ISOLATED 世界的 bridge.js
  │     storage        → IndexedDB
  │     remote-config  → 已验签配置缓存（IndexedDB）；无缓存使用本地默认配置
  │     update-cmd     → state/refresh/check/clear/lock/unlock/auto/dismiss/quarantine 全套
  │     update 出网    → 原生桥 httpGet（OSS 无 CORS，页面 fetch 拿不到）→ SHA-256 + ECDSA 验签
  │     启动预取      → 页面一开始就拉 latest.json + 正文，赶在壳取包前备好缓存
  │     dashcam-flush  → 原生桥 appendRecord → files/dashcam/<kind>/*.ndjson
  ├─ document_start：pcc/mobile-ui.js         —— 大屏/高 DPR 下把主面板整体等比缩到 PC 屏占率
  └─ document_idle（onPageFinished）：pcc/remote.js —— 固定随包主程序，应用 JSON 配置
```

要点：

1. **顺序固定**：`bridge-mobile.js` 必须先于 `remote.js` 就绪，否则主程序的 `remote-config` 请求无人应答；
2. **不伪造 `chrome`**：shim 只监听 `postMessage`，不定义 `chrome.*`；
3. `extension/src/page-boot.js` 的四级兜底在 App 内**不需要**——`evaluateJavascript` 不受页面 CSP 约束，也不存在 MAIN/ISOLATED 世界之分。

## 游戏资源缓存

WebView 下载过的**哈希命名**静态资源（Cocos 产物里的 `index.d9c92.js` / `config.a51c0.json` /
`cocos2d-js-min.276a5.js` 这种，URL 随内容变）会落到 `filesDir/pcc/webcache`，
二次冷启动直接读本地、不再走网络。

- 范围：仅同源（`warh5.rivergame.net`）、`/webgame/` 下、静态后缀、**内容寻址**的 GET；入口 HTML（`?t=` 时间桶）、接口、Range 媒体一律交还 WebView。
- 落盘位置选 `filesDir` 而非 `cacheDir`：系统清缓存与空间回收不会带走它，这是相对 Chromium 自带 HTTP 缓存的主要增益。
- 布局：URL 的 sha256 前两位分片，`<sha>.bin` + `<sha>.meta`（Content-Type / 长度 / ETag），写入用 tmp + rename 原子落盘。
- 观测：每页 `onPageFinished` 后 4 秒打一条 `PccPerf` 汇总（`webcache:hit=…:miss=…:fail=…:new=…MB:cand=…`），`adb logcat -s PccPerf` 对比开/关。
- 第二阶段候选观测：同源静态但非内容寻址（`isImmutable=false`）而被透传的 URL 会去重后逐条打 `webcache:cand:<path?query>`（每进程上限 200 条），`cand` 为去重数——用于真机评估「无哈希资源条件再验证」是否值得落地（见 ADR-0002 第二阶段；主城实测候选仅 1 个，暂缓实现）。
- 开关：`SharedPreferences("pcc_webcache").enabled = false`，下次启动生效（排障兜底）。
- 容量：单文件上限 64MB，目录总量上限 512MB；超限按最久未修改淘汰到 80%（版本迭代产生的旧哈希不会无限堆积）。
- 边界：首次启动仍要下载；不带哈希的资源本期不缓存（条件再验证设计见 `docs/adr/0002-webview-resource-cache.md`）；命中统计与清理 UI 尚未做。

## 目录结构

```
mobile/
├─ js/bridge-mobile.js        页面世界协议 shim（跨工程依赖：core/constants.js 的 NS + core/update.js 的全部升级判据）
├─ js/mobile-ui.js            移动端 UI 缩放（主面板 transform + 图标）+ 原生 select 弹窗替换为面板同款自绘下拉
├─ scripts/build.mjs          按目标通道重建 extension/dist → 打包 shim → 同步本地产物到 assets
├─ scripts/build-apk.mjs      一键出包：资产 → gradle assemble<variant> → out/android/<通道>/{pocketcc.apk, oss/{apk,apk.json}}
├─ scripts/init-release-key.mjs 生成本机正式签名（keystore/ + keystore.properties，均 gitignore）
└─ android/                   Gradle 工程（rootProject: pocketcc-mobile）
   └─ app/src/main/
      ├─ assets/pcc/          anti-throttle.js / remote.js / bridge-mobile.js / mobile-ui.js / build-info.json 为生成物（不入库）；warmup.html 手放，冷启动预热空页
      ├─ java/com/pocketcc/mobile/
      │  ├─ PccApp.kt          Application 入口 + WebView 预热池（60s 无人领取回收）
      │  ├─ PccPerf.kt         启动链路埋点（TAG PccPerf）+ 渲染进程恢复限流
      │  ├─ PccCachePolicy.kt WebView 资源缓存准入判据：同源 + 静态后缀 + 内容寻址（纯 JVM，单测覆盖）
      │  ├─ PccWebCache.kt    shouldInterceptRequest 本地缓存（filesDir，sha256 分片 + JSON 旁文件）
      │  ├─ MainActivity.kt   WebView 宿主、注入时序、断网/渲染崩溃恢复、外链分 流、快捷方式动作
      │  ├─ PccWebChromeClient.kt  原生对话框 + 文件选择（confirm/alert/prompt、<input type=file>）
      │  ├─ PccBridge.kt      window.__pccNative（getAsset / appendRecord / getVersion / saveTextFile / toast / httpGet）
      │  ├─ PccCredentials.kt 长按菜单：凭证导出 / 导入 / 清除登录
      │  ├─ PccCredentialParser.kt 凭证解析（纯 JVM，单测覆盖键优先级与 Base64 形态）
      │  ├─ PccStorage.kt     下载目录落盘（MediaStore 优先，应用下载目录兜底）
      │  ├─ PccDashcamExporter.kt dashcam ndjson 打包导出（限 50 个文件 / 32 MiB）
      │  ├─ ApkManifest.kt     APK 更新清单解析与严格校验（纯 JVM）
      │  ├─ ApkUpdatePolicy.kt APK 判据：release=版本号 / snapshot=版本号@sha8（纯 JVM）
      │  ├─ PccUpdater.kt      APK 自动检查 / 下载 / 校验 / 系统安装器
      │  ├─ PccHttps.kt       白名单 + 限长 HTTPS GET / 流式下载（原生更新器专用）
      │  └─ KeepAliveService.kt 前台服务 + PARTIAL_WAKE_LOCK（8 小时续期）
      ├─ res/xml/shortcuts.xml 长按桌面图标：凭证 / 清除登录 / 导出排障记录 / 检查更新
      ├─ res/xml/file_paths.xml 自更新只暴露 cache/upd/
      ├─ res/mipmap-*/ic_launcher.png 桌面图标（士兵头像 + 橙色弧线 + 右下 cc 徽章；mobile/icon.png 为 256px 源图）
      └─ AndroidManifest.xml  锁竖屏（screenOrientation=portrait）、权限/前台服务声明
```

## 构建与运行

前置：Node ≥ 18、JDK 17+、Android SDK 35（`platforms;android-35` + `build-tools;35.0.0`）、Gradle 8.9+。**Android Studio 不是必需**。

```bash
# 一键出包（推荐）：资产 → gradle assemble<variant> → mobile/out/android/<通道>/pocketcc.apk
cd mobile
npm install                       # 首次；若根 node_modules 已有 esbuild 可跳过
npm run key:init                  # 首次：生成正式签名材料（keystore/ + keystore.properties，均已 gitignore）
npm run apk:dev                   # debug 签名，自带本体、不启用远程升级（改代码需重装，离线可跑）
npm run apk:snapshot              # 默认 release variant + snapshot 通道；另出 out/android/snapshot/oss/{apk,apk.json}
npm run apk:release               # 默认 release variant + release 通道；另出 out/android/release/oss/
# 指定 variant / gradle / 更新说明（snapshot/release 会进清单 notes）：
# node scripts/build-apk.mjs --channel=snapshot --variant=release --gradle=<path> --notes="修了 xxx"

# 只要资产（不出 APK）：
npm run build                     # dev 通道
node scripts/build.mjs --channel=snapshot   # 启用远程升级（零密钥：验签公钥已内置，见下）

# Android 单元测试（纯 JVM；凭证解析 + APK 清单/判据 + 资源缓存判据）：
cd android && gradle testDebugUnitTest

# 手工出包（等价于 build-apk 的 ②③ 两步）：
# 前置：echo 'sdk.dir=/path/to/android-sdk' > android/local.properties（Windows 注意转义反斜杠）
# 产物：android/app/build/outputs/apk/<variant>/app-<variant>.apk
```

版本号只有两个入口：仓库根 `package.json` 的 `version` 决定 `versionName`，同时按 `MAJOR*10000 + MINOR*100 + PATCH` 算出单调递增的 `versionCode`（当前 1.0.1 → 10001），Gradle 直接读根 `package.json`，不在 Android 侧手改。

安装与真机调试：

```bash
adb install -r mobile/out/android/snapshot/pocketcc.apk
# WebView 调试：桌面 Chrome 打开 chrome://inspect（adb 在线后自动列出游戏页）
```

> **签名不能混装**：早先的 debug 签名包与正式签名包同 `applicationId`，首次装 `snapshot`/`release` 包需先卸载旧 debug 包（卸载会清 WebView 数据）。建议先用长按菜单「凭证导入导出」导出凭证，装回后再导入。`snapshot` ↔ `release` 同签名可互相覆盖。

三个通道的差异在下包时定死：`dev` 不注入 OSS 基址（`configured()=false`，整个远程升级短路）；`snapshot`/`release` 分别指向 `UPDATE_BASES` 对应通道的基址。三种包都内置同一枚验签公钥，**没有任何对称密钥或私钥进包**。**同一 applicationId**，换通道是覆盖安装（IndexedDB 按 NS 分库，数据互不污染）。

构建链只认一条命令：`node scripts/build.mjs --channel=<dev|snapshot|release>` 会先跑一次根 `esbuild.config.mjs`（`--release` + 同通道）重建 `extension/dist`，再打包 shim 并同步产物——不信任「现有 dist 恰好是目标通道」，因为 NS（`postMessage` 命名空间/存储前缀）由 `__PCC_CHANNEL__` 派生，错配时壳发的消息无人应答、功能整片静默失效。

远程升级（`--channel=snapshot|release`）**不需要任何密钥**：客户端只内置验签公钥（`extension/src/core/update-keys.js`，公开常量，随 `bridge-mobile.js` 一起打进包），拿到 APK 的人也无法伪造清单。构建日志会打印「验签公钥 已内置（ECDSA P-256）」；有基址但公钥为空（只可能出现在被清空的开发树）一律构建期 fail-fast。真正持私钥的是发布端 `scripts/publish-oss.mjs`（`.update-sign-key.pem`，见 extension README「签名私钥」）——APK 构建与它完全解耦。

新版只认 `sig`，不保留可被拆包伪造的 HMAC 降级通道。旧版远程 JS 执行链已废弃，不再为其发布兼容字段。

## 长按桌面图标（App Shortcuts）

静态快捷方式写在 `res/xml/shortcuts.xml`，不依赖登录态；冷启动/游戏页未加载时也能用。凭证类动作会记下意图，等游戏页 `onPageFinished` + 进度 100% 再执行（此时 localStorage 才属于游戏源）；导出排障记录与检查更新不依赖 WebView，直接执行。

**没有 Android 桌面的环境（纯血鸿蒙 + 卓易通等安卓兼容层）**：静态快捷方式由 launcher 渲染，宿主的鸿蒙桌面不展示 Android 快捷方式，长按应用图标不会出现菜单。兜底入口：

- **登录页中央「口袋控制中心」按钮**（首选入口）：浮层只在主城挂载，登录页里用户没有图标可点。`mobile-ui.js` 每 1.5s 探一次：登录首页账号面板 `LoginWebAccountPanel`（手机/QQ/微信登录按钮，游戏加载完预制体后挂到场景根节点）已出现 **且登录弹层未打开**（手机号 `webPhoneLoginPanel`、微信 `#wxLoginDiv` 非空）才算登录页，经 `bridge.notifyLoginPage(onLogin)` 上报；宿主随即在屏幕正中显示/收起一个原生按钮（`MainActivity.showCredentialFab`：齿轮图标 + 主副标题 + 蓝色渐变 + 涟漪 + 阴影，点一下弹与长按同源的动作菜单）。启动加载页（`Launch` 场景：Logo + 进度条）没有该面板，不会出现按钮；一旦用户开始操作（点手机/QQ/微信登录、协议或空白处），宿主在 `dispatchTouchEvent` 里按触点是否落在按钮外立即收起，不等 1.5s 轮询；QQ 登录走外部窗口，只能靠这道触摸兜底。取消登录（弹层关闭）、清除登录/页面重载回到登录页后会自动重新出现。
- **长按游戏内浮层图标 550ms**（位移 ≤8px，超过算拖拽）弹出同一组原生动作菜单（`bridge.openAppMenu()` → `MainActivity.showAppMenu()`），四项与 shortcuts.xml 同源；长按已触发时会吞掉这次抬起/click，面板不会跟着开合（监听在 shadowRoot 捕获阶段、先于 core/ui 的 pointerup）。
- **长按屏幕任意处 700ms**（单指、位移 ≤16dp）兜底（`MainActivity.dispatchTouchEvent`）：浮层未就绪时生效（登录页/加载中/远程体未起来），`mobile-ui.js` 找到 `#pocketcc-host` 后经 `bridge.notifyUiReady(true)` 上报关闭，避免与游戏内长按操作打架；页面重载/清除登录后由 `onPageStarted` 把状态重置回 false（否则旧页面的 true 会残留，长按失效）。

已进入游戏后请长按浮层图标；登录页优先点中央按钮，长按手势作为兜底。

| 快捷方式     | 行为                                                                                                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 凭证导入导出 | 导出全部 `topwar_*_serverToken`（剥掉 localStorage 的 JSON 壳）到 `下载/PocketCC/pocketcc-credentials-*.json`；导入接受扁平 JSON、扩展单账号 `.txt` 与「导出全部」v2 `.json`（多账号时选一个），统一归一为 `topwar_app_serverToken`，写入后刷新页面由 `installAutoLogin` 重放 |
| 清除账号登录 | 只清 `topwar_*_serverToken` 与登录流程键（`loginFlowArgs` / `gameServer` / `code` / `webgameqqCode`），不动 PocketCC 配置与 IndexedDB                                                                           |
| 导出排障记录 | 把 `files/dashcam/{rec,log}` 的 ndjson 打包成 zip 写下载目录；取最近 50 个文件、原始总量 ≤32 MiB，包含轮转出的 `.1` 旧档                                                                                        |
| 检查更新     | 仅 `snapshot`/`release` 包：自动（12h 节流）或手动拉 `mobile/<通道>/apk.json`，判新后下载 APK、校验 sha256/包名/签名，拉起系统安装器；首次需在系统设置里允许「安装未知应用」 |

凭证只在本机读写游戏页 localStorage，零网络外发；导出文件等同账号登录权限，确认框会提示不要转发。导入会校验 Base64 形态（解得 UTF-8 且逗号字段 ≥2），不合法直接拒绝。

## JS ↔ 原生契约

页面世界通过 `window.__pccNative`（`@JavascriptInterface` 注入）访问原生能力，只暴露以下九个方法：

| 方法                                | 说明                                                                                                                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `getAsset(path): string`            | 读 `assets/pcc/<path>`；用于本地产物与 `build-info.json`                                                                                                                                                                 |
| `appendRecord(payload): boolean`    | dashcam 批次落盘：`{kind:'rec'\|'log', session\|run, uid, ndjson}` → `files/dashcam/<kind>/<name>-u<uid>.ndjson`（追加；超过 8 MiB 轮转为 `.1`，只留一份旧档）                                                           |
| `getVersion(): string`              | App 版本号（壳/远程体版本口径以 `build-info.json` 为准）                                                                                                                                                                 |
| `saveTextFile(name, text): boolean` | 设置备份落盘（面板「导出设置」）：Android 10+ 写系统 `下载/PocketCC/`，旧系统写应用外部下载目录；只接受 `.json`，上限 2 MiB                                                                                              |
| `toast(message)`                    | 原生提示（调试用；远程体未就绪时会提示重开应用）                                                                                                                                                                         |
| `httpGet(url, id, timeoutMs)`       | 升级通道专用异步 HTTPS GET（后台线程；完成回调 `window.__pccHttpDone(id, ok, text)`；只认 https + OSS 桶 host（非 443 端口拒绝），响应体上限 8 MiB）                                                                     |
| `openAppMenu(): boolean`            | 长按浮层图标弹原生动作菜单（凭证 / 清除登录 / 导出排障 / 检查更新）；无 Android 桌面（纯血鸿蒙 + 卓易通）时替代长按桌面图标快捷方式                                                                                      |
| `notifyUiReady(ready)`              | 浮层挂载状态上报（`mobile-ui.js` 在找到/失去 `#pocketcc-host` 时调用）：true 后宿主关闭「长按屏幕任意处」兜底，避免与游戏内长按打架；页面重载由 `onPageStarted` 重置                                                     |
| `notifyLoginPage(onLogin)`          | 登录页探针上报（`mobile-ui.js` 每 1.5s 探一次：账号面板 `LoginWebAccountPanel` 已出现且登录弹层未打开才算登录页）：宿主据此在屏幕正中显示/收起「口袋控制中心」按钮（点开动作菜单），启动加载页/开始登录/进主城后自动隐藏 |

`bridge-mobile.js` 的 `remote-config` 返回 `{ver, from, text}`：`text` 仅是已验签的 JSON 配置，没有缓存则返回空串，由主程序使用本地默认配置，绝不返回可执行 JS。

远程升级的完整链路（判据全部复用 `extension/src/core/update.js`，与桌面 background 同一套函数）：

1. **启动预取**：`bridge-mobile.js` 在 `document_start` 就拉 `latest.json` + 配置；
2. 决策 `pickBundle` → 下载配置 → `verifyIntegrity`（SHA-256 比对 + ECDSA P-256 验签）→ **两关全过才写 IndexedDB**，任何不匹配一律丢弃并记 `sha-mismatch`/`sig-mismatch`（清单缺 `sig` 记 `no-sig`，不回落 HMAC）；
3. 主程序读取缓存并应用已声明的配置字段；新配置**重启 App 生效**（运行期不热替换）；
4. 页面常驻每 4 小时轮询一次；面板「立即检查」走 `refresh`（force，绕过熔断与最小间隔）；连续 3 次失败熔断，`refresh` 可复活。

## APK 在线更新

APK 与远程体各走一份清单，判据同源（同一套发布身份策略，`snapshot` 同号换包也算新发布）：

```
mobile/android/<channel>/apk.json                        # 清单
mobile/android/<channel>/pocketcc-<ver>.apk.bin          # release 发布件
mobile/android/<channel>/pocketcc-<ver>-<sha8>.apk.bin   # snapshot 发布件（sha8 = sha256 前 8 位）
```

发布件后缀用 `.apk.bin` 而非 `.apk`：阿里云 OSS 默认域名禁止匿名分发 `.apk`/`.ipa` 对象（`ApkDownloadForbidden`，2023-08-15 后创建的 bucket），内容仍是 APK；客户端校验 sha256 后落盘为 `cache/upd/update.apk`，安装链路不受影响。

清单字段：`channel` / `version` / `versionCode` / `apk` / `sha256` / `size` / `notes`（可选）/ `publishedAt`。客户端严格校验：通道与构建一致、`versionCode == MAJOR*10000+MINOR*100+PATCH`、发布件名与摘要强绑定；任一条不符则整份清单拒收。

| | release | snapshot |
|---|---|---|
| 发布身份 | 版本号 | `版本号@sha8` |
| 判新 | `versionCode` 更大 | 更大，或同号但 sha 不同 |
| 同号重发 | 不送达（出包脚本直接拦） | 正常送达 |

客户端（`PccUpdater`）：冷启动/回前台 12h 节流自动检查，「检查更新」手动直达；Wi-Fi 静默下载、移动网络先确认；流式下载边下边算 sha256，再校验**包名 + 签名证书**与本机一致，最后拉起系统安装器（用户点一次「安装」，无 root 无法静默安装）。「稍后」按发布身份记账，同身份不再自动打扰。

发布纪律：`npm run apk:snapshot|apk:release` 生成 `mobile/out/android/<通道>/oss/`，先传发布件、后传 `apk.json`（清单必须 `no-cache`，发布件可长缓存）；release 同号换包会在出包阶段报错，必须抬版本号。系统禁止降级，回滚只能发更高 `versionCode` 的修复版。

## 已知边界

- **远程升级（通道绑定构建时定死）**：`apk:dev` / `apk:snapshot` / `apk:release` 分别对应「自带本体、不启用远程 / 快照通道远程 / 正式通道远程」。正式包（`snapshot`/`release`）**不带任何本体**：启动即从对应 OSS 拉 `latest.json` 与正文，SHA-256 + ECDSA 验签通过才写缓存并执行；下载失败或验签失败时本页无玩法（`toast` 提示重开），下次启动重试——这是有意的取舍：过期/未验证的本体比暂时没功能更危险。首次启动需联网；之后每次启动直接读已验签缓存。桌面版扩展与手机 App 共用同一份 `latest.json` 与正文。切通道后 NS 随之变化（`pocketcc.dev` / `pocketcc.snapshot` / `pocketcc`），面板配置由 bridge 首次启动时从旧命名空间（`pocketcc.dev.mobile` / `pocketcc.mobile`）一次性迁移（升级缓存不搬）。
- **dashcam 默认关闭**：`netRecord`（报文录制）与 `logRecord`（日志上送）在 `extension/src/core/registry.js` 的默认值均为 `enabled:false`，只有面板「系统设置 → 报文录制 / 日志上送」手动勾选才会开始录制；App 侧没有 dashcam 后台进程或 Service，`PccBridge.appendRecord` 只在扩展发来批次时被动追加落盘，「导出排障记录」也只是把已有 ndjson 打包，不含任何录制逻辑。
- **长挂机保活**：`MainActivity` 开 `FLAG_KEEP_SCREEN_ON`（挂机时屏幕不熄），`KeepAliveService` 持 `PARTIAL_WAKE_LOCK` 并按 8 小时续期（单次上限 10 小时，避免系统到期释放）；Android 13+ 首次启动会请求通知权限，通知栏点击可回到游戏页。首次启动另弹一次系统「忽略电池优化」对话框（每台设备只问一次，拒绝后不再打扰），规避部分 ROM 深度休眠冻结后台进程；前台服务 + WakeLock 只能维持进程，切后台后 WebView 定时器仍可能被系统降频，长挂机建议保持前台。
- **冷启动与渲染进程恢复**：`PccApp.onCreate` 先在 assets 空页（`pcc/warmup.html`）上预热一个 WebView，`MainActivity` 领取并换成 Activity 上下文复用，60 秒无人领取自动销毁（进程只被前台服务拉起时不白占渲染进程）。全链路埋点走 `PccPerf`（TAG `PccPerf`，每条带距进程启动毫秒数）：`adb logcat -s PccPerf` 可看「冷启动 → 页面加载 → 壳注入 → 远程体执行 → 面板挂载」各段，页面侧经 `PccBridge.perfMark` 写同一 TAG。渲染进程崩溃/被回收自动重建，但 10 分钟内最多 3 次；超限转错误页引导手动重启（前台提交全新启动再杀进程，后台 BAL 限制下闹钟拉起会失败）。
- **返回键 = PC 端 Esc**：`onBackPressed` 先把返回键交给页面入口 `window.__pccMobileBack()`（`mobile-ui.js` 暴露），按层收窗口：自绘下拉 → 设置浮层（`bus` 的 `panel.close`，同步 `aria-expanded`）→ 游戏原生弹窗（远程体 `ui.closeTop()`，与 PC 端 Esc 同一实现且同一场景门控：基地/大世界可用，另放行登录场景以收手机号登录层；邮件等「回退型」面板走组件 `close()` 回退链）。战斗/转场/球体等场景不碰（战斗场景的 `CurrentUIDataInfo` 可能是战斗主 HUD `NBattleMain`，误收等于关掉战斗界面）。回执 `true` 即消费本次返回键；回执 `false` 或 1 秒内无回执才走兜底：有页面历史先 `webView.goBack()`，无历史弹退出确认对话框（「仅停挂机」停前台服务退桌面、保进程秒回；「退出进程」停服务后彻底关闭；「取消」留在游戏），避免挂机中误触杀会话。退出时 `onDestroy` 会停掉前台服务并清通知。
- **系统对话框 / 文件选择**：`PccWebChromeClient` 接管 `alert/confirm/prompt` 与 `<input type=file>`，面板的登出/换号、清缓存、设置备份导入因此可用；「导出设置」与凭证/排障记录导出走 `PccStorage`，Android 10+ 落到系统 `下载/PocketCC/`，旧系统落到应用外部下载目录（无需存储权限）。旧 APK 没有 `saveTextFile` 时导出会明确报失败，需更新 APK。
- **入口 URL**：游戏入口必须是 `https://warh5.rivergame.net/webgame/index.html`；根路径 `/` 在 COS 上没有对象，会返回 S3 `AccessDenied`。
- **模拟器滚轮**：MuMu 把普通滚轮转成**无按键的单指触摸滑动**（实测 DOWN→UP 一次甩出一屏，与鼠标左键拖拽的触摸流完全同形态、src 均为 `0x1002`、`buttonState=0`），游戏因此把滚轮当拖拽平移；App/JS 任意层都无法区分滚轮与拖拽而不伤及地图拖动。缩放走 MuMu 官方映射：**Ctrl+鼠标滚轮**（实测可缩放，模拟双指捻合）或在键位设置里加「地图缩放」键位。App 侧对 `ACTION_SCROLL` 已做合成 `WheelEvent` 转发（真鼠标设备/其它模拟器直接可用，MuMu 不发该事件）。
- **移动端 UI 缩放**：以 PC Chrome 典型视口 1712 为基准，**视口宽度** ≥900（大屏横屏）时按 `innerWidth/1712` 求出同屏占率系数后再乘 `SHRINK=0.78`（大屏安卓上 PC 同屏占率 ~30% 仍显大），整体 `transform: scale()` 主面板（如 1138 视口 → 0.519，面板视觉 269px，~23.7% 屏占率）、图标同比例缩（44→23）。**字号不随布局同比缩**：`--pc-fs` 基准按 `1/SHRINK` 补偿（布局 16.7px），视觉字号回到同屏占率档（1138 视口 ≈8.7 CSS px，即旧 0.665 档水平）；下拉菜单字号同源补偿。**高度也除回 scale**：`transform` 会连 `max-height:calc(100vh-16px)` 与 `.pc-pane` 的 `56vh` 一起缩掉（640 屏内容区只剩 186px），故面板 `max-height` 补偿为 `(100vh-16px)/S`，`.pc-pane` 恢复内容自适应 `max-height:(100vh-116px)/S`（116px ≈ 头部+内边距的视觉高度）——内容少时面板随内容收缩不留白，内容多时内容区内部滚动、面板整体不超屏（对齐 PC 端行为，仅上限从 PC 的 56vh 放宽到视口高，因大屏安卓上 56vh 视觉只有 65% 屏高）。实测：12 行列表页签面板视觉高 377/640；超长页签内容区封顶 524、面板 579/640 不触底。**面板弹出定位已按缩放感知**（core/ui/index.js placePanel）：壳把面板 transform:scale 后 rect 与图标 rect 是视觉坐标而 style.left/top 是布局坐标，故按矩阵 a 分量还原视觉尺寸后再换算回落位——弹出位置与 PC 端一致：面板右缘对齐图标右缘、优先图标上方 12px（放不下改下方），上/下都放不下时钉回可见区（宁可轻微重叠也整块可见）。面板高度变化（切页签/展开卡片）后由 ResizeObserver 重新锚定（placePanel 对 hidden 切换有 150ms 抑制窗口防死循环），修复了打开短页签后面板高度变大（切页签/展开卡片）时底边越出视口的问题（PC 端靠 56vh 上限天然不会触发）。**点外部收起**：与 PC 端同一判据（点击落在 host 之外即收起面板），但移动壳里游戏常在 touchstart 阶段 preventDefault 吞掉后续 click（PC 的 click 路径在触摸下失效），故监听扩为 pointerdown/mousedown/touchstart/click 四通道（capture）；图标/面板/自绘下拉菜单都挂在 host 内，点它们不会误触。**图标开合主路径是 pointerup**（触摸下 click 是否生成不受控）：轻点（位移 <8px）开合，拖拽只移位不开关；随后 350ms 内的 click 被抑制，避免同一次触摸双重开关。拖拽判定不能用布尔残留——游戏 preventDefault 吞掉 click 时无人清除会把下一次点图标也吞掉（「有时点图标没反应」的根因）。左 TAB 列按内容自适应宽度（`min-width:96px` 兜底，PC 13px 字号下仍以 96px 展现）：定宽 96px 时列内可用文字宽只有 67px，字号补偿后的「CQ26印石」会被省略号截断，现由最长标签决定列宽、极端超长才省略。视口 ≥1712 封顶 1×SHRINK 不再放大；**宽度 <900（竖屏手机/平板）不注入任何缩放**，走面板原生响应式（1x）：竖屏下游戏本体 UI 本身就大，再按横屏的 1712 长边占率缩到 0.52 会让图标/面板显得过小（实测 640×1138 竖屏：0.518 时图标 23px/面板 269px 偏小，原生 1x 面板 520px、字 13px 才与游戏 UI 同尺度），且原生 1x 不走 transform，高 DPR 下文字不发虚。**1x 档图标按短边再收紧**：`mobile-ui.js` 在手机（短边 <550）显式写 `--pc-icon-size = 短边×0.068`（360→24、412→28、430→29px，带 `!important`），比 core 的短边 8%（29~34px）更小，且任何档位都不会删除该变量——旧实现 1x 时 `removeProperty` 会回退桌面 44px，是真机「图标过大、易误触」的根因。可在 chrome://inspect 控制台用 `localStorage['pocketcc.mobile.uiScale'] = 0.5`（0.4~1.6）或 `'off'` 覆盖，刷新生效。
- **下拉菜单（原生 select 替换）**：Android WebView 的 `<select>` 弹窗是系统控件，字体/字号/配色/缩放都不受页面 CSS 控制，大视口下与已缩小的面板明显不一致。`mobile-ui.js` 在 shadowRoot 上拦截 select 的 touchstart/mousedown、阻止系统弹窗，改为自绘列表：字体栈与字号沿用 `.pc-panel` 的同一套值（字号同源乘字号补偿与当前面板 scale，与面板内文字同档），配色/圆角/阴影同面板；选中后写值并冒泡 `change`，面板委托逻辑（按 option 原类型回写 + 热更）无感知。仅影响 App 内的游戏页，桌面扩展仍用原生 select 弹窗。
- **外链 / 登录唤起**：`shouldOverrideUrlLoading` 只放行 `warh5.rivergame.net`；其它 `http/https`、`intent://`、`weixin://`、`qq://` 等一律转 `Intent.ACTION_VIEW`（`intent://` 解析失败时读 `browser_fallback_url`），由系统 App 接管；`file:` 直接拒绝并提示。
- **UA 未覆写（有意）**：当前用 WebView 默认 UA（含 `; wv`）。游戏目前不按 UA 分流；没有证据前不改 UA，避免触发未验证的桌面/移动分支。若日后需要，在 `MainActivity` 里改 `settings.userAgentString`。
- **凭证导入导出**：已从 popup 移植为原生长按菜单（见 [长按桌面图标](#长按桌面图标app-shortcuts)）；导入认扁平 JSON 与浏览器扩展导出的单账号 `.txt` / v2 聚合 `.json`，多账号文件选一个导入（游戏页只有一个回放位），同 UID 以 token 自述为准。
- **APK 自更新**：见 [APK 在线更新](#apk-在线更新)。`dev` 包不检查更新；`snapshot`/`release` 的判据、清单与发布纪律与远程体同源，但清单独立（`mobile/android/<通道>/apk.json`）。
- **正式签名**：`npm run key:init` 生成的 `android/keystore/` 与 `android/keystore.properties` 只在本机，已 gitignore；丢失后无法覆盖安装旧包，务必离线备份。Gradle 从根 `package.json` 取 `version/versionCode`，`snapshot`/`release` 默认 `assembleRelease`。

## 许可证

与仓库一致：[GNU GPLv3](../LICENSE)。
