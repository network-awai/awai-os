package network.awai.platform;

import java.io.File;
import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Pure-JDK testable WebView 157 navigation and subresource guard controller for Awai OS
 * ({@code awai-os-webview157-kiken-saito/v1}, AWAI-4447 / ADR-0018).
 *
 * <p>Implements the exact contract semantics for:
 * <ul>
 *   <li>{@code shouldOverrideUrlLoading(WebView, WebResourceRequest)}: when
 *       {@code isForMainFrame == true} and {@code riskTier != safe}, cancel navigation and render
 *       the local Japanese non-defamatory interstitial bound to {@code ConfirmationPolicy}.</li>
 *   <li>{@code shouldInterceptRequest(WebView, WebResourceRequest)}: when
 *       {@code isForMainFrame == false} and {@code riskTier == critical}, return an empty
 *       HTTP 403 response without network egress.</li>
 * </ul>
 *
 * <p>Zero network egress APIs; 100% deterministic local evaluation.
 */
public final class KikenSaitoWebViewGuard {
    public enum NavigationAction {
        ALLOW,
        RENDER_INTERSTITIAL
    }

    public enum SubresourceAction {
        ALLOW,
        BLOCK_403_EMPTY
    }

    public static final class NavigationDecision {
        public final NavigationAction action;
        public final KikenSaitoHantei.HanteiResult hantei;
        public final String interstitialHtml;
        public final String interstitialDataUri;

        public NavigationDecision(
                NavigationAction action,
                KikenSaitoHantei.HanteiResult hantei,
                String interstitialHtml,
                String interstitialDataUri) {
            this.action = action;
            this.hantei = hantei;
            this.interstitialHtml = interstitialHtml;
            this.interstitialDataUri = interstitialDataUri;
        }

        public boolean shouldCancelNavigation() {
            return action == NavigationAction.RENDER_INTERSTITIAL;
        }
    }

    public static final class SubresourceDecision {
        public final SubresourceAction action;
        public final int statusCode;
        public final KikenSaitoHantei.HanteiResult hantei;

        public SubresourceDecision(
                SubresourceAction action,
                int statusCode,
                KikenSaitoHantei.HanteiResult hantei) {
            this.action = action;
            this.statusCode = statusCode;
            this.hantei = hantei;
        }

        public boolean shouldReturn403() {
            return action == SubresourceAction.BLOCK_403_EMPTY && statusCode == 403;
        }
    }

    private KikenSaitoSnapshot snapshot;
    private final Map<String, KikenSaitoHantei.HanteiResult> pendingInterstitials =
            new HashMap<String, KikenSaitoHantei.HanteiResult>();
    private final Set<String> confirmedOverrideCanonicalUrls = new HashSet<String>();
    private final List<KikenSaitoHantei.KeikokuReceiptResult> keikokuReceipts =
            new ArrayList<KikenSaitoHantei.KeikokuReceiptResult>();
    private final List<KikenSaitoHantei.GoKenchiHoukokuReceipt> goKenchiReceipts =
            new ArrayList<KikenSaitoHantei.GoKenchiHoukokuReceipt>();
    private int receiptCounter = 0;

    public KikenSaitoWebViewGuard(KikenSaitoSnapshot snapshot) {
        if (snapshot == null) {
            throw new IllegalArgumentException("Verified KikenSaitoSnapshot is required");
        }
        this.snapshot = snapshot;
    }

    /**
     * Loads and verifies {@code filesDir/kiken-saito/snapshot-v1.json} fail-closed before
     * constructing the guard.
     */
    public static KikenSaitoWebViewGuard loadFromFilesDir(File filesDir) throws IOException {
        return new KikenSaitoWebViewGuard(KikenSaitoSnapshot.loadFromFilesDir(filesDir));
    }

    public synchronized KikenSaitoSnapshot getSnapshot() {
        return snapshot;
    }

