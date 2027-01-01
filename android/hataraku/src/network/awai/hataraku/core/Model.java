package network.awai.hataraku.core;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Finds the model to serve. A file counts only when its size and SHA-256 are those of the pinned catalogue. The digest is
 * taken once and remembered with the file's size, time and file number; a file that was exchanged is read in full again.
 * A file can also spoil without any of these changing, for example when the power goes before all of it is on the disk. The
 * engine then gives wrong answers, and {@link #forget} makes the next look read the file in full.
 *
 * The digests are kept here, and on the disk only so that a start is quick. When the disk does not take them, nothing else
 * goes wrong: the next start reads the file once more.
 */
public final class Model {
    private final Store disk;
    private final Map<String, Object> digests = new HashMap<>();
    /** @param disk keeps the digests under "models" */
    public Model(Store disk) { this.disk = disk; Map<String, Object> m = Json.map(disk.read().get("models")); if (m != null) digests.putAll(m); }
    public record Found(String id, File file, String sha256, long bytes, String problem) {}

    /** @param catalogue entries of apps/murakumo/catalog.json, best first */
    public synchronized Found find(List<Object> catalogue, List<File> folders) {
        String problem = "no-model-file";
        for (Object o : catalogue) {
            Map<String, Object> m = Json.map(o);
            String id = Json.str(m, "id"), sha = Json.str(m, "sha256");
            long bytes = Json.num(m, "bytes", -1);
            for (File d : folders) {
                File f = new File(d, Json.str(m, "file"));
                if (!f.isFile()) continue;
                try {
                    if (f.length() == bytes && sha.equals(digest(f))) return new Found(id, f, sha, bytes, null);
                } catch (IOException unreadable) { /* the same as a wrong file */ }
                problem = "wrong-model-file";
            }
        }
        return new Found(null, null, null, 0, problem);
    }
    public synchronized void forget(File f) { digests.remove(f.getPath()); keep(); }
    private void keep() { Map<String, Object> m = Json.object(Json.canonical(digests)); try { disk.write(s -> s.put("models", m)); } catch (IOException full) { /* they are kept here */ } }
    private String digest(File f) throws IOException {
        BasicFileAttributes a = Files.readAttributes(f.toPath(), BasicFileAttributes.class);
        String stamp = a.size() + "/" + a.lastModifiedTime().toMillis() + "/" + a.fileKey();
        Map<String, Object> had = Json.map(digests.get(f.getPath()));
        if (had != null && stamp.equals(Json.str(had, "stamp"))) return Json.str(had, "sha256");
        String sha = sha256(f);
        digests.put(f.getPath(), Json.of("stamp", stamp, "sha256", sha));
        keep();
        return sha;
    }
    static String sha256(File f) throws IOException {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest d = MessageDigest.getInstance("SHA-256");
            byte[] b = new byte[1 << 20];
            for (int n; (n = in.read(b)) > 0; ) d.update(b, 0, n);
            return Crypto.hex(d.digest());
        } catch (GeneralSecurityException e) { throw new IllegalStateException(e); }
    }
}
