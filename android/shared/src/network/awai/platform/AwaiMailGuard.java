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
import java.util.regex.Pattern;

/**
 * Awai OS Phase 2B {@code meiwaku-mail} local header &amp; attachment SHA-256 guard
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Enforces:
 * <ul>
 *   <li>Budgets: {@code tier1 <= 150ms}, {@code tier2 <= 2500ms}, {@code hard <= 3500ms}.</li>
 *   <li>Local header SPF/DKIM/DMARC/ARC + Display Name spoofing + Reply-To mismatch + extracted
 *       URLs via {@link KikenSaitoHantei} + attachment SHA-256 lookup only.</li>
 *   <li>Strictly zero raw email body, raw attachment bytes, or recipient email egress
 *       ({@code fullTextBytesHeld=0}, {@code piiExcluded=true}).</li>
 * </ul>
 */
public final class AwaiMailGuard {
    public static final int TIER1_LOCAL_BUDGET_MS = 150;
    public static final int TIER2_LOOKUP_BUDGET_MS = 2500;
    public static final int END_TO_END_HARD_BUDGET_MS = 3500;

    public static final Set<String> SEED_YARAIFY_ATTACHMENT_SHA256 = Collections.unmodifiableSet(
            Collections.singleton("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"));

    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern RISKY_ATTACHMENT_EXT = Pattern.compile("(?i)\\.(apk|exe|scr|js|vbs|hta|iso)$");
    private static final Pattern URGENCY_LURE_PATTERN = Pattern.compile(
            "(?i)(口座凍結|利用停止|24時間以内|未納|本人確認|再配達.*手続き|緊急.*ログイン|パスワードを再入力)");

    public static final class MailAttachment {
        public final String fileName;
        public final String sha256;

        public MailAttachment(String fileName, String sha256) {
            this.fileName = fileName;
            this.sha256 = sha256 != null ? sha256 : "";
        }
    }

    public static final class MailInput {
        public final String fromDisplayName;
        public final String fromDomain;
        public final String replyToDomain;
        public final String spf;   // pass | fail | softfail | neutral | none | permerror | temperror
        public final String dkim;
        public final String dmarc;
        public final String arc;
        public final String subject;
        /** Inspected strictly locally in-memory; NEVER persisted or transmitted (`fullTextBytesHeld=0`). */
        public final String bodyText;
        public final List<String> extractedUrls;
        public final List<MailAttachment> attachments;

        public MailInput(
                String fromDisplayName,
                String fromDomain,
                String replyToDomain,
                String spf,
                String dkim,
                String dmarc,
                String arc,
                String subject,
                String bodyText,
                List<String> extractedUrls,
                List<MailAttachment> attachments) {
            this.fromDisplayName = fromDisplayName != null ? fromDisplayName : "";
            this.fromDomain = fromDomain != null ? fromDomain : "";
            this.replyToDomain = replyToDomain;
            this.spf = normAuth(spf);
            this.dkim = normAuth(dkim);
            this.dmarc = normAuth(dmarc);
            this.arc = normAuth(arc);
            this.subject = subject != null ? subject : "";
            this.bodyText = bodyText != null ? bodyText : "";
            this.extractedUrls = extractedUrls != null ? extractedUrls : Collections.<String>emptyList();
            this.attachments = attachments != null ? attachments : Collections.<MailAttachment>emptyList();
        }

        private static String normAuth(String s) {
            return (s == null || s.trim().isEmpty()) ? "none" : s.trim().toLowerCase(Locale.ROOT);
        }
    }

    public static final class MailHanteiResult {
        public final SagiBougyoGaibuShokai.SagiBougyoDomain domain =
                SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_MAIL;
        public final String hanteiId;
        public final String senderDomain;
        public final String authKekkaSummary;
        public final boolean displayNameGisou;
        public final int spamScore;
        public final List<KikenSaitoHantei.HanteiResult> checkedUrlResults;
        public final List<String> matchedAttachmentSha256;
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

