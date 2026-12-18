package network.awai.platform;

import java.io.ByteArrayOutputStream;
import java.net.IDN;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 100% local, zero-egress 5-step dangerous-site URL evaluator ({@code KikenSaitoHantei}),
 * ConfirmationPolicy mapper, warning override receipt generator, and {@code GoKenchiHoukoku}
 * false-positive report builder for Awai OS WebView 157 (AWAI-4447 / ADR-0018).
 *
 * <p>Parity guarantee: URL canonicalization, RFC 3492 Punycode decoding, confusable skeleton
 * extraction, 64-bit SHA-256 hash-prefix lookup, shared-hosting precision, Japan brand
 * impersonation heuristics, Web3 drainer detection, and non-defamatory Japanese messaging match
 * {@code cloud-itonami/itonami} Phase 1A ({@code kiken-saito-snapshot.ts} +
 * {@code kiken-saito-hantei.ts}).
 *
 * <p>Zero network egress invariant: strictly synchronous local computation; zero HTTP, socket, or
 * DNS APIs are imported or called.
 */
public final class KikenSaitoHantei {
    public static final String HEADLINE_WARNING_CRITICAL_JA =
            "フィッシングまたはリスクサイトとして報告・検知されています";
    public static final String HEADLINE_CAUTION_JA =
            "注意が必要なサイトとして検知されています";
    public static final String PRIMARY_ACTION_RETURN_SAFE_JA = "安全な画面に戻る";
    public static final String ACTION_DETAILS_JA = "詳細を表示";
    public static final String ACTION_REPORT_GOKENCHI_JA = "誤検知を報告";
    public static final String ACTION_OVERRIDE_PROCEED_JA = "リスクを理解したうえで続行";

    public enum RiskTier {
        SAFE("safe", 0),
        CAUTION("caution", 1),
        WARNING("warning", 2),
        CRITICAL("critical", 3);

        public final String wireValue;
        public final int order;

        RiskTier(String wireValue, int order) {
            this.wireValue = wireValue;
            this.order = order;
        }

        public static RiskTier max(RiskTier a, RiskTier b) {
            return a.order >= b.order ? a : b;
        }
    }

    public enum ConfirmationMode {
        ALLOW("allow"),
        SINGLE_WARN("single-warn"),
        DOUBLE_CONFIRM_INTERSTITIAL("double-confirm-interstitial");

        public final String wireValue;

        ConfirmationMode(String wireValue) {
            this.wireValue = wireValue;
        }
    }

    public static final class DetectionSignal {
        public final String code;
        public final int step;
        public final String category;
        public final RiskTier severity;
        public final List<String> feeds;
        public final String summaryJa;
        public final String summaryEn;

        public DetectionSignal(
                String code,
                int step,
                String category,
                RiskTier severity,
                List<String> feeds,
                String summaryJa,
                String summaryEn) {
            this.code = code;
            this.step = step;
            this.category = category;
            this.severity = severity;
            this.feeds = Collections.unmodifiableList(feeds);
            this.summaryJa = summaryJa;
            this.summaryEn = summaryEn;
        }
    }

    public static final class NonDefamatoryWarningPayload {
        public final RiskTier riskTier;
        public final ConfirmationMode confirmationMode;
        public final String headlineJa;
        public final String descriptionJa;
        public final String threatCategoryLabelJa;
        public final List<String> matchedFeeds;
        public final List<String> reasonsJa;
        public final String snapshotId;
        public final String snapshotUpdatedAt;
        public final String primaryActionLabelJa = PRIMARY_ACTION_RETURN_SAFE_JA;
        public final String detailsActionLabelJa = ACTION_DETAILS_JA;
        public final String falsePositiveActionLabelJa = ACTION_REPORT_GOKENCHI_JA;
        public final String overrideActionLabelJa = ACTION_OVERRIDE_PROCEED_JA;
        public final boolean nonDefamatoryVerified = true;

        public NonDefamatoryWarningPayload(
                RiskTier riskTier,
                ConfirmationMode confirmationMode,
                String headlineJa,
                String descriptionJa,
                String threatCategoryLabelJa,
                List<String> matchedFeeds,
                List<String> reasonsJa,
                String snapshotId,
                String snapshotUpdatedAt) {
            this.riskTier = riskTier;
            this.confirmationMode = confirmationMode;
            this.headlineJa = headlineJa;
            this.descriptionJa = descriptionJa;
            this.threatCategoryLabelJa = threatCategoryLabelJa;
            this.matchedFeeds = Collections.unmodifiableList(matchedFeeds);
            this.reasonsJa = Collections.unmodifiableList(reasonsJa);
            this.snapshotId = snapshotId;
            this.snapshotUpdatedAt = snapshotUpdatedAt;
        }
    }

    public static final class CanonicalizedUrl {
        public final boolean valid;
        public final String rawUrl;
        public final String protocol;
        public final String asciiHost;
        public final String unicodeHost;
        public final String etldPlusOne;
        public final boolean hasPunycode;
        public final boolean hasNonAscii;
        public final boolean hasMixedScriptHomoglyph;
        public final String hostSkeleton;
        public final String canonicalUrl;
        public final String canonicalUrlHashPrefix;
        public final String hostHashPrefix;
        public final String etldPlusOneHashPrefix;
        public final boolean isLoopback;

        public CanonicalizedUrl(
                boolean valid,
                String rawUrl,
                String protocol,
                String asciiHost,
                String unicodeHost,
                String etldPlusOne,
                boolean hasPunycode,
                boolean hasNonAscii,
                boolean hasMixedScriptHomoglyph,
                String hostSkeleton,
                String canonicalUrl,
                String canonicalUrlHashPrefix,
                String hostHashPrefix,
                String etldPlusOneHashPrefix,
                boolean isLoopback) {
            this.valid = valid;
            this.rawUrl = rawUrl;
            this.protocol = protocol;
            this.asciiHost = asciiHost;
            this.unicodeHost = unicodeHost;
            this.etldPlusOne = etldPlusOne;
            this.hasPunycode = hasPunycode;
            this.hasNonAscii = hasNonAscii;
            this.hasMixedScriptHomoglyph = hasMixedScriptHomoglyph;
            this.hostSkeleton = hostSkeleton;
            this.canonicalUrl = canonicalUrl;
            this.canonicalUrlHashPrefix = canonicalUrlHashPrefix;
            this.hostHashPrefix = hostHashPrefix;
            this.etldPlusOneHashPrefix = etldPlusOneHashPrefix;
            this.isLoopback = isLoopback;
        }
    }

