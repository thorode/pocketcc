package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Base64

/**
 * 凭证解析回归护栏：守住导入面最容易踩的坑（键优先级、Base64 形态、URL-safe、超长）。
 * 只测纯 JVM 逻辑；JSON 读取依赖 org.json，留给真机验证。
 */
class PccCredentialParserTest {

    private fun token(vararg fields: String): String =
        Base64.getEncoder().encodeToString(fields.joinToString(",").toByteArray())

    @Test
    fun canonicalKeyWinsOverAliases() {
        val alias = token("uid-a", "server-a", "extra")
        val canonical = token("uid-b", "server-b")
        val picked = PccCredentialParser.select(
            listOf(
                "topwar_ios_serverToken" to alias,
                PccCredentialParser.CANONICAL_KEY to canonical,
            ),
        )
        assertEquals(canonical, picked?.token)
        assertEquals(PccCredentialParser.CANONICAL_KEY, picked?.sourceKey)
    }

    @Test
    fun firstValidAliasWhenCanonicalMissing() {
        val first = token("uid-1", "server-1")
        val second = token("uid-2", "server-2")
        val picked = PccCredentialParser.select(
            listOf(
                "unrelated" to second,
                "topwar_android_serverToken" to first,
                "topwar_ios_serverToken" to second,
            ),
        )
        assertEquals(first, picked?.token)
        assertEquals("topwar_android_serverToken", picked?.sourceKey)
    }

    @Test
    fun ignoresUnknownAndNonStringEntries() {
        val picked = PccCredentialParser.select(
            listOf(
                "pocketcc.settings" to token("uid", "server"),
                "topwar_app_serverToken" to null,
            ),
        )
        assertNull(picked)
    }

    @Test
    fun rejectsMissingPlatformField() {
        assertFalse(PccCredentialParser.isTokenShaped(token("uid-only")))
        assertFalse(PccCredentialParser.isTokenShaped(token("uid", " ")))
    }

    @Test
    fun rejectsNonBase64AndTooShort() {
        assertFalse(PccCredentialParser.isTokenShaped("plain-text-token"))
        assertFalse(PccCredentialParser.isTokenShaped("abc"))
        assertFalse(PccCredentialParser.isTokenShaped(""))
    }

    @Test
    fun acceptsUrlSafeAlphabetWithoutPadding() {
        // 0xFB/0xFF 让 URL-safe 编码出现 - 或 _，且解码后第二字段非空
        val bytes = byteArrayOf(
            'u'.code.toByte(),
            'i'.code.toByte(),
            'd'.code.toByte(),
            ','.code.toByte(),
            0xFB.toByte(),
            0xFF.toByte(),
        )
        val urlSafe = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        assertTrue(urlSafe.contains('-') || urlSafe.contains('_'))
        assertTrue(PccCredentialParser.isTokenShaped(urlSafe))
    }

    @Test
    fun rejectsOversizedToken() {
        val oversized = "A".repeat(PccCredentialParser.MAX_TOKEN_CHARS + 1)
        assertFalse(PccCredentialParser.isTokenShaped(oversized))
    }
}
