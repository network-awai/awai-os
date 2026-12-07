package network.awai.installer;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Binder;
import android.os.ParcelFileDescriptor;
import android.os.Process;
import android.os.UserHandle;
import android.util.Log;

import java.io.IOException;

import network.awai.platform.Integrity;

/** Binder entry point for operations delegated by the release-signed Store. */
abstract class StoreInstallerBinder extends IAwaiUpdateInstaller.Stub {
    private static final String STORE = "network.awai.store";

    private final PackageManager packages;
    private final String storeSigner;

    StoreInstallerBinder(PackageManager packages, String storeSigner) {
        if (!storeSigner.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("invalid Store pin");
        this.packages = packages;
        this.storeSigner = storeSigner;
    }

    @Override public final long submitVerifiedUpdate(String packageName, ParcelFileDescriptor apk,
                                                     ParcelFileDescriptor signedEntry, ParcelFileDescriptor repositoryIndex,
                                                     ParcelFileDescriptor catalog, ParcelFileDescriptor catalogSignature,
                                                     IInstallResult result) {
        return submitAuthenticated(packageName, apk, signedEntry, repositoryIndex, catalog,
                catalogSignature, result, false);
    }

    @Override public final long recordInstalledBaseline(String packageName, ParcelFileDescriptor signedEntry,
                                                        ParcelFileDescriptor repositoryIndex,
                                                        ParcelFileDescriptor catalog,
                                                        ParcelFileDescriptor catalogSignature, IInstallResult result) {
        return submitAuthenticated(packageName, null, signedEntry, repositoryIndex, catalog,
                catalogSignature, result, true);
    }

    private long submitAuthenticated(String packageName, ParcelFileDescriptor apk, ParcelFileDescriptor signedEntry,
                                     ParcelFileDescriptor repositoryIndex, ParcelFileDescriptor catalog,
                                     ParcelFileDescriptor catalogSignature, IInstallResult result, boolean baseline) {
        try {
            authenticateStore(Binder.getCallingUidOrThrow());
            if (result == null) throw new SecurityException("installer-no-result");
            return submitFromStore(packageName, apk, signedEntry, repositoryIndex, catalog, catalogSignature, result, baseline);
        } finally {
            // The unmarshalled copies belong to the service, including when a call is refused.
            close(apk);
            close(signedEntry);
            close(repositoryIndex);
            close(catalog);
            close(catalogSignature);
        }
    }

    private static void close(ParcelFileDescriptor descriptor) {
        if (descriptor == null) return;
        try {
            descriptor.close();
        } catch (IOException failure) {
            Log.w("AwaiUpdateInstaller", "Failed closing an installer request descriptor", failure);
        }
    }

    private void authenticateStore(int uid) {
        if (uid == Process.myUid() || !Process.myUserHandle().equals(UserHandle.getUserHandleForUid(uid)))
            throw new SecurityException("installer-user");
        String[] names = packages.getPackagesForUid(uid);
        if (names == null || names.length != 1 || !STORE.equals(names[0]))
            throw new SecurityException("installer-caller");
        PackageInfo store;
        try {
            store = packages.getPackageInfo(STORE, PackageManager.GET_SIGNING_CERTIFICATES);
        } catch (PackageManager.NameNotFoundException disappeared) {
            throw new SecurityException("installer-caller", disappeared);
        }
        // A named shared UID remains a shared UID even if only one member is currently installed or visible.
        if (store.sharedUserId != null || store.applicationInfo == null || store.applicationInfo.uid != uid)
            throw new SecurityException("installer-caller");
        if (store.signingInfo == null || store.signingInfo.hasMultipleSigners())
            throw new SecurityException("installer-signer");
        Signature[] signers = store.signingInfo.getApkContentsSigners();
        try {
            if (signers == null || signers.length != 1 || !storeSigner.equals(Integrity.sha256(signers[0].toByteArray())))
                throw new SecurityException("installer-signer");
        } catch (java.security.GeneralSecurityException failure) {
            throw new SecurityException("installer-signer", failure);
        }
    }

    /**
     * These descriptors are valid for this call only. Stage them synchronously before routing the
     * staged request to a worker. The remaining update policy runs with service-owned trust and approval.
     */
    protected abstract long submitFromStore(String packageName, ParcelFileDescriptor apk,
                                            ParcelFileDescriptor signedEntry, ParcelFileDescriptor repositoryIndex,
                                            ParcelFileDescriptor catalog, ParcelFileDescriptor catalogSignature,
                                            IInstallResult result, boolean baseline);
}
