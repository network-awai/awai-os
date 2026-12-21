package network.awai.platform;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Comprehensive JVM unit, negative, zero-egress, and golden-contract parity test suite for
 * Awai OS WebView 157 Kiken-Saito Guard (AWAI-4447 / ADR-0018).
 *
 * <p>Usage:
 * <pre>
 *   java -cp &lt;classes&gt; network.awai.platform.KikenSaitoGuardTest &lt;golden-snapshot-v1.json&gt;
 *   java -cp &lt;classes&gt; network.awai.platform.KikenSaitoGuardTest &lt;golden-snapshot-v1.json&gt; --dump-parity-json
 *   java -cp &lt;classes&gt; network.awai.platform.KikenSaitoGuardTest &lt;golden-snapshot-v1.json&gt; --render-interstitial &lt;url&gt; &lt;out.html&gt;
 * </pre>
 */
public final class KikenSaitoGuardTest {
    private static final String EXPECTED_GOLDEN_SHA256 =
            "37db1ad6301812f4aaf7576e6ea8e5b9d9dd8266cb344ee3b781fbb1a9be8d82";
    private static final String FIXED_NOW = "2026-12-15T02:00:00.000Z";

    private static int passed = 0;

    public static void main(String[] args) throws Exception {
        if (args.length < 1) {
            throw new IllegalArgumentException("Expected path to golden-snapshot-v1.json");
        }
        File goldenFile = new File(args[0]);
        String goldenJson = new String(Files.readAllBytes(goldenFile.toPath()), StandardCharsets.UTF_8);

        if (args.length >= 2 && "--dump-parity-json".equals(args[1])) {
            KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);
            dumpParityJson(snap);
            return;
        }

