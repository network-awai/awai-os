package androidx.webkit;

import java.util.ArrayList;
import java.util.List;

public final class ProxyConfig {
    public final List<String> proxies = new ArrayList<>();
    public final List<String> bypass = new ArrayList<>();
    public boolean reverse;

    public static final class Builder {
        private final ProxyConfig config = new ProxyConfig();
        public Builder addProxyRule(String rule) { config.proxies.add(rule); return this; }
        public Builder addBypassRule(String rule) { config.bypass.add(rule); return this; }
        public Builder setReverseBypassEnabled(boolean on) { config.reverse = on; return this; }
        public ProxyConfig build() { return config; }
    }
}
