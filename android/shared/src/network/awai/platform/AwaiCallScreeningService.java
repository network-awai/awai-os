package network.awai.platform;

import android.content.SharedPreferences;
import android.net.Uri;
import android.telecom.Call;
import android.telecom.CallScreeningService;
import android.telecom.TelecomManager;

import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;

/**
 * Native Android API 37 {@link CallScreeningService} hook for Awai OS {@code meiwaku-denwa}
 * ({@code awai-os-sagi-bougyo/v2}, {@code AWAI-4453} / {@code ADR-0019}).
 *
 * <p>Delegates call screening to {@link AwaiCallScreeningGuard}, strictly respecting
 * {@code tier1 <= 200ms}, {@code tier2 <= 1200ms}, and {@code endToEndHardBudgetMs <= 5000ms}
 * with automatic Tier 1 local fallback and zero plaintext phone number / contact egress.
 */
public class AwaiCallScreeningService extends CallScreeningService {
    public static final String PREFS_NAME = "awai_sagi_bougyo";
    public static final String PREF_EGRESS_MODE = "egress_mode";

    private static final ExecutorService SCREEN_EXECUTOR = Executors.newSingleThreadExecutor(new ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "awai-call-screening");
            t.setDaemon(true);
            return t;
        }
    });

    @Override
    public void onScreenCall(final Call.Details callDetails) {
        if (callDetails == null) return;
        final int direction = callDetails.getCallDirection();
        if (direction != Call.Details.DIRECTION_INCOMING) {
            respondToCall(callDetails, new CallResponse.Builder().build());
            return;
        }

        final Uri handle = callDetails.getHandle();
        final String rawNumber = handle != null ? handle.getSchemeSpecificPart() : "";
        final int presentation = callDetails.getHandlePresentation();
        final boolean isRestricted = presentation == TelecomManager.PRESENTATION_RESTRICTED
                || presentation == TelecomManager.PRESENTATION_UNKNOWN
                || rawNumber == null
                || rawNumber.trim().isEmpty();

        final SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        final String modeWire = prefs.getString(
                PREF_EGRESS_MODE, SagiBougyoGaibuShokai.HogoEgressMode.REVIEWED_HYBRID.wireValue);
        final SagiBougyoGaibuShokai.HogoEgressMode mode =
                SagiBougyoGaibuShokai.HogoEgressMode.fromWireOrNull(modeWire);
        final SagiBougyoGaibuShokai.HogoEgressConfig egressConfig =
                SagiBougyoGaibuShokai.HogoEgressConfig.createDefault(
                        mode != null ? mode : SagiBougyoGaibuShokai.HogoEgressMode.REVIEWED_HYBRID,
                        Instant.now().toString(),
                        null);

        SCREEN_EXECUTOR.submit(new Runnable() {
            @Override
            public void run() {
                AwaiCallScreeningGuard.DenwaHanteiResult result = AwaiCallScreeningGuard.evaluateCall(
                        new AwaiCallScreeningGuard.CallInput(rawNumber, false, isRestricted),
                        new SagiBougyoGaibuShokai.EvalOptions(egressConfig, null, null, Instant.now().toString()));
                CallResponse response = buildCallResponse(result);
                respondToCall(callDetails, response);
            }
        });
    }

    public static CallResponse buildCallResponse(AwaiCallScreeningGuard.DenwaHanteiResult result) {
        CallResponse.Builder builder = new CallResponse.Builder();
        if (result == null) {
            return builder.build();
        }
        switch (result.callAction) {
            case DISALLOW_AND_REJECT:
                builder.setDisallowCall(true)
                        .setRejectCall(true)
                        .setSilenceCall(true)
                        .setSkipCallLog(false)
                        .setSkipNotification(false);
                break;
            case SILENCE_AND_WARN:
                builder.setDisallowCall(false)
                        .setSilenceCall(true)
                        .setSkipCallLog(false)
                        .setSkipNotification(false);
                break;
            case WARN_NOTIFICATION:
            case ALLOW:
            default:
                builder.setDisallowCall(false)
                        .setSilenceCall(false);
                break;
        }
        return builder.build();
    }
}
