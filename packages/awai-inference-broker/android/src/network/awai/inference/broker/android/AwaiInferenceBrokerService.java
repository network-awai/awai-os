package network.awai.inference.broker.android;

import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;
import android.util.Log;
import network.awai.inference.broker.AuditLogger;
import network.awai.inference.broker.IAwaiInferenceBroker;
import network.awai.inference.broker.InMemoryConsentStore;
import network.awai.inference.broker.InMemoryVmSessionVerifier;
import network.awai.inference.broker.InVmOllamaRuntimeClient;
import network.awai.inference.broker.InferenceBrokerEngine;
import network.awai.inference.broker.InferenceBrokerPolicy;
import network.awai.inference.broker.InferenceOperation;
import network.awai.inference.broker.InferenceResponse;
import network.awai.inference.broker.InferenceRuntimeClient;

/**
 * Authenticated In-VM Android Binder Service for guest-local Vulkan inference (AWAI-4309 v0.2).
 *
 * Captures kernel-attested Binder.getCallingUid() before clearing calling identity, delegates
 * enforcement to InferenceBrokerEngine, and talks strictly to the in-VM guest Vulkan runtime.
 * Never logs prompts, responses, tokens, or consent credentials.
 */
public class AwaiInferenceBrokerService extends Service {
    public static final String ACTION_BIND = "network.awai.inference.broker.ACTION_BIND";
    private static final String LOG_TAG = "AwaiInferenceBroker";
    private static volatile InferenceBrokerEngine sharedEngine;

    private InferenceBrokerEngine engine;

    /**
     * Returns the process-local active engine shared with AwaiInferenceConsentActivity inside
     * the broker APK process (never exposed cross-process).
     */
    public static InferenceBrokerEngine getSharedEngine() {
        return sharedEngine;
    }

    protected static void setSharedEngine(InferenceBrokerEngine instance) {
        sharedEngine = instance;
    }

    private final IAwaiInferenceBroker.Stub binder = new IAwaiInferenceBroker.Stub() {
        @Override
        public String listModels(String requestJson) {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                InferenceResponse resp = getEngine().handleJsonRequest(
                        callingUid, InferenceOperation.MODELS_LIST, requestJson);
                return resp.toJson();
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }

        @Override
        public String generate(String requestJson) {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                InferenceResponse resp = getEngine().handleJsonRequest(
                        callingUid, InferenceOperation.GENERATE, requestJson);
                return resp.toJson();
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }

        @Override
        public String getBrokerStatus() {
            final int callingUid = Binder.getCallingUid();
            final long token = Binder.clearCallingIdentity();
            try {
                return getEngine().getBrokerStatusJson(callingUid);
            } finally {
                Binder.restoreCallingIdentity(token);
            }
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        getEngine();
    }

    @Override
    public IBinder onBind(Intent intent) {
        if (intent == null || !ACTION_BIND.equals(intent.getAction())) {
            return null;
        }
        return binder;
    }

    /**
     * Returns the in-VM guest-local runtime client (strictly 127.0.0.1 loopback or broker-private
     * UDS; never host-bridged or cloud). Subclasses may override for QA harnesses.
     */
    protected InferenceRuntimeClient createRuntimeClient() {
        return InVmOllamaRuntimeClient.defaultLocal();
    }

    /**
     * Subclasses or dependency wiring in the hosting Awai OS system/broker APK override this
     * to inject the pinned production caller allowlist, model digests, active VM session verifier,
     * and canonical Kotoba consent store.
     *
     * Default policy is strictly fail-closed (empty caller allowlist and empty model allowlist).
     */
    protected InferenceBrokerEngine createDefaultEngine() {
        InferenceBrokerPolicy failClosedPolicy = InferenceBrokerPolicy.builder().build();
        return new InferenceBrokerEngine(
                failClosedPolicy,
                new AndroidCallerVerifier(this),
                new InMemoryVmSessionVerifier("awai-vm-uninitialized"),
                new InMemoryConsentStore(),
                createRuntimeClient(),
                new SafeAndroidAuditLogger(),
                System::currentTimeMillis);
    }

    protected synchronized InferenceBrokerEngine getEngine() {
        if (engine == null) {
            engine = createDefaultEngine();
        }
        sharedEngine = engine;
        return engine;
    }

    /**
     * Redacting Android Logcat audit sink: logs ONLY non-sensitive metadata fields.
     * Never accepts prompt text, model output, tokens, or consent IDs.
     */
    private static final class SafeAndroidAuditLogger implements AuditLogger {
        @Override
        public void recordDecision(
                long timestampEpochMs,
                String requestId,
                String operation,
                int callingUid,
                String callerPackage,
                String modelId,
                String outcome,
                long durationMs) {
            Log.i(LOG_TAG, "audit ts=" + timestampEpochMs
                    + " req=" + (requestId == null ? "" : requestId)
                    + " op=" + (operation == null ? "" : operation)
                    + " uid=" + callingUid
                    + " pkg=" + (callerPackage == null ? "unverified" : callerPackage)
                    + " model=" + (modelId == null ? "-" : modelId)
                    + " outcome=" + outcome
                    + " ms=" + durationMs);
        }
    }
}
