package network.awai.installer;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.util.Log;

import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.IntConsumer;

import network.awai.platform.Integrity;

/** Writes the exact verified APK into an Android update session for the service's current user. */
final class ApprovedUpdateSession {
    private static final String TAG = "AwaiUpdateInstaller";

    private ApprovedUpdateSession() {}

    /** Serializes the final authorization with handing the session to Android. */
    interface CommitGuard {
        boolean commitIfAllowed(Runnable commit);
    }

    /** Approval checks run under service control. No Android confirmation intent leaves the service. */
    static void commit(Context service, FdroidUpdateProof.VerifiedUpdate update,
                       BooleanSupplier stillApproved, CommitGuard guard, IntConsumer completed) throws Exception {
        if (!stillApproved.getAsBoolean()) {
            completed.accept(IAwaiUpdateInstaller.REQUIRES_USER_ACTION);
            return;
        }

        Context context = service.getApplicationContext();
        PackageManager packages = context.getPackageManager();
        long installedVersion = installedVersion(packages, update);
        if (installedVersion == 0 || installedVersion >= update.versionCode) {
            completed.accept(IAwaiUpdateInstaller.REQUIRES_USER_ACTION);
            return;
        }
        PackageInstaller installer = packages.getPackageInstaller();
        PackageInstaller.SessionParams params =
                new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(update.packageName);
        params.setSize(update.apkBytes);
        params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = installer.createSession(params);
        StatusReceiver receiver = new StatusReceiver(context, installer, id, completed);
        boolean committed = false;
        try (PackageInstaller.Session session = installer.openSession(id)) {
            writeVerifiedApk(session, update);
            PendingIntent status = receiver.register();
            if (installedVersion(packages, update) == installedVersion) {
                committed = guard.commitIfAllowed(() -> session.commit(status.getIntentSender()));
            }
        } finally {
            if (!committed) {
                receiver.close();
                abandon(installer, id);
            }
        }
        if (!committed) completed.accept(IAwaiUpdateInstaller.REQUIRES_USER_ACTION);
    }

    private static long installedVersion(PackageManager packages, FdroidUpdateProof.VerifiedUpdate update)
            throws Exception {
        PackageInfo info;
        try {
            info = packages.getPackageInfo(update.packageName, PackageManager.GET_SIGNING_CERTIFICATES);
        } catch (PackageManager.NameNotFoundException absent) {
            return 0;
        }
        if (info.signingInfo == null || info.signingInfo.hasMultipleSigners())
            throw new SecurityException("installer-installed-signer");
        Signature[] signers = info.signingInfo.getApkContentsSigners();
        if (signers == null || signers.length != 1 || !update.apkSigner.equals(Integrity.sha256(signers[0].toByteArray())))
            throw new SecurityException("installer-installed-signer");
        return info.getLongVersionCode();
    }

    private static void writeVerifiedApk(PackageInstaller.Session session, FdroidUpdateProof.VerifiedUpdate update)
            throws Exception {
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        long count = 0;
        try (InputStream input = new FileInputStream(update.apk);
             OutputStream output = session.openWrite("base.apk", 0, update.apkBytes)) {
            byte[] buffer = new byte[65536];
            for (int read; (read = input.read(buffer)) != -1;) {
                count += read;
                if (count > update.apkBytes) throw new SecurityException("installer-apk-length");
                sha.update(buffer, 0, read);
                output.write(buffer, 0, read);
            }
            if (count != update.apkBytes || !FdroidUpdateProof.hex(sha.digest()).equals(update.apkDigest))
                throw new SecurityException("installer-apk-changed");
            session.fsync(output);
        }
    }

    private static void abandon(PackageInstaller installer, int id) {
        try {
            installer.abandonSession(id);
        } catch (RuntimeException failure) {
            Log.w(TAG, "Could not abandon an installer session", failure);
        }
    }

    private static final class StatusReceiver extends BroadcastReceiver {
        private final Context context;
        private final PackageInstaller installer;
        private final int sessionId;
        private final IntConsumer completed;
        private final AtomicBoolean closed = new AtomicBoolean();
        private boolean registered;
        private PendingIntent pending;

        StatusReceiver(Context context, PackageInstaller installer, int sessionId, IntConsumer completed) {
            this.context = context;
            this.installer = installer;
            this.sessionId = sessionId;
            this.completed = completed;
        }

        PendingIntent register() {
            String action = context.getPackageName() + ".UPDATE_STATUS." + UUID.randomUUID();
            context.registerReceiver(this, new IntentFilter(action), Context.RECEIVER_NOT_EXPORTED);
            registered = true;
            Intent destination = new Intent(action).setPackage(context.getPackageName());
            pending = PendingIntent.getBroadcast(context, sessionId, destination,
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_ONE_SHOT);
            return pending;
        }

        @Override public void onReceive(Context ignored, Intent intent) {
            if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != sessionId || !close()) return;
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                abandon(installer, sessionId);
                completed.accept(IAwaiUpdateInstaller.REQUIRES_USER_ACTION);
            } else {
                completed.accept(status == PackageInstaller.STATUS_SUCCESS
                        ? IAwaiUpdateInstaller.UPDATED : IAwaiUpdateInstaller.FAILED);
            }
        }

        boolean close() {
            if (!closed.compareAndSet(false, true)) return false;
            if (pending != null) pending.cancel();
            if (registered) context.unregisterReceiver(this);
            return true;
        }
    }
}
