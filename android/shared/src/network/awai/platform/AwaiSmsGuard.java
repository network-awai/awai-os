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
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Awai OS Phase 2B {@code meiwaku-sms} local-first SMS guard
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Enforces:
 * <ul>
 *   <li>Budgets: {@code tier1 <= 150ms}, {@code tier2 <= 1500ms}, {@code hard <= 2500ms}.</li>
 *   <li>Extracts URLs into {@link KikenSaitoHantei}, detects JP institution Sender ID spoofing
 *       (国税庁/佐川/ヤマト/銀行/キャリア/電力), cross-checks callback phone numbers via
 *       {@link AwaiCallScreeningGuard}, and flags OTP theft &amp; {@code .apk} sideload lures.</li>
 *   <li>Strictly zero raw SMS body or OTP code retention/egress ({@code fullTextBytesHeld=0},
 *       {@code piiExcluded=true}).</li>
 * </ul>
 */
public final class AwaiSmsGuard {
    public static final int TIER1_LOCAL_BUDGET_MS = 150;
    public static final int TIER2_LOOKUP_BUDGET_MS = 1500;
    public static final int END_TO_END_HARD_BUDGET_MS = 2500;

    private static final Pattern PHONE_EXTRACTOR = Pattern.compile(
            "(?:\\+\\d{1,3}[\\s-]?\\d{1,4}[\\s-]?\\d{2,4}[\\s-]?\\d{3,4}|\\b0\\d{1,4}-\\d{1,4}-\\d{3,4}\\b|\\b0[5789]0\\d{8}\\b)");
    private static final Pattern INTL_SENDER_PATTERN = Pattern.compile("^\\+(?!81)\\d+");
    private static final Pattern MOBILE_SENDER_PATTERN = Pattern.compile("^(?:\\+81|0)[789]0");
    private static final Pattern ALPHA_SENDER_PATTERN = Pattern.compile("[a-zA-Z]");
    private static final Pattern APK_LURE_PATTERN = Pattern.compile(
            "(?i)\\.apk\\b|提供元不明|インストール.*アプリ|apkをダウンロード");
    private static final Pattern OTP_LURE_PATTERN = Pattern.compile(
            "(?i)(認証コード|ワンタイムパスワード|確認コード|otp).*(入力|返信|送信|教えて)");

    public static final class SmsInput {
        public final String senderId;
        /** Inspected strictly locally in-memory; NEVER persisted or transmitted externally. */
        public final String bodyText;
        public final List<String> extractedUrls;
        public final List<String> callbackNumbers;

        public SmsInput(
                String senderId,
                String bodyText,
                List<String> extractedUrls,
                List<String> callbackNumbers) {
            this.senderId = senderId != null ? senderId : "";
            this.bodyText = bodyText != null ? bodyText : "";
            this.extractedUrls = extractedUrls != null ? extractedUrls : Collections.<String>emptyList();
            this.callbackNumbers = callbackNumbers != null ? callbackNumbers : Collections.<String>emptyList();
        }
    }

    public static final class SmsHanteiResult {
        public final SagiBougyoGaibuShokai.SagiBougyoDomain domain =
                SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_SMS;
        public final String hanteiId;
        public final String senderIdHashPrefix;
        public final String senderGisouBrand;
        public final boolean otpApkYudoFlag;
        public final KikenSaitoHantei.RiskTier callbackDenwaRisk;
        public final int chushutsuUrlSu;
        public final List<KikenSaitoHantei.HanteiResult> checkedUrlResults;
        public final List<AwaiCallScreeningGuard.DenwaHanteiResult> callbackResults;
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

