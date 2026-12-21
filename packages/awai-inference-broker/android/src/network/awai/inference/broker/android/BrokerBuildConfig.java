package network.awai.inference.broker.android;

import network.awai.inference.broker.InferenceBrokerEngine;
import network.awai.inference.broker.SignerPinConfig;

/**
 * Default fail-closed build-time pin configuration for AwaiInferenceBrokerService.
 *
 * Security invariant:
 * - Checked-in default is RELEASE with an empty allowlist (admitting ZERO callers).
 * - Release/QA APK packaging replaces this file in its isolated build scratch directory with
 *   validated non-secret public certificate SHA-256 pins (never private keys).
 * - Preserves the exact fixed Service ComponentName AwaiInferenceBrokerService across all builds.
 */
public final class BrokerBuildConfig {
    public static final SignerPinConfig.BuildProfile BUILD_PROFILE =
            SignerPinConfig.BuildProfile.RELEASE;
    public static final String ALLOWED_CALLER_PIN_SPEC = "";
    public static final String PROVIDER_HOST_SIGNER_SHA256 = "";

    private BrokerBuildConfig() {
    }

    public static InferenceBrokerEngine createCustomEngineOrNull(AwaiInferenceBrokerService service) {
        return null;
    }
}
