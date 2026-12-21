package network.awai.platform;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Pattern;

/**
 * Local DoH / DNS RPZ zone compiler and evaluator ({@code doh-rpz-policy/v1}, AWAI-4497 / ADR-0024),
 * byte-for-byte compatible with {@code cloud-itonami/itonami} {@code compileDnsRpzExport()}.
 *
 * <p>RPZ guard: a DNS-level rule blocks a whole domain and all of its subdomains, so every apex
 * and subdomain of {@link #SHARED_HOSTING_AND_SHORTENER_APEXES} (multi-tenant hosting and URL
 * shorteners such as {@code github.io}, {@code pages.dev}, {@code workers.dev},
 * {@code vercel.app}, {@code bit.ly}) is excluded from zone generation and never blocked by the
 * evaluator. Those hosts stay covered by the URL-level WebView guard only. Verified official
 * domains and the Tranco allowlist are excluded as well.
 *
 * <p>Commercial {@code FeedLicensePolicy} is fail-closed: commercial-restricted feeds,
 * {@code opensanctions*} and {@code jpcert-phishurl-list} can never emit a rule.
 * Pure computation: no network or DNS I/O.
 */
public final class KikenSaitoRpzPolicy {
    public static final String SCHEMA_VERSION = "doh-rpz-policy/v1";
    public static final String DEFAULT_ZONE_NAME = "rpz.kiken-saito.awai.network";

    /** Floor list (33 entries, pinned contract {@code sharedHostingExcludedFromDnsRpzCount}). */
    public static final List<String> SHARED_HOSTING_AND_SHORTENER_APEXES = Collections.unmodifiableList(Arrays.asList(
            "amzn.to", "azurewebsites.net", "bit.ly", "blogspot.com", "canva.site", "cutt.ly",
            "docs.google.com", "drive.google.com", "firebaseapp.com", "forms.gle", "github.io",
            "glitch.me", "herokuapp.com", "is.gd", "line.me", "linktr.ee", "netlify.app",
            "notion.site", "pages.dev", "rebrand.ly", "repl.co", "s3.amazonaws.com",
            "sites.google.com", "storage.googleapis.com", "t.co", "tinyurl.com", "vercel.app",
            "web.app", "weebly.com", "wixsite.com", "wordpress.com", "workers.dev", "x.gd"));

    public static final List<String> BASELINE_VERIFIED_ALLOWLIST_DOMAINS = Collections.unmodifiableList(Arrays.asList(
            "awai.network", "itonami.cloud", "yataverse.com", "kotoba-lang.org",
            "github.com", "google.com", "apple.com", "microsoft.com", "cloudflare.com",
            "wikipedia.org", "ethereum.org", "metamask.io", "uniswap.org", "ens.domains",
            "etherscan.io", "mozilla.org", "w3.org", "antiphishing.jp", "jpcert.or.jp"));

    public static final Set<String> ALLOWED_WAVE10_GOV_SANCTIONS_SOURCES = Collections.unmodifiableSet(
            new TreeSet<String>(Arrays.asList("ofac-sdn", "ofac-consolidated", "uk-fcdo", "eu-fsf", "ca-sema")));

    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern IPV4 = Pattern.compile("^(\\d{1,3}\\.){3}\\d{1,3}$");
    private static final Pattern HOST_CHARS = Pattern.compile("^[a-z0-9.-]+$");

    public static final class RpzRejectedException extends RuntimeException {
        public final String code;

        public RpzRejectedException(String code, String message) {
            super("[RPZ_FAIL_CLOSED:" + code + "] " + message);
            this.code = code;
        }
    }

    /** One candidate domain with its feed attribution. */
    public static final class Indicator {
        public final String host;
        public final List<String> feeds;
        public final String category;
        /** Only for gov-sanctions indicators: {@code ofac-sdn}, {@code uk-fcdo}, ... */
        public final String listSource;

        public Indicator(String host, List<String> feeds, String category, String listSource) {
            this.host = host;
            this.feeds = feeds != null ? feeds : Collections.<String>emptyList();
            this.category = category;
            this.listSource = listSource;
        }
    }

