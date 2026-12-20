package network.awai.platform;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.ResultReceiver;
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
    private static final AtomicBoolean busy = new AtomicBoolean();
    private static final String DISCOVERY =
        "!!document.querySelector('.store-nav button:first-child[aria-current=page]')"
        + " && !document.querySelector('dialog[open],input:focus,textarea:focus,[contenteditable]:focus')";
    public static void attach(WebView view) { surface = new WeakReference<>(view); }
    public static void detach(WebView view) { if (surface.get() == view) surface.clear(); }
    protected String homePackage() { return "network.awai.home"; }

    private static boolean visible(WebView w, long deadline, java.util.function.BooleanSupplier active) {
        if (w == null || w != surface.get() || !w.isAttachedToWindow() || !w.isShown()
            || w.getWindowVisibility() != View.VISIBLE || w.getHeight() <= 0
            || SystemClock.elapsedRealtime() >= deadline
            || !"https://appassets.androidplatform.net/awai/index.html".equals(w.getUrl())
            || !active.getAsBoolean() || w.getContext().getSystemService(KeyguardManager.class).isKeyguardLocked()) return false;
        if (w.getContext() instanceof Activity) {
            Activity a = (Activity) w.getContext();
            if (a.isFinishing() || a.isDestroyed() ||
                (a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0) return false;
        }
        return true;
    }

    @Override public Bundle call(String method, String request, Bundle extras) {
        String caller = getCallingPackage();
        if (!homePackage().equals(caller) || !SessionPublishers.trusted(getContext(), caller)
            || !"mcp".equals(method) || request == null || request.length() > 1024
            || Looper.myLooper() == Looper.getMainLooper() || !busy.compareAndSet(false, true)) return null;
        try {
            JSONObject rpc = new JSONObject(request), params = rpc.getJSONObject("params");
            String id = rpc.getString("id"), tool = params.getString("name");
            JSONObject args = params.getJSONObject("arguments");
            if (rpc.length() != 4 || params.length() != 2 || !id.matches("[a-f0-9-]{36}")
                || !"2.0".equals(rpc.getString("jsonrpc")) || !"tools/call".equals(rpc.getString("method"))) return null;
            boolean edgeGoal = "scroll_to_edge".equals(tool);
            boolean sequence = edgeGoal || "scroll_sequence".equals(tool);
            int count = 1;
            String move = tool;
            ResultReceiver controller = null;
            if (sequence) {
                if (extras == null) return null;
                controller = extras.getParcelable("controller");
                if (controller == null) return null;
                if (edgeGoal) {
                    if (args.length()!=1 || !(args.get("edge") instanceof String)) return null;
                    String edge=args.getString("edge");
                    if (!"start".equals(edge) && !"end".equals(edge)) return null;
                    move="end".equals(edge)?"scroll_down":"scroll_up";
                } else {
                    if (args.length()!=2 || !(args.get("count") instanceof Integer)) return null;
                    count = args.getInt("count");
                    if (count < 2 || count > 5) return null;
                    move = "scroll_" + args.getString("direction");
                }
            } else if (args.length() != 0) return null;
            int direction = "scroll_down".equals(move) ? 1 : "scroll_up".equals(move) ? -1 : 0;
            if (direction == 0) return null;
            long deadline = SystemClock.elapsedRealtime() + (sequence ? 8000 : 3000);
            WebView view = surface.get();
            // Re-enter Home at every boundary. The watchdog aborts a stuck or growing
            // list. Only an observed edge after rendering can complete a destination.
            Position observed = null;
            int index=0;
            do {
                if (sequence && !current(controller,index,observed==null?null:observed.offsets,deadline)) return null;
                observed = move(view,direction,observed==null?null:observed.offsets,deadline,edgeGoal,()->true);
                if (observed==null) return null;
                index++;
            } while (edgeGoal ? !observed.atEdge : index<count);
            int[] pos=observed.offsets;
            JSONObject effect = new JSONObject().put("target",getContext().getPackageName()).put("tool",tool)
                .put("before",pos[0]).put("after",pos[1]).put("height",pos[2]);
            if (sequence) effect.put("index",index).put("direction",direction>0?"down":"up");
            if (edgeGoal) effect.put("edge",args.getString("edge")).put("atEdge",observed.atEdge);
            Bundle out = new Bundle();
            out.putString("jsonrpc",new JSONObject().put("jsonrpc","2.0").put("id",id)
                .put("result",new JSONObject().put("structuredContent",effect)
                .put("content",new org.json.JSONArray())).toString());
            return out;
        } catch (Exception unavailable) { return null; }
        finally { busy.set(false); }
    }

    // A fresh one-use reply channel for every boundary. No screen contents.
    // Only the provider thread waits. Neither application's UI thread blocks.
    private static boolean current(ResultReceiver controller, int index, int[] previous, long deadline) throws Exception {
        CompletableFuture<Boolean> answer = new CompletableFuture<>();
        Bundle data = new Bundle();
        if (previous != null) data.putIntArray("position", previous);
        data.putParcelable("reply", new ResultReceiver(new Handler(Looper.getMainLooper())) {
            @Override protected void onReceiveResult(int code, Bundle unused) { answer.complete(code == 1); }
        });
        if (SystemClock.elapsedRealtime() >= deadline) return false;
        controller.send(index, data);
        return answer.get(1500, TimeUnit.MILLISECONDS) && SystemClock.elapsedRealtime() < deadline;
    }

    private static final class Position {
        final int[] offsets;
        final boolean atEdge;
        Position(int before,int after,int height,boolean atEdge) {
            offsets = new int[]{before,after,height};
            this.atEdge = atEdge;
        }
    }
    static void inspectReview(WebView w, int direction, long deadline, java.util.function.Consumer<Boolean> ready) {
        w.evaluateJavascript(DISCOVERY, allowed -> ready.accept("true".equals(allowed)
            && visible(w, deadline, () -> !busy.get()) && w.canScrollVertically(direction)));
    }

    // Same discovery-only surface, lock, movement and visual readback as MCP.
    // A foreground Store review additionally binds the resumed Activity and focus.
    static int[] reviewedMove(WebView view, int direction, int offset, int height, long deadline,
                              java.util.function.BooleanSupplier active) {
        if ((direction != 1 && direction != -1) || !busy.compareAndSet(false, true)) return null;
        try {
            Position result = move(view, direction, new int[]{offset, offset, height}, deadline, false, active);
            return result == null ? null : result.offsets;
        } catch (Exception unavailable) { return null; }
        finally { busy.set(false); }
    }
    private static Position move(WebView w, int direction, int[] prior, long deadline, boolean edgeGoal,
                                 java.util.function.BooleanSupplier active) throws Exception {
        CompletableFuture<Position> readback = new CompletableFuture<>();
        try {
            new Handler(Looper.getMainLooper()).post(() -> {
                if (!visible(w, deadline, active)) { readback.complete(null); return; }
                w.evaluateJavascript(DISCOVERY, allowed -> {
                    if (!"true".equals(allowed) || readback.isDone() || !visible(w, deadline, active)) {
                        readback.complete(null); return;
                    }
                    boolean already = !w.canScrollVertically(direction);
                    if (already && (!edgeGoal || prior!=null)) { readback.complete(null); return; }
                    int before = w.getScrollY(), height = w.getHeight();
                    if (prior != null && (before != prior[1] || height != prior[2])) { readback.complete(null); return; }
                    if (!already) w.scrollBy(0, direction * (height * 3 / 4));
                    w.postVisualStateCallback(1, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) {
                            if (!visible(w, deadline, active)) { readback.complete(null); return; }
                            w.evaluateJavascript(DISCOVERY, stillAllowed -> {
                                int after = w.getScrollY(), delta = direction * (after - before);
                                boolean atEdge = !w.canScrollVertically(direction);
                                boolean valid = already ? atEdge && before==after : delta>0 && delta<=height*3/4;
                                readback.complete("true".equals(stillAllowed) && visible(w,deadline,active)
                                    && w.getHeight()==height && valid && before>=0 && after>=0
                                    ? new Position(before,after,height,atEdge) : null);
                            });
                        }
                    });
                });
            });
            return readback.get(3200, TimeUnit.MILLISECONDS);
        } finally { readback.cancel(false); }
    }
    @Override public boolean onCreate(){return true;}
    @Override public Cursor query(Uri u,String[] p,String s,String[] a,String o){return null;}
    @Override public Uri insert(Uri u,ContentValues v){return null;}
    @Override public int update(Uri u,ContentValues v,String s,String[] a){return 0;}
    @Override public int delete(Uri u,String s,String[] a){return 0;}
    @Override public String getType(Uri u){return null;}
}
