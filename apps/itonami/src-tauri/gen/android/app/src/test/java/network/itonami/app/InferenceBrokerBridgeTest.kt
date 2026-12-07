package network.itonami.app

import network.awai.inference.broker.BrokerTrustState
import network.awai.inference.broker.SignerPinConfig
import network.awai.inference.broker.SigningCertValidator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class InferenceBrokerBridgeTest {
    private val brokerCertA = "SYNTHETIC-BROKER-A-CERT-SLICE41".toByteArray(Charsets.UTF_8)
    private val itonamiCertB = "SYNTHETIC-ITONAMI-B-CERT-SLICE41".toByteArray(Charsets.UTF_8)
    private val brokerPinA = SigningCertValidator.extractSingleCurrentSignerSha256(false, arrayOf(brokerCertA))!!
    private val itonamiPinB = SigningCertValidator.extractSingleCurrentSignerSha256(false, arrayOf(itonamiCertB))!!

    @Test
    fun failClosedDefaultDenyWhenPinUnsetOrMismatchedOrDevQaInRelease() {
        assertNotEquals(brokerPinA, itonamiPinB)
        assertFalse(SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.RELEASE, "", brokerPinA))
        assertFalse(SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.DEV_QA, "", brokerPinA))
        assertFalse(SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.RELEASE, brokerPinA, itonamiPinB))
        assertFalse(SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.DEV_QA, brokerPinA, itonamiPinB))
        assertFalse(
            SignerPinConfig.isValidBrokerSignerPin(
                SignerPinConfig.BuildProfile.RELEASE,
                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256,
                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256
            )
        )
        assertTrue(SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.RELEASE, brokerPinA, brokerPinA))
    }

    @Test
    fun explicitComponentBindAndInvalidationOnDisconnectOrUpdateOrPinMismatch() {
        val state = BrokerTrustState(
            SignerPinConfig.BuildProfile.RELEASE,
            brokerPinA,
            "network.awai.inference.broker",
            "network.awai.inference.broker.android.AwaiInferenceBrokerService"
        )
        val validV1 = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 1L, brokerPinA, true, true
        )
        val wrongPin = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 1L, itonamiPinB, true, true
        )
        val updatedV2 = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 2L, brokerPinA, true, true
        )

        // Pin mismatch refused pre-bind.
        assertFalse(state.recordPreBind(wrongPin))
        // Explicit valid component + pinned cert accepted pre-bind and on-connect.
        assertTrue(state.recordPreBind(validV1))
        assertTrue(
            state.verifyOnConnect(
                "network.awai.inference.broker",
                "network.awai.inference.broker.android.AwaiInferenceBrokerService",
                validV1
            )
        )
        assertTrue(state.verifyConnectedUnchanged(validV1))

        // Package update invalidates cached state and bumps invalidation epoch.
        val epochBeforeUpdate = state.invalidationEpoch
        assertFalse(state.verifyConnectedUnchanged(updatedV2))
        assertNull(state.connectedSnapshot)
        assertTrue(state.invalidationEpoch > epochBeforeUpdate)

        // Reconnect and verify explicit disconnect invalidates state immediately.
        assertTrue(state.recordPreBind(validV1))
        assertTrue(
            state.verifyOnConnect(
                "network.awai.inference.broker",
                "network.awai.inference.broker.android.AwaiInferenceBrokerService",
                validV1
            )
        )
        val epochBeforeDisconnect = state.invalidationEpoch
        state.invalidate()
        assertNull(state.connectedSnapshot)
        assertTrue(state.invalidationEpoch > epochBeforeDisconnect)
    }

    @Test
    fun projectMinimalStatusExposesOnlyReadyModelReasonAndFailsClosed() {
        val okRaw = """{"ok":true,"remote":false,"runtimeReachable":true,"allowedModels":["gemma3-4b-local"],"activeSessionId":"vmsess-secret","vmInstanceId":"vm-1","accelerator":"Apple M4"}"""
        val ok = InferenceBrokerBridge.projectMinimalStatus(okRaw)
        assertTrue(ok.ready)
        assertEquals("gemma3-4b-local", ok.model)
        assertNull(ok.reason)

        // Unreachable runtime -> ready=false, model=null
        val unreachableRaw = """{"ok":true,"remote":false,"runtimeReachable":false,"allowedModels":["gemma3-4b-local"]}"""
        val unreachable = InferenceBrokerBridge.projectMinimalStatus(unreachableRaw)
        assertFalse(unreachable.ready)
        assertNull(unreachable.model)
        assertEquals("runtime-unavailable", unreachable.reason)

        // Remote spoof -> fail closed
        val remoteRaw = """{"ok":true,"remote":true,"runtimeReachable":true,"allowedModels":["gemma3-4b-local"]}"""
        val remote = InferenceBrokerBridge.projectMinimalStatus(remoteRaw)
        assertFalse(remote.ready)
        assertNull(remote.model)
        assertEquals("broker-unavailable", remote.reason)

        // Unauthorized caller -> caller-denied
        val deniedRaw = """{"ok":false,"error":{"code":"UNAUTHORIZED_CALLER","message":"denied"}}"""
        val denied = InferenceBrokerBridge.projectMinimalStatus(deniedRaw)
        assertFalse(denied.ready)
        assertNull(denied.model)
        assertEquals("caller-denied", denied.reason)

        // Malformed / null -> broker-unavailable
        assertFalse(InferenceBrokerBridge.projectMinimalStatus(null).ready)
        assertFalse(InferenceBrokerBridge.projectMinimalStatus("not-json").ready)
    }

    @Test
    fun invalidateConnectionBumpsConnectionEpoch() {
        val before = InferenceBrokerBridge.currentConnectionEpoch()
        InferenceBrokerBridge.invalidateConnection()
        val after = InferenceBrokerBridge.currentConnectionEpoch()
        assertTrue(after > before)
    }

    @Test
    fun bindRegistrationSeparatedFromConnectedStateUnbindsExactlyOnceOnDisconnectAndRepeatClose() {
        val state = BrokerTrustState(
            SignerPinConfig.BuildProfile.RELEASE,
            brokerPinA,
            "network.awai.inference.broker",
            "network.awai.inference.broker.android.AwaiInferenceBrokerService"
        )
        val validV1 = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 1L, brokerPinA, true, true
        )

        assertTrue(state.recordPreBind(validV1))
        assertTrue(state.markBindInitiated())
        assertTrue(
            state.verifyOnConnect(
                "network.awai.inference.broker",
                "network.awai.inference.broker.android.AwaiInferenceBrokerService",
                validV1
            )
        )
        assertTrue(state.isConnected)
        assertTrue(state.isBindRegistered)

        // Disconnect clears connected state & bumps invalidation epoch WITHOUT clearing bindRegistered.
        val epochBeforeDisconnect = state.invalidationEpoch
        state.markDisconnected()
        assertFalse(state.isConnected)
        assertNull(state.connectedSnapshot)
        assertTrue(state.isBindRegistered)
        assertTrue(state.invalidationEpoch > epochBeforeDisconnect)

        // First close() MUST consume pending unbind (returns true); second close() MUST be idempotent (returns false).
        assertTrue(state.closeAndConsumeUnbind())
        assertFalse(state.isBindRegistered)
        assertTrue(state.isClosed)
        assertFalse(state.closeAndConsumeUnbind())
    }

    @Test
    fun debugBuildInjectsExplicitNonEmptyDevQaPin() {
        assertEquals("dev-qa", BuildConfig.AWAI_BROKER_BUILD_PROFILE)
        assertNotNull(BuildConfig.AWAI_BROKER_SIGNER_SHA256)
        assertEquals(64, BuildConfig.AWAI_BROKER_SIGNER_SHA256.length)
    }
}
