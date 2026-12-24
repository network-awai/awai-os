package network.awai.webview;

import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;

public final class FormServiceOffTest {
    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
        System.out.println("ok " + what);
    }

    public static void main(String[] args) {
        check(!FormServiceOff.apply() && ProxyController.set == null, "no proxy support: nothing set");

        WebViewFeature.supported = Collections.singleton(WebViewFeature.PROXY_OVERRIDE);
        check(!FormServiceOff.apply() && ProxyController.set == null, "no reverse bypass: nothing set");

        WebViewFeature.noWebView = true;
        check(!FormServiceOff.apply() && ProxyController.set == null, "no WebView: no crash");
        WebViewFeature.noWebView = false;

        WebViewFeature.supported = new HashSet<>(Arrays.asList(
                WebViewFeature.PROXY_OVERRIDE, WebViewFeature.PROXY_OVERRIDE_REVERSE_BYPASS));
        check(FormServiceOff.apply(), "supported: rule set");
        ProxyConfig config = ProxyController.set;
        check(config.reverse, "only the listed hosts use the proxy");
        check(config.bypass.equals(Collections.singletonList("content-autofill.googleapis.com")), "only the form service is listed");
        check(config.proxies.equals(Collections.singletonList("http://127.0.0.1:9")), "it goes to a closed local port");
    }
}
