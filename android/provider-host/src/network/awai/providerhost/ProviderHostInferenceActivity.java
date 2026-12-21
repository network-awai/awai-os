package network.awai.providerhost;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.view.WindowManager;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.SignerPinConfig;
import network.awai.inference.broker.android.AwaiInferenceBrokerClient;

/**
 * Non-exported native composition entry for one provider-local inference call.
 *
 * The Activity starts the broker-owned visible consent Activity first, directly and only
 * through a broker-verified explicit intent. Direct launch is required: the broker binds
 * its single-use grant to its OS-attested calling package, so an intermediary relay
 * Activity in this package would make the broker authenticate the relay's caller chain
 * for a recipient this process cannot satisfy. Only a successful person-tap grant reaches
 * {@link MurakumoLocalInference}; the prompt stays in memory and is never placed in a
 * result, log, file, or broker consent Intent.
 */
public final class ProviderHostInferenceActivity extends Activity {
    static final String EXTRA_PROMPT = "prompt";
    static final String EXTRA_MAX_TOKENS = "maxTokens";
    static final String EXTRA_MODEL_ID = "modelId";
    static final String EXTRA_ENGINE = "engine";
    static final String EXTRA_RESULT_TEXT = "text";
    static final String EXTRA_RESULT_TOKENS = "outputTokens";
    static final String EXTRA_RESULT_STARTED = "startedAt";
    static final String EXTRA_RESULT_FINISHED = "finishedAt";
    static final String EXTRA_RESULT_ENGINE = "resultEngine";
    static final String EXTRA_ERROR = "error";
    private static final int REQUEST_CONSENT = 0x4103;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private String prompt;
    private int maxTokens;
    private String model;
    private String engine;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE,
                WindowManager.LayoutParams.FLAG_SECURE);
        if (saved != null) {
            finishDenied("invalid-request");
            return;
        }
        Intent request = getIntent();
        prompt = request == null ? "" : request.getStringExtra(EXTRA_PROMPT);
        maxTokens = request == null ? 0 : request.getIntExtra(EXTRA_MAX_TOKENS, 0);
        model = request == null ? "" : safe(request.getStringExtra(EXTRA_MODEL_ID));
        engine = request == null ? "" : safe(request.getStringExtra(EXTRA_ENGINE));
        if (prompt == null || prompt.trim().isEmpty() || maxTokens < 1 || maxTokens > 256
                || model.isEmpty() || !ProviderHostConfig.LOCAL_ENGINE.equals(engine)) {
            finishDenied("invalid-request");
            return;
        }
        AwaiInferenceBrokerClient brokerClient = new AwaiInferenceBrokerClient(this,
                SignerPinConfig.BuildProfile.parseFailClosed(
                        ProviderHostBuildConfig.BROKER_BUILD_PROFILE),
                ProviderHostBuildConfig.BROKER_SIGNER_SHA256);
        Intent consentIntent = brokerClient.isBrokerTrustedAndInstalled()
                ? brokerClient.createVerifiedConsentIntent(
                        InferenceOperation.GENERATE.getWireName(), model)
                : null;
        brokerClient.close();
        if (consentIntent == null) {
            finishDenied("broker-consent-required");
            return;
        }
        try {
            startActivityForResult(consentIntent, REQUEST_CONSENT);
        } catch (RuntimeException refused) {
            finishDenied("broker-unavailable");
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_CONSENT || resultCode != RESULT_OK || data == null) {
            String error = data == null ? "" : safe(data.getStringExtra(EXTRA_ERROR));
            finishDenied(error.isEmpty() ? "broker-consent-required" : error);
            return;
        }
        // Broker consent result extras (AwaiInferenceConsentActivity result extras).
        final ProviderHostPorts.BrokerConsentGrant grant =
                new ProviderHostPorts.BrokerConsentGrant(
                        safe(data.getStringExtra("consentId")),
                        safe(data.getStringExtra("vmSessionId")),
                        safe(data.getStringExtra("modelId")));
        if (grant.consentId.isEmpty() || grant.vmSessionId.isEmpty()
                || !model.equals(grant.modelId)) {
            finishDenied("broker-consent-required");
            return;
        }
        final AndroidBrokerBoundary broker = new AndroidBrokerBoundary(
                ProviderHostInferenceActivity.this,
                ProviderHostBuildConfig.BROKER_BUILD_PROFILE,
                ProviderHostBuildConfig.BROKER_SIGNER_SHA256);
        final FixedConsent consent = new FixedConsent(grant);
        worker.execute(new Runnable() {
            @Override public void run() {
                try {
                    MurakumoLocalInference local = new MurakumoLocalInference(
                            MurakumoLocalInference.fromBroker(broker, consent));
                    ProviderHostPorts.InferenceResult result =
                            local.infer(prompt, maxTokens, model, engine);
                    runOnUiThread(new ResultWriter(result));
                } catch (RuntimeException refused) {
                    String code = refused.getMessage();
                    if ("prompt-limit".equals(code)) code = "invalid-request";
                    if ("token-limit".equals(code)) code = "invalid-request";
                    if ("local-model-or-engine-refused".equals(code)) code = "invalid-request";
                    runOnUiThread(new ErrorWriter(code));
                }
            }
        });
    }

    private final class FixedConsent implements ProviderHostPorts.BrokerConsent {
        private final ProviderHostPorts.BrokerConsentGrant grant;
        FixedConsent(ProviderHostPorts.BrokerConsentGrant grant) { this.grant = grant; }
        @Override public ProviderHostPorts.BrokerConsentGrant request(String ignored) {
            return grant;
        }
    }

    private final class ResultWriter implements Runnable {
        private final ProviderHostPorts.InferenceResult result;
        ResultWriter(ProviderHostPorts.InferenceResult result) { this.result = result; }
        @Override public void run() {
            setResult(RESULT_OK, new Intent()
                    .putExtra(EXTRA_RESULT_TEXT, result.text)
                    .putExtra(EXTRA_RESULT_TOKENS, result.outputTokens)
                    .putExtra(EXTRA_RESULT_STARTED, result.startedAt)
                    .putExtra(EXTRA_RESULT_FINISHED, result.finishedAt)
                    .putExtra(EXTRA_RESULT_ENGINE, result.engine));
            finish();
        }
    }

    private final class ErrorWriter implements Runnable {
        private final String error;
        ErrorWriter(String error) { this.error = error; }
        @Override public void run() { finishDenied(error); }
    }

    private void finishDenied(String raw) {
        String code = fixed(raw);
        setResult(RESULT_CANCELED, new Intent().putExtra(EXTRA_ERROR, code));
        finish();
    }

    private static String fixed(String raw) {
        if ("broker-unavailable".equals(raw)) return raw;
        if ("broker-consent-required".equals(raw)) return raw;
        if ("broker-session-expired".equals(raw)) return raw;
        if ("model-not-allowed".equals(raw)) return raw;
        if ("caller-denied".equals(raw)) return raw;
        if ("runtime-unavailable".equals(raw)) return raw;
        if ("invalid-request".equals(raw)) return raw;
        if ("inference-failed".equals(raw)) return raw;
        if ("local-inference-result".equals(raw)) return "inference-failed";
        return "inference-failed";
    }

    private static String safe(String value) { return value == null ? "" : value.trim(); }

    @Override protected void onDestroy() {
        worker.shutdownNow();
        super.onDestroy();
    }
}
