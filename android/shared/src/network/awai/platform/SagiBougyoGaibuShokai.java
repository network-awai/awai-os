package network.awai.platform;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

/**
 * Tier 2 {@code ReviewedExternalLookup} guarded transport, fail-closed SSRF guard,
 * indicator-only zero-PII serializer ({@code fullTextBytesHeld=0}, {@code piiExcluded=true}),
 * commercial {@code FeedLicensePolicy} gate, {@code HogoEgressConfig}, and
 * {@code GaibuShokaiReceipt} audit emitter for Awai OS ({@code awai-os-sagi-bougyo/v2},
 * {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Parity guarantee: matches {@code cloud-itonami/itonami} Phase 2A
 * ({@code sagi-bougyo-gaibu-shokai.ts}, {@code kiken-saito-feed-policy.ts},
 * {@code awai-os-sagi-bougyo-v2-contract.json}).
 */
public final class SagiBougyoGaibuShokai {
    public static final String CONTRACT_VERSION = "awai-os-sagi-bougyo/v2";
    public static final String SCHEMA_VERSION = "sagi-bougyo-hantei/v2";
    public static final int DEFAULT_TIMEOUT_MS = 2500;
    public static final int CALL_SCREENING_HARD_BUDGET_MS = 5000;
    private static final int MAX_RESPONSE_BYTES = 512 * 1024;

    public enum SagiBougyoDomain {
        MEIWAKU_MAIL("meiwaku-mail", "迷惑メール防御", 150, 2500, 3500),
        MEIWAKU_SMS("meiwaku-sms", "迷惑 SMS 防御", 150, 1500, 2500),
        MEIWAKU_DENWA("meiwaku-denwa", "迷惑電話防御", 200, 1200, 5000),
        NISE_APURI("nise-apuri", "偽アプリ・APK 防御", 300, 2500, 4000),
        NISE_KOUKOKU("nise-koukoku", "偽広告・偽通販防御", 50, 1500, 2000),
        NISE_AKAUNTO("nise-akaunto", "偽アカウント防御", 100, 2000, 3000);

        public final String wireValue;
        public final String labelJa;
        public final int tier1LocalBudgetMs;
        public final int tier2LookupBudgetMs;
        public final int endToEndHardBudgetMs;

        SagiBougyoDomain(
                String wireValue,
                String labelJa,
                int tier1LocalBudgetMs,
                int tier2LookupBudgetMs,
                int endToEndHardBudgetMs) {
            this.wireValue = wireValue;
            this.labelJa = labelJa;
            this.tier1LocalBudgetMs = tier1LocalBudgetMs;
            this.tier2LookupBudgetMs = tier2LookupBudgetMs;
            this.endToEndHardBudgetMs = endToEndHardBudgetMs;
        }
    }

    public enum HogoEgressMode {
        LOCAL_ONLY("local-only"),
        REVIEWED_HYBRID("reviewed-hybrid");

        public final String wireValue;

        HogoEgressMode(String wireValue) {
            this.wireValue = wireValue;
        }

        public static HogoEgressMode fromWireOrNull(String wire) {
            if (wire == null) return null;
            String norm = wire.trim().toLowerCase(Locale.ROOT);
            if ("local-only".equals(norm)) return LOCAL_ONLY;
            if ("reviewed-hybrid".equals(norm)) return REVIEWED_HYBRID;
            return null;
        }
    }

    public enum GaibuShokaiStatus {
        OK("ok"),
        SKIPPED_LOCAL_ONLY("skipped-local-only"),
        FALLBACK_TIMEOUT("fallback-timeout"),
        FALLBACK_HTTP_ERROR("fallback-http-error"),
        BLOCKED_SSRF("blocked-ssrf"),
        BLOCKED_PII("blocked-pii"),
        BLOCKED_LICENSE("blocked-license");

        public final String wireValue;

        GaibuShokaiStatus(String wireValue) {
            this.wireValue = wireValue;
        }
    }

    public enum DeploymentMode {
        COMMERCIAL("commercial"),
        RESEARCH_OFFLINE("research-offline");

        public final String wireValue;

        DeploymentMode(String wireValue) {
            this.wireValue = wireValue;
        }
    }

    public static final class HogoEgressConfig {
        public final String configId;
        public final HogoEgressMode egressMode;
        public final int defaultTimeoutMs;
        public final int callScreeningBudgetMs;
        public final boolean strictSsrfEnabled = true;
        public final boolean zeroPiiEnforced = true;
        public final boolean commercialModeEnforced = true;
        public final boolean paidSlotsDisabledByDefault = true;
        public final String configCid;
        public final String koshinNichiji;
        public final String henkoRiyu;

        private HogoEgressConfig(
                String configId,
                HogoEgressMode egressMode,
                int defaultTimeoutMs,
                int callScreeningBudgetMs,
                String configCid,
                String koshinNichiji,
                String henkoRiyu) {
            this.configId = configId;
            this.egressMode = egressMode;
            this.defaultTimeoutMs = defaultTimeoutMs;
            this.callScreeningBudgetMs = callScreeningBudgetMs;
            this.configCid = configCid;
            this.koshinNichiji = koshinNichiji;
            this.henkoRiyu = henkoRiyu;
        }

