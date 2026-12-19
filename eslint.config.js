import js from '@eslint/js';
import globals from 'globals';
import prettier from 'eslint-config-prettier/flat';
import sonarjs from 'eslint-plugin-sonarjs';

export default [
  {
    ignores: [
      'node_modules/**',
      'extension/dist/**',
      // extension 的分发出口（minified 壳 + 待上传件，非源码；dev 不出包）
      'extension/out/**',
      'dashcam/store/**',
      'references/**',
      '.qoder/**',
      // 非交付物、独立工程边界，从产品门禁中显式排除（降噪，与 .prettierignore 对齐）：
      //   warroom/        —— 独立 Node 分析子工程（自带 package.json + node_modules），各有工具链；
      //   .reviewtmp/     —— 本地评审/迁移草稿目录（已 .gitignore），内容多为产物快照与一次性脚本。
      //   .replaytmp/     —— 本地仿真/对拍草稿目录（已 .gitignore），Node 一次性脚本不适用浏览器 globals。
      //   .tools/         —— 本地逆向取证目录（游戏 bundle 转储等，数十 MB 单行文件），非交付物，扫入只会 OOM 与刷噪声。
      'warroom/**',
      '.reviewtmp/**',
      '.replaytmp/**',
      //   mobile/android/ —— 手机壳的 Gradle 工程与生成资产（assets 由 mobile/scripts/build.mjs 产出）。
      'mobile/android/**',
      '.tools/**',
    ],
  },
  js.configs.recommended,

  // ---- 全仓规则调校（对应 pocketcc 既有工程约定）----
  {
    rules: {
      // 错误处理采用刻意的「吞异常降级」风格（扩展与 dashcam 均是），允许空 catch 块
      'no-empty': ['error', { allowEmptyCatch: true }],
      // 协议解析层故意使用 \x00/\x1e/\x1f 等控制字符作分隔符（chat-window.js、dashcam server）
      'no-control-regex': 'off',
      // 存量代码降噪：这两类先降为警告，增量代码逐步清零；`_` 前缀参数表示契约需要但本实现故意不用
      'no-unused-vars': [
        'warn',
        { args: 'after-used', caughtErrors: 'none', argsIgnorePattern: '^_' },
      ],
      'no-useless-assignment': 'warn',
    },
  },

  // ---- 扩展侧：content/bridge 跑浏览器 MAIN+ISOLATED world，background 跑 MV3 service worker ----
  // __require / cc / CryptoJS 是游戏 bundle 注入 MAIN world 的全局符号（core/game.js、game-api.js、auto-login.js 裸用）
  {
    files: ['extension/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        __require: 'readonly',
        cc: 'readonly',
        CryptoJS: 'readonly',
        // 构建期 define 注入的常量（版本与升级通道口径统一收口在 core/update.js，实例命名口径收口在 core/constants.js）
        __PCC_VERSION__: 'readonly',
        __PCC_CHANNEL__: 'readonly',
        __OSS_BASE__: 'readonly',
        // 验签公钥覆盖位（core/update-keys.js 读；生产不注入，单测靠它注入临时密钥对）
        __UPDATE_PUBKEY__: 'readonly',
        // dev 调试探针编译期闸门（remote.entry.js / core/devtools.js 引用，release 构建为 false）
        __DEVTOOLS__: 'readonly',
      },
    },
    rules: {
      // 允许 == null 惯用判空，其余要求严格相等
      eqeqeq: ['warn', 'smart'],
    },
  },

  // ---- 手机壳：页面世界 bridge shim（浏览器环境 + 构建期 define 注入的通道/版本）----
  // __require 是游戏 bundle 注入 MAIN world 的全局符号（mobile-ui.js 用它探 UIManager 登录面板）
  {
    files: ['mobile/js/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        __PCC_CHANNEL__: 'readonly',
        __PCC_VERSION__: 'readonly',
        __require: 'readonly',
      },
    },
  },

  // ---- Node 侧：dashcam 服务（ESM）与构建脚本 ----
  {
    files: [
      'dashcam/**/*.js',
      'esbuild.config.mjs',
      'scripts/**/*.mjs',
      'mobile/scripts/**/*.mjs',
      'tools/**/*.mjs',
      'skills/**/*.mjs',
    ],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  // ---- 玩法层架构红线：禁止直接摸 window.pocketcc.*（绕过 dependency-cruiser 依赖图的影子总线）----
  // net/event/chat 一律走 reactor ctx（ctx.net/ctx.event/ctx.chat）或 import { netApi/chatApi } from core；
  // 其余跨玩法能力下沉 core。window.pocketccAntiThrottle 是另一个全局（反节流句柄），属性名不同故不受限。
  {
    files: ['extension/src/feats/**/*.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'MemberExpression[object.name="window"][property.name="pocketcc"], MemberExpression[object.name="globalThis"][property.name="pocketcc"]',
          message:
            '玩法层禁止直接摸 window.pocketcc.*（影子依赖，dep-cruiser 看不见）：net/event/chat 走 reactor ctx 或 import { netApi/eventApi/chatApi } from core，其余能力下沉 core。',
        },
      ],
    },
  },

  // ---- core 层同一条红线：总线 window.pocketcc.* 在 core 内只允许一种用法——「写入方把自己直接赋值上去」----
  // 原先 core 内部有 11 处函数体内 `window.pocketcc && window.pocketcc.net|event|netCollect` 的懒取（跨模块影子依赖，
  // dep-cruiser 看不见装配顺序）。其中 10 处已改走 netApi/eventApi/netCollectApi（net-collect.js 新增了后者的同位赋值），
  // `export let` 是 live binding、赋值与总线挂装同一行发生，时序等价；no-circular 门禁实测 0 违规。
  // 唯一保留的例外在 game-api.js（ACL 防腐层不得反向依赖 net，见 acl-not-depend-on-domain-or-net），已就地 eslint-disable 注明来源。
  // 不用整文件 ignores 豁免挂载方（那样会连带放过它们读别人的键）：选择器只锚定三层 `window.pocketcc.<键>`，
  //   并用 :not(AssignmentExpression > MemberExpression) 只放行「直接作为赋值左值」的那一个节点——
  //   `window.pocketcc.net = api` 合法；`x = window.pocketcc.net`、`window.pocketcc.net.install()`、
  //   `window.pocketcc.game.foo = 1`（先读再改）均因而不是赋值左值而报错。
  // 两个已知边界（与 feats 块同等强度，靠代码审查而不是选择器兼容）：计算访问 `window['pocketcc']['net']`
  //   不匹配字面属性选择器；两层裸读写 `window.pocketcc = window.pocketcc || {}`（总线本体建拆）不在覆盖范围内。
  {
    files: ['extension/src/core/**/*.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'MemberExpression[object.object.name="window"][object.property.name="pocketcc"]:not(AssignmentExpression > MemberExpression), MemberExpression[object.object.name="globalThis"][object.property.name="pocketcc"]:not(AssignmentExpression > MemberExpression)',
          message:
            'core 内摸 window.pocketcc.* 只允许「直接给自己的总线键赋值」挂载；读取或深层改写一律禁止（影子依赖，dep-cruiser 看不见）：请用 import { netApi/eventApi/chatApi/netCollectApi }。',
        },
      ],
    },
  },

  // ---- sonarjs 精选：只取对单人项目信噪比高的几条，覆盖重复/坏味道（不取整套 recommended：长函数密集易刷屏）----
  {
    files: ['extension/**/*.js', 'dashcam/**/*.js'],
    plugins: { sonarjs },
    rules: {
      'sonarjs/no-identical-functions': 'warn', // 函数体相同→该抽公共
      'sonarjs/no-duplicate-string': ['warn', { threshold: 4 }], // 同字面量≥4次→该提取常量
      'sonarjs/prefer-immediate-return': 'warn',
      // no-inverted-boolean-check 不启用：!(a<b)↔a>=b 属纯风格偏好，非质量问题，开启会刷 ~24 条噪声淹没信号
    },
  },

  // ---- CommonJS 脚本（*.cjs）一律 Node 环境 ----
  {
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },

  // ---- devtools 浏览器控制台探针（tools/*.devtools.js）：手工贴进游戏页 console 执行的诊断脚本 ----
  // cc 是游戏 bundle 注入 MAIN world 的全局符号（与 extension 段同一约定）；
  // copy 是 DevTools 内置命令（探针用它把结果直接放进剪贴板），浏览器全局表里没有它。
  {
    files: ['tools/*.devtools.js'],
    languageOptions: {
      globals: { ...globals.browser, cc: 'readonly', copy: 'readonly' },
    },
  },

  // ---- tests：node:test 单测（驱动 extension/src 纯逻辑原语），跑在 Node ESM 环境 ----
  {
    files: ['tests/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  // ---- 必须居末：关闭与 Prettier 格式化冲突的风格规则（本仓自设规则均为防错类，不受影响）----
  prettier,
];
