package network.awai.home;

import android.app.Activity;
import android.app.ActivityOptions;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.provider.Settings;

/**
 * Shows nothing and ends at once. The bar of the system launcher decides whether to stand beside an open screen, and looks
 * again only when the order of the open tasks changes. An unlock changes none, so the bar stayed over Home and over every
 * app with what it had seen behind the lock screen (AWAI-5088). Starting this is such a change. The end of the first setup
 * causes none either, so Home also starts it once when it first comes to the front.
 */
public final class UnlockedActivity extends Activity {
    /** Once in each start of Home's process, and not used up while the setup still runs. */
    private static boolean firstLook = true;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        finish();
    }

    /** Home has come to the front. */
    static void atFront(Context context) {
        if (firstLook && Settings.Global.getInt(context.getContentResolver(), Settings.Global.DEVICE_PROVISIONED, 0) == 1
                && Settings.Secure.getInt(context.getContentResolver(), "user_setup_complete", 0) == 1) show(context);
    }

    static void show(Context context) {
        firstLook = false; // before the start: Home gets the front back when this page ends
        try {
            context.startActivity(new Intent(context, UnlockedActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS),
                    ActivityOptions.makeCustomAnimation(context, 0, 0).toBundle());
        } catch (RuntimeException refused) { /* the bar goes at the next change of a task */ }
    }
}