        public MailHanteiResult(
                String hanteiId,
                String senderDomain,
                String authKekkaSummary,
                boolean displayNameGisou,
                int spamScore,
                List<KikenSaitoHantei.HanteiResult> checkedUrlResults,
                List<String> matchedAttachmentSha256,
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
            this.senderDomain = senderDomain;
            this.authKekkaSummary = authKekkaSummary;
            this.displayNameGisou = displayNameGisou;
            this.spamScore = spamScore;
            this.checkedUrlResults = Collections.unmodifiableList(checkedUrlResults);
            this.matchedAttachmentSha256 = Collections.unmodifiableList(matchedAttachmentSha256);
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
            m.put("senderDomain", senderDomain);
            m.put("authKekkaSummary", authKekkaSummary);
            m.put("displayNameGisou", Boolean.valueOf(displayNameGisou));
            m.put("spamScore", Integer.valueOf(spamScore));
            m.put("matchedAttachmentSha256", matchedAttachmentSha256);
            return m;
        }
    }

    public static MailHanteiResult evaluateMail(MailInput input, SagiBougyoGaibuShokai.EvalOptions options) {
        SagiBougyoGaibuShokai.EvalOptions opts = options != null
                ? options : new SagiBougyoGaibuShokai.EvalOptions(null, null, null, null);
        String nowIso = opts.effectiveNowIso();
        SagiBougyoGaibuShokai.HogoEgressConfig egressConfig = opts.effectiveEgressConfig(nowIso);

        String senderDomain = input.fromDomain.trim().toLowerCase(Locale.ROOT).replaceFirst("^@", "");
        String senderEtld = KikenSaitoHantei.extractEtldPlusOne(senderDomain);
        String authKekkaSummary = "spf=" + input.spf + ";dkim=" + input.dkim
                + ";dmarc=" + input.dmarc + ";arc=" + input.arc;

        List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals =
                new ArrayList<SagiBougyoGaibuShokai.SagiBougyoSignal>();
        List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts =
                new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>();
        int spamScore = 0;

        // 1. SPF / DKIM / DMARC / ARC verification
        if ("fail".equals(input.dmarc)) {
            spamScore += 6;
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "MAIL_DMARC_FAIL",
                    KikenSaitoHantei.RiskTier.WARNING,
                    Collections.singletonList("local-mail-auth"),
                    "送信元ドメインの DMARC 認証に失敗しています。",
                    "DMARC authentication failed for sender domain."));
        }
        if ("fail".equals(input.spf) || "softfail".equals(input.spf)) {
            boolean hardFail = "fail".equals(input.spf);
            spamScore += hardFail ? 4 : 2;
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    hardFail ? "MAIL_SPF_FAIL" : "MAIL_SPF_SOFTFAIL",
                    hardFail ? KikenSaitoHantei.RiskTier.WARNING : KikenSaitoHantei.RiskTier.CAUTION,
                    Collections.singletonList("local-mail-auth"),
                    "SPF 認証が " + input.spf + " と判定されました。",
                    "SPF verification returned " + input.spf + "."));
        }
        if ("fail".equals(input.dkim)) {
            spamScore += 4;
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "MAIL_DKIM_FAIL",
                    KikenSaitoHantei.RiskTier.WARNING,
                    Collections.singletonList("local-mail-auth"),
                    "DKIM 署名の検証に失敗しています。",
                    "DKIM signature verification failed."));
        }
        if ("fail".equals(input.arc)) {
            spamScore += 3;
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "MAIL_ARC_FAIL",
                    KikenSaitoHantei.RiskTier.CAUTION,
                    Collections.singletonList("local-mail-auth"),
                    "転送経路の ARC チェーン検証に失敗しています。",
                    "ARC authentication chain validation failed."));
        }

        // 2. Display Name / Subject spoofing vs actual domain
        boolean displayNameGisou = false;
        String displayLower = input.fromDisplayName.toLowerCase(Locale.ROOT);
        String subjectLower = input.subject.toLowerCase(Locale.ROOT);
        for (int i = 0; i < SagiBougyoGaibuShokai.JP_BRAND_DISPLAY_MAP.size(); i++) {
            SagiBougyoGaibuShokai.BrandDisplayRule brand = SagiBougyoGaibuShokai.JP_BRAND_DISPLAY_MAP.get(i);
            boolean claimsBrand = false;
            for (int j = 0; j < brand.names.size(); j++) {
                String n = brand.names.get(j).toLowerCase(Locale.ROOT);
                if (displayLower.contains(n) || subjectLower.contains(n)) {
                    claimsBrand = true;
                    break;
                }
            }
            if (!claimsBrand) continue;
            boolean isOfficial = false;
            for (int j = 0; j < brand.officialDomains.size(); j++) {
                String od = brand.officialDomains.get(j).toLowerCase(Locale.ROOT);
                if (senderDomain.equals(od) || senderDomain.endsWith("." + od) || senderEtld.equals(od)) {
                    isOfficial = true;
                    break;
                }
            }
            if (!isOfficial) {
                displayNameGisou = true;
                spamScore += 6 + brand.antiphishingTrendWeight;
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "MAIL_DISPLAY_NAME_SPOOF:" + brand.brandId,
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Arrays.asList("antiphishing-jp-rss", "jpcert-phishurl-list", "local-mail-auth"),
                        "表示名または件名に「" + brand.names.get(0) + "」が含まれますが、実際の送信ドメイン（"
                                + senderDomain + "）は公式ドメインと一致しません。",
                        "Display name/subject claims '" + brand.brandId + "' but actual domain '"
                                + senderDomain + "' is unofficial."));
            }
        }

        if (input.replyToDomain != null && !input.replyToDomain.trim().isEmpty()) {
            String replyEtld = KikenSaitoHantei.extractEtldPlusOne(input.replyToDomain.trim().toLowerCase(Locale.ROOT));
            if (!replyEtld.isEmpty() && !senderEtld.isEmpty() && !replyEtld.equals(senderEtld)) {
                spamScore += 3;
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "MAIL_REPLY_TO_MISMATCH",
                        KikenSaitoHantei.RiskTier.CAUTION,
                        Collections.singletonList("local-mail-auth"),
                        "返信先ドメイン（" + replyEtld + "）が送信元ドメイン（" + senderEtld + "）と異なります。",
                        "Reply-To domain '" + replyEtld + "' differs from sender domain '" + senderEtld + "'."));
            }
        }

        // 3. Local-only URL extraction & KikenSaitoHantei check (ZERO raw body egress!)
        Set<String> urlSet = new LinkedHashSet<String>(input.extractedUrls);
        urlSet.addAll(SagiBougyoGaibuShokai.extractHttpUrlsFromText(input.bodyText));
        List<KikenSaitoHantei.HanteiResult> checkedUrlResults = new ArrayList<KikenSaitoHantei.HanteiResult>();
        if (opts.snapshot != null) {
            for (String url : urlSet) {
                KikenSaitoHantei.HanteiResult urlHantei = KikenSaitoHantei.evaluateUrl(url, opts.snapshot, nowIso);
                checkedUrlResults.add(urlHantei);
                if (urlHantei.riskTier != KikenSaitoHantei.RiskTier.SAFE) {
                    spamScore += urlHantei.riskTier == KikenSaitoHantei.RiskTier.CRITICAL ? 10
                            : urlHantei.riskTier == KikenSaitoHantei.RiskTier.WARNING ? 6 : 3;
                    List<String> feeds = !urlHantei.matchedFeeds.isEmpty()
                            ? urlHantei.matchedFeeds : Collections.singletonList("kiken-saito-hantei");
                    signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                            "MAIL_DANGEROUS_URL:" + urlHantei.riskTier.wireValue,
                            urlHantei.riskTier,
                            feeds,
                            "本文内リンク（" + urlHantei.canonicalHost + "）が危険サイト判定で "
                                    + urlHantei.riskTier.wireValue + " と検知されました。",
                            "Embedded URL '" + urlHantei.canonicalHost + "' flagged as "
                                    + urlHantei.riskTier.wireValue + " by KikenSaitoHantei."));
                }
            }
        }

        if (!input.bodyText.isEmpty() && URGENCY_LURE_PATTERN.matcher(input.bodyText).find()) {
            spamScore += 3;
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "MAIL_URGENCY_LURE_TEXT",
                    KikenSaitoHantei.RiskTier.CAUTION,
                    Collections.singletonList("local-rspamd-rules"),
                    "緊急性を煽りログイン・決済を促す定型文言がローカル解析で検知されました。",
                    "Local heuristic detected urgency/credential-lure phrasing."));
        }

        // 4. Attachment SHA-256 lookup only (ZERO email body or raw attachment bytes egress!)
        List<String> matchedAttachmentSha256 = new ArrayList<String>();
        for (int i = 0; i < input.attachments.size(); i++) {
            MailAttachment att = input.attachments.get(i);
            String hash = att.sha256.trim().toLowerCase(Locale.ROOT);
            if (!HEX_64.matcher(hash).matches()) continue;
            if (att.fileName != null && RISKY_ATTACHMENT_EXT.matcher(att.fileName).find()) {
                spamScore += 5;
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "MAIL_RISKY_ATTACHMENT_EXT",
                        KikenSaitoHantei.RiskTier.WARNING,
                        Collections.singletonList("local-rspamd-rules"),
                        "実行形式または APK 形式の添付ファイル（" + att.fileName + "）が含まれています。",
                        "Risky executable/APK attachment '" + att.fileName + "' detected."));
            }
            if (AwaiApkGuard.SEED_MALWAREBAZAAR_APK_SHA256.contains(hash)
                    || SEED_YARAIFY_ATTACHMENT_SHA256.contains(hash)) {
                matchedAttachmentSha256.add(hash);
                spamScore += 12;
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "MAIL_ATTACHMENT_IOC_MATCH",
                        KikenSaitoHantei.RiskTier.CRITICAL,
                        Collections.singletonList(
                                AwaiApkGuard.SEED_MALWAREBAZAAR_APK_SHA256.contains(hash)
                                        ? "malwarebazaar-apk" : "yaraify"),
                        "添付ファイルの SHA-256 ハッシュがマルウェア IOC（MalwareBazaar / YARAify）に一致しました。",
                        "Attachment SHA-256 matched MalwareBazaar/YARAify IOC."));
            } else {
                SagiBougyoGaibuShokai.LookupResponse ext = SagiBougyoGaibuShokai.executeReviewedExternalLookup(
                        new SagiBougyoGaibuShokai.LookupRequest(
                                "yaraify-hash-api",
                                SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_MAIL,
                                null,
                                "POST",
                                SagiBougyoGaibuShokai.NonPiiIndicator.sha256Hash(hash),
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
                    matchedAttachmentSha256.add(hash);
                    spamScore += 12;
                    String feed = ext.jsonData.get("feed") instanceof String
                            ? (String) ext.jsonData.get("feed") : "yaraify";
                    signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                            "MAIL_ATTACHMENT_EXT_IOC_MATCH",
                            KikenSaitoHantei.RiskTier.CRITICAL,
                            Collections.singletonList(feed),
                            "審査済み外部照合（YARAify）により添付ファイル SHA-256 の脅威一致が報告されました。",
                            "Reviewed external lookup (YARAify) reported malicious attachment SHA-256."));
                }
            }
        }

        KikenSaitoHantei.RiskTier riskTier = SagiBougyoGaibuShokai.highestSignalRisk(signals);
        if (spamScore >= 12) {
            riskTier = KikenSaitoHantei.RiskTier.max(riskTier, KikenSaitoHantei.RiskTier.CRITICAL);
        } else if (spamScore >= 6) {
            riskTier = KikenSaitoHantei.RiskTier.max(riskTier, KikenSaitoHantei.RiskTier.WARNING);
        } else if (spamScore >= 3) {
            riskTier = KikenSaitoHantei.RiskTier.max(riskTier, KikenSaitoHantei.RiskTier.CAUTION);
        }

        KikenSaitoHantei.ConfirmationMode confirmationMode = KikenSaitoHantei.mapRiskTierToConfirmationMode(riskTier);
        List<String> matchedFeeds = SagiBougyoGaibuShokai.collectMatchedFeeds(signals);

        String hanteiId = "mail-" + KikenSaitoJson.sha256Hex(
                senderDomain + "|" + authKekkaSummary + "|" + spamScore + "|" + nowIso).substring(0, 12);
        Map<String, Object> cidInput = new LinkedHashMap<String, Object>();
        cidInput.put("hanteiId", hanteiId);
        cidInput.put("senderDomain", senderDomain);
        cidInput.put("spamScore", Integer.valueOf(spamScore));
        cidInput.put("riskTier", riskTier.wireValue);
        String hanteiCid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidInput));

        return new MailHanteiResult(
                hanteiId,
                senderDomain,
                authKekkaSummary,
                displayNameGisou,
                spamScore,
                checkedUrlResults,
                matchedAttachmentSha256,
                riskTier,
                confirmationMode,
                egressConfig.egressMode,
                signals,
                matchedFeeds,
                externalReceipts,
                SagiBougyoGaibuShokai.buildNonDefamatoryWarningPayload(
                        SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_MAIL, riskTier, signals, nowIso),
                nowIso,
                hanteiCid);
    }

    private AwaiMailGuard() {}
}
