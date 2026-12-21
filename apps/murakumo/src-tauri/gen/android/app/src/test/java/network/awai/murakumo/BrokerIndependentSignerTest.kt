package network.awai.murakumo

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

class BrokerIndependentSignerTest {
    private val brokerCertA = "SYNTHETIC-BROKER-A-CERT".toByteArray(Charsets.UTF_8)
    private val murakumoCertB = "SYNTHETIC-MURAKUMO-B-CERT".toByteArray(Charsets.UTF_8)
    private val brokerPinA = SigningCertValidator.extractSingleCurrentSignerSha256(false, arrayOf(brokerCertA))!!
    private val murakumoPinB = SigningCertValidator.extractSingleCurrentSignerSha256(false, arrayOf(murakumoCertB))!!

    @Test
    fun acceptsIndependentBrokerPinAndRejectsSameCertMismatch() {
        assertNotEquals(brokerPinA, murakumoPinB)
        val state = BrokerTrustState(
            SignerPinConfig.BuildProfile.RELEASE,
            brokerPinA,
            "network.awai.inference.broker",
            "network.awai.inference.broker.android.AwaiInferenceBrokerService"
        )
        val snapA = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 1L, brokerPinA, true, true
        )
        val snapB = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 1L, murakumoPinB, true, true
        )
        assertFalse(state.recordPreBind(snapB))
        assertTrue(state.recordPreBind(snapA))
        assertTrue(
            state.verifyOnConnect(
                "network.awai.inference.broker",
                "network.awai.inference.broker.android.AwaiInferenceBrokerService",
                snapA
            )
        )
        assertTrue(state.verifyConnectedUnchanged(snapA))
    }

    @Test
    fun rejectsMultiSignerAndEmptyPinAndInvalidatesOnUpdateOrDisconnect() {
        assertNull(SigningCertValidator.extractSingleCurrentSignerSha256(true, arrayOf(brokerCertA)))
        assertNull(SigningCertValidator.extractSingleCurrentSignerSha256(false, arrayOf(brokerCertA, murakumoCertB)))
        assertFalse(SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.RELEASE, "", brokerPinA))
        assertFalse(SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.DEV_QA, "", brokerPinA))
        assertFalse(
            SignerPinConfig.isValidBrokerSignerPin(
                SignerPinConfig.BuildProfile.RELEASE,
                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256,
                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256
            )
        )

        val state = BrokerTrustState(
            SignerPinConfig.BuildProfile.RELEASE,
            brokerPinA,
            "network.awai.inference.broker",
            "network.awai.inference.broker.android.AwaiInferenceBrokerService"
        )
        val v1 = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 1L, brokerPinA, true, true
        )
        val v2 = BrokerTrustState.BrokerIdentitySnapshot(
            "network.awai.inference.broker", 10156, 2L, brokerPinA, true, true
        )
        assertTrue(state.recordPreBind(v1))
        assertTrue(
            state.verifyOnConnect(
                "network.awai.inference.broker",
                "network.awai.inference.broker.android.AwaiInferenceBrokerService",
                v1
            )
        )
        val epochBeforeUpdate = state.invalidationEpoch
        assertFalse(state.verifyConnectedUnchanged(v2))
        assertNull(state.connectedSnapshot)
        assertTrue(state.invalidationEpoch > epochBeforeUpdate)
    }

    @Test
    fun debugBuildInjectsExplicitNonEmptyDevQaPin() {
        assertEquals("dev-qa", BuildConfig.AWAI_BROKER_BUILD_PROFILE)
        assertNotNull(BuildConfig.AWAI_BROKER_SIGNER_SHA256)
        assertEquals(64, BuildConfig.AWAI_BROKER_SIGNER_SHA256.length)
    }
}
