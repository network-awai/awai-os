package network.awai.platform;

import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import org.json.JSONObject;

/** Native Store callers use the account service's decision only. */
public final class AccountGate {
    public static final String AUTHORITY = "network.awai.home.eligibility";
    public static final String METHOD = "evaluate-v1";
    public static final String STORE = "network.awai.store";
    public static final String TORIHIKI = "network.itonami.torihiki";
    private static final Uri URI = Uri.parse("content://" + AUTHORITY);

    public enum Action { DISPLAY, INSTALL, AUTO_UPDATE, USE }
    public enum Decision { ALLOW, UNCLASSIFIED, ACCOUNT_REQUIRED, AGE_RESTRICTED, REGION_RESTRICTED, UNAVAILABLE }

    private AccountGate() {}

    public static Decision store(Context context, Catalog catalog, String id, Action action) {
        if (!STORE.equals(context.getPackageName()) || action == Action.USE) return Decision.UNAVAILABLE;
        try {
            JSONObject app = catalog.app(id);
            return request(context, id, action, app.getLong("versionCode"), catalog.artifact(id).getString("sha256"));
        } catch (Exception unavailable) {
            return Decision.UNAVAILABLE;
        }
    }

    public static boolean useTorihiki(Context context) {
        // This app has no verified installed-artifact binding to a reviewed rule.
        return TORIHIKI.equals(context.getPackageName()) &&
                request(context, TORIHIKI, Action.USE, 0, null) == Decision.ALLOW;
    }

    public static boolean requiresReviewedLaunch(String id) {
        try {
            Catalog.assetFor(id);
            return true;
        } catch (SecurityException outsideStore) {
            return false;
        }
    }

    private static Decision request(Context c, String id, Action action, long version, String digest) {
        try {
            Bundle target = new Bundle();
            target.putString("action", action.name());
            target.putLong("version", version);
            target.putString("digest", digest);
            Bundle response = c.getContentResolver().call(URI, METHOD, id, target);
            return response == null ? Decision.UNAVAILABLE : Decision.valueOf(response.getString("decision"));
        } catch (RuntimeException unavailable) {
            return Decision.UNAVAILABLE;
        }
    }
}
