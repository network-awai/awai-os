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

/**
 * Awai OS Phase 2B {@code meiwaku-denwa} native guard for {@code android.telecom.CallScreeningService}
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Enforces:
 * <ul>
 *   <li>Budgets: {@code tier1 <= 200ms}, {@code tier2 <= 1200ms}, {@code endToEndHardBudgetMs <= 5000ms},
 *       automatic fallback to Tier 1 local verdict on timeout.</li>
 *   <li>E.164 normalization, international non-contact warning, spoofed Japanese police suffix
 *       {@code +...-0110} over international prefix ({@code critical}), restricted/unknown caller ID,
 *       and MIC Japan {@code 050} IP numbering tier ({@code caution}).</li>
 *   <li>Zero-PII external lookup strictly using 32-bit k-anonymity SHA-256 prefix
 *       ({@code 8-char lowercase hex SHA-256 of E.164}) — never plaintext phone numbers or contacts.</li>
 * </ul>
 */
public final class AwaiCallScreeningGuard {
    public static final int TIER1_LOCAL_BUDGET_MS = 200;
    public static final int TIER2_LOOKUP_BUDGET_MS = 1200;
    public static final int END_TO_END_HARD_BUDGET_MS = 5000;

    public static final Set<String> SEED_COMMUNITY_DENWA_PREFIX32 = Collections.unmodifiableSet(
            new HashSet<String>(Arrays.asList(
                    SagiBougyoGaibuShokai.computeKAnonymityPrefix32("+815099990001"),
                    SagiBougyoGaibuShokai.computeKAnonymityPrefix32("+18005550110")
            )));

    public enum CallScreeningAction {
        ALLOW,
        WARN_NOTIFICATION,
        SILENCE_AND_WARN,
        DISALLOW_AND_REJECT
    }

    public static final class NormalizedPhone {
        public final String e164;
        public final boolean isRestricted;
        public final boolean isInternational;
        public final String micKubun;

        public NormalizedPhone(String e164, boolean isRestricted, boolean isInternational, String micKubun) {
            this.e164 = e164;
            this.isRestricted = isRestricted;
            this.isInternational = isInternational;
            this.micKubun = micKubun;
        }
    }

    public static final class CallInput {
        public final String rawPhoneNumber;
        public final boolean inContacts;
        public final boolean isRestrictedOrUnknown;

        public CallInput(String rawPhoneNumber, boolean inContacts, boolean isRestrictedOrUnknown) {
            this.rawPhoneNumber = rawPhoneNumber;
            this.inContacts = inContacts;
            this.isRestrictedOrUnknown = isRestrictedOrUnknown;
        }
    }

    public static final class DenwaHanteiResult {
        public final SagiBougyoGaibuShokai.SagiBougyoDomain domain =
                SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_DENWA;
        public final String hanteiId;
        public final String normalizedE164;
        public final String bangoSha256Prefix;
        public final boolean kokusaiBangoFlag;
        public final boolean keisatsu0110Gisou;
        public final boolean hitsuuchiFlag;
        public final String micKubun;
        public final KikenSaitoHantei.RiskTier riskTier;
        public final KikenSaitoHantei.ConfirmationMode confirmationMode;
        public final CallScreeningAction callAction;
        public final SagiBougyoGaibuShokai.HogoEgressMode egressMode;
        public final int fullTextBytesHeld = 0;
        public final boolean piiExcluded = true;
        public final long elapsedMs;
        public final boolean withinHardBudget;
        public final List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals;
        public final List<String> matchedFeeds;
        public final List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts;
        public final SagiBougyoGaibuShokai.SagiBougyoWarningPayload warningPayload;
        public final String evaluatedAt;
        public final String hanteiCid;

