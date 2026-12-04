package com.pocketcc.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.widget.ProgressBar
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale

/**
 * APK 自更新（snapshot / release 两条通道，判据见 [ApkUpdatePolicy]）。
 *
 * 协议：OSS 的 mobile/android/<channel>/apk.json + pocketcc-<ver>[-<sha8>].apk.bin（OSS 默认域名禁发 .apk）；
 * 发布件由 build-apk 生成在 mobile/out/android/<channel>/oss/，手动上传到 OSS 的 mobile/android/<channel>/。
 *
 * 触发：冷启动/回前台自动检查（12h 节流），长按菜单「检查更新」永远直达。
 * 下载：Wi-Fi 自动、移动网络先确认；校验 sha256 + 包名 + 签名证书后拉起系统安装器。
 * 安装必须由用户在系统安装器里确认一次（无 root/设备所有者时无法静默安装）。
 * 「稍后」按发布身份记账：同身份不再自动打扰，手动检查不受影响。
 */
object PccUpdater {
    private const val APK_DIR = "upd"
    private const val APK_NAME = "update.apk"
    private const val TMP_NAME = "update.apk.tmp"
    private const val MANIFEST_NAME = "apk.json"
    private const val PREFS = "pcc_apk_upd"
    private const val KEY_LAST_CHECK = "lastCheckAt"
    private const val KEY_DISMISSED = "dismissedId"
    private const val KEY_PENDING_ID = "pendingIdentity"
    private const val KEY_PENDING_VER = "pendingVersion"
    private const val KEY_PENDING_CODE = "pendingVersionCode"
    private const val KEY_PENDING_SHA = "pendingSha"
    private const val CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000L
    private const val MANIFEST_TIMEOUT_MS = 15_000
    private const val DOWNLOAD_TIMEOUT_MS = 180_000
    private const val MAX_MANIFEST_BYTES = 256 * 1024
    private const val TAG = "PccUpdater"

    /** 检查/下载失败后的重试间隔（别让一次失败锁死 12h 节流）。 */
    private const val RETRY_INTERVAL_MS = 30 * 60 * 1000L

    /**
     * 安装包目录（FileProvider 的 cache-path 根，须与 res/xml/file_paths.xml 的 path 一致）。
     * 不能把 cache 根或文件本身当根：FileProvider 要求文件位于根之下，
     * 文件路径与根相同时会 substring 越界崩溃。
     */
    private fun updateDir(app: Context): File = File(app.cacheDir, APK_DIR)

    private val main = Handler(Looper.getMainLooper())

    @Volatile
    private var checking = false

    @Volatile
    private var downloading = false

    /** 本进程内是否已为「已下载待装」弹过提示，避免每次回前台重复打扰。 */
    @Volatile
    private var pendingPrompted = false

    /** 手动检查：不受节流与「稍后」影响；失败与结果都明示。 */
    fun check(activity: Activity) = start(activity, manual = true)

    /** 自动检查：12h 节流，失败静默；有更新时才按网络策略提示/下载。 */
    fun autoCheck(activity: Activity) = start(activity, manual = false)

    private fun start(activity: Activity, manual: Boolean) {
        val app = activity.applicationContext
        val config = readConfig(app)
        Log.i(TAG, "start manual=$manual channel=${config?.channel} base=${config?.apkBase}")
        if (config == null || config.channel == "dev" || config.apkBase.isBlank()) {
            Log.i(TAG, "skip: dev 包或无升级配置")
            if (manual) toast(app, "当前是 dev 包，不检查 APK 更新")
            return
        }
        if (checking || downloading) {
            Log.i(TAG, "skip: busy checking=$checking downloading=$downloading")
            if (manual) toast(app, "正在处理更新，请稍候")
            return
        }
        checking = true
        if (manual) toast(app, "正在检查更新…")
        Thread {
            try {
                resolveAndCheck(activity, config, manual)
            } catch (e: Exception) {
                Log.w(TAG, "check failed manual=$manual", e)
                scheduleRetry(app)
                if (manual) toast(app, "更新失败：${e.message ?: e.javaClass.simpleName}")
            } finally {
                checking = false
            }
        }.start()
    }