    public static final class HanteiResult {
        public final String hanteiId;
        public final String snapshotId;
        public final String rawUrl;
        public final String canonicalUrl;
        public final String canonicalHost;
        public final String unicodeHost;
        public final String urlSha256Prefix;
        public final RiskTier riskTier;
        public final String threatCategory;
        public final ConfirmationMode confirmationMode;
        public final boolean allowlisted;
        public final boolean sharedHostingMode;
        public final boolean zeroEgressVerified = true;
        public final List<DetectionSignal> signals;
        public final List<String> matchedFeeds;
        public final NonDefamatoryWarningPayload warningPayload;
        public final String evaluatedAt;
        public final String hanteiCid;

        public HanteiResult(
                String hanteiId,
                String snapshotId,
                String rawUrl,
                String canonicalUrl,
                String canonicalHost,
                String unicodeHost,
                String urlSha256Prefix,
                RiskTier riskTier,
                String threatCategory,
                ConfirmationMode confirmationMode,
                boolean allowlisted,
                boolean sharedHostingMode,
                List<DetectionSignal> signals,
                List<String> matchedFeeds,
                NonDefamatoryWarningPayload warningPayload,
                String evaluatedAt,
                String hanteiCid) {
            this.hanteiId = hanteiId;
            this.snapshotId = snapshotId;
            this.rawUrl = rawUrl;
            this.canonicalUrl = canonicalUrl;
            this.canonicalHost = canonicalHost;
            this.unicodeHost = unicodeHost;
            this.urlSha256Prefix = urlSha256Prefix;
            this.riskTier = riskTier;
            this.threatCategory = threatCategory;
            this.confirmationMode = confirmationMode;
            this.allowlisted = allowlisted;
            this.sharedHostingMode = sharedHostingMode;
            this.signals = Collections.unmodifiableList(signals);
            this.matchedFeeds = Collections.unmodifiableList(matchedFeeds);
            this.warningPayload = warningPayload;
            this.evaluatedAt = evaluatedAt;
            this.hanteiCid = hanteiCid;
        }
    }

    public static final class KeikokuReceiptResult {
        public final boolean ok;
        public final String code;
        public final String reason;
        public final String receiptId;
        public final String hanteiId;
        public final String snapshotId;
        public final RiskTier riskDankai;
        public final String sentakuKodo;
        public final ConfirmationMode confirmationMode;
        public final boolean doubleConfirmKanryo;
        public final boolean nonDefamatoryVerified = true;
        public final boolean proposalOnly = true;
        public final String receiptCid;
        public final String kirokuNichiji;

        public KeikokuReceiptResult(
                boolean ok,
                String code,
                String reason,
                String receiptId,
                String hanteiId,
                String snapshotId,
                RiskTier riskDankai,
                String sentakuKodo,
                ConfirmationMode confirmationMode,
                boolean doubleConfirmKanryo,
                String receiptCid,
                String kirokuNichiji) {
            this.ok = ok;
            this.code = code;
            this.reason = reason;
            this.receiptId = receiptId;
            this.hanteiId = hanteiId;
            this.snapshotId = snapshotId;
            this.riskDankai = riskDankai;
            this.sentakuKodo = sentakuKodo;
            this.confirmationMode = confirmationMode;
            this.doubleConfirmKanryo = doubleConfirmKanryo;
            this.receiptCid = receiptCid;
            this.kirokuNichiji = kirokuNichiji;
        }
    }

    public static final class GoKenchiHoukokuReceipt {
        public final boolean ok;
        public final String code;
        public final String reason;
        public final String houkokuId;
        public final String hanteiId;
        public final String snapshotId;
        public final String taishoHost;
        public final String urlSha256Prefix;
        public final String houkokuRiyu;
        public final String hosokuMemo;
        public final String shoriJotai;
        public final boolean rawUrlEgressIncluded;
        public final boolean proposalOnly = true;
        public final String houkokuCid;
        public final String houkokuNichiji;

        public GoKenchiHoukokuReceipt(
                boolean ok,
                String code,
                String reason,
                String houkokuId,
                String hanteiId,
                String snapshotId,
                String taishoHost,
                String urlSha256Prefix,
                String houkokuRiyu,
                String hosokuMemo,
                String shoriJotai,
                boolean rawUrlEgressIncluded,
                String houkokuCid,
                String houkokuNichiji) {
            this.ok = ok;
            this.code = code;
            this.reason = reason;
            this.houkokuId = houkokuId;
            this.hanteiId = hanteiId;
            this.snapshotId = snapshotId;
            this.taishoHost = taishoHost;
            this.urlSha256Prefix = urlSha256Prefix;
            this.houkokuRiyu = houkokuRiyu;
            this.hosokuMemo = hosokuMemo;
            this.shoriJotai = shoriJotai;
            this.rawUrlEgressIncluded = rawUrlEgressIncluded;
            this.houkokuCid = houkokuCid;
            this.houkokuNichiji = houkokuNichiji;
        }
    }

