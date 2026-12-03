package network.awai.installer;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.util.Enumeration;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;

import network.awai.platform.Catalog;
import network.awai.platform.KeyList;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Verifies the F-Droid side of an update on service-owned files. The expected APK
 * identity comes from the verified Awai catalog and installed-package checks.
 */
final class FdroidUpdateProof {
    private static final int MAX_ENTRY_BYTES = 4 * 1024 * 1024;
    private static final int MAX_INDEX_BYTES = 4 * 1024 * 1024;
    private static final char[] HEX = "0123456789abcdef".toCharArray();

    private FdroidUpdateProof() {}

    /** Result of binding both authenticated metadata sources to the same APK. */
    static final class VerifiedUpdate {
        final JSONObject catalog;
        final long repositoryTimestamp;
        final String repositoryAddress;
        final File apk;
        final long apkBytes;
        final String packageName;
        final long versionCode;
        final String apkDigest;
        final String apkSigner;

        private VerifiedUpdate(JSONObject catalog, long repositoryTimestamp, String repositoryAddress,
                               File apk, long apkBytes,
                               String packageName, long versionCode, String apkDigest, String apkSigner) {
            this.catalog = catalog;
            this.repositoryTimestamp = repositoryTimestamp;
            this.repositoryAddress = repositoryAddress;
            this.apk = apk;
            this.apkBytes = apkBytes;
            this.packageName = packageName;
            this.versionCode = versionCode;
            this.apkDigest = apkDigest;
            this.apkSigner = apkSigner;
        }
    }

    /** The package, version and signer must come from OS inspection of the staged APK. */
    static VerifiedUpdate verifyWithCatalog(InstallerInputs files, String repositoryPin,
                                            long earliestTimestamp, long latestTimestamp, KeyList keys,
                                            long now, long revisionFloor, String packageName,
                                            long versionCode, String apkDigest, String apkSigner) throws Exception {
        return verifyWithCatalog(files.signedEntry, files.repositoryIndex, files.apk, repositoryPin,
                earliestTimestamp, latestTimestamp, files.catalog, files.catalogSignature, keys,
                now, revisionFloor, packageName, versionCode, apkDigest, apkSigner);
    }

    static VerifiedUpdate verifyWithCatalog(File signedEntry, File repositoryIndex, File apk,
                                            String repositoryPin, long earliestTimestamp, long latestTimestamp,
                                            byte[] catalog, byte[] catalogSignature, KeyList keys,
                                            long now, long revisionFloor, String packageName,
                                            long versionCode, String apkDigest, String apkSigner) throws Exception {
        long apkLength = apk.length();
        JSONObject verifiedCatalog = Catalog.verifyInstallerUpdate(catalog, catalogSignature, keys, now,
                revisionFloor, packageName, versionCode, apkLength, apkDigest, apkSigner);
        JSONObject repository = verifyRepository(signedEntry, repositoryIndex, apk, repositoryPin,
                earliestTimestamp, latestTimestamp, packageName, versionCode, apkDigest, apkSigner, apkLength);
        return new VerifiedUpdate(verifiedCatalog, integer(repository, "timestamp"),
                repository.optString("address", ""), apk, apkLength,
                packageName, versionCode, apkDigest, apkSigner);
    }

    /** Returns the verified repository timestamp in epoch milliseconds. */
    static long verify(File signedEntry, File repositoryIndex, File apk, String repositoryPin,
                       long earliestTimestamp, long latestTimestamp, String packageName,
                       long versionCode, String apkDigest, String apkSigner) throws Exception {
        JSONObject repository = verifyRepository(signedEntry, repositoryIndex, apk, repositoryPin,
                earliestTimestamp, latestTimestamp, packageName, versionCode, apkDigest, apkSigner, apk.length());
        return integer(repository, "timestamp");
    }

