<div align="center">

<img src="assets/logo.png" width="120" alt="POCKETCC logo" />

# POCKETCC（口袋控制中心）

《口袋奇兵》（Top War，`warh5.rivergame.net`）H5 页游的**开源自动化辅助**，以 Chrome/Edge MV3 扩展的形式运行在玩家自己的浏览器中。

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
![Platform](https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Chrome%20%7C%20Edge-4c8bf5)
![Price](https://img.shields.io/badge/%E4%BB%B7%E6%A0%BC-%E6%B0%B8%E4%B9%85%E5%85%8D%E8%B4%B9-brightgreen)
[![Download](https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD-%E5%BF%AB%E7%85%A7%E5%AE%89%E8%A3%85%E5%8C%85-orange)](https://pocketcc.oss-cn-beijing.aliyuncs.com/extension/snapshot/pocketcc-extension-1.0.0.zip)

</div>

> 三条承诺：**永不上传登录凭证** · **代码永远公开可查** · **永不收费**

| 你想做什么               | 直接看                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------ |
| 装上就能用               | [快速开始](#快速开始)                                                                |
| 想知道它会不会动我的账号 | [我们的承诺](#我们的承诺) · [凭什么信这三条](#凭什么信这三条)                        |
| 想看有哪些功能           | [功能一览](#功能一览)                                                                |
| 想读代码 / 一起开发      | [工程构成](#工程构成) · [参与](#参与) · [extension/README.md](./extension/README.md) |

---

## 写在前面

口袋控制中心是网页游戏《口袋奇兵》的自动化辅助工具。

这个念头源自 2026 年 8 月那桩臭名昭著的「盗版外挂」投毒事件：一家外挂厂商为打压竞争对手，在自己的软件里埋了「毒」——毒发之时，受害账号会在世界频道反复播报「我使用盗版外挂，我要被封了」，继而受程序驱使做出大量违规操作，直到封禁落地。厂商之间的战争，最终由毫不知情的玩家用账号结清；普通玩家并没有分辨「正版」的能力。

所以这个项目只做一件事：**让《口袋奇兵》的玩家能安心使用一款辅助，不再被外挂厂商绑架。** 为此我花了三个月，用 Qoder 从协议报文开始从零写起。

## 我们的承诺

以下三条是立项前提，不设期限，也不接受任何形式的后续变更：

1. **永不上传玩家的登录凭证**——凭据只存在于玩家自己的浏览器中；
2. **永远保持代码开源公开**——任何人皆可审计、审查，并自行编译使用；
3. **永不向玩家收取使用费用**——不设会员，不做增值功能，不出售授权。

## 它不是什么

口袋控制中心不是市面上任何一款同类产品的复制品。它是一点一点逆向出来的：逐报文抓取，逐函数阅读，逐个玩法验证。有些判据必须等——等一场活动开启，等自己的账号推进到足以触发那个行为的进度，等上两周乃至一个月是常态。

它的功能面也不按「竞品有什么」来裁剪，而是依照我个人的游玩习惯设计，进度则受限于我当前账号的游戏进度。例如：

- 没有「4 国 / 8 国」相关功能，是因为动手时并无对应活动；
- 没有「补给获得」活动的拉箱子功能，是因为我的账号已不再需要拉箱子；
- 多数活动未做自动领取，是因为我自己用不上。

我不打算复刻一款成熟的商业产品，对既有的外挂市场也毫无兴趣。这个项目想做的，只是一件让自己和朋友都能安心使用的小事。

## 凭什么信这三条

承诺光嘴上说没用。下面把每一条都翻译成普通用户也能核对的事实：

**它碰不到你的账号密码。**

- 登录靠的是游戏自己存在你浏览器里的那份「已登录凭证」，扩展只是帮你记住它，就像浏览器帮你记住密码一样——**全程不出你的电脑**；
- 你的所有设置都保存在你自己的浏览器里，项目没有账号系统、没有服务器存放任何玩家的信息；
- 它能访问的网络地址全部白纸黑字写在代码里，只有三处：两个是你电脑本机地址（可选功能用的），一个是从公开网盘下载更新。懂一点的朋友可以在浏览器扩展详情页亲自查看；
- 万一哪天网盘挂了，扩展照常运行，不会因此失灵。

**代码是公开的，任何人都能查。**

- 全部源码都在这个仓库里，免费查看；
- 发给你的程序只是做了压缩（让加载更快），**没有加壳、没有加密**——懂技术的朋友可以逐行核对它到底做了什么；
- 每个功能都是一个独立的小模块，看懂一个不需要看懂全部；
- 想要更保险？你可以自己下载源码亲手编译一份（见 [extension/README.md](./extension/README.md)），那样运行的每一行代码都经过你自己的手。

**永远免费，法律上也锁死了。**

- 代码里没有付费、激活码、会员这类东西，将来也永远不会加；
- 项目采用 GPL 开源协议：任何人拿这份代码去改造、分发，**都必须继续开源**——想闭源拿去卖钱，是被法律明确禁止的。

> 需要说明的是：使用任何第三方辅助都可能违反游戏用户协议，封号风险由使用者自行承担。这个项目能够担保的只是工具本身——不下毒、不窃凭证、不静默下发未经你审阅的行为。

## 快速开始

前置条件：Edge 或 Chrome（无需 Node.js，不用编译）。

**安装**（三步）：

### 安卓手机端

1. [下载 APK](https://pocketcc.oss-cn-beijing.aliyuncs.com/mobile/android/snapshot/pocketcc-1.0.1-f718aa9f.apk.bin)，把后缀改成 `.apk`（OSS 不允许直接分发 `.apk`，内容就是安装包）；
2. 安装时按系统提示允许当前来源「安装未知应用」；
3. 打开应用登录游戏，主城就绪后右下角出现浮动图标。

- 长按桌面图标（鸿蒙/卓易通没有 Android 桌面时，长按游戏内浮层图标）可导入/导出登录凭证、清除登录、导出排障记录、检查更新；
- 覆盖安装不会丢设置和登录——前提是**不要卸载**；换机、清缓存或必须卸载重装前，先「导出凭证」；
- 冷启动或回前台时自动检查更新（最多 12 小时一次），Wi-Fi 自动下载、流量先确认，校验通过才拉起系统安装器；
- 装过更早的调试签名包：签名不同，需先卸载（会清数据，卸载前先导出凭证）再装。

### Chrome / Edge 扩展

1. [下载安装包](https://pocketcc.oss-cn-beijing.aliyuncs.com/extension/snapshot/pocketcc-extension-1.0.1-d82b50bd.zip)并解压，得到 `pocketcc-extension/` 目录；
2. 地址栏进入 `edge://extensions`（或 `chrome://extensions`），打开「开发人员模式」，点「加载解压缩的扩展」，选择**解压出来的 `pocketcc-extension/` 目录**（误选压缩包外层目录会报清单缺失）；
3. 打开游戏页登录，主城就绪后右下角出现浮动图标。

> 若是从源码目录直接导入（而不是下载 zip）：请先在仓库根目录跑 `npm run build`。构建产物 `extension/dist/` 不进版本库，漏了这一步时清单里引用的 background、popup 与 content 脚本一个都不存在，Edge 会在 `edge://extensions` 里直接拒绝加载。

> Chrome/Edge 会定期弹「请停用开发者扩展」提醒，属正常现象，保留即可。

装好后日常升级无需任何操作：后台每 4 小时检查一次，新配置 JSON 经双验（SHA-256 + ECDSA P-256）后只写入缓存，面板提示「新配置已就绪，刷新页面即生效」——**运行期永不热替换**，不会打断进行中的行军。主程序固定随扩展包发布，远程通道绝不执行 JS。OSS 不可用时照旧运行包内默认配置。这套分发的设计缘由（含为何不发 CRX）见 [extension/README.md · 打包与发版](./extension/README.md#打包与发版)。

想从源码自行编译的读者（面向贡献者与审计者）：请转 [extension/README.md · 构建与安装](./extension/README.md#构建与安装)。

**可选：启用报文录制**（仅在你需要自行逆向或核对协议时）：

```bash
cd dashcam
npm start        # 监听 http://127.0.0.1:7391，面板「系统设置」里打开开关即可
```

### 本地质量闸门（贡献者）

仓库把 lint / 架构 / 单测 / UI 快照 / 构建串成本地 CI，**不依赖 GitHub 或任何远端服务**；提交时另对暂存文件做 prettier + eslint 增量检查。`npm install` 会通过 `prepare` 把 `core.hooksPath` 指到版本化的 `.githooks/`（也可手动 `npm run setup`）：

```bash
npm run verify      # 全量闸门，约 1 分钟，与 pre-push 等价
npm run ci:fast     # 只查暂存文件（prettier + eslint），pre-commit 自动执行
npm run ci:replay   # 历史录制对拍；本机缺录制的 manifest 自动跳过
npm run ci:report   # 查看最近一次报告
```

`git commit` 触发 fast 闸门，`git push` 触发全量闸门，失败即中止。报告与逐步日志写在 `.ci/reports/`（已忽略入库，默认保留最近 10 次）。fast 闸门只检查**本次暂存的文件**：上游带入的既有格式差异不会被本次提交追溯重排，遇到时可先确认差异来源，不要用 `git commit --no-verify` 掩盖自己的改动；合并前请用 `npm run verify` 做全量复核。确有需要可用 `git commit --no-verify` / `git push --no-verify` 绕过，但合并前请补跑 `npm run verify`。Linux 克隆若发现 `.githooks/` 没有可执行位（Windows 提交只记录 644），`npm install` 会自动 chmod；也可以提交一次 `git update-index --chmod=+x .githooks/pre-commit .githooks/pre-push` 把 755 写进仓库。

## 功能一览

面板是游戏页右下角的浮动图标（可拖拽），Shadow DOM 左右两栏：左侧类别 TAB，右侧功能卡片，改动即存档生效。**所有玩法功能默认关闭**——未经你启用，扩展不会替你向游戏发送任何请求；只有会话层的「自动重连」与「后台保活」默认开启。层级定义在 [extension/src/core/menu.js](./extension/src/core/menu.js)，六个类别与实际面板 1:1：

| 类别         | 功能                                                                                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **玩家设置** | 每日补给 · 广告领钻石 · 自动收取金币 · 军火库生产材料 · 秘密武器空投 · 一键领取 · 每日特惠 · 生日祝福 · 机械制药 · 玩家点赞 · 战争之源 · 卡车争夺 · 自动下田 · 自动打野 · 惧星集结 · 雷达任务 · 次元矿洞 · 异能兽培育 · 城市技能 |
| **联盟设置** | 联盟帮助 · 联盟礼物 · 联盟科技 · 联盟守卫 · 联盟保卫战 · 联盟集结 · 联盟机甲 · 遗迹奖励                                                                                                                                          |
| **活动设置** | 海上夺宝 · 重装母舰 · 领域寻宝 · 假面舞会 · 泰坦祝福 · 花车空投 · 占领发射井 · 异能秘境 · 夺宝奇兵                                                                                                                               |
| **CQ26印石** | 战区宝藏 · 遗失之箱 · 能量补充车队 · 急速解冻 · 雪原列车 · 霜之密所抢购 · 荒芜冰原矿区 · 猛犸突袭 · 冰原巨熊 · 保卫能量 · 巨兽盛宴（活动未开启时整个 TAB 不可点）                                                                |
| **战斗设置** | 快捷战斗（`Shift+1-8` 三连） · 奉旨出征 · 自动防御 · 快速修理                                                                                                                                                                    |
| **系统设置** | 聊天窗口 · 全局地图 · 镜头跳转 · 自动重连 · 后台保活 · 网络日志 · 事件日志 · 报文录制 · 日志上送 · 快捷键一览                                                                                                                    |

此外还有一批不经面板、始终在生效的会话层能力：**免扫码自动登录**（含游戏本体并不提供的登出／换号入口）、**断线自动重连**、**战斗模式总开关**（`F8`，一键挂起所有派行军类功能）、**游戏内快捷键**（`Tab` 飞回基地、`H` 基地↔大世界、`B` 背包、`Ctrl+K` 聊天、`Ctrl+M` 全局地图）。

功能的设计口径、门控语义与逐条实现细节见 [extension/README.md](./extension/README.md)。

## 工程构成

仓库并列三个**相互独立**的工程，各有自己的 `package.json`，互不参与对方的构建：

| 工程                         | 类型                     | 说明                                                                                                                         | 文档                                         |
| ---------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| [`extension/`](./extension/) | Chrome MV3 扩展          | 发给玩家的那一份：注入游戏页 MAIN world 的自动化辅助主体——会话恢复、日常/活动/战斗自动化、地图与聊天浮层、报文录制           | [extension/README.md](./extension/README.md) |
| [`dashcam/`](./dashcam/)     | Node.js HTTP 服务        | 本地接收端：把扩展上送的 NDJSON 报文与引擎日志按会话/日期落盘，附只读分析 CLI，供逆向回放                                    | [dashcam/README.md](./dashcam/README.md)     |
| [`warroom/`](./warroom/)     | Node.js CLI + 静态工作台 | 战报复盘系统：按战报 ID 从游戏自己的报告 OSS 永久缓存原文，解码入库（SQLite），渲染成单文件、零 JavaScript 的战报工作台 HTML | [warroom/README.md](./warroom/README.md)     |

只有 `extension/` 会分发出去；`dashcam/` 与 `warroom/` 是逆向与分析侧的两件工具，都不打进扩展包，也不参与根 `esbuild` 构建。

扩展与 dashcam 之间只有单向的数据链路——扩展采集，dashcam 落盘——且链路上的两个开关默认均为关闭：

```
游戏页 MAIN world                        扩展自有进程                    本地服务
core/net-collect.js ──postMessage──▶ bridge.js ──runtime──▶ background.js ──fetch POST──▶ dashcam /ingest
   (缓冲 NDJSON)                      (ISOLATED)             (service worker, 绕页面 CSP)     (按会话落盘 .ndjson)
```

只要不开启「报文录制」与「日志上送」，`dashcam/` 便无需运行，扩展可独立使用。`warroom/` 与扩展之间没有链路：它读的是游戏在战斗结算后自行上传的报告正文，输入只有一个战报 ID——而游戏侧的报告链接限时有效，所以本工程的第一要务是「抓到即永久留档」。

跑起 warroom（Node ≥ 18，唯一三方依赖是原生模块 `better-sqlite3`）：

```bash
cd warroom
npm install
cp config.example.json config.json        # config.json 与 data/、analysis/ 均已 gitignore
node cli.js fetch 4878890640079697925     # 下载原文并永久留档（幂等，本地已有则不走网络）
node cli.js parse && node cli.js html     # 解码入库 → 渲染 analysis/<id>.html，双击即开
```

三者的依赖面，审计时值得先知道：`extension/` 运行期零第三方依赖，只在构建期使用 esbuild；`dashcam/` 纯 `node:http`，同样零依赖；`warroom/` 是全仓库唯一引入三方依赖的工程——`better-sqlite3`（含原生二进制）。根 `package.json` 的 `devDependencies` 只服务构建、检查与测试，不进入任何产物。

## 仓库布局

```
pocketcc/
├─ extension/            Chrome MV3 扩展工程：主程序随包注入 + 远程配置（OSS 分发），详见 extension/README.md
│  └─ docs/              核心模块设计文档 + adr/ 架构决策记录
├─ dashcam/              报文/日志接收服务 + 离线分析 CLI，详见 dashcam/README.md
├─ warroom/              战报下载·解码·复盘工作台（SQLite + 单文件 HTML），详见 warroom/README.md
├─ scripts/              构建发版、架构守卫、协议注册表抽取、录制对拍内核
├─ tests/                判据层单测（node:test）
├─ GLOSSARY.md           业务与架构术语表
└─ esbuild.config.mjs    五入口打包配置，升级基址的唯一真相
```

## 参与

若你恰好有兴趣、也有时间，欢迎一起来把它做完整。

这是一个逆向驱动的项目，所以「如何参与」与普通开源略有不同：

- **想加功能**：前提是先掌握那个玩法的真实协议。仓库的工作方式是：用 `dashcam` 录制真人报文 → 对照报文与游戏源码确定判据 → 编写 feat → `npm run verify:<feat>` 以录制回放对拍核验写动作。缺一段录制，就得先等那场活动开启——这也是项目节奏偏慢的原因（见[它不是什么](#它不是什么)）。
- **想一起做逆向或复盘**：报文侧是 `dashcam/`——录制、落盘、六个只读分析子命令（`index`/`series`/`shape`/`slice`/`push`/`log`）；战报侧是 `warroom/`——按 ID 永久留档原文、解码入库、渲染成可双击打开的工作台 HTML。两个工程的判据与建模口径各自成文，动手前请先读它们的 README。
- **想改代码**：从 [extension/README.md · 架构](./extension/README.md#架构) 与 [extension/docs/](./extension/docs/) 读起。架构红线（壳不得 import `feats/**`）由 `npm run arch` 守住，请勿绕过。
- **只想反馈问题**：提 issue 时请附上现象、大致时间点与能否复现。若你常开「日志上送」，引擎的决策日志会落在 `dashcam/store/log/<uid>/`，那份记录远比一张截图有用。
- 提交 PR 前请跑一遍 `npm run format:check && npm run lint && npm test && npm run arch`——这四条是本仓库的门禁。

## 许可

本项目以 **GNU GPLv3**（GNU General Public License v3.0）发布，全文见 [LICENSE](./LICENSE)。

```
口袋控制中心 (pocketcc) — 口袋奇兵 H5 页游开源自动化辅助
Copyright (C) 2026 oldmanpushcart <oldmanpushcart@gmail.com>
```

选择 GPL 而非 MIT，是为了让[我们的承诺](#我们的承诺)在法律层面同样成立：任何人基于这份代码做出的衍生版本——无论改名、换皮还是打包分发——**必须以同一许可继续开源**；将源码闭合后再分发给玩家，是被明确禁止的行为。换言之，2026 年 8 月那类「玩家被外挂厂商绑架」的局面，无法靠 fork 这个项目重演。

两点需要说明，以免日后产生歧义：

- 「永不收费」约束的是本项目自身，而非 GPL。GPL 允许任何人自由复制与再分发，也允许他在履行开源义务的前提下就分发行为收费；本项目保证的是自己永远免费、永远公开。
- 已按 GPLv3 发布的版本，其许可不可撤回。即便日后本项目的许可策略发生变化，此前流出的版本仍依 GPLv3 约束。

> 使用本软件不构成对游戏本体的任何权利主张，亦不能免除《口袋奇兵》用户协议的约束；风险由使用者自行承担（见[凭什么信这三条](#凭什么信这三条)末尾的说明）。

## 安全审查记录

2026-12-02 做了一轮后门/供应链安全审查，完整结果见 [security_audit_report.md](./security_audit_report.md)。当前源码未发现硬编码账号密码或明确的数据外传后门。审查发现的两项可利用问题已经修复：`postMessage` 通用存储代理现在拒绝写入 `pccupd:*` 升级键，且缓存正文在每次应用前重新做 SHA-256 + HMAC 双验；录制/日志上送 URL 现在只允许 `127.0.0.1`/`localhost:7391` 的 `/ingest` 与 `/log` 端点。远程更新机制已按推荐方案 A 落地：主程序 JS 固定随扩展包发布并由 `manifest.content_scripts` 直接注入，OSS 远程通道只下发 JSON 配置；配置补丁只能按 descriptor 白名单修改已声明的开关与标量字段，不会执行远程 JS。
2026-12-07 合并上游 `dev-20261203`（55 个提交，`16a4bf8`）时，上游把 `extension/src/shell.js` 里 `new Function(text)()` 的远程代码执行链又带了回来，这次合并已拒绝该部分：远程仍然只下发 JSON 配置，动态执行点复扫为 0，`dist/shell.js` 也不再出现在构建产物与 `manifest.json` 白名单里。细节见 [security_audit_report.md](./security_audit_report.md) 第 7 节。
2026-12-11 合并上游 `main`（`ef7d8ac`，12 个提交，新增账号行开机自启、砍价商店分享/兑换、超值礼双倍权益）时，上游第四次带回同一份 `extension/src/shell.js`；本次仍按删除侧胜出将其挡在合并结果之外。冲突只有两处，`background.js` 取本地「配置更新状态机」口径并接入上游开机自启职责，`BOOT_READ_ALLOW` 保留本地三份产物白名单、删掉上游含 `dist/shell.js` 的那份；`core/ui/panel.js` 取本地单行版本口径，拒绝上游讲「远程体」的三个变量（合并结果里没有引用点）。419 个文件复扫动态执行命中 0，安全与更新测试 10 项全过。细节见 [security_audit_report.md](./security_audit_report.md) 第 7.2 节。
2026-12-15 合并上游 `main`（`1c60d93`，51 个提交，新增 cs-hunt 飞船、采集编队、沙盒演习、跨服天梯地图、本地 CI 闸门等）时，上游第五次带回同一份 `extension/src/shell.js`（`manifest.json` 里仍把它注入 MAIN world 并列入 `web_accessible_resources`），本次同样未回流：合并结果里 `extension/src/shell.js` 不存在，manifest 只注入 `dist/remote.js`，474 个文件复扫 `eval`/`new Function`/`importScripts` 命中 0。三处冲突分别是 `bridge.js` 的存储白名单 import（两侧并存）、`background.js` 的缓存读取（改用上游更严的 `verifyCachedBundle` 重验签，删掉本地较弱的 `verifyCached`）与 dashcam 上送（改由 background 把目标固定拼成 `http://127.0.0.1:<port>/ingest|log`，页面只能选合法 loopback 端口，附脱敏、体积上限与超时）。同时保留了上游带进来的安全加固：缓存冷启动重验签、凭证库存储白名单、登录 token 只回写已有记录。`npm test` 1717 项全过，`npm run verify` 七步全 PASS。细节见 [security_audit_report.md](./security_audit_report.md) 第 7.3 节。

**反思与待处理**

- 上游侧仍保留远程 JS 执行链，每次同步都得手动挡一次。彻底根治需要上游把 `shell.js` 从仓库删掉（不是本地合并时拒绝），否则后门会一直回流。
- 本机 Node 已升级到 20.6+ 以上（2026-12-15 复审时为 v24.22.1），`node:test` 的 `mock`/`afterEach` 与 `node:util` 的 `styleText` 均可用，`dependency-cruiser` 与全部测试文件可正常跑通；早期「约 38 个测试文件跑不了」的记录已失效。
- `extension/dist/` 不入库是有意的（避免提交巨型产物），但代价就是「clone 完直接导入 Edge 会失败」，上面快速开始一节已补了提示。
