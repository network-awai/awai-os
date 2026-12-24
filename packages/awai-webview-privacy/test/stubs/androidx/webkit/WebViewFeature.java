package androidx.webkit;

public final class WebViewFeature {
    public static final String PROXY_OVERRIDE = "PROXY_OVERRIDE";
    public static final String PROXY_OVERRIDE_REVERSE_BYPASS = "PROXY_OVERRIDE_REVERSE_BYPASS";
    public static java.util.Set<String> supported = new java.util.HashSet<>();
    public static boolean noWebView;

    public static boolean isFeatureSupported(String feature) {
        if (noWebView) throw new RuntimeException("no WebView installed");
        return supported.contains(feature);
    }
}
