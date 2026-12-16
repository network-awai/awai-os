package network.awai.platform;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Pattern;

/**
 * Fail-closed applier for Backblaze B2 threat snapshot deltas ({@code awai-os-kiken-saito-delta/v1},
 * {@code kiken-saito-delta/v1}, AWAI-4497 / ADR-0024), byte-for-byte compatible with
 * {@code cloud-itonami/itonami} {@code applyKikenSaitoDelta()}.
 *
 * <p>Runs the five verification steps of the pinned contract in order, and any failure throws
 * {@link DeltaRejectedException} before a target snapshot exists:
 * <ol>
 *   <li>Base {@code KikenSaitoSnapshot} SHA-256 integrity (and commercial license admission).</li>
 *   <li>{@code delta.baseSnapshotSha256 == base.snapshotSha256}.</li>
 *   <li>{@code delta.deltaSha256} over the canonical payload (tamper detection).</li>
 *   <li>Commercial {@code FeedLicensePolicy} across {@code activeFeeds}, {@code targetFeedFreshness}
 *       and every added direct-block entry; the 12 commercial-restricted feeds and
 *       {@code jpcert-phishurl-list} direct blocks are rejected.</li>
 *   <li>Deterministic target reconstruction and
 *       {@code target.snapshotSha256 == delta.targetSnapshotSha256}.</li>
 * </ol>
 *
 * <p>Pure computation: no network, DNS or file I/O. {@code base} and {@code delta} are never mutated.
 */
public final class KikenSaitoDeltaApplier {
    public static final String CONTRACT_VERSION = "awai-os-kiken-saito-delta/v1";
    public static final String DELTA_SCHEMA_VERSION = "kiken-saito-delta/v1";
    public static final int MAX_DELTA_BYTES = 16 * 1024 * 1024;

    private static final Pattern HEX_16 = Pattern.compile("^[0-9a-f]{16}$");
    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");

