# ADR-0001：Android APK 在线更新通道（snapshot / release）

- 状态：已定稿
- 日期：2026-12-02
- 适用：mobile（Android App）；扩展侧同一套身份策略见 `extension/docs/adr/0003-release-channels.md`

## 背景

Android 侧此前只有「手动检查 + 只比 versionCode」的自更新雏形：快照同号换包判不出来，
也没有自动检查/下载节奏。Android 端尚未公开发布，没有存量兼容负担，因此按干净规格
重写协议与客户端，不保留旧清单名与旧状态文件。

## 决策

### 通道与身份

- release：发布身份 = 版本号；判新只看 `versionCode` 更大。
- snapshot：发布身份 = `版本号@APK sha256 前 8 位`；判新为 `versionCode` 更大，或同号但
  APK 摘要不同。
- 安装顺序闸门始终是 `versionCode`：更低一律不装（系统禁止降级）；同号覆盖安装由
  Android 允许（同签名）。
- 客户端自算本机摘要：`sha256(applicationInfo.sourceDir)`，只有「同号 + 快照」时才算；
  取不到时退化为只比版本号（不猜）。

### 清单与对象

- 清单：`mobile/android/<channel>/apk.json`（与远程体的 `/extension/<channel>/latest.json` 分开；平台层 android 预留 ios 并存）。
- 发布件：release `pocketcc-<ver>.apk.bin`；snapshot `pocketcc-<ver>-<sha8>.apk.bin`（对象名 immutable）。
- 后缀用 `.apk.bin`：阿里云 OSS 默认域名禁止匿名分发 `.apk`/`.ipa`（`ApkDownloadForbidden`，2023-08-15 后创建的 bucket），内容仍是 APK，客户端落盘为 `cache/upd/update.apk`；若将来绑定自定义域名可改回 `.apk`，需同步改 `expectedApkName` 与发布脚本。
- 字段：`channel` / `version` / `versionCode` / `apk` / `sha256` / `size` / `notes?` / `publishedAt`。
- 严格校验：通道与构建一致、`versionCode` 与版本号自洽、发布件名与摘要强绑定；任一条
  不符则整份清单拒收。

### 客户端

- 触发：冷启动/回前台自动检查，12h 节流；长按菜单「检查更新」手动直达。
- 节奏：Wi-Fi 静默下载 → 校验 → 弹「立即安装/稍后」；移动网络先确认；手动直接下载。
- 校验链：流式 sha256 → 包名 + 签名证书与本机一致 → 系统安装器（系统验签兜底）。
- 「稍后」按发布身份记账（`dismissedId`），同身份不再自动打扰；手动检查不受影响。
- 状态放 `SharedPreferences("pcc_apk_upd")`，磁盘只留 `cache/upd/update.apk`（FileProvider
  的 cache-path 根为 `cache/upd/`，不能直接指向文件，否则 file 与根路径相同会 substring 越界崩溃）。

### 发布

- `build-apk` 产出 `mobile/out/android/<channel>/{pocketcc.apk, oss/{apk,apk.json}}`（平台层在通道层之上）。
- 上传顺序：APK → `apk.json`；清单必须 `no-cache`，APK 可长缓存。
- release 同号换包在出包阶段直接报错（客户端只认版本号，同号永远送不到）。
- 回滚不可行：系统禁止降级，只能发更高 `versionCode` 的修复版。

## 被否方案

- 继续用 `latest.json` 命名：与远程体清单同名不同义，文档与排障容易混淆。
- 清单签名：系统签名校验 + 装前包名/签名自检已封死实际风险，签名只增加密钥分发面。
- snapshot 独立 `applicationId` 双装：会带来双份应用/凭证，覆盖安装已能切通道。
- 静默安装（DPM/辅助功能）：需要 root/设备所有者，不适合朋友间分发。
- 降级支持：跨 OEM 不可靠，不做。
- WorkManager/前台服务常驻检查：收益低；进程被杀下次重来即可。

## 后果

- snapshot 可同号连续重发（不必抬号），release 保持「一号一包」。
- 旧版 APK 无法回滚安装；紧急修复必须抬 PATCH。
- 首次携带新协议的 APK 需手动安装一次；之后自动更新生效。
