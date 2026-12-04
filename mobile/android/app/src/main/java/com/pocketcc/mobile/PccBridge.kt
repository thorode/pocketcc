package com.pocketcc.mobile

import android.content.Context
import android.os.SystemClock
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/**
 * 页面世界可见的原生桥（window.__pccNative）。
 * 只暴露 bridge-mobile.js 明确约定的小面，避免把 WebView 变成通用文件/网络出入口：
 *   getAsset / appendRecord / getVersion / saveTextFile / toast / httpGet /
 *   openAppMenu / notifyUiReady / notifyLoginPage。
 */
class PccBridge(private val context: Context, private val webView: WebView) {

    /**
     * 读 App 内置资产（pcc/remote.js 基线、pcc/build-info.json）。
     * @param path assets 内相对路径（不含 pcc/ 前缀）
     * @return 文件全文；缺失时返回空串由 shim 降级
     */
    @JavascriptInterface
    fun getAsset(path: String): String = try {
        val t0 = SystemClock.elapsedRealtime()
        val text = context.assets.open("pcc/$path").bufferedReader(Charsets.UTF_8).use { it.readText() }
        // 启动基线（dev 包 remote.js ~3MB）走一次 JNI 全量拷贝，耗时直接可观测
        PccPerf.mark("asset:$path:chars=${text.length}:cost=${SystemClock.elapsedRealtime() - t0}ms")
        text
    } catch (e: Exception) {
        PccPerf.mark("asset:$path:failed=${e.javaClass.simpleName}")
        ""
    }

    /**
     * dashcam 批次落盘（替代桌面端 POST 127.0.0.1:7391 的服务端）。
     * payload: { kind:'rec'|'log', session|run, uid, ndjson }
     * → files/dashcam/<kind>/<session>-u<uid>.ndjson（追加）
     *
     * @param payload JSON 字符串（字段语义与扩展 dashcam-flush 协议一致）
     * @return 是否写入成功
     */
    @JavascriptInterface
    fun appendRecord(payload: String): Boolean = try {
        val obj = JSONObject(payload)
        val kind = if (obj.optString("kind") == "log") "log" else "rec"
        val raw = if (kind == "log") obj.optString("run") else obj.optString("session")
        val uid = sanitize(obj.optString("uid"))
        val name = sanitize(raw.ifBlank { "session" })
        val dir = File(context.filesDir, "dashcam/$kind").apply { mkdirs() }
        val suffix = if (uid.isEmpty()) "" else "-u$uid"
        val file = File(dir, "$name$suffix.ndjson")
        rotateIfNeeded(file)
        file.appendText(obj.optString("ndjson") + "\n", Charsets.UTF_8)
        true
    } catch (e: Exception) {
        false
    }

    /** App 版本号（壳/远程体版本口径以 build-info.json 为准，这里仅作兜底） */
    @JavascriptInterface
    fun getVersion(): String = BuildConfig.VERSION_NAME

    /**
     * 页面侧启动时序埋点（bridge-mobile.js 的 perf()）：只写 logcat，供 adb 取基线。
     * @param event 事件名（如 shell:ask / bundle:served:cache:1234567 / shell:cmd:check）
     */
    @JavascriptInterface
    fun perfMark(event: String) {
        PccPerf.mark("js:$event")
    }

    /**
     * 游戏内浮层（mobile-ui.js 找到 #pocketcc-host）是否已挂载。
     * 登录页/加载中还没有浮层图标（远程体要等游戏内就绪才挂 UI），宿主的长按兜底
     * （MainActivity.dispatchTouchEvent）只在未就绪时生效，避免与游戏内长按操作打架。
     */
    @Volatile
    var uiReady = false
        private set

    /**
     * mobile-ui.js 在浮层挂载/卸载时上报就绪状态（页面侧只在变化时调用）。
     * 挂上前宿主会给登录页放一个显式入口按钮，挂上后收起它，避免游戏内挡画面。
     * @param ready 浮层图标是否已挂载
     */
    @JavascriptInterface
    fun notifyUiReady(ready: Boolean) {
        uiReady = ready
        val activity = context as? MainActivity ?: return
        webView.post { activity.onUiReadyChanged(ready) }
    }

    /**
     * mobile-ui.js 的登录页探针上报是否在登录页（登录首页账号面板 LoginWebAccountPanel 已出现
     * 且手机号/微信登录弹层未打开；启动加载页没有该面板）。
     * 浮层只在主城挂载，登录页里用户没有图标可点；宿主据此在屏幕中央
     * 显示/收起「口袋控制中心」按钮，点开原生动作菜单（凭证导入等）。
     * @param onLogin 是否在登录页
     */
    @JavascriptInterface
    fun notifyLoginPage(onLogin: Boolean) {
        val activity = context as? MainActivity ?: return
        webView.post { activity.onLoginPageChanged(onLogin) }
    }

    /**
     * 新文档开始加载（导航/刷新）时重置：浮层随旧页面一起卸载，但新页面的
     * mobile-ui.js 要等 host 挂上才会上报；不置回 false，登录页的长按兜底会被
     * 旧页面的 true 残留挡住。
     */
    fun resetUiReady() {
        uiReady = false
    }

    /**
     * 长按游戏内浮层图标 → 原生动作菜单（凭证 / 清除登录 / 导出排障记录 / 检查更新）。
     * 纯血鸿蒙 + 卓易通（安卓兼容层）没有 Android 桌面，res/xml/shortcuts.xml 的静态
     * 快捷方式不会出现在任何 launcher 里；由页面长按手势（mobile-ui.js）调到这里，
     * 给同一组动作补入口。
     *
     * @return 是否已转交宿主展示（Activity 已销毁时为 false）
     */
    @JavascriptInterface
    fun openAppMenu(): Boolean {
        val activity = context as? MainActivity ?: return false
        webView.post { activity.showAppMenu() }
        return true
    }

