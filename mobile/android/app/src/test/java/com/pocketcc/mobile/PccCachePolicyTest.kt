package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 资源缓存准入判据的回归护栏：守住「只缓存哈希命名的同源静态资源」这条边界。
 * 纯 JVM 逻辑，不依赖 Android 运行时。
 */
class PccCachePolicyTest {

    private fun game(path: String, query: String = ""): String =
        "https://warh5.rivergame.net/webgame/$path${if (query.isEmpty()) "" else "?$query"}"

    @Test
    fun hashedBundleAssetsAreCacheableAndImmutable() {
        val urls = listOf(
            game("cocos2d-js-min.276a5.js"),
            game("assets/resources/config.a51c0.json"),
            game("assets/Script/index.a6072.js"),
            game("assets/subpack2/index.d9c92.js"),
            game("style-mobile.1917d.css"),
            game("favicon.53fe4.ico"),
        )
        for (url in urls) {
            assertTrue(url, PccCachePolicy.isCacheable(url))
            assertTrue(url, PccCachePolicy.isImmutable(url))
        }
    }

    @Test
    fun versionQueryIsAllowed() {
        val url = game("assets/resources/import/00/00057157-b64a-4501-9550-fdd1d71e0d0a.a51c0.json", "v=a51c0")
        assertTrue(PccCachePolicy.isCacheable(url))
        assertTrue(PccCachePolicy.isImmutable(url))
    }

    @Test
    fun timeBucketQueryMakesHtmlUncacheable() {
        // 入口 HTML 每 2 分钟换 ?t= 时间桶：后缀不在静态集，也不可内容寻址
        val html = game("index.html", "t=123456789")
        assertFalse(PccCachePolicy.isCacheable(html))
        assertFalse(PccCachePolicy.isImmutable(html))
    }

    @Test
    fun unhashedAssetsAreNotImmutable() {
        // 无哈希的 URL 可能与动态接口共路径：缓存层必须放行网络
        val url = game("assets/resources/import/00/00057157-b64a-4501-9550-fdd1d71e0d0a.json")
        assertTrue(PccCachePolicy.isCacheable(url))
        assertFalse(PccCachePolicy.isImmutable(url))
    }

    @Test
    fun strangeQueryIsNotImmutable() {
        val url = game("assets/Script/index.a6072.js", "t=123456")
        assertFalse(PccCachePolicy.isImmutable(url))
    }

    @Test
    fun otherHostsSchemesAndPathsAreRejected() {
        assertFalse(PccCachePolicy.isCacheable("https://example.com/webgame/index.a6072.js"))
        assertFalse(PccCachePolicy.isCacheable("http://warh5.rivergame.net/webgame/index.a6072.js"))
        assertFalse(PccCachePolicy.isCacheable("https://warh5.rivergame.net/other/index.a6072.js"))
        assertFalse(PccCachePolicy.isCacheable("https://cdn.aihelp.net.cn/webchatv6/aihelp.js"))
    }

    @Test
    fun contentTypesFallBackByExtension() {
        assertEquals("application/javascript", PccCachePolicy.contentTypeFor(game("a.276a5.js")))
        assertEquals("application/json", PccCachePolicy.contentTypeFor("/assets/config.a51c0.json"))
        assertEquals("text/css", PccCachePolicy.contentTypeFor("/webgame/style-mobile.1917d.css"))
        assertEquals("image/png", PccCachePolicy.contentTypeFor("/native/1c/1c96.abc12.png"))
        assertEquals("audio/mpeg", PccCachePolicy.contentTypeFor("/sound/a.12345.mp3"))
        assertNull(PccCachePolicy.contentTypeFor("/webgame/index.html"))
        assertNull(PccCachePolicy.contentTypeFor("/webgame/file"))
    }
}
