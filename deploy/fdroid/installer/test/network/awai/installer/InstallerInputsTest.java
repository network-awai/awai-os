package network.awai.installer;

import android.os.ParcelFileDescriptor;
import android.system.Os;
import android.system.OsConstants;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

/** Android runtime test for copying Binder-delivered file descriptors. */
public final class InstallerInputsTest {
    public static void main(String[] args) throws Exception {
        Path root = Files.createTempDirectory(new File(args[0]).toPath(), "installer-inputs-test-");
        File source = Files.write(root.resolve("source"), new byte[]{1, 2, 3}).toFile();
        try (ParcelFileDescriptor readOnly = ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY);
             ParcelFileDescriptor writable = ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_WRITE)) {
            Os.lseek(readOnly.getFileDescriptor(), 2, OsConstants.SEEK_SET);
            try (InstallerInputs inputs = InstallerInputs.stage(root.toFile(), 3, readOnly, readOnly, readOnly,
                    readOnly, readOnly)) {
                byte[] expected = {1, 2, 3};
                Files.write(source.toPath(), new byte[]{4, 5, 6});
                if (!Arrays.equals(expected, Files.readAllBytes(inputs.apk.toPath()))
                        || !Arrays.equals(expected, inputs.catalog)
                        || !Arrays.equals(expected, inputs.catalogSignature))
                    throw new AssertionError("staged contents must survive changes to caller files");
                if (Os.lseek(readOnly.getFileDescriptor(), 0, OsConstants.SEEK_CUR) != 2)
                    throw new AssertionError("staging advanced the caller offset");
            }
            refuse(root, 2, readOnly, readOnly, "installer-input-size");
            refuse(root, 3, readOnly, writable, "installer-input-descriptor");
            refuse(root, 3, readOnly, null, "installer-input-missing");
            ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
            try (ParcelFileDescriptor reader = pipe[0]; ParcelFileDescriptor writer = pipe[1]) {
                refuse(root, 3, readOnly, reader, "installer-input-descriptor");
            }
            try (java.util.stream.Stream<Path> paths = Files.list(root)) {
                if (paths.count() != 1) throw new AssertionError("staging files were left behind");
            }
        } finally {
            Files.deleteIfExists(source.toPath());
            Files.delete(root);
        }
        System.out.println("Installer inputs preserved the exact bytes and caller offset and rejected four invalid inputs");
    }

    private static void refuse(Path root, long limit, ParcelFileDescriptor readOnly, ParcelFileDescriptor entry,
                               String expected) throws Exception {
        try (InstallerInputs ignored = InstallerInputs.stage(root.toFile(), limit, readOnly, entry, readOnly,
                readOnly, readOnly)) {
            throw new AssertionError("accepted " + expected);
        } catch (SecurityException rejected) {
            if (!expected.equals(rejected.getMessage())) throw rejected;
        }
    }
}
