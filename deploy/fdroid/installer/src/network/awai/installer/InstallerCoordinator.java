package network.awai.installer;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import android.util.Log;

import java.io.File;
import java.io.IOException;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

import network.awai.platform.Integrity;
import network.awai.platform.KeyList;

/** Connects the authenticated Store request to the OS-owned policy and PackageInstaller. */
final class InstallerCoordinator extends StoreInstallerBinder {
    private static final String TAG = "AwaiUpdateInstaller";

    interface Authority {
        /** Returns null when a package is outside the configured OS update scope. */
        Trust trustFor(String packageName);
        /** Checks current OS approval and the installed baseline using UpdatePolicy. */
        boolean permits(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate);
        /** Approval writers and the commit use the same authority monitor. */
        default boolean commitIfPermitted(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate, Runnable commit) {
            synchronized (this) {
                if (!permits(update, candidate)) return false;
                commit.run();
                return true;
            }
        }
        /** Records an exact installed package from an ordinary Store installation. */
        boolean enroll(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate);
        /** Persists the successful result and verified baseline. */
        void updated(FdroidUpdateProof.VerifiedUpdate update, PackageInfo candidate);
    }

    static final class Trust {
        final String signer;
        final String repository;
        final long earliestRepositoryTimestamp;
        final long latestRepositoryTimestamp;
        final long catalogRevisionFloor;
        final long maxApkBytes;
        final KeyList catalogKeys;

        Trust(String signer, String repository, long earliestRepositoryTimestamp,
              long latestRepositoryTimestamp, long catalogRevisionFloor, long maxApkBytes, KeyList catalogKeys) {
            this.signer = signer;
            this.repository = repository;
            this.earliestRepositoryTimestamp = earliestRepositoryTimestamp;
            this.latestRepositoryTimestamp = latestRepositoryTimestamp;
            this.catalogRevisionFloor = catalogRevisionFloor;
            this.maxApkBytes = maxApkBytes;
            this.catalogKeys = catalogKeys;
        }
    }

    private final Context service;
    private final Authority authority;
    private final Executor worker;
    private final Set<String> inFlight = ConcurrentHashMap.newKeySet();
    private final AtomicLong requestId = new AtomicLong();

    InstallerCoordinator(Context service, String storeSigner, Authority authority, Executor worker) {
        super(service.getPackageManager(), storeSigner);
        this.service = service;
        this.authority = authority;
        this.worker = worker;
    }

    @Override protected long submitFromStore(String packageName, ParcelFileDescriptor apk,
                                             ParcelFileDescriptor signedEntry, ParcelFileDescriptor repositoryIndex,
                                             ParcelFileDescriptor catalog, ParcelFileDescriptor catalogSignature,
                                             IInstallResult result, boolean baseline) {
        if (packageName == null) throw new SecurityException("installer-package");
        Trust trust = authority.trustFor(packageName);
        if (trust == null || !inFlight.add(packageName)) throw new SecurityException("installer-package");
        long id = requestId.incrementAndGet();
        InstallerInputs staged = null;
        try {
            try (ParcelFileDescriptor installed = baseline ? openInstalled(packageName) : null) {
                staged = InstallerInputs.stage(service.getCacheDir(), trust.maxApkBytes, baseline ? installed : apk,
                        signedEntry, repositoryIndex, catalog, catalogSignature);
            }
            InstallerInputs owned = staged;
            worker.execute(() -> runUpdate(id, packageName, trust, owned, result, baseline));
            return id;
        } catch (Exception failure) {
            closeStaged(staged);
            inFlight.remove(packageName);
            if (failure instanceof SecurityException) throw (SecurityException) failure;
            throw new IllegalStateException("installer-staging", failure);
        }
    }

    private ParcelFileDescriptor openInstalled(String packageName) throws Exception {
        PackageManager manager = service.getPackageManager();
        PackageInfo current = manager.getPackageInfo(packageName, 0);
        if (current.applicationInfo == null || current.applicationInfo.sourceDir == null
                || (current.applicationInfo.splitSourceDirs != null
                    && current.applicationInfo.splitSourceDirs.length != 0)
                || !"network.awai.store".equals(manager.getInstallSourceInfo(packageName).getInstallingPackageName())) {
            throw new SecurityException("installer-baseline-source");
        }
        return ParcelFileDescriptor.open(new File(current.applicationInfo.sourceDir), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    private void runUpdate(long id, String packageName, Trust trust, InstallerInputs inputs, IInstallResult result,
                           boolean baseline) {
        AtomicBoolean reported = new AtomicBoolean();
        try {
            PackageInfo candidate = inspectApk(packageName, trust, inputs);
            FdroidUpdateProof.VerifiedUpdate verified = FdroidUpdateProof.verifyWithCatalog(
                    inputs.signedEntry, inputs.repositoryIndex, inputs.apk, trust.repository,
                    trust.earliestRepositoryTimestamp, trust.latestRepositoryTimestamp,
                    inputs.catalog, inputs.catalogSignature, trust.catalogKeys,
                    System.currentTimeMillis() / 1000, trust.catalogRevisionFloor, packageName,
                    candidate.getLongVersionCode(), inputs.apkDigest, trust.signer);
            if (baseline) {
                finish(id, packageName, result, authority.enroll(verified, candidate) ? BASELINE_RECORDED : REJECTED,
                        reported);
                return;
            }
            ApprovedUpdateSession.commit(service, verified, () -> authority.permits(verified, candidate),
                    commit -> authority.commitIfPermitted(verified, candidate, commit), status -> {
                if (status == UPDATED) {
                    try {
                        authority.updated(verified, candidate);
                    } catch (RuntimeException failure) {
                        Log.w(TAG, "Could not save the installed update baseline", failure);
                    }
                }
                finish(id, packageName, result, status, reported);
            });
        } catch (SecurityException rejected) {
            finish(id, packageName, result, REJECTED, reported);
        } catch (Exception failure) {
            Log.w(TAG, "Could not process the verified update request", failure);
            finish(id, packageName, result, FAILED, reported);
        } finally {
            closeStaged(inputs);
        }
    }

    private PackageInfo inspectApk(String packageName, Trust trust, InstallerInputs inputs) throws Exception {
        PackageInfo info = service.getPackageManager().getPackageArchiveInfo(inputs.apk.getAbsolutePath(),
                PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_PERMISSIONS);
        if (info == null || !packageName.equals(info.packageName) || info.signingInfo == null
                || info.signingInfo.hasMultipleSigners())
            throw new SecurityException("installer-apk-identity");
        Signature[] signers = info.signingInfo.getApkContentsSigners();
        if (signers == null || signers.length != 1 || !trust.signer.equals(Integrity.sha256(signers[0].toByteArray())))
            throw new SecurityException("installer-apk-signer");
        return info;
    }

    private void finish(long id, String packageName, IInstallResult callback, int status, AtomicBoolean reported) {
        if (!reported.compareAndSet(false, true)) return;
        inFlight.remove(packageName);
        try {
            callback.onFinished(id, status);
        } catch (RemoteException unavailable) {
            Log.w(TAG, "Store disconnected before the update result", unavailable);
        }
    }

    private static void closeStaged(InstallerInputs inputs) {
        if (inputs == null) return;
        try {
            inputs.close();
        } catch (IOException failure) {
            Log.w(TAG, "Could not remove staged update files", failure);
        }
    }
}