    /**
     * 已下载待装的包先处理：手动直接拉起安装器；自动提示一次（「稍后」后不再打扰）。
     * 已安装版本追上/超过 pending 时清理缓存，再走网络检查。
     */
    private fun resolveAndCheck(activity: Activity, config: Config, manual: Boolean) {
        val app = activity.applicationContext
        val pending = readPending(app)
        val apk = File(updateDir(app), APK_NAME)
        Log.i(TAG, "resolve pending=${pending?.identity} apkExists=${apk.exists()}")
        if (pending != null && apk.exists() && pendingStillNewer(app, config, pending)) {
            if (manual) {
                install(activity)
                return
            }
            if (!isDismissed(app, pending.identity)) {
                promptInstall(activity, pending.identity, pending.version)
                return
            }
            // 用户选过「稍后」：继续检查是否存在更新的发布身份。
        } else if (pending != null || apk.exists()) {
            clearPending(app)
        }

        if (!manual && System.currentTimeMillis() - lastCheckAt(app) < CHECK_INTERVAL_MS) {
            Log.i(TAG, "skip: auto 节流中（lastCheckAt=${lastCheckAt(app)}）")
            return
        }
        prefs(app).edit().putLong(KEY_LAST_CHECK, System.currentTimeMillis()).apply()
        runCheck(activity, config, manual)
    }

    /** 拉清单 → 校验 → 判新；按手动/自动与网络类型决定下载方式。 */
    private fun runCheck(activity: Activity, config: Config, manual: Boolean) {
        val app = activity.applicationContext
        val text = String(
            PccHttps.get(config.apkBase + MANIFEST_NAME, MANIFEST_TIMEOUT_MS, MAX_MANIFEST_BYTES),
            Charsets.UTF_8,
        )
        val manifest = ApkManifest.parse(text).validate(config.channel)
        Log.i(TAG, "manifest v=${manifest.version} code=${manifest.versionCode} sha8=${manifest.sha256.take(8)}")
        // 只有「同号 + 快照」才需要算本机 APK 摘要，其余情况纯比 versionCode。
        val localSha = if (manifest.versionCode == BuildConfig.VERSION_CODE &&
            ApkUpdatePolicy.isDigestChannel(manifest.channel)
        ) {
            installedSha(app)
        } else {
            null
        }
        if (!ApkUpdatePolicy.shouldUpdate(BuildConfig.VERSION_CODE, localSha, manifest)) {
            Log.i(TAG, "up-to-date localSha8=${localSha?.take(8)}")
            if (manual) toast(app, "已是最新版本（${BuildConfig.VERSION_NAME}）")
            return
        }
        val identity = ApkUpdatePolicy.identity(manifest.channel, manifest.version, manifest.sha256)
        if (!manual && isDismissed(app, identity)) {
            Log.i(TAG, "skip: 已记「稍后」$identity")
            return
        }
        if (!manual && isMetered(app)) {
            Log.i(TAG, "metered: 先征得用户同意")
            askMetered(activity, config, manifest, identity)
            return
        }
        beginDownload(
            activity = activity,
            config = config,
            manifest = manifest,
            showProgress = manual,
            installDirectly = manual,
        )
    }

    /** 移动网络下先确认，避免自动吃掉流量。 */
    private fun askMetered(activity: Activity, config: Config, manifest: ApkManifest, identity: String) {
        main.post {
            if (activity.isFinishing || activity.isDestroyed) return@post
            AlertDialog.Builder(activity)
                .setTitle("发现新版本 ${manifest.version}")
                .setMessage(describe(manifest) + "\n\n当前是移动网络，是否下载并安装？")
                .setPositiveButton("下载并安装") { _, _ ->
                    beginDownload(
                        activity = activity,
                        config = config,
                        manifest = manifest,
                        showProgress = false,
                        installDirectly = true,
                    )
                }
                .setNegativeButton("稍后") { _, _ ->
                    markDismissed(activity.applicationContext, identity)
                }
                .show()
        }
    }

