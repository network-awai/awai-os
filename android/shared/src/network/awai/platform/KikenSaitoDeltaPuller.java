package network.awai.platform;

import java.io.IOException;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Pull path for {@code kiken-saito-delta/v1} (AWAI-4497): reads the {@code kiken-saito-latest/v1}
 * pointer from {@code https://yataverse.com/ontology/v2/kiken-saito/latest}, fetches the delta it
 * names from {@code https://yataverse.com/ipfs/<deltaCid>}, and hands it to
 * {@link KikenSaitoDeltaStore#applyPulledDelta}, which runs the five fail-closed verification steps
 * and swaps the active snapshot atomically.
 *
 * <p>This class opens no connection itself: bytes come from a {@link Fetcher}
 * ({@link KikenSaitoHttpsFetcher} on device, a fake in JVM tests). Every URL it builds is checked
 * with {@link KikenSaitoDeltaStore#requireAllowedPullOrigin} before it is fetched. Before anything is
 * applied it checks that the pointer is well formed and B2-only, that the delta bytes hash to the
 * pointer's CID, and that the delta says what the pointer says. Any failure (network, pointer,
 * hash, verification) leaves the active snapshot as it was and is reported in the {@link Result}.
 *
 * <p>Bootstrap (AWAI-4497 item 1257): a device without a verified active snapshot cannot apply a
 * delta. When the pointer names {@code baseSnapshotCid}, the puller fetches that full snapshot from
 * {@code https://yataverse.com/ipfs/<baseSnapshotCid>}, requires its bytes to hash to the CID, runs
 * {@link KikenSaitoSnapshot#parseAndVerify} (canonical snapshotSha256 and the commercial
 * FeedLicensePolicy), requires its snapshotSha256 to be the pointer's baseSnapshotSha256, and only
 * then saves it atomically through {@link KikenSaitoDeltaStore#admitPulledSnapshot}. The delta is
 * applied on top in the same pull. A failed bootstrap writes nothing.
 */
public final class KikenSaitoDeltaPuller {
    public static final String LATEST_PATH = "/ontology/v2/kiken-saito/latest";
    public static final String LATEST_URL = KikenSaitoDeltaStore.ALLOWED_PULL_ORIGIN + LATEST_PATH;
    public static final String LATEST_SCHEMA = "kiken-saito-latest/v1";
    public static final int MAX_POINTER_BYTES = 4096;

    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");
    // CIDv1 raw (0x55) sha2-256 in base32 lower: "b" + base32(0x01 0x55 0x12 0x20 <32 bytes>).
    private static final Pattern RAW_CID = Pattern.compile("^bafkrei[a-z2-7]{52}$");
    private static final Pattern DELTA_ID = Pattern.compile("^[a-z0-9][a-z0-9-]{2,95}$");

    /** Byte transport: returns the body of an HTTP 200 response, at most {@code maxBytes} long. */
    public interface Fetcher {
        byte[] get(String url, int maxBytes) throws IOException;
    }

    public enum Status {
        /** The delta passed every check and the active snapshot is now its target. */
        APPLIED,
        /** The active snapshot already is the pointer's target. */
        UP_TO_DATE,
        /** The pointer's delta does not start from the active snapshot; nothing was fetched. */
        BASE_MISMATCH,
        /**
         * No verified active snapshot on device to apply a delta to, and none could be bootstrapped
         * (the pointer offers no baseSnapshotCid). A bootstrap that was attempted and failed is
         * FETCH_FAILED or REJECTED with a BASE_SNAPSHOT_* code.
         */
        NO_ACTIVE_SNAPSHOT,
        /** Network or HTTP failure. */
        FETCH_FAILED,
        /** The pointer, the delta bytes or the delta itself failed a check. */
        REJECTED
    }

    public static final class Result {
        public final Status status;
        public final String code;
        public final String deltaId;
        public final String activeSnapshotSha256;
        /** True when this pull installed the pointer's base snapshot on a device that had none. */
        public final boolean bootstrapped;

        Result(Status status, String code, String deltaId, String activeSnapshotSha256) {
            this(status, code, deltaId, activeSnapshotSha256, false);
        }

        Result(Status status, String code, String deltaId, String activeSnapshotSha256, boolean bootstrapped) {
            this.status = status;
            this.code = code;
            this.deltaId = deltaId;
            this.activeSnapshotSha256 = activeSnapshotSha256;
            this.bootstrapped = bootstrapped;
        }

        Result withBootstrapped(boolean b) {
            return b == bootstrapped ? this : new Result(status, code, deltaId, activeSnapshotSha256, b);
        }

        /** Log line without URLs, bytes or anything from the device beyond public hashes. */
        public String summary() {
            return status.name() + (code != null ? ":" + code : "")
                    + (deltaId != null ? " delta=" + deltaId : "")
                    + (activeSnapshotSha256 != null ? " active=" + activeSnapshotSha256.substring(0, 12) : "")
                    + (bootstrapped ? " bootstrapped" : "");
        }
    }

    /** The validated pointer. */
    public static final class Pointer {
        public final String deltaId;
        public final String deltaCid;
        public final String deltaSha256;
        public final String baseSnapshotSha256;
        public final String targetSnapshotSha256;
        /** Raw CID of the full base snapshot, or null when the pointer offers none. */
        public final String baseSnapshotCid;

        Pointer(String deltaId, String deltaCid, String deltaSha256, String baseSnapshotSha256, String targetSnapshotSha256,
                String baseSnapshotCid) {
            this.deltaId = deltaId;
            this.deltaCid = deltaCid;
            this.deltaSha256 = deltaSha256;
            this.baseSnapshotSha256 = baseSnapshotSha256;
            this.targetSnapshotSha256 = targetSnapshotSha256;
            this.baseSnapshotCid = baseSnapshotCid;
        }
    }

    public static final class PointerRejectedException extends RuntimeException {
        public final String code;

        public PointerRejectedException(String code) {
            super("[LATEST_FAIL_CLOSED:" + code + "]");
            this.code = code;
        }
    }

    private KikenSaitoDeltaPuller() {}

    public static String deltaUrl(String deltaCid) {
        if (deltaCid == null || !RAW_CID.matcher(deltaCid).matches()) {
            throw new PointerRejectedException("DELTA_CID_INVALID");
        }
        return KikenSaitoDeltaStore.ALLOWED_PULL_ORIGIN + "/ipfs/" + deltaCid;
    }

    public static String baseSnapshotUrl(String baseSnapshotCid) {
        if (baseSnapshotCid == null || !RAW_CID.matcher(baseSnapshotCid).matches()) {
            throw new PointerRejectedException("POINTER_BASE_SNAPSHOT_CID");
        }
        return KikenSaitoDeltaStore.ALLOWED_PULL_ORIGIN + "/ipfs/" + baseSnapshotCid;
    }

    /** Parses and checks a {@code kiken-saito-latest/v1} response body. */
    public static Pointer parsePointer(String json) {
        Map<String, Object> o;
        try {
            o = KikenSaitoJson.parseObject(json);
        } catch (RuntimeException e) {
            throw new PointerRejectedException("POINTER_NOT_JSON");
        }
        if (!Boolean.TRUE.equals(o.get("ok"))) throw new PointerRejectedException("POINTER_NOT_OK");
        if (!LATEST_SCHEMA.equals(o.get("schemaVersion"))) throw new PointerRejectedException("POINTER_SCHEMA");
        if (!"backblaze-b2".equals(o.get("storageBackend"))) throw new PointerRejectedException("POINTER_NOT_B2");
        if (!Boolean.FALSE.equals(o.get("r2Used"))) throw new PointerRejectedException("POINTER_R2_USED");
        String deltaId = str(o, "deltaId", DELTA_ID, "POINTER_DELTA_ID");
        String deltaCid = str(o, "deltaCid", RAW_CID, "POINTER_DELTA_CID");
        str(o, "rpzPolicyCid", RAW_CID, "POINTER_RPZ_POLICY_CID");
        str(o, "rpzZoneCid", RAW_CID, "POINTER_RPZ_ZONE_CID");
        String deltaSha = str(o, "deltaSha256", HEX_64, "POINTER_DELTA_SHA256");
        String base = str(o, "baseSnapshotSha256", HEX_64, "POINTER_BASE_SHA256");
        String target = str(o, "targetSnapshotSha256", HEX_64, "POINTER_TARGET_SHA256");
        if (base.equals(target)) throw new PointerRejectedException("POINTER_BASE_EQUALS_TARGET");
        String baseCid = null;
        if (o.containsKey("baseSnapshotCid")) {
            baseCid = str(o, "baseSnapshotCid", RAW_CID, "POINTER_BASE_SNAPSHOT_CID");
            if (baseCid.equals(deltaCid)) throw new PointerRejectedException("POINTER_BASE_SNAPSHOT_CID");
        }
        return new Pointer(deltaId, deltaCid, deltaSha, base, target, baseCid);
    }

    /**
     * One pull: pointer, then (only when it starts from the active snapshot) the delta, then the
     * store's verified atomic apply. Never throws; the active snapshot changes only on APPLIED.
     */
    public static Result pull(KikenSaitoDeltaStore store, Fetcher fetcher) {
        String active;
        try {
            active = KikenSaitoSnapshot.parseAndVerify(store.readActiveSnapshotJson()).snapshotSha256;
        } catch (Exception e) {
            active = null;
        }

        Pointer pointer;
        try {
            KikenSaitoDeltaStore.requireAllowedPullOrigin(LATEST_URL);
            pointer = parsePointer(utf8(fetcher.get(LATEST_URL, MAX_POINTER_BYTES)));
        } catch (PointerRejectedException e) {
            return new Result(Status.REJECTED, e.code, null, active);
        } catch (KikenSaitoDeltaStore.OriginRejectedException e) {
            return new Result(Status.REJECTED, e.code, null, active);
        } catch (Exception e) {
            return new Result(Status.FETCH_FAILED, "POINTER_FETCH_FAILED", null, active);
        }

        boolean bootstrapped = false;
        if (active == null) {
            Result failed = bootstrap(store, fetcher, pointer);
            if (failed != null) return failed;
            active = pointer.baseSnapshotSha256;
            bootstrapped = true;
        }
        return applyFromActive(store, fetcher, pointer, active).withBootstrapped(bootstrapped);
    }

    /**
     * Installs the pointer's base snapshot on a device without a verified active snapshot.
     * Returns null on success, or the failure; on failure nothing on disk has changed.
     */
    private static Result bootstrap(KikenSaitoDeltaStore store, Fetcher fetcher, Pointer pointer) {
        if (pointer.baseSnapshotCid == null) {
            return new Result(Status.NO_ACTIVE_SNAPSHOT, null, pointer.deltaId, null);
        }
        String url;
        byte[] bytes;
        try {
            url = baseSnapshotUrl(pointer.baseSnapshotCid);
            KikenSaitoDeltaStore.requireAllowedPullOrigin(url);
            bytes = fetcher.get(url, KikenSaitoSnapshot.MAX_SNAPSHOT_BYTES);
        } catch (PointerRejectedException e) {
            return new Result(Status.REJECTED, e.code, pointer.deltaId, null);
        } catch (KikenSaitoDeltaStore.OriginRejectedException e) {
            return new Result(Status.REJECTED, e.code, pointer.deltaId, null);
        } catch (Exception e) {
            return new Result(Status.FETCH_FAILED, "BASE_SNAPSHOT_FETCH_FAILED", pointer.deltaId, null);
        }
        try {
            if (!Arrays.equals(sha256(bytes), rawCidDigest(pointer.baseSnapshotCid))) {
                return new Result(Status.REJECTED, "BASE_SNAPSHOT_CID_MISMATCH", pointer.deltaId, null);
            }
            String json = utf8(bytes);
            // Canonical hash and commercial FeedLicensePolicy, before anything touches disk.
            KikenSaitoSnapshot verified = KikenSaitoSnapshot.parseAndVerify(json);
            if (!pointer.baseSnapshotSha256.equals(verified.snapshotSha256)) {
                return new Result(Status.REJECTED, "BASE_SNAPSHOT_POINTER_MISMATCH", pointer.deltaId, null);
            }
            store.admitPulledSnapshot(url, json);
            return null;
        } catch (KikenSaitoSnapshot.SnapshotValidationException e) {
            return new Result(Status.REJECTED, "BASE_SNAPSHOT_" + e.code, pointer.deltaId, null);
        } catch (KikenSaitoDeltaStore.OriginRejectedException e) {
            return new Result(Status.REJECTED, e.code, pointer.deltaId, null);
        } catch (Exception e) {
            return new Result(Status.REJECTED, "BASE_SNAPSHOT_ADMIT_FAILED", pointer.deltaId, null);
        }
    }

    private static Result applyFromActive(KikenSaitoDeltaStore store, Fetcher fetcher, Pointer pointer, String active) {
        if (active.equals(pointer.targetSnapshotSha256)) {
            return new Result(Status.UP_TO_DATE, null, pointer.deltaId, active);
        }
        if (!active.equals(pointer.baseSnapshotSha256)) {
            return new Result(Status.BASE_MISMATCH, null, pointer.deltaId, active);
        }

        String url = deltaUrl(pointer.deltaCid);
        byte[] bytes;
        try {
            bytes = fetcher.get(url, KikenSaitoDeltaApplier.MAX_DELTA_BYTES);
        } catch (KikenSaitoDeltaStore.OriginRejectedException e) {
            return new Result(Status.REJECTED, e.code, pointer.deltaId, active);
        } catch (Exception e) {
            return new Result(Status.FETCH_FAILED, "DELTA_FETCH_FAILED", pointer.deltaId, active);
        }
        try {
            if (!Arrays.equals(sha256(bytes), rawCidDigest(pointer.deltaCid))) {
                return new Result(Status.REJECTED, "DELTA_CID_MISMATCH", pointer.deltaId, active);
            }
            String deltaJson = utf8(bytes);
            Map<String, Object> d = KikenSaitoJson.parseObject(deltaJson);
            if (!pointer.deltaId.equals(d.get("deltaId"))
                    || !pointer.deltaSha256.equals(d.get("deltaSha256"))
                    || !pointer.baseSnapshotSha256.equals(d.get("baseSnapshotSha256"))
                    || !pointer.targetSnapshotSha256.equals(d.get("targetSnapshotSha256"))) {
                return new Result(Status.REJECTED, "DELTA_POINTER_MISMATCH", pointer.deltaId, active);
            }
            KikenSaitoDeltaApplier.AppliedDelta applied = store.applyPulledDelta(url, deltaJson);
            return new Result(Status.APPLIED, null, applied.deltaId, applied.targetSnapshot.snapshotSha256);
        } catch (KikenSaitoDeltaApplier.DeltaRejectedException e) {
            return new Result(Status.REJECTED, e.code, pointer.deltaId, active);
        } catch (KikenSaitoDeltaStore.OriginRejectedException e) {
            return new Result(Status.REJECTED, e.code, pointer.deltaId, active);
        } catch (Exception e) {
            return new Result(Status.REJECTED, "DELTA_APPLY_FAILED", pointer.deltaId, active);
        }
    }

    /** The 32-byte sha2-256 digest inside a CIDv1 raw base32 CID ("bafkrei..."). */
    static byte[] rawCidDigest(String cid) {
        if (cid == null || !RAW_CID.matcher(cid).matches()) throw new PointerRejectedException("DELTA_CID_INVALID");
        byte[] all = base32LowerDecode(cid.substring(1));
        if (all.length != 36 || all[0] != 0x01 || all[1] != 0x55 || all[2] != 0x12 || all[3] != 0x20) {
            throw new PointerRejectedException("DELTA_CID_INVALID");
        }
        return Arrays.copyOfRange(all, 4, 36);
    }

    private static byte[] base32LowerDecode(String s) {
        final String alphabet = "abcdefghijklmnopqrstuvwxyz234567";
        int bits = 0;
        int buffer = 0;
        byte[] out = new byte[s.length() * 5 / 8];
        int n = 0;
        for (int i = 0; i < s.length(); i++) {
            int v = alphabet.indexOf(s.charAt(i));
            if (v < 0) throw new PointerRejectedException("DELTA_CID_INVALID");
            buffer = (buffer << 5) | v;
            bits += 5;
            if (bits >= 8) {
                bits -= 8;
                out[n++] = (byte) ((buffer >> bits) & 0xff);
            }
        }
        return n == out.length ? out : Arrays.copyOf(out, n);
    }

    private static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    private static String utf8(byte[] bytes) throws CharacterCodingException {
        return StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(java.nio.ByteBuffer.wrap(bytes))
                .toString();
    }

    private static String str(Map<String, Object> o, String key, Pattern p, String code) {
        Object v = o.get(key);
        if (!(v instanceof String) || !p.matcher((String) v).matches()) throw new PointerRejectedException(code);
        return (String) v;
    }
}
