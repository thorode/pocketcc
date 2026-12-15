package com.pocketcc.mobile

import android.content.Context
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.GZIPInputStream

/**
 * 游戏静态资源的本地持久缓存（接入 WebViewClient.shouldInterceptRequest）。
 *
 * 缓存位选 filesDir 而非 cacheDir：系统清缓存/空间回收不会带走它，
 * 这是相对 Chromium 自带 HTTP 缓存在「二次冷启动省流量」上的主要增益。
 * 只接管哈希命名的同源静态资源（判据见 [PccCachePolicy]），其余请求返回 null 交还 WebView，
 * 保持原有网络语义。目录按 URL 的 sha256 前两位分片，单文件 + JSON 旁文件（类型/长度/ETag）。
 *
 * 开关：`SharedPreferences("pcc_webcache").getBoolean("enabled", true)`，改完下次启动生效。
 */
class PccWebCache(context: Context) {

    private val app = context.applicationContext
    private val root = File(app.filesDir, "pcc/webcache")
    private val prefs = app.getSharedPreferences("pcc_webcache", Context.MODE_PRIVATE)

    /** 同 URL 并发请求只下一次（多个入口可能同时要同一资源）。 */
    private val inflight = ConcurrentHashMap<String, CountDownLatch>()

    private val hits = AtomicInteger()
    private val misses = AtomicInteger()
    private val failures = AtomicInteger()
    private val storedBytes = AtomicLong()

    /**
     * 第二阶段（无哈希资源条件再验证）候选：同源 + 静态后缀但不满足内容寻址的 URL。
     * 只去重记录并打点，不改变透传行为；真机跑几页后从 PccPerf 评估这类资源的量与分布。
     */
    private val phase2Candidates = LinkedHashSet<String>()

    /** 目录总占用（懒初始化：首次落盘扫盘一次，之后按新增累加）。 */
    private val knownBytes = AtomicLong(-1)

    /** 旁文件里的 Content-Type，命中时免去每请求一次读盘。 */
    private val typeCache = ConcurrentHashMap<String, String>()

    /**
     * 拦截入口：命中本地副本直接回 200；未命中时由本类代下载并落盘后回放。
     * 任何不确定的情况都返回 null，让 WebView 走原生网络，保证不破坏页面加载。
     * @param request WebView 资源请求（后台线程调用）
     * @return 本地响应；null 表示交还 WebView
     */
    fun intercept(request: WebResourceRequest): WebResourceResponse? {
        if (!prefs.getBoolean(PREF_ENABLED, true)) return null
        if (request.method != "GET" || request.isForMainFrame) return null
        // Range 请求（音视频拖动）本地回 200 全量会破坏语义，直接放行
        if (request.requestHeaders.keys.any { it.equals("Range", ignoreCase = true) }) return null
        val url = request.url?.toString() ?: return null
        if (!PccCachePolicy.isCacheable(url)) return null
        if (!PccCachePolicy.isImmutable(url)) {
            notePhase2Candidate(url)
            return null
        }

        val key = keyOf(url)
        readHit(key, url)?.let {
            hits.incrementAndGet()
            return it
        }

        val latch = CountDownLatch(1)
        val prev = inflight.putIfAbsent(url, latch)
        if (prev != null) {
            // 别处正在下同一份：等它落盘后直接读，避免双份流量
            try {
                if (!prev.await(WAIT_TIMEOUT_MS, TimeUnit.MILLISECONDS)) return null
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
                return null
            }
            return readHit(key, url)?.also { hits.incrementAndGet() }
        }
        try {
            // 等锁期间可能已被落盘，先二次确认
            readHit(key, url)?.let {
                hits.incrementAndGet()
                return it
            }
            val res = fetchAndStore(url, key)
            if (res != null) misses.incrementAndGet()
            return res
        } finally {
            inflight.remove(url)
            latch.countDown()
        }
    }

    /** 把整页的命中/落盘统计合并成一条 PccPerf 日志，供 `adb logcat -s PccPerf` 对比。 */
    fun logSummary() {
        val h = hits.getAndSet(0)
        val m = misses.getAndSet(0)
        val f = failures.getAndSet(0)
        val bytes = storedBytes.getAndSet(0L)
        val cand = synchronized(phase2Candidates) { phase2Candidates.size }
        if (h + m + f == 0 && cand == 0) return
        PccPerf.mark("webcache:hit=$h:miss=$m:fail=$f:new=${bytes / (1024 * 1024)}MB:cand=$cand")
    }

