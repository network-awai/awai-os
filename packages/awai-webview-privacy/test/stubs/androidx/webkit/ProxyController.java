package androidx.webkit;

import java.util.concurrent.Executor;

public class ProxyController {
    public static ProxyConfig set;
    public static ProxyController getInstance() { return new ProxyController(); }
    public void setProxyOverride(ProxyConfig config, Executor executor, Runnable done) {
        set = config;
        executor.execute(done);
    }
}
