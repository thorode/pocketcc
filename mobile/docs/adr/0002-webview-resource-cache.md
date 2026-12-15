# ADR-0002：WebView 游戏资源本地缓存（哈希资源 cache-first）

- 状态：第一阶段已实现并通过模拟器真机验证（含登录态主城）；第二阶段候选观测已接入，主城实测候选≈0，暂缓实现
- 日期：2026-12-14
- 适用：mobile（Android App）；实现在 `PccCachePolicy.kt` / `PccWebCache.kt`，接入点 `MainActivity.shouldInterceptRequest`

## 背景

- 游戏资源在腾讯 COS（`warh5.rivergame.net/webgame/`），响应只有 ETag/Last-Modified，**没有 Cache-Control**；
  构建产物是内容哈希命名（`index.d9c92.js` / `config.a51c0.json`），版本一变文件名即变。
- 关键资源体量大：引擎 1.49MB、主包 8.5MB/8.3MB/16.5MB/21MB；引擎走 gzip（383KB），大 JS 不走。
- 版权约束：资源不能打进我们分发的 APK，也不能转存到我们的 OSS；**缓存只能留在用户设备本地**。
- WebView 自带 Chromium HTTP 缓存跨系统清缓存不存活，且与其他页面共享配额，容易被淘汰。
- 原生 APK 快的原因是本地基线（24%）、.jsc 字节码、ETC 纹理等 JSB 特化，不可移植；
  可借鉴的只有「资源本地持久化 + 预载排序」，即本方案。

## 决策（第一阶段）

### 准入判据（PccCachePolicy，纯 JVM 单测覆盖）

- 只放行：`https` + `warh5.rivergame.net` + `/webgame/` 下 + 静态后缀（js/json/css/图片/音频/字体/atlas/plist/bin/pkm/skel）。
- 且必须**内容寻址**：文件名带哈希（`name.<5~8 位 hex>.<ext>`）或无查询串/仅 `?v=<hex>`。
- 其余一律交还 WebView 走原生网络：不带哈希的 URL 可能与动态接口共路径；入口 HTML 每 2 分钟换 `?t=` 时间桶。

### 存储（PccWebCache）

- 位置 `filesDir/pcc/webcache`：系统清缓存/空间回收不会带走，这是相对 Chromium HTTP 缓存的核心理由。
- 目录按 `sha256(url)` 前两位分片；单文件 `.bin` + JSON 旁文件（类型/长度/ETag），写临时文件后 rename，进程中断不产生半文件。
- 代下载并落盘：`Accept-Encoding: gzip`（大包省 60%+ 流量），落盘存解压后明文；只接受 200 与 gzip/identity 编码，拒 `text/html` 错误页。
- 同一 URL 并发请求单飞（CountDownLatch），避免多入口双份流量。
- 回放：服务端 Content-Type 优先（含 charset），缺失按后缀兜底；必回 CORS 头（字体与 crossorigin 加载会校验）。
- 透传：非 GET、主框架、Range 请求（音视频拖动）、白名单外一概返回 null。
- 容量：单文件 64MB 上限，目录 512MB 上限，超限按最久未修改淘汰到 80%（版本迭代产生的旧哈希不会无限堆积）。
- 开关：`SharedPreferences("pcc_webcache").getBoolean("enabled", true)`，改完下次启动生效。

### 观测

- `PccPerf` 输出整页汇总：`webcache:hit=<n>:miss=<n>:fail=<n>:new=<MB>:cand=<n>`；
  ≥1MB 的落盘单独打点 `webcache:store:<KB>:<文件名>`；`onPageFinished` 后 4 秒汇总（资源仍在陆续加载）。
- 第二阶段候选只观测不改变行为：`isCacheable && !isImmutable` 的 URL 逐条打 `webcache:cand:<path?query>`，
  每进程最多 200 条，`cand=` 为去重计数。
- 真机验证方法：`adb logcat -s PccPerf`，对比两次冷启动的 hit/miss 与首屏耗时。

### 验证状态（2026-12-14）

- 本机无 Android SDK/gradle：用 IDEA 自带 kotlinc + 平台 stub 编译 `PccWebCache` 通过（无警告）。
- 策略单测 7 例全绿（`PccCachePolicyTest`）：哈希资源命中判据、`?v=` 放行、HTML 时间桶拒绝、无哈希非 immutable、异源/HTTP/异路径拒绝、MIME 后缀兜底。
- 真实 CDN harness：首次 635ms 下载并落盘 1,492,689B（引擎 gzip 383KB→解压明文），二次命中 0~1ms；
  无哈希 json、`?t=` HTML、带 Range 头的请求均正确透传；命中统计 `hit=2:miss=1:fail=0:new=1MB`。
