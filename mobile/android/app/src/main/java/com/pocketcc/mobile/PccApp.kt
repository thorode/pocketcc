package com.pocketcc.mobile

import android.app.Activity
import android.app.Application
import android.content.MutableContextWrapper
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * 进程入口：冷启动时先预热一个 WebView（加载 assets 空页），MainActivity 创建时领取复用。
 *
 * 预热的收益不在「少建一次 WebView」——热路径上本来就只建一次；
 * 而在 Chromium 初始化与渲染进程拉起发生在 Application.onCreate，
 * 用户无法感知的启动窗口期就把引擎跑起来，Activity 侧只剩配置与导航。
 */
class PccApp : Application() {
    override fun onCreate() {
        super.onCreate()
        PccPerf.mark("app:onCreate")
        PccWarmup.start(this)
    }
}

/**
 * WebView 预热池：Application.onCreate 建一个空页实例，MainActivity.createWebView 领取。
 *
 * - 实例用 MutableContextWrapper(application) 创建（Application 阶段没有 Activity）；
 *   领取时把 baseContext 换成 Activity，之后 WebChromeClient/文件选择等依赖 Activity 的回调照常可用。
 * - 空页走 file:///android_asset/pcc/warmup.html：让 Chromium 完整经历一次导航/渲染管线；
 *   页面无任何链接与脚本，不会触发外跳。
 * - 60 秒无人领取自动销毁：进程若只被前台服务拉起（用户没打开 Activity），
 *   空 WebView 会白占一个渲染进程，不能长期挂着。
 * - 领取是「一次性」的：take 之后池子清空，渲染进程崩溃重建走正常 new WebView 路径。
 */
object PccWarmup {
    /** 预热页在 assets 内（build.mjs 不清理该目录下的手放文件） */
    private const val WARMUP_URL = "file:///android_asset/pcc/warmup.html"

    /** 预热实例的兜底寿命：无人领取时销毁回收内存 */
    private const val IDLE_TTL_MS = 60_000L

    private var warm: WebView? = null

    /**
     * 建一个空页 WebView 放进池子；失败只记日志，不影响正常启动（MainActivity 会走 new WebView 兜底）。
     * @param app Application 上下文（包装为 MutableContextWrapper，供后续换 Activity）
     */
    fun start(app: Application) {
        if (warm != null) return
        val t0 = SystemClock.elapsedRealtime()
        try {
            val wv = WebView(MutableContextWrapper(app))
            // 空页没有可点的链接；设空 Client 防任何意外导航落到系统浏览器
            wv.webViewClient = WebViewClient()
            wv.loadUrl(WARMUP_URL)
            warm = wv
            PccPerf.mark("warm:ready:cost=${SystemClock.elapsedRealtime() - t0}ms")
        } catch (e: Exception) {
            PccPerf.mark("warm:failed:${e.javaClass.simpleName}")
            return
        }
        Handler(Looper.getMainLooper()).postDelayed({
            val idle = warm
            if (idle != null) {
                warm = null
                idle.destroy()
                PccPerf.mark("warm:expired")
            }
        }, IDLE_TTL_MS)
    }

    /**
     * 领取预热实例（主线程）：上下文换成 Activity、停掉空页加载。
     * 历史清理由调用方在首帧完成后做（见 MainActivity 的 warmHistoryPending）。
     * @param activity 领取方 Activity
     * @return 预热实例；未被领取过且预热成功时非 null
     */
    fun take(activity: Activity): WebView? {
        val wv = warm ?: return null
        warm = null
        (wv.context as? MutableContextWrapper)?.baseContext = activity
        wv.stopLoading()
        return wv
    }
}
