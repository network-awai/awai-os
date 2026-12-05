package network.awai.store;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;

import javax.net.ssl.HttpsURLConnection;

import network.awai.installer.FdroidUpdateProof;
import network.awai.installer.IAwaiUpdateInstaller;
import network.awai.platform.AndroidUpdateFacts;
import network.awai.platform.Catalog;
import network.awai.platform.Integrity;
import network.awai.platform.StoreTrust;
import org.json.JSONObject;

final class StoreFdroidUpdate {
    private static final int METADATA_LIMIT = 4 * 1024 * 1024;
    private static final int CATALOG_LIMIT = 256 * 1024;
    private static final String CATALOG_ENVELOPE = "catalog-envelope.json";
    private final URI repo;
    private final String repoSigner;
    private final String installerSigner;
    private final long earliest, latest;

    static StoreFdroidUpdate read(Context context, String pkg) throws Exception {
        if (!Catalog.isFdroidProductApp(pkg)
                || (Catalog.STORE_PACKAGE.equals(pkg) && !pkg.equals(context.getPackageName()))) return null;
        try {
            return new StoreFdroidUpdate(new JSONObject(new String(Integrity.read(
                    context.getAssets().open("fdroid-update.json"), 4096), StandardCharsets.UTF_8)));
        } catch (FileNotFoundException absent) {
            return null;
        }
    }

    private StoreFdroidUpdate(JSONObject config) throws Exception {
        repo = new URI(config.getString("repository"));
        repoSigner = config.getString("repositorySha256");
        installerSigner = config.getString("installerSha256");
        earliest = config.getLong("earliestTimestampMs");
        latest = config.getLong("latestTimestampMs");
        if (!"https".equals(repo.getScheme()) || repo.getHost() == null || repo.getPort() != -1
                || repo.getUserInfo() != null || repo.getRawQuery() != null || repo.getRawFragment() != null
                || !repo.getRawPath().matches("(/[A-Za-z0-9_-]+)+/") || earliest <= 0 || latest < earliest
                || !repoSigner.matches("[a-f0-9]{64}") || !installerSigner.matches("[a-f0-9]{64}")) {
            throw new SecurityException("fdroid-configuration");
        }
    }

    String repositoryUrl() { return repo.toString(); }

    String catalogUrl() { return url(CATALOG_ENVELOPE).toString(); }

    void refreshCatalog(Context context) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        download(CATALOG_ENVELOPE, CATALOG_LIMIT, bytes);
        JSONObject envelope = new JSONObject(StandardCharsets.UTF_8.newDecoder()
                .decode(ByteBuffer.wrap(bytes.toByteArray())).toString());
        Catalog.admitFdroidCatalog(context, envelope.getString("raw"), envelope.getString("signature"));
    }

    String disclosure(String pkg, long version) {
        return url("entry.jar") + "\n" + url("index-v2.json") + "\n" + url(apkName(pkg, version));
    }

    interface ConfirmedInstall {
        void commit(File apk, File entry, File index, File catalog, File signature) throws Exception;
    }

    int install(Context context, Catalog catalog, String pkg, boolean installed, ConfirmedInstall foreground)
            throws Exception {
        long version = catalog.app(pkg).getLong("versionCode");
        JSONObject artifact = catalog.artifact(pkg);
        long bytes = artifact.getLong("bytes");
        String digest = artifact.getString("sha256");
        String signer = artifact.getString("signerSha256");
        if (version <= 0 || bytes <= 0 || bytes > Catalog.maxFdroidApkBytes(pkg))
            throw new SecurityException("fdroid-apk-size");
        byte[] catalogBytes = catalog.signedOnlineBytes();
        byte[] catalogSignature = catalog.signedOnlineSignature();

        File scratch = Files.createTempDirectory(context.getCacheDir().toPath(), "fdroid-").toFile();
        File entry = new File(scratch, "entry.jar"), index = new File(scratch, "index-v2.json");
        File apk = new File(scratch, "update.apk"), raw = new File(scratch, "catalog.json");
        File signature = new File(scratch, "catalog.sig");
        try {
            get(entry, "entry.jar", METADATA_LIMIT);
            get(index, "index-v2.json", METADATA_LIMIT);
            get(apk, apkName(pkg, version), bytes);
            if (apk.length() != bytes) throw new SecurityException("fdroid-apk-size");
            FdroidUpdateProof.verify(entry, index, apk, repoSigner, earliest, latest, pkg, version, digest, signer);
            PackageInfo info = context.getPackageManager().getPackageArchiveInfo(
                    apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
            if (info == null || !pkg.equals(info.packageName) || info.getLongVersionCode() != version
                    || !signer.equals(AndroidUpdateFacts.signer(info))) throw new SecurityException("fdroid-apk-identity");

            Catalog.verifyInstallerUpdate(catalogBytes, catalogSignature, StoreTrust.load(context),
                    System.currentTimeMillis() / 1000, new Catalog(context).valueRevision(),
                    pkg, version, bytes, digest, signer);

            Files.write(raw.toPath(), catalogBytes);
            Files.write(signature.toPath(), catalogSignature);
            int result = IAwaiUpdateInstaller.REQUIRES_USER_ACTION;
            if (installed || Catalog.STORE_PACKAGE.equals(pkg)) {
                PackageInfo current = context.getPackageManager().getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                if (current.getLongVersionCode() >= version || !signer.equals(AndroidUpdateFacts.signer(current)))
                    throw new SecurityException("fdroid-update-identity");
                // A self update goes through Android confirmation: replacing the caller can
                // terminate its process before the privileged result could be delivered.
                if (!context.getPackageName().equals(pkg)) {
                    result = StoreInstallerClient.submit(context, installerSigner, pkg, apk, entry, index, raw, signature);
                }
            }
            if (result == IAwaiUpdateInstaller.REQUIRES_USER_ACTION) foreground.commit(apk, entry, index, raw, signature);
            return result;
        } finally {
            for (File file : Arrays.asList(signature, raw, apk, index, entry, scratch)) {
                if (file.exists() && !file.delete())
                    android.util.Log.w("AwaiStore", "Unable to remove an update cache file");
            }
        }
    }

    String installerSigner() { return installerSigner; }

    private static String apkName(String pkg, long version) { return pkg + "_" + version + ".apk"; }

    private URI url(String name) { return repo.resolve(name); }

    private void get(File file, String name, long limit) throws Exception {
        try (OutputStream output = Files.newOutputStream(file.toPath())) {
            download(name, limit, output);
        }
    }

    private void download(String name, long limit, OutputStream output) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) url(name).toURL().openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(30000);
        connection.setRequestProperty("Accept-Encoding", "identity");
        try {
            if (connection.getResponseCode() != 200 || connection.getContentLengthLong() > limit)
                throw new SecurityException("fdroid-download");
            try (InputStream input = connection.getInputStream()) {
                byte[] buffer = new byte[65536];
                long count = 0;
                for (int n; (n = input.read(buffer)) != -1;) {
                    count += n;
                    if (count > limit) throw new SecurityException("fdroid-download-size");
                    output.write(buffer, 0, n);
                }
            }
        } finally {
            connection.disconnect();
        }
    }
}