        public static HogoEgressConfig createDefault(HogoEgressMode mode, String nowIso, String henkoRiyu) {
            HogoEgressMode resolved = mode != null ? mode : HogoEgressMode.REVIEWED_HYBRID;
            String ts = (nowIso != null && !nowIso.trim().isEmpty()) ? nowIso : Instant.now().toString();
            String id = "hogo-egress-" + resolved.wireValue;
            Map<String, Object> cidInput = new LinkedHashMap<String, Object>();
            cidInput.put("configId", id);
            cidInput.put("egressMode", resolved.wireValue);
            cidInput.put("defaultTimeoutMs", Integer.valueOf(DEFAULT_TIMEOUT_MS));
            cidInput.put("callScreeningBudgetMs", Integer.valueOf(CALL_SCREENING_HARD_BUDGET_MS));
            String cid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidInput));
            return new HogoEgressConfig(
                    id, resolved, DEFAULT_TIMEOUT_MS, CALL_SCREENING_HARD_BUDGET_MS, cid, ts, henkoRiyu);
        }

        public static HogoEgressConfig createDefault(HogoEgressMode mode) {
            return createDefault(mode, Instant.now().toString(), null);
        }

        public static HogoEgressConfig defaultReviewedHybrid() {
            return createDefault(HogoEgressMode.REVIEWED_HYBRID, Instant.now().toString(), null);
        }

        public static HogoEgressConfig localOnly() {
            return createDefault(HogoEgressMode.LOCAL_ONLY, Instant.now().toString(), null);
        }
    }

    public static final class ReviewedEndpointSpec {
        public final String endpointId;
        public final String endpointMei;
        public final String endpointUrl;
        public final String feedId;
        public final Set<SagiBougyoDomain> taishoDomains;
        public final String indicatorMode;
        public final boolean enabled;
        public final int timeoutMs;
        public final boolean allowDynamicPublicDomainHost;

        public ReviewedEndpointSpec(
                String endpointId,
                String endpointMei,
                String endpointUrl,
                String feedId,
                Set<SagiBougyoDomain> taishoDomains,
                String indicatorMode,
                boolean enabled,
                int timeoutMs,
                boolean allowDynamicPublicDomainHost) {
            this.endpointId = endpointId;
            this.endpointMei = endpointMei;
            this.endpointUrl = endpointUrl;
            this.feedId = feedId;
            this.taishoDomains = Collections.unmodifiableSet(taishoDomains);
            this.indicatorMode = indicatorMode;
            this.enabled = enabled;
            this.timeoutMs = timeoutMs;
            this.allowDynamicPublicDomainHost = allowDynamicPublicDomainHost;
        }
    }

    public static final class NonPiiIndicator {
        public final String kind;
        public final String hashPrefix32;
        public final String sha256;
        public final String domain;
        public final String recordType;
        public final String url;
        public final String platform;
        public final String handle;
        public final String packageName;

        private NonPiiIndicator(
                String kind,
                String hashPrefix32,
                String sha256,
                String domain,
                String recordType,
                String url,
                String platform,
                String handle,
                String packageName) {
            this.kind = kind;
            this.hashPrefix32 = hashPrefix32;
            this.sha256 = sha256;
            this.domain = domain;
            this.recordType = recordType;
            this.url = url;
            this.platform = platform;
            this.handle = handle;
            this.packageName = packageName;
        }

        public static NonPiiIndicator kAnonymityPrefix32(String hashPrefix32) {
            return new NonPiiIndicator("k-anonymity-prefix32", hashPrefix32, null, null, null, null, null, null, null);
        }

        public static NonPiiIndicator sha256Hash(String sha256) {
            return new NonPiiIndicator("sha256-hash", null, sha256, null, null, null, null, null, null);
        }

        public static NonPiiIndicator publicDomainDns(String domain, String recordType) {
            return new NonPiiIndicator("public-domain-dns", null, null, domain, recordType, null, null, null, null);
        }

        public static NonPiiIndicator publicUrlMetadata(String url) {
            return new NonPiiIndicator("public-url-metadata", null, null, null, null, url, null, null, null);
        }

        public static NonPiiIndicator publicHandleIoc(String platform, String handle) {
            return new NonPiiIndicator("public-handle-ioc", null, null, null, null, null, platform, handle, null);
        }

        public static NonPiiIndicator packageId(String packageName) {
            return new NonPiiIndicator("package-id", null, null, null, null, null, null, null, packageName);
        }
    }

    public static final class SerializedIndicator {
        public final boolean ok;
        public final String code;
        public final String reason;
        public final String serializedJson;
        public final String indicatorDigest;
        public final int fullTextBytesHeld = 0;
        public final boolean piiExcluded = true;

        public SerializedIndicator(
                boolean ok, String code, String reason, String serializedJson, String indicatorDigest) {
            this.ok = ok;
            this.code = code;
            this.reason = reason;
            this.serializedJson = serializedJson;
            this.indicatorDigest = indicatorDigest;
        }
    }

    public static final class SsrfValidationResult {
        public final boolean ok;
        public final String code;
        public final String reason;
        public final String normalizedUrl;
        public final String hostname;

        public SsrfValidationResult(
                boolean ok, String code, String reason, String normalizedUrl, String hostname) {
            this.ok = ok;
            this.code = code;
            this.reason = reason;
            this.normalizedUrl = normalizedUrl;
            this.hostname = hostname;
        }
    }

    public static final class FeedLicenseEvaluationResult {
        public final boolean allowed;
        public final String feedId;
        public final DeploymentMode deploymentMode;
        public final String code;
        public final String reason;
        public final boolean directBlockAllowed;
        public final boolean requiresOwner;
        public final String receiptDigest;
        public final boolean proposalOnly = true;

        public FeedLicenseEvaluationResult(
                boolean allowed,
                String feedId,
                DeploymentMode deploymentMode,
                String code,
                String reason,
                boolean directBlockAllowed,
                boolean requiresOwner,
                String receiptDigest) {
            this.allowed = allowed;
            this.feedId = feedId;
            this.deploymentMode = deploymentMode;
            this.code = code;
            this.reason = reason;
            this.directBlockAllowed = directBlockAllowed;
            this.requiresOwner = requiresOwner;
            this.receiptDigest = receiptDigest;
        }
    }

    public static final class GaibuShokaiReceipt {
        public final String receiptId;
        public final String endpointId;
        public final String configId;
        public final SagiBougyoDomain taishoDomain;
        public final String indicatorKind;
        public final String indicatorDigest;
        public final HogoEgressMode egressMode;
        public final GaibuShokaiStatus kekkaJotai;
        public final int httpStatus;
        public final long latencyMs;
        public final int fullTextBytesHeld = 0;
        public final boolean piiExcluded = true;
        public final boolean fallbackToLocal;
        public final boolean proposalOnly = true;
        public final String receiptCid;
        public final String kirokuNichiji;
        public final String blockRiyu;

        public GaibuShokaiReceipt(
                String receiptId,
                String endpointId,
                String configId,
                SagiBougyoDomain taishoDomain,
                String indicatorKind,
                String indicatorDigest,
                HogoEgressMode egressMode,
                GaibuShokaiStatus kekkaJotai,
                int httpStatus,
                long latencyMs,
                boolean fallbackToLocal,
                String receiptCid,
                String kirokuNichiji,
                String blockRiyu) {
            this.receiptId = receiptId;
            this.endpointId = endpointId;
            this.configId = configId;
            this.taishoDomain = taishoDomain;
            this.indicatorKind = indicatorKind;
            this.indicatorDigest = indicatorDigest;
            this.egressMode = egressMode;
            this.kekkaJotai = kekkaJotai;
            this.httpStatus = httpStatus;
            this.latencyMs = latencyMs;
            this.fallbackToLocal = fallbackToLocal;
            this.receiptCid = receiptCid;
            this.kirokuNichiji = kirokuNichiji;
            this.blockRiyu = blockRiyu;
        }

        public Map<String, Object> toJsonMap() {
            Map<String, Object> m = new LinkedHashMap<String, Object>();
            m.put("receiptId", receiptId);
            m.put("endpointId", endpointId);
            m.put("configId", configId);
            m.put("taishoDomain", taishoDomain.wireValue);
            m.put("indicatorKind", indicatorKind);
            m.put("indicatorDigest", indicatorDigest);
            m.put("egressMode", egressMode.wireValue);
            m.put("kekkaJotai", kekkaJotai.wireValue);
            m.put("httpStatus", Integer.valueOf(httpStatus));
            m.put("latencyMs", Long.valueOf(latencyMs));
            m.put("fullTextBytesHeld", Integer.valueOf(fullTextBytesHeld));
            m.put("piiExcluded", Boolean.TRUE);
            m.put("fallbackToLocal", Boolean.valueOf(fallbackToLocal));
            m.put("proposalOnly", Boolean.TRUE);
            m.put("receiptCid", receiptCid);
            m.put("kirokuNichiji", kirokuNichiji);
            if (blockRiyu != null && !blockRiyu.isEmpty()) {
                m.put("blockRiyu", blockRiyu);
            }
            return m;
        }

        public String toJsonString() {
            return KikenSaitoJson.stringify(toJsonMap());
        }
    }

    public static final class HttpTransportResponse {
        public final int statusCode;
        public final String body;

        public HttpTransportResponse(int statusCode, String body) {
            this.statusCode = statusCode;
            this.body = body != null ? body : "";
        }
    }

    /**
     * Pluggable HTTPS transport for Tier 2 reviewed lookups (defaults to SSRF-guarded
     * {@link HttpsURLConnection} with redirects disabled; injectable for deterministic JVM tests).
     */
    public interface GaibuHttpTransport {
        HttpTransportResponse send(
                String url,
                String method,
                String jsonBodyOrNull,
                Map<String, String> headers,
                int timeoutMs) throws IOException;
    }

    public static final class LookupRequest {
        public final String endpointId;
        public final SagiBougyoDomain taishoDomain;
        public final String targetUrlOverride;
        public final String method;
        public final NonPiiIndicator indicator;
        public final HogoEgressConfig egressConfig;
        public final DeploymentMode deploymentMode;
        public final Integer timeoutMs;
        public final GaibuHttpTransport transport;
        public final String nowIso;
        public final Map<String, Object> extraGuardCheck;

        public LookupRequest(
                String endpointId,
                SagiBougyoDomain taishoDomain,
                String targetUrlOverride,
                String method,
                NonPiiIndicator indicator,
                HogoEgressConfig egressConfig,
                DeploymentMode deploymentMode,
                Integer timeoutMs,
                GaibuHttpTransport transport,
                String nowIso,
                Map<String, Object> extraGuardCheck) {
            this.endpointId = endpointId;
            this.taishoDomain = taishoDomain;
            this.targetUrlOverride = targetUrlOverride;
            this.method = method;
            this.indicator = indicator;
            this.egressConfig = egressConfig;
            this.deploymentMode = deploymentMode;
            this.timeoutMs = timeoutMs;
            this.transport = transport;
            this.nowIso = nowIso;
            this.extraGuardCheck = extraGuardCheck;
        }
    }

    public static final class LookupResponse {
        public final boolean ok;
        public final boolean usedExternal;
        public final boolean fallbackToLocal;
        public final Map<String, Object> jsonData;
        public final String textBody;
        public final GaibuShokaiReceipt receipt;

        public LookupResponse(
                boolean ok,
                boolean usedExternal,
                boolean fallbackToLocal,
                Map<String, Object> jsonData,
                String textBody,
                GaibuShokaiReceipt receipt) {
            this.ok = ok;
            this.usedExternal = usedExternal;
            this.fallbackToLocal = fallbackToLocal;
            this.jsonData = jsonData;
            this.textBody = textBody;
            this.receipt = receipt;
        }
    }

    // ---- Shared 6-domain signal, warning payload, and result base ----

    public static final class SagiBougyoSignal {
        public final String code;
        public final KikenSaitoHantei.RiskTier severity;
        public final List<String> feeds;
        public final String summaryJa;
        public final String summaryEn;

        public SagiBougyoSignal(
                String code,
                KikenSaitoHantei.RiskTier severity,
                List<String> feeds,
                String summaryJa,
                String summaryEn) {
            this.code = code;
            this.severity = severity;
            this.feeds = Collections.unmodifiableList(new ArrayList<String>(feeds));
            this.summaryJa = summaryJa;
            this.summaryEn = summaryEn;
        }

        public Map<String, Object> toJsonMap() {
            Map<String, Object> m = new LinkedHashMap<String, Object>();
            m.put("code", code);
            m.put("severity", severity.wireValue);
            m.put("feeds", feeds);
            m.put("summaryJa", summaryJa);
            m.put("summaryEn", summaryEn);
            return m;
        }
    }

    public static final class SagiBougyoWarningPayload {
        public final SagiBougyoDomain domain;
        public final String domainLabelJa;
        public final KikenSaitoHantei.RiskTier riskTier;
        public final KikenSaitoHantei.ConfirmationMode confirmationMode;
        public final String headlineJa;
        public final String descriptionJa;
        public final List<String> matchedFeeds;
        public final List<String> reasonsJa;
        public final String freshnessTimestamp;
        public final String primaryActionLabelJa = KikenSaitoHantei.PRIMARY_ACTION_RETURN_SAFE_JA;
        public final String detailsActionLabelJa = KikenSaitoHantei.ACTION_DETAILS_JA;
        public final String falsePositiveActionLabelJa = KikenSaitoHantei.ACTION_REPORT_GOKENCHI_JA;
        public final String overrideActionLabelJa = KikenSaitoHantei.ACTION_OVERRIDE_PROCEED_JA;
        public final boolean nonDefamatoryVerified = true;

        public SagiBougyoWarningPayload(
                SagiBougyoDomain domain,
                KikenSaitoHantei.RiskTier riskTier,
                KikenSaitoHantei.ConfirmationMode confirmationMode,
                String headlineJa,
                String descriptionJa,
                List<String> matchedFeeds,
                List<String> reasonsJa,
                String freshnessTimestamp) {
            this.domain = domain;
            this.domainLabelJa = domain.labelJa;
            this.riskTier = riskTier;
            this.confirmationMode = confirmationMode;
            this.headlineJa = headlineJa;
            this.descriptionJa = descriptionJa;
            this.matchedFeeds = Collections.unmodifiableList(new ArrayList<String>(matchedFeeds));
            this.reasonsJa = Collections.unmodifiableList(new ArrayList<String>(reasonsJa));
            this.freshnessTimestamp = freshnessTimestamp;
        }
    }

    public static final class EvalOptions {
        public final HogoEgressConfig egressConfig;
        public final KikenSaitoSnapshot snapshot;
        public final GaibuHttpTransport transport;
        public final String nowIso;

        public EvalOptions(
                HogoEgressConfig egressConfig,
                KikenSaitoSnapshot snapshot,
                GaibuHttpTransport transport,
                String nowIso) {
            this.egressConfig = egressConfig;
            this.snapshot = snapshot;
            this.transport = transport;
            this.nowIso = nowIso;
        }

        public HogoEgressConfig effectiveEgressConfig(String resolvedNowIso) {
            return egressConfig != null
                    ? egressConfig
                    : HogoEgressConfig.createDefault(HogoEgressMode.REVIEWED_HYBRID, resolvedNowIso, null);
        }

        public String effectiveNowIso() {
            return (nowIso != null && !nowIso.trim().isEmpty()) ? nowIso : Instant.now().toString();
        }
    }

    public static final class BrandDisplayRule {
        public final String brandId;
        public final List<String> names;
        public final List<String> officialDomains;
        public final int antiphishingTrendWeight;

        public BrandDisplayRule(
                String brandId, List<String> names, List<String> officialDomains, int antiphishingTrendWeight) {
            this.brandId = brandId;
            this.names = Collections.unmodifiableList(names);
            this.officialDomains = Collections.unmodifiableList(officialDomains);
            this.antiphishingTrendWeight = antiphishingTrendWeight;
        }
    }

    public static final List<BrandDisplayRule> JP_BRAND_DISPLAY_MAP = Collections.unmodifiableList(Arrays.asList(
            new BrandDisplayRule("smbc", Arrays.asList("三井住友銀行", "三井住友カード", "smbc", "vpass"),
                    Arrays.asList("smbc.co.jp", "smbc-card.com"), 3),
            new BrandDisplayRule("mufg", Arrays.asList("三菱ufj", "三菱UFJ銀行", "mufg"),
                    Arrays.asList("mufg.jp", "bk.mufg.jp"), 3),
            new BrandDisplayRule("nta-jp", Arrays.asList("国税庁", "e-tax", "国税局"),
                    Arrays.asList("nta.go.jp", "e-tax.nta.go.jp"), 4),
            new BrandDisplayRule("sagawa", Arrays.asList("佐川急便", "sagawa"),
                    Arrays.asList("sagawa-exp.co.jp"), 4),
            new BrandDisplayRule("yamato", Arrays.asList("ヤマト運輸", "クロネコヤマト", "kuronekoyamato"),
                    Arrays.asList("kuronekoyamato.co.jp", "yamato-hd.co.jp"), 4),
            new BrandDisplayRule("docomo", Arrays.asList("nttドコモ", "ドコモ", "dアカウント", "docomo"),
                    Arrays.asList("docomo.ne.jp", "nttdocomo.co.jp", "d-card.jp"), 3),
            new BrandDisplayRule("tepco", Arrays.asList("東京電力", "tepco", "関西電力", "電力料金"),
                    Arrays.asList("tepco.co.jp", "kepco.co.jp"), 3),
            new BrandDisplayRule("rakuten", Arrays.asList("楽天市場", "楽天カード", "楽天銀行", "rakuten"),
                    Arrays.asList("rakuten.co.jp", "rakuten-card.co.jp", "rakuten-bank.co.jp"), 3),
            new BrandDisplayRule("jpbank", Arrays.asList("ゆうちょ銀行", "日本郵便", "jp-bank"),
                    Arrays.asList("jp-bank.japanpost.jp", "post.japanpost.jp"), 3),
            new BrandDisplayRule("etc-jp", Arrays.asList("etc利用照会サービス", "etcマイレージ"),
                    Arrays.asList("etc-meisai.jp", "smile-etc.jp"), 4)
    ));

    // ---- License Governance Catalog (matches Phase 2A kiken-saito-feed-policy.ts & contract) ----

    public static final Set<String> COMMERCIAL_SAFE_FREE_FEEDS_V2 = Collections.unmodifiableSet(
            new LinkedHashSet<String>(Arrays.asList(
                    // Phase 1A commercial-safe-free feeds
                    "urlhaus", "threatfox", "hagezi-tif", "phishing-army", "digitalside-threat-intel",
                    "phishstats", "phishing-database", "metamask-eth-phishing-detect", "phishdestroy",
                    "scamsniffer-public", "jpcert-phishurl-list", "antiphishing-jp-rss", "tranco-top-1m",
                    "ct-log-signal", "rdap-nrd-signal",
                    // Phase 2A 6-domain commercial-safe-free feeds
                    "malwarebazaar-apk", "yaraify", "echap-stalkerware", "mvt-ioc", "exodus-privacy",
                    "fsa-jp-unregistered", "caa-ccj-fake-shop", "hagezi-fake", "chainabuse-public",
                    "atproto-did-dns", "rel-me-verify", "mic-jp-numbering"
            )));

    public static final Set<String> REJECTED_IN_COMMERCIAL_MODE_FEEDS = Collections.unmodifiableSet(
            new LinkedHashSet<String>(Arrays.asList(
                    "google-safe-browsing",
                    "jpnumber-scrape",
                    "koodous-commercial",
                    "openphish-community",
                    "spamhaus-dbl",
                    "spamhaus-zen",
                    "surbl",
                    "telnavi-scrape",
                    "uribl",
                    "virustotal-free-commercial",
                    "whoscall-scrape"
            )));

    public static final Set<String> SCRAPING_PROHIBITED_FEEDS = Collections.unmodifiableSet(
            new LinkedHashSet<String>(Arrays.asList(
                    "jpnumber-scrape",
                    "telnavi-scrape",
                    "whoscall-scrape"
            )));

    public static final Set<String> DISABLED_PAID_OPT_IN_SLOTS = Collections.unmodifiableSet(
            new LinkedHashSet<String>(Arrays.asList(
                    "google-web-risk",
                    "tobila-web-api",
                    "virustotal-enterprise"
            )));

    public static final Set<String> NON_DIRECT_BLOCK_FEEDS = Collections.unmodifiableSet(
            new LinkedHashSet<String>(Arrays.asList(
                    "jpcert-phishurl-list",
                    "antiphishing-jp-rss",
                    "tranco-top-1m",
                    "ct-log-signal",
                    "rdap-nrd-signal",
                    "exodus-privacy",
                    "atproto-did-dns",
                    "rel-me-verify",
                    "mic-jp-numbering"
            )));

    public static final List<ReviewedEndpointSpec> REVIEWED_ENDPOINTS;
    public static final Map<String, ReviewedEndpointSpec> REVIEWED_ENDPOINT_BY_ID;

    static {
        List<ReviewedEndpointSpec> eps = new ArrayList<ReviewedEndpointSpec>();
        eps.add(new ReviewedEndpointSpec(
                "malwarebazaar-apk-api",
                "abuse.ch MalwareBazaar SHA-256 Lookup",
                "https://mb-api.abuse.ch/api/v1/",
                "malwarebazaar-apk",
                new HashSet<SagiBougyoDomain>(Arrays.asList(SagiBougyoDomain.NISE_APURI, SagiBougyoDomain.MEIWAKU_MAIL)),
                "sha256-hash", true, 2500, false));
        eps.add(new ReviewedEndpointSpec(
                "yaraify-hash-api",
                "abuse.ch YARAify Hash Lookup",
                "https://yaraify-api.abuse.ch/api/v1/",
                "yaraify",
                new HashSet<SagiBougyoDomain>(Arrays.asList(SagiBougyoDomain.MEIWAKU_MAIL, SagiBougyoDomain.NISE_APURI)),
                "sha256-hash", true, 2500, false));
        eps.add(new ReviewedEndpointSpec(
                "exodus-privacy-metadata",
                "Exodus Privacy Package Tracker Metadata",
                "https://reports.exodus-privacy.eu.org/api/search/",
                "exodus-privacy",
                Collections.singleton(SagiBougyoDomain.NISE_APURI),
                "public-url-metadata", true, 2500, false));
        eps.add(new ReviewedEndpointSpec(
                "cloudflare-doh-atproto",
                "Cloudflare DoH DNS TXT Verification (_atproto / official proof)",
                "https://cloudflare-dns.com/dns-query",
                "atproto-did-dns",
                Collections.singleton(SagiBougyoDomain.NISE_AKAUNTO),
                "public-domain-dns", true, 2000, false));
        eps.add(new ReviewedEndpointSpec(
                "atproto-well-known-https",
                "ATProto /.well-known/atproto-did Official Domain Proof",
                "https://bsky.app/.well-known/atproto-did",
                "atproto-did-dns",
                Collections.singleton(SagiBougyoDomain.NISE_AKAUNTO),
                "public-domain-dns", true, 2000, true));
        eps.add(new ReviewedEndpointSpec(
                "rel-me-official-https",
                "HTML rel='me' Bidirectional Official Domain Verification",
                "https://indieweb.org/",
                "rel-me-verify",
                Collections.singleton(SagiBougyoDomain.NISE_AKAUNTO),
                "public-domain-dns", true, 2000, true));
        eps.add(new ReviewedEndpointSpec(
                "chainabuse-public-lookup",
                "Chainabuse Public Scam Handle/Address Lookup",
                "https://api.chainabuse.com/v0/reports",
                "chainabuse-public",
                Collections.singleton(SagiBougyoDomain.NISE_AKAUNTO),
                "public-handle-ioc", true, 2500, false));
        eps.add(new ReviewedEndpointSpec(
                "denwa-k-anonymity-prefix-lookup",
                "Awai/Itonami Opt-in k-Anonymity 32-bit Phone Prefix Lookup",
                "https://sagi-bougyo.itonami.cloud/v1/denwa/k-anon",
                "mic-jp-numbering",
                new HashSet<SagiBougyoDomain>(Arrays.asList(SagiBougyoDomain.MEIWAKU_DENWA, SagiBougyoDomain.MEIWAKU_SMS)),
                "k-anonymity-prefix32", true, 1200, false));
        REVIEWED_ENDPOINTS = Collections.unmodifiableList(eps);
        Map<String, ReviewedEndpointSpec> byId = new LinkedHashMap<String, ReviewedEndpointSpec>();
        for (int i = 0; i < eps.size(); i++) {
            byId.put(eps.get(i).endpointId, eps.get(i));
        }
        REVIEWED_ENDPOINT_BY_ID = Collections.unmodifiableMap(byId);
    }

    private static final Pattern GFTD_HOST_PATTERN = Pattern.compile("(?i)(?:^|\\.)gftd(?:\\.|$)");
    private static final Pattern CREDENTIAL_CARD_PATTERN = Pattern.compile("^(kagi://|card:)[a-zA-Z0-9._:/-]{3,128}$");
    private static final Pattern HEX_8 = Pattern.compile("^[0-9a-f]{8}$");
    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern PUBLIC_DOMAIN_PATTERN = Pattern.compile(
            "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$");
    private static final Pattern PLATFORM_PATTERN = Pattern.compile("^[a-z0-9_-]{1,24}$");
    private static final Pattern HANDLE_PATTERN = Pattern.compile("^[a-z0-9._-]{1,80}$");
    private static final Pattern ANDROID_PKG_PATTERN = Pattern.compile("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+$");
    private static final Pattern HTTP_URL_EXTRACTOR = Pattern.compile("(?i)https?://[^\\s<>\"')\\]」』】]+");

    private static final List<Pattern> SECRET_OR_PII_PATTERNS = Collections.unmodifiableList(Arrays.asList(
            Pattern.compile("\\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\\b"),
            Pattern.compile("\\bgithub_pat_[A-Za-z0-9_]{30,}\\b"),
            Pattern.compile("\\blin_api_[A-Za-z0-9]{20,}\\b"),
            Pattern.compile("(?i)\\bsk-(?:ant|proj|live)-[A-Za-z0-9_-]{16,}\\b"),
            Pattern.compile("(?i)\\bBearer\\s+[A-Za-z0-9._~+/=-]{16,}\\b"),
            Pattern.compile("(?i)\\bCookie:\\s*[^\\s]{6,}"),
            Pattern.compile("-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----"),
            // Plaintext E.164 or JP phone number patterns (must NEVER be transmitted externally)
            Pattern.compile("\\+\\d{1,3}[\\s-]?\\d{2,4}[\\s-]?\\d{3,4}[\\s-]?\\d{3,4}"),
            Pattern.compile("\\b0[789]0[-\\s]?\\d{4}[-\\s]?\\d{4}\\b"),
            Pattern.compile("\\b0\\d{1,4}-\\d{1,4}-\\d{3,4}\\b"),
            // Email addresses (must NEVER be transmitted in indicator payloads)
            Pattern.compile("\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b")
    ));

    private static final Set<String> FORBIDDEN_PII_OR_SECRET_KEYS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "rawbody", "smsbody", "emailbody", "mailbody", "body", "fulltext", "rawtext",
                    "messagebody", "contacts", "contactlist", "addressbook", "phonenumber",
                    "rawphone", "callerphone", "senderphone", "e164", "otp", "otpcode",
                    "rawapk", "apkbinary", "rawattachmentbytes", "imei", "deviceimei",
                    "installedapps", "installedappinventory", "cookie", "cookies", "sessioncookie",
                    "authorization", "authheader", "authheaders", "token", "accesstoken",
                    "refreshtoken", "apikey", "secret", "password", "privatekey", "credential",
                    "credentials", "directmessages", "followercontactgraph", "forminputs"
            )));

    private static final ExecutorService LOOKUP_EXECUTOR = Executors.newCachedThreadPool(new ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "awai-gaibu-shokai");
            t.setDaemon(true);
            return t;
        }
    });

    // =========================================================================
    // Hashing, License Governance & SSRF Fail-Closed Validation
    // =========================================================================

    public static String computeKAnonymityPrefix32(String canonicalValue) {
        String trimmed = canonicalValue != null ? canonicalValue.trim() : "";
        return KikenSaitoJson.sha256Hex(trimmed).substring(0, 8);
    }

    public static FeedLicenseEvaluationResult evaluateFeedLicensePolicy(
            String feedId,
            DeploymentMode deploymentMode,
            boolean hasPaidContract,
            String credentialCardId,
            String intendedUse) {
        DeploymentMode mode = deploymentMode != null ? deploymentMode : DeploymentMode.COMMERCIAL;
        String id = feedId != null ? feedId.trim() : "";
        String use = (intendedUse != null && !intendedUse.isEmpty()) ? intendedUse : "default";

        boolean known = COMMERCIAL_SAFE_FREE_FEEDS_V2.contains(id)
                || REJECTED_IN_COMMERCIAL_MODE_FEEDS.contains(id)
                || DISABLED_PAID_OPT_IN_SLOTS.contains(id);
        if (!known) {
            return makeLicenseResult(id, mode, use, false, "FEED_UNKNOWN_FAIL_CLOSED",
                    "Fail-closed: unknown threat feed '" + id + "' is not in reviewed catalog.", false, false);
        }

        boolean hasValidCard = credentialCardId != null
                && CREDENTIAL_CARD_PATTERN.matcher(credentialCardId.trim()).matches();

        if ("jpcert-phishurl-list".equals(id) && "live-block".equals(use)) {
            return makeLicenseResult(id, mode, use, false, "FEED_HISTORICAL_DIRECT_BLOCK_FORBIDDEN",
                    "Fail-closed: 'jpcert-phishurl-list' MUST NEVER trigger direct live URL/domain blocks.",
                    false, false);
        }

        if ("live-block".equals(use) && NON_DIRECT_BLOCK_FEEDS.contains(id)) {
            return makeLicenseResult(id, mode, use, false, "FEED_ROLE_DIRECT_BLOCK_FORBIDDEN",
                    "Fail-closed: '" + id + "' is not permitted to trigger direct live blocks.", false, false);
        }

        if (SCRAPING_PROHIBITED_FEEDS.contains(id)) {
            return makeLicenseResult(id, mode, use, false, "FEED_SCRAPING_PROHIBITED",
                    "Fail-closed: '" + id + "' is scraping-prohibited and always rejected.", false, true);
        }

        if (mode == DeploymentMode.COMMERCIAL) {
            if (REJECTED_IN_COMMERCIAL_MODE_FEEDS.contains(id)) {
                if (!hasPaidContract) {
                    return makeLicenseResult(id, mode, use, false, "FEED_NON_COMMERCIAL_REJECTED",
                            "Fail-closed (commercial): '" + id + "' is non-commercial-only and rejected.",
                            false, true);
                }
                if (!hasValidCard) {
                    return makeLicenseResult(id, mode, use, false, "FEED_CREDENTIAL_CARD_REQUIRED",
                            "Fail-closed (commercial): '" + id + "' requires an ADR-0093 Credential Card.",
                            false, true);
                }
                return makeLicenseResult(id, mode, use, true, "FEED_ALLOWED_PAID_CONTRACT",
                        "Admitted '" + id + "' under explicit paid contract + ADR-0093 Credential Card.",
                        true, false);
            }

            if (DISABLED_PAID_OPT_IN_SLOTS.contains(id)) {
                if (!hasPaidContract) {
                    return makeLicenseResult(id, mode, use, false, "FEED_PAID_CONTRACT_REQUIRED",
                            "Fail-closed (commercial): paid opt-in slot '" + id + "' is disabled by default.",
                            false, true);
                }
                if (!hasValidCard) {
                    return makeLicenseResult(id, mode, use, false, "FEED_CREDENTIAL_CARD_REQUIRED",
                            "Fail-closed (commercial): paid opt-in slot '" + id + "' requires ADR-0093 Credential Card.",
                            false, true);
                }
                return makeLicenseResult(id, mode, use, true, "FEED_ALLOWED_PAID_CONTRACT",
                        "Admitted paid opt-in slot '" + id + "' with verified contract + Credential Card.",
                        true, false);
            }

            boolean directAllowed = !NON_DIRECT_BLOCK_FEEDS.contains(id);
            return makeLicenseResult(id, mode, use, true, "FEED_ALLOWED_COMMERCIAL_FREE",
                    "Admitted '" + id + "' (commercial-safe-free).", directAllowed, false);
        }

        if (DISABLED_PAID_OPT_IN_SLOTS.contains(id) && (!hasPaidContract || !hasValidCard)) {
            return makeLicenseResult(id, mode, use, false,
                    hasPaidContract ? "FEED_CREDENTIAL_CARD_REQUIRED" : "FEED_PAID_CONTRACT_REQUIRED",
                    "Fail-closed: paid slot '" + id + "' requires paid contract and ADR-0093 Credential Card.",
                    false, true);
        }
        return makeLicenseResult(id, mode, use, true, "FEED_ALLOWED_RESEARCH_OFFLINE",
                "Admitted '" + id + "' in research-offline mode only.", !NON_DIRECT_BLOCK_FEEDS.contains(id), false);
    }

    private static FeedLicenseEvaluationResult makeLicenseResult(
            String feedId,
            DeploymentMode mode,
            String intendedUse,
            boolean allowed,
            String code,
            String reason,
            boolean directBlockAllowed,
            boolean requiresOwner) {
        Map<String, Object> digestInput = new LinkedHashMap<String, Object>();
        digestInput.put("feedId", feedId);
        digestInput.put("deploymentMode", mode.wireValue);
        digestInput.put("intendedUse", intendedUse);
        digestInput.put("allowed", Boolean.valueOf(allowed));
        digestInput.put("code", code);
        digestInput.put("directBlockAllowed", Boolean.valueOf(directBlockAllowed));
        String digest = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(digestInput));
        return new FeedLicenseEvaluationResult(
                allowed, feedId, mode, code, reason, directBlockAllowed, requiresOwner, digest);
    }

    public static SsrfValidationResult validateSsrfSafeHttpsUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            return new SsrfValidationResult(false, "SSRF_INVALID_URL",
                    "Fail-closed SSRF guard: empty URL.", null, null);
        }
        String trimmed = rawUrl.trim();
        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (Exception e) {
            return new SsrfValidationResult(false, "SSRF_INVALID_URL",
                    "Fail-closed SSRF guard: invalid URL.", null, null);
        }

        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        if (!"https".equals(scheme)) {
            return new SsrfValidationResult(false, "SSRF_NON_HTTPS_REJECTED",
                    "Fail-closed SSRF guard: only https:// is permitted (got '" + scheme + "').", null, null);
        }

        if (uri.getRawUserInfo() != null && !uri.getRawUserInfo().isEmpty()) {
            return new SsrfValidationResult(false, "SSRF_EMBEDDED_CREDENTIALS_REJECTED",
                    "Fail-closed SSRF guard: embedded credentials in URL are prohibited.", null, null);
        }

        int port = uri.getPort();
        int effectivePort = port == -1 ? 443 : port;
        if (effectivePort == 8788) {
            return new SsrfValidationResult(false, "SSRF_FORBIDDEN_PORT_8788",
                    "Fail-closed SSRF guard: port 8788 (Yataverse OSDK server) is strictly off-limits.", null, null);
        }

        String rawHost = uri.getHost();
        if (rawHost == null || rawHost.trim().isEmpty()) {
            return new SsrfValidationResult(false, "SSRF_INVALID_URL",
                    "Fail-closed SSRF guard: empty hostname.", null, null);
        }
        String host = stripTrailingDots(rawHost.trim().toLowerCase(Locale.ROOT));
        if (host.isEmpty()) {
            return new SsrfValidationResult(false, "SSRF_INVALID_URL",
                    "Fail-closed SSRF guard: empty hostname.", null, null);
        }

        if (GFTD_HOST_PATTERN.matcher(host).find()) {
            return new SsrfValidationResult(false, "SSRF_FORBIDDEN_GFTD_DOMAIN",
                    "Fail-closed SSRF guard: host '" + host + "' matches prohibited *.gftd.* exclusion.", null, null);
        }

        if ("localhost".equals(host)
                || host.endsWith(".localhost")
                || host.endsWith(".local")
                || host.endsWith(".internal")
                || "metadata.google.internal".equals(host)
                || "instance-data".equals(host)
                || "host.docker.internal".equals(host)) {
            return new SsrfValidationResult(false, "SSRF_PRIVATE_OR_METADATA_HOST_BLOCKED",
                    "Fail-closed SSRF guard: local/internal/metadata host '" + host + "' is blocked.", null, null);
        }

        if (isObfuscatedIpLiteral(host)) {
            return new SsrfValidationResult(false, "SSRF_PRIVATE_OR_METADATA_HOST_BLOCKED",
                    "Fail-closed SSRF guard: obfuscated numeric IP host '" + host + "' is blocked.", null, null);
        }

        int[] ipv4 = parseIpv4Octets(host);
        if (ipv4 != null && isPrivateOrReservedIpv4(ipv4)) {
            return new SsrfValidationResult(false, "SSRF_PRIVATE_OR_METADATA_HOST_BLOCKED",
                    "Fail-closed SSRF guard: private/loopback/link-local/metadata IPv4 '" + host + "' is blocked.",
                    null, null);
        }

        if (isPrivateOrReservedIpv6(host)) {
            return new SsrfValidationResult(false, "SSRF_PRIVATE_OR_METADATA_HOST_BLOCKED",
                    "Fail-closed SSRF guard: private/loopback/ULA/link-local/mapped IPv6 '" + host + "' is blocked.",
                    null, null);
        }

        String path = uri.getRawPath();
        if (path == null || path.isEmpty()) path = "/";
        String portPart = (port == -1 || port == 443) ? "" : (":" + port);
        String queryPart = uri.getRawQuery() != null ? ("?" + uri.getRawQuery()) : "";
        String normalized = "https://" + host + portPart + path + queryPart;

        return new SsrfValidationResult(true, "OK",
                "HTTPS public URL verified by fail-closed SSRF guard.", normalized, host);
    }

    private static int[] parseIpv4Octets(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return null;
        int[] nums = new int[4];
        for (int i = 0; i < 4; i++) {
            String p = parts[i];
            if (p.isEmpty() || p.length() > 3) return null;
            for (int j = 0; j < p.length(); j++) {
                if (p.charAt(j) < '0' || p.charAt(j) > '9') return null;
            }
            int v = Integer.parseInt(p);
            if (v < 0 || v > 255) return null;
            nums[i] = v;
        }
        return nums;
    }

    private static boolean isPrivateOrReservedIpv4(int[] o) {
        int a = o[0];
        int b = o[1];
        if (a == 0) return true; // 0.0.0.0/8
        if (a == 10) return true; // 10.0.0.0/8
        if (a == 127) return true; // 127.0.0.0/8
        if (a == 169 && b == 254) return true; // 169.254.0.0/16 (incl. 169.254.169.254)
        if (a == 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a == 192 && b == 168) return true; // 192.168.0.0/16
        if (a == 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
        if (a == 192 && b == 0) return true; // 192.0.0.0/16
        if (a == 198 && (b == 18 || b == 19)) return true; // 198.18.0.0/15
        if (a >= 224) return true; // multicast/reserved
        return false;
    }

    private static boolean isPrivateOrReservedIpv6(String rawHost) {
        String h = rawHost.toLowerCase(Locale.ROOT);
        if (h.startsWith("[") && h.endsWith("]")) {
            h = h.substring(1, h.length() - 1);
        }
        int zoneIdx = h.indexOf('%');
        if (zoneIdx >= 0) h = h.substring(0, zoneIdx);
        if (!h.contains(":")) return false;
        if ("::1".equals(h) || "::".equals(h)
                || "0:0:0:0:0:0:0:1".equals(h)
                || "0:0:0:0:0:0:0:0".equals(h)
                || "0000:0000:0000:0000:0000:0000:0000:0001".equals(h)
                || "0000:0000:0000:0000:0000:0000:0000:0000".equals(h)) {
            return true;
        }
        // Contract explicitly blocks ::ffff:0:0/96 (IPv4-mapped IPv6) fail-closed
        if (h.startsWith("::ffff:") || h.startsWith("0:0:0:0:0:ffff:") || h.startsWith("0000:0000:0000:0000:0000:ffff:")) {
            return true;
        }
        String first = h.split(":", -1)[0];
        if (!first.isEmpty() && first.length() <= 4 && first.matches("^[0-9a-f]+$")) {
            int val = Integer.parseInt(first, 16);
            if ((val & 0xfe00) == 0xfc00) return true; // fc00::/7 (ULA)
            if ((val & 0xffc0) == 0xfe80) return true; // fe80::/10 (link-local)
            if ((val & 0xff00) == 0xff00) return true; // ff00::/8 (multicast)
        }
        return false;
    }

    private static boolean isObfuscatedIpLiteral(String host) {
        if (host.matches("^\\d+$") || host.matches("(?i)^0x[0-9a-f]+$")) return true;
        String[] parts = host.split("\\.", -1);
        if (parts.length >= 2 && parts.length <= 4) {
            boolean allNumeric = true;
            boolean hasObfuscation = parts.length != 4;
            for (int i = 0; i < parts.length; i++) {
                String p = parts[i];
                if (!p.matches("(?i)^(0x[0-9a-f]+|0[0-7]+|\\d+)$")) {
                    allNumeric = false;
                    break;
                }
                if (p.toLowerCase(Locale.ROOT).startsWith("0x") || (p.length() > 1 && p.startsWith("0"))) {
                    hasObfuscation = true;
                }
            }
            if (allNumeric && hasObfuscation) return true;
        }
        return false;
    }

    private static String stripTrailingDots(String s) {
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == '.') end--;
        return s.substring(0, end);
    }

    // =========================================================================
    // Indicator-Only Zero-PII Serializer (`fullTextBytesHeld=0`, `piiExcluded=true`)
    // =========================================================================

    public static boolean containsSecretOrRawPiiText(String text) {
        if (text == null || text.isEmpty()) return false;
        for (int i = 0; i < SECRET_OR_PII_PATTERNS.size(); i++) {
            if (SECRET_OR_PII_PATTERNS.get(i).matcher(text).find()) {
                return true;
            }
        }
        return false;
    }

    @SuppressWarnings("unchecked")
    public static String findForbiddenRawPiiKey(Map<String, Object> map) {
        if (map == null) return null;
        for (Map.Entry<String, Object> e : map.entrySet()) {
            String key = e.getKey();
            if (key != null) {
                String norm = key.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]", "");
                if (FORBIDDEN_PII_OR_SECRET_KEYS.contains(norm)) {
                    return key;
                }
            }
            Object v = e.getValue();
            if (v instanceof Map) {
                String nested = findForbiddenRawPiiKey((Map<String, Object>) v);
                if (nested != null) return nested;
            } else if (v instanceof String && containsSecretOrRawPiiText((String) v)) {
                return key != null ? key : "rawPiiValue";
            }
        }
        return null;
    }

    public static SerializedIndicator serializeNonPiiIndicator(
            NonPiiIndicator indicator, Map<String, Object> extraGuardCheck) {
        if (extraGuardCheck != null) {
            String badKey = findForbiddenRawPiiKey(extraGuardCheck);
            if (badKey != null) {
                return new SerializedIndicator(false, "PII_OR_SECRET_REJECTED",
                        "Fail-closed zero-PII guard: forbidden raw/secret field '" + badKey + "' rejected.",
                        null, null);
            }
        }
        if (indicator == null || indicator.kind == null) {
            return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                    "Indicator is required.", null, null);
        }

        Map<String, Object> canonical = new LinkedHashMap<String, Object>();
        if ("k-anonymity-prefix32".equals(indicator.kind)) {
            String prefix = indicator.hashPrefix32 != null ? indicator.hashPrefix32.trim().toLowerCase(Locale.ROOT) : "";
            if (!HEX_8.matcher(prefix).matches()) {
                return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                        "k-anonymity-prefix32 requires an exact 8-char lowercase hex SHA-256 prefix.", null, null);
            }
            canonical.put("kind", indicator.kind);
            canonical.put("hashPrefix32", prefix);
        } else if ("sha256-hash".equals(indicator.kind)) {
            String hash = indicator.sha256 != null ? indicator.sha256.trim().toLowerCase(Locale.ROOT) : "";
            if (!HEX_64.matcher(hash).matches()) {
                return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                        "sha256-hash requires an exact 64-char lowercase hex SHA-256 digest.", null, null);
            }
            canonical.put("kind", indicator.kind);
            canonical.put("sha256", hash);
        } else if ("public-domain-dns".equals(indicator.kind)) {
            String domain = indicator.domain != null
                    ? stripTrailingDots(indicator.domain.trim().toLowerCase(Locale.ROOT)) : "";
            if (!PUBLIC_DOMAIN_PATTERN.matcher(domain).matches()) {
                return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                        "Invalid public domain for DNS/HTTPS domain proof.", null, null);
            }
            SsrfValidationResult ssrf = validateSsrfSafeHttpsUrl("https://" + domain + "/");
            if (!ssrf.ok) {
                return new SerializedIndicator(false, "PII_OR_SECRET_REJECTED", ssrf.reason, null, null);
            }
            String recType = indicator.recordType != null ? indicator.recordType : "TXT";
            canonical.put("kind", indicator.kind);
            canonical.put("domain", domain);
            canonical.put("recordType", recType);
        } else if ("public-url-metadata".equals(indicator.kind)) {
            SsrfValidationResult ssrf = validateSsrfSafeHttpsUrl(indicator.url);
            if (!ssrf.ok || ssrf.normalizedUrl == null) {
                return new SerializedIndicator(false, "PII_OR_SECRET_REJECTED", ssrf.reason, null, null);
            }
            try {
                URI u = new URI(ssrf.normalizedUrl);
                String cleanPath = u.getRawPath();
                if (cleanPath == null || cleanPath.isEmpty()) cleanPath = "/";
                String cleanUrl = "https://" + ssrf.hostname + cleanPath;
                canonical.put("kind", indicator.kind);
                canonical.put("url", cleanUrl);
            } catch (Exception e) {
                return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                        "Invalid public URL metadata.", null, null);
            }
        } else if ("public-handle-ioc".equals(indicator.kind)) {
            String platform = indicator.platform != null ? indicator.platform.trim().toLowerCase(Locale.ROOT) : "";
            String handle = indicator.handle != null
                    ? indicator.handle.trim().replaceFirst("^@+", "").toLowerCase(Locale.ROOT) : "";
            if (!PLATFORM_PATTERN.matcher(platform).matches() || !HANDLE_PATTERN.matcher(handle).matches()) {
                return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                        "public-handle-ioc requires canonical platform and handle without whitespace or raw text.",
                        null, null);
            }
            canonical.put("kind", indicator.kind);
            canonical.put("platform", platform);
            canonical.put("handle", handle);
        } else if ("package-id".equals(indicator.kind)) {
            String pkg = indicator.packageName != null ? indicator.packageName.trim() : "";
            if (!ANDROID_PKG_PATTERN.matcher(pkg).matches()) {
                return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                        "package-id requires a canonical Android package name.", null, null);
            }
            canonical.put("kind", indicator.kind);
            canonical.put("packageName", pkg);
        } else {
            return new SerializedIndicator(false, "INVALID_INDICATOR_FORMAT",
                    "Unsupported indicator kind '" + indicator.kind + "'.", null, null);
        }

        String serializedJson = KikenSaitoJson.stringify(canonical);
        if (containsSecretOrRawPiiText(serializedJson)) {
            return new SerializedIndicator(false, "PII_OR_SECRET_REJECTED",
                    "Fail-closed zero-PII guard: serialized indicator matched secret/phone/email pattern.",
                    null, null);
        }
        String digest = "sha256:" + KikenSaitoJson.sha256Hex(serializedJson);
        return new SerializedIndicator(true, "OK",
                "Canonical non-PII indicator verified (fullTextBytesHeld=0, piiExcluded=true).",
                serializedJson, digest);
    }

    // =========================================================================
    // Guarded Tier 2 `executeReviewedExternalLookup`
    // =========================================================================

    @SuppressWarnings("unchecked")
    public static LookupResponse executeReviewedExternalLookup(LookupRequest req) {
        final long startedAt = System.currentTimeMillis();
        final String nowIso = (req.nowIso != null && !req.nowIso.trim().isEmpty())
                ? req.nowIso : Instant.now().toString();
        final HogoEgressConfig config = req.egressConfig != null
                ? req.egressConfig
                : HogoEgressConfig.createDefault(HogoEgressMode.REVIEWED_HYBRID, nowIso, null);
        final DeploymentMode deploymentMode = req.deploymentMode != null
                ? req.deploymentMode : DeploymentMode.COMMERCIAL;
        final ReviewedEndpointSpec endpoint = REVIEWED_ENDPOINT_BY_ID.get(req.endpointId);
        final String indKind = req.indicator != null && req.indicator.kind != null ? req.indicator.kind : "unknown";

        // Step 1: Indicator-only zero-PII audit FIRST (always fail-closed)
        final SerializedIndicator serialized = serializeNonPiiIndicator(req.indicator, req.extraGuardCheck);
        if (!serialized.ok || serialized.serializedJson == null || serialized.indicatorDigest == null) {
            String rejDigest = "sha256:" + KikenSaitoJson.sha256Hex("rejected:" + indKind);
            return new LookupResponse(false, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.BLOCKED_PII, 0, true, rejDigest, serialized.reason));
        }

        // Step 2: `local-only` bypass — strictly 0 outbound requests!
        if (config.egressMode == HogoEgressMode.LOCAL_ONLY) {
            return new LookupResponse(true, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.SKIPPED_LOCAL_ONLY, 0, true, serialized.indicatorDigest,
                            "HogoEgressConfig.egressMode=local-only: skipped external lookup (0 outbound requests)."));
        }

        // Step 3: Endpoint review & commercial FeedLicensePolicy check
        if (endpoint == null || !endpoint.enabled) {
            return new LookupResponse(false, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.BLOCKED_LICENSE, 0, true, serialized.indicatorDigest,
                            "Fail-closed: endpoint '" + req.endpointId + "' is not in reviewed allowlist or is disabled."));
        }

        FeedLicenseEvaluationResult lic = evaluateFeedLicensePolicy(
                endpoint.feedId, deploymentMode, false, null, "metadata");
        if (!lic.allowed) {
            return new LookupResponse(false, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.BLOCKED_LICENSE, 0, true, serialized.indicatorDigest, lic.reason));
        }

        // Step 4: SSRF fail-closed HTTPS-only URL check + origin pinning
        String targetUrl = (req.targetUrlOverride != null && !req.targetUrlOverride.trim().isEmpty())
                ? req.targetUrlOverride.trim() : endpoint.endpointUrl;
        final SsrfValidationResult ssrf = validateSsrfSafeHttpsUrl(targetUrl);
        if (!ssrf.ok || ssrf.normalizedUrl == null) {
            return new LookupResponse(false, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.BLOCKED_SSRF, 0, true, serialized.indicatorDigest, ssrf.reason));
        }

        if (!endpoint.allowDynamicPublicDomainHost) {
            String expectedOrigin = extractOrigin(endpoint.endpointUrl);
            String actualOrigin = extractOrigin(ssrf.normalizedUrl);
            if (expectedOrigin == null || !expectedOrigin.equals(actualOrigin)) {
                return new LookupResponse(false, false, true, null, null,
                        buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                                GaibuShokaiStatus.BLOCKED_SSRF, 0, true, serialized.indicatorDigest,
                                "Fail-closed SSRF guard: origin '" + actualOrigin
                                        + "' does not match reviewed endpoint origin '" + expectedOrigin + "'."));
            }
        }

        // Step 5: Guarded HTTPS execution with per-domain timeout & clean Tier 1 local fallback
        int requestedTimeout = req.timeoutMs != null
                ? req.timeoutMs.intValue()
                : Math.min(endpoint.timeoutMs, req.taishoDomain.tier2LookupBudgetMs);
        final int effectiveTimeoutMs = Math.max(50, Math.min(requestedTimeout, req.taishoDomain.endToEndHardBudgetMs));

        final String method = (req.method != null && !req.method.isEmpty())
                ? req.method
                : (("sha256-hash".equals(indKind) || "k-anonymity-prefix32".equals(indKind)) ? "POST" : "GET");

        final Map<String, String> headers = new LinkedHashMap<String, String>();
        headers.put("Accept", "application/json, application/dns-json, text/plain, text/html");
        if ("POST".equals(method)) {
            headers.put("Content-Type", "application/json");
        }
        final String postBody = "POST".equals(method) ? serialized.serializedJson : null;
        final GaibuHttpTransport transport = req.transport != null ? req.transport : DEFAULT_HTTPS_TRANSPORT;

        Future<HttpTransportResponse> future = LOOKUP_EXECUTOR.submit(new Callable<HttpTransportResponse>() {
            @Override
            public HttpTransportResponse call() throws Exception {
                return transport.send(ssrf.normalizedUrl, method, postBody, headers, effectiveTimeoutMs);
            }
        });

        try {
            HttpTransportResponse response = future.get(effectiveTimeoutMs, TimeUnit.MILLISECONDS);
            if (response == null || response.statusCode < 200 || response.statusCode >= 300) {
                int code = response != null ? response.statusCode : 0;
                return new LookupResponse(false, false, true, null, null,
                        buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                                GaibuShokaiStatus.FALLBACK_HTTP_ERROR, code, true, serialized.indicatorDigest,
                                "Upstream HTTP " + code + "; cleanly fell back to Tier 1 local verdict."));
            }

            Map<String, Object> parsedJson = null;
            if (response.body != null && !response.body.trim().isEmpty()) {
                try {
                    Object parsed = KikenSaitoJson.parse(response.body);
                    if (parsed instanceof Map) {
                        parsedJson = (Map<String, Object>) parsed;
                    }
                } catch (Exception ignored) {
                    parsedJson = null;
                }
            }

            return new LookupResponse(true, true, false, parsedJson, response.body,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.OK, response.statusCode, false, serialized.indicatorDigest, null));
        } catch (TimeoutException timeoutEx) {
            future.cancel(true);
            return new LookupResponse(false, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.FALLBACK_TIMEOUT, 0, true, serialized.indicatorDigest,
                            "Tier 2 lookup timed out after " + effectiveTimeoutMs
                                    + "ms; cleanly fell back to Tier 1 local verdict."));
        } catch (ExecutionException execEx) {
            Throwable cause = execEx.getCause();
            boolean isTimeout = cause instanceof java.net.SocketTimeoutException
                    || (cause != null && cause.getMessage() != null
                            && cause.getMessage().toLowerCase(Locale.ROOT).contains("timeout"));
            return new LookupResponse(false, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            isTimeout ? GaibuShokaiStatus.FALLBACK_TIMEOUT : GaibuShokaiStatus.FALLBACK_HTTP_ERROR,
                            0, true, serialized.indicatorDigest,
                            isTimeout
                                    ? "Tier 2 lookup timed out; cleanly fell back to Tier 1 local verdict."
                                    : "Tier 2 network error; cleanly fell back to Tier 1 local verdict."));
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            future.cancel(true);
            return new LookupResponse(false, false, true, null, null,
                    buildReceipt(startedAt, nowIso, config, req.endpointId, req.taishoDomain, indKind,
                            GaibuShokaiStatus.FALLBACK_TIMEOUT, 0, true, serialized.indicatorDigest,
                            "Tier 2 lookup interrupted; cleanly fell back to Tier 1 local verdict."));
        }
    }

    private static final GaibuHttpTransport DEFAULT_HTTPS_TRANSPORT = new GaibuHttpTransport() {
        @Override
        public HttpTransportResponse send(
                String urlStr,
                String method,
                String jsonBodyOrNull,
                Map<String, String> headers,
                int timeoutMs) throws IOException {
            // Re-verify SSRF and resolved IPs right before opening connection (prevents DNS rebinding)
            SsrfValidationResult ssrf = validateSsrfSafeHttpsUrl(urlStr);
            if (!ssrf.ok || ssrf.hostname == null) {
                throw new IOException("SSRF blocked: " + ssrf.reason);
            }
            InetAddress[] addrs = InetAddress.getAllByName(ssrf.hostname);
            for (int i = 0; i < addrs.length; i++) {
                InetAddress addr = addrs[i];
                if (addr.isAnyLocalAddress() || addr.isLoopbackAddress()
                        || addr.isLinkLocalAddress() || addr.isSiteLocalAddress()
                        || addr.isMulticastAddress()) {
                    throw new IOException("SSRF DNS rebinding guard blocked resolved address");
                }
                String hostAddr = addr.getHostAddress();
                int[] v4 = parseIpv4Octets(hostAddr);
                if (v4 != null && isPrivateOrReservedIpv4(v4)) {
                    throw new IOException("SSRF DNS rebinding guard blocked private IPv4");
                }
                if (isPrivateOrReservedIpv6(hostAddr)) {
                    throw new IOException("SSRF DNS rebinding guard blocked private IPv6");
                }
            }

            URL url = new URL(ssrf.normalizedUrl);
            HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
            try {
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod(method);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);
                for (Map.Entry<String, String> h : headers.entrySet()) {
                    conn.setRequestProperty(h.getKey(), h.getValue());
                }
                if ("POST".equals(method) && jsonBodyOrNull != null) {
                    conn.setDoOutput(true);
                    byte[] payload = jsonBodyOrNull.getBytes(StandardCharsets.UTF_8);
                    OutputStream os = conn.getOutputStream();
                    try {
                        os.write(payload);
                    } finally {
                        os.close();
                    }
                }
                int status = conn.getResponseCode();
                InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String body = readBoundedUtf8(is, MAX_RESPONSE_BYTES);
                return new HttpTransportResponse(status, body);
            } finally {
                conn.disconnect();
            }
        }
    };

    private static String readBoundedUtf8(InputStream is, int maxBytes) throws IOException {
        if (is == null) return "";
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int total = 0;
            int n;
            while ((n = is.read(buf)) >= 0) {
                int toWrite = Math.min(n, maxBytes - total);
                if (toWrite > 0) {
                    out.write(buf, 0, toWrite);
                    total += toWrite;
                }
                if (total >= maxBytes) break;
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            is.close();
        }
    }

    private static String extractOrigin(String urlStr) {
        try {
            URI u = new URI(urlStr);
            String scheme = u.getScheme() != null ? u.getScheme().toLowerCase(Locale.ROOT) : "";
            String host = u.getHost() != null ? stripTrailingDots(u.getHost().toLowerCase(Locale.ROOT)) : "";
            int port = u.getPort();
            String portPart = (port == -1 || ("https".equals(scheme) && port == 443)) ? "" : (":" + port);
            return scheme + "://" + host + portPart;
        } catch (Exception e) {
            return null;
        }
    }

    private static GaibuShokaiReceipt buildReceipt(
            long startedAt,
            String nowIso,
            HogoEgressConfig config,
            String endpointId,
            SagiBougyoDomain taishoDomain,
            String indicatorKind,
            GaibuShokaiStatus kekkaJotai,
            int httpStatus,
            boolean fallbackToLocal,
            String indicatorDigest,
            String blockRiyu) {
        long latencyMs = Math.max(0L, System.currentTimeMillis() - startedAt);
        String receiptId = "gaibu-" + taishoDomain.wireValue + "-"
                + KikenSaitoJson.sha256Hex(endpointId + "|" + indicatorDigest + "|" + nowIso + "|" + kekkaJotai.wireValue)
                        .substring(0, 12);
        Map<String, Object> cidMap = new LinkedHashMap<String, Object>();
        cidMap.put("receiptId", receiptId);
        cidMap.put("endpointId", endpointId);
        cidMap.put("configId", config.configId);
        cidMap.put("taishoDomain", taishoDomain.wireValue);
        cidMap.put("indicatorKind", indicatorKind);
        cidMap.put("indicatorDigest", indicatorDigest);
        cidMap.put("egressMode", config.egressMode.wireValue);
        cidMap.put("kekkaJotai", kekkaJotai.wireValue);
        cidMap.put("httpStatus", Integer.valueOf(httpStatus));
        cidMap.put("fullTextBytesHeld", Integer.valueOf(0));
        cidMap.put("piiExcluded", Boolean.TRUE);
        cidMap.put("fallbackToLocal", Boolean.valueOf(fallbackToLocal));
        String receiptCid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidMap));
        return new GaibuShokaiReceipt(
                receiptId, endpointId, config.configId, taishoDomain, indicatorKind, indicatorDigest,
                config.egressMode, kekkaJotai, httpStatus, latencyMs, fallbackToLocal, receiptCid, nowIso, blockRiyu);
    }

    // =========================================================================
    // Shared Helpers for the 6 Domain Guards
    // =========================================================================

    public static KikenSaitoHantei.RiskTier highestSignalRisk(List<SagiBougyoSignal> signals) {
        KikenSaitoHantei.RiskTier tier = KikenSaitoHantei.RiskTier.SAFE;
        for (int i = 0; i < signals.size(); i++) {
            tier = KikenSaitoHantei.RiskTier.max(tier, signals.get(i).severity);
        }
        return tier;
    }

    public static List<String> collectMatchedFeeds(List<SagiBougyoSignal> signals) {
        Set<String> set = new LinkedHashSet<String>();
        for (int i = 0; i < signals.size(); i++) {
            set.addAll(signals.get(i).feeds);
        }
        List<String> list = new ArrayList<String>(set);
        Collections.sort(list);
        return Collections.unmodifiableList(list);
    }

    public static List<String> extractHttpUrlsFromText(String text) {
        if (text == null || text.isEmpty()) return Collections.emptyList();
        Set<String> out = new LinkedHashSet<String>();
        Matcher m = HTTP_URL_EXTRACTOR.matcher(text);
        while (m.find()) {
            String raw = m.group().replaceAll("[.,;:!?]+$", "");
            if (!raw.isEmpty()) out.add(raw);
        }
        return new ArrayList<String>(out);
    }

    public static SagiBougyoWarningPayload buildNonDefamatoryWarningPayload(
            SagiBougyoDomain domain,
            KikenSaitoHantei.RiskTier riskTier,
            List<SagiBougyoSignal> signals,
            String freshnessTimestamp) {
        if (riskTier == KikenSaitoHantei.RiskTier.SAFE) return null;
        KikenSaitoHantei.ConfirmationMode confirmationMode = KikenSaitoHantei.mapRiskTierToConfirmationMode(riskTier);
        List<String> matchedFeeds = collectMatchedFeeds(signals);
        List<String> feedsOrDefault = matchedFeeds.isEmpty()
                ? Collections.singletonList("local-sagi-bougyo-heuristics") : matchedFeeds;
        List<String> reasonsJa = new ArrayList<String>(signals.size());
        for (int i = 0; i < signals.size(); i++) {
            reasonsJa.add(signals.get(i).summaryJa);
        }
        String headlineJa = headlineFor(domain, riskTier);
        String descriptionJa =
                "公開脅威インテリジェンス・公的注意喚起またはローカル検証シグナルに基づきリスクが検知されました。"
                        + "認証情報・ワンタイムパスワード・金銭送金・アプリ導入を行う前に公式窓口をご確認ください（誤検知の場合は報告できます）。";
        return new SagiBougyoWarningPayload(
                domain, riskTier, confirmationMode, headlineJa, descriptionJa,
                feedsOrDefault, reasonsJa, freshnessTimestamp);
    }

    private static String headlineFor(SagiBougyoDomain domain, KikenSaitoHantei.RiskTier tier) {
        switch (domain) {
            case MEIWAKU_MAIL:
                if (tier == KikenSaitoHantei.RiskTier.CAUTION) return "注意が必要なメールの特徴が検知されています";
                if (tier == KikenSaitoHantei.RiskTier.WARNING) return "フィッシングまたは迷惑メールとして報告・検知されています";
                return "フィッシングまたは高リスクの迷惑メールとして報告・検知されています";
            case MEIWAKU_SMS:
                if (tier == KikenSaitoHantei.RiskTier.CAUTION) return "注意が必要な SMS の特徴が検知されています";
                if (tier == KikenSaitoHantei.RiskTier.WARNING) return "なりすましまたは迷惑 SMS として報告・検知されています";
                return "なりすまし・不正誘導 SMS として報告・検知されています";
            case MEIWAKU_DENWA:
                if (tier == KikenSaitoHantei.RiskTier.CAUTION) return "注意が必要な電話番号の特徴が検知されています";
                if (tier == KikenSaitoHantei.RiskTier.WARNING) return "迷惑電話・なりすまし着信の可能性がある番号として検知されています";
                return "警察・公的機関なりすまし等の高リスク番号として報告・検知されています";
            case NISE_APURI:
                if (tier == KikenSaitoHantei.RiskTier.CAUTION) return "注意が必要なアプリ権限・メタデータが検知されています";
                if (tier == KikenSaitoHantei.RiskTier.WARNING) return "偽アプリまたはリスクの高い APK として報告・検知されています";
                return "不正アプリまたは署名不一致 APK として報告・検知されています";
            case NISE_KOUKOKU:
                if (tier == KikenSaitoHantei.RiskTier.CAUTION) return "注意が必要な広告遷移・勧誘パターンが検知されています";
                if (tier == KikenSaitoHantei.RiskTier.WARNING) return "偽広告・偽通販または無登録勧誘として報告・検知されています";
                return "公的注意喚起・悪性広告リストに一致するリスクが検知されています";
            case NISE_AKAUNTO:
            default:
                if (tier == KikenSaitoHantei.RiskTier.CAUTION) return "公式ドメイン証明が未確認のアカウントとして検知されています";
                if (tier == KikenSaitoHantei.RiskTier.WARNING) return "なりすましアカウントの可能性が高い特徴が検知されています";
                return "なりすましまたは不正アカウントとして報告・検知されています";
        }
    }

    public static Map<String, Object> buildBaseHanteiJsonMap(
            SagiBougyoDomain domain,
            String hanteiId,
            KikenSaitoHantei.RiskTier riskTier,
            KikenSaitoHantei.ConfirmationMode confirmationMode,
            HogoEgressMode egressMode,
            List<SagiBougyoSignal> signals,
            List<String> matchedFeeds,
            List<GaibuShokaiReceipt> externalReceipts,
            String evaluatedAt,
            String hanteiCid) {
        Map<String, Object> m = new LinkedHashMap<String, Object>();
        m.put("domain", domain.wireValue);
        m.put("hanteiId", hanteiId);
        m.put("riskTier", riskTier.wireValue);
        m.put("confirmationMode", confirmationMode.wireValue);
        m.put("egressMode", egressMode.wireValue);
        m.put("fullTextBytesHeld", Integer.valueOf(0));
        m.put("piiExcluded", Boolean.TRUE);
        List<Object> sigList = new ArrayList<Object>(signals.size());
        for (int i = 0; i < signals.size(); i++) {
            sigList.add(signals.get(i).toJsonMap());
        }
        m.put("signals", sigList);
        m.put("matchedFeeds", matchedFeeds);
        List<Object> recList = new ArrayList<Object>(externalReceipts.size());
        for (int i = 0; i < externalReceipts.size(); i++) {
            recList.add(externalReceipts.get(i).toJsonMap());
        }
        m.put("externalReceipts", recList);
        m.put("evaluatedAt", evaluatedAt);
        m.put("hanteiCid", hanteiCid);
        return m;
    }

    private SagiBougyoGaibuShokai() {}
}
