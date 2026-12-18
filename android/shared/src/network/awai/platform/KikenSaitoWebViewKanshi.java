package network.awai.platform;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Native Awai OS Android 17 WebView 157 {@link WebViewClient} dangerous-site guard
 * ({@code awai-os-webview157-kiken-saito/v1}, AWAI-4447 / ADR-0018).
 *
 * <p>Contract hooks:
 * <ul>
 *   <li>{@link #shouldOverrideUrlLoading(WebView, WebResourceRequest)}: when
 *       {@code isForMainFrame == true} and {@code riskTier != safe}, cancels navigation and renders
 *       the local Japanese non-defamatory interstitial ({@code file:///android_asset/} or
 *       {@code data:} scheme, zero external egress) bound to {@code ConfirmationPolicy}.</li>
 *   <li>{@link #shouldInterceptRequest(WebView, WebResourceRequest)}: when
 *       {@code isForMainFrame == false} and {@code riskTier == critical}, returns an empty HTTP 403
 *       {@link WebResourceResponse} without network egress.</li>
 * </ul>
 */
public class KikenSaitoWebViewKanshi extends WebViewClient {
    public static final String INTERSTITIAL_ASSET_BASE_URL =
            "file:///android_asset/kiken-saito-keikoku.html";
    public static final String BRIDGE_NAME = "AwaiKikenSaito";

    private final KikenSaitoWebViewGuard guard;
    private final WebViewClient delegate;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile SagiBougyoGaibuShokai.HogoEgressConfig egressConfig =
            SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid();
    private final List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> gaibuShokaiReceipts =
            new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>();

    public KikenSaitoWebViewKanshi(KikenSaitoWebViewGuard guard) {
        this(guard, null);
    }

    public KikenSaitoWebViewKanshi(KikenSaitoWebViewGuard guard, WebViewClient delegate) {
        if (guard == null) {
            throw new IllegalArgumentException("KikenSaitoWebViewGuard is required");
        }
        this.guard = guard;
        this.delegate = delegate;
    }

    /**
     * Loads and verifies {@code filesDir/kiken-saito/snapshot-v1.json} fail-closed before creating
     * the WebView 157 guard.
     */
    public static KikenSaitoWebViewKanshi forFilesDir(File filesDir) throws IOException {
        return new KikenSaitoWebViewKanshi(KikenSaitoWebViewGuard.loadFromFilesDir(filesDir));
    }

    public KikenSaitoWebViewGuard getGuard() {
        return guard;
    }

    public SagiBougyoGaibuShokai.HogoEgressConfig getEgressConfig() {
        return egressConfig;
    }

    public boolean setEgressMode(String modeWire) {
        SagiBougyoGaibuShokai.HogoEgressMode parsed = SagiBougyoGaibuShokai.HogoEgressMode.fromWireOrNull(modeWire);
        if (parsed == null) return false;
        egressConfig = SagiBougyoGaibuShokai.HogoEgressConfig.createDefault(parsed, Instant.now().toString(), null);
        return true;
    }

    public synchronized void recordGaibuShokaiReceipts(List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> receipts) {
        if (receipts == null || receipts.isEmpty()) return;
        gaibuShokaiReceipts.addAll(receipts);
        while (gaibuShokaiReceipts.size() > 64) {
            gaibuShokaiReceipts.remove(0);
        }
    }

    public synchronized List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> getGaibuShokaiReceipts() {
        return Collections.unmodifiableList(
                new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>(gaibuShokaiReceipts));
    }

    /**
     * Attaches the bounded {@code AwaiKikenSaito} JavascriptInterface for interstitial CTA actions
     * ({@code 安全な画面に戻る}, {@code 誤検知を報告}, ConfirmationPolicy-gated {@code リスクを理解したうえで続行},
     * {@code egressMode} toggle, and {@code GaibuShokaiReceipt} drawer).
     */
    public void attachBridge(WebView view, Runnable onReturnSafe) {
        if (view != null) {
            view.addJavascriptInterface(new KeikokuBridge(view, onReturnSafe), BRIDGE_NAME);
        }
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        if (request != null && request.getUrl() != null) {
            String url = request.getUrl().toString();
            boolean isMainFrame = request.isForMainFrame();
            KikenSaitoWebViewGuard.NavigationDecision decision =
                    guard.evaluateNavigation(url, isMainFrame);
            if (decision.shouldCancelNavigation()) {
                renderInterstitial(view, decision);
                return true;
            }
            if (isMainFrame) {
                AwaiAdRegulatorGuard.KoukokuHanteiResult adResult = AwaiAdRegulatorGuard.evaluateAd(
                        new AwaiAdRegulatorGuard.KoukokuInput(url, Collections.<String>emptyList(), "", "", null),
                        new SagiBougyoGaibuShokai.EvalOptions(
                                egressConfig, guard.getSnapshot(), null, Instant.now().toString()));
                recordGaibuShokaiReceipts(adResult.externalReceipts);
                if (adResult.riskTier != KikenSaitoHantei.RiskTier.SAFE && adResult.warningPayload != null) {
                    renderSagiBougyoInterstitial(view, adResult.hanteiId, adResult.landingHost,
                            adResult.warningPayload, adResult.externalReceipts);
                    return true;
                }
            }
        }
        return delegate != null && delegate.shouldOverrideUrlLoading(view, request);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if (request != null && request.getUrl() != null) {
            Uri uri = request.getUrl();
            boolean isMainFrame = request.isForMainFrame();
            String urlStr = uri.toString();
            KikenSaitoWebViewGuard.SubresourceDecision decision =
                    guard.evaluateSubresource(urlStr, isMainFrame);
            if (decision.shouldReturn403()
                    || AwaiAdRegulatorGuard.shouldBlockMalvertisingSubresource(urlStr, isMainFrame)) {
                return blocked403Response();
            }
        }
        return delegate != null ? delegate.shouldInterceptRequest(view, request) : null;
    }

    protected void renderInterstitial(WebView view, KikenSaitoWebViewGuard.NavigationDecision decision) {
        if (view == null || decision == null || decision.interstitialHtml == null) return;
        view.stopLoading();
        view.loadDataWithBaseURL(
                INTERSTITIAL_ASSET_BASE_URL,
                decision.interstitialHtml,
                "text/html",
                "UTF-8",
                null);
    }

    protected void renderSagiBougyoInterstitial(
            WebView view,
            String hanteiId,
            String targetSummary,
            SagiBougyoGaibuShokai.SagiBougyoWarningPayload payload,
            List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> receipts) {
        if (view == null || payload == null) return;
        List<String> receiptSummaries = new ArrayList<String>();
        if (receipts != null) {
            for (int i = 0; i < receipts.size(); i++) {
                SagiBougyoGaibuShokai.GaibuShokaiReceipt r = receipts.get(i);
                receiptSummaries.add(r.endpointId + " | " + r.kekkaJotai.wireValue
                        + " | " + r.indicatorKind + " | " + r.latencyMs + "ms");
            }
        }
        String html = KikenSaitoKeikokuPage.renderSagiBougyoInterstitialHtml(
                payload.domain.wireValue,
                payload.domainLabelJa,
                hanteiId,
                payload.riskTier,
                payload.confirmationMode,
                payload.headlineJa,
                payload.descriptionJa,
                targetSummary,
                payload.matchedFeeds,
                payload.reasonsJa,
                payload.freshnessTimestamp,
                egressConfig.egressMode.wireValue,
                receiptSummaries);
        view.stopLoading();
        view.loadDataWithBaseURL(INTERSTITIAL_ASSET_BASE_URL, html, "text/html", "UTF-8", null);
    }

    public static WebResourceResponse blocked403Response() {
        return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                403,
                "Blocked",
                Collections.singletonMap("Cache-Control", "no-store"),
                new ByteArrayInputStream(new byte[0]));
    }

    public final class KeikokuBridge {
        private final WebView webView;
        private final Runnable onReturnSafe;

        KeikokuBridge(WebView webView, Runnable onReturnSafe) {
            this.webView = webView;
            this.onReturnSafe = onReturnSafe;
        }

        @JavascriptInterface
        public void returnSafe(final String hanteiId) {
            guard.recordReturnSafe(hanteiId, Instant.now().toString());
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    if (onReturnSafe != null) {
                        onReturnSafe.run();
                    } else if (webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        webView.loadUrl("about:blank");
                    }
                }
            });
        }

        @JavascriptInterface
        public String reportGoKenchi(String hanteiId, String houkokuRiyu, String hosokuMemo) {
            KikenSaitoHantei.GoKenchiHoukokuReceipt receipt = guard.reportGoKenchi(
                    hanteiId,
                    houkokuRiyu,
                    hosokuMemo,
                    Instant.now().toString());
            return receipt.ok ? "ok" : receipt.code;
        }

        @JavascriptInterface
        public boolean confirmProceed(final String hanteiId, final boolean doubleConfirmKanryo) {
            final String targetUrl = guard.getPendingUrl(hanteiId);
            KikenSaitoHantei.KeikokuReceiptResult receipt = guard.authorizeProceedOverride(
                    hanteiId,
                    doubleConfirmKanryo,
                    Instant.now().toString());
            if (!receipt.ok || targetUrl == null) {
                return false;
            }
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    webView.loadUrl(targetUrl);
                }
            });
            return true;
        }

        @JavascriptInterface
        public String getEgressMode() {
            return egressConfig.egressMode.wireValue;
        }

        @JavascriptInterface
        public boolean setEgressMode(String modeWire) {
            return KikenSaitoWebViewKanshi.this.setEgressMode(modeWire);
        }

        @JavascriptInterface
        public String getGaibuShokaiReceiptsJson() {
            List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> list = getGaibuShokaiReceipts();
            List<Object> serialized = new ArrayList<Object>(list.size());
            for (int i = 0; i < list.size(); i++) {
                serialized.add(list.get(i).toJsonMap());
            }
            return KikenSaitoJson.stringify(serialized);
        }
    }
}
