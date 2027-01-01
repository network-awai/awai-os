package network.awai.home;

import android.content.BroadcastReceiver;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.widget.Toast;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import network.awai.platform.AccountGate;
import network.awai.platform.LaunchRule;
import network.awai.platform.Strings;

/**
 * The same answer for the system's own bar and app list, which start apps outside Home (AWAI-181). Only a holder of
 * Android's MANAGE_ACTIVITY_TASKS may ask: the platform and the recents component. It learns yes or no and the sentence
 * to show, never the age group.
 */
public final class LaunchRuleProvider extends ContentProvider {
    static final String METHOD = "may-open-v1";
    private static final long READ_LIMIT_MS = 1500, LATE_LIMIT_MS = 45_000;
    private static final AtomicReference<Late> LATE = new AtomicReference<>();

    /** Android creates providers before any screen, so the source is set for every way into this process. */
    @Override public boolean onCreate() {
        AccountGate.useDeclaredAge(LaunchAge::now);
        // Home starts behind the lock screen, where the record cannot be read. Read it when the person unlocks, so that
        // it is there before the first tap.
        Context app = getContext().getApplicationContext();
        app.registerReceiver(new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (LaunchAge.unread(app)) LaunchAge.read(app, null);
                UnlockedActivity.show(app);
            }
            // Exported, because System UI sends this one and a closed receiver hears only the system itself. No app can
            // send it: Android keeps USER_PRESENT to the platform.
        }, new IntentFilter(Intent.ACTION_USER_PRESENT), Context.RECEIVER_EXPORTED);
        return true;
    }

    @Override public Bundle call(String method, String id, Bundle extras) {
        Context context = getContext();
        if (context == null || !METHOD.equals(method) || id == null || id.length() > 200 ||
                !id.matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")) return null;
        LaunchRule.Outcome why = AccountGate.launch(context, id);
        boolean reading = false;
        if (why == LaunchRule.Outcome.DECLARE_AGE && LaunchAge.unread(context)) {
            CountDownLatch read = new CountDownLatch(1);
            Late late = new Late(id);
            LaunchAge.read(context, () -> {
                read.countDown();
                if (LATE.compareAndSet(late, null)) late.open(context);
            });
            try {
                if (!read.await(READ_LIMIT_MS, TimeUnit.MILLISECONDS)) {
                    LATE.set(late); // the last app the person tapped
                    // When the read ended just now, one of the two takes it back.
                    reading = read.getCount() > 0 || !LATE.compareAndSet(late, null);
                }
                if (!reading) why = AccountGate.launch(context, id);
            } catch (InterruptedException stopped) {
                Thread.currentThread().interrupt();
            }
        }
        Bundle answer = new Bundle();
        answer.putBoolean("open", why == LaunchRule.Outcome.OPEN);
        if (why != LaunchRule.Outcome.OPEN) answer.putString("message", Strings.get(context, reading ? ClosedApp.READING : ClosedApp.sentence(context, why)));
        return answer;
    }

    /** An app the person tapped while the age group was still being read. It opens when the answer is there. */
    private static final class Late {
        final String id;
        final long asked = SystemClock.elapsedRealtime();

        Late(String id) { this.id = id; }

        void open(Context context) {
            if (SystemClock.elapsedRealtime() - asked > LATE_LIMIT_MS || !HostAccountProvider.unlocked(context)) return;
            LaunchRule.Outcome why = AccountGate.launch(context, id);
            Intent app = context.getPackageManager().getLaunchIntentForPackage(id);
            if (why == LaunchRule.Outcome.OPEN && app != null) {
                context.startActivity(app.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                return;
            }
            String message = why == LaunchRule.Outcome.OPEN ? "awai_app_launch_failed" : ClosedApp.sentence(context, why);
            new Handler(Looper.getMainLooper()).post(() -> Toast.makeText(context, Strings.get(context, message), Toast.LENGTH_LONG).show());
        }
    }

    @Override public String getType(Uri uri) { throw new UnsupportedOperationException(); }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
