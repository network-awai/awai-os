package network.awai.platform;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * AWAI-4497 Track 2B: pure-JVM tests for {@code awai-os-kiken-saito-delta/v1}
 * ({@link KikenSaitoDeltaApplier}, {@link KikenSaitoDeltaStore}, {@link KikenSaitoRpzPolicy}).
 *
 * <p>Usage: {@code java network.awai.platform.KikenSaitoDeltaGuardTest <golden-delta.json> [--dump-parity-json]}
 */
public final class KikenSaitoDeltaGuardTest {
    private static int passed = 0;
    private static int failed = 0;

    public static void main(String[] args) throws Exception {
        if (args.length < 1) {
            throw new IllegalArgumentException("usage: KikenSaitoDeltaGuardTest <golden-kiken-saito-delta-v1.json>");
        }
        String goldenJson = new String(Files.readAllBytes(new File(args[0]).toPath()), StandardCharsets.UTF_8);
        Map<String, Object> golden = KikenSaitoJson.parseObject(goldenJson);
        String baseJson = KikenSaitoJson.stringify(golden.get("validBaseSnapshot"));
        String deltaJson = KikenSaitoJson.stringify(golden.get("validDelta"));
        String expectedTarget = (String) golden.get("expectedTargetSnapshotSha256");

        if (args.length > 1 && "--dump-parity-json".equals(args[1])) {
            KikenSaitoDeltaApplier.AppliedDelta applied = KikenSaitoDeltaApplier.apply(baseJson, deltaJson);
            KikenSaitoRpzPolicy.Compiled rpz = compileGoldenRpz(applied.targetSnapshot, deltaId(golden));
            Map<String, Object> out = new LinkedHashMap<String, Object>();
            out.put("baseSnapshotSha256", applied.baseSnapshotSha256);
            out.put("deltaSha256", applied.deltaSha256);
            out.put("targetSnapshotSha256", applied.targetSnapshot.snapshotSha256);
            out.put("targetSnapshotJsonSha256", KikenSaitoJson.sha256Hex(applied.targetSnapshotJson));
            out.put("targetSnapshotJson", applied.targetSnapshotJson);
            out.put("rpzPolicySha256", rpz.policySha256);
            out.put("rpzZoneSha256", rpz.zoneSha256);
            out.put("rpzZoneText", rpz.rpzZoneText);
            System.out.println(KikenSaitoJson.stringify(out));
            return;
        }

        runDeltaTests(golden, baseJson, deltaJson, expectedTarget);
        runStoreTests(baseJson, deltaJson, expectedTarget);
        runRpzTests(golden, baseJson, deltaJson);
        runGuardSwapTests(baseJson, deltaJson, expectedTarget);

        System.out.println("KikenSaitoDeltaGuardTest: " + passed + " passed, " + failed + " failed");
        if (failed > 0) {
            System.exit(1);
        }
    }

    // ------------------------------------------------------------------ delta applier

