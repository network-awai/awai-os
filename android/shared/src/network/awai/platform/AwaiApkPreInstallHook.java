package network.awai.platform;

import android.app.DownloadManager;
import android.content.Context;
import android.content.pm.PackageInstaller;
import android.database.Cursor;

import java.time.Instant;
import java.util.Collections;
import java.util.List;

/**
 * Native Android API 37 {@link PackageInstaller.SessionCallback} and {@link DownloadManager}
 * {@code .apk} pre-install hook delegating to {@link AwaiApkGuard}
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Never transmits raw APK bytes, device IMEI, or installed app inventory externally.
 */
public final class AwaiApkPreInstallHook extends PackageInstaller.SessionCallback {
    public interface OnApkEvaluatedListener {
        void onApkEvaluated(int sessionId, AwaiApkGuard.ApuriHanteiResult result);
    }

    private final PackageInstaller packageInstaller;
    private final SagiBougyoGaibuShokai.HogoEgressConfig egressConfig;
    private final KikenSaitoSnapshot snapshot;
    private final OnApkEvaluatedListener listener;

    public AwaiApkPreInstallHook(
            PackageInstaller packageInstaller,
            SagiBougyoGaibuShokai.HogoEgressConfig egressConfig,
            KikenSaitoSnapshot snapshot,
            OnApkEvaluatedListener listener) {
        this.packageInstaller = packageInstaller;
        this.egressConfig = egressConfig != null
                ? egressConfig : SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid();
        this.snapshot = snapshot;
        this.listener = listener;
    }

    public void register(android.os.Handler handler) {
        if (packageInstaller != null) {
            packageInstaller.registerSessionCallback(this, handler);
        }
    }

    public void unregister() {
        if (packageInstaller != null) {
            packageInstaller.unregisterSessionCallback(this);
        }
    }

    @Override
    public void onCreated(int sessionId) {
        evaluateSessionMetadata(sessionId, "", null, Collections.<String>emptyList(), null);
    }

    @Override
    public void onBadgingChanged(int sessionId) {}

    @Override
    public void onActiveChanged(int sessionId, boolean active) {}

    @Override
    public void onProgressChanged(int sessionId, float progress) {}

    @Override
    public void onFinished(int sessionId, boolean success) {}

    public AwaiApkGuard.ApuriHanteiResult evaluateSessionMetadata(
            int sessionId,
            String apkSha256,
            String signingCertSha256,
            List<String> requestedPermissions,
            String downloadSourceUrl) {
        PackageInstaller.SessionInfo info =
                packageInstaller != null ? packageInstaller.getSessionInfo(sessionId) : null;
        String pkgName = info != null && info.getAppPackageName() != null ? info.getAppPackageName() : "";
        String originUrl = downloadSourceUrl;
        if ((originUrl == null || originUrl.isEmpty()) && info != null && info.getOriginatingUri() != null) {
            originUrl = info.getOriginatingUri().toString();
        }
        AwaiApkGuard.ApuriHanteiResult res = AwaiApkGuard.evaluateApk(
                new AwaiApkGuard.ApkInput(
                        pkgName, apkSha256, signingCertSha256, requestedPermissions, originUrl, true),
                new SagiBougyoGaibuShokai.EvalOptions(egressConfig, snapshot, null, Instant.now().toString()));
        if (listener != null) {
            listener.onApkEvaluated(sessionId, res);
        }
        return res;
    }

    /**
     * Inspects a {@link DownloadManager} entry by ID for {@code .apk} sideload risk without reading
     * or transmitting raw APK bytes.
     */
    public static AwaiApkGuard.ApuriHanteiResult evaluateDownloadManagerApk(
            Context context,
            long downloadId,
            String apkSha256,
            String packageName,
            SagiBougyoGaibuShokai.HogoEgressConfig egressConfig,
            KikenSaitoSnapshot snapshot) {
        String sourceUrl = null;
        if (context != null) {
            DownloadManager dm = (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm != null) {
                Cursor cursor = dm.query(new DownloadManager.Query().setFilterById(downloadId));
                if (cursor != null) {
                    try {
                        if (cursor.moveToFirst()) {
                            int uriIdx = cursor.getColumnIndex(DownloadManager.COLUMN_URI);
                            if (uriIdx >= 0) {
                                sourceUrl = cursor.getString(uriIdx);
                            }
                        }
                    } finally {
                        cursor.close();
                    }
                }
            }
        }
        return AwaiApkGuard.evaluateApk(
                new AwaiApkGuard.ApkInput(
                        packageName, apkSha256, null, Collections.<String>emptyList(), sourceUrl, true),
                new SagiBougyoGaibuShokai.EvalOptions(egressConfig, snapshot, null, Instant.now().toString()));
    }
}
