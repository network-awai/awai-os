package network.awai.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.pm.PackageManager;
import network.awai.platform.LaunchRule.Outcome;
import network.awai.platform.Strings;

/** One sentence why an app stays closed, and the step that helps when there is one (AWAI-181). */
final class ClosedApp {
    static final String READING = "home_closed_reading";

    private ClosedApp() {}

    /** The age group belongs to an account, so a person without one starts by linking it. */
    static String sentence(Context context, Outcome why) {
        switch (why) {
            case DECLARE_AGE: return LaunchAge.ended(context) ? "home_closed_ended"
                    : !LaunchAge.linked(context) ? "home_closed_link"
                    : LaunchAge.unread(context) ? "home_closed_unread" : "home_closed_declare";
            case NOT_REVIEWED: return "home_closed_not_reviewed";
            case TOO_YOUNG: return "home_closed_too_young";
            default: return "home_closed_store";
        }
    }

    static void show(Activity activity, String id, Outcome why, Runnable retry, Runnable step) {
        boolean ended = LaunchAge.ended(activity), linked = LaunchAge.linked(activity) && !ended, unread = linked && LaunchAge.unread(activity);
        String label = id;
        try {
            PackageManager pm = activity.getPackageManager();
            label = pm.getApplicationInfo(id, 0).loadLabel(pm).toString();
        } catch (PackageManager.NameNotFoundException missing) { /* the id says enough */ }
        AlertDialog.Builder dialog = new AlertDialog.Builder(activity)
                .setTitle(Strings.get(activity, "home_closed_title", label))
                .setMessage(Strings.get(activity, sentence(activity, why)));
        if (why == Outcome.DECLARE_AGE)
            dialog.setPositiveButton(Strings.get(activity, unread ? "home_closed_retry" : linked ? "home_closed_settings" : "home_closed_link_step"),
                    (d, w) -> (unread ? retry : step).run())
                    .setNegativeButton(Strings.get(activity, "home_closed_close"), null);
        else dialog.setPositiveButton(Strings.get(activity, "home_closed_close"), null);
        dialog.show();
    }
}
