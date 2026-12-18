package network.awai.platform;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Verified local snapshot loader and fail-closed commercial {@code FeedLicensePolicy} gate for
 * Awai OS WebView 157 dangerous-site protection ({@code awai-os-webview157-kiken-saito/v1},
 * {@code kiken-saito-snapshot/v1}, AWAI-4447 / ADR-0018).
 *
 * <p>Security invariants:
 * <ul>
 *   <li>Computes and verifies canonical SHA-256 ({@code snapshotSha256}) BEFORE loading into memory;
 *       tampered or corrupted snapshots fail closed.</li>
 *   <li>Enforces commercial {@code FeedLicensePolicy}: rejects {@code google-safe-browsing},
 *       {@code openphish-community}, and {@code spamhaus-dbl} in {@code commercial} mode.</li>
 *   <li>Strictly prevents {@code jpcert-phishurl-list} from appearing in any direct live block
 *       hash-prefix table.</li>
 *   <li>Keeps paid {@code google-web-risk} slot disabled by default ({@code requiresPaidContract=true},
 *       {@code credentialCardRequired=true}).</li>
 *   <li>Zero network I/O APIs.</li>
 * </ul>
 */
public final class KikenSaitoSnapshot {
    public static final String CONTRACT_VERSION = "awai-os-webview157-kiken-saito/v1";
    public static final String SCHEMA_VERSION = "kiken-saito-snapshot/v1";
    public static final String SNAPSHOT_RELATIVE_PATH = "kiken-saito/snapshot-v1.json";
    public static final int HASH_PREFIX_BITS = 64;
    public static final int MIN_SHARED_HOSTING_APEXES = 33;
    public static final int MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