    /**
     * 记录第二阶段候选（仅观测）：去重、每进程最多 [PHASE2_CANDIDATE_LOG_LIMIT] 条，
     * 命中数写进整页汇总，逐条路径打 `webcache:cand:<path?query>`。
     */
    private fun notePhase2Candidate(url: String) {
        val added = synchronized(phase2Candidates) {
            if (phase2Candidates.size >= PHASE2_CANDIDATE_LOG_LIMIT) false
            else phase2Candidates.add(url)
        }
        if (!added) return
        val uri = try {
            URI(url)
        } catch (e: Exception) {
            null
        }
        val path = uri?.rawPath ?: url
        val query = uri?.rawQuery
        PccPerf.mark("webcache:cand:$path" + if (query.isNullOrEmpty()) "" else "?$query")
    }

    /** 下载并落盘；返回可直接交给 WebView 的响应，失败返回 null（走原生网络）。 */
    private fun fetchAndStore(url: String, key: String): WebResourceResponse? {
        val tmp = File(root, "$key.tmp")
        var conn: HttpURLConnection? = null
        try {
            val c = URI(url).toURL().openConnection() as? HttpURLConnection ?: return null
            conn = c
            c.connectTimeout = CONNECT_TIMEOUT_MS
            c.readTimeout = READ_TIMEOUT_MS
            c.instanceFollowRedirects = true
            // 让服务端按 gzip 传输（引擎包 1.49MB → 383KB），落盘存解压后的明文
            c.setRequestProperty("Accept-Encoding", "gzip")
            if (c.responseCode != 200) return null
            val encoding = c.contentEncoding?.trim()?.lowercase()
            if (encoding != null && encoding != "gzip" && encoding != "identity") return null
            val declared = c.getHeaderField("Content-Length")?.toLongOrNull() ?: -1L
            if (declared > MAX_FILE_BYTES) return null
            val type = c.contentType.orEmpty()
            // 200 + text/html 只会是错误页/跳转页，不能当静态资产缓存
            if (type.startsWith("text/html", ignoreCase = true)) return null

            root.mkdirs()
            var total = 0L
            var overflow = false
            val source: InputStream =
                if (encoding == "gzip") GZIPInputStream(c.inputStream) else c.inputStream
            source.use { input ->
                FileOutputStream(tmp).use { out ->
                    val buf = ByteArray(BUFFER_BYTES)
                    while (!overflow) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_FILE_BYTES) {
                            overflow = true
                            break
                        }
                        out.write(buf, 0, n)
                    }
                }
            }
            if (overflow || total <= 0L) {
                tmp.delete()
                failures.incrementAndGet()
                return null
            }

