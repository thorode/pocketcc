package com.pocketcc.mobile

import java.net.URI

/**
 * WebView 资源缓存的准入判据（纯逻辑，JVM 单测覆盖）。
 *
 * 只放行「同源 + 静态后缀 + 内容寻址」的请求：Cocos 构建产物把内容哈希写进文件名
 * （index.d9c92.js / config.a51c0.json / cocos2d-js-min.276a5.js），URL 一变即新资源，
 * 本地副本可以永久复用；不带哈希的 URL 可能与动态接口共路径，一律交还 WebView 走网络。
 */
object PccCachePolicy {
    /** 游戏页所在 COS 域名（与 MainActivity.GAME_ORIGIN 同口径）。 */
    const val GAME_HOST = "warh5.rivergame.net"

    private const val GAME_PATH_PREFIX = "/webgame/"

    /** 内容寻址文件名：name.<5~8 位小写 hex>.<ext>。 */
    private val HASHED_NAME = Regex("""^.+\.([0-9a-f]{5,8})\.[a-z0-9]{1,8}$""")

    /** 版本查询串：哈希之外的另一种版本标注（?v=<bundle 哈希>）。 */
    private val VERSION_QUERY = Regex("""^v=[0-9a-f]{4,12}$""", RegexOption.IGNORE_CASE)

    private val STATIC_EXTENSIONS = setOf(
        "js", "json", "css", "png", "jpg", "jpeg", "webp", "gif", "svg", "ico",
        "mp3", "ogg", "wav", "m4a", "ttf", "otf", "woff", "woff2",
        "atlas", "plist", "bin", "pkm", "skel",
    )

    private val MIME_BY_EXTENSION = mapOf(
        "js" to "application/javascript",
        "json" to "application/json",
        "css" to "text/css",
        "png" to "image/png",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "webp" to "image/webp",
        "gif" to "image/gif",
        "svg" to "image/svg+xml",
        "ico" to "image/x-icon",
        "mp3" to "audio/mpeg",
        "ogg" to "audio/ogg",
        "wav" to "audio/wav",
        "m4a" to "audio/mp4",
        "ttf" to "font/ttf",
        "otf" to "font/otf",
        "woff" to "font/woff",
        "woff2" to "font/woff2",
        "atlas" to "text/plain",
        "plist" to "text/plain",
        "bin" to "application/octet-stream",
        "pkm" to "application/octet-stream",
        "skel" to "application/octet-stream",
    )

    /**
     * 是否属于可缓存范围：https + 游戏域 + /webgame/ 下 + 静态后缀。
     * @param url 请求地址
     */
    fun isCacheable(url: String): Boolean {
        val uri = parse(url) ?: return false
        if (uri.scheme?.equals("https", true) != true) return false
        if (uri.host?.equals(GAME_HOST, true) != true) return false
        val path = uri.rawPath.orEmpty()
        if (!path.startsWith(GAME_PATH_PREFIX)) return false
        val ext = extensionOf(path) ?: return false
        return ext in STATIC_EXTENSIONS
    }

    /**
     * 是否内容寻址（可永久缓存）：文件名带哈希，且无查询串或仅带 ?v=<hash>。
     * @param url 请求地址
     */
    fun isImmutable(url: String): Boolean {
        val uri = parse(url) ?: return false
        if (!HASHED_NAME.matches(uri.rawPath.orEmpty().substringAfterLast('/'))) return false
        val query = uri.rawQuery ?: return true
        return query.isEmpty() || VERSION_QUERY.matches(query)
    }

    /**
     * 按后缀给 MIME（服务端未给 Content-Type 时的兜底）。
     * @param urlOrPath 完整 URL 或路径
     * @return 未知后缀返回 null
     */
    fun contentTypeFor(urlOrPath: String): String? {
        val path = parse(urlOrPath)?.rawPath ?: urlOrPath
        val ext = extensionOf(path) ?: return null
        return MIME_BY_EXTENSION[ext]
    }

    /** 取路径最后一段的后缀（小写）；没有后缀时返回 null。 */
    private fun extensionOf(path: String): String? {
        val name = path.substringAfterLast('/')
        val dot = name.lastIndexOf('.')
        if (dot <= 0 || dot == name.length - 1) return null
        return name.substring(dot + 1).lowercase()
    }

    private fun parse(url: String): URI? = try {
        URI(url)
    } catch (e: Exception) {
        null
    }
}
