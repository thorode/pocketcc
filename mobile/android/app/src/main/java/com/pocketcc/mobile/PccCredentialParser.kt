package com.pocketcc.mobile

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.util.Base64

/**
 * 登录凭证解析（纯 JVM，可单测）：
 * - 认三种导入文件：扁平 `topwar_*_serverToken` JSON、扩展单账号记录（.txt）、扩展 v2 聚合 JSON；
 * - 记录内 token 键 `serverInfoToken` 优先、`token` 兜底（扩展新旧导出同口径，后者为冗余兼容字段）；
 * - uid / 区服优先取 token 自述（[0]=serverId、[10]=uid），记录字段兜底；
 * - token 形态与 popup/auto-login 同口径：Base64 解得 UTF-8，逗号字段 ≥2 且平台字段非空。
 *
 * JSON 读取留在 [parse]，树遍历与键值判据拆到 [collect]/[select]/[isTokenShaped]，避免单测依赖 org.json。
 */
object PccCredentialParser {

    /** 回放源真键：installAutoLogin 只认这个键。 */
    const val CANONICAL_KEY = "topwar_app_serverToken"

    /** token 正常远小于这个长度；防异常文件卡住 Base64 解码。 */
    const val MAX_TOKEN_CHARS = 8192

    /** 形似凭证键，可带 topwar_ 前缀与平台段。 */
    val TOKEN_KEY_RE = Regex("^(?:topwar_)?(?:[a-z]+_)?serverToken$", RegexOption.IGNORE_CASE)

    /** 秒级时间戳与毫秒级的分界（与扩展 accounts-io 同值）。 */
    private const val MS_THRESHOLD = 1e12

    /** 扁平 token JSON 的键选择结果：token 原文与来源键（用于提示归一）。 */
    data class ParsedToken(val token: String, val sourceKey: String)

    /** 导入文件中的一个账号；uid/name 缺失时留空，只影响选择列表展示。 */
    data class ParsedAccount(
        val uid: String,
        val name: String,
        val serverId: Int,
        val lastLoginTime: Long,
        val token: String,
    )

    /**
     * 文件解析结果。
     * @property accounts 候选账号（v2 聚合/记录数组可多个，按文件顺序）
     * @property sourceKey 扁平 token JSON 的来源键（用于提示归一）；其余格式为 null
     */
    data class ParsedFile(val accounts: List<ParsedAccount>, val sourceKey: String?)

    /**
     * 解析导入 JSON：顶层可为对象或数组；没有合法 token 时返回 null。
     * @param text 文件正文（调用方负责去 BOM 与 trim）
     * @return 候选账号与来源信息；完全无法识别时返回 null
     */
    fun parse(text: String): ParsedFile? {
        val root = try {
            JSONTokener(text).nextValue()
        } catch (e: Exception) {
            return null
        }
        return collect(toPlain(root))
    }

    /**
     * 从已解析的 JSON 树提取候选账号，供 [parse] 与单测共用。
     * 识别顺序：数组 → v2 聚合 → accounts 信封 → 单账号记录 → 扁平 token JSON。
     * @param root JSON 树（Map/List/基础类型）
     * @return 候选账号；没有任何合法 token 时返回 null
     */
    fun collect(root: Any?): ParsedFile? = when (root) {
        is List<*> -> fromRecords(root)
        is Map<*, *> -> fromObject(root)
        else -> null
    }

    /**
     * 从键值对中选出要导入的 token（扁平格式旧口径）。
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
     * @param token 裸 token
     * @return 形态是否合法
     */
    fun isTokenShaped(token: String): Boolean = tokenFields(token) != null

    /** 记录数组（旧脚本数组 / {accounts:[…]} 信封）→ 账号列表；同 uid 保留首条。 */
    private fun fromRecords(rows: List<*>): ParsedFile? {
        val byKey = LinkedHashMap<String, ParsedAccount>()
        for (row in rows) {
            val account = accountFromRecord(row as? Map<*, *>, null) ?: continue
            val key = account.uid.ifEmpty { account.token }
            if (!byKey.containsKey(key)) byKey[key] = account
        }
        return if (byKey.isEmpty()) null else ParsedFile(byKey.values.toList(), null)
    }

    /** 顶层对象：按扩展 accounts-io 的识别顺序分派。 */
    private fun fromObject(map: Map<*, *>): ParsedFile? {
        val entries = map["entries"]
        if (number(map["v"])?.toInt() == 2 && entries is Map<*, *>) {
            val accounts = entries.entries.mapNotNull { (key, value) ->
                accountFromRecord(value as? Map<*, *>, key as? String)
            }
            return if (accounts.isEmpty()) null else ParsedFile(accounts, null)
        }
        val rows = map["accounts"]
        if (rows is List<*>) return fromRecords(rows)
        if (map.containsKey("Uid") || map.containsKey("uid") ||
            map.containsKey("serverInfoToken") || map.containsKey("token")
        ) {
            val account = accountFromRecord(map, null) ?: return null
            return ParsedFile(listOf(account), null)
        }
        return fromFlat(map)
    }

