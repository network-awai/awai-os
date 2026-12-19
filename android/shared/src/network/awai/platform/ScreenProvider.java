package network.awai.platform;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;
import java.lang.ref.WeakReference;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/** Fixed, content-free MCP operation on the resumed Store discovery page only. */
public class ScreenProvider extends ContentProvider {
    private static WeakReference<WebView> surface = new WeakReference<>(null);
    private final AtomicBoolean busy = new AtomicBoolean();
    private static final String DISCOVERY =
        "!!document.querySelector('.store-nav button:first-child[aria-current=page]')"
        + " && !document.querySelector('dialog[open],input:focus,textarea:focus,[contenteditable]:focus')";
    public static void attach(WebView view) { surface = new WeakReference<>(view); }
    public static void detach(WebView view) { if (surface.get() == view) surface.clear(); }
    protected String homePackage() { return "network.awai.home"; }

    private boolean visible(WebView w, long deadline) {
        if (w == null || w != surface.get() || !w.isAttachedToWindow() || !w.isShown()
            || w.getWindowVisibility() != View.VISIBLE || w.getHeight() <= 0
            || SystemClock.elapsedRealtime() >= deadline
            || !"https://appassets.androidplatform.net/awai/index.html".equals(w.getUrl())
            || getContext().getSystemService(KeyguardManager.class).isKeyguardLocked()) return false;
        if (w.getContext() instanceof Activity) {
            Activity a = (Activity) w.getContext();
            if (a.isFinishing() || a.isDestroyed() ||
                (a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0) return false;
        }
        return true;
    }

    @Override public Bundle call(String method, String request, Bundle extras) {
        String caller = getCallingPackage();
        if (!homePackage().equals(caller) || getContext().getPackageManager().checkSignatures(
                caller, getContext().getPackageName()) != PackageManager.SIGNATURE_MATCH
            || !"mcp".equals(method) || request == null || request.length() > 1024
            || Looper.myLooper() == Looper.getMainLooper() || !busy.compareAndSet(false, true)) return null;
        CompletableFuture<int[]> readback = new CompletableFuture<>();
        try {
            JSONObject rpc = new JSONObject(request), params = rpc.getJSONObject("params");
            String id = rpc.getString("id"), tool = params.getString("name");
            int direction = "scroll_down".equals(tool) ? 1 : "scroll_up".equals(tool) ? -1 : 0;
            if (direction == 0 || rpc.length() != 4 || params.length() != 2
                || !id.matches("[a-f0-9-]{36}") || !"2.0".equals(rpc.getString("jsonrpc"))
                || !"tools/call".equals(rpc.getString("method")) || params.getJSONObject("arguments").length() != 0)
                return null;
            long deadline = SystemClock.elapsedRealtime() + 3000;
            new Handler(Looper.getMainLooper()).post(() -> {
                WebView w = surface.get();
                if (!visible(w, deadline)) { readback.complete(null); return; }
                w.evaluateJavascript(DISCOVERY, allowed -> {
                    if (!"true".equals(allowed) || readback.isDone() || !visible(w, deadline)
                        || !w.canScrollVertically(direction)) { readback.complete(null); return; }
                    int before = w.getScrollY(), height = w.getHeight();
                    w.scrollBy(0, direction * (height * 3 / 4));
                    w.postVisualStateCallback(1, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) {
                            if (!visible(w, deadline)) { readback.complete(null); return; }
                            w.evaluateJavascript(DISCOVERY, stillAllowed -> {
                                int after = w.getScrollY(), delta = direction * (after - before);
                                readback.complete("true".equals(stillAllowed) && visible(w, deadline)
                                    && w.getHeight() == height && delta > 0 && delta <= height * 3 / 4
                                    ? new int[]{before, after, height} : null);
                            });
                        }
                    });
                });
            });
            int[] pos = readback.get(3200, TimeUnit.MILLISECONDS);
            if (pos == null) return null;
            JSONObject effect = new JSONObject().put("target",getContext().getPackageName()).put("tool",tool)
                .put("before",pos[0]).put("after",pos[1]).put("height",pos[2]);
            Bundle out = new Bundle();
            out.putString("jsonrpc",new JSONObject().put("jsonrpc","2.0").put("id",id)
                .put("result",new JSONObject().put("structuredContent",effect)
                .put("content",new org.json.JSONArray())).toString());
            return out;
        } catch (Exception unavailable) { return null; }
        finally { readback.cancel(false); busy.set(false); }
    }
    @Override public boolean onCreate(){return true;}
    @Override public Cursor query(Uri u,String[] p,String s,String[] a,String o){return null;}
    @Override public Uri insert(Uri u,ContentValues v){return null;}
    @Override public int update(Uri u,ContentValues v,String s,String[] a){return 0;}
    @Override public int delete(Uri u,String s,String[] a){return 0;}
    @Override public String getType(Uri u){return null;}
}
