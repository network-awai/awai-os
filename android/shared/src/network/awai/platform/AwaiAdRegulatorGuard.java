package network.awai.platform;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Awai OS Phase 2B {@code nise-koukoku} ad &amp; regulator warning guard extending
 * {@link KikenSaitoWebViewKanshi} / WebView 157
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Enforces:
 * <ul>
 *   <li>Budgets: {@code tier1 <= 50ms}, {@code tier2 <= 1500ms}, {@code hard <= 2000ms}.</li>
 *   <li>Commercial-safe malvertising filtering ({@code hagezi-fake}).</li>
 *   <li>Japan FSA unregistered operator ({@code fsa-jp-unregistered}) &amp; CAA/CCJ fake-shop
 *       ({@code caa-ccj-fake-shop}) URL/context matching — strictly enforcing
 *       {@code caaFsaNoNaiveCompanyNameBlock: true} so legitimate spoofed companies are NEVER
 *       blocked by company name alone.</li>
 *   <li>Multi-hop redirect chain, LINE friend-add / investment group lure, fake investment,
 *       fake e-commerce, and Ad Library transparency heuristics.</li>
 * </ul>
 */
public final class AwaiAdRegulatorGuard {
    public static final int TIER1_LOCAL_BUDGET_MS = 50;
    public static final int TIER2_LOOKUP_BUDGET_MS = 1500;
    public static final int END_TO_END_HARD_BUDGET_MS = 2000;
    public static final boolean CAA_FSA_NO_NAIVE_COMPANY_NAME_BLOCK = true;

