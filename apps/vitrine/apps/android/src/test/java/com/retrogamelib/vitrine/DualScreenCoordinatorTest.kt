package com.retrogamelib.vitrine

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DualScreenCoordinatorTest {
    private class RecordingEndpoint : DualScreenEndpoint {
        val payloads = mutableListOf<JSONObject>()
        override fun deliverDualPayload(payloadJson: String) {
            payloads.add(JSONObject(payloadJson))
        }
    }

    private fun snapshot(seq: Int, game: String): JSONObject =
        JSONObject().put("kind", "snapshot").put("seq", seq)
            .put("snapshot", JSONObject().put("selectedGameId", game))

    private fun command(type: String, seq: Int): JSONObject =
        JSONObject().put("kind", "command").put("seq", seq)
            .put("command", JSONObject().put("type", type).put("gameId", "g$seq"))

    @Test
    fun latestSnapshotIsReplayedWhenAuxiliaryAttaches() {
        val coordinator = DualScreenCoordinator()
        val primary = RecordingEndpoint()
        val auxiliary = RecordingEndpoint()
        coordinator.attach(HostRole.PRIMARY, primary)

        assertTrue(coordinator.publish(HostRole.PRIMARY, snapshot(1, "first")))
        assertTrue(coordinator.publish(HostRole.PRIMARY, snapshot(2, "second")))

        // 副屏还没 attach 时不会丢；attach 后只补发最新的一份。
        coordinator.attach(HostRole.AUXILIARY, auxiliary)
        assertEquals(1, auxiliary.payloads.size)
        assertEquals(2, auxiliary.payloads[0].getInt("seq"))
        assertEquals("second", auxiliary.payloads[0].getJSONObject("snapshot").getString("selectedGameId"))
    }

    @Test
    fun auxiliaryCommandIsForwardedToPrimary() {
        val coordinator = DualScreenCoordinator()
        val primary = RecordingEndpoint()
        val auxiliary = RecordingEndpoint()
        coordinator.attach(HostRole.PRIMARY, primary)
        coordinator.attach(HostRole.AUXILIARY, auxiliary)

        assertTrue(coordinator.publish(HostRole.AUXILIARY, command("SELECT_GAME", 7)))
        assertEquals(1, primary.payloads.size)
        assertEquals("SELECT_GAME", primary.payloads[0].getJSONObject("command").getString("type"))
        assertEquals(7, primary.payloads[0].getInt("seq"))
    }

    @Test
    fun commandsAreQueuedUntilPrimaryReattaches() {
        val coordinator = DualScreenCoordinator()
        val primary = RecordingEndpoint()
        val auxiliary = RecordingEndpoint()
        coordinator.attach(HostRole.AUXILIARY, auxiliary)

        assertTrue(coordinator.publish(HostRole.AUXILIARY, command("REQUEST_SNAPSHOT", 1)))
        assertTrue(coordinator.publish(HostRole.AUXILIARY, command("SELECT_GAME", 2)))
        assertEquals(0, primary.payloads.size)

        coordinator.attach(HostRole.PRIMARY, primary)
        assertEquals(2, primary.payloads.size)
        assertEquals("REQUEST_SNAPSHOT", primary.payloads[0].getJSONObject("command").getString("type"))
        assertEquals("SELECT_GAME", primary.payloads[1].getJSONObject("command").getString("type"))
    }

    @Test
    fun rolesCannotPublishWrongMessageKinds() {
        val coordinator = DualScreenCoordinator()
        val primary = RecordingEndpoint()
        val auxiliary = RecordingEndpoint()
        coordinator.attach(HostRole.PRIMARY, primary)
        coordinator.attach(HostRole.AUXILIARY, auxiliary)

        assertFalse(coordinator.publish(HostRole.AUXILIARY, snapshot(1, "bad")))
        assertFalse(coordinator.publish(HostRole.PRIMARY, command("SELECT_GAME", 1)))
        assertFalse(coordinator.publish(HostRole.PRIMARY, JSONObject().put("kind", "unknown")))
        assertEquals(0, primary.payloads.size)
        assertEquals(0, auxiliary.payloads.size)
    }

    @Test
    fun closingAuxiliaryDropsCachedSessionState() {
        val coordinator = DualScreenCoordinator()
        val primary = RecordingEndpoint()
        val auxiliary1 = RecordingEndpoint()
        val auxiliary2 = RecordingEndpoint()
        coordinator.attach(HostRole.PRIMARY, primary)
        coordinator.attach(HostRole.AUXILIARY, auxiliary1)
        coordinator.publish(HostRole.PRIMARY, snapshot(1, "old"))
        assertEquals(1, auxiliary1.payloads.size)

        coordinator.detach(HostRole.AUXILIARY, auxiliary1)
        coordinator.attach(HostRole.AUXILIARY, auxiliary2)
        // 不把上一轮会话的快照泄漏给新窗口；上屏重新发布后会收到。
        assertEquals(0, auxiliary2.payloads.size)
        coordinator.publish(HostRole.PRIMARY, snapshot(1, "new"))
        assertEquals(1, auxiliary2.payloads.size)
        assertEquals("new", auxiliary2.payloads[0].getJSONObject("snapshot").getString("selectedGameId"))
    }
}
