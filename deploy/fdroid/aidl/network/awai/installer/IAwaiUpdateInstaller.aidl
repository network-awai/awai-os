package network.awai.installer;

import android.os.ParcelFileDescriptor;
import network.awai.installer.IInstallResult;

/** Candidate interface for the Awai system update installer. See installer-service.md. */
interface IAwaiUpdateInstaller {
    const int UPDATED = 0;
    const int REQUIRES_USER_ACTION = 1;
    const int REJECTED = 2;
    const int FAILED = 3;

    long submitUpdate(String packageName, in ParcelFileDescriptor apk,
        in ParcelFileDescriptor signedEntry, in ParcelFileDescriptor repositoryIndex,
        IInstallResult result);
}
