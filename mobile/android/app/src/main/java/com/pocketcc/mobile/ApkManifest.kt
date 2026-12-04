package com.pocketcc.mobile

import org.json.JSONObject
import java.io.IOException

/**
 * APK 更新清单（OSS 上 mobile/<channel>/apk.json）的模型与校验。
 *
 * 校验刻意从严（Android 端尚未公开发布，不背历史包袱）：
 * - 通道必须与构建通道一致，防止把 snapshot 清单传到 release 目录；
 * - versionCode 必须与三段式版本号自洽；
 * - 发布件名必须与清单内容绑定（release：pocketcc-<ver>.apk.bin；
 *   snapshot：pocketcc-<ver>-<sha8>.apk.bin，sha8 与 sha256 前 8 位一致；
 *   .bin 后缀为绕开 OSS 默认域名对 .apk 的分发拦截，内容仍是 APK）。
 *
 * 任一条不满足整份清单拒收，不做「猜一个」的兼容。
 */
data class ApkManifest(
    val channel: String,
    val version: String,
    val versionCode: Int,
    val apk: String,
    val sha256: String,
    val size: Long,
    val notes: String = "",
    val publishedAt: String = "",
) {
    /**
     * 校验字段自洽性。
     * @param expectedChannel 构建期注入的通道（dev 不会走到这里）
     * @return this，便于链式调用
     * @throws IOException 任一字段不合法
     */
    fun validate(expectedChannel: String): ApkManifest {
        if (channel != expectedChannel) throw IOException("清单通道不符：$channel")
        val code = ApkUpdatePolicy.versionCodeOf(version) ?: throw IOException("版本号非法：$version")
        if (versionCode != code) throw IOException("versionCode 与版本号不符")
        if (!SHA256_RE.matches(sha256)) throw IOException("sha256 非法")
        if (size <= 0 || size > MAX_APK_BYTES) throw IOException("安装包大小非法")
        val expectedName = ApkUpdatePolicy.expectedApkName(channel, version, sha256)
        if (apk != expectedName) throw IOException("发布件名不符：$apk")
        return this
    }

    companion object {
        /** APK 体积上限；正常发布件远小于此，超限视为清单异常。 */
        const val MAX_APK_BYTES = 128L * 1024 * 1024

        private val SHA256_RE = Regex("^[0-9a-f]{64}$")

        /**
         * 解析清单 JSON（只做字段读取，校验交给 [validate]）。
         * @param text 清单正文
         * @return 未校验的模型
         * @throws IOException 不是合法 JSON
         */
        fun parse(text: String): ApkManifest {
            val obj = try {
                JSONObject(text)
            } catch (e: Exception) {
                throw IOException("清单不是合法 JSON")
            }
            return ApkManifest(
                channel = obj.optString("channel").trim(),
                version = obj.optString("version").trim(),
                versionCode = obj.optInt("versionCode", 0),
                apk = obj.optString("apk").trim(),
                sha256 = obj.optString("sha256").trim().lowercase(),
                size = obj.optLong("size", 0),
                notes = obj.optString("notes"),
                publishedAt = obj.optString("publishedAt"),
            )
        }
    }
}
