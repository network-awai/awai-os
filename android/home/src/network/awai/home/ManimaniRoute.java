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
    private static final String STORE = "network.awai.store";
    private final String app, engine, grant, store;
    private final String homeCode, agentCode, modelCode, storeCode;

    // Advisory only. Never infer permission, a loaded model or a verified
    // response from a version. Ignore untrusted, disabled and absent peers.
    private static String version(PackageManager pm, String pkg, String status) {
        if (!"available".equals(status) && !"unavailable".equals(status) && !"networked".equals(status)) return "";
        try {
            long code = pm.getPackageInfo(pkg, 0).getLongVersionCode();
            return code > 0 && code <= 2100000000L ? Long.toString(code) : "";
        } catch (PackageManager.NameNotFoundException | RuntimeException missing) { return ""; }
    }

    private ManimaniRoute(Context context, String app, String engine, String grant, String store) {
        this.app = app;
        this.engine = engine;
        this.grant = grant;
        this.store = store;
        PackageManager pm = context.getPackageManager();
        String self = context.getPackageName();
        homeCode = "network.awai.home".equals(self) ? version(pm, self, "available") : "";
        agentCode = version(pm, APP, app);
        modelCode = version(pm, ENGINE, engine);
        storeCode = version(pm, STORE, store);
    }

    private static String component(Context context, PackageManager pm, String pkg, String activity, String permission) {
        try {
            ApplicationInfo a = pm.getApplicationInfo(pkg, PackageManager.MATCH_DISABLED_COMPONENTS);
            if (!a.enabled || (a.flags & ApplicationInfo.FLAG_SUSPENDED) != 0) return "disabled";
            if (!SessionPublishers.trusted(context, pkg)) return "untrusted";
            if (activity == null) return pm.getLaunchIntentForPackage(pkg) == null ? "unavailable" : "available";
            // A signed update can change permissions without changing the package ID.
            // Check both the manifest and the effective grant (including shared UIDs).
            android.content.pm.PackageInfo info = pm.getPackageInfo(pkg, PackageManager.GET_PERMISSIONS);
            if (!pkg.equals(info.packageName) || info.applicationInfo == null
                    || info.applicationInfo.uid != a.uid) return "unknown";
            String internet = android.Manifest.permission.INTERNET;
            if ((info.requestedPermissions != null && java.util.Arrays.asList(info.requestedPermissions).contains(internet))
                    || pm.checkPermission(internet, pkg) == PackageManager.PERMISSION_GRANTED) return "networked";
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
        return new ManimaniRoute(context, app, engine, grant, component(context, pm, STORE, null, null));
    }

    public boolean requestable() {
        return "available".equals(app) && "available".equals(engine) && "granted".equals(grant);
    }

    // Package identity at the two ends of the local handoff. Re-evaluate signer,
    // explicit components, effective INTERNET and the signature permission on use.
    static String plannerRoute(Context context) {
        if (!inspect(context).requestable()) return null;
        try {
            PackageManager pm=context.getPackageManager();
            StringBuilder key=new StringBuilder(FixedPlannerInputs.SCOPE);
            for (String pkg:new String[]{APP,ENGINE}) {
                android.content.pm.PackageInfo info=pm.getPackageInfo(pkg,0);
                if (info.applicationInfo==null || !pkg.equals(info.packageName) ||
                    info.lastUpdateTime<=0 || info.getLongVersionCode()<=0) return null;
                key.append(':').append(pkg).append(':').append(info.applicationInfo.uid)
                    .append(':').append(info.getLongVersionCode()).append(':').append(info.lastUpdateTime);
            }
            return key.toString();
        } catch (PackageManager.NameNotFoundException | RuntimeException unavailable) { return null; }
    }

    /** Worker thread only. A read-only observation, independent of turn authorization. */
    public static String modelReadiness(Context context) {
        String authority = APP + ".manimani.readiness";
        try {
            if (!inspect(context).requestable()) return "unknown";
            android.content.pm.ProviderInfo p = context.getPackageManager().resolveContentProvider(authority, 0);
            if (p == null || !p.enabled || !p.exported || !APP.equals(p.packageName)
                    || !(APP+".ManimaniReadinessProvider").equals(p.name) || p.grantUriPermissions) return "unknown";
            android.os.Bundle reply = context.getContentResolver().call(
                android.net.Uri.parse("content://"+authority), "manimani-readiness-v1", null, null);
            if (reply == null || reply.size() != 1 || !inspect(context).requestable()) return "unknown";
            String state = reply.getString("state");
            if ("stored".equals(state) || "loaded".equals(state) || "missing".equals(state)) return state;
        } catch (RuntimeException unavailable) { /* Older or unavailable provider. */ }
        return "unknown";
    }

    public String json() {
        try {
            return new JSONObject().put("itonami", app).put("murakumo", engine)
                .put("grant", grant).put("store", store)
                .put("homeCode",homeCode).put("agentCode",agentCode)
                .put("modelCode",modelCode).put("storeCode",storeCode).toString();
        } catch (JSONException impossible) { return "{}"; }
    }
}
