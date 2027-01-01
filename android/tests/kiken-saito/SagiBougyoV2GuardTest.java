package network.awai.platform;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Pure-JDK Java 8 unit, negative, SSRF, zero-PII, license-governance, timeout-fallback,
 * and 6-domain evaluation test suite for Awai OS Phase 2B
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 */
public final class SagiBougyoV2GuardTest {
    private static final String FIXED_NOW = "2026-12-15T06:30:00.000Z";

    private static void check(boolean cond, String message) {
        if (!cond) {
            throw new AssertionError("FAIL: " + message);
        }
    }

    private static void checkEq(Object expected, Object actual, String message) {
        if (expected == null ? actual != null : !expected.equals(actual)) {
            throw new AssertionError("FAIL: " + message + " (expected=" + expected + ", actual=" + actual + ")");
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length < 1) {
            throw new IllegalArgumentException("Usage: SagiBougyoV2GuardTest <golden-snapshot-v1.json> [--dump-parity-json]");
        }
        String goldenJson = new String(Files.readAllBytes(Paths.get(args[0])), StandardCharsets.UTF_8);
        KikenSaitoSnapshot snapshot = KikenSaitoSnapshot.parseAndVerify(goldenJson);
        boolean dumpParity = args.length >= 2 && "--dump-parity-json".equals(args[1]);

        if (dumpParity) {
            dumpParityJson(snapshot);
            return;
        }

        testSsrfFailClosed();
        testPrivateHosts(Paths.get(args[0]).toAbsolutePath().getParent()
                .resolve("../../../packages/awai-private-host/private-hosts.json"));
        testZeroPiiAndSecretRejection();
        testLocalOnlyZeroOutboundAndTimeoutFallback();
        testLicenseGovernanceAllFeeds();
        testMeiwakuDenwaDomain(snapshot);
        testMeiwakuSmsDomain(snapshot);
        testNiseApuriDomain(snapshot);
        testNiseKoukokuAndCaaFsaAntiSpoof(snapshot);
        testNiseAkauntoDomain(snapshot);
        testMeiwakuMailDomain(snapshot);
        testUnifiedUiInterstitialAndReceiptDrawer();

        System.out.println("SagiBougyoV2GuardTest: ALL CHECKS PASSED");
    }

    /** The guard compares hashes: it has to answer as the two former name comparisons did, for every form of a host. */
    private static void testExcludedHosts() {
        java.util.regex.Pattern contacted = java.util.regex.Pattern.compile("(?i)(?:^|\\.)gftd(?:\\.|$)");
        String[] labels = {"gftd", "GFTD", "Gftd", "gftdx", "xgftd", "gftd-a", "a-gftd", "gft", "ftdg", "gfte", "awai", "co", "jp", "example", "invalid", "\u0261ftd"};
        int excluded = 0, total = 0;
        for (String a : labels) for (String b : labels) for (String c : labels) for (String end : new String[] {"", ".", ".."}) {
            for (String host : new String[] {a + end, a + "." + b + end, a + "." + b + "." + c + end}) {
                total++;
                boolean before = contacted.matcher(host).find();
                if (before) excluded++;
                check(ExcludedHosts.contains(host, 0) == before, "same answer for " + host);
                if (!host.matches("[A-Za-z0-9.-]+")) continue;
                check("SSRF_EXCLUDED_DOMAIN".equals(SagiBougyoGaibuShokai.validateSsrfSafeHttpsUrl("https://" + host + "/v1").code)
                        == (before && !host.contains("..")) || host.endsWith(".."), "same refusal for " + host);
                String plain = host.toLowerCase(java.util.Locale.ROOT).replaceFirst("\\.+$", "");
                boolean listed = !plain.equals("gftd") && !plain.endsWith(".gftd") && !plain.contains(".gftd.")
                        && !plain.endsWith(".invalid") && plain.indexOf('.') > 0
                        || plain.endsWith(".example.invalid");
                check((KikenSaitoRpzPolicy.normalizeCandidateHost(host) != null) == listed, "same list entry for " + host);
            }
        }
        check(excluded > 1000 && total - excluded > 1000, "both answers occur: " + excluded + " of " + total);
        check(!ExcludedHosts.contains("mygftd.example.jp", 0) && !ExcludedHosts.contains("gftd-news.example.jp", 0), "a name that only contains the word stays open");
    }

    /** The address check answers as packages/awai-private-host/private-host.mts does, on the same list of hosts. */
    private static void testPrivateHosts(java.nio.file.Path list) throws IOException {
        Map<?, ?> hosts = (Map<?, ?>) KikenSaitoJson.parse(new String(Files.readAllBytes(list), StandardCharsets.UTF_8));
        int asked = 0;
        for (String kind : new String[] {"private", "translated", "public"}) {
            for (Object host : (List<?>) hosts.get(kind)) {
                boolean ok = SagiBougyoGaibuShokai.validateSsrfSafeHttpsUrl("https://" + host + "/v1").ok;
                check(ok == "public".equals(kind), kind + " host " + host);
                asked++;
            }
        }
        check(asked == 50, "the whole list is asked: " + asked);
    }

