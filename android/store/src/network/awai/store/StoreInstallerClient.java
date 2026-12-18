package network.awai.store;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import network.awai.installer.IAwaiUpdateInstaller;
import network.awai.installer.IInstallResult;
import network.awai.platform.AndroidUpdateFacts;

/** Submits read-only files from a worker; Android retains final install authority. */
final class StoreInstallerClient {
    private static final String PACKAGE = "network.awai.installer";
    private static final ComponentName SERVICE =
            new ComponentName(PACKAGE, PACKAGE + ".AwaiUpdateInstallerService");

    private StoreInstallerClient() {}

    static int submit(Context context, String serviceSigner, String pkg, File apk,
                      File entry, File index, File catalog, File signature) throws Exception {
        return call(context, serviceSigner, pkg, apk, entry, index, catalog, signature);
    }

    static int recordBaseline(Context context, String serviceSigner, String pkg,
                              File entry, File index, File catalog, File signature) throws Exception {
        return call(context, serviceSigner, pkg, null, entry, index, catalog, signature);
    }

    private static int call(Context context, String serviceSigner, String pkg, File apk,
                            File entry, File index, File catalog, File signature) throws Exception {
        PackageInfo info;
        try {
            info = context.getPackageManager().getPackageInfo(PACKAGE, PackageManager.GET_SIGNING_CERTIFICATES);
        } catch (PackageManager.NameNotFoundException absent) {
            return IAwaiUpdateInstaller.REQUIRES_USER_ACTION;
        }
        if ((info.applicationInfo.flags & ApplicationInfo.FLAG_SYSTEM) == 0
                || !serviceSigner.equals(AndroidUpdateFacts.signer(info))) {
            throw new SecurityException("installer-identity");
        }
        AtomicReference<IBinder> transport = new AtomicReference<>();
        CountDownLatch ready = new CountDownLatch(1);
        ServiceConnection connection = new ServiceConnection() {
            @Override public void onServiceConnected(ComponentName name, IBinder service) {
                if (SERVICE.equals(name)) transport.set(service);
                ready.countDown();
            }
            @Override public void onServiceDisconnected(ComponentName name) {
                ready.countDown();
            }
            @Override public void onNullBinding(ComponentName name) {
                ready.countDown();
            }
            @Override public void onBindingDied(ComponentName name) {
                ready.countDown();
            }
        };
        if (!context.bindService(new Intent().setComponent(SERVICE), connection, Context.BIND_AUTO_CREATE))
            return IAwaiUpdateInstaller.REQUIRES_USER_ACTION;
        try {
            if (!ready.await(15, TimeUnit.SECONDS))
                throw new IllegalStateException("installer-bind-timeout");
            IBinder binder = transport.get();
            if (binder == null) return IAwaiUpdateInstaller.REQUIRES_USER_ACTION;
            AtomicReference<long[]> terminal = new AtomicReference<>();
            CountDownLatch done = new CountDownLatch(1);
            long request;
            try (ParcelFileDescriptor apkFd = apk == null ? null : open(apk);
                 ParcelFileDescriptor entryFd = open(entry);
                 ParcelFileDescriptor indexFd = open(index);
                 ParcelFileDescriptor catalogFd = open(catalog);
                 ParcelFileDescriptor signatureFd = open(signature)) {
                IAwaiUpdateInstaller installer = IAwaiUpdateInstaller.Stub.asInterface(binder);
                IInstallResult callback = new IInstallResult.Stub() {
                    @Override public void onFinished(long id, int status) {
                        if (terminal.compareAndSet(null, new long[]{id, status})) done.countDown();
                    }
                };
                request = apkFd == null
                        ? installer.recordInstalledBaseline(pkg, entryFd, indexFd, catalogFd, signatureFd, callback)
                        : installer.submitVerifiedUpdate(pkg, apkFd, entryFd, indexFd, catalogFd, signatureFd, callback);
            }
            if (!done.await(90, TimeUnit.SECONDS))
                throw new IllegalStateException("installer-result-timeout");
            long[] result = terminal.get();
            if (request <= 0 || request != result[0])
                throw new SecurityException("installer-request-id");
            return (int) result[1];
        } finally {
            context.unbindService(connection);
        }
    }

    private static ParcelFileDescriptor open(File file) throws Exception {
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }
}
