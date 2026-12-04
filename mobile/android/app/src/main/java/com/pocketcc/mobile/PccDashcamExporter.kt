package com.pocketcc.mobile

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import java.io.BufferedOutputStream
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * dashcam 录制/日志一键导出：长按桌面图标 → 导出排障记录。
 *
 * 输入是应用私有目录 files/dashcam/{rec,log} 下的 ndjson（含 8 MiB 轮转出的 .1 旧档），
 * 输出是系统下载目录下的 zip。只取最近 [MAX_FILES] 个文件、原始总量不超过 [MAX_ZIP_BYTES]，
 * 避免长期挂机后一次导出把内存和存储同时打满。
 */
object PccDashcamExporter {

    /** 单次导出原始数据上限（压缩前）；正常排障远小于此。 */
    private const val MAX_ZIP_BYTES = 32L * 1024 * 1024

    /** 单次导出文件数上限：优先保留最近修改的会话。 */
    private const val MAX_FILES = 50

    private val main = Handler(Looper.getMainLooper())

    /**
     * 后台打包并落盘，结果用 toast 回报。
     * @param context Activity 或 Application（内部只取 applicationContext）
     */
    fun export(context: Context) {
        val app = context.applicationContext
        val dir = File(app.filesDir, "dashcam")
        val files = collect(dir)
        if (files.isEmpty()) {
            toast(app, "没有可导出的 dashcam 记录")
            return
        }
        Thread {
            val result = runCatching { buildZip(dir, files) }
            result.onSuccess { bytes ->
                val stamp = SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(Date())
                val name = "pocketcc-dashcam-$stamp.zip"
                val where = PccStorage.saveToDownloads(app, name, "application/zip", bytes)
                toast(
                    app,
                    if (where != null) "已导出 ${files.size} 个记录到 $where" else "导出失败：无法写入下载目录",
                )
            }.onFailure {
                toast(app, "导出失败：${it.message ?: it.javaClass.simpleName}")
            }
        }.start()
    }

    /**
     * 收集候选文件：只认 .ndjson，按修改时间从新到旧，累加大小不超上限。
     * @param dir dashcam 根目录（可能不存在）
     * @returns 待打包文件列表（保持从新到旧）
     */
    private fun collect(dir: File): List<File> {
        if (!dir.isDirectory) return emptyList()
        val all = dir.walkTopDown()
            .filter { it.isFile && it.name.endsWith(".ndjson") }
            .sortedByDescending { it.lastModified() }
        val picked = mutableListOf<File>()
        var total = 0L
        for (file in all) {
            if (picked.size >= MAX_FILES) break
            val size = file.length()
            if (total + size > MAX_ZIP_BYTES) continue
            picked += file
            total += size
        }
        return picked
    }

    /**
     * 把文件列表压成 zip 字节；entry 名保留 rec/log 分目录与 .1 后缀。
     * @param root dashcam 根目录
     * @param files 待打包文件（collect 的结果）
     * @returns zip 字节
     */
    private fun buildZip(root: File, files: List<File>): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        ZipOutputStream(BufferedOutputStream(out)).use { zip ->
            for (file in files) {
                val entryName = file.relativeTo(root).invariantSeparatorsPath
                zip.putNextEntry(ZipEntry(entryName))
                file.inputStream().use { it.copyTo(zip) }
                zip.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private fun toast(context: Context, message: String) {
        main.post { Toast.makeText(context, message, Toast.LENGTH_LONG).show() }
    }
}
