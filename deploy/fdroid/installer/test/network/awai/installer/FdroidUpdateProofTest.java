package network.awai.installer;

import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Base64;
import java.util.Enumeration;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

import network.awai.platform.Catalog;
import network.awai.platform.KeyList;
import org.json.JSONArray;
import org.json.JSONObject;

/** Runs against the signed fixture files in the Android runtime. */
public final class FdroidUpdateProofTest {
    public static void main(String[] args) throws Exception {
        File entry = new File(args[0], "entry.jar");
        File index = new File(args[0], "index-v2.json");
        File apk = new File(args[0], "network.awai.store_17.apk");
        String repoPin = args[1];
        long timestamp = Long.parseLong(args[2]);
        String apkHash = args[3];
        String apkSigner = args[4];
        String wrongPin = "0000000000000000000000000000000000000000000000000000000000000000";

        long accepted = verify(entry, index, apk, repoPin, timestamp, timestamp, apkHash, apkSigner);
        if (accepted != timestamp) throw new AssertionError("verified timestamp");
        if (!FdroidUpdateProof.matchesApk(apk, apk.length(), apkHash)
                || FdroidUpdateProof.matchesApk(apk, apk.length() - 1, apkHash)
                || FdroidUpdateProof.matchesApk(apk, apk.length() + 1, apkHash)
                || FdroidUpdateProof.matchesApk(apk, apk.length(), wrongPin)) {
            throw new AssertionError("installed APK must match exact signed bytes and length");
        }
        reject(() -> verify(entry, index, apk, wrongPin, timestamp, timestamp, apkHash, apkSigner),
                "wrong repository pin");
        reject(() -> verify(entry, index, apk, repoPin, timestamp + 1, Long.MAX_VALUE, apkHash, apkSigner),
                "replayed repository");
        reject(() -> verify(entry, index, apk, repoPin, 1, timestamp - 1, apkHash, apkSigner),
                "future repository");
        reject(() -> verify(entry, index, apk, repoPin, timestamp, timestamp, apkHash, wrongPin),
                "wrong APK signer");

        Path altered = Files.createTempFile(new File(args[0]).toPath(), "altered", ".bin");
        try {
            try (ZipFile original = new ZipFile(entry);
                 ZipOutputStream modified = new ZipOutputStream(Files.newOutputStream(altered))) {
                Enumeration<? extends ZipEntry> files = original.entries();
                while (files.hasMoreElements()) {
                    ZipEntry next = files.nextElement();
                    modified.putNextEntry(new ZipEntry(next.getName()));
                    try (InputStream data = original.getInputStream(next)) {
                        if (next.getName().equals("entry.json")) modified.write(data.read() ^ 1);
                        byte[] buffer = new byte[8192];
                        for (int read; (read = data.read(buffer)) != -1;) modified.write(buffer, 0, read);
                    }
                    modified.closeEntry();
                }
            }
            reject(() -> verify(altered.toFile(), index, apk, repoPin, timestamp, timestamp, apkHash, apkSigner),
                    "changed signed entry");

            byte[] bytes = Files.readAllBytes(index.toPath());
            bytes[bytes.length / 2] ^= 1;
            Files.write(altered, bytes);
            reject(() -> verify(entry, altered.toFile(), apk, repoPin, timestamp, timestamp, apkHash, apkSigner),
                    "changed index");

            bytes = Files.readAllBytes(apk.toPath());
            bytes[bytes.length / 2] ^= 1;
            Files.write(altered, bytes);
            reject(() -> verify(entry, index, altered.toFile(), repoPin, timestamp, timestamp, apkHash, apkSigner),
                    "changed APK");
        } finally {
            Files.deleteIfExists(altered);
        }
        checkCombinedProof(entry, index, apk, repoPin, timestamp, apkHash, apkSigner,
                args.length > 5 && "stage".equals(args[5]));
        System.out.println("F-Droid update proof accepted the signed fixture and rejected all seven negative cases");
    }