    /**
     * Swaps in a snapshot produced by {@link KikenSaitoDeltaApplier} (all five
     * {@code kiken-saito-delta/v1} steps passed). The previous snapshot stays active on any failure.
     */
    public synchronized void swapVerifiedSnapshot(KikenSaitoDeltaApplier.AppliedDelta applied) {
        if (applied == null || applied.targetSnapshot == null) {
            throw new IllegalArgumentException("Verified AppliedDelta is required");
        }
        if (!applied.baseSnapshotSha256.equals(snapshot.snapshotSha256)) {
            throw new KikenSaitoDeltaApplier.DeltaRejectedException(
                    2, "BASE_SHA256_MISMATCH", "Delta was applied to a snapshot that is not active");
        }
        this.snapshot = applied.targetSnapshot;
    }

    /**
     * Decision hook for {@code WebViewClient.shouldOverrideUrlLoading(WebView, WebResourceRequest)}.
     */
    public synchronized NavigationDecision evaluateNavigation(String url, boolean isForMainFrame) {
        return evaluateNavigation(url, isForMainFrame, Instant.now().toString());
    }

    public synchronized NavigationDecision evaluateNavigation(
            String url,
            boolean isForMainFrame,
            String nowIso) {
        KikenSaitoHantei.HanteiResult hantei = KikenSaitoHantei.evaluateUrl(url, snapshot, nowIso);
        if (!isForMainFrame || hantei.riskTier == KikenSaitoHantei.RiskTier.SAFE) {
            return new NavigationDecision(NavigationAction.ALLOW, hantei, null, null);
        }
        // One-shot ConfirmationPolicy-authorized override consumes authorization for this canonical URL
        if (confirmedOverrideCanonicalUrls.remove(hantei.canonicalUrl)) {
            return new NavigationDecision(NavigationAction.ALLOW, hantei, null, null);
        }

        pendingInterstitials.put(hantei.hanteiId, hantei);
        KikenSaitoHantei.KeikokuReceiptResult shown = KikenSaitoHantei.recordKeikokuReceipt(
                nextReceiptId("keikoku-shown"),
                hantei,
                "shown",
                false,
                nowIso);
        keikokuReceipts.add(shown);

        String html = KikenSaitoKeikokuPage.renderInterstitialHtml(hantei, snapshot);
        String dataUri = KikenSaitoKeikokuPage.toDataUri(html);
        return new NavigationDecision(NavigationAction.RENDER_INTERSTITIAL, hantei, html, dataUri);
    }

    /**
     * Decision hook for {@code WebViewClient.shouldInterceptRequest(WebView, WebResourceRequest)}.
     *
     * <p>When {@code isForMainFrame == false} and {@code riskTier == critical}, blocks the
     * subresource with an empty HTTP 403 response and zero network egress.
     */
    public synchronized SubresourceDecision evaluateSubresource(String url, boolean isForMainFrame) {
        return evaluateSubresource(url, isForMainFrame, Instant.now().toString());
    }

    public synchronized SubresourceDecision evaluateSubresource(
            String url,
            boolean isForMainFrame,
            String nowIso) {
        KikenSaitoHantei.HanteiResult hantei = KikenSaitoHantei.evaluateUrl(url, snapshot, nowIso);
        if (!isForMainFrame && hantei.riskTier == KikenSaitoHantei.RiskTier.CRITICAL) {
            return new SubresourceDecision(SubresourceAction.BLOCK_403_EMPTY, 403, hantei);
        }
        return new SubresourceDecision(SubresourceAction.ALLOW, 200, hantei);
    }

    /**
     * Handles primary safe-return CTA ({@code 安全な画面に戻る}).
     */
    public synchronized KikenSaitoHantei.KeikokuReceiptResult recordReturnSafe(String hanteiId) {
        return recordReturnSafe(hanteiId, Instant.now().toString());
    }

