package com.retrogamelib.vitrine

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

/**
 * 宿主设置的唯一读写入口。Web 和原生对话框都走这里，不再各自拼 SharedPreferences。
 * SharedPreferences 是同步落盘语义 + apply 异步写入；对这几个低频设置足够稳定。
 */
class HostSettingsRepository(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)

    init {
        if (!prefs.contains(MainActivity.PREF_AUTO_START)) {
            prefs.edit().putBoolean(MainActivity.PREF_AUTO_START, true).apply()
        }
    }

    fun getServerUrl(): String {
        return prefs.getString(MainActivity.PREF_REMOTE_URL, "")?.trim()?.trimEnd('/').orEmpty()
    }

    fun setServerUrl(url: String): String {
        val clean = url.trim().trimEnd('/')
        if (clean.isNotEmpty()) {
            prefs.edit().putString(MainActivity.PREF_REMOTE_URL, clean).apply()
        }
        return getServerUrl()
    }

    fun isAutoStartOnBoot(): Boolean = prefs.getBoolean(MainActivity.PREF_AUTO_START, true)

    fun setAutoStartOnBoot(enabled: Boolean): Boolean {
        prefs.edit().putBoolean(MainActivity.PREF_AUTO_START, enabled).apply()
        return enabled
    }

    fun isHomeLauncherEnabled(): Boolean {
        val comp = ComponentName(appContext, "${appContext.packageName}.HomeLauncherAlias")
        return appContext.packageManager.getComponentEnabledSetting(comp) ==
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED
    }

    fun setHomeLauncherEnabled(enabled: Boolean): Boolean {
        val comp = ComponentName(appContext, "${appContext.packageName}.HomeLauncherAlias")
        val state = if (enabled) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        } else {
            PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        }
        appContext.packageManager.setComponentEnabledSetting(
            comp,
            state,
            PackageManager.DONT_KILL_APP
        )
        return enabled
    }
}