    private static JSONObject verifyRepository(File signedEntry, File repositoryIndex, File apk, String repositoryPin,
                                               long earliestTimestamp, long latestTimestamp, String packageName,
                                               long versionCode, String apkDigest, String apkSigner, long apkLength)
            throws Exception {
        require(versionCode > 0 && packageName.matches("[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+"),
                "invalid package identity");
        JSONObject entry = verifyEntry(signedEntry, repositoryPin);
        long timestamp = integer(entry, "timestamp");
        require(timestamp >= earliestTimestamp && timestamp <= latestTimestamp,
                "repository timestamp outside allowed window");

        JSONObject advertised = entry.getJSONObject("index");
        require("/index-v2.json".equals(advertised.getString("name")), "unexpected index filename");
        long indexSize = integer(advertised, "size");
        require(indexSize > 0 && indexSize <= MAX_INDEX_BYTES && repositoryIndex.length() == indexSize,
                "index size differs");
        byte[] indexBytes;
        try (InputStream input = Files.newInputStream(repositoryIndex.toPath())) {
            indexBytes = readBounded(input, (int) indexSize);
        }
        require(indexBytes.length == indexSize && digest(indexBytes).equals(advertised.getString("sha256")),
                "index digest differs");
        JSONObject index = parse(indexBytes);
        JSONObject repository = index.getJSONObject("repo");
        JSONObject packages = index.getJSONObject("packages");
        require(timestamp == integer(repository, "timestamp")
                && packages.length() == integer(advertised, "numPackages"), "index metadata differs");

        JSONObject selected = packages.getJSONObject(packageName).getJSONObject("versions").getJSONObject(apkDigest);
        JSONObject manifest = selected.getJSONObject("manifest");
        JSONArray signers = manifest.getJSONObject("signer").getJSONArray("sha256");
        require(integer(manifest, "versionCode") == versionCode && signers.length() == 1
                && apkSigner.equals(signers.getString(0)), "indexed APK version or signer differs");
        JSONObject artifact = selected.getJSONObject("file");
        long apkSize = integer(artifact, "size");
        require(("/" + packageName + "_" + versionCode + ".apk").equals(artifact.getString("name"))
                && apkDigest.equals(artifact.getString("sha256")) && apkSize > 0
                && apkSize == apkLength, "indexed APK file differs");
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        try (InputStream input = Files.newInputStream(apk.toPath())) {
            byte[] buffer = new byte[65536];
            long count = 0;
            for (int read; (read = input.read(buffer)) != -1;) {
                count += read;
                require(count <= apkSize, "APK length differs");
                sha.update(buffer, 0, read);
            }
            require(count == apkSize && hex(sha.digest()).equals(apkDigest), "APK digest differs");
        }
        return repository;
    }

    private static JSONObject verifyEntry(File file, String repositoryPin) throws Exception {
        require(file.length() > 0 && file.length() <= MAX_ENTRY_BYTES, "invalid signed entry size");
        try (JarFile jar = new JarFile(file, true)) {
            JarEntry entry = null;
            Enumeration<JarEntry> members = jar.entries();
            long totalSize = 0;
            while (members.hasMoreElements()) {
                JarEntry member = members.nextElement();
                require(member.getSize() >= 0 && member.getSize() <= MAX_ENTRY_BYTES - totalSize,
                        "signed entry exceeds uncompressed size limit");
                totalSize += member.getSize();
                if (member.getName().startsWith("META-INF/")) continue;
                require(entry == null && "entry.json".equals(member.getName()), "unexpected signed entry member");
                entry = member;
            }
            require(entry != null && entry.getSize() > 0 && entry.getSize() <= MAX_ENTRY_BYTES,
                    "invalid entry.json size");
            byte[] raw;
            try (InputStream input = jar.getInputStream(entry)) {
                raw = readBounded(input, (int) entry.getSize());
            }
            Certificate[] chain = entry.getCertificates();
            require(raw.length == entry.getSize() && chain != null && chain.length == 1
                    && digest(chain[0].getEncoded()).equals(repositoryPin), "wrong F-Droid repository signer");
            return parse(raw);
        }
    }

    private static byte[] readBounded(InputStream input, int limit) throws Exception {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int read; (read = input.read(buffer)) != -1;) {
            require(output.size() <= limit - read, "metadata exceeds verified size");
            output.write(buffer, 0, read);
        }
        return output.toByteArray();
    }

    private static JSONObject parse(byte[] raw) throws Exception {
        return new JSONObject(new String(raw, StandardCharsets.UTF_8));
    }

    private static long integer(JSONObject object, String field) throws Exception {
        Object value = object.get(field);
        require(value instanceof Integer || value instanceof Long, "non-integer " + field);
        return ((Number) value).longValue();
    }

    private static String digest(byte[] bytes) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    static String hex(byte[] raw) {
        StringBuilder output = new StringBuilder(raw.length * 2);
        for (byte value : raw) {
            output.append(HEX[(value & 0xff) >> 4]).append(HEX[value & 0xf]);
        }
        return output.toString();
    }

    private static void require(boolean condition, String failure) {
        if (!condition) throw new SecurityException(failure);
    }
}
