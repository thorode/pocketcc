package com.pocketcc.mobile

/**
 * APK 在线升级的判据（纯逻辑，JVM 单测覆盖）。
 *
 * 与扩展同一套发布身份：release 只认版本号，snapshot 认「版本号@APK sha256 前 8 位」。
 * 安装顺序闸门始终是 versionCode：更低一律不装（系统也拒绝降级），
 * 同号时只有快照通道会比较内容摘要。
 */
object ApkUpdatePolicy {
    const val RELEASE_CHANNEL = "release"

    /** 是否需要摘要身份（快照及以上）。 */
    fun isDigestChannel(channel: String): Boolean = channel != RELEASE_CHANNEL

    /** 发布身份：release → 版本号；snapshot → 版本号@sha8。 */
    fun identity(channel: String, version: String, sha256: String): String =
        if (isDigestChannel(channel)) "$version@${sha8(sha256)}" else version

    /** sha256 前 8 位（小写）。 */
    fun sha8(sha256: String): String = sha256.trim().lowercase().take(8)

    /**
     * 三段式版本号 → Android versionCode（MAJOR*10000 + MINOR*100 + PATCH）。
     * 每段必须 0–99，否则公式不再单调；允许 1–3 段，缺省段按 0 计（与 Gradle 同口径）。
     * @return 合法时返回 versionCode，否则 null
     */
    fun versionCodeOf(version: String): Int? {
        val parts = version.trim().split('.')
        if (parts.size > 3) return null
        val nums = mutableListOf<Int>()
        for (part in parts) {
            val n = part.toIntOrNull() ?: return null
            if (n !in 0..99) return null
            nums += n
        }
        return nums[0] * 10000 + (nums.getOrNull(1) ?: 0) * 100 + (nums.getOrNull(2) ?: 0)
    }

    /**
     * 清单里应有的发布件名（与对象名强绑定，防清单指错文件）。
     * 后缀用 .apk.bin：阿里云 OSS 默认域名禁止匿名分发 .apk/.ipa 对象
     * （ApkDownloadForbidden），内容仍是 APK，客户端落盘为 cache/upd/update.apk。
     */
    fun expectedApkName(channel: String, version: String, sha256: String): String =
        if (isDigestChannel(channel)) "pocketcc-$version-${sha8(sha256)}.apk.bin"
        else "pocketcc-$version.apk.bin"

    /**
     * 判新。
     * @param installedCode 本机 BuildConfig.VERSION_CODE
     * @param installedSha 本机 base.apk 的 sha256；未知传 null（按「同版」处理，不猜）
     * @param remote 已通过 [ApkManifest.validate] 的远端清单
     * @return 是否应提示更新
     */
    fun shouldUpdate(installedCode: Int, installedSha: String?, remote: ApkManifest): Boolean {
        if (remote.versionCode < installedCode) return false
        if (remote.versionCode > installedCode) return true
        if (!isDigestChannel(remote.channel)) return false
        val local = installedSha?.trim()?.lowercase().orEmpty()
        if (local.isEmpty()) return false
        return local != remote.sha256.lowercase()
    }
}