    /**
     * 旧扁平 token JSON：按历史口径只取一个（canonical 优先，否则第一个合法别名键）。
     * 游戏页只有一个回放位，多取无意义。
     */
    private fun fromFlat(map: Map<*, *>): ParsedFile? {
        val entries = map.entries.mapNotNull { (key, value) ->
            val k = key as? String ?: return@mapNotNull null
            k to (value as? String)
        }
        val picked = select(entries) ?: return null
        val account = accountFromToken(picked.token) ?: return null
        return ParsedFile(listOf(account), picked.sourceKey)
    }

    /**
     * 单条账号记录归一：token 键 `serverInfoToken` 优先、`token` 兜底；
     * uid 优先 token 自述，其次 uid/Uid/entries 键；name 取 name/username。
     */
    private fun accountFromRecord(raw: Map<*, *>?, fallbackUid: String?): ParsedAccount? {
        if (raw == null) return null
        val token = ((raw["serverInfoToken"] ?: raw["token"]) as? String)?.trim() ?: return null
        val account = accountFromToken(token) ?: return null
        val claimed = digits(raw["uid"]) ?: digits(raw["Uid"]) ?: digits(fallbackUid)
        val name = ((raw["name"] ?: raw["username"]) as? String)?.trim().orEmpty()
        val recordServer = number(raw["serverId"])?.toInt() ?: 0
        return ParsedAccount(
            uid = account.uid.ifEmpty { claimed ?: "" },
            name = name,
            serverId = account.serverId.takeIf { it > 0 } ?: recordServer,
            lastLoginTime = toMs(raw["lastLoginTime"]),
            token = token,
        )
    }

    /** token → 账号骨架：uid/区服取自述字段 [10]/[0]；形态不合法返回 null。 */
    private fun accountFromToken(token: String): ParsedAccount? {
        val fields = tokenFields(token) ?: return null
        val uid = fields.getOrNull(10)?.takeIf { it.isNotEmpty() && it.all(Char::isDigit) }.orEmpty()
        val serverId = fields.getOrNull(0)?.takeIf { it.isNotEmpty() && it.all(Char::isDigit) }
            ?.toIntOrNull() ?: 0
        return ParsedAccount(uid = uid, name = "", serverId = serverId, lastLoginTime = 0, token = token)
    }

    /**
     * 解出 token 的逗号字段；形态不合法返回 null。
     * 同时接受标准与 URL-safe 字母表，缺省填充位自动补齐。
     */
    private fun tokenFields(token: String): List<String>? {
        if (token.length < 8 || token.length > MAX_TOKEN_CHARS) return null
        return try {
            val normalized = token.replace('-', '+').replace('_', '/')
            val padded = normalized + "=".repeat((4 - normalized.length % 4) % 4)
            val decoded = String(Base64.getDecoder().decode(padded), Charsets.UTF_8)
            val fields = decoded.split(',')
            if (fields.size >= 2 && fields[1].isNotBlank()) fields else null
        } catch (e: IllegalArgumentException) {
            null
        }
    }

    /** org.json 树转纯 Map/List，collect 与单测不依赖 org.json。 */
    private fun toPlain(value: Any?): Any? = when (value) {
        is JSONObject -> {
            val out = LinkedHashMap<String, Any?>()
            val keys = value.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                out[key] = toPlain(value.opt(key))
            }
            out
        }
        is JSONArray -> (0 until value.length()).map { toPlain(value.opt(it)) }
        else -> value
    }

    /** 数字归一：Number 或数字字符串。 */
    private fun number(value: Any?): Double? = when (value) {
        is Number -> value.toDouble()
        is String -> value.trim().toDoubleOrNull()
        else -> null
    }

    /** uid 归一：org.json 会把大整数解成 Long，这里统一转十进制串并校验纯数字。 */
    private fun digits(value: Any?): String? {
        val text = when (value) {
            is Number -> value.toLong().toString()
            is String -> value.trim()
            else -> return null
        }
        return text.takeIf { it.isNotEmpty() && it.all(Char::isDigit) }
    }

    /** 时间归一：秒级自动乘 1000；无效/非正数返回 0（与扩展 accounts-io 同口径）。 */
    private fun toMs(value: Any?): Long {
        val n = number(value) ?: return 0
        if (n <= 0) return 0
        return if (n < MS_THRESHOLD) (n * 1000).toLong() else n.toLong()
    }
}