- 本仓库 `gradle testDebugUnitTest` 全绿（含上面 7 例策略单测）。
- 真机（MuMu 模拟器，Android 15，WebView 110.0.5481.154.1，x86_64）：
  - 冷启动（`pm clear` 后首启）：`hit=4:miss=44:fail=0:new=20MB:cand=1`，落盘 68MB / 196 份；
    首屏 `page:finished:progress=100` @2838ms。
  - 二次冷启动（force-stop 后）：`hit=58:miss=2:fail=0:new=0MB` @5418ms，首屏 @1418ms（省 ~1.4s），
    仅重新拉取两个登录页小脚本（`settings.74508.js` 1.6KB、`main.dc245.js` 9.2KB）。
  - 三次冷启动复现：`hit=61:miss=0:fail=0` @5331ms，首屏 @1330ms，`fail=0` 无下载失败。
  - 开关：写入 `enabled=false` 后启动，无任何 webcache 日志、页面正常加载；删除偏好恢复默认后汇总恢复。
  - 口径：`new=` 只统计汇总时刻（onPageFinished 后 4s）前的落盘，晚到的大包（16/20MB）不计入该页汇总，
    看总占用用缓存目录体积；首屏耗时仅作同机前后对比，不作跨设备基线。
- 登录态主城（预置账号）复验：
  - 登录会话已把主城全量资源落盘：缓存 2062 份 / 133MB（此前登录页阶段仅 198 份 / 68MB）。
  - 冷启动进主城：`hit=58:miss=2:fail=0`，首屏 `progress=100` @1.1s，`ui:ready`（主城就绪）@10.2~11.1s，
    两次重启一致；新增落盘仅 3 个引导脚本（`main`/`settings` 的哈希名随热更变化，KB 级）。
  - 完整性抽查：`index.d9c92.js`（20.0MB）、`cocos2d-js-min.276a5.js`（1.5MB）的磁盘长度与 ETag 与 CDN HEAD 完全一致；
    目录无 `.tmp` 残留；会话无 console 错误、无 `net::ERR`、无 CORS 告警。
- 第二阶段结论：登录页与主城全程均只出现 1 个候选 `/webgame/utils/pingpp_0_0_1.js`（支付 SDK 工具脚本），
  非内容寻址的静态资源占比可忽略，**暂缓条件再验证实现**；观测通道保留，待活动/面板类样本再评估。
- 观测盲区：SPA 会话只在 `onPageFinished` 后打一次汇总，之后到下次整页加载之间的 hit/miss 不可见；
  本次以「缓存文件数不变 + 无 store/fail 日志」侧面确认该时段无新下载。

### 启动解析成本实验（2026-12-14，已否决）

- 假设：把 `.js` 放行给 WebView 原生 HTTP 缓存，借 V8 code cache 省掉 40MB+ 源码的解析/编译。
- 做法：临时开关放行全部 `.js`（其余仍走自研缓存），同包冷启动对比；CDN 带 `Last-Modified`，满足 Chromium 启发式缓存前提。
- 结果：放行后两次冷启动 `ui:ready` 为 14.98s / 13.69s，自研缓存基线为 10.2~11.6s，净效果为负。
- 证据：`cache/WebView/Default/HTTP Cache/Cache_Data` 仅 ~12MB（大脚本未全部落盘），
  `Code Cache/js` 只有 14 个几百字节的小条目，大脚本没有生成可用字节码缓存。
- 结论：该路径在 WebView 110 上无效（脚本可能经游戏自加载器加载，不走 code cache 机制），
  保持「全部拦截 + 自研缓存」，实验代码已回滚。

## 第二阶段设计：无哈希资源（已定，未实现）

原则：**条件再验证（revalidate）而非固定 TTL**。

- 对象：复用第一阶段判据中 `isCacheable=true && isImmutable=false` 的资源。
- 命中规则：
  - 同一进程内 60 秒内重复请求直接回放（会话内去重）；
  - 超过 60s 用 `If-None-Match`（无 ETag 时用 `If-Modified-Since`）条件 GET：304 刷新旁文件时间戳并回放本地，
    200 则原子替换；网络失败时回放旧副本兜底。
- 永久排除热更清单类路径（`project.manifest` / `version.manifest` / `manifest` / `update` 等）：
  serving 旧清单会让客户端误判「已是最新」，必须始终走网络。
- 应用侧 remote 体身份变化（`latest.json` 的 hash 变化）时清空易变分区，堵住跨版本错配。
- 实施前置：真机验证时先打调试日志，列出会被纳入再验证的同源无哈希 URL，先看这类资源的量与体积，
  再决定是否值得落地（不盲目实现）。
- 被否：固定 TTL（要调参且无法消除 staleness 风险）、纯内存会话缓存（零风险但收益小，仅作兜底备选）。

## 被否方案

- 把游戏资源打进 APK 或转存到我们的 OSS：版权不允许。
- 每请求代下载后只回放不落盘：无跨启动收益，还多一层故障面。
- 缓存入口 HTML、`?t=` 时间桶、非哈希动态路径：与错误页/接口混淆，风险大于收益。
- 用 Range 分段缓存音视频：复杂度与当前收益不匹配，直接透传。

## 后果

- 首次启动无收益；二次冷启动省流量、省解析（大 JS 直接从磁盘读）。
- 版本迭代会产生旧哈希文件，靠 512MB 上限 + 最久未修改淘汰兜底；暂无清理 UI。
- 缓存位于 `filesDir`，随应用卸载删除；数据不离开设备，不涉及版权分发。
- 开关保留为线上回滚手段：出问题可改 SharedPreferences 关闭缓存，下次启动生效。