    public synchronized KikenSaitoHantei.KeikokuReceiptResult recordReturnSafe(
            String hanteiId,
            String nowIso) {
        KikenSaitoHantei.HanteiResult hantei = pendingInterstitials.remove(hanteiId);
        if (hantei == null) {
            return KikenSaitoHantei.recordKeikokuReceipt(
                    nextReceiptId("keikoku-safe"), null, "returned-safe", false, nowIso);
        }
        KikenSaitoHantei.KeikokuReceiptResult receipt = KikenSaitoHantei.recordKeikokuReceipt(
                nextReceiptId("keikoku-safe"), hantei, "returned-safe", false, nowIso);
        keikokuReceipts.add(receipt);
        return receipt;
    }

    /**
     * Handles {@code リスクを理解したうえで続行} gated by {@code ConfirmationPolicy}.
     * Fails closed ({@code DOUBLE_CONFIRM_REQUIRED}) when {@code doubleConfirmKanryo == false}
     * on {@code warning}/{@code critical} tiers.
     */
    public synchronized KikenSaitoHantei.KeikokuReceiptResult authorizeProceedOverride(
            String hanteiId,
            boolean doubleConfirmKanryo,
            String nowIso) {
        KikenSaitoHantei.HanteiResult hantei = pendingInterstitials.get(hanteiId);
        if (hantei == null) {
            return KikenSaitoHantei.recordKeikokuReceipt(
                    nextReceiptId("keikoku-override"), null, "overridden-with-confirmation",
                    doubleConfirmKanryo, nowIso);
        }
        KikenSaitoHantei.KeikokuReceiptResult receipt = KikenSaitoHantei.recordKeikokuReceipt(
                nextReceiptId("keikoku-override"),
                hantei,
                "overridden-with-confirmation",
                doubleConfirmKanryo,
                nowIso);
        if (receipt.ok) {
            pendingInterstitials.remove(hanteiId);
            confirmedOverrideCanonicalUrls.add(hantei.canonicalUrl);
            keikokuReceipts.add(receipt);
        }
        return receipt;
    }

    public synchronized String getPendingUrl(String hanteiId) {
        KikenSaitoHantei.HanteiResult h = pendingInterstitials.get(hanteiId);
        return h != null ? h.rawUrl : null;
    }

    /**
     * Handles {@code 誤検知を報告}: records a sanitized local {@code GoKenchiHoukoku} receipt
     * without raw URL egress unless the user explicitly submits externally.
     */
    public synchronized KikenSaitoHantei.GoKenchiHoukokuReceipt reportGoKenchi(
            String hanteiId,
            String houkokuRiyu,
            String hosokuMemo,
            String nowIso) {
        KikenSaitoHantei.HanteiResult hantei = pendingInterstitials.get(hanteiId);
        KikenSaitoHantei.GoKenchiHoukokuReceipt receipt = KikenSaitoHantei.createGoKenchiHoukoku(
                nextReceiptId("gokenchi"),
                hantei,
                houkokuRiyu,
                hosokuMemo,
                nowIso);
        if (receipt.ok) {
            goKenchiReceipts.add(receipt);
            KikenSaitoHantei.KeikokuReceiptResult actionReceipt = KikenSaitoHantei.recordKeikokuReceipt(
                    nextReceiptId("keikoku-fp"),
                    hantei,
                    "reported-false-positive",
                    false,
                    nowIso);
            keikokuReceipts.add(actionReceipt);
        }
        return receipt;
    }

    public synchronized List<KikenSaitoHantei.KeikokuReceiptResult> getKeikokuReceipts() {
        return Collections.unmodifiableList(new ArrayList<KikenSaitoHantei.KeikokuReceiptResult>(keikokuReceipts));
    }

    public synchronized List<KikenSaitoHantei.GoKenchiHoukokuReceipt> getGoKenchiReceipts() {
        return Collections.unmodifiableList(new ArrayList<KikenSaitoHantei.GoKenchiHoukokuReceipt>(goKenchiReceipts));
    }

    private String nextReceiptId(String prefix) {
        receiptCounter++;
        return prefix + "-" + receiptCounter;
    }
}