    /**
     * 保存设置备份（面板「导出设置」的安卓落点）。
     * Android 10+ 走 MediaStore 落到系统「下载/PocketCC/」；旧系统落到应用外部下载目录（无需存储权限）。
     * 只接受 .json 且限制 2 MiB，避免把桥变成任意文件写入面；失败时 JS 侧报错（Android WebView 不支持 blob 下载）。
     *
     * @param name 文件名（会净化并强制 .json 后缀）
     * @param text UTF-8 文本
     * @return 是否保存成功
     */
    @JavascriptInterface
    fun saveTextFile(name: String, text: String): Boolean {
        val bytes = text.toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_EXPORT_BYTES) return false
        val safe = sanitize(name).ifBlank { "pocketcc-settings" }.let {
            if (it.endsWith(".json", ignoreCase = true)) it else "$it.json"
        }
        val where = PccStorage.saveToDownloads(context, safe, "application/json", bytes) ?: return false
        webView.post { Toast.makeText(context, "已保存到 $where", Toast.LENGTH_LONG).show() }
        return true
    }

    /**
     * 异步 HTTPS GET（升级通道专用：OSS 未配 CORS，游戏页 fetch 拿不到清单与正文）。
     * 下载在后台线程完成，结果回到页面世界：`window.__pccHttpDone(id, ok, text)`。
     * 入口三重校验（协议 + host + 端口），响应体限长，避免桥被当成通用 HTTPS 代理/内存放大器。
     *
     * @param url 目标地址（https，且必须是升级通道所在 OSS 桶）
     * @param requestId JS 生成的请求 id（回调时原样带回）
     * @param timeoutMs 读超时（毫秒，JS 侧另有兜底定时器）
     */
    @JavascriptInterface
    fun httpGet(url: String, requestId: String, timeoutMs: Int) {
        val ms = timeoutMs.coerceIn(1000, 30000)
        Thread {
            var ok = false
            var text = ""
            try {
                val parsed = URL(url)
                if (parsed.protocol != "https") throw IOException("https only: $url")
                if (!parsed.host.equals(ALLOWED_HTTPS_HOST, ignoreCase = true)) {
                    throw IOException("host not allowed: ${parsed.host}")
                }
                if (parsed.port != -1 && parsed.port != 443) {
                    throw IOException("port not allowed: ${parsed.port}")
                }
                val conn = (parsed.openConnection() as HttpsURLConnection).apply {
                    connectTimeout = minOf(5000, ms)
                    readTimeout = ms
                    requestMethod = "GET"
                    useCaches = false
                    setRequestProperty("Cache-Control", "no-cache")
                }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val body = stream?.let { readLimited(it) } ?: ""
                conn.disconnect()
                if (code !in 200..299) throw IOException("http $code")
                ok = true
                text = body
            } catch (t: Throwable) {
                text = t.message ?: t.javaClass.simpleName
            }
            webView.post {
                val js = "window.__pccHttpDone&&window.__pccHttpDone(" +
                    JSONObject.quote(requestId) + "," + ok + "," + JSONObject.quote(text) + ")"
                webView.evaluateJavascript(js, null)
            }
        }.start()
    }

    /**
     * 限长读取响应体：按字节计数，超过 MAX_HTTP_BYTES 直接失败并断流。
     * @param stream 原始输入流（由本函数负责关闭）
     * @return UTF-8 正文
     */
    private fun readLimited(stream: java.io.InputStream): String {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        stream.use { input ->
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > MAX_HTTP_BYTES) throw IOException("body too large")
                out.write(buf, 0, n)
            }
        }
        return String(out.toByteArray(), Charsets.UTF_8)
    }

    /**
     * dashcam 单文件轮转：活动文件超过上限时改名为 .1，下一轮再覆盖旧 .1。
     * 只保留一份旧档，避免长期挂机把应用私有目录撑爆；不删历史目录中的其它会话。
     */
    private fun rotateIfNeeded(file: File) {
        if (!file.exists() || file.length() < MAX_DASHCAM_FILE_BYTES) return
        val old = File(file.parentFile, "${file.name}.1")
        if (old.exists()) old.delete()
        file.renameTo(old)
    }

    /** 原生提示（调试用） */
    @JavascriptInterface
    fun toast(message: String) {
        webView.post { Toast.makeText(context, message, Toast.LENGTH_SHORT).show() }
    }

    /**
     * 文件名净化：防路径穿越并限长（与 dashcam store 的命名纪律一致）。
     * @param raw 原始名字
     * @return 只含 [A-Za-z0-9._-] 的安全名字
     */
    private fun sanitize(raw: String): String =
        raw.replace(Regex("[^A-Za-z0-9._-]"), "_").trimStart('.').take(80)

    private companion object {
        /** 设置备份上限 2 MiB（正常不到 100 KiB，留足余量） */
        const val MAX_EXPORT_BYTES = 2 * 1024 * 1024

        /** dashcam 活动文件轮转阈值：约 8 MiB，外加一份 .1 旧档 */
        const val MAX_DASHCAM_FILE_BYTES = 8L * 1024 * 1024

        /** 升级通道只允许从 OSS 桶拉清单/正文，页面脚本不能把桥当通用 HTTPS 代理 */
        const val ALLOWED_HTTPS_HOST = "pocketcc.oss-cn-beijing.aliyuncs.com"

        /** 单次 httpGet 响应体上限：正文远小于此，防异常响应撑爆内存 */
        const val MAX_HTTP_BYTES = 8 * 1024 * 1024
    }
}
