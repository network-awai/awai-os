package network.awai.platform;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Atomic, versioned local persistence for {@code kiken-saito-delta/v1} snapshot deltas
 * (AWAI-4497 / ADR-0024) with an HTTPS-only {@code https://yataverse.com} pull-origin guard.
 *
 * <p>Layout under {@code filesDir/kiken-saito/}:
 * <ul>
 *   <li>{@code snapshot-v1.json}: the active verified snapshot read by {@link KikenSaitoSnapshot}.</li>
 *   <li>{@code versions/<snapshotSha256>.json}: every verified snapshot ever committed.</li>
 *   <li>{@code deltas/<deltaSha256>.json}: every delta that passed all five verification steps.</li>
 * </ul>
 *
 * <p>The store never opens a network connection. A transport outside this class pulls bytes and
 * hands them over together with the URL they came from; anything not served from
 * {@code https://yataverse.com} is refused before parsing. A delta is committed only after
 * {@link KikenSaitoDeltaApplier} verified it; the active snapshot is swapped by an atomic rename,
 * so a crash leaves either the old or the new verified snapshot, never a partial one.
 */
public final class KikenSaitoDeltaStore {
    public static final String ALLOWED_PULL_ORIGIN = "https://yataverse.com";
    public static final String ALLOWED_PULL_HOST = "yataverse.com";

    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");

    public static final class OriginRejectedException extends RuntimeException {
        public final String code;

        public OriginRejectedException(String code, String message) {
            super("[DELTA_ORIGIN_FAIL_CLOSED:" + code + "] " + message);
            this.code = code;
        }
    }

    private final File root;

    public KikenSaitoDeltaStore(File filesDir) {
        if (filesDir == null) {
            throw new IllegalArgumentException("filesDir is required");
        }
        this.root = new File(filesDir, "kiken-saito");
    }

    public File activeSnapshotFile() {
        return new File(root, "snapshot-v1.json");
    }

    public File versionFile(String snapshotSha256) {
        requireHex64(snapshotSha256);
        return new File(new File(root, "versions"), snapshotSha256 + ".json");
    }

    public File deltaFile(String deltaSha256) {
        requireHex64(deltaSha256);
        return new File(new File(root, "deltas"), deltaSha256 + ".json");
    }

    /**
     * Fail-closed pull-origin guard: HTTPS only, host exactly {@code yataverse.com}, default port,
     * no user-info, no fragment. Look-alikes ({@code yataverse.com.evil.example},
     * {@code evil-yataverse.com}, {@code sub.yataverse.com}) and plain HTTP are refused.
     */
    public static void requireAllowedPullOrigin(String url) {
        if (url == null || url.isEmpty()) {
            throw new OriginRejectedException("ORIGIN_MISSING", "Pull URL is required");
        }
        URI uri;
        try {
            uri = new URI(url);
        } catch (URISyntaxException e) {
            throw new OriginRejectedException("ORIGIN_UNPARSEABLE", "Pull URL is not a valid URI");
        }
        String scheme = uri.getScheme();
        if (scheme == null || !"https".equals(scheme.toLowerCase(Locale.ROOT))) {
            throw new OriginRejectedException("ORIGIN_NOT_HTTPS", "Only https:// pulls are allowed: " + url);
        }
        if (uri.getRawUserInfo() != null) {
            throw new OriginRejectedException("ORIGIN_USERINFO_FORBIDDEN", "User-info in pull URL is forbidden");
        }
        String host = uri.getHost();
        if (host == null || !ALLOWED_PULL_HOST.equals(host.toLowerCase(Locale.ROOT))) {
            throw new OriginRejectedException("ORIGIN_HOST_NOT_ALLOWED",
                    "Only " + ALLOWED_PULL_ORIGIN + " may serve kiken-saito snapshots/deltas, got host " + host);
        }
        if (uri.getPort() != -1 && uri.getPort() != 443) {
            throw new OriginRejectedException("ORIGIN_PORT_NOT_ALLOWED", "Non-default port is forbidden: " + uri.getPort());
        }
        if (uri.getRawFragment() != null) {
            throw new OriginRejectedException("ORIGIN_FRAGMENT_FORBIDDEN", "Fragment in pull URL is forbidden");
        }
    }

    public String readActiveSnapshotJson() throws IOException {
        File f = activeSnapshotFile();
        if (!f.isFile()) {
            throw new KikenSaitoSnapshot.SnapshotValidationException(
                    "SNAPSHOT_FILE_MISSING", "No active snapshot to apply a delta to: " + f);
        }
        return readBounded(f, KikenSaitoSnapshot.MAX_SNAPSHOT_BYTES);
    }

    /**
     * Verifies a pulled delta against the active snapshot and commits it atomically.
     * Nothing on disk changes unless origin and all five verification steps pass.
     */
    public KikenSaitoDeltaApplier.AppliedDelta applyPulledDelta(String originUrl, String deltaJson) throws IOException {
        requireAllowedPullOrigin(originUrl);
        return applyLocalDelta(deltaJson);
    }

    /** Same as {@link #applyPulledDelta} for a delta already on device (e.g. bundled). */
    public KikenSaitoDeltaApplier.AppliedDelta applyLocalDelta(String deltaJson) throws IOException {
        String baseJson = readActiveSnapshotJson();
        KikenSaitoDeltaApplier.AppliedDelta applied = KikenSaitoDeltaApplier.apply(baseJson, deltaJson);
        commit(applied, deltaJson);
        return applied;
    }

    public File pendingLocalDeltaFile() {
        return new File(root, "pending-delta-v1.json");
    }

    /**
     * Applies {@code kiken-saito/pending-delta-v1.json} (placed by an earlier verified pull) if
     * present. The pending file is consumed either way; on rejection the active snapshot is
     * untouched and the exception is rethrown.
     */
    public KikenSaitoDeltaApplier.AppliedDelta applyPendingLocalDelta() throws IOException {
        File pending = pendingLocalDeltaFile();
        if (!pending.isFile() || !activeSnapshotFile().isFile()) {
            return null;
        }
        String deltaJson;
        try {
            deltaJson = readBounded(pending, KikenSaitoDeltaApplier.MAX_DELTA_BYTES);
        } finally {
            pending.delete();
        }
        return applyLocalDelta(deltaJson);
    }

    /** Admits a full snapshot pulled from the allowed origin (verified before it touches disk). */
    public KikenSaitoSnapshot admitPulledSnapshot(String originUrl, String snapshotJson) throws IOException {
        requireAllowedPullOrigin(originUrl);
        KikenSaitoSnapshot verified = KikenSaitoSnapshot.parseAndVerify(snapshotJson);
        writeAtomically(versionFile(verified.snapshotSha256), snapshotJson);
        writeAtomically(activeSnapshotFile(), snapshotJson);
        return verified;
    }

    private void commit(KikenSaitoDeltaApplier.AppliedDelta applied, String deltaJson) throws IOException {
        writeAtomically(deltaFile(applied.deltaSha256), deltaJson);
        writeAtomically(versionFile(applied.targetSnapshot.snapshotSha256), applied.targetSnapshotJson);
        // Final swap: the active snapshot is replaced only by an already verified target.
        writeAtomically(activeSnapshotFile(), applied.targetSnapshotJson);
    }

    static void writeAtomically(File target, String content) throws IOException {
        File dir = target.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) {
            throw new IOException("Cannot create directory " + dir);
        }
        File tmp = new File(dir, target.getName() + ".tmp-" + System.nanoTime());
        FileOutputStream out = new FileOutputStream(tmp);
        try {
            out.write(content.getBytes(StandardCharsets.UTF_8));
            out.flush();
            out.getFD().sync();
        } finally {
            out.close();
        }
        if (!tmp.renameTo(target)) {
            // Some filesystems refuse rename-over; delete then rename keeps the old file until here.
            if (!target.delete() || !tmp.renameTo(target)) {
                tmp.delete();
                throw new IOException("Atomic rename failed for " + target);
            }
        }
    }

    private static String readBounded(File f, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        InputStream in = new FileInputStream(f);
        try {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                if (out.size() + n > maxBytes) {
                    throw new IOException("File exceeds " + maxBytes + " bytes: " + f);
                }
                out.write(buf, 0, n);
            }
        } finally {
            in.close();
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static void requireHex64(String s) {
        if (s == null || !HEX_64.matcher(s).matches()) {
            throw new IllegalArgumentException("Expected 64 lowercase hex characters");
        }
    }
}