    private static void testSsrfFailClosed() {
        String[] blockedUrls = new String[] {
                "http://mb-api.abuse.ch/api/v1/",
                "https://127.0.0.1/api",
                "https://169.254.169.254/latest/meta-data/",
                "https://10.0.0.1/internal",
                "https://172.16.0.1/internal",
                "https://192.168.1.1/router",
                "https://100.64.0.1/cgnat",
                "https://0.0.0.0/",
                "https://[::1]/",
                "https://[fe80::1]/",
                "https://[fc00::1]/",
                "https://[::ffff:127.0.0.1]/",
                "https://localhost/admin",
                "https://api.gftd.co.jp/v1",
                "https://gftd.jp/v1",
                "https://sagi-bougyo.itonami.cloud:8788/v1/denwa/k-anon",
                "https://user:pass@mb-api.abuse.ch/api/v1/",
                "https://2130706433/",
                "https://0x7f000001/",
                "https://127.1/"
        };
        for (int i = 0; i < blockedUrls.length; i++) {
            SagiBougyoGaibuShokai.SsrfValidationResult r =
                    SagiBougyoGaibuShokai.validateSsrfSafeHttpsUrl(blockedUrls[i]);
            check(!r.ok, "SSRF must reject: " + blockedUrls[i] + " (got " + r.code + ")");
        }

        testExcludedHosts();

        // Verify origin pinning rejects override to arbitrary host on fixed endpoint
        final AtomicInteger calls = new AtomicInteger(0);
        SagiBougyoGaibuShokai.GaibuHttpTransport spy = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                calls.incrementAndGet();
                return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{}");
            }
        };
        SagiBougyoGaibuShokai.LookupResponse originMismatch = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                new SagiBougyoGaibuShokai.LookupRequest(
                        "malwarebazaar-apk-api",
                        SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_APURI,
                        "https://evil-attacker.example.com/steal",
                        "POST",
                        SagiBougyoGaibuShokai.NonPiiIndicator.sha256Hash(
                                "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"),
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(),
                        SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                        Integer.valueOf(1000),
                        spy,
                        FIXED_NOW,
                        null));
        check(!originMismatch.ok, "Origin mismatch must fail closed");
        checkEq(SagiBougyoGaibuShokai.GaibuShokaiStatus.BLOCKED_SSRF, originMismatch.receipt.kekkaJotai,
                "Origin mismatch must emit blocked-ssrf");
        checkEq(Integer.valueOf(0), Integer.valueOf(calls.get()), "Origin mismatch must make 0 outbound calls");
    }

    private static void testZeroPiiAndSecretRejection() {
        // Reject forbidden raw body / OTP / plaintext phone / cookie fields
        String[] badFields = new String[] {
                "smsBody", "emailBody", "otpCode", "phoneNumber", "contacts", "rawApk", "cookie", "authorization"
        };
        for (int i = 0; i < badFields.length; i++) {
            Map<String, Object> extra = new HashMap<String, Object>();
            extra.put(badFields[i], "sensitive-value");
            SagiBougyoGaibuShokai.SerializedIndicator ser = SagiBougyoGaibuShokai.serializeNonPiiIndicator(
                    SagiBougyoGaibuShokai.NonPiiIndicator.kAnonymityPrefix32("deadbeef"), extra);
            check(!ser.ok, "Must reject forbidden PII/secret field: " + badFields[i]);
            checkEq("PII_OR_SECRET_REJECTED", ser.code, "Must return PII_OR_SECRET_REJECTED");
            checkEq(Integer.valueOf(0), Integer.valueOf(ser.fullTextBytesHeld), "fullTextBytesHeld must be 0");
            check(ser.piiExcluded, "piiExcluded must be true");
        }

        // Reject plaintext phone in k-anonymity field
        SagiBougyoGaibuShokai.SerializedIndicator badPrefix = SagiBougyoGaibuShokai.serializeNonPiiIndicator(
                SagiBougyoGaibuShokai.NonPiiIndicator.kAnonymityPrefix32("+819012345678"), null);
        check(!badPrefix.ok, "Plaintext phone must be rejected as k-anonymity prefix");

        // Strip query/fragment from public-url-metadata
        SagiBougyoGaibuShokai.SerializedIndicator urlMeta = SagiBougyoGaibuShokai.serializeNonPiiIndicator(
                SagiBougyoGaibuShokai.NonPiiIndicator.publicUrlMetadata(
                        "https://reports.exodus-privacy.eu.org/api/search/com.example.app?token=secret123#frag"),
                null);
        check(urlMeta.ok, "Valid HTTPS public URL metadata should pass");
        check(!urlMeta.serializedJson.contains("secret123"), "Query string must be stripped from public-url-metadata");
        check(!urlMeta.serializedJson.contains("#frag"), "Fragment must be stripped from public-url-metadata");
    }

    private static void testLocalOnlyZeroOutboundAndTimeoutFallback() {
        final AtomicInteger outboundCalls = new AtomicInteger(0);
        SagiBougyoGaibuShokai.GaibuHttpTransport spy = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                outboundCalls.incrementAndGet();
                return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{\"matched\":true}");
            }
        };

        // local-only => strictly 0 outbound calls
        SagiBougyoGaibuShokai.LookupResponse localRes = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                new SagiBougyoGaibuShokai.LookupRequest(
                        "denwa-k-anonymity-prefix-lookup",
                        SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_DENWA,
                        null,
                        "POST",
                        SagiBougyoGaibuShokai.NonPiiIndicator.kAnonymityPrefix32("01234567"),
                        SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(),
                        SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                        Integer.valueOf(500),
                        spy,
                        FIXED_NOW,
                        null));
        check(localRes.ok && !localRes.usedExternal && localRes.fallbackToLocal,
                "local-only must cleanly skip external lookup");
        checkEq(SagiBougyoGaibuShokai.GaibuShokaiStatus.SKIPPED_LOCAL_ONLY, localRes.receipt.kekkaJotai,
                "local-only status must be skipped-local-only");
        checkEq(Integer.valueOf(0), Integer.valueOf(outboundCalls.get()), "local-only MUST produce 0 outbound calls");

        // Timeout fallback to Tier 1
        SagiBougyoGaibuShokai.GaibuHttpTransport slowTransport = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs)
                    throws IOException {
                try {
                    Thread.sleep(2000L);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{}");
            }
        };
        SagiBougyoGaibuShokai.LookupResponse timeoutRes = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                new SagiBougyoGaibuShokai.LookupRequest(
                        "denwa-k-anonymity-prefix-lookup",
                        SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_DENWA,
                        null,
                        "POST",
                        SagiBougyoGaibuShokai.NonPiiIndicator.kAnonymityPrefix32("01234567"),
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(),
                        SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                        Integer.valueOf(100),
                        slowTransport,
                        FIXED_NOW,
                        null));
        check(!timeoutRes.ok && !timeoutRes.usedExternal && timeoutRes.fallbackToLocal,
                "Timeout must cleanly fall back to Tier 1");
        checkEq(SagiBougyoGaibuShokai.GaibuShokaiStatus.FALLBACK_TIMEOUT, timeoutRes.receipt.kekkaJotai,
                "Timeout status must be fallback-timeout");
    }

    private static void testLicenseGovernanceAllFeeds() {
        String[] commercialRejected = new String[] {
                "google-safe-browsing", "openphish-community", "spamhaus-dbl",
                "spamhaus-zen", "surbl", "uribl", "virustotal-free-commercial",
                "koodous-commercial", "telnavi-scrape", "jpnumber-scrape", "whoscall-scrape"
        };
        checkEq(Integer.valueOf(11), Integer.valueOf(commercialRejected.length), "11 commercial-rejected feeds");
        for (int i = 0; i < commercialRejected.length; i++) {
            SagiBougyoGaibuShokai.FeedLicenseEvaluationResult r =
                    SagiBougyoGaibuShokai.evaluateFeedLicensePolicy(
                            commercialRejected[i], SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL, false, null, "metadata");
            check(!r.allowed, "Commercial mode must reject: " + commercialRejected[i]);
        }

        // Scraping prohibited feeds ALWAYS rejected even in research-offline
        String[] scrapingAlwaysRejected = new String[] {"telnavi-scrape", "jpnumber-scrape", "whoscall-scrape"};
        for (int i = 0; i < scrapingAlwaysRejected.length; i++) {
            SagiBougyoGaibuShokai.FeedLicenseEvaluationResult r =
                    SagiBougyoGaibuShokai.evaluateFeedLicensePolicy(
                            scrapingAlwaysRejected[i], SagiBougyoGaibuShokai.DeploymentMode.RESEARCH_OFFLINE, true,
                            "kagi://test-card", "metadata");
            check(!r.allowed && "FEED_SCRAPING_PROHIBITED".equals(r.code),
                    "Scraping feed must ALWAYS be rejected: " + scrapingAlwaysRejected[i]);
        }

        // Paid opt-in slots disabled by default
        String[] paidSlots = new String[] {"google-web-risk", "tobila-web-api", "virustotal-enterprise"};
        for (int i = 0; i < paidSlots.length; i++) {
            SagiBougyoGaibuShokai.FeedLicenseEvaluationResult r =
                    SagiBougyoGaibuShokai.evaluateFeedLicensePolicy(
                            paidSlots[i], SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL, false, null, "live-block");
            check(!r.allowed && "FEED_PAID_CONTRACT_REQUIRED".equals(r.code) && r.requiresOwner,
                    "Paid slot must be disabled by default: " + paidSlots[i]);
        }
    }

    private static void testMeiwakuDenwaDomain(KikenSaitoSnapshot snapshot) {
        final List<String> capturedBodies = new ArrayList<String>();
        SagiBougyoGaibuShokai.GaibuHttpTransport capture = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                capturedBodies.add(jsonBodyOrNull != null ? jsonBodyOrNull : "");
                return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{\"matched\":false}");
            }
        };

        // 1. Spoofed police suffix +1-800-555-0110 => critical & DISALLOW_AND_REJECT, plaintext never sent!
        AwaiCallScreeningGuard.DenwaHanteiResult police = AwaiCallScreeningGuard.evaluateCall(
                new AwaiCallScreeningGuard.CallInput("+1-800-555-0110", false, false),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(), snapshot, capture, FIXED_NOW));
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, police.riskTier, "Police +1-...-0110 spoof must be critical");
        check(police.keisatsu0110Gisou, "keisatsu0110Gisou must be true");
        checkEq(AwaiCallScreeningGuard.CallScreeningAction.DISALLOW_AND_REJECT, police.callAction,
                "Police spoof callAction must be DISALLOW_AND_REJECT");
        check(police.withinHardBudget, "Must complete within 5000ms CallScreeningService hard budget");
        check(!capturedBodies.isEmpty(), "Reviewed-hybrid must issue k-anonymity lookup");
        check(!capturedBodies.get(0).contains("8005550110") && !capturedBodies.get(0).contains("+1"),
                "Plaintext phone number MUST NEVER appear in outbound payload");
        check(capturedBodies.get(0).contains(police.bangoSha256Prefix),
                "Outbound payload must contain 8-char 32-bit SHA-256 prefix");

        // 2. 050 MIC numbering tier => caution
        AwaiCallScreeningGuard.DenwaHanteiResult ip050 = AwaiCallScreeningGuard.evaluateCall(
                new AwaiCallScreeningGuard.CallInput("050-1234-5678", false, false),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, capture, FIXED_NOW));
        checkEq(KikenSaitoHantei.RiskTier.CAUTION, ip050.riskTier, "Unlisted 050 number must be caution");
        checkEq("ip-050", ip050.micKubun, "050 must map to ip-050");

        // 3. Timeout fallback still preserves Tier 1 police spoof verdict within 5s hard budget
        SagiBougyoGaibuShokai.GaibuHttpTransport slow = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                try {
                    Thread.sleep(1500L);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{}");
            }
        };
        AwaiCallScreeningGuard.DenwaHanteiResult timedOut = AwaiCallScreeningGuard.evaluateCall(
                new AwaiCallScreeningGuard.CallInput("+1-800-555-0110", false, false),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(), snapshot, slow, FIXED_NOW),
                120);
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, timedOut.riskTier,
                "Timeout fallback must retain Tier 1 critical police spoof verdict");
        check(timedOut.withinHardBudget && timedOut.elapsedMs < 1500L,
                "CallScreeningService must respect budget and abort slow Tier 2");
        checkEq(SagiBougyoGaibuShokai.GaibuShokaiStatus.FALLBACK_TIMEOUT,
                timedOut.externalReceipts.get(0).kekkaJotai, "Receipt must record fallback-timeout");
    }

    private static void testMeiwakuSmsDomain(KikenSaitoSnapshot snapshot) {
        final List<String> capturedOutbound = new ArrayList<String>();
        SagiBougyoGaibuShokai.GaibuHttpTransport capture = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                capturedOutbound.add(url + "|" + (jsonBodyOrNull != null ? jsonBodyOrNull : ""));
                return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{\"matched\":false}");
            }
        };

        String secretOtp = "OTP-998877";
        String body = "佐川急便よりお荷物をお届けにあがりました。確認コード " + secretOtp
                + " を入力し https://sagawa-re-delivery.example.invalid/app.apk をダウンロードしてください。"
                + "お問い合わせ: +1-800-555-0110";
        AwaiSmsGuard.SmsHanteiResult res = AwaiSmsGuard.evaluateSms(
                new AwaiSmsGuard.SmsInput("+14155550199", body, Collections.<String>emptyList(),
                        Collections.<String>emptyList()),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(), snapshot, capture, FIXED_NOW));
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, res.riskTier, "SMS .apk + JP spoof + callback must be critical");
        check(res.otpApkYudoFlag, "otpApkYudoFlag must be true");
        checkEq("sagawa", res.senderGisouBrand, "senderGisouBrand must detect sagawa");
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, res.callbackDenwaRisk, "callbackDenwaRisk must detect +1-...-0110");
        checkEq(Integer.valueOf(0), Integer.valueOf(res.fullTextBytesHeld), "SMS fullTextBytesHeld must be 0");
        check(res.piiExcluded, "SMS piiExcluded must be true");
        String resultJson = KikenSaitoJson.stringify(res.toJsonMap());
        check(!resultJson.contains(secretOtp) && !resultJson.contains("お荷物"),
                "SMS result JSON must NEVER contain raw SMS body or OTP code");
        for (int i = 0; i < capturedOutbound.size(); i++) {
            String out = capturedOutbound.get(i);
            check(!out.contains(secretOtp) && !out.contains("お荷物") && !out.contains("8005550110"),
                    "SMS outbound lookup must NEVER transmit raw SMS body, OTP, or plaintext phone");
        }
    }

    private static void testNiseApuriDomain(KikenSaitoSnapshot snapshot) {
        // 1. Official developer signing cert pin mismatch + dangerous permission combo
        AwaiApkGuard.ApuriHanteiResult spoofBank = AwaiApkGuard.evaluateApk(
                new AwaiApkGuard.ApkInput(
                        "jp.co.smbc.direct",
                        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                        "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
                        Arrays.asList("BIND_ACCESSIBILITY_SERVICE", "READ_SMS",
                                "SYSTEM_ALERT_WINDOW", "REQUEST_INSTALL_PACKAGES"),
                        "https://evil-download.example.invalid/smbc.apk",
                        true),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, null, FIXED_NOW));
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, spoofBank.riskTier, "Cert pin mismatch + combo must be critical");
        checkEq("mismatch", spoofBank.shomeiPinIcchi, "Cert pin must report mismatch");
        check(spoofBank.kikenKengenCombo, "Dangerous permission combo must be true");

        // 2. Matched official cert pin with safe permissions => safe
        AwaiApkGuard.ApuriHanteiResult legitAwai = AwaiApkGuard.evaluateApk(
                new AwaiApkGuard.ApkInput(
                        "network.awai.browser",
                        "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
                        "4444444444444444444444444444444444444444444444444444444444444444",
                        Collections.singletonList("INTERNET"),
                        null,
                        false),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, null, FIXED_NOW));
        checkEq(KikenSaitoHantei.RiskTier.SAFE, legitAwai.riskTier, "Verified official app must be safe");
        checkEq("matched", legitAwai.shomeiPinIcchi, "Official cert pin must match");

        // 3. MalwareBazaar & Echap & MVT local IOCs
        AwaiApkGuard.ApuriHanteiResult malware = AwaiApkGuard.evaluateApk(
                new AwaiApkGuard.ApkInput(
                        "com.stalkerware.hidden.monitor",
                        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                        null, Collections.<String>emptyList(), null, true),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, null, FIXED_NOW));
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, malware.riskTier, "MalwareBazaar/Echap IOC must be critical");
        check(malware.matchedFeeds.contains("malwarebazaar-apk")
                && malware.matchedFeeds.contains("echap-stalkerware"),
                "Matched feeds must attribute malwarebazaar-apk and echap-stalkerware");
    }

    private static void testNiseKoukokuAndCaaFsaAntiSpoof(KikenSaitoSnapshot snapshot) {
        SagiBougyoGaibuShokai.EvalOptions localOpts = new SagiBougyoGaibuShokai.EvalOptions(
                SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, null, FIXED_NOW);

        // 1. CAA/FSA anti-spoof protection: legitimate official domain MUST NEVER be blocked!
        AwaiAdRegulatorGuard.KoukokuHanteiResult legitOfficial = AwaiAdRegulatorGuard.evaluateAd(
                new AwaiAdRegulatorGuard.KoukokuInput(
                        "https://yamada-seiki-denki.co.jp/products",
                        Collections.<String>emptyList(),
                        "株式会社ヤマダ正規電機 公式オンラインストア",
                        "株式会社ヤマダ正規電機",
                        null),
                localOpts);
        checkEq(KikenSaitoHantei.RiskTier.SAFE, legitOfficial.riskTier,
                "Legitimate official domain of CAA-spoofed company MUST be safe");
        checkEq("legit-company-protected", legitOfficial.fsaCaaIcchiKubun,
                "fsaCaaIcchiKubun must be legit-company-protected");
        check(legitOfficial.seikiKigyoHogoVerified, "seikiKigyoHogoVerified must be true");

        // 2. CAA/FSA anti-spoof protection: company name mention alone WITHOUT misuse context MUST NEVER be blocked!
        AwaiAdRegulatorGuard.KoukokuHanteiResult nameOnly = AwaiAdRegulatorGuard.evaluateAd(
                new AwaiAdRegulatorGuard.KoukokuInput(
                        "https://example.jp/news/article-1",
                        Collections.<String>emptyList(),
                        "ニュース記事: 株式会社ヤマダ正規電機の新製品発表",
                        "株式会社ヤマダ正規電機",
                        null),
                localOpts);
        checkEq(KikenSaitoHantei.RiskTier.SAFE, nameOnly.riskTier,
                "Company name mention alone without misuse context MUST NEVER be blocked");
        checkEq("legit-company-protected", nameOnly.fsaCaaIcchiKubun,
                "Name-only mention must stay legit-company-protected");

        // 3. Unofficial domain + fake-shop context + spoofed CAA company => critical!
        AwaiAdRegulatorGuard.KoukokuHanteiResult spoofContext = AwaiAdRegulatorGuard.evaluateAd(
                new AwaiAdRegulatorGuard.KoukokuInput(
                        "https://cheap-unknown-outlet.example.invalid/sale",
                        Collections.<String>emptyList(),
                        "株式会社ヤマダ正規電機 全品90%OFF 銀行振込のみ 個人名義口座",
                        "株式会社ヤマダ正規電機",
                        null),
                localOpts);
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, spoofContext.riskTier,
                "Unofficial domain + CAA spoofed company + fake-shop context must be critical");
        checkEq("caa-fake-shop", spoofContext.fsaCaaIcchiKubun, "Must classify as caa-fake-shop");

        // 4. HaGeZi Fake + LINE investment lure + multi-hop redirects + subresource 403
        AwaiAdRegulatorGuard.KoukokuHanteiResult malvertising = AwaiAdRegulatorGuard.evaluateAd(
                new AwaiAdRegulatorGuard.KoukokuInput(
                        "https://fake-outlet-sale.example.invalid/promo",
                        Arrays.asList("https://hop1.example.invalid/r", "https://hop2.example.invalid/r",
                                "https://lin.ee/abc1234"),
                        "著名投資家が無料銘柄をLINEグループで配信！必ず儲かる元本保証",
                        "",
                        new AwaiAdRegulatorGuard.AdLibraryMetadata("meta-ad-library", false, true)),
                localOpts);
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, malvertising.riskTier, "HaGeZi + LINE lure must be critical");
        check(malvertising.lineYudoFlag, "lineYudoFlag must be true");
        checkEq(Integer.valueOf(3), Integer.valueOf(malvertising.redirectKaisuu), "redirectKaisuu must be 3");
        check(AwaiAdRegulatorGuard.shouldBlockMalvertisingSubresource(
                "https://fake-outlet-sale.example.invalid/banner.js", false),
                "Malvertising subresource must be blocked with 403");
        check(!AwaiAdRegulatorGuard.shouldBlockMalvertisingSubresource(
                "https://fake-outlet-sale.example.invalid/banner.js", true),
                "Main frame uses interstitial, not silent 403 subresource block");
    }

    private static void testNiseAkauntoDomain(KikenSaitoSnapshot snapshot) {
        // 1. ATProto `_atproto.<domain>` DNS TXT verified => verified & safe
        SagiBougyoGaibuShokai.GaibuHttpTransport atprotoTransport = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                if (url.contains("cloudflare-dns.com")) {
                    return new SagiBougyoGaibuShokai.HttpTransportResponse(
                            200, "{\"Answer\":[{\"data\":\"\\\"did=did:plc:awainetworkofficial0001\\\"\"}]}");
                }
                return new SagiBougyoGaibuShokai.HttpTransportResponse(404, "");
            }
        };
        AwaiSocialAccountVerifier.AkauntoHanteiResult verifiedAtproto = AwaiSocialAccountVerifier.verifyAccount(
                new AwaiSocialAccountVerifier.AkauntoInput(
                        "bluesky", "@awai.network", "Awai Network Official", "Official account",
                        Collections.<String>emptyList(), "https://bsky.app/profile/awai.network",
                        "awai.network", "did:plc:awainetworkofficial0001"),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(), snapshot,
                        atprotoTransport, FIXED_NOW));
        checkEq("verified", verifiedAtproto.koushikiShomeiJotai, "ATProto DNS TXT proof must verify account");
        checkEq("atproto-did-dns", verifiedAtproto.shomeiHoshiki, "shomeiHoshiki must be atproto-did-dns");
        checkEq(KikenSaitoHantei.RiskTier.SAFE, verifiedAtproto.riskTier, "Verified official account must be safe");

        // 2. HTML rel="me" bidirectional link verified => verified & safe
        SagiBougyoGaibuShokai.GaibuHttpTransport relMeTransport = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                if (url.contains("cloudflare-dns.com")) {
                    return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{\"Answer\":[]}");
                }
                if (url.equals("https://itonami.cloud/")) {
                    return new SagiBougyoGaibuShokai.HttpTransportResponse(
                            200, "<html><a rel=\"me\" href=\"https://github.com/itonami\">GitHub</a></html>");
                }
                return new SagiBougyoGaibuShokai.HttpTransportResponse(404, "");
            }
        };
        AwaiSocialAccountVerifier.AkauntoHanteiResult verifiedRelMe = AwaiSocialAccountVerifier.verifyAccount(
                new AwaiSocialAccountVerifier.AkauntoInput(
                        "github", "itonami", "Itonami Official", "",
                        Collections.<String>emptyList(), "https://github.com/itonami",
                        "itonami.cloud", null),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(), snapshot,
                        relMeTransport, FIXED_NOW));
        checkEq("verified", verifiedRelMe.koushikiShomeiJotai, "rel=me bidirectional proof must verify account");
        checkEq("rel-me", verifiedRelMe.shomeiHoshiki, "shomeiHoshiki must be rel-me");

        // 3. Chainabuse scam handle => scam-listed & critical
        AwaiSocialAccountVerifier.AkauntoHanteiResult chainabuse = AwaiSocialAccountVerifier.verifyAccount(
                new AwaiSocialAccountVerifier.AkauntoInput(
                        "x", "@airdrop_claim_support_official", "Airdrop Support", "",
                        Collections.<String>emptyList(), "https://x.com/airdrop_claim_support_official", null, null),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, null, FIXED_NOW));
        checkEq("scam-listed", chainabuse.koushikiShomeiJotai, "Chainabuse handle must be scam-listed");
        check(chainabuse.chainabuseIcchi, "chainabuseIcchi must be true");
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, chainabuse.riskTier, "Chainabuse handle must be critical");

        // 4. JP police & celebrity impersonator + lookalike handle => critical
        AwaiSocialAccountVerifier.AkauntoHanteiResult impersonator = AwaiSocialAccountVerifier.verifyAccount(
                new AwaiSocialAccountVerifier.AkauntoInput(
                        "x", "@smbc_offlcial", "警視庁 捜査二課",
                        "逮捕状が出ています。LINEで口座確認してください。著名投資家による無料急騰銘柄も配信中",
                        Collections.<String>emptyList(), "https://x.com/smbc_offlcial", null, null),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, null, FIXED_NOW));
        checkEq("impersonation-suspected", impersonator.koushikiShomeiJotai, "Impersonator must be flagged");
        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, impersonator.riskTier, "Police/lookalike impersonator must be critical");
    }

    private static void testMeiwakuMailDomain(KikenSaitoSnapshot snapshot) {
        final List<String> capturedBodies = new ArrayList<String>();
        SagiBougyoGaibuShokai.GaibuHttpTransport capture = new SagiBougyoGaibuShokai.GaibuHttpTransport() {
            @Override
            public SagiBougyoGaibuShokai.HttpTransportResponse send(
                    String url, String method, String jsonBodyOrNull, Map<String, String> headers, int timeoutMs) {
                capturedBodies.add(jsonBodyOrNull != null ? jsonBodyOrNull : "");
                return new SagiBougyoGaibuShokai.HttpTransportResponse(200, "{\"matched\":true,\"feed\":\"yaraify\"}");
            }
        };

        String privateEmailBody = "秘密の本文内容: 24時間以内に口座凍結を解除するためパスワードを再入力してください https://smbc-verify-login.example.invalid/";
        String extHash = "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef";
        AwaiMailGuard.MailHanteiResult res = AwaiMailGuard.evaluateMail(
                new AwaiMailGuard.MailInput(
                        "三井住友銀行 サポート",
                        "evil-mail.example.invalid",
                        "reply-drop.example.invalid",
                        "fail", "fail", "fail", "fail",
                        "【緊急】三井住友銀行 口座確認のお願い",
                        privateEmailBody,
                        Collections.<String>emptyList(),
                        Collections.singletonList(new AwaiMailGuard.MailAttachment("invoice.apk", extHash))),
                new SagiBougyoGaibuShokai.EvalOptions(
                        SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid(), snapshot, capture, FIXED_NOW));

        checkEq(KikenSaitoHantei.RiskTier.CRITICAL, res.riskTier, "Spoofed mail + auth fail + malicious attachment must be critical");
        check(res.displayNameGisou, "displayNameGisou must be true");
        check(res.matchedAttachmentSha256.contains(extHash), "Tier 2 YARAify attachment match must be recorded");
        checkEq(Integer.valueOf(0), Integer.valueOf(res.fullTextBytesHeld), "Mail fullTextBytesHeld must be 0");
        check(res.piiExcluded, "Mail piiExcluded must be true");
        check(!capturedBodies.isEmpty(), "YARAify attachment hash lookup should execute");
        check(!capturedBodies.get(0).contains("秘密の本文内容") && capturedBodies.get(0).contains(extHash),
                "Outbound YARAify lookup must contain ONLY attachment SHA-256 and ZERO raw email body");
        String resultJson = KikenSaitoJson.stringify(res.toJsonMap());
        check(!resultJson.contains("秘密の本文内容"), "Mail result JSON must NEVER retain raw email body");
    }

    private static void testUnifiedUiInterstitialAndReceiptDrawer() {
        String html = KikenSaitoKeikokuPage.renderSagiBougyoInterstitialHtml(
                "nise-koukoku",
                "偽広告・偽通販防御",
                "koukoku-test-001",
                KikenSaitoHantei.RiskTier.CRITICAL,
                KikenSaitoHantei.ConfirmationMode.DOUBLE_CONFIRM_INTERSTITIAL,
                "公的注意喚起・悪性広告リストに一致するリスクが検知されています",
                "公開脅威インテリジェンスに基づきリスクが検知されました。",
                "fake-outlet-sale.example.invalid",
                Collections.singletonList("hagezi-fake"),
                Collections.singletonList("HaGeZi Fake / 悪性広告リストに一致しました。"),
                FIXED_NOW,
                "reviewed-hybrid",
                Collections.singletonList("denwa-k-anonymity-prefix-lookup | ok | k-anonymity-prefix32 | 12ms"));
        check(html.contains(KikenSaitoKeikokuPage.escapeHtml(KikenSaitoKeikokuPage.ZERO_EGRESS_CSP)),
                "Interstitial must enforce zero-egress CSP");
        check(html.contains("安全な画面に戻る"), "Primary CTA 安全な画面に戻る must be present");
        check(html.contains("詳細を表示"), "Secondary CTA 詳細を表示 must be present");
        check(html.contains("誤検知を報告"), "Secondary CTA 誤検知を報告 must be present");
        check(html.contains("リスクを理解したうえで続行"), "Override CTA リスクを理解したうえで続行 must be present");
        check(html.contains("sagi-bougyo-double-confirm"), "Double-confirm checkbox must be present on critical");
        check(html.contains("sagi-bougyo-mode-local-only") && html.contains("sagi-bougyo-mode-reviewed-hybrid"),
                "egressMode toggle buttons must be present");
        check(html.contains("GaibuShokaiReceipt 監査ドロワー"), "GaibuShokaiReceipt drawer must be present");
    }

    private static void dumpParityJson(KikenSaitoSnapshot snapshot) {
        SagiBougyoGaibuShokai.EvalOptions localOpts = new SagiBougyoGaibuShokai.EvalOptions(
                SagiBougyoGaibuShokai.HogoEgressConfig.localOnly(), snapshot, null, FIXED_NOW);

        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("kAnonPrefixPolice", SagiBougyoGaibuShokai.computeKAnonymityPrefix32("+18005550110"));
        out.put("kAnonPrefix050", SagiBougyoGaibuShokai.computeKAnonymityPrefix32("+815099990001"));
        out.put("serializedSha256Digest", SagiBougyoGaibuShokai.serializeNonPiiIndicator(
                SagiBougyoGaibuShokai.NonPiiIndicator.sha256Hash(
                        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"), null).indicatorDigest);

        AwaiCallScreeningGuard.DenwaHanteiResult denwa = AwaiCallScreeningGuard.evaluateCall(
                new AwaiCallScreeningGuard.CallInput("+1-800-555-0110", false, false), localOpts);
        AwaiSmsGuard.SmsHanteiResult sms = AwaiSmsGuard.evaluateSms(
                new AwaiSmsGuard.SmsInput("+14155550199", "国税庁より未納通知 https://nta-pay.example.invalid/pay.apk",
                        Collections.<String>emptyList(), Collections.<String>emptyList()), localOpts);
        AwaiApkGuard.ApuriHanteiResult apuri = AwaiApkGuard.evaluateApk(
                new AwaiApkGuard.ApkInput("jp.co.smbc.direct",
                        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
                        "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
                        Arrays.asList("BIND_ACCESSIBILITY_SERVICE", "READ_SMS"), null, true), localOpts);
        AwaiAdRegulatorGuard.KoukokuHanteiResult koukoku = AwaiAdRegulatorGuard.evaluateAd(
                new AwaiAdRegulatorGuard.KoukokuInput("https://fake-outlet-sale.example.invalid/",
                        Collections.<String>emptyList(), "", "", null), localOpts);
        AwaiSocialAccountVerifier.AkauntoHanteiResult akaunto = AwaiSocialAccountVerifier.verifyAccount(
                new AwaiSocialAccountVerifier.AkauntoInput("x", "@airdrop_claim_support_official",
                        "Support", "", Collections.<String>emptyList(), null, null, null), localOpts);
        AwaiMailGuard.MailHanteiResult mail = AwaiMailGuard.evaluateMail(
                new AwaiMailGuard.MailInput("三井住友銀行", "evil.example.invalid", null,
                        "fail", "fail", "fail", "none", "重要", "確認してください",
                        Collections.<String>emptyList(),
                        Collections.singletonList(new AwaiMailGuard.MailAttachment("x.apk",
                                "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"))), localOpts);

        List<Object> samples = new ArrayList<Object>();
        samples.add(denwa.toJsonMap());
        samples.add(sms.toJsonMap());
        samples.add(apuri.toJsonMap());
        samples.add(koukoku.toJsonMap());
        samples.add(akaunto.toJsonMap());
        samples.add(mail.toJsonMap());
        out.put("sampleHanteiResults", samples);

        System.out.println(KikenSaitoJson.stringify(out));
    }
}
