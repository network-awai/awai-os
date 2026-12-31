package network.awai.platform;

import java.io.File;
import java.nio.file.Files;

/** A downloaded file stays in its place only when the full check passes. Run by android/tests/store-limits.test.mts. */
public final class StagedFileTest {
    public static void main(String[] args) throws Exception {
        File dir = Files.createTempDirectory("staged").toFile(), staged = new File(dir, "app.apk");
        for (boolean good : new boolean[] {true, false}) {
            File temporary = new File(dir, "online.apk");
            Files.write(temporary.toPath(), new byte[] {1, 2, 3});
            boolean[] seen = {false};
            boolean refused = false;
            try {
                Integrity.stage(temporary, staged, () -> { seen[0] = staged.isFile(); if (!good) throw new SecurityException("package-signer"); });
            } catch (SecurityException expected) { refused = true; }
            if (!seen[0] || temporary.exists() || refused == good || staged.exists() != good) throw new AssertionError("good=" + good);
        }
        System.out.println("ok");
    }
}
