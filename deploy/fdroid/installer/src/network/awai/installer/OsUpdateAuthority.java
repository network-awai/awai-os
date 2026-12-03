package network.awai.installer;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.util.Log;

import java.io.File;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import network.awai.platform.AndroidUpdateFacts;
import network.awai.platform.UpdateApprovalRecord;
import network.awai.platform.UpdatePolicy;
import org.json.JSONArray;
import org.json.JSONObject;

/** Policy and private state for one Android user of the OS installer. */
final class OsUpdateAuthority implements InstallerCoordinator.Authority {
    private static final String STORE = "network.awai.store";
    private static final String TAG = "AwaiUpdateInstaller";
    private static final int PACKAGE_FLAGS = PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_PERMISSIONS;
    private static final long DAILY_BYTE_BUDGET = 200L * 1024 * 1024;

    private final Context context;
    private final SharedPreferences state;
    private final Map<String, InstallerCoordinator.Trust> productPins;
    private final String repositoryUrl;
    private final String approvalScope;

    OsUpdateAuthority(Context context, Map<String, InstallerCoordinator.Trust> productPins, String repositoryUrl) {
        this.context = context;
        this.state = context.getSharedPreferences("os-update-authority-v1", Context.MODE_PRIVATE);
        this.productPins = new HashMap<>(productPins);
        this.repositoryUrl = repositoryUrl;
        approvalScope = repositoryUrl == null ? null : repositoryUrl + "|" + productPins.get(STORE).repository;
    }

    /** Invoke this from the OS native approval UI after an explicit positive response. */
    synchronized void grantAfterConfirmation() {
        if (approvalScope == null) throw new IllegalStateException("installer-repository-unconfigured");
        save(state.edit().putString("approval-scope", approvalScope).putString("approval",
                UpdateApprovalRecord.encode(UpdateApprovalRecord.grant(now(), true, approval().excludedApps))));
    }

    synchronized void revoke() {
        save(state.edit().remove("approval-scope").putString("approval",
                UpdateApprovalRecord.encode(UpdateApprovalRecord.revoke(approval()))));
    }

    synchronized long approvalExpiry() {
        UpdatePolicy.Approval current = approval();
        return current.enabled && current.grantedAt <= now() && current.expiresAt > now() ? current.expiresAt : 0;
    }

    private UpdatePolicy.Approval approval() {
        return approvalScope != null && approvalScope.equals(state.getString("approval-scope", null))
                ? UpdateApprovalRecord.decode(state.getString("approval", null)) : UpdateApprovalRecord.off();
    }

    @Override public synchronized InstallerCoordinator.Trust trustFor(String packageName) {
        InstallerCoordinator.Trust pin = productPins.get(packageName);
        if (pin == null) return null;
        long oldest = Math.max(pin.earliestRepositoryTimestamp, state.getLong(repositoryKey(pin), 0));
        long revision = Math.max(pin.catalogRevisionFloor, state.getLong("catalog-revision", 0));
        return new InstallerCoordinator.Trust(pin.signer, pin.repository, oldest, pin.latestRepositoryTimestamp,
                revision, pin.maxApkBytes, pin.catalogKeys);
    }

    @Override public synchronized boolean permits(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate) {
        return permitsAt(update, candidate, now());
    }

    @Override public synchronized boolean commitIfPermitted(FdroidUpdateProof.VerifiedUpdate update,
                                                             PackageInfo candidate, Runnable commit) {
        long now = now();
        if (!permitsAt(update, candidate, now)) return false;
        // The Store already supplied these bytes. Count admitted attempts even when Android asks for confirmation.
        save(state.edit().putLong("bytes-day", now / 86400)
                .putLong("bytes-used", bytesToday(now) + update.apkBytes));
        commit.run();
        return true;
    }

    private boolean permitsAt(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate, long now) {
        InstallerCoordinator.Trust trust = trustFor(update.packageName);
        if (trust == null || !matchesRepository(update)
                || !trust.signer.equals(update.apkSigner) || trust.catalogKeys.expiresAt <= now
                || update.repositoryTimestamp < trust.earliestRepositoryTimestamp
                || update.repositoryTimestamp > trust.latestRepositoryTimestamp)
            return false;
        try {
            PackageManager manager = context.getPackageManager();
            PackageInfo current = manager.getPackageInfo(update.packageName, PACKAGE_FLAGS);
            String signer = AndroidUpdateFacts.signer(current);
            boolean owned = ownedByStore(manager, update.packageName);
            UpdatePolicy.Installed installed = new UpdatePolicy.Installed(current.packageName,
                    current.getLongVersionCode(), signer, owned, AndroidUpdateFacts.permissions(current),
                    installedOperations(current, signer));
            UpdatePolicy.Candidate incoming = new UpdatePolicy.Candidate(true, update.catalog.getLong("revision"),
                    update.catalog.getLong("expiresAt"), candidate.packageName, update.versionCode, update.apkSigner,
                    update.apkBytes, true, AndroidUpdateFacts.permissions(candidate),
                    AndroidUpdateFacts.operations(signedApp(update), candidate));
            UpdatePolicy.Device device = new UpdatePolicy.Device(now, trust.catalogRevisionFloor, trust.maxApkBytes,
                    bytesToday(now), DAILY_BYTE_BUDGET, unmetered());
            return UpdatePolicy.eligible(approval(), installed, incoming, device);
        } catch (Exception invalid) {
            return false;
        }
    }

