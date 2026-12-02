package network.awai.installer;

import android.os.ParcelFileDescriptor;
import android.system.Os;
import android.system.OsConstants;

import java.io.File;
import java.io.FileDescriptor;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;

/** Service-owned copies of a Binder update request. The caller retains ownership of its descriptors. */
final class InstallerInputs implements AutoCloseable {
    private static final int MAX_REPOSITORY_BYTES = 4 * 1024 * 1024;
    private static final int MAX_CATALOG_BYTES = 131072;
    private static final int MAX_SIGNATURE_BYTES = 4096;

    private final Path directory;
    final File apk;
    final String apkDigest;
    final File signedEntry;
    final File repositoryIndex;
    final byte[] catalog;
    final byte[] catalogSignature;

    private InstallerInputs(Path directory, File apk, String apkDigest, File signedEntry, File repositoryIndex,
                            byte[] catalog, byte[] catalogSignature) {
        this.directory = directory;
        this.apk = apk;
        this.apkDigest = apkDigest;
        this.signedEntry = signedEntry;
        this.repositoryIndex = repositoryIndex;
        this.catalog = catalog;
        this.catalogSignature = catalogSignature;
    }

    /** The root and APK limit come from the installer, never from the Binder caller. */
    static InstallerInputs stage(File serviceDirectory, long maxApkBytes, ParcelFileDescriptor apk,
                                 ParcelFileDescriptor entry, ParcelFileDescriptor index,
                                 ParcelFileDescriptor catalog, ParcelFileDescriptor signature) throws Exception {
        Path temporary = Files.createTempDirectory(serviceDirectory.toPath(), "verified-update-",
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            File stagedApk = copy(apk, temporary.resolve("base.apk"), maxApkBytes, sha);
            File stagedEntry = copy(entry, temporary.resolve("entry.jar"), MAX_REPOSITORY_BYTES);
            File stagedIndex = copy(index, temporary.resolve("index-v2.json"), MAX_REPOSITORY_BYTES);
            byte[] catalogBytes = Files.readAllBytes(copy(catalog, temporary.resolve("catalog.json"), MAX_CATALOG_BYTES).toPath());
            byte[] signatureBytes = Files.readAllBytes(copy(signature, temporary.resolve("catalog.sig"), MAX_SIGNATURE_BYTES).toPath());
            return new InstallerInputs(temporary, stagedApk, FdroidUpdateProof.hex(sha.digest()),
                    stagedEntry, stagedIndex, catalogBytes, signatureBytes);
        } catch (Exception error) {
            try {
                remove(temporary);
            } catch (IOException cleanupError) {
                error.addSuppressed(cleanupError);
            }
            throw error;
        }
    }

    private static File copy(ParcelFileDescriptor source, Path destination, long limit) throws Exception {
        return copy(source, destination, limit, null);
    }

    private static File copy(ParcelFileDescriptor source, Path destination, long limit, MessageDigest sha) throws Exception {
        if (source == null) throw new SecurityException("installer-input-missing");
        FileDescriptor fd = source.getFileDescriptor();
        int flags = Os.fcntlInt(fd, OsConstants.F_GETFL, 0);
        android.system.StructStat stat = Os.fstat(fd);
        if ((flags & OsConstants.O_ACCMODE) != OsConstants.O_RDONLY || !OsConstants.S_ISREG(stat.st_mode))
            throw new SecurityException("installer-input-descriptor");
        long size = stat.st_size;
        if (size <= 0 || size > limit) throw new SecurityException("installer-input-size");

        byte[] buffer = new byte[65536];
        try (OutputStream output = Files.newOutputStream(destination)) {
            for (long offset = 0; offset < size;) {
                // pread does not use or advance the caller's shared descriptor position.
                int count = Os.pread(fd, buffer, 0, (int) Math.min(buffer.length, size - offset), offset);
                if (count <= 0) throw new SecurityException("installer-input-truncated");
                if (sha != null) sha.update(buffer, 0, count);
                output.write(buffer, 0, count);
                offset += count;
            }
            if (Os.pread(fd, buffer, 0, 1, size) != 0)
                throw new SecurityException("installer-input-grown");
        }
        return destination.toFile();
    }

    @Override public void close() throws IOException {
        remove(directory);
    }

    private static void remove(Path directory) throws IOException {
        try (java.nio.file.DirectoryStream<Path> files = Files.newDirectoryStream(directory)) {
            for (Path file : files) Files.delete(file);
        }
        Files.delete(directory);
    }
}
