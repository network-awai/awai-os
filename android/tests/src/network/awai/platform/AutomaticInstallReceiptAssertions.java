package network.awai.platform;

import android.content.Context;
import android.content.ContextWrapper;
import android.content.SharedPreferences;
import java.util.UUID;

/** Regression checks for independently completed automatic install sessions. */
public final class AutomaticInstallReceiptAssertions {
    private AutomaticInstallReceiptAssertions() {}

    public static int check(Context target) {
        String name = "store-receipt-test-" + UUID.randomUUID();
        SharedPreferences prefs = target.getSharedPreferences(name, Context.MODE_PRIVATE);
        Context context = new ContextWrapper(target) {
            @Override public SharedPreferences getSharedPreferences(String ignored, int mode) {
                return prefs;
            }
        };
        String first = "network.itonami.app";
        String second = "network.awai.gaka";
        try {
            require(prefs.edit().putString("auto-package-1", first).putString("pending-ops-1", "[\"read\"]")
                    .putString("auto-package-2", second).putString("pending-ops-2", "[]")
                    .putInt("auto-session", 3).commit(), "fixture persisted");
            require(AutoInstall.isPendingAutomatic(context, 1, first), "first callback admitted");
            require(AutoInstall.isPendingAutomatic(context, 2, second), "second callback admitted");
            require(!AutoInstall.isPendingAutomatic(context, 1, second), "different package refused");
            AutoInstall.finished(context, 2, true, second);
            require(AutoInstall.isPendingAutomatic(context, 1, first), "out-of-order result leaves first pending");
            require("[]".equals(prefs.getString("installed-ops-" + second, null)), "second operations preserved");
            require(AutoInstall.isPendingAutomatic(context, 3, first), "legacy in-flight callback admitted");
            AutoInstall.finished(context, 3, false, first);
            require(!AutoInstall.isPendingAutomatic(context, 3, first), "legacy failure clears pending session");
            AutoInstall.finished(context, 1, true, first);
            require("[\"read\"]".equals(prefs.getString("installed-ops-" + first, null)), "first operations preserved");
            require(!AutoInstall.isPendingAutomatic(context, 1, first), "duplicate result refused");
            return 10;
        } finally {
            target.deleteSharedPreferences(name);
        }
    }

    private static void require(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