    /**
     * 下载 → sha256 校验 → 包名/签名自检 → 落为 cache/upd/update.apk。
     * @param showProgress 手动触发时显示进度对话框
     * @param installDirectly 校验通过后直接拉起安装器（手动或用户已确认）；否则弹「已就绪」
     */
    private fun beginDownload(
        activity: Activity,
        config: Config,
        manifest: ApkManifest,
        showProgress: Boolean,
        installDirectly: Boolean,
    ) {
        main.post {
            val app = activity.applicationContext
            if (downloading) {
                toast(app, "正在下载更新包…")
                return@post
            }
            downloading = true
            val progress = if (showProgress) progressDialog(activity, manifest.version) else null
            Thread {
                var lastPct = -1
                try {
                    val tmp = File(updateDir(app), TMP_NAME)
                    updateDir(app).mkdirs()
                    tmp.delete()
                    Log.i(TAG, "download begin url=${config.apkBase + manifest.apk}")
                    val actual = PccHttps.getToFile(
                        url = config.apkBase + manifest.apk,
                        timeoutMs = DOWNLOAD_TIMEOUT_MS,
                        maxBytes = ApkManifest.MAX_APK_BYTES,
                        dest = tmp,
                    ) { done, total ->
                        if (progress != null && total > 0) {
                            val pct = (done * 100 / total).toInt().coerceIn(0, 100)
                            if (pct != lastPct) {
                                lastPct = pct
                                main.post { progress.second.progress = pct }
                            }
                        }
                    }
                    Log.i(TAG, "download ok bytes=${tmp.length()} sha8=${actual.take(8)}")
                    if (actual != manifest.sha256) throw IOException("sha256 校验失败")
                    verifyArchive(app, tmp, manifest)

                    val dest = File(updateDir(app), APK_NAME)
                    if (dest.exists() && !dest.delete()) throw IOException("旧安装包清理失败")
                    if (!tmp.renameTo(dest)) {
                        tmp.copyTo(dest, overwrite = true)
                        tmp.delete()
                    }
                    writePending(app, manifest)

                    main.post { progress?.first?.dismiss() }
                    if (installDirectly) {
                        install(activity)
                    } else {
                        promptInstall(
                            activity,
                            ApkUpdatePolicy.identity(manifest.channel, manifest.version, manifest.sha256),
                            manifest.version,
                        )
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "download failed", e)
                    File(updateDir(app), TMP_NAME).delete()
                    scheduleRetry(app)
                    main.post {
                        progress?.first?.dismiss()
                        if (showProgress || installDirectly) {
                            toast(app, "更新失败：${e.message ?: e.javaClass.simpleName}")
                        }
                    }
                } finally {
                    downloading = false
                }
            }.start()
        }
    }

    /** 「新版本已就绪」提示：立即安装 / 稍后（按身份记账）。 */
    private fun promptInstall(activity: Activity, identity: String, version: String) {
        main.post {
            if (activity.isFinishing || activity.isDestroyed) return@post
            pendingPrompted = true
            AlertDialog.Builder(activity)
                .setTitle("新版本已就绪")
                .setMessage("v$version 已下载并通过校验，是否立即安装？")
                .setPositiveButton("立即安装") { _, _ -> install(activity) }
                .setNegativeButton("稍后") { _, _ ->
                    markDismissed(activity.applicationContext, identity)
                }
                .show()
        }
    }