    private static final Set<String> ALLOWED_DELTA_KEYS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "schemaVersion",
                    "deltaId",
                    "deploymentMode",
                    "baseSnapshotId",
                    "targetSnapshotId",
                    "targetCompiledAt",
                    "baseSnapshotSha256",
                    "targetSnapshotSha256",
                    "addedUrlHashPrefixes",
                    "removedUrlHashPrefixes",
                    "addedHostHashPrefixes",
                    "removedHostHashPrefixes",
                    "addedWeb3HostHashPrefixes",
                    "removedWeb3HostHashPrefixes",
                    "addedAllowlistHostHashes",
                    "removedAllowlistHostHashes",
                    "activeFeeds",
                    "targetFeedFreshness",
                    "targetHistoricalBrandCorpus",
                    "infraClusterDomainsIncluded",
                    "sanctionsDomainIndicatorsIncluded",
                    "feedLicenseAuditPassed",
                    "storageBackend",
                    "b2BackedOnly",
                    "r2Used",
                    "fullTextBytesHeld",
                    "piiExcluded",
                    "deltaSha256")));

    public static final class DeltaRejectedException extends RuntimeException {
        public final String code;
        public final int failedStep;

        public DeltaRejectedException(int failedStep, String code, String message) {
            super("[DELTA_FAIL_CLOSED:" + code + "] step " + failedStep + ": " + message);
            this.code = code;
            this.failedStep = failedStep;
        }
    }

    /** Verified result of a delta application. */
    public static final class AppliedDelta {
        public final String deltaId;
        public final String deltaSha256;
        public final String baseSnapshotSha256;
        public final KikenSaitoSnapshot targetSnapshot;
        /** Canonical JSON of the target snapshot including {@code snapshotSha256}. */
        public final String targetSnapshotJson;

        AppliedDelta(
                String deltaId,
                String deltaSha256,
                String baseSnapshotSha256,
                KikenSaitoSnapshot targetSnapshot,
                String targetSnapshotJson) {
            this.deltaId = deltaId;
            this.deltaSha256 = deltaSha256;
            this.baseSnapshotSha256 = baseSnapshotSha256;
            this.targetSnapshot = targetSnapshot;
            this.targetSnapshotJson = targetSnapshotJson;
        }
    }

    private KikenSaitoDeltaApplier() {}

    /** Computes {@code deltaSha256} over the canonical payload (every key except {@code deltaSha256}). */
    public static String computeDeltaSha256(Map<String, Object> delta) {
        Map<String, Object> body = new LinkedHashMap<String, Object>();
        for (Map.Entry<String, Object> e : delta.entrySet()) {
            if (!"deltaSha256".equals(e.getKey())) {
                body.put(e.getKey(), e.getValue());
            }
        }
        return KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(body));
    }

    public static AppliedDelta apply(String baseSnapshotJson, String deltaJson) {
        // 1) Base snapshot SHA-256 integrity + commercial license admission
        KikenSaitoSnapshot base;
        Map<String, Object> baseRaw;
        try {
            base = KikenSaitoSnapshot.parseAndVerify(baseSnapshotJson);
            baseRaw = KikenSaitoJson.parseObject(baseSnapshotJson);
        } catch (RuntimeException e) {
            throw new DeltaRejectedException(1, "BASE_INTEGRITY_FAILED", String.valueOf(e.getMessage()));
        }
        if (!"commercial".equals(base.deploymentMode)) {
            throw new DeltaRejectedException(1, "COMMERCIAL_MODE_REQUIRED", "Base snapshot must be commercial");
        }

        if (deltaJson == null || deltaJson.length() > MAX_DELTA_BYTES) {
            throw new DeltaRejectedException(2, "DELTA_SIZE_INVALID", "Delta is missing or exceeds size limit");
        }
        Map<String, Object> delta;
        try {
            delta = KikenSaitoJson.parseObject(deltaJson);
        } catch (IllegalArgumentException e) {
            throw new DeltaRejectedException(2, "DELTA_JSON_INVALID", e.getMessage());
        }

        // 2) Delta schema & baseSnapshotSha256 binding
        for (String key : delta.keySet()) {
            if (!ALLOWED_DELTA_KEYS.contains(key)) {
                throw new DeltaRejectedException(2, "DELTA_SCHEMA_UNKNOWN_KEY", "Unexpected delta property: " + key);
            }
        }
        if (!DELTA_SCHEMA_VERSION.equals(delta.get("schemaVersion"))) {
            throw new DeltaRejectedException(2, "UNSUPPORTED_SCHEMA",
                    "Expected " + DELTA_SCHEMA_VERSION + ", got " + delta.get("schemaVersion"));
        }
        String deltaBaseSha = str(delta, "baseSnapshotSha256", 2);
        if (!deltaBaseSha.equals(base.snapshotSha256)) {
            throw new DeltaRejectedException(2, "BASE_SHA256_MISMATCH",
                    "Delta expects base " + deltaBaseSha + ", got " + base.snapshotSha256);
        }
        if (!Boolean.FALSE.equals(delta.get("r2Used"))
                || !"backblaze-b2".equals(delta.get("storageBackend"))
                || !Boolean.TRUE.equals(delta.get("b2BackedOnly"))) {
            throw new DeltaRejectedException(2, "B2_ONLY_VIOLATION", "Delta must be Backblaze B2 backed with r2Used=false");
        }
        if (!Long.valueOf(0L).equals(delta.get("fullTextBytesHeld")) || !Boolean.TRUE.equals(delta.get("piiExcluded"))) {
            throw new DeltaRejectedException(2, "ZERO_PII_VIOLATION", "Delta violated fullTextBytesHeld=0 / piiExcluded=true");
        }

        // 3) Delta payload SHA-256 integrity
        Object declaredDeltaSha = delta.get("deltaSha256");
        if (!(declaredDeltaSha instanceof String) || !HEX_64.matcher((String) declaredDeltaSha).matches()) {
            throw new DeltaRejectedException(3, "DELTA_INTEGRITY_FAILED", "deltaSha256 must be 64 lowercase hex");
        }
        String computedDeltaSha = computeDeltaSha256(delta);
        if (!computedDeltaSha.equals(declaredDeltaSha)) {
            throw new DeltaRejectedException(3, "DELTA_INTEGRITY_FAILED",
                    "Delta SHA-256 mismatch (tampered delta): declared " + declaredDeltaSha + ", computed " + computedDeltaSha);
        }

        // Parse the typed delta body (after integrity, before policy)
        String targetSnapshotSha = str(delta, "targetSnapshotSha256", 3);
        if (!HEX_64.matcher(targetSnapshotSha).matches()) {
            throw new DeltaRejectedException(3, "DELTA_FIELD_INVALID", "targetSnapshotSha256 must be 64 lowercase hex");
        }
        List<Map<String, Object>> addedUrl = entryList(delta, "addedUrlHashPrefixes");
        List<Map<String, Object>> addedHost = entryList(delta, "addedHostHashPrefixes");
        List<Map<String, Object>> addedWeb3 = entryList(delta, "addedWeb3HostHashPrefixes");
        List<String> removedUrl = hexList(delta, "removedUrlHashPrefixes");
        List<String> removedHost = hexList(delta, "removedHostHashPrefixes");
        List<String> removedWeb3 = hexList(delta, "removedWeb3HostHashPrefixes");
        List<String> addedAllow = hexList(delta, "addedAllowlistHostHashes");
        List<String> removedAllow = hexList(delta, "removedAllowlistHostHashes");
        List<String> activeFeeds = stringList(delta, "activeFeeds");
        List<Map<String, Object>> freshness = mapList(delta, "targetFeedFreshness");

        // 4) Commercial FeedLicensePolicy & JPCERT non-direct-block audit
        if (!"commercial".equals(delta.get("deploymentMode"))) {
            throw new DeltaRejectedException(4, "COMMERCIAL_MODE_REQUIRED",
                    "kiken-saito-delta/v1 requires deploymentMode=commercial");
        }
        if (!Boolean.TRUE.equals(delta.get("feedLicenseAuditPassed"))) {
            throw new DeltaRejectedException(4, "FEED_LICENSE_AUDIT_FALSE", "feedLicenseAuditPassed must be true");
        }
        for (String feedId : activeFeeds) {
            enforceCommercialFeed(feedId);
        }
        for (Map<String, Object> rec : freshness) {
            Object feedId = rec.get("feedId");
            if (!(feedId instanceof String)) {
                throw new DeltaRejectedException(4, "DELTA_FIELD_INVALID", "targetFeedFreshness.feedId missing");
            }
            enforceCommercialFeed((String) feedId);
        }
        List<Map<String, Object>> directBlock = new ArrayList<Map<String, Object>>();
        directBlock.addAll(addedUrl);
        directBlock.addAll(addedHost);
        directBlock.addAll(addedWeb3);
        for (Map<String, Object> entry : directBlock) {
            for (String feedId : feedsOf(entry)) {
                if (KikenSaitoSnapshot.HISTORICAL_CORPUS_NO_DIRECT_BLOCK_FEEDS.contains(feedId)) {
                    throw new DeltaRejectedException(4, "FEED_HISTORICAL_DIRECT_BLOCK_FORBIDDEN",
                            "Historical corpus '" + feedId + "' must never appear in direct-block delta entry '"
                                    + entry.get("hashPrefix") + "'");
                }
                enforceCommercialFeed(feedId);
            }
        }

        // 5) Deterministic target reconstruction + SHA-256 verification before any swap
        Map<String, Object> target = new LinkedHashMap<String, Object>();
        target.put("schemaVersion", KikenSaitoSnapshot.SCHEMA_VERSION);
        target.put("snapshotId", str(delta, "targetSnapshotId", 5));
        target.put("deploymentMode", "commercial");
        target.put("compiledAt", str(delta, "targetCompiledAt", 5));
        target.put("hashPrefixBits", Long.valueOf(KikenSaitoSnapshot.HASH_PREFIX_BITS));
        target.put("activeFeeds", new ArrayList<String>(new TreeSet<String>(activeFeeds)));
        List<Map<String, Object>> sortedFreshness = new ArrayList<Map<String, Object>>(freshness);
        Collections.sort(sortedFreshness, new java.util.Comparator<Map<String, Object>>() {
            @Override
            public int compare(Map<String, Object> a, Map<String, Object> b) {
                return ((String) a.get("feedId")).compareTo((String) b.get("feedId"));
            }
        });
        target.put("feedFreshness", sortedFreshness);
        target.put("urlHashPrefixes", patchEntries(rawEntries(baseRaw, "urlHashPrefixes"), addedUrl, removedUrl));
        target.put("hostHashPrefixes", patchEntries(rawEntries(baseRaw, "hostHashPrefixes"), addedHost, removedHost));
        target.put("web3HostHashPrefixes",
                patchEntries(rawEntries(baseRaw, "web3HostHashPrefixes"), addedWeb3, removedWeb3));
        TreeSet<String> allow = new TreeSet<String>(base.allowlistHostHashes);
        allow.removeAll(removedAllow);
        allow.addAll(addedAllow);
        target.put("allowlistHostHashes", new ArrayList<String>(allow));
        target.put("sharedHostingApexes", baseRaw.get("sharedHostingApexes"));
        target.put("japanBrandRules", baseRaw.get("japanBrandRules"));
        target.put("confusableMap", baseRaw.get("confusableMap"));
        Object corpus = delta.get("targetHistoricalBrandCorpus");
        if (corpus != null) {
            target.put("historicalBrandCorpus", corpus);
        }

        String computedTargetSha = KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(target));
        if (!computedTargetSha.equals(targetSnapshotSha)) {
            throw new DeltaRejectedException(5, "TARGET_SHA256_MISMATCH",
                    "Expected target " + targetSnapshotSha + ", computed " + computedTargetSha);
        }
        target.put("snapshotSha256", computedTargetSha);
        String targetJson = KikenSaitoJson.stringify(target);
        KikenSaitoSnapshot verifiedTarget;
        try {
            verifiedTarget = KikenSaitoSnapshot.parseAndVerify(targetJson);
        } catch (RuntimeException e) {
            throw new DeltaRejectedException(5, "TARGET_INTEGRITY_FAILED", String.valueOf(e.getMessage()));
        }
        return new AppliedDelta(
                str(delta, "deltaId", 5), computedDeltaSha, base.snapshotSha256, verifiedTarget, targetJson);
    }

    private static void enforceCommercialFeed(String feedId) {
        if (KikenSaitoSnapshot.REJECTED_COMMERCIAL_RESTRICTED_FEEDS.contains(feedId)) {
            throw new DeltaRejectedException(4, "FEED_LICENSE_POLICY_VIOLATION",
                    "Commercial-restricted feed '" + feedId + "' is rejected in commercial mode");
        }
        try {
            KikenSaitoSnapshot.enforceFeedLicense(
                    feedId, "commercial", KikenSaitoSnapshot.LicenseAdmissionOptions.COMMERCIAL_DEFAULT);
        } catch (KikenSaitoSnapshot.SnapshotValidationException e) {
            throw new DeltaRejectedException(4, "FEED_LICENSE_POLICY_VIOLATION", e.getMessage());
        }
    }

    /** Base entries are copied as-is; added entries are normalized (feeds deduplicated, sorted). */
    private static List<Map<String, Object>> patchEntries(
            List<Map<String, Object>> baseEntries,
            List<Map<String, Object>> added,
            List<String> removed) {
        TreeMap<String, Map<String, Object>> map = new TreeMap<String, Map<String, Object>>();
        for (Map<String, Object> e : baseEntries) {
            map.put((String) e.get("hashPrefix"), entry((String) e.get("hashPrefix"), feedsOf(e), e.get("category")));
        }
        for (String prefix : removed) {
            map.remove(prefix);
        }
        for (Map<String, Object> e : added) {
            List<String> feeds = new ArrayList<String>(new TreeSet<String>(feedsOf(e)));
            map.put((String) e.get("hashPrefix"), entry((String) e.get("hashPrefix"), feeds, e.get("category")));
        }
        return new ArrayList<Map<String, Object>>(map.values());
    }

    private static Map<String, Object> entry(String prefix, List<String> feeds, Object category) {
        Map<String, Object> m = new LinkedHashMap<String, Object>();
        m.put("hashPrefix", prefix);
        m.put("feeds", feeds);
        m.put("category", category);
        return m;
    }

    @SuppressWarnings("unchecked")
    private static List<String> feedsOf(Map<String, Object> entry) {
        Object feeds = entry.get("feeds");
        if (!(feeds instanceof List)) {
            throw new DeltaRejectedException(4, "DELTA_FIELD_INVALID", "Hash entry feeds must be an array");
        }
        List<String> out = new ArrayList<String>();
        for (Object f : (List<Object>) feeds) {
            if (!(f instanceof String) || ((String) f).isEmpty()) {
                throw new DeltaRejectedException(4, "DELTA_FIELD_INVALID", "Hash entry feed must be a string");
            }
            out.add((String) f);
        }
        if (out.isEmpty()) {
            throw new DeltaRejectedException(4, "MISSING_FEED_ATTRIBUTION", "Hash entry has empty feeds");
        }
        return out;
    }

    private static String str(Map<String, Object> m, String key, int step) {
        Object v = m.get(key);
        if (!(v instanceof String) || ((String) v).isEmpty()) {
            throw new DeltaRejectedException(step, "DELTA_FIELD_INVALID", "Missing or non-string field '" + key + "'");
        }
        return (String) v;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> list(Map<String, Object> m, String key) {
        Object v = m.get(key);
        if (!(v instanceof List)) {
            throw new DeltaRejectedException(3, "DELTA_FIELD_INVALID", "Missing or non-array field '" + key + "'");
        }
        return (List<Object>) v;
    }

    private static List<String> stringList(Map<String, Object> m, String key) {
        List<String> out = new ArrayList<String>();
        for (Object o : list(m, key)) {
            if (!(o instanceof String)) {
                throw new DeltaRejectedException(3, "DELTA_FIELD_INVALID", "Non-string element in '" + key + "'");
            }
            out.add((String) o);
        }
        return out;
    }

    private static List<String> hexList(Map<String, Object> m, String key) {
        List<String> out = stringList(m, key);
        for (String h : out) {
            if (!HEX_16.matcher(h).matches()) {
                throw new DeltaRejectedException(3, "DELTA_HASH_PREFIX_INVALID", "Invalid 64-bit hex in '" + key + "': " + h);
            }
        }
        return out;
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> mapList(Map<String, Object> m, String key) {
        List<Map<String, Object>> out = new ArrayList<Map<String, Object>>();
        for (Object o : list(m, key)) {
            if (!(o instanceof Map)) {
                throw new DeltaRejectedException(3, "DELTA_FIELD_INVALID", "Non-object element in '" + key + "'");
            }
            out.add((Map<String, Object>) o);
        }
        return out;
    }

    private static List<Map<String, Object>> entryList(Map<String, Object> m, String key) {
        List<Map<String, Object>> out = mapList(m, key);
        for (Map<String, Object> e : out) {
            Object prefix = e.get("hashPrefix");
            if (!(prefix instanceof String) || !HEX_16.matcher((String) prefix).matches()) {
                throw new DeltaRejectedException(3, "DELTA_HASH_PREFIX_INVALID", "Invalid hashPrefix in '" + key + "'");
            }
            if (!(e.get("category") instanceof String)) {
                throw new DeltaRejectedException(3, "DELTA_FIELD_INVALID", "Missing category in '" + key + "'");
            }
        }
        return out;
    }

    private static List<Map<String, Object>> rawEntries(Map<String, Object> baseRaw, String key) {
        try {
            return mapList(baseRaw, key);
        } catch (DeltaRejectedException e) {
            throw new DeltaRejectedException(1, "BASE_INTEGRITY_FAILED", e.getMessage());
        }
    }
}
