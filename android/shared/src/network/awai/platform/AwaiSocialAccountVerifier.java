package network.awai.platform;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Awai OS Phase 2B {@code nise-akaunto} social account profile banner &amp; Share-Sheet verifier
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Supports 9 platforms ({@code x}, {@code instagram}, {@code facebook}, {@code line},
 * {@code telegram}, {@code tiktok}, {@code discord}, {@code github}, {@code bluesky}) within
 * {@code tier1 <= 100ms}, {@code tier2 <= 2000ms}, {@code hard <= 3000ms}:
 * <ul>
 *   <li>ATProto ({@code _atproto.<domain>} DNS TXT via DoH / {@code /.well-known/atproto-did}),
 *       {@code awai-official=<platform>:<handle>} DNS TXT, and HTML {@code rel="me"} bidirectional link.</li>
 *   <li>Chainabuse / Web3 scam handles ({@code chainabuse-public}).</li>
 *   <li>Japanese police &amp; celebrity investment impersonation patterns.</li>
 *   <li>Lookalike confusable skeleton &amp; bio-link cross-check via {@link KikenSaitoHantei}.</li>
 * </ul>
 */
public final class AwaiSocialAccountVerifier {
    public static final int TIER1_LOCAL_BUDGET_MS = 100;
    public static final int TIER2_LOOKUP_BUDGET_MS = 2000;
    public static final int END_TO_END_HARD_BUDGET_MS = 3000;

    public static final Set<String> SUPPORTED_PLATFORMS = Collections.unmodifiableSet(
            new LinkedHashSet<String>(Arrays.asList(
                    "x", "instagram", "facebook", "line", "telegram", "tiktok", "discord", "github", "bluesky"
            )));