    public static final class CompileInput {
        public String policyId;
        public String zoneName = DEFAULT_ZONE_NAME;
        public long serialNumber;
        public long ttlSec = 300;
        public String rpzAction = "nxdomain";
        public boolean includeWildcardSubdomains = true;
        public String generatedAt;
        public String snapshotId;
        public String snapshotSha256;
        public String deltaId;
        public final List<Indicator> threatDomains = new ArrayList<Indicator>();
        public final List<Indicator> infraClusterDomains = new ArrayList<Indicator>();
        public final List<Indicator> govSanctionsDomainIndicators = new ArrayList<Indicator>();
        public final List<String> trancoAllowlistDomains = new ArrayList<String>();
        public final List<String> extraAllowlistDomains = new ArrayList<String>();
        /** Snapshot shared-hosting apexes; unioned with the floor list, never replacing it. */
        public final List<String> sharedHostingApexes = new ArrayList<String>();
        /** Official brand domains (normally every {@code japanBrandRules[].officialDomains}). */
        public final List<String> officialBrandDomains = new ArrayList<String>();

        /** Pre-fills apexes and official brand domains from a verified snapshot. */
        public static CompileInput fromSnapshot(KikenSaitoSnapshot snapshot) {
            CompileInput in = new CompileInput();
            in.snapshotId = snapshot.snapshotId;
            in.snapshotSha256 = snapshot.snapshotSha256;
            in.sharedHostingApexes.addAll(snapshot.sharedHostingApexes);
            for (KikenSaitoSnapshot.JapanBrandRule rule : snapshot.japanBrandRules) {
                in.officialBrandDomains.addAll(rule.officialDomains);
            }
            return in;
        }
    }

    /** Compiled policy, RFC DNS RPZ zone text and their SHA-256 values. */
    public static final class Compiled {
        public final Map<String, Object> policy;
        public final String policyJson;
        public final String policySha256;
        public final String rpzZoneText;
        public final String zoneSha256;
        private final List<String> apexes;
        private final Set<String> blockedHosts;
        private final Set<String> wildcardHosts;

        Compiled(Map<String, Object> policy, String policySha256, String rpzZoneText,
                List<String> apexes, Set<String> blockedHosts, Set<String> wildcardHosts) {
            this.policy = Collections.unmodifiableMap(policy);
            this.policyJson = KikenSaitoJson.stringify(policy);
            this.policySha256 = policySha256;
            this.rpzZoneText = rpzZoneText;
            this.zoneSha256 = KikenSaitoJson.sha256Hex(rpzZoneText);
            this.apexes = apexes;
            this.blockedHosts = blockedHosts;
            this.wildcardHosts = wildcardHosts;
        }

        /**
         * Local RPZ evaluation of a DNS query name. Shared-hosting / shortener names are never
         * blocked here, whatever the zone contains.
         */
        public boolean isBlocked(String queryName) {
            String host = stripDots(lower(queryName));
            if (host.isEmpty() || isSharedHosting(host, apexes)) {
                return false;
            }
            if (blockedHosts.contains(host)) {
                return true;
            }
            int dot = host.indexOf('.');
            while (dot >= 0) {
                String parent = host.substring(dot + 1);
                if (wildcardHosts.contains(parent)) {
                    return true;
                }
                dot = host.indexOf('.', dot + 1);
            }
            return false;
        }

        public int ruleCount() {
            return blockedHosts.size();
        }
    }

    private KikenSaitoRpzPolicy() {}