        public DenwaHanteiResult(
                String hanteiId,
                String normalizedE164,
                String bangoSha256Prefix,
                boolean kokusaiBangoFlag,
                boolean keisatsu0110Gisou,
                boolean hitsuuchiFlag,
                String micKubun,
                KikenSaitoHantei.RiskTier riskTier,
                KikenSaitoHantei.ConfirmationMode confirmationMode,
                CallScreeningAction callAction,
                SagiBougyoGaibuShokai.HogoEgressMode egressMode,
                long elapsedMs,
                boolean withinHardBudget,
                List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals,
                List<String> matchedFeeds,
                List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts,
                SagiBougyoGaibuShokai.SagiBougyoWarningPayload warningPayload,
                String evaluatedAt,
                String hanteiCid) {
            this.hanteiId = hanteiId;
            this.normalizedE164 = normalizedE164;
            this.bangoSha256Prefix = bangoSha256Prefix;
            this.kokusaiBangoFlag = kokusaiBangoFlag;
            this.keisatsu0110Gisou = keisatsu0110Gisou;
            this.hitsuuchiFlag = hitsuuchiFlag;
            this.micKubun = micKubun;
            this.riskTier = riskTier;
            this.confirmationMode = confirmationMode;
            this.callAction = callAction;
            this.egressMode = egressMode;
            this.elapsedMs = elapsedMs;
            this.withinHardBudget = withinHardBudget;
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
            // Zero-PII: include only 32-bit k-anonymity prefix and classification flags (never plaintext phone)
            m.put("bangoSha256Prefix", bangoSha256Prefix);
            m.put("kokusaiBangoFlag", Boolean.valueOf(kokusaiBangoFlag));
            m.put("keisatsu0110Gisou", Boolean.valueOf(keisatsu0110Gisou));
            m.put("hitsuuchiFlag", Boolean.valueOf(hitsuuchiFlag));
            m.put("micKubun", micKubun);
            m.put("callAction", callAction.name());
            m.put("elapsedMs", Long.valueOf(elapsedMs));
            m.put("withinHardBudget", Boolean.valueOf(withinHardBudget));
            return m;
        }
    }

