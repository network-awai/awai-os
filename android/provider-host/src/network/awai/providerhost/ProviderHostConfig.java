package network.awai.providerhost;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** Closed host configuration.  The mailbox origin is fixed; callers cannot widen it. */
final class ProviderHostConfig {
    static final String MAILBOX_ORIGIN = "https://mailbox.awai.network";
    static final String MAILBOX_HOST = "mailbox.awai.network";
    static final List<String> ALLOWED_MAILBOX_ORIGINS =
            Collections.unmodifiableList(Arrays.asList(MAILBOX_ORIGIN));
    static final String BRIDGE_KIND = "provider.poll-once/1";
    static final int MAX_POLL_MILLIS = 30000;
    static final String NOTIFICATION_CHANNEL = "provider-host";
    static final int NOTIFICATION_ID = 4101;
    static final String BROKER_PACKAGE = "network.awai.inference.broker";
    static final String BROKER_SERVICE =
            "network.awai.inference.broker.android.AwaiInferenceBrokerService";
    static final String BROKER_CONSENT_ACTIVITY =
            "network.awai.inference.broker.android.AwaiInferenceConsentActivity";
    static final String LOCAL_ENGINE = "llama.cpp";
    static final String PROVIDER_HOST_PACKAGE = "network.awai.providerhost";

    private ProviderHostConfig() {}

    static boolean isAllowedOrigin(String origin) {
        return origin != null && ALLOWED_MAILBOX_ORIGINS.contains(origin);
    }
}
