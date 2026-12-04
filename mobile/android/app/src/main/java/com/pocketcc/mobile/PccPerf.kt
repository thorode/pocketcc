package com.pocketcc.mobile

import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.util.ArrayDeque

/**
 * 启动链路性能埋点：统一 TAG「PccPerf」，每条日志带「距进程启动的毫秒数」。
 *
 * 只写 logcat，不参与任何业务判断；dev 包用 `adb logcat -s PccPerf` 即可取
 * 「冷启动 → 页面加载 → 壳注入 → 远程体执行 → 面板挂载」各段耗时。
 * native 与页面侧（PccBridge.perfMark）共用同一 TAG，按时间顺序合并观察。
 *
 * 另外承担一处低频运维门控：渲染进程自动恢复的限流（[allowRendererRecovery]），
 * 与埋点共用「进程内时长基准」，不引入额外状态类。
 */
object PccPerf {
    const val TAG = "PccPerf"

    /** 渲染进程恢复限流窗口：10 分钟内最多允许 [RECOVERY_LIMIT] 次自动恢复 */
    private const val RECOVERY_WINDOW_MS = 10 * 60 * 1000L

    /** 窗口内自动恢复次数上限：超限转错误页，由用户手动重启，避免崩溃循环烧电烧流量 */
    private const val RECOVERY_LIMIT = 3

    /** 最近若干次自动恢复的 elapsedRealtime 时间戳（升序，滑动窗口右端为最新） */
    private val recoveryStamps = ArrayDeque<Long>()

    /** 距进程启动的毫秒数（API 24+，minSdk 26 恒可用） */
    fun sinceStartMs(): Long = SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime()

    /**
     * 记一条时间戳事件。
     * @param event 事件名（可带 :key=value 形式的现场信息）
     */
    fun mark(event: String) {
        Log.i(TAG, "${sinceStartMs()}ms $event")
    }

    /**
     * 申请一次渲染进程自动恢复额度：滑动窗口内最多 [RECOVERY_LIMIT] 次，
     * 额度通过则记入本次时间戳（调用方随即重建 WebView）。
     * @return true=允许本次自动恢复；false=窗口内次数超限
     */
    @Synchronized
    fun allowRendererRecovery(): Boolean {
        val now = SystemClock.elapsedRealtime()
        while (recoveryStamps.isNotEmpty() && now - recoveryStamps.first >= RECOVERY_WINDOW_MS) {
            recoveryStamps.pollFirst()
        }
        if (recoveryStamps.size >= RECOVERY_LIMIT) return false
        recoveryStamps.addLast(now)
        return true
    }
}
