package com.dockpilot.app.bridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat

// ---------------------------------------------------------------------------
// 后台监控前台服务（P1-6）：常驻低优先级通知让进程在后台保持运行，
// 容器异常告警（die/OOM/unhealthy）经 Rust events.rs 的通知链路发出。
// Android 14+ 要求 foregroundServiceType 显式声明，使用 specialUse。
// ---------------------------------------------------------------------------

class MonitorService : Service() {
    companion object {
        const val CHANNEL_MONITOR = "dockpilot_monitor"
        const val CHANNEL_ALERTS = "dockpilot_alerts"
        const val NOTIFICATION_ID = 20001
        const val EXTRA_CONNECTION = "connectionName"
        const val EXTRA_UPDATE_ONLY = "updateOnly"
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val connectionName = intent?.getStringExtra(EXTRA_CONNECTION) ?: ""
        val updateOnly = intent?.getBooleanExtra(EXTRA_UPDATE_ONLY, false) ?: false

        if (!updateOnly) {
            startForegroundCompat(buildNotification(connectionName))
        } else {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIFICATION_ID, buildNotification(connectionName))
        }
        // START_STICKY：进程被杀后系统尽量重建服务（重建后由应用恢复期重挂监控）
        return START_STICKY
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun createChannels() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val monitor = NotificationChannel(
            CHANNEL_MONITOR,
            "后台监控",
            NotificationManager.IMPORTANCE_MIN
        ).apply {
            description = "保持 DockPilot 后台监控运行"
            setShowBadge(false)
        }
        val alerts = NotificationChannel(
            CHANNEL_ALERTS,
            "容器异常告警",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "容器异常退出 / OOM / 健康检查失败提醒"
        }
        nm.createNotificationChannel(monitor)
        nm.createNotificationChannel(alerts)
    }

    private fun buildNotification(connectionName: String): Notification {
        val contentText = if (connectionName.isEmpty()) "后台监控运行中" else "正在监控：$connectionName"
        // 点击回前台：启动 Activity（singleTask 不会新建实例）
        val launch = packageManager.getLaunchIntentForPackage(packageName)
        val pi = launch?.let {
            android.app.PendingIntent.getActivity(
                this, 0, it,
                android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE
            )
        }
        return NotificationCompat.Builder(this, CHANNEL_MONITOR)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("DockPilot")
            .setContentText(contentText)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(pi)
            .build()
    }
}
