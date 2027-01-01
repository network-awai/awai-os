package network.awai.platform;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Bundle;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import org.json.JSONArray;

/** Native Store callers use the account service's decision only. */
public final class AccountGate {
    public static final String AUTHORITY = "network.awai.home.eligibility";
    public static final String METHOD = "evaluate-v1";
    public static final String STORE = "network.awai.store";
    public static final String TORIHIKI = "network.itonami.torihiki";
    public static final String YOTEI = "network.itonami.yotei";
    private static final Uri URI = Uri.parse("content://" + AUTHORITY);

    public enum Action { DISPLAY, INSTALL, AUTO_UPDATE, USE }
    public enum Decision { ALLOW, UNCLASSIFIED, ACCOUNT_REQUIRED, AGE_RESTRICTED, REGION_RESTRICTED, UNAVAILABLE }

    private AccountGate() {}

    public static Decision store(Context context, Catalog catalog, String id, Action action) {
        if (!STORE.equals(context.getPackageName()) || action == Action.USE) return Decision.UNAVAILABLE;
        try {
            JSONObject app = catalog.app(id);
            JSONObject artifact = catalog.artifact(id);
            // The existing offline calendar is safe at the most restrictive age
            // baseline. Its classification applies to this signed release only.
            if (YOTEI.equals(id) && catalog.matchesBundledCalendar(app) &&
                    noDeclaredOperations(app) && artifact.getString("signerSha256").equals(hostSigner(context)))
                return Decision.ALLOW;
            return request(context, id, action, app.getLong("versionCode"), artifact.getString("sha256"), catalog);
        } catch (Exception unavailable) {
            return Decision.UNAVAILABLE;
        }
    }

    public static boolean useTorihiki(Context context) {
        // This app has no verified installed-artifact binding to a reviewed rule.
        return TORIHIKI.equals(context.getPackageName()) &&
                request(context, TORIHIKI, Action.USE, 0, null, null) == Decision.ALLOW;
    }

    /** Who may open what (AWAI-181). Home sets the source; anything else stays unknown and opens nothing. */
    public interface DeclaredAge { LaunchRule.Declared now(Context context); }
    private static volatile DeclaredAge declaredAge = context -> LaunchRule.Declared.UNREADABLE;
    public static void useDeclaredAge(DeclaredAge source) { declaredAge = source; }

    public static boolean canLaunch(Context context, String id) {
        return launch(context, id) == LaunchRule.Outcome.OPEN;
    }

    public static LaunchRule.Outcome launch(Context context, String id) {
        if (YOTEI.equals(id) && isApprovedCalendar(context)) return LaunchRule.Outcome.OPEN;
        boolean listed;
        try {
            Catalog.assetFor(id);
            listed = true;
        } catch (SecurityException outsideStore) {
            listed = YOTEI.equals(id);
        }
        return LaunchRule.decide(LaunchRule.judges(id, listed), inSystemImage(context, id), approvedMinimum(context, id), declaredAge.now(context));
    }

    /** The class the owner approved for this app of this publisher; null when there is none or it cannot be read. */
    private static Integer approvedMinimum(Context context, String id) {
        try {
            int minimum = AgeClasses.load(context).approvedMinimum(id, signer(context.getPackageManager().getPackageInfo(
                    id, PackageManager.GET_SIGNING_CERTIFICATES)));
            return minimum < 0 ? null : minimum;
        } catch (Exception unknown) {
            return null;
        }
    }

    private static boolean isApprovedCalendar(Context context) {
        try {
            PackageInfo installed = context.getPackageManager().getPackageInfo(YOTEI,
                    PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_PERMISSIONS);
            return isOfflineCalendar(installed) && matchesApprovedCalendar(context, installed);
        } catch (Exception unavailable) {
            return false;
        }
    }

    /** Android sets the flag from the read-only image and keeps the image's signer for every update of such an app. */
    private static boolean inSystemImage(Context context, String id) {
        try {
            return (context.getPackageManager().getApplicationInfo(id, 0).flags & ApplicationInfo.FLAG_SYSTEM) != 0;
        } catch (PackageManager.NameNotFoundException missing) {
            return false;
        }
    }

    /** Validated APK identity, digest and version still precede this permission check. */
    static void requireCandidateCapabilities(Context context, String id, PackageInfo candidate) throws Exception {
        if (YOTEI.equals(id) && (!isOfflineCalendar(candidate) || !signer(candidate).equals(hostSigner(context))))
            throw new SecurityException("account-eligibility");
    }

    private static boolean noDeclaredOperations(JSONObject app) {
        if (!app.has("operations")) return true; // existing signed bundled entry
        JSONArray operations = app.optJSONArray("operations");
        return operations != null && operations.length() == 0;
    }

    private static boolean isOfflineCalendar(PackageInfo apk) {
        return apk != null && YOTEI.equals(apk.packageName) && apk.getLongVersionCode() > 0 &&
                (apk.requestedPermissions == null || apk.requestedPermissions.length == 0);
    }

    private static boolean matchesApprovedCalendar(Context context, PackageInfo apk) throws Exception {
        if (apk.applicationInfo == null || apk.applicationInfo.sourceDir == null ||
                (apk.applicationInfo.splitSourceDirs != null && apk.applicationInfo.splitSourceDirs.length > 0))
            return false;
        File base = new File(apk.applicationInfo.sourceDir);
        long size = base.length();
        int budget = Catalog.maxApkBytes(YOTEI);
        if (size <= 0 || size > budget) return false;
        JSONObject manifest = new JSONObject(new String(
                Integrity.read(context.getAssets().open("calendar-approvals.json"), 8192), StandardCharsets.UTF_8));
        if (!"awai.android.calendar-approvals.v1".equals(manifest.getString("schema"))) return false;
        JSONArray apks = manifest.getJSONArray("apks");
        String installedSigner = signer(apk);
        String installedDigest = null;
        for (int i = 0; i < apks.length(); i++) {
            JSONObject approval = apks.getJSONObject(i);
            if (approval.getLong("versionCode") != apk.getLongVersionCode() || approval.getLong("bytes") != size ||
                    !approval.getString("signerSha256").equals(installedSigner)) continue;
            if (installedDigest == null)
                installedDigest = Integrity.sha256(Integrity.read(new FileInputStream(base), budget));
            if (installedDigest.equals(approval.getString("sha256"))) return true;
        }
        return false;
    }

    private static String hostSigner(Context context) throws Exception {
        return signer(context.getPackageManager().getPackageInfo(
                context.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES));
    }

    private static String signer(PackageInfo apk) throws Exception {
        if (apk.signingInfo == null || apk.signingInfo.hasMultipleSigners())
            throw new SecurityException("package-signer");
        Signature[] signers = apk.signingInfo.getApkContentsSigners();
        if (signers == null || signers.length != 1) throw new SecurityException("package-signer");
        return Integrity.sha256(signers[0].toByteArray());
    }

    private static Decision request(Context c, String id, Action action, long version, String digest, Catalog catalog) {
        try {
            Bundle target = new Bundle();
            target.putString("action", action.name());
            target.putLong("version", version);
            target.putString("digest", digest);
            if (catalog != null) catalog.putEvidence(target);
            Bundle response = c.getContentResolver().call(URI, METHOD, id, target);
            return response == null ? Decision.UNAVAILABLE : Decision.valueOf(response.getString("decision"));
        } catch (RuntimeException unavailable) {
            return Decision.UNAVAILABLE;
        }
    }
}