    @Override public synchronized boolean enroll(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate) {
        return recordBaseline(update, candidate, true);
    }

    @Override public synchronized void updated(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate) {
        recordBaseline(update, candidate, false);
    }

    private boolean recordBaseline(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate,
                                   boolean fromForegroundInstall) {
        try {
            InstallerCoordinator.Trust trust = trustFor(update.packageName);
            PackageManager manager = context.getPackageManager();
            PackageInfo current = manager.getPackageInfo(update.packageName, PACKAGE_FLAGS);
            if (trust == null || !matchesRepository(update) || !ownedByStore(manager, update.packageName)
                    || !trust.signer.equals(update.apkSigner) || !update.apkSigner.equals(AndroidUpdateFacts.signer(current))
                    || current.getLongVersionCode() != update.versionCode
                    || update.catalog.getLong("revision") < trust.catalogRevisionFloor
                    || update.repositoryTimestamp < trust.earliestRepositoryTimestamp
                    || current.applicationInfo == null || current.applicationInfo.sourceDir == null
                    || (current.applicationInfo.splitSourceDirs != null
                    && current.applicationInfo.splitSourceDirs.length != 0)) {
                return false;
            }
            String installedPath = current.applicationInfo.sourceDir;
            if (fromForegroundInstall && (!STORE.equals(installerFor(manager, update.packageName))
                    || !FdroidUpdateProof.matchesApk(new File(installedPath), update.apkBytes, update.apkDigest))) {
                return false;
            }
            Set<String> operations = AndroidUpdateFacts.operations(signedApp(update), candidate);
            if (operations == null) return false;
            JSONObject baseline = new JSONObject().put("version", current.getLongVersionCode())
                    .put("signer", update.apkSigner).put("installedAt", current.lastUpdateTime)
                    .put("sourceDir", installedPath).put("operations", new JSONArray(operations));
            save(state.edit().putString("baseline:" + update.packageName, baseline.toString())
                    .putLong("catalog-revision", Math.max(trust.catalogRevisionFloor, update.catalog.getLong("revision")))
                    .putLong(repositoryKey(trust), Math.max(trust.earliestRepositoryTimestamp, update.repositoryTimestamp)));
            return true;
        } catch (Exception failure) {
            Log.w(TAG, "Could not record the installed app baseline", failure);
            return false;
        }
    }

    private boolean matchesRepository(FdroidUpdateProof.VerifiedUpdate update) {
        return repositoryUrl != null && (repositoryUrl.equals(update.repositoryAddress)
                || repositoryUrl.equals(update.repositoryAddress + "/"));
    }

    private Set<String> installedOperations(PackageInfo current, String signer) throws Exception {
        String stored = state.getString("baseline:" + current.packageName, null);
        if (stored == null || signer == null) return null;
        JSONObject baseline = new JSONObject(stored);
        if (!signer.equals(baseline.getString("signer")) || current.getLongVersionCode() != baseline.getLong("version")
                || current.lastUpdateTime != baseline.getLong("installedAt"))
            return null;
        if (baseline.has("sourceDir") && (current.applicationInfo == null
                || !baseline.getString("sourceDir").equals(current.applicationInfo.sourceDir)))
            return null;
        JSONArray items = baseline.getJSONArray("operations");
        Set<String> operations = new TreeSet<>();
        for (int index = 0; index < items.length(); index++) operations.add(items.getString(index));
        return operations;
    }

    private boolean ownedByStore(PackageManager manager, String packageName) throws Exception {
        String installer = installerFor(manager, packageName);
        return STORE.equals(installer) || context.getPackageName().equals(installer);
    }

    private String installerFor(PackageManager manager, String packageName) throws Exception {
        return manager.getInstallSourceInfo(packageName).getInstallingPackageName();
    }

    private static JSONObject signedApp(FdroidUpdateProof.VerifiedUpdate update) throws Exception {
        JSONArray apps = update.catalog.getJSONArray("apps");
        for (int index = 0; index < apps.length(); index++) {
            JSONObject app = apps.getJSONObject(index);
            if (update.packageName.equals(app.getString("id"))) return app;
        }
        throw new SecurityException("installer-catalog-app");
    }

    private boolean unmetered() {
        try {
            ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
            NetworkCapabilities caps = manager == null ? null : manager.getNetworkCapabilities(manager.getActiveNetwork());
            return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
        } catch (SecurityException noNetworkState) {
            return false;
        }
    }

    private long bytesToday(long now) {
        return state.getLong("bytes-day", -1) == now / 86400 ? state.getLong("bytes-used", 0) : 0;
    }

    private static String repositoryKey(InstallerCoordinator.Trust trust) {
        return "repository:" + trust.repository;
    }

    private static long now() { return System.currentTimeMillis() / 1000; }

    private static void save(SharedPreferences.Editor changes) {
        if (!changes.commit()) throw new IllegalStateException("installer-state-write");
    }
}
