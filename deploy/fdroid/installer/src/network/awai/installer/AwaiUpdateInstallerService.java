package network.awai.installer;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.IBinder;
import android.util.Log;

import java.net.URI;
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
        "network.itonami.dougaka", "network.awai.drive", "app.aozora"
    };
    // Bound service instances can be recreated while Android still has an outstanding result.
    private static InstallerCoordinator binder;
    private static OsUpdateAuthority authority;
    private static String repositoryUrl;

    @Override public void onCreate() {
        super.onCreate();
        openAuthority(this);
    }

    static synchronized OsUpdateAuthority openAuthority(Context context) {
        if (authority != null) return authority;
        Context application = context.getApplicationContext();
        try {
            JSONObject config = loadConfig(application);
            Map<String, InstallerCoordinator.Trust> pins = loadPins(application, config);
            String url = readRepositoryUrl(config);
            abandonInterruptedSessions(application);
            OsUpdateAuthority shared = new OsUpdateAuthority(application, pins, url);
            binder = new InstallerCoordinator(application, pins.get(STORE).signer, shared,
                    Executors.newSingleThreadExecutor());
            repositoryUrl = url;
            authority = shared;
        } catch (Exception failure) {
            Log.e(TAG, "Installer trust or previous session recovery failed", failure);
        }
        return authority;
    }

    static synchronized String configuredRepositoryUrl() {
        return repositoryUrl;
    }

    @Override public IBinder onBind(Intent intent) {
        return binder;
    }

    private static void abandonInterruptedSessions(Context context) {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        for (PackageInstaller.SessionInfo session : installer.getMySessions()) {
            installer.abandonSession(session.getSessionId());
        }
    }

    private static JSONObject loadConfig(Context context) throws Exception {
        return new JSONObject(new String(Integrity.read(
                context.getAssets().open("installer-trust.json"), 8192), StandardCharsets.UTF_8));
    }

    private static String readRepositoryUrl(JSONObject config) throws Exception {
        if (!config.has("repositoryUrl")) return null;
        URI url = new URI(config.getString("repositoryUrl"));
        if (!"https".equals(url.getScheme()) || url.getHost() == null || url.getPort() != -1
                || url.getRawUserInfo() != null || url.getRawQuery() != null || url.getRawFragment() != null
                || !url.getRawPath().matches("(/[A-Za-z0-9_-]+)+/")) {
            throw new SecurityException("installer-repository-url");
        }
        return url.toASCIIString();
    }

    private static Map<String, InstallerCoordinator.Trust> loadPins(Context context, JSONObject config)
            throws Exception {
        KeyList keys = StoreTrust.load(context);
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
