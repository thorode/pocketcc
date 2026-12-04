package com.pocketcc.mobile

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.text.InputType
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.EditText
import android.widget.Toast

/**
 * 接管 WebView 的 JS 对话框与文件选择。
 *
 * 不设置 WebChromeClient 时，WebView 会把 window.alert/confirm 静默取消（confirm 恒返回 false），
 * 面板的登出/换号、清缓存、导入确认因此全部失效；<input type=file> 也没有任何响应。
 * 这里把 alert/confirm/prompt 落到原生 AlertDialog，并把文件选择转成系统 ACTION_GET_CONTENT。
 */
class PccWebChromeClient(private val activity: Activity) : WebChromeClient() {

    /** 待回传的文件选择结果；同一时刻只允许一个（新请求会先取消旧的，避免 JS 永久挂起）。 */
    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    /**
     * 供 Activity 转发 onActivityResult。
     * @return true 表示本 requestCode 已被消费，调用方不要再交给 super
     */
    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
        if (requestCode != FILE_CHOOSER_REQUEST) return false
        val callback = filePathCallback ?: return true
        filePathCallback = null
        val uris = if (resultCode == Activity.RESULT_OK) {
            WebChromeClient.FileChooserParams.parseResult(resultCode, data)
        } else {
            // 用户取消：必须回传 null，否则渲染进程会一直等这个回调
            null
        }
        callback.onReceiveValue(uris)
        return true
    }

    override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean {
        AlertDialog.Builder(activity, DIALOG_THEME)
            .setMessage(message)
            .setPositiveButton(android.R.string.ok) { _, _ -> result.confirm() }
            .setOnCancelListener { result.cancel() }
            .show()
        return true
    }

    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean {
        AlertDialog.Builder(activity, DIALOG_THEME)
            .setMessage(message)
            .setPositiveButton(android.R.string.ok) { _, _ -> result.confirm() }
            .setNegativeButton(android.R.string.cancel) { _, _ -> result.cancel() }
            .setOnCancelListener { result.cancel() }
            .show()
        return true
    }

    override fun onJsPrompt(
        view: WebView,
        url: String,
        message: String,
        defaultValue: String?,
        result: JsPromptResult,
    ): Boolean {
        val input = EditText(activity).apply {
            setText(defaultValue ?: "")
            setSelection(text.length)
            inputType = InputType.TYPE_CLASS_TEXT
        }
        AlertDialog.Builder(activity, DIALOG_THEME)
            .setMessage(message)
            .setView(input)
            .setPositiveButton(android.R.string.ok) { _, _ -> result.confirm(input.text.toString()) }
            .setNegativeButton(android.R.string.cancel) { _, _ -> result.cancel() }
            .setOnCancelListener { result.cancel() }
            .show()
        return true
    }

    override fun onShowFileChooser(
        webView: WebView,
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams,
    ): Boolean {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = callback
        val intent = try {
            params.createIntent()
        } catch (e: Exception) {
            // 返回 false 时 WebView 会自行取消请求，不能再回调（回调只允许在返回 true 后调用）
            filePathCallback = null
            return false
        }
        return try {
            activity.startActivityForResult(
                Intent.createChooser(intent, "选择文件"),
                FILE_CHOOSER_REQUEST,
            )
            true
        } catch (e: Exception) {
            filePathCallback = null
            Toast.makeText(activity, "系统没有可用的文件选择器", Toast.LENGTH_LONG).show()
            false
        }
    }

    /** Activity 销毁时取消未完成的文件选择，避免渲染进程一直等待。 */
    fun dispose() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
    }

    private companion object {
        /** 独立 requestCode，避免与 Activity 未来的其它 startActivityForResult 撞车。 */
        const val FILE_CHOOSER_REQUEST = 0x5043

        /** 用系统对话框主题，避免继承 Activity 的 Fullscreen 主题后弹窗铺满整屏。 */
        val DIALOG_THEME = android.R.style.Theme_Material_Dialog_Alert
    }
}
