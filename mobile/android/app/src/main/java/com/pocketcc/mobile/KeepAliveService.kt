package com.pocketcc.mobile

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.content.ContextCompat

/**
 * 前台保活：手机系统会冻结后台进程，长会话（自动重连/定时玩法）需要前台服务 + 唤醒锁维持。
 * 仅作进程存活，不参与任何网络与注入逻辑。
 */
class KeepAliveService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null
    private val handler = Handler(Looper.getMainLooper())

    /** 10 小时超时前续期一次：既不永久占锁，也不让长挂机在第 10 小时静默断掉。 */
    private val renewLock = object : Runnable {
        override fun run() {
            acquireLock()
            handler.postDelayed(this, WAKELOCK_RENEW_MS)
        }
    }

    override fun onCreate() {
        super.onCreate()
        createChannel()
        startForeground(NOTIFY_ID, buildNotification())
        acquireLock()
        handler.postDelayed(renewLock, WAKELOCK_RENEW_MS)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (wakeLock?.isHeld != true) acquireLock()
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(renewLock)
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        super.onDestroy()
    }

    /** 获取/续期 PARTIAL_WAKE_LOCK；部分 ROM/模拟器会拒绝，失败时降级为纯前台服务。 */
    private fun acquireLock() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (wakeLock == null) {
            wakeLock = try {
                pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pocketcc:session").apply {
                    setReferenceCounted(false)
                }
            } catch (e: SecurityException) {
                null
            }
        }
        val lock = wakeLock ?: return
        try {
            if (lock.isHeld) lock.release()
            lock.acquire(WAKELOCK_TIMEOUT_MS)
        } catch (e: SecurityException) {
            // 权限/省电策略拒绝：保留前台服务，不影响宿主
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun createChannel() {
        val channel = NotificationChannel(CHANNEL_ID, "游戏会话", NotificationManager.IMPORTANCE_LOW)
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val contentIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("口袋控制中心")
            .setContentText("游戏会话保持中")
            .setContentIntent(contentIntent)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "pcc-session"
        private const val NOTIFY_ID = 1
        private const val WAKELOCK_TIMEOUT_MS = 10 * 60 * 60 * 1000L

        /** 每 8 小时续期一次，留 2 小时余量给系统延迟/Doze。 */
        private const val WAKELOCK_RENEW_MS = 8 * 60 * 60 * 1000L

        /** 启动前台保活（Activity onCreate 调用） */
        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, KeepAliveService::class.java))
        }

        /** 停止保活并释放唤醒锁 */
        fun stop(context: Context) {
            context.stopService(Intent(context, KeepAliveService::class.java))
        }
    }
}
