package network.awai.providerhost;

/**
 * Fail-closed checked-in default. Release/QA packaging replaces this file in its isolated
 * build scratch directory with a validated broker current-certificate SHA-256 pin. The pin is
 * public certificate material only; no private key or keystore identifier belongs here.
 */
public final class ProviderHostBuildConfig {
    public static final String BROKER_BUILD_PROFILE = "release";
    public static final String BROKER_SIGNER_SHA256 = "";

    private ProviderHostBuildConfig() {}
}