    private static void checkCombinedProof(File entry, File index, File apk, String pin, long timestamp,
                                           String hash, String signer, boolean stage) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        KeyPair root = generator.generateKeyPair();
        KeyPair catalogKey = generator.generateKeyPair();
        KeyPair pointerKey = generator.generateKeyPair();
        long now = timestamp / 1000;
        byte[] list = (KeyList.SCHEMA + "\nsequence 1\nissued " + (now - 30)
                + "\nexpires " + (now + 300) + "\nkey catalog " + spki(catalogKey)
                + "\nkey pointer " + spki(pointerKey) + "\n").getBytes(StandardCharsets.US_ASCII);
        KeyList keys = KeyList.verify(list, sign(root, list), root.getPublic().getEncoded(), now, 1);
        JSONObject artifact = new JSONObject().put("platform", "android").put("runtime", "android")
                .put("kind", "apk").put("asset", "packages/itonami-store.apk")
                .put("bytes", apk.length()).put("sha256", hash).put("signerSha256", signer);
        JSONObject app = new JSONObject().put("id", "network.awai.store").put("versionCode", 17)
                .put("artifacts", new JSONArray().put(artifact));
        JSONObject catalog = new JSONObject().put("schema", "itonami.store.bundled.v1")
                .put("revision", 5).put("expiresAt", now + 60).put("apps", new JSONArray().put(app));
        byte[] raw = catalog.toString().getBytes(StandardCharsets.UTF_8);
        byte[] signature = sign(catalogKey, raw);
        File stagedApk = new File(apk.getPath()) {
            private boolean measured;

            @Override
            public long length() {
                if (measured) throw new AssertionError("both proofs must share the staged file length");
                measured = true;
                return super.length();
            }
        };
        reject(() -> Catalog.verifyMetadata(raw, signature, keys, now),
                "Store self update in a legacy catalog");
        FdroidUpdateProof.VerifiedUpdate verified = FdroidUpdateProof.verifyWithCatalog(
                entry, index, stagedApk, pin, timestamp, timestamp, raw, signature, keys, now, 5,
                "network.awai.store", 17, hash, signer);
        if (verified.repositoryTimestamp != timestamp || verified.catalog.getLong("revision") != 5)
            throw new AssertionError("bound update metadata");
        String repositoryAddress = new JSONObject(Files.readString(index.toPath()))
                .getJSONObject("repo").getString("address");
        if (repositoryAddress.isEmpty() || !repositoryAddress.equals(verified.repositoryAddress))
            throw new AssertionError("bound signed repository address");
        if (stage) {
            Path fixture = Files.createTempDirectory(apk.toPath().getParent(), "staged-proof-");
            Path rawPath = fixture.resolve("catalog.json");
            Path signaturePath = fixture.resolve("catalog.sig");
            try (ParcelFileDescriptor a = open(apk);
                 ParcelFileDescriptor e = open(entry);
                 ParcelFileDescriptor i = open(index);
                 ParcelFileDescriptor c = open(Files.write(rawPath, raw).toFile());
                 ParcelFileDescriptor s = open(Files.write(signaturePath, signature).toFile());
                 InstallerInputs files = InstallerInputs.stage(fixture.toFile(), apk.length(), a, e, i, c, s)) {
                FdroidUpdateProof.VerifiedUpdate staged = FdroidUpdateProof.verifyWithCatalog(
                        files.signedEntry, files.repositoryIndex, files.apk, pin, timestamp, timestamp,
                        files.catalog, files.catalogSignature, keys, now, 5, "network.awai.store", 17, hash, signer);
                if (staged.repositoryTimestamp != timestamp || staged.catalog.getLong("revision") != 5)
                    throw new AssertionError("bound staged update metadata");
                System.out.println("Staged file descriptors passed both signed proofs on Android");
            } finally {
                Files.deleteIfExists(rawPath);
                Files.deleteIfExists(signaturePath);
                Files.delete(fixture);
            }
        }
        reject(() -> Catalog.verifyMetadata(raw, signature, keys, now), "Store self-entry in discovery catalog");
        reject(() -> FdroidUpdateProof.verifyWithCatalog(entry, index, apk, pin, timestamp, timestamp,
                raw, signature, keys, now, 6, "network.awai.store", 17, hash, signer), "catalog rollback");
        reject(() -> FdroidUpdateProof.verifyWithCatalog(entry, index, apk, pin, timestamp, timestamp,
                raw, sign(pointerKey, raw), keys, now, 5, "network.awai.store", 17, hash, signer),
                "catalog signed by the pointer key");
        artifact.put("bytes", apk.length() + 1);
        byte[] unrelated = catalog.toString().getBytes(StandardCharsets.UTF_8);
        reject(() -> FdroidUpdateProof.verifyWithCatalog(entry, index, apk, pin, timestamp, timestamp,
                unrelated, sign(catalogKey, unrelated), keys, now, 5, "network.awai.store", 17, hash, signer),
                "valid catalog describing different bytes");
        System.out.println("Combined proof accepted the exact Store APK and rejected four catalog controls");
    }

    private static ParcelFileDescriptor open(File file) throws Exception {
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    private static String spki(KeyPair key) {
        return Base64.getEncoder().encodeToString(key.getPublic().getEncoded());
    }

    private static byte[] sign(KeyPair key, byte[] data) throws Exception {
        Signature signature = Signature.getInstance("SHA256withRSA");
        signature.initSign(key.getPrivate());
        signature.update(data);
        return signature.sign();
    }

    private static long verify(File entry, File index, File apk, String pin, long earliest, long latest,
                               String hash, String signer) throws Exception {
        return FdroidUpdateProof.verify(entry, index, apk, pin, earliest, latest,
                "network.awai.store", 17, hash, signer);
    }

    private static void reject(Checked check, String label) throws Exception {
        try {
            check.run();
        } catch (SecurityException expected) {
            return;
        }
        throw new AssertionError(label + " was accepted");
    }

    private interface Checked {
        void run() throws Exception;
    }
}
