package network.awai.platform;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * AWAI-4497: pure-JVM tests for the {@code kiken-saito-latest/v1} pull path
 * ({@link KikenSaitoDeltaPuller}, {@link KikenSaitoHttpsFetcher}'s origin guard) with a fake fetcher.
 * Every failure must leave the active snapshot byte-identical.
 *
 * <p>Usage: {@code java network.awai.platform.KikenSaitoDeltaPullTest <golden-delta.json>}
 */
public final class KikenSaitoDeltaPullTest {
    private static int passed = 0;
    private static int failed = 0;

    /** Serves fixed bodies by URL and records every URL asked for. */
    static final class FakeFetcher implements KikenSaitoDeltaPuller.Fetcher {
        final Map<String, byte[]> bodies = new LinkedHashMap<String, byte[]>();
        final List<String> asked = new ArrayList<String>();
        final List<Integer> limits = new ArrayList<Integer>();
        boolean failAll;

        @Override
        public byte[] get(String url, int maxBytes) throws IOException {
            asked.add(url);
            limits.add(maxBytes);
            if (failAll) throw new IOException("offline");
            byte[] b = bodies.get(url);
            if (b == null) throw new IOException("HTTP 404");
            if (b.length > maxBytes) throw new IOException("too large");
            return b;
        }
    }

    public static void main(String[] args) throws Exception {
        String goldenJson = new String(Files.readAllBytes(new File(args[0]).toPath()), StandardCharsets.UTF_8);
        Map<String, Object> golden = KikenSaitoJson.parseObject(goldenJson);
        String baseJson = KikenSaitoJson.stringify(golden.get("validBaseSnapshot"));
        @SuppressWarnings("unchecked")
        Map<String, Object> delta = (Map<String, Object>) golden.get("validDelta");
        String deltaJson = KikenSaitoJson.stringify(delta);
        String expectedTarget = (String) golden.get("expectedTargetSnapshotSha256");
        String baseSha = KikenSaitoSnapshot.parseAndVerify(baseJson).snapshotSha256;

        // CID decoding: the well-known raw CID of the empty byte string.
        check("rawCidDigest decodes the raw CID of the empty string to sha256('')",
                Arrays.equals(KikenSaitoDeltaPuller.rawCidDigest("bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku"),
                        sha256(new byte[0])));
        check("rawCidDigest agrees with the test's own CID encoder",
                Arrays.equals(KikenSaitoDeltaPuller.rawCidDigest(rawCid(deltaJson.getBytes(StandardCharsets.UTF_8))),
                        sha256(deltaJson.getBytes(StandardCharsets.UTF_8))));
        check("latest URL is the yataverse.com pointer path",
                "https://yataverse.com/ontology/v2/kiken-saito/latest".equals(KikenSaitoDeltaPuller.LATEST_URL));

        // 1. Happy path: pointer -> delta -> verified atomic apply.
        {
            File dir = tempDir();
            KikenSaitoDeltaStore store = new KikenSaitoDeltaStore(dir);
            writeFile(store.activeSnapshotFile(), baseJson);
            FakeFetcher f = serving(pointer(delta, rawCid(utf8(deltaJson)), null), deltaJson);
            KikenSaitoDeltaPuller.Result r = KikenSaitoDeltaPuller.pull(store, f);
            check("pull applies the pointer's delta", r.status == KikenSaitoDeltaPuller.Status.APPLIED);
            check("pull: active snapshot is the verified target",
                    expectedTarget.equals(KikenSaitoSnapshot.parseAndVerify(store.readActiveSnapshotJson()).snapshotSha256)
                            && expectedTarget.equals(r.activeSnapshotSha256));
            check("pull: fetched exactly the pointer and /ipfs/<deltaCid> on yataverse.com",
                    f.asked.equals(Arrays.asList(KikenSaitoDeltaPuller.LATEST_URL,
                            "https://yataverse.com/ipfs/" + rawCid(utf8(deltaJson)))));
            check("pull: pointer read is bounded to 4096 bytes, delta to MAX_DELTA_BYTES",
                    f.limits.get(0) == KikenSaitoDeltaPuller.MAX_POINTER_BYTES
                            && f.limits.get(1) == KikenSaitoDeltaApplier.MAX_DELTA_BYTES);
            check("pull: delta is kept under deltas/<deltaSha256>.json",
                    store.deltaFile((String) delta.get("deltaSha256")).isFile());
            check("pull: no temp files left", noTempFiles(new File(dir, "kiken-saito")));

            // 2. Second pull: already at target, the delta is not fetched again.
            FakeFetcher again = serving(pointer(delta, rawCid(utf8(deltaJson)), null), deltaJson);
            KikenSaitoDeltaPuller.Result r2 = KikenSaitoDeltaPuller.pull(store, again);
            check("second pull is UP_TO_DATE and fetches only the pointer",
                    r2.status == KikenSaitoDeltaPuller.Status.UP_TO_DATE && again.asked.size() == 1);
            deleteTree(dir);
        }

        // 3. Pointer for another base: nothing fetched beyond the pointer, snapshot untouched.
        {
            Map<String, Object> over = new LinkedHashMap<String, Object>();
            over.put("baseSnapshotSha256", sha256Hex("some-other-base"));
            expectUntouched("pointer from another base is BASE_MISMATCH without fetching the delta", baseJson,
                    serving(pointer(delta, rawCid(utf8(deltaJson)), over), deltaJson),
                    KikenSaitoDeltaPuller.Status.BASE_MISMATCH, null, 1);
        }

        // 4. No active snapshot: nothing is fetched.
        {
            File dir = tempDir();
            FakeFetcher f = serving(pointer(delta, rawCid(utf8(deltaJson)), null), deltaJson);
            KikenSaitoDeltaPuller.Result r = KikenSaitoDeltaPuller.pull(new KikenSaitoDeltaStore(dir), f);
            check("no active snapshot: NO_ACTIVE_SNAPSHOT and no network",
                    r.status == KikenSaitoDeltaPuller.Status.NO_ACTIVE_SNAPSHOT && f.asked.isEmpty());
            deleteTree(dir);
        }

        // 5. Network failures.
        {
            FakeFetcher offline = serving(pointer(delta, rawCid(utf8(deltaJson)), null), deltaJson);
            offline.failAll = true;
            expectUntouched("offline pointer fetch is FETCH_FAILED", baseJson, offline,
                    KikenSaitoDeltaPuller.Status.FETCH_FAILED, "POINTER_FETCH_FAILED", 1);
            FakeFetcher noDelta = serving(pointer(delta, rawCid(utf8(deltaJson)), null), null);
            expectUntouched("missing delta block is FETCH_FAILED", baseJson, noDelta,
                    KikenSaitoDeltaPuller.Status.FETCH_FAILED, "DELTA_FETCH_FAILED", 2);
        }

        // 6. Pointer shape: B2 only, no R2, strict fields.
        String cid = rawCid(utf8(deltaJson));
        Object[][] badPointers = {
                {"r2Used", Boolean.TRUE, "POINTER_R2_USED"},
                {"storageBackend", "cloudflare-r2", "POINTER_NOT_B2"},
                {"ok", Boolean.FALSE, "POINTER_NOT_OK"},
                {"schemaVersion", "kiken-saito-latest/v0", "POINTER_SCHEMA"},
                {"deltaCid", "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi", "POINTER_DELTA_CID"},
                {"deltaCid", "../../evil", "POINTER_DELTA_CID"},
                {"deltaSha256", "ABC", "POINTER_DELTA_SHA256"},
                {"rpzZoneCid", null, "POINTER_RPZ_ZONE_CID"},
                {"targetSnapshotSha256", baseSha, "POINTER_BASE_EQUALS_TARGET"},
        };
        for (Object[] bad : badPointers) {
            Map<String, Object> over = new LinkedHashMap<String, Object>();
            over.put((String) bad[0], bad[1]);
            expectUntouched("pointer refused: " + bad[2] + " (" + bad[0] + ")", baseJson,
                    serving(pointer(delta, cid, over), deltaJson),
                    KikenSaitoDeltaPuller.Status.REJECTED, (String) bad[2], 1);
        }
        {
            FakeFetcher garbage = new FakeFetcher();
            garbage.bodies.put(KikenSaitoDeltaPuller.LATEST_URL, utf8("<html>not json</html>"));
            expectUntouched("pointer refused: POINTER_NOT_JSON", baseJson, garbage,
                    KikenSaitoDeltaPuller.Status.REJECTED, "POINTER_NOT_JSON", 1);
        }

        // 7. Delta bytes that do not hash to the pointer's CID.
        {
            FakeFetcher f = serving(pointer(delta, cid, null), null);
            f.bodies.put("https://yataverse.com/ipfs/" + cid, utf8(deltaJson.replace("\"delta", "\"Delta")));
            expectUntouched("delta bytes not matching the CID are DELTA_CID_MISMATCH", baseJson, f,
                    KikenSaitoDeltaPuller.Status.REJECTED, "DELTA_CID_MISMATCH", 2);
        }

        // 8. Delta that does not say what the pointer says.
        {
            Map<String, Object> over = new LinkedHashMap<String, Object>();
            over.put("targetSnapshotSha256", sha256Hex("another-target"));
            expectUntouched("delta disagreeing with the pointer is DELTA_POINTER_MISMATCH", baseJson,
                    serving(pointer(delta, cid, over), deltaJson),
                    KikenSaitoDeltaPuller.Status.REJECTED, "DELTA_POINTER_MISMATCH", 2);
        }

        // 9. The store's five-step verification still decides: a tampered delta whose pointer and CID agree.
        {
            @SuppressWarnings("unchecked")
            Map<String, Object> tampered = (Map<String, Object>) golden.get("tamperedDeltaVector");
            String tj = KikenSaitoJson.stringify(tampered);
            expectUntouched("tampered delta (consistent pointer and CID) is rejected by step 3", baseJson,
                    serving(pointer(tampered, rawCid(utf8(tj)), null), tj),
                    KikenSaitoDeltaPuller.Status.REJECTED, null, 2);
            @SuppressWarnings("unchecked")
            Map<String, Object> forbidden = (Map<String, Object>)
                    ((Map<String, Object>) golden.get("forbiddenFeedDeltaVectors")).get("opensanctions-cc-by-nc");
            String fj = KikenSaitoJson.stringify(forbidden);
            expectUntouched("forbidden-feed delta (consistent pointer and CID) is rejected by step 4", baseJson,
                    serving(pointer(forbidden, rawCid(utf8(fj)), null), fj),
                    KikenSaitoDeltaPuller.Status.REJECTED, null, 2);
        }

        // 10. The HTTPS fetcher refuses every non-yataverse.com URL before opening a connection.
        String[] refused = {
                "http://yataverse.com/ontology/v2/kiken-saito/latest",
                "https://yataverse.com.evil.example/ontology/v2/kiken-saito/latest",
                "https://sub.yataverse.com/ipfs/" + cid,
                "https://user@yataverse.com/ipfs/" + cid,
                "https://yataverse.com:8443/ipfs/" + cid,
        };
        for (String u : refused) {
            boolean ok = false;
            try {
                new KikenSaitoHttpsFetcher().get(u, 16);
            } catch (KikenSaitoDeltaStore.OriginRejectedException e) {
                ok = true;
            }
            check("HTTPS fetcher refuses '" + u + "' before connecting", ok);
        }

        System.out.println("KikenSaitoDeltaPullTest: " + passed + " passed, " + failed + " failed");
        if (failed > 0) {
            System.exit(1);
        }
    }

    private static void expectUntouched(String name, String baseJson, FakeFetcher f,
            KikenSaitoDeltaPuller.Status status, String code, int expectedFetches) throws IOException {
        File dir = tempDir();
        KikenSaitoDeltaStore store = new KikenSaitoDeltaStore(dir);
        writeFile(store.activeSnapshotFile(), baseJson);
        KikenSaitoDeltaPuller.Result r = KikenSaitoDeltaPuller.pull(store, f);
        boolean ok = r.status == status
                && (code == null || code.equals(r.code))
                && f.asked.size() == expectedFetches
                && baseJson.equals(store.readActiveSnapshotJson())
                && !new File(new File(dir, "kiken-saito"), "deltas").exists()
                && noTempFiles(new File(dir, "kiken-saito"));
        if (!ok) {
            System.out.println("  got " + r.summary() + " after " + f.asked.size() + " fetches");
        }
        check(name, ok);
        deleteTree(dir);
    }

    private static Map<String, Object> pointer(Map<String, Object> delta, String deltaCid, Map<String, Object> over) {
        Map<String, Object> p = new LinkedHashMap<String, Object>();
        p.put("ok", Boolean.TRUE);
        p.put("schemaVersion", "kiken-saito-latest/v1");
        p.put("deltaId", delta.get("deltaId"));
        p.put("deltaCid", deltaCid);
        p.put("deltaSha256", delta.get("deltaSha256"));
        p.put("baseSnapshotSha256", delta.get("baseSnapshotSha256"));
        p.put("targetSnapshotSha256", delta.get("targetSnapshotSha256"));
        p.put("rpzPolicyCid", rawCid(utf8("policy")));
        p.put("rpzZoneCid", rawCid(utf8("zone")));
        p.put("publishedAt", "2026-12-17T00:00:00.000Z");
        p.put("storageBackend", "backblaze-b2");
        p.put("r2Used", Boolean.FALSE);
        if (over != null) p.putAll(over);
        return p;
    }

    private static FakeFetcher serving(Map<String, Object> pointer, String deltaJson) {
        FakeFetcher f = new FakeFetcher();
        f.bodies.put(KikenSaitoDeltaPuller.LATEST_URL, utf8(KikenSaitoJson.stringify(pointer)));
        if (deltaJson != null && pointer.get("deltaCid") instanceof String) {
            f.bodies.put("https://yataverse.com/ipfs/" + pointer.get("deltaCid"), utf8(deltaJson));
        }
        return f;
    }

    /** CIDv1 raw sha2-256, base32 lower with the "b" multibase prefix. */
    static String rawCid(byte[] bytes) {
        byte[] digest = sha256(bytes);
        byte[] all = new byte[36];
        all[0] = 0x01; all[1] = 0x55; all[2] = 0x12; all[3] = 0x20;
        System.arraycopy(digest, 0, all, 4, 32);
        final String alphabet = "abcdefghijklmnopqrstuvwxyz234567";
        StringBuilder sb = new StringBuilder("b");
        int buffer = 0;
        int bits = 0;
        for (byte b : all) {
            buffer = (buffer << 8) | (b & 0xff);
            bits += 8;
            while (bits >= 5) {
                bits -= 5;
                sb.append(alphabet.charAt((buffer >> bits) & 31));
            }
        }
        if (bits > 0) sb.append(alphabet.charAt((buffer << (5 - bits)) & 31));
        return sb.toString();
    }

    private static byte[] sha256(byte[] b) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(b);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static String sha256Hex(String s) {
        return KikenSaitoJson.sha256Hex(s);
    }

    private static byte[] utf8(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    private static void check(String name, boolean ok) {
        if (ok) {
            passed++;
            System.out.println("PASS " + name);
        } else {
            failed++;
            System.out.println("FAIL " + name);
        }
    }

    private static File tempDir() throws IOException {
        return Files.createTempDirectory("kiken-saito-pull-").toFile();
    }

    private static void writeFile(File f, String content) throws IOException {
        f.getParentFile().mkdirs();
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(content.getBytes(StandardCharsets.UTF_8));
        } finally {
            out.close();
        }
    }

    private static boolean noTempFiles(File dir) {
        if (!dir.exists()) return true;
        File[] files = dir.listFiles();
        if (files == null) return true;
        for (File f : files) {
            if (f.getName().contains(".tmp-")) return false;
            if (f.isDirectory() && !noTempFiles(f)) return false;
        }
        return true;
    }

    private static void deleteTree(File f) {
        File[] kids = f.listFiles();
        if (kids != null) {
            for (File k : kids) deleteTree(k);
        }
        f.delete();
    }
}
