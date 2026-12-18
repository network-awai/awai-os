package network.awai.providerhost;

/** Injected adapter to sanka.bridge.  This interface has no admission or crypto implementation. */
interface ProviderHostController {
    ProviderHostPorts.ConsentView visibleConsent();

    /** Called only by ProviderConsentActivity's explicit Offer button with its visible ticket. */
    void requestOffer(String ticket);

    void pause();

    void withdraw();

    void attachForeground(ProviderHostPorts.ForegroundControl foreground);

    void startPolling();

    void stopPolling();
}