    public static Compiled compile(CompileInput input) {
        if (input == null || input.policyId == null || input.policyId.trim().isEmpty()) {
            throw new RpzRejectedException("INVALID_POLICY_ID", "policyId is required");
        }
        if (input.snapshotSha256 == null || !HEX_64.matcher(input.snapshotSha256).matches()) {
            throw new RpzRejectedException("INVALID_SNAPSHOT_SHA256", "snapshotSha256 must be 64-char hex");
        }
        String zoneName = input.zoneName == null ? "" : stripDots(lower(input.zoneName.trim()));
        if (zoneName.isEmpty()) zoneName = DEFAULT_ZONE_NAME;
        long ttlSec = Math.max(60L, input.ttlSec);
        long serial = Math.max(1L, input.serialNumber);
        String action = "nodata".equals(input.rpzAction) ? "nodata" : "nxdomain";
        if (input.rpzAction != null && !"nodata".equals(input.rpzAction) && !"nxdomain".equals(input.rpzAction)) {
            throw new RpzRejectedException("INVALID_RPZ_ACTION", "rpzAction must be nxdomain or nodata");
        }
        String cnameTarget = "nodata".equals(action) ? "*." : ".";
        boolean wildcard = input.includeWildcardSubdomains;

        List<String> apexes = effectiveApexes(input.sharedHostingApexes);
        Set<String> allow = new LinkedHashSet<String>();
        List<String> allowSources = new ArrayList<String>(BASELINE_VERIFIED_ALLOWLIST_DOMAINS);
        allowSources.addAll(input.officialBrandDomains);
        allowSources.addAll(input.trancoAllowlistDomains);
        allowSources.addAll(input.extraAllowlistDomains);
        for (String d : allowSources) {
            String clean = stripDots(lower(d == null ? "" : d.trim()));
            if (!clean.isEmpty()) allow.add(clean);
        }

        Acc acc = new Acc();
        for (Indicator it : input.threatDomains) {
            if (it.feeds.isEmpty()) {
                throw new RpzRejectedException("MISSING_FEED_ATTRIBUTION", "Threat domain '" + it.host + "' has empty feeds");
            }
            acc.consider(it.host, it.feeds, "commercial-feed",
                    it.category != null ? it.category : "general-phishing-malware", apexes, allow);
        }
        for (Indicator it : input.infraClusterDomains) {
            List<String> feeds = it.feeds.isEmpty() ? Collections.singletonList("kiban-infra-2hop") : it.feeds;
            acc.consider(it.host, feeds, "infra-cluster-2hop", "general-phishing-malware", apexes, allow);
        }
        for (Indicator it : input.govSanctionsDomainIndicators) {
            String src = it.listSource == null ? "" : lower(it.listSource.trim());
            if (!ALLOWED_WAVE10_GOV_SANCTIONS_SOURCES.contains(src)) {
                throw new RpzRejectedException("DISALLOWED_SANCTIONS_SOURCE",
                        "'" + it.listSource + "' is not an allowed commercial-OK primary government sanctions source");
            }
            acc.consider(it.host, Collections.singletonList("wave10-gov-sanctions"), "gov-sanctions",
                    "general-phishing-malware", apexes, allow);
        }

        List<Object> rules = new ArrayList<Object>();
        Set<String> blocked = new TreeSet<String>();
        Set<String> wildcardHosts = new TreeSet<String>();
        StringBuilder ruleLines = new StringBuilder();
        for (Map.Entry<String, RuleAcc> e : acc.rules.entrySet()) {
            String host = e.getKey();
            Map<String, Object> rule = new LinkedHashMap<String, Object>();
            rule.put("host", host);
            rule.put("hostSha256Prefix", KikenSaitoJson.sha256Prefix64(host));
            rule.put("action", action);
            rule.put("cnameTarget", cnameTarget);
            rule.put("wildcardSubdomains", Boolean.valueOf(wildcard));
            rule.put("category", e.getValue().category);
            rule.put("feeds", new ArrayList<String>(e.getValue().feeds));
            rule.put("sourceKinds", new ArrayList<String>(e.getValue().sourceKinds));
            rules.add(rule);
            blocked.add(host);
            ruleLines.append(host).append(" CNAME ").append(cnameTarget).append('\n');
            if (wildcard) {
                wildcardHosts.add(host);
                ruleLines.append("*.").append(host).append(" CNAME ").append(cnameTarget).append('\n');
            }
        }

        Map<String, Object> excluded = new LinkedHashMap<String, Object>();
        excluded.put("sharedHosting", Long.valueOf(acc.excludedSharedHosting));
        excluded.put("allowlist", Long.valueOf(acc.excludedAllowlist));
        excluded.put("invalidOrPrivate", Long.valueOf(acc.excludedInvalid));

        Map<String, Object> policy = new LinkedHashMap<String, Object>();
        policy.put("schemaVersion", SCHEMA_VERSION);
        policy.put("policyId", input.policyId.trim());
        policy.put("deploymentMode", "commercial");
        policy.put("zoneName", zoneName);
        policy.put("serialNumber", Long.valueOf(serial));
        policy.put("ttlSec", Long.valueOf(ttlSec));
        policy.put("rpzAction", action);
        policy.put("generatedAt", input.generatedAt);
        policy.put("snapshotId", input.snapshotId);
        policy.put("snapshotSha256", input.snapshotSha256);
        if (input.deltaId != null && !input.deltaId.isEmpty()) {
            policy.put("deltaId", input.deltaId);
        }
        policy.put("blockedDomainCount", Long.valueOf(rules.size()));
        policy.put("infraClusterDomainsCount", Long.valueOf(acc.infraHosts.size()));
        policy.put("sanctionsDomainsCount", Long.valueOf(acc.sanctionsHosts.size()));
        policy.put("excludedCounts", excluded);
        policy.put("excludedSharedHostingSamples", new ArrayList<String>(acc.sharedSamples));
        policy.put("activeFeeds", new ArrayList<String>(acc.activeFeeds));
        policy.put("rules", rules);
        policy.put("storageBackend", "backblaze-b2");
        policy.put("b2BackedOnly", Boolean.TRUE);
        policy.put("r2Used", Boolean.FALSE);
        policy.put("fullTextBytesHeld", Long.valueOf(0L));
        policy.put("piiExcluded", Boolean.TRUE);
        String policySha = KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(policy));
        policy.put("policySha256", policySha);

