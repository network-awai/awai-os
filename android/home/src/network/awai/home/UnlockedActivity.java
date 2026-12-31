package network.awai.home;

import android.app.Activity;
import android.app.ActivityOptions;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/**
 * Shows nothing and ends at once. The bar of the system launcher decides whether to stand beside an open screen, and looks
 * again only when the order of the open tasks changes. An unlock changes none, so the bar stayed over Home and over every
 * app with what it had seen behind the lock screen (AWAI-4953). Starting this is such a change.
 */
public final class UnlockedActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        finish();
    }

    static void show(Context context) {
        try {
            context.startActivity(new Intent(context, UnlockedActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS),
                    ActivityOptions.makeCustomAnimation(context, 0, 0).toBundle());
        } catch (RuntimeException refused) { /* the bar goes at the next change of a task */ }
    }
}