    public static NormalizedPhone normalizePhoneToE164(String raw) {
        String trimmed = raw != null ? raw.trim() : "";
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (trimmed.isEmpty()
                || "anonymous".equals(lower)
                || "private".equals(lower)
                || "unknown".equals(lower)
                || "restricted".equals(lower)
                || "非通知".equals(trimmed)
                || "通知不可能".equals(trimmed)) {
            return new NormalizedPhone("restricted", true, false, "restricted");
        }

        StringBuilder sb = new StringBuilder(trimmed.length());
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c >= '０' && c <= '９') {
                sb.append((char) (c - 0xfee0));
            } else if (c == '＋') {
                sb.append('+');
            } else if (c == ' ' || c == '\t' || c == '-' || c == '(' || c == ')' || c == '.') {
                // strip formatting separators
            } else {
                sb.append(c);
            }
        }
        String cleaned = sb.toString();

        // Japan international dial prefix 010 -> +
        if (cleaned.startsWith("010") && cleaned.length() >= 10) {
            cleaned = "+" + cleaned.substring(3);
        }

        String e164;
        if (cleaned.startsWith("+")) {
            e164 = "+" + digitsOnly(cleaned.substring(1));
        } else if (cleaned.startsWith("00") && cleaned.length() >= 10) {
            e164 = "+" + digitsOnly(cleaned.substring(2));
        } else if (cleaned.startsWith("0")) {
            e164 = "+81" + digitsOnly(cleaned.substring(1));
        } else {
            e164 = "+" + digitsOnly(cleaned);
        }

        boolean isInternational = !e164.startsWith("+81");
        String micKubun = "international";
        if (!isInternational) {
            if (e164.startsWith("+8150")) {
                micKubun = "ip-050";
            } else if (e164.startsWith("+81120") || e164.startsWith("+81800")) {
                micKubun = "freedial-0120-0800";
            } else if (e164.startsWith("+8170") || e164.startsWith("+8180") || e164.startsWith("+8190")) {
                micKubun = "domestic-mobile";
            } else if (e164.startsWith("+81570")) {
                micKubun = "navidial-0570";
            } else {
                micKubun = "domestic-fixed";
            }
        }
        return new NormalizedPhone(e164, false, isInternational, micKubun);
    }

    public static DenwaHanteiResult evaluateCall(CallInput input, SagiBougyoGaibuShokai.EvalOptions options) {
        return evaluateCall(input, options, TIER2_LOOKUP_BUDGET_MS);
    }

    public static DenwaHanteiResult evaluateCall(
            CallInput input,
            SagiBougyoGaibuShokai.EvalOptions options,
            int tier2TimeoutOverrideMs) {
        long startNs = System.nanoTime();
        SagiBougyoGaibuShokai.EvalOptions opts = options != null
                ? options : new SagiBougyoGaibuShokai.EvalOptions(null, null, null, null);
        String nowIso = opts.effectiveNowIso();
        SagiBougyoGaibuShokai.HogoEgressConfig egressConfig = opts.effectiveEgressConfig(nowIso);

        NormalizedPhone norm = normalizePhoneToE164(input != null ? input.rawPhoneNumber : "");
        boolean hitsuuchiFlag = (input != null && input.isRestrictedOrUnknown) || norm.isRestricted;
        boolean inContacts = input != null && input.inContacts;
        String bangoSha256Prefix = SagiBougyoGaibuShokai.computeKAnonymityPrefix32(norm.e164);

        List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals =
                new ArrayList<SagiBougyoGaibuShokai.SagiBougyoSignal>();
        List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts =
                new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>();
        boolean keisatsu0110Gisou = false;

        if (hitsuuchiFlag) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "DENWA_RESTRICTED_UNKNOWN",
                    KikenSaitoHantei.RiskTier.CAUTION,
                    Collections.singletonList("mic-jp-numbering"),
                    "非通知または発信者番号不明の着信です。",
                    "Restricted or unknown caller ID."));
        } else {
            String digits = digitsOnly(norm.e164);
            if (norm.isInternational && digits.endsWith("0110")) {
                keisatsu0110Gisou = true;
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "DENWA_KEISATSU_0110_INTERNATIONAL_SPOOF",
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Arrays.asList("mic-jp-numbering", "local-denwa-rules"),
                        "国際電話番号プレフィックスに日本の警察署代表末尾「0110」を組み合わせたなりすまし着信パターンが検知されました。",
                        "Detected international caller ID spoofing Japanese police suffix 0110."));
            } else if (norm.isInternational && !inContacts) {
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "DENWA_INTERNATIONAL_NON_CONTACT",
                        KikenSaitoHantei.RiskTier.WARNING,
                        Collections.singletonList("mic-jp-numbering"),
                        "連絡先に登録されていない国際電話番号からの着信・折り返し番号です。",
                        "International phone number not present in user contacts."));
            }

            if ("ip-050".equals(norm.micKubun) && !inContacts) {
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "DENWA_MIC_050_NON_CONTACT",
                        KikenSaitoHantei.RiskTier.CAUTION,
                        Collections.singletonList("mic-jp-numbering"),
                        "総務省指定区分の 050 IP 電話番号（連絡先未登録）です。発信元の確認を推奨します。",
                        "Unlisted 050 IP phone allocation (MIC Japan numbering)."));
            }

            if (SEED_COMMUNITY_DENWA_PREFIX32.contains(bangoSha256Prefix)) {
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "DENWA_COMMUNITY_HASH_PREFIX_MATCH",
                        KikenSaitoHantei.RiskTier.WARNING,
                        Collections.singletonList("community-denwa-k-anon"),
                        "オプトイン迷惑電話ハッシュプレフィックス DB に一致しました（誤検知報告可能）。",
                        "Matched opt-in community phone k-anonymity SHA-256 prefix DB."));
            }

            // Tier 2 k-anonymity 32-bit prefix lookup (NEVER transmits plaintext phone number or contacts!)
            if (!inContacts) {
                long elapsedBeforeTier2 = (System.nanoTime() - startNs) / 1_000_000L;
                int hardRemaining = (int) Math.max(50L, END_TO_END_HARD_BUDGET_MS - elapsedBeforeTier2 - 100L);
                int timeoutBudget = Math.min(
                        Math.min(egressConfig.defaultTimeoutMs, Math.min(TIER2_LOOKUP_BUDGET_MS, tier2TimeoutOverrideMs)),
                        hardRemaining);
                SagiBougyoGaibuShokai.LookupResponse ext = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                        new SagiBougyoGaibuShokai.LookupRequest(
                                "denwa-k-anonymity-prefix-lookup",
                                SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_DENWA,
                                null,
                                "POST",
                                SagiBougyoGaibuShokai.NonPiiIndicator.kAnonymityPrefix32(bangoSha256Prefix),
                                egressConfig,
                                SagiBougyoGaibuShokai.DeploymentMode.COMMERCIAL,
                                Integer.valueOf(Math.max(50, timeoutBudget)),
                                opts.transport,
                                nowIso,
                                null));
                externalReceipts.add(ext.receipt);
                if (ext.usedExternal && ext.jsonData != null && Boolean.TRUE.equals(ext.jsonData.get("matched"))) {
                    String extTier = ext.jsonData.get("riskTier") instanceof String
                            ? (String) ext.jsonData.get("riskTier") : "warning";
                    Object rcObj = ext.jsonData.get("reportCount");
                    long reportCount = rcObj instanceof Number ? ((Number) rcObj).longValue() : 1L;
                    signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                            "DENWA_EXT_K_ANON_MATCH",
                            "critical".equals(extTier)
                                    ? KikenSaitoHantei.RiskTier.CRITICAL : KikenSaitoHantei.RiskTier.WARNING,
                            Collections.singletonList("community-denwa-k-anon"),
                            "審査済み k-匿名プレフィックス照合で迷惑電話報告（" + reportCount + "件以上）が確認されました。",
                            "Reviewed k-anonymity external lookup matched reported nuisance number."));
                }
            }
        }

        KikenSaitoHantei.RiskTier riskTier = SagiBougyoGaibuShokai.highestSignalRisk(signals);
        KikenSaitoHantei.ConfirmationMode confirmationMode = KikenSaitoHantei.mapRiskTierToConfirmationMode(riskTier);
        CallScreeningAction action = mapRiskTierToCallAction(riskTier);
        List<String> matchedFeeds = SagiBougyoGaibuShokai.collectMatchedFeeds(signals);

        String hanteiId = "denwa-" + KikenSaitoJson.sha256Hex(
                bangoSha256Prefix + "|" + riskTier.wireValue + "|" + nowIso).substring(0, 12);
        Map<String, Object> cidInput = new LinkedHashMap<String, Object>();
        cidInput.put("hanteiId", hanteiId);
        cidInput.put("bangoSha256Prefix", bangoSha256Prefix);
        cidInput.put("riskTier", riskTier.wireValue);
        String hanteiCid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidInput));

        long elapsedMs = Math.max(0L, (System.nanoTime() - startNs) / 1_000_000L);
        boolean withinHardBudget = elapsedMs <= END_TO_END_HARD_BUDGET_MS;

        return new DenwaHanteiResult(
                hanteiId,
                norm.e164,
                bangoSha256Prefix,
                norm.isInternational,
                keisatsu0110Gisou,
                hitsuuchiFlag,
                norm.micKubun,
                riskTier,
                confirmationMode,
                action,
                egressConfig.egressMode,
                elapsedMs,
                withinHardBudget,
                signals,
                matchedFeeds,
                externalReceipts,
                SagiBougyoGaibuShokai.buildNonDefamatoryWarningPayload(
                        SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_DENWA, riskTier, signals, nowIso),
                nowIso,
                hanteiCid);
    }

    public static CallScreeningAction mapRiskTierToCallAction(KikenSaitoHantei.RiskTier tier) {
        if (tier == KikenSaitoHantei.RiskTier.CRITICAL) return CallScreeningAction.DISALLOW_AND_REJECT;
        if (tier == KikenSaitoHantei.RiskTier.WARNING) return CallScreeningAction.SILENCE_AND_WARN;
        if (tier == KikenSaitoHantei.RiskTier.CAUTION) return CallScreeningAction.WARN_NOTIFICATION;
        return CallScreeningAction.ALLOW;
    }

    private static String digitsOnly(String s) {
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '0' && c <= '9') out.append(c);
        }
        return out.toString();
    }

    private AwaiCallScreeningGuard() {}
}
