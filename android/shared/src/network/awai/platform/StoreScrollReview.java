package network.awai.platform;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.webkit.WebView;
import java.util.concurrent.CompletableFuture;

/** One Store discovery scroll on the Activity that reported this launch.
 * The channel carries a direction, never the conversation or a generic tool call.
 * All state transitions run on the main thread. */
final class StoreScrollReview extends ResultReceiver {
    private final Activity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final long deadline = SystemClock.elapsedRealtime() + 30000;
    private final Runnable timeout = this::close;
    private ResultReceiver reply;
    private AlertDialog dialog;
    private boolean closed, accepted, dispatched;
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
        return data;
    }

    private boolean current() {
        return !closed && SystemClock.elapsedRealtime() < deadline
            && "network.awai.store".equals(activity.getPackageName())
            && SessionLaunch.visible(activity, web)
            && SessionPublishers.trusted(activity, "network.awai.home");
    }

    @Override protected void onReceiveResult(int move, Bundle request) {
        if (closed || reply != null || request == null || (move != 1 && move != -1)) return;
        try {
            reply = request.getParcelable("reply", ResultReceiver.class);
            if (reply == null || !current()) { close(); return; }
            direction = move;
            ScreenProvider.inspectReview(web, direction, deadline, ready -> {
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
            dialog = new AlertDialog.Builder(activity)
                .setTitle("Manimani · Awai Store")
                .setMessage(ja ? "この一覧を一度だけ動かし、移動前後の位置を元の会話に返します。"
                               : "Scroll this list once and return the before and after positions to your chat.")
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
                Bundle request = new Bundle();
                request.putParcelable("go", SessionLaunch.remoteReceiver(new ResultReceiver(main) {
                    @Override protected void onReceiveResult(int result, Bundle ignored) {
                        if (closed || dispatched) return;
                        if (result != 1 || !current()) { close(); return; }
                        dispatched = true;
                        long end = Math.min(deadline, SystemClock.elapsedRealtime() + 3000);
                        CompletableFuture.supplyAsync(() -> ScreenProvider.reviewedMove(web, direction, offset, height, end,
                                StoreScrollReview.this::current))
                            .whenComplete((offsets, error) -> main.post(() -> {
                                if (error != null || offsets == null || !current()) { close(); return; }
                                Bundle data = new Bundle();
                                data.putIntArray("position", offsets);
                                finish(2, data);
                            }));
                    }
                }));
                reply.send(1, request);
            }
        });
    }

    void close() { finish(-1, null); }
    private void finish(int code, Bundle data) {
        if (closed) return;
        closed = true;
        main.removeCallbacks(timeout);
        if (dialog != null && dialog.isShowing()) dialog.dismiss();
        if (reply != null) reply.send(code, data);
        reply = null;
        dialog = null;
    }
}