        if (args.length >= 4 && "--render-interstitial".equals(args[1])) {
            KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);
            KikenSaitoWebViewGuard guard = new KikenSaitoWebViewGuard(snap);
            KikenSaitoWebViewGuard.NavigationDecision nav = guard.evaluateNavigation(args[2], true, FIXED_NOW);
            if (!nav.shouldCancelNavigation() || nav.interstitialHtml == null) {
                throw new AssertionError("Expected interstitial for URL: " + args[2]);
            }
            try (FileOutputStream out = new FileOutputStream(new File(args[3]))) {
                out.write(nav.interstitialHtml.getBytes(StandardCharsets.UTF_8));
            }
            return;
        }

        testGoldenIntegrityAndFilesDirLoader(goldenJson);
        testTamperedAndCorruptedSnapshotsFailClosed(goldenJson);
        testCommercialFeedLicensePolicyFailClosed(goldenJson);
        testSharedHostingPrecision(goldenJson);
        testJapanBrandHeuristicsAndOfficialAllowlist(goldenJson);
        testWeb3DrainerListAndHeuristics(goldenJson);
        testMainFrameInterstitialConfirmationPolicyAndGoKenchi(goldenJson);
        testSubresource403Blocking(goldenJson);
        testXssEscapingInInterstitial(goldenJson);

        System.out.println("KikenSaitoGuardTest PASSED (" + passed + " assertions)");
    }

    private static void dumpParityJson(KikenSaitoSnapshot snap) {
        String[] urls = new String[]{
                "https://evil.github.io/phish",
                "https://evil.github.io/phish/",
                "https://EVIL.GITHUB.IO:443//phish/#frag",
                "https://good.github.io",
                "https://docs.google.com/forms/d/e/fake-phish-form/viewform",
                "https://example.org/path/?b=2&a=1&c=hello+world#section",
                "http://example.org:80/a//b/",
                "https://p\u0430ypay.jp/login",
                "https://www.smbc.co.jp/kojin/",
                "https://smbc.co.jp.verify-login.top/account",
                "https://rakutem.jp/campaign",
                "https://claim-airdrop-drainer.example.invalid/connect",
                "https://metamask-bonus-airdrop.example.org/claim",
                "https://historical-jpcert-only.example.invalid/smbc/old-campaign"
        };
        List<Object> rows = new ArrayList<Object>();
        for (int i = 0; i < urls.length; i++) {
            KikenSaitoHantei.CanonicalizedUrl c = KikenSaitoHantei.canonicalizeUrl(urls[i], snap.confusableMap);
            KikenSaitoHantei.HanteiResult r = KikenSaitoHantei.evaluateUrl(urls[i], snap, FIXED_NOW);
            Map<String, Object> item = new LinkedHashMap<String, Object>();
            item.put("rawUrl", urls[i]);
            item.put("canonicalUrl", c.canonicalUrl);
            item.put("asciiHost", c.asciiHost);
            item.put("unicodeHost", c.unicodeHost);
            item.put("etldPlusOne", c.etldPlusOne);
            item.put("hostSkeleton", c.hostSkeleton);
            item.put("canonicalUrlHashPrefix", c.canonicalUrlHashPrefix);
            item.put("hostHashPrefix", c.hostHashPrefix);
            item.put("etldPlusOneHashPrefix", c.etldPlusOneHashPrefix);
            item.put("riskTier", r.riskTier.wireValue);
            item.put("confirmationMode", r.confirmationMode.wireValue);
            item.put("threatCategory", r.threatCategory);
            item.put("allowlisted", Boolean.valueOf(r.allowlisted));
            item.put("sharedHostingMode", Boolean.valueOf(r.sharedHostingMode));
            item.put("matchedFeeds", new ArrayList<Object>(r.matchedFeeds));
            rows.add(item);
        }
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("snapshotSha256", snap.snapshotSha256);
        out.put("vectors", rows);
        System.out.println(KikenSaitoJson.stringify(out));
    }

    private static void testGoldenIntegrityAndFilesDirLoader(String goldenJson) throws Exception {
        File tmpFilesDir = Files.createTempDirectory("kiken-saito-filesdir-").toFile();
        try {
            File target = KikenSaitoSnapshot.resolveSnapshotFile(tmpFilesDir);
            assertTrue("snapshot path ends with kiken-saito/snapshot-v1.json",
                    target.getPath().replace('\\', '/').endsWith("kiken-saito/snapshot-v1.json"));
            assertTrue("mkdirs for kiken-saito dir", target.getParentFile().mkdirs());
            Files.write(target.toPath(), goldenJson.getBytes(StandardCharsets.UTF_8));

            KikenSaitoSnapshot snap = KikenSaitoSnapshot.loadFromFilesDir(tmpFilesDir);
            assertEquals("golden snapshotSha256 parity", EXPECTED_GOLDEN_SHA256, snap.snapshotSha256);
            assertEquals("schemaVersion", "kiken-saito-snapshot/v1", snap.schemaVersion);
            assertEquals("deploymentMode", "commercial", snap.deploymentMode);
            assertEquals("hashPrefixBits", Integer.valueOf(64), Integer.valueOf(snap.hashPrefixBits));
            assertTrue("sharedHostingApexes >= 33", snap.sharedHostingApexes.size() >= 33);
            assertTrue("historicalBrandCorpus directLiveBlockDisabled",
                    snap.historicalBrandCorpus != null && snap.historicalBrandCorpus.directLiveBlockDisabled);
        } finally {
            deleteRecursive(tmpFilesDir);
        }
    }

    private static void testTamperedAndCorruptedSnapshotsFailClosed(String goldenJson) {
        // 1. Tamper snapshotId while keeping old snapshotSha256
        String tamperedPayload = goldenJson.replace(
                "kiken-saito-snap-2026-12-15-v1",
                "kiken-saito-snap-TAMPERED-v1");
        assertThrowsValidationCode(
                "tampered payload fails closed",
                "SNAPSHOT_SHA256_MISMATCH",
                new Runnable() {
                    @Override public void run() { KikenSaitoSnapshot.parseAndVerify(tamperedPayload); }
                });

        // 2. Tamper single hex char in snapshotSha256
        String tamperedHash = goldenJson.replace(
                EXPECTED_GOLDEN_SHA256,
                "0" + EXPECTED_GOLDEN_SHA256.substring(1));
        assertThrowsValidationCode(
                "tampered hash fails closed",
                "SNAPSHOT_SHA256_MISMATCH",
                new Runnable() {
                    @Override public void run() { KikenSaitoSnapshot.parseAndVerify(tamperedHash); }
                });

        // 3. Corrupted/truncated JSON
        assertThrowsValidationCode(
                "corrupted JSON fails closed",
                "SNAPSHOT_JSON_INVALID",
                new Runnable() {
                    @Override public void run() { KikenSaitoSnapshot.parseAndVerify("{broken"); }
                });

        // 4. Unknown root property (additionalProperties: false)
        Map<String, Object> extraObj = KikenSaitoJson.parseObject(goldenJson);
        extraObj.put("unexpectedField", "injected");
        final String extraJson = rehashSnapshot(extraObj);
        assertThrowsValidationCode(
                "unknown property fails closed",
                "SNAPSHOT_SCHEMA_UNKNOWN_KEY",
                new Runnable() {
                    @Override public void run() { KikenSaitoSnapshot.parseAndVerify(extraJson); }
                });
    }

    @SuppressWarnings("unchecked")
    private static void testCommercialFeedLicensePolicyFailClosed(String goldenJson) {
        String[] rejectedFeeds = new String[]{
                "google-safe-browsing",
                "openphish-community",
                "spamhaus-dbl"
        };
        for (int i = 0; i < rejectedFeeds.length; i++) {
            final String badFeed = rejectedFeeds[i];
            Map<String, Object> root = KikenSaitoJson.parseObject(goldenJson);
            List<Object> active = (List<Object>) root.get("activeFeeds");
            active.add(badFeed);
            final String badJson = rehashSnapshot(root);
            assertThrowsValidationCode(
                    "commercial mode rejects " + badFeed,
                    "FEED_NON_COMMERCIAL_REJECTED",
                    new Runnable() {
                        @Override public void run() { KikenSaitoSnapshot.parseAndVerify(badJson); }
                    });
        }

        // jpcert-phishurl-list MUST NEVER appear in direct live block hash entries
        Map<String, Object> jpcertRoot = KikenSaitoJson.parseObject(goldenJson);
        List<Object> urlEntries = (List<Object>) jpcertRoot.get("urlHashPrefixes");
        Map<String, Object> badEntry = new LinkedHashMap<String, Object>();
        badEntry.put("hashPrefix", "0123456789abcdef");
        badEntry.put("feeds", Arrays.<Object>asList("jpcert-phishurl-list"));
        badEntry.put("category", "jp-brand-impersonation");
        urlEntries.add(badEntry);
        final String jpcertDirectJson = rehashSnapshot(jpcertRoot);
        assertThrowsValidationCode(
                "jpcert-phishurl-list direct block rejected",
                "FEED_HISTORICAL_DIRECT_BLOCK_FORBIDDEN",
                new Runnable() {
                    @Override public void run() { KikenSaitoSnapshot.parseAndVerify(jpcertDirectJson); }
                });

        // google-web-risk paid extension slot disabled by default (requiresPaidContract + credentialCard)
        Map<String, Object> paidRoot = KikenSaitoJson.parseObject(goldenJson);
        ((List<Object>) paidRoot.get("activeFeeds")).add("google-web-risk");
        final String paidJson = rehashSnapshot(paidRoot);
        assertThrowsValidationCode(
                "google-web-risk disabled by default without paid contract",
                "FEED_PAID_CONTRACT_REQUIRED",
                new Runnable() {
                    @Override public void run() { KikenSaitoSnapshot.parseAndVerify(paidJson); }
                });
        assertThrowsValidationCode(
                "google-web-risk requires ADR-0093 credential card even with paid contract",
                "FEED_CREDENTIAL_CARD_REQUIRED",
                new Runnable() {
                    @Override public void run() {
                        KikenSaitoSnapshot.parseAndVerify(
                                paidJson,
                                new KikenSaitoSnapshot.LicenseAdmissionOptions("commercial", true, null));
                    }
                });
        KikenSaitoSnapshot admittedPaid = KikenSaitoSnapshot.parseAndVerify(
                paidJson,
                new KikenSaitoSnapshot.LicenseAdmissionOptions(
                        "commercial", true, "kagi://cloud/google-web-risk-prod"));
        assertTrue("google-web-risk admitted only with explicit paid contract + credential card",
                admittedPaid.activeFeeds.contains("google-web-risk"));

        // Unknown feed fails closed
        Map<String, Object> unknownRoot = KikenSaitoJson.parseObject(goldenJson);
        ((List<Object>) unknownRoot.get("activeFeeds")).add("unreviewed-feed");
        final String unknownJson = rehashSnapshot(unknownRoot);
        assertThrowsValidationCode(
                "unknown feed fails closed",
                "FEED_UNKNOWN_FAIL_CLOSED",
                new Runnable() {
                    @Override public void run() { KikenSaitoSnapshot.parseAndVerify(unknownJson); }
                });

        // AWAI-4497 real-device bootstrap: feeds referenced by the live base snapshot are
        // commercial-safe-free in cloud-itonami/itonami kiken-saito-feed-policy.ts.
        final KikenSaitoSnapshot.LicenseAdmissionOptions commercialOpts =
                new KikenSaitoSnapshot.LicenseAdmissionOptions("commercial", false, null);
        String[] liveBaseFeeds = {
                "caa-ccj-fake-shop", "echap-stalkerware", "exodus-privacy", "fsa-jp-unregistered"};
        for (String feedId : liveBaseFeeds) {
            KikenSaitoSnapshot.enforceFeedLicense(feedId, "commercial", commercialOpts);
            assertTrue(feedId + " is in COMMERCIAL_SAFE_FREE_FEEDS",
                    KikenSaitoSnapshot.COMMERCIAL_SAFE_FREE_FEEDS.contains(feedId));
        }
        assertThrowsValidationCode(
                "unknown feed still fails closed via enforceFeedLicense",
                "FEED_UNKNOWN_FAIL_CLOSED",
                new Runnable() {
                    @Override public void run() {
                        KikenSaitoSnapshot.enforceFeedLicense(
                                "unreviewed-feed", "commercial", commercialOpts);
                    }
                });
    }

    private static void testSharedHostingPrecision(String goldenJson) {
        KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);

        KikenSaitoHantei.HanteiResult evil = KikenSaitoHantei.evaluateUrl(
                "https://evil.github.io/phish", snap, FIXED_NOW);
        assertEquals("evil.github.io/phish riskTier", KikenSaitoHantei.RiskTier.CRITICAL, evil.riskTier);
        assertTrue("evil.github.io/phish sharedHostingMode", evil.sharedHostingMode);
        assertEquals("evil.github.io/phish confirmationMode",
                KikenSaitoHantei.ConfirmationMode.DOUBLE_CONFIRM_INTERSTITIAL, evil.confirmationMode);
        assertTrue("evil.github.io/phish matched urlhaus", evil.matchedFeeds.contains("urlhaus"));

        KikenSaitoHantei.HanteiResult evilTrailing = KikenSaitoHantei.evaluateUrl(
                "https://evil.github.io/phish/", snap, FIXED_NOW);
        assertEquals("evil.github.io/phish/ normalized parity",
                KikenSaitoHantei.RiskTier.CRITICAL, evilTrailing.riskTier);

        KikenSaitoHantei.HanteiResult goodSub = KikenSaitoHantei.evaluateUrl(
                "https://good.github.io", snap, FIXED_NOW);
        assertEquals("good.github.io safe", KikenSaitoHantei.RiskTier.SAFE, goodSub.riskTier);
        assertTrue("good.github.io sharedHostingMode", goodSub.sharedHostingMode);
        assertTrue("good.github.io warningPayload null", goodSub.warningPayload == null);

        KikenSaitoHantei.HanteiResult apex = KikenSaitoHantei.evaluateUrl(
                "https://github.io", snap, FIXED_NOW);
        assertEquals("github.io apex safe", KikenSaitoHantei.RiskTier.SAFE, apex.riskTier);

        KikenSaitoHantei.HanteiResult badForm = KikenSaitoHantei.evaluateUrl(
                "https://docs.google.com/forms/d/e/fake-phish-form/viewform", snap, FIXED_NOW);
        assertEquals("bad Google Form flagged", KikenSaitoHantei.RiskTier.CRITICAL, badForm.riskTier);
        assertTrue("bad Google Form matched phishstats", badForm.matchedFeeds.contains("phishstats"));

        KikenSaitoHantei.HanteiResult goodDoc = KikenSaitoHantei.evaluateUrl(
                "https://docs.google.com/document/d/safe-doc-123", snap, FIXED_NOW);
        assertEquals("safe Google Doc passes", KikenSaitoHantei.RiskTier.SAFE, goodDoc.riskTier);

        // Historical jpcert URL must NOT trigger direct live URL block
        KikenSaitoHantei.HanteiResult jpcertOnly = KikenSaitoHantei.evaluateUrl(
                "https://historical-jpcert-only.example.invalid/smbc/old-campaign", snap, FIXED_NOW);
        assertTrue("jpcert-phishurl-list never in matchedFeeds",
                !jpcertOnly.matchedFeeds.contains("jpcert-phishurl-list"));
    }

    private static void testJapanBrandHeuristicsAndOfficialAllowlist(String goldenJson) {
        KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);

        // Cyrillic 'а' (U+0430) homograph in pаypay.jp
        KikenSaitoHantei.HanteiResult homograph = KikenSaitoHantei.evaluateUrl(
                "https://p\u0430ypay.jp/login", snap, FIXED_NOW);
        assertEquals("IDN homograph critical", KikenSaitoHantei.RiskTier.CRITICAL, homograph.riskTier);
        assertEquals("IDN homograph category", "jp-brand-impersonation", homograph.threatCategory);
        assertTrue("IDN homograph punycode decoded", homograph.canonicalHost.startsWith("xn--"));
        assertTrue("IDN homograph signal code", hasSignalCode(homograph, "JP_BRAND_IDN_HOMOGRAPH:paypay"));

        // Direct Punycode input
        KikenSaitoHantei.HanteiResult punyDirect = KikenSaitoHantei.evaluateUrl(
                "https://" + homograph.canonicalHost + "/login", snap, FIXED_NOW);
        assertEquals("direct Punycode critical", KikenSaitoHantei.RiskTier.CRITICAL, punyDirect.riskTier);
        assertTrue("direct Punycode signal", hasSignalCode(punyDirect, "JP_BRAND_IDN_HOMOGRAPH:paypay"));

        // Brand keyword + lure/TLD/subdomain spoofing
        KikenSaitoHantei.HanteiResult smbcSpoof = KikenSaitoHantei.evaluateUrl(
                "https://smbc.co.jp.verify-login.top/account", snap, FIXED_NOW);
        assertEquals("SMBC spoof warning", KikenSaitoHantei.RiskTier.WARNING, smbcSpoof.riskTier);
        assertEquals("SMBC spoof double-confirm",
                KikenSaitoHantei.ConfirmationMode.DOUBLE_CONFIRM_INTERSTITIAL, smbcSpoof.confirmationMode);

        // Brand keyword on 2-label non-official domain without lure/suspicious TLD -> caution -> single-warn
        KikenSaitoHantei.HanteiResult cautionSite = KikenSaitoHantei.evaluateUrl(
                "https://rakuten-blog.org/news", snap, FIXED_NOW);
        assertEquals("caution tier", KikenSaitoHantei.RiskTier.CAUTION, cautionSite.riskTier);
        assertEquals("caution maps to single-warn",
                KikenSaitoHantei.ConfirmationMode.SINGLE_WARN, cautionSite.confirmationMode);

        // 1-char edit-distance typosquatting
        KikenSaitoHantei.HanteiResult typo = KikenSaitoHantei.evaluateUrl(
                "https://rakutem.jp/campaign", snap, FIXED_NOW);
        assertEquals("typosquat warning", KikenSaitoHantei.RiskTier.WARNING, typo.riskTier);
        assertTrue("typosquat signal", hasSignalCode(typo, "JP_BRAND_TYPOSQUAT:rakuten"));

        // Verified official Japanese & Awai domains pass via Step 1 allowlist
        String[] officialUrls = new String[]{
                "https://www.smbc.co.jp/kojin/",
                "https://direct.bk.mufg.jp/ib/dfw/APL/bnkib/login",
                "https://www.mizuhobank.co.jp/",
                "https://paypay.ne.jp/",
                "https://www.rakuten-card.co.jp/",
                "https://www.docomo.ne.jp/",
                "https://www.kuronekoyamato.co.jp/",
                "https://myna.go.jp/",
                "https://www.e-tax.nta.go.jp/",
                "https://awai.network/"
        };
        for (int i = 0; i < officialUrls.length; i++) {
            KikenSaitoHantei.HanteiResult res = KikenSaitoHantei.evaluateUrl(officialUrls[i], snap, FIXED_NOW);
            assertEquals("official URL safe: " + officialUrls[i], KikenSaitoHantei.RiskTier.SAFE, res.riskTier);
            assertTrue("official URL allowlisted: " + officialUrls[i], res.allowlisted);
            assertEquals("official URL allow mode: " + officialUrls[i],
                    KikenSaitoHantei.ConfirmationMode.ALLOW, res.confirmationMode);
        }
    }

    private static void testWeb3DrainerListAndHeuristics(String goldenJson) {
        KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);

        KikenSaitoHantei.HanteiResult blocklisted = KikenSaitoHantei.evaluateUrl(
                "https://claim-airdrop-drainer.example.invalid/connect", snap, FIXED_NOW);
        assertEquals("Web3 drainer critical", KikenSaitoHantei.RiskTier.CRITICAL, blocklisted.riskTier);
        assertEquals("Web3 drainer category", "web3-drainer", blocklisted.threatCategory);
        assertTrue("Web3 drainer matched metamask feed",
                blocklisted.matchedFeeds.contains("metamask-eth-phishing-detect"));

        KikenSaitoHantei.HanteiResult heuristicDrainer = KikenSaitoHantei.evaluateUrl(
                "https://metamask-bonus-airdrop.example.org/claim", snap, FIXED_NOW);
        assertEquals("Web3 heuristic critical", KikenSaitoHantei.RiskTier.CRITICAL, heuristicDrainer.riskTier);
        assertTrue("Web3 heuristic code", hasSignalCode(heuristicDrainer, "WEB3_WALLET_DRAINER_HEURISTIC"));

        KikenSaitoHantei.HanteiResult officialMetaMask = KikenSaitoHantei.evaluateUrl(
                "https://metamask.io/download/", snap, FIXED_NOW);
        assertEquals("official metamask.io safe", KikenSaitoHantei.RiskTier.SAFE, officialMetaMask.riskTier);
        assertTrue("official metamask.io allowlisted", officialMetaMask.allowlisted);
    }

    private static void testMainFrameInterstitialConfirmationPolicyAndGoKenchi(String goldenJson) {
        KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);
        KikenSaitoWebViewGuard guard = new KikenSaitoWebViewGuard(snap);

        // Safe navigation allowed
        KikenSaitoWebViewGuard.NavigationDecision safeNav =
                guard.evaluateNavigation("https://www.smbc.co.jp/", true, FIXED_NOW);
        assertTrue("safe navigation allowed", !safeNav.shouldCancelNavigation());
        assertTrue("safe navigation has no interstitial", safeNav.interstitialHtml == null);

        // Risky main-frame navigation cancelled & local Japanese interstitial rendered
        KikenSaitoWebViewGuard.NavigationDecision nav =
                guard.evaluateNavigation("https://evil.github.io/phish", true, FIXED_NOW);
        assertTrue("risky main-frame navigation cancelled", nav.shouldCancelNavigation());
        assertTrue("interstitial HTML present", nav.interstitialHtml != null);
        assertTrue("interstitial data URI uses data: scheme",
                nav.interstitialDataUri != null && nav.interstitialDataUri.startsWith("data:text/html;charset=utf-8;base64,"));
        assertTrue("non-defamatory headline present",
                nav.interstitialHtml.contains("フィッシングまたはリスクサイトとして報告・検知されています"));
        assertTrue("primary CTA present", nav.interstitialHtml.contains("安全な画面に戻る"));
        assertTrue("details CTA present", nav.interstitialHtml.contains("詳細を表示"));
        assertTrue("gokenchi CTA present", nav.interstitialHtml.contains("誤検知を報告"));
        assertTrue("override CTA present", nav.interstitialHtml.contains("リスクを理解したうえで続行"));
        assertTrue("snapshot freshness timestamp present", nav.interstitialHtml.contains("2026-12-15T01:00:00.000Z"));
        assertTrue("matched feed attribution present", nav.interstitialHtml.contains("urlhaus"));
        assertTrue("strict zero-egress CSP present", nav.interstitialHtml.contains("default-src &#39;none&#39;"));
        assertTrue("zero external script/link tags in interstitial",
                !nav.interstitialHtml.contains("<script src=") && !nav.interstitialHtml.contains("<link "));

        // ConfirmationPolicy fail-closed: override without double-confirm checkbox rejected!
        KikenSaitoHantei.KeikokuReceiptResult denied =
                guard.authorizeProceedOverride(nav.hantei.hanteiId, false, FIXED_NOW);
        assertTrue("override without doubleConfirm rejected", !denied.ok);
        assertEquals("override rejection code", "DOUBLE_CONFIRM_REQUIRED", denied.code);

        // GoKenchiHoukoku: secret pattern fails closed (ADR-0093)
        KikenSaitoHantei.GoKenchiHoukokuReceipt secretFp = guard.reportGoKenchi(
                nav.hantei.hanteiId,
                "Bearer ghp_123456789012345678901234567890123456",
                "",
                FIXED_NOW);
        assertTrue("ADR-0093 secret rejected in GoKenchiHoukoku", !secretFp.ok);
        assertEquals("ADR-0093 rejection code", "ADR0093_SECRET_REJECTED", secretFp.code);

        // GoKenchiHoukoku: valid false-positive report recorded locally without raw URL egress
        KikenSaitoHantei.GoKenchiHoukokuReceipt validFp = guard.reportGoKenchi(
                nav.hantei.hanteiId,
                "正規プロジェクトのドキュメントです",
                "",
                FIXED_NOW);
        assertTrue("valid GoKenchiHoukoku accepted", validFp.ok);
        assertEquals("GoKenchiHoukoku status", "uketsuke-zumi", validFp.shoriJotai);
        assertTrue("GoKenchiHoukoku zero raw URL egress", !validFp.rawUrlEgressIncluded);
        assertEquals("GoKenchiHoukoku host", "evil.github.io", validFp.taishoHost);
        assertEquals("GoKenchiHoukoku count", Integer.valueOf(1), Integer.valueOf(guard.getGoKenchiReceipts().size()));

        // ConfirmationPolicy override WITH double-confirm succeeds and authorizes one-shot load
        KikenSaitoHantei.KeikokuReceiptResult allowed =
                guard.authorizeProceedOverride(nav.hantei.hanteiId, true, FIXED_NOW);
        assertTrue("override with doubleConfirm accepted", allowed.ok);
        KikenSaitoWebViewGuard.NavigationDecision afterConfirm =
                guard.evaluateNavigation("https://evil.github.io/phish", true, FIXED_NOW);
        assertTrue("one-shot confirmed override allows load", !afterConfirm.shouldCancelNavigation());

        // Subsequent navigation re-arms guard
        KikenSaitoWebViewGuard.NavigationDecision rearmed =
                guard.evaluateNavigation("https://evil.github.io/phish", true, FIXED_NOW);
        assertTrue("guard re-armed after one-shot override", rearmed.shouldCancelNavigation());
        KikenSaitoHantei.KeikokuReceiptResult returned =
                guard.recordReturnSafe(rearmed.hantei.hanteiId, FIXED_NOW);
        assertTrue("returnSafe receipt recorded", returned.ok);
    }

    private static void testSubresource403Blocking(String goldenJson) {
        KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);
        KikenSaitoWebViewGuard guard = new KikenSaitoWebViewGuard(snap);

        // Critical subresource -> empty 403 without network egress
        KikenSaitoWebViewGuard.SubresourceDecision blocked = guard.evaluateSubresource(
                "https://claim-airdrop-drainer.example.invalid/drainer.js", false, FIXED_NOW);
        assertTrue("critical subresource blocked with 403", blocked.shouldReturn403());
        assertEquals("403 status code", Integer.valueOf(403), Integer.valueOf(blocked.statusCode));

        // Main-frame request passed to shouldInterceptRequest does NOT return 403 subresource block
        KikenSaitoWebViewGuard.SubresourceDecision mainFrameSub = guard.evaluateSubresource(
                "https://claim-airdrop-drainer.example.invalid/connect", true, FIXED_NOW);
        assertTrue("main frame not treated as subresource 403", !mainFrameSub.shouldReturn403());

        // Non-critical warning subresource allowed (contract specifies riskTier == critical)
        KikenSaitoWebViewGuard.SubresourceDecision warningSub = guard.evaluateSubresource(
                "https://smbc.co.jp.verify-login.top/banner.png", false, FIXED_NOW);
        assertTrue("non-critical subresource not 403-blocked", !warningSub.shouldReturn403());

        // Safe subresource allowed
        KikenSaitoWebViewGuard.SubresourceDecision safeSub = guard.evaluateSubresource(
                "https://www.smbc.co.jp/app.js", false, FIXED_NOW);
        assertTrue("safe subresource allowed", !safeSub.shouldReturn403());
    }

    private static void testXssEscapingInInterstitial(String goldenJson) {
        KikenSaitoSnapshot snap = KikenSaitoSnapshot.parseAndVerify(goldenJson);
        KikenSaitoWebViewGuard guard = new KikenSaitoWebViewGuard(snap);
        KikenSaitoWebViewGuard.NavigationDecision nav = guard.evaluateNavigation(
                "https://metamask-bonus-airdrop.example.org/claim?x=%3Cscript%3Ealert(1)%3C/script%3E",
                true,
                FIXED_NOW);
        assertTrue("XSS test URL triggers interstitial", nav.shouldCancelNavigation());
        assertTrue("no unescaped script injection in interstitial",
                !nav.interstitialHtml.contains("<script>alert(1)</script>"));
    }

    private static String rehashSnapshot(Map<String, Object> root) {
        Map<String, Object> withoutHash = new LinkedHashMap<String, Object>();
        for (Map.Entry<String, Object> e : root.entrySet()) {
            if (!"snapshotSha256".equals(e.getKey())) {
                withoutHash.put(e.getKey(), e.getValue());
            }
        }
        String sha = KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(withoutHash));
        withoutHash.put("snapshotSha256", sha);
        return KikenSaitoJson.stringify(withoutHash);
    }

    private static boolean hasSignalCode(KikenSaitoHantei.HanteiResult r, String code) {
        for (int i = 0; i < r.signals.size(); i++) {
            if (code.equals(r.signals.get(i).code)) return true;
        }
        return false;
    }

    private static void assertThrowsValidationCode(String label, String expectedCode, Runnable action) {
        try {
            action.run();
        } catch (KikenSaitoSnapshot.SnapshotValidationException ex) {
            assertEquals(label + " error code", expectedCode, ex.code);
            return;
        }
        throw new AssertionError("Expected SnapshotValidationException(" + expectedCode + ") for: " + label);
    }

    private static void assertTrue(String label, boolean cond) {
        if (!cond) throw new AssertionError("Assertion failed: " + label);
        passed++;
    }

    private static void assertEquals(String label, Object expected, Object actual) {
        if (expected == null ? actual != null : !expected.equals(actual)) {
            throw new AssertionError("Assertion failed (" + label + "): expected=" + expected + " actual=" + actual);
        }
        passed++;
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        File[] children = f.listFiles();
        if (children != null) {
            for (int i = 0; i < children.length; i++) deleteRecursive(children[i]);
        }
        f.delete();
    }
}
