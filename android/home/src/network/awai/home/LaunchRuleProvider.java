package network.awai.home;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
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
    private static final long READ_LIMIT_MS = 1500;

    /** Android creates providers before any screen, so the source is set for every way into this process. */
    @Override public boolean onCreate() {
        AccountGate.useDeclaredAge(LaunchAge::now);
        return true;
    }

    @Override public Bundle call(String method, String id, Bundle extras) {
        Context context = getContext();
        if (context == null || !METHOD.equals(method) || id == null || id.length() > 200 ||
                !id.matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")) return null;
        LaunchRule.Outcome why = AccountGate.launch(context, id);
        if (why == LaunchRule.Outcome.DECLARE_AGE && LaunchAge.now(context) == LaunchRule.Declared.UNREADABLE) {
            CountDownLatch read = new CountDownLatch(1);
            LaunchAge.read(context, read::countDown);
            try {
                if (read.await(READ_LIMIT_MS, TimeUnit.MILLISECONDS)) why = AccountGate.launch(context, id);
            } catch (InterruptedException stopped) {
                Thread.currentThread().interrupt();
            }
        }
        Bundle answer = new Bundle();
        answer.putBoolean("open", why == LaunchRule.Outcome.OPEN);
        if (why != LaunchRule.Outcome.OPEN) answer.putString("message", Strings.get(context, ClosedApp.sentence(why, LaunchAge.linked(context))));
        return answer;
    }

    @Override public String getType(Uri uri) { throw new UnsupportedOperationException(); }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}
