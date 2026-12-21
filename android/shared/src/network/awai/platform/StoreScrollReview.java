package network.awai.platform;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.view.Gravity;
import android.view.ViewGroup;
import java.util.concurrent.CompletableFuture;

/** Bounded discovery scroll on the Activity that reported this launch.
 * The channel carries a direction and scope, never the conversation or a generic tool call.
 * All state transitions run on the main thread. */
final class StoreScrollReview extends ResultReceiver {
    private final Activity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final long deadline = SystemClock.elapsedRealtime() + 30000;
    private final Runnable timeout = this::close;
    private ResultReceiver reply;
    private AlertDialog dialog;
    private boolean closed, accepted;
    private StoreSequence batch;
    private Button stop;
    private long movementDeadline;
    private int direction, offset, height;

    StoreScrollReview(Activity activity, WebView web) {
        super(new Handler(Looper.getMainLooper()));
        this.activity = activity;
        this.web = web;
        main.postDelayed(timeout, 30000);
    }

    Bundle channel() {
        Bundle data = new Bundle();
        data.putInt("display", activity.getDisplay().getDisplayId());
        data.putParcelable("review", SessionLaunch.remoteReceiver(this));
        data.putInt("sequenceVersion",1);
        return data;
    }

    private boolean current() {
        return !closed && SystemClock.elapsedRealtime() < deadline
            && "network.awai.store".equals(activity.getPackageName())
            && SessionLaunch.visible(activity, web)
            && SessionPublishers.trusted(activity, "network.awai.home");
    }

    @Override protected void onReceiveResult(int move, Bundle request) {
        if (closed || reply != null || request == null || (move != 1 && move != -1 && move != 2)) return;
        try {
            reply = request.getParcelable("reply", ResultReceiver.class);
            if (reply == null || !current()) { close(); return; }
            if (move==2) {
                batch=StoreSequence.parse(request.getString("goal"));
                if (batch==null) { close(); return; }
            } else if (request.containsKey("goal")) { close(); return; }
            direction = batch==null?move:batch.direction;
            ScreenProvider.inspectReview(web, direction, deadline, batch!=null && batch.edge(), ready -> {
                if (!ready || !current()) { close(); return; }
                offset = web.getScrollY();
                height = web.getHeight();
                showReview();
            });
        } catch (RuntimeException unavailable) { close(); }
    }

    private void showReview() {
        try {
            boolean ja = "ja".equals(activity.getResources().getConfiguration().getLocales().get(0).getLanguage());
            String label = ja ? (direction == 1 ? "下へスクロール" : "上へスクロール")
                              : (direction == 1 ? "Scroll down" : "Scroll up");
            String message=ja ? "この一覧を一度だけ動かし、移動前後の位置を元の会話に返します。"
                              : "Scroll this list once and return the before and after positions to your chat.";
            if (batch!=null) {
                if (batch.edge()) label=ja ? (direction==1?"末尾まで移動":"先頭まで移動")
                    : (direction==1?"Scroll to end":"Scroll to start");
                else label=ja ? (direction==1?"下へ":"上へ")+batch.count+"回スクロール" : label+" "+batch.count+" times";
                message=ja ? "この一覧だけを動かし、移動ごとに位置を元の会話に返します。画面に触れるかホイールを回すと停止します。最初のタッチでは項目を開きません。"
                           : "Only this list will move. Each position goes back to your chat. Touch the screen or scroll to stop. The first touch won't open an item.";
            }
            dialog = new AlertDialog.Builder(activity)
                .setTitle("Manimani · Awai Store")
                .setMessage(message)
                .setNegativeButton(android.R.string.cancel, (d, which) -> finish(0, null))
                .setPositiveButton(label, (d, which) -> approve())
                .setOnCancelListener(d -> finish(0, null)).create();
            dialog.show();
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
        } catch (RuntimeException unavailable) { close(); }
    }