    /** 拉起系统安装器；Android 8+ 先确认「安装未知应用」权限，没有就引导去设置。 */
    private fun install(activity: Activity) {
        val app = activity.applicationContext
        main.post {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                !app.packageManager.canRequestPackageInstalls()
            ) {
                toast(app, "请允许本应用安装未知应用，然后重新点「检查更新」")
                val intent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${app.packageName}"),
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { app.startActivity(intent) }
                    .onFailure { toast(app, "请在系统设置中允许安装未知应用") }
                return@post
            }
            val file = File(updateDir(app), APK_NAME)
            if (!file.exists()) {
                toast(app, "安装包已丢失，请重新检查更新")
                return@post
            }
            val uri = FileProvider.getUriForFile(app, "${app.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            runCatching { app.startActivity(intent) }
                .onFailure { toast(app, "无法拉起安装器：${it.message}") }
        }
    }

    /**
     * 装前自检：包名、版本、签名证书必须与本机一致。
     * sha256 只证明「下载完整」，这里堵住「清单指向别的应用/别的签名包」。
     */
    @Suppress("DEPRECATION")
    private fun verifyArchive(app: Context, file: File, manifest: ApkManifest) {
        val pm = app.packageManager
        val flags = signatureFlags()
        val archive = pm.getPackageArchiveInfo(file.absolutePath, flags)
            ?: throw IOException("安装包无法解析")
        if (archive.packageName != app.packageName) throw IOException("安装包应用标识不匹配")
        if (archive.versionCode != manifest.versionCode) throw IOException("安装包版本号与清单不符")
        val archiveVer = archive.versionName
        if (!archiveVer.isNullOrBlank() && archiveVer != manifest.version) {
            throw IOException("安装包版本名与清单不符")
        }
        val mine = signerDigests(pm.getPackageInfo(app.packageName, flags), flags)
        val target = signerDigests(archive, flags)
        if (target.isEmpty() || target != mine) throw IOException("安装包签名与本机不一致")
    }

    @Suppress("DEPRECATION")
    private fun signatureFlags(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }

    @Suppress("DEPRECATION")
    private fun signerDigests(info: PackageInfo, flags: Int): Set<String> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners
        } else {
            info.signatures
        }
        return signatures.orEmpty().map { sha256Hex(it.toByteArray()) }.toSet()
    }

    /** 本机已安装 base.apk 的 sha256；读不到时返回 null（判据退化为只比 versionCode）。 */
    private fun installedSha(app: Context): String? = runCatching {
        val src = File(app.applicationInfo.sourceDir)
        val digest = MessageDigest.getInstance("SHA-256")
        src.inputStream().use { input ->
            val buf = ByteArray(8192)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                digest.update(buf, 0, n)
            }
        }
        digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xFF) }
    }.getOrNull()

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xFF) }

    /** 已下载的 pending 是否仍比本机新（同号时按快照摘要判断）。 */
    private fun pendingStillNewer(app: Context, config: Config, pending: Pending): Boolean {
        if (pending.versionCode > BuildConfig.VERSION_CODE) return true
        if (pending.versionCode < BuildConfig.VERSION_CODE) return false
        if (!ApkUpdatePolicy.isDigestChannel(config.channel)) return false
        val local = installedSha(app) ?: return false
        return local != pending.sha256
    }

    /** 当前网络是否按流量计费；拿不到网络信息时按计费处理（宁可多问一次）。 */
    private fun isMetered(app: Context): Boolean = runCatching {
        val cm = app.getSystemService(ConnectivityManager::class.java) ?: return@runCatching true
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return@runCatching true
        !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }.getOrDefault(true)

    /** build-info.json 里的通道与 APK 基址（通道绑定构建期，客户端不猜）。 */
    private fun readConfig(context: Context): Config? = runCatching {
        val text = context.assets.open("pcc/build-info.json")
            .bufferedReader(Charsets.UTF_8)
            .use { it.readText() }
        val obj = JSONObject(text)
        Config(obj.optString("channel", "dev"), obj.optString("apkBase").trim())
    }.getOrNull()

    private fun describe(manifest: ApkManifest): String {
        val size = String.format(Locale.ROOT, "%.1f MB", manifest.size / 1048576.0)
        val lines = mutableListOf("版本 ${manifest.version} · $size")
        if (ApkUpdatePolicy.isDigestChannel(manifest.channel)) {
            lines += "身份 ${ApkUpdatePolicy.identity(manifest.channel, manifest.version, manifest.sha256)}"
        }
        if (manifest.notes.isNotBlank()) {
            lines += ""
            lines += manifest.notes.trim()
        }
        return lines.joinToString("\n")
    }

    private fun progressDialog(activity: Activity, version: String): Pair<AlertDialog, ProgressBar>? {
        if (activity.isFinishing || activity.isDestroyed) return null
        val pad = (24 * activity.resources.displayMetrics.density).toInt()
        val bar = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            setPadding(pad, pad, pad, pad)
        }
        val dialog = AlertDialog.Builder(activity)
            .setTitle("正在下载 v$version")
            .setView(bar)
            .setCancelable(false)
            .create()
        dialog.show()
        return dialog to bar
    }

    private fun readPending(app: Context): Pending? {
        val p = prefs(app)
        val identity = p.getString(KEY_PENDING_ID, "") ?: ""
        val version = p.getString(KEY_PENDING_VER, "") ?: ""
        val code = p.getInt(KEY_PENDING_CODE, 0)
        val sha = p.getString(KEY_PENDING_SHA, "") ?: ""
        if (identity.isBlank() || code <= 0 || sha.length != 64) return null
        return Pending(identity, version, code, sha)
    }

    private fun writePending(app: Context, manifest: ApkManifest) {
        prefs(app).edit()
            .putString(
                KEY_PENDING_ID,
                ApkUpdatePolicy.identity(manifest.channel, manifest.version, manifest.sha256),
            )
            .putString(KEY_PENDING_VER, manifest.version)
            .putInt(KEY_PENDING_CODE, manifest.versionCode)
            .putString(KEY_PENDING_SHA, manifest.sha256)
            .apply()
    }

    private fun clearPending(app: Context) {
        prefs(app).edit()
            .remove(KEY_PENDING_ID)
            .remove(KEY_PENDING_VER)
            .remove(KEY_PENDING_CODE)
            .remove(KEY_PENDING_SHA)
            .apply()
        File(updateDir(app), APK_NAME).delete()
        File(updateDir(app), TMP_NAME).delete()
        // 旧布局（cache 根）残留，升级后顺手清掉。
        File(app.cacheDir, APK_NAME).delete()
    }

    private fun lastCheckAt(app: Context): Long = prefs(app).getLong(KEY_LAST_CHECK, 0L)

    /**
     * 检查/下载失败后把节流时间改到「30 分钟后可重试」：
     * 自动检查失败本身静默，若还按满 12h 节流，一次网络抖动就会让用户一天内收不到更新。
     */
    private fun scheduleRetry(app: Context) {
        prefs(app).edit()
            .putLong(KEY_LAST_CHECK, System.currentTimeMillis() - CHECK_INTERVAL_MS + RETRY_INTERVAL_MS)
            .apply()
    }

    private fun isDismissed(app: Context, identity: String): Boolean =
        prefs(app).getString(KEY_DISMISSED, "") == identity

    private fun markDismissed(app: Context, identity: String) {
        prefs(app).edit().putString(KEY_DISMISSED, identity).apply()
    }

    private fun prefs(app: Context) = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun toast(context: Context, message: String) {
        main.post { Toast.makeText(context, message, Toast.LENGTH_LONG).show() }
    }

    private data class Config(val channel: String, val apkBase: String)

    private data class Pending(
        val identity: String,
        val version: String,
        val versionCode: Int,
        val sha256: String,
    )
}
