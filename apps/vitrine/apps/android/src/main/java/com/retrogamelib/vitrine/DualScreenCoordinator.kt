package com.retrogamelib.vitrine

import org.json.JSONObject
import java.util.ArrayDeque

/** 一个屏幕 WebView 的投递端点；HostBridge 实现它。 */
interface DualScreenEndpoint {
    fun deliverDualPayload(payloadJson: String)
}

/**
 * 原生双屏状态协调器（主线程串行访问）。
 *
 * Web 不再直接把 JSON 投给“另一块 WebView”：
 *  - 上屏发布 snapshot → 协调器保存最新状态并投递副屏；
 *  - 副屏发布 command → 协调器转给上屏；上屏暂时不在时先排队；
 *  - 副屏 WebView 重建/首次加载 → 立即收到协调器里最新的 snapshot；
 *  - 关闭副屏 → 快照和待处理命令一起清理，离屏后不会泄漏旧会话状态。
 */
class DualScreenCoordinator {
    private var primary: DualScreenEndpoint? = null
    private var auxiliary: DualScreenEndpoint? = null
    private var latestSnapshot: JSONObject? = null
    private val pendingCommands = ArrayDeque<JSONObject>()

    fun attach(role: HostRole, endpoint: DualScreenEndpoint) {
        when (role) {
            HostRole.PRIMARY -> {
                primary = endpoint
                flushPendingCommands()
            }
            HostRole.AUXILIARY -> {
                auxiliary = endpoint
                latestSnapshot?.let { endpoint.deliverDualPayload(it.toString()) }
            }
        }
    }

    fun detach(role: HostRole, endpoint: DualScreenEndpoint) {
        when (role) {
            HostRole.PRIMARY -> {
                if (primary === endpoint) primary = null
            }
            HostRole.AUXILIARY -> {
                if (auxiliary === endpoint) {
                    auxiliary = null
                    // 关闭副屏视为一次双屏会话结束：下一次打开必须等上屏发来新状态。
                    latestSnapshot = null
                    pendingCommands.clear()
                }
            }
        }
    }

    /**
     * @return true 表示消息类型与发送角色匹配并已接纳（不代表副屏在上屏）。
     */
    fun publish(role: HostRole, payload: JSONObject): Boolean {
        return when (payload.optString("kind")) {
            "snapshot" -> {
                if (role != HostRole.PRIMARY) return false
                latestSnapshot = payload
                auxiliary?.deliverDualPayload(payload.toString())
                true
            }
            "command" -> {
                if (role != HostRole.AUXILIARY) return false
                val target = primary
                if (target != null) {
                    target.deliverDualPayload(payload.toString())
                } else {
                    // 上屏 reload / WebView 重建时短暂缺席，保留最近命令，避免丢操作。
                    while (pendingCommands.size >= MAX_PENDING_COMMANDS) pendingCommands.removeFirst()
                    pendingCommands.addLast(payload)
                }
                true
            }
            else -> false
        }
    }

    fun hasAuxiliaryEndpoint(): Boolean = auxiliary != null

    fun clearForSessionEnd() {
        latestSnapshot = null
        pendingCommands.clear()
    }

    private fun flushPendingCommands() {
        val target = primary ?: return
        while (pendingCommands.isNotEmpty()) {
            target.deliverDualPayload(pendingCommands.removeFirst().toString())
        }
    }

    companion object {
        private const val MAX_PENDING_COMMANDS = 16
    }
}