    private static void runDeltaTests(
            Map<String, Object> golden, String baseJson, String deltaJson, String expectedTarget) {
        KikenSaitoDeltaApplier.AppliedDelta applied = KikenSaitoDeltaApplier.apply(baseJson, deltaJson);
        check("golden delta: base -> delta -> target SHA-256 parity",
                expectedTarget.equals(applied.targetSnapshot.snapshotSha256));
        check("golden delta: target JSON re-verifies via KikenSaitoSnapshot.parseAndVerify",
                expectedTarget.equals(KikenSaitoSnapshot.parseAndVerify(applied.targetSnapshotJson).snapshotSha256));
        check("golden delta: deltaSha256 matches declared",
                applied.deltaSha256.equals(((Map<?, ?>) golden.get("validDelta")).get("deltaSha256")));
        check("golden delta: target has 15 active feeds incl. kiban-infra-2hop and wave10-gov-sanctions",
                applied.targetSnapshot.activeFeeds.size() == 15
                        && applied.targetSnapshot.activeFeeds.contains("kiban-infra-2hop")
                        && applied.targetSnapshot.activeFeeds.contains("wave10-gov-sanctions"));
        check("golden delta: added host hash prefixes are present in target",
                applied.targetSnapshot.findHostHashPrefix("0c7155557063efe3") != null
                        && applied.targetSnapshot.findHostHashPrefix("8f7ca00aa71042c3") != null);

        // Step 1: base integrity
        String tamperedBase = baseJson.replace("\"golden-base-2026-12-15-v1\"", "\"golden-base-tampered\"");
        expectReject("step 1: tampered base snapshot", tamperedBase, deltaJson, 1, "BASE_INTEGRITY_FAILED");

        // Step 2: base hash mismatch
        expectReject("step 2: mismatchedBaseDeltaVector", baseJson,
                KikenSaitoJson.stringify(golden.get("mismatchedBaseDeltaVector")), 2, "BASE_SHA256_MISMATCH");

        // Step 3: tampered delta SHA-256 / tampered payload
        expectReject("step 3: tamperedDeltaVector", baseJson,
                KikenSaitoJson.stringify(golden.get("tamperedDeltaVector")), 3, "DELTA_INTEGRITY_FAILED");
        Map<String, Object> payloadTamper = copy(golden.get("validDelta"));
        payloadTamper.put("targetCompiledAt", "2026-12-16T09:99:00.000Z");
        expectReject("step 3: payload changed without re-hash", baseJson,
                KikenSaitoJson.stringify(payloadTamper), 3, "DELTA_INTEGRITY_FAILED");

        // Step 4: forbidden feed vectors from the golden file
        Map<String, Object> forbidden = copy(golden.get("forbiddenFeedDeltaVectors"));
        for (Map.Entry<String, Object> e : forbidden.entrySet()) {
            String code = "jpcert-phishurl-list".equals(e.getKey())
                    ? "FEED_HISTORICAL_DIRECT_BLOCK_FORBIDDEN"
                    : "FEED_LICENSE_POLICY_VIOLATION";
            expectReject("step 4: golden forbidden vector " + e.getKey(), baseJson,
                    KikenSaitoJson.stringify(e.getValue()), 4, code);
        }

        // Step 4: every one of the 12 commercial-restricted feeds injected into activeFeeds and re-hashed
        for (String feed : KikenSaitoSnapshot.REJECTED_COMMERCIAL_RESTRICTED_FEEDS) {
            Map<String, Object> d = copy(golden.get("validDelta"));
            List<Object> feeds = new ArrayList<Object>((List<?>) d.get("activeFeeds"));
            feeds.add(feed);
            d.put("activeFeeds", feeds);
            rehash(d);
            expectReject("step 4: re-hashed activeFeeds injection of " + feed, baseJson,
                    KikenSaitoJson.stringify(d), 4, "FEED_LICENSE_POLICY_VIOLATION");
        }
        // opensanctions-cc-by-nc in targetFeedFreshness (re-hashed)
        Map<String, Object> fr = copy(golden.get("validDelta"));
        List<Object> fresh = new ArrayList<Object>((List<?>) fr.get("targetFeedFreshness"));
        Map<String, Object> rec = new LinkedHashMap<String, Object>();
        rec.put("feedId", "opensanctions-cc-by-nc");
        rec.put("feedMei", "OpenSanctions (CC BY-NC)");
        rec.put("role", "regulator-warning-list");
        rec.put("fetchedAt", "2026-12-16T01:00:00.000Z");
        rec.put("publishedAt", "2026-12-16T01:00:00.000Z");
        rec.put("entryCount", Long.valueOf(1));
        fresh.add(rec);
        fr.put("targetFeedFreshness", fresh);
        rehash(fr);
        expectReject("step 4: re-hashed opensanctions-cc-by-nc in targetFeedFreshness", baseJson,
                KikenSaitoJson.stringify(fr), 4, "FEED_LICENSE_POLICY_VIOLATION");
        // jpcert-phishurl-list as direct block in a web3 table (re-hashed)
        Map<String, Object> jp = copy(golden.get("validDelta"));
        Map<String, Object> jpEntry = new LinkedHashMap<String, Object>();
        jpEntry.put("hashPrefix", "fedcba9876543210");
        jpEntry.put("feeds", Arrays.asList((Object) "jpcert-phishurl-list"));
        jpEntry.put("category", "web3-drainer");
        jp.put("addedWeb3HostHashPrefixes", Arrays.asList((Object) jpEntry));
        rehash(jp);
        expectReject("step 4: re-hashed jpcert-phishurl-list web3 direct block", baseJson,
                KikenSaitoJson.stringify(jp), 4, "FEED_HISTORICAL_DIRECT_BLOCK_FORBIDDEN");
        // unknown feed fails closed
        Map<String, Object> unk = copy(golden.get("validDelta"));
        List<Object> unkFeeds = new ArrayList<Object>((List<?>) unk.get("activeFeeds"));
        unkFeeds.add("unreviewed-paid-feed");
        unk.put("activeFeeds", unkFeeds);
        rehash(unk);
        expectReject("step 4: unknown feed fails closed", baseJson, KikenSaitoJson.stringify(unk), 4,
                "FEED_LICENSE_POLICY_VIOLATION");
        // R2 backend is refused
        Map<String, Object> r2 = copy(golden.get("validDelta"));
        r2.put("r2Used", Boolean.TRUE);
        rehash(r2);
        expectReject("step 2: r2Used=true refused", baseJson, KikenSaitoJson.stringify(r2), 2, "B2_ONLY_VIOLATION");

        // Step 5: target SHA-256 mismatch
        expectReject("step 5: tamperedTargetSha256DeltaVector", baseJson,
                KikenSaitoJson.stringify(golden.get("tamperedTargetSha256DeltaVector")), 5, "TARGET_SHA256_MISMATCH");
        Map<String, Object> drift = copy(golden.get("validDelta"));
        drift.put("removedHostHashPrefixes", new ArrayList<Object>());
        drift.put("addedHostHashPrefixes", new ArrayList<Object>());
        rehash(drift);
        expectReject("step 5: valid hash but different reconstruction", baseJson,
                KikenSaitoJson.stringify(drift), 5, "TARGET_SHA256_MISMATCH");
    }

