package network.awai.hataraku.core;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;

/**
 * Finds the model to serve. A file counts only when its size and SHA-256 are those of the pinned catalogue. The digest is
 * taken once and remembered with the file's size, time and file number; a file that was exchanged is read in full again.
 * A file can also spoil without any of these changing, for example when the power goes before all of it is on the disk. The
 * engine then gives wrong answers, and {@link #forget} makes the next look read the file in full.
 */
public final class Model {
    private Model() {}
    public record Found(String id, File file, String sha256, long bytes, String problem) {}

    /** @param catalogue entries of apps/murakumo/catalog.json, best first; `state` keeps the remembered digests under "models" */
    public static Found find(List<Object> catalogue, List<File> folders, Store state) {
        String problem = "no-model-file";
        for (Object o : catalogue) {
            Map<String, Object> m = Json.map(o);
            String id = Json.str(m, "id"), sha = Json.str(m, "sha256");
            long bytes = Json.num(m, "bytes", -1);
            for (File d : folders) {
                File f = new File(d, Json.str(m, "file"));
                if (!f.isFile()) continue;
                try {
                    if (f.length() == bytes && sha.equals(digest(f, state))) return new Found(id, f, sha, bytes, null);
                } catch (IOException unreadable) { /* the same as a wrong file */ }
                problem = "wrong-model-file";
            }
        }
        return new Found(null, null, null, 0, problem);
    }
    public static void forget(File f, Store state) throws IOException {
        state.write(s -> { Map<String, Object> all = Json.map(s.get("models")); if (all != null) all.remove(f.getPath()); });
    }
    private static String digest(File f, Store state) throws IOException {
        BasicFileAttributes a = Files.readAttributes(f.toPath(), BasicFileAttributes.class);
        String stamp = a.size() + "/" + a.lastModifiedTime().toMillis() + "/" + a.fileKey(), key = f.getPath();
        Map<String, Object> known = Json.map(Json.of("m", state.read().get("models")).get("m")), had = known == null ? null : Json.map(known.get(key));
        if (had != null && stamp.equals(Json.str(had, "stamp"))) return Json.str(had, "sha256");
        String sha = sha256(f);
        state.write(s -> {
            Map<String, Object> all = Json.map(s.get("models"));
            if (all == null) s.put("models", all = Json.of());
            all.put(key, Json.of("stamp", stamp, "sha256", sha));
        });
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
