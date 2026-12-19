package network.awai.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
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
    private final Activity owner;
    private final WebView view;
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private String pending, bytes;
    private int code;
    private boolean destroyed;
    private static final String ORIGIN="https://appassets.androidplatform.net";
    SessionBridge(Activity owner,WebView view) { this.owner=owner; this.view=view; }

    private boolean trusted() {
        return ManimaniRoute.inspect(owner).requestable();
    }
    @JavascriptInterface public String inferenceRoute() {
        return ManimaniRoute.inspect(owner).json();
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
    @JavascriptInterface public void launchApp(String id, String pkg) {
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
            network.awai.platform.SessionLaunch.start(owner, view, pkg, reply);
        });
    }
    @JavascriptInterface public boolean supportsTurn() { return trusted(); }
    @JavascriptInterface public void request(String id,String operation,String input) {
        if (id==null || !id.matches("[a-f0-9-]{36}") || input==null || input.length()>65536) return;
        owner.runOnUiThread(()->{
            if (!local()) return;
            if (!owner.hasWindowFocus()) { post(id,null); return; }
            if (pending!=null) { post(id,null); return; }
            pending=id;
            try {
                boolean citation = "context".equals(operation);
                if (("turn".equals(operation) || citation) && trusted() && !input.trim().isEmpty() &&
                    input.getBytes(StandardCharsets.UTF_8).length<=6144) {
                    code=TURN;
                    AlertDialog dialog=new AlertDialog.Builder(owner).setTitle("営の Manimani に渡しますか？")
                        .setMessage((citation
                            ? "今回の質問と選んだ引用だけを端末内で処理します。回答から操作は実行しません。"
                            : "今回の質問だけを端末内で処理します。履歴やファイルは渡しません。")+"\n\n"+input)
                        .setNegativeButton("やめる",(d,w)->decline()).setOnCancelListener(d->decline())
                        .setPositiveButton("今回のみ",(d,w)->{
                            if (!local() || !id.equals(pending) || !trusted()) { finish(null); return; }
                            try { owner.startActivityForResult(turn().putExtra("requestId",id).putExtra("prompt",input),TURN); }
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
    private void post(String id,String text) { post(id,text,null); }
    private void post(String id,String text,JSONObject details) {
        if (local()) view.evaluateJavascript("window.awaiSessionResult?.("+JSONObject.quote(id)+","+
            (text==null?"null":JSONObject.quote(text))+","+(details==null?"null":details.toString())+")",null);
    }
    private void finish(String text) { finish(text,null); }
    private void finish(String text,JSONObject details) {
        if (pending!=null) post(pending,text,details);
        pending=null; bytes=null; code=0;
    }
    void close() { destroyed=true; latestProbe=null; probes.shutdownNow(); pending=null; bytes=null;io.shutdownNow();view.removeJavascriptInterface("AwaiSession"); }
}
