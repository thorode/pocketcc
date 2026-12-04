package com.pocketcc.mobile

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.annotation.RequiresApi
import java.io.File

/**
 * 下载目录落盘：Android 10+ 优先 MediaStore（出现在系统「下载」里），
 * MediaStore 不可用或旧系统则落应用外部下载目录（无需存储权限）。
 * 设置备份与 dashcam 导出共用，避免两套权限兜底逻辑漂移。
 */
object PccStorage {

    /**
     * 把字节写入下载目录。
     * @param name 已净化的文件名
     * @param mime MIME 类型（决定系统识别方式）
     * @param bytes 文件内容
     * @return 成功时的可读位置（用于 toast）；失败返回 null
     */
    fun saveToDownloads(context: Context, name: String, mime: String, bytes: ByteArray): String? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveToMediaStore(context, name, mime, bytes)?.let { return it }
        }
        return saveToAppDownloads(context, name, bytes)
    }

    /** Android 10+：MediaStore 下载区，文件对文件管理器/其它 App 可见。 */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveToMediaStore(
        context: Context,
        name: String,
        mime: String,
        bytes: ByteArray,
    ): String? {
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/PocketCC")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
        return try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: run {
                runCatching { resolver.delete(uri, null, null) }
                return null
            }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            if (resolver.update(uri, values, null, null) <= 0) {
                runCatching { resolver.delete(uri, null, null) }
                return null
            }
            "下载/PocketCC/$name"
        } catch (e: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            null
        }
    }

    /** 旧系统 / MediaStore 失败时的兜底：应用外部下载目录，无需存储权限。 */
    private fun saveToAppDownloads(context: Context, name: String, bytes: ByteArray): String? {
        return try {
            val base = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
            val dir = File(base, "PocketCC").apply { mkdirs() }
            File(dir, name).writeBytes(bytes)
            "应用下载目录/PocketCC/$name"
        } catch (e: Exception) {
            null
        }
    }
}