    // ------------------------------------------------------------------ store + origin guard

    private static void runStoreTests(String baseJson, String deltaJson, String expectedTarget) throws Exception {
        String[] rejectedOrigins = {
                "http://yataverse.com/kiken-saito/delta-v1.json",
                "https://yataverse.com.evil.example/delta-v1.json",
                "https://evil-yataverse.com/delta-v1.json",
                "https://sub.yataverse.com/delta-v1.json",
                "https://user@yataverse.com/delta-v1.json",
                "https://yataverse.com:8443/delta-v1.json",
                "https://bucket.r2.cloudflarestorage.com/delta-v1.json",
                "https://f000.backblazeb2.com/file/kiken/delta-v1.json",
                "file:///sdcard/delta-v1.json",
                "",
        };
        for (String origin : rejectedOrigins) {
            File dir = tempDir();
            KikenSaitoDeltaStore store = new KikenSaitoDeltaStore(dir);
            writeFile(store.activeSnapshotFile(), baseJson);
            boolean refused = false;
            try {
                store.applyPulledDelta(origin, deltaJson);
            } catch (KikenSaitoDeltaStore.OriginRejectedException e) {
                refused = true;
            }
            check("origin guard refuses '" + origin + "' and leaves snapshot untouched",
                    refused && baseJson.equals(store.readActiveSnapshotJson()));
            deleteTree(dir);
        }

        File dir = tempDir();
        KikenSaitoDeltaStore store = new KikenSaitoDeltaStore(dir);
        writeFile(store.activeSnapshotFile(), baseJson);
        KikenSaitoDeltaApplier.AppliedDelta applied =
                store.applyPulledDelta("https://yataverse.com/kiken-saito/delta-20261216-v1.json", deltaJson);
        String active = store.readActiveSnapshotJson();
        check("store commits verified target atomically",
                expectedTarget.equals(KikenSaitoSnapshot.parseAndVerify(active).snapshotSha256));
        check("store keeps versioned target and delta files",
                store.versionFile(expectedTarget).isFile() && store.deltaFile(applied.deltaSha256).isFile());
        check("store leaves no temp files",
                noTempFiles(new File(dir, "kiken-saito")));
        // Re-applying the same delta to the new active snapshot fails closed (base mismatch), state unchanged
        boolean rejected = false;
        try {
            store.applyLocalDelta(deltaJson);
        } catch (KikenSaitoDeltaApplier.DeltaRejectedException e) {
            rejected = e.failedStep == 2;
        }
        check("store: replay of an applied delta is rejected and active snapshot unchanged",
                rejected && active.equals(store.readActiveSnapshotJson()));
        deleteTree(dir);

        // Pending local delta path used by HostActivity
        File dir2 = tempDir();
        KikenSaitoDeltaStore store2 = new KikenSaitoDeltaStore(dir2);
        writeFile(store2.activeSnapshotFile(), baseJson);
        writeFile(store2.pendingLocalDeltaFile(), deltaJson);
        store2.applyPendingLocalDelta();
        check("pending local delta applied and consumed",
                !store2.pendingLocalDeltaFile().exists()
                        && expectedTarget.equals(KikenSaitoSnapshot.parseAndVerify(store2.readActiveSnapshotJson()).snapshotSha256));
        deleteTree(dir2);
    }

