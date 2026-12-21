package network.awai.providerhost;

/** Process-local injection point.  Missing wiring fails closed instead of opening a mailbox. */
final class ProviderHostRegistry {
    private static volatile ProviderHostController controller;

    private ProviderHostRegistry() {}

    static void install(ProviderHostController value) {
        if (value == null) throw new IllegalArgumentException("controller-required");
        controller = value;
    }

    static ProviderHostController require() {
        ProviderHostController value = controller;
        if (value == null) throw new IllegalStateException("provider-host-not-injected");
        return value;
    }
}