    private static final Set<String> MULTI_PART_PUBLIC_SUFFIXES = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "co.jp", "ne.jp", "or.jp", "go.jp", "ac.jp", "ed.jp", "gr.jp", "lg.jp", "ad.jp",
                    "co.uk", "org.uk", "gov.uk", "ac.uk",
                    "com.au", "net.au", "org.au", "gov.au",
                    "com.br", "com.cn", "co.kr", "com.tw", "com.hk", "com.sg",
                    "co.in", "co.nz", "co.za", "com.mx")));

    private static final Set<String> SUSPICIOUS_JP_PHISH_TLDS = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    "top", "xyz", "buzz", "shop", "cfd", "sbs", "icu", "vip", "club", "live",
                    "click", "cyou", "cc", "cn", "tk", "ml", "ga", "cf", "gq", "work", "monster",
                    "rest", "bar", "info", "online", "site")));

    private static final List<String> JP_LURE_KEYWORDS = Collections.unmodifiableList(Arrays.asList(
            "login", "verify", "secure", "account", "update", "confirm", "auth", "wallet",
            "card", "payment", "support", "service", "notice", "portal", "mypage", "member",
            "point", "refund", "tax", "check", "signin"));

    private static final List<String> WEB3_WALLET_BRAND_TOKENS = Collections.unmodifiableList(Arrays.asList(
            "metamask", "phantom", "rabby", "walletconnect", "ledger", "trezor", "uniswap",
            "opensea", "coinbase", "binance", "bybit", "trustwallet", "keplr", "okxwallet"));

    private static final List<String> WEB3_DRAINER_LURE_TOKENS = Collections.unmodifiableList(Arrays.asList(
            "airdrop", "claim", "drainer", "connect-wallet", "wallet-connect", "sync-wallet",
            "wallet-sync", "verify-wallet", "validate-wallet", "revoke-approve", "permit2",
            "seedphrase", "recovery-phrase", "mint-free", "bonus-claim", "reward-claim",
            "rectify", "dapp-sync"));

    private static final Pattern IPV4_PATTERN = Pattern.compile("^(\\d{1,3}\\.){3}\\d{1,3}$");
    private static final Pattern LOOPBACK_IPV4_PATTERN = Pattern.compile("^127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$");

    private static final List<Pattern> SECRET_VALUE_PATTERNS = Collections.unmodifiableList(Arrays.asList(
            Pattern.compile("\\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\\b"),
            Pattern.compile("\\bgithub_pat_[A-Za-z0-9_]{30,}\\b"),
            Pattern.compile("\\blin_api_[A-Za-z0-9]{20,}\\b"),
            Pattern.compile("\\bsk-(?:ant|proj|live)-[A-Za-z0-9_-]{16,}\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\bBearer\\s+[A-Za-z0-9._~+/=-]{20,}\\b", Pattern.CASE_INSENSITIVE),
            Pattern.compile("\\bCookie:\\s*[^\\s]{8,}", Pattern.CASE_INSENSITIVE),
            Pattern.compile("-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----")));

    // ---- RFC 3492 Punycode constants ----
    private static final int PUNY_BASE = 36;
    private static final int PUNY_TMIN = 1;
    private static final int PUNY_TMAX = 26;
    private static final int PUNY_SKEW = 38;
    private static final int PUNY_DAMP = 700;
    private static final int PUNY_INITIAL_BIAS = 72;
    private static final int PUNY_INITIAL_N = 128;

    public static ConfirmationMode mapRiskTierToConfirmationMode(RiskTier riskTier) {
        if (riskTier == RiskTier.SAFE) return ConfirmationMode.ALLOW;
        if (riskTier == RiskTier.CAUTION) return ConfirmationMode.SINGLE_WARN;
        return ConfirmationMode.DOUBLE_CONFIRM_INTERSTITIAL;
    }

    public static String decodePunycodeLabel(String label) {
        String lower = label.toLowerCase(Locale.ROOT);
        if (!lower.startsWith("xn--")) return lower;
        String input = lower.substring(4);
        List<Integer> output = new ArrayList<Integer>();
        int delim = input.lastIndexOf('-');
        int pos = 0;
        if (delim > 0) {
            for (int j = 0; j < delim; j++) {
                output.add(Integer.valueOf(input.charAt(j)));
            }
            pos = delim + 1;
        }

        int n = PUNY_INITIAL_N;
        int i = 0;
        int bias = PUNY_INITIAL_BIAS;

        try {
            while (pos < input.length()) {
                int oldi = i;
                int w = 1;
                for (int k = PUNY_BASE; ; k += PUNY_BASE) {
                    if (pos >= input.length()) return lower;
                    int digit = punyDigitToBasic(input.charAt(pos++));
                    if (digit >= PUNY_BASE) return lower;
                    i += digit * w;
                    int t = k <= bias ? PUNY_TMIN : (k >= bias + PUNY_TMAX ? PUNY_TMAX : k - bias);
                    if (digit < t) break;
                    w *= (PUNY_BASE - t);
                }
                int outLen = output.size() + 1;
                bias = punyAdapt(i - oldi, outLen, oldi == 0);
                n += i / outLen;
                i %= outLen;
                if (n > 0x10ffff) return lower;
                output.add(i++, Integer.valueOf(n));
            }
            StringBuilder sb = new StringBuilder(output.size());
            for (int idx = 0; idx < output.size(); idx++) {
                sb.appendCodePoint(output.get(idx).intValue());
            }
            return sb.toString();
        } catch (RuntimeException e) {
            return lower;
        }
    }

    private static int punyDigitToBasic(char c) {
        if (c >= '0' && c <= '9') return c - 22;
        if (c >= 'A' && c <= 'Z') return c - 'A';
        if (c >= 'a' && c <= 'z') return c - 'a';
        return PUNY_BASE;
    }

    private static int punyAdapt(int deltaInput, int numPoints, boolean firstTime) {
        int delta = firstTime ? (deltaInput / PUNY_DAMP) : (deltaInput >> 1);
        delta += delta / numPoints;
        int k = 0;
        while (delta > (((PUNY_BASE - PUNY_TMIN) * PUNY_TMAX) >> 1)) {
            delta /= (PUNY_BASE - PUNY_TMIN);
            k += PUNY_BASE;
        }
        return k + (((PUNY_BASE - PUNY_TMIN + 1) * delta) / (delta + PUNY_SKEW));
    }

    public static String extractConfusableSkeleton(String input, Map<String, String> confusableMap) {
        String nfkc = Normalizer.normalize(input, Normalizer.Form.NFKC).toLowerCase(Locale.ROOT);
        StringBuilder mapped = new StringBuilder(nfkc.length());
        for (int i = 0; i < nfkc.length(); i++) {
            String ch = String.valueOf(nfkc.charAt(i));
            String replacement = confusableMap != null ? confusableMap.get(ch) : null;
            if (replacement != null) {
                mapped.append(replacement);
            } else {
                char c = nfkc.charAt(i);
                if (c == '0') mapped.append('o');
                else if (c == '1') mapped.append('l');
                else if (c == '3') mapped.append('e');
                else if (c == '5') mapped.append('s');
                else mapped.append(c);
            }
        }
        return mapped.toString().replace("rn", "m").replace("vv", "w");
    }

    public static String extractEtldPlusOne(String asciiHost) {
        String host = stripTrailingDots(asciiHost.toLowerCase(Locale.ROOT));
        if (host.isEmpty() || IPV4_PATTERN.matcher(host).matches() || host.indexOf(':') >= 0) {
            return host;
        }
        List<String> parts = splitNonEmpty(host, '.');
        if (parts.size() <= 2) return host;
        String lastTwo = parts.get(parts.size() - 2) + "." + parts.get(parts.size() - 1);
        if (MULTI_PART_PUBLIC_SUFFIXES.contains(lastTwo) && parts.size() >= 3) {
            return parts.get(parts.size() - 3) + "." + lastTwo;
        }
        return lastTwo;
    }

    public static boolean isSharedHostingHost(String asciiHost, List<String> apexes) {
        String host = stripTrailingDots(asciiHost.toLowerCase(Locale.ROOT));
        for (int i = 0; i < apexes.size(); i++) {
            String apex = apexes.get(i);
            if (host.equals(apex) || host.endsWith("." + apex)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Pure local WHATWG-compatible HTTP/HTTPS URL canonicalizer matching Phase 1A
     * {@code canonicalizeUrl()} byte-for-byte. Zero network or DNS APIs invoked.
     */
    public static CanonicalizedUrl canonicalizeUrl(String rawInput, Map<String, String> confusableMap) {
        String trimmed = rawInput == null ? "" : rawInput.trim();
        int schemeIdx = trimmed.indexOf("://");
        if (schemeIdx <= 0) {
            return invalidCanonical(trimmed);
        }
        String schemeLower = trimmed.substring(0, schemeIdx).toLowerCase(Locale.ROOT);
        String protocol = schemeLower + ":";
        if (!"http:".equals(protocol) && !"https:".equals(protocol)) {
            return invalidCanonical(trimmed);
        }

        String rest = trimmed.substring(schemeIdx + 3);
        int hashIdx = rest.indexOf('#');
        if (hashIdx >= 0) {
            rest = rest.substring(0, hashIdx);
        }
        int queryIdx = rest.indexOf('?');
        String authorityAndPath = queryIdx >= 0 ? rest.substring(0, queryIdx) : rest;
        String rawQuery = queryIdx >= 0 ? rest.substring(queryIdx + 1) : null;

        int slashIdx = authorityAndPath.indexOf('/');
        String authority = slashIdx >= 0 ? authorityAndPath.substring(0, slashIdx) : authorityAndPath;
        String rawPath = slashIdx >= 0 ? authorityAndPath.substring(slashIdx) : "/";

        int atIdx = authority.lastIndexOf('@');
        if (atIdx >= 0) {
            authority = authority.substring(atIdx + 1);
        }
        if (authority.isEmpty()) {
            return invalidCanonical(trimmed);
        }

        String hostRaw;
        String portRaw = "";
        if (authority.startsWith("[")) {
            int closeBracket = authority.indexOf(']');
            if (closeBracket < 0) return invalidCanonical(trimmed);
            hostRaw = authority.substring(0, closeBracket + 1);
            if (closeBracket + 1 < authority.length()) {
                if (authority.charAt(closeBracket + 1) != ':') return invalidCanonical(trimmed);
                portRaw = authority.substring(closeBracket + 2);
            }
        } else {
            int colonIdx = authority.lastIndexOf(':');
            if (colonIdx >= 0) {
                hostRaw = authority.substring(0, colonIdx);
                portRaw = authority.substring(colonIdx + 1);
            } else {
                hostRaw = authority;
            }
        }
        if (!portRaw.isEmpty()) {
            for (int i = 0; i < portRaw.length(); i++) {
                char c = portRaw.charAt(i);
                if (c < '0' || c > '9') return invalidCanonical(trimmed);
            }
        }

        String asciiHost;
        try {
            if (hostRaw.startsWith("[") && hostRaw.endsWith("]")) {
                asciiHost = hostRaw.toLowerCase(Locale.ROOT);
            } else {
                // Local RFC 3490/3492 IDN conversion (zero DNS/network I/O)
                asciiHost = stripTrailingDots(IDN.toASCII(hostRaw, IDN.ALLOW_UNASSIGNED).toLowerCase(Locale.ROOT));
            }
        } catch (IllegalArgumentException e) {
            return invalidCanonical(trimmed);
        }
        if (asciiHost.isEmpty()) {
            return invalidCanonical(trimmed);
        }

        boolean isDefaultPort = portRaw.isEmpty()
                || ("http:".equals(protocol) && "80".equals(portRaw))
                || ("https:".equals(protocol) && "443".equals(portRaw));
        String portPart = isDefaultPort ? "" : ":" + portRaw;

        String pathname = normalizePathname(rawPath);
        String queryStr = normalizeQuery(rawQuery);
        String canonicalUrl = protocol + "//" + asciiHost + portPart + pathname + queryStr;

        String etldPlusOne = extractEtldPlusOne(asciiHost);

        // Decode Punycode labels and detect IDN homoglyphs
        String[] labels = asciiHost.split("\\.", -1);
        boolean hasPunycode = false;
        StringBuilder unicodeHostSb = new StringBuilder(asciiHost.length());
        for (int i = 0; i < labels.length; i++) {
            if (i > 0) unicodeHostSb.append('.');
            String lbl = labels[i];
            if (lbl.startsWith("xn--")) {
                hasPunycode = true;
                unicodeHostSb.append(decodePunycodeLabel(lbl));
            } else {
                unicodeHostSb.append(lbl);
            }
        }
        String unicodeHost = unicodeHostSb.toString();
        boolean hasNonAscii = false;
        boolean hasMixedScriptHomoglyph = false;
        for (int i = 0; i < unicodeHost.length(); i++) {
            char c = unicodeHost.charAt(i);
            if (c > 0x7f) hasNonAscii = true;
            if (confusableMap != null && confusableMap.containsKey(String.valueOf(c))) {
                hasMixedScriptHomoglyph = true;
            }
        }
        String hostSkeleton = extractConfusableSkeleton(unicodeHost, confusableMap);
        boolean isLoopback = "localhost".equals(asciiHost)
                || "127.0.0.1".equals(asciiHost)
                || "::1".equals(asciiHost)
                || "[::1]".equals(asciiHost)
                || LOOPBACK_IPV4_PATTERN.matcher(asciiHost).matches();

        return new CanonicalizedUrl(
                true,
                trimmed,
                protocol,
                asciiHost,
                unicodeHost,
                etldPlusOne,
                hasPunycode,
                hasNonAscii,
                hasMixedScriptHomoglyph,
                hostSkeleton,
                canonicalUrl,
                KikenSaitoJson.sha256Prefix64(canonicalUrl),
                KikenSaitoJson.sha256Prefix64(asciiHost),
                KikenSaitoJson.sha256Prefix64(etldPlusOne),
                isLoopback);
    }

    public static HanteiResult evaluateUrl(String rawUrl, KikenSaitoSnapshot snapshot) {
        return evaluateUrl(rawUrl, snapshot, Instant.now().toString());
    }

    /**
     * Executes the deterministic 5-step 100% local zero-egress evaluation pipeline.
     */
    public static HanteiResult evaluateUrl(String rawUrl, KikenSaitoSnapshot snapshot, String evaluatedAt) {
        if (snapshot == null) {
            throw new IllegalArgumentException("Verified KikenSaitoSnapshot is required");
        }
        CanonicalizedUrl canon = canonicalizeUrl(rawUrl, snapshot.confusableMap);

        if (!canon.valid || canon.isLoopback) {
            return buildResult(
                    snapshot, canon, RiskTier.SAFE, "none", canon.isLoopback, false,
                    Collections.<DetectionSignal>emptyList(), evaluatedAt);
        }

        boolean sharedHostingMode = isSharedHostingHost(canon.asciiHost, snapshot.sharedHostingApexes);

        // Step 1: Verified official / Tranco / Awai allowlist host hash check
        if (!sharedHostingMode
                && (snapshot.isAllowlistedHostHash(canon.hostHashPrefix)
                || snapshot.isAllowlistedHostHash(canon.etldPlusOneHashPrefix))) {
            return buildResult(
                    snapshot, canon, RiskTier.SAFE, "allowlist", true, false,
                    Collections.<DetectionSignal>emptyList(), evaluatedAt);
        }

        List<DetectionSignal> signals = new ArrayList<DetectionSignal>();

        // Step 2: Exact canonical URL 64-bit SHA-256 prefix match (applies to ALL hosts incl. shared hosting)
        KikenSaitoSnapshot.HashPrefixEntry exactUrlHit = snapshot.findUrlHashPrefix(canon.canonicalUrlHashPrefix);
        if (exactUrlHit != null) {
            signals.add(new DetectionSignal(
                    "EXACT_CANONICAL_URL_HASH_MATCH",
                    2,
                    exactUrlHit.category,
                    RiskTier.CRITICAL,
                    exactUrlHit.feeds,
                    "参照フィード（" + joinStrings(exactUrlHit.feeds, ", ") + "）において、この正規化URLと一致するリスク報告が登録されています。",
                    "Exact canonical URL hash matched feeds: " + joinStrings(exactUrlHit.feeds, ", ") + "."));
        }

        // Step 3: Host / eTLD+1 64-bit SHA-256 prefix match (STRICTLY SKIPPED for sharedHostingApexes)
        if (!sharedHostingMode) {
            KikenSaitoSnapshot.HashPrefixEntry hostHit = snapshot.findHostHashPrefix(canon.hostHashPrefix);
            if (hostHit == null) {
                hostHit = snapshot.findHostHashPrefix(canon.etldPlusOneHashPrefix);
            }
            if (hostHit != null) {
                signals.add(new DetectionSignal(
                        "HOST_OR_ETLD_HASH_MATCH",
                        3,
                        hostHit.category,
                        RiskTier.CRITICAL,
                        hostHit.feeds,
                        "参照フィード（" + joinStrings(hostHit.feeds, ", ") + "）において、このドメイン（"
                                + canon.asciiHost + "）に関するリスク報告が登録されています。",
                        "Host/eTLD+1 hash matched feeds: " + joinStrings(hostHit.feeds, ", ") + "."));
            }
        }

        // Step 4: Japan domestic brand impersonation heuristics
        if (!sharedHostingMode) {
            evaluateJapanBrandHeuristics(canon, snapshot.japanBrandRules, signals);
        }

        // Step 5: Web3 / crypto drainer domain hash match & wallet/claim/airdrop heuristics
        if (!sharedHostingMode) {
            KikenSaitoSnapshot.HashPrefixEntry web3Hit = snapshot.findWeb3HostHashPrefix(canon.hostHashPrefix);
            if (web3Hit == null) {
                web3Hit = snapshot.findWeb3HostHashPrefix(canon.etldPlusOneHashPrefix);
            }
            if (web3Hit != null) {
                signals.add(new DetectionSignal(
                        "WEB3_DRAINER_HOST_HASH_MATCH",
                        5,
                        "web3-drainer",
                        RiskTier.CRITICAL,
                        web3Hit.feeds,
                        "Web3脅威情報（" + joinStrings(web3Hit.feeds, ", ")
                                + "）において、暗号資産ウォレット詐欺・ドレイナー関連ドメインとして報告されています。",
                        "Web3 drainer host hash matched feeds: " + joinStrings(web3Hit.feeds, ", ") + "."));
            }
            evaluateWeb3DrainerHeuristics(canon, signals);
        }

        if (signals.isEmpty()) {
            return buildResult(
                    snapshot, canon, RiskTier.SAFE, "none", false, sharedHostingMode,
                    Collections.<DetectionSignal>emptyList(), evaluatedAt);
        }

        RiskTier riskTier = RiskTier.SAFE;
        Set<String> categories = new LinkedHashSet<String>();
        for (int i = 0; i < signals.size(); i++) {
            DetectionSignal sig = signals.get(i);
            riskTier = RiskTier.max(riskTier, sig.severity);
            categories.add(sig.category);
        }
        String threatCategory = categories.size() > 1
                ? "mixed"
                : categories.iterator().next();

        return buildResult(
                snapshot, canon, riskTier, threatCategory, false, sharedHostingMode,
                signals, evaluatedAt);
    }

    /**
     * Records a warning/override decision receipt enforcing fail-closed {@code ConfirmationPolicy}.
     */
    public static KeikokuReceiptResult recordKeikokuReceipt(
            String receiptId,
            HanteiResult hantei,
            String sentakuKodo,
            boolean doubleConfirmKanryo,
            String nowIso) {
        if (receiptId == null || receiptId.trim().isEmpty() || hantei == null || hantei.hanteiId.isEmpty()) {
            return new KeikokuReceiptResult(
                    false, "INVALID_RECEIPT_INPUT", "receiptId and hantei are required.",
                    null, null, null, RiskTier.SAFE, sentakuKodo, ConfirmationMode.ALLOW,
                    doubleConfirmKanryo, null, nowIso);
        }

        if ("overridden-with-confirmation".equals(sentakuKodo)
                && hantei.confirmationMode == ConfirmationMode.DOUBLE_CONFIRM_INTERSTITIAL
                && !doubleConfirmKanryo) {
            return new KeikokuReceiptResult(
                    false,
                    "DOUBLE_CONFIRM_REQUIRED",
                    "Fail-closed ConfirmationPolicy: warning/critical risk interstitial override requires double-confirm completion (doubleConfirmKanryo=true).",
                    null, hantei.hanteiId, hantei.snapshotId, hantei.riskTier, sentakuKodo,
                    hantei.confirmationMode, false, null, nowIso);
        }

        String trimmedId = receiptId.trim();
        Map<String, Object> digestObj = new LinkedHashMap<String, Object>();
        digestObj.put("receiptId", trimmedId);
        digestObj.put("hanteiId", hantei.hanteiId);
        digestObj.put("snapshotId", hantei.snapshotId);
        digestObj.put("sentakuKodo", sentakuKodo);
        digestObj.put("doubleConfirmKanryo", Boolean.valueOf(doubleConfirmKanryo));
        String digest = KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(digestObj));

        return new KeikokuReceiptResult(
                true,
                "OK",
                "Recorded KikenSaitoKeikokuReceipt locally.",
                trimmedId,
                hantei.hanteiId,
                hantei.snapshotId,
                hantei.riskTier,
                sentakuKodo,
                hantei.confirmationMode,
                doubleConfirmKanryo,
                "sha256:" + digest,
                nowIso);
    }

    /**
     * Records a local {@code GoKenchiHoukoku} false-positive report without raw URL egress
     * (stores only host + 64-bit URL SHA-256 prefix) and enforces ADR-0093 secret rejection.
     */
    public static GoKenchiHoukokuReceipt createGoKenchiHoukoku(
            String houkokuId,
            HanteiResult hantei,
            String houkokuRiyu,
            String hosokuMemo,
            String nowIso) {
        String id = houkokuId == null ? "" : houkokuId.trim();
        String riyu = houkokuRiyu == null ? "" : houkokuRiyu.trim();
        String memo = hosokuMemo == null ? "" : hosokuMemo.trim();
        if (id.isEmpty() || hantei == null || hantei.canonicalHost.isEmpty() || riyu.isEmpty()) {
            return new GoKenchiHoukokuReceipt(
                    false, "INVALID_INPUT", "houkokuId, hantei, taishoHost, and houkokuRiyu are required.",
                    null, null, null, null, null, null, null, null, false, null, nowIso);
        }
        if (containsSecretPattern(riyu) || (!memo.isEmpty() && containsSecretPattern(memo))) {
            return new GoKenchiHoukokuReceipt(
                    false, "ADR0093_SECRET_REJECTED",
                    "ADR-0093 fail-closed: detected raw token/cookie/private-key material in GoKenchiHoukoku.",
                    null, hantei.hanteiId, hantei.snapshotId, hantei.canonicalHost, hantei.urlSha256Prefix,
                    null, null, null, false, null, nowIso);
        }
        String clippedRiyu = riyu.length() > 500 ? riyu.substring(0, 500) : riyu;
        String clippedMemo = memo.isEmpty() ? null : (memo.length() > 500 ? memo.substring(0, 500) : memo);

        Map<String, Object> digestObj = new LinkedHashMap<String, Object>();
        digestObj.put("houkokuId", id);
        digestObj.put("hanteiId", hantei.hanteiId);
        digestObj.put("snapshotId", hantei.snapshotId);
        digestObj.put("taishoHost", hantei.canonicalHost);
        digestObj.put("urlSha256Prefix", hantei.urlSha256Prefix);
        digestObj.put("houkokuRiyu", clippedRiyu);
        String digest = KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(digestObj));

        return new GoKenchiHoukokuReceipt(
                true,
                "OK",
                "Recorded sanitized local GoKenchiHoukoku receipt (zero raw URL egress).",
                id,
                hantei.hanteiId,
                hantei.snapshotId,
                hantei.canonicalHost,
                hantei.urlSha256Prefix,
                clippedRiyu,
                clippedMemo,
                "uketsuke-zumi",
                false,
                "sha256:" + digest,
                nowIso);
    }

    private static boolean containsSecretPattern(String text) {
        for (int i = 0; i < SECRET_VALUE_PATTERNS.size(); i++) {
            if (SECRET_VALUE_PATTERNS.get(i).matcher(text).find()) {
                return true;
            }
        }
        return false;
    }

    private static void evaluateJapanBrandHeuristics(
            CanonicalizedUrl canon,
            List<KikenSaitoSnapshot.JapanBrandRule> rules,
            List<DetectionSignal> signals) {
        String[] hostLabels = canon.asciiHost.split("\\.");
        String[] skeletonLabels = canon.hostSkeleton.split("\\.");
        String tld = hostLabels.length > 0 ? hostLabels[hostLabels.length - 1] : "";
        String compactHostSkeleton = canon.hostSkeleton.replaceAll("[^a-z0-9]", "");
        String primaryLabel = skeletonLabels.length > 0 ? skeletonLabels[0] : "";
        String etldPrimary = extractPrimaryLabel(canon.etldPlusOne);
        String etldPrimarySkeleton = extractPrimaryLabel(canon.hostSkeleton);

        for (int i = 0; i < rules.size(); i++) {
            KikenSaitoSnapshot.JapanBrandRule rule = rules.get(i);
            if (isOfficialDomainForRule(canon.asciiHost, rule)) continue;

            // 4a. IDN homograph / Punycode spoofing
            if (canon.hasPunycode || canon.hasMixedScriptHomoglyph) {
                boolean matchesSkeleton = false;
                for (String sk : rule.targetSkeletons) {
                    if (compactHostSkeleton.contains(sk)) {
                        matchesSkeleton = true;
                        break;
                    }
                    for (String lbl : skeletonLabels) {
                        if (lbl.equals(sk) || lbl.contains(sk)) {
                            matchesSkeleton = true;
                            break;
                        }
                    }
                    if (matchesSkeleton) break;
                }
                if (matchesSkeleton) {
                    signals.add(new DetectionSignal(
                            "JP_BRAND_IDN_HOMOGRAPH:" + rule.brandId,
                            4,
                            "jp-brand-impersonation",
                            RiskTier.CRITICAL,
                            Collections.singletonList("local-jp-brand-heuristics"),
                            "国内ブランド「" + rule.brandNameJa + "」に酷似した国際化ドメイン（IDNホモグラフ／Punycode）のパターンが検知されました。",
                            "Detected IDN homograph/Punycode spoofing resembling JP brand '" + rule.brandId + "'."));
                    continue;
                }
            }

            // 4b. Brand keyword impersonation on non-official domain
            boolean exactToken = false;
            for (String tok : rule.tokens) {
                if (canon.asciiHost.contains(tok)
                        || canon.hostSkeleton.contains(tok)
                        || compactHostSkeleton.contains(tok.replace("-", ""))) {
                    exactToken = true;
                    break;
                }
            }
            if (exactToken) {
                boolean hasLure = false;
                for (String kw : JP_LURE_KEYWORDS) {
                    if (canon.asciiHost.contains(kw)) {
                        hasLure = true;
                        break;
                    }
                }
                boolean hasSuspiciousTld = SUSPICIOUS_JP_PHISH_TLDS.contains(tld);
                boolean isSubdomainMasquerade = hostLabels.length >= 3
                        && !isOfficialDomainForRule(canon.etldPlusOne, rule);
                RiskTier severity = (hasLure || hasSuspiciousTld || isSubdomainMasquerade)
                        ? RiskTier.WARNING
                        : RiskTier.CAUTION;

                signals.add(new DetectionSignal(
                        "JP_BRAND_KEYWORD_IMPERSONATION:" + rule.brandId,
                        4,
                        "jp-brand-impersonation",
                        severity,
                        Collections.singletonList("local-jp-brand-heuristics"),
                        "国内ブランド「" + rule.brandNameJa + "」の名称・キーワードが非公式ドメイン（"
                                + canon.etldPlusOne + "）に含まれています。",
                        "Brand keyword for '" + rule.brandId + "' appears in non-official domain '"
                                + canon.etldPlusOne + "'."));
                continue;
            }

            // 4c. 1-char edit-distance typosquatting (targetSkeletons length >= 5)
            boolean typoMatch = false;
            for (String sk : rule.targetSkeletons) {
                if (sk.length() < 5) continue;
                int d1 = levenshteinDistance(etldPrimarySkeleton, sk);
                int d2 = levenshteinDistance(primaryLabel, sk);
                int d3 = levenshteinDistance(etldPrimary, sk);
                if ((d1 > 0 && d1 <= 1) || (d2 > 0 && d2 <= 1) || (d3 > 0 && d3 <= 1)) {
                    typoMatch = true;
                    break;
                }
            }
            if (typoMatch) {
                signals.add(new DetectionSignal(
                        "JP_BRAND_TYPOSQUAT:" + rule.brandId,
                        4,
                        "jp-brand-impersonation",
                        RiskTier.WARNING,
                        Collections.singletonList("local-jp-brand-heuristics"),
                        "国内ブランド「" + rule.brandNameJa + "」の公式ドメインと1文字違いの類似ドメイン（タイポスクワッティング候補）が検知されました。",
                        "Detected likely typosquatting domain closely matching JP brand '" + rule.brandId + "'."));
            }
        }
    }

    private static void evaluateWeb3DrainerHeuristics(CanonicalizedUrl canon, List<DetectionSignal> signals) {
        String lowerUrl = canon.canonicalUrl.toLowerCase(Locale.ROOT);
        boolean hasWalletBrand = false;
        for (String tok : WEB3_WALLET_BRAND_TOKENS) {
            if (canon.asciiHost.contains(tok) || canon.hostSkeleton.contains(tok)) {
                hasWalletBrand = true;
                break;
            }
        }
        List<String> matchedLures = new ArrayList<String>();
        for (String tok : WEB3_DRAINER_LURE_TOKENS) {
            if (canon.asciiHost.contains(tok) || lowerUrl.contains(tok)) {
                matchedLures.add(tok);
            }
        }
        if (hasWalletBrand && !matchedLures.isEmpty()) {
            List<String> top = matchedLures.subList(0, Math.min(2, matchedLures.size()));
            signals.add(new DetectionSignal(
                    "WEB3_WALLET_DRAINER_HEURISTIC",
                    5,
                    "web3-drainer",
                    RiskTier.CRITICAL,
                    Collections.singletonList("local-web3-drainer-heuristics"),
                    "ウォレット名称と署名・エアドロップ誘導語（" + joinStrings(top, ", ")
                            + "）を組み合わせた不審なWeb3サイトパターンが検知されました。",
                    "Detected suspicious Web3 wallet + claim/drainer spoofing pattern ("
                            + joinStrings(matchedLures, ", ") + ")."));
        } else if (matchedLures.size() >= 2) {
            List<String> top = matchedLures.subList(0, Math.min(3, matchedLures.size()));
            signals.add(new DetectionSignal(
                    "WEB3_CLAIM_AIRDROP_SPOOF_HEURISTIC",
                    5,
                    "web3-drainer",
                    RiskTier.WARNING,
                    Collections.singletonList("local-web3-drainer-heuristics"),
                    "暗号資産のエアドロップ請求・ウォレット同期を装う複数の特徴（" + joinStrings(top, ", ")
                            + "）が検知されました。",
                    "Detected multiple crypto airdrop/wallet-sync drainer lure signals ("
                            + joinStrings(matchedLures, ", ") + ")."));
        }
    }

    private static HanteiResult buildResult(
            KikenSaitoSnapshot snapshot,
            CanonicalizedUrl canon,
            RiskTier riskTier,
            String threatCategory,
            boolean allowlisted,
            boolean sharedHostingMode,
            List<DetectionSignal> signals,
            String evaluatedAt) {
        ConfirmationMode confirmationMode = mapRiskTierToConfirmationMode(riskTier);
        Set<String> feedSet = new HashSet<String>();
        List<String> signalCodes = new ArrayList<String>(signals.size());
        for (int i = 0; i < signals.size(); i++) {
            DetectionSignal s = signals.get(i);
            feedSet.addAll(s.feeds);
            signalCodes.add(s.code);
        }
        List<String> matchedFeeds = new ArrayList<String>(feedSet);
        Collections.sort(matchedFeeds);

        NonDefamatoryWarningPayload payload = buildWarningPayload(
                riskTier, threatCategory, signals, matchedFeeds, snapshot);

        Map<String, Object> digestObj = new LinkedHashMap<String, Object>();
        digestObj.put("snapshotId", snapshot.snapshotId);
        digestObj.put("urlSha256Prefix", canon.canonicalUrlHashPrefix);
        digestObj.put("riskTier", riskTier.wireValue);
        digestObj.put("confirmationMode", confirmationMode.wireValue);
        digestObj.put("signalCodes", signalCodes);
        String digest = KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(digestObj));

        return new HanteiResult(
                "hantei:" + digest.substring(0, 16),
                snapshot.snapshotId,
                canon.rawUrl,
                canon.canonicalUrl,
                canon.asciiHost,
                canon.unicodeHost,
                canon.canonicalUrlHashPrefix,
                riskTier,
                threatCategory,
                confirmationMode,
                allowlisted,
                sharedHostingMode,
                signals,
                matchedFeeds,
                payload,
                evaluatedAt,
                "sha256:" + digest);
    }

    private static NonDefamatoryWarningPayload buildWarningPayload(
            RiskTier riskTier,
            String threatCategory,
            List<DetectionSignal> signals,
            List<String> matchedFeeds,
            KikenSaitoSnapshot snapshot) {
        if (riskTier == RiskTier.SAFE) return null;
        ConfirmationMode confirmationMode = mapRiskTierToConfirmationMode(riskTier);
        List<String> reasonsJa = new ArrayList<String>(signals.size());
        for (int i = 0; i < signals.size(); i++) {
            reasonsJa.add(signals.get(i).summaryJa);
        }
        String headlineJa = riskTier == RiskTier.CAUTION
                ? HEADLINE_CAUTION_JA
                : HEADLINE_WARNING_CRITICAL_JA;
        String descriptionJa = riskTier == RiskTier.CAUTION
                ? "このURLにはなりすましやリスクサイトに共通する特徴がローカル判定で検知されています。公式URLをご確認のうえ、安全な画面に戻ることを推奨します。判定は外部公開情報およびヒューリスティクスに基づくものであり、誤検知の可能性があります。"
                : "このURLは公開脅威情報またはローカル検知ルールにより、フィッシング・マルウェア・不正署名誘導等のリスクサイトとして報告・検知されています。個人情報・認証情報・ウォレット署名の入力は控え、安全な画面に戻ることを強く推奨します。誤検知と思われる場合は「誤検知を報告」からお知らせください。";

        return new NonDefamatoryWarningPayload(
                riskTier,
                confirmationMode,
                headlineJa,
                descriptionJa,
                threatCategoryLabelJa(threatCategory),
                matchedFeeds,
                reasonsJa,
                snapshot.snapshotId,
                snapshot.compiledAt);
    }

    private static String threatCategoryLabelJa(String cat) {
        if ("web3-drainer".equals(cat)) return "Web3・暗号資産ウォレット詐欺（ドレイナー）候補";
        if ("jp-brand-impersonation".equals(cat)) return "国内ブランドなりすまし・類似ドメイン候補";
        if ("general-phishing-malware".equals(cat)) return "フィッシング・マルウェア配布リスク候補";
        if ("mixed".equals(cat)) return "複合的なフィッシング・リスクサイト候補";
        return "リスクサイト候補";
    }

    private static boolean isOfficialDomainForRule(String asciiHost, KikenSaitoSnapshot.JapanBrandRule rule) {
        for (String official : rule.officialDomains) {
            if (asciiHost.equals(official) || asciiHost.endsWith("." + official)) {
                return true;
            }
        }
        return false;
    }

    private static int levenshteinDistance(String a, String b) {
        if (a.equals(b)) return 0;
        if (a.isEmpty()) return b.length();
        if (b.isEmpty()) return a.length();
        if (Math.abs(a.length() - b.length()) > 2) return 3;
        int[] prev = new int[b.length() + 1];
        int[] curr = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) prev[j] = j;
        for (int i = 1; i <= a.length(); i++) {
            curr[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                curr[j] = Math.min(Math.min(prev[j] + 1, curr[j - 1] + 1), prev[j - 1] + cost);
            }
            System.arraycopy(curr, 0, prev, 0, prev.length);
        }
        return prev[b.length()];
    }

    private static String extractPrimaryLabel(String hostOrEtld) {
        List<String> parts = splitNonEmpty(hostOrEtld, '.');
        return parts.isEmpty() ? "" : parts.get(0);
    }

    private static CanonicalizedUrl invalidCanonical(String raw) {
        return new CanonicalizedUrl(
                false, raw, "", "", "", "", false, false, false, "", "", "", "", "", false);
    }

    private static String stripTrailingDots(String s) {
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == '.') {
            end--;
        }
        return end == s.length() ? s : s.substring(0, end);
    }

    private static List<String> splitNonEmpty(String s, char delim) {
        List<String> out = new ArrayList<String>();
        int start = 0;
        for (int i = 0; i <= s.length(); i++) {
            if (i == s.length() || s.charAt(i) == delim) {
                if (i > start) {
                    out.add(s.substring(start, i));
                }
                start = i + 1;
            }
        }
        return out;
    }

    private static String normalizePathname(String rawPath) {
        String p = rawPath == null || rawPath.isEmpty() ? "/" : rawPath;
        // Collapse consecutive slashes
        StringBuilder collapsed = new StringBuilder(p.length());
        boolean prevSlash = false;
        for (int i = 0; i < p.length(); i++) {
            char c = p.charAt(i);
            if (c == '/') {
                if (!prevSlash) {
                    collapsed.append('/');
                    prevSlash = true;
                }
            } else {
                collapsed.append(c);
                prevSlash = false;
            }
        }
        String res = collapsed.toString();
        if (res.length() > 1 && res.endsWith("/")) {
            res = res.substring(0, res.length() - 1);
        }
        return res.isEmpty() ? "/" : res;
    }

    private static String normalizeQuery(String rawQuery) {
        if (rawQuery == null || rawQuery.isEmpty()) return "";
        String[] parts = rawQuery.split("&", -1);
        List<String[]> pairs = new ArrayList<String[]>();
        for (int i = 0; i < parts.length; i++) {
            String seg = parts[i];
            if (seg.isEmpty()) continue;
            int eq = seg.indexOf('=');
            String k = eq >= 0 ? seg.substring(0, eq) : seg;
            String v = eq >= 0 ? seg.substring(eq + 1) : "";
            pairs.add(new String[]{decodeFormComponent(k), decodeFormComponent(v)});
        }
        if (pairs.isEmpty()) return "";
        Collections.sort(pairs, new Comparator<String[]>() {
            @Override
            public int compare(String[] a, String[] b) {
                return a[0].compareTo(b[0]);
            }
        });
        StringBuilder sb = new StringBuilder("?");
        for (int i = 0; i < pairs.size(); i++) {
            if (i > 0) sb.append('&');
            sb.append(encodeURIComponent(pairs.get(i)[0]))
                    .append('=')
                    .append(encodeURIComponent(pairs.get(i)[1]));
        }
        return sb.toString();
    }

    private static String decodeFormComponent(String s) {
        ByteArrayOutputStream out = new ByteArrayOutputStream(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '+') {
                out.write(' ');
            } else if (c == '%' && i + 2 < s.length()) {
                int hi = hexDigit(s.charAt(i + 1));
                int lo = hexDigit(s.charAt(i + 2));
                if (hi >= 0 && lo >= 0) {
                    out.write((hi << 4) | lo);
                    i += 2;
                } else {
                    out.write('%');
                }
            } else {
                byte[] utf8 = String.valueOf(c).getBytes(StandardCharsets.UTF_8);
                out.write(utf8, 0, utf8.length);
            }
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private static int hexDigit(char c) {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    }

    /** Matches JavaScript {@code encodeURIComponent()} byte-for-byte. */
    private static String encodeURIComponent(String s) {
        byte[] bytes = s.getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder(bytes.length);
        for (int i = 0; i < bytes.length; i++) {
            int b = bytes[i] & 0xff;
            if ((b >= 'A' && b <= 'Z')
                    || (b >= 'a' && b <= 'z')
                    || (b >= '0' && b <= '9')
                    || b == '-' || b == '_' || b == '.' || b == '!' || b == '~'
                    || b == '*' || b == '\'' || b == '(' || b == ')') {
                sb.append((char) b);
            } else {
                sb.append('%');
                sb.append(Character.toUpperCase(Character.forDigit((b >>> 4) & 0xf, 16)));
                sb.append(Character.toUpperCase(Character.forDigit(b & 0xf, 16)));
            }
        }
        return sb.toString();
    }

    private static String joinStrings(List<String> items, String sep) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) sb.append(sep);
            sb.append(items.get(i));
        }
        return sb.toString();
    }

    private KikenSaitoHantei() {}
}
