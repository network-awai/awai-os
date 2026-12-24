package network.awai.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import network.awai.platform.AccountGate;
import network.awai.platform.LaunchRule;
import network.awai.platform.SessionLaunch;
import network.awai.platform.SessionPublishers;
import network.awai.platform.StoreSequence;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.view.WindowManager;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Only the packaged Home document. No ambient file access, arbitrary destinations or durable URI grants. */
public final class SessionBridge {
    private static final String ITONAMI=ManimaniRoute.APP;
    private static final int TURN=4534, OPEN=4535, SAVE=4536;
    private final HomeActivity owner;
    private final WebView view;
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private String pending, bytes, handoff;
    private int code;
    private volatile boolean destroyed;
    private final PlannerHandoff planner=new PlannerHandoff();
    private AlertDialog review;
    private static final String ORIGIN="https://appassets.androidplatform.net";
    SessionBridge(HomeActivity owner,WebView view) { this.owner=owner; this.view=view; }

    private ManimaniRoute inspectRoute() {
        ManimaniRoute route=ManimaniRoute.inspect(owner);
        if (!route.requestable()) planner.routeLost();
        return route;
    }
    private boolean trusted() {
        return inspectRoute().requestable();
    }
    @JavascriptInterface public String inferenceRoute() {
        return inspectRoute().json();
    }
    private final ExecutorService probes=Executors.newSingleThreadExecutor();
    private volatile String latestProbe;
    @JavascriptInterface public void checkModel(String id) {
        if (id==null || !id.matches("[a-f0-9-]{36}")) return;
        owner.runOnUiThread(()->{
            if (!local() || !owner.hasWindowFocus()) return;
            latestProbe=id;
            probes.execute(()->{
                if (!id.equals(latestProbe)) return;
                String state=ManimaniRoute.modelReadiness(owner);
                owner.runOnUiThread(()->{
                    if (id.equals(latestProbe) && local() && owner.hasWindowFocus())
                        view.evaluateJavascript("window.awaiModelState?.("+JSONObject.quote(id)+","+
                            JSONObject.quote(state)+")",null);
                });
            });
        });
    }
    private Intent turn() {
        return new Intent("awai.manimani.turn.v1").setClassName(ITONAMI,ITONAMI+".ManimaniTurnActivity");
    }
    private boolean local() {
        return !destroyed && !owner.isFinishing() && (ORIGIN+"/awai/index.html").equals(view.getUrl());
    }
    @JavascriptInterface public void launchApp(String id, String pkg) { launch(id, pkg, false); }
    @JavascriptInterface public void launchForScreen(String id, String pkg) { launch(id, pkg, true); }
    private void launch(String id, String pkg, boolean requireScreenReceipt) {
        if (id == null || !id.matches("[0-9a-f-]{36}") || pkg == null || pkg.length() > 200
            || !pkg.matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")) return;
        owner.runOnUiThread(() -> {
            if (!local()) return;
            java.util.function.Consumer<String> reply = state -> {
                if (local() && !owner.isDestroyed()) view.evaluateJavascript(
                    "window.awaiLaunchResult && window.awaiLaunchResult(" + JSONObject.quote(id) + ","
                    + JSONObject.quote(pkg) + "," + JSONObject.quote(state) + ")", null);
            };
            if (pending != null) { reply.accept("blocked"); return; }
            LaunchRule.Outcome why = AccountGate.launch(owner, pkg);
            if (why != LaunchRule.Outcome.OPEN) {
                owner.explainClosedApp(pkg, why, () -> launch(id, pkg, requireScreenReceipt), () -> reply.accept("blocked"));
                return;
            }
            SessionLaunch.start(owner, view, pkg, reply, requireScreenReceipt,
                (channel, sequences) -> offerStoreReview(id, pkg, channel, sequences));
        });
    }
    private boolean currentStore() {
        return local() && !owner.isDestroyed() && pending == null
            && SessionPublishers.trusted(owner, "network.awai.store");
    }

    // This is not a JavascriptInterface. Only a native foreground receipt
    // from the pinned Store can supply the channel for the next review.
    private void offerStoreReview(String id, String pkg, ResultReceiver channel, boolean sequences) {
        if (!"network.awai.store".equals(pkg) || !currentStore()) return;
        String args = JSONObject.quote(id) + "," + JSONObject.quote(pkg);
        final long deadline = SystemClock.elapsedRealtime() + 30000;
        String state=sequences?"store-sequence-foreground":"store-foreground";
        view.evaluateJavascript("window.awaiLaunchResult?.(" + args + ",'" + state + "')", tool -> {
            int direction = "\"scroll_down\"".equals(tool) ? 1 : "\"scroll_up\"".equals(tool) ? -1 : 0;
            String goal = sequences && tool!=null && tool.length()>2 && tool.startsWith("\"") && tool.endsWith("\"")
                ? tool.substring(1,tool.length()-1) : null;
            StoreSequence batch=StoreSequence.parse(goal);
            if ((direction == 0 && batch==null) || !currentStore() || SystemClock.elapsedRealtime() >= deadline) return;
            String call = "window.awaiStoreReview?.(" + args + "," + tool + ",";
            ResultReceiver reply = new ResultReceiver(new Handler(Looper.getMainLooper())) {
                private boolean requested, allowed, done;
                private void grant(ResultReceiver go, String active) {
                    allowed="true".equals(active) && !done && currentStore() && SystemClock.elapsedRealtime()<deadline;
                    if (!allowed) done=true;
                    go.send(allowed?1:0,null);
                }
                @Override protected void onReceiveResult(int code, Bundle data) {
                    if (done || !currentStore() || SystemClock.elapsedRealtime() >= deadline) return;
                    String values="null";
                    if (batch!=null && (code==2 || code==3)) {
                        int[] p=data==null?null:data.getIntArray("position");
                        int index=data==null?-1:data.getInt("index",-1);
                        if (!allowed || data==null || !data.containsKey("atEdge") ||
                            !batch.record(index,p,data.getBoolean("atEdge")) || batch.complete()!=(code==2)) {
                            done=true;
                            view.evaluateJavascript(call+"'failed',null)",null);
                            return;
                        }
                        values="["+index+","+p[0]+","+p[1]+","+p[2]+"]";
                    }
                    if (code == 1 || (code==3 && batch!=null)) {
                        if ((code==1 && requested) || data == null) return;
                        ResultReceiver go = data.getParcelable("go", ResultReceiver.class);
                        if (go == null) return;
                        requested = true;
                        allowed=false;
                        view.evaluateJavascript(call + (code==1?"'approve',":"'progress',")+values+")", active -> {
                            if (code==1 || !"true".equals(active)) { grant(go,active); return; }
                            // Never carry a previous answer across the pause.
                            // Recheck the session after the opportunity to stop.
                            int index=batch.index();
                            view.postDelayed(()->{
                                if (done || !currentStore() || SystemClock.elapsedRealtime()>=deadline) {
                                    grant(go,null); return;
                                }
                                view.evaluateJavascript(call+"'continue',"+index+")",live->grant(go,live));
                            },batch.edge()?150:400);
                        });
                        return;
                    }
                    done = true;
                    if (batch!=null) {
                        String phase=code==2?"moved":code==0 && !requested?"denied":code==-2?"stopped":"failed";
                        view.evaluateJavascript(call+JSONObject.quote(phase)+","+values+")",null);
                        return;
                    }
                    int[] pos = code == 2 && allowed && data != null ? data.getIntArray("position") : null;
                    String phase = code == 0 && !requested ? "denied" : "failed";
                    if (pos != null && pos.length == 3) {
                        phase = "moved";
                        values = "[" + pos[0] + "," + pos[1] + "," + pos[2] + "]";
                    }
                    view.evaluateJavascript(call + JSONObject.quote(phase) + "," + values + ")", null);
                }
            };
            Bundle request = new Bundle();
            request.putParcelable("reply", SessionLaunch.remoteReceiver(reply));
            if (batch!=null) request.putString("goal",goal);
            channel.send(batch!=null?2:direction, request);
        });
    }

    @JavascriptInterface public boolean supportsTurn() { return trusted(); }
    // A fresh binding starts with no authority, including after restoring a chat.
    @JavascriptInterface public String beginPlanner() { return destroyed ? "" : planner.begin(); }
    @JavascriptInterface public void endPlanner(String binding) { planner.end(binding); }
    @JavascriptInterface public String plannerStatus(String binding) {
        if (destroyed || !planner.current(binding)) return "";
        return planner.status(binding,ManimaniRoute.plannerRoute(owner));
    }
    @JavascriptInterface public String plannerStatusWithReviews(String binding) {
        if (destroyed || !planner.current(binding)) return "";
        return planner.statusWithReviews(binding,ManimaniRoute.plannerRoute(owner));
    }
    @JavascriptInterface public void revokePlanner(String binding) { planner.revoke(binding); }
    @JavascriptInterface public void reviewPlanner(String binding) {
        owner.runOnUiThread(()->{
            if (!local() || !owner.hasWindowFocus() || pending!=null || review!=null || !planner.current(binding)) return;
            try {
                PlannerHandoff.Review proposal=planner.propose(binding,ManimaniRoute.plannerRoute(owner));
                if (proposal==null) return;
                review=new AlertDialog.Builder(owner).setTitle("定型の操作案を営に任せますか？")
                    .setMessage("この会話では、ページ移動・メモ作成・アプリ一覧・履歴・資料の読み込み・スクロールの定型依頼を、Home で毎回確認せずに端末内の営へ渡します。\n\n"
                        +"入力は決められた文だけです。対象アプリは仮名にし、資料の本文、会話履歴、自由な質問は含めません。外部には送信しません。\n\n"
                        +"Murakumo での生成確認と、アプリを操作する際の確認は残ります。Home で解除でき、会話を切り替えるか Home を終了すると解除されます。")
                    .setNegativeButton("やめる",(d,w)->{
                        if (local() && review==d) planner.decline(proposal);
                    })
                    .setPositiveButton("この会話で任せる",(d,w)->{
                        if (local() && pending==null && review==d)
                            planner.approve(proposal,ManimaniRoute.plannerRoute(owner));
                    }).create();
                review.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                review.setOnDismissListener(d->{
                    if (review==d) review=null;
                    if (local()) view.evaluateJavascript("window.awaiPlannerChanged?.()",null);
                });
                review.show();
                review.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
            } catch(RuntimeException unavailable) {
                planner.revoke(binding);
                if (review!=null) review.dismiss();
                review=null;
            }
        });
    }
    @JavascriptInterface public void requestPlan(String binding,String id,String input) {
        if (binding==null) return;
        requestBound(id,"turn",input,binding);
    }
    @JavascriptInterface public void request(String id,String operation,String input) {
        requestBound(id,operation,input,null);
    }
    private void forward(String id,String input,String decision) {
        owner.startActivityForResult(turn().putExtra("requestId",id).putExtra("prompt",input),TURN);
        handoff=decision;
    }
    private void requestBound(String id,String operation,String input,String binding) {
        if (id==null || !id.matches("[a-f0-9-]{36}") || input==null || input.length()>65536) return;
        owner.runOnUiThread(()->{
            if (!local()) return;
            if (!owner.hasWindowFocus()) { post(id,null); return; }
            if (pending!=null || review!=null || (binding!=null && !planner.current(binding))) { post(id,null); return; }
            pending=id;
            try {
                boolean citation = "context".equals(operation);
                if (("turn".equals(operation) || citation) && trusted() && !input.trim().isEmpty() &&
                    input.getBytes(StandardCharsets.UTF_8).length<=6144) {
                    code=TURN;
                    if (binding!=null && planner.dispatch(binding,ManimaniRoute.plannerRoute(owner),input,()->forward(id,input,"delegated"))) return;
                    AlertDialog dialog=new AlertDialog.Builder(owner).setTitle("営の Manimani に渡しますか？")
                        .setMessage(network.awai.review.ManimaniReview.home(input,citation))
                        .setNegativeButton("やめる",(d,w)->decline()).setOnCancelListener(d->decline())
                        .setPositiveButton("今回のみ",(d,w)->{
                            if (!local() || !id.equals(pending) || !trusted() || (binding!=null && !planner.current(binding))) { finish(null); return; }
                            try { forward(id,input,"reviewed"); }
                            catch(RuntimeException unavailable) { finish(null); }
                        }).create();
                    dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    dialog.show();
                } else if ("open".equals(operation) || "save".equals(operation)) {
                    code="open".equals(operation)?OPEN:SAVE;
                    Intent f=new Intent(code==OPEN?Intent.ACTION_OPEN_DOCUMENT:Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType(code==OPEN?"text/*":"text/markdown")
                        .putExtra(Intent.EXTRA_LOCAL_ONLY,true);
                    if(code==SAVE){bytes=input; f.putExtra(Intent.EXTRA_TITLE,"Awai.md");}
                    owner.startActivityForResult(f,code);
                } else finish(null);
            } catch(RuntimeException unavailable) { finish(null); }
        });
    }
    boolean receive(int request,int result,Intent data) {
        if (pending==null || request!=code) return false;
        try {
            if(code==TURN) {
                ManimaniReceipt receipt=trusted()?ManimaniReceipt.decode(pending,result,data):null;
                if(receipt==null) finish(null);
                else finish(receipt.text,receipt.details);
                return true;
            }
            if(result!=Activity.RESULT_OK || data==null){ finish(null);return true; }
            final Uri uri=data.getData();
            if(uri==null || !"content".equals(uri.getScheme())) { finish(null);return true; }
            final String write=bytes;
            io.execute(()->{
                try {
                    if(write==null) {
                        byte[] buf=new byte[65537]; int total=0;
                        try(InputStream in=owner.getContentResolver().openInputStream(uri)){
                            while(total<buf.length){int n=in.read(buf,total,buf.length-total);if(n<=0)break;total+=n;}
                        }
                        final String text=total<buf.length?new String(buf,0,total,StandardCharsets.UTF_8):null;
                        owner.runOnUiThread(()->finish(text));
                    } else {
                        try(OutputStream out=owner.getContentResolver().openOutputStream(uri,"wt")){
                            out.write(write.getBytes(StandardCharsets.UTF_8));
                        }
                        owner.runOnUiThread(()->finish("saved"));
                    }
                } catch(Exception failure){owner.runOnUiThread(()->finish(null));}
            });
        } catch(RuntimeException invalid){ finish(null); }
        return true;
    }
    private void decline() {
        try { finish(null,new JSONObject().put("outcome","not-sent")); }
        catch (org.json.JSONException invalid) { finish(null); }
    }
    private void post(String id,String text) { post(id,text,null,null); }
    private void post(String id,String text,JSONObject details,String route) {
        if (local()) view.evaluateJavascript("window.awaiSessionResult?.("+JSONObject.quote(id)+","+
            (text==null?"null":JSONObject.quote(text))+","+(details==null?"null":details.toString())+","+
            (route==null?"null":JSONObject.quote(route))+")",null);
    }
    private void finish(String text) { finish(text,null); }
    private void finish(String text,JSONObject details) {
        if (pending!=null) post(pending,text,details,handoff);
        handoff=null; pending=null; bytes=null; code=0;
    }
    void close() { destroyed=true; planner.clear(); if (review!=null) review.dismiss(); latestProbe=null; probes.shutdownNow(); pending=null; bytes=null;io.shutdownNow();view.removeJavascriptInterface("AwaiSession"); }
}
