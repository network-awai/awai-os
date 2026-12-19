package network.awai.home;

import android.content.Context;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Read-only Android adapter for signed local MCP tools. The UI only renders structured text,
 * never provider code or HTML. The provider receives no session, conversation, or file bytes. */
public final class AppPages {
    private final Context context;
    private final WebView view;
    private final String document;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private volatile boolean closed;

    public AppPages(Context context, WebView view, String document) {
        this.context = context.getApplicationContext();
        this.view = view;
        this.document = document;
    }

    @JavascriptInterface public boolean supports(String name) {
        if (closed || name == null || name.length() > 200 || !name.matches("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z][a-zA-Z0-9_]*)+")) return false;
        PackageManager pm = context.getPackageManager();
        try {
            ProviderInfo p = pm.resolveContentProvider(name + ".mcp", 0);
            return p != null && p.enabled && p.exported && name.equals(p.packageName)
                && pm.getLaunchIntentForPackage(name) != null
                && pm.checkSignatures(context.getPackageName(), name) == PackageManager.SIGNATURE_MATCH;
        } catch (RuntimeException e) { return false; }
    }

    @JavascriptInterface public void read(String name, String id) {
        if (closed || id == null || !id.matches("[0-9a-f-]{36}")) return;
        view.post(() -> {
            if (closed || !document.equals(view.getUrl()) || !view.hasWindowFocus()) return;
            worker.execute(() -> {
                String result = null;
                try {
                    result = readSignedSnapshot(name);
                } catch (Exception invalid) { /* Fail closed without logging provider content. */ }
                final String data = result == null ? "null" : JSONObject.quote(result);
                view.post(() -> {
                    if (!closed && document.equals(view.getUrl()))
                        view.evaluateJavascript("window.awaiPageResult?.(" + JSONObject.quote(id) + "," + data + ")", null);
                });
            });
        });
    }
    // Not a JavascriptInterface. Instrumentation uses the same signed transport on its own fixture.
    public String readSignedSnapshot(String name) throws Exception {
        if (!supports(name)) throw new SecurityException();
        String token = UUID.randomUUID().toString();
        JSONObject params = new JSONObject().put("name","read_pages").put("arguments",new JSONObject());
        JSONObject rpc = new JSONObject().put("jsonrpc","2.0").put("id",token)
            .put("method","tools/call").put("params",params);
        Bundle reply = context.getContentResolver().call(Uri.parse("content://" + name + ".mcp"),
            "mcp", rpc.toString(), null);
        String raw = reply == null ? null : reply.getString("jsonrpc");
        if (raw == null || raw.length() > 65536 || !supports(name)) throw new SecurityException();
        JSONObject packet = new JSONObject(raw);
        if (!token.equals(packet.getString("id")) || !"2.0".equals(packet.getString("jsonrpc"))
            || packet.has("error") || packet.getJSONObject("result").optBoolean("isError")) throw new SecurityException();
        return packet.getJSONObject("result").getJSONObject("structuredContent").toString();
    }
    void close() { closed = true; worker.shutdownNow(); view.removeJavascriptInterface("AwaiAppPages"); }
}
