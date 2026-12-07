package com.pocketcc.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.webkit.WebView
import android.widget.Toast
import org.json.JSONObject
import org.json.JSONTokener
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 登录凭证的原生入口（长按桌面图标 → 凭证导入导出 / 清除账号登录）。
 *
 * 与浏览器 popup 的约定保持一致：
 * - 凭证只读写游戏页 localStorage，零网络外发；
 * - 导出格式是扁平 JSON，值为裸 Base64 token；
 * - 导入接受扁平 token JSON、扩展单账号 .txt 与「导出全部」v2 .json；
 *   统一归一到 topwar_app_serverToken，多账号文件选一个导入（游戏页只有一个回放位）；
 * - 写入后刷新页面，由 installAutoLogin 重放。
 *
 * 这里不记录 token 原文，只提示键名/数量/文件名。
 */
class PccCredentials(
    private val activity: Activity,
    private val webView: WebView,
    private val bridge: PccBridge,
    private val gameUrl: String,
) {
    private var dialog: AlertDialog? = null

    /** Activity 已销毁/WebView 已重建后，迟到的文件回调不再作用到旧页面。 */
    private var disposed = false

    /** 打开凭证菜单：导出、导入、清除登录。 */
    fun showMenu() {
        if (!ready()) return
        dismiss()
        dialog = AlertDialog.Builder(activity, DIALOG_THEME)
            .setTitle("登录凭证")
            .setItems(
                arrayOf(
                    "导出当前账号凭证",
                    "导入凭证文件",
                    "清除账号登录",
                ),
            ) { _, which ->
                when (which) {
                    0 -> confirmExport()
                    1 -> pickImportFile()
                    2 -> confirmClear()
                }
            }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /**
     * 直接进入导入流程（无凭证首启引导用，不经菜单）。
     * 与菜单里的「导入凭证文件」共用同一套校验/确认/写入逻辑。
     */
    fun startImport() {
        if (!ready()) return
        pickImportFile()
    }

    /** 导出前二次确认：导出文件等同账号登录权限。 */
    private fun confirmExport() {
        confirm(
            "导出登录凭证",
            "导出的 JSON 包含账号登录 token，等同账号登录权限；请只保存在本机，不要转发。继续？",
        ) { doExport() }
    }

    /** 读取游戏页全部 topwar_*_serverToken，剥掉 localStorage 的 JSON 壳后落盘。 */
    private fun doExport() {
        if (!ready()) return
        webView.evaluateJavascript(READ_TOKENS_JS) { raw ->
            if (disposed) return@evaluateJavascript
            val payload = try {
                JSONTokener(raw).nextValue() as? String
            } catch (e: Exception) {
                null
            }
            if (payload == null) {
                showInfo("导出失败", "读取游戏页凭证时返回了无法解析的数据。")
                return@evaluateJavascript
            }
            val tokens = try {
                JSONObject(payload)
            } catch (e: Exception) {
                showInfo("导出失败", "凭证 JSON 解析失败。")
                return@evaluateJavascript
            }
            if (tokens.length() == 0) {
                showInfo("没有可导出的凭证", "游戏页当前没有 topwar_*_serverToken；请先正常登录一次。")
                return@evaluateJavascript
            }
            val name = "pocketcc-credentials-" +
                SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(Date()) + ".json"
            if (!bridge.saveTextFile(name, tokens.toString(2))) {
                showInfo("导出失败", "无法写入下载目录，详见系统日志/重试。")
            }
        }
    }

    /** 选择要导入的凭证 JSON；文件大小和形态都在读取后校验。 */
    private fun pickImportFile() {
        if (!ready()) return
        dismiss()
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/json"
            putExtra(
                Intent.EXTRA_MIME_TYPES,
                arrayOf("application/json", "text/plain", "application/octet-stream"),
            )
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            @Suppress("DEPRECATION")
            activity.startActivityForResult(intent, IMPORT_REQUEST)
        } catch (e: ActivityNotFoundException) {
            showInfo("无法导入", "系统没有可用的文件选择器。")
        }
    }

    /**
     * Activity 转发文件选择结果。
     * @return true 表示本 requestCode 已被消费
     */
    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        if (requestCode != IMPORT_REQUEST) return false
        if (disposed) return true
        if (resultCode != Activity.RESULT_OK) {
            toast("已取消导入")
            return true
        }
        val uri = data?.data
        if (uri == null) {
            showInfo("导入失败", "没有拿到文件地址。")
            return true
        }
        importFile(uri)
        return true
    }

    /** 读取并校验文件：单账号直接确认，多账号先选一个，确认后写入 canonical key 并刷新。 */
    private fun importFile(uri: Uri) {
        val bytes = readLimited(uri)
        if (bytes == null) {
            showInfo("导入失败", "文件读取失败，或超过 2 MiB 上限。")
            return
        }
        val parsed = try {
            PccCredentialParser.parse(String(bytes, Charsets.UTF_8).removePrefix("\uFEFF").trim())
        } catch (e: Exception) {
            null
        }
        if (parsed == null) {
            showInfo(
                "导入失败",
                "没有找到形态合法的登录凭证：支持本机导出的扁平 JSON、" +
                    "扩展单账号 .txt 与「导出全部」.json。",
            )
            return
        }
        // 最近登录的排前面；v2 聚合文件常含多个账号，与扩展列表同序更有辨识度
        val accounts = parsed.accounts.sortedByDescending { it.lastLoginTime }
        if (accounts.size == 1) {
            confirmAndWrite(accounts[0], parsed.sourceKey)
        } else {
            chooseAccount(accounts) { picked -> confirmAndWrite(picked, null) }
        }
    }

    /** 单个账号的覆盖确认与写入；sourceKey 仅扁平格式带出（提示键名归一）。 */
    private fun confirmAndWrite(account: PccCredentialParser.ParsedAccount, sourceKey: String?) {
        hasCurrentToken { current ->
            if (disposed) return@hasCurrentToken
            val overwrite = if (current) "当前已有登录凭证，导入会覆盖。" else "导入后会刷新游戏页。"
            val normalized = if (sourceKey != null && sourceKey != CANONICAL_KEY) {
                "键名将归一：$sourceKey → $CANONICAL_KEY。"
            } else {
                ""
            }
            val who = if (account.name.isNotBlank()) "「${account.name}」" else ""
            confirm("导入登录凭证", "将导入${who}凭证。\n$overwrite$normalized\n继续？") {
                writeToken(account.token)
            }
        }
    }

    /** 多账号文件：按最近登录排序列一个单选表，导入其中一个。 */
    private fun chooseAccount(
        accounts: List<PccCredentialParser.ParsedAccount>,
        onPick: (PccCredentialParser.ParsedAccount) -> Unit,
    ) {
        if (!ready()) return
        dismiss()
        dialog = AlertDialog.Builder(activity, DIALOG_THEME)
            .setTitle("选择要导入的账号")
            .setItems(accounts.map { it.label() }.toTypedArray()) { _, which -> onPick(accounts[which]) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    /** 选择列表行文案：备注名 · 区服；缺名时用 uid 后 6 位兜底（与扩展一致）。 */
    private fun PccCredentialParser.ParsedAccount.label(): String {
        val who = name.ifBlank {
            if (uid.isNotEmpty()) "账号 ${uid.takeLast(6)}" else "未命名账号"
        }
        return if (serverId > 0) "$who · s$serverId" else who
    }

    /** 清除前确认；只清登录态键，不动 PocketCC 配置和 IndexedDB。 */
    fun confirmClear() {
        if (!ready()) return
        confirm(
            "清除账号登录",
            "将清除本机缓存的登录凭证并返回登录页；PocketCC 设置不会删除。继续？",
        ) { doClear() }
    }

    private fun doClear() {
        if (!ready()) return
        webView.evaluateJavascript(CLEAR_TOKENS_JS) { raw ->
            if (disposed) return@evaluateJavascript
            val removed = try {
                (JSONTokener(raw).nextValue() as? Number)?.toInt() ?: 0
            } catch (e: Exception) {
                0
            }
            toast(if (removed > 0) "已清除 $removed 项登录凭证，正在返回登录页" else "没有可清除的登录凭证")
            webView.loadUrl(gameUrl)
        }
    }

    /** 写入 token（补回游戏 LocalStorageUtils 需要的 JSON 字符串壳）并刷新。 */
    private fun writeToken(token: String) {
        if (!ready()) return
        val js = "(function(){localStorage.setItem('" + CANONICAL_KEY + "', JSON.stringify(" +
            JSONObject.quote(token) + ")); location.reload();})()"
        webView.evaluateJavascript(js, null)
        toast("凭证已写入，正在刷新游戏页")
    }

    /** 读取文件并硬限制 2 MiB，避免把导入面变成内存放大器。 */
    private fun readLimited(uri: Uri): ByteArray? {
        return try {
            activity.contentResolver.openInputStream(uri)?.use { input ->
                val out = java.io.ByteArrayOutputStream()
                val buf = ByteArray(8192)
                var total = 0
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    total += n
                    if (total > MAX_IMPORT_BYTES) return null
                    out.write(buf, 0, n)
                }
                out.toByteArray()
            }
        } catch (e: Exception) {
            null
        }
    }

    /** 当前页面是否已有 canonical token，用于导入前的覆盖提示。 */
    private fun hasCurrentToken(callback: (Boolean) -> Unit) {
        webView.evaluateJavascript("localStorage.getItem('$CANONICAL_KEY')") { raw ->
            val value = try {
                JSONTokener(raw).nextValue()
            } catch (e: Exception) {
                null
            }
            callback(value is String && value.isNotBlank())
        }
    }

    /** 统一确认框；点确定后自动关闭菜单/上一次对话框。 */
    private fun confirm(title: String, message: String, onOk: () -> Unit) {
        if (!ready()) return
        dismiss()
        dialog = AlertDialog.Builder(activity, DIALOG_THEME)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton(android.R.string.ok) { _, _ -> onOk() }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun showInfo(title: String, message: String) {
        if (!ready()) return
        dismiss()
        dialog = AlertDialog.Builder(activity, DIALOG_THEME)
            .setTitle(title)
            .setMessage(message)
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun toast(message: String) {
        if (activity.isFinishing || activity.isDestroyed) return
        Toast.makeText(activity, message, Toast.LENGTH_LONG).show()
    }

    private fun ready(): Boolean =
        !disposed && !activity.isFinishing && !activity.isDestroyed

    /** Activity 销毁/WebView 重建时释放对话框，避免窗口泄漏。 */
    fun dispose() {
        disposed = true
        dismiss()
    }

    private fun dismiss() {
        dialog?.dismiss()
        dialog = null
    }

    private companion object {
        /** 与 PccWebChromeClient 的文件选择 requestCode 分开。 */
        const val IMPORT_REQUEST = 0x5045

        /** 回放源真键：installAutoLogin 只认这个键。 */
        const val CANONICAL_KEY = PccCredentialParser.CANONICAL_KEY

        /** 与设置备份共用 2 MiB 上限。 */
        const val MAX_IMPORT_BYTES = 2 * 1024 * 1024

        /** 系统对话框主题，避免继承 Fullscreen 主题铺满整屏。 */
        val DIALOG_THEME = android.R.style.Theme_Material_Dialog_Alert

        /** 导出：收集全部 token，剥一层 JSON 字符串壳；只返回剥壳后的裸 token。 */
        val READ_TOKENS_JS = """
            (function(){
              var out={};
              for(var i=0;i<localStorage.length;i++){
                var k=localStorage.key(i);
                if(!k || !/^topwar_.*_serverToken$/.test(k)) continue;
                var v=localStorage.getItem(k);
                if(!v) continue;
                try { var inner=JSON.parse(v); out[k]=typeof inner==='string'?inner:v; }
                catch(e){ out[k]=v; }
              }
              return JSON.stringify(out);
            })()
        """.trimIndent()

        /** 清除登录：token 别名 + 登录流程相关键；不碰 pocketcc.* 配置。 */
        val CLEAR_TOKENS_JS = """
            (function(){
              var re=/^topwar_.*_serverToken$/;
              var exact={
                topwar_app_loginFlowArgs:1,
                topwar_app_gameServer:1,
                topwar_app_code:1,
                topwar_app_webgameqqCode:1
              };
              var removed=0;
              for(var i=localStorage.length-1;i>=0;i--){
                var k=localStorage.key(i);
                if(k && (re.test(k) || exact[k])){ localStorage.removeItem(k); removed++; }
              }
              return removed;
            })()
        """.trimIndent()
    }
}
