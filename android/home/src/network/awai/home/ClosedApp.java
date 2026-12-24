package network.awai.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.pm.PackageManager;
import network.awai.platform.LaunchRule.Outcome;
import network.awai.platform.Strings;

/** One sentence why an app stays closed, and the step that helps when there is one (AWAI-181). */
final class ClosedApp {
    private ClosedApp() {}

    static String sentence(Outcome why) {
        switch (why) {
            case DECLARE_AGE: return "home_closed_declare";
            case NOT_REVIEWED: return "home_closed_not_reviewed";
            case TOO_YOUNG: return "home_closed_too_young";
            default: return "home_closed_store";
        }
    }

    static void show(Activity activity, String id, Outcome why, Runnable settings) {
        String label = id;
        try {
            PackageManager pm = activity.getPackageManager();
            label = pm.getApplicationInfo(id, 0).loadLabel(pm).toString();
        } catch (PackageManager.NameNotFoundException missing) { /* the id says enough */ }
        AlertDialog.Builder dialog = new AlertDialog.Builder(activity)
                .setTitle(Strings.get(activity, "home_closed_title", label))
                .setMessage(Strings.get(activity, sentence(why)));
        if (why == Outcome.DECLARE_AGE)
            dialog.setPositiveButton(Strings.get(activity, "home_closed_settings"), (d, w) -> settings.run())
                    .setNegativeButton(Strings.get(activity, "home_closed_close"), null);
        else dialog.setPositiveButton(Strings.get(activity, "home_closed_close"), null);
        dialog.show();
    }
}
