package network.awai.home;

import network.awai.platform.SessionPublishers;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.PermissionInfo;
import org.json.JSONException;
import org.json.JSONObject;

/** PackageManager observations only. Never loads a model or starts an Activity.
 * A requestable route can still fail at model import, loading or user consent. */
public final class ManimaniRoute {
    static final String APP = "network.itonami.app";
    static final String ENGINE = "network.awai.murakumo";
    private static final String INFERENCE = "network.awai.permission.LOCAL_INFERENCE";
    private final String app, engine, grant, store;

    private ManimaniRoute(String app, String engine, String grant, String store) {
        this.app = app;
        this.engine = engine;
        this.grant = grant;
        this.store = store;
    }

    private static String component(Context context, PackageManager pm, String pkg, String activity, String permission) {
        try {
            ApplicationInfo a = pm.getApplicationInfo(pkg, PackageManager.MATCH_DISABLED_COMPONENTS);
            if (!a.enabled || (a.flags & ApplicationInfo.FLAG_SUSPENDED) != 0) return "disabled";
            if (!SessionPublishers.trusted(context, pkg)) return "untrusted";
            if (activity == null) return pm.getLaunchIntentForPackage(pkg) == null ? "unavailable" : "available";
            ComponentName name = new ComponentName(pkg, pkg + "." + activity);
            ActivityInfo target;
            try {
                target = pm.getActivityInfo(name, 0);
            } catch (PackageManager.NameNotFoundException unavailable) { return "unavailable"; }
            if (!target.exported || !target.enabled || !pkg.equals(target.packageName) || target.targetActivity != null
                    || !java.util.Objects.equals(permission, target.permission)) return "unavailable";
            return "available";
        } catch (PackageManager.NameNotFoundException missing) { return "missing"; }
        catch (RuntimeException unexpected) { return "unknown"; }
    }

    private static String permission(PackageManager pm) {
        try {
            PermissionInfo p = pm.getPermissionInfo(INFERENCE, 0);
            if (pm.checkSignatures(APP, ENGINE) != PackageManager.SIGNATURE_MATCH
                    || !ENGINE.equals(p.packageName) || p.getProtection() != PermissionInfo.PROTECTION_SIGNATURE
                    || p.getProtectionFlags() != 0) return "untrusted";
            return pm.checkPermission(INFERENCE, APP) == PackageManager.PERMISSION_GRANTED ? "granted" : "denied";
        } catch (PackageManager.NameNotFoundException missing) { return "denied"; }
        catch (RuntimeException unexpected) { return "unknown"; }
    }

    public static ManimaniRoute inspect(Context context) {
        PackageManager pm = context.getPackageManager();
        String app = component(context, pm, APP, "ManimaniTurnActivity", null);
        String engine = component(context, pm, ENGINE, "InferenceRequestActivity", INFERENCE);
        String grant = "available".equals(app) && "available".equals(engine) ? permission(pm) : "unknown";
        return new ManimaniRoute(app, engine, grant, component(context, pm, "network.awai.store", null, null));
    }

    public boolean requestable() {
        return "available".equals(app) && "available".equals(engine) && "granted".equals(grant);
    }

    public String json() {
        try {
            return new JSONObject().put("itonami", app).put("murakumo", engine)
                .put("grant", grant).put("store", store).toString();
        } catch (JSONException impossible) { return "{}"; }
    }
}