        StringBuilder zone = new StringBuilder();
        zone.append("; Awai / Itonami DNS Response Policy Zone (").append(SCHEMA_VERSION).append(")\n");
        zone.append("; PolicyId: ").append(input.policyId.trim()).append("  SnapshotId: ").append(input.snapshotId).append('\n');
        zone.append("; Shared-Hosting Excluded: ").append(acc.excludedSharedHosting)
                .append("  Allowlist Excluded: ").append(acc.excludedAllowlist).append('\n');
        zone.append("$TTL ").append(ttlSec).append('\n');
        zone.append("@ IN SOA ns1.").append(zoneName).append(". hostmaster.awai.network. (")
                .append(serial).append(" 900 300 604800 ").append(ttlSec).append(")\n");
        zone.append("@ IN NS localhost.\n");
        zone.append(ruleLines);
        String zoneText = zone.toString();

        List<String> leaks = findSharedHostingLeaks(rules, zoneText, apexes);
        if (!leaks.isEmpty()) {
            throw new RpzRejectedException("SHARED_HOSTING_LEAK", leaks.toString());
        }
        return new Compiled(policy, policySha, zoneText, apexes, blocked, wildcardHosts);
    }

    /** Verifies {@code policySha256} of a received {@code doh-rpz-policy/v1} JSON document. */
    public static boolean verifyPolicyIntegrity(String policyJson) {
        Map<String, Object> policy;
        try {
            policy = KikenSaitoJson.parseObject(policyJson);
        } catch (IllegalArgumentException e) {
            return false;
        }
        Object declared = policy.get("policySha256");
        if (!(declared instanceof String) || !HEX_64.matcher((String) declared).matches()) {
            return false;
        }
        Map<String, Object> body = new LinkedHashMap<String, Object>(policy);
        body.remove("policySha256");
        return KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(body)).equals(declared);
    }

    /**
     * Returns every shared-hosting / shortener host found in RPZ zone owner names
     * (an empty list means the zone is safe to enforce).
     */
    public static List<String> findSharedHostingLeaksInZone(String zoneText, List<String> snapshotApexes) {
        return findSharedHostingLeaks(Collections.emptyList(), zoneText, effectiveApexes(snapshotApexes));
    }

    @SuppressWarnings("unchecked")
    private static List<String> findSharedHostingLeaks(List<Object> rules, String zoneText, List<String> apexes) {
        List<String> violations = new ArrayList<String>();
        for (Object r : rules) {
            String host = (String) ((Map<String, Object>) r).get("host");
            if (isSharedHosting(host, apexes)) {
                violations.add("rule:" + host);
            }
        }
        for (String raw : zoneText.split("\r?\n")) {
            String line = raw.trim();
            if (line.isEmpty() || line.startsWith(";") || line.startsWith("$") || line.startsWith("@")) continue;
            String owner = line.split("\\s+")[0];
            owner = stripDots(lower(owner.startsWith("*.") ? owner.substring(2) : owner));
            if (!owner.isEmpty() && isSharedHosting(owner, apexes)) {
                violations.add("zone:" + owner);
            }
        }
        return violations;
    }

    static boolean isSharedHosting(String host, List<String> apexes) {
        return KikenSaitoHantei.isSharedHostingHost(host, apexes)
                || KikenSaitoHantei.isSharedHostingHost(KikenSaitoHantei.extractEtldPlusOne(host), apexes);
    }

    private static List<String> effectiveApexes(List<String> snapshotApexes) {
        Set<String> s = new TreeSet<String>(SHARED_HOSTING_AND_SHORTENER_APEXES);
        if (snapshotApexes != null) {
            for (String a : snapshotApexes) {
                String clean = stripDots(lower(a == null ? "" : a.trim()));
                if (!clean.isEmpty()) s.add(clean);
            }
        }
        return Collections.unmodifiableList(new ArrayList<String>(s));
    }

    static void enforceRpzFeed(String feedId) {
        if (KikenSaitoSnapshot.HISTORICAL_CORPUS_NO_DIRECT_BLOCK_FEEDS.contains(feedId)) {
            throw new RpzRejectedException("HISTORICAL_CORPUS_FORBIDDEN",
                    "'" + feedId + "' must NEVER emit DNS RPZ block rules");
        }
        if (lower(feedId).contains("opensanctions")) {
            throw new RpzRejectedException("NON_COMMERCIAL_SANCTIONS_FORBIDDEN",
                    "'" + feedId + "' (CC BY-NC) is rejected in commercial RPZ export");
        }
        if (KikenSaitoSnapshot.REJECTED_COMMERCIAL_RESTRICTED_FEEDS.contains(feedId)) {
            throw new RpzRejectedException("FEED_LICENSE_VIOLATION", "Commercial-restricted feed '" + feedId + "'");
        }
        try {
            KikenSaitoSnapshot.enforceFeedLicense(
                    feedId, "commercial", KikenSaitoSnapshot.LicenseAdmissionOptions.COMMERCIAL_DEFAULT);
        } catch (KikenSaitoSnapshot.SnapshotValidationException e) {
            throw new RpzRejectedException("FEED_LICENSE_VIOLATION", e.getMessage());
        }
    }

    static String normalizeCandidateHost(String raw) {
        String host = lower(raw == null ? "" : raw.trim());
        if (host.isEmpty()) return null;
        host = host.replaceFirst("^https?://", "").replaceFirst("/.*$", "").replaceFirst(":\\d+$", "");
        host = stripDots(host.replaceFirst("^\\*\\.", ""));
        if (host.isEmpty() || host.length() > 253 || host.indexOf('.') < 0) return null;
        if (!HOST_CHARS.matcher(host).matches() || host.contains("..")) return null;
        if (IPV4.matcher(host).matches()) return null;
        if (host.equals("localhost") || host.endsWith(".local") || host.endsWith(".internal")
                || host.endsWith(".invalid") || host.equals("gftd") || host.endsWith(".gftd")
                || host.contains(".gftd.")) {
            // Only synthetic *.example.invalid test hosts are admitted from these suffixes.
            if (!host.endsWith(".example.invalid")) return null;
        }
        return host;
    }

    private static final class RuleAcc {
        final TreeSet<String> feeds = new TreeSet<String>();
        final TreeSet<String> sourceKinds = new TreeSet<String>();
        final String category;

        RuleAcc(String category) {
            this.category = category;
        }
    }

    private static final class Acc {
        final TreeMap<String, RuleAcc> rules = new TreeMap<String, RuleAcc>();
        final TreeSet<String> sharedSamples = new TreeSet<String>();
        final TreeSet<String> activeFeeds = new TreeSet<String>();
        final Set<String> infraHosts = new TreeSet<String>();
        final Set<String> sanctionsHosts = new TreeSet<String>();
        long excludedSharedHosting;
        long excludedAllowlist;
        long excludedInvalid;

        void consider(String rawHost, List<String> feeds, String sourceKind, String category,
                List<String> apexes, Set<String> allow) {
            for (String f : feeds) {
                enforceRpzFeed(f);
            }
            String host = normalizeCandidateHost(rawHost);
            if (host == null) {
                excludedInvalid++;
                return;
            }
            if (isSharedHosting(host, apexes)) {
                excludedSharedHosting++;
                if (sharedSamples.size() < 50) sharedSamples.add(host);
                return;
            }
            if (isAllowlisted(host, allow)) {
                excludedAllowlist++;
                return;
            }
            activeFeeds.addAll(feeds);
            if ("infra-cluster-2hop".equals(sourceKind)) infraHosts.add(host);
            if ("gov-sanctions".equals(sourceKind)) sanctionsHosts.add(host);
            RuleAcc r = rules.get(host);
            if (r == null) {
                r = new RuleAcc(category);
                rules.put(host, r);
            }
            r.feeds.addAll(feeds);
            r.sourceKinds.add(sourceKind);
        }
    }

    private static boolean isAllowlisted(String host, Set<String> allow) {
        if (allow.contains(host) || allow.contains(KikenSaitoHantei.extractEtldPlusOne(host))) return true;
        for (String a : allow) {
            if (host.endsWith("." + a)) return true;
        }
        return false;
    }

    private static String lower(String s) {
        return s == null ? "" : s.toLowerCase(Locale.ROOT);
    }

    private static String stripDots(String s) {
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == '.') end--;
        return s.substring(0, end);
    }
}