    // ------------------------------------------------------------------ RPZ

    private static void runRpzTests(Map<String, Object> golden, String baseJson, String deltaJson) {
        KikenSaitoDeltaApplier.AppliedDelta applied = KikenSaitoDeltaApplier.apply(baseJson, deltaJson);
        Map<String, Object> sample = copy(golden.get("dohRpzGoldenSample"));
        Map<String, Object> goldenPolicy = copy(sample.get("policy"));
        KikenSaitoRpzPolicy.Compiled rpz = compileGoldenRpz(applied.targetSnapshot, deltaId(golden));

        check("RPZ: policySha256 parity with golden",
                rpz.policySha256.equals(goldenPolicy.get("policySha256")));
        check("RPZ: policy JSON byte parity with golden",
                rpz.policyJson.equals(KikenSaitoJson.stringify(goldenPolicy)));
        check("RPZ: zone text parity with golden", rpz.rpzZoneText.equals(sample.get("rpzZoneText")));
        check("RPZ: zoneSha256 parity with golden", rpz.zoneSha256.equals(sample.get("zoneSha256")));
        check("RPZ: golden policy integrity verifies",
                KikenSaitoRpzPolicy.verifyPolicyIntegrity(KikenSaitoJson.stringify(goldenPolicy)));
        Map<String, Object> tampered = copy(sample.get("policy"));
        tampered.put("ttlSec", Long.valueOf(1));
        check("RPZ: tampered policy integrity fails",
                !KikenSaitoRpzPolicy.verifyPolicyIntegrity(KikenSaitoJson.stringify(tampered)));

        check("RPZ: 33-apex floor list", KikenSaitoRpzPolicy.SHARED_HOSTING_AND_SHORTENER_APEXES.size() == 33);
        check("RPZ: 8 shared-hosting probes excluded",
                Long.valueOf(8).equals(((Map<?, ?>) rpz.policy.get("excludedCounts")).get("sharedHosting")));
        check("RPZ: zero shared-hosting leaks in compiled zone",
                KikenSaitoRpzPolicy.findSharedHostingLeaksInZone(rpz.rpzZoneText, null).isEmpty());
        check("RPZ: leak detector flags a shared-hosting owner",
                !KikenSaitoRpzPolicy.findSharedHostingLeaksInZone("*.evil.github.io CNAME .\nbit.ly CNAME .\n", null).isEmpty());

        check("RPZ evaluate: direct threat domain blocked", rpz.isBlocked("phishing-portal.example.invalid"));
        check("RPZ evaluate: wildcard subdomain blocked", rpz.isBlocked("login.phishing-portal.example.invalid."));
        check("RPZ evaluate: infra cluster blocked", rpz.isBlocked("cluster-phish-node1.example.invalid"));
        check("RPZ evaluate: sanctions indicator blocked", rpz.isBlocked("ofac-sanctioned-front.example.invalid"));
        check("RPZ evaluate: allowlisted official domain not blocked", !rpz.isBlocked("smbc.co.jp"));
        check("RPZ evaluate: unrelated domain not blocked", !rpz.isBlocked("example.org"));
        for (String apex : KikenSaitoRpzPolicy.SHARED_HOSTING_AND_SHORTENER_APEXES) {
            boolean ok = !rpz.isBlocked(apex) && !rpz.isBlocked("evil." + apex) && !rpz.isBlocked("a.b." + apex);
            check("RPZ evaluate: shared-hosting apex and subdomains never blocked: " + apex, ok);
        }

        // Shared hosting submitted as the only threat domains yields zero rules
        KikenSaitoRpzPolicy.CompileInput onlyShared = KikenSaitoRpzPolicy.CompileInput.fromSnapshot(applied.targetSnapshot);
        onlyShared.policyId = "only-shared";
        onlyShared.serialNumber = 1;
        onlyShared.generatedAt = "2026-12-16T01:00:00.000Z";
        for (String apex : KikenSaitoRpzPolicy.SHARED_HOSTING_AND_SHORTENER_APEXES) {
            onlyShared.threatDomains.add(new KikenSaitoRpzPolicy.Indicator(apex, list("urlhaus"), null, null));
            onlyShared.threatDomains.add(new KikenSaitoRpzPolicy.Indicator("phish." + apex, list("urlhaus"), null, null));
        }
        KikenSaitoRpzPolicy.Compiled zero = KikenSaitoRpzPolicy.compile(onlyShared);
        check("RPZ: 66 shared-hosting candidates compile to zero rules",
                zero.ruleCount() == 0 && Long.valueOf(66).equals(((Map<?, ?>) zero.policy.get("excludedCounts")).get("sharedHosting")));

        expectRpzReject("RPZ: jpcert-phishurl-list cannot emit rules", applied.targetSnapshot,
                "jpcert-phishurl-list", "HISTORICAL_CORPUS_FORBIDDEN");
        expectRpzReject("RPZ: opensanctions-cc-by-nc cannot emit rules", applied.targetSnapshot,
                "opensanctions-cc-by-nc", "NON_COMMERCIAL_SANCTIONS_FORBIDDEN");
        for (String feed : KikenSaitoSnapshot.REJECTED_COMMERCIAL_RESTRICTED_FEEDS) {
            if (feed.contains("opensanctions")) continue;
            expectRpzReject("RPZ: restricted feed " + feed + " cannot emit rules", applied.targetSnapshot,
                    feed, "FEED_LICENSE_VIOLATION");
        }
        KikenSaitoRpzPolicy.CompileInput badSanctions = KikenSaitoRpzPolicy.CompileInput.fromSnapshot(applied.targetSnapshot);
        badSanctions.policyId = "bad-sanctions";
        badSanctions.serialNumber = 1;
        badSanctions.govSanctionsDomainIndicators.add(
                new KikenSaitoRpzPolicy.Indicator("front.example.invalid", null, null, "opensanctions"));
        boolean refused = false;
        try {
            KikenSaitoRpzPolicy.compile(badSanctions);
        } catch (KikenSaitoRpzPolicy.RpzRejectedException e) {
            refused = "DISALLOWED_SANCTIONS_SOURCE".equals(e.code);
        }
        check("RPZ: non-primary sanctions source refused", refused);
    }

