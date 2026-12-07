package com.pocketcc.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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

    /** 造一个角色级 token：[0]=serverId、[1]=platform、[10]=uid（与游戏自描述字段同口径）。 */
    private fun roleToken(uid: String, serverId: Int, platform: String = "webgame"): String =
        token(serverId.toString(), platform, "accKey", "x", "1796408857976", "x", "x", "x", "x", "x", uid, "", "0", "2")

    @Test
    fun collectV2AggregateEntries() {
        val root = mapOf(
            "v" to 2,
            "entries" to mapOf(
                // 键名故意与 token 自述不同：uid 应以 token 自述为准（与扩展同口径）
                "stale-key" to mapOf(
                    "name" to "3828-文古",
                    "serverInfoToken" to roleToken("11981629951662", 3828),
                    "lastLoginTime" to 1796408857976L,
                ),
                "stale-key-2" to mapOf(
                    "name" to "4402-晚风",
                    "serverInfoToken" to roleToken("14179309129759", 4402),
                    "lastLoginTime" to 1796411321289L,
                ),
            ),
        )
        val parsed = PccCredentialParser.collect(root)
        assertNotNull(parsed)
        assertEquals(2, parsed!!.accounts.size)
        assertEquals("11981629951662", parsed.accounts[0].uid)
        assertEquals("3828-文古", parsed.accounts[0].name)
        assertEquals(3828, parsed.accounts[0].serverId)
        assertEquals(1796408857976L, parsed.accounts[0].lastLoginTime)
        assertNull(parsed.sourceKey)
    }

    @Test
    fun collectSingleAccountRecord() {
        // 扩展单账号 .txt：token 与 serverInfoToken 同值，秒级 lastLoginTime，Uid 为大整数
        val root = mapOf(
            "token" to roleToken("15596140531952", 4336),
            "serverInfoToken" to roleToken("15596140531952", 4336),
            "serverId" to 4336,
            "platform" to "webgame",
            "username" to "4336-文古",
            "Uid" to 15596140531952L,
            "lastLoginTime" to 1796436235L,
            "updateTime" to 1796436389006L,
        )
        val parsed = PccCredentialParser.collect(root)
        assertNotNull(parsed)
        assertEquals(1, parsed!!.accounts.size)
        val account = parsed.accounts[0]
        assertEquals("15596140531952", account.uid)
        assertEquals("4336-文古", account.name)
        assertEquals(4336, account.serverId)
        assertEquals(1796436235000L, account.lastLoginTime)
    }

    @Test
    fun collectRecordWithOnlyLegacyTokenField() {
        val parsed = PccCredentialParser.collect(
            mapOf(
                "token" to roleToken("15596140531952", 4336),
                "username" to "4336-文古",
            ),
        )
        assertNotNull(parsed)
        assertEquals(1, parsed!!.accounts.size)
        assertEquals("15596140531952", parsed.accounts[0].uid)
    }

    @Test
    fun collectRecordWithoutLegacyTokenField() {
        // 扩展若去掉冗余 token 字段：仅 serverInfoToken 的单账号记录也必须可导入
        val parsed = PccCredentialParser.collect(
            mapOf(
                "serverInfoToken" to roleToken("15596140531952", 4336),
                "serverId" to 4336,
                "username" to "4336-文古",
                "Uid" to 15596140531952L,
                "lastLoginTime" to 1796436235L,
            ),
        )
        assertNotNull(parsed)
        assertEquals(1, parsed!!.accounts.size)
        assertEquals("15596140531952", parsed.accounts[0].uid)
        assertEquals("4336-文古", parsed.accounts[0].name)
        assertEquals(4336, parsed.accounts[0].serverId)
    }

    @Test
    fun collectAccountsEnvelopeDedupesByUid() {
        val row = mapOf("name" to "甲", "serverInfoToken" to roleToken("10001", 4001))
        val parsed = PccCredentialParser.collect(
            mapOf("accounts" to listOf(row, row + ("name" to "乙"))),
        )
        assertNotNull(parsed)
        assertEquals(1, parsed!!.accounts.size)
        assertEquals("甲", parsed.accounts[0].name)
    }

    @Test
    fun collectTopLevelArray() {
        val parsed = PccCredentialParser.collect(
            listOf(mapOf("serverInfoToken" to roleToken("10002", 4002))),
        )
        assertNotNull(parsed)
        assertEquals(1, parsed!!.accounts.size)
        assertEquals("10002", parsed.accounts[0].uid)
    }

    @Test
    fun collectSkipsInvalidRecordsInV2() {
        val parsed = PccCredentialParser.collect(
            mapOf(
                "v" to 2,
                "entries" to mapOf(
                    "bad" to mapOf("serverInfoToken" to "plain-text-token"),
                    "good" to mapOf("serverInfoToken" to roleToken("10003", 4003)),
                ),
            ),
        )
        assertNotNull(parsed)
        assertEquals(1, parsed!!.accounts.size)
        assertEquals("10003", parsed.accounts[0].uid)
    }

    @Test
    fun collectFlatJsonKeepsCanonicalSourceKey() {
        val canonical = roleToken("10004", 4004)
        val parsed = PccCredentialParser.collect(
            mapOf(
                "topwar_ios_serverToken" to roleToken("10005", 4005),
                PccCredentialParser.CANONICAL_KEY to canonical,
            ),
        )
        assertNotNull(parsed)
        assertEquals(1, parsed!!.accounts.size)
        assertEquals(canonical, parsed.accounts[0].token)
        assertEquals(PccCredentialParser.CANONICAL_KEY, parsed.sourceKey)
    }
}
