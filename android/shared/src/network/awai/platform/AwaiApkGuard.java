package network.awai.platform;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Awai OS Phase 2B {@code nise-apuri} APK pre-install / download guard
 * ({@code PackageInstaller} / {@code DownloadManager} / WebView {@code .apk} download hook,
 * {@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Enforces:
 * <ul>
 *   <li>Budgets: {@code tier1 <= 300ms}, {@code tier2 <= 2500ms}, {@code hard <= 4000ms}.</li>
 *   <li>APK SHA-256 IOC lookup ({@code malwarebazaar-apk}, {@code echap-stalkerware}, {@code mvt-ioc}).</li>
 *   <li>Official developer signing certificate SHA-256 pin mismatch detection.</li>
 *   <li>Dangerous permission-combo static analysis ({@code BIND_ACCESSIBILITY_SERVICE} +
 *       {@code READ_SMS} + {@code SYSTEM_ALERT_WINDOW} + {@code REQUEST_INSTALL_PACKAGES}).</li>
 *   <li>{@code exodus-privacy} tracker metadata enrichment &amp; {@code .apk} download origin check.</li>
 *   <li>NEVER transmits raw APK binary, device IMEI, or installed app inventory.</li>
 * </ul>
 */
public final class AwaiApkGuard {
    public static final int TIER1_LOCAL_BUDGET_MS = 300;
    public static final int TIER2_LOOKUP_BUDGET_MS = 2500;
    public static final int END_TO_END_HARD_BUDGET_MS = 4000;

    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern ANDROID_PKG_PATTERN = Pattern.compile("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+$");

    public static final Set<String> SEED_MALWAREBAZAAR_APK_SHA256 = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "deadbeef00000000000000000000000000000000000000000000000000000001"
            )));

    public static final Set<String> SEED_ECHAP_STALKERWARE_SHA256 = Collections.unmodifiableSet(
            Collections.singleton("cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"));

    public static final Set<String> SEED_MVT_IOC_SHA256 = Collections.unmodifiableSet(
            Collections.singleton("dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"));

    public static final Set<String> SEED_STALKERWARE_PACKAGES = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "com.stalkerware.hidden.monitor",
                    "com.fake.sagawa.apk.stealer"
            )));

    public static final class OfficialCertPin {
        public final String appNameJa;
        public final String certSha256;

        public OfficialCertPin(String appNameJa, String certSha256) {
            this.appNameJa = appNameJa;
            this.certSha256 = certSha256;
        }
    }

    public static final Map<String, OfficialCertPin> OFFICIAL_DEVELOPER_CERT_PINS;
    public static final Map<String, Integer> SEED_EXODUS_TRACKER_COUNTS;

    static {
        Map<String, OfficialCertPin> pins = new HashMap<String, OfficialCertPin>();
        pins.put("jp.co.smbc.direct", new OfficialCertPin("三井住友銀行アプリ",
                "1111111111111111111111111111111111111111111111111111111111111111"));
        pins.put("jp.go.digital.mynaportal", new OfficialCertPin("マイナポータル",
                "2222222222222222222222222222222222222222222222222222222222222222"));
        pins.put("jp.co.rakuten.bank", new OfficialCertPin("楽天銀行アプリ",
                "3333333333333333333333333333333333333333333333333333333333333333"));
        pins.put("network.awai.browser", new OfficialCertPin("Awai Browser",
                "4444444444444444444444444444444444444444444444444444444444444444"));
        pins.put("network.itonami.app", new OfficialCertPin("Itonami",
                "5555555555555555555555555555555555555555555555555555555555555555"));
        pins.put("network.awai.store", new OfficialCertPin("Awai Store",
                "424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5"));
        OFFICIAL_DEVELOPER_CERT_PINS = Collections.unmodifiableMap(pins);

        Map<String, Integer> exodus = new HashMap<String, Integer>();
        exodus.put("com.adware.heavy.tracker", Integer.valueOf(14));
        exodus.put("network.awai.browser", Integer.valueOf(0));
        SEED_EXODUS_TRACKER_COUNTS = Collections.unmodifiableMap(exodus);
    }

    private static final List<String> HIGH_RISK_APK_PERMISSIONS = Collections.unmodifiableList(Arrays.asList(
            "android.permission.BIND_ACCESSIBILITY_SERVICE",
            "android.permission.READ_SMS",
            "android.permission.RECEIVE_SMS",
            "android.permission.SYSTEM_ALERT_WINDOW",
            "android.permission.REQUEST_INSTALL_PACKAGES",
            "android.permission.BIND_DEVICE_ADMIN"
    ));

    public static final class ApkInput {
        public final String packageName;
        public final String apkSha256;
        public final String signingCertSha256;
        public final List<String> requestedPermissions;
        public final String downloadSourceUrl;
        public final boolean isSideloadApk;

        public ApkInput(
                String packageName,
                String apkSha256,
                String signingCertSha256,
                List<String> requestedPermissions,
                String downloadSourceUrl,
                boolean isSideloadApk) {
            this.packageName = packageName != null ? packageName : "";
            this.apkSha256 = apkSha256 != null ? apkSha256 : "";
            this.signingCertSha256 = signingCertSha256;
            this.requestedPermissions = requestedPermissions != null
                    ? requestedPermissions : Collections.<String>emptyList();
            this.downloadSourceUrl = downloadSourceUrl;
            this.isSideloadApk = isSideloadApk;
        }
    }

    public static final class ApuriHanteiResult {
        public final SagiBougyoGaibuShokai.SagiBougyoDomain domain =
                SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_APURI;
        public final String hanteiId;
        public final String packageMei;
        public final String apkSha256;
        public final String shomeiPinIcchi; // "matched" | "mismatch" | "unpinned"
        public final boolean kikenKengenCombo;
        public final int trackerSu;
        public final String downloadMotoHost;
        public final KikenSaitoHantei.RiskTier riskTier;
        public final KikenSaitoHantei.ConfirmationMode confirmationMode;
        public final SagiBougyoGaibuShokai.HogoEgressMode egressMode;
        public final int fullTextBytesHeld = 0;
        public final boolean piiExcluded = true;
        public final List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals;
        public final List<String> matchedFeeds;
        public final List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts;
        public final SagiBougyoGaibuShokai.SagiBougyoWarningPayload warningPayload;
        public final String evaluatedAt;
        public final String hanteiCid;

        public ApuriHanteiResult(
                String hanteiId,
                String packageMei,
                String apkSha256,
                String shomeiPinIcchi,
                boolean kikenKengenCombo,
                int trackerSu,
                String downloadMotoHost,
                KikenSaitoHantei.RiskTier riskTier,
                KikenSaitoHantei.ConfirmationMode confirmationMode,
                SagiBougyoGaibuShokai.HogoEgressMode egressMode,
                List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals,
                List<String> matchedFeeds,
                List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts,
                SagiBougyoGaibuShokai.SagiBougyoWarningPayload warningPayload,
                String evaluatedAt,
                String hanteiCid) {
            this.hanteiId = hanteiId;
            this.packageMei = packageMei;
            this.apkSha256 = apkSha256;
            this.shomeiPinIcchi = shomeiPinIcchi;
            this.kikenKengenCombo = kikenKengenCombo;
            this.trackerSu = trackerSu;
            this.downloadMotoHost = downloadMotoHost;
            this.riskTier = riskTier;
            this.confirmationMode = confirmationMode;
            this.egressMode = egressMode;
            this.signals = Collections.unmodifiableList(signals);
            this.matchedFeeds = Collections.unmodifiableList(matchedFeeds);
            this.externalReceipts = Collections.unmodifiableList(externalReceipts);
            this.warningPayload = warningPayload;
            this.evaluatedAt = evaluatedAt;
            this.hanteiCid = hanteiCid;
        }

        public Map<String, Object> toJsonMap() {
            Map<String, Object> m = SagiBougyoGaibuShokai.buildBaseHanteiJsonMap(
                    domain, hanteiId, riskTier, confirmationMode, egressMode,
                    signals, matchedFeeds, externalReceipts, evaluatedAt, hanteiCid);
            m.put("packageMei", packageMei);
            m.put("apkSha256", apkSha256);
            m.put("shomeiPinIcchi", shomeiPinIcchi);
            m.put("kikenKengenCombo", Boolean.valueOf(kikenKengenCombo));
            m.put("trackerSu", Integer.valueOf(trackerSu));
            if (downloadMotoHost != null) m.put("downloadMotoHost", downloadMotoHost);
            return m;
        }
    }

    public static boolean isApkDownloadUrl(String url) {
        if (url == null) return false;
        String lower = url.trim().toLowerCase(Locale.ROOT);
        int q = lower.indexOf('?');
        String path = q >= 0 ? lower.substring(0, q) : lower;
        int f = path.indexOf('#');
        if (f >= 0) path = path.substring(0, f);
        return path.endsWith(".apk") || path.endsWith(".xapk") || path.endsWith(".apkm");
    }

    public static ApuriHanteiResult evaluateApk(ApkInput input, SagiBougyoGaibuShokai.EvalOptions options) {
        SagiBougyoGaibuShokai.EvalOptions opts = options != null
                ? options : new SagiBougyoGaibuShokai.EvalOptions(null, null, null, null);
        String nowIso = opts.effectiveNowIso();
        SagiBougyoGaibuShokai.HogoEgressConfig egressConfig = opts.effectiveEgressConfig(nowIso);

        String packageMei = input.packageName.trim();
        String apkSha256 = input.apkSha256.trim().toLowerCase(Locale.ROOT);
        List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals =
                new ArrayList<SagiBougyoGaibuShokai.SagiBougyoSignal>();
        List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts =
                new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>();

        // 1. Local IOC hash checks (MalwareBazaar / Echap Stalkerware / MVT)
        if (SEED_MALWAREBAZAAR_APK_SHA256.contains(apkSha256)) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "APK_MALWAREBAZAAR_IOC_MATCH",
                    KikenSaitoHantei.RiskTier.CRITICAL,
                    Collections.singletonList("malwarebazaar-apk"),
                    "APK の SHA-256 ハッシュが abuse.ch MalwareBazaar（Android/APK）IOC に一致しました。",
                    "APK SHA-256 matched MalwareBazaar Android/APK IOC."));
        }
        if (SEED_ECHAP_STALKERWARE_SHA256.contains(apkSha256) || SEED_STALKERWARE_PACKAGES.contains(packageMei)) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "APK_ECHAP_STALKERWARE_MATCH",
                    KikenSaitoHantei.RiskTier.CRITICAL,
                    Collections.singletonList("echap-stalkerware"),
                    "Echap StalkerwareIndicators のストーカーウェア IOC に一致しました。",
                    "Matched Echap StalkerwareIndicators IOC."));
        }
        if (SEED_MVT_IOC_SHA256.contains(apkSha256)) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "APK_MVT_SPYWARE_IOC_MATCH",
                    KikenSaitoHantei.RiskTier.CRITICAL,
                    Collections.singletonList("mvt-ioc"),
                    "Mobile Verification Toolkit (MVT) のスパイウェア IOC に一致しました。",
                    "Matched MVT spyware IOC."));
        }

        // Tier 2 indicator-only APK SHA-256 lookup (MalwareBazaar — NEVER transmits raw APK binary!)
        if (HEX_64.matcher(apkSha256).matches() && !SEED_MALWAREBAZAAR_APK_SHA256.contains(apkSha256)) {
            SagiBougyoGaibuShokai.LookupResponse ext = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                    new SagiBougyoGaibuShokai.LookupRequest(
                            "malwarebazaar-apk-api",
                            SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_APURI,
                            null,
                            "POST",
                            SagiBougyoGaibuShokai.NonPiiIndicator.sha256Hash(apkSha256),
                            egressConfig,
                            SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                            Integer.valueOf(TIER2_LOOKUP_BUDGET_MS),
                            opts.transport,
                            nowIso,
                            null));
            externalReceipts.add(ext.receipt);
            if (ext.usedExternal && ext.jsonData != null
                    && (Boolean.TRUE.equals(ext.jsonData.get("matched"))
                            || "ok".equals(ext.jsonData.get("query_status")))) {
                String sig = ext.jsonData.get("signature") instanceof String
                        ? (String) ext.jsonData.get("signature") : "malware";
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "APK_EXT_MALWAREBAZAAR_MATCH",
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList("malwarebazaar-apk"),
                        "審査済み外部照合（MalwareBazaar）により不正 APK シグネチャ（" + sig + "）が報告されました。",
                        "Reviewed external lookup (MalwareBazaar) flagged APK SHA-256."));
            }
        }

        // 2. Official developer signing certificate SHA-256 pin check
        String shomeiPinIcchi = "unpinned";
        OfficialCertPin officialPin = OFFICIAL_DEVELOPER_CERT_PINS.get(packageMei);
        if (officialPin != null) {
            String supplied = input.signingCertSha256 != null
                    ? input.signingCertSha256.trim().toLowerCase(Locale.ROOT) : "";
            if (!supplied.isEmpty() && supplied.equals(officialPin.certSha256)) {
                shomeiPinIcchi = "matched";
            } else {
                shomeiPinIcchi = "mismatch";
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "APK_SIGNING_CERT_PIN_MISMATCH",
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList("local-developer-cert-pins"),
                        "公式アプリ「" + officialPin.appNameJa + "」（" + packageMei
                                + "）の正規開発者署名証明書 SHA-256 ピンと一致しません。",
                        "Developer signing certificate SHA-256 mismatch for pinned package '" + packageMei + "'."));
            }
        }

        // 3. Dangerous permission-combo static analyzer
        Set<String> perms = new HashSet<String>();
        for (int i = 0; i < input.requestedPermissions.size(); i++) {
            String p = input.requestedPermissions.get(i);
            if (p == null || p.trim().isEmpty()) continue;
            String trimmed = p.trim();
            perms.add(trimmed.startsWith("android.permission.") ? trimmed : ("android.permission." + trimmed));
        }
        boolean hasAccessibility = perms.contains("android.permission.BIND_ACCESSIBILITY_SERVICE");
        boolean hasReadSms = perms.contains("android.permission.READ_SMS")
                || perms.contains("android.permission.RECEIVE_SMS");
        boolean hasOverlay = perms.contains("android.permission.SYSTEM_ALERT_WINDOW");
        boolean hasInstall = perms.contains("android.permission.REQUEST_INSTALL_PACKAGES");
        int highRiskCount = 0;
        for (int i = 0; i < HIGH_RISK_APK_PERMISSIONS.size(); i++) {
            if (perms.contains(HIGH_RISK_APK_PERMISSIONS.get(i))) highRiskCount++;
        }

        boolean kikenKengenCombo = (hasAccessibility && (hasReadSms || hasOverlay || hasInstall))
                || (hasReadSms && hasOverlay && hasInstall)
                || highRiskCount >= 4;

        if (kikenKengenCombo) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "APK_DANGEROUS_PERMISSION_COMBO",
                    (hasAccessibility && (hasReadSms || hasOverlay))
                            ? KikenSaitoHantei.RiskTier.CRITICAL : KikenSaitoHantei.RiskTier.WARNING,
                    Collections.singletonList("local-apk-permission-analyzer"),
                    "バンキング型不正アプリ・スパイウェアに特徴的な危険権限の組み合わせ（Accessibility / READ_SMS / Overlay / パッケージ導入）が要求されています。",
                    "Dangerous Android permission combination detected (Accessibility + READ_SMS / Overlay / Install)."));
        }

        // 4. Exodus Privacy metadata (local + optional Tier 2 package-id lookup only)
        int trackerSu = SEED_EXODUS_TRACKER_COUNTS.containsKey(packageMei)
                ? SEED_EXODUS_TRACKER_COUNTS.get(packageMei).intValue() : 0;
        if (!SEED_EXODUS_TRACKER_COUNTS.containsKey(packageMei)
                && ANDROID_PKG_PATTERN.matcher(packageMei).matches()) {
            String encodedPkg = urlEncodeUtf8(packageMei);
            SagiBougyoGaibuShokai.LookupResponse exodusExt = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                    new SagiBougyoGaibuShokai.LookupRequest(
                            "exodus-privacy-metadata",
                            SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_APURI,
                            "https://reports.exodus-privacy.eu.org/api/search/" + encodedPkg,
                            "GET",
                            SagiBougyoGaibuShokai.NonPiiIndicator.packageId(packageMei),
                            egressConfig,
                            SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                            Integer.valueOf(TIER2_LOOKUP_BUDGET_MS),
                            opts.transport,
                            nowIso,
                            null));
            externalReceipts.add(exodusExt.receipt);
            if (exodusExt.usedExternal && exodusExt.jsonData != null) {
                Object tc = exodusExt.jsonData.get("trackerCount");
                Object trackers = exodusExt.jsonData.get("trackers");
                if (tc instanceof Number) {
                    trackerSu = ((Number) tc).intValue();
                } else if (trackers instanceof List) {
                    trackerSu = ((List<?>) trackers).size();
                }
            }
        }
        if (trackerSu >= 10) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "APK_EXODUS_HIGH_TRACKER_COUNT",
                    KikenSaitoHantei.RiskTier.CAUTION,
                    Collections.singletonList("exodus-privacy"),
                    "Exodus Privacy メタデータで多数のトラッカー（" + trackerSu + "個）が報告されています。",
                    "Exodus Privacy reports high tracker count (" + trackerSu + ")."));
        }

        // 5. `.apk` download origin URL check via KikenSaitoHantei
        String downloadMotoHost = null;
        if (input.downloadSourceUrl != null && !input.downloadSourceUrl.trim().isEmpty() && opts.snapshot != null) {
            KikenSaitoHantei.HanteiResult dlHantei =
                    KikenSaitoHantei.evaluateUrl(input.downloadSourceUrl, opts.snapshot, nowIso);
            downloadMotoHost = !dlHantei.canonicalHost.isEmpty() ? dlHantei.canonicalHost : null;
            if (dlHantei.riskTier != KikenSaitoHantei.RiskTier.SAFE) {
                List<String> feeds = !dlHantei.matchedFeeds.isEmpty()
                        ? dlHantei.matchedFeeds : Collections.singletonList("kiken-saito-hantei");
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "APK_DOWNLOAD_SOURCE_DANGEROUS",
                        KikenSaitoHantei.RiskTier.max(dlHantei.riskTier, KikenSaitoHantei.RiskTier.WARNING),
                        feeds,
                        "APK ダウンロード元ホスト（" + dlHantei.canonicalHost + "）が危険サイト判定で "
                                + dlHantei.riskTier.wireValue + " と検知されました。",
                        "APK download origin '" + dlHantei.canonicalHost + "' flagged as "
                                + dlHantei.riskTier.wireValue + "."));
            } else if (input.isSideloadApk && !dlHantei.allowlisted) {
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "APK_UNVERIFIED_SIDELOAD_DOWNLOAD",
                        KikenSaitoHantei.RiskTier.CAUTION,
                        Collections.singletonList("local-apk-download-guard"),
                        "公式ストア外のサイト（" + dlHantei.canonicalHost + "）からの .apk 直接ダウンロードです。",
                        "Direct .apk sideload download from non-allowlisted host '"
                                + dlHantei.canonicalHost + "'."));
            }
        }

        KikenSaitoHantei.RiskTier riskTier = SagiBougyoGaibuShokai.highestSignalRisk(signals);
        KikenSaitoHantei.ConfirmationMode confirmationMode = KikenSaitoHantei.mapRiskTierToConfirmationMode(riskTier);
        List<String> matchedFeeds = SagiBougyoGaibuShokai.collectMatchedFeeds(signals);

        String hanteiId = "apuri-" + KikenSaitoJson.sha256Hex(
                packageMei + "|" + apkSha256 + "|" + riskTier.wireValue + "|" + nowIso).substring(0, 12);
        Map<String, Object> cidInput = new LinkedHashMap<String, Object>();
        cidInput.put("hanteiId", hanteiId);
        cidInput.put("packageMei", packageMei);
        cidInput.put("apkSha256", apkSha256);
        cidInput.put("riskTier", riskTier.wireValue);
        String hanteiCid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidInput));

        return new ApuriHanteiResult(
                hanteiId,
                packageMei,
                apkSha256,
                shomeiPinIcchi,
                kikenKengenCombo,
                trackerSu,
                downloadMotoHost,
                riskTier,
                confirmationMode,
                egressConfig.egressMode,
                signals,
                matchedFeeds,
                externalReceipts,
                SagiBougyoGaibuShokai.buildNonDefamatoryWarningPayload(
                        SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_APURI, riskTier, signals, nowIso),
                nowIso,
                hanteiCid);
    }

    private static String urlEncodeUtf8(String value) {
        try {
            return URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20");
        } catch (Exception e) {
            return value;
        }
    }

    private AwaiApkGuard() {}
}
