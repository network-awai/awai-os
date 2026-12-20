package network.awai.home;

import network.awai.platform.SessionPublishers;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import java.util.concurrent.atomic.AtomicReference;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Android adapter for signed local MCP tools. The UI only renders structured text,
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

    @JavascriptInterface public boolean supports(String name) { return provider(name, ".mcp"); }
    @JavascriptInterface public boolean supportsScreen(String name) { return provider(name, ".mcp.screen"); }
    @JavascriptInterface public boolean supportsScreenLaunch(String name) {
        return supportsScreen(name) && network.awai.platform.SessionLaunch.supportsScreenLaunch(context, name);
    }
    @JavascriptInterface public boolean supportsSequence(String name) {
        return capability(name, "network.awai.screen.sequence");
    }
    @JavascriptInterface public boolean supportsEdge(String name) {
        return capability(name, "network.awai.screen.edge");
    }
    private boolean capability(String name, String key) {
        if (!supportsScreen(name)) return false;
        try {
            ProviderInfo p = context.getPackageManager().resolveContentProvider(name + ".mcp.screen", PackageManager.GET_META_DATA);
            return p != null && name.equals(p.packageName) && p.metaData != null
                && p.metaData.getInt(key, 0) == 1;
        } catch (RuntimeException unavailable) { return false; }
    }

    private final AtomicReference<Sequence> running = new AtomicReference<>();
    private final class Sequence extends ResultReceiver {
        final String id, name, direction, edge;
        final int count;
        final long deadline = SystemClock.elapsedRealtime() + 8500;
        int next;
        Sequence(String id, String name, String direction, int count, String edge) {
            super(new Handler(Looper.getMainLooper()));
            this.id=id; this.name=name; this.direction=direction; this.count=count; this.edge=edge;
        }
        boolean supported() { return edge==null ? supportsSequence(name) : supportsEdge(name); }
        String tool() { return edge==null ? "scroll_sequence" : "scroll_to_edge"; }
        boolean current() {
            return running.get()==this && !closed && SystemClock.elapsedRealtime()<deadline
                && view.hasWindowFocus() && view.isShown() && document.equals(view.getUrl());
        }
        @Override protected void onReceiveResult(int index, Bundle data) {
            if (!current() || index!=next || (edge==null && index>=count) || data==null) return;
            try {
                ResultReceiver reply=data.getParcelable("reply");
                if (reply==null) return;
                int[] pos=data.getIntArray("position");
                if (index==0 ? pos!=null : pos==null || pos.length!=3) return;
                next++;
                String receipt = "null";
                if (pos!=null) {
                    JSONObject prior = new JSONObject().put("target",name).put("tool",tool()).put("direction",direction)
                        .put("index",index).put("before",pos[0]).put("after",pos[1]).put("height",pos[2]);
                    if (edge!=null) prior.put("edge",edge).put("atEdge",false);
                    receipt = JSONObject.quote(prior.toString());
                }
                // Let the initiating conversation validate the readback. The
                // stop button remains available before each subsequent move.
                String args = JSONObject.quote(id)+","+index;
                view.evaluateJavascript("window.awaiSequenceProgress?.("+args+","+receipt+")", result -> {
                    if (!"true".equals(result) || !current() || next!=index+1 || !supported()) {
                        reply.send(0,null);
                        return;
                    }
                    if (index==0) { reply.send(1,null); return; }
                    // A progress receipt cannot release the next motion. Recheck
                    // the conversation and source after the user can intervene.
                    view.postDelayed(() -> {
                        if (!current() || next!=index+1 || !supported()) { reply.send(0,null); return; }
                        view.evaluateJavascript("window.awaiSequenceContinue?.("+args+")", live -> {
                            boolean proceed="true".equals(live) && current() && next==index+1 && supported();
                            reply.send(proceed?1:0,null);
                        });
                    },edge==null?400:100);
                });
            } catch (Exception invalid) { running.compareAndSet(this,null); }
        }
    }
    @JavascriptInterface public void stopSequence(String id) {
        Sequence operation=running.get();
        if (operation!=null && operation.id.equals(id)) running.compareAndSet(operation,null);
    }
    @JavascriptInterface public void scrollSequence(String name, String id, String direction, int count) {
        if (closed || id==null || !id.matches("[0-9a-f-]{36}") || count<2 || count>5
            || !("down".equals(direction) || "up".equals(direction)) || !supportsSequence(name)) return;
        start(new Sequence(id,name,direction,count,null));
    }
    @JavascriptInterface public void scrollToEdge(String name,String id,String edge) {
        if (closed || id==null || !id.matches("[0-9a-f-]{36}") || !supportsEdge(name)
            || !("start".equals(edge) || "end".equals(edge))) return;
        start(new Sequence(id,name,"end".equals(edge)?"down":"up",0,edge));
    }
    private void start(Sequence operation) {
        String name=operation.name, id=operation.id;
        if (!running.compareAndSet(null,operation)) return;
        view.post(() -> {
            if (!operation.current()) { running.compareAndSet(operation,null); return; }
            worker.execute(() -> {
                String value=null;
                try {
                    if (running.get()==operation) value=call(name,".mcp.screen",operation.tool(),operation);
                } catch (Exception invalid) { /* No response is a failed operation. */ }
                String raw=value==null?"null":JSONObject.quote(value);
                view.post(() -> {
                    if (operation.current() && operation.supported() && running.compareAndSet(operation,null))
                        view.evaluateJavascript("window.awaiScreenResult?.("+JSONObject.quote(id)+","+raw+")",null);
                });
            });
        });
    }

    private boolean provider(String name, String suffix) {
        if (closed || name == null || name.length() > 200 || !name.matches("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z][a-zA-Z0-9_]*)+")) return false;
        PackageManager pm = context.getPackageManager();
        try {
            ProviderInfo p = pm.resolveContentProvider(name + suffix, 0);
            return p != null && p.enabled && p.exported && p.applicationInfo.enabled
                && (p.applicationInfo.flags & android.content.pm.ApplicationInfo.FLAG_SUSPENDED) == 0 && name.equals(p.packageName)
                && pm.getLaunchIntentForPackage(name) != null
                && ("network.awai.store".equals(name)
                    ? SessionPublishers.trusted(context, name)
                    : pm.checkSignatures(context.getPackageName(), name) == PackageManager.SIGNATURE_MATCH);
        } catch (RuntimeException e) { return false; }
    }

    @JavascriptInterface public void read(String name, String id) { submit(name, id, null); }
    @JavascriptInterface public void scroll(String name, String id, String tool) {
        if ("scroll_up".equals(tool) || "scroll_down".equals(tool)) submit(name, id, tool);
    }
    private void submit(String name, String id, String tool) {
        if (closed || id == null || !id.matches("[0-9a-f-]{36}")) return;
        view.post(() -> {
            if (closed || !document.equals(view.getUrl()) || !view.hasWindowFocus()) return;
            worker.execute(() -> {
                String result = null;
                try {
                    result = tool == null ? readSignedSnapshot(name) : scrollSigned(name, tool);
                } catch (Exception invalid) { /* Fail closed without logging provider content. */ }
                final String data = result == null ? "null" : JSONObject.quote(result);
                view.post(() -> {
                    if (!closed && document.equals(view.getUrl()))
                        view.evaluateJavascript((tool == null ? "window.awaiPageResult?.(" : "window.awaiScreenResult?.(") + JSONObject.quote(id) + "," + data + ")", null);
                });
            });
        });
    }
    // Not a JavascriptInterface. Instrumentation uses the same signed transport on its own fixture.
    public String readSignedSnapshot(String name) throws Exception {
        return call(name, ".mcp", "read_pages");
    }
    public String scrollSigned(String name, String tool) throws Exception {
        if (!"scroll_down".equals(tool) && !"scroll_up".equals(tool)) throw new SecurityException();
        return call(name, ".mcp.screen", tool);
    }
    private String call(String name, String suffix, String tool) throws Exception {
        return call(name,suffix,tool,null);
    }
    private String call(String name,String suffix,String tool,Sequence sequence) throws Exception {
        if (!provider(name, suffix)) throw new SecurityException();
        Bundle extras=null;
        JSONObject arguments=new JSONObject();
        if (sequence!=null) {
            if (!sequence.supported() || running.get()!=sequence) throw new SecurityException();
            extras=new Bundle();
            extras.putParcelable("controller",sequence);
            if (sequence.edge!=null) arguments.put("edge",sequence.edge);
            else arguments.put("count",sequence.count).put("direction",sequence.direction);
        }
        String token = UUID.randomUUID().toString();
        JSONObject params = new JSONObject().put("name",tool).put("arguments",arguments);
        JSONObject rpc = new JSONObject().put("jsonrpc","2.0").put("id",token)
            .put("method","tools/call").put("params",params);
        Bundle reply = context.getContentResolver().call(Uri.parse("content://" + name + suffix),
            "mcp", rpc.toString(), extras);
        String raw = reply == null ? null : reply.getString("jsonrpc");
        if (raw == null || raw.length() > 65536 || !provider(name, suffix)) throw new SecurityException();
        JSONObject packet = new JSONObject(raw);
        if (!token.equals(packet.getString("id")) || !"2.0".equals(packet.getString("jsonrpc"))
            || packet.has("error") || packet.getJSONObject("result").optBoolean("isError")) throw new SecurityException();
        return packet.getJSONObject("result").getJSONObject("structuredContent").toString();
    }
    void close() { closed = true; running.set(null); worker.shutdownNow(); view.removeJavascriptInterface("AwaiAppPages"); }
}