    private void approve() {
        if (closed || accepted || dialog == null || !dialog.isShowing()
            || !dialog.getWindow().getDecorView().hasWindowFocus()) { close(); return; }
        accepted = true;
        // Wait for the underlying Store window to regain focus after dismissal.
        final long until = Math.min(deadline, SystemClock.elapsedRealtime() + 1500);
        main.post(new Runnable() {
            public void run() {
                if (closed) return;
                if (SystemClock.elapsedRealtime() >= until) { close(); return; }
                if (!activity.hasWindowFocus()) { main.postDelayed(this, 32); return; }
                if (!current()) { close(); return; }
                if (batch==null) requestNext(null);
                else showStop();
            }
        });
    }

    private void showStop() {
        try {
            stop=new Button(activity);
            boolean ja="ja".equals(activity.getResources().getConfiguration().getLocales().get(0).getLanguage());
            stop.setText(ja?"停止":"Stop");
            stop.setFilterTouchesWhenObscured(true);
            stop.setOnClickListener(v->finish(-2,null));
            FrameLayout.LayoutParams params=new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,ViewGroup.LayoutParams.WRAP_CONTENT,Gravity.CENTER_VERTICAL|Gravity.END);
            params.rightMargin=Math.round(16*activity.getResources().getDisplayMetrics().density);
            activity.addContentView(stop,params);
            stop.postDelayed(()->requestNext(null),350);
        } catch (RuntimeException unavailable) { close(); }
    }

    private boolean ready() {
        if (!current()) return false;
        if (batch==null) return true;
        android.graphics.Rect bounds=new android.graphics.Rect();
        return stop!=null && stop.isEnabled() && stop.isShown() && stop.hasWindowFocus()
            && stop.getGlobalVisibleRect(bounds) && bounds.height()==stop.getHeight() && bounds.width()==stop.getWidth();
    }
    // Every continuation has a distinct one-use reply. The Store never drives
    // another move without the original Home session checking the last one.
    private void requestNext(Bundle prior) {
        if (!ready()) { close(); return; }
        Bundle request=prior==null?new Bundle():prior;
        request.putParcelable("go",SessionLaunch.remoteReceiver(new ResultReceiver(main) {
            private boolean used;
            @Override protected void onReceiveResult(int result,Bundle ignored) {
                if (closed || used) return;
                used=true;
                if (result!=1 || !ready()) { close(); return; }
                if (prior==null) movementDeadline=Math.min(deadline,SystemClock.elapsedRealtime()+(batch==null?3000:8000));
                if (SystemClock.elapsedRealtime()>=movementDeadline) { close(); return; }
                boolean firstEdge=batch!=null && batch.edge() && batch.index()==0;
                CompletableFuture.supplyAsync(()->ScreenProvider.reviewedMove(web,direction,offset,height,movementDeadline,
                    firstEdge,StoreScrollReview.this::ready)).whenComplete((pos,error)->main.post(()->{
                        if (error!=null || pos==null || !ready()) { close(); return; }
                        Bundle data=new Bundle();
                        data.putIntArray("position",pos.offsets);
                        if (batch==null) { finish(2,data); return; }
                        if (!batch.record(batch.index()+1,pos.offsets,pos.atEdge)) { close(); return; }
                        data.putInt("index",batch.index());
                        data.putBoolean("atEdge",pos.atEdge);
                        if (batch.complete()) { finish(2,data); return; }
                        offset=pos.offsets[1];
                        // Publish immediately, even if the user stops during the
                        // pause before the next session check.
                        requestNext(data);
                    }));
            }
        }));
        reply.send(prior==null?1:3,request);
    }

    boolean takeOver() {
        // The approval dialog itself takes focus before the sequence is accepted.
        if (closed || !accepted || batch == null) return false;
        finish(-2, null);
        return true;
    }

    void close() { finish(-1, null); }
    private void finish(int code, Bundle data) {
        if (closed) return;
        closed = true;
        main.removeCallbacks(timeout);
        if (stop!=null && stop.getParent() instanceof ViewGroup) ((ViewGroup)stop.getParent()).removeView(stop);
        stop=null;
        if (dialog != null && dialog.isShowing()) dialog.dismiss();
        if (reply != null) reply.send(code, data);
        reply = null;
        dialog = null;
    }
}
