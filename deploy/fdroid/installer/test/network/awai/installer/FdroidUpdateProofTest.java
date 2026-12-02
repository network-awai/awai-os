package network.awai.installer;

import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Enumeration;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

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
        System.out.println("F-Droid update proof accepted the signed fixture and rejected all seven negative cases");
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
