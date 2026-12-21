package network.awai.store;

import android.content.Context;
import android.content.pm.PackageManager;
import android.util.Log;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.concurrent.atomic.AtomicBoolean;

import network.awai.installer.IAwaiUpdateInstaller;
import network.awai.platform.Catalog;
import org.json.JSONObject;

/** Replays local signed metadata after the Android-confirmed Store installation. */
final class PendingBaselines {
    private static final String TAG = "AwaiStore";
    private static final AtomicBoolean RETRYING = new AtomicBoolean();
    private static final String[] FILES = { "entry.jar", "index-v2.json", "catalog.json", "catalog.sig", "install.json" };

    private PendingBaselines() {}

    static synchronized void remember(Context context, String pkg, long version, long expiry,
                                      File entry, File index, File catalog, File signature) throws Exception {
        if (!Catalog.isFdroidProductApp(pkg) || pkg.equals(context.getPackageName())) return;
        Path root = Files.createDirectories(root(context));
        Path temporary = Files.createTempDirectory(root, "pending-");
        try {
            File[] proof = { entry, index, catalog, signature };
            for (int i = 0; i < proof.length; i++) Files.copy(proof[i].toPath(), temporary.resolve(FILES[i]));
            Files.write(temporary.resolve(FILES[4]), new JSONObject().put("version", version)
                    .put("expiresAt", expiry).toString().getBytes(StandardCharsets.UTF_8));
            discard(context, pkg);
            Files.move(temporary, root.resolve(pkg), StandardCopyOption.ATOMIC_MOVE);
        } finally {
            remove(temporary);
        }
    }

    static synchronized void discard(Context context, String pkg) {
        if (Catalog.isFdroidProductApp(pkg)) remove(root(context).resolve(pkg));
    }

    static void retry(Context context) {
        if (!RETRYING.compareAndSet(false, true)) return;
        new Thread(() -> {
            try {
                reconcile(context);
            } finally {
                RETRYING.set(false);
            }
        }, "awai-installer-baseline").start();
    }

    private static synchronized void reconcile(Context context) {
        File[] pending = root(context).toFile().listFiles();
        if (pending == null) return;
        for (File directory : pending) {
            String pkg = directory.getName();
            if (!Catalog.isFdroidProductApp(pkg)) continue;
            try {
                JSONObject expected = new JSONObject(new String(
                        Files.readAllBytes(new File(directory, FILES[4]).toPath()), StandardCharsets.UTF_8));
                if (expected.getLong("expiresAt") <= System.currentTimeMillis() / 1000) {
                    discard(context, pkg);
                    continue;
                }
                long version = context.getPackageManager().getPackageInfo(pkg, 0).getLongVersionCode();
                if (version < expected.getLong("version")) continue;
                if (version != expected.getLong("version")) {
                    discard(context, pkg);
                    continue;
                }
                StoreFdroidUpdate repository = StoreFdroidUpdate.read(context, pkg);
                if (repository == null) continue;
                int result = StoreInstallerClient.recordBaseline(context, repository.installerSigner(), pkg,
                        new File(directory, FILES[0]), new File(directory, FILES[1]),
                        new File(directory, FILES[2]), new File(directory, FILES[3]));
                if (result == IAwaiUpdateInstaller.BASELINE_RECORDED || result == IAwaiUpdateInstaller.REJECTED)
                    discard(context, pkg);
            } catch (PackageManager.NameNotFoundException pendingInstall) {
                // A first install may still be waiting for Android's confirmation.
            } catch (Exception retryable) {
                Log.w(TAG, "Could not register the installed app baseline", retryable);
            }
        }
    }

    private static Path root(Context context) {
        return context.getFilesDir().toPath().resolve("pending-installer-baselines");
    }

    private static void remove(Path directory) {
        try {
            for (String name : FILES) Files.deleteIfExists(directory.resolve(name));
            Files.deleteIfExists(directory);
        } catch (Exception failed) {
            Log.w(TAG, "Could not remove pending installer metadata", failed);
        }
    }
}
