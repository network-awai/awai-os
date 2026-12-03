package network.awai.installer;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.IBinder;
import android.util.Log;

import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;

import network.awai.platform.Catalog;
import network.awai.platform.Integrity;
import network.awai.platform.KeyList;
import network.awai.platform.StoreTrust;
import org.json.JSONObject;

/** Product service. Trust material is supplied only by the built-in APK assets. */
public final class AwaiUpdateInstallerService extends Service {
    private static final String TAG = "AwaiUpdateInstaller";
    private static final String STORE = "network.awai.store";
    private static final String[] PACKAGES = {
        STORE, "network.itonami.app", "network.awai.murakumo", "network.awai.gaka",
        "network.itonami.dougaka", "network.awai.drive"
    };
    // Bound service instances can be recreated while Android still has an outstanding result.
    private static InstallerCoordinator binder;

    @Override public void onCreate() {
        super.onCreate();
        synchronized (AwaiUpdateInstallerService.class) {
            if (binder != null) return;
            try {
                Map<String, InstallerCoordinator.Trust> pins = loadPins();
                abandonInterruptedSessions();
                Context application = getApplicationContext();
                OsUpdateAuthority authority = new OsUpdateAuthority(application, pins);
                binder = new InstallerCoordinator(application, pins.get(STORE).signer, authority,
                        Executors.newSingleThreadExecutor());
            } catch (Exception failure) {
                Log.e(TAG, "Installer trust or previous session recovery failed", failure);
            }
        }
    }

    @Override public IBinder onBind(Intent intent) {
        return binder;
    }

    private void abandonInterruptedSessions() {
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        for (PackageInstaller.SessionInfo session : installer.getMySessions()) {
            installer.abandonSession(session.getSessionId());
        }
    }

    private Map<String, InstallerCoordinator.Trust> loadPins() throws Exception {
        KeyList keys = StoreTrust.load(this);
        JSONObject config = new JSONObject(new String(
                Integrity.read(getAssets().open("installer-trust.json"), 8192), StandardCharsets.UTF_8));
        if (!"awai.installer.trust.v1".equals(config.getString("schema")))
            throw new SecurityException("installer-trust-schema");
        long earliest = integer(config, "repositoryEarliestMs");
        long latest = integer(config, "repositoryLatestMs");
        long revision = integer(config, "catalogRevisionFloor");
        if (latest < earliest) throw new SecurityException("installer-repository-window");
        String repository = fingerprint(config, "repositorySha256");
        JSONObject publishers = config.getJSONObject("publishers");
        if (publishers.length() != PACKAGES.length) throw new SecurityException("installer-app-scope");
        Map<String, InstallerCoordinator.Trust> pins = new HashMap<>();
        for (String pkg : PACKAGES) {
            String signer = fingerprint(publishers, pkg);
            long maximum = STORE.equals(pkg) ? Catalog.MAX_CATALOG_APP_BYTES : Catalog.maxApkBytes(pkg);
            pins.put(pkg, new InstallerCoordinator.Trust(signer, repository, earliest, latest, revision, maximum, keys));
        }
        return pins;
    }

    private static long integer(JSONObject object, String name) throws Exception {
        Object value = object.get(name);
        if (!(value instanceof Integer || value instanceof Long) || ((Number) value).longValue() <= 0)
            throw new SecurityException("installer-trust-number");
        return ((Number) value).longValue();
    }

    private static String fingerprint(JSONObject object, String name) throws Exception {
        String value = object.getString(name);
        if (!value.matches("[0-9a-f]{64}")) throw new SecurityException("installer-trust-fingerprint");
        return value;
    }
}