        public SmsHanteiResult(
                String hanteiId,
                String senderIdHashPrefix,
                String senderGisouBrand,
                boolean otpApkYudoFlag,
                KikenSaitoHantei.RiskTier callbackDenwaRisk,
                int chushutsuUrlSu,
                List<KikenSaitoHantei.HanteiResult> checkedUrlResults,
                List<AwaiCallScreeningGuard.DenwaHanteiResult> callbackResults,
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
            this.senderIdHashPrefix = senderIdHashPrefix;
            this.senderGisouBrand = senderGisouBrand;
            this.otpApkYudoFlag = otpApkYudoFlag;
            this.callbackDenwaRisk = callbackDenwaRisk;
            this.chushutsuUrlSu = chushutsuUrlSu;
            this.checkedUrlResults = Collections.unmodifiableList(checkedUrlResults);
            this.callbackResults = Collections.unmodifiableList(callbackResults);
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
            m.put("senderIdHashPrefix", senderIdHashPrefix);
            m.put("senderGisouBrand", senderGisouBrand);
            m.put("otpApkYudoFlag", Boolean.valueOf(otpApkYudoFlag));
            m.put("callbackDenwaRisk", callbackDenwaRisk.wireValue);
            m.put("chushutsuUrlSu", Integer.valueOf(chushutsuUrlSu));
            return m;
        }
    }

    public static List<String> extractPhoneNumbersFromText(String text) {
        if (text == null || text.isEmpty()) return Collections.emptyList();
        Set<String> out = new LinkedHashSet<String>();
        Matcher m = PHONE_EXTRACTOR.matcher(text);
        while (m.find()) {
            out.add(m.group());
        }
        return new ArrayList<String>(out);
    }

