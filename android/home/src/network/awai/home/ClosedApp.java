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

    /** The age group can be stated on this device, with or without an account. */
    static String sentence(Context context, Outcome why) {
        switch (why) {
            case DECLARE_AGE: return !HostAccountProvider.secure(context) ? "home_closed_lock" : LaunchAge.unread(context) ? "home_closed_unread"
                    : LaunchAge.settled(context) ? "home_closed_declare" : "home_closed_age";
            case NOT_REVIEWED: return "home_closed_not_reviewed";
            case TOO_YOUNG: return "home_closed_too_young";
            default: return "home_closed_store";
        }
    }

    static void show(Activity activity, String id, Outcome why, Runnable retry, Runnable step) {
        boolean unread = LaunchAge.unread(activity), lock = !HostAccountProvider.secure(activity);
        String label = id;
        try {
            PackageManager pm = activity.getPackageManager();
            label = pm.getApplicationInfo(id, 0).loadLabel(pm).toString();
        } catch (PackageManager.NameNotFoundException missing) { /* the id says enough */ }
        AlertDialog.Builder dialog = new AlertDialog.Builder(activity)
                .setTitle(Strings.get(activity, "home_closed_title", label))
                .setMessage(Strings.get(activity, sentence(activity, why)));
        if (why == Outcome.DECLARE_AGE)
            dialog.setPositiveButton(Strings.get(activity, lock ? "home_closed_lock_step" : unread ? "home_closed_retry" : LaunchAge.settled(activity) ? "home_closed_settings" : "home_closed_age_step"),
                    (d, w) -> (lock ? (Runnable) () -> activity.startActivity(new android.content.Intent(android.app.admin.DevicePolicyManager.ACTION_SET_NEW_PASSWORD).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) : unread ? retry : step).run())
                    .setNegativeButton(Strings.get(activity, "home_closed_close"), null);
        else dialog.setPositiveButton(Strings.get(activity, "home_closed_close"), null);
        dialog.show();
    }
}