    // ------------------------------------------------------------------ WebView guard swap

    private static void runGuardSwapTests(String baseJson, String deltaJson, String expectedTarget) {
        KikenSaitoWebViewGuard guard = new KikenSaitoWebViewGuard(KikenSaitoSnapshot.parseAndVerify(baseJson));
        KikenSaitoDeltaApplier.AppliedDelta applied = KikenSaitoDeltaApplier.apply(baseJson, deltaJson);
        guard.swapVerifiedSnapshot(applied);
        check("WebView guard swaps to verified target", expectedTarget.equals(guard.getSnapshot().snapshotSha256));
        boolean rejected = false;
        try {
            guard.swapVerifiedSnapshot(applied);
        } catch (KikenSaitoDeltaApplier.DeltaRejectedException e) {
            rejected = "BASE_SHA256_MISMATCH".equals(e.code);
        }
        check("WebView guard refuses a delta built on a non-active base",
                rejected && expectedTarget.equals(guard.getSnapshot().snapshotSha256));
        KikenSaitoWebViewGuard.NavigationDecision d =
                guard.evaluateNavigation("https://phishing-portal.example.invalid/login", true);
        check("WebView guard still evaluates navigations after swap", d != null && d.hantei != null);
    }

    // ------------------------------------------------------------------ helpers