    public static final Set<String> SEED_CHAINABUSE_HANDLES = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "x:airdrop_claim_support_official",
                    "telegram:metamask_helpdesk_vip",
                    "discord:uniswap_mod_recovery"
            )));

    public static final class OfficialAccountEntry {
        public final String platform;
        public final String handle;
        public final String displayName;
        public final String officialDomain;
        public final String did;

        public OfficialAccountEntry(
                String platform, String handle, String displayName, String officialDomain, String did) {
            this.platform = platform;
            this.handle = handle;
            this.displayName = displayName;
            this.officialDomain = officialDomain;
            this.did = did;
        }
    }

    public static final List<OfficialAccountEntry> OFFICIAL_ACCOUNTS_REGISTRY = Collections.unmodifiableList(
            Arrays.asList(
                    new OfficialAccountEntry("bluesky", "awai.network", "Awai Network Official",
                            "awai.network", "did:plc:awainetworkofficial0001"),
                    new OfficialAccountEntry("x", "smbc_official", "三井住友銀行 公式", "smbc.co.jp", null),
                    new OfficialAccountEntry("x", "nta_japan", "国税庁 公式", "nta.go.jp", null),
                    new OfficialAccountEntry("x", "mpd_yokushi", "警視庁犯罪抑止対策本部", "keishicho.metro.tokyo.lg.jp", null),
                    new OfficialAccountEntry("github", "itonami", "Itonami Official", "itonami.cloud", null)
            ));

    private static final Pattern DOMAIN_PATTERN = Pattern.compile("^[a-z0-9.-]+\\.[a-z]{2,}$");
    private static final Pattern REL_ME_PATTERN = Pattern.compile("(?i)rel=[\"'][^\"']*\\bme\\b[^\"']*[\"']");
    private static final Pattern JP_POLICE_PATTERN = Pattern.compile(
            "(?i)(警察庁|警視庁|大阪府警|神奈川県警|捜査二課).*(連絡|出頭|逮捕状|口座|line)");
    private static final Pattern CELEBRITY_INVEST_PATTERN = Pattern.compile(
            "(?i)(投資グループ|無料.*急騰銘柄|限定.*line|資産運用.*無料配布|著名.*投資家|副業.*毎日\\d+万円)");

    public static final class AkauntoInput {
        public final String platform;
        public final String handle;
        public final String displayName;
        public final String bioText;
        public final List<String> bioUrls;
        public final String profileUrl;
        public final String claimedOfficialDomain;
        public final String claimedDid;

        public AkauntoInput(
                String platform,
                String handle,
                String displayName,
                String bioText,
                List<String> bioUrls,
                String profileUrl,
                String claimedOfficialDomain,
                String claimedDid) {
            this.platform = platform != null ? platform.trim().toLowerCase(Locale.ROOT) : "x";
            this.handle = handle != null ? handle : "";
            this.displayName = displayName != null ? displayName : "";
            this.bioText = bioText != null ? bioText : "";
            this.bioUrls = bioUrls != null ? bioUrls : Collections.<String>emptyList();
            this.profileUrl = profileUrl;
            this.claimedOfficialDomain = claimedOfficialDomain;
            this.claimedDid = claimedDid;
        }
    }

    public static final class AkauntoHanteiResult {
        public final SagiBougyoGaibuShokai.SagiBougyoDomain domain =
                SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_AKAUNTO;
        public final String hanteiId;
        public final String platformKubun;
        public final String seikiHandle;
        public final String koushikiShomeiJotai; // "verified" | "unverified" | "impersonation-suspected" | "scam-listed"
        public final String shomeiHoshiki; // "none" | "atproto-did-dns" | "atproto-well-known" | "rel-me" | "dns-txt-official"
        public final boolean chainabuseIcchi;
        public final String shomeiDomain;
        public final List<KikenSaitoHantei.HanteiResult> checkedBioUrlResults;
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

        public AkauntoHanteiResult(
                String hanteiId,
                String platformKubun,
                String seikiHandle,
                String koushikiShomeiJotai,
                String shomeiHoshiki,
                boolean chainabuseIcchi,
                String shomeiDomain,
                List<KikenSaitoHantei.HanteiResult> checkedBioUrlResults,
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
            this.platformKubun = platformKubun;
            this.seikiHandle = seikiHandle;
            this.koushikiShomeiJotai = koushikiShomeiJotai;
            this.shomeiHoshiki = shomeiHoshiki;
            this.chainabuseIcchi = chainabuseIcchi;
            this.shomeiDomain = shomeiDomain;
            this.checkedBioUrlResults = Collections.unmodifiableList(checkedBioUrlResults);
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
            m.put("platformKubun", platformKubun);
            m.put("seikiHandle", seikiHandle);
            m.put("koushikiShomeiJotai", koushikiShomeiJotai);
            m.put("shomeiHoshiki", shomeiHoshiki);
            m.put("chainabuseIcchi", Boolean.valueOf(chainabuseIcchi));
            if (shomeiDomain != null) m.put("shomeiDomain", shomeiDomain);
            return m;
        }
    }

    /**
     * Parses a WebView 157 profile URL or Share-Sheet URL into an {@link AkauntoInput}, or returns
     * {@code null} when the URL is not a recognized social profile URL.
     */
    public static AkauntoInput parseProfileFromUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) return null;
        try {
            URI u = new URI(rawUrl.trim());
            String host = u.getHost() != null ? u.getHost().toLowerCase(Locale.ROOT) : "";
            String path = u.getPath() != null ? u.getPath() : "";
            String[] segs = path.split("/");
            List<String> nonEmpty = new ArrayList<String>();
            for (int i = 0; i < segs.length; i++) {
                if (!segs[i].isEmpty()) nonEmpty.add(segs[i]);
            }
            if (nonEmpty.isEmpty()) return null;

            String platform = null;
            String handle = null;
            if ("x.com".equals(host) || "twitter.com".equals(host) || host.endsWith(".x.com")) {
                platform = "x";
                handle = nonEmpty.get(0);
            } else if ("instagram.com".equals(host) || "www.instagram.com".equals(host)) {
                platform = "instagram";
                handle = nonEmpty.get(0);
            } else if ("facebook.com".equals(host) || "www.facebook.com".equals(host)) {
                platform = "facebook";
                handle = nonEmpty.get(0);
            } else if ("line.me".equals(host) || "lin.ee".equals(host)) {
                platform = "line";
                handle = nonEmpty.get(nonEmpty.size() - 1);
            } else if ("t.me".equals(host) || "telegram.me".equals(host)) {
                platform = "telegram";
                handle = nonEmpty.get(0);
            } else if ("tiktok.com".equals(host) || "www.tiktok.com".equals(host)) {
                platform = "tiktok";
                handle = nonEmpty.get(0);
            } else if ("discord.com".equals(host) || "discord.gg".equals(host)) {
                platform = "discord";
                handle = nonEmpty.get(nonEmpty.size() - 1);
            } else if ("github.com".equals(host)) {
                platform = "github";
                handle = nonEmpty.get(0);
            } else if ("bsky.app".equals(host) && nonEmpty.size() >= 2 && "profile".equals(nonEmpty.get(0))) {
                platform = "bluesky";
                handle = nonEmpty.get(1);
            }
            if (platform == null || handle == null || handle.isEmpty()) return null;
            return new AkauntoInput(platform, handle, "", "", Collections.<String>emptyList(), rawUrl.trim(), null, null);
        } catch (Exception e) {
            return null;
        }
    }

    @SuppressWarnings("unchecked")
    public static AkauntoHanteiResult verifyAccount(
            AkauntoInput input, SagiBougyoGaibuShokai.EvalOptions options) {
        SagiBougyoGaibuShokai.EvalOptions opts = options != null
                ? options : new SagiBougyoGaibuShokai.EvalOptions(null, null, null, null);
        String nowIso = opts.effectiveNowIso();
        SagiBougyoGaibuShokai.HogoEgressConfig egressConfig = opts.effectiveEgressConfig(nowIso);

        String platform = SUPPORTED_PLATFORMS.contains(input.platform) ? input.platform : "x";
        String seikiHandle = input.handle.trim().replaceFirst("^@+", "").toLowerCase(Locale.ROOT);
        List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals =
                new ArrayList<SagiBougyoGaibuShokai.SagiBougyoSignal>();
        List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts =
                new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>();

        String shomeiHoshiki = "none";
        String shomeiDomain = null;
        boolean cryptographicallyVerified = false;
        boolean chainabuseIcchi = false;

        // 1. Cryptographic domain verification (Tier 2 DoH / HTTPS in reviewed-hybrid mode)
        String candidateDomain = input.claimedOfficialDomain != null
                ? stripTrailingDots(input.claimedOfficialDomain.trim().toLowerCase(Locale.ROOT)) : "";
        if (!candidateDomain.isEmpty() && DOMAIN_PATTERN.matcher(candidateDomain).matches()) {
            // (a) ATProto `_atproto.<domain>` DNS TXT via Cloudflare DoH
            String dohUrl = "https://cloudflare-dns.com/dns-query?name="
                    + urlEncodeUtf8("_atproto." + candidateDomain) + "&type=TXT";
            SagiBougyoGaibuShokai.LookupResponse dohRes = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                    new SagiBougyoGaibuShokai.LookupRequest(
                            "cloudflare-doh-atproto",
                            SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_AKAUNTO,
                            dohUrl,
                            "GET",
                            SagiBougyoGaibuShokai.NonPiiIndicator.publicDomainDns(candidateDomain, "TXT"),
                            egressConfig,
                            SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                            Integer.valueOf(TIER2_LOOKUP_BUDGET_MS),
                            opts.transport,
                            nowIso,
                            null));
            externalReceipts.add(dohRes.receipt);
            if (dohRes.usedExternal && dohRes.jsonData != null && dohRes.jsonData.get("Answer") instanceof List) {
                List<?> answers = (List<?>) dohRes.jsonData.get("Answer");
                String expectedOfficial = "awai-official=" + platform + ":" + seikiHandle;
                for (int i = 0; i < answers.size(); i++) {
                    Object item = answers.get(i);
                    if (!(item instanceof Map)) continue;
                    Object dataObj = ((Map<String, Object>) item).get("data");
                    if (!(dataObj instanceof String)) continue;
                    String txt = stripQuotes(((String) dataObj).trim());
                    if (txt.startsWith("did=did:")) {
                        if (input.claimedDid == null || input.claimedDid.trim().isEmpty()
                                || txt.equals("did=" + input.claimedDid.trim())) {
                            cryptographicallyVerified = true;
                            shomeiHoshiki = "atproto-did-dns";
                            shomeiDomain = candidateDomain;
                            break;
                        }
                    } else if (txt.toLowerCase(Locale.ROOT).equals(expectedOfficial)) {
                        cryptographicallyVerified = true;
                        shomeiHoshiki = "dns-txt-official";
                        shomeiDomain = candidateDomain;
                        break;
                    }
                }
            }

            // (b) ATProto `https://<domain>/.well-known/atproto-did` fallback
            if (!cryptographicallyVerified
                    && ("bluesky".equals(platform) || (input.claimedDid != null && !input.claimedDid.trim().isEmpty()))) {
                SagiBougyoGaibuShokai.LookupResponse wkRes = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                        new SagiBougyoGaibuShokai.LookupRequest(
                                "atproto-well-known-https",
                                SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_AKAUNTO,
                                "https://" + candidateDomain + "/.well-known/atproto-did",
                                "GET",
                                SagiBougyoGaibuShokai.NonPiiIndicator.publicDomainDns(
                                        candidateDomain, "ATPROTO_WELL_KNOWN"),
                                egressConfig,
                                SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                                Integer.valueOf(TIER2_LOOKUP_BUDGET_MS),
                                opts.transport,
                                nowIso,
                                null));
                externalReceipts.add(wkRes.receipt);
                String didBody = wkRes.textBody != null ? wkRes.textBody.trim() : "";
                if (wkRes.usedExternal && didBody.startsWith("did:")) {
                    if (input.claimedDid == null || input.claimedDid.trim().isEmpty()
                            || didBody.equals(input.claimedDid.trim())) {
                        cryptographicallyVerified = true;
                        shomeiHoshiki = "atproto-well-known";
                        shomeiDomain = candidateDomain;
                    }
                }
            }

            // (c) HTML `rel="me"` bidirectional link check on official domain
            if (!cryptographicallyVerified && input.profileUrl != null && !input.profileUrl.trim().isEmpty()) {
                SagiBougyoGaibuShokai.LookupResponse relMeRes = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                        new SagiBougyoGaibuShokai.LookupRequest(
                                "rel-me-official-https",
                                SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_AKAUNTO,
                                "https://" + candidateDomain + "/",
                                "GET",
                                SagiBougyoGaibuShokai.NonPiiIndicator.publicDomainDns(candidateDomain, "REL_ME"),
                                egressConfig,
                                SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                                Integer.valueOf(TIER2_LOOKUP_BUDGET_MS),
                                opts.transport,
                                nowIso,
                                null));
                externalReceipts.add(relMeRes.receipt);
                String html = relMeRes.textBody != null ? relMeRes.textBody : "";
                String normProfile = stripTrailingSlashes(input.profileUrl.trim()).toLowerCase(Locale.ROOT);
                if (relMeRes.usedExternal
                        && REL_ME_PATTERN.matcher(html).find()
                        && html.toLowerCase(Locale.ROOT).contains(normProfile)) {
                    cryptographicallyVerified = true;
                    shomeiHoshiki = "rel-me";
                    shomeiDomain = candidateDomain;
                }
            }
        }

        // 2. Chainabuse / Web3 scam handle check (local + optional Tier 2)
        String compositeKey = platform + ":" + seikiHandle;
        if (SEED_CHAINABUSE_HANDLES.contains(compositeKey)) {
            chainabuseIcchi = true;
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "AKAUNTO_CHAINABUSE_SCAM_HANDLE",
                    KikenSaitoHantei.RiskTier.CRITICAL,
                    Collections.singletonList("chainabuse-public"),
                    "Chainabuse 公開詐欺インジケータにアカウント（" + platform + ":@" + seikiHandle + "）が一致しました。",
                    "Account '" + compositeKey + "' matched Chainabuse public scam handle database."));
        } else if (!cryptographicallyVerified) {
            String caUrl = "https://api.chainabuse.com/v0/reports?platform="
                    + urlEncodeUtf8(platform) + "&handle=" + urlEncodeUtf8(seikiHandle);
            SagiBougyoGaibuShokai.LookupResponse caRes = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                    new SagiBougyoGaibuShokai.LookupRequest(
                            "chainabuse-public-lookup",
                            SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_AKAUNTO,
                            caUrl,
                            "GET",
                            SagiBougyoGaibuShokai.NonPiiIndicator.publicHandleIoc(platform, seikiHandle),
                            egressConfig,
                            SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                            Integer.valueOf(TIER2_LOOKUP_BUDGET_MS),
                            opts.transport,
                            nowIso,
                            null));
            externalReceipts.add(caRes.receipt);
            if (caRes.usedExternal && caRes.jsonData != null && Boolean.TRUE.equals(caRes.jsonData.get("matched"))) {
                chainabuseIcchi = true;
                Object rc = caRes.jsonData.get("reportCount");
                long count = rc instanceof Number ? ((Number) rc).longValue() : 1L;
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "AKAUNTO_EXT_CHAINABUSE_MATCH",
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList("chainabuse-public"),
                        "審査済み外部照合（Chainabuse）で詐欺アカウント報告（" + count + "件以上）が確認されました。",
                        "Reviewed external lookup (Chainabuse) flagged scam handle."));
            }
        }

        // 3. Bio URLs cross-checked via KikenSaitoHantei
        Set<String> bioUrlSet = new LinkedHashSet<String>(input.bioUrls);
        bioUrlSet.addAll(SagiBougyoGaibuShokai.extractHttpUrlsFromText(input.bioText));
        List<KikenSaitoHantei.HanteiResult> checkedBioUrlResults = new ArrayList<KikenSaitoHantei.HanteiResult>();
        if (opts.snapshot != null) {
            for (String url : bioUrlSet) {
                KikenSaitoHantei.HanteiResult res = KikenSaitoHantei.evaluateUrl(url, opts.snapshot, nowIso);
                checkedBioUrlResults.add(res);
                if (res.riskTier != KikenSaitoHantei.RiskTier.SAFE) {
                    List<String> feeds = !res.matchedFeeds.isEmpty()
                            ? res.matchedFeeds : Collections.singletonList("kiken-saito-hantei");
                    signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                            "AKAUNTO_DANGEROUS_BIO_LINK:" + res.riskTier.wireValue,
                            res.riskTier,
                            feeds,
                            "プロフィール記載リンク（" + res.canonicalHost + "）が危険サイト判定で "
                                    + res.riskTier.wireValue + " と検知されました。",
                            "Profile bio link '" + res.canonicalHost + "' flagged as "
                                    + res.riskTier.wireValue + "."));
                }
            }
        }

        // 4. Lookalike / confusable skeleton & JP Police / Celebrity investment fraud heuristics
        if (!cryptographicallyVerified) {
            Map<String, String> confusableMap = opts.snapshot != null
                    ? opts.snapshot.confusableMap : Collections.<String, String>emptyMap();
            String handleSkeleton = KikenSaitoHantei.extractConfusableSkeleton(seikiHandle, confusableMap)
                    .replaceAll("[^a-z0-9]", "");
            String rawDisplay = input.displayName + " " + input.bioText;

            for (int i = 0; i < OFFICIAL_ACCOUNTS_REGISTRY.size(); i++) {
                OfficialAccountEntry official = OFFICIAL_ACCOUNTS_REGISTRY.get(i);
                if (seikiHandle.equals(official.handle) && platform.equals(official.platform)) continue;
                String officialSkel = KikenSaitoHantei.extractConfusableSkeleton(official.handle, confusableMap)
                        .replaceAll("[^a-z0-9]", "");
                int dist = simpleLevenshtein(handleSkeleton, officialSkel);
                boolean isLookalike = (dist > 0 && dist <= 2)
                        || (!handleSkeleton.equals(officialSkel)
                                && !officialSkel.isEmpty()
                                && (handleSkeleton.contains(officialSkel) || handleSkeleton.startsWith(officialSkel)));
                if (isLookalike) {
                    signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                            "AKAUNTO_LOOKALIKE_HANDLE:" + official.handle,
                            KikenSaitoHantei.RiskTier.CRITICAL,
                            Collections.singletonList("local-akaunto-confusable"),
                            "公式アカウント「" + official.displayName + "」（@" + official.handle
                                    + "）に酷似したハンドル名（@" + seikiHandle + "）が検知され、公式ドメイン証明が確認できませんでした。",
                            "Lookalike/confusable handle '@" + seikiHandle + "' resembles official '@"
                                    + official.handle + "' without cryptographic domain proof."));
                    break;
                }
            }

            if (JP_POLICE_PATTERN.matcher(rawDisplay).find()) {
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "AKAUNTO_JP_POLICE_IMPERSONATION",
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList("local-akaunto-heuristics"),
                        "警察機関を名乗り連絡や口座確認・LINE誘導を行うなりすましアカウントの特徴が検知されました。",
                        "Detected Japanese police impersonation pattern on unverified account."));
            }

            if (CELEBRITY_INVEST_PATTERN.matcher(rawDisplay).find()) {
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "AKAUNTO_CELEBRITY_INVESTMENT_SCAM",
                        KikenSaitoHantei.RiskTier.WARNING,
                        Collections.singletonList("local-akaunto-heuristics"),
                        "著名人・投資家を装い LINE 等へ誘導する SNS 型投資詐欺アカウントの特徴が検知されました。",
                        "Detected celebrity/investment scam lure pattern on unverified account."));
            }
        }

        String koushikiShomeiJotai = "unverified";
        if (chainabuseIcchi) {
            koushikiShomeiJotai = "scam-listed";
        } else if (cryptographicallyVerified && signals.isEmpty()) {
            koushikiShomeiJotai = "verified";
        } else if (!signals.isEmpty()) {
            koushikiShomeiJotai = "impersonation-suspected";
        }

        KikenSaitoHantei.RiskTier riskTier = SagiBougyoGaibuShokai.highestSignalRisk(signals);
        KikenSaitoHantei.ConfirmationMode confirmationMode = KikenSaitoHantei.mapRiskTierToConfirmationMode(riskTier);
        List<String> matchedFeeds = SagiBougyoGaibuShokai.collectMatchedFeeds(signals);

        String hanteiId = "akaunto-" + KikenSaitoJson.sha256Hex(
                platform + "|" + seikiHandle + "|" + koushikiShomeiJotai + "|" + nowIso).substring(0, 12);
        Map<String, Object> cidInput = new LinkedHashMap<String, Object>();
        cidInput.put("hanteiId", hanteiId);
        cidInput.put("platform", platform);
        cidInput.put("seikiHandle", seikiHandle);
        cidInput.put("koushikiShomeiJotai", koushikiShomeiJotai);
        cidInput.put("riskTier", riskTier.wireValue);
        String hanteiCid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidInput));

        return new AkauntoHanteiResult(
                hanteiId,
                platform,
                seikiHandle,
                koushikiShomeiJotai,
                shomeiHoshiki,
                chainabuseIcchi,
                shomeiDomain,
                checkedBioUrlResults,
                riskTier,
                confirmationMode,
                egressConfig.egressMode,
                signals,
                matchedFeeds,
                externalReceipts,
                SagiBougyoGaibuShokai.buildNonDefamatoryWarningPayload(
                        SagiBougyoGaibuShokai.SagiBougyoDomain.NISE_AKAUNTO, riskTier, signals, nowIso),
                nowIso,
                hanteiCid);
    }

    private static int simpleLevenshtein(String a, String b) {
        if (a.equals(b)) return 0;
        if (Math.abs(a.length() - b.length()) > 2) return 3;
        int[] dp = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) dp[j] = j;
        for (int i = 1; i <= a.length(); i++) {
            int prev = dp[0];
            dp[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                int temp = dp[j];
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                dp[j] = Math.min(Math.min(dp[j] + 1, dp[j - 1] + 1), prev + cost);
                prev = temp;
            }
        }
        return dp[b.length()];
    }

    private static String stripTrailingDots(String s) {
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == '.') end--;
        return s.substring(0, end);
    }

    private static String stripTrailingSlashes(String s) {
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == '/') end--;
        return s.substring(0, end);
    }

    private static String stripQuotes(String s) {
        if (s.length() >= 2 && s.startsWith("\"") && s.endsWith("\"")) {
            return s.substring(1, s.length() - 1).trim();
        }
        return s;
    }

    private static String urlEncodeUtf8(String value) {
        try {
            return URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20");
        } catch (Exception e) {
            return value;
        }
    }

    private AwaiSocialAccountVerifier() {}
}
