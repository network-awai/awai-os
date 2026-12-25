package network.awai.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.pm.PackageManager;
import network.awai.platform.LaunchRule.Outcome;
import network.awai.platform.Strings;

/** One sentence why an app stays closed, and the step that helps when there is one (AWAI-181). */
final class ClosedApp {
    private ClosedApp() {}

    /** The age group belongs to an account, so a person without one starts by linking it. */
    static String sentence(Outcome why, boolean linked) {
        switch (why) {
            case DECLARE_AGE: return linked ? "home_closed_declare" : "home_closed_link";
            case NOT_REVIEWED: return "home_closed_not_reviewed";
            case TOO_YOUNG: return "home_closed_too_young";
            default: return "home_closed_store";
        }
    }

    static void show(Activity activity, String id, Outcome why, Runnable step) {
        boolean linked = LaunchAge.linked(activity);
        String label = id;
        try {
            PackageManager pm = activity.getPackageManager();
            label = pm.getApplicationInfo(id, 0).loadLabel(pm).toString();
        } catch (PackageManager.NameNotFoundException missing) { /* the id says enough */ }
        AlertDialog.Builder dialog = new AlertDialog.Builder(activity)
                .setTitle(Strings.get(activity, "home_closed_title", label))
                .setMessage(Strings.get(activity, sentence(why, linked)));
        if (why == Outcome.DECLARE_AGE)
            dialog.setPositiveButton(Strings.get(activity, linked ? "home_closed_settings" : "home_closed_link_step"), (d, w) -> step.run())
                    .setNegativeButton(Strings.get(activity, "home_closed_close"), null);
        else dialog.setPositiveButton(Strings.get(activity, "home_closed_close"), null);
        dialog.show();
    }
}
