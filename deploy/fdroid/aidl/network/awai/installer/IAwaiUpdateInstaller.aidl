package network.awai.installer;

import android.os.ParcelFileDescriptor;
import network.awai.installer.IInstallResult;

/** Candidate interface for the Awai system update installer. See installer-service.md. */
interface IAwaiUpdateInstaller {
    const int UPDATED = 0;
    const int REQUIRES_USER_ACTION = 1;
    const int REJECTED = 2;
    const int FAILED = 3;

    /**
     * Submit read-only files. The installer verifies both signed metadata sources and
     * requires both to identify the exact same APK before evaluating update approval.
     */
    long submitVerifiedUpdate(String packageName, in ParcelFileDescriptor apk,
        in ParcelFileDescriptor signedEntry, in ParcelFileDescriptor repositoryIndex,
        in ParcelFileDescriptor awaiCatalog, in ParcelFileDescriptor awaiCatalogSignature,
        IInstallResult result);
}
