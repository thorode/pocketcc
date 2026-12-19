package com.pocketcc.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.util.Locale

/**
 * 游戏页宿主：加载 H5 游戏，并按扩展 manifest 的注入时序放入四份脚本。
 *
 * 注入时序与扩展 content_scripts 一一对应：
 *   document_start → pcc/anti-throttle.js（先于游戏脚本挂节流补丁）
 *   document_start → pcc/bridge-mobile.js（替代 ISOLATED 世界的 bridge.js）
 *   document_start → pcc/mobile-ui.js（大屏/高 DPR 主面板等比缩放）
 *   document_idle  → pcc/remote.js（固定随 APK 发布的主程序，远程只更新 JSON 配置）
 *
 * 顺序固定：bridge 必须先于主程序就绪，否则 remote-config 请求无人应答。
 * 资产由 mobile/scripts/build.mjs 生成，缺失时直接报错而不是静默跑一个无功能的页面。
 */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private lateinit var webView: WebView
    private lateinit var bridge: PccBridge
    private lateinit var chromeClient: PccWebChromeClient

    /** 游戏静态资源本地缓存：哈希命名的同源静态资源 cache-first（见 PccWebCache）。 */
    private lateinit var webCache: PccWebCache

    /** 四份壳产物在启动时一次读入，渲染进程重建时直接复用，避免二次 I/O。 */
    private lateinit var mainText: String
    private lateinit var antiThrottleText: String
    private lateinit var bridgeText: String
    private lateinit var mobileUiText: String

    /** 老 WebView 不支持 document_start API 时的退化脚本，改在 onPageStarted 注入。 */
    private val documentStartFallback = mutableListOf<String>()

    /** 复用预热实例后待清的历史：游戏页首次提交时清掉预热空页，防返回键回退到 file://。 */
    private var warmHistoryPending = false

    /** 返回键收窗请求的代次：超时兜底与迟到的回执据此作废，避免同一次按键被处理两遍。 */
    private var backGen = 0

    /** 网络/HTTP 错误时盖在 WebView 上的原生重试页；null 表示正常游戏页。 */
    private var errorView: View? = null

    /** 快捷方式先到、游戏页后加载时的待办动作；onPageFinished 后消费。 */
    private var pendingShortcutAction: String? = null

    /** 登录页中央的「口袋控制中心」按钮；登录页显示，进主城/浮层挂上后收起。 */
    private var credentialFab: View? = null

    /** 当前打开的原生动作菜单；重复触发（图标长按与宿主兜底同时命中）时先关旧的再弹。 */
    private var appMenu: AlertDialog? = null

    /** 返回键走到退出分支时的确认对话框；进程退出/取消后置空。 */
    private var exitDialog: AlertDialog? = null

    /** 「仅停挂机」后置位：回前台时恢复前台服务，避免下次退后台失去保活。 */
    private var keepAliveSuspended = false

    /** 长按兜底：本次按压是否还在等待（抬起/拖动/多指即取消）。 */
    private var lpArmed = false

    /** 长按兜底的代次：取消时自增，已排队的 postDelayed 回调比对代次后自动作废。 */
    private var lpGen = 0

    /** 长按兜底的按下点（px）。 */
    private var lpDownX = 0f
    private var lpDownY = 0f

    /** 长按兜底的允许位移（px）：约 16dp，超过当作拖动/缩放，不弹菜单。 */
    private val lpSlop: Float by lazy { 16 * resources.displayMetrics.density }

    /** 当前凭证对话框；文件选择返回时靠它接结果。 */
    private var credentials: PccCredentials? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        PccPerf.mark("onCreate")

        // 长挂机场景：前台可见时阻止系统熄屏；退到后台后由前台服务与 WakeLock 接管。
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // 刘海/挖孔机型：旧系统不让游戏与面板铺进不可用区域；
        // Android 15+（targetSdk 35）系统强制按 ALWAYS 解释，由 edge-to-edge 规则接管
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_NEVER
            }
        }

        root = FrameLayout(this)
        setContentView(root)
        enableImmersiveMode()

        mainText = readAsset("pcc/remote.js")
        antiThrottleText = readAsset("pcc/anti-throttle.js")
        bridgeText = readAsset("pcc/bridge-mobile.js")
        mobileUiText = readAsset("pcc/mobile-ui.js")
        PccPerf.mark("assets:loaded")
        webCache = PccWebCache(applicationContext)

        createWebView()
        requestNotificationPermissionIfNeeded()
        // 电池优化白名单：首启延迟引导（系统对话框），避免部分 ROM 深度休眠冻结挂机会话。
        webView.postDelayed({ requestIgnoreBatteryOptimizationsIfNeeded() }, 2_000L)
        // 旋转等配置变化由 manifest 的 configChanges 吃掉；savedInstanceState != null 时不重放快捷动作。
        if (savedInstanceState == null) handleShortcutIntent(intent)
        KeepAliveService.start(this)
    }

    override fun onResume() {
        super.onResume()
        if (::webView.isInitialized) PccPerf.mark("resume:progress=${webView.progress}")
        enableImmersiveMode()
        // 「仅停挂机」停过服务：回前台继续玩时恢复，否则下次退后台就没有保活（服务只在 onCreate 启动）
        if (keepAliveSuspended) {
            keepAliveSuspended = false
            KeepAliveService.start(this)
        }
        // 页面已就绪时回前台补一次自动检查；首次启动由 onPageFinished 触发，节流在 PccUpdater 内部。
        if (::webView.isInitialized && webView.progress >= 100) PccUpdater.autoCheck(this)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        // 弹窗、权限框、下拉通知栏等结束后焦点回来时，系统栏会重新出现，再次隐藏
        if (hasFocus) enableImmersiveMode()
    }

    /**
     * 游戏沉浸全屏：隐藏状态栏与导航栏（覆盖 Android 15 强制 edge-to-edge 后露出的三键/手势导航栏），
     * 边缘滑动时系统栏临时浮出、停止操作后自动收起；返回键与侧滑返回不受影响。
     */
    private fun enableImmersiveMode() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior =
            WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        controller.hide(WindowInsetsCompat.Type.systemBars())
    }

    /**
     * 建立 WebView 与四份注入脚本。渲染进程崩溃恢复也走这里，
     * 因此所有一次性状态（fallback 列表、凭证对话框）都在这里重置。
     */
    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView() {
        // 冷启动优先领取 Application 阶段预热好的实例；渲染进程崩溃重建时池子已空，正常 new
        val warmView = PccWarmup.take(this)
        val wv = warmView ?: WebView(this)
        webView = wv
        PccPerf.mark(if (warmView != null) "warm:hit" else "warm:miss")
        bridge = PccBridge(this, wv)
        chromeClient = PccWebChromeClient(this)
        wv.webChromeClient = chromeClient
        wv.addJavascriptInterface(bridge, "__pccNative")

        wv.layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        root.addView(wv, 0)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // 游戏音效：WebView 默认要求用户手势解锁音频，宿主对自有脚本放行
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        wv.webViewClient = createWebViewClient()
        // 挂机场景：渲染进程保持「重要」优先级，降低后台被 LMK 回收的概率（恢复一次要整页重载）；
        // waivedWhenNotVisible=false 表示不可见时也不降级——后台仍需 anti-throttle 喂帧。
        wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)

        documentStartFallback.clear()
        injectAtDocumentStart(wv, antiThrottleText)
        injectAtDocumentStart(wv, bridgeText)
        injectAtDocumentStart(wv, mobileUiText)
        WebViewCompat.getCurrentWebViewPackage(this)?.let {
            PccPerf.mark("webview:${it.packageName}@${it.versionName}")
        }
        PccPerf.mark("webview:created")
        wv.loadUrl(GAME_URL)
        // 历史里还挂着预热空页：等游戏页真正提交后再清（由 onPageFinished 消费）
        warmHistoryPending = warmView != null
        PccPerf.mark("load:start")
    }

    /** @return 当前 WebView 的客户端；拆成方法便于渲染进程重建时复用同一套错误/跳转策略 */
    private fun createWebViewClient(): WebViewClient = object : WebViewClient() {
        // 哈希命名的同源静态资源走本地缓存（PccWebCache），其余请求返回 null 交还 WebView
        override fun shouldInterceptRequest(
            view: WebView,
            request: WebResourceRequest,
        ): WebResourceResponse? = webCache.intercept(request)

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            PccPerf.mark("page:started:$url")
            removeErrorView()
            // 新文档开始：浮层随旧页面卸载，先解除长按兜底的抑制；
            // 新页面 mobile-ui.js 找到 host 后会重新上报 true。
            bridge.resetUiReady()
            // 登录页中央按钮由 onPageFinished 读 token 后重新决定；过渡期先收起，避免闪现在错误页面。
            hideCredentialFab()
            // 退化路径也要限定在游戏域：外部页面不能跑 pocketcc 的注入脚本。
            if (url.startsWith(GAME_ORIGIN)) {
                for (script in documentStartFallback) view.evaluateJavascript(script, null)
            }
        }

        override fun onPageFinished(view: WebView, url: String) {
            // 预热实例的历史清理：只在游戏页提交后做一次（此刻预热空页条目可安全丢弃，
            // 否则返回键的 goBack 会从游戏页回退到 file:// 空页）
            if (warmHistoryPending && url.startsWith(GAME_ORIGIN)) {
                warmHistoryPending = false
                view.clearHistory()
            }
            PccPerf.mark("page:finished:progress=${view.progress}")
            // 资源仍在陆续加载：4s 后汇总缓存命中/落盘，覆盖整页（PccWebCache 汇总后自清零）
            if (url.startsWith(GAME_ORIGIN)) {
                view.postDelayed({ webCache.logSummary() }, 4_000L)
            }
            // 错误页期间不注入壳，避免远程体在错误上下文里挂载 UI。
            if (errorView == null && url.startsWith(GAME_ORIGIN)) {
                view.evaluateJavascript(mainText, null)
                PccPerf.mark("main:injected")
                maybeRunPendingShortcut()
                // 页面就绪后再做 APK 自动检查，避免启动瞬间弹窗打断登录。
                PccUpdater.autoCheck(this@MainActivity)
            }
        }

        override fun shouldOverrideUrlLoading(
            view: WebView,
            request: WebResourceRequest,
        ): Boolean = handleNavigation(request)

        override fun onReceivedError(
            view: WebView,
            request: WebResourceRequest,
            error: WebResourceError,
        ) {
            if (request.isForMainFrame) {
                showError("网络连接失败", "无法打开游戏页：${error.description}\n请检查网络后重试。")
            }
        }

        override fun onReceivedHttpError(
            view: WebView,
            request: WebResourceRequest,
            errorResponse: WebResourceResponse,
        ) {
            if (request.isForMainFrame && errorResponse.statusCode >= 400) {
                val reason = errorResponse.reasonPhrase ?: "请求失败"
                showError("服务器返回错误", "HTTP ${errorResponse.statusCode}：$reason")
            }
        }

        override fun onRenderProcessGone(
            view: WebView,
            detail: RenderProcessGoneDetail,
        ): Boolean {
            if (view !== webView) return true
            recoverFromRenderer(view, detail)
            return true
        }
    }

    /**
     * 外部登录 / 深链分流：
     * - 游戏域导航留在 WebView；
     * - 其它 http(s) 外链交给系统浏览器；
     * - weixin://、mqq://、alipays://、intent:// 等交给对应 App；
     * - about/blob/data/javascript 交还 WebView，file: 直接拦截。
     * @param request 导航请求
     * @return true 表示已由宿主处理，WebView 不再导航
     */
    private fun handleNavigation(request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return false
        val uri = request.url ?: return false
        val scheme = uri.scheme?.lowercase(Locale.US) ?: return false
        if (scheme == "http" || scheme == "https") {
            val host = uri.host?.lowercase(Locale.US) ?: return false
            if (host == "warh5.rivergame.net" || host.endsWith(".rivergame.net")) return false
            return openExternal(uri)
        }
        if (scheme == "about" || scheme == "blob" || scheme == "data" || scheme == "javascript") {
            return false
        }
        if (scheme == "file") {
            toast("已阻止本地文件访问")
            return true
        }
        return openExternal(uri)
    }

    /**
     * 用系统 Intent 打开外部链接；QQ/微信等 scheme 没有对应 App 时给出提示而不是静默失败。
     * @param uri 目标 URI
     * @return 恒为 true：调用方已决定不再交给 WebView
     */
    private fun openExternal(uri: Uri): Boolean {
        val intent = try {
            if (uri.scheme?.equals("intent", ignoreCase = true) == true) {
                Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
            } else {
                Intent(Intent.ACTION_VIEW, uri)
            }
        } catch (e: Exception) {
            null
        }
        if (intent == null) {
            toast("无法打开链接")
            return true
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            // intent:// 可带浏览器兜底地址（Chrome 的 browser_fallback_url 约定）
            val fallback = intent.getStringExtra("browser_fallback_url")
            if (!fallback.isNullOrBlank()) {
                try {
                    startActivity(
                        Intent(Intent.ACTION_VIEW, Uri.parse(fallback))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                    return true
                } catch (ignored: Exception) {
                    // 落到下方统一提示
                }
            }
            toast("未安装可打开此链接的应用")
            true
        } catch (e: Exception) {
            toast("打开链接失败")
            true
        }
    }

    /**
     * 网络/HTTP 错误时显示原生错误页。只在主框架错误时调用，避免子资源失败也糊住游戏。
     * @param title 标题
     * @param message 明细
     * @param actionText 按钮文案（默认为重试）
     * @param onAction 按钮动作（默认为重新加载当前页）
     */
    private fun showError(
        title: String,
        message: String,
        actionText: String = "重试",
        onAction: () -> Unit = { retryGamePage() },
    ) {
        PccPerf.mark("error:show:$title")
        removeErrorView()
        hideCredentialFab()
        val density = resources.displayMetrics.density
        val pad = (32 * density).toInt()
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.rgb(18, 22, 31))
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }
        box.addView(
            TextView(this).apply {
                text = title
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
                gravity = Gravity.CENTER
            },
        )
        box.addView(
            TextView(this).apply {
                text = message
                setTextColor(Color.rgb(191, 211, 232))
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                gravity = Gravity.CENTER
                setPadding(0, (12 * density).toInt(), 0, 0)
            },
        )
        box.addView(
            Button(this).apply {
                text = actionText
                setOnClickListener { onAction() }
            },
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = (24 * density).toInt() },
        )
        // 恢复次数超限时 WebView 已销毁，visibility 操作按 no-op 处理
        if (::webView.isInitialized) runCatching { webView.visibility = View.INVISIBLE }
        root.addView(box)
        errorView = box
    }

    /** 关闭错误页并恢复 WebView 可见。 */
    private fun removeErrorView() {
        errorView?.let { root.removeView(it) }
        errorView = null
        if (::webView.isInitialized) runCatching { webView.visibility = View.VISIBLE }
    }

    /** 原生短提示；错误页/快捷菜单共用。 */
    private fun toast(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    /** 重试当前游戏页；没有 URL 时回到已知入口。 */
    private fun retryGamePage() {
        val target = webView.url
        removeErrorView()
        if (target.isNullOrBlank()) webView.loadUrl(GAME_URL) else webView.reload()
    }

    /**
     * 渲染进程崩溃/被系统回收：旧 WebView 已不可用，必须移出视图树并重建。
     * 重建受 [PccPerf.allowRendererRecovery] 限流：10 分钟内最多 3 次自动恢复，
     * 超限转错误页引导用户重启，避免崩溃循环持续烧电/烧流量。
     * 重建后 pendingShortcutAction 仍保留，页面加载完成即可继续执行长按菜单动作。
     */
    private fun recoverFromRenderer(view: WebView, detail: RenderProcessGoneDetail) {
        PccPerf.mark("renderer:recovered:crash=${detail.didCrash()}")
        credentials?.dispose()
        credentials = null
        removeErrorView()
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
        chromeClient.dispose()
        documentStartFallback.clear()
        if (!PccPerf.allowRendererRecovery()) {
            PccPerf.mark("renderer:recovery:blocked")
            showError(
                "页面渲染进程反复异常",
                "10 分钟内已自动恢复 3 次，为防止崩溃循环已停止自动恢复。\n请点击下方按钮重启应用。",
                actionText = "重启应用",
            ) { restartApp() }
            return
        }
        toast(if (detail.didCrash()) "页面渲染进程崩溃，正在恢复" else "页面渲染进程被回收，正在恢复")
        createWebView()
    }

    /**
     * 超限错误页的「重启应用」：前台直接提交全新启动（CLEAR_TASK），随后结束当前进程，
     * AMS 发现进程已死后会以全新进程完成启动。
     * 不能用「先杀进程、再由 AlarmManager 的 PendingIntent 拉起 Activity」：
     * Android 10+ 的后台启动 Activity 限制（BAL）会直接 abort 闹钟发起的 launch（实测 API 35 复现）。
     */
    private fun restartApp() {
        val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        startActivity(intent)
        android.os.Process.killProcess(android.os.Process.myPid())
    }

    /**
     * 按 WebView 能力选择注入方式：支持 DOCUMENT_START_SCRIPT 时用官方 API，
     * 否则退化为 onPageStarted 注入（特性不支持时官方 API 会抛异常，不能直接调）。
     * @param view 目标 WebView
     * @param script 待注入脚本全文
     */
    private fun injectAtDocumentStart(view: WebView, script: String) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(view, script, setOf(GAME_ORIGIN))
        } else {
            documentStartFallback += script
        }
    }

    /**
     * 读取 App 内置脚本；缺失时提示重新同步资产（mobile/ 下 npm run build）。
     * @param path assets 内相对路径
     * @return 文件全文
     */
    private fun readAsset(path: String): String = try {
        assets.open(path).bufferedReader(Charsets.UTF_8).use { it.readText() }
    } catch (e: Exception) {
        Toast.makeText(this, "缺少 $path：先在 mobile/ 执行 npm run build", Toast.LENGTH_LONG).show()
        throw IllegalStateException("missing asset: $path", e)
    }

    /** Android 13+ 的前台服务通知需要运行时权限；拒绝也不阻塞服务，只失去通知栏可见性。 */
    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
    }

    /**
     * 首次启动引导加入「忽略电池优化」白名单（系统确认框）：部分 ROM 深度休眠会冻结后台进程，
     * 前台服务 + WakeLock 也抗不住。只在未授权且从未询问过时弹一次，拒绝后不再打扰。
     */
    private fun requestIgnoreBatteryOptimizationsIfNeeded() {
        val pm = getSystemService(PowerManager::class.java) ?: return
        if (pm.isIgnoringBatteryOptimizations(packageName)) return
        val sp = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        if (sp.getBoolean(KEY_BATTERY_OPT_ASKED, false)) return
        sp.edit().putBoolean(KEY_BATTERY_OPT_ASKED, true).apply()
        try {
            startActivity(
                Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:$packageName"),
                ),
            )
        } catch (e: Exception) {
            // 个别 ROM 未实现该设置页：静默跳过，前台服务 + WakeLock 仍按标准路径运行。
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_NOTIFICATIONS &&
            grantResults.firstOrNull() != PackageManager.PERMISSION_GRANTED
        ) {
            Toast.makeText(
                this,
                "未授予通知权限：前台服务仍在运行，但通知栏不会显示会话状态",
                Toast.LENGTH_LONG,
            ).show()
        }
    }

    /**
     * 原生动作菜单：与长按桌面图标的静态快捷方式（res/xml/shortcuts.xml）同一组动作。
     * 纯血鸿蒙 + 卓易通（安卓兼容层）没有 Android 桌面，静态快捷方式不会出现在任何
     * launcher 里，由浮层图标长按（PccBridge.openAppMenu → mobile-ui.js）在这里兜底。
     */
    fun showAppMenu() {
        if (isFinishing || isDestroyed) return
        appMenu?.dismiss()
        val labels = arrayOf(
            getString(R.string.shortcut_credentials_short),
            getString(R.string.shortcut_clear_login_short),
            getString(R.string.shortcut_export_dashcam_short),
            getString(R.string.shortcut_check_update_short),
        )
        appMenu = AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
            .setTitle(R.string.app_name)
            .setItems(labels) { _, which ->
                runShortcutAction(
                    when (which) {
                        0 -> ACTION_CREDENTIALS
                        1 -> ACTION_CLEAR_LOGIN
                        2 -> ACTION_EXPORT_DASHCAM
                        else -> ACTION_CHECK_UPDATE
                    },
                )
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /**
     * 快捷方式动作只记下来，等游戏页真正加载完成再执行；否则 localStorage 还停在 about:blank。
     * @param intent 启动 Intent（MAIN 动作会被忽略）
     */
    private fun handleShortcutIntent(intent: Intent?) {
        val action = intent?.action ?: return
        if (
            action == ACTION_CREDENTIALS || action == ACTION_CLEAR_LOGIN ||
            action == ACTION_EXPORT_DASHCAM || action == ACTION_CHECK_UPDATE
        ) {
            runShortcutAction(action)
        }
    }

    /**
     * 分发一个快捷动作：导出排障/检查更新不依赖 WebView 直接执行，
     * 凭证类等游戏页就绪后由 maybeRunPendingShortcut 执行。
     * @param action 动作常量（ACTION_*）
     */
    private fun runShortcutAction(action: String) {
        when (action) {
            // 导出 dashcam 只读应用私有目录 + MediaStore，不依赖游戏页，直接执 行。
            ACTION_EXPORT_DASHCAM -> PccDashcamExporter.export(this)
            // 检查更新走 oss 清单 + 系统安装器，同样不依赖 WebView。
            ACTION_CHECK_UPDATE -> PccUpdater.check(this)
            ACTION_CREDENTIALS, ACTION_CLEAR_LOGIN -> {
                pendingShortcutAction = action
                maybeRunPendingShortcut()
            }
        }
    }

    /** 游戏页已就绪时消费待办快捷动作；未就绪则等 onPageFinished 再试。 */
    private fun maybeRunPendingShortcut() {
        val action = pendingShortcutAction ?: return
        if (errorView != null) return
        val url = webView.url ?: return
        if (!url.startsWith(GAME_ORIGIN) || webView.progress < 100) return
        pendingShortcutAction = null
        credentials?.dispose()
        credentials = PccCredentials(this, webView, bridge, GAME_URL)
        when (action) {
            ACTION_CREDENTIALS -> credentials?.showMenu()
            ACTION_CLEAR_LOGIN -> credentials?.confirmClear()
        }
    }

    /**
     * 登录页中央入口：浮层只在主城挂载，登录页里用户没有图标可点，
     * 只靠长按手势太隐蔽；mobile-ui.js 的登录页探针上报进入/离开时，
     * 在这里显示/收起一个显式按钮，点开与长按同一组原生动作菜单。
     *
     * 视觉按原生按钮做：齿轮图标 + 主副标题 + 蓝色渐变 + 白色描边 + 涟漪反馈 + 阴影。
     * 旧的深色胶囊只有一行字，看起来像标签而不是可点的入口。
     */
    private fun showCredentialFab() {
        if (credentialFab != null || isFinishing || isDestroyed || errorView != null) return
        val d = resources.displayMetrics.density
        /** dp 转 px（只在本入口内使用） */
        fun dp(v: Int): Int = (v * d).toInt()

        val icon = ImageView(this).apply {
            setImageResource(R.drawable.ic_pcc_gear)
            scaleType = ImageView.ScaleType.CENTER_INSIDE
        }
        val title = TextView(this).apply {
            text = getString(R.string.app_name)
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.DEFAULT_BOLD
        }
        val subtitle = TextView(this).apply {
            text = getString(R.string.credential_fab_subtitle)
            setTextColor(Color.argb(210, 214, 233, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
        }
        val texts = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(
                title,
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ),
            )
            addView(
                subtitle,
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ),
            )
        }
        // 底色渐变 + 白色描边：与「文字标签」拉开视觉差
        val shape = GradientDrawable(
            GradientDrawable.Orientation.LEFT_RIGHT,
            intArrayOf(Color.rgb(58, 139, 253), Color.rgb(26, 90, 214)),
        ).apply {
            cornerRadius = 26 * d
            setStroke(dp(1).coerceAtLeast(1), Color.argb(90, 255, 255, 255))
        }
        // 涟漪盖在渐变之上做按压反馈（个别 ROM 关动画时仍有 elevation 阴影）
        val ripple = RippleDrawable(
            ColorStateList.valueOf(Color.argb(80, 255, 255, 255)),
            shape,
            null,
        )
        val btn = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(9), dp(18), dp(9))
            background = ripple
            elevation = 8 * d
            isClickable = true
            isFocusable = true
            contentDescription = getString(R.string.credential_fab_desc)
            setOnClickListener { showAppMenu() }
            addView(
                icon,
                LinearLayout.LayoutParams(dp(22), dp(22)).apply { rightMargin = dp(10) },
            )
            addView(
                texts,
                LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ),
            )
        }
        root.addView(
            btn,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ),
        )
        credentialFab = btn
    }

    /** 收起登录页中央入口（浮层挂上/页面切换/错误页/销毁）。 */
    private fun hideCredentialFab() {
        credentialFab?.let { root.removeView(it) }
        credentialFab = null
    }

    /**
     * PccBridge.notifyLoginPage 的宿主回调：登录页（账号面板 LoginWebAccountPanel 已出现
     * 且登录弹层未打开）显示中央按钮，开始登录/进入主城/切其他场景后收起（游戏内用图标长按入口）。
     * @param onLogin 是否在登录页
     */
    fun onLoginPageChanged(onLogin: Boolean) {
        PccPerf.mark("login:$onLogin")
        if (onLogin) showCredentialFab() else hideCredentialFab()
    }

    /**
     * PccBridge.notifyUiReady 的宿主回调：浮层图标挂上后收起中央按钮，
     * 避免游戏内挡住画面（游戏内用长按图标入口）。
     * @param ready 浮层是否已挂载
     */
    fun onUiReadyChanged(ready: Boolean) {
        PccPerf.mark("ui:ready=$ready")
        if (ready) hideCredentialFab()
    }

    /**
     * 长按兜底：登录页/加载中/无凭证时游戏内还没有浮层图标，「长按浮层图标」入口不可用。
     * 在宿主层再兜一层：长按屏幕任意处 [FALLBACK_LONG_PRESS_MS] 且位移 ≤ [lpSlop] 时
     * 弹原生动作菜单；浮层挂上后（PccBridge.uiReady）自动关闭，避免与游戏内长按操作打架。
     * 只观察不消费事件，游戏/输入框原有的触摸行为不受影响。
     */
    override fun dispatchTouchEvent(ev: MotionEvent): Boolean {
        if (!::bridge.isInitialized) return super.dispatchTouchEvent(ev)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                // 登录页中央按钮只属于登录首页：用户一旦开始操作（点手机/QQ/微信登录、
                // 协议链接甚至空白处）立即收起，不等 1.5s 的场景轮询；
                // QQ 登录走外部窗口，页面内探针探测不到，必须靠这道触摸兜底。
                if (!hideFabOnOutsideTouch(ev)) armFallbackLongPress(ev)
            }
            // 第二根手指落下 = 缩放/拖动地图，不接管
            MotionEvent.ACTION_POINTER_DOWN -> cancelFallbackLongPress()
            MotionEvent.ACTION_MOVE -> {
                val moved = Math.hypot(
                    (ev.x - lpDownX).toDouble(),
                    (ev.y - lpDownY).toDouble(),
                )
                if (lpArmed && moved > lpSlop) cancelFallbackLongPress()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> cancelFallbackLongPress()
        }
        return super.dispatchTouchEvent(ev)
    }

    /**
     * 武装长按兜底定时器；浮层已就绪时直接跳过（走 mobile-ui.js 的图标长按）。
     * @param ev 按下事件（取坐标）
     */
    private fun armFallbackLongPress(ev: MotionEvent) {
        cancelFallbackLongPress()
        if (bridge.uiReady) return
        // 按在中央按钮上交给按钮自己的点击/涟漪，不再叠一层长按弹菜单
        credentialFab?.let { fab ->
            val rect = Rect()
            if (fab.getGlobalVisibleRect(rect) && rect.contains(ev.x.toInt(), ev.y.toInt())) return
        }
        lpArmed = true
        lpDownX = ev.x
        lpDownY = ev.y
        val gen = lpGen
        webView.postDelayed({
            if (gen != lpGen || !lpArmed || bridge.uiReady) return@postDelayed
            lpArmed = false
            showAppMenu()
        }, FALLBACK_LONG_PRESS_MS)
    }

    /**
     * 触摸兜底：中央按钮只在登录首页展示，触点落在按钮外（开始选登录方式、点协议等）
     * 就立即收起；触点落在按钮内则保留（点它要弹菜单）。
     * @param ev 按下事件
     * @return true=本次已收起按钮（调用方跳过这一 gesture 的长按兜底）
     */
    private fun hideFabOnOutsideTouch(ev: MotionEvent): Boolean {
        val fab = credentialFab ?: return false
        val rect = Rect()
        if (!fab.getGlobalVisibleRect(rect)) return false
        if (rect.contains(ev.x.toInt(), ev.y.toInt())) return false
        hideCredentialFab()
        return true
    }

    /** 取消长按兜底（自增代次让已排队的定时器作废）。 */
    private fun cancelFallbackLongPress() {
        lpGen++
        lpArmed = false
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShortcutIntent(intent)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (credentials?.onActivityResult(requestCode, resultCode, data) == true) return
        if (chromeClient.onActivityResult(requestCode, resultCode, data)) return
        super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onDestroy() {
        credentials?.dispose()
        credentials = null
        appMenu?.dismiss()
        appMenu = null
        exitDialog?.dismiss()
        exitDialog = null
        hideCredentialFab()
        chromeClient.dispose()
        if (::webView.isInitialized) {
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.destroy()
        }
        KeepAliveService.stop(this)
        super.onDestroy()
    }

    /**
     * 鼠标滚轮 → 合成 wheel：H5 游戏的缩放监听的是 wheel，而滚轮在部分模拟器/设备里会以
     * 滚动轴事件进来（而非页面滚动的 wheel）。这里把 ACTION_SCROLL 直接转成 WheelEvent
     * 派发到鼠标位置，滚轮即缩放；未带滚动轴的事件照常交给 super 处理。
     * 注：MuMu 模拟器把普通滚轮转成无按键触摸滑动（与鼠标拖拽同形态），不会走到这里，
     * 其缩放需用 Ctrl+滚轮（MuMu 官方映射为双指捻合）或键位「地图缩放」。
     */
    override fun dispatchGenericMotionEvent(ev: MotionEvent): Boolean {
        if (ev.actionMasked == MotionEvent.ACTION_SCROLL) {
            val v = ev.getAxisValue(MotionEvent.AXIS_VSCROLL)
            val h = ev.getAxisValue(MotionEvent.AXIS_HSCROLL)
            if (v != 0f || h != 0f) {
                dispatchWheel(ev, h, v)
                return true
            }
        }
        return super.dispatchGenericMotionEvent(ev)
    }

    /**
     * 把滚动轴转成页面里的合成 WheelEvent（坐标从物理 px 换算为 CSS px）。
     * @param ev 原始滚动事件（用于取鼠标位置）
     * @param hx 水平滚动轴值
     * @param vy 垂直滚动轴值（Android 约定向上为正，wheel 相反，取负）
     */
    private fun dispatchWheel(ev: MotionEvent, hx: Float, vy: Float) {
        val d = resources.displayMetrics.density
        val x = ev.x / d
        val y = ev.y / d
        val dx = -hx * WHEEL_STEP_PX
        val dy = -vy * WHEEL_STEP_PX
        val js = "(function(x,y,dx,dy){var el=document.elementFromPoint(x,y)||document.body;" +
            "el.dispatchEvent(new WheelEvent('wheel',{deltaX:dx,deltaY:dy,deltaMode:0," +
            "clientX:x,clientY:y,bubbles:true,cancelable:true}));})($x,$y,$dx,$dy)"
        webView.evaluateJavascript(js, null)
    }

    /**
     * 返回键：像 PC 端 Esc 一样先收掉栈顶窗口（自绘下拉、设置浮层、背包/邮件/详情弹窗），
     * 页面没有可收的窗口时才走「历史回退 → 双击退出」兜底。
     * 页面侧入口是 mobile-ui.js 暴露的 window.__pccMobileBack()，结果经 evaluateJavascript 异步回执。
     */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (requestPageBack()) return
        fallbackBack()
    }

    /**
     * 请页面收掉一层窗口（mobile-ui.js 的 window.__pccMobileBack）。
     * 回执 true=已消费（关掉了某个窗口，重置退出计时）；false=没得收，走 [fallbackBack]。
     * 页面未加载/渲染进程重建中时同步返回 false，返回键行为与旧版一致。
     * @return true=已发起请求（结果异步决定）；false=页面不可用，调用方直接兜底
     */
    private fun requestPageBack(): Boolean {
        if (!::webView.isInitialized) return false
        val url = webView.url ?: return false
        // 页面尚未导航（about:blank 等）时没有壳脚本，不浪费一次异步往返
        if (!url.startsWith("http")) return false
        val gen = ++backGen
        var answered = false
        webView.evaluateJavascript(BACK_JS) { result ->
            if (gen != backGen || answered) return@evaluateJavascript
            answered = true
            // 页面没窗可收时才走退出确认；收掉一层窗后继续留在游戏里
            if (result != "true") fallbackBack()
        }
        // 回调丢失兜底（页面卡死/渲染进程异常）：超时按「没得收」处理，返回键不至于失灵
        webView.postDelayed(
            {
                if (gen != backGen || answered) return@postDelayed
                answered = true
                fallbackBack()
            },
            BACK_JS_TIMEOUT_MS,
        )
        return true
    }

    /**
     * 返回键兜底：先按 WebView 历史回退，无历史时直接弹退出确认对话框。
     * 游戏是单页 H5，无历史时返回键即退出 App；防误触由对话框本身承担，无需多按一次。
     */
    @Suppress("DEPRECATION")
    private fun fallbackBack() {
        if (isFinishing || isDestroyed) return
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
            return
        }
        confirmExit()
    }

    /**
     * 退出确认：返回键无窗可收时弹出，三选一：
     *   「仅停挂机」停掉前台服务并退到桌面，进程与 WebView（内存/纹理缓存）原样保留，再点图标秒回；
     *   「退出进程」停服务、结束任务栈并杀进程，下次启动需完整重载；
     *   「取消」留在游戏。
     */
    private fun confirmExit() {
        if (exitDialog?.isShowing == true) return
        exitDialog = AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
            .setTitle("退出应用")
            .setMessage("「仅停挂机」会保留游戏进程，下次打开秒回；「退出进程」彻底关闭，下次需要重新加载。")
            .setPositiveButton("仅停挂机") { _, _ -> suspendToBackground() }
            .setNeutralButton("退出进程") { _, _ -> quitProcess() }
            .setNegativeButton(android.R.string.cancel, null)
            .setOnDismissListener { exitDialog = null }
            .show()
    }

    /**
     * 仅停挂机：停前台服务（挂机随之中止）并退到桌面，不结束进程——
     * WebView 与游戏内存缓存（已解码图集/场景）保留，下次打开秒回。回前台时由 onResume 恢复服务。
     */
    private fun suspendToBackground() {
        keepAliveSuspended = true
        KeepAliveService.stop(this)
        moveTaskToBack(true)
    }

    /** 退出进程：先显式停前台服务（START_STICKY 的服务未 stop 就被杀会被系统重新拉起空进程），再结束任务栈并杀进程。 */
    private fun quitProcess() {
        KeepAliveService.stop(this)
        finishAffinity()
        android.os.Process.killProcess(android.os.Process.myPid())
    }

    companion object {
        /** 返回键收窗回执上限：超时按「没得收」兜底，页面卡死也不让返回键失灵 */
        private const val BACK_JS_TIMEOUT_MS = 1_000L

        /** 页面侧返回键入口（mobile-ui.js；旧页面没有该函数时按「没得收」处理） */
        private const val BACK_JS =
            "(function(){try{return !!(window.__pccMobileBack&&window.__pccMobileBack())}catch(e){return false}})()"

        /** 长按兜底（浮层未就绪时）的判定时长：略长于图标长按，给游戏内长按留出余量 */
        private const val FALLBACK_LONG_PRESS_MS = 700L

        /** 壳级偏好（电池优化引导标记等），与游戏/扩展的 localStorage 无关 */
        private const val PREFS_NAME = "pcc-shell"
        private const val KEY_BATTERY_OPT_ASKED = "battery_opt_asked"

        /** 一格滚轮（轴值 ±1）换算的 wheel delta 像素 */
        private const val WHEEL_STEP_PX = 100f

        /** 通知权限请求码（与文件选择/凭证导入的 requestCode 分开） */
        private const val REQUEST_NOTIFICATIONS = 0x5042

        /** 长按桌面图标 → 凭证导入导出 */
        const val ACTION_CREDENTIALS = "com.pocketcc.mobile.action.CREDENTIALS"

        /** 长按桌面图标 → 清除账号登录 */
        const val ACTION_CLEAR_LOGIN = "com.pocketcc.mobile.action.CLEAR_LOGIN"

        /** 长按桌面图标 → 导出 dashcam 排障记录 */
        const val ACTION_EXPORT_DASHCAM = "com.pocketcc.mobile.action.EXPORT_DASHCAM"

        /** 长按桌面图标 → 检查 APK 更新 */
        const val ACTION_CHECK_UPDATE = "com.pocketcc.mobile.action.CHECK_UPDATE"

        // 游戏入口必须是 /webgame/index.html；根路径在 COS 上无对象，会返回 S3 AccessDenied
        const val GAME_URL = "https://warh5.rivergame.net/webgame/index.html"
        const val GAME_ORIGIN = "https://warh5.rivergame.net"
    }
}
