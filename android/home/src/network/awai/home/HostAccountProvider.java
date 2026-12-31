package network.awai.home;

import android.app.KeyguardManager;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import network.awai.platform.Integrity;
import network.awai.webview.FormServiceOff;
import java.nio.charset.StandardCharsets;

/** Same-user, same-signer IPC to the account already linked in Awai Home. */
public final class HostAccountProvider extends ContentProvider {
    private static final String APP = "network.itonami.app";
    private static final String ORIGIN = "https://appassets.androidplatform.net/awai/";
    private static final String NONCE = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final int CALLER_WAIT_SECONDS = 5, PATIENT_WAIT_SECONDS = 20;
    private final Semaphore issuing = new Semaphore(1);

    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String method, String nonce, Bundle extras) {
        final Context context = getContext();
        final int uid = Binder.getCallingUid();
        if (!"itonami-session-v1".equals(method) || nonce == null || !nonce.matches(NONCE) ||
                extras != null || context == null || Looper.myLooper() == Looper.getMainLooper()) return null;
        try {
            PackageManager packages = context.getPackageManager();
            if (!APP.equals(getCallingPackage()) || packages.getApplicationInfo(APP, 0).uid != uid ||
                    packages.checkSignatures(uid, android.os.Process.myUid()) != PackageManager.SIGNATURE_MATCH ||
                    !unlocked(context) || !issuing.tryAcquire()) return null;
            try {
                String proof = readVerifiedProof(context, uid, nonce, CALLER_WAIT_SECONDS);
                if (proof.isEmpty()) return null;
                Bundle response = new Bundle();
                response.putString("proof", proof);
                return response;
            } finally {
                issuing.release();
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return null;
        } catch (Exception unavailable) {
            return null;
        }
    }

    /** Without a screen lock there is no record: anybody could change it. */
    static boolean secure(Context context) {
        KeyguardManager keyguard = context.getSystemService(KeyguardManager.class);
        return keyguard != null && keyguard.isDeviceSecure();
    }

    static boolean unlocked(Context context) {
        KeyguardManager keyguard = context.getSystemService(KeyguardManager.class);
        android.os.UserManager user = context.getSystemService(android.os.UserManager.class);
        return user != null && user.isUserUnlocked() &&
                keyguard != null && keyguard.isDeviceSecure() && !keyguard.isDeviceLocked();
    }

    // Internal consumer of the bundled verifier. The claim is derived from a
    // verified link and possession of its device key, never a bridge argument.
    /** The saved link is genuine, but its time is over. Nothing about the person's settings changed. */
    static final class LinkEnded extends Exception {
        LinkEnded() { super("link-ended"); }
    }

    static String profileKey(Context context) throws Exception { return profileKey(context, CALLER_WAIT_SECONDS); }

    /**
     * For a person who is looking at Home, and for reads in the background: a busy device can need longer than a waiting
     * app may be kept (AWAI-181). One more try, because the hidden page can also be stopped by the system.
     */
    static String patientProfileKey(Context context) throws Exception {
        try {
            return profileKey(context, PATIENT_WAIT_SECONDS);
        } catch (InterruptedException | LinkEnded certain) {
            throw certain;
        } catch (Exception first) {
            return profileKey(context, PATIENT_WAIT_SECONDS);
        }
    }

    private static String profileKey(Context context, int seconds) throws Exception {
        String nonce = UUID.randomUUID().toString();
        int uid = android.os.Process.myUid();
        JSONObject proof = new JSONObject(readVerifiedProof(context, uid, nonce, seconds));
        JSONObject claim = proof.getJSONObject("claim");
        String did = claim.getString("accountDid");
        if (!"awai.host-account.v1".equals(proof.getString("schema")) ||
                !APP.equals(claim.getString("app")) || uid != claim.getInt("uid") ||
                !nonce.equals(claim.getString("nonce")) || claim.getLong("expires") <= System.currentTimeMillis() ||
                !did.matches("did:(key:z[1-9A-HJ-NP-Za-km-z]{20,110}|pkh:eip155:[0-9]+:0x[0-9a-fA-F]{40})"))
            throw new SecurityException("account-unavailable");
        return Integrity.sha256(did.getBytes(StandardCharsets.UTF_8));
    }

    private static String readVerifiedProof(Context context, int uid, String nonce, int seconds) throws Exception {
        if (!unlocked(context) || Looper.myLooper() == Looper.getMainLooper()) return "";
        String request = new JSONObject().put("app", APP).put("uid", uid).put("nonce", nonce).toString();
        CompletableFuture<String> result = new CompletableFuture<>();
        MAIN.post(() -> readLink(context, request, result));
        try {
            String proof = result.get(seconds, TimeUnit.SECONDS);
            if ("session-expired".equals(proof)) throw new LinkEnded();
            return unlocked(context) ? proof : "";
        } finally {
            result.complete("");
        }
    }

    private static void readLink(Context context, String request, CompletableFuture<String> result) {
        if (result.isDone() || !unlocked(context)) {
            result.complete("");
            return;
        }
        try {
            FormServiceOff.apply();
            WebView web = new WebView(context);
            result.whenComplete((value, error) -> MAIN.post(() -> {
                web.removeJavascriptInterface("AwaiAccountBroker");
                web.destroy();
            }));
            web.getSettings().setJavaScriptEnabled(true);
            web.getSettings().setDomStorageEnabled(true);
            web.getSettings().setAllowContentAccess(false);
            web.getSettings().setAllowFileAccess(false);
            web.getSettings().setBlockNetworkLoads(true);
            web.addJavascriptInterface(new ProofBridge(request, result), "AwaiAccountBroker");
            web.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    String url = request.getUrl().toString();
                    if ("GET".equals(request.getMethod()) &&
                            (url.equals(ORIGIN + "account-broker.html") || url.equals(ORIGIN + "account-broker.js"))) {
                        String name = url.substring(ORIGIN.length());
                        try {
                            return new WebResourceResponse(name.endsWith(".html") ? "text/html" : "text/javascript",
                                    "UTF-8", context.getAssets().open(name));
                        } catch (IOException unavailable) { /* Fail closed below. */ }
                    }
                    return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked",
                            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
                }
            });
            web.loadUrl(ORIGIN + "account-broker.html");
        } catch (RuntimeException unavailable) {
            result.complete("");
        }
    }

    private static final class ProofBridge {
        private final String request;
        private final CompletableFuture<String> result;

        ProofBridge(String request, CompletableFuture<String> result) {
            this.request = request;
            this.result = result;
        }

        @JavascriptInterface public String request() { return request; }
        @JavascriptInterface public void complete(String proof) {
            result.complete(proof != null && proof.length() <= 2048 ? proof : "");
        }
    }

    @Override public String getType(Uri uri) { throw new UnsupportedOperationException(); }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