    public static final Set<String> REJECTED_NON_COMMERCIAL_FEEDS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "google-safe-browsing",
                    "openphish-community",
                    "spamhaus-dbl")));

    /**
     * All 12 commercial-restricted feeds of {@code awai-os-kiken-saito-delta/v1}
     * ({@code rejectedCommercialFeeds}); always rejected fail-closed in {@code commercial} mode.
     */
    public static final Set<String> REJECTED_COMMERCIAL_RESTRICTED_FEEDS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "google-safe-browsing",
                    "jpnumber-scrape",
                    "koodous-commercial",
                    "openphish-community",
                    "opensanctions-cc-by-nc",
                    "spamhaus-dbl",
                    "spamhaus-zen",
                    "surbl",
                    "telnavi-scrape",
                    "uribl",
                    "virustotal-free-commercial",
                    "whoscall-scrape")));

    public static final Set<String> HISTORICAL_CORPUS_NO_DIRECT_BLOCK_FEEDS = Collections.unmodifiableSet(
            new HashSet<String>(Collections.singletonList("jpcert-phishurl-list")));

    public static final String PAID_EXTENSION_SLOT_FEED = "google-web-risk";

    public static final Set<String> COMMERCIAL_SAFE_FREE_FEEDS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "urlhaus",
                    "threatfox",
                    "hagezi-tif",
                    "phishing-army",
                    "digitalside-threat-intel",
                    "phishstats",
                    "phishing-database",
                    "metamask-eth-phishing-detect",
                    "phishdestroy",
                    "scamsniffer-public",
                    "jpcert-phishurl-list",
                    "antiphishing-jp-rss",
                    "tranco-top-1m",
                    "ct-log-signal",
                    "rdap-nrd-signal",
                    // kiken-saito-delta/v1 (AWAI-4497): AWAI-4461 2-hop infra clusters and
                    // commercial-OK primary government sanctions (OFAC/UK/EU/CA) domain indicators.
                    "kiban-infra-2hop",
                    "wave10-gov-sanctions",
                    // Live base snapshot (AWAI-4497 real-device bootstrap): commercial-safe-free feeds
                    // admitted by cloud-itonami/itonami src/lib/kiken-saito-feed-policy.ts.
                    "caa-ccj-fake-shop",
                    "echap-stalkerware",
                    "exodus-privacy",
                    "fsa-jp-unregistered")));

    private static final Set<String> ALLOWED_ROOT_KEYS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "schemaVersion",
                    "snapshotId",
                    "deploymentMode",
                    "compiledAt",
                    "hashPrefixBits",
                    "activeFeeds",
                    "feedFreshness",
                    "urlHashPrefixes",
                    "hostHashPrefixes",
                    "web3HostHashPrefixes",
                    "allowlistHostHashes",
                    "sharedHostingApexes",
                    "japanBrandRules",
                    "confusableMap",
                    "historicalBrandCorpus",
                    "snapshotSha256")));

    private static final Set<String> ALLOWED_SECTORS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "megabank",
                    "payment-card",
                    "telecom",
                    "ec-logistics",
                    "government-tax")));

    private static final Pattern HEX_16 = Pattern.compile("^[0-9a-f]{16}$");
    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern CREDENTIAL_CARD_PATTERN = Pattern.compile("^(kagi://|card:)[a-zA-Z0-9._:/-]{3,128}$");

    public static final class SnapshotValidationException extends RuntimeException {
        public final String code;

        public SnapshotValidationException(String code, String message) {
            super(code + ": " + message);
            this.code = code;
        }
    }

    /**
     * Explicit opt-in admission flags for paid extension slots (default disabled:
     * {@code hasPaidContract=false}, {@code credentialCardId=null}).
     */
    public static final class LicenseAdmissionOptions {
        public static final LicenseAdmissionOptions COMMERCIAL_DEFAULT =
                new LicenseAdmissionOptions("commercial", false, null);

        public final String enforcedDeploymentMode;
        public final boolean hasPaidContract;
        public final String credentialCardId;

        public LicenseAdmissionOptions(
                String enforcedDeploymentMode,
                boolean hasPaidContract,
                String credentialCardId) {
            this.enforcedDeploymentMode = enforcedDeploymentMode;
            this.hasPaidContract = hasPaidContract;
            this.credentialCardId = credentialCardId;
        }

        public boolean hasValidCredentialCard() {
            return credentialCardId != null
                    && CREDENTIAL_CARD_PATTERN.matcher(credentialCardId.trim()).matches();
        }
    }

    public static final class FeedFreshnessRecord {
        public final String feedId;
        public final String feedMei;
        public final String role;
        public final String fetchedAt;
        public final String publishedAt;
        public final long entryCount;

        public FeedFreshnessRecord(
                String feedId,
                String feedMei,
                String role,
                String fetchedAt,
                String publishedAt,
                long entryCount) {
            this.feedId = feedId;
            this.feedMei = feedMei;
            this.role = role;
            this.fetchedAt = fetchedAt;
            this.publishedAt = publishedAt;
            this.entryCount = entryCount;
        }
    }

    public static final class HashPrefixEntry {
        public final String hashPrefix;
        public final List<String> feeds;
        public final String category;

        public HashPrefixEntry(String hashPrefix, List<String> feeds, String category) {
            this.hashPrefix = hashPrefix;
            this.feeds = Collections.unmodifiableList(feeds);
            this.category = category;
        }
    }

    public static final class JapanBrandRule {
        public final String brandId;
        public final String brandNameJa;
        public final String sector;
        public final List<String> officialDomains;
        public final List<String> tokens;
        public final List<String> targetSkeletons;

        public JapanBrandRule(
                String brandId,
                String brandNameJa,
                String sector,
                List<String> officialDomains,
                List<String> tokens,
                List<String> targetSkeletons) {
            this.brandId = brandId;
            this.brandNameJa = brandNameJa;
            this.sector = sector;
            this.officialDomains = Collections.unmodifiableList(officialDomains);
            this.tokens = Collections.unmodifiableList(tokens);
            this.targetSkeletons = Collections.unmodifiableList(targetSkeletons);
        }
    }

    public static final class HistoricalBrandCorpusSummary {
        public final String feedId;
        public final boolean directLiveBlockDisabled;
        public final long analyzedCount;
        public final List<String> topBrandIds;
        public final String updatedAt;

        public HistoricalBrandCorpusSummary(
                String feedId,
                boolean directLiveBlockDisabled,
                long analyzedCount,
                List<String> topBrandIds,
                String updatedAt) {
            this.feedId = feedId;
            this.directLiveBlockDisabled = directLiveBlockDisabled;
            this.analyzedCount = analyzedCount;
            this.topBrandIds = Collections.unmodifiableList(topBrandIds);
            this.updatedAt = updatedAt;
        }
    }

    public final String schemaVersion;
    public final String snapshotId;
    public final String deploymentMode;
    public final String compiledAt;
    public final int hashPrefixBits;
    public final List<String> activeFeeds;
    public final List<FeedFreshnessRecord> feedFreshness;
    public final List<HashPrefixEntry> urlHashPrefixes;
    public final List<HashPrefixEntry> hostHashPrefixes;
    public final List<HashPrefixEntry> web3HostHashPrefixes;
    public final List<String> allowlistHostHashes;
    public final List<String> sharedHostingApexes;
    public final List<JapanBrandRule> japanBrandRules;
    public final Map<String, String> confusableMap;
    public final HistoricalBrandCorpusSummary historicalBrandCorpus;
    public final String snapshotSha256;

    private KikenSaitoSnapshot(
            String schemaVersion,
            String snapshotId,
            String deploymentMode,
            String compiledAt,
            int hashPrefixBits,
            List<String> activeFeeds,
            List<FeedFreshnessRecord> feedFreshness,
            List<HashPrefixEntry> urlHashPrefixes,
            List<HashPrefixEntry> hostHashPrefixes,
            List<HashPrefixEntry> web3HostHashPrefixes,
            List<String> allowlistHostHashes,
            List<String> sharedHostingApexes,
            List<JapanBrandRule> japanBrandRules,
            Map<String, String> confusableMap,
            HistoricalBrandCorpusSummary historicalBrandCorpus,
            String snapshotSha256) {
        this.schemaVersion = schemaVersion;
        this.snapshotId = snapshotId;
        this.deploymentMode = deploymentMode;
        this.compiledAt = compiledAt;
        this.hashPrefixBits = hashPrefixBits;
        this.activeFeeds = Collections.unmodifiableList(activeFeeds);
        this.feedFreshness = Collections.unmodifiableList(feedFreshness);
        this.urlHashPrefixes = Collections.unmodifiableList(urlHashPrefixes);
        this.hostHashPrefixes = Collections.unmodifiableList(hostHashPrefixes);
        this.web3HostHashPrefixes = Collections.unmodifiableList(web3HostHashPrefixes);
        this.allowlistHostHashes = Collections.unmodifiableList(allowlistHostHashes);
        this.sharedHostingApexes = Collections.unmodifiableList(sharedHostingApexes);
        this.japanBrandRules = Collections.unmodifiableList(japanBrandRules);
        this.confusableMap = Collections.unmodifiableMap(confusableMap);
        this.historicalBrandCorpus = historicalBrandCorpus;
        this.snapshotSha256 = snapshotSha256;
    }

    /**
     * Resolves {@code filesDir/kiken-saito/snapshot-v1.json} on Android device storage.
     */
    public static File resolveSnapshotFile(File filesDir) {
        if (filesDir == null) {
            throw new SnapshotValidationException("INVALID_FILES_DIR", "filesDir is null");
        }
        return new File(new File(filesDir, "kiken-saito"), "snapshot-v1.json");
    }

    /**
     * Loads and verifies {@code filesDir/kiken-saito/snapshot-v1.json} in strict commercial mode.
     */
    public static KikenSaitoSnapshot loadFromFilesDir(File filesDir) throws IOException {
        return loadFromFile(resolveSnapshotFile(filesDir), LicenseAdmissionOptions.COMMERCIAL_DEFAULT);
    }

    public static KikenSaitoSnapshot loadFromFile(File snapshotFile, LicenseAdmissionOptions options)
            throws IOException {
        if (snapshotFile == null || !snapshotFile.isFile()) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_FILE_MISSING",
                    "Verified snapshot file does not exist: " + snapshotFile);
        }
        byte[] bytes;
        try (InputStream in = new FileInputStream(snapshotFile)) {
            bytes = readBounded(in, MAX_SNAPSHOT_BYTES);
        }
        return parseAndVerify(new String(bytes, StandardCharsets.UTF_8), options);
    }

    public static KikenSaitoSnapshot parseAndVerify(String json) {
        return parseAndVerify(json, LicenseAdmissionOptions.COMMERCIAL_DEFAULT);
    }

    public static KikenSaitoSnapshot parseAndVerify(String json, LicenseAdmissionOptions options) {
        LicenseAdmissionOptions opts = options != null ? options : LicenseAdmissionOptions.COMMERCIAL_DEFAULT;
        Map<String, Object> root;
        try {
            root = KikenSaitoJson.parseObject(json);
        } catch (IllegalArgumentException e) {
            throw new SnapshotValidationException("SNAPSHOT_JSON_INVALID", e.getMessage());
        }

        // Enforce additionalProperties: false from snapshotJsonSchema
        for (String key : root.keySet()) {
            if (!ALLOWED_ROOT_KEYS.contains(key)) {
                throw new SnapshotValidationException(
                        "SNAPSHOT_SCHEMA_UNKNOWN_KEY",
                        "Unexpected property in KikenSaitoSnapshotV1: " + key);
            }
        }

        // 1. Verify canonical SHA-256 BEFORE admitting payload into memory (fail-closed)
        String declaredSha256 = requireString(root, "snapshotSha256");
        if (!HEX_64.matcher(declaredSha256).matches()) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_SHA256_FORMAT_INVALID",
                    "snapshotSha256 must be 64 lowercase hex characters");
        }
        Map<String, Object> payloadWithoutHash = new LinkedHashMap<String, Object>();
        for (Map.Entry<String, Object> entry : root.entrySet()) {
            if (!"snapshotSha256".equals(entry.getKey())) {
                payloadWithoutHash.put(entry.getKey(), entry.getValue());
            }
        }
        String computedSha256 = KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(payloadWithoutHash));
        if (!computedSha256.equals(declaredSha256)) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_SHA256_MISMATCH",
                    "Integrity check failed: expected " + declaredSha256 + " but computed " + computedSha256);
        }

        // 2. Validate schema version, deploymentMode, hashPrefixBits, timestamps
        String schemaVersion = requireString(root, "schemaVersion");
        if (!SCHEMA_VERSION.equals(schemaVersion)) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_SCHEMA_VERSION_UNSUPPORTED",
                    "Unsupported schemaVersion: " + schemaVersion);
        }
        String snapshotId = requireString(root, "snapshotId");
        String deploymentMode = requireString(root, "deploymentMode");
        if (!"commercial".equals(deploymentMode) && !"research-offline".equals(deploymentMode)) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_DEPLOYMENT_MODE_INVALID",
                    "Unsupported deploymentMode: " + deploymentMode);
        }
        if ("commercial".equals(opts.enforcedDeploymentMode) && !"commercial".equals(deploymentMode)) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_COMMERCIAL_MODE_REQUIRED",
                    "Commercial WebView guard rejects non-commercial snapshot deploymentMode: " + deploymentMode);
        }
        String compiledAt = requireString(root, "compiledAt");
        long hashPrefixBits = requireLong(root, "hashPrefixBits");
        if (hashPrefixBits != HASH_PREFIX_BITS) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_HASH_BITS_INVALID",
                    "Expected hashPrefixBits=64, got " + hashPrefixBits);
        }

        List<String> activeFeeds = requireStringList(root, "activeFeeds");
        List<FeedFreshnessRecord> feedFreshness = parseFeedFreshness(root);
        List<HashPrefixEntry> urlHashPrefixes = parseHashPrefixList(root, "urlHashPrefixes");
        List<HashPrefixEntry> hostHashPrefixes = parseHashPrefixList(root, "hostHashPrefixes");
        List<HashPrefixEntry> web3HostHashPrefixes = parseHashPrefixList(root, "web3HostHashPrefixes");
        List<String> allowlistHostHashes = parseAllowlistHashes(root);
        List<String> sharedHostingApexes = requireStringList(root, "sharedHostingApexes");
        if (sharedHostingApexes.size() < MIN_SHARED_HOSTING_APEXES) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_SHARED_HOSTING_TOO_SMALL",
                    "Expected at least " + MIN_SHARED_HOSTING_APEXES + " sharedHostingApexes");
        }
        List<JapanBrandRule> japanBrandRules = parseJapanBrandRules(root);
        Map<String, String> confusableMap = parseConfusableMap(root);
        HistoricalBrandCorpusSummary historicalBrandCorpus = parseHistoricalCorpus(root);

        // 3. Enforce fail-closed FeedLicensePolicy across activeFeeds, feedFreshness, and all hash tables
        Set<String> allReferencedFeeds = new HashSet<String>(activeFeeds);
        for (FeedFreshnessRecord freshness : feedFreshness) {
            allReferencedFeeds.add(freshness.feedId);
        }
        enforceNoDirectBlockHistorical(urlHashPrefixes, allReferencedFeeds);
        enforceNoDirectBlockHistorical(hostHashPrefixes, allReferencedFeeds);
        enforceNoDirectBlockHistorical(web3HostHashPrefixes, allReferencedFeeds);

        String effectiveMode = opts.enforcedDeploymentMode != null ? opts.enforcedDeploymentMode : deploymentMode;
        for (String feedId : allReferencedFeeds) {
            enforceFeedLicense(feedId, effectiveMode, opts);
        }

        // Sort prefix tables defensively for deterministic binary search
        Collections.sort(urlHashPrefixes, HASH_ENTRY_COMPARATOR);
        Collections.sort(hostHashPrefixes, HASH_ENTRY_COMPARATOR);
        Collections.sort(web3HostHashPrefixes, HASH_ENTRY_COMPARATOR);
        Collections.sort(allowlistHostHashes);

        return new KikenSaitoSnapshot(
                schemaVersion,
                snapshotId,
                deploymentMode,
                compiledAt,
                (int) hashPrefixBits,
                activeFeeds,
                feedFreshness,
                urlHashPrefixes,
                hostHashPrefixes,
                web3HostHashPrefixes,
                allowlistHostHashes,
                sharedHostingApexes,
                japanBrandRules,
                confusableMap,
                historicalBrandCorpus,
                declaredSha256);
    }

    /**
     * Evaluates the fail-closed commercial {@code FeedLicensePolicy} for a single feed ID.
     */
    public static void enforceFeedLicense(
            String feedId,
            String deploymentMode,
            LicenseAdmissionOptions opts) {
        if (PAID_EXTENSION_SLOT_FEED.equals(feedId)) {
            if (!opts.hasPaidContract) {
                throw new SnapshotValidationException(
                        "FEED_PAID_CONTRACT_REQUIRED",
                        "Fail-closed: paid extension slot '" + feedId
                                + "' is disabled by default and requires an owner-approved paid contract.");
            }
            if (!opts.hasValidCredentialCard()) {
                throw new SnapshotValidationException(
                        "FEED_CREDENTIAL_CARD_REQUIRED",
                        "Fail-closed: paid extension slot '" + feedId
                                + "' requires an ADR-0093 Credential Card reference.");
            }
            return;
        }

        if ("commercial".equals(deploymentMode)) {
            if (REJECTED_NON_COMMERCIAL_FEEDS.contains(feedId)
                    || REJECTED_COMMERCIAL_RESTRICTED_FEEDS.contains(feedId)) {
                throw new SnapshotValidationException(
                        "FEED_NON_COMMERCIAL_REJECTED",
                        "Fail-closed (commercial): non-commercial feed '" + feedId
                                + "' is prohibited in commercial Awai OS snapshots.");
            }
            if (!COMMERCIAL_SAFE_FREE_FEEDS.contains(feedId)) {
                throw new SnapshotValidationException(
                        "FEED_UNKNOWN_FAIL_CLOSED",
                        "Fail-closed (commercial): unreviewed feed '" + feedId
                                + "' is not in the admitted commercial catalog.");
            }
        }
    }

    private static void enforceNoDirectBlockHistorical(
            List<HashPrefixEntry> entries,
            Set<String> referencedFeedsOut) {
        for (HashPrefixEntry entry : entries) {
            for (String feedId : entry.feeds) {
                referencedFeedsOut.add(feedId);
                if (HISTORICAL_CORPUS_NO_DIRECT_BLOCK_FEEDS.contains(feedId)) {
                    throw new SnapshotValidationException(
                            "FEED_HISTORICAL_DIRECT_BLOCK_FORBIDDEN",
                            "Fail-closed: historical corpus '" + feedId
                                    + "' must NEVER trigger direct live URL/host blocks (hashPrefix="
                                    + entry.hashPrefix + ").");
                }
            }
        }
    }

    public HashPrefixEntry findUrlHashPrefix(String prefix) {
        return binarySearchHashEntry(urlHashPrefixes, prefix);
    }

    public HashPrefixEntry findHostHashPrefix(String prefix) {
        return binarySearchHashEntry(hostHashPrefixes, prefix);
    }

    public HashPrefixEntry findWeb3HostHashPrefix(String prefix) {
        return binarySearchHashEntry(web3HostHashPrefixes, prefix);
    }

    public boolean isAllowlistedHostHash(String prefix) {
        return Collections.binarySearch(allowlistHostHashes, prefix) >= 0;
    }

    private static final Comparator<HashPrefixEntry> HASH_ENTRY_COMPARATOR =
            new Comparator<HashPrefixEntry>() {
                @Override
                public int compare(HashPrefixEntry a, HashPrefixEntry b) {
                    return a.hashPrefix.compareTo(b.hashPrefix);
                }
            };

    private static HashPrefixEntry binarySearchHashEntry(List<HashPrefixEntry> entries, String prefix) {
        int lo = 0;
        int hi = entries.size() - 1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            HashPrefixEntry cur = entries.get(mid);
            int cmp = cur.hashPrefix.compareTo(prefix);
            if (cmp == 0) return cur;
            if (cmp < 0) lo = mid + 1;
            else hi = mid - 1;
        }
        return null;
    }

    private static byte[] readBounded(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) != -1) {
            if (out.size() + n > maxBytes) {
                throw new SnapshotValidationException(
                        "SNAPSHOT_SIZE_LIMIT_EXCEEDED",
                        "Snapshot exceeds maximum allowed size of " + maxBytes + " bytes");
            }
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    private static String requireString(Map<String, Object> obj, String key) {
        Object val = obj.get(key);
        if (!(val instanceof String) || ((String) val).isEmpty()) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_FIELD_INVALID",
                    "Missing or non-string field '" + key + "'");
        }
        return (String) val;
    }

    private static long requireLong(Map<String, Object> obj, String key) {
        Object val = obj.get(key);
        if (!(val instanceof Long)) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_FIELD_INVALID",
                    "Missing or non-integer field '" + key + "'");
        }
        return ((Long) val).longValue();
    }

    @SuppressWarnings("unchecked")
    private static List<Object> requireList(Map<String, Object> obj, String key) {
        Object val = obj.get(key);
        if (!(val instanceof List)) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_FIELD_INVALID",
                    "Missing or non-array field '" + key + "'");
        }
        return (List<Object>) val;
    }

    private static List<String> requireStringList(Map<String, Object> obj, String key) {
        List<Object> raw = requireList(obj, key);
        List<String> out = new ArrayList<String>(raw.size());
        for (Object item : raw) {
            if (!(item instanceof String)) {
                throw new SnapshotValidationException(
                        "SNAPSHOT_FIELD_INVALID",
                        "Non-string element in array '" + key + "'");
            }
            out.add((String) item);
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private static List<FeedFreshnessRecord> parseFeedFreshness(Map<String, Object> root) {
        List<Object> raw = requireList(root, "feedFreshness");
        List<FeedFreshnessRecord> out = new ArrayList<FeedFreshnessRecord>(raw.size());
        for (Object item : raw) {
            if (!(item instanceof Map)) {
                throw new SnapshotValidationException("SNAPSHOT_FIELD_INVALID", "Invalid feedFreshness entry");
            }
            Map<String, Object> m = (Map<String, Object>) item;
            long count = requireLong(m, "entryCount");
            if (count < 0) {
                throw new SnapshotValidationException("SNAPSHOT_FIELD_INVALID", "Negative entryCount");
            }
            out.add(new FeedFreshnessRecord(
                    requireString(m, "feedId"),
                    requireString(m, "feedMei"),
                    requireString(m, "role"),
                    requireString(m, "fetchedAt"),
                    requireString(m, "publishedAt"),
                    count));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private static List<HashPrefixEntry> parseHashPrefixList(Map<String, Object> root, String key) {
        List<Object> raw = requireList(root, key);
        List<HashPrefixEntry> out = new ArrayList<HashPrefixEntry>(raw.size());
        for (Object item : raw) {
            if (!(item instanceof Map)) {
                throw new SnapshotValidationException("SNAPSHOT_FIELD_INVALID", "Invalid entry in " + key);
            }
            Map<String, Object> m = (Map<String, Object>) item;
            String prefix = requireString(m, "hashPrefix");
            if (!HEX_16.matcher(prefix).matches()) {
                throw new SnapshotValidationException(
                        "SNAPSHOT_HASH_PREFIX_INVALID",
                        "Invalid 64-bit hex hashPrefix in " + key + ": " + prefix);
            }
            List<String> feeds = requireStringList(m, "feeds");
            String category = requireString(m, "category");
            out.add(new HashPrefixEntry(prefix, feeds, category));
        }
        return out;
    }

    private static List<String> parseAllowlistHashes(Map<String, Object> root) {
        List<String> list = requireStringList(root, "allowlistHostHashes");
        for (String h : list) {
            if (!HEX_16.matcher(h).matches()) {
                throw new SnapshotValidationException(
                        "SNAPSHOT_ALLOWLIST_HASH_INVALID",
                        "Invalid allowlist host hash: " + h);
            }
        }
        return list;
    }

    @SuppressWarnings("unchecked")
    private static List<JapanBrandRule> parseJapanBrandRules(Map<String, Object> root) {
        List<Object> raw = requireList(root, "japanBrandRules");
        List<JapanBrandRule> out = new ArrayList<JapanBrandRule>(raw.size());
        for (Object item : raw) {
            if (!(item instanceof Map)) {
                throw new SnapshotValidationException("SNAPSHOT_FIELD_INVALID", "Invalid japanBrandRule");
            }
            Map<String, Object> m = (Map<String, Object>) item;
            String sector = requireString(m, "sector");
            if (!ALLOWED_SECTORS.contains(sector)) {
                throw new SnapshotValidationException(
                        "SNAPSHOT_BRAND_SECTOR_INVALID",
                        "Unsupported brand sector: " + sector);
            }
            out.add(new JapanBrandRule(
                    requireString(m, "brandId"),
                    requireString(m, "brandNameJa"),
                    sector,
                    requireStringList(m, "officialDomains"),
                    requireStringList(m, "tokens"),
                    requireStringList(m, "targetSkeletons")));
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, String> parseConfusableMap(Map<String, Object> root) {
        Object val = root.get("confusableMap");
        if (!(val instanceof Map)) {
            throw new SnapshotValidationException("SNAPSHOT_FIELD_INVALID", "Missing or invalid confusableMap");
        }
        Map<String, Object> raw = (Map<String, Object>) val;
        Map<String, String> out = new LinkedHashMap<String, String>(raw.size());
        for (Map.Entry<String, Object> entry : raw.entrySet()) {
            if (!(entry.getValue() instanceof String)) {
                throw new SnapshotValidationException(
                        "SNAPSHOT_FIELD_INVALID",
                        "Non-string value in confusableMap for key " + entry.getKey());
            }
            out.put(entry.getKey(), (String) entry.getValue());
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private static HistoricalBrandCorpusSummary parseHistoricalCorpus(Map<String, Object> root) {
        Object val = root.get("historicalBrandCorpus");
        if (val == null) return null;
        if (!(val instanceof Map)) {
            throw new SnapshotValidationException("SNAPSHOT_FIELD_INVALID", "Invalid historicalBrandCorpus");
        }
        Map<String, Object> m = (Map<String, Object>) val;
        String feedId = requireString(m, "feedId");
        if (!"jpcert-phishurl-list".equals(feedId)) {
            throw new SnapshotValidationException(
                    "SNAPSHOT_HISTORICAL_FEED_INVALID",
                    "historicalBrandCorpus.feedId must be jpcert-phishurl-list");
        }
        Object disabled = m.get("directLiveBlockDisabled");
        if (!(disabled instanceof Boolean) || !((Boolean) disabled).booleanValue()) {
            throw new SnapshotValidationException(
                    "FEED_HISTORICAL_DIRECT_BLOCK_FORBIDDEN",
                    "historicalBrandCorpus.directLiveBlockDisabled must be true");
        }
        long analyzedCount = requireLong(m, "analyzedCount");
        if (analyzedCount < 0) {
            throw new SnapshotValidationException("SNAPSHOT_FIELD_INVALID", "Negative analyzedCount");
        }
        return new HistoricalBrandCorpusSummary(
                feedId,
                true,
                analyzedCount,
                requireStringList(m, "topBrandIds"),
                requireString(m, "updatedAt"));
    }

    /**
     * Convenience helper returning the latest freshness summary string for interstitial UI display.
     */
    public String formatFreshnessSummary() {
        return compiledAt + " (" + activeFeeds.size() + " feeds)";
    }

    public String getFeedMei(String feedId) {
        for (FeedFreshnessRecord rec : feedFreshness) {
            if (rec.feedId.equals(feedId)) {
                return rec.feedMei;
            }
        }
        return feedId;
    }

    public String getFeedPublishedAt(String feedId) {
        for (FeedFreshnessRecord rec : feedFreshness) {
            if (rec.feedId.equals(feedId)) {
                return rec.publishedAt;
            }
        }
        return compiledAt;
    }

    /** Helper for deterministic lowercasing under ROOT locale. */
    static String lower(String s) {
        return s == null ? "" : s.toLowerCase(Locale.ROOT);
    }
}