    public static SmsHanteiResult evaluateSms(SmsInput input, SagiBougyoGaibuShokai.EvalOptions options) {
        SagiBougyoGaibuShokai.EvalOptions opts = options != null
                ? options : new SagiBougyoGaibuShokai.EvalOptions(null, null, null, null);
        String nowIso = opts.effectiveNowIso();
        SagiBougyoGaibuShokai.HogoEgressConfig egressConfig = opts.effectiveEgressConfig(nowIso);

        String senderTrim = input.senderId.trim();
        String senderIdHashPrefix = SagiBougyoGaibuShokai.computeKAnonymityPrefix32(
                senderTrim.toLowerCase(Locale.ROOT));
        List<SagiBougyoGaibuShokai.SagiBougyoSignal> signals =
                new ArrayList<SagiBougyoGaibuShokai.SagiBougyoSignal>();
        List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> externalReceipts =
                new ArrayList<SagiBougyoGaibuShokai.GaibuShokaiReceipt>();

        // 1. Extract URLs locally & evaluate via KikenSaitoHantei (100% local, zero raw body egress)
        Set<String> urlSet = new LinkedHashSet<String>(input.extractedUrls);
        urlSet.addAll(SagiBougyoGaibuShokai.extractHttpUrlsFromText(input.bodyText));
        List<String> urls = new ArrayList<String>(urlSet);

        List<KikenSaitoHantei.HanteiResult> checkedUrlResults = new ArrayList<KikenSaitoHantei.HanteiResult>();
        for (int i = 0; i < urls.size(); i++) {
            String url = urls.get(i);
            if (opts.snapshot != null) {
                KikenSaitoHantei.HanteiResult res = KikenSaitoHantei.evaluateUrl(url, opts.snapshot, nowIso);
                checkedUrlResults.add(res);
                if (res.riskTier != KikenSaitoHantei.RiskTier.SAFE) {
                    List<String> feeds = !res.matchedFeeds.isEmpty()
                            ? res.matchedFeeds : Collections.singletonList("kiken-saito-hantei");
                    signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                            "SMS_DANGEROUS_URL:" + res.riskTier.wireValue,
                            res.riskTier,
                            feeds,
                            "SMS 内リンク（" + res.canonicalHost + "）が危険サイト判定で "
                                    + res.riskTier.wireValue + " と検知されました。",
                            "SMS URL '" + res.canonicalHost + "' flagged as " + res.riskTier.wireValue + "."));
                }
            }
        }

        // 2. JP institution Sender ID spoofing
        String senderCompact = senderTrim.replaceAll("[\\s-]", "");
        boolean isInternationalSender = INTL_SENDER_PATTERN.matcher(senderCompact).find();
        boolean isMobileSender = MOBILE_SENDER_PATTERN.matcher(senderCompact).find();
        boolean isAlphaSender = ALPHA_SENDER_PATTERN.matcher(senderTrim).find();
        String combinedLocalText = (senderTrim + " " + input.bodyText).toLowerCase(Locale.ROOT);

        String senderGisouBrand = "none";
        for (int i = 0; i < SagiBougyoGaibuShokai.JP_BRAND_DISPLAY_MAP.size(); i++) {
            SagiBougyoGaibuShokai.BrandDisplayRule brand = SagiBougyoGaibuShokai.JP_BRAND_DISPLAY_MAP.get(i);
            boolean mentioned = false;
            for (int j = 0; j < brand.names.size(); j++) {
                if (combinedLocalText.contains(brand.names.get(j).toLowerCase(Locale.ROOT))) {
                    mentioned = true;
                    break;
                }
            }
            if (!mentioned) continue;

            boolean hasOfficialUrl = false;
            for (int j = 0; j < checkedUrlResults.size(); j++) {
                KikenSaitoHantei.HanteiResult u = checkedUrlResults.get(j);
                if (u.riskTier == KikenSaitoHantei.RiskTier.SAFE && isOfficialDomain(u.canonicalHost, brand.officialDomains)) {
                    hasOfficialUrl = true;
                    break;
                }
            }
            if (!hasOfficialUrl && (isInternationalSender || isMobileSender || isAlphaSender || !urls.isEmpty())) {
                senderGisouBrand = brand.brandId;
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "SMS_JP_INSTITUTION_SPOOF:" + brand.brandId,
                        (isInternationalSender || isMobileSender)
                                ? KikenSaitoHantei.RiskTier.CRITICAL : KikenSaitoHantei.RiskTier.WARNING,
                        Arrays.asList("antiphishing-jp-rss", "local-sms-rules"),
                        "日本の公的機関・企業「" + brand.names.get(0)
                                + "」を装う送信元（国際・携帯・英数字 Sender ID）と非公式リンクの組み合わせが検知されました。",
                        "Detected JP institution '" + brand.brandId + "' SMS sender spoofing."));
                break;
            }
        }

        // 3. OTP theft & .apk sideload lure detection (strictly local)
        boolean hasApkLure = APK_LURE_PATTERN.matcher(input.bodyText).find();
        boolean hasOtpLure = OTP_LURE_PATTERN.matcher(input.bodyText).find();
        boolean otpApkYudoFlag = hasApkLure || hasOtpLure;
        if (hasApkLure) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "SMS_APK_SIDELOAD_LURE",
                    KikenSaitoHantei.RiskTier.CRITICAL,
                    Collections.singletonList("local-sms-rules"),
                    "SMS 経由で不正な .apk ファイルの導入を促すサイドロード誘導シグナルが検知されました。",
                    "Detected SMS .apk sideload lure pattern."));
        }
        if (hasOtpLure) {
            signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                    "SMS_OTP_THEFT_LURE",
                    KikenSaitoHantei.RiskTier.WARNING,
                    Collections.singletonList("local-sms-rules"),
                    "ワンタイムパスワード・認証コードの入力や返信を求める不審な誘導パターンが検知されました。",
                    "Detected SMS OTP theft lure pattern."));
        }

        // 4. Callback phone numbers cross-checked via AwaiCallScreeningGuard (only 32-bit hash prefix egress)
        Set<String> callbackSet = new LinkedHashSet<String>(input.callbackNumbers);
        callbackSet.addAll(extractPhoneNumbersFromText(input.bodyText));
        List<AwaiCallScreeningGuard.DenwaHanteiResult> callbackResults =
                new ArrayList<AwaiCallScreeningGuard.DenwaHanteiResult>();
        KikenSaitoHantei.RiskTier callbackDenwaRisk = KikenSaitoHantei.RiskTier.SAFE;
        SagiBougyoGaibuShokai.EvalOptions callbackOpts = new SagiBougyoGaibuShokai.EvalOptions(
                egressConfig, opts.snapshot, opts.transport, nowIso);
        for (String num : callbackSet) {
            AwaiCallScreeningGuard.DenwaHanteiResult denwa = AwaiCallScreeningGuard.evaluateCall(
                    new AwaiCallScreeningGuard.CallInput(num, false, false),
                    callbackOpts,
                    Math.min(AwaiCallScreeningGuard.TIER2_LOOKUP_BUDGET_MS, TIER2_LOOKUP_BUDGET_MS));
            callbackResults.add(denwa);
            externalReceipts.addAll(denwa.externalReceipts);
            callbackDenwaRisk = KikenSaitoHantei.RiskTier.max(callbackDenwaRisk, denwa.riskTier);
            if (denwa.riskTier != KikenSaitoHantei.RiskTier.SAFE) {
                List<String> feeds = !denwa.matchedFeeds.isEmpty()
                        ? denwa.matchedFeeds : Collections.singletonList("mic-jp-numbering");
                signals.add(new SagiBougyoGaibuShokai.SagiBougyoSignal(
                        "SMS_CALLBACK_PHONE_RISK:" + denwa.riskTier.wireValue,
                        denwa.riskTier,
                        feeds,
                        "SMS に記載された折り返し電話番号が迷惑電話判定で "
                                + denwa.riskTier.wireValue + " と検知されました。",
                        "SMS callback number flagged as " + denwa.riskTier.wireValue
                                + " by AwaiCallScreeningGuard."));
            }
        }

        KikenSaitoHantei.RiskTier riskTier = SagiBougyoGaibuShokai.highestSignalRisk(signals);
        KikenSaitoHantei.ConfirmationMode confirmationMode = KikenSaitoHantei.mapRiskTierToConfirmationMode(riskTier);
        List<String> matchedFeeds = SagiBougyoGaibuShokai.collectMatchedFeeds(signals);

        String hanteiId = "sms-" + KikenSaitoJson.sha256Hex(
                senderIdHashPrefix + "|" + senderGisouBrand + "|" + riskTier.wireValue + "|" + nowIso)
                .substring(0, 12);
        Map<String, Object> cidInput = new LinkedHashMap<String, Object>();
        cidInput.put("hanteiId", hanteiId);
        cidInput.put("senderIdHashPrefix", senderIdHashPrefix);
        cidInput.put("riskTier", riskTier.wireValue);
        String hanteiCid = "sha256:" + KikenSaitoJson.sha256Hex(KikenSaitoJson.stringify(cidInput));

        return new SmsHanteiResult(
                hanteiId,
                senderIdHashPrefix,
                senderGisouBrand,
                otpApkYudoFlag,
                callbackDenwaRisk,
                urls.size(),
                checkedUrlResults,
                callbackResults,
                riskTier,
                confirmationMode,
                egressConfig.egressMode,
                signals,
                matchedFeeds,
                externalReceipts,
                SagiBougyoGaibuShokai.buildNonDefamatoryWarningPayload(
                        SagiBougyoGaibuShokai.SagiBougyoDomain.MEIWAKU_SMS, riskTier, signals, nowIso),
                nowIso,
                hanteiCid);
    }

    private static boolean isOfficialDomain(String host, List<String> officialDomains) {
        if (host == null || host.isEmpty()) return false;
        String lower = host.toLowerCase(Locale.ROOT);
        for (int i = 0; i < officialDomains.size(); i++) {
            String od = officialDomains.get(i).toLowerCase(Locale.ROOT);
            if (lower.equals(od) || lower.endsWith("." + od)) return true;
        }
        return false;
    }

    private AwaiSmsGuard() {}
}