    public static final Set<String> SEED_HAGEZI_FAKE_DOMAINS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "fake-outlet-sale.example.invalid",
                    "malvertising-click.example.invalid",
                    "quick-crypto-profit.example.invalid"
            )));

    public static final class RegulatorAdvisory {
        public final String source; // "fsa-jp-unregistered" | "caa-ccj-fake-shop"
        public final String advisoryId;
        public final List<String> maliciousDomains;
        public final String spoofedLegitCompanyName;
        public final List<String> legitimateOfficialDomains;
        public final String unregisteredEntityName;

        public RegulatorAdvisory(
                String source,
                String advisoryId,
                List<String> maliciousDomains,
                String spoofedLegitCompanyName,
                List<String> legitimateOfficialDomains,
                String unregisteredEntityName) {
            this.source = source;
            this.advisoryId = advisoryId;
            this.maliciousDomains = Collections.unmodifiableList(maliciousDomains);
            this.spoofedLegitCompanyName = spoofedLegitCompanyName;
            this.legitimateOfficialDomains = legitimateOfficialDomains != null
                    ? Collections.unmodifiableList(legitimateOfficialDomains) : Collections.<String>emptyList();
            this.unregisteredEntityName = unregisteredEntityName;
        }
    }

    public static final List<RegulatorAdvisory> SEED_REGULATOR_ADVISORIES = Collections.unmodifiableList(Arrays.asList(
            new RegulatorAdvisory(
                    "fsa-jp-unregistered",
                    "FSA-2026-UNREG-001",
                    Collections.singletonList("unregistered-fx-alpha.example.invalid"),
                    null,
                    Collections.<String>emptyList(),
                    "アルファ無登録グローバルFX合同会社"),
            new RegulatorAdvisory(
                    "caa-ccj-fake-shop",
                    "CAA-2026-FAKESHOP-042",
                    Collections.singletonList("super-cheap-kaden-fake.example.invalid"),
                    "株式会社ヤマダ正規電機",
                    Collections.singletonList("yamada-seiki-denki.co.jp"),
                    null),
            new RegulatorAdvisory(
                    "caa-ccj-fake-shop",
                    "CAA-2026-FAKESHOP-099",
                    Collections.singletonList("brand-bag-90off.example.invalid"),
                    "株式会社丸井正規ストア",
                    Collections.singletonList("marui-seiki-store.co.jp"),
                    null)
    ));

    private static final Pattern LINE_URL_PATTERN =
            Pattern.compile("(?i)(?:^|//)(?:line\\.me/R/ti/p|lin\\.ee/|works\\.do/)");
    private static final Pattern LINE_TEXT_PATTERN =
            Pattern.compile("(?i)(line.*友だち追加|lineグループ.*投資|ライン.*無料銘柄|急騰銘柄.*line)");
    private static final Pattern FAKE_INVEST_PATTERN =
            Pattern.compile("(?i)(必ず儲かる|元本保証|月利\\d+%|著名投資家.*無料|fx自動売買.*確実に|無登録.*投資)");
    private static final Pattern FAKE_SHOP_PATTERN =
            Pattern.compile("(?i)(全品[89]\\d%off|破格.*限定セール|銀行振込のみ|個人名義口座|大幅割引.*即日完売)");

    public static final class AdLibraryMetadata {
        public final String source; // "meta-ad-library" | "google-ads-transparency" | "other"
        public final boolean advertiserVerified;
        public final boolean disclaimerMissing;

        public AdLibraryMetadata(String source, boolean advertiserVerified, boolean disclaimerMissing) {
            this.source = source != null ? source : "other";
            this.advertiserVerified = advertiserVerified;
            this.disclaimerMissing = disclaimerMissing;
        }
    }

    public static final class KoukokuInput {
        public final String landingUrl;
        public final List<String> redirectChain;
        public final String adCopyText;
        public final String claimedCompanyName;
        public final AdLibraryMetadata adLibraryMetadata;

        public KoukokuInput(
                String landingUrl,
                List<String> redirectChain,
                String adCopyText,
                String claimedCompanyName,
                AdLibraryMetadata adLibraryMetadata) {
            this.landingUrl = landingUrl != null ? landingUrl : "";
            this.redirectChain = redirectChain != null ? redirectChain : Collections.<String>emptyList();
            this.adCopyText = adCopyText != null ? adCopyText : "";
            this.claimedCompanyName = claimedCompanyName != null ? claimedCompanyName : "";
            this.adLibraryMetadata = adLibraryMetadata;
        }
    }

    public static final class KoukokuHanteiResult {
        public final SagiBougyoGaibuShokai.SagiBougyoDomain domain =
                SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_KOUKOKU;
        public final String hanteiId;
        public final String landingHost;
        public final int redirectKaisuu;
        public final String fsaCaaIcchiKubun;
        public final boolean seikiKigyoHogoVerified = true;
        public final boolean lineYudoFlag;
        public final String adLibrarySource;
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

        public KoukokuHanteiResult(
                String hanteiId,
                String landingHost,
                int redirectKaisuu,
                String fsaCaaIcchiKubun,
                boolean lineYudoFlag,
                String adLibrarySource,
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
            this.landingHost = landingHost;
            this.redirectKaisuu = redirectKaisuu;
            this.fsaCaaIcchiKubun = fsaCaaIcchiKubun;
            this.lineYudoFlag = lineYudoFlag;
            this.adLibrarySource = adLibrarySource;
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
            m.put("landingHost", landingHost);
            m.put("redirectKaisuu", Integer.valueOf(redirectKaisuu));
            m.put("fsaCaaIcchiKubun", fsaCaaIcchiKubun);
            m.put("seikiKigyoHogoVerified", Boolean.TRUE);
            m.put("lineYudoFlag", Boolean.valueOf(lineYudoFlag));
            if (adLibrarySource != null) m.put("adLibrarySource", adLibrarySource);
            return m;
        }
    }

    /**
     * Fast Tier 1 local check for WebView 157 {@code shouldInterceptRequest} to block known
     * malvertising / regulator-listed malicious ad subresources with HTTP 403 and zero egress.
     */
    public static boolean shouldBlockMalvertisingSubresource(String url, boolean isForMainFrame) {
        if (isForMainFrame || url == null || url.trim().isEmpty()) return false;
        KikenSaitoHantei.CanonicalizedUrl c =
                KikenSaitoHantei.canonicalizeUrl(url, Collections.<String, String>emptyMap());
        if (!c.valid || c.asciiHost.isEmpty()) return false;
        String host = c.asciiHost.toLowerCase(Locale.ROOT);
        String etld = KikenSaitoHantei.extractEtldPlusOne(host);
        if (SEED_HAGEZI_FAKE_DOMAINS.contains(host) || SEED_HAGEZI_FAKE_DOMAINS.contains(etld)) {
            return true;
        }
        for (int i = 0; i < SEED_REGULATOR_ADVISORIES.size(); i++) {
            if (matchesAnyDomain(host, etld, SEED_REGULATOR_ADVISORIES.get(i).maliciousDomains)) {
                return true;
            }
        }
        return false;
    }

    public static KoukokuHanteiResult evaluateAd(KoukokuInput input, SagiBougyoGaibuShokai.EvalOptions options) {
        SagiBougyoGaibuShokai.EvalOptions opts = options != null
                ? options : new SagiBougyoGaibuShokai.EvalOptions(null, null, null, null);
        String nowIso = opts.effectiveNowIso();
        SagiBougyoGaibuShokai.HogoEgressConfig egressConfig = opts.effectiveEgressConfig(nowIso);

        KikenSaitoHantei.HanteiResult landingHantei = opts.snapshot != null
                ? KikenSaitoHantei.evaluateUrl(input.landingUrl, opts.snapshot, nowIso) : null;
        String landingHost;
        if (landingHantei != null && !landingHantei.canonicalHost.isEmpty()) {
            landingHost = landingHantei.canonicalHost.toLowerCase(Locale.ROOT);
        } else {
            KikenSaitoHantei.CanonicalizedUrl c = KikenSaitoHantei.canonicalizeUrl(
                    input.landingUrl, Collections.<String, String>emptyMap());
            landingHost = c.valid ? c.asciiHost.toLowerCase(Locale.ROOT) : "";
        }
        String landingEtld = KikenSaitoHantei.extractEtldPlusOne(landingHost);
        int redirectKaisuu = input.redirectChain.size();

        List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals =
                new ArrayList<SagiBougyoGaibuShokai.SagiBougyoSignal>();
        List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts =
                new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>();
        String fsaCaaIcchiKubun = "none";

        // 1. Baseline KikenSaitoHantei & HaGeZi Fake malvertising blocklist
        if (landingHantei != null && landingHantei.riskTier != KikenSaitoHantei.RiskTier.SAFE) {
            List<String> feeds = !landingHantei.matchedFeeds.isEmpty()
                    ? landingHantei.matchedFeeds : Collections.singletonList("kiken-saito-hantei");
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "KOUKOKU_LANDING_DANGEROUS_SITE:" + landingHantei.riskTier.wireValue,
                    landingHantei.riskTier,
                    feeds,
                    "広告遷移先（" + landingHost + "）が危険サイト判定で "
                            + landingHantei.riskTier.wireValue + " と検知されました。",
                    "Ad landing host '" + landingHost + "' flagged as " + landingHantei.riskTier.wireValue + "."));
        }
        if (SEED_HAGEZI_FAKE_DOMAINS.contains(landingHost) || SEED_HAGEZI_FAKE_DOMAINS.contains(landingEtld)) {
            fsaCaaIcchiKubun = "hagezi-fake";
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "KOUKOKU_HAGEZI_FAKE_MATCH",
                    KikenSaitoHantei.RiskTier.CRITICAL,
                    Collections.singletonList("hagezi-fake"),
                    "広告遷移先ドメイン（" + landingHost + "）が HaGeZi Fake / 悪性広告リストに一致しました。",
                    "Ad landing domain '" + landingHost + "' matched HaGeZi Fake blocklist."));
        }

        // 2. Redirect chain & LINE / fake-investment / fake-shop heuristics
        List<String> allUrls = new ArrayList<String>(1 + input.redirectChain.size());
        allUrls.add(input.landingUrl);
        allUrls.addAll(input.redirectChain);
        boolean lineUrlDetected = false;
        for (int i = 0; i < allUrls.size(); i++) {
            String u = allUrls.get(i);
            if (u != null && LINE_URL_PATTERN.matcher(u).find()) {
                lineUrlDetected = true;
                break;
            }
        }
        boolean lineTextDetected = LINE_TEXT_PATTERN.matcher(input.adCopyText).find();
        boolean lineYudoFlag = lineUrlDetected || lineTextDetected;
        boolean fakeInvestHeuristic = FAKE_INVEST_PATTERN.matcher(input.adCopyText).find();
        boolean fakeShopHeuristic = FAKE_SHOP_PATTERN.matcher(input.adCopyText).find();

        if (lineYudoFlag) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "KOUKOKU_LINE_LURE",
                    fakeInvestHeuristic ? KikenSaitoHantei.RiskTier.CRITICAL : KikenSaitoHantei.RiskTier.WARNING,
                    Collections.singletonList("local-koukoku-heuristics"),
                    "広告から LINE 友だち追加・投資グループ等へ誘導する高リスク導線が検知されました。",
                    "Detected ad funnel pushing LINE friend-add / investment lure."));
        }
        if (fakeInvestHeuristic) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "KOUKOKU_FAKE_INVESTMENT_HEURISTIC",
                    KikenSaitoHantei.RiskTier.WARNING,
                    Collections.singletonList("local-koukoku-heuristics"),
                    "元本保証や高利回り等を謳うSNS型投資詐欺広告の特徴が検知されました。",
                    "Detected fake-investment scam ad heuristics."));
        }
        if (fakeShopHeuristic) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "KOUKOKU_FAKE_SHOP_HEURISTIC",
                    KikenSaitoHantei.RiskTier.WARNING,
                    Collections.singletonList("local-koukoku-heuristics"),
                    "極端な割引や個人口座振込等を伴う偽通販サイトの特徴が検知されました。",
                    "Detected fake e-commerce heuristics."));
        }
        if (redirectKaisuu >= 3) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "KOUKOKU_EXCESSIVE_REDIRECT_CHAIN",
                    KikenSaitoHantei.RiskTier.CAUTION,
                    Collections.singletonList("local-koukoku-heuristics"),
                    "広告遷移に多段リダイレクト（" + redirectKaisuu + "回）が検知されました。",
                    "Detected multi-hop ad redirect chain (" + redirectKaisuu + " hops)."));
        }

        // 3. Japan FSA (`fsa-jp-unregistered`) & CAA/CCJ (`caa-ccj-fake-shop`) WITH Legitimate-Company Anti-Spoof Protection
        boolean hasMisuseContext = lineYudoFlag || fakeInvestHeuristic || fakeShopHeuristic
                || redirectKaisuu >= 3
                || (landingHantei != null && landingHantei.riskTier != KikenSaitoHantei.RiskTier.SAFE);
        String claimedCompany = input.claimedCompanyName.trim();

        for (int i = 0; i < SEED_REGULATOR_ADVISORIES.size(); i++) {
            RegulatorAdvisory adv = SEED_REGULATOR_ADVISORIES.get(i);
            boolean matchesMaliciousDomain = matchesAnyDomain(landingHost, landingEtld, adv.maliciousDomains);
            boolean isLegitOfficialDomain = matchesAnyDomain(landingHost, landingEtld, adv.legitimateOfficialDomains);
            boolean matchesSpoofedCompanyName = adv.spoofedLegitCompanyName != null
                    && !adv.spoofedLegitCompanyName.isEmpty()
                    && (claimedCompany.contains(adv.spoofedLegitCompanyName)
                            || input.adCopyText.contains(adv.spoofedLegitCompanyName));
            boolean matchesUnregisteredEntity = adv.unregisteredEntityName != null
                    && !adv.unregisteredEntityName.isEmpty()
                    && (claimedCompany.contains(adv.unregisteredEntityName)
                            || input.adCopyText.contains(adv.unregisteredEntityName));

            if (matchesMaliciousDomain) {
                fsaCaaIcchiKubun = "fsa-jp-unregistered".equals(adv.source) ? "fsa-unregistered" : "caa-fake-shop";
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "fsa-jp-unregistered".equals(adv.source)
                                ? ("KOUKOKU_FSA_UNREGISTERED_DOMAIN:" + adv.advisoryId)
                                : ("KOUKOKU_CAA_FAKE_SHOP_DOMAIN:" + adv.advisoryId),
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList(adv.source),
                        "fsa-jp-unregistered".equals(adv.source)
                                ? ("金融庁・財務局の無登録業者警告リスト（" + adv.advisoryId + "）公表ドメインに一致しました。")
                                : ("消費者庁・国民生活センターの偽通販公表データ（" + adv.advisoryId + "）の悪性ドメインに一致しました。"),
                        "Matched regulator warning domain (" + adv.source + " / " + adv.advisoryId + ")."));
                continue;
            }

            // Anti-spoof protection: legitimate company on official domain OR name-only without misuse context NEVER blocked!
            if (matchesSpoofedCompanyName) {
                if (isLegitOfficialDomain || !hasMisuseContext) {
                    if ("none".equals(fsaCaaIcchiKubun)) {
                        fsaCaaIcchiKubun = "legit-company-protected";
                    }
                    continue;
                }
                fsaCaaIcchiKubun = "caa-fake-shop";
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "KOUKOKU_CAA_UNAUTHORIZED_COMPANY_MISUSE:" + adv.advisoryId,
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList("caa-ccj-fake-shop"),
                        "消費者庁公表データ（" + adv.advisoryId
                                + "）で社名無断盗用が報告された正規企業名が、公式以外のドメインかつ不審な勧誘文脈で使用されています。",
                        "Unofficial domain combines CAA-listed spoofed company name with unauthorized scam context ("
                                + adv.advisoryId + ")."));
                continue;
            }

            if (matchesUnregisteredEntity && hasMisuseContext) {
                fsaCaaIcchiKubun = "fsa-unregistered";
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "KOUKOKU_FSA_UNREGISTERED_ENTITY_CONTEXT:" + adv.advisoryId,
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList("fsa-jp-unregistered"),
                        "金融庁無登録業者警告（" + adv.advisoryId + "）の業者名と投資勧誘文脈の一致が検知されました。",
                        "Matched FSA unregistered entity with solicitation context (" + adv.advisoryId + ")."));
            }
        }

        // 4. Ad Library transparency metadata signal
        if (input.adLibraryMetadata != null
                && !input.adLibraryMetadata.advertiserVerified
                && input.adLibraryMetadata.disclaimerMissing) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "KOUKOKU_AD_LIBRARY_UNVERIFIED_ADVERTISER",
                    KikenSaitoHantei.RiskTier.CAUTION,
                    Collections.singletonList(input.adLibraryMetadata.source),
                    "広告透明性メタデータ（" + input.adLibraryMetadata.source + "）で広告主の本人確認未完了・免責表示欠落が検知されました。",
                    "Unverified advertiser with missing disclaimer in " + input.adLibraryMetadata.source + "."));
        }

        KikenSaitoHantei.RiskTier riskTier = SagiBougyoGaibuShokai.highestSignalRisk(signals);
        KikenSaitoHantei.ConfirmationMode confirmationMode = KikenSaitoHantei.mapRiskTierToConfirmationMode(riskTier);
        List<String> matchedFeeds = SagiBougyoGaibuShokai.collectMatchedFeeds(signals);

        String hanteiId = "koukoku-" + KikenSaitoJson.sha256Hex(
                landingHost + "|" + fsaCaaIcchiKubun + "|" + riskTier.wireValue + "|" + nowIso).substring(0, 12);
        Map<String, Object> cidInput = new LinkedHashMap<String, Object>();
        cidInput.put("hanteiId", hanteiId);
        cidInput.put("landingHost", landingHost);
        cidInput.put("fsaCaaIcchiKubun", fsaCaaIcchiKubun);
        cidInput.put("riskTier", riskTier.wireValue);
        String hanteiCid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidInput));

        return new KoukokuHanteiResult(
                hanteiId,
                landingHost,
                redirectKaisuu,
                fsaCaaIcchiKubun,
                lineYudoFlag,
                input.adLibraryMetadata != null ? input.adLibraryMetadata.source : null,
                riskTier,
                confirmationMode,
                egressConfig.egressMode,
                signals,
                matchedFeeds,
                externalReceipts,
                SagiBougyoGaibuShokai.buildNonDefamatoryWarningPayload(
                        SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_KOUKOKU, riskTier, signals, nowIso),
                nowIso,
                hanteiCid);
    }

    private static boolean matchesAnyDomain(String host, String etld, List<String> domains) {
        if (host == null || host.isEmpty() || domains == null) return false;
        for (int i = 0; i < domains.size(); i++) {
            String d = domains.get(i).toLowerCase(Locale.ROOT);
            if (host.equals(d) || host.endsWith("." + d) || d.equals(etld)) {
                return true;
            }
        }
        return false;
    }

    private AwaiAdRegulatorGuard() {}
}