            val bin = binFile(key)
            bin.parentFile?.mkdirs()
            if (bin.exists()) bin.delete()
            if (!tmp.renameTo(bin)) {
                tmp.delete()
                if (!bin.isFile) {
                    failures.incrementAndGet()
                    return null
                }
            }
            writeMeta(key, url, type, c.getHeaderField("ETag"), bin.length())
            storedBytes.addAndGet(bin.length())
            noteStored(bin.length())
            if (bin.length() >= BIG_FILE_LOG_BYTES) {
                PccPerf.mark("webcache:store:${bin.length() / 1024}KB:${url.substringAfterLast('/')}")
            }
            return openBin(bin, url, type)
        } catch (e: Exception) {
            tmp.delete()
            failures.incrementAndGet()
            return null
        } finally {
            conn?.disconnect()
        }
    }

    /** 读本地副本；文件缺失/损坏一律当未命中。 */
    private fun readHit(key: String, url: String): WebResourceResponse? {
        val bin = binFile(key)
        if (!bin.isFile || bin.length() <= 0L) return null
        return openBin(bin, url, readMetaType(key))
    }

    /**
     * 拼响应：服务端 Content-Type 优先（可能带 charset），缺失时按后缀兜底。
     * CORS 头必须回放——字体与带 crossorigin 的加载会做 CORS 校验。
     */
    private fun openBin(file: File, url: String, storedType: String?): WebResourceResponse? {
        val stream = try {
            FileInputStream(file)
        } catch (e: Exception) {
            null
        } ?: return null
        val raw = storedType?.takeIf { it.isNotBlank() && !isGenericType(it) }
            ?: PccCachePolicy.contentTypeFor(url)
            ?: GENERIC_TYPE
        val semi = raw.indexOf(';')
        val mime = (if (semi >= 0) raw.substring(0, semi) else raw).trim()
        val charset = CHARSET_FROM_TYPE.find(raw)?.groupValues?.get(1)
        val headers = mapOf(
            "Access-Control-Allow-Origin" to "*",
            "Access-Control-Allow-Methods" to "GET",
        )
        return WebResourceResponse(mime, charset, 200, "OK", headers, stream)
    }

    private fun isGenericType(type: String): Boolean =
        type.trim().startsWith(GENERIC_TYPE, ignoreCase = true)

    private fun writeMeta(key: String, url: String, type: String, etag: String?, size: Long) {
        val tmp = File(root, "$key.meta.tmp")
        try {
            val obj = JSONObject()
                .put("url", url)
                .put("type", type)
                .put("size", size)
            if (!etag.isNullOrBlank()) obj.put("etag", etag)
            tmp.writeText(obj.toString())
            val meta = metaFile(key)
            if (meta.exists()) meta.delete()
            if (!tmp.renameTo(meta)) tmp.delete()
            if (type.isNotBlank()) typeCache[key] = type
        } catch (e: Exception) {
            tmp.delete()
        }
    }

    private fun readMetaType(key: String): String? {
        typeCache[key]?.let { return it }
        return try {
            val meta = metaFile(key)
            val type = if (!meta.isFile) {
                null
            } else {
                JSONObject(meta.readText()).optString("type").takeIf { it.isNotBlank() }
            }
            if (type != null) typeCache[key] = type
            type
        } catch (e: Exception) {
            null
        }
    }

    /**
     * 容量兜底：版本迭代会不断产生新哈希文件名，旧副本永远不会再被引用；
     * 超过总量上限时按最久未修改先淘汰，避免跨版本无限堆积。
     */
    @Synchronized
    private fun noteStored(size: Long) {
        if (knownBytes.get() < 0) {
            knownBytes.set(treeUsage())
        } else {
            knownBytes.addAndGet(size)
        }
        if (knownBytes.get() <= MAX_CACHE_BYTES) return
        trimTo(MAX_CACHE_BYTES * 8 / 10)
    }

    private fun treeUsage(): Long {
        var sum = 0L
        root.walkTopDown().forEach { if (it.isFile) sum += it.length() }
        return sum
    }

    private fun trimTo(target: Long) {
        val entries = mutableListOf<File>()
        root.walkTopDown().forEach {
            if (it.isFile && (it.name.endsWith(".bin") || it.name.endsWith(".meta"))) entries += it
        }
        entries.sortBy { it.lastModified() }
        var total = entries.sumOf { it.length() }
        for (entry in entries) {
            if (total <= target) break
            total -= entry.length()
            entry.delete()
        }
        knownBytes.set(total)
    }

    /** URL → 定长键：URL 里什么字符都可能有，sha256 免去转义与路径长度问题。 */
    private fun keyOf(url: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(url.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { b -> "%02x".format(b.toInt() and 0xff) }
    }

    private fun binFile(key: String): File = File(root, "${key.substring(0, 2)}/$key.bin")

    private fun metaFile(key: String): File = File(root, "${key.substring(0, 2)}/$key.meta")

    private companion object {
        const val PREF_ENABLED = "enabled"
        const val CONNECT_TIMEOUT_MS = 8_000
        const val READ_TIMEOUT_MS = 20_000
        const val WAIT_TIMEOUT_MS = 30_000L
        const val BUFFER_BYTES = 64 * 1024

        /** 单文件上限：实测最大分包含 21MB，留一倍余量 */
        const val MAX_FILE_BYTES = 64L * 1024 * 1024

        /** 目录总量上限：覆盖全部热资源绰绰有余；超限按最久未修改淘汰到 80% */
        const val MAX_CACHE_BYTES = 512L * 1024 * 1024
        const val BIG_FILE_LOG_BYTES = 1024L * 1024
        const val GENERIC_TYPE = "application/octet-stream"

        /** 第二阶段候选去重日志上限：每进程最多打这么多条，防止动态参数 URL 刷屏 */
        const val PHASE2_CANDIDATE_LOG_LIMIT = 200
        val CHARSET_FROM_TYPE = Regex("""charset\s*=\s*"?([\w-]+)""", RegexOption.IGNORE_CASE)
    }
}
