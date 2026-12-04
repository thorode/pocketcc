package com.pocketcc.mobile

import org.json.JSONObject
import java.util.Base64

/**
 * 登录凭证解析（纯 JVM，可单测）：
 * - 导出/导入都只认 `topwar_*_serverToken` 扁平 JSON，值为裸 Base64 token；
 * - 命中 canonical key 优先，否则取第一个形态合法的别名键；
 * - token 形态与 popup/auto-login 同口径：Base64 解得 UTF-8，逗号字段 ≥2 且平台字段非空。
 *
 * JSON 读取留在 [parse]，键值选择与形态校验拆到 [select]/[isTokenShaped]，避免单测依赖 org.json。
 */
object PccCredentialParser {

    /** 回放源真键：installAutoLogin 只认这个键。 */
    const val CANONICAL_KEY = "topwar_app_serverToken"

    /** token 正常远小于这个长度；防异常文件卡住 Base64 解码。 */
    const val MAX_TOKEN_CHARS = 8192

    /** 形似凭证键，可带 topwar_ 前缀与平台段。 */
    val TOKEN_KEY_RE = Regex("^(?:topwar_)?(?:[a-z]+_)?serverToken$", RegexOption.IGNORE_CASE)

    /** 导入文件解析结果：token 原文与来源键（用于提示归一）。 */
    data class ParsedToken(val token: String, val sourceKey: String)

    /**
     * 解析导入 JSON：必须是对象；值必须是字符串且形态合法。
     * @param text 文件正文
     * @return 裸 token 与来源键；没有合法 token 时返回 null
     */
    fun parse(text: String): ParsedToken? {
        val obj = try {
            JSONObject(text)
        } catch (e: Exception) {
            return null
        }
        val entries = mutableListOf<Pair<String, String?>>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            entries += key to (obj.opt(key) as? String)
        }
        return select(entries)
    }

    /**
     * 从键值对中选出要导入的 token。
     * @param entries 键 → 原始值（非字符串用 null 占位）
     * @return canonical 优先，其次第一个合法别名键；都不合法返回 null
     */
    fun select(entries: List<Pair<String, String?>>): ParsedToken? {
        var canonical: ParsedToken? = null
        var first: ParsedToken? = null
        for ((key, raw) in entries) {
            val token = raw?.trim() ?: continue
            if (!isTokenShaped(token)) continue
            val candidate = ParsedToken(token, key)
            when {
                key == CANONICAL_KEY -> canonical = candidate
                first == null && TOKEN_KEY_RE.matches(key) -> first = candidate
            }
        }
        return canonical ?: first
    }

    /**
     * 与 popup/auto-login 同口径：Base64 解得 UTF-8，逗号字段 ≥2 且平台字段非空。
     * 同时接受标准与 URL-safe 字母表，缺省填充位自动补齐。
     * @param token 裸 token
     * @return 形态是否合法
     */
    fun isTokenShaped(token: String): Boolean {
        if (token.length < 8 || token.length > MAX_TOKEN_CHARS) return false
        return try {
            val normalized = token.replace('-', '+').replace('_', '/')
            val padded = normalized + "=".repeat((4 - normalized.length % 4) % 4)
            val decoded = String(Base64.getDecoder().decode(padded), Charsets.UTF_8)
            val fields = decoded.split(',')
            fields.size >= 2 && fields[1].isNotBlank()
        } catch (e: IllegalArgumentException) {
            false
        }
    }
}