    static KikenSaitoRpzPolicy.Compiled compileGoldenRpz(KikenSaitoSnapshot target, String deltaId) {
        KikenSaitoRpzPolicy.CompileInput in = KikenSaitoRpzPolicy.CompileInput.fromSnapshot(target);
        in.policyId = "golden-rpz-policy-20261216-v1";
        in.zoneName = "rpz.kiken-saito.awai.network";
        in.serialNumber = 2026121601L;
        in.ttlSec = 300;
        in.rpzAction = "nxdomain";
        in.generatedAt = "2026-12-16T01:00:00.000Z";
        in.deltaId = deltaId;
        in.threatDomains.add(new KikenSaitoRpzPolicy.Indicator("phishing-portal.example.invalid", list("hagezi-tif"), null, null));
        in.threatDomains.add(new KikenSaitoRpzPolicy.Indicator(
                "claim-airdrop-drainer.example.invalid", list("metamask-eth-phishing-detect"), "web3-drainer", null));
        for (String h : new String[] {"evil.github.io", "phish.pages.dev", "spoof.vercel.app", "bad.workers.dev",
                "scam.netlify.app", "docs.google.com", "bit.ly"}) {
            in.threatDomains.add(new KikenSaitoRpzPolicy.Indicator(h, list("urlhaus"), null, null));
        }
        in.threatDomains.add(new KikenSaitoRpzPolicy.Indicator("smbc.co.jp", list("phishing-army"), null, null));
        in.infraClusterDomains.add(new KikenSaitoRpzPolicy.Indicator("cluster-phish-node1.example.invalid", null, null, null));
        in.infraClusterDomains.add(new KikenSaitoRpzPolicy.Indicator("foo.github.io", null, null, null));
        in.govSanctionsDomainIndicators.add(
                new KikenSaitoRpzPolicy.Indicator("ofac-sanctioned-front.example.invalid", null, null, "ofac-sdn"));
        in.trancoAllowlistDomains.add("wikipedia.org");
        in.trancoAllowlistDomains.add("mozilla.org");
        return KikenSaitoRpzPolicy.compile(in);
    }

    private static void expectRpzReject(String name, KikenSaitoSnapshot snap, String feed, String code) {
        KikenSaitoRpzPolicy.CompileInput in = KikenSaitoRpzPolicy.CompileInput.fromSnapshot(snap);
        in.policyId = "neg";
        in.serialNumber = 1;
        in.threatDomains.add(new KikenSaitoRpzPolicy.Indicator("threat.example.invalid", list(feed), null, null));
        boolean ok = false;
        try {
            KikenSaitoRpzPolicy.compile(in);
        } catch (KikenSaitoRpzPolicy.RpzRejectedException e) {
            ok = code.equals(e.code);
        }
        check(name, ok);
    }

    private static String deltaId(Map<String, Object> golden) {
        return (String) ((Map<?, ?>) golden.get("validDelta")).get("deltaId");
    }

    private static List<String> list(String... items) {
        return Arrays.asList(items);
    }

    private static void rehash(Map<String, Object> delta) {
        delta.put("deltaSha256", KikenSaitoDeltaApplier.computeDeltaSha256(delta));
    }

    private static void expectReject(String name, String baseJson, String deltaJson, int step, String code) {
        try {
            KikenSaitoDeltaApplier.apply(baseJson, deltaJson);
            check(name + " (expected rejection, got success)", false);
        } catch (KikenSaitoDeltaApplier.DeltaRejectedException e) {
            boolean ok = e.failedStep == step && code.equals(e.code);
            if (!ok) {
                System.out.println("  got step " + e.failedStep + " code " + e.code + ": " + e.getMessage());
            }
            check(name, ok);
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> copy(Object o) {
        return KikenSaitoJson.parseObject(KikenSaitoJson.stringify(o));
    }

    private static File tempDir() throws Exception {
        return Files.createTempDirectory("kiken-saito-delta-").toFile();
    }

    private static void writeFile(File f, String content) throws Exception {
        f.getParentFile().mkdirs();
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(content.getBytes(StandardCharsets.UTF_8));
        } finally {
            out.close();
        }
    }

    private static boolean noTempFiles(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return true;
        for (File f : files) {
            if (f.getName().contains(".tmp-")) return false;
            if (f.isDirectory() && !noTempFiles(f)) return false;
        }
        return true;
    }

    private static void deleteTree(File f) {
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) deleteTree(c);
        }
        f.delete();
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
}
