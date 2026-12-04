package com.pocketcc.mobile

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.URL
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

/**
 * 受控 HTTPS GET：升级通道（正文/清单/APK）只允许 OSS 桶，响应体限长。
 * 与 PccBridge.httpGet 同一边界，供原生侧更新器复用（网页世界碰不到这个入口）。
 */
object PccHttps {

    /** 升级通道所在 OSS 桶；换桶时与 PccBridge 同步。 */
    const val ALLOWED_HOST = "pocketcc.oss-cn-beijing.aliyuncs.com"

    /**
     * 同步 GET（调用方自己放后台线程）。
     * @param url https 地址，host 必须在白名单内
     * @param timeoutMs 连接/读超时（连接最多 5s）
     * @param maxBytes 响应体上限，超过直接失败
     * @return 原始字节
     */
    fun get(url: String, timeoutMs: Int, maxBytes: Int): ByteArray {
        val conn = open(url, timeoutMs)
        try {
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            var total = 0L
            openInput(conn).use {
                while (true) {
                    val n = it.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > maxBytes) throw IOException("body too large")
                    out.write(buf, 0, n)
                }
            }
            return out.toByteArray()
        } finally {
            conn.disconnect()
        }
    }

    /**
     * 流式下载到文件，边下边算 sha256（APK 十几 MB，不整包进内存）。
     * @param url https 地址，host 必须在白名单内
     * @param timeoutMs 连接/读超时（连接最多 5s）
     * @param maxBytes 文件体积上限，超过直接失败并删除半成品
     * @param dest 目标文件（失败时会被清理）
     * @param onProgress 进度回调（已下载字节, 总字节；总长未知时为 -1），在调用线程触发
     * @return 下载内容的 sha256（64 位小写 hex）
     */
    fun getToFile(
        url: String,
        timeoutMs: Int,
        maxBytes: Long,
        dest: File,
        onProgress: ((Long, Long) -> Unit)? = null,
    ): String {
        val conn = open(url, timeoutMs)
        try {
            val totalBytes = conn.contentLengthLong.toLong()
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(8192)
            var total = 0L
            openInput(conn).use { input ->
                FileOutputStream(dest).use { out ->
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > maxBytes) throw IOException("body too large")
                        digest.update(buf, 0, n)
                        out.write(buf, 0, n)
                        onProgress?.invoke(total, totalBytes)
                    }
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xFF) }
        } catch (e: Exception) {
            dest.delete()
            throw e
        } finally {
            conn.disconnect()
        }
    }

    /** 建立连接并做基址白名单校验。 */
    private fun open(url: String, timeoutMs: Int): HttpsURLConnection {
        val parsed = URL(url)
        if (parsed.protocol != "https") throw IOException("https only")
        if (!parsed.host.equals(ALLOWED_HOST, ignoreCase = true)) {
            throw IOException("host not allowed: ${parsed.host}")
        }
        if (parsed.port != -1 && parsed.port != 443) {
            throw IOException("port not allowed: ${parsed.port}")
        }
        return (parsed.openConnection() as HttpsURLConnection).apply {
            connectTimeout = minOf(5000, timeoutMs)
            readTimeout = timeoutMs
            requestMethod = "GET"
            useCaches = false
            setRequestProperty("Cache-Control", "no-cache")
        }
    }

    /** 校验响应码并返回正文流。 */
    private fun openInput(conn: HttpsURLConnection): InputStream {
        val code = conn.responseCode
        if (code !in 200..299) throw IOException("http $code")
        return conn.inputStream ?: throw IOException("no body")
    }
}
